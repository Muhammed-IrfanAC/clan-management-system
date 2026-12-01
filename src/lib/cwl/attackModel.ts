/**
 * The attack model: the chance that one war attack triples, fitted on the family's own wars.
 *
 * PURE — no I/O. The constants below are produced by `scripts/attack-model/` (fit + time-split
 * evaluation, see its README); refit there rather than hand-editing them.
 *
 *   P(3★) = σ(base + rating)
 *
 *   base    the matchup and the attacker: TH levels hit up or down, the attacker's TH, war type
 *           (CWL is harder than a regular war), whether the base had been hit before, a second
 *           attack, and the Ranked league as a TH-RELATIVE percentile ("top 4% of TH17s") weighted
 *           by how spread out that TH's leagues are (LEAGUE_SPREAD) — the same tier means something
 *           very different at TH15 and at TH18, and "top 1%" is cheap where everyone sits in a few
 *           leagues.
 *   rating  a per-account offset learned from that account's own war results (`rateAccounts`):
 *           an online Bayesian filter, so a new account starts at 0 with wide uncertainty and moves
 *           quickly, an established one moves slowly, and a TH upgrade re-opens the uncertainty.
 *
 * A non-triple scores 2★ or 1★ (0★ is rare) — FAIL_STARS gives its expected value, which only drops
 * for big hit-ups. A PLANNED slot also carries the risk that the attack is never made (RELIABILITY):
 * `slotTripleChance` / `slotExpectedStars` are what the planner and the Strength page use.
 *
 * Why this shape: on held-out weeks (fit on earlier weeks, scored on later ones the fit never saw)
 * the old strength × hit-up table scored a log loss of 0.594, the same table re-fitted 0.436, the
 * base model 0.420 and base + rating 0.415, which also tracked each account's actual stars best.
 * League adds little once a rating exists, but it is what a new account is judged on. Hero levels
 * were tested and added nothing.
 */
import { LEAGUE_TIER_ID_BASE } from './leagues';
import { labelAttacks } from '@/lib/warStats/attackClass';
import { lastEndedWeek, RANKED_WEEK_SECONDS } from '@/lib/warStats/rankedWeek';

/** The highest TH the model knows (its own ClashSpot counts and TH coefficient); higher is read as this. */
export const MAX_TH = 19;

/** Logit coefficients. Reference case: a same-TH, fresh, first attack by a TH17 in a regular war. */
// Fitted on 7,548 attacks, 2026-07-15 – 2026-11-27 (prod dump of 2026-11-27), leagues read on ClashSpot's
// counts of 2026-11-27 (after the TH19 release) and on the kept Ranked weeks (ranked_league_weeks).
export const COEFFICIENTS = {
  intercept: 1.4813,
  upDown: 1.7342,
  up1: -0.8695,
  up2: -1.7398,
  up3: -2.3461,
  up4Plus: -3.4944,
  /**
   * TH relative to TH17; TH ≤11 share one group. TH19 (released 2026-11-16) is fitted as an offset on
   * top of TH18, so with few TH19 wars it stays near TH18: a fresh TH19 mirror is markedly harder (new
   * defences, new heroes and troops not yet levelled). Held out on the last week, its own offset cut the
   * TH19 log loss 0.68 → 0.60; read as a TH18, a TH19 was predicted at 84% against 68% actual.
   */
  th: { 11: 0.3854, 12: 0.1784, 13: 0.2345, 14: 0.6669, 15: 0.2934, 16: 0.4747, 17: 0, 18: -0.5399, 19: -1.5469 } as Record<number, number>,
  /** Extra drop for TH14 and below hitting two or more levels up (mini-clan reaches). */
  lowThUp2Plus: -0.9849,
  cwl: -0.4064,
  cleanup: -0.5295,
  secondAttack: 0.1083,
  league: 0.3554,
  /**
   * The league correction of TH18 and up. Their leagues are squeezed between a high floor (defences
   * carry them up) and the Legend I ceiling, so the spread weight undersells them. Smaller than in the
   * 2026-11-04 fit (0.55): since TH19 took the top of TH18 away, a high TH18 tier is rarer, which the
   * percentile now carries itself. TH19 shares it — its own correction was not identifiable on 138 TH19
   * attacks (it drove TH19's league weight to ≤ 0); re-test with `model.py --th19-league`.
   */
  leagueTh18: 0.1343,
  leagueOnHitUp: 0.0123,
  leagueImputed: -0.0485,
  imputed: 0.0293,
} as const;

