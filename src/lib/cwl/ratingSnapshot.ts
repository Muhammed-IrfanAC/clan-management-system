/**
 * The day's ratings: every account's attack-model rating as of 06:00 UTC, stored once a day
 * (migration 053) and read by everything that shows or plans from a rating — the Strength page, the
 * family ranking and its labels, the war planner and its Discord post, and the roster draft.
 *
 * A rating learns from every attack, so recomputed on each load a war plan moved whenever someone
 * attacked: leaders planning the next war while the current one was still being fought saw the lineup
 * reshuffle under them. A day's ratings are now fixed at its 06:00 UTC (`ratingDay`), so the plan
 * only changes when the day turns over, or when something that is not a rating changes (a TH
 * upgrade, a new lineup, a leader's override).
 *
 * `takeRatingSnapshot` (ratingSnapshotSync.ts) stores the day once, as a step of the full sync,
 * computing it as of 06:00 whenever the step runs. Until it has run, and for an account it did not
 * cover (a signup who was not on the ranking that morning), `loadDailyHistory` computes the same
 * thing live — also as of 06:00 — so a page shows the same numbers before and after the step.
 * Server-only.
 */
import { supabase } from '@/lib/supabase';
import { loadAccountHistory, type AccountHistory, type LeagueCarry } from './ratingLoad';
import type { AccountRating } from './attackModel';
import type { AttackRecord } from './familyStrength';
import { ratingDay } from './ratingDay';

export { ratingDay, SNAPSHOT_HOUR_UTC } from './ratingDay';

/** Tags per `in` filter, which keeps the request URL short. */
const TAG_CHUNK = 150;
/** Rows per upsert. */
const WRITE_CHUNK = 500;

/** A row of `cwl_rating_snapshots`. */
export interface SnapshotRow {
  day: string;
  player_tag: string;
  as_of: string;
  rating: AccountRating | null;
  record: AttackRecord | null;
  carry: LeagueCarry | null;
}

/** One row per requested account, an unrated one included (stored as known-unrated for the day). */
export function toSnapshotRows(day: string, asOf: number, tags: readonly string[], history: AccountHistory): SnapshotRow[] {
  return [...new Set(tags)].map((tag) => {
    const r = history.ratings.get(tag);
    return {
      day,
      player_tag: tag,
      as_of: new Date(asOf).toISOString(),
      rating: r ? { mean: r.mean, variance: r.variance, attacks: r.attacks, ...(r.playerAttacks != null ? { playerAttacks: r.playerAttacks } : {}), lastAt: r.lastAt, lastTh: r.lastTh } : null,
      record: history.records.get(tag) ?? null,
      carry: history.carries.get(tag) ?? null,
    };
  });
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Stored rows back into the shapes `loadAccountHistory` returns. A malformed field reads as absent. */
export function fromSnapshotRows(rows: readonly Pick<SnapshotRow, 'player_tag' | 'rating' | 'record' | 'carry'>[]): AccountHistory {
  const out: AccountHistory = { ratings: new Map(), records: new Map(), carries: new Map() };
  for (const row of rows) {
    const r = row.rating;
    if (r && num(r.mean) && num(r.variance) && num(r.attacks)) {
      out.ratings.set(row.player_tag, {
        mean: r.mean,
        variance: r.variance,
        attacks: r.attacks,
        ...(num(r.playerAttacks) ? { playerAttacks: r.playerAttacks } : {}),
        lastAt: num(r.lastAt) ? r.lastAt : null,
        lastTh: num(r.lastTh) ? r.lastTh : null,
      });
    }
    const rec = row.record;
    if (rec && num(rec.attacks) && num(rec.triples) && num(rec.cwlAttacks) && num(rec.cwlTriples)) out.records.set(row.player_tag, { ...rec });
    const c = row.carry;
    if (c && num(c.strength) && c.from && num(c.from.weekStart) && num(c.from.th) && num(c.from.tier)) {
      out.carries.set(row.player_tag, { strength: c.strength, from: { weekStart: c.from.weekStart, th: c.from.th, tier: c.from.tier } });
    }
  }
  return out;
}

/** The stored rows of a day for these tags. A failed read (e.g. migration 053 not applied) reads as none. */
async function readSnapshot(day: string, tags: readonly string[]): Promise<Map<string, SnapshotRow>> {
  const out = new Map<string, SnapshotRow>();
  const chunks: string[][] = [];
  for (let i = 0; i < tags.length; i += TAG_CHUNK) chunks.push(tags.slice(i, i + TAG_CHUNK));
  try {
    const results = await Promise.all(
      chunks.map((chunk) => supabase.from('cwl_rating_snapshots').select('day, player_tag, as_of, rating, record, carry').eq('day', day).in('player_tag', chunk)),
    );
    for (const { data, error } of results) {
      if (error) throw error;
      for (const row of (data as SnapshotRow[]) || []) out.set(row.player_tag, row);
    }
  } catch (err) {
    console.error('Rating snapshot read failed (computing the day live):', err);
    return new Map();
  }
  return out;
}

/**
 * The day's ratings, records and carried leagues for these accounts: stored where the day's snapshot
 * has them, the rest computed as of the same 06:00. `asOf` is when they describe (ms).
 */
export async function loadDailyHistory(
  accounts: readonly { playerTag: string; leagueTier: number | null; thLevel: number }[],
  now = Date.now(),
): Promise<AccountHistory & { asOf: number }> {
  const { day, asOf } = ratingDay(now);
  const stored = await readSnapshot(day, [...new Set(accounts.map((a) => a.playerTag))]);
  const missing = accounts.filter((a) => !stored.has(a.playerTag));
  const [fromStore, live] = [fromSnapshotRows([...stored.values()]), await loadAccountHistory(missing, { asOf })];
  return {
    ratings: new Map([...fromStore.ratings, ...live.ratings]),
    records: new Map([...fromStore.records, ...live.records]),
    carries: new Map([...fromStore.carries, ...live.carries]),
    asOf,
  };
}

/** Store a day's ratings (idempotent: a re-run overwrites the same rows), then mark the day as taken. */
export async function storeSnapshot(day: string, asOf: number, rows: readonly SnapshotRow[]): Promise<void> {
  for (let i = 0; i < rows.length; i += WRITE_CHUNK) {
    const { error } = await supabase.from('cwl_rating_snapshots').upsert(rows.slice(i, i + WRITE_CHUNK), { onConflict: 'day,player_tag' });
    if (error) throw error;
  }
  const { error } = await supabase
    .from('cwl_rating_snapshot_days')
    .upsert({ day, as_of: new Date(asOf).toISOString(), taken_at: new Date().toISOString(), accounts: rows.length }, { onConflict: 'day' });
  if (error) throw error;
}
