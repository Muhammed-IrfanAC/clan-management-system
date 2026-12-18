/**
 * The opponent model: how well each clan of a CWL group attacks and defends, read from the group's own
 * wars (`cwl_group_wars`, groupWars.ts), and what that predicts for a war between two lineups.
 *
 * PURE — no I/O, client-safe (the planner page forecasts its own lineups with it).
 *
 * The attack model (attackModel.ts) was fitted on our family's attacks and knows our accounts by their
 * ratings. An opposing clan is known only by its town halls and its players' Ranked leagues, and those
 * say less about other clans than about ours: on 2,041 enemy attacks of the December 2026 groups the
 * attack model's base predicted 94% on hits it rated surest and 82% happened, 89% on hits down against
 * 82%, and 78% for unranked players against 63%. So an attack by any clan of the group is read as
 *
 *   logit P(3★) = intercept + slope · base + down · [hit down] + unranked · [no Ranked league]
 *                 + attack[clan] + player[attacker] − defence[defending clan]
 *
 * `base` is the attack model's base logit for the hit (TH levels, played-as base, base rank, map gap,
 * cleanup; the league as the best of this week's tier and the finished weeks the API serves, read at
 * the player's TH), the four fixed terms recalibrate it, and three shrunk offsets carry what the wars
 * show: a clan's attack, each player's own attack on top of it, and a clan's defence. Everything is
 * fitted together (MAP, Gaussian priors: `PRIORS`) on every attack of the group so far, ours included —
 * our attacks are what measure the defence of the clans we met.
 *
 * Measured on this season's three groups, each round predicted from the rounds before it (rounds 2–6):
 * attack log loss 0.619 with the base alone, 0.596 recalibrated, 0.547 with clan and player attack,
 * 0.519 with defence as well. A war's stars (each attacker on its mirror base, misses at the clan's
 * rate) came out within 4.5★ RMSE on 30v30 wars (5.6★ on the base alone, 6.1★ from the clan's average
 * share), and the winner was called right in 42 of 48 wars (36 on the base alone; Brier 0.093 vs 0.152).
 *
 * Misses are the clan's own rate in ended wars, shrunk toward the group's (`MISS_PRIOR_SLOTS`): they
 * vary far more between clans than skill does (a Crystal League clan used 2, 7, 1 and 2 of 15 attacks),
 * and a strong shrinkage left the 15v15 group's star totals 4.8★ too high. A player's own past misses
 * added nothing on top of the clan's.
 */
import { baseLogit, leagueStrength, mapBases, UNKNOWN_LEAGUE_STRENGTH } from './attackModel';
import { labelAttacks } from '@/lib/warStats/attackClass';
import { inMapOrder, type GroupWar, type GroupWarSide } from './groupWars';
import { assignMax } from './attackGroups';

/** Prior variances: the fixed terms around their identity values, the offsets around 0 (tuned on the rolling test above). */
export const PRIORS = { fixed: 4, attack: 0.4, player: 0.5, defence: 0.25 } as const;

/** How many attack slots of the group's average miss rate a clan's own rate is shrunk with. */
export const MISS_PRIOR_SLOTS = 4;

/** The miss rate assumed before any war of the group has ended. */
export const DEFAULT_MISS_RATE = 0.05;

/**
 * Stars of a fresh non-triple in the group wars: 1% 0★, 23.5% 1★, 75.5% 2★ (mean 1.745, the attack
 * model's FAIL_STARS.upToTwo is 1.743).
 */
export const NON_TRIPLE = [0.01, 0.235, 0.755] as const;

const SWEEPS = 12;

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
const logit = (p: number) => Math.log(p / (1 - p));

/** A player as the opponent model reads them: TH and this week's tier plus the finished weeks the API still serves. */
export interface PlayerProfile {
  th: number;
  /** Ranked tier ordinals, this week's and the kept weeks'; 0 = unranked that week. */
  tiers: readonly number[];
}

/** The league part of an attacker. */
export interface AttackerRead {
  leagueStrength: number;
  /** The TH the league is read at (the profile's). */
  leagueTh: number;
  /** In no Ranked league this week or any kept week. */
  unranked: boolean;
}

/** The best tier of the kept weeks, read at the player's TH; no profile at all reads as an unknown (not unranked) league. */
export function readAttacker(profile: PlayerProfile | undefined, warTh: number): AttackerRead {
  if (!profile) return { leagueStrength: UNKNOWN_LEAGUE_STRENGTH, leagueTh: warTh, unranked: false };
  const best = Math.max(0, ...profile.tiers);
  const th = profile.th || warTh;
  return best > 0
    ? { leagueStrength: leagueStrength(th, best), leagueTh: th, unranked: false }
    : { leagueStrength: UNKNOWN_LEAGUE_STRENGTH, leagueTh: th, unranked: true };
}

