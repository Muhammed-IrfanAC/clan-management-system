import { NextResponse, NextRequest } from 'next/server';
import { supabase } from '@/lib/supabase';
import { authorizeActive } from '@/lib/auth-server';
import { isTargeting } from '@/lib/cwl/attackGroups';

/**
 * How one clan assigns targets this season: mirror hits, or attack groups of five.
 *
 * PATCH { clanId, targeting: 'mirror' | 'groups' }
 *
 * Per clan per season (`cwl_season_clans.targeting`), so one clan can try groups while another stays
 * on mirror. It changes how the next war is ARRANGED — the groups table on the planner page and in
 * the Discord lineup post — not who plays it. Gated like every other CWL route.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id: seasonId } = await params;
    const auth = await authorizeActive(request);
    if (auth.error) return auth.error;

    const body = await request.json().catch(() => ({}));
    if (typeof body?.clanId !== 'string' || !body.clanId) {
      return NextResponse.json({ error: 'clanId is required' }, { status: 400 });
    }
    if (!isTargeting(body.targeting)) {
      return NextResponse.json({ error: "targeting must be 'mirror' or 'groups'" }, { status: 400 });
    }

    const { data, error } = await supabase
      .from('cwl_season_clans')
      .update({ targeting: body.targeting })
      .eq('season_id', seasonId)
      .eq('clan_id', body.clanId)
      .select('clan_id, targeting');
    if (error) throw error;
    if (!data?.length) return NextResponse.json({ error: 'That clan is not part of this season' }, { status: 404 });

    return NextResponse.json({ success: true, targeting: body.targeting });
  } catch (error) {
    console.error('API CWL Targeting Error:', error);
    return NextResponse.json({ error: 'Could not change how targets are assigned' }, { status: 500 });
  }
}
