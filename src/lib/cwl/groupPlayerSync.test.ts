import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createClanOpsDb, FakeDb } from '@/test/fakeSupabase';

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb, reads: [] as string[], failing: new Set<string>() }));
vi.mock('@/lib/supabase', () => ({
  get supabase() {
    return h.db;
  },
}));
vi.mock('@/lib/coc-api', () => ({
  fetchFromCoCOptional: async (endpoint: string) => {
    const tag = decodeURIComponent(endpoint.replace('/players/', ''));
    h.reads.push(tag);
    if (h.failing.has(tag)) throw new Error('CoC API error: 429');
    return { tag, name: `Player ${tag}`, townHallLevel: 18, leagueTier: { id: 105000033, name: 'Electro League 33' }, warStars: 900 };
  },
  fetchLeagueHistory: async () => [{ leagueSeasonId: 1764565200, leagueTierId: 105000032 }],
}));

import { syncGroupPlayers } from './groupPlayerSync';

const HOUR = 60 * 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const run = () => syncGroupPlayers({ deadline: Date.now() + 10_000 });

const group = (season: string, clan: string, tags: string[], over: Record<string, unknown> = {}) => ({
  season_id: season, opponent_tag: clan, is_own: false, polled_at: ago(0), members: tags.map((tag) => ({ tag })), ...over,
});
const stored = (season: string, tag: string, fetchedAt: string) => ({ season_id: season, player_tag: tag, fetched_at: fetchedAt });

describe('syncGroupPlayers', () => {
  beforeEach(() => {
    h.db = createClanOpsDb();
    h.reads = [];
    h.failing = new Set();
    h.db.seed('cwl_seasons', [{ id: 'now', status: 'in_progress' }]);
  });

  it('stores the profile of each player the other clans signed up, and none of ours', async () => {
    h.db.seed('cwl_group_clans', [group('now', '#THEM', ['#A']), group('now', '#US', ['#OURS'], { is_own: true })]);
    expect(await run()).toEqual({ read: 1, remaining: 0 });
    expect(h.reads).toEqual(['#A']);
    expect(h.db.rows('cwl_group_players')).toMatchObject([
      { season_id: 'now', player_tag: '#A', clan_tag: '#THEM', th_level: 18, league_tier_id: 105000033, league_history: [{ season: 1764565200, tier: 32 }] },
    ]);
  });

  it('reads a player again only once the last read is a day old, never-read players first', async () => {
    h.db.seed('cwl_group_clans', [group('now', '#THEM', ['#STALE', '#FRESH', '#NEW'])]);
    h.db.seed('cwl_group_players', [stored('now', '#STALE', ago(25 * HOUR)), stored('now', '#FRESH', ago(HOUR))]);
    await run();
    expect(h.reads).toEqual(['#NEW', '#STALE']);
  });

  it('does not read anyone twice when the stored players exceed one page', async () => {
    // Last season is still open (nobody marked it completed), so its players are stored alongside this one's.
    const before = Array.from({ length: 800 }, (_, i) => `#OLD${i}`);
    const current = Array.from({ length: 800 }, (_, i) => `#CUR${i}`);
    h.db.seed('cwl_seasons', [{ id: 'last', status: 'in_progress' }]);
    h.db.seed('cwl_group_clans', [group('last', '#THEM', before, { polled_at: ago(20 * 24 * HOUR) }), group('now', '#THEM', current)]);
    h.db.seed('cwl_group_players', [...before.map((t) => stored('last', t, ago(20 * 24 * HOUR))), ...current.map((t) => stored('now', t, ago(HOUR)))]);
    expect(await run()).toEqual({ read: 0, remaining: 0 });
    expect(h.reads).toEqual([]);
  });

  it('leaves a group alone once its CWL is over, whatever the season status says', async () => {
    h.db.seed('cwl_group_clans', [group('now', '#THEM', ['#A'], { polled_at: ago(3 * 24 * HOUR) })]);
    expect(await run()).toEqual({ read: 0, remaining: 0 });
    expect(h.reads).toEqual([]);
  });

  it('keeps a player due when the profile cannot be read', async () => {
    h.db.seed('cwl_group_clans', [group('now', '#THEM', ['#A', '#B'])]);
    h.failing.add('#A');
    expect(await run()).toEqual({ read: 1, remaining: 1 });
    h.failing.clear();
    h.reads = [];
    expect(await run()).toEqual({ read: 1, remaining: 0 });
    expect(h.reads).toEqual(['#A']);
  });
});
