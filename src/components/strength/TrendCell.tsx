'use client';

import { TREND_FLAT, trendChange } from '@/lib/cwl/strengthHistory';

const W = 72;
const H = 20;

/**
 * The Trend column: an account's strength over the last stored days as a small line, and the change
 * from the first of them to the last. Green up, red down, uncoloured within ±TREND_FLAT.
 */
export default function TrendCell({ values }: { values: readonly (number | null)[] | undefined }) {
  const change = values ? trendChange(values) : null;
  if (!values || change == null) return <span className="text-muted">—</span>;
  const shown = values.filter((v): v is number => v != null);
  const lo = Math.min(...shown);
  const hi = Math.max(...shown);
  const span = Math.max(hi - lo, 0.2); // a flat line stays flat, not stretched to fill the box
  const mid = (hi + lo) / 2;
  const x = (i: number) => (i * (W - 4)) / Math.max(1, values.length - 1) + 2;
  const y = (v: number) => H / 2 - ((v - mid) / span) * (H - 4);
  let d = '';
  let pen = false;
  values.forEach((v, i) => {
    if (v == null) {
      pen = false;
      return;
    }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true;
  });
  const color = change >= TREND_FLAT ? 'var(--color-cta)' : change <= -TREND_FLAT ? 'var(--color-danger)' : 'var(--color-muted)';
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block' }}>
        <path d={d} fill="none" stroke={color} strokeWidth={1.4} strokeLinejoin="round" />
      </svg>
      <span style={{ color, fontSize: '0.76rem', minWidth: 40, textAlign: 'right' }}>
        {change > 0 ? '+' : change < 0 ? '−' : '±'}
        {Math.abs(change).toFixed(3)}
      </span>
    </span>
  );
}
