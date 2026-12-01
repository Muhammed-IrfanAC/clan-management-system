import { NextResponse, NextRequest } from 'next/server';
import { authorizeActive } from '@/lib/auth-server';
import { loadFamilyStrength } from '@/lib/cwl/familyStrengthLoad';
import { refreshWarPreferencesFor } from '@/lib/cwl/warPreferenceSync';

export const maxDuration = 60;

/** How long one request may spend reading profiles; whatever is left, the next click (or sync) reads. */
const BUDGET_MS = 40_000;
/** A preference read this recently is not read again. */
const FRESH_FOR_MS = 5 * 60_000;

/**
 * Re-read the in-game war preference of everyone in the draft pool now (the family ranking: active
 * accounts plus away ones still warring with us), so a player who just opted out drops out of the
 * draft without waiting for the sync. Returns { checked, out, remaining }.
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await authorizeActive(request);
    if (auth.error) return auth.error;
    const { accounts } = await loadFamilyStrength();
    const result = await refreshWarPreferencesFor(accounts.map((a) => a.playerTag), { deadline: Date.now() + BUDGET_MS, freshForMs: FRESH_FOR_MS });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error) }, { status: 500 });
  }
}
