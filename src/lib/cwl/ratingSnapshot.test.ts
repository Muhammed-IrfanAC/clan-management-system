/* eslint-disable @typescript-eslint/no-explicit-any -- the fake database holds untyped rows */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FakeDb } from '@/test/fakeSupabase';
import type { AccountHistory } from './ratingLoad';

const h = vi.hoisted(() => ({ db: null as any, live: vi.fn(), rows: vi.fn() }));
vi.mock('@/lib/supabase', () => ({
  get supabase() {
    return h.db;
  },
}));
vi.mock('./ratingLoad', () => ({ loadAccountHistory: (...args: unknown[]) => h.live(...args), loadLeagueWeeks: async () => new Map() }));
vi.mock('./familyStrengthLoad', () => ({ leaderboardRows: () => h.rows() }));

import { fromSnapshotRows, loadDailyHistory, toSnapshotRows } from './ratingSnapshot';
import { takeRatingSnapshot } from './ratingSnapshotSync';
import { RATING_MODEL } from './attackModel';
import { BACKFILL_DAYS_PER_PASS, daysBefore, HISTORY_DAYS } from './strengthHistory';

const MORNING = Date.parse('2026-12-03T06:00:00Z');
const NOON = Date.parse('2026-12-03T12:00:00Z');
const account = (playerTag: string) => ({ playerTag, leagueTier: 31, thLevel: 17 });
/** Accounts as a day ranked them. */
const ranked = (tags: string[]) => tags.map((playerTag, i) => ({ playerTag, thLevel: 17, leagueTier: 31, skill: 1.5 - i / 10, rank: i + 1 }));
/** Mark days as taken by the current model (or another). */
const taken = (days: string[], model = RATING_MODEL) =>
  h.db.seed('cwl_rating_snapshot_days', days.map((day) => ({ day, as_of: `${day}T06:00:00Z`, accounts: 1, model, cuts: null })));

/** A history as loadAccountHistory returns it, one rated account per tag. */
function historyFor(tags: string[], mean = 0.3): AccountHistory {
  return {
    ratings: new Map(tags.map((t) => [t, { mean, variance: 0.2, attacks: 12, playerAttacks: 30, lastAt: MORNING - 3_600_000, lastTh: 17 }])),
    records: new Map(tags.map((t) => [t, { attacks: 12, triples: 10, cwlAttacks: 4, cwlTriples: 3 }])),
    carries: new Map(tags.map((t) => [t, { strength: 2.1, from: { weekStart: MORNING - 10 * 86_400_000, th: 16, tier: 32 } }])),
  };
}

beforeEach(() => {
  h.db = new FakeDb({ primaryKeys: { cwl_rating_snapshot_days: 'day' } });
  h.live.mockReset();
  h.rows.mockReset();
  h.live.mockImplementation(async (accounts: { playerTag: string }[]) => historyFor(accounts.map((a) => a.playerTag), -0.5));
});

describe('snapshot rows', () => {
  it('round-trips a rating, its record and its carry, and keeps an unrated account as unrated', () => {
    const history = historyFor(['#A']);
    const rows = toSnapshotRows('2026-12-03', MORNING, [...ranked(['#A', '#NEW']), ...ranked(['#A'])], history);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ player_tag: '#NEW', rating: null, record: null, carry: null, as_of: '2026-12-03T06:00:00.000Z', skill: 1.4, rank: 2, th_level: 17, league_tier: 31 });
    // Through JSON, as the database stores it.
    const back = fromSnapshotRows(JSON.parse(JSON.stringify(rows)));
    expect(back.ratings.get('#A')).toEqual(history.ratings.get('#A'));
    expect(back.records.get('#A')).toEqual(history.records.get('#A'));
    expect(back.carries.get('#A')).toEqual(history.carries.get('#A'));
    expect(back.ratings.has('#NEW')).toBe(false);
  });

  it('keeps the Ranked record beside the war one', () => {
    const history = historyFor(['#A']);
    history.records.set('#A', { attacks: 12, triples: 10, cwlAttacks: 4, cwlTriples: 3, rankedAttacks: 18, rankedTriples: 11 });
    const back = fromSnapshotRows(JSON.parse(JSON.stringify(toSnapshotRows('2026-12-03', MORNING, ranked(['#A']), history))));
    expect(back.records.get('#A')).toEqual({ attacks: 12, triples: 10, cwlAttacks: 4, cwlTriples: 3, rankedAttacks: 18, rankedTriples: 11 });
  });

  it('reads a malformed field as absent', () => {
    const back = fromSnapshotRows([{ player_tag: '#A', rating: { mean: 'x' } as any, record: null, carry: { strength: 1 } as any }]);
    expect(back.ratings.size + back.carries.size).toBe(0);
  });
});

