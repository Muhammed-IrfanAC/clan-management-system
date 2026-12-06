import { describe, it, expect } from 'vitest';
import {
  attackerSkill,
  baseLogit,
  baseRanks,
  carriedStanding,
  COEFFICIENTS,
  leagueWeight,
  expectedStars,
  FAIL_STARS,
  LEAGUE_SPREAD,
  leagueStrength,
  leagueTopShare,
  mapBases,
  MAX_TH,
  mirrorChance,
  newcomerOffset,
  playedAsThs,
  RANKED,
  rankedHistory,
  rankedLogit,
  rateAccounts,
  ratedHistory,
  RATING,
  stepRating,
  tripleChance,
  UNKNOWN_LEAGUE_STRENGTH,
  UNRATED,
  warPositions,
  type AccountRating,
  type StoredAttack,
  type StoredRankedAttack,
} from './attackModel';
import { isUnranked } from './leagues';

const DAY = 86_400_000;

describe('skill', () => {
  it('weights a league by its TH: cheap where leagues are bunched, extra at TH18 and up', () => {
    // The top ~0.3–0.5% at TH9 (tier 8) and at TH15 (Dragon 30): rarity is cheap where everyone sits in a few leagues.
    expect(leagueTopShare(9, 8)).toBeCloseTo(leagueTopShare(15, 30)!, 2);
    expect(attackerSkill(9, 8)).toBeLessThan(attackerSkill(15, 30));
    // TH18 and up carry their own correction on top of the spread weight; TH19 shares TH18's.
    expect(leagueWeight(18)).toBeCloseTo(COEFFICIENTS.league + COEFFICIENTS.leagueTh18);
    expect(leagueWeight(18)).toBeGreaterThan(leagueWeight(17));
    expect(leagueWeight(19)).toBe(leagueWeight(18));
  });

  it('adds the rating to the league', () => {
    const r: AccountRating = { ...UNRATED, mean: 0.4, attacks: 100 };
    const settled: AccountRating = { ...UNRATED, attacks: 100 };
    expect(attackerSkill(17, 32, r)).toBeCloseTo(attackerSkill(17, 32, settled) + 0.4);
  });

  it('discounts an account new to our wars, less with every attack', () => {
    const after = (attacks: number): AccountRating => ({ ...UNRATED, attacks });
    expect(newcomerOffset(0)).toBeCloseTo(-RATING.newcomerPenalty);
    expect(newcomerOffset(4)).toBeCloseTo(-RATING.newcomerPenalty / Math.E);
    expect(newcomerOffset(40)).toBeGreaterThan(-0.001);
    expect(attackerSkill(16, 31)).toBeLessThan(attackerSkill(16, 31, after(3)));
    expect(mirrorChance(16, 31)).toBeLessThan(mirrorChance(16, 31, after(30)));
  });

  it('does not rank an account lower for having played fewer wars, once past the newcomer discount', () => {
    // A discount on the war count once did exactly that (−0.77 at 12 attacks against −0.28 at 57), tuned
    // on unused attacks in wars already won 100%. What is left fades within a dozen attacks.
    const after = (attacks: number): AccountRating => ({ ...UNRATED, attacks });
    expect(attackerSkill(19, 33, after(57)) - attackerSkill(19, 33, after(12))).toBeLessThan(0.05);
    expect(mirrorChance(19, 33, after(57)) - mirrorChance(19, 33, after(12))).toBeLessThan(0.01);
  });

  it('treats a missing or zero tier as unranked', () => {
    expect(isUnranked(null)).toBe(true);
    expect(isUnranked(0)).toBe(true);
    expect(isUnranked(1)).toBe(false);
  });
});

