/**
 * Our open wars forecast from the plan, and the group's season played out. PURE, client-safe: the
 * planner page derives it from the opponent view (opponentLoad.ts) and its own plan, so a lineup change
 * moves the win chance at once.
 *
 * Our side of a war is the planned lineup in predicted map order, each account at the planner's own
 * triple chance for its mirror base (`accountTripleChance`: rating, league, base rank), moved by the
 * opponent's defence and with our clan's miss rate. Their side is their lineup — the revealed one for
 * the war in preparation, their latest otherwise — each attacker on our planned base at its mirror,
 * through the opponent model.
 */
import { mapBases } from './attackModel';
import { accountTripleChance, type PlannedSlot, type PlannerInput, type SeasonPlan } from './planner';
import {
  againstDefence,
  attackChance,
  missRate,
  readAttacker,
  sideForecast,
  winChance,
  type AttackSlot,
} from './opponentModel';
import { simulateGroup, type ClanOutlook, type SimWar } from './groupForecast';
import type { GroupClanView, LineupMember, OpponentData, OurWar } from './opponentLoad';

export type MatchupLabel = 'hard' | 'close' | 'comfortable';

/** A win chance at or above this reads as comfortable, at or below its complement as hard. */
export const COMFORTABLE_FROM = 0.65;

export function matchupLabel(pWin: number): MatchupLabel {
  return pWin >= COMFORTABLE_FROM ? 'comfortable' : pWin <= 1 - COMFORTABLE_FROM ? 'hard' : 'close';
}

export interface Matchup {
  opponentTag: string;
  /** The war's round when drawn; null for an opponent not drawn yet. */
  round: number | null;
  live: boolean;
  ours: number;
  theirs: number;
  pWin: number;
  label: MatchupLabel;
}

export interface GroupRow {
  clan: GroupClanView;
  outlook: ClanOutlook | null;
  /** Our war against this clan: its result once ended, else the forecast. */
  result: OurWar | null;
  matchup: Matchup | null;
}

export interface GroupForecast {
  rows: GroupRow[];
  nextWar: Matchup | null;
  own: ClanOutlook | null;
}

/** Our planned lineup against a lineup of theirs, both ways. */
function ourWar(
  data: OpponentData,
  input: PlannerInput,
  ours: readonly PlannedSlot[],
  opponentTag: string,
  theirLineup: readonly LineupMember[],
  revealed: boolean,
): { slotsUs: AttackSlot[]; slotsThem: AttackSlot[] } {
  const { model, ownTag } = data;
  const accounts = new Map(input.accounts.map((a) => [a.playerTag, a] as const));
  const theirBases = mapBases(theirLineup.map((m) => m.th));
  const ourBases = mapBases(ours.map((s) => s.thLevel));
  const qUs = missRate(model, ownTag);
  const qThem = missRate(model, opponentTag);
  const slotsUs: AttackSlot[] = ours.slice(0, theirBases.length).map((s, k) => {
    // A revealed round's slots were already scored against this very base.
    const acc = accounts.get(s.playerTag);
    const p = revealed || !acc ? s.tripleChance : accountTripleChance(acc, theirBases[k].th, theirBases[k].baseRank);
    return { p: againstDefence(p, model, opponentTag), q: qUs };
  });
  const slotsThem: AttackSlot[] = theirLineup.slice(0, ourBases.length).map((m, k) => ({
    p: attackChance(model, opponentTag, { tag: m.tag, th: m.th, read: data.readers[m.tag] ?? readAttacker(undefined, m.th) }, ourBases[k], ownTag),
    q: qThem,
  }));
  return { slotsUs, slotsThem };
}

function matchup(opponentTag: string, round: number | null, live: boolean, us: AttackSlot[], them: AttackSlot[], starsUs = 0, starsThem = 0): Matchup {
  const a = sideForecast(us, starsUs);
  const b = sideForecast(them, starsThem);
  const pWin = winChance(a, b);
  return { opponentTag, round, live, ours: a.mean, theirs: b.mean, pWin, label: matchupLabel(pWin) };
}

