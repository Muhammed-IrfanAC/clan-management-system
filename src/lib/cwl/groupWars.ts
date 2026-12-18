/**
 * The wars of a CWL group as stored (`cwl_group_wars`, migration 057): every war of the group, ours
 * and the other clans' against each other, both sides kept whole. PURE — the row builder for live.ts
 * and the readers the opponent model works from (opponentModel.ts).
 */
import type { CoCLeagueWar, CoCLeagueWarClan } from '@/lib/coc-api';
import { parseCoCTime } from '@/lib/cocTime';

export interface GroupWarAttack {
  defender: string;
  stars: number;
  destruction: number;
  /** The attack's place in the war (1 = first attack of either side). */
  order: number;
  /** Seconds the attack took, when the API gives it. */
  duration: number | null;
}

export interface GroupWarMember {
  tag: string;
  name: string;
  th: number;
  /** The API's map position: CWL positions have gaps (benched accounts keep theirs), so only order counts. */
  pos: number;
  attacks: GroupWarAttack[];
}

export interface GroupWarSide {
  tag: string;
  name: string;
  stars: number;
  destruction: number;
  /** Attacks made so far. */
  attacks: number;
  members: GroupWarMember[];
}

export interface GroupWar {
  warTag: string;
  roundNumber: number;
  state: string;
  teamSize: number | null;
  startTime: string | null;
  endTime: string | null;
  clan: GroupWarSide;
  opponent: GroupWarSide;
}

/** A stored row of cwl_group_wars. */
export interface GroupWarRow {
  war_tag: string;
  round_number: number;
  state: string;
  team_size: number | null;
  start_time: string | null;
  end_time: string | null;
  clan: GroupWarSide;
  opponent: GroupWarSide;
}

export function groupWarSide(c: CoCLeagueWarClan): GroupWarSide {
  return {
    tag: c.tag,
    name: c.name,
    stars: c.stars ?? 0,
    destruction: c.destructionPercentage ?? 0,
    attacks: c.attacks ?? 0,
    members: (c.members ?? []).map((m) => ({
      tag: m.tag,
      name: m.name,
      th: m.townhallLevel,
      pos: m.mapPosition,
      attacks: (m.attacks ?? []).map((a) => ({
        defender: a.defenderTag,
        stars: a.stars,
        destruction: a.destructionPercentage,
        order: a.order,
        duration: a.duration ?? null,
      })),
    })),
  };
}

/** The row live.ts upserts for one fetched war of the group. */
export function groupWarRow(seasonId: string, roundNumber: number, warTag: string, war: CoCLeagueWar) {
  return {
    season_id: seasonId,
    war_tag: warTag,
    round_number: roundNumber,
    state: war.state,
    team_size: war.teamSize ?? null,
    start_time: parseCoCTime(war.startTime),
    end_time: parseCoCTime(war.endTime),
    clan_tag: war.clan.tag,
    opponent_tag: war.opponent.tag,
    clan: groupWarSide(war.clan),
    opponent: groupWarSide(war.opponent),
    polled_at: new Date().toISOString(),
  };
}

export function fromRow(r: GroupWarRow): GroupWar {
  return {
    warTag: r.war_tag,
    roundNumber: r.round_number,
    state: r.state,
    teamSize: r.team_size,
    startTime: r.start_time,
    endTime: r.end_time,
    clan: r.clan,
    opponent: r.opponent,
  };
}

/** The two sides of a war as attacker and defender, for the clan given. Null when it did not play in it. */
export function sidesOf(war: GroupWar, clanTag: string): { own: GroupWarSide; other: GroupWarSide } | null {
  if (war.clan.tag === clanTag) return { own: war.clan, other: war.opponent };
  if (war.opponent.tag === clanTag) return { own: war.opponent, other: war.clan };
  return null;
}

/** A side's lineup in map order (top base first). */
export function inMapOrder(side: GroupWarSide): GroupWarMember[] {
  return [...side.members].sort((a, b) => a.pos - b.pos);
}
