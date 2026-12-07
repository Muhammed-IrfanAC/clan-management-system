import { NextResponse, NextRequest } from 'next/server';
import { authorizeActive } from '@/lib/auth-server';
import { postIngameMessages, previewIngameMessages } from '@/lib/cwl/ingamePostNotify';

/**
 * The attack groups as in-game chat messages, posted to the leadership channel for copying.
 *
 * GET  ?clanId=&limit= — preview: the exact messages POST would send. Sends nothing.
 * POST { clanId, limit } — post them (a header, then one Discord message per in-game message).
 */
function failure(error: unknown) {
  return NextResponse.json({ error: error instanceof Error ? error.message : 'Request failed' }, { status: 500 });
}

function readLimit(raw: unknown): number | undefined {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const auth = await authorizeActive(request);
    if (auth.error) return auth.error;

    const clanId = request.nextUrl.searchParams.get('clanId');
    if (!clanId) return NextResponse.json({ error: 'clanId is required' }, { status: 400 });
    return NextResponse.json({ preview: await previewIngameMessages(id, clanId, readLimit(request.nextUrl.searchParams.get('limit'))) });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const auth = await authorizeActive(request);
    if (auth.error) return auth.error;

    const body = await request.json().catch(() => ({}));
    if (typeof body?.clanId !== 'string' || !body.clanId) {
      return NextResponse.json({ error: 'clanId is required' }, { status: 400 });
    }
    const result = await postIngameMessages(id, body.clanId, readLimit(body.limit));
    if (result.total === 0) return NextResponse.json({ error: result.reason ?? 'Nothing to post' }, { status: 409 });
    if (result.sent < result.total) {
      return NextResponse.json(
        { error: `Discord accepted ${result.sent} of ${result.total} messages — check the leadership channel and post again` },
        { status: 502 },
      );
    }
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return failure(error);
  }
}
