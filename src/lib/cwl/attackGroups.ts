/**
 * Attack groups — the alternative to mirror hits for one war.
 *
 * Under the mirror rule our base at map position k hits theirs at position k, which wastes a strong
 * attacker whose war weight puts them low on the map and sends a weak one into a top base. A
 * one-to-one "best" target per player fixes that on paper and fails in practice: players pick the
 * base whose layout suits the army they always use. Groups are the middle: the enemy map is cut into
 * blocks of GROUP_SIZE bases (1–5, 6–10, …), each block gets as many of our attackers, and inside a
 * group the players settle who takes which base themselves.
 *
 * So the only thing decided here is MEMBERSHIP: who attacks which block. Because the choice inside a
 * group is free, an attacker in a block is worth the AVERAGE of their expected stars over its bases
 * (whichever way five attackers split five bases, the sum is the same average over the pairings), from
 * the attack model with both base-strength terms: the base's place among the enemy bases of its TH
 * (`baseRank`) and how far above the attacker's own map position it sits (`mapGap`). Membership is
 * the assignment with the most expected stars in total (Hungarian), with one practical bias: leaving
 * the block one's own map position falls in costs MOVE_COST stars per block, so a player is only
 * moved when it is worth something — a reshuffle that gains a hundredth of a star is noise to the
 * model and a nuisance to thirty people. The gain is many small moves rather than a few big ones, so
 * the cost is a real dial: on the December 2026 rosters against their seven group opponents, no cost
 * moved 23–27 of 30 attackers for +0.7 (9.0) / +1.4 (9.1) stars a war, 0.02 moved 10–16 for
 * +0.5 / +1.1, and 0.05 moved two for +0.1 / +0.3.
 *
 * On 14 simulated 30v30 wars groups gained about one star per war over mirror hits, and over a season
 * about 4 (9.0) to 10 (9.1) stars; the spread of a war's result does not change. Most of it is a
 * "dip": top accounts the model rates low take a lower block while strong lower ones go up, which
 * leans on the model's hit-up chances — its weakest part (two-level hit-ups read about five points
 * high held out).
 *
 * Who PLAYS the war is not decided here: the planner picks the lineup (planner.ts) and this arranges
 * it. Pure: no I/O, unit-tested beside it.
 */
import {
  mapBases,
  expectedStars,
  tripleChance,
  UNRATED,
  type AccountRating,
  type AttackContext,
} from './attackModel';
import type { PlannerInput, SeasonPlan } from './planner';

export const GROUP_SIZE = 5;

/** Expected stars a move must gain, per block moved away from the attacker's own, to be made. */
export const MOVE_COST = 0.02;

/** How a clan assigns targets in a war: position k hits position k, or groups of five. */
export type Targeting = 'mirror' | 'groups';

export function isTargeting(value: unknown): value is Targeting {
  return value === 'mirror' || value === 'groups';
}

/** What the attack model needs to know about an attacker (a subset of the planner's account). */
export interface GroupAttacker {
  playerTag: string;
  name: string;
  thLevel: number;
  leagueTier: number | null;
  untracked?: boolean;
  rating?: AccountRating | null;
  leagueCarry?: { strength: number } | null;
}

export interface GroupMember {
  playerTag: string;
  name: string;
  thLevel: number;
  /** The attacker's own slot in our predicted map order (1-based). */
  mapPosition: number;
  /** Chance of a triple and expected stars, averaged over the group's bases. */
  tripleChance: number;
  expectedStars: number;
  /** Blocks above (+) or below (−) the one the attacker's own map position falls in; 0 = its own. */
  moved: number;
}

export interface AttackGroup {
  /** A, B, C … from the top of the map. */
  label: string;
  /** The enemy map numbers the group attacks, 1-based and inclusive. */
  baseFrom: number;
  baseTo: number;
  /** The TH of each of those bases, in map order. */
  enemyThs: number[];
  /** In our map order. Fewer than the block has bases only when the lineup is short. */
  members: GroupMember[];
  expectedStars: number;
}

export interface AttackGroupPlan {
  groups: AttackGroup[];
  expectedStars: number;
  /** The same lineup hitting mirror, for comparison. */
  mirrorStars: number;
  /** Attackers placed outside the block of their own map position. */
  moved: number;
}

/** Maximum-weight assignment on a square matrix (Hungarian, O(n³)). Returns the column of each row. */
export function assignMax(w: readonly (readonly number[])[]): number[] {
  const n = w.length;
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(n + 1).fill(0);
  const p = new Array<number>(n + 1).fill(0);
  const way = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(n + 1).fill(Infinity);
    const used = new Array<boolean>(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = -w[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0);
  }
  const out = new Array<number>(n).fill(-1);
  for (let j = 1; j <= n; j++) out[p[j] - 1] = j - 1;
  return out;
}

