/**
 * Attack-model ratings (attackModel.ts) for a set of accounts, from their stored war attacks.
 * Server-only.
 *
 * A rating learns from an account's whole war history, with every attack labelled as the model was
 * fitted. The label of one attack depends on every earlier attack on that base in that war, other
 * accounts' included, so the family's attacks over RATING_WINDOW_DAYS are read from both war tables —
 * with each war's map (the opponent lineup and our members' positions), which is how the model knows
 * how strong the base an attack hit was.
 * The pages are read in parallel, and the read is cached for CACHE_MS, so the planner page, its other
 * clans and the Discord lineup post all reuse one read. Ratings themselves are computed per call: they
 * are cheap, and each caller supplies its accounts' current league and TH, the stand-in for attacks
 * stored before migration 048.
 *
 * Pages and plans do not call this directly: they read the day's stored ratings (`loadDailyHistory`
 * in ratingSnapshot.ts), which this computes as of 06:00 UTC.
 */
import { supabase } from '@/lib/supabase';
import { carriedStanding, CARRY_WEEKS, rateAccounts, ratedHistory, warPositions, type AccountRating, type StoredAttack, type WarPositions, type WeekStanding } from './attackModel';
import { LEAGUE_TIER_ID_BASE, normalizeLeagueTier } from './leagues';
import type { AttackRecord } from './familyStrength';

/**
 * How far back a rating learns from — and how it keeps up with a player who improved: inside the
 * window every attack counts the same, and an attack older than this drops out. Two months was
 * neutral on held-out weeks against all history (and against gradual forgetting); one month was worse.
 */
export const RATING_WINDOW_DAYS = 60;
const CACHE_MS = 10 * 60_000;
/** PostgREST returns at most this many rows per request. */
const PAGE = 1000;
const COLUMNS = 'round_id, attack_order, attacker_tag, attacker_th, defender_tag, defender_th, stars, first_seen_at, attacker_league_tier_id';

interface AttackHistory {
  regular: StoredAttack[];
  cwl: StoredAttack[];
  /** Regular wars played under a battle modifier (hard mode, handicaps), which the model leaves out. */
  excludedWars: Set<string>;
  /** Each war's map, by round id (attackModel `warPositions`). */
  positions: Map<string, WarPositions>;
}

let cache: { at: number; history: Promise<AttackHistory> } | null = null;

/** A linked account: who owns it, and its league and TH now. */
interface LinkedAccount {
  playerTag: string;
  personId: string;
  leagueTier: number | null;
  thLevel: number;
}

let linkedCache: { at: number; accounts: Promise<LinkedAccount[]> } | null = null;

/**
 * Every account linked to a person. The newcomer discount counts a PLAYER's attacks across their
 * accounts (attackModel `rateAccounts`), so rating one account needs its siblings' attacks too,
 * wherever they play. Cached like the attack history.
 */
async function readLinkedAccounts(): Promise<LinkedAccount[]> {
  type Row = { player_tag: string; person_id: string; league: string | null; league_tier_id: number | null; th_level: number | null };
  const out: LinkedAccount[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('player_accounts')
      .select('player_tag, person_id, league, league_tier_id, th_level')
      .not('person_id', 'is', null)
      .order('player_tag')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data as unknown as Row[]) || [];
    for (const r of rows) out.push({ playerTag: r.player_tag, personId: r.person_id, leagueTier: normalizeLeagueTier(r.league, r.league_tier_id), thLevel: r.th_level ?? 0 });
    if (rows.length < PAGE) return out;
  }
}

function linkedAccounts(): Promise<LinkedAccount[]> {
  if (!linkedCache || Date.now() - linkedCache.at > CACHE_MS) {
    const accounts = readLinkedAccounts();
    linkedCache = { at: Date.now(), accounts };
    accounts.catch(() => {
      if (linkedCache?.accounts === accounts) linkedCache = null;
    });
  }
  return linkedCache.accounts;
}

