/**
 * Everything the CWL roster draft (draft.ts) needs for one season, and applying its result. Server-only.
 *
 * The pool is the family strength ranking (familyStrengthLoad.ts) — every account in a family clan,
 * every signup of a running CWL and away accounts still warring with us — annotated with what leaders
 * weigh when crossing someone out: in-game elder rank, active strikes, no linked person, a CWL flag.
 * Each account carries its expected stars against a base of every TH (attack model), and each clan the
 * TH mix it met last season, with the rate our own accounts have upgraded at since (lineupValue.ts).
 */
import { supabase } from '@/lib/supabase';
import { STRIKE_WINDOW_DAYS } from '@/lib/strikes/status';
import { benchLimitForClan } from './allocation';
import { draft, miniStartIndex, planClans, type DraftAccount, type DraftClan, type DraftSettings } from './draft';
import { loadFamilyStrengthWithRatings } from './familyStrengthLoad';
import { averageMix, upgradeShares, type StarsByTh, type ThMix } from './lineupValue';
import { expectedStars, MAX_TH, UNRATED, type SkillTier } from './attackModel';
import type { CWLConstraints } from '@/types/database';

export interface DraftAccountView extends DraftAccount {
  personId: string | null;
  personName: string | null;
  leagueTier: number | null;
  tier: SkillTier | null;
  mirrorChance: number | null;
  homeClanName: string | null;
  /** In a family clan now; false = away (home is the clan it was last in). */
  inFamily: boolean;
  elder: boolean;
  /** Has a standing CWL ban (cwl_player_flags). Shown, not excluded: leaders decide in the draft. */
  banned: boolean;
  /** Strikes issued in the last STRIKE_WINDOW_DAYS. */
  activeStrikes: number;
  ruleBreaker: boolean;
}

export interface DraftData {
  seasonId: string;
  seasonLabel: string;
  /** In priority order; `size` is the default (war size + bench limit), the page lets leaders change it. */
  clans: DraftClan[];
  accounts: DraftAccountView[];
  /** Out of CWL this season (season opt-outs), with the reason given. */
  crossed: { playerTag: string; reason: string | null }[];
  /** Crossed out of the main clans only: they may still play in a mini clan (cwl_draft_overrides, migration 052). */
  notMain: string[];
  /** Forced into a clan by leaders, whatever the ranking says. */
  forced: { playerTag: string; clanId: string }[];
  /** In-game war preferences of the pool: how many were read within DRAFT_PREFERENCE_MAX_AGE_MS, and the oldest such read. */
  preferences: { read: number; unread: number; oldestRead: string | null };
  /** Per clan id: the average TH mix of the opponents it met in its latest earlier season. */
  mixes: Record<string, { season: string; wars: number; mix: ThMix }>;
  /** Share of our accounts at each TH that upgraded since `upgradeSince` (shrunk; see upgradeShares). */
  upgradeShares: Record<number, number>;
  upgradeSince: string | null;
  maxTh: number;
}

/**
 * How old an in-game "out" may be and still keep an account out of the draft. Leadership asks those who
 * do not want to play to opt out shortly before the draft; an older value is last season's toggle.
 */
export const DRAFT_PREFERENCE_MAX_AGE_MS = 24 * 3_600_000;

/** Defender THs an account is valued against. */
const DEFENDER_THS = Array.from({ length: MAX_TH - 7 }, (_, i) => i + 8);