export function groupLabel(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

/**
 * Arrange a lineup into attack groups against a known enemy lineup.
 *
 * @param lineup       our lineup in (predicted) map order.
 * @param enemyLineup  the opponent's TH by map position (index 0 = #1).
 * Returns null when there is nothing to arrange: an empty lineup, or more attackers than bases
 * (a partial read of the enemy lineup).
 */
export function formAttackGroups(
  lineup: readonly GroupAttacker[],
  enemyLineup: readonly number[],
  opts: { size?: number; moveCost?: number } = {},
): AttackGroupPlan | null {
  const size = opts.size ?? GROUP_SIZE;
  const moveCost = opts.moveCost ?? MOVE_COST;
  const n = lineup.length;
  const m = enemyLineup.length;
  if (n === 0 || m < n || size < 1) return null;

  // The model reads each base as the TH it plays as (attackModel `playedAsThs`); `enemyThs` below stay real.
  const bases = mapBases(enemyLineup);
  const blocks = Math.ceil(m / size);
  const blockOf = (k: number) => Math.floor(k / size);
  const ctx = (a: GroupAttacker, i: number, k: number): AttackContext => ({
    attackerTh: a.thLevel,
    defenderTh: bases[k].th,
    leagueTier: a.untracked ? null : a.leagueTier,
    cwl: true,
    leagueStrength: a.leagueCarry?.strength,
    baseRank: bases[k].baseRank,
    // The attacker's place on the map minus the base's, as shares of the map (attackModel `mapGap`).
    mapGap: (i + 1) / n - (k + 1) / m,
  });

  // Per attacker and block: stars and triple chance averaged over the block's bases.
  const stars: number[][] = [];
  const chance: number[][] = [];
  let mirrorStars = 0;
  lineup.forEach((a, i) => {
    const rating = a.rating ?? UNRATED;
    const s = new Array<number>(blocks).fill(0);
    const c = new Array<number>(blocks).fill(0);
    const count = new Array<number>(blocks).fill(0);
    for (let k = 0; k < m; k++) {
      const b = blockOf(k);
      s[b] += expectedStars(ctx(a, i, k), rating);
      c[b] += tripleChance(ctx(a, i, k), rating);
      count[b]++;
    }
    stars.push(s.map((x, b) => x / count[b]));
    chance.push(c.map((x, b) => x / count[b]));
    // Mirror as the planner scores it: the base with the attacker's own number, no map gap.
    mirrorStars += expectedStars({ ...ctx(a, i, i), mapGap: 0 }, rating);
  });

  // The block an attacker's own position falls in (a short lineup still counts from the top).
  const ownBlock = (i: number) => blockOf(i);
  // One column per base; a short lineup is padded with attackers worth nothing anywhere.
  const weights = Array.from({ length: m }, (_, i) =>
    Array.from({ length: m }, (_, k) => (i < n ? stars[i][blockOf(k)] - moveCost * Math.abs(blockOf(k) - ownBlock(i)) : 0)),
  );
  const column = assignMax(weights);

  const groups: AttackGroup[] = Array.from({ length: blocks }, (_, b) => ({
    label: groupLabel(b),
    baseFrom: b * size + 1,
    baseTo: Math.min((b + 1) * size, m),
    enemyThs: enemyLineup.slice(b * size, (b + 1) * size),
    members: [],
    expectedStars: 0,
  }));
  let total = 0;
  let moved = 0;
  lineup.forEach((a, i) => {
    const b = blockOf(column[i]);
    const shift = ownBlock(i) - b;
    if (shift !== 0) moved++;
    groups[b].members.push({
      playerTag: a.playerTag,
      name: a.name,
      thLevel: a.thLevel,
      mapPosition: i + 1,
      tripleChance: chance[i][b],
      expectedStars: stars[i][b],
      moved: shift,
    });
    groups[b].expectedStars += stars[i][b];
    total += stars[i][b];
  });

  return { groups, expectedStars: total, mirrorStars, moved };
}

/**
 * The attack groups for the next war the planner can still change — its planned lineup against the
 * opponent's revealed lineup. Null before the opponent is drawn (there is nothing to group against
 * yet) and when every war has started.
 */
export function nextWarGroups(input: PlannerInput, plan: SeasonPlan): AttackGroupPlan | null {
  const next = plan.rounds[0];
  if (!next) return null;
  const enemy = input.rounds.find((r) => r.roundNumber === next.roundNumber)?.enemyLineup;
  if (!enemy) return null;
  const byTag = new Map(input.accounts.map((a) => [a.playerTag, a] as const));
  const lineup = next.lineup.map((s) => byTag.get(s.playerTag)).filter((a): a is NonNullable<typeof a> => a != null);
  return formAttackGroups(lineup, enemy);
}
