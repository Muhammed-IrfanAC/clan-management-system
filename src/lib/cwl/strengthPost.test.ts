import { describe, it, expect } from 'vitest';
import { formatChange, renderStrengthPost, type StrengthPostRow } from './strengthPost';

const AS_OF = '2026-12-18T06:00:00.000Z';
const row = (rank: number, over: Partial<StrengthPostRow> = {}): StrengthPostRow => ({
  rank, name: `Player ${rank}`, thLevel: 18, skill: 2 - rank / 100, before: null, away: false, ...over,
});
const table = (description: string) => description.split('```')[1].trim().split('\n');

describe('formatChange', () => {
  it('signs a change and leaves an unnoticeable one out', () => {
    expect(formatChange(1.5, 1.42)).toBe('+0.08');
    expect(formatChange(1.42, 1.5)).toBe('-0.08');
    expect(formatChange(1.5, 1.502)).toBe('');
    expect(formatChange(1.5, 1.498)).toBe('');
    expect(formatChange(1.5, null)).toBe('');
  });
});

describe('renderStrengthPost', () => {
  it('lists every account best first, the name after the aligned columns', () => {
    const [message, ...rest] = renderStrengthPost({
      asOf: AS_OF,
      rows: [
        row(2, { name: 'B', skill: -0.66, before: -0.55, thLevel: 9, away: true }),
        row(1, { name: '★ A', skill: 2.621, before: 2.571 }),
        row(10, { name: 'C', skill: -1, thLevel: null }),
      ],
    });
    expect(rest).toEqual([]);
    expect(message.embeds![0].description!.split('```')[1]).toBe(
      ['', '  1  2.621 +0.05 TH18 ★ A', '  2 -0.660 -0.11 TH9  B *', ' 10 -1.000            C', ''].join('\n'),
    );
    expect(message.embeds![0].footer!.text).toBe('+/− is the change since yesterday · * not in a family clan right now');
  });

  it('pings nobody and cannot be broken by a name', () => {
    const [message] = renderStrengthPost({ asOf: AS_OF, rows: [row(1, { name: '``` @everyone\nx' })] });
    expect(message.allowed_mentions).toEqual({ parse: [] });
    expect(message.embeds![0].description!.match(/```/g)).toHaveLength(2);
    expect(table(message.embeds![0].description!)).toHaveLength(1);
  });

  it('leaves the footer out when there is nothing to explain', () => {
    expect(renderStrengthPost({ asOf: AS_OF, rows: [row(1)] })[0].embeds![0].footer).toBeUndefined();
  });

  it('splits a long list between messages without losing or cutting a line', () => {
    const rows = Array.from({ length: 400 }, (_, i) => row(i + 1, { name: `Fifteen letters`, before: 1 }));
    const messages = renderStrengthPost({ asOf: AS_OF, rows });
    expect(messages.length).toBeGreaterThan(1);
    for (const m of messages) expect(m.embeds![0].description!.length).toBeLessThanOrEqual(4096);
    expect(messages.flatMap((m) => table(m.embeds![0].description!)).map((l) => Number(l.trim().split(' ')[0]))).toEqual(rows.map((r) => r.rank));
    expect(messages.map((m) => !!m.embeds![0].title)).toEqual(messages.map((_, i) => i === 0));
    expect(messages.map((m) => !!m.embeds![0].footer)).toEqual(messages.map((_, i) => i === messages.length - 1));
  });

  it('posts nothing for an empty ranking', () => {
    expect(renderStrengthPost({ asOf: AS_OF, rows: [] })).toEqual([]);
  });
});
