import { describe, it, expect } from 'vitest';
import { fromRow, groupWarRow, inMapOrder, sidesOf } from './groupWars';
import type { CoCLeagueWar, CoCLeagueWarClan } from '@/lib/coc-api';

const clan = (tag: string, members: CoCLeagueWarClan['members']): CoCLeagueWarClan => ({
  tag, name: `Clan ${tag}`, clanLevel: 20, badgeUrls: { small: '', large: '', medium: '' }, attacks: 1, stars: 3, destructionPercentage: 50, members,
});

const war: CoCLeagueWar = {
  state: 'inWar',
  teamSize: 2,
  preparationStartTime: '20261207T100000.000Z',
  startTime: '20261208T100000.000Z',
  endTime: '20261209T100000.000Z',
  clan: clan('#A', [
    { tag: '#A2', name: 'a2', townhallLevel: 17, mapPosition: 3, opponentAttacks: 0 },
    { tag: '#A1', name: 'a1', townhallLevel: 18, mapPosition: 1, opponentAttacks: 0, attacks: [{ attackerTag: '#A1', defenderTag: '#B1', stars: 3, destructionPercentage: 100, order: 1, duration: 95 }] },
  ]),
  opponent: clan('#B', [
    { tag: '#B1', name: 'b1', townhallLevel: 18, mapPosition: 1, opponentAttacks: 1 },
    { tag: '#B2', name: 'b2', townhallLevel: 18, mapPosition: 2, opponentAttacks: 0 },
  ]),
};

describe('groupWarRow', () => {
  const row = groupWarRow('season-1', 4, '#W1', war);

  it('keeps both sides whole, with each attack and the war times parsed', () => {
    expect(row).toMatchObject({ season_id: 'season-1', war_tag: '#W1', round_number: 4, state: 'inWar', team_size: 2, clan_tag: '#A', opponent_tag: '#B' });
    expect(row.start_time).toBe('2026-12-08T10:00:00.000Z');
    expect(row.clan.members.find((m) => m.tag === '#A1')!.attacks).toEqual([{ defender: '#B1', stars: 3, destruction: 100, order: 1, duration: 95 }]);
    expect(row.clan.members.find((m) => m.tag === '#A2')!.attacks).toEqual([]);
  });

  it('reads back as a war, in map order, from either side', () => {
    const w = fromRow(row);
    expect(inMapOrder(w.clan).map((m) => m.tag)).toEqual(['#A1', '#A2']);
    expect(sidesOf(w, '#B')!.other.tag).toBe('#A');
    expect(sidesOf(w, '#C')).toBeNull();
  });
});