describe('league strength', () => {
  it('reads a tier as the share of players at that TH in it or above', () => {
    // Electro 32+ is the top ~3.1% of TH17s, ~17% of TH18s and ~50% of TH19s (ClashSpot 2026-12-03,
    // after the TH19 release moved the top of TH18 up a level).
    expect(leagueTopShare(17, 32)).toBeCloseTo(0.0309, 3);
    expect(leagueTopShare(18, 32)).toBeCloseTo(0.1719, 3);
    expect(leagueTopShare(19, 32)).toBeCloseTo(0.5049, 3);
    // The percentile, weighted by how spread out the TH's leagues are (TH17 ×1.20, TH9 ×0.46).
    expect(leagueStrength(17, 32)).toBeCloseTo(-Math.log10(0.0309) * LEAGUE_SPREAD[17], 2);
    expect(LEAGUE_SPREAD[18]).toBe(1);
    expect(LEAGUE_SPREAD[9]).toBeCloseTo(0.459, 2);
    expect(LEAGUE_SPREAD[16]).toBeCloseTo(1.358, 2);
    // The same tier is far less rare at TH19 than at TH18.
    expect(leagueStrength(19, 34)).toBeLessThan(leagueStrength(18, 34));
  });

  it('falls back to the family median when the league is unknown and clamps odd THs', () => {
    expect(leagueStrength(16, null)).toBe(UNKNOWN_LEAGUE_STRENGTH);
    expect(leagueStrength(16, 0)).toBe(UNKNOWN_LEAGUE_STRENGTH);
    expect(leagueStrength(20, 30)).toBe(leagueStrength(MAX_TH, 30));
    expect(leagueStrength(5, 3)).toBe(leagueStrength(7, 3));
  });
});

describe('baseLogit — parity with the fitting script', () => {
  // Fixtures printed by `scripts/attack-model/model.py --export` from the unrounded fit.
  it.each([
    [{ attackerTh: 17, defenderTh: 17, leagueTier: 32, cwl: true }, 1.9379],
    [{ attackerTh: 15, defenderTh: 17, leagueTier: 29, cwl: true }, 0.5504],
    [{ attackerTh: 18, defenderTh: 17, leagueTier: 34, cwl: true }, 3.3461],
    [{ attackerTh: 12, defenderTh: 15, leagueTier: 20, cwl: false, cleanup: true, secondAttack: true }, -2.004],
    [{ attackerTh: 16, defenderTh: 17, leagueTier: 31, cwl: false, leagueImputed: true }, 1.5126],
    [{ attackerTh: 10, defenderTh: 14, leagueTier: 12, cwl: true }, -2.8667],
    [{ attackerTh: 19, defenderTh: 19, leagueTier: 34, cwl: true }, 0.1604],
    [{ attackerTh: 19, defenderTh: 18, leagueTier: 35, cwl: false }, 2.6392],
    // Base strength: a near-top TH18 base at mirror, and a weak TH18 base a quarter of the map above the attacker.
    [{ attackerTh: 18, defenderTh: 18, leagueTier: 33, cwl: true, baseRank: 0.45 }, 0.6725],
    [{ attackerTh: 17, defenderTh: 18, leagueTier: 32, cwl: false, secondAttack: true, baseRank: -0.3, mapGap: 0.25 }, 1.1902],
  ])('%o → %f', (ctx, logit) => {
    expect(baseLogit(ctx)).toBeCloseTo(logit, 2);
  });
});

describe('triple chance and expected stars', () => {
  const mirror = { attackerTh: 17, defenderTh: 17, leagueTier: 32, cwl: true };

  it('falls with every level hit up and rises with league', () => {
    const at = (up: number, tier = 32) => tripleChance({ ...mirror, defenderTh: 17 + up, leagueTier: tier });
    expect(at(-1)).toBeGreaterThan(at(0));
    expect(at(0)).toBeGreaterThan(at(1));
    expect(at(1)).toBeGreaterThan(at(2));
    expect(at(0, 34)).toBeGreaterThan(at(0, 32));
    expect(at(0, 32)).toBeGreaterThan(at(0, 30));
  });

  it('lifts or lowers the chance by the account’s rating', () => {
    const good: AccountRating = { ...UNRATED, mean: 0.5, variance: 0.05 };
    const bad: AccountRating = { ...UNRATED, mean: -0.5, variance: 0.05 };
    expect(tripleChance(mirror, good)).toBeGreaterThan(tripleChance(mirror));
    expect(tripleChance(mirror, bad)).toBeLessThan(tripleChance(mirror));
  });

  it('scores a fail lower only on a big hit-up', () => {
    const p = tripleChance(mirror);
    expect(expectedStars(mirror)).toBeCloseTo(3 * p + (1 - p) * FAIL_STARS.upToTwo);
    const reach = { ...mirror, attackerTh: 14, defenderTh: 17 };
    const q = tripleChance(reach);
    expect(expectedStars(reach)).toBeCloseTo(3 * q + (1 - q) * FAIL_STARS.threeOrMore);
  });
});

