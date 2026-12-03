/**
 * Which accounts make the strongest CWL lineup against opponents we cannot see yet. Pure.
 *
 * Wars in the main clans are played mirror: our lineup in map order (TH, then strength) meets theirs
 * position by position, one attack each. So a lineup's worth is the sum of each account's expected stars
 * (attack model, `expectedStars`) against the base at its own position, and a strong TH17 can be
 * worth more than a weak TH19: the model prices the hit-up, the account's rating carries. A base also
 * counts for where it sits among the opponent's bases of its TH (`baseRanks`): the top of a TH block is
 * its most developed base, so our first TH19 meets a harder TH19 than our last one does.
 *
 * The opponents are unknown until the round is drawn. What we do know: the TH mix of the clans a clan
 * met last season, and how fast accounts have upgraded since — measured on our own family, which went
 * through the same events (a TH release, a cheap-upgrade event). The mix is shifted up by that rate in
 * several SCENARIOS (half as fast … twice as fast, so the range leans towards more upgrades), and the
 * lineup is chosen for the best average over them. Offence only: defence is not counted.
 */

import { baseRanks } from './attackModel';

/**
 * Expected stars of one CWL slot against a base of each TH (key = defender TH): against the weakest, a
 * mid and the strongest base of that TH (base rank −0.5, 0, +0.5), or one number when the base's rank
 * makes no difference.
 */
export type StarsByTh = Readonly<Record<number, number | readonly [weakest: number, mid: number, strongest: number]>>;

export interface ValuedAccount {
  playerTag: string;
  name: string;
  thLevel: number;
  /** Family rank (1 = best); orders accounts within a TH in the predicted map order. */
  rank: number | null;
  /** null = not valued (unranked: never planned), taken only when nobody valued is left. */
  stars?: StarsByTh | null;
}

/** Opponent accounts per TH in one war (an average over a season's wars). */
export type ThMix = Readonly<Record<number, number>>;

/** How much faster or slower than our own family the opponents may have upgraded. */
export const UPGRADE_FACTORS = [0.5, 1, 1.5, 2] as const;

/** The average TH mix of a set of opponent lineups (one TH list per war). */
export function averageMix(lineups: readonly (readonly number[])[]): ThMix {
  const wars = lineups.filter((l) => l.length > 0);
  const mix: Record<number, number> = {};
  for (const l of wars) for (const th of l) mix[th] = (mix[th] ?? 0) + 1 / wars.length;
  return mix;
}

/**
 * Share of accounts at each TH that have upgraded since (then → now pairs of our own accounts), shrunk
 * toward the rate of all accounts by `prior` pseudo-accounts so a TH with a handful of accounts does not
 * read 0% or 100%.
 */
export function upgradeShares(pairs: readonly { then: number; now: number }[], prior = 10): Record<number, number> {
  const pooled = pairs.length ? pairs.filter((p) => p.now > p.then).length / pairs.length : 0;
  const byTh = new Map<number, { n: number; up: number }>();
  for (const p of pairs) {
    const s = byTh.get(p.then) ?? { n: 0, up: 0 };
    s.n++;
    if (p.now > p.then) s.up++;
    byTh.set(p.then, s);
  }
  const out: Record<number, number> = {};
  for (const [th, s] of byTh) out[th] = (s.up + prior * pooled) / (s.n + prior);
  return out;
}

/** The mix after `factor` × each TH's upgrade share moved one TH up (never past `maxTh`). */
export function upgradeMix(mix: ThMix, shares: Readonly<Record<number, number>>, factor: number, maxTh: number): ThMix {
  const out: Record<number, number> = {};
  for (const [k, n] of Object.entries(mix)) {
    const th = Number(k);
    const up = th >= maxTh ? 0 : Math.min(1, Math.max(0, factor * (shares[th] ?? 0)));
    out[th] = (out[th] ?? 0) + n * (1 - up);
    if (up > 0) out[th + 1] = (out[th + 1] ?? 0) + n * up;
  }
  return out;
}

/** A war of `size` bases with the mix's proportions (largest remainder), strongest first. */
export function lineupOf(mix: ThMix, size: number): number[] {
  const entries = Object.entries(mix).map(([k, n]) => [Number(k), n] as const).filter(([, n]) => n > 0);
  const total = entries.reduce((s, [, n]) => s + n, 0);
  if (!total || size <= 0) return [];
  const exact = entries.map(([th, n]) => ({ th, x: (n / total) * size }));
  const counts = new Map(exact.map((e) => [e.th, Math.floor(e.x)]));
  let left = size - [...counts.values()].reduce((s, n) => s + n, 0);
  for (const e of [...exact].sort((a, b) => b.x - Math.floor(b.x) - (a.x - Math.floor(a.x)) || b.th - a.th)) {
    if (left-- <= 0) break;
    counts.set(e.th, counts.get(e.th)! + 1);
  }
  return [...counts].sort((a, b) => b[0] - a[0]).flatMap(([th, n]) => Array(n).fill(th));
}