/**
 * The account-rating filter. Variances are in logit units². Retuned 2026-11-27 on the app's own 60-day
 * window: a wider prior (0.2 → 0.4) and regular wars counting in full (0.5 → 1) let a rating move further
 * from what the TH + league suggest. Regular-war weight 1 won at every prior, prior 0.4 on both held-out
 * periods (dev 0.4139 → 0.4117, test 0.4363 → 0.4339). Before, a high-league account that keeps missing
 * mirrors was held near its league's verdict: at 45 attacks the rating closed only about half the gap.
 */
export const RATING = {
  priorVariance: 0.4,
  driftPer30Days: 0,
  thUpgradeVariance: 0.3,
  /** How much a regular-war attack counts relative to a CWL attack. */
  regularWarWeight: 1,
  /**
   * An account new to our wars underperforms its TH + league in its first attacks (77% tripled vs 83%
   * predicted over the first five, z = −2.9), so its logit starts this much lower and the discount
   * fades with every attack: −newcomerPenalty · e^(−attacks / newcomerFadeAttacks). Counted inside the
   * rating window, so an account with only a few wars in it is discounted too. Held out, it improved
   * the whole test period (log loss 0.4151 → 0.4108) without touching established accounts. This is
   * the ATTACK part — how an attack that is made goes — and the only part the rating learns against.
   */
  newcomerPenalty: 0.6,
  newcomerFadeAttacks: 4,
} as const;

/**
 * The RELIABILITY part: will a planned attack be made at all? An account with few attacks with us
 * misses more — a newcomer's first war misses 22.6% of its attacks against ~11% — and missed attacks
 * also keep an account's count low, so the count is a fair reliability signal. Tuned on war SLOTS
 * (attacks made + attacks missed, a miss scoring no triple). Retuned on the 2026-11-27 data: stronger
 * and a little faster than before (0.4 over 60), better on both held-out periods (slot log loss dev
 * 0.5089 → 0.4967, test 0.6267 → 0.6080). It enters what a SLOT is expected to yield — the
 * planner and the Strength score — never what the rating learns from, which only ever sees attacks
 * that were made. Combined with the attack part the discount is −1.6 with no record, −1.01 after 6
 * attacks, −0.65 after 20 and −0.26 after 60.
 */
export const RELIABILITY = { penalty: 1.0, fadeAttacks: 45 } as const;

/** Expected stars of a non-triple. */
export const FAIL_STARS = { upToTwo: 1.744, threeOrMore: 1.326 } as const;

/** League strength used when an account's league is not known: a typical family account's. */
export const UNKNOWN_LEAGUE_STRENGTH = 1.52;


/**
 * Players per Ranked tier at each TH (index 0 = tier 1 Skeleton I … index 35 = tier 36 Legend I),
 * from ClashSpot's population chart, 2026-11-27 (after the TH19 release). Only the shape matters: it turns a tier into "top x%".
 */
