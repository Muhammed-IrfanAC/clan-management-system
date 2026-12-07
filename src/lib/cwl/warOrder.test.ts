import { describe, it, expect } from 'vitest';
import { observedPlaysAs, observedWarOrder } from './warOrder';

describe('observedWarOrder', () => {
  it('scores the share of lineup-mates an account sat above, from -1 to +1', () => {
    const score = observedWarOrder([{ members: [{ tag: 'a', pos: 1 }, { tag: 'b', pos: 2 }, { tag: 'c', pos: 3 }] }]);
    expect(score.get('a')).toBe(1);
    expect(score.get('b')).toBe(0);
    expect(score.get('c')).toBe(-1);
  });

  it('combines several wars, and does not reward an account just for having more of them', () => {
    const score = observedWarOrder([
      { members: [{ tag: 'a', pos: 1 }, { tag: 'b', pos: 2 }] },
      { members: [{ tag: 'a', pos: 2 }, { tag: 'b', pos: 1 }] },
      { members: [{ tag: 'a', pos: 1 }, { tag: 'c', pos: 2 }] },
      { members: [{ tag: 'd', pos: 1 }, { tag: 'e', pos: 2 }] },
    ]);
    // a: above b once, below b once, above c once → 2 of 3.
    expect(score.get('a')).toBeCloseTo(1 / 3);
    // d sat above its only lineup-mate, in one war: still the top score.
    expect(score.get('d')).toBe(1);
  });

  it('gives no score to an account never fielded with another', () => {
    const score = observedWarOrder([{ members: [{ tag: 'solo', pos: 1 }] }]);
    expect(score.has('solo')).toBe(false);
  });
});

describe('observedPlaysAs', () => {
  const at = (when: number, ...m: [string, number][]) => ({ at: when, members: m.map(([tag, th], i) => ({ tag, th, pos: i + 1 })) });
  const now = new Map([['rushed', 17], ['top16', 16], ['low16', 16], ['17', 17]]);

  it('reads an account last placed among a lower TH as that TH', () => {
    const plays = observedPlaysAs([
      at(2, ['17', 17], ['top16', 16], ['rushed', 17], ['low16', 16]),
      at(1, ['rushed', 17], ['top16', 16]), // older: the latest war counts
    ], now);
    expect(plays.get('rushed')).toBe(16);
    expect(plays.has('17')).toBe(false); // in order: not returned
    expect(plays.has('top16')).toBe(false);
  });

  it('follows an account that has climbed out of the TH below', () => {
    const plays = observedPlaysAs([
      at(1, ['top16', 16], ['rushed', 17]),
      at(3, ['rushed', 17], ['top16', 16]), // its defences caught up
      at(2, ['top16', 16], ['rushed', 17]),
    ], now);
    expect(plays.has('rushed')).toBe(false);
  });

  it('ignores wars fought at another TH, and members without a TH', () => {
    const plays = observedPlaysAs([
      at(5, ['top16', 16], ['rushed', 16]), // before its upgrade to TH17
      at(4, ['top16', 16], ['rushed', 17]),
    ], now);
    expect(plays.get('rushed')).toBe(16);
    expect(observedPlaysAs([{ members: [{ tag: 'x', pos: 1 }, { tag: 'rushed', pos: 2, th: 17 }] }], now).has('rushed')).toBe(false);
  });
});