export interface OpponentModel {
  fixed: { intercept: number; slope: number; down: number; unranked: number };
  /** Clan tag → attack offset (logit). */
  attack: Record<string, number>;
  /** Clan tag → defence offset (logit; positive = harder to triple). */
  defence: Record<string, number>;
  /** Player tag → own attack offset on top of the clan's. */
  player: Record<string, number>;
  /** Clan tag → chance a fielded attacker does not attack. */
  miss: Record<string, number>;
  /** The group's miss rate, for a clan with no ended war. */
  baseMiss: number;
  /** Attacks the model was fitted on. */
  attacks: number;
}

/** A base as the model reads it: the TH it plays as and its rank among that TH's bases. */
export interface ModelBase {
  th: number;
  baseRank: number;
}

/** The attack model's base logit for a fresh-or-cleanup CWL hit. */
export function attackBase(attackerTh: number, read: AttackerRead, base: ModelBase, mapGap = 0, cleanup = false): number {
  return baseLogit({
    attackerTh,
    defenderTh: base.th,
    leagueTier: null,
    leagueStrength: read.leagueStrength,
    leagueTh: read.leagueTh,
    cwl: true,
    cleanup,
    baseRank: base.baseRank,
    mapGap,
  });
}

/** One attack the model is fitted on. */
export interface ModelAttack {
  clan: string;
  defClan: string;
  tag: string;
  base: number;
  down: boolean;
  unranked: boolean;
  tripled: boolean;
}

/**
 * Every attack of the group's wars that could still earn a star (hits on an already-tripled base are
 * dropped, as in the attack model's own fit), with its features. Wars still being fought count with the
 * attacks made so far.
 */
export function modelAttacks(wars: readonly GroupWar[], profiles: ReadonlyMap<string, PlayerProfile>): ModelAttack[] {
  const out: ModelAttack[] = [];
  for (const war of wars) {
    for (const [att, def] of [[war.clan, war.opponent], [war.opponent, war.clan]] as const) {
      const attackers = inMapOrder(att);
      const defenders = inMapOrder(def);
      const bases = mapBases(defenders.map((m) => m.th));
      const baseIndex = new Map(defenders.map((m, i) => [m.tag, i] as const));
      const flat = attackers.flatMap((m, i) => m.attacks.map((a) => ({ ...a, defenderTag: a.defender, member: m, slot: i })));
      for (const a of labelAttacks(flat)) {
        if (a.kind === 'dead') continue;
        const k = baseIndex.get(a.defender);
        if (k == null) continue;
        const read = readAttacker(profiles.get(a.member.tag), a.member.th);
        const mapGap = (a.slot + 1) / attackers.length - (k + 1) / defenders.length;
        out.push({
          clan: att.tag,
          defClan: def.tag,
          tag: a.member.tag,
          base: attackBase(a.member.th, read, bases[k], mapGap, a.kind === 'cleanup'),
          down: bases[k].th < a.member.th,
          unranked: read.unranked,
          tripled: a.stars === 3,
        });
      }
    }
  }
  return out;
}

/** A side's fielded attackers and how many of them never attacked, in a war that has ended. */
function missCounts(side: GroupWarSide): { slots: number; missed: number } {
  return { slots: side.members.length, missed: side.members.filter((m) => m.attacks.length === 0).length };
}

