import type { DiscordMessage } from '@/lib/discord/types';
import { discordTs } from '@/lib/discord/format';

/**
 * PURE renderer for the daily strength post: the family ranking as the Strength page shows it, one line
 * per account with its strength, the change since yesterday and its TH. `strengthPostNotify.ts` is the
 * DB/send half.
 *
 * A monospace table, with the name LAST: in-game names are full of emoji, combining marks and other
 * scripts whose width nobody can predict, and any column after one would be pushed out of line.
 *
 * One embed per message, split between lines when the list outgrows Discord's limit (about 120
 * accounts each), into as many messages as it takes. It pings nobody.
 */

const COLOR_STRENGTH = 0x22c55e;
/**
 * Discord allows 4096 characters in an embed description and 6000 over a message's embeds (its API docs,
 * "Embed Limits"), and rejects the whole message above that. The 2000 of a normal message, or 4000 with
 * Nitro, apply to `content`, not to embeds. The rest of the 4096 is room for the intro and the fences.
 */
const TABLE_LIMIT = 3800;

export interface StrengthPostRow {
  rank: number;
  name: string;
  thLevel: number | null;
  skill: number;
  /** Strength on the day before; null when the account was not ranked then, or the day is not comparable. */
  before: number | null;
  /** Not in a family clan now, ranked for its recent wars with us. */
  away: boolean;
}

/** `+0.05`, or blank when nothing moved at two decimals. */
export function formatChange(skill: number, before: number | null): string {
  if (before == null) return '';
  const change = (skill - before).toFixed(2);
  if (Number(change) === 0) return '';
  return change.startsWith('-') ? change : `+${change}`;
}

/** Names are free text: a backtick would end the code block, a line break would split the row. */
function clean(name: string): string {
  return name.replace(/`/g, "'").replace(/\s+/g, ' ').trim();
}

function line(r: StrengthPostRow): string {
  return [
    String(r.rank).padStart(3),
    r.skill.toFixed(3).padStart(6),
    formatChange(r.skill, r.before).padStart(5),
    (r.thLevel ? `TH${r.thLevel}` : '').padEnd(4),
    `${clean(r.name)}${r.away ? ' *' : ''}`,
  ].join(' ');
}

/** The day's ranking, best first. Empty when there is nobody to rank. */
export function renderStrengthPost(p: { asOf: string; rows: readonly StrengthPostRow[] }): DiscordMessage[] {
  const chunks: string[] = [];
  for (const row of [...p.rows].sort((a, b) => a.rank - b.rank)) {
    const text = line(row);
    const last = chunks.length - 1;
    if (last >= 0 && chunks[last].length + 1 + text.length <= TABLE_LIMIT) chunks[last] += `\n${text}`;
    else chunks.push(text);
  }

  const footer = [
    ...(p.rows.some((r) => r.before != null) ? ['+/− is the change since yesterday'] : []),
    ...(p.rows.some((r) => r.away) ? ['* not in a family clan right now'] : []),
  ].join(' · ');

  return chunks.map((table, i) => ({
    embeds: [
      {
        ...(i === 0 ? { title: '💪 Strength ranking' } : {}),
        description: `${i === 0 ? `How well each account attacks for its town hall, as of ${discordTs(p.asOf, 'f')}.\n` : ''}\`\`\`\n${table}\n\`\`\``,
        color: COLOR_STRENGTH,
        ...(i === chunks.length - 1 && footer ? { footer: { text: footer } } : {}),
      },
    ],
    allowed_mentions: { parse: [] },
  }));
}
