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
vi.mock('./ratingLoad', () => ({ loadAccountHistory: (...args: unknown[]) => h.live(...args) }));
vi.mock('./familyStrengthLoad', () => ({ leaderboardRows: () => h.rows() }));

import { fromSnapshotRows, loadDailyHistory, toSnapshotRows } from './ratingSnapshot';
import { takeRatingSnapshot } from './ratingSnapshotSync';

const MORNING = Date.parse('2026-12-03T06:00:00Z');
const NOON = Date.parse('2026-12-03T12:00:00Z');
const account = (playerTag: string) => ({ playerTag, leagueTier: 31, thLevel: 17 });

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
    const rows = toSnapshotRows('2026-12-03', MORNING, ['#A', '#NEW', '#A'], history);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ player_tag: '#NEW', rating: null, record: null, carry: null, as_of: '2026-12-03T06:00:00.000Z' });
    // Through JSON, as the database stores it.
    const back = fromSnapshotRows(JSON.parse(JSON.stringify(rows)));
    expect(back.ratings.get('#A')).toEqual(history.ratings.get('#A'));
    expect(back.records.get('#A')).toEqual(history.records.get('#A'));
    expect(back.carries.get('#A')).toEqual(history.carries.get('#A'));
    expect(back.ratings.has('#NEW')).toBe(false);
  });

  it('reads a malformed field as absent', () => {
    const back = fromSnapshotRows([{ player_tag: '#A', rating: { mean: 'x' } as any, record: null, carry: { strength: 1 } as any }]);
    expect(back.ratings.size + back.carries.size).toBe(0);
  });
});

describe('loadDailyHistory', () => {
  it('reads the stored day and computes only the accounts it lacks, as of the same 06:00', async () => {
    h.db.seed('cwl_rating_snapshots', toSnapshotRows('2026-12-03', MORNING, ['#A'], historyFor(['#A'], 0.3)));
    h.db.seed('cwl_rating_snapshots', toSnapshotRows('2026-12-02', MORNING - 86_400_000, ['#B'], historyFor(['#B'], 0.9)));
    const out = await loadDailyHistory([account('#A'), account('#B')], NOON);
    expect(out.asOf).toBe(MORNING);
    expect(out.ratings.get('#A')!.mean).toBe(0.3); // stored today
    expect(out.ratings.get('#B')!.mean).toBe(-0.5); // yesterday's row is not today's: computed
    expect(h.live).toHaveBeenCalledTimes(1);
    expect(h.live.mock.calls[0][0].map((a: { playerTag: string }) => a.playerTag)).toEqual(['#B']);
    expect(h.live.mock.calls[0][1]).toEqual({ asOf: MORNING });
  });

  it('before 06:00 reads the previous day', async () => {
    h.db.seed('cwl_rating_snapshots', toSnapshotRows('2026-12-02', MORNING - 86_400_000, ['#A'], historyFor(['#A'], 0.9)));
    const out = await loadDailyHistory([account('#A')], MORNING - 60_000);
    expect(out.ratings.get('#A')!.mean).toBe(0.9);
    expect(h.live.mock.calls[0]?.[0] ?? []).toEqual([]);
  });

  it('computes the whole day live when the snapshot cannot be read', async () => {
    h.db.failNext('cwl_rating_snapshots', 'select', 'relation does not exist');
    const out = await loadDailyHistory([account('#A')], NOON);
    expect(out.ratings.get('#A')!.mean).toBe(-0.5);
    expect(h.live.mock.calls[0][1]).toEqual({ asOf: MORNING });
  });
});

describe('takeRatingSnapshot', () => {
  it('stores the ranking’s accounts as of 06:00 once a day, however late the pass runs', async () => {
    h.rows.mockResolvedValue([account('#A'), account('#B')]);
    const first = await takeRatingSnapshot({ now: NOON });
    expect(first).toEqual({ day: '2026-12-03', accounts: 2 });
    expect(h.live.mock.calls[0][1]).toEqual({ asOf: MORNING });
    expect(h.db.tables.cwl_rating_snapshots.map((r: any) => [r.day, r.player_tag, r.as_of])).toEqual([
      ['2026-12-03', '#A', '2026-12-03T06:00:00.000Z'],
      ['2026-12-03', '#B', '2026-12-03T06:00:00.000Z'],
    ]);
    expect(h.db.tables.cwl_rating_snapshot_days).toMatchObject([{ day: '2026-12-03', accounts: 2 }]);

    expect(await takeRatingSnapshot({ now: NOON + 3_600_000 })).toEqual({ skipped: 'already taken today' });
    expect(h.live).toHaveBeenCalledTimes(1);
    // The next morning is a new day.
    expect(await takeRatingSnapshot({ now: MORNING + 86_400_000 + 60_000 })).toEqual({ day: '2026-12-04', accounts: 2 });
  });

  it('does not mark the day taken when the rows fail to store, so the next pass tries again', async () => {
    h.rows.mockResolvedValue([account('#A')]);
    h.db.failNext('cwl_rating_snapshots', 'upsert', 'boom');
    await expect(takeRatingSnapshot({ now: NOON })).rejects.toBeTruthy();
    expect(h.db.tables.cwl_rating_snapshot_days ?? []).toEqual([]);
    expect(await takeRatingSnapshot({ now: NOON + 60_000 })).toEqual({ day: '2026-12-03', accounts: 1 });
  });

  it('skips when the pass has no time left', async () => {
    expect(await takeRatingSnapshot({ now: NOON, deadline: NOON })).toEqual({ skipped: 'no time left in this pass' });
    expect(h.rows).not.toHaveBeenCalled();
  });
});