/** The opponent wars to plan against: the mix upgraded at each of UPGRADE_FACTORS. */
export function opponentScenarios(mix: ThMix, shares: Readonly<Record<number, number>>, size: number, maxTh: number): number[][] {
  return UPGRADE_FACTORS.map((f) => lineupOf(upgradeMix(mix, shares, f, maxTh), size));
}

/**
 * Expected stars of an account against a base of TH `th` (nearest known TH when that one is missing)
 * sitting at `baseRank` among the bases of its TH (+0.5 the strongest … −0.5 the weakest; a mid base by
 * default), read between the three stored points.
 */
export function starsAgainst(a: ValuedAccount, th: number, baseRank = 0): number {
  const s = a.stars;
  if (!s) return 0;
  let v = s[th];
  if (v == null) {
    const keys = Object.keys(s).map(Number);
    if (!keys.length) return 0;
    v = s[keys.reduce((best, k) => (Math.abs(k - th) < Math.abs(best - th) ? k : best))];
  }
  if (typeof v === 'number') return v;
  const [weakest, mid, strongest] = v;
  const r = Math.min(0.5, Math.max(-0.5, baseRank));
  return r >= 0 ? mid + (strongest - mid) * (r / 0.5) : mid + (weakest - mid) * (-r / 0.5);
}

/** Our predicted map order: TH first, then family rank (unranked last), then name. */
export function mapOrder<A extends ValuedAccount>(a: A, b: A): number {
  return b.thLevel - a.thLevel || (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.name.localeCompare(b.name) || a.playerTag.localeCompare(b.playerTag);
}

/** Expected stars of a lineup in one mirror war, and of each of its slots. */
export function mirrorStars<A extends ValuedAccount>(lineup: readonly A[], opponents: readonly number[]): { total: number; bySlot: number[] } {
  const ordered = [...lineup].sort(mapOrder);
  const ranks = baseRanks(opponents);
  const bySlot = ordered.map((a, i) => (i < opponents.length ? starsAgainst(a, opponents[i], ranks[i]) : 0));
  return { total: bySlot.reduce((s, x) => s + x, 0), bySlot };
}

/** What one account is worth on its own: expected stars against an average opponent base (a mid base of each TH). */
export function slotValue(a: ValuedAccount, scenarios: readonly (readonly number[])[]): number {
  if (!a.stars) return -1;
  let sum = 0;
  let n = 0;
  for (const war of scenarios) for (const th of war) { sum += starsAgainst(a, th); n++; }
  return n ? sum / n : 0;
}

const average = <A extends ValuedAccount>(lineup: readonly A[], scenarios: readonly (readonly number[])[]) =>
  scenarios.reduce((s, war) => s + mirrorStars(lineup, war).total, 0) / Math.max(1, scenarios.length);

/**
 * The `size` accounts with the most expected stars, averaged over the scenario wars: `fixed` accounts
 * (forced in by leaders) always, the rest from `pool` — a deterministic start (best accounts on their
 * own) improved by single swaps while any swap helps. Unvalued accounts only fill places nobody valued is
 * left for. Returned in map order.
 */
export function bestLineup<A extends ValuedAccount>(pool: readonly A[], size: number, scenarios: readonly (readonly number[])[], fixed: readonly A[] = []): A[] {
  const open = Math.max(0, size - fixed.length);
  const value = new Map(pool.map((a) => [a.playerTag, slotValue(a, scenarios)]));
  const byValue = [...pool].sort((a, b) => value.get(b.playerTag)! - value.get(a.playerTag)! || mapOrder(a, b));
  const valued = byValue.filter((a) => a.stars);
  let chosen = valued.slice(0, open);
  if (scenarios.length && chosen.length) {
    let current = average([...fixed, ...chosen], scenarios);
    for (let pass = 0, improved = true; improved && pass < 50; pass++) {
      improved = false;
      for (const candidate of valued) {
        if (chosen.includes(candidate)) continue;
        let best = { gain: 1e-9, at: -1 };
        for (let i = 0; i < chosen.length; i++) {
          const next = chosen.slice();
          next[i] = candidate;
          const gain = average([...fixed, ...next], scenarios) - current;
          if (gain > best.gain) best = { gain, at: i };
        }
        if (best.at >= 0) {
          chosen = chosen.slice();
          chosen[best.at] = candidate;
          current += best.gain;
          improved = true;
        }
      }
    }
  }
  const fill = byValue.filter((a) => !a.stars).slice(0, Math.max(0, open - chosen.length));
  return [...fixed, ...chosen, ...fill].sort(mapOrder);
}
