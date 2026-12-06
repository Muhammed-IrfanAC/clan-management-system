import { NextResponse, NextRequest } from 'next/server';
import { authorizeActiveView } from '@/lib/auth-server';
import { loadAccountStrengthHistory } from '@/lib/cwl/strengthHistoryLoad';

/**
 * One account's strength over the stored rating days (`?tag=`), for the Strength page's account
 * chart: each day's strength, family rank and label, and the label cut-offs it was ranked with.
 */
export async function GET(request: NextRequest) {
  const tag = request.nextUrl.searchParams.get('tag')?.trim();
  if (!tag) return NextResponse.json({ error: 'tag is required' }, { status: 400 });
  try {
    const view = await authorizeActiveView(request, () => loadAccountStrengthHistory(tag));
    return view.error ?? NextResponse.json(view.data);
  } catch (error) {
    console.error('API Strength History Error:', error);
    return NextResponse.json({ error: 'Failed to load strength history' }, { status: 500 });
  }
}
