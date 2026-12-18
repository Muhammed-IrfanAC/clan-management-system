import { describe, it, expect } from 'vitest';
import {
  againstDefence,
  attackChance,
  fitOpponentModel,
  missRate,
  modelAttacks,
  normalCdf,
  readAttacker,
  remainingAttacks,
  sideForecast,
  slotGain,
  winChance,
  NON_TRIPLE,
  type PlayerProfile,
} from './opponentModel';
import { leagueStrength, UNKNOWN_LEAGUE_STRENGTH } from './attackModel';
import type { GroupWar, GroupWarSide } from './groupWars';

/** A side of `n` TH17s; `hit(i)` gives member i's attack on the other side's base i (stars), or null for none. */
function side(tag: string, n: number, hit: (i: number) => number | null, other: string, orderFrom = 1): GroupWarSide {
  const members = Array.from({ length: n }, (_, i) => {
    const stars = hit(i);
    return {
      tag: `${tag}${i}`,
      name: `${tag}${i}`,
      th: 17,
      pos: i + 1,
      attacks: stars == null ? [] : [{ defender: `${other}${i}`, stars, destruction: stars === 3 ? 100 : 60, order: orderFrom + i, duration: 120 }],
    };
  });
  const stars = members.reduce((s, m) => s + (m.attacks[0]?.stars ?? 0), 0);
  return { tag, name: tag, stars, destruction: 0, attacks: members.filter((m) => m.attacks.length).length, members };
}

function war(round: number, a: GroupWarSide, b: GroupWarSide, state = 'warEnded'): GroupWar {
  return { warTag: `#W${round}${a.tag}${b.tag}`, roundNumber: round, state, teamSize: a.members.length, startTime: null, endTime: null, clan: a, opponent: b };
}

const profiles = new Map<string, PlayerProfile>();

describe('readAttacker', () => {
  it('takes the best tier of the kept weeks, read at the profile TH', () => {
    expect(readAttacker({ th: 18, tiers: [30, 33, 31] }, 18)).toEqual({ leagueStrength: leagueStrength(18, 33), leagueTh: 18, unranked: false });
  });

  it('marks a player in no league any kept week as unranked', () => {
    expect(readAttacker({ th: 18, tiers: [0, 0] }, 18)).toMatchObject({ unranked: true, leagueStrength: UNKNOWN_LEAGUE_STRENGTH });
  });

  it('reads a player with no profile as an unknown league, not as unranked', () => {
    expect(readAttacker(undefined, 17)).toEqual({ leagueStrength: UNKNOWN_LEAGUE_STRENGTH, leagueTh: 17, unranked: false });
  });
});

describe('modelAttacks', () => {
  it('drops hits on an already-tripled base and marks a second hit on a damaged one as cleanup', () => {
    const a = side('#A', 3, () => null, '#B');
    // #A0 triples #B0, #A1 hits #B0 again (a dead hit), #A2 two-stars #B1.
    a.members[0].attacks = [{ defender: '#B0', stars: 3, destruction: 100, order: 1, duration: 90 }];
    a.members[1].attacks = [{ defender: '#B0', stars: 3, destruction: 100, order: 2, duration: 90 }];
    a.members[2].attacks = [{ defender: '#B1', stars: 2, destruction: 80, order: 3, duration: 90 }];
    const b = side('#B', 3, () => null, '#A');
    const rows = modelAttacks([war(1, a, b)], profiles);
    expect(rows.map((r) => [r.tag, r.tripled])).toEqual([['#A0', true], ['#A2', false]]);
    expect(rows.every((r) => r.clan === '#A' && r.defClan === '#B')).toBe(true);
  });
});