describe('base strength', () => {
  it('ranks each base among the lineup’s bases of its own TH, strongest first', () => {
    const r = baseRanks([19, 19, 19, 18, 17, 17]);
    expect(r[0]).toBeCloseTo(1 / 3);
    expect(r[1]).toBeCloseTo(0);
    expect(r[2]).toBeCloseTo(-1 / 3);
    expect(r[3]).toBe(0); // a TH's only base is a mid base
    expect(r.slice(4)).toEqual([0.25, -0.25]);
    expect(baseRanks([])).toEqual([]);
  });

  it('reads a war’s map from stored positions, which have gaps in CWL', () => {
    const map = warPositions(
      [{ tag: 'e3', th: 18, pos: 9 }, { tag: 'e1', th: 19, pos: 2 }, { tag: 'e2', th: 18, pos: 5 }, { tag: 'e4', th: 18, pos: 14 }],
      [{ tag: '#B', pos: 30 }, { tag: '#A', pos: 4 }, { tag: '#GONE', pos: null }],
    );
    expect(map.defenders.get('e1')).toEqual({ th: 19, baseRank: 0, share: 0.25 });
    expect(map.defenders.get('e2')!.baseRank).toBeCloseTo(1 / 3); // the top TH18 base
    expect(map.defenders.get('e4')).toMatchObject({ share: 1 });
    expect(map.defenders.get('e4')!.baseRank).toBeCloseTo(-1 / 3);
    expect([...map.attackers]).toEqual([['#A', 0.5], ['#B', 1]]); // no position: not on the map
  });

  it('reads a base below a lower TH as that TH: the game orders the map by war weight', () => {
    // A rushed TH19 under a TH18, and a TH18 under a TH17 further down.
    expect(playedAsThs([19, 19, 18, 19, 18, 17, 18])).toEqual([19, 19, 18, 18, 18, 17, 17]);
    expect(playedAsThs([18, 18, 17])).toEqual([18, 18, 17]); // in order: unchanged
    expect(playedAsThs([])).toEqual([]);
    // The rushed TH19 joins the TH18 block at its place on the map.
    const bases = mapBases([19, 18, 19, 18]);
    expect(bases.map((b) => b.th)).toEqual([19, 18, 18, 18]);
    expect(bases[0].baseRank).toBe(0); // the only TH19 left
    expect(bases.slice(1).map((b) => b.baseRank)).toEqual(baseRanks([18, 18, 18]));
  });

  it('carries the TH a base plays as into a war’s map', () => {
    const map = warPositions(
      [{ tag: 'e1', th: 19, pos: 1 }, { tag: 'e2', th: 18, pos: 2 }, { tag: 'e3', th: 19, pos: 3 }],
      [],
    );
    expect(map.defenders.get('e1')!.th).toBe(19);
    expect(map.defenders.get('e3')).toMatchObject({ th: 18, baseRank: -0.25 });
  });

  it('makes the top base of a TH harder than its bottom one, and a base above the attacker’s place harder still', () => {
    const mirror = { attackerTh: 18, defenderTh: 18, leagueTier: 33, cwl: true };
    expect(baseLogit({ ...mirror, baseRank: 0.5 }) - baseLogit({ ...mirror, baseRank: -0.5 })).toBeCloseTo(COEFFICIENTS.baseRank);
    expect(tripleChance({ ...mirror, baseRank: 0.5 })).toBeLessThan(tripleChance(mirror));
    expect(tripleChance({ ...mirror, baseRank: -0.5 })).toBeGreaterThan(tripleChance(mirror));
    expect(baseLogit({ ...mirror, mapGap: 0.3 })).toBeLessThan(baseLogit(mirror));
    expect(baseLogit({ ...mirror, baseRank: 0, mapGap: 0 })).toBe(baseLogit(mirror));
  });

  it('credits a triple on the enemy’s best base more than one on its weakest', () => {
    const base = baseLogit({ attackerTh: 18, defenderTh: 18, leagueTier: 33, cwl: false });
    const attack = { tripled: true, at: 0, attackerTh: 18, cwl: false };
    const top = stepRating(UNRATED, base + COEFFICIENTS.baseRank * 0.5, attack).rating.mean;
    const bottom = stepRating(UNRATED, base - COEFFICIENTS.baseRank * 0.5, attack).rating.mean;
    expect(top).toBeGreaterThan(bottom);
  });
});

