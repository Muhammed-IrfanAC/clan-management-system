'use client';

import type { SkillTier } from '@/lib/cwl/attackModel';
import type { SkillCuts } from '@/lib/cwl/familyStrength';
import { useStrengthStore } from '@/lib/stores/strengthStore';
import { brokenPath, dayLabel, tickIndices } from './chartUtil';
import { TIER_COLOR } from './tiers';

const W = 900;
const H = 220;
const LEFT = 40;
const RIGHT = 14;
const TOP = 10;
const BOTTOM = 26;

/** Each label's band of strength on a day, top to bottom. */
function bands(c: SkillCuts, top: number, bottom: number): [SkillTier, number, number][] {
  return [
    ['goat', top, c.goatFrom],
    ['strong', c.goatFrom, c.strongFrom],
    ['medium', c.strongFrom, c.mediumFrom],
    ['weak', c.mediumFrom, bottom],
  ];
}

/**
 * One account's strength over the stored days: the line, with each day's label bands behind it (the
 * cut-offs move as the whole family's strength moves), and its rank and label per point on hover.
 */
export default function AccountStrengthChart({ tag }: { tag: string }) {
  const series = useStrengthStore((s) => s.series[tag]);
  const loading = useStrengthStore((s) => s.loadingSeries === tag);
  const error = useStrengthStore((s) => s.seriesError);

  if (loading) return <div className="text-muted" style={{ fontSize: '0.8rem', padding: '6px 0' }}>Loading history…</div>;
  if (error) return <div style={{ fontSize: '0.8rem', padding: '6px 0', color: 'var(--color-danger)' }}>{error}</div>;
  if (!series) return null;

  const { days, points } = series;
  const shown = points.filter((p) => p.skill != null);
  if (shown.length < 2) {
    return <div className="text-muted" style={{ fontSize: '0.8rem', padding: '6px 0' }}>Not enough stored days for this account yet; the chart fills in day by day.</div>;
  }

  const skills = shown.map((p) => p.skill!);
  const cuts = days.map((d) => d.cuts).filter((c): c is SkillCuts => c != null);
  const hi = Math.max(...skills, ...cuts.map((c) => c.goatFrom)) + 0.25;
  const lo = Math.min(...skills, ...cuts.map((c) => c.mediumFrom)) - 0.25;
  const plotW = W - LEFT - RIGHT;
  const plotH = H - TOP - BOTTOM;
  const step = plotW / Math.max(1, days.length - 1);
  const x = (i: number) => LEFT + i * step;
  const y = (v: number) => TOP + ((hi - Math.min(hi, Math.max(lo, v))) * plotH) / (hi - lo);
  const ticks: number[] = [];
  for (let v = Math.ceil(lo * 2) / 2; v <= hi; v += 0.5) ticks.push(Math.round(v * 10) / 10);

  const best = shown.reduce((b, p) => (p.rank != null && (b.rank == null || p.rank < b.rank) ? p : b), shown[0]);
  const first = shown[0];
  const last = shown[shown.length - 1];

  return (
    <div style={{ padding: '6px 0 2px' }}>
      <div style={{ fontSize: '0.76rem', marginBottom: 4 }} className="text-muted">
        Strength {first.skill!.toFixed(2)} on {dayLabel(first.day)} → {last.skill!.toFixed(2)} on {dayLabel(last.day)}
        {best.rank != null && <> · best rank #{best.rank} ({dayLabel(best.day)})</>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
        {days.map((d, i) =>
          d.cuts
            ? bands(d.cuts, hi, lo).map(([tier, from, to]) => (
                <rect
                  key={`${d.day}-${tier}`}
                  x={Math.max(LEFT, x(i) - step / 2)}
                  width={Math.min(W - RIGHT, x(i) + step / 2) - Math.max(LEFT, x(i) - step / 2)}
                  y={y(from)}
                  height={Math.max(0, y(to) - y(from))}
                  fill={TIER_COLOR[tier]}
                  opacity={0.07}
                />
              ))
            : null,
        )}
        {ticks.map((v) => (
          <g key={v}>
            <line x1={LEFT} x2={W - RIGHT} y1={y(v)} y2={y(v)} stroke="rgba(255,255,255,0.06)" />
            <text x={LEFT - 6} y={y(v) + 3} textAnchor="end" fontSize={10} fill="var(--color-muted)">{v.toFixed(1)}</text>
          </g>
        ))}
        {tickIndices(days.length, 7).map((i) => (
          <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize={10} fill="var(--color-muted)">{dayLabel(days[i].day)}</text>
        ))}
        <path d={brokenPath(points.map((p, i) => (p.skill == null ? null : ([x(i), y(p.skill)] as const))))} fill="none" stroke="var(--color-text)" strokeWidth={1.8} strokeLinejoin="round" />
        {points.map((p, i) =>
          p.skill == null ? null : (
            <circle key={p.day} cx={x(i)} cy={y(p.skill)} r={3} fill={p.tier ? TIER_COLOR[p.tier] : 'var(--color-muted)'}>
              <title>{`${dayLabel(p.day)}: strength ${p.skill.toFixed(2)}${p.rank != null ? ` · #${p.rank}` : ''}${p.tier ? ` · ${p.tier}` : ''}`}</title>
            </circle>
          ),
        )}
      </svg>
    </div>
  );
}
