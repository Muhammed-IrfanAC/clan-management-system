/**
 * The Strength history (pure): which past rating days to fill, what each account's TH and league were
 * on one of them, and the series the Strength page draws.
 *
 * Every rating day is stored with the strength, rank, TH and league it was computed from (migration
 * 055) and with the model that computed it (attackModel RATING_MODEL). A day an older model computed is
 * recomputed by the sync (ratingSnapshotSync.ts), so the history is drawn on one model. A family rank
 * chart was tried and dropped (2026-12-06): neighbouring accounts are 0.02–0.05 apart while a rating
 * moves about 0.08 a day, so ranks swap constantly; the page shows strength instead. A past day is
 * recomputed for the accounts on today's ranking, each at the TH and league it held that week.
 */
import type { SkillTier, WeekStanding } from './attackModel';
import { skillTier, type SkillCuts } from './familyStrength';
import { lastEndedWeek } from '@/lib/warStats/rankedWeek';

/** How many rating days back the history reaches, and is kept on the current model. */
export const HISTORY_DAYS = 60;
/** How many past days the sync recomputes per pass, and the time it may spend on them. */
export const BACKFILL_DAYS_PER_PASS = 5;
export const BACKFILL_BUDGET_MS = 8_000;
/** How many days the table's Trend column covers. */
export const TREND_DAYS = 30;
/** A change smaller than this reads as flat (no colour). */
export const TREND_FLAT = 0.05;

const DAY_MS = 86_400_000;

/** The `n` rating days before `day` (`YYYY-MM-DD`), newest first; `day` itself is not included. */
export function daysBefore(day: string, n: number): string[] {
  const t = Date.parse(`${day}T00:00:00Z`);
  return Array.from({ length: n }, (_, i) => new Date(t - (i + 1) * DAY_MS).toISOString().slice(0, 10));
}

/**
 * Each account as it was in the Ranked week `asOf` falls in: its league and TH from that week's kept
 * standing (ranked_league_weeks books each week to the TH held for most of its wars). A week the
 * account has no standing for keeps the latest one before it — a league holds until the next reset;
 * the current week (or an account with no weeks) keeps today's values.
 */
export function accountsAsOf<T extends { playerTag: string; thLevel: number; leagueTier: number | null }>(
  accounts: readonly T[],
  weeks: ReadonlyMap<string, readonly WeekStanding[]>,
  asOf: number,
  now: number,
): T[] {
  const week = lastEndedWeek(new Date(asOf)).end.getTime();
  const currentWeek = lastEndedWeek(new Date(now)).end.getTime();
  if (week >= currentWeek) return accounts.map((a) => ({ ...a }));
  return accounts.map((a) => {
    const standing = [...(weeks.get(a.playerTag) ?? [])].filter((w) => w.weekStart <= week).sort((x, y) => y.weekStart - x.weekStart)[0];
    if (!standing) return { ...a };
    return { ...a, leagueTier: standing.tier, thLevel: Math.min(standing.th, a.thLevel || standing.th) };
  });
}

/** One account's point on one day; null where it was not ranked (or not stored) that day. */
export interface StrengthPoint {
  day: string;
  skill: number | null;
  rank: number | null;
  tier: SkillTier | null;
}

/** A stored day: its label cut-offs (null for a day stored before migration 055). */
export interface HistoryDay {
  day: string;
  cuts: SkillCuts | null;
}

/** A stored snapshot row as the history reads it. */
export interface HistoryRow {
  day: string;
  player_tag: string;
  skill: number | null;
  rank: number | null;
}

/** One account's series over `days` (oldest first), labelled with each day's own cut-offs. */
export function accountSeries(tag: string, days: readonly HistoryDay[], rows: readonly HistoryRow[]): StrengthPoint[] {
  const byDay = new Map(rows.filter((r) => r.player_tag === tag).map((r) => [r.day, r] as const));
  return days.map(({ day, cuts }) => {
    const r = byDay.get(day);
    const skill = r?.skill ?? null;
    return { day, skill, rank: r?.rank ?? null, tier: skill != null && cuts ? skillTier(skill, cuts) : null };
  });
}

/** Each of `tags`' strength on every day (oldest first), for the Trend column. */
export function skillSeries(tags: readonly string[], days: readonly HistoryDay[], rows: readonly HistoryRow[]): Map<string, (number | null)[]> {
  const at = new Map(rows.map((r) => [`${r.player_tag}|${r.day}`, r.skill] as const));
  return new Map(tags.map((tag) => [tag, days.map(({ day }) => at.get(`${tag}|${day}`) ?? null)] as const));
}

/** The change over a series: its last stored value minus its first; null with fewer than two. */
export function trendChange(values: readonly (number | null)[]): number | null {
  const shown = values.filter((v): v is number => v != null);
  return shown.length < 2 ? null : shown[shown.length - 1] - shown[0];
}