async function readTable(table: 'war_attacks' | 'cwl_war_attacks', since: string): Promise<StoredAttack[]> {
  const page = (from: number, count = false) =>
    supabase
      .from(table)
      .select(COLUMNS, count ? { count: 'exact' } : undefined)
      .gte('first_seen_at', since)
      .order('id')
      .range(from, from + PAGE - 1);
  const first = await page(0, true);
  if (first.error) throw first.error;
  const rows = [...((first.data as unknown as StoredAttack[]) || [])];
  const rest: ReturnType<typeof page>[] = [];
  for (let from = PAGE; from < (first.count ?? 0); from += PAGE) rest.push(page(from));
  for (const res of await Promise.all(rest)) {
    if (res.error) throw res.error;
    rows.push(...((res.data as unknown as StoredAttack[]) || []));
  }
  // An attack inserted between the pages can shift a row across a page boundary and be read twice.
  const seen = new Set<string>();
  return rows.filter((r) => {
    const key = `${r.round_id}:${r.attack_order}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Round ids per request: a uuid list in the URL, kept well under PostgREST's URL limit. */
const ROUND_CHUNK = 100;

/** The map of each of these wars: the stored opponent lineup and our members' map positions. */
async function readPositions(
  rounds: 'war_rounds' | 'cwl_rounds',
  members: 'war_members' | 'cwl_war_members',
  roundIds: readonly string[],
): Promise<Map<string, WarPositions>> {
  type RoundRow = { id: string; opponent_lineup: { tag: string; th: number; pos: number }[] | null };
  type MemberRow = { round_id: string; player_tag: string; map_position: number | null };
  const chunks: string[][] = [];
  for (let i = 0; i < roundIds.length; i += ROUND_CHUNK) chunks.push(roundIds.slice(i, i + ROUND_CHUNK));
  const perChunk = await Promise.all(
    chunks.map(async (ids) => {
      const lineups = await supabase.from(rounds).select('id, opponent_lineup').in('id', ids);
      if (lineups.error) throw lineups.error;
      const ours: MemberRow[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabase.from(members).select('round_id, player_tag, map_position').in('round_id', ids).order('id').range(from, from + PAGE - 1);
        if (error) throw error;
        ours.push(...((data as MemberRow[]) || []));
        if ((data || []).length < PAGE) break;
      }
      return { lineups: (lineups.data as unknown as RoundRow[]) || [], ours };
    }),
  );
  const byRound = new Map<string, { tag: string; pos: number | null }[]>();
  for (const m of perChunk.flatMap((c) => c.ours)) byRound.set(m.round_id, [...(byRound.get(m.round_id) ?? []), { tag: m.player_tag, pos: m.map_position }]);
  const out = new Map<string, WarPositions>();
  // A war whose opponent lineup was never stored has no map: its attacks read as mid bases (ratedHistory).
  for (const r of perChunk.flatMap((c) => c.lineups)) if (r.opponent_lineup?.length) out.set(r.id, warPositions(r.opponent_lineup, byRound.get(r.id) ?? []));
  return out;
}

async function readHistory(): Promise<AttackHistory> {
  // A day more than the window: ratings are computed as of the day's 06:00 (ratingSnapshot.ts), up to a
  // day before now, and their window ends RATING_WINDOW_DAYS before that.
  const since = new Date(Date.now() - (RATING_WINDOW_DAYS + 1) * 86_400_000).toISOString();
  const [regular, cwl, modified] = await Promise.all([
    readTable('war_attacks', since),
    readTable('cwl_war_attacks', since),
    supabase.from('war_rounds').select('id').not('battle_modifier', 'is', null).neq('battle_modifier', 'none'),
  ]);
  if (modified.error) throw modified.error;
  const ids = (rows: StoredAttack[]) => [...new Set(rows.map((r) => r.round_id))];
  const [regularMaps, cwlMaps] = await Promise.all([
    readPositions('war_rounds', 'war_members', ids(regular)),
    readPositions('cwl_rounds', 'cwl_war_members', ids(cwl)),
  ]);
  return {
    regular,
    cwl,
    excludedWars: new Set(((modified.data as { id: string }[]) || []).map((r) => r.id)),
    positions: new Map([...regularMaps, ...cwlMaps]),
  };
}

/** The family's attack history, read at `freshAfter` or later (a cached read from before it is not reused). */
function history(freshAfter = 0): Promise<AttackHistory> {
  if (!cache || Date.now() - cache.at > CACHE_MS || cache.at < freshAfter) {
    const entry = { at: Date.now(), history: readHistory() };
    // A failed read is not cached: the next caller tries again.
    entry.history.catch(() => {
      if (cache === entry) cache = null;
    });
    cache = entry;
  }
  return cache.history;
}

/** An account's carried league standing now, when a recent week beats its current tier. */
export interface LeagueCarry {
  /** The league feature to use in place of the current tier's (attackModel `carriedStanding`). */
  strength: number;
  /** The week it comes from. */
  from: WeekStanding;
}

/** Each account's kept Ranked weeks (ranked_league_weeks) since `sinceMs`, as WeekStanding rows. */
async function loadLeagueWeeks(tags: readonly string[], sinceMs: number): Promise<Map<string, WeekStanding[]>> {
  const out = new Map<string, WeekStanding[]>();
  type Row = { player_tag: string; league_season_id: number; league_tier_id: number; th_level: number | null };
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('ranked_league_weeks')
      .select('player_tag, league_season_id, league_tier_id, th_level')
      .in('player_tag', tags as string[])
      .gte('league_season_id', Math.floor(sinceMs / 1000))
      .order('player_tag')
      .order('league_season_id')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data as Row[]) || [];
    for (const r of rows) {
      if (!r.th_level) continue;
      const w = { weekStart: r.league_season_id * 1000, th: r.th_level, tier: r.league_tier_id - LEAGUE_TIER_ID_BASE };
      out.set(r.player_tag, [...(out.get(r.player_tag) ?? []), w]);
    }
    if (rows.length < PAGE) return out;
  }
}

/**
 * Ratings for these accounts, the record behind each, and their carried league standing (a recent
 * week that beats the current tier, e.g. before a TH upgrade). An account with no usable attacks is
 * absent from records, and from ratings too unless its player has attacked on another linked account
 * (then it is unrated but known: `playerAttacks`, no newcomer discount); one whose current tier is its
 * best has no carry.
 */
export interface AccountHistory {
  ratings: Map<string, AccountRating>;
  records: Map<string, AttackRecord>;
  carries: Map<string, LeagueCarry>;
}

/**
 * `asOf` (ms, default now) is the moment the ratings describe: only attacks first seen before it,
 * in the RATING_WINDOW_DAYS before it, count, and the carried league is read at it. The app rates
 * as of the day's 06:00 UTC (ratingSnapshot.ts), so a plan does not move while attacks come in.
 */
export async function loadAccountHistory(
  accounts: readonly { playerTag: string; leagueTier: number | null; thLevel: number }[],
  opts: { asOf?: number } = {},
): Promise<AccountHistory> {
  if (accounts.length === 0) return { ratings: new Map(), records: new Map(), carries: new Map() };
  const asOf = opts.asOf ?? Date.now();
  const windowStart = asOf - RATING_WINDOW_DAYS * 86_400_000;
  const tags = accounts.map((a) => a.playerTag);
  const tagSet = new Set(tags);
  // The other accounts of the same players, wherever they play: their attacks count towards the
  // newcomer discount (a known player's alt is not a newcomer), though each account keeps its own rating.
  const linked = await linkedAccounts();
  const personOf = new Map(linked.map((a) => [a.playerTag, a.personId] as const));
  const persons = new Set(tags.map((t) => personOf.get(t)).filter((p): p is string => !!p));
  const siblings = linked.filter((a) => persons.has(a.personId) && !tagSet.has(a.playerTag));
  const rated = new Set([...tags, ...siblings.map((a) => a.playerTag)]);
  // Weeks for the window's attacks, and the CARRY_WEEKS before the oldest of them.
  const weeksSince = asOf - (RATING_WINDOW_DAYS + 7 * (CARRY_WEEKS + 1)) * 86_400_000;
  const [{ regular, cwl, excludedWars, positions }, weeks] = await Promise.all([history(asOf), loadLeagueWeeks([...rated], weeksSince)]);
  const withSiblings = ratedHistory({
    regular,
    cwl,
    excludedWars,
    positions,
    weeks,
    current: new Map([...siblings, ...accounts].map((a) => [a.playerTag, { tier: a.leagueTier, th: a.thLevel || null }] as const)),
    // Labelled over whole wars first (a cleanup is judged by the hits before it), then cut to the window.
  }).filter((a) => rated.has(a.attackerTag) && a.at >= windowStart && a.at < asOf);
  const attacks = withSiblings.filter((a) => tagSet.has(a.attackerTag));
  const records = new Map<string, AttackRecord>();
  for (const a of attacks) {
    const r = records.get(a.attackerTag) ?? { attacks: 0, triples: 0, cwlAttacks: 0, cwlTriples: 0 };
    r.attacks++;
    if (a.tripled) r.triples++;
    if (a.cwl) {
      r.cwlAttacks++;
      if (a.tripled) r.cwlTriples++;
    }
    records.set(a.attackerTag, r);
  }
  const carries = new Map<string, LeagueCarry>();
  for (const a of accounts) {
    if (!a.thLevel) continue;
    const c = carriedStanding(a.thLevel, a.leagueTier, weeks.get(a.playerTag), asOf);
    if (c.from) carries.set(a.playerTag, { strength: c.strength, from: c.from });
  }
  const ratings = new Map([...rateAccounts(withSiblings, personOf)].filter(([tag]) => tagSet.has(tag)));
  return { ratings, records, carries };
}