describe('rating filter — parity with the fitting script', () => {
  it('reproduces the exported synthetic history step by step', () => {
    const history = [
      { base: 1.2, at: 0, attackerTh: 16, cwl: false, tripled: true },
      { base: 0.4, at: 1 * DAY, attackerTh: 16, cwl: false, tripled: false },
      { base: 1.8, at: 5 * DAY, attackerTh: 16, cwl: true, tripled: true },
      { base: 0.9, at: 6 * DAY, attackerTh: 17, cwl: true, tripled: true }, // TH upgrade
      { base: 1.5, at: 40 * DAY, attackerTh: 17, cwl: true, tripled: false },
    ];
    const expected = [0.6359407083422377, 0.5146221512219746, 0.7873768654776364, 0.6438069670436867, 0.7914207475208607];
    let r: AccountRating = UNRATED;
    history.forEach((h, i) => {
      const step = stepRating(r, h.base, h);
      expect(step.predicted).toBeCloseTo(expected[i], 10);
      r = step.rating;
    });
    expect(r.mean).toBeCloseTo(-0.13268809989662284, 10);
    expect(r.variance).toBeCloseTo(0.34692784154695305, 10);
    expect(r.attacks).toBe(5);
  });

  it('counts the newcomer discount on the player: the exported history with an alt attacking in between', () => {
    // model.py's second rating fixture: account #X as above, the same player's #Y in between.
    const history = [
      { tag: '#X', base: 1.2, at: 0, attackerTh: 16, cwl: false, tripled: true },
      { tag: '#Y', base: 0.7, at: DAY / 24, attackerTh: 15, cwl: false, tripled: true },
      { tag: '#X', base: 0.4, at: 1 * DAY, attackerTh: 16, cwl: false, tripled: false },
      { tag: '#Y', base: 1.1, at: 2 * DAY, attackerTh: 15, cwl: true, tripled: true },
      { tag: '#Y', base: 0.2, at: 3 * DAY, attackerTh: 15, cwl: true, tripled: false },
      { tag: '#X', base: 1.8, at: 5 * DAY, attackerTh: 16, cwl: true, tripled: true },
      { tag: '#X', base: 0.9, at: 6 * DAY, attackerTh: 17, cwl: true, tripled: true },
      { tag: '#X', base: 1.5, at: 40 * DAY, attackerTh: 17, cwl: true, tripled: false },
    ];
    const ratings = new Map<string, AccountRating>();
    history.forEach((h, seen) => {
      ratings.set(h.tag, stepRating({ ...(ratings.get(h.tag) ?? UNRATED), playerAttacks: seen }, h.base, h).rating);
    });
    expect(ratings.get('#X')!.mean).toBeCloseTo(-0.16672754180796953, 10);
    expect(ratings.get('#X')!.variance).toBeCloseTo(0.34915006559823913, 10);
    expect(ratings.get('#Y')!.mean).toBeCloseTo(0.0789572595462402, 10);
    expect(ratings.get('#Y')!.variance).toBeCloseTo(0.3132905112402733, 10);
    expect(ratings.get('#X')!.attacks).toBe(5);
  });

  it('never lets the variance exceed the prior, even after a TH upgrade', () => {
    let r: AccountRating = UNRATED;
    r = stepRating(r, 1, { tripled: true, at: 0, attackerTh: 15, cwl: true }).rating;
    const upgraded = stepRating(r, 1, { tripled: true, at: DAY, attackerTh: 16, cwl: true });
    expect(upgraded.rating.variance).toBeLessThan(RATING.priorVariance);
    expect(r.variance).toBeLessThan(RATING.priorVariance);
  });

  it('lowers the rating after a miss, a regular-war miss never more than a CWL one', () => {
    const cwl = stepRating(UNRATED, 1, { tripled: false, at: 0, attackerTh: 16, cwl: true }).rating;
    const regular = stepRating(UNRATED, 1, { tripled: false, at: 0, attackerTh: 16, cwl: false }).rating;
    expect(cwl.mean).toBeLessThanOrEqual(regular.mean);
    expect(regular.mean).toBeLessThan(0);
  });
});