/** Fit the opponent model on the group's wars so far. */
export function fitOpponentModel(wars: readonly GroupWar[], profiles: ReadonlyMap<string, PlayerProfile>): OpponentModel {
  const rows = modelAttacks(wars, profiles);
  const fx = [0, 1, 0, 0]; // intercept, slope, down, unranked
  const fxPrior = [0, 1, 0, 0];
  const attack = new Map<string, number>();
  const player = new Map<string, number>();
  const defence = new Map<string, number>();
  const feat = (r: ModelAttack, j: number) => (j === 0 ? 1 : j === 1 ? r.base : j === 2 ? (r.down ? 1 : 0) : r.unranked ? 1 : 0);
  const eta = (r: ModelAttack) =>
    fx[0] + fx[1] * r.base + (r.down ? fx[2] : 0) + (r.unranked ? fx[3] : 0) +
    (attack.get(r.clan) ?? 0) + (player.get(r.tag) ?? 0) - (defence.get(r.defClan) ?? 0);

  const groups = (key: (r: ModelAttack) => string) => {
    const by = new Map<string, ModelAttack[]>();
    for (const r of rows) by.set(key(r), [...(by.get(key(r)) ?? []), r]);
    return by;
  };
  const byClan = groups((r) => r.clan);
  const byPlayer = groups((r) => r.tag);
  const byDefender = groups((r) => r.defClan);
  // One block of offsets at a time: a few Newton steps each, given everything else.
  const update = (m: Map<string, number>, by: Map<string, ModelAttack[]>, tau2: number, sign: 1 | -1) => {
    for (const [k, list] of by) {
      for (let it = 0; it < 3; it++) {
        const c = m.get(k) ?? 0;
        let g = -c / tau2;
        let h = -1 / tau2;
        for (const r of list) {
          const p = sigmoid(eta(r));
          g += sign * ((r.tripled ? 1 : 0) - p);
          h -= p * (1 - p);
        }
        m.set(k, c - g / h);
      }
    }
  };
  if (rows.length) {
    for (let sweep = 0; sweep < SWEEPS; sweep++) {
      for (let j = 0; j < 4; j++) {
        let g = -(fx[j] - fxPrior[j]) / PRIORS.fixed;
        let h = -1 / PRIORS.fixed;
        for (const r of rows) {
          const p = sigmoid(eta(r));
          const x = feat(r, j);
          g += x * ((r.tripled ? 1 : 0) - p);
          h -= x * x * p * (1 - p);
        }
        fx[j] -= g / h;
      }
      update(attack, byClan, PRIORS.attack, 1);
      update(player, byPlayer, PRIORS.player, 1);
      update(defence, byDefender, PRIORS.defence, -1);
    }
  }

  // Misses: ended wars only — a war still being fought has attacks to come.
  const counts = new Map<string, { slots: number; missed: number }>();
  for (const war of wars) {
    if (war.state !== 'warEnded') continue;
    for (const side of [war.clan, war.opponent]) {
      const c = missCounts(side);
      const prev = counts.get(side.tag) ?? { slots: 0, missed: 0 };
      counts.set(side.tag, { slots: prev.slots + c.slots, missed: prev.missed + c.missed });
    }
  }
  const total = [...counts.values()].reduce((a, c) => ({ slots: a.slots + c.slots, missed: a.missed + c.missed }), { slots: 0, missed: 0 });
  const baseMiss = total.slots ? total.missed / total.slots : DEFAULT_MISS_RATE;
  const miss: Record<string, number> = {};
  for (const [tag, c] of counts) miss[tag] = (c.missed + MISS_PRIOR_SLOTS * baseMiss) / (c.slots + MISS_PRIOR_SLOTS);

  const round = (m: Map<string, number>) => Object.fromEntries([...m].map(([k, v]) => [k, Math.round(v * 1e4) / 1e4]));
  return {
    fixed: { intercept: fx[0], slope: fx[1], down: fx[2], unranked: fx[3] },
    attack: round(attack),
    defence: round(defence),
    player: round(player),
    miss,
    baseMiss,
    attacks: rows.length,
  };
}

/** An attacker of the group as the model predicts it. */
export interface ModelAttacker {
  tag: string;
  th: number;
  read: AttackerRead;
}

/** The chance this attacker of `clan` triples a base of `defClan` (a fresh one unless `cleanup`). */
export function attackChance(m: OpponentModel, clan: string, a: ModelAttacker, base: ModelBase, defClan: string, mapGap = 0, cleanup = false): number {
  const z =
    m.fixed.intercept + m.fixed.slope * attackBase(a.th, a.read, base, mapGap, cleanup) +
    (base.th < a.th ? m.fixed.down : 0) + (a.read.unranked ? m.fixed.unranked : 0) +
    (m.attack[clan] ?? 0) + (m.player[a.tag] ?? 0) - (m.defence[defClan] ?? 0);
  return sigmoid(z);
}

/** A triple chance from elsewhere (the planner's, for our own accounts) against a clan's defence. */
export function againstDefence(p: number, m: OpponentModel, defClan: string): number {
  const d = m.defence[defClan] ?? 0;
  if (d === 0) return p;
  const q = Math.min(1 - 1e-6, Math.max(1e-6, p));
  return sigmoid(logit(q) - d);
}

export function missRate(m: OpponentModel, clan: string): number {
  return m.miss[clan] ?? m.baseMiss;
}

