/**
 * The Strength history for the page (server-only): the stored rating days on the current model, every
 * account's recent strength for the Trend column, and one account's strength for its chart. The days
 * and how they are kept on one model: strengthHistory.ts and ratingSnapshotSync.ts.
 */
import { supabase } from '@/lib/supabase';
import { RATING_MODEL } from './attackModel';
import type { SkillCuts } from './familyStrength';
import { ratingDay } from './ratingDay';
import { accountSeries, daysBefore, HISTORY_DAYS, skillSeries, TREND_DAYS, type HistoryDay, type HistoryRow, type StrengthPoint } from './strengthHistory';

const PAGE = 1000;
/** Tags per `in` filter, which keeps the request URL short. */
const TAG_CHUNK = 150;

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The stored days of the last HISTORY_DAYS (today included) on the current model, oldest first. */
export async function loadHistoryDays(now = Date.now()): Promise<HistoryDay[]> {
  const { day } = ratingDay(now);
  const first = daysBefore(day, HISTORY_DAYS - 1).at(-1) ?? day;
  const { data, error } = await supabase.from('cwl_rating_snapshot_days').select('day, model, cuts').gte('day', first).order('day');
  if (error) throw error;
  return ((data as { day: string; model: string | null; cuts: SkillCuts | null }[]) || [])
    .filter((d) => d.model === RATING_MODEL)
    .map((d) => ({ day: d.day, cuts: d.cuts && num(d.cuts.goatFrom) && num(d.cuts.strongFrom) && num(d.cuts.mediumFrom) ? d.cuts : null }));
}

async function readRows(tags: readonly string[], firstDay: string): Promise<HistoryRow[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < tags.length; i += TAG_CHUNK) chunks.push(tags.slice(i, i + TAG_CHUNK));
  return (await Promise.all(chunks.map((chunk) => readChunk(chunk, firstDay)))).flat();
}

async function readChunk(tags: readonly string[], firstDay: string): Promise<HistoryRow[]> {
  const out: HistoryRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('cwl_rating_snapshots')
      .select('day, player_tag, skill, rank')
      .in('player_tag', tags as string[])
      .gte('day', firstDay)
      .order('day')
      .order('player_tag')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data as HistoryRow[]) || [];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

/** The Trend column: every one of these accounts' strength on each stored day of the last TREND_DAYS. */
export async function loadTrends(tags: readonly string[]): Promise<{ days: string[]; skills: Record<string, (number | null)[]> }> {
  const days = (await loadHistoryDays()).slice(-TREND_DAYS);
  if (!days.length || !tags.length) return { days: [], skills: {} };
  const rows = await readRows(tags, days[0].day);
  return { days: days.map((d) => d.day), skills: Object.fromEntries(skillSeries(tags, days, rows)) };
}

/** One account's strength, rank and label on every stored day, with each day's label cut-offs. */
export async function loadAccountStrengthHistory(tag: string): Promise<{ days: HistoryDay[]; points: StrengthPoint[] }> {
  const days = await loadHistoryDays();
  if (!days.length) return { days, points: [] };
  const rows = await readRows([tag], days[0].day);
  return { days, points: accountSeries(tag, days, rows) };
}
