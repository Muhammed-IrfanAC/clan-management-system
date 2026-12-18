/**
 * The planner's view of one clan's CWL group (`/api/views/cwl/planner`): the group's wars and players
 * as stored (migration 057), the opponent model fitted on them (opponentModel.ts), the standings, and
 * every war still to come that does not depend on our own plan, ready to simulate. Our side of our own
 * open wars depends on the planned lineups, so the browser adds it (opponentForecast.ts). Server-only.
 */
import { supabase } from '@/lib/supabase';
import { normalizeLeagueTier } from './leagues';
import { fromRow, inMapOrder, type GroupWar, type GroupWarRow, type GroupWarSide } from './groupWars';
import {
  attackChance,
  fitOpponentModel,
  missRate,
  modelAttacks,
  readAttacker,
  remainingAttacks,
  type AttackerRead,
  type AttackSlot,
  type OpponentModel,
  type PlayerProfile,
} from './opponentModel';
import { groupStandings, leagueMoves, type ClanStanding, type SimWar } from './groupForecast';
import { mapBases } from './attackModel';

export interface LineupMember {
  tag: string;
  name: string;
  th: number;
}

export interface GroupClanView {
  tag: string;
  name: string;
  own: boolean;
  standing: ClanStanding;
  /** The clan's latest fielded lineup in map order: what a war not yet drawn is forecast against. */
  lineup: LineupMember[];
  /** Season so far: attacks that could still earn a star and how many tripled; attacks faced and tripled against it. */
  attacks: number;
  triples: number;
  faced: number;
  conceded: number;
  /** Attackers who never attacked in ended wars, of all fielded. */
  missed: number;
  slots: number;
}

export interface OurWar {
  round: number;
  state: string;
  opponentTag: string;
  ourStars: number;
  theirStars: number;
  ourDestruction: number;
  theirDestruction: number;
}

export interface OpponentData {
  ownTag: string;
  league: { name: string; promoted: number; demoted: number } | null;
  warSize: number;
  model: OpponentModel;
  clans: GroupClanView[];
  /** How each player of a lineup still to be faced is read (TH and league), by tag. */
  readers: Record<string, AttackerRead>;
  /** Every war still to be decided that our plan does not shape: the other clans' wars, and any war at battle day (ours too). */
  simWars: SimWar[];
  /** Our war in preparation, with the opponent's revealed lineup. */
  nextWar: { round: number; opponentTag: string; lineup: LineupMember[] } | null;
  /** Clans of the group we have not been drawn against yet. */
  undrawn: string[];
  /** Our wars that have ended or are being fought. */
  ourWars: OurWar[];
}

const PAGE = 1000;

/**
 * One side's attacks still to come in a war. Before battle day every attacker takes its mirror base;
 * at battle day (`live`) the attackers still to go take the open bases that give the most stars, and
 * carry the clan's misses (`remainingAttacks`).
 */
function warSlots(
  model: OpponentModel,
  attacker: { tag: string; members: LineupMember[] },
  defender: { tag: string; members: LineupMember[] },
  readers: Record<string, AttackerRead>,
  live?: { attacked: ReadonlySet<string>; best: ReadonlyMap<string, number> },
): AttackSlot[] {
  const bases = mapBases(defender.members.map((m) => m.th));
  const q = missRate(model, attacker.tag);
  const chance = (i: number, k: number, cleanup: boolean) => {
    const m = attacker.members[i];
    const mapGap = (i + 1) / attacker.members.length - (k + 1) / defender.members.length;
    return attackChance(model, attacker.tag, { tag: m.tag, th: m.th, read: readers[m.tag] ?? readAttacker(undefined, m.th) }, bases[k], defender.tag, mapGap, cleanup);
  };
  if (!live) return attacker.members.slice(0, bases.length).map((_, k) => ({ p: chance(k, k, false), q }));
  return remainingAttacks({
    lineupSize: attacker.members.length,
    waiting: attacker.members.flatMap((m, i) => (live.attacked.has(m.tag) ? [] : [i])),
    open: defender.members.flatMap((d, k) => {
      const before = live.best.get(d.tag) ?? 0;
      return before < 3 ? [{ index: k, before }] : [];
    }),
    missRate: q,
    chance,
  });
}

const lineupOf = (side: GroupWarSide): LineupMember[] => inMapOrder(side).map((m) => ({ tag: m.tag, name: m.name, th: m.th }));