/** One attack still to come: its triple chance, the chance it is not made, and the stars its base already gave up. */
export interface AttackSlot {
  p: number;
  q: number;
  /** Best stars an earlier attack took off the target base (0 = fresh). */
  before?: number;
}

/** The distribution of the stars an attack adds (0–3). */
export function slotGain(s: AttackSlot): [number, number, number, number] {
  const made = 1 - s.q;
  const fail = made * (1 - s.p);
  const stars = [s.q + fail * NON_TRIPLE[0], fail * NON_TRIPLE[1], fail * NON_TRIPLE[2], made * s.p];
  const before = s.before ?? 0;
  if (before <= 0) return stars as [number, number, number, number];
  const gain: [number, number, number, number] = [0, 0, 0, 0];
  stars.forEach((pr, x) => (gain[Math.max(0, x - before)] += pr));
  return gain;
}

/** Expected stars an attack adds. */
export function slotMean(s: AttackSlot): number {
  const d = slotGain(s);
  return d[1] + 2 * d[2] + 3 * d[3];
}

/** Most a lineup's expected misses can concentrate on one waiting attacker. */
const MAX_WAITING_MISS = 0.95;

/**
 * The attacks still to come in a war at battle day. The attackers who have not attacked yet take the
 * open bases (short of three stars) that give the most stars between them (`assignMax`), and the
 * clan's expected misses all fall on them: an attacker who already hit cannot miss.
 *
 * Late attackers do not hit their mirror, or the top open bases: they take the easiest fresh ones,
 * often far down the map (9.0's #3 took #19 and #7 took #30, tripling 16 of 17). Every ended war of
 * December 2026, cut at 25/50/75% of its attacks: sending them to the top open bases in map order
 * called 59/61/65 of 72 winners (worse than the 64 from the lineups alone) at 6.6–7.2★ RMSE; this
 * calls 64/65/65 at 5.5/5.2/4.7★. Without the misses moved onto the waiting attackers it called the
 * same winners but read 2–3★ high. It still reads about 1.5★ high: clans do not coordinate perfectly.
 *
 * `chance(attacker, base, cleanup)` takes map indexes (0 = top) on each side.
 */
export function remainingAttacks(params: {
  lineupSize: number;
  waiting: readonly number[];
  open: readonly { index: number; before: number }[];
  missRate: number;
  chance: (attacker: number, base: number, cleanup: boolean) => number;
}): AttackSlot[] {
  const { waiting, open } = params;
  if (waiting.length === 0 || open.length === 0) return [];
  const q = Math.min(MAX_WAITING_MISS, (params.missRate * params.lineupSize) / waiting.length);
  const slots = waiting.map((a) => open.map((b) => ({ p: params.chance(a, b.index, b.before > 0), q, before: b.before })));
  // Square, so an attacker can be left without a base (more waiting than open) and a base unhit.
  const size = Math.max(waiting.length, open.length);
  const gains = Array.from({ length: size }, (_, i) => Array.from({ length: size }, (_, j) => (i < waiting.length && j < open.length ? slotMean(slots[i][j]) : 0)));
  const pick = assignMax(gains);
  return waiting.flatMap((_, i) => (pick[i] < open.length ? [slots[i][pick[i]]] : []));
}

/** Mean and variance of a side's stars: what it already has plus every attack still to come. */
export function sideForecast(slots: readonly AttackSlot[], starsSoFar = 0): { mean: number; variance: number } {
  let mean = starsSoFar;
  let variance = 0;
  for (const s of slots) {
    const d = slotGain(s);
    const m = d[1] + 2 * d[2] + 3 * d[3];
    mean += m;
    variance += d[1] + 4 * d[2] + 9 * d[3] - m * m;
  }
  return { mean, variance };
}

/**
 * The chance side A outscores side B, from the two forecasts (normal approximation; a tie on stars,
 * settled in game by destruction, falls either way). Widening the spread did not help on the 48 wars
 * measured (Brier 0.093 as is, 0.095 at 1.2×), though star totals alone vary about 1.2× more than the
 * per-attack variance says.
 */
export function winChance(a: { mean: number; variance: number }, b: { mean: number; variance: number }): number {
  const sd = Math.sqrt(a.variance + b.variance);
  if (sd < 1e-9) return a.mean > b.mean ? 1 : a.mean < b.mean ? 0 : 0.5;
  return normalCdf((a.mean - b.mean) / sd);
}

/** Standard normal CDF (Abramowitz–Stegun 7.1.26, error < 1.5e-7). */
export function normalCdf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}
