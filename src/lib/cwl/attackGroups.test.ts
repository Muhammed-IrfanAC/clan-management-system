import { describe, it, expect } from 'vitest';
import { assignMax, formAttackGroups, groupLabel, isTargeting, nextWarGroups, type GroupAttacker } from './attackGroups';
import { planSeason, type PlannerInput } from './planner';
import { UNRATED } from './attackModel';

const TIER = 30;

function attacker(tag: string, thLevel: number, mean = 0): GroupAttacker {
  return { playerTag: tag, name: tag, thLevel, leagueTier: TIER, rating: { ...UNRATED, mean, variance: 0.1, attacks: 30 } };
}

describe('assignMax', () => {
  it('finds the assignment with the largest total, not the greedy one', () => {
    // Greedy takes 10 for row 0 and is left with 1; the best total is 9 + 9.
    expect(assignMax([[10, 9], [9, 1]])).toEqual([1, 0]);
  });

  it('gives every row its own column', () => {
    const w = Array.from({ length: 7 }, (_, i) => Array.from({ length: 7 }, (_, j) => ((i * 7 + j * 3) % 11) / 10));
    expect([...assignMax(w)].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});

describe('formAttackGroups', () => {
  const even = (n: number, th = 17) => Array.from({ length: n }, (_, i) => attacker(`#P${String(i + 1).padStart(2, '0')}`, th));

  it('cuts the enemy map into blocks of five with as many attackers each', () => {
    const plan = formAttackGroups(even(15), new Array(15).fill(17))!;
    expect(plan.groups.map((g) => [g.label, g.baseFrom, g.baseTo, g.members.length])).toEqual([
      ['A', 1, 5, 5],
      ['B', 6, 10, 5],
      ['C', 11, 15, 5],
    ]);
    const tags = plan.groups.flatMap((g) => g.members.map((m) => m.playerTag));
    expect(new Set(tags).size).toBe(15);
  });

  it('leaves equal attackers in the block of their own map position', () => {
    const plan = formAttackGroups(even(15), new Array(15).fill(17))!;
    expect(plan.moved).toBe(0);
    expect(plan.groups[1].members.map((m) => m.mapPosition)).toEqual([6, 7, 8, 9, 10]);
  });

  it('sends a strong attacker low on the map up and a weak top one down', () => {
    // Ours: #1 is weak, #15 is strong. Theirs: five TH18 on top, then TH17s.
    const lineup = even(15);
    lineup[0] = attacker('#WEAK', 17, -1.5);
    lineup[14] = attacker('#STRONG', 17, 1.5);
    const enemy = [18, 18, 18, 18, 18, ...new Array(10).fill(17)];
    const plan = formAttackGroups(lineup, enemy)!;
    const groupOf = (tag: string) => plan.groups.find((g) => g.members.some((m) => m.playerTag === tag))!;
    expect(groupOf('#STRONG').label).toBe('A');
    expect(groupOf('#WEAK').label).not.toBe('A');
    expect(groupOf('#STRONG').members.find((m) => m.playerTag === '#STRONG')!.moved).toBe(2);
    expect(groupOf('#WEAK').members.find((m) => m.playerTag === '#WEAK')!.moved).toBeLessThan(0);
    expect(plan.expectedStars).toBeGreaterThan(plan.mirrorStars);
  });

  it('moves nobody when a move has to be worth more than it can gain', () => {
    const lineup = even(15);
    lineup[0] = attacker('#WEAK', 17, -1.5);
    lineup[14] = attacker('#STRONG', 17, 1.5);
    const enemy = [18, 18, 18, 18, 18, ...new Array(10).fill(17)];
    expect(formAttackGroups(lineup, enemy, { moveCost: 5 })!.moved).toBe(0);
    expect(formAttackGroups(lineup, enemy, { moveCost: 0 })!.moved).toBeGreaterThan(0);
  });

  it('lists members in map order and sums their stars', () => {
    const plan = formAttackGroups(even(10), new Array(10).fill(17))!;
    for (const g of plan.groups) {
      expect(g.members.map((m) => m.mapPosition)).toEqual([...g.members.map((m) => m.mapPosition)].sort((a, b) => a - b));
      expect(g.expectedStars).toBeCloseTo(g.members.reduce((s, m) => s + m.expectedStars, 0), 9);
    }
    expect(plan.expectedStars).toBeCloseTo(plan.groups.reduce((s, g) => s + g.expectedStars, 0), 9);
  });

  it('rates a member on the average of the group\'s bases', () => {
    // One TH18 among four TH17s: harder than a TH17 block, easier than a TH18 block.
    const mixed = formAttackGroups(even(5), [18, 17, 17, 17, 17])!.groups[0].members[0];
    const soft = formAttackGroups(even(5), [17, 17, 17, 17, 17])!.groups[0].members[0];
    const hard = formAttackGroups(even(5), [18, 18, 18, 18, 18])!.groups[0].members[0];
    expect(mixed.tripleChance).toBeLessThan(soft.tripleChance);
    expect(mixed.tripleChance).toBeGreaterThan(hard.tripleChance);
  });

  it('keeps a short lineup: fewer attackers than bases leaves places open', () => {
    const plan = formAttackGroups(even(13), new Array(15).fill(17))!;
    expect(plan.groups.reduce((s, g) => s + g.members.length, 0)).toBe(13);
    expect(plan.groups.every((g) => g.members.length <= 5)).toBe(true);
  });

  it('refuses an enemy lineup shorter than ours (a partial read) and an empty lineup', () => {
    expect(formAttackGroups(even(15), new Array(12).fill(17))).toBeNull();
    expect(formAttackGroups([], new Array(15).fill(17))).toBeNull();
  });

  it('is deterministic', () => {
    const lineup = even(30).map((a, i) => ({ ...a, rating: { ...UNRATED, mean: ((i * 7) % 5) / 5 - 0.4, variance: 0.1, attacks: 30 } }));
    const enemy = [...new Array(12).fill(18), ...new Array(18).fill(17)];
    expect(formAttackGroups(lineup, enemy)).toEqual(formAttackGroups(lineup, enemy));
  });
});

describe('nextWarGroups', () => {
  const input = (enemyLineup: number[] | null): PlannerInput => ({
    warSize: 5,
    accounts: Array.from({ length: 6 }, (_, i) => ({ playerTag: `#P${i}`, name: `P${i}`, thLevel: 17, leagueTier: TIER, starsSoFar: 0 })),
    rounds: [{ roundNumber: 2, enemyLineup }],
    futureOpponents: [],
  });

  it('groups the planned lineup of the next war against its revealed opponent', () => {
    const src = input([17, 17, 17, 17, 17]);
    const plan = planSeason(src);
    const groups = nextWarGroups(src, plan)!;
    expect(groups.groups).toHaveLength(1);
    expect(groups.groups[0].members.map((m) => m.playerTag).sort()).toEqual(plan.rounds[0].lineup.map((s) => s.playerTag).sort());
  });

  it('has nothing to group before the opponent is drawn', () => {
    const src = input(null);
    expect(nextWarGroups(src, planSeason(src))).toBeNull();
  });
});

describe('labels and settings', () => {
  it('letters the groups from the top of the map', () => {
    expect([0, 1, 5].map(groupLabel)).toEqual(['A', 'B', 'F']);
  });

  it('accepts only the two targeting modes a clan can use', () => {
    expect(isTargeting('mirror')).toBe(true);
    expect(isTargeting('groups')).toBe(true);
    expect(isTargeting('optimal')).toBe(false);
    expect(isTargeting(undefined)).toBe(false);
  });
});