describe('ratedHistory', () => {
  const row = (over: Partial<StoredAttack>): StoredAttack => ({
    round_id: 'w1', attack_order: 1, attacker_tag: '#A', attacker_th: 16, defender_tag: '#E1', defender_th: 16,
    stars: 3, first_seen_at: '2026-10-20T10:00:00Z', attacker_league_tier_id: 105000031, ...over,
  });

  it('drops hits on tripled bases, marks cleanups and second attacks', () => {
    const history = ratedHistory({
      regular: [
        row({ attack_order: 1, attacker_tag: '#A', defender_tag: '#E1', stars: 2 }),
        row({ attack_order: 2, attacker_tag: '#B', defender_tag: '#E1', stars: 3 }), // cleanup
        row({ attack_order: 3, attacker_tag: '#A', defender_tag: '#E1', stars: 1 }), // dead: base already tripled
        row({ attack_order: 4, attacker_tag: '#B', defender_tag: '#E2', stars: 3 }), // #B's second attack
      ],
      cwl: [],
      current: new Map(),
    });
    expect(history.map((h) => [h.attackerTag, h.cleanup, h.secondAttack, h.tripled])).toEqual([
      ['#A', false, false, false],
      ['#B', true, false, true],
      ['#B', false, true, true],
    ]);
    expect(history.every((h) => !h.cwl && h.leagueTier === 31 && !h.leagueImputed)).toBe(true);
  });

  it('falls back to today’s league for old rows, skips excluded wars and unranked attackers', () => {
    const history = ratedHistory({
      regular: [row({ round_id: 'hard', attacker_tag: '#A' })],
      cwl: [
        row({ round_id: 'c1', attacker_tag: '#A', attacker_league_tier_id: null }),
        row({ round_id: 'c1', attack_order: 2, attacker_tag: '#U', defender_tag: '#E2', attacker_league_tier_id: 105000000 }),
      ],
      current: new Map([['#A', { tier: 33, th: 16 }]]),
      excludedWars: new Set(['hard']),
    });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ attackerTag: '#A', cwl: true, leagueTier: 33, leagueImputed: true });
  });

  it('rates a hit on a rushed base as a hit on the TH it plays as', () => {
    const positions = new Map([
      ['w1', warPositions([{ tag: '#E1', th: 16, pos: 1 }, { tag: '#E2', th: 17, pos: 2 }], [{ tag: '#A', pos: 2 }])],
    ]);
    const [rushed, unmapped] = ratedHistory({
      regular: [row({ defender_tag: '#E2', defender_th: 17 }), row({ round_id: 'w2', defender_tag: '#E2', defender_th: 17 })],
      cwl: [],
      current: new Map(),
      positions,
    });
    expect(rushed.defenderTh).toBe(16); // a TH17 under a TH16: no hit-up
    expect(unmapped.defenderTh).toBe(17); // no stored map: its own TH
  });

  it('carries the strength of the base hit when the war’s map is known', () => {
    const positions = new Map([
      ['w1', warPositions(
        [{ tag: '#E1', th: 16, pos: 1 }, { tag: '#E2', th: 16, pos: 2 }, { tag: '#E3', th: 15, pos: 3 }, { tag: '#E4', th: 15, pos: 4 }],
        [{ tag: '#X', pos: 1 }, { tag: '#Y', pos: 2 }, { tag: '#A', pos: 3 }, { tag: '#Z', pos: 4 }],
      )],
    ]);
    // Rows come back war by war: both w1 attacks, then w2's.
    const [top, stranger, unmapped] = ratedHistory({
      regular: [
        row({ defender_tag: '#E1' }), // our #3 hits their #1, the stronger of two TH16 bases
        row({ round_id: 'w2', defender_tag: '#E1' }), // a war with no stored map
        row({ attack_order: 2, attacker_tag: '#NOPOS', defender_tag: '#E2' }), // attacker not on our map
      ],
      cwl: [],
      current: new Map(),
      positions,
    });
    expect(top.baseRank).toBeCloseTo(0.25);
    expect(top.mapGap).toBeCloseTo(0.75 - 0.25);
    expect(unmapped.baseRank).toBeUndefined();
    expect(unmapped.mapGap).toBeUndefined();
    expect(stranger.baseRank).toBeCloseTo(-0.25);
    expect(stranger.mapGap).toBeUndefined();
    expect(baseLogit(top)).toBeLessThan(baseLogit(unmapped));
  });

  it('reads today’s tier at today’s TH for an attack made before an upgrade', () => {
    const [old] = ratedHistory({
      regular: [row({ attacker_th: 16, defender_th: 16, attacker_league_tier_id: null })],
      cwl: [],
      current: new Map([['#A', { tier: 33, th: 18 }]]),
    });
    expect(old).toMatchObject({ attackerTh: 16, leagueTier: 33, leagueTh: 18, leagueImputed: true });
    // Electro 33 is the top ~9% of TH18s but the top 0.02% of TH16s — the attack is judged on the first.
    expect(old.leagueStrength).toBeCloseTo(leagueStrength(18, 33)); // no kept weeks: nothing to carry
    expect(baseLogit(old)).toBeLessThan(baseLogit({ ...old, leagueTh: undefined, leagueStrength: undefined }));
    expect(leagueStrength(18, 33)).toBeLessThan(leagueStrength(16, 33) / 2);
  });

  it('rates accounts from the history, oldest attack first', () => {
    const history = ratedHistory({
      regular: [],
      cwl: [
        row({ round_id: 'c2', first_seen_at: '2026-10-22T10:00:00Z', stars: 3 }),
        row({ round_id: 'c1', first_seen_at: '2026-10-21T10:00:00Z', stars: 2 }),
      ],
      current: new Map(),
    });
    const r = rateAccounts(history).get('#A')!;
    expect(r.attacks).toBe(2);
    expect(r.lastAt).toBe(Date.parse('2026-10-22T10:00:00Z'));
  });
});

