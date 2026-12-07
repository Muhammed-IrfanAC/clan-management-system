'use client';

import { useState } from 'react';
import { ArrowDown, ArrowUp, MessageSquare } from 'lucide-react';
import type { AttackGroup } from '@/lib/cwl/attackGroups';
import { useCwlPlannerStore } from '@/lib/stores/cwlPlannerStore';
import { useAttackGroups, usePlan } from './usePlan';
import { pct } from './labels';
import IngamePostModal from './IngamePostModal';

/** "TH19 ×4 · TH18" — a block's bases by town hall, highest first. */
function thMix(ths: number[]): string {
  const count = new Map<number, number>();
  for (const th of ths) count.set(th, (count.get(th) ?? 0) + 1);
  return [...count]
    .sort((a, b) => b[0] - a[0])
    .map(([th, n]) => (n > 1 ? `TH${th} ×${n}` : `TH${th}`))
    .join(' · ');
}

const cell: React.CSSProperties = { padding: '4px 6px', fontSize: '0.82rem', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' };

/**
 * The next war arranged in attack groups (cwl/attackGroups.ts): who is in which group and which
 * enemy bases that group shares. Shown only for a clan that assigns targets in groups; the switch is
 * in the next-war panel above. The Discord lineup post carries the same groups.
 */
export default function GroupsPanel() {
  const targeting = useCwlPlannerStore((s) => s.targeting);
  const plan = usePlan();
  const groups = useAttackGroups();
  const [ingame, setIngame] = useState(false);
  const next = plan.rounds[0];
  if (targeting !== 'groups' || !next) return null;

  if (!groups) {
    return (
      <div className="card text-muted" style={{ padding: 'var(--space-md)', fontSize: '0.85rem' }}>
        Attack groups for war {next.roundNumber} are formed once the opponent&apos;s lineup is known.
      </div>
    );
  }

  const gain = groups.expectedStars - groups.mirrorStars;
  return (
    <div className="card" style={{ padding: 'var(--space-md)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 'var(--space-sm)', marginBottom: 4 }}>
        <h3 style={{ fontSize: '1rem', margin: 0 }}>Attack groups for war {next.roundNumber}</h3>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-sm)', flexWrap: 'wrap' }}>
          <span className="text-muted" style={{ fontSize: '0.75rem' }}>
            {groups.expectedStars.toFixed(1)} expected stars · {gain >= 0 ? '+' : '−'}{Math.abs(gain).toFixed(1)} against mirror hits · {groups.moved} placed outside their own block
          </span>
          <button className="btn btn-outline" style={{ padding: '4px 10px', fontSize: '0.78rem' }} onClick={() => setIngame(true)}>
            <MessageSquare size={14} />
            In-game messages
          </button>
        </div>
      </div>
      {ingame && <IngamePostModal onClose={() => setIngame(false)} />}
      <p className="text-muted" style={{ fontSize: '0.78rem', margin: '0 0 var(--space-md)' }}>
        Each group shares its enemy bases: any member may hit any of them, one attacker per base. 3★ is the average over the group&apos;s bases.
      </p>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: 'var(--space-md)' }}>
        {groups.groups.map((g) => (
          <GroupCard key={g.label} group={g} />
        ))}
      </div>
    </div>
  );
}

function GroupCard({ group }: { group: AttackGroup }) {
  return (
    <div style={{ border: '1px solid var(--color-border)', borderRadius: 8, padding: 'var(--space-sm)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
        <div style={{ fontWeight: 700, fontSize: '0.9rem' }}>
          <span className="text-cta">{group.label}</span> · bases {group.baseFrom}–{group.baseTo}
        </div>
        <span className="text-muted" style={{ fontSize: '0.72rem', fontVariantNumeric: 'tabular-nums' }}>{group.expectedStars.toFixed(1)} ★</span>
      </div>
      <div className="text-muted" style={{ fontSize: '0.72rem', marginBottom: 6 }}>{thMix(group.enemyThs)}</div>

      {group.members.length === 0 ? (
        <div className="text-muted" style={{ fontSize: '0.8rem' }}>Nobody — the lineup is short.</div>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <tbody>
            {group.members.map((m) => (
              <tr key={m.playerTag} style={{ borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                <td style={{ ...cell, paddingLeft: 0, whiteSpace: 'normal' }}>{m.name}</td>
                <td style={{ ...cell, color: 'var(--color-muted)' }}>TH{m.thLevel}</td>
                <td style={{ ...cell, textAlign: 'right' }}>{pct(m.tripleChance)}</td>
                <td style={{ ...cell, paddingRight: 0, textAlign: 'right', color: m.moved ? 'var(--color-warning)' : 'var(--color-muted)', fontSize: '0.72rem' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                    {m.moved > 0 && <ArrowUp size={12} />}
                    {m.moved < 0 && <ArrowDown size={12} />}
                    #{m.mapPosition}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {group.members.length > 0 && group.members.length < group.enemyThs.length && (
        <div style={{ fontSize: '0.72rem', color: 'var(--color-warning)', marginTop: 4 }}>
          {group.enemyThs.length - group.members.length} base{group.enemyThs.length - group.members.length === 1 ? '' : 's'} without an attacker
        </div>
      )}
    </div>
  );
}