export function forecastGroup(data: OpponentData, input: PlannerInput, plan: SeasonPlan): GroupForecast {
  const { ownTag } = data;
  const wars: SimWar[] = [...data.simWars];
  const matchups = new Map<string, Matchup>();

  // The war at battle day is already in simWars (both sides through the model).
  for (const w of data.simWars) {
    if (w.a !== ownTag && w.b !== ownTag) continue;
    const [us, them, su, st, tag] = w.a === ownTag ? [w.slotsA, w.slotsB, w.starsA, w.starsB, w.b] : [w.slotsB, w.slotsA, w.starsB, w.starsA, w.a];
    const live = data.ourWars.find((o) => o.opponentTag === tag);
    matchups.set(tag, matchup(tag, live?.round ?? null, true, us, them, su, st));
  }

  const planned = (n: number | null) => (n == null ? undefined : plan.rounds.find((r) => r.roundNumber === n));
  let nextWar: Matchup | null = null;
  if (data.nextWar) {
    const round = planned(data.nextWar.round);
    if (round?.lineup.length) {
      const { slotsUs, slotsThem } = ourWar(data, input, round.lineup, data.nextWar.opponentTag, data.nextWar.lineup, round.enemyKnown);
      nextWar = matchup(data.nextWar.opponentTag, data.nextWar.round, false, slotsUs, slotsThem);
      matchups.set(data.nextWar.opponentTag, nextWar);
      wars.push({ a: ownTag, b: data.nextWar.opponentTag, slotsA: slotsUs, slotsB: slotsThem });
    }
  }

  // Opponents not drawn yet meet the first planned round that is not drawn either (or the last one).
  const open = plan.rounds.find((r) => !r.enemyKnown) ?? plan.rounds[plan.rounds.length - 1];
  for (const tag of data.undrawn) {
    const clan = data.clans.find((c) => c.tag === tag);
    if (!open?.lineup.length || !clan?.lineup.length) continue;
    const { slotsUs, slotsThem } = ourWar(data, input, open.lineup, tag, clan.lineup.slice(0, data.warSize), false);
    matchups.set(tag, matchup(tag, null, false, slotsUs, slotsThem));
    wars.push({ a: ownTag, b: tag, slotsA: slotsUs, slotsB: slotsThem });
  }

  const outlook = simulateGroup(data.clans.map((c) => c.standing), wars, data.league);
  const rows: GroupRow[] = data.clans.map((clan) => ({
    clan,
    outlook: outlook.get(clan.tag) ?? null,
    result: clan.own ? null : data.ourWars.find((w) => w.opponentTag === clan.tag) ?? null,
    matchup: clan.own ? null : matchups.get(clan.tag) ?? null,
  }));
  return { rows, nextWar, own: outlook.get(ownTag) ?? null };
}

/** How far a clan's attack or defence must sit from the group's middle (logit) to read as strong or weak. */
export const STRENGTH_CUT = 0.35;

export type OffenceLabel = 'strong' | 'average' | 'weak';
export type DefenceLabel = 'hard' | 'average' | 'soft';

/** A clan's attack as one number: its own offset plus the average of its latest lineup's players' own. */
export function clanOffence(data: OpponentData, clan: GroupClanView): number {
  const players = clan.lineup.map((m) => data.model.player[m.tag] ?? 0);
  const mean = players.length ? players.reduce((a, b) => a + b, 0) / players.length : 0;
  return (data.model.attack[clan.tag] ?? 0) + mean;
}

export function offenceLabel(offence: number): OffenceLabel {
  return offence >= STRENGTH_CUT ? 'strong' : offence <= -STRENGTH_CUT ? 'weak' : 'average';
}

export function defenceLabel(defence: number): DefenceLabel {
  return defence >= STRENGTH_CUT ? 'hard' : defence <= -STRENGTH_CUT ? 'soft' : 'average';
}