describe('loadDailyHistory', () => {
  it('reads the stored day and computes only the accounts it lacks, as of the same 06:00', async () => {
    taken(['2026-12-03', '2026-12-02']);
    h.db.seed('cwl_rating_snapshots', toSnapshotRows('2026-12-03', MORNING, ranked(['#A']), historyFor(['#A'], 0.3)));
    h.db.seed('cwl_rating_snapshots', toSnapshotRows('2026-12-02', MORNING - 86_400_000, ranked(['#B']), historyFor(['#B'], 0.9)));
    const out = await loadDailyHistory([account('#A'), account('#B')], NOON);
    expect(out.asOf).toBe(MORNING);
    expect(out.ratings.get('#A')!.mean).toBe(0.3); // stored today
    expect(out.ratings.get('#B')!.mean).toBe(-0.5); // yesterday's row is not today's: computed
    expect(h.live).toHaveBeenCalledTimes(1);
    expect(h.live.mock.calls[0][0].map((a: { playerTag: string }) => a.playerTag)).toEqual(['#B']);
    expect(h.live.mock.calls[0][1]).toEqual({ asOf: MORNING });
  });

  it('before 06:00 reads the previous day', async () => {
    taken(['2026-12-02']);
    h.db.seed('cwl_rating_snapshots', toSnapshotRows('2026-12-02', MORNING - 86_400_000, ranked(['#A']), historyFor(['#A'], 0.9)));
    const out = await loadDailyHistory([account('#A')], MORNING - 60_000);
    expect(out.ratings.get('#A')!.mean).toBe(0.9);
    expect(h.live.mock.calls[0]?.[0] ?? []).toEqual([]);
  });

  it('computes the day live when an older model stored it', async () => {
    taken(['2026-12-03'], 'an-older-fit');
    h.db.seed('cwl_rating_snapshots', toSnapshotRows('2026-12-03', MORNING, ranked(['#A']), historyFor(['#A'], 0.3)));
    const out = await loadDailyHistory([account('#A')], NOON);
    expect(out.ratings.get('#A')!.mean).toBe(-0.5);
  });

  it('computes the whole day live when the snapshot cannot be read', async () => {
    taken(['2026-12-03']);
    h.db.failNext('cwl_rating_snapshots', 'select', 'relation does not exist');
    const out = await loadDailyHistory([account('#A')], NOON);
    expect(out.ratings.get('#A')!.mean).toBe(-0.5);
    expect(h.live.mock.calls[0][1]).toEqual({ asOf: MORNING });
  });
});

describe('takeRatingSnapshot', () => {
  const history = daysBefore('2026-12-03', HISTORY_DAYS);

  it('stores the ranking’s accounts as of 06:00 once a day, however late the pass runs, with strength and rank', async () => {
    h.rows.mockResolvedValue([account('#A'), account('#B')]);
    taken(history); // the history is complete: only today to do
    const first = await takeRatingSnapshot({ now: NOON });
    expect(first).toEqual({ day: '2026-12-03', accounts: 2, backfilled: [], behind: 0 });
    expect(h.live.mock.calls[0][1]).toEqual({ asOf: MORNING });
    const rows = h.db.tables.cwl_rating_snapshots;
    expect(rows.map((r: any) => [r.day, r.player_tag, r.as_of, r.rank])).toEqual([
      ['2026-12-03', '#A', '2026-12-03T06:00:00.000Z', 1],
      ['2026-12-03', '#B', '2026-12-03T06:00:00.000Z', 2],
    ]);
    expect(rows[0].skill).toBeCloseTo(rows[1].skill); // same inputs, same strength
    expect(h.db.tables.cwl_rating_snapshot_days.find((d: any) => d.day === '2026-12-03')).toMatchObject({ accounts: 2, model: RATING_MODEL });
    expect(h.db.tables.cwl_rating_snapshot_days.find((d: any) => d.day === '2026-12-03').cuts).toHaveProperty('goatFrom');

    expect(await takeRatingSnapshot({ now: NOON + 3_600_000 })).toEqual({ skipped: 'already taken today' });
    expect(h.live).toHaveBeenCalledTimes(1);
  });

  it('recomputes past days an older model stored, newest first, a few per pass', async () => {
    const per = BACKFILL_DAYS_PER_PASS;
    const old = 2 * per + 1; // two full passes and one more day
    h.rows.mockResolvedValue([account('#A')]);
    taken(history.slice(0, old), 'an-older-fit');
    taken(history.slice(old));
    const first = await takeRatingSnapshot({ now: NOON });
    expect(first).toEqual({ day: '2026-12-03', accounts: 1, backfilled: history.slice(0, per), behind: old - per });
    // Each past day as of its own 06:00.
    expect(h.live.mock.calls.map((c) => c[1].asOf)).toEqual([MORNING, ...history.slice(0, per).map((_, i) => MORNING - (i + 1) * 86_400_000)]);
    const second = await takeRatingSnapshot({ now: NOON + 300_000 });
    expect(second).toMatchObject({ accounts: null, backfilled: history.slice(per, 2 * per) });
    const third = await takeRatingSnapshot({ now: NOON + 600_000 });
    expect(third).toMatchObject({ backfilled: history.slice(2 * per, old), behind: 0 });
    expect(await takeRatingSnapshot({ now: NOON + 900_000 })).toEqual({ skipped: 'already taken today' });
  });

  it('does not mark the day taken when the rows fail to store, so the next pass tries again', async () => {
    h.rows.mockResolvedValue([account('#A')]);
    taken(history);
    h.db.failNext('cwl_rating_snapshots', 'upsert', 'boom');
    await expect(takeRatingSnapshot({ now: NOON })).rejects.toBeTruthy();
    expect(h.db.tables.cwl_rating_snapshot_days.some((d: any) => d.day === '2026-12-03')).toBe(false);
    expect(await takeRatingSnapshot({ now: NOON + 60_000 })).toEqual({ day: '2026-12-03', accounts: 1, backfilled: [], behind: 0 });
  });

  it('skips when the pass has no time left', async () => {
    expect(await takeRatingSnapshot({ now: NOON, deadline: NOON })).toEqual({ skipped: 'no time left in this pass' });
    expect(h.rows).not.toHaveBeenCalled();
  });
});
