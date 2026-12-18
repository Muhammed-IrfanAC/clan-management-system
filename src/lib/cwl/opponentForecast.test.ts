import { describe, it, expect } from 'vitest';
import { clanOffence, defenceLabel, forecastGroup, matchupLabel, offenceLabel, STRENGTH_CUT } from './opponentForecast';
import { planSeason, type PlannerAccount, type PlannerInput } from './planner';
import { readAttacker, type OpponentModel } from './opponentModel';
import type { GroupClanView, OpponentData } from './opponentLoad';

const acc = (tag: string): PlannerAccount => ({ playerTag: tag, name: tag, thLevel: 17, leagueTier: 31, starsSoFar: 0 });

const model = (over: Partial<OpponentModel> = {}): OpponentModel => ({
  fixed: { intercept: 0, slope: 1, down: 0, unranked: 0 },
  attack: {},
  defence: {},
  player: {},
  miss: {},
  baseMiss: 0.02,
  attacks: 100,
  ...over,
});

const standing = (tag: string) => ({ tag, name: tag, stars: 0, destruction: 0, wins: 0, losses: 0, ties: 0, warsEnded: 0, live: 0 });
const clan = (tag: string, own: boolean, lineup: { tag: string; th: number }[]): GroupClanView => ({
  tag, name: tag, own, standing: standing(tag), lineup: lineup.map((m) => ({ ...m, name: m.tag })), attacks: 0, triples: 0, faced: 0, conceded: 0, missed: 0, slots: 0,
});

const theirs = [{ tag: '#T1', th: 17 }, { tag: '#T2', th: 17 }];
const undrawnLineup = [{ tag: '#U1', th: 17 }, { tag: '#U2', th: 16 }];

function data(over: Partial<OpponentData> = {}): OpponentData {
  return {
    ownTag: '#US',
    league: { name: 'Master League I', promoted: 1, demoted: 2 },
    warSize: 2,
    model: model(),
    clans: [clan('#US', true, [{ tag: 'a', th: 17 }, { tag: 'b', th: 17 }]), clan('#THEM', false, theirs), clan('#LATER', false, undrawnLineup)],
    readers: Object.fromEntries([...theirs, ...undrawnLineup].map((m) => [m.tag, readAttacker({ th: m.th, tiers: [30] }, m.th)])),
    simWars: [],
    nextWar: { round: 1, opponentTag: '#THEM', lineup: theirs.map((m) => ({ ...m, name: m.tag })) },
    undrawn: ['#LATER'],
    ourWars: [],
    ...over,
  };
}

const input: PlannerInput = {
  warSize: 2,
  accounts: [acc('a'), acc('b'), acc('c')],
  rounds: [
    { roundNumber: 1, enemyLineup: [17, 17] },
    { roundNumber: 2, enemyLineup: null },
  ],
  futureOpponents: [[17, 16]],
};
const plan = planSeason(input);

describe('matchupLabel', () => {
  it('reads a likely win as comfortable, a likely loss as hard and the middle as close', () => {
    expect(matchupLabel(0.8)).toBe('comfortable');
    expect(matchupLabel(0.5)).toBe('close');
    expect(matchupLabel(0.2)).toBe('hard');
  });
});

describe('forecastGroup', () => {
  it('forecasts the war in preparation from the planned lineup, both ways', () => {
    const f = forecastGroup(data(), input, plan);
    expect(f.nextWar).toMatchObject({ opponentTag: '#THEM', round: 1, live: false });
    expect(f.nextWar!.ours).toBeGreaterThan(0);
    expect(f.nextWar!.theirs).toBeGreaterThan(0);
    expect(f.nextWar!.pWin).toBeGreaterThan(0);
    expect(f.nextWar!.pWin).toBeLessThan(1);
    expect(f.rows.find((r) => r.clan.tag === '#THEM')!.matchup).toBe(f.nextWar);
  });

  it('scores our attacks lower against a hard defence and theirs higher for a strong attack', () => {
    const base = forecastGroup(data(), input, plan).nextWar!;
    const hard = forecastGroup(data({ model: model({ defence: { '#THEM': 0.6 } }) }), input, plan).nextWar!;
    const strong = forecastGroup(data({ model: model({ attack: { '#THEM': 0.6 } }) }), input, plan).nextWar!;
    expect(hard.ours).toBeLessThan(base.ours);
    expect(strong.theirs).toBeGreaterThan(base.theirs);
    expect(strong.pWin).toBeLessThan(base.pWin);
  });

  it('forecasts an opponent not drawn yet against its latest lineup and plays the group out', () => {
    const f = forecastGroup(data(), input, plan);
    const later = f.rows.find((r) => r.clan.tag === '#LATER')!;
    expect(later.matchup).toMatchObject({ round: null, live: false });
    const total = f.rows.reduce((s, r) => s + (r.outlook?.promoted ?? 0), 0);
    expect(total).toBeCloseTo(1);
    expect(f.rows.find((r) => r.clan.own)!.matchup).toBeNull();
  });
});

describe('offence and defence labels', () => {
  it('cuts at the strength threshold either side', () => {
    expect(offenceLabel(STRENGTH_CUT)).toBe('strong');
    expect(offenceLabel(0)).toBe('average');
    expect(offenceLabel(-STRENGTH_CUT)).toBe('weak');
    expect(defenceLabel(0.5)).toBe('hard');
    expect(defenceLabel(-0.5)).toBe('soft');
  });

  it("adds the lineup's own player offsets to the clan's", () => {
    const d = data({ model: model({ attack: { '#THEM': 0.2 }, player: { '#T1': 0.4, '#T2': 0 } }) });
    expect(clanOffence(d, d.clans[1])).toBeCloseTo(0.4);
  });
});
