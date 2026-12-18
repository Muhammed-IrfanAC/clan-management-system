import { describe, it, expect } from 'vitest';
import { groupStandings, leagueMoves, simulateGroup, warOutcome, WIN_BONUS, type ClanStanding, type SimWar } from './groupForecast';
import type { GroupWar, GroupWarSide } from './groupWars';

const sideOf = (tag: string, stars: number, destruction: number): GroupWarSide => ({ tag, name: tag, stars, destruction, attacks: 0, members: [] });
const war = (a: GroupWarSide, b: GroupWarSide, state = 'warEnded'): GroupWar => ({
  warTag: `#${a.tag}${b.tag}`, roundNumber: 1, state, teamSize: 15, startTime: null, endTime: null, clan: a, opponent: b,
});
const clans = ['A', 'B', 'C', 'D'].map((t) => ({ tag: t, name: t }));

describe('warOutcome', () => {
  it('decides on stars, then destruction', () => {
    expect(warOutcome({ stars: 40, destruction: 80 }, { stars: 39, destruction: 99 })).toBe('win');
    expect(warOutcome({ stars: 40, destruction: 80 }, { stars: 40, destruction: 81 })).toBe('loss');
    expect(warOutcome({ stars: 40, destruction: 80 }, { stars: 40, destruction: 80 })).toBe('tie');
  });
});

describe('groupStandings', () => {
  it('adds the win bonus, counts the live war apart and ranks by stars then destruction', () => {
    const table = groupStandings(clans, [
      war(sideOf('A', 40, 90), sideOf('B', 38, 95)),
      war(sideOf('C', 41, 92), sideOf('D', 41, 93)),
      war(sideOf('A', 12, 30), sideOf('C', 15, 35), 'inWar'),
    ]);
    const a = table.find((r) => r.tag === 'A')!;
    expect(a).toMatchObject({ stars: 40 + WIN_BONUS, wins: 1, losses: 0, warsEnded: 1, live: 12 });
    expect(table.find((r) => r.tag === 'D')).toMatchObject({ stars: 41 + WIN_BONUS, wins: 1 });
    // A 50 + 12 live, D 51, C 41 + 15 live, B 38.
    expect(table.map((r) => r.tag)).toEqual(['A', 'C', 'D', 'B']);
  });

  it('ignores a war in preparation', () => {
    const table = groupStandings(clans, [war(sideOf('A', 0, 0), sideOf('B', 0, 0), 'preparation')]);
    expect(table.every((r) => r.stars === 0 && r.warsEnded === 0)).toBe(true);
  });
});

describe('leagueMoves', () => {
  it('reads the league by its API name and drops demotions below eight clans', () => {
    expect(leagueMoves('Master League I', 8)).toEqual({ promoted: 1, demoted: 2 });
    expect(leagueMoves('Crystal League III', 8)).toEqual({ promoted: 2, demoted: 2 });
    expect(leagueMoves('Crystal League III', 6)).toEqual({ promoted: 2, demoted: 0 });
    expect(leagueMoves('Nonsense', 8)).toBeNull();
    expect(leagueMoves(null, 8)).toBeNull();
  });
});

describe('simulateGroup', () => {
  const standing = (tag: string, stars: number): ClanStanding => ({ tag, name: tag, stars, destruction: 0, wins: 0, losses: 0, ties: 0, warsEnded: 0, live: 0 });
  const sure = (n: number) => Array.from({ length: n }, () => ({ p: 1, q: 0 }));
  const never = (n: number) => Array.from({ length: n }, () => ({ p: 0, q: 1 }));

  it('settles certain wars exactly, bonus included', () => {
    const standings = [standing('A', 100), standing('B', 100), standing('C', 50), standing('D', 40)];
    const wars: SimWar[] = [{ a: 'A', b: 'B', slotsA: sure(5), slotsB: never(5) }];
    const out = simulateGroup(standings, wars, { promoted: 1, demoted: 1 }, { runs: 200 });
    expect(out.get('A')!.stars).toBe(100 + 15 + WIN_BONUS);
    expect(out.get('A')!.promoted).toBe(1);
    expect(out.get('B')!.places[1]).toBe(1);
    expect(out.get('D')!.demoted).toBe(1);
  });

  it('adds a live war to the stars it already has', () => {
    const out = simulateGroup([standing('A', 0), standing('B', 0)], [{ a: 'A', b: 'B', slotsA: [], slotsB: sure(1), starsA: 20, starsB: 3 }], null, { runs: 10 });
    expect(out.get('A')!.stars).toBe(20 + WIN_BONUS);
    expect(out.get('B')!.stars).toBe(6);
  });

  it('gives the same answer for the same inputs and sums every place to one', () => {
    const standings = [standing('A', 10), standing('B', 12), standing('C', 11)];
    const slots = Array.from({ length: 10 }, () => ({ p: 0.6, q: 0.05 }));
    const wars: SimWar[] = [{ a: 'A', b: 'B', slotsA: slots, slotsB: slots }, { a: 'B', b: 'C', slotsA: slots, slotsB: slots }];
    const one = simulateGroup(standings, wars, { promoted: 1, demoted: 1 });
    const two = simulateGroup(standings, wars, { promoted: 1, demoted: 1 });
    expect([...one]).toEqual([...two]);
    for (const o of one.values()) expect(o.places.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect([...one.values()].reduce((s, o) => s + o.promoted, 0)).toBeCloseTo(1);
  });
});