export async function loadDraft(seasonId: string): Promise<DraftData> {
  const since = new Date(Date.now() - STRIKE_WINDOW_DAYS * 86_400_000).toISOString();
  const [seasonRes, clanRes, family, flagRes, optoutRes, strikeRes, seasonsRes, overridesRes] = await Promise.all([
    supabase.from('cwl_seasons').select('id, label, constraints').eq('id', seasonId).single(),
    supabase.from('cwl_season_clans').select('clan_id, war_size, priority, clan:clans(display_name)').eq('season_id', seasonId),
    loadFamilyStrengthWithRatings(),
    supabase.from('cwl_player_flags').select('player_account_tag, flag'),
    supabase.from('cwl_season_optouts').select('player_account_tag, reason').eq('season_id', seasonId),
    supabase.from('strikes').select('player_account_tag').gte('issued_at', since),
    supabase.from('cwl_seasons').select('id, label'),
    supabase.from('cwl_draft_overrides').select('player_account_tag, kind, clan_id').eq('season_id', seasonId),
  ]);
  for (const r of [seasonRes, clanRes, flagRes, optoutRes, strikeRes, seasonsRes, overridesRes]) if (r.error) throw r.error;

  const label = seasonRes.data!.label as string;
  const overrides = (overridesRes.data as { player_account_tag: string; kind: string; clan_id: string | null }[]) || [];
  const constraints = seasonRes.data!.constraints as CWLConstraints;
  type ClanRow = { clan_id: string; war_size: number | null; priority: number | null; clan: { display_name: string } | null };
  const clans: DraftClan[] = ((clanRes.data as unknown as ClanRow[]) || [])
    .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0) || a.clan_id.localeCompare(b.clan_id))
    .map((c) => {
      const warSize = c.war_size || 15;
      return { clanId: c.clan_id, name: c.clan?.display_name ?? c.clan_id, warSize, size: warSize + benchLimitForClan(constraints, c.clan_id) };
    });

  const tags = family.accounts.map((a) => a.playerTag);
  const { data: roleRows, error: roleErr } = tags.length
    ? await supabase.from('player_accounts').select('player_tag, db_role, war_preference, war_preference_checked_at').in('player_tag', tags)
    : { data: [], error: null };
  if (roleErr) throw roleErr;
  type RoleRow = { player_tag: string; db_role: string | null; war_preference: string | null; war_preference_checked_at: string | null };
  const roleData = (roleRows as RoleRow[]) || [];
  const elders = new Set(roleData.filter((r) => r.db_role === 'elder').map((r) => r.player_tag));
  const readSince = Date.now() - DRAFT_PREFERENCE_MAX_AGE_MS;
  const freshReads = roleData.filter((r) => r.war_preference && r.war_preference_checked_at && new Date(r.war_preference_checked_at).getTime() >= readSince);
  const optedOut = new Set(freshReads.filter((r) => r.war_preference === 'out').map((r) => r.player_tag));
  const oldestRead = freshReads.map((r) => r.war_preference_checked_at!).sort()[0] ?? null;
  const strikes = new Map<string, number>();
  for (const s of (strikeRes.data as { player_account_tag: string | null }[]) || []) {
    if (s.player_account_tag) strikes.set(s.player_account_tag, (strikes.get(s.player_account_tag) ?? 0) + 1);
  }
  const flags = (flagRes.data as { player_account_tag: string; flag: string }[]) || [];
  const flagged = (flag: string) => new Set(flags.filter((f) => f.flag === flag).map((f) => f.player_account_tag));
  const [banned, ruleBreakers] = [flagged('banned'), flagged('rule_breaker')];

  const { mixes, shares, upgradeSince } = await loadOpponentContext(
    ((seasonsRes.data as { id: string; label: string }[]) || []).filter((s) => s.label < label),
    new Map(family.accounts.map((a) => [a.playerTag, a.thLevel])),
  );

  return {
    seasonId,
    seasonLabel: label,
    clans,
    accounts: family.accounts.map((a) => {
      // Unranked accounts are never planned (leadership's rule), so they get no value.
      const rating = family.ratings.get(a.playerTag) ?? UNRATED;
      // Against the weakest, a mid and the strongest base of each TH (lineupValue reads between them).
      const against = (th: number, baseRank: number) => expectedStars({
        attackerTh: a.thLevel, defenderTh: th, leagueTier: a.leagueTier, cwl: true, leagueStrength: a.leagueCarry?.strength, baseRank,
      }, rating);
      const stars: StarsByTh | null = a.rank == null ? null : Object.fromEntries(DEFENDER_THS.map((th) => [th, [against(th, -0.5), against(th, 0), against(th, 0.5)] as const]));
      return {
        playerTag: a.playerTag,
        name: a.name,
        thLevel: a.thLevel,
        rank: a.rank,
        stars,
        homeClanId: a.clanId,
        homeClanName: a.clanName,
        personId: a.personId,
        personName: a.personName,
        leagueTier: a.leagueTier,
        tier: a.tier,
        mirrorChance: a.mirrorChance,
        inFamily: a.inFamily,
        elder: elders.has(a.playerTag),
        activeStrikes: strikes.get(a.playerTag) ?? 0,
        banned: banned.has(a.playerTag),
        optedOut: optedOut.has(a.playerTag),
        ruleBreaker: ruleBreakers.has(a.playerTag),
      };
    }),
    crossed: ((optoutRes.data as { player_account_tag: string; reason: string | null }[]) || []).map((o) => ({ playerTag: o.player_account_tag, reason: o.reason })),
    preferences: { read: freshReads.length, unread: tags.length - freshReads.length, oldestRead },
    notMain: overrides.filter((o) => o.kind === 'not_main').map((o) => o.player_account_tag),
    forced: overrides.filter((o) => o.kind === 'force' && o.clan_id).map((o) => ({ playerTag: o.player_account_tag, clanId: o.clan_id! })),
    mixes,
    upgradeShares: shares,
    upgradeSince,
    maxTh: MAX_TH,
  };
}

