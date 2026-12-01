import { describe, it, expect } from 'vitest';
import { defaultMiniFrom, draft, miniStartIndex, planClans, type DraftAccount, type DraftClan } from './draft';

const clans: DraftClan[] = [
  { clanId: 'A', name: '9.0', warSize: 2, size: 3 },
  { clanId: 'B', name: '9.1', warSize: 2, size: 2 },
  { clanId: 'C', name: 'Mini', warSize: 2, size: 10 },
];
const acc = (tag: string, rank: number | null, home: string | null, over: Partial<DraftAccount> = {}): DraftAccount => ({ playerTag: tag, name: tag, thLevel: 17, rank, homeClanId: home, ...over });
const tags = (r: ReturnType<typeof draft>, i: number) => r.clans[i].picks.map((p) => p.account.playerTag);

describe('draft', () => {
  const accounts = [
    acc('a1', 1, 'A'), acc('a2', 5, 'A'), acc('a3', 9, 'A'), acc('a4', 12, 'A'),
    acc('b1', 2, 'B'), acc('b2', 6, 'B'), acc('b3', 20, 'B'),
    acc('c1', 3, 'C'), acc('c2', null, 'C'),
  ];

  it('fills each clan from its own members plus what the clans above passed on, strongest first', () => {
    const r = draft(clans, accounts, { out: new Set() });
    expect(tags(r, 0)).toEqual(['a1', 'a2', 'a3']); // b1 (rank 2) is stronger but never moves up
    expect(tags(r, 1)).toEqual(['b1', 'b2']); // a4 came down but is weaker than both
    expect(tags(r, 2)).toEqual(['c1', 'a4', 'b3', 'c2']); // unranked last
    expect(r.clans[1].poolSize).toBe(4);
    expect(r.clans[0].picks.map((p) => p.bench)).toEqual([false, false, true]);
    expect(r.clans[2].picks.find((p) => p.account.playerTag === 'a4')!.movedDown).toBe(true);
    expect(r.unplaced).toEqual([]);
  });

  it('lets the next best move up when an account is crossed out, and keeps it out of every lower clan', () => {
    const r = draft(clans, accounts, { out: new Set(['a2']) });
    expect(tags(r, 0)).toEqual(['a1', 'a3', 'a4']);
    expect(r.clans.flatMap((c) => c.picks).some((p) => p.account.playerTag === 'a2')).toBe(false);
    expect(r.out.map((a) => a.playerTag)).toEqual(['a2']);
  });

  it('leaves the overflow of a full last clan unplaced', () => {
    const small = clans.map((c) => (c.clanId === 'C' ? { ...c, size: 1 } : c));
    const r = draft(small, accounts, { out: new Set() });
    expect(tags(r, 2)).toEqual(['c1']);
    expect(r.unplaced.map((a) => a.playerTag)).toEqual(['a4', 'b3', 'c2']);
  });

  it('puts an account whose home is not a season clan into the last clan’s pool', () => {
    const r = draft(clans, [acc('ore', 1, 'ORE'), acc('none', 2, null)], { out: new Set() });
    expect(tags(r, 0)).toEqual([]);
    expect(tags(r, 2)).toEqual(['ore', 'none']);
  });

  it('with opponents, takes the lineup with the most expected stars — a strong TH17 over a weak TH19', () => {
    const stars = (vs19: number, vs18: number) => ({ 18: vs18, 19: vs19 });
    const pool = [
      acc('th19-weak', 3, 'A', { thLevel: 19, stars: stars(2.0, 2.5) }),
      acc('th19-good', 1, 'A', { thLevel: 19, stars: stars(2.6, 2.9) }),
      acc('th17-ace', 2, 'A', { thLevel: 17, stars: stars(2.4, 2.8) }),
      acc('unranked', null, 'A', { thLevel: 19, stars: null }),
    ];
    const clan: DraftClan = { clanId: 'A', name: '9.0', warSize: 2, size: 3, opponents: [[19, 18], [19, 19]] };
    const r = draft([clan], pool, { out: new Set() });
    const picks = r.clans[0].picks;
    // map order: TH19 first, so the TH17 meets the second base
    expect(picks.map((p) => p.account.playerTag)).toEqual(['th19-good', 'th17-ace', 'th19-weak']);
    expect(picks.map((p) => p.bench)).toEqual([false, false, true]);
    expect(picks[0].expected).toBeCloseTo(2.6);
    expect(picks[1].expected).toBeCloseTo((2.8 + 2.4) / 2);
    expect(r.clans[0].expected).toBeCloseTo(2.6 + 2.6);
    expect(r.clans[0].steady).toBe(2);
    expect(r.unplaced.map((a) => a.playerTag)).toEqual(['unranked']); // never valued, so last
  });

  it('builds each clan from the leaders’ settings: its own opponents by default, another clan’s, or family rank', () => {
    const base: DraftClan[] = [
      { clanId: 'A', name: '9.0', warSize: 2, size: 3 },
      { clanId: 'B', name: '9.1', warSize: 2, size: 3 },
      { clanId: 'C', name: 'Mini', warSize: 2, size: 3 },
    ];
    const mixes = { A: { mix: { 18: 2 } }, B: { mix: { 17: 2 } } };
    const clans = planClans(base, { sizes: { A: 5 }, opponentsFrom: { B: 'A', C: '' } }, mixes, { 18: 0.5 }, 19);
    expect(clans.map((c) => c.size)).toEqual([5, 3, 3]);
    expect(clans[0].opponents).toEqual(clans[1].opponents); // 9.1 expects 9.0's opponents
    expect(clans[0].opponents![1]).toEqual([19, 18]); // half the TH18s upgraded
    expect(clans[2].opponents).toBeNull();
  });

  it('sends an account crossed out of a main clan to the first mini clan, and only a second cross-out takes it out of CWL', () => {
    const notMain = new Set(['a1', 'b1']);
    const r = draft(clans, accounts, { out: new Set(), notMain, miniFrom: 2 });
    expect(tags(r, 0)).toEqual(['a2', 'a3', 'a4']); // a1 skipped 9.0 …
    expect(tags(r, 1)).toEqual(['b2', 'b3']); // … and 9.1, as did b1
    expect(tags(r, 2)).toEqual(['a1', 'b1', 'c1', 'c2']); // both may play in Mini
    expect(r.clans[2].picks.find((p) => p.account.playerTag === 'a1')!.movedDown).toBe(true);
    const twice = draft(clans, accounts, { out: new Set(['a1']), notMain, miniFrom: 2 });
    expect(twice.out.map((a) => a.playerTag)).toEqual(['a1']);
    // without a mini clan, crossed out of the main clans leaves nowhere to play
    expect(draft(clans, accounts, { out: new Set(), notMain, miniFrom: 3 }).unplaced.map((a) => a.playerTag)).toEqual(['a1', 'b1']);
  });

  it('finds the mini clans by name unless the leaders chose otherwise', () => {
    expect(defaultMiniFrom(clans)).toBe('C');
    expect(miniStartIndex(clans, {})).toBe(2);
    expect(miniStartIndex(clans, { miniFrom: 'B' })).toBe(1);
    expect(miniStartIndex(clans, { miniFrom: '' })).toBe(3);
    expect(miniStartIndex(clans.slice(0, 2), {})).toBe(2);
  });

  it('leaves an account that opted out of war in game out of the draft, unless it is crossed out anyway', () => {
    const r = draft(clans, [...accounts, acc('opt', 1, 'A', { optedOut: true }), acc('both', 2, 'A', { optedOut: true })], { out: new Set(['both']) });
    expect(r.optedOut.map((a) => a.playerTag)).toEqual(['opt']);
    expect(r.out.map((a) => a.playerTag)).toEqual(['both']);
    expect(tags(r, 0)).toEqual(['a1', 'a2', 'a3']);
    expect(r.clans.flatMap((c) => c.picks).some((p) => p.account.playerTag === 'opt')).toBe(false);
  });

  it('lists who could have played in each clan but was not picked, why, and where they end up', () => {
    const r = draft(clans, [...accounts, acc('opt', 4, 'A', { optedOut: true })], {
      out: new Set(['b2']),
      notMain: new Set(['a1']),
      miniFrom: 2,
    });
    const why = (i: number) => r.clans[i].notPicked.map((n) => [n.account.playerTag, n.reason, n.value, n.cutoff, n.endsUp?.clanId ?? null]);
    expect(why(0)).toEqual([
      ['a1', 'crossed_main', null, null, 'C'],
      ['opt', 'opted_out', null, null, null],
    ]);
    expect(tags(r, 1)).toEqual(['b1', 'b3']);
    expect(why(1)).toEqual([['b2', 'crossed_out', null, null, null]]);
    expect(why(2)).toEqual([]);
    // a clan too small for its pool passes the rest on, best first, with the rank it fell short of
    const small = clans.map((c) => (c.clanId === 'A' ? { ...c, size: 2 } : c));
    const s = draft(small, accounts, { out: new Set() });
    expect(s.clans[0].notPicked.map((n) => [n.account.playerTag, n.reason, n.value, n.cutoff, n.movedDown, n.endsUp])).toEqual([
      ['a3', 'not_taken', 9, 5, false, { clanId: 'C', bench: false }],
      ['a4', 'not_taken', 12, 5, false, { clanId: 'C', bench: true }],
    ]);
    expect(s.clans[1].notPicked.map((n) => [n.account.playerTag, n.reason, n.movedDown])).toEqual([
      ['a3', 'not_taken', true],
      ['a4', 'not_taken', true],
      ['b3', 'not_taken', false],
    ]);
    expect(s.clans[2].notPicked).toEqual([]);
  });

  it('puts a forced account into its clan’s lineup, out of every other clan, ahead of stronger accounts', () => {
    const forced = new Map([['a4', 'A'], ['c1', 'B']]);
    const r = draft(clans, accounts, { out: new Set(), forced });
    expect(tags(r, 0)).toEqual(['a1', 'a4', 'a2']); // a4 (rank 12) takes a lineup place; a2 drops to the bench
    expect(r.clans[0].picks.map((p) => [p.account.playerTag, p.bench, p.forced])).toEqual([['a1', false, false], ['a4', false, true], ['a2', true, false]]);
    expect(tags(r, 1)).toEqual(['b1', 'c1']); // c1 forced UP into 9.1, ahead of b2
    expect(r.clans[2].notPicked.find((n) => n.account.playerTag === 'c1')).toMatchObject({ reason: 'forced_elsewhere', endsUp: { clanId: 'B', bench: false } });
    // the cut-off a passed-on account is measured against ignores forced places
    expect(r.clans[0].notPicked.find((n) => n.account.playerTag === 'a3')).toMatchObject({ reason: 'not_taken', cutoff: 5 });
    // more forced accounts than places: all are taken, the clan grows past its size
    const many = draft(clans, accounts, { out: new Set(), forced: new Map(['a1', 'a2', 'a3', 'a4'].map((t) => [t, 'A'])) });
    expect(tags(many, 0)).toEqual(['a1', 'a2', 'a3', 'a4']);
    // a force brings in an account that opted out in game; out of CWL still wins over a force
    const forcedIn = draft(clans, [...accounts, acc('opt', 30, 'C', { optedOut: true })], { out: new Set(['a4']), forced: new Map([['a4', 'A'], ['opt', 'A']]) });
    expect(tags(forcedIn, 0)).toEqual(['a1', 'opt', 'a2']);
    expect(forcedIn.optedOut).toEqual([]);
    expect(forcedIn.out.map((a) => a.playerTag)).toEqual(['a4']);
  });

  it('builds the lineup around forced accounts when picking by expected stars', () => {
    const stars = (vs: number) => ({ 18: vs, 19: vs });
    const pool = [acc('x', 1, 'A', { stars: stars(2.9) }), acc('y', 2, 'A', { stars: stars(2.8) }), acc('weak', 50, 'A', { stars: stars(1.5) })];
    const clan: DraftClan = { clanId: 'A', name: '9.0', warSize: 2, size: 2, opponents: [[18, 18]] };
    const r = draft([clan], pool, { out: new Set(), forced: new Map([['weak', 'A']]) });
    expect(r.clans[0].picks.map((p) => [p.account.playerTag, p.bench, p.forced])).toEqual([['x', false, false], ['weak', false, true]]);
    expect(r.clans[0].notPicked.map((n) => [n.account.playerTag, n.value, n.cutoff])).toEqual([['y', 2.8, 2.9]]);
  });
});
