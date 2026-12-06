import { supabase } from '@/lib/supabase';
import { fetchBattleLog } from '@/lib/coc-api';
import { OVER_CAP_REFRESH_MS, rankedAttackRows, rankedRefreshAfterMs, type RankedAttackRow } from './attacks';

/**
 * Store the Ranked attacks of every active family account (`ranked_attacks`, migration 049) — a step
 * of the full sync, building up data a later attack model can learn from.
 *
 * The battle log is one CoC call per account and reaches back as little as 40 hours, but keeps only
 * the 16 most recent Ranked attacks. So each account is re-read once its last read is older than
 * `rankedRefreshAfterMs`: 6 hours, or 30 minutes in a league whose week can overflow those 16 (Electro
 * 31 and up). Those accounts first, then the most overdue, and only while the sync's deadline
 * allows; whatever is left is picked up by the next sync.
 * Rows are inserted ON CONFLICT DO NOTHING, so re-reading a log only adds the attacks it has not
 * seen. An account whose log could not be read keeps its old check time and is retried next run.
 */
export { REFRESH_AFTER_MS, OVER_CAP_REFRESH_MS } from './attacks';
const CONCURRENCY = 5;
const CHUNK = 500;

type AccountRow = { player_tag: string; th_level: number | null; league_tier_id: number | null; battle_log_checked_at: string | null };

export async function syncRankedAttacks(opts: { deadline: number; now?: Date }): Promise<{ checked: number; stored: number; remaining: number }> {
  const now = opts.now ?? new Date();
  const { data, error } = await supabase
    .from('player_accounts')
    .select('player_tag, th_level, league_tier_id, battle_log_checked_at')
    .eq('status', 'active');
  if (error) throw error;

  // How far past its refresh interval each account is; due once that is positive.
  const overdue = (a: AccountRow) =>
    a.battle_log_checked_at ? now.getTime() - new Date(a.battle_log_checked_at).getTime() - rankedRefreshAfterMs(a.league_tier_id) : Infinity;
  // When the deadline cuts a pass short, the accounts that can lose attacks (a week that overflows the
  // log) go first; within each group, the most overdue.
  const overCap = (a: AccountRow) => (rankedRefreshAfterMs(a.league_tier_id) === OVER_CAP_REFRESH_MS ? 1 : 0);
  const due = ((data as AccountRow[]) || [])
    .filter((a) => overdue(a) > 0)
    .sort((a, b) => overCap(b) - overCap(a) || overdue(b) - overdue(a) || 0);

  const checked: string[] = [];
  const rows: RankedAttackRow[] = [];
  let next = 0;
  const worker = async () => {
    while (next < due.length && Date.now() < opts.deadline) {
      const a = due[next++];
      try {
        const battles = await fetchBattleLog(a.player_tag);
        rows.push(...rankedAttackRows({ playerTag: a.player_tag, thLevel: a.th_level, leagueTierId: a.league_tier_id }, battles ?? [], now));
        checked.push(a.player_tag);
      } catch (err) {
        console.error(`Battle log read failed for ${a.player_tag} (non-fatal):`, err);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  let stored = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const { data: inserted, error: insErr } = await supabase
      .from('ranked_attacks')
      .upsert(rows.slice(i, i + CHUNK), { onConflict: 'player_tag,battle_at,opponent_tag', ignoreDuplicates: true })
      .select('player_tag');
    if (insErr) throw insErr;
    stored += (inserted as unknown[] | null)?.length ?? 0;
  }
  // Stamped only after the rows landed: a failed write leaves the accounts due, and they are re-read.
  if (checked.length) {
    const { error: stampErr } = await supabase
      .from('player_accounts')
      .update({ battle_log_checked_at: now.toISOString() })
      .in('player_tag', checked);
    if (stampErr) throw stampErr;
  }
  return { checked: checked.length, stored, remaining: due.length - checked.length };
}
