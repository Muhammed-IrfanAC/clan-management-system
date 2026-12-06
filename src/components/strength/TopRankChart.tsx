'use client';

import { useState } from 'react';
import { TOP_CHART_SIZE } from '@/lib/cwl/strengthHistory';
import { useStrengthStore } from '@/lib/stores/strengthStore';
import { brokenPath, dayLabel, tickIndices } from './chartUtil';
import { TIER_COLOR } from './tiers';

const W = 900;
const H = 330;
const LEFT = 34;
const RIGHT = 180;
const TOP = 10;
const BOTTOM = 26;
/** Ranks below the top are drawn on one line under it, so a line that leaves the top stays readable. */
const BELOW = TOP_CHART_SIZE + 1;

/**
 * The family chart: today's top accounts and how their family rank moved over the stored days. Hover
 * a line or a name to pick it out; click to open that account's own chart in the table.
 */
export default function TopRankChart() {
  const history = useStrengthStore((s) => s.history);
  const accounts = useStrengthStore((s) => s.accounts);
  const openTag = useStrengthStore((s) => s.openTag);
  const toggleOpen = useStrengthStore((s) => s.toggleOpen);
  const [hover, setHover] = useState<string | null>(null);

  if (!history || history.days.length < 2) {
    return (
      <div className="card text-muted" style={{ padding: 'var(--space-sm) var(--space-md)', marginBottom: 'var(--space-md)', fontSize: '0.82rem' }}>
        The top {TOP_CHART_SIZE} chart appears once at least two days of ratings are stored on the current model.
      </div>
    );
  }

  const { days, ranks } = history;
  const top = accounts.filter((a) => a.rank != null && a.rank <= TOP_CHART_SIZE).sort((a, b) => a.rank! - b.rank!);
  const plotW = W - LEFT - RIGHT;
  const plotH = H - TOP - BOTTOM;
  const x = (i: number) => LEFT + (i * plotW) / (days.length - 1);
  const y = (rank: number) => TOP + ((Math.min(rank, BELOW) - 1) * plotH) / (BELOW - 1);
  const focus = hover ?? openTag;

  const open = (tag: string) => {
    if (openTag !== tag) void toggleOpen(tag);
    document.getElementById(`strength-row-${tag}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return (
    <div className="card" style={{ padding: 'var(--space-sm) var(--space-md)', marginBottom: 'var(--space-md)' }}>
      <div style={{ fontSize: '0.8rem', fontWeight: 600, marginBottom: 4 }}>
        Today&apos;s top {TOP_CHART_SIZE} <span className="text-muted" style={{ fontWeight: 400 }}>· family rank per day, {dayLabel(days[0].day)} – {dayLabel(days[days.length - 1].day)}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }} onMouseLeave={() => setHover(null)}>
        {[1, 5, 10, 15, 20, 25].map((r) => (
          <g key={r}>
            <line x1={LEFT} x2={W - RIGHT} y1={y(r)} y2={y(r)} stroke="rgba(255,255,255,0.06)" />
            <text x={LEFT - 6} y={y(r) + 3} textAnchor="end" fontSize={10} fill="var(--color-muted)">#{r}</text>
          </g>
        ))}
        <text x={LEFT - 6} y={y(BELOW) + 3} textAnchor="end" fontSize={9} fill="var(--color-muted)">lower</text>
        <line x1={LEFT} x2={W - RIGHT} y1={y(BELOW)} y2={y(BELOW)} stroke="rgba(255,255,255,0.12)" strokeDasharray="3 4" />
        {tickIndices(days.length, 7).map((i) => (
          <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize={10} fill="var(--color-muted)">{dayLabel(days[i].day)}</text>
        ))}

        {top.map((a) => {
          const series = ranks[a.playerTag] ?? [];
          const d = brokenPath(series.map((r, i) => (r == null ? null : ([x(i), y(r)] as const))));
          const on = focus === a.playerTag;
          const color = a.tier ? TIER_COLOR[a.tier] : 'var(--color-muted)';
          return (
            <g
              key={a.playerTag}
              style={{ cursor: 'pointer', opacity: focus && !on ? 0.18 : 1 }}
              onMouseEnter={() => setHover(a.playerTag)}
              onClick={() => open(a.playerTag)}
            >
              <title>{`#${a.rank} ${a.name}`}</title>
              {/* A wide invisible stroke makes a thin line easy to hover. */}
              <path d={d} fill="none" stroke="transparent" strokeWidth={10} />
              <path d={d} fill="none" stroke={color} strokeWidth={on ? 2.6 : 1.3} strokeLinejoin="round" />
              {on &&
                series.map((r, i) =>
                  r == null ? null : (
                    <circle key={i} cx={x(i)} cy={y(r)} r={2.6} fill={color}>
                      <title>{`${a.name} · ${dayLabel(days[i].day)}: #${r}`}</title>
                    </circle>
                  ),
                )}
              <text x={W - RIGHT + 8} y={y(a.rank!) + 3.5} fontSize={10} fill={color} fontWeight={on ? 700 : 400}>
                {`#${a.rank} ${a.name.length > 22 ? `${a.name.slice(0, 21)}…` : a.name}`}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