/**
 * Per clan, the opponents of its latest earlier season with stored lineups; and how our own accounts
 * upgraded since the latest earlier season (the TH each played its last round at, against today's).
 */
async function loadOpponentContext(earlier: { id: string; label: string }[], currentTh: Map<string, number>) {
  const empty = { mixes: {}, shares: {}, upgradeSince: null };
  if (!earlier.length) return empty;
  const labelOf = new Map(earlier.map((s) => [s.id, s.label]));
  const { data, error } = await supabase
    .from('cwl_rounds')
    .select('id, season_id, clan_id, round_number, opponent_lineup')
    .in('season_id', earlier.map((s) => s.id));
  if (error) throw error;
  type Round = { id: string; season_id: string; clan_id: string; round_number: number; opponent_lineup: { th?: number }[] | null };
  const rounds = ((data as Round[]) || []).filter((r) => (r.opponent_lineup?.length ?? 0) > 0);

  const latest = new Map<string, string>(); // clan → its latest season with lineups
  for (const r of rounds) {
    const cur = latest.get(r.clan_id);
    if (!cur || labelOf.get(r.season_id)! > labelOf.get(cur)!) latest.set(r.clan_id, r.season_id);
  }
  const mixes: DraftData['mixes'] = {};
  for (const [clanId, sid] of latest) {
    const wars = rounds.filter((r) => r.clan_id === clanId && r.season_id === sid).map((r) => r.opponent_lineup!.map((m) => m.th ?? 0).filter((th) => th > 0));
    mixes[clanId] = { season: labelOf.get(sid)!, wars: wars.length, mix: averageMix(wars) };
  }

  const lastSeason = [...new Set(rounds.map((r) => r.season_id))].sort((a, b) => labelOf.get(b)!.localeCompare(labelOf.get(a)!))[0];
  if (!lastSeason) return { ...empty, mixes };
  const ids = rounds.filter((r) => r.season_id === lastSeason).sort((a, b) => a.round_number - b.round_number).map((r) => r.id);
  const { data: members, error: mErr } = await supabase.from('cwl_war_members').select('player_tag, th_level, round_id').in('round_id', ids);
  if (mErr) throw mErr;
  const order = new Map(ids.map((id, i) => [id, i]));
  const then = new Map<string, { th: number; at: number }>(); // each account's TH at its last round
  for (const m of (members as { player_tag: string; th_level: number | null; round_id: string }[]) || []) {
    const at = order.get(m.round_id) ?? -1;
    if (m.th_level && at >= (then.get(m.player_tag)?.at ?? -1)) then.set(m.player_tag, { th: m.th_level, at });
  }
  const pairs = [...then].flatMap(([tag, t]) => (currentTh.has(tag) ? [{ then: t.th, now: currentTh.get(tag)! }] : []));
  return { mixes, shares: upgradeShares(pairs), upgradeSince: labelOf.get(lastSeason)! };
}