describe('rateAccounts — a player’s linked accounts', () => {
  const attack = (attackerTag: string, day: number, tripled = true) => ({
    attackerTag, at: day * DAY, tripled, attackerTh: 17, defenderTh: 17, leagueTier: 31, cwl: true, cleanup: false, secondAttack: false,
  });
  // Twenty attacks on the main, then the alt's first two.
  const history = [...Array.from({ length: 20 }, (_, i) => attack('#MAIN', i)), attack('#ALT', 30, false), attack('#ALT', 31)];
  const personOf = new Map([['#MAIN', 'p1'], ['#ALT', 'p1'], ['#IDLE', 'p1'], ['#OTHER', 'p2']]);

  it('keeps a rating per account but counts the newcomer discount on the player', () => {
    const linked = rateAccounts(history, personOf);
    const alone = rateAccounts(history);
    expect(linked.get('#ALT')!.attacks).toBe(2);
    expect(linked.get('#ALT')!.playerAttacks).toBe(22);
    expect(linked.get('#MAIN')!.playerAttacks).toBe(22); // the alt's later attacks included
    // The main's own rating is untouched by the link: it attacked first.
    expect(linked.get('#MAIN')!.mean).toBeCloseTo(alone.get('#MAIN')!.mean, 12);
    // A known player's alt is not a newcomer: no discount in its chance or its skill.
    const ctx = { attackerTh: 17, defenderTh: 17, leagueTier: 31, cwl: true };
    expect(tripleChance(ctx, linked.get('#ALT'))).toBeGreaterThan(tripleChance(ctx, alone.get('#ALT')));
    expect(tripleChance(ctx, { ...linked.get('#ALT')!, playerAttacks: undefined })).toBeLessThan(tripleChance(ctx, linked.get('#ALT')));
    // Its miss was a bigger surprise without the discount, so the rating itself took it harder.
    const first = (r: Map<string, AccountRating>) => r.get('#ALT')!.mean;
    expect(first(rateAccounts(history.slice(0, 21), personOf))).toBeLessThan(first(rateAccounts(history.slice(0, 21))));
  });

  it('returns a linked account with no attacks as unrated but known, and leaves strangers out', () => {
    const linked = rateAccounts(history, personOf);
    expect(linked.get('#IDLE')).toEqual({ ...UNRATED, playerAttacks: 22 });
    expect(linked.has('#OTHER')).toBe(false);
    const ctx = { attackerTh: 17, defenderTh: 17, leagueTier: 31, cwl: true };
    expect(tripleChance(ctx, linked.get('#IDLE'))).toBeGreaterThan(tripleChance(ctx, UNRATED));
  });

  it('treats an unlinked account as its own player', () => {
    const r = rateAccounts([attack('#SOLO', 0), attack('#SOLO', 1)], personOf).get('#SOLO')!;
    expect(r.playerAttacks).toBe(2);
    expect(r.mean).toBeCloseTo(rateAccounts([attack('#SOLO', 0), attack('#SOLO', 1)]).get('#SOLO')!.mean, 12);
  });
});

