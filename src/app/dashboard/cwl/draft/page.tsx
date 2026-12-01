'use client';

import { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Check, RefreshCw } from 'lucide-react';
import { useCwlDraftStore } from '@/lib/stores/cwlDraftStore';
import Toast from '@/components/ui/Toast';
import DraftBoard from '@/components/cwl/draft/DraftBoard';

/**
 * The CWL roster draft for one season (`?season=`): clan by clan, top clan first, ranked by strength;
 * leaders cross out who should not play and the next best moves up. Apply writes the season's roster.
 */
export default function CwlDraftPage({ searchParams }: { searchParams: Promise<{ season?: string }> }) {
  const { season } = use(searchParams);
  const load = useCwlDraftStore((s) => s.load);
  const data = useCwlDraftStore((s) => s.data);
  const loading = useCwlDraftStore((s) => s.loading);
  const error = useCwlDraftStore((s) => s.error);
  const applying = useCwlDraftStore((s) => s.applying);
  const apply = useCwlDraftStore((s) => s.apply);
  const toast = useCwlDraftStore((s) => s.toast);
  const setToast = useCwlDraftStore((s) => s.setToast);
  const readPreferences = useCwlDraftStore((s) => s.readPreferences);
  const readingPreferences = useCwlDraftStore((s) => s.readingPreferences);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (season) load(season);
  }, [season, load]);

  if (!season) {
    return <p className="text-muted">Open the draft from a CWL season.</p>;
  }

  return (
    <div>
      <div className="responsive-header">
        <div>
          <Link href="/dashboard/cwl" className="text-muted" style={{ fontSize: '0.8rem', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <ArrowLeft size={14} /> CWL
          </Link>
          <h1 style={{ fontSize: '2rem', margin: 'var(--space-xs) 0' }}>Roster draft{data ? ` — ${data.seasonLabel}` : ''}</h1>
          <p className="text-muted" style={{ maxWidth: 760 }}>
            Each clan takes the lineup with the most expected stars in mirror wars, top clan first. Players only move down: whoever a clan does not take goes on to the next one.
            Cross out who should not play and the next best moves up: crossed out of 9.0 or 9.1 they can still play in the mini clans, crossed out there they are out of CWL this season.
          </p>
          {data?.upgradeSince && (
            <p className="text-muted" style={{ maxWidth: 760, fontSize: '0.8rem' }}>
              Opponents: the town halls each clan met in its last season, upgraded since at the rate our own accounts did after {data.upgradeSince}
              {data.upgradeShares[18] != null && <> (TH18 → TH19: {Math.round(data.upgradeShares[18] * 100)}%)</>}, planned from half to twice that pace.
              Offence only: expected stars from the attack model, with each account&apos;s own record.
            </p>
          )}
          {data && (
            <p className="text-muted" style={{ maxWidth: 760, fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>
                Players who opted out of war in game are not drafted.{' '}
                {data.preferences.unread > 0
                  ? `${data.preferences.unread} of ${data.preferences.read + data.preferences.unread} accounts have no reading from the last 24 hours.`
                  : `Every account was read in the last 24 hours${data.preferences.oldestRead ? ` (oldest ${new Date(data.preferences.oldestRead).toLocaleString()})` : ''}.`}
              </span>
              <button className="btn btn-outline" onClick={readPreferences} disabled={readingPreferences} style={{ padding: '4px 10px', fontSize: '0.78rem' }}>
                <RefreshCw size={13} /> {readingPreferences ? 'Reading…' : 'Re-read opt-outs'}
              </button>
            </p>
          )}
        </div>
        <div className="header-actions">
          {confirming ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-sm)', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.8rem', color: 'var(--color-warning)' }}>Replaces this season&apos;s roster and pending transfers.</span>
              <button className="btn btn-primary" disabled={applying} onClick={async () => { await apply(); setConfirming(false); }}>
                <Check size={15} /> Confirm
              </button>
              <button className="btn btn-outline" onClick={() => setConfirming(false)}>Cancel</button>
            </div>
          ) : (
            <button className="btn btn-primary" disabled={!data || applying} onClick={() => setConfirming(true)}>
              Apply to season
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <p className="text-muted">Loading the draft...</p>
      ) : error ? (
        <div className="card" style={{ padding: 'var(--space-md)', color: 'var(--color-danger)' }}>{error}</div>
      ) : (
        <DraftBoard />
      )}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </div>
  );
}
