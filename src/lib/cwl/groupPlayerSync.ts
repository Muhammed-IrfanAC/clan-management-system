import { supabase } from '@/lib/supabase';
import { fetchFromCoCOptional, fetchLeagueHistory, type CoCPlayer } from '@/lib/coc-api';
import { LEAGUE_TIER_ID_BASE } from './leagues';

/**
 * Read the profile of every player the OTHER clans of our CWL groups signed up (`cwl_group_players`,
 * migration 057): their TH, this week's Ranked tier and the finished weeks the API still serves. The
 * opponent model reads an attacker by TH and league, which for our own accounts the roster sync keeps
 * and for theirs only the profile has. A step of the full sync, after the CWL poll has stored each
 * group's signup lists.
 *
 * Two CoC calls a player, about 300 players a group, so it is bounded: only seasons still running,
 * only players not read in the last REFRESH_AFTER_MS (never-read first, then oldest), and only while
 * the deadline allows. Whatever is left is picked up by the next sync.
 */
const REFRESH_AFTER_MS = 24 * 60 * 60_000;
/**
 * Only groups the CWL poll has seen recently: live.ts rewrites a group's rows on every poll while the
 * league group is served, so older rows belong to a CWL that has ended (even if the season's status
 * has not been moved on yet).
 */
const GROUP_SEEN_WITHIN_MS = 2 * 24 * 60 * 60_000;
/** Players read at once, two calls each in turn: five at a time with both calls together drew 429s. */
const CONCURRENCY = 4;
/** Finished Ranked weeks kept per player, newest last. */
const HISTORY_WEEKS = 8;
/** Rows per read: a select returns at most 1000, and two seasons still open hold about 1600 players. */
const PAGE = 1000;

type Result = { read: number; remaining: number };
const NOTHING: Result = { read: 0, remaining: 0 };

/** When each stored player of these seasons was last read, keyed `season:tag`. */
async function loadReadAt(seasonIds: readonly string[]): Promise<Map<string, string>> {
  const readAt = new Map<string, string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('cwl_group_players')
      .select('season_id, player_tag, fetched_at')
      .in('season_id', seasonIds as string[])
      .order('season_id')
      .order('player_tag')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data as { season_id: string; player_tag: string; fetched_at: string }[] | null) || [];
    for (const r of rows) readAt.set(`${r.season_id}:${r.player_tag}`, r.fetched_at);
    if (rows.length < PAGE) return readAt;
  }
}

export async function syncGroupPlayers(opts: { deadline: number }): Promise<Result> {
  const { data: seasons, error: seasonErr } = await supabase.from('cwl_seasons').select('id').neq('status', 'completed');
  if (seasonErr) throw seasonErr;
  const seasonIds = (seasons || []).map((s) => s.id as string);
  if (seasonIds.length === 0) return NOTHING;

  const { data: clans, error: clanErr } = await supabase
    .from('cwl_group_clans')
    .select('season_id, opponent_tag, members')
    .in('season_id', seasonIds)
    .eq('is_own', false)
    .gte('polled_at', new Date(Date.now() - GROUP_SEEN_WITHIN_MS).toISOString());
  if (clanErr) throw clanErr;
  // A clan in two family clans' groups is listed twice; one read serves both.
  const wanted = new Map<string, { seasonId: string; tag: string; clanTag: string }>();
  for (const c of (clans as { season_id: string; opponent_tag: string; members: { tag: string }[] }[]) || []) {
    for (const m of c.members) wanted.set(`${c.season_id}:${m.tag}`, { seasonId: c.season_id, tag: m.tag, clanTag: c.opponent_tag });
  }
  if (wanted.size === 0) return NOTHING;

  const readAt = await loadReadAt(seasonIds);
  const staleBefore = Date.now() - REFRESH_AFTER_MS;
  const due = [...wanted.entries()]
    .filter(([key]) => {
      const at = readAt.get(key);
      return !at || new Date(at).getTime() < staleBefore;
    })
    .sort(([a], [b]) => (readAt.get(a) ?? '').localeCompare(readAt.get(b) ?? ''))
    .map(([, v]) => v);

  const rows: Record<string, unknown>[] = [];
  let next = 0;
  const worker = async () => {
    while (next < due.length && Date.now() < opts.deadline) {
      const p = due[next++];
      try {
        const player = await fetchFromCoCOptional<CoCPlayer>(`/players/${encodeURIComponent(p.tag)}`);
        if (!player) continue;
        const history = await fetchLeagueHistory(p.tag);
        rows.push({
          season_id: p.seasonId,
          player_tag: p.tag,
          clan_tag: p.clanTag,
          name: player.name,
          th_level: player.townHallLevel,
          league_tier_id: player.leagueTier?.id ?? null,
          league_history: (history ?? [])
            .slice(-HISTORY_WEEKS)
            .map((w) => ({ season: w.leagueSeasonId, tier: w.leagueTierId - LEAGUE_TIER_ID_BASE })),
          war_stars: player.warStars ?? null,
          fetched_at: new Date().toISOString(),
        });
      } catch (err) {
        console.error(`CWL group player read failed for ${p.tag} (non-fatal):`, err);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await supabase.from('cwl_group_players').upsert(rows.slice(i, i + 200), { onConflict: 'season_id,player_tag' });
    if (error) throw error;
  }
  return { read: rows.length, remaining: due.length - rows.length };
}