describe('carriedStanding', () => {
  const MON = Date.parse('2026-11-02T05:00:00Z'); // a Ranked week start
  const W = 7 * DAY;
  const now = MON + 2 * DAY;

  it('keeps a pre-upgrade standing: Legend III at TH17 beats Legend III at TH18', () => {
    const weeks = [{ weekStart: MON - W, th: 17, tier: 34 }];
    const c = carriedStanding(18, 34, weeks, now);
    expect(c.from).toEqual(weeks[0]);
    expect(c.strength).toBeGreaterThan(leagueStrength(18, 34));
    // The league part equals the TH17 week's, expressed at TH18.
    expect(leagueWeight(18) * c.strength).toBeCloseTo(leagueWeight(17) * leagueStrength(17, 34));
  });

  it('uses the own tier when it is the best, and ignores weeks outside the last eight or not yet finished', () => {
    expect(carriedStanding(17, 34, [{ weekStart: MON - W, th: 17, tier: 32 }], now)).toEqual({ strength: leagueStrength(17, 34), from: null });
    expect(carriedStanding(18, 30, [{ weekStart: MON - 9 * W, th: 17, tier: 34 }], now).from).toBeNull();
    expect(carriedStanding(18, 30, [{ weekStart: MON, th: 17, tier: 34 }], now).from).toBeNull();
    expect(carriedStanding(18, 30, [{ weekStart: MON - 8 * W, th: 17, tier: 34 }], now).from).not.toBeNull();
  });
});

describe('ratedHistory — kept Ranked weeks', () => {
  const row = (over: Partial<StoredAttack>): StoredAttack => ({
    round_id: 'w1', attack_order: 1, attacker_tag: '#A', attacker_th: 17, defender_tag: '#E1', defender_th: 17,
    stars: 3, first_seen_at: '2026-10-21T10:00:00Z', attacker_league_tier_id: null, ...over,
  });
  const weeks = new Map([['#A', [
    { weekStart: Date.parse('2026-10-12T05:00:00Z'), th: 17, tier: 34 },
    { weekStart: Date.parse('2026-10-19T05:00:00Z'), th: 17, tier: 33 },
  ]]]);

  it('takes an old attack’s league from its own week instead of today’s', () => {
    const [a] = ratedHistory({ regular: [row({})], cwl: [], current: new Map([['#A', { tier: 30, th: 18 }]]), weeks });
    expect(a).toMatchObject({ leagueTier: 33, leagueImputed: false });
    expect(a.leagueTh).toBeUndefined();
    // ...and carries the better week before it (Legend III the week of Oct 12).
    expect(a.leagueStrength).toBeCloseTo(leagueStrength(17, 34));
  });
});

