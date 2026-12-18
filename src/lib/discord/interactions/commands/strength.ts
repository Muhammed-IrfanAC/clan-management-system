/**
 * `/strength` — leadership posts the strength ranking in the channel they are in, on top of the daily
 * post (`cwl/strengthPostNotify.ts`), which it neither replaces nor uses up.
 *
 * Gated on dashboard access, where the ranking lives. The reply is public, which is the point; the list
 * names every account, so the description says so and where it is run decides who reads it. It goes out
 * as an interaction reply: no strength channel needs to be set, and the bot needs no access to the channel.
 */

import { buildLatestStrengthPost } from '@/lib/cwl/strengthPostNotify';
import { isLeadership } from '../actor';
import { ephemeral, type HandlerResult } from '../types';
import type { CommandHandler } from './registry';

export const strength: CommandHandler = {
  name: 'strength',
  async run(_interaction, actor): Promise<HandlerResult> {
    if (!isLeadership(actor)) return ephemeral('`/strength` is for leadership.');
    return {
      kind: 'deferSeveral',
      ephemeral: false,
      work: async () => {
        const messages = await buildLatestStrengthPost();
        return messages.length ? messages : [{ content: 'No strength ratings are stored yet. They are taken once a day, at 06:00 UTC.' }];
      },
    };
  },
};
