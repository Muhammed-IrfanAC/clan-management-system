/**
 * The daily rating snapshot (ratingSnapshot.ts) as a step of the full sync: once per rating day, the
 * first pass after 06:00 UTC rates every account on the family ranking as of 06:00 and stores it, with
 * the strength and rank the Strength page shows (migration 055).
 * A pass that runs later still stores the 06:00 state, since only attacks first seen before it count.
 * The sync lease keeps two passes from running it at once, and a re-run only overwrites the same rows.
 *
 * It also keeps the Strength HISTORY on the current model: a day of the last HISTORY_DAYS that an older
 * model computed (or that was never stored) is recomputed, newest first, BACKFILL_DAYS_PER_PASS per pass
 * within BACKFILL_BUDGET_MS, so a refit is redrawn over a few hours of syncs without crowding out the
 * steps after this one. A past day is computed for today's ranking, each account at the TH and league
 * it held that week (strengthHistory.ts `accountsAsOf`). Server-only.
 */
import { supabase } from '@/lib/supabase';
import { RATING_MODEL } from './attackModel';
import { rankFamily, type SkillCuts } from './familyStrength';
import { leaderboardRows } from './familyStrengthLoad';
import { loadAccountHistory, loadLeagueWeeks } from './ratingLoad';
import { ratingDay, storeSnapshot, toSnapshotRows } from './ratingSnapshot';
import { accountsAsOf, BACKFILL_BUDGET_MS, BACKFILL_DAYS_PER_PASS, daysBefore, HISTORY_DAYS } from './strengthHistory';
import { SNAPSHOT_HOUR_UTC } from './ratingDay';

export type RatingSnapshotResult =
  | { skipped: string }
  | { day: string; accounts: number | null; backfilled: string[]; behind: number };

type LeaderboardRow = Awaited<ReturnType<typeof leaderboardRows>>[number];

/** Rate and rank these accounts as of `asOf` and store the day. */
async function snapshotDay(day: string, asOf: number, accounts: readonly LeaderboardRow[]): Promise<number> {
  const history = await loadAccountHistory(accounts, { asOf });
  const ranked = rankFamily(
    accounts.map((a) => {
      const c = history.carries.get(a.playerTag);
      return { ...a, rating: history.ratings.get(a.playerTag) ?? null, leagueCarry: c ? { strength: c.strength, weekStart: c.from.weekStart, th: c.from.th, tier: c.from.tier } : null };
    }),
  );
  const rows = toSnapshotRows(day, asOf, ranked.accounts, history);
  await storeSnapshot(day, asOf, rows, ranked.cuts satisfies SkillCuts);
  return rows.length;
}

export async function takeRatingSnapshot(opts: { now?: number; deadline?: number } = {}): Promise<RatingSnapshotResult> {
  const now = opts.now ?? Date.now();
  if (opts.deadline != null && now >= opts.deadline) return { skipped: 'no time left in this pass' };
  const { day, asOf } = ratingDay(now);
  const history = daysBefore(day, HISTORY_DAYS);
  const { data, error } = await supabase.from('cwl_rating_snapshot_days').select('day, model').gte('day', history[history.length - 1]);
  if (error) throw error;
  const current = new Set(((data as { day: string; model: string | null }[]) || []).filter((d) => d.model === RATING_MODEL).map((d) => d.day));
  const behind = history.filter((d) => !current.has(d));
  if (current.has(day) && behind.length === 0) return { skipped: 'already taken today' };

  const accounts = await leaderboardRows();
  // Today first: it is what every page and plan reads.
  const taken = current.has(day) ? null : await snapshotDay(day, asOf, accounts);

  const backfilled: string[] = [];
  if (behind.length) {
    const started = Date.now();
    const budgetEnd = Math.min(started + BACKFILL_BUDGET_MS, opts.deadline ?? Infinity);
    const weeks = await loadLeagueWeeks(accounts.map((a) => a.playerTag), asOf - (HISTORY_DAYS + 14) * 86_400_000);
    for (const past of behind.slice(0, BACKFILL_DAYS_PER_PASS)) {
      if (Date.now() >= budgetEnd) break;
      const pastAsOf = Date.parse(`${past}T${String(SNAPSHOT_HOUR_UTC).padStart(2, '0')}:00:00Z`);
      await snapshotDay(past, pastAsOf, accountsAsOf(accounts, weeks, pastAsOf, now));
      backfilled.push(past);
    }
  }
  return { day, accounts: taken, backfilled, behind: behind.length - backfilled.length };
}
