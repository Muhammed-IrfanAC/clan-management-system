import { describe, it, expect } from 'vitest';
import { renderLineupPost, type LineupPostInput } from './nextLineupPost';

function input(over: Partial<LineupPostInput> = {}): LineupPostInput {
  return {
    clanName: '9-1',
    seasonLabel: '2026-11',
    roundNumber: 3,
    opponentName: 'Red Giant',
    enemyKnown: true,
    warSize: 2,
    lineup: [
      { mapPosition: 2, name: 'Bravo', thLevel: 16, enemyTh: 16, mentionId: '111111111111111111' },
      { mapPosition: 1, name: 'Alpha', thLevel: 17, enemyTh: 18, mentionId: null },
    ],
    bench: ['Charlie'],
    ping: true,
    ...over,
  };
}

describe('renderLineupPost', () => {
  it('puts mentions in the content (embeds never notify) and only for linked players', () => {
    const msg = renderLineupPost(input());
    expect(msg.content).toContain('War 3 vs Red Giant');
    expect(msg.content).toContain('<@111111111111111111>');
    expect(msg.allowed_mentions).toEqual({ parse: [], users: ['111111111111111111'] });
    expect(JSON.stringify(msg.embeds)).not.toContain('<@');
  });

  it('lists the lineup in map order with the mirror base, and the bench by name', () => {
    const embed = renderLineupPost(input()).embeds![0];
    const table = embed.fields![0].value;
    expect(table.indexOf('Alpha')).toBeLessThan(table.indexOf('Bravo'));
    expect(table).toContain('→ TH18');
    expect(embed.fields![1]).toEqual({ name: 'Sitting out — 1', value: 'Charlie' });
  });

  it('pings nobody when ping is off', () => {
    const msg = renderLineupPost(input({ ping: false }));
    expect(msg.content).not.toContain('<@');
    expect(msg.allowed_mentions!.users).toEqual([]);
  });

  it('marks a lineup provisional before the opponent is drawn, and flags a short one', () => {
    const embed = renderLineupPost(input({ enemyKnown: false, opponentName: null, warSize: 3 })).embeds![0];
    expect(embed.title).toBe('War 3 lineup');
    expect(embed.description).toMatch(/provisional/);
    expect(embed.description).toMatch(/1 short/);
  });

  it('splits a 30v30 table across fields under the embed limit', () => {
    const lineup = Array.from({ length: 30 }, (_, i) => ({
      mapPosition: i + 1, name: `Player with a long name ${i}`, thLevel: 17, enemyTh: 17, mentionId: null,
    }));
    const fields = renderLineupPost(input({ lineup, warSize: 30 })).embeds![0].fields!;
    const lineupFields = fields.filter((f) => f.name.startsWith('Lineup'));
    expect(lineupFields.length).toBeGreaterThan(1);
    expect(lineupFields.every((f) => f.value.length <= 1024)).toBe(true);
    // Spread evenly: no field ends up with a lone straggler row.
    const rowsPer = lineupFields.map((f) => f.value.split('\n').length - 2);
    expect(Math.max(...rowsPer) - Math.min(...rowsPer)).toBeLessThanOrEqual(1);
    expect(lineupFields.map((f) => f.value).join('').match(/TH17  →/g)).toHaveLength(30);
  });

  it('escapes Discord markdown in names outside the code fence', () => {
    const msg = renderLineupPost(input({ opponentName: '__Red*Giant__', bench: ['*Bob*'] }));
    expect(msg.content).toContain('\\_\\_Red\\*Giant\\_\\_');
    expect(msg.embeds![0].fields![1].value).toBe('\\*Bob\\*');
    // Embed titles render no markdown, so they carry the name as written.
    expect(msg.embeds![0].title).toBe('War 3 lineup vs __Red*Giant__');
  });

  it('appends the swaps from the current lineup', () => {
    const fields = renderLineupPost(
      input({ swaps: { fromRound: 2, fromCurrentPrep: false, out: ['Zed', '*Bob*'], in: ['Alpha'] } }),
    ).embeds![0].fields!;
    expect(fields).toContainEqual({ name: '⬇️ Out (from war 2) — 2', value: 'Zed, \\*Bob\\*' });
    expect(fields).toContainEqual({ name: '⬆️ In — 1', value: 'Alpha' });
  });

  it('says there is nothing to change, and appends nothing before any lineup exists', () => {
    const same = renderLineupPost(input({ swaps: { fromRound: 3, fromCurrentPrep: true, out: [], in: [] } })).embeds![0].fields!;
    expect(same).toContainEqual({ name: 'Changes from the war 3 lineup set in game', value: 'None — same lineup.' });
    const none = renderLineupPost(input({ swaps: { fromRound: null, fromCurrentPrep: false, out: [], in: [] } })).embeds![0].fields!;
    expect(none.some((f) => f.name.includes('Out') || f.name.startsWith('Changes'))).toBe(false);
  });

  describe('attack groups', () => {
    const groups = [
      {
        label: 'A', baseFrom: 1, baseTo: 5, enemyThs: [19, 19, 19, 18, 18],
        members: [
          { name: 'Alpha', thLevel: 19, mentionId: '111111111111111111' },
          { name: '*Bob*', thLevel: 18, mentionId: null },
        ],
      },
      {
        label: 'B', baseFrom: 6, baseTo: 10, enemyThs: [18, 18, 18, 18, 18],
        members: [{ name: 'Bravo', thLevel: 18, mentionId: '222222222222222222' }],
      },
    ];
    const lineup = [
      { mapPosition: 1, name: 'Alpha', thLevel: 19, enemyTh: 19, mentionId: '111111111111111111' },
      { mapPosition: 2, name: '*Bob*', thLevel: 18, enemyTh: 19, mentionId: null },
      { mapPosition: 3, name: 'Bravo', thLevel: 18, enemyTh: 19, mentionId: '222222222222222222' },
    ];

    it('lists one field per group with the bases it shares, instead of the mirror table', () => {
      const embed = renderLineupPost(input({ lineup, warSize: 3, groups })).embeds![0];
      expect(embed.fields!.map((f) => f.name)).toEqual(['A · bases 1–5 · TH18–19', 'B · bases 6–10 · TH18']);
      expect(embed.fields![0].value).toContain('Alpha');
      expect(embed.fields![0].value).toContain('TH19');
      expect(embed.fields!.some((f) => f.name.startsWith('Lineup'))).toBe(false);
      expect(JSON.stringify(embed.fields)).not.toContain('→');
    });

    it('carries only the groupings: no description, bench, swap list or footer', () => {
      const swaps = { fromRound: 2, fromCurrentPrep: false, out: ['Zed'], in: ['Bravo'] };
      const embed = renderLineupPost(input({ lineup, warSize: 5, groups, swaps })).embeds![0];
      expect(embed.title).toBe('War 3 attack groups vs Red Giant');
      expect(embed.fields!.map((f) => f.name)).toEqual(['A · bases 1–5 · TH18–19', 'B · bases 6–10 · TH18']);
      expect(embed.description).toBeUndefined();
      expect(embed.footer).toBeUndefined();
      expect(JSON.stringify(embed)).not.toContain('Charlie');
    });

    it('pings each group on its own line, naming members without a linked Discord', () => {
      const msg = renderLineupPost(input({ lineup, warSize: 3, groups }));
      const lines = msg.content!.split('\n');
      expect(lines[1]).toBe('**A** · bases 1–5: <@111111111111111111> \\*Bob\\*');
      expect(lines[2]).toBe('**B** · bases 6–10: <@222222222222222222>');
      expect(msg.allowed_mentions!.users).toEqual(['111111111111111111', '222222222222222222']);
    });

    it('names the account beside the mention when one person has two accounts in the lineup', () => {
      const two = [
        { ...groups[0], members: [{ name: 'Main', thLevel: 19, mentionId: '111111111111111111' }] },
        { ...groups[1], members: [{ name: 'Alt', thLevel: 18, mentionId: '111111111111111111' }] },
      ];
      const twoLineup = [
        { mapPosition: 1, name: 'Main', thLevel: 19, enemyTh: 19, mentionId: '111111111111111111' },
        { mapPosition: 2, name: 'Alt', thLevel: 18, enemyTh: 19, mentionId: '111111111111111111' },
      ];
      const msg = renderLineupPost(input({ lineup: twoLineup, groups: two }));
      expect(msg.content).toContain('<@111111111111111111> (Main)');
      expect(msg.content).toContain('<@111111111111111111> (Alt)');
      expect(msg.allowed_mentions!.users).toEqual(['111111111111111111']);
    });

    it('pings nobody when ping is off, and still shows the groups', () => {
      const msg = renderLineupPost(input({ lineup, warSize: 3, groups, ping: false }));
      expect(msg.content).not.toContain('<@');
      expect(msg.content!.split('\n')).toHaveLength(1);
      expect(msg.embeds![0].fields![0].name).toMatch(/^A · bases 1–5/);
    });

    it('falls back to one flat ping when the group lines would not fit a message', () => {
      const big = Array.from({ length: 6 }, (_, g) => ({
        label: String.fromCharCode(65 + g), baseFrom: g * 5 + 1, baseTo: g * 5 + 5, enemyThs: [18, 18, 18, 18, 18],
        // Everyone is the same person's account, so every mention carries a long name.
        members: Array.from({ length: 5 }, (_, i) => ({ name: `A very long account name number ${g}-${i} ${'x'.repeat(40)}`, thLevel: 18, mentionId: '111111111111111111' })),
      }));
      const bigLineup = big.flatMap((g, gi) => g.members.map((m, i) => ({ mapPosition: gi * 5 + i + 1, name: m.name, thLevel: 18, enemyTh: 18, mentionId: m.mentionId })));
      const msg = renderLineupPost(input({ lineup: bigLineup, warSize: 30, groups: big }));
      expect(msg.content!.length).toBeLessThanOrEqual(2000);
      expect(msg.content).toContain("You're up: <@111111111111111111>");
    });

    it('is the mirror post when no groups are given', () => {
      expect(renderLineupPost(input({ groups: [] }))).toEqual(renderLineupPost(input()));
    });
  });
});