const PLAYERS_BY_TIER: Record<number, readonly number[]> = {
  7: [79024, 43176, 6285, 988, 133, 18, 10, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  8: [10529, 191627, 111833, 29490, 1923, 444, 203, 81, 24, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  9: [743, 8944, 310185, 234242, 120954, 53034, 12197, 2381, 786, 156, 19, 15, 8, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  10: [61, 81, 6664, 279461, 204220, 190807, 147316, 83074, 18722, 2140, 193, 150, 40, 1, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  11: [17, 18, 158, 6045, 5316, 406108, 278098, 269140, 209501, 107023, 30737, 11122, 1640, 218, 282, 159, 13, 35, 16, 0, 3, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  12: [5, 2, 8, 62, 14, 5106, 5063, 410994, 334531, 261041, 202167, 162065, 76336, 21120, 12398, 3009, 284, 376, 186, 10, 42, 68, 0, 1, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  13: [2, 1, 3, 11, 4, 197, 92, 5021, 4509, 4160, 644734, 420946, 294325, 203265, 183991, 113306, 53022, 45696, 19267, 3845, 3953, 1708, 121, 202, 188, 4, 12, 20, 2, 0, 0, 0, 0, 0, 0, 0],
  14: [0, 0, 2, 3, 0, 10, 0, 49, 20, 5, 5359, 4268, 3371, 558638, 345332, 227691, 178923, 188735, 135690, 79437, 83070, 49902, 12660, 11712, 5385, 453, 638, 409, 106, 6, 0, 0, 0, 0, 0, 0],
  15: [4, 1, 3, 1, 0, 3, 1, 30, 8, 2, 367, 140, 66, 6275, 3196, 2428, 603448, 346265, 223464, 171509, 212753, 162478, 119351, 116279, 94249, 41594, 44420, 35480, 17484, 4340, 1092, 201, 17, 0, 0, 0],
  16: [0, 1, 0, 0, 0, 1, 0, 2, 3, 1, 15, 3, 1, 48, 9, 8, 4066, 2387, 1578, 588651, 313842, 167871, 143033, 155476, 139054, 102614, 124645, 137380, 111140, 52018, 17783, 3256, 387, 9, 0, 0],
  17: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 12, 5, 1, 2178, 1922, 1235, 479178, 256217, 154154, 139957, 171912, 205265, 217569, 172130, 113551, 48642, 12361, 914, 4, 0],
  18: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 4, 0, 0, 17, 10, 3, 3876, 2434, 1669, 532657, 345032, 315991, 320803, 323099, 321894, 252469, 190212, 76229, 4894, 101],
  19: [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 1, 0, 18, 13, 4, 103070, 123828, 127490, 139842, 172301, 242018, 275785, 342116, 356490, 105522, 14772],
};

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Standard deviation, in tiers, of a TH's league distribution. */
function tierSpread(counts: readonly number[]): number {
  const total = counts.reduce((a, b) => a + b, 0);
  const mean = counts.reduce((a, c, i) => a + c * (i + 1), 0) / total;
  return Math.sqrt(counts.reduce((a, c, i) => a + c * (i + 1 - mean) ** 2, 0) / total);
}

/**
 * How spread out each TH's leagues are, relative to TH18. At TH9 nearly everyone sits in a few leagues
 * (SD 1.15 tiers) so a few steps up is already the top 1%; at TH15–18 players spread over ~10 leagues
 * and reaching the top takes many hard steps. The percentile is weighted by this (TH9 ×0.45, TH12
 * ×0.71, TH16 ×1.35, TH18 ×1, TH19 ×1.06; ClashSpot 2026-11-27), which on held-out weeks beat the plain percentile, a standard score and
 * "steps above the median".
 */
export const LEAGUE_SPREAD: Readonly<Record<number, number>> = (() => {
  const ref = tierSpread(PLAYERS_BY_TIER[18]);
  return Object.fromEntries(Object.entries(PLAYERS_BY_TIER).map(([th, c]) => [Number(th), tierSpread(c) / ref]));
})();

/** Share of players at this TH sitting in this tier or above (0–1), or null when unknown/unranked. */
export function leagueTopShare(th: number, tier: number | null | undefined): number | null {
  if (tier == null || tier < 1) return null;
  const counts = PLAYERS_BY_TIER[clamp(Math.round(th), 7, MAX_TH)];
  const from = clamp(Math.round(tier), 1, 36) - 1;
  let above = 0;
  let total = 0;
  counts.forEach((c, i) => {
    total += c;
    if (i >= from) above += c;
  });
  return total ? above / total : null;
}

/**
 * The league feature: the TH-relative percentile (−log10 of the top share: 1 = top 10%, 2 = top 1%,
 * capped at 3.5), weighted by how spread out the TH's leagues are (LEAGUE_SPREAD).
 */
export function leagueStrength(th: number, tier: number | null | undefined): number {
  const share = leagueTopShare(th, tier);
  if (share == null) return UNKNOWN_LEAGUE_STRENGTH;
  return Math.min(3.5, -Math.log10(Math.max(share, 1e-6))) * LEAGUE_SPREAD[clamp(Math.round(th), 7, MAX_TH)];
}

export interface AttackContext {
  attackerTh: number;
  defenderTh: number;
  /** Ranked tier ordinal (1–36) the attacker was in; null when unknown. */
  leagueTier: number | null;
  cwl: boolean;
  /** The base had been hit before but was still short of three stars. */
  cleanup?: boolean;
  /** The account's second (or later) attack in this war. */
  secondAttack?: boolean;
  /** The league is a stand-in (today's tier for an old attack), not the week's own. */
  leagueImputed?: boolean;
  /**
   * The TH the league tier was observed at, when that is not the attack's own: a stand-in tier is
   * read as a percentile there and carried back to the older attack (see `ratedHistory`).
   */
  leagueTh?: number;
  /** A precomputed league feature (a carried standing, `carriedStanding`) in place of the tier's own. */
  leagueStrength?: number;
}

/** The matchup + attacker part of the logit, before the account's own rating. */
export function baseLogit(ctx: AttackContext): number {
  const c = COEFFICIENTS;
  const up = ctx.defenderTh - ctx.attackerTh;
  const lp = ctx.leagueStrength ?? leagueStrength(ctx.leagueTh ?? ctx.attackerTh, ctx.leagueTier);
  const imputed = ctx.leagueImputed ? 1 : 0;
  let z = c.intercept;
  if (up < 0) z += c.upDown;
  else if (up === 1) z += c.up1;
  else if (up === 2) z += c.up2;
  else if (up === 3) z += c.up3;
  else if (up >= 4) z += c.up4Plus;
  z += c.th[clamp(ctx.attackerTh, 11, MAX_TH)] ?? 0;
  if (ctx.attackerTh <= 14 && up >= 2) z += c.lowThUp2Plus;
  if (ctx.cwl) z += c.cwl;
  if (ctx.cleanup) z += c.cleanup;
  if (ctx.secondAttack) z += c.secondAttack;
  const th18 = (ctx.leagueTh ?? ctx.attackerTh) >= 18 ? 1 : 0;
  z += c.league * lp + c.leagueTh18 * lp * th18 + c.leagueOnHitUp * lp * (up > 0 ? 1 : 0) + c.leagueImputed * lp * imputed + c.imputed * imputed;
  return z;
}

export interface AccountRating {
  /** Logit offset on top of the base: +0.5 lifts an 86% mirror to ~91%, −0.5 drops it to ~79%. */
  mean: number;
  variance: number;
  /** Attacks the rating has seen. */
  attacks: number;
  lastAt: number | null;
  lastTh: number | null;
}

/** A rating that has seen nothing: the population average, at full prior uncertainty. */
export const UNRATED: AccountRating = Object.freeze({ mean: 0, variance: RATING.priorVariance, attacks: 0, lastAt: null, lastTh: null });

/** The newcomer discount on the logit after this many attacks (see RATING.newcomerPenalty). */
export function newcomerOffset(attacks: number): number {
  return -RATING.newcomerPenalty * Math.exp(-attacks / RATING.newcomerFadeAttacks);
}

/** Chance of a triple, integrating over the rating's uncertainty (probit approximation). */
export function tripleChanceFromLogit(base: number, rating: AccountRating = UNRATED): number {
  return sigmoid((base + rating.mean + newcomerOffset(rating.attacks)) / Math.sqrt(1 + (Math.PI * rating.variance) / 8));
}

export function tripleChance(ctx: AttackContext, rating: AccountRating = UNRATED): number {
  return tripleChanceFromLogit(baseLogit(ctx), rating);
}

export function expectedStars(ctx: AttackContext, rating: AccountRating = UNRATED): number {
  return starsFromTriple(tripleChance(ctx, rating), ctx);
}

const starsFromTriple = (p: number, ctx: AttackContext) =>
  3 * p + (1 - p) * (ctx.defenderTh - ctx.attackerTh >= 3 ? FAIL_STARS.threeOrMore : FAIL_STARS.upToTwo);

/** The reliability discount on the logit after this many attacks (see RELIABILITY). */
export function reliabilityOffset(attacks: number): number {
  return -RELIABILITY.penalty * Math.exp(-attacks / RELIABILITY.fadeAttacks);
}

/**
 * The chance a PLANNED slot yields a triple: the attack's chance, and the chance it is made at all.
 * What the planner fields accounts on and the Strength page shows. (`tripleChance` is the attack
 * alone, which is what the rating learns against.)
 */
export function slotTripleChance(ctx: AttackContext, rating: AccountRating = UNRATED): number {
  return tripleChanceFromLogit(baseLogit(ctx) + reliabilityOffset(rating.attacks), rating);
}

/** Expected stars of a planned slot (a miss is folded into the non-triple share). */
export function slotExpectedStars(ctx: AttackContext, rating: AccountRating = UNRATED): number {
  return starsFromTriple(slotTripleChance(ctx, rating), ctx);
}

/** The chance a same-TH CWL slot yields a triple — the headline number for an attacker. */
export function mirrorChance(thLevel: number, leagueTier: number | null, rating: AccountRating = UNRATED, league?: number): number {
  return slotTripleChance({ attackerTh: thLevel, defenderTh: thLevel, leagueTier, cwl: true, leagueStrength: league }, rating);
}

/** One finished Ranked week of an account: its tier, and the TH it held that week. */
export interface WeekStanding {
  /** The week's start (ms), a Monday 05:00 UTC. */
  weekStart: number;
  th: number;
  tier: number;
}

/** How many finished weeks a standing is carried for. */
export const CARRY_WEEKS = 8;
const WEEK_MS = RANKED_WEEK_SECONDS * 1000;

/**
 * The league feature, carried. A tier carries over a TH upgrade but is far rarer at the old TH — Legend
 * III is the top 0.08% of TH17s and the top 11.5% of TH18s — and a league moves week to week. So the
 * feature is the BEST standing among the CARRY_WEEKS finished weeks before `at`, each read at the TH
 * held that week and compared by its league part (`leagueWeight` × `leagueStrength`), or the own tier's
 * if better; returned as a value at `readTh`, with the week it came from (null = the own tier won).
 * Held out it improved dev 0.3462 → 0.3431, test neutral.
 */
export function carriedStanding(
  readTh: number,
  tier: number | null,
  weeks: readonly WeekStanding[] | undefined,
  at: number,
): { strength: number; from: WeekStanding | null } {
  const own = leagueStrength(readTh, tier);
  let best = leagueWeight(readTh) * own;
  let from: WeekStanding | null = null;
  const thisWeek = lastEndedWeek(new Date(at)).end.getTime();
  for (const w of weeks ?? []) {
    if (w.tier <= 0 || !w.th || w.weekStart >= thisWeek || w.weekStart < thisWeek - CARRY_WEEKS * WEEK_MS) continue;
    const part = leagueWeight(w.th) * leagueStrength(w.th, w.tier);
    if (part > best) {
      best = part;
      from = w;
    }
  }
  return { strength: from ? best / leagueWeight(readTh) : own, from };
}

/** What one unit of league strength is worth on a mirror at this TH (TH18 and up carry their own correction). */
export function leagueWeight(thLevel: number): number {
  return COEFFICIENTS.league + (thLevel >= 18 ? COEFFICIENTS.leagueTh18 : 0);
}

/** Display label for an attacker, cut on the live family ranking (familyStrength.ts). */
export type SkillTier = 'goat' | 'strong' | 'medium' | 'weak';

/**
 * How good an attacker is FOR THEIR TOWN HALL: the league's share of the logit plus the account's
 * rating and both discounts for few wars with us — everything in the model except the TH and the matchup. Comparable across THs, which the
 * mirror chance is not (a TH18 mirror is harder than a TH16 one for everybody).
 */
export function attackerSkill(thLevel: number, leagueTier: number | null, rating: AccountRating = UNRATED, league?: number): number {
  return leagueWeight(thLevel) * (league ?? leagueStrength(thLevel, leagueTier)) + rating.mean + newcomerOffset(rating.attacks) + reliabilityOffset(rating.attacks);
}


/**
 * One attack through the rating filter: returns what was predicted BEFORE the result was known, and
 * the rating after it. Time passing widens the variance (drift), as does a TH change — never past
 * the prior. The update is the Laplace step of a logistic model, weighted by war type.
 */
export function stepRating(
  rating: AccountRating,
  base: number,
  attack: { tripled: boolean; at: number; attackerTh: number; cwl: boolean },
): { predicted: number; rating: AccountRating } {
  let v = rating.variance;
  if (rating.lastAt != null) {
    v = Math.min(RATING.priorVariance, v + (RATING.driftPer30Days * (attack.at - rating.lastAt)) / (30 * 86_400_000));
    if (rating.lastTh != null && attack.attackerTh !== rating.lastTh) v = Math.min(RATING.priorVariance, v + RATING.thUpgradeVariance);
  }
  const predicted = tripleChanceFromLogit(base, { ...rating, variance: v });
  const p0 = sigmoid(base + rating.mean + newcomerOffset(rating.attacks));
  const w = attack.cwl ? 1 : RATING.regularWarWeight;
  const vNew = 1 / (1 / v + w * p0 * (1 - p0));
  return {
    predicted,
    rating: {
      mean: rating.mean + vNew * w * ((attack.tripled ? 1 : 0) - p0),
      variance: vNew,
      attacks: rating.attacks + 1,
      lastAt: attack.at,
      lastTh: attack.attackerTh,
    },
  };
}

export interface RatedAttack extends AttackContext {
  attackerTag: string;
  /** When the attack was first seen (ms). */
  at: number;
  tripled: boolean;
}

/** Rate every account from its war history (any order — processed oldest first). */
export function rateAccounts(attacks: readonly RatedAttack[]): Map<string, AccountRating> {
  const ratings = new Map<string, AccountRating>();
  const ordered = attacks.map((a, i) => ({ a, i })).sort((x, y) => x.a.at - y.a.at || x.i - y.i);
  for (const { a } of ordered) {
    const step = stepRating(ratings.get(a.attackerTag) ?? UNRATED, baseLogit(a), a);
    ratings.set(a.attackerTag, step.rating);
  }
  return ratings;
}

/** An attack row as stored in `war_attacks` / `cwl_war_attacks`. */
export interface StoredAttack {
  round_id: string;
  attack_order: number;
  attacker_tag: string;
  attacker_th: number | null;
  defender_tag: string;
  defender_th: number | null;
  stars: number;
  first_seen_at: string;
  /** Raw API tier id at the first sighting (migration 048); null for older rows. */
  attacker_league_tier_id?: number | null;
}

/**
 * Stored attack rows → the history the rating learns from, with the same rules the model was fitted
 * under: hits on an already-tripled base are dropped (nothing was left to win — they are loot hits),
 * a base that had been hit before is a cleanup, an account's later attacks in the same war are
 * marked, wars in `excludedWars` (battle modifiers such as hard mode) are skipped, and so are
 * unranked attackers.
 *
 * An attack with no stored league (older than migration 048) takes its week's tier from `weeks`
 * (ranked_league_weeks, migration 050) when that week is kept; otherwise the account's tier today,
 * flagged as imputed — read as a percentile at TODAY's TH and carried back. Either way the league
 * feature is then the carried standing (`carriedStanding`) of the weeks before the attack. An account that
 * has upgraded since would otherwise have today's tier read at its old, lower TH, where the same tier
 * is a far higher percentile (Electro 33 is the top 0.03% of TH16s): the model would expect near
 * certain triples and mark every old miss as underperformance.
 */
export function ratedHistory(params: {
  regular: readonly StoredAttack[];
  cwl: readonly StoredAttack[];
  /** Each account's Ranked tier ordinal and TH now — the stand-in for attacks stored without a tier. */
  current: ReadonlyMap<string, { tier: number | null; th: number | null }>;
  /** Each account's finished Ranked weeks (ranked_league_weeks). */
  weeks?: ReadonlyMap<string, readonly WeekStanding[]>;
  excludedWars?: ReadonlySet<string>;
}): RatedAttack[] {
  const out: RatedAttack[] = [];
  const ordinal = (id: number | null | undefined) => (id ? id - LEAGUE_TIER_ID_BASE : null);
  for (const [rows, cwl] of [[params.regular, false], [params.cwl, true]] as const) {
    const byWar = new Map<string, StoredAttack[]>();
    for (const r of rows) {
      if (params.excludedWars?.has(r.round_id)) continue;
      const list = byWar.get(r.round_id) ?? [];
      list.push(r);
      byWar.set(r.round_id, list);
    }
    for (const war of byWar.values()) {
      const seen = new Map<string, number>();
      const labelled = labelAttacks(war.map((r) => ({ ...r, order: r.attack_order, defenderTag: r.defender_tag })));
      for (const a of labelled) {
        const nth = seen.get(a.attacker_tag) ?? 0;
        seen.set(a.attacker_tag, nth + 1);
        if (a.kind === 'dead' || a.attacker_th == null || a.defender_th == null) continue;
        const at = Date.parse(a.first_seen_at);
        const weeks = params.weeks?.get(a.attacker_tag);
        const stored = ordinal(a.attacker_league_tier_id);
        const ofWeek = stored == null ? weeks?.find((w) => w.weekStart === lastEndedWeek(new Date(at)).end.getTime()) : undefined;
        const now = params.current.get(a.attacker_tag);
        const tier = stored ?? ofWeek?.tier ?? now?.tier ?? null;
        if (tier != null && tier <= 0) continue; // unranked
        const imputed = stored == null && !ofWeek;
        const leagueTh = imputed && now?.th ? now.th : a.attacker_th;
        out.push({
          attackerTag: a.attacker_tag,
          at,
          tripled: a.stars === 3,
          attackerTh: a.attacker_th,
          defenderTh: a.defender_th,
          leagueTier: tier,
          leagueImputed: imputed,
          leagueStrength: carriedStanding(leagueTh, tier, weeks, at).strength,
          ...(leagueTh !== a.attacker_th ? { leagueTh } : {}),
          cwl,
          cleanup: a.kind === 'cleanup',
          secondAttack: nth >= 1,
        });
      }
    }
  }
  return out;
}