describe('fitOpponentModel', () => {
  // Clan #S triples everything, #W triples nothing, each against both other clans' bases.
  const wars: GroupWar[] = [];
  let round = 0;
  for (const [x, y] of [['#S', '#W'], ['#S', '#M'], ['#W', '#M']]) {
    round++;
    const hit = (tag: string) => (i: number) => (tag === '#S' ? 3 : tag === '#W' ? 2 : i % 2 ? 3 : 2);
    wars.push(war(round, side(x, 10, hit(x), y), side(y, 10, hit(y), x, 20)));
  }
  const model = fitOpponentModel(wars, profiles);

  it('reads the clan that triples everything as the stronger attacker', () => {
    expect(model.attack['#S']).toBeGreaterThan(0);
    expect(model.attack['#W']).toBeLessThan(0);
    expect(model.attacks).toBe(60);
  });

  it('predicts a higher triple chance for the stronger clan on the same base', () => {
    const a = { tag: '#X', th: 17, read: readAttacker(undefined, 17) };
    const base = { th: 17, baseRank: 0 };
    expect(attackChance(model, '#S', a, base, '#M')).toBeGreaterThan(attackChance(model, '#W', a, base, '#M'));
  });

  it('shrinks a clan with no ended war to the group miss rate and counts misses in ended wars', () => {
    const missing = side('#Q', 4, (i) => (i < 2 ? 3 : null), '#R');
    const m = fitOpponentModel([war(1, missing, side('#R', 4, () => 3, '#Q', 10))], profiles);
    // 2 of 8 slots missed in the group; #Q missed both, shrunk with 4 slots of the group's rate.
    expect(m.baseMiss).toBeCloseTo(2 / 8);
    expect(missRate(m, '#Q')).toBeCloseTo((2 + 4 * 0.25) / (4 + 4));
    expect(missRate(m, '#unknown')).toBeCloseTo(0.25);
  });

  it('counts no misses from a war still being fought', () => {
    const m = fitOpponentModel([war(1, side('#Q', 4, () => null, '#R'), side('#R', 4, () => null, '#Q'), 'inWar')], profiles);
    expect(m.miss).toEqual({});
  });
});

describe('star distribution of an attack', () => {
  it('splits a non-triple by the measured non-triple stars, and a miss scores nothing', () => {
    const d = slotGain({ p: 0.5, q: 0.1 });
    expect(d[3]).toBeCloseTo(0.45);
    expect(d[2]).toBeCloseTo(0.45 * NON_TRIPLE[2]);
    expect(d[0]).toBeCloseTo(0.1 + 0.45 * NON_TRIPLE[0]);
    expect(d.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });

  it('only counts the stars a hit adds to what the base already gave up', () => {
    const d = slotGain({ p: 1, q: 0, before: 2 });
    expect(d).toEqual([0, 1, 0, 0]);
  });

  it('adds the stars already scored to the forecast', () => {
    const f = sideForecast([{ p: 1, q: 0 }, { p: 1, q: 0 }], 10);
    expect(f.mean).toBeCloseTo(16);
    expect(f.variance).toBeCloseTo(0);
  });
});

describe('winChance', () => {
  it('is even for equal forecasts and follows the gap', () => {
    const a = { mean: 80, variance: 9 };
    expect(winChance(a, a)).toBeCloseTo(0.5);
    expect(winChance({ mean: 85, variance: 8 }, { mean: 80, variance: 8 })).toBeCloseTo(normalCdf(5 / 4));
    expect(winChance({ mean: 70, variance: 0 }, { mean: 60, variance: 0 })).toBe(1);
  });

  it('has a normal CDF accurate to the table', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 3);
    expect(normalCdf(-1)).toBeCloseTo(0.1587, 3);
  });
});

describe('againstDefence', () => {
  it('lowers a triple chance against a hard defence and leaves it alone against an average one', () => {
    const m = { defence: { '#H': 0.5 } } as unknown as Parameters<typeof againstDefence>[1];
    expect(againstDefence(0.8, m, '#H')).toBeLessThan(0.8);
    expect(againstDefence(0.8, m, '#N')).toBe(0.8);
  });
});

describe('remainingAttacks', () => {
  // Attacker i triples base k with chance 0.9 when the base is at or below its own place, 0.3 above.
  const chance = (i: number, k: number) => (k >= i ? 0.9 : 0.3);

  it('sends the attackers still to go to the open bases that give the most stars, not the top ones', () => {
    // Attackers 2 and 3 wait; bases 0, 1 (above them) and 4 are open.
    const slots = remainingAttacks({ lineupSize: 5, waiting: [2, 3], open: [{ index: 0, before: 0 }, { index: 1, before: 0 }, { index: 4, before: 0 }], missRate: 0, chance });
    expect(slots.map((s) => s.p).sort()).toEqual([0.3, 0.9]);
  });

  it('puts the clan\'s expected misses on the attackers still to go', () => {
    const slots = remainingAttacks({ lineupSize: 30, waiting: [28, 29], open: [{ index: 28, before: 0 }, { index: 29, before: 0 }], missRate: 0.05, chance });
    expect(slots.every((s) => Math.abs(s.q - 0.75) < 1e-9)).toBe(true);
  });

  it('leaves an attacker without a base when every base is tripled, and counts what a damaged base gave up', () => {
    expect(remainingAttacks({ lineupSize: 2, waiting: [1], open: [], missRate: 0, chance })).toEqual([]);
    const [slot] = remainingAttacks({ lineupSize: 2, waiting: [0, 1], open: [{ index: 1, before: 2 }], missRate: 0, chance });
    expect(slot.before).toBe(2);
  });
});
