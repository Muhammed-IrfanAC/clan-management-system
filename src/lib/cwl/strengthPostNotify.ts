/**
 * DB/send half of the daily strength post (`strengthPost.ts`), run as a step of the full sync.
 *
 * Once per rating day, the first sync from 07:00 UTC posts the family ranking to the strength channel
 * (`discord_strength_channel_id`; blank = off). It reads the day's stored 06:00 snapshot, so the post is
 * the ranking the Strength page opened the day with, whenever the sync runs — and it waits for that
 * snapshot: no row for the day on the current model means no post yet.
 *
 * `cwl_rating_snapshot_days.strength_posted_at` (migration 058) is claimed before sending. The claim is
 * released only when nothing was sent at all: once a first message is out, a retry would repeat it, so
 * a list cut short by a Discord failure stays short for that day.
 *
 * `buildLatestStrengthPost` is the same post on demand, for the `/strength` command. Server-only.
 */
import { supabase } from '@/lib/supabase';
import { postDiscordMessage, strengthDestination } from '@/lib/discord';
import type { DiscordMessage } from '@/lib/discord/types';
import { RATING_MODEL } from './attackModel';
import { ratingDay } from './ratingDay';
import { daysBefore } from './strengthHistory';
import { renderStrengthPost, type StrengthPostRow } from './strengthPost';

/** How long after the 06:00 UTC ratings the post goes out: 07:00 UTC. */
export const POST_DELAY_MS = 60 * 60_000;
/** Tags per `in` filter, which keeps the request URL short. */
const TAG_CHUNK = 150;

export type StrengthPostResult = { day: string; outcome: 'sent' | 'partial' | 'empty' | 'send_failed'; accounts: number };

async function loadRows(day: string): Promise<StrengthPostRow[]> {
  const [yesterday] = daysBefore(day, 1);
  const [today, before, beforeDay] = await Promise.all([
    supabase.from('cwl_rating_snapshots').select('player_tag, th_level, skill, rank').eq('day', day).not('rank', 'is', null).order('rank'),
    supabase.from('cwl_rating_snapshots').select('player_tag, skill').eq('day', yesterday).not('rank', 'is', null),
    supabase.from('cwl_rating_snapshot_days').select('model').eq('day', yesterday).maybeSingle(),
  ]);
  for (const res of [today, before, beforeDay]) if (res.error) throw res.error;
  const ranked = (today.data as { player_tag: string; th_level: number | null; skill: number; rank: number }[] | null) || [];
  // A day another model computed is on another scale: no change is better than a made-up one.
  const comparable = (beforeDay.data as { model: string | null } | null)?.model === RATING_MODEL;
  const skillBefore = new Map(comparable ? ((before.data as { player_tag: string; skill: number }[] | null) || []).map((r) => [r.player_tag, r.skill] as const) : []);

  const accounts = new Map<string, { name: string; away: boolean }>();
  for (let i = 0; i < ranked.length; i += TAG_CHUNK) {
    const { data, error } = await supabase
      .from('player_accounts')
      .select('player_tag, in_game_name, status')
      .in('player_tag', ranked.slice(i, i + TAG_CHUNK).map((r) => r.player_tag));
    if (error) throw error;
    for (const a of (data as { player_tag: string; in_game_name: string | null; status: string | null }[] | null) || []) {
      accounts.set(a.player_tag, { name: a.in_game_name || a.player_tag, away: a.status !== 'active' });
    }
  }
  return ranked.map((r) => ({
    rank: r.rank,
    name: accounts.get(r.player_tag)?.name ?? r.player_tag,
    thLevel: r.th_level,
    skill: r.skill,
    before: skillBefore.get(r.player_tag) ?? null,
    away: accounts.get(r.player_tag)?.away ?? false,
  }));
}

/**
 * The ranking as it stands now: the latest stored day on the current model, which before a morning's
 * ratings are in is yesterday's (the post says as of when). Empty when none is stored.
 */
export async function buildLatestStrengthPost(): Promise<DiscordMessage[]> {
  const { data, error } = await supabase
    .from('cwl_rating_snapshot_days')
    .select('day, as_of')
    .eq('model', RATING_MODEL)
    .order('day', { ascending: false })
    .limit(1);
  if (error) throw error;
  const latest = (data as { day: string; as_of: string }[] | null)?.[0];
  return latest ? renderStrengthPost({ asOf: latest.as_of, rows: await loadRows(latest.day) }) : [];
}

async function release(day: string) {
  const { error } = await supabase.from('cwl_rating_snapshot_days').update({ strength_posted_at: null }).eq('day', day);
  if (error) console.error('Strength post: releasing claim failed (no post today):', error);
}

/** Post the day's ranking if it is due and has not gone out. Null when there was nothing to do. */
export async function postDailyStrength(opts: { now?: number; deadline?: number } = {}): Promise<StrengthPostResult | null> {
  const now = opts.now ?? Date.now();
  if (opts.deadline != null && now >= opts.deadline) return null;
  const { day, asOf } = ratingDay(now);
  if (now < asOf + POST_DELAY_MS) return null;
  const destination = await strengthDestination();
  if (!destination) return null;

  const { data: claimed, error } = await supabase
    .from('cwl_rating_snapshot_days')
    .update({ strength_posted_at: new Date(now).toISOString() })
    .eq('day', day)
    .eq('model', RATING_MODEL)
    .is('strength_posted_at', null)
    .select('day');
  if (error) throw error;
  if (!claimed?.length) return null; // posted already, or the day's ratings are not stored yet

  let sent = 0;
  try {
    const rows = await loadRows(day);
    const messages = renderStrengthPost({ asOf: new Date(asOf).toISOString(), rows });
    for (const message of messages) {
      if (!(await postDiscordMessage(message, destination))) break;
      sent++;
    }
    if (messages.length === 0) return { day, outcome: 'empty', accounts: 0 };
    if (sent === 0) await release(day);
    return { day, outcome: sent === 0 ? 'send_failed' : sent < messages.length ? 'partial' : 'sent', accounts: rows.length };
  } catch (err) {
    if (sent === 0) await release(day);
    throw err;
  }
}
