import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createClanOpsDb, FakeDb } from '@/test/fakeSupabase';
import type { DiscordMessage } from '@/lib/discord/types';

const h = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
  destination: null as { channelId: string } | null,
  sent: [] as DiscordMessage[],
  accept: (() => true) as (n: number) => boolean,
}));
vi.mock('@/lib/supabase', () => ({
  get supabase() {
    return h.db;
  },
}));
vi.mock('@/lib/discord', () => ({
  strengthDestination: async () => h.destination,
  postDiscordMessage: async (message: DiscordMessage) => {
    if (!h.accept(h.sent.length)) return null;
    h.sent.push(message);
    return { channelId: 'ch', messageId: `m${h.sent.length}` };
  },
}));

import { RATING_MODEL } from './attackModel';
import { buildLatestStrengthPost, postDailyStrength } from './strengthPostNotify';

const at = (iso: string) => Date.parse(iso);
const DUE = at('2026-12-18T07:02:00Z');
const day = (d: string, over: Record<string, unknown> = {}) => ({ day: d, as_of: `${d}T06:00:00.000Z`, model: RATING_MODEL, strength_posted_at: null, ...over });
const snap = (d: string, tag: string, rank: number | null, skill: number | null) => ({ day: d, player_tag: tag, rank, skill, th_level: 18 });
const postedAt = (d = '2026-12-18') => h.db.rows('cwl_rating_snapshot_days').find((r) => r.day === d)!.strength_posted_at;

beforeEach(() => {
  h.db = createClanOpsDb();
  h.destination = { channelId: 'ch' };
  h.sent = [];
  h.accept = () => true;
  h.db.seed('player_accounts', [
    { player_tag: '#A', in_game_name: 'Ann', status: 'active' },
    { player_tag: '#B', in_game_name: 'Bo', status: 'left' },
    { player_tag: '#U', in_game_name: 'Unranked', status: 'active' },
  ]);
  h.db.seed('cwl_rating_snapshot_days', [day('2026-12-17'), day('2026-12-18')]);
  h.db.seed('cwl_rating_snapshots', [
    snap('2026-12-17', '#A', 1, 1.5), snap('2026-12-17', '#B', 2, 1.4),
    snap('2026-12-18', '#B', 2, 1.3), snap('2026-12-18', '#A', 1, 1.55), snap('2026-12-18', '#U', null, null),
  ]);
});

describe('postDailyStrength', () => {
  it('waits for 07:00 UTC', async () => {
    expect(await postDailyStrength({ now: at('2026-12-18T06:59:00Z') })).toBeNull();
    expect(h.sent).toEqual([]);
    expect(postedAt()).toBeNull();
  });

  it('posts the day’s ranking with the change since yesterday, once', async () => {
    expect(await postDailyStrength({ now: DUE })).toEqual({ day: '2026-12-18', outcome: 'sent', accounts: 2 });
    const text = h.sent[0].embeds![0].description!;
    expect(text).toContain('  1  1.550 +0.05 TH18 Ann\n  2  1.300 -0.10 TH18 Bo *');
    expect(text).not.toContain('Unranked');
    expect(await postDailyStrength({ now: DUE + 5 * 60_000 })).toBeNull();
    expect(h.sent).toHaveLength(1);
  });

  it('posts again the next day, not at midnight', async () => {
    await postDailyStrength({ now: DUE });
    h.db.seed('cwl_rating_snapshots', [snap('2026-12-19', '#A', 1, 1.6)]);
    expect(await postDailyStrength({ now: at('2026-12-19T00:05:00Z') })).toBeNull();
    h.db.seed('cwl_rating_snapshot_days', [day('2026-12-19')]);
    expect(await postDailyStrength({ now: at('2026-12-19T07:00:00Z') })).toMatchObject({ day: '2026-12-19', outcome: 'sent' });
  });

  it('is off without a channel, and starts the same day one is set', async () => {
    h.destination = null;
    expect(await postDailyStrength({ now: DUE })).toBeNull();
    expect(postedAt()).toBeNull();
    h.destination = { channelId: 'ch' };
    expect(await postDailyStrength({ now: DUE + 5 * 3_600_000 })).toMatchObject({ outcome: 'sent' });
  });

  it('waits until the day’s ratings are stored on the current model', async () => {
    h.db.rows('cwl_rating_snapshot_days').find((r) => r.day === '2026-12-18')!.model = 'older';
    expect(await postDailyStrength({ now: DUE })).toBeNull();
    expect(h.sent).toEqual([]);
  });

  it('shows no change against a day another model computed', async () => {
    h.db.rows('cwl_rating_snapshot_days').find((r) => r.day === '2026-12-17')!.model = 'older';
    await postDailyStrength({ now: DUE });
    expect(h.sent[0].embeds![0].description).toContain('  1  1.550       TH18 Ann');
  });

  it('is retried by the next sync when Discord or a read fails', async () => {
    h.accept = () => false;
    expect(await postDailyStrength({ now: DUE })).toMatchObject({ outcome: 'send_failed' });
    expect(postedAt()).toBeNull();
    h.accept = () => true;
    h.db.failNext('player_accounts', 'select');
    await expect(postDailyStrength({ now: DUE })).rejects.toBeTruthy();
    expect(postedAt()).toBeNull();
    expect(await postDailyStrength({ now: DUE })).toMatchObject({ outcome: 'sent' });
    expect(h.sent).toHaveLength(1);
  });

  it('does not repeat the first part when a later one fails', async () => {
    h.db.seed('cwl_rating_snapshots', Array.from({ length: 300 }, (_, i) => snap('2026-12-18', `#X${i}`, i + 3, 1 - i / 100)));
    h.accept = (n) => n < 1;
    expect(await postDailyStrength({ now: DUE })).toMatchObject({ outcome: 'partial' });
    h.accept = () => true;
    expect(await postDailyStrength({ now: DUE })).toBeNull();
    expect(h.sent).toHaveLength(1);
  });
});

describe('buildLatestStrengthPost', () => {
  it('renders the latest stored day without using up the daily post', async () => {
    const [message] = await buildLatestStrengthPost();
    expect(message.embeds![0].description).toContain(`<t:${at('2026-12-18T06:00:00Z') / 1000}:f>`);
    expect(message.embeds![0].description).toContain('  1  1.550 +0.05 TH18 Ann');
    expect(postedAt()).toBeNull();
    expect(h.sent).toEqual([]);
  });

  it('skips a day another model computed', async () => {
    h.db.rows('cwl_rating_snapshot_days').find((r) => r.day === '2026-12-18')!.model = 'older';
    const [message] = await buildLatestStrengthPost();
    expect(message.embeds![0].description).toContain('  1  1.500       TH18 Ann');
  });

  it('is empty when no day is stored', async () => {
    h.db.tables.cwl_rating_snapshot_days = [];
    expect(await buildLatestStrengthPost()).toEqual([]);
  });
});
