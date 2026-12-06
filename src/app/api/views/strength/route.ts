import { NextResponse, NextRequest } from 'next/server';
import { authorizeActiveView } from '@/lib/auth-server';
import { loadFamilyStrength } from '@/lib/cwl/familyStrengthLoad';
import { loadTopHistory } from '@/lib/cwl/strengthHistoryLoad';
import { TOP_CHART_SIZE } from '@/lib/cwl/strengthHistory';

/**
 * The Strength page: every active family account ranked by the attack model (familyStrength.ts),
 * with its label, strength and its CWL, regular-war and Ranked records, plus the family chart's
 * history (today's top TOP_CHART_SIZE accounts' rank per day). Read-only; the live role check runs
 * alongside the read (see authorizeActiveView).
 */
export async function GET(request: NextRequest) {
  try {
    const view = await authorizeActiveView(request, async () => {
      const strength = await loadFamilyStrength();
      const top = strength.accounts.filter((a) => a.rank != null && a.rank <= TOP_CHART_SIZE).map((a) => a.playerTag);
      // The chart is extra: a failed history read leaves the table standing.
      const history = await loadTopHistory(top).catch((err) => {
        console.error('Strength history read failed (non-fatal):', err);
        return null;
      });
      return { ...strength, history };
    });
    return view.error ?? NextResponse.json(view.data);
  } catch (error) {
    console.error('API Strength View Error:', error);
    return NextResponse.json({ error: 'Failed to load strength' }, { status: 500 });
  }
}
