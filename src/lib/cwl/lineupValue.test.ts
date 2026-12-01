import { describe, it, expect } from 'vitest';
import { averageMix, bestLineup, lineupOf, mirrorStars, opponentScenarios, upgradeMix, upgradeShares, type ValuedAccount } from './lineupValue';

const acc = (tag: string, thLevel: number, rank: number | null, stars: Record<number, number> | null): ValuedAccount => ({ playerTag: tag, name: tag, thLevel, rank, stars });

describe('opponent scenarios', () => {
  it('averages the TH mix over the wars, ignoring empty ones', () => {
    expect(averageMix([[18, 18, 17], [18, 17, 17], []])).toEqual({ 18: 1.5, 17: 1.5 });
  });

  it('shrinks each TH’s upgrade share toward the overall rate', () => {
    const pairs = [...Array(10).fill({ then: 18, now: 19 }), ...Array(10).fill({ then: 17, now: 17 })];
    const s = upgradeShares(pairs, 10); // overall 50%
    expect(s[18]).toBeCloseTo((10 + 5) / 20);
    expect(s[17]).toBeCloseTo((0 + 5) / 20);
  });

  it('moves the upgraded share one TH up, never past the newest TH, and caps at everyone', () => {
    expect(upgradeMix({ 18: 10, 17: 10 }, { 18: 0.5, 17: 0.2 }, 1, 19)).toEqual({ 18: 5 + 2, 19: 5, 17: 8 });
    expect(upgradeMix({ 19: 4 }, { 19: 0.9 }, 1, 19)).toEqual({ 19: 4 });
    expect(upgradeMix({ 18: 4 }, { 18: 0.6 }, 2, 19)).toEqual({ 18: 0, 19: 4 });
  });

  it('rounds a mix to a war of the given size, strongest first', () => {
    expect(lineupOf({ 19: 1.4, 18: 1.3, 17: 0.3 }, 5)).toEqual([19, 19, 18, 18, 17]);
    expect(lineupOf({}, 5)).toEqual([]);
  });

  it('plans from half to twice our own upgrade pace', () => {
    const wars = opponentScenarios({ 18: 4 }, { 18: 0.5 }, 4, 19);
    expect(wars).toEqual([[19, 18, 18, 18], [19, 19, 18, 18], [19, 19, 19, 18], [19, 19, 19, 19]]);
  });
});

describe('lineup value', () => {
  it('pairs our map order (TH, then rank) with the opponents’ position by position', () => {
    const a = acc('a', 19, 5, { 19: 2.5, 18: 2.9 });
    const b = acc('b', 17, 1, { 19: 2.2, 18: 2.7 });
    const r = mirrorStars([b, a], [19, 18]);
    expect(r.bySlot).toEqual([2.5, 2.7]);
    expect(r.total).toBeCloseTo(5.2);
  });

  it('takes whoever adds the most stars, whatever their TH, and only falls back to unvalued accounts', () => {
    const pool = [
      acc('weak19', 19, 40, { 19: 1.9, 18: 2.4 }),
      acc('ace17', 17, 2, { 19: 2.4, 18: 2.8 }),
      acc('mid18', 18, 10, { 19: 2.2, 18: 2.6 }),
      acc('unranked', 19, null, null),
    ];
    const wars = [[19, 19], [19, 18]];
    expect(bestLineup(pool, 2, wars).map((a) => a.playerTag)).toEqual(['mid18', 'ace17']);
    expect(bestLineup(pool, 4, wars).map((a) => a.playerTag)).toEqual(['weak19', 'unranked', 'mid18', 'ace17']);
  });
});
