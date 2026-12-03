/**
 * The daily rating snapshot (ratingSnapshot.ts) as a step of the full sync: once per rating day, the
 * first pass after 06:00 UTC rates every account on the family ranking as of 06:00 and stores it.
 * A pass that runs later still stores the 06:00 state, since only attacks first seen before it count.
 * The sync lease keeps two passes from running it at once, and a re-run only overwrites the same rows.
 * Server-only.
 */
import { supabase } from '@/lib/supabase';
import { leaderboardRows } from './familyStrengthLoad';
import { loadAccountHistory } from './ratingLoad';
import { ratingDay, storeSnapshot, toSnapshotRows } from './ratingSnapshot';

export type RatingSnapshotResult = { skipped: string } | { day: string; accounts: number };

export async function takeRatingSnapshot(opts: { now?: number; deadline?: number } = {}): Promise<RatingSnapshotResult> {
  const now = opts.now ?? Date.now();
  if (opts.deadline != null && now >= opts.deadline) return { skipped: 'no time left in this pass' };
  const { day, asOf } = ratingDay(now);
  const { data, error } = await supabase.from('cwl_rating_snapshot_days').select('day').eq('day', day).maybeSingle();
  if (error) throw error;
  if (data) return { skipped: 'already taken today' };
  const accounts = await leaderboardRows();
  const history = await loadAccountHistory(accounts, { asOf });
  const rows = toSnapshotRows(day, asOf, accounts.map((a) => a.playerTag), history);
  await storeSnapshot(day, asOf, rows);
  return { day, accounts: rows.length };
}
