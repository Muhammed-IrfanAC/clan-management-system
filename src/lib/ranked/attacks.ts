/**
 * Ranked League attacks from a battle log, as `ranked_attacks` rows (migration 049) — PURE.
 *
 * The battle log mixes Ranked and multiplayer battles, attacks and defences; only Ranked attacks are
 * kept. It does not carry the attacker's TH or league, so both come from the account as synced now:
 * the TH is right unless the account upgraded within the log's few days, and the league tier is
 * recorded only for battles in the CURRENT Ranked week — a battle from before the Monday reset was
 * fought in a tier the account may no longer hold, so it is stored without one rather than with a
 * wrong one.
 *
 * Two flaws of the battle log shape what is stored (found 2026-12-06):
 * - `opponentTownHallLevel` is ONE LEVEL LOW (57 of 60 opponents checked against their profiles; no
 *   log ever shows a TH19). The raw value is kept as `opponent_th_api` and the table derives
 *   `opponent_th` = raw + 1 (migration 054), so a correction lives in one place.
 * - The log holds only the RANKED_LOG_CAP most recent Ranked attacks, however far back the rest of it
 *   reaches. A league that allows more attacks a week (Electro 31 and up: 18, 24, 30, Legend I
 *   unlimited) played in one sitting loses its first ones unless the log is read mid-session, which is
 *   what `rankedRefreshAfterMs` is for.
 */
import type { CoCBattle } from '@/lib/coc-api';
import { parseCoCTime } from '@/lib/cocTime';
import { lastEndedWeek } from '@/lib/warStats/rankedWeek';
import { LEAGUE_TIER_ID_BASE } from '@/lib/cwl/leagues';

/** How many Ranked attacks the battle log keeps, newest first (a week's 17th pushes out the 1st). */
export const RANKED_LOG_CAP = 16;
/** The lowest tier (Electro 31) whose weekly attack allowance (18) exceeds RANKED_LOG_CAP. */
export const OVER_CAP_TIER = 31;
/** Re-read interval for an account whose week can overflow the log: 16 attacks take ~45 minutes. */
export const OVER_CAP_REFRESH_MS = 30 * 60_000;
/** Re-read interval for everyone else: the log reaches back as little as 40 hours. */
export const REFRESH_AFTER_MS = 6 * 60 * 60_000;

/**
 * How stale an account's battle-log read may get before sync re-reads it. Its week fits the log when
 * its league allows at most RANKED_LOG_CAP attacks, so a read every few hours keeps everything; above
 * that, a sitting of 18 attacks would push the first two out between reads.
 */
export function rankedRefreshAfterMs(leagueTierId: number | null): number {
  const tier = leagueTierId == null ? null : leagueTierId - LEAGUE_TIER_ID_BASE;
  return tier != null && tier >= OVER_CAP_TIER ? OVER_CAP_REFRESH_MS : REFRESH_AFTER_MS;
}

export interface RankedAttackRow {
  player_tag: string;
  battle_at: string;
  opponent_tag: string;
  opponent_name: string | null;
  /** The log's opponent TH, one level low; the table derives the real `opponent_th`. */
  opponent_th_api: number | null;
  attacker_th: number | null;
  attacker_league_tier_id: number | null;
  stars: number;
  destruction: number;
  duration_seconds: number | null;
  army_share_code: string | null;
}

export function rankedAttackRows(
  account: { playerTag: string; thLevel: number | null; leagueTierId: number | null },
  battles: readonly CoCBattle[],
  now: Date,
): RankedAttackRow[] {
  const weekStart = lastEndedWeek(now).end.getTime();
  const rows: RankedAttackRow[] = [];
  for (const b of battles) {
    if (b.battleType !== 'ranked' || !b.attack || !b.opponentPlayerTag) continue;
    const at = parseCoCTime(b.battleTimestamp);
    if (!at) continue;
    rows.push({
      player_tag: account.playerTag,
      battle_at: at,
      opponent_tag: b.opponentPlayerTag,
      opponent_name: b.opponentName ?? null,
      opponent_th_api: b.opponentTownHallLevel ?? null,
      attacker_th: account.thLevel,
      attacker_league_tier_id: Date.parse(at) >= weekStart ? account.leagueTierId : null,
      stars: b.stars,
      destruction: b.destructionPercentage,
      duration_seconds: b.battleTime ?? null,
      army_share_code: b.armyShareCode ?? null,
    });
  }
  return rows;
}
