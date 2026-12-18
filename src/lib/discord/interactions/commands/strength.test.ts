import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { DiscordMessage } from '../../types';

const h = vi.hoisted(() => ({ build: vi.fn() }));
vi.mock('@/lib/cwl/strengthPostNotify', () => ({ buildLatestStrengthPost: h.build }));
vi.mock('@/lib/supabase', () => ({ supabase: {} }));

import type { Actor } from '../actor';
import { InteractionType, type Interaction } from '../types';
import { COMMAND_DEFINITIONS } from './definitions';
import { strength } from './strength';

const LEAD: Actor = { discordUserId: '42', personId: 'pl', displayName: 'Lead', role: 'co_leader', actorTag: '#LEAD', ambiguous: false };
const COMMAND: Interaction = { id: 'i', application_id: 'app', token: 't', type: InteractionType.APPLICATION_COMMAND, data: { name: 'strength' } };

describe('/strength', () => {
  beforeEach(() => h.build.mockReset());

  it('is registered with Discord', () => {
    expect(COMMAND_DEFINITIONS.map((c) => c.name)).toContain(strength.name);
  });

  it('refuses a member privately, without reading anything', async () => {
    expect(await strength.run(COMMAND, { ...LEAD, role: null })).toMatchObject({ kind: 'reply', reply: { ephemeral: true } });
    expect(h.build).not.toHaveBeenCalled();
  });

  it('posts every part for the channel to see', async () => {
    const messages: DiscordMessage[] = [{ embeds: [{ title: 'a' }] }, { embeds: [{ title: 'b' }] }];
    h.build.mockResolvedValue(messages);
    const result = await strength.run(COMMAND, LEAD);
    if (result.kind !== 'deferSeveral') throw new Error('expected a deferred reply');
    expect(result.ephemeral).toBe(false);
    expect(await result.work()).toEqual(messages);
  });

  it('says so when no ratings are stored', async () => {
    h.build.mockResolvedValue([]);
    const result = await strength.run(COMMAND, LEAD);
    if (result.kind !== 'deferSeveral') throw new Error('expected a deferred reply');
    expect(await result.work()).toMatchObject([{ content: expect.stringContaining('No strength ratings') }]);
  });
});