/** The best stars taken off each of a side's bases so far. */
function bestStars(side: GroupWarSide, attackers: GroupWarSide): Map<string, number> {
  const best = new Map<string, number>(side.members.map((m) => [m.tag, 0] as const));
  for (const m of attackers.members) for (const a of m.attacks) best.set(a.defender, Math.max(best.get(a.defender) ?? 0, a.stars));
  return best;
}

export async function loadOpponentData(seasonId: string, clanId: string): Promise<OpponentData | null> {
  const [{ data: groupRows, error: groupErr }, { data: seasonClan, error: scErr }] = await Promise.all([
    supabase.from('cwl_group_clans').select('opponent_tag, opponent_name, is_own').eq('season_id', seasonId).eq('clan_id', clanId),
    supabase.from('cwl_season_clans').select('war_league_name').eq('season_id', seasonId).eq('clan_id', clanId).maybeSingle(),
  ]);
  if (groupErr) throw groupErr;
  if (scErr) throw scErr;
  const group = (groupRows as { opponent_tag: string; opponent_name: string | null; is_own: boolean }[] | null) || [];
  const own = group.find((g) => g.is_own);
  if (!own) return null;
  const tags = group.map((g) => g.opponent_tag);
  const inGroup = new Set(tags);

  const { data: warRows, error: warErr } = await supabase
    .from('cwl_group_wars')
    .select('war_tag, round_number, state, team_size, start_time, end_time, clan, opponent')
    .eq('season_id', seasonId)
    .in('clan_tag', tags);
  if (warErr) throw warErr;
  const wars: GroupWar[] = ((warRows as GroupWarRow[] | null) || [])
    .map(fromRow)
    .filter((w) => inGroup.has(w.opponent.tag))
    .sort((a, b) => a.roundNumber - b.roundNumber);
  if (wars.length === 0) return null;

  // Profiles: the other clans' players from their stored profiles, ours from the synced accounts.
  const memberTags = [...new Set(wars.flatMap((w) => [...w.clan.members, ...w.opponent.members].map((m) => m.tag)))];
  const profiles = new Map<string, PlayerProfile>();
  for (let i = 0; i < memberTags.length; i += PAGE / 4) {
    const chunk = memberTags.slice(i, i + PAGE / 4);
    const [{ data: theirs, error: pErr }, { data: ours, error: aErr }] = await Promise.all([
      supabase.from('cwl_group_players').select('player_tag, th_level, league_tier_id, league_history').eq('season_id', seasonId).in('player_tag', chunk),
      supabase.from('player_accounts').select('player_tag, th_level, league, league_tier_id').in('player_tag', chunk),
    ]);
    if (pErr) throw pErr;
    if (aErr) throw aErr;
    for (const a of (ours as { player_tag: string; th_level: number | null; league: string | null; league_tier_id: number | null }[] | null) || []) {
      const tier = normalizeLeagueTier(a.league, a.league_tier_id);
      profiles.set(a.player_tag, { th: a.th_level ?? 0, tiers: [tier ?? 0] });
    }
    for (const p of (theirs as { player_tag: string; th_level: number | null; league_tier_id: number | null; league_history: { tier: number }[] | null }[] | null) || []) {
      const now = p.league_tier_id ? p.league_tier_id - 105_000_000 : 0;
      profiles.set(p.player_tag, { th: p.th_level ?? 0, tiers: [now, ...(p.league_history ?? []).map((h) => h.tier)] });
    }
  }

  const model = fitOpponentModel(wars, profiles);
  const names = new Map(group.map((g) => [g.opponent_tag, g.opponent_name || g.opponent_tag] as const));
  for (const w of wars) for (const side of [w.clan, w.opponent]) names.set(side.tag, side.name);
  const standings = groupStandings(tags.map((t) => ({ tag: t, name: names.get(t) ?? t })), wars);
  const warSize = wars.find((w) => w.teamSize)?.teamSize ?? Math.max(...wars.map((w) => w.clan.members.length));

  // Each clan's latest lineup (a war in preparation is the newest) and its season record.
  const latest = new Map<string, LineupMember[]>();
  for (const w of wars) for (const side of [w.clan, w.opponent]) if (side.members.length) latest.set(side.tag, lineupOf(side));
  const rows = modelAttacks(wars, profiles);
  const clans: GroupClanView[] = standings.map((s) => {
    const ended = wars.filter((w) => w.state === 'warEnded').flatMap((w) => [w.clan, w.opponent]).filter((side) => side.tag === s.tag);
    return {
      tag: s.tag,
      name: s.name,
      own: s.tag === own.opponent_tag,
      standing: s,
      lineup: latest.get(s.tag) ?? [],
      attacks: rows.filter((r) => r.clan === s.tag).length,
      triples: rows.filter((r) => r.clan === s.tag && r.tripled).length,
      faced: rows.filter((r) => r.defClan === s.tag).length,
      conceded: rows.filter((r) => r.defClan === s.tag && r.tripled).length,
      missed: ended.reduce((n, side) => n + side.members.filter((m) => m.attacks.length === 0).length, 0),
      slots: ended.reduce((n, side) => n + side.members.length, 0),
    };
  });

  const readers: Record<string, AttackerRead> = {};
  const read = (members: LineupMember[]) => {
    for (const m of members) readers[m.tag] ??= readAttacker(profiles.get(m.tag), m.th);
  };
  for (const lineup of latest.values()) read(lineup);
  for (const w of wars) if (w.state !== 'warEnded') for (const side of [w.clan, w.opponent]) read(lineupOf(side));

  const ownTag = own.opponent_tag;
  const simWars: SimWar[] = [];
  const met = new Set<string>();
  let nextWar: OpponentData['nextWar'] = null;
  for (const w of wars) {
    met.add(`${w.clan.tag}|${w.opponent.tag}`);
    met.add(`${w.opponent.tag}|${w.clan.tag}`);
    if (w.state === 'warEnded') continue;
    const ours = w.clan.tag === ownTag || w.opponent.tag === ownTag;
    if (w.state === 'preparation' && ours) {
      const them = w.clan.tag === ownTag ? w.opponent : w.clan;
      nextWar = { round: w.roundNumber, opponentTag: them.tag, lineup: lineupOf(them) };
      continue;
    }
    const live = w.state === 'inWar';
    const a = { tag: w.clan.tag, members: lineupOf(w.clan) };
    const b = { tag: w.opponent.tag, members: lineupOf(w.opponent) };
    const attacked = (side: GroupWarSide) => new Set(side.members.filter((m) => m.attacks.length).map((m) => m.tag));
    simWars.push({
      a: a.tag,
      b: b.tag,
      slotsA: warSlots(model, a, b, readers, live ? { attacked: attacked(w.clan), best: bestStars(w.opponent, w.clan) } : undefined),
      slotsB: warSlots(model, b, a, readers, live ? { attacked: attacked(w.opponent), best: bestStars(w.clan, w.opponent) } : undefined),
      starsA: live ? w.clan.stars : 0,
      starsB: live ? w.opponent.stars : 0,
    });
  }
  // Pairs not drawn yet, between two other clans: each fields its latest lineup.
  const undrawn: string[] = [];
  for (let i = 0; i < tags.length; i++) {
    for (let j = i + 1; j < tags.length; j++) {
      const [x, y] = [tags[i], tags[j]];
      if (met.has(`${x}|${y}`)) continue;
      if (x === ownTag || y === ownTag) {
        undrawn.push(x === ownTag ? y : x);
        continue;
      }
      const lx = (latest.get(x) ?? []).slice(0, warSize);
      const ly = (latest.get(y) ?? []).slice(0, warSize);
      simWars.push({ a: x, b: y, slotsA: warSlots(model, { tag: x, members: lx }, { tag: y, members: ly }, readers), slotsB: warSlots(model, { tag: y, members: ly }, { tag: x, members: lx }, readers) });
    }
  }

  const ourWars: OurWar[] = wars
    .filter((w) => w.state !== 'preparation' && (w.clan.tag === ownTag || w.opponent.tag === ownTag))
    .map((w) => {
      const [us, them] = w.clan.tag === ownTag ? [w.clan, w.opponent] : [w.opponent, w.clan];
      return { round: w.roundNumber, state: w.state, opponentTag: them.tag, ourStars: us.stars, theirStars: them.stars, ourDestruction: us.destruction, theirDestruction: them.destruction };
    });

  const leagueName = (seasonClan as { war_league_name: string | null } | null)?.war_league_name ?? null;
  const moves = leagueMoves(leagueName, tags.length);
  return {
    ownTag,
    league: leagueName && moves ? { name: leagueName, ...moves } : null,
    warSize,
    model,
    clans,
    readers,
    simWars,
    nextWar,
    undrawn,
    ourWars,
  };
}
