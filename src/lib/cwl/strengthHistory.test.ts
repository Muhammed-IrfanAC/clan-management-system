import { describe, it, expect } from 'vitest';
import { accountSeries, accountsAsOf, daysBefore, skillSeries, trendChange } from './strengthHistory';

const WEEK = (iso: string) => Date.parse(iso);

describe('daysBefore', () => {
  it('lists the days before, newest first, across a month end', () => {
    expect(daysBefore('2026-12-02', 3)).toEqual(['2026-12-01', '2026-11-30', '2026-11-29']);
  });
});

describe('accountsAsOf', () => {
  const now = Date.parse('2026-12-06T12:00:00Z'); // the week from Mon 30 Nov 05:00
  const weeks = new Map([['#A', [
    { weekStart: WEEK('2026-11-16T05:00:00Z'), th: 18, tier: 33 },
    { weekStart: WEEK('2026-11-23T05:00:00Z'), th: 19, tier: 34 },
  ]]]);
  const accounts = [{ playerTag: '#A', thLevel: 19, leagueTier: 35 }, { playerTag: '#B', thLevel: 17, leagueTier: 32 }];

  it('takes the league and TH of the week the day falls in', () => {
    const [a] = accountsAsOf(accounts, weeks, Date.parse('2026-11-18T06:00:00Z'), now);
    expect(a).toMatchObject({ leagueTier: 33, thLevel: 18 });
  });

  it('keeps the latest standing before a week without one, and today’s values in the current week', () => {
    expect(accountsAsOf(accounts, weeks, Date.parse('2026-11-30T04:00:00Z'), now)[0]).toMatchObject({ leagueTier: 34, thLevel: 19 });
    expect(accountsAsOf(accounts, weeks, Date.parse('2026-12-05T06:00:00Z'), now)[0]).toMatchObject({ leagueTier: 35, thLevel: 19 });
  });

  it('keeps today’s values for an account with no kept weeks, or none that early', () => {
    const [a, b] = accountsAsOf(accounts, weeks, Date.parse('2026-11-10T06:00:00Z'), now);
    expect(a).toMatchObject({ leagueTier: 35, thLevel: 19 });
    expect(b).toMatchObject({ leagueTier: 32, thLevel: 17 });
  });
});

describe('series', () => {
  const days = [
    { day: '2026-12-04', cuts: { goatFrom: 2, strongFrom: 1.2, mediumFrom: 0.2 } },
    { day: '2026-12-05', cuts: null },
    { day: '2026-12-06', cuts: { goatFrom: 2.1, strongFrom: 1.3, mediumFrom: 0.2 } },
  ];
  const rows = [
    { day: '2026-12-04', player_tag: '#A', skill: 2.05, rank: 4 },
    { day: '2026-12-06', player_tag: '#A', skill: 2.05, rank: 6 },
    { day: '2026-12-06', player_tag: '#B', skill: 0.5, rank: 40 },
  ];

  it('labels each day with its own cut-offs, and leaves a missing day empty', () => {
    expect(accountSeries('#A', days, rows)).toEqual([
      { day: '2026-12-04', skill: 2.05, rank: 4, tier: 'goat' },
      { day: '2026-12-05', skill: null, rank: null, tier: null },
      { day: '2026-12-06', skill: 2.05, rank: 6, tier: 'strong' },
    ]);
  });

  it('gives each account its strength per day, and the change from its first stored day to its last', () => {
    const skills = skillSeries(['#A', '#B'], days, rows);
    expect(skills.get('#A')).toEqual([2.05, null, 2.05]);
    expect(trendChange([null, 1.2, null, 1.5, null])).toBeCloseTo(0.3);
    expect(trendChange(skills.get('#B')!)).toBeNull(); // one day only
  });

});