describe('Ranked attacks — parity with the fitting script', () => {
  // `model.py --export`: rankedLogit fixtures, (attacker TH, defender TH, tier) → logit.
  it.each([
    [17, 18, 32, 0.4359],
    [19, 19, 35, -2.076],
    [18, 17, 34, 1.2897],
    [16, 16, 29, 1.5949],
    [19, 19, 36, -1.4678], // Legend I: no attacks to fit yet, so Legend II's level
  ])('TH%i on TH%i in tier %i → %f', (attackerTh, defenderTh, tier, logit) => {
    expect(rankedLogit({ attackerTh, defenderTh, leagueTier: tier })).toBeCloseTo(logit, 2);
  });

  it('weights a Ranked attack at RANKED.weight in the filter: the exported history with two of its attacks Ranked', () => {
    const history = [
      { base: 1.2, at: 0, attackerTh: 16, cwl: false, tripled: true },
      { base: 0.4, at: 1 * DAY, attackerTh: 16, cwl: false, ranked: true, tripled: false },
      { base: 1.8, at: 5 * DAY, attackerTh: 16, cwl: true, tripled: true },
      { base: 0.9, at: 6 * DAY, attackerTh: 17, cwl: false, ranked: true, tripled: true },
      { base: 1.5, at: 40 * DAY, attackerTh: 17, cwl: true, tripled: false },
    ];
    const expected = [0.6359407083422377, 0.5146221512219746, 0.8032854904151516, 0.6662901052482424, 0.7942823276527776];
    let r: AccountRating = UNRATED;
    history.forEach((h, i) => {
      const step = stepRating(r, h.base, h);
      expect(step.predicted).toBeCloseTo(expected[i], 10);
      r = step.rating;
    });
    expect(r.mean).toBeCloseTo(-0.12571582252724206, 10);
    expect(r.variance).toBeCloseTo(0.36625864731847146, 10);
  });

  it('expects less in a harder league, and least in the Legend leagues', () => {
    const at = (tier: number) => rankedLogit({ attackerTh: 18, defenderTh: 18, leagueTier: tier, leagueStrength: 2 });
    expect(at(34)).toBeLessThan(at(33));
    expect(at(35)).toBeLessThan(at(34));
    expect(at(36)).toBe(at(35));
    expect(RANKED.weight).toBeGreaterThan(0);
    expect(RANKED.weight).toBeLessThan(1);
  });
});

describe('rankedHistory', () => {
  const row = (over: Partial<StoredRankedAttack>): StoredRankedAttack => ({
    player_tag: '#A', battle_at: '2026-10-21T10:00:00Z', attacker_th: 17, opponent_th: 18, attacker_league_tier_id: null, stars: 3, ...over,
  });
  const weeks = new Map([['#A', [
    { weekStart: Date.parse('2026-10-12T05:00:00Z'), th: 17, tier: 34 },
    { weekStart: Date.parse('2026-10-19T05:00:00Z'), th: 17, tier: 32 },
  ]]]);

  it('takes the stored tier, else its own week’s, and carries the better week before it', () => {
    const [stored, kept] = rankedHistory({ ranked: [row({ attacker_league_tier_id: 105000033 }), row({})], weeks });
    expect(stored).toMatchObject({ attackerTag: '#A', leagueTier: 33, ranked: true, cwl: false, tripled: true, attackerTh: 17, defenderTh: 18 });
    expect(kept.leagueTier).toBe(32);
    // Legend III the week before beats Electro 32: the carried standing, as for a war attack.
    expect(kept.leagueStrength).toBeCloseTo(leagueStrength(17, 34));
  });

  it('leaves out an attack whose league is not known, an unranked one and one without THs', () => {
    expect(rankedHistory({ ranked: [row({ battle_at: '2026-11-25T10:00:00Z' })], weeks })).toEqual([]);
    expect(rankedHistory({ ranked: [row({ attacker_league_tier_id: 105000000 })], weeks })).toEqual([]);
    expect(rankedHistory({ ranked: [row({ opponent_th: null })], weeks })).toEqual([]);
  });

  it('feeds the rating at the Ranked weight: a Ranked triple moves it less than a war triple', () => {
    const [ranked] = rankedHistory({ ranked: [row({ attacker_league_tier_id: 105000032, stars: 3 })] });
    const war = { ...ranked, ranked: false, attackerTag: '#B' };
    const ratings = rateAccounts([ranked, war]);
    expect(ratings.get('#A')!.mean).toBeGreaterThan(0);
    expect(ratings.get('#A')!.mean).toBeLessThan(ratings.get('#B')!.mean);
  });
});
