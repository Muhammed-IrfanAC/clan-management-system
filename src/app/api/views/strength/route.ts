import { NextResponse, NextRequest } from 'next/server';
import { authorizeActiveView } from '@/lib/auth-server';
import { loadFamilyStrength } from '@/lib/cwl/familyStrengthLoad';
import { loadTrends } from '@/lib/cwl/strengthHistoryLoad';

/**
 * The Strength page: every active family account ranked by the attack model (familyStrength.ts),
 * with its label, strength and its CWL, regular-war and Ranked records, plus each account's strength
 * over the last TREND_DAYS stored days for the Trend column. Read-only; the live role check runs
 * alongside the read (see authorizeActiveView).
 */
export async function GET(request: NextRequest) {
  try {
    const view = await authorizeActiveView(request, async () => {
      const strength = await loadFamilyStrength();
      // The Trend column is extra: a failed history read leaves the table standing.
      const trend = await loadTrends(strength.accounts.map((a) => a.playerTag)).catch((err) => {
        console.error('Strength trend read failed (non-fatal):', err);
        return null;
      });
      return { ...strength, trend };
    });
    return view.error ?? NextResponse.json(view.data);
  } catch (error) {
    console.error('API Strength View Error:', error);
    return NextResponse.json({ error: 'Failed to load strength' }, { status: 500 });
  }
}
