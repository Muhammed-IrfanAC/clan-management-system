import { NextResponse, NextRequest } from 'next/server';
import { authorizeActive } from '@/lib/auth-server';
import { applyDraft } from '@/lib/cwl/draftLoad';
import { supabase } from '@/lib/supabase';

/**
 * Write the season's roster from the draft. Body: { sizes, opponentsFrom, miniFrom } (DraftSettings) — how many
 * each clan takes and whose opponents it expects, as set on the draft page. The draft is recomputed
 * here from the stored cross-outs, so what is written is what the page showed for those settings.
 *
 * DESTRUCTIVE like a re-allocation: every allocation row (and pending transfer) is replaced. The page
 * confirms before calling this.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const auth = await authorizeActive(request);
    if (auth.error) return auth.error;
    // Forming rosters only: once sign-up has happened the board follows the in-game signup list, and
    // replacing it would wipe a running or finished season's allocations.
    const { data: season, error: seasonErr } = await supabase.from('cwl_seasons').select('status').eq('id', id).single();
    if (seasonErr) throw seasonErr;
    if (!['planning', 'transfers_pending'].includes(season.status)) {
      return NextResponse.json({ error: 'The draft can only be applied while the season is in planning or transfers.' }, { status: 409 });
    }
    const { sizes, opponentsFrom, miniFrom } = await request.json();
    const record = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    const result = await applyDraft(id, {
      sizes: record(sizes) as Record<string, number>,
      opponentsFrom: record(opponentsFrom) as Record<string, string>,
      miniFrom: typeof miniFrom === 'string' ? miniFrom : undefined,
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error) }, { status: 500 });
  }
}
