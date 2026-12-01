import { supabase } from '@/lib/supabase';
import { fetchFromCoCOptional, type CoCPlayer } from '@/lib/coc-api';

/**
 * Refresh the in-game war preference ("in" | "out", migration 047) — a step of the full sync, after the
 * CWL poll has stored each clan's signup list (`cwl_group_clans.is_own`). Two sets of accounts:
 * - every account signed into a CWL season that is still running (the war planner's next-war opt-out);
 * - while a season is being drafted (`planning` / `transfers_pending`), every active family account:
 *   leadership asks those who do not want to play CWL to opt out in game, and the draft ignores them.
 *
 * The preference is only on the per-player profile, one CoC call per account, so the refresh is
 * bounded three ways: only those accounts, only ones not checked in the last REFRESH_AFTER_MS (oldest
 * first), and only while the deadline allows. Whatever is left is picked up by the next sync. Accounts
 * we have no row for (signed up, then left the clan before we ever synced them) are skipped — there is
 * nowhere to store it, and they are gone anyway.
 *
 * Writes touch only the two preference columns, in one grouped UPDATE per value — never an upsert,
 * which could write the rest of the row.
 */
const REFRESH_AFTER_MS = 10 * 60_000;
const CONCURRENCY = 5;

type RefreshResult = { checked: number; out: number; remaining: number };
const NOTHING: RefreshResult = { checked: 0, out: 0, remaining: 0 };

export async function refreshWarPreferences(opts: { deadline: number }): Promise<RefreshResult> {
  const { data: seasons, error: seasonErr } = await supabase.from('cwl_seasons').select('id, status').neq('status', 'completed');
  if (seasonErr) throw seasonErr;
  const seasonIds = (seasons || []).map((s) => s.id as string);
  if (seasonIds.length === 0) return NOTHING;

  const { data: signups, error: signupErr } = await supabase
    .from('cwl_group_clans')
    .select('members')
    .in('season_id', seasonIds)
    .eq('is_own', true);
  if (signupErr) throw signupErr;
  const tags = new Set(((signups as { members: { tag: string }[] }[]) || []).flatMap((s) => s.members.map((m) => m.tag)));

  if ((seasons || []).some((s) => s.status === 'planning' || s.status === 'transfers_pending')) {
    const { data: active, error } = await supabase.from('player_accounts').select('player_tag').eq('status', 'active');
    if (error) throw error;
    for (const a of (active as { player_tag: string }[]) || []) tags.add(a.player_tag);
  }
  return refreshWarPreferencesFor([...tags], { deadline: opts.deadline });
}

/** Re-read the war preference of these accounts (those not read in the last `freshForMs`, oldest first). */
export async function refreshWarPreferencesFor(tags: string[], opts: { deadline: number; freshForMs?: number }): Promise<RefreshResult> {
  if (tags.length === 0) return NOTHING;
  const accounts: { player_tag: string; war_preference_checked_at: string | null }[] = [];
  for (let i = 0; i < tags.length; i += 200) {
    const { data, error: accErr } = await supabase
      .from('player_accounts')
      .select('player_tag, war_preference_checked_at')
      .in('player_tag', tags.slice(i, i + 200));
    if (accErr) throw accErr;
    accounts.push(...((data as typeof accounts) || []));
  }

  const staleBefore = Date.now() - (opts.freshForMs ?? REFRESH_AFTER_MS);
  const due = accounts
    .filter((a) => !a.war_preference_checked_at || new Date(a.war_preference_checked_at).getTime() < staleBefore)
    .sort((a, b) => (a.war_preference_checked_at ?? '').localeCompare(b.war_preference_checked_at ?? ''))
    .map((a) => a.player_tag);

  const results = new Map<string, 'in' | 'out'>();
  let next = 0;
  const worker = async () => {
    while (next < due.length && Date.now() < opts.deadline) {
      const tag = due[next++];
      try {
        const player = await fetchFromCoCOptional<CoCPlayer>(`/players/${encodeURIComponent(tag)}`);
        if (player?.warPreference === 'in' || player?.warPreference === 'out') results.set(tag, player.warPreference);
      } catch (err) {
        console.error(`War preference read failed for ${tag} (non-fatal):`, err);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  const checkedAt = new Date().toISOString();
  for (const pref of ['in', 'out'] as const) {
    const group = [...results].filter(([, p]) => p === pref).map(([tag]) => tag);
    if (group.length === 0) continue;
    const { error } = await supabase
      .from('player_accounts')
      .update({ war_preference: pref, war_preference_checked_at: checkedAt })
      .in('player_tag', group);
    if (error) throw error;
  }

  return {
    checked: results.size,
    out: [...results.values()].filter((p) => p === 'out').length,
    remaining: due.length - results.size,
  };
}
