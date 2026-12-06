/**
 * The attack groups as IN-GAME chat messages — text leadership copies from Discord into the clan chat
 * and pins there. Pure; `ingamePostNotify.ts` posts the result to the leadership channel.
 *
 * Clash of Clans caps a chat message at a short length (`DEFAULT_INGAME_LIMIT`, changeable on the
 * page because the exact cap is not documented), so the groups are split across several messages.
 * The splits fall at GROUP boundaries: whole groups are packed into as few messages as fit, as evenly
 * as possible, so a player finds their whole group in one place. Only a group too long for a message
 * on its own is cut, evenly and between names (never inside one), each part marked `1/2`, `2/2`.
 * Players are named `@<in-game name>`, as a clan chat mention reads, and the game pings at most
 * `MAX_MENTIONS` (5) players per message, so that caps a message as well as its length. A full group
 * is five players, so in practice every group gets a message of its own.
 *
 * Plain ASCII punctuation throughout, and no Discord markdown: the text is copied as posted (Discord
 * mobile's "Copy Text" copies the raw message), so anything decorative would land in the clan chat.
 * Lengths are counted in UTF-16 units, which is never fewer than the characters the game counts.
 */

export const DEFAULT_INGAME_LIMIT = 128;
export const MIN_INGAME_LIMIT = 40;
export const MAX_INGAME_LIMIT = 500;
/** The most players the game pings from one chat message. */
export const MAX_MENTIONS = 5;

export interface IngameGroup {
  label: string;
  baseFrom: number;
  baseTo: number;
  members: { name: string }[];
}

export interface IngameInput {
  roundNumber: number;
  opponentName: string | null;
  groups: IngameGroup[];
  /** Longest message the game accepts, in characters. */
  limit?: number;
}

const GROUP_SEP = ' | ';

/** A finished message piece and how many players it mentions. */
interface Piece {
  text: string;
  mentions: number;
}

/** Collapse whitespace; the game shows a name as typed, so nothing else is touched. */
function tidy(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function clampLimit(limit: number | undefined): number {
  if (limit == null || !Number.isFinite(limit)) return DEFAULT_INGAME_LIMIT;
  return Math.min(MAX_INGAME_LIMIT, Math.max(MIN_INGAME_LIMIT, Math.round(limit)));
}

/** Greedy word wrap; a single word longer than the limit is cut hard (only an absurd name could be). */
function wrap(text: string, limit: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (next.length <= limit) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    while (line.length > limit) {
      lines.push(line.slice(0, limit));
      line = line.slice(limit);
    }
  }
  if (line) lines.push(line);
  return lines;
}

function groupHead(g: IngameGroup): string {
  return g.baseFrom === g.baseTo ? `${g.label} (base ${g.baseFrom}):` : `${g.label} (bases ${g.baseFrom}-${g.baseTo}):`;
}

/**
 * One group as the fewest pieces that each fit `limit` and mention at most `MAX_MENTIONS` players,
 * the names spread evenly across them — a greedy fill would leave four names and a lone straggler.
 */
function groupPieces(g: IngameGroup, limit: number): Piece[] {
  const names = g.members.map((m) => `@${tidy(m.name)}`);
  const head = groupHead(g);
  const whole = `${head} ${names.join(' ')}`;
  if (whole.length <= limit && names.length <= MAX_MENTIONS) return [{ text: whole, mentions: names.length }];
  for (let parts = Math.max(2, Math.ceil(names.length / MAX_MENTIONS)); parts <= names.length; parts++) {
    const size = Math.ceil(names.length / parts);
    const chunks: string[][] = [];
    for (let i = 0; i < names.length; i += size) chunks.push(names.slice(i, i + size));
    const pieces = chunks.map((c, i) => ({ text: `${head.slice(0, -1)} ${i + 1}/${chunks.length}: ${c.join(' ')}`, mentions: c.length }));
    if (pieces.every((p) => p.text.length <= limit)) return pieces;
  }
  // Even one name per message is too long: one message per name, each wrapped word by word, rather
  // than drop anyone (a wrapped line holds at most that one name).
  return names.flatMap((name) => wrap(`${head} ${name}`, limit).map((text) => ({ text, mentions: text.includes('@') ? 1 : 0 })));
}

/** The intro line: what the groups mean. Shortened (opponent dropped) before it is ever wrapped. */
function intro(roundNumber: number, opponentName: string | null, limit: number): string[] {
  const rule = "Attack groups: hit any base in your group's range, one per base. Agree who takes which.";
  const vs = opponentName ? ` vs ${tidy(opponentName)}` : '';
  for (const text of [`CWL war ${roundNumber}${vs}. ${rule}`, `CWL war ${roundNumber}. ${rule}`]) {
    if (text.length <= limit) return [text];
  }
  return wrap(`CWL war ${roundNumber}. ${rule}`, limit);
}

/**
 * Consecutive groups into the FEWEST messages within the length and mention caps, and among those
 * the most even: the longest message as short as it can be. A greedy fill gets the count right but crams the first messages and leaves a
 * short tail. A handful of groups, so an exhaustive DP over the split points.
 */
function pack(items: Piece[], limit: number): string[] {
  const n = items.length;
  if (!n) return [];
  const join = (i: number, j: number) => items.slice(i, j).map((p) => p.text).join(GROUP_SEP);
  const mentions = (i: number, j: number) => items.slice(i, j).reduce((sum, p) => sum + p.mentions, 0);
  // best[i]: the best packing of items i..n-1, and where its first message ends.
  const best: { count: number; longest: number; next: number }[] = Array(n + 1);
  best[n] = { count: 0, longest: 0, next: n };
  for (let i = n - 1; i >= 0; i--) {
    best[i] = { count: Infinity, longest: Infinity, next: i + 1 };
    for (let j = i + 1; j <= n; j++) {
      const l = join(i, j).length;
      if ((l > limit || mentions(i, j) > MAX_MENTIONS) && j > i + 1) break;
      const count = 1 + best[j].count;
      const longest = Math.max(l, best[j].longest);
      if (count < best[i].count || (count === best[i].count && longest < best[i].longest)) best[i] = { count, longest, next: j };
    }
  }
  const messages: string[] = [];
  for (let i = 0; i < n; i = best[i].next) messages.push(join(i, best[i].next));
  return messages;
}

/** The messages to paste into the clan chat, in order; each at most `limit` characters. */
export function renderIngameMessages(input: IngameInput): string[] {
  const limit = clampLimit(input.limit);
  const groups = input.groups.filter((g) => g.members.length > 0);
  if (!groups.length) return [];

  const messages = intro(input.roundNumber, input.opponentName, limit);
  // Runs of consecutive groups that each fit a message alone are packed together; a group that
  // needs several messages gets them to itself, so its parts read in sequence.
  let run: Piece[] = [];
  for (const g of groups) {
    const pieces = groupPieces(g, limit);
    if (pieces.length === 1) {
      run.push(pieces[0]);
      continue;
    }
    messages.push(...pack(run, limit), ...pieces.map((p) => p.text));
    run = [];
  }
  messages.push(...pack(run, limit));
  return messages;
}
