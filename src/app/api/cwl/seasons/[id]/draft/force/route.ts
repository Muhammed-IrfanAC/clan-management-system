import { NextResponse, NextRequest } from 'next/server';
import { supabase } from '@/lib/supabase';
import { authorizeActive } from '@/lib/auth-server';

/**
 * Force an account into one clan of the season's draft, or release it. Body: { playerTag, clanId }
 * (`clanId: null` releases). A forced account takes a lineup place in that clan whatever the ranking
 * says, and no other clan drafts it (draft.ts). Stored in `cwl_draft_overrides` (kind `force`), which
 * only the draft reads; Apply writes the result into the roster.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const auth = await authorizeActive(request);
    if (auth.error) return auth.error;
    const { playerTag, clanId } = await request.json();
    if (typeof playerTag !== 'string' || (clanId !== null && typeof clanId !== 'string')) {
      return NextResponse.json({ error: 'playerTag and clanId (a clan id, or null to release) are required' }, { status: 400 });
    }
    if (clanId) {
      const { data: inSeason, error: clanErr } = await supabase.from('cwl_season_clans').select('clan_id').eq('season_id', id).eq('clan_id', clanId).maybeSingle();
      if (clanErr) throw clanErr;
      if (!inSeason) return NextResponse.json({ error: 'That clan is not in this season' }, { status: 400 });
      const { error } = await supabase
        .from('cwl_draft_overrides')
        .upsert({ season_id: id, player_account_tag: playerTag, kind: 'force', clan_id: clanId, created_by: auth.actorTag }, { onConflict: 'season_id,player_account_tag,kind' });
      if (error) throw error;
    } else {
      const { error } = await supabase.from('cwl_draft_overrides').delete().eq('season_id', id).eq('player_account_tag', playerTag).eq('kind', 'force');
      if (error) throw error;
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error) }, { status: 500 });
  }
}
