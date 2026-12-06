import { describe, it, expect } from 'vitest';
import { renderIngameMessages, clampLimit, DEFAULT_INGAME_LIMIT, MAX_MENTIONS, type IngameGroup } from './ingamePost';

const mentionsIn = (m: string) => m.split('@').length - 1;

const group = (i: number, names: string[]): IngameGroup => ({
  label: String.fromCharCode(65 + i),
  baseFrom: i * 5 + 1,
  baseTo: i * 5 + 5,
  members: names.map((name) => ({ name })),
});
const five = (i: number, len = 8) => group(i, Array.from({ length: 5 }, (_, k) => `${'n'.repeat(len - 2)}${i}${k}`));

describe('renderIngameMessages', () => {
  it('opens with the rule and names everyone @in-game-name, grouped with their bases', () => {
    const msgs = renderIngameMessages({ roundNumber: 2, opponentName: 'Monster Laut', groups: [group(0, ['Alpha', 'Bob X'])], limit: 128 });
    expect(msgs[0]).toMatch(/^CWL war 2 vs Monster Laut\. Attack groups:/);
    expect(msgs[1]).toBe('A (bases 1-5): @Alpha @Bob X');
  });

  it('keeps every message within the limit and never splits a group that fits on its own', () => {
    const groups = Array.from({ length: 6 }, (_, i) => five(i, 15));
    for (const limit of [60, 100, 128, 200, 256]) {
      const msgs = renderIngameMessages({ roundNumber: 1, opponentName: null, groups, limit });
      for (const m of msgs) expect(m.length).toBeLessThanOrEqual(limit);
      for (const m of msgs) expect(mentionsIn(m)).toBeLessThanOrEqual(MAX_MENTIONS);
      // Every name appears exactly once.
      const all = msgs.join(' ');
      for (const g of groups) for (const m of g.members) expect(all.split(`@${m.name}`).length - 1).toBe(1);
    }
    // At 128 a five-name group of 15-character names fits alone, so each group is one message.
    const at128 = renderIngameMessages({ roundNumber: 1, opponentName: null, groups, limit: 128 });
    expect(at128.slice(1).map((m) => m.slice(0, 1))).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
  });

  it('never mentions more than five players in one message, so full groups each get their own', () => {
    const groups = Array.from({ length: 6 }, (_, i) => five(i, 6));
    const msgs = renderIngameMessages({ roundNumber: 1, opponentName: null, groups, limit: 500 });
    expect(msgs).toHaveLength(7);
    for (const m of msgs) expect(mentionsIn(m)).toBeLessThanOrEqual(MAX_MENTIONS);
  });

  it('packs short groups together while the length and mention caps allow', () => {
    const groups = [group(0, ['Aa', 'Bb']), group(1, ['Cc', 'Dd', 'Ee']), group(2, ['Ff'])];
    const msgs = renderIngameMessages({ roundNumber: 1, opponentName: null, groups, limit: 256 });
    // Five mentions fit either way; the shorter longest message wins.
    expect(msgs.slice(1)).toEqual(['A (bases 1-5): @Aa @Bb', 'B (bases 6-10): @Cc @Dd @Ee | C (bases 11-15): @Ff']);
  });

  it('splits a group of more than five players by the mention cap', () => {
    const msgs = renderIngameMessages({ roundNumber: 1, opponentName: null, groups: [group(0, ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'])], limit: 500 });
    expect(msgs.slice(1).map(mentionsIn)).toEqual([4, 3]);
    expect(msgs[1]).toMatch(/^A \(bases 1-5\) 1\/2: /);
  });

  it('uses the fewest messages and evens them out instead of cramming the first', () => {
    // One-player groups: three just fit a message by length, so four need two, and greedy would
    // send [A|B|C] [D].
    const groups = [0, 1, 2, 3].map((i) => group(i, [`player${i}`]));
    const one = renderIngameMessages({ roundNumber: 1, opponentName: null, groups: groups.slice(0, 1), limit: 256 })[1].length;
    // The intro wraps at this width; only the group messages are compared.
    const msgs = renderIngameMessages({ roundNumber: 1, opponentName: null, groups, limit: one * 3 + 7 }).filter((m) => /^[A-D] \(/.test(m));
    expect(msgs).toHaveLength(2);
    expect(msgs.map((m) => m.split(' | ').length)).toEqual([2, 2]);
  });

  it('cuts a group too long for one message evenly between names, numbering the parts', () => {
    const msgs = renderIngameMessages({ roundNumber: 1, opponentName: null, groups: [five(0, 15)], limit: 80 });
    // The intro wraps at this width too; the group's parts follow it.
    const parts = msgs.filter((m) => m.startsWith('A ('));
    expect(msgs.slice(-2)).toEqual(parts);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatch(/^A \(bases 1-5\) 1\/2: /);
    expect(parts[1]).toMatch(/^A \(bases 1-5\) 2\/2: /);
    expect(parts[0].split('@').length - 1).toBe(3);
    expect(parts[1].split('@').length - 1).toBe(2);
  });

  it('drops the opponent from the intro before wrapping it', () => {
    const msgs = renderIngameMessages({ roundNumber: 3, opponentName: 'X'.repeat(30), groups: [group(0, ['A'])], limit: 120 });
    expect(msgs[0]).toMatch(/^CWL war 3\. Attack groups/);
    expect(msgs[0].length).toBeLessThanOrEqual(120);
  });

  it('skips empty groups and returns nothing without groups', () => {
    expect(renderIngameMessages({ roundNumber: 1, opponentName: null, groups: [] })).toEqual([]);
    const msgs = renderIngameMessages({ roundNumber: 1, opponentName: null, groups: [group(0, []), group(1, ['Z'])] });
    expect(msgs[1]).toBe('B (bases 6-10): @Z');
  });

  it('clamps the limit to a sane range', () => {
    expect(clampLimit(undefined)).toBe(DEFAULT_INGAME_LIMIT);
    expect(clampLimit(5)).toBe(40);
    expect(clampLimit(9999)).toBe(500);
    expect(clampLimit(Number.NaN)).toBe(DEFAULT_INGAME_LIMIT);
  });
});
