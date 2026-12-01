import { NextResponse, NextRequest } from 'next/server';
import { authorizeActiveView } from '@/lib/auth-server';
import { loadDraft } from '@/lib/cwl/draftLoad';

/**
 * The CWL roster draft for one season (`?season=`): the season's clans in priority order, the ranked
 * pool with its elder / strike / unlinked / flag markers, and who is crossed out so far. The draft
 * itself (draft.ts) runs in the browser, so crossing someone out re-fills the lists instantly.
 */
export async function GET(request: NextRequest) {
  try {
    const seasonId = request.nextUrl.searchParams.get('season');
    if (!seasonId) return NextResponse.json({ error: 'season is required' }, { status: 400 });
    const view = await authorizeActiveView(request, async () => NextResponse.json(await loadDraft(seasonId)));
    return view.error ?? view.data;
  } catch (error) {
    console.error('API CWL Draft View Error:', error);
    return NextResponse.json({ error: 'Failed to load the draft' }, { status: 500 });
  }
}
