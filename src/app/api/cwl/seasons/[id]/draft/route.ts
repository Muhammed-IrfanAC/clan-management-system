import { NextResponse, NextRequest } from 'next/server';
import { supabase } from '@/lib/supabase';
import { authorizeActive } from '@/lib/auth-server';

/**
 * Cross an account out of the season's draft, or bring it back.
 * Body: { playerTag, crossed, scope: 'main' | 'season', reason? }.
 *
 * Two steps (draft.ts):
 * - `main`: not in the main clans (9.0, 9.1) — the account may still play in a mini clan. Only the draft
 *   reads it (`cwl_draft_overrides` kind `not_main`, migration 052).
 * - `season`: out of CWL this season, stored as a season opt-out (`cwl_season_optouts`), which the
 *   allocation engine, the roster board and the war planner already honour.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const auth = await authorizeActive(request);
    if (auth.error) return auth.error;
    const { playerTag, crossed, scope = 'season', reason } = await request.json();
    if (typeof playerTag !== 'string' || typeof crossed !== 'boolean' || (scope !== 'main' && scope !== 'season')) {
      return NextResponse.json({ error: "playerTag, crossed and scope ('main' or 'season') are required" }, { status: 400 });
    }
    if (scope === 'main') {
      const { error } = crossed
        ? await supabase
            .from('cwl_draft_overrides')
            .upsert({ season_id: id, player_account_tag: playerTag, kind: 'not_main', clan_id: null, created_by: auth.actorTag }, { onConflict: 'season_id,player_account_tag,kind' })
        : await supabase.from('cwl_draft_overrides').delete().eq('season_id', id).eq('player_account_tag', playerTag).eq('kind', 'not_main');
      if (error) throw error;
    } else if (crossed) {
      const { error } = await supabase
        .from('cwl_season_optouts')
        .upsert(
          { season_id: id, player_account_tag: playerTag, reason: typeof reason === 'string' && reason.trim() ? reason.trim() : 'Crossed out in the draft', created_by: auth.actorTag },
          { onConflict: 'season_id,player_account_tag' },
        );
      if (error) throw error;
    } else {
      const { error } = await supabase.from('cwl_season_optouts').delete().eq('season_id', id).eq('player_account_tag', playerTag);
      if (error) throw error;
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error) }, { status: 500 });
  }
}
