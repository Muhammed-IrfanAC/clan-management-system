'use client';

import { Fragment, useMemo } from 'react';
import Link from 'next/link';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight } from 'lucide-react';
import { useClan } from '@/lib/ClanContext';
import { tierLabel } from '@/lib/cwl/leagues';
import type { FamilyStrengthAccount } from '@/lib/cwl/familyStrength';
import { useStrengthStore, type StrengthSortKey } from '@/lib/stores/strengthStore';
import { trendChange } from '@/lib/cwl/strengthHistory';
import AccountStrengthChart from './AccountStrengthChart';
import TrendCell, { trendSpan } from './TrendCell';
import { pct, TIER_COLOR } from './tiers';

const th: React.CSSProperties = { textAlign: 'left', padding: '8px 8px', fontSize: '0.66rem', textTransform: 'uppercase', color: 'var(--color-muted)', whiteSpace: 'nowrap' };
const td: React.CSSProperties = { padding: '7px 8px', fontSize: '0.84rem', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' };
const COLUMNS = 10;

const rate = (n: number, d: number) => (d ? n / d : -1);

/** The three records the table shows: CWL, regular wars (war minus CWL) and Ranked. */
function records(a: FamilyStrengthAccount) {
  const r = a.record;
  return {
    cwl: { n: r?.cwlTriples ?? 0, of: r?.cwlAttacks ?? 0 },
    war: { n: (r?.triples ?? 0) - (r?.cwlTriples ?? 0), of: (r?.attacks ?? 0) - (r?.cwlAttacks ?? 0) },
    ranked: { n: r?.rankedTriples ?? 0, of: r?.rankedAttacks ?? 0 },
  };
}

/** The value a column sorts on; unranked accounts always sort last, whatever the column. */
function sortValue(a: FamilyStrengthAccount, key: StrengthSortKey, trend: Record<string, (number | null)[]>): number | string {
  switch (key) {
    case 'rank': return a.rank ?? Infinity;
    case 'skill': return a.skill ?? -Infinity;
    case 'trend': return trendChange(trend[a.playerTag] ?? []) ?? -Infinity;
    case 'name': return a.name.toLowerCase();
    case 'clan': return (a.clanName ?? '').toLowerCase();
    case 'th': return a.thLevel;
    case 'league': return a.leagueTier ?? -1;
    case 'cwl': case 'war': case 'ranked': {
      const r = records(a)[key];
      return rate(r.n, r.of);
    }
  }
}

/**
 * The family ranking as a table. Ranks are FAMILY ranks — a clan view (the header's switcher) is a
 * filter, so "#3" still means the third-best account in the whole family. Strength is the number the
 * ranking is by, so the gaps between accounts show; a row opens that account's strength over time.
 */
export default function StrengthTable() {
  const accounts = useStrengthStore((s) => s.accounts);
  const search = useStrengthStore((s) => s.search);
  const sort = useStrengthStore((s) => s.sort);
  const sortBy = useStrengthStore((s) => s.sortBy);
  const openTag = useStrengthStore((s) => s.openTag);
  const trend = useStrengthStore((s) => s.trend);
  const toggleOpen = useStrengthStore((s) => s.toggleOpen);
  const { selectedClanId } = useClan();
  // One scale for every sparkline, family-wide, so a clan view draws the same lines as the family view.
  const span = useMemo(() => trendSpan(Object.values(trend?.skills ?? {})), [trend]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const shown = accounts
      .filter((a) => selectedClanId === 'all' || a.clanId === selectedClanId)
      .filter((a) => !q || [a.name, a.playerTag, a.personName ?? ''].some((s) => s.toLowerCase().includes(q)));
    return shown.sort((x, y) => {
      if ((x.rank == null) !== (y.rank == null)) return x.rank == null ? 1 : -1;
      const vx = sortValue(x, sort.key, trend?.skills ?? {});
      const vy = sortValue(y, sort.key, trend?.skills ?? {});
      const c = vx < vy ? -1 : vx > vy ? 1 : 0;
      return (sort.desc ? -c : c) || (x.rank ?? Infinity) - (y.rank ?? Infinity);
    });
  }, [accounts, search, sort, selectedClanId, trend]);

  const head = (key: StrengthSortKey, label: string, align: 'left' | 'right' = 'left') => (
    <th style={{ ...th, textAlign: align }}>
      <button
        onClick={() => sortBy(key)}
        style={{ all: 'unset', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 3, color: sort.key === key ? 'var(--color-text)' : undefined }}
      >
        {label}
        {sort.key === key && (sort.desc ? <ArrowDown size={11} /> : <ArrowUp size={11} />)}
      </button>
    </th>
  );

  if (rows.length === 0) {
    return <div className="card text-muted" style={{ padding: 'var(--space-md)', fontSize: '0.85rem' }}>No accounts match.</div>;
  }

  return (
    <div className="card" style={{ padding: 'var(--space-sm) var(--space-md)', overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            {head('rank', '#')}
            {head('name', 'Account')}
            {head('skill', 'Strength', 'right')}
            {head('trend', `Trend ${trend?.days.length ? `(${trend.days.length}d)` : ''}`)}
            {head('th', 'TH', 'right')}
            {head('league', 'League')}
            {head('cwl', 'CWL 3★', 'right')}
            {head('war', 'War 3★', 'right')}
            {head('ranked', 'Ranked 3★', 'right')}
            {head('clan', 'Clan')}
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => {
            const open = openTag === a.playerTag;
            const color = a.tier ? TIER_COLOR[a.tier] : 'var(--color-muted)';
            const rec = records(a);
            return (
              <Fragment key={a.playerTag}>
                <tr
                  id={`strength-row-${a.playerTag}`}
                  onClick={() => void toggleOpen(a.playerTag)}
                  style={{ borderTop: '1px solid rgba(255,255,255,0.05)', opacity: a.rank == null ? 0.6 : 1, cursor: 'pointer', background: open ? 'rgba(255,255,255,0.03)' : undefined }}
                >
                  <td style={{ ...td, color, fontWeight: a.tier === 'goat' ? 700 : 600 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {open ? <ChevronDown size={12} /> : <ChevronRight size={12} style={{ opacity: 0.5 }} />}
                      {a.rank ?? '—'}
                      <span style={{ fontSize: '0.72rem', fontWeight: 600 }}>{a.tier ?? 'unranked'}</span>
                    </span>
                  </td>
                  <td style={{ ...td, maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {a.personId ? (
                      <Link href={`/dashboard/members/${a.personId}`} onClick={(e) => e.stopPropagation()} style={{ color: 'inherit', textDecoration: 'none' }}>{a.name}</Link>
                    ) : (
                      a.name
                    )}
                    <div className="text-muted" style={{ fontSize: '0.68rem' }}>
                      {a.personName && a.personName !== a.name ? `${a.personName} · ` : ''}
                      {a.personId ? a.playerTag : `${a.playerTag} · unlinked`}
                    </div>
                  </td>
                  <td style={{ ...td, textAlign: 'right', fontWeight: 600 }}>{a.skill != null ? a.skill.toFixed(3) : '—'}</td>
                  <td style={td}><TrendCell values={trend?.skills[a.playerTag]} span={span} /></td>
                  <td style={{ ...td, textAlign: 'right' }}>{a.thLevel}</td>
                  <td style={{ ...td, fontSize: '0.78rem' }}>{tierLabel(a.leagueTier)}</td>
                  <td style={{ ...td, textAlign: 'right' }}><Record {...rec.cwl} /></td>
                  <td style={{ ...td, textAlign: 'right' }}><Record {...rec.war} /></td>
                  <td style={{ ...td, textAlign: 'right' }}><Record {...rec.ranked} /></td>
                  <td style={{ ...td, fontSize: '0.78rem' }}>
                    {a.inFamily ? (
                      a.clanName ?? '—'
                    ) : (
                      <span>
                        <span style={{ fontSize: '0.6rem', fontWeight: 700, letterSpacing: '0.04em', color: 'var(--color-warning)', border: '1px solid var(--color-warning)', borderRadius: 999, padding: '0 5px', marginRight: 6 }}>AWAY</span>
                        <span className="text-muted">{a.clanName ? `last in ${a.clanName}` : ''}</span>
                      </span>
                    )}
                  </td>
                </tr>
                {open && (
                  <tr>
                    <td colSpan={COLUMNS} style={{ padding: '0 8px 10px' }}>
                      <AccountStrengthChart tag={a.playerTag} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Record({ n, of }: { n: number; of: number }) {
  if (!of) return <span className="text-muted">—</span>;
  return (
    <span>
      {pct(n / of)}
      <span className="text-muted" style={{ fontSize: '0.7rem' }}> {n}/{of}</span>
    </span>
  );
}