/**
 * Write the draft as the season's roster: the same shape `generateAllocation` writes (it REPLACES every
 * allocation row, and with them the pending transfers), so the roster board, transfers and planner work
 * from it unchanged. Unlinked accounts cannot be stored (an allocation needs a person) and are reported.
 */
export async function applyDraft(seasonId: string, settings: DraftSettings): Promise<{ placed: number; removed: number; skippedUnlinked: string[] }> {
  const data = await loadDraft(seasonId);
  const clans = planClans(data.clans, settings, data.mixes, data.upgradeShares, data.maxTh);
  const notMain = new Set(data.notMain);
  const result = draft(clans, data.accounts, {
    out: new Set(data.crossed.map((c) => c.playerTag)),
    notMain,
    miniFrom: miniStartIndex(clans, settings),
    forced: new Map(data.forced.map((f) => [f.playerTag, f.clanId])),
  });

  const rows: Record<string, unknown>[] = [];
  const skippedUnlinked: string[] = [];
  const push = (a: DraftAccountView, row: Record<string, unknown>) => {
    if (!a.personId) {
      if (row.recommended_clan_id) skippedUnlinked.push(a.name); // only a PICK the roster loses matters
      return;
    }
    rows.push({ season_id: seasonId, player_account_tag: a.playerTag, person_id: a.personId, actual_clan_id: a.inFamily ? a.homeClanId : null, ...row });
  };
  for (const { clan, picks } of result.clans) {
    for (const p of picks) {
      const stays = p.account.inFamily && p.account.homeClanId === clan.clanId;
      push(p.account, { recommended_clan_id: clan.clanId, status: stays ? 'matches' : 'transfer_required', is_bench: p.bench, rank: p.position, note: null });
    }
  }
  for (const a of result.optedOut) push(a, { recommended_clan_id: null, status: 'removed', is_bench: false, rank: null, note: 'Opted out of war in game' });
  for (const a of result.out) push(a, { recommended_clan_id: null, status: 'removed', is_bench: false, rank: null, note: 'Crossed out in the draft' });
  for (const a of result.unplaced) {
    const note = notMain.has(a.playerTag) ? 'Crossed out of the main clans in the draft, and the mini clans were full' : 'Not selected in the draft: every clan was full';
    push(a, { recommended_clan_id: null, status: 'removed', is_bench: false, rank: null, note });
  }

  const { error: clearErr } = await supabase.from('cwl_allocations').delete().eq('season_id', seasonId);
  if (clearErr) throw clearErr;
  if (rows.length) {
    const { data: inserted, error } = await supabase.from('cwl_allocations').insert(rows).select('id, player_account_tag, status, actual_clan_id, recommended_clan_id');
    if (error) throw error;
    type Inserted = { id: string; status: string; actual_clan_id: string | null; recommended_clan_id: string | null };
    const transfers = ((inserted as Inserted[]) || [])
      .filter((r) => r.status === 'transfer_required' && r.recommended_clan_id)
      .map((r) => ({ allocation_id: r.id, from_clan_id: r.actual_clan_id, to_clan_id: r.recommended_clan_id, status: 'pending' }));
    if (transfers.length) {
      const { error: tErr } = await supabase.from('cwl_transfers').insert(transfers);
      if (tErr) throw tErr;
    }
  }
  return {
    placed: rows.filter((r) => r.recommended_clan_id).length,
    removed: rows.filter((r) => !r.recommended_clan_id).length,
    skippedUnlinked,
  };
}
