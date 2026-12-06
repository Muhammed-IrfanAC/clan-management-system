import { supabase } from '@/lib/supabase';
import { destinationForClan, sendDiscordMessage } from '@/lib/discord';
import { loadPlannerData } from './plannerLoad';
import { buildPlannerInput } from './plannerInput';
import { planSeason } from './planner';
import { nextWarGroups } from './attackGroups';
import { clampLimit, renderIngameMessages } from './ingamePost';

/**
 * The DB/send half of the in-game attack-group messages (`ingamePost.ts` is the pure renderer).
 *
 * Posted to the LEADERSHIP channel, not the clan's: the messages are copy material for whoever pins
 * them in the clan chat, not an announcement. Each in-game message is its own Discord message with
 * plain content, so Discord mobile's "Copy Text" copies exactly one chat message and nothing else;
 * a short header goes first. One-shot posts rather than a living message: an edit cannot add or
 * remove messages when the split changes, and the in-game copy is what players read anyway.
 *
 * The groups are computed from the same rows and code as the planner page and the lineup post.
 */
export interface IngamePreview {
  roundNumber: number | null;
  messages: string[];
  limit: number;
  /** Why there is nothing to post, when `messages` is empty. */
  reason: string | null;
}

export async function previewIngameMessages(seasonId: string, clanId: string, limit?: number): Promise<IngamePreview & { clanName: string }> {
  const [data, { data: clan, error: clanErr }] = await Promise.all([
    loadPlannerData(seasonId, clanId),
    supabase.from('clans').select('display_name').eq('id', clanId).single(),
  ]);
  if (clanErr) throw clanErr;
  const clanName = (clan as { display_name: string }).display_name;
  const max = clampLimit(limit);

  const input = buildPlannerInput(data);
  const plan = planSeason(input);
  const next = plan.rounds[0];
  if (!next) return { clanName, roundNumber: null, messages: [], limit: max, reason: 'Every war has started.' };
  if (data.targeting !== 'groups') return { clanName, roundNumber: next.roundNumber, messages: [], limit: max, reason: 'This clan hits mirror, not groups.' };
  const groups = nextWarGroups(input, plan);
  if (!groups) {
    return { clanName, roundNumber: next.roundNumber, messages: [], limit: max, reason: `The groups for war ${next.roundNumber} are formed once the opponent's lineup is known.` };
  }
  const opponent = data.rounds.find((r) => r.round_number === next.roundNumber)?.opponent_name ?? null;
  const messages = renderIngameMessages({
    roundNumber: next.roundNumber,
    opponentName: opponent,
    groups: groups.groups.map((g) => ({ label: g.label, baseFrom: g.baseFrom, baseTo: g.baseTo, members: g.members.map((m) => ({ name: m.name })) })),
    limit: max,
  });
  return { clanName, roundNumber: next.roundNumber, messages, limit: max, reason: null };
}

/** Discord allows about five messages per channel every five seconds; stay under it. */
const BURST = 4;
const SPACING_MS = 1100;

/** Post the header and one Discord message per in-game message to the leadership channel. */
export async function postIngameMessages(
  seasonId: string,
  clanId: string,
  limit?: number,
): Promise<{ roundNumber: number | null; sent: number; total: number; reason: string | null }> {
  const preview = await previewIngameMessages(seasonId, clanId, limit);
  if (!preview.messages.length) return { roundNumber: preview.roundNumber, sent: 0, total: 0, reason: preview.reason };

  const destination = await destinationForClan(clanId, 'leadership');
  const header = `**${preview.clanName} · war ${preview.roundNumber} attack groups: ${preview.messages.length} in-game messages** (max ${preview.limit} characters each). Copy each message below into the clan chat, in order.`;
  const bodies = [header, ...preview.messages];
  let sent = 0;
  for (let i = 0; i < bodies.length; i++) {
    if (i >= BURST) await new Promise((r) => setTimeout(r, SPACING_MS));
    // Plain content, nothing parsed as a mention: `@name` is in-game text, not a Discord ping.
    const ok = await sendDiscordMessage({ content: bodies[i], allowed_mentions: { parse: [] } }, destination);
    if (!ok) break; // Stop rather than leave a gap in the sequence.
    if (i > 0) sent++;
  }
  return { roundNumber: preview.roundNumber, sent, total: preview.messages.length, reason: null };
}
