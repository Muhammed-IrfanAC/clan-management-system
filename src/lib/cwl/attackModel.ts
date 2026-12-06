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
 *           leagues. And the BASE's strength: a TH's bases are not alike (the map is ordered by war
 *           weight), so where the base sits among the bases of its TH (`baseRank`) and how far above
 *           the attacker's own map position it is (`mapGap`) both count — `warPositions`.
 *   rating  a per-account offset learned from that account's own war results and, at a lower weight,
 *           its Ranked League results measured against its league (RANKED; `rateAccounts`):
 *           an online Bayesian filter, so a new account starts at 0 with wide uncertainty and moves
 *           quickly, an established one moves slowly, and a TH upgrade re-opens the uncertainty.
 *
 * A non-triple scores 2★ or 1★ (0★ is rare) — FAIL_STARS gives its expected value, which only drops
 * for big hit-ups. Whether a planned attack is made at all is NOT modelled: real misses are about 2% of
 * CWL slots and too few to learn from (the discount that once stood here was tuned on unused attacks in
 * wars already won 100%, and scored worse than nothing on real misses — model.py's reliability check).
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

/**
 * Which fit the constants below come from. Stored with every daily rating snapshot (migration 055):
 * the sync recomputes the days of the Strength history that an older model computed, so the history
 * is drawn on one model. Change it with every refit.
 */
export const RATING_MODEL = '2026-12-06-played-as';

/** The highest TH the model knows (its own ClashSpot counts and TH coefficient); higher is read as this. */
export const MAX_TH = 19;

/** Logit coefficients. Reference case: a same-TH, fresh, first attack by a TH17 in a regular war, on a mid base of its TH. */
// Fitted on 8,105 attacks, 2026-07-15 – 2026-12-06, from a local database synced alongside prod (identical
// wars up to the 2026-11-27 prod snapshot, at least as many Ranked attacks), leagues read on ClashSpot's
// counts of 2026-12-03 and on the kept Ranked weeks (ranked_league_weeks).
export const COEFFICIENTS = {
  intercept: 1.3573,
  upDown: 1.8626,
  up1: -1.0795,
  up2: -2.0374,
  up3: -2.9923,
  up4Plus: -3.9971,
  /**
   * TH relative to TH17; TH ≤11 share one group. TH19 (released 2026-11-16) is fitted as an offset on
   * top of TH18, so with few TH19 wars it stays near TH18: a fresh TH19 mirror is markedly harder (new
   * defences, new heroes and troops not yet levelled). Held out on the last week, its own offset cut the
   * TH19 log loss 0.68 → 0.60; read as a TH18, a TH19 was predicted at 84% against 68% actual. Still
   * fitted on 138 TH19 attacks from the release's first 11 days: refit once a CWL has been played on it.
   */
  th: { 11: 0.4659, 12: 0.3944, 13: 0.6332, 14: 0.9492, 15: 0.6013, 16: 0.5555, 17: 0, 18: -0.6443, 19: -1.4202 } as Record<number, number>,
  /** Extra drop for TH14 and below hitting two or more levels up (mini-clan reaches). */
  lowThUp2Plus: -1.1573,
  cwl: -0.2153,
  cleanup: -0.4609,
  secondAttack: 0.0417,
  league: 0.4392,
  /**
   * The league correction of TH18 and up. Their leagues are squeezed between a high floor (defences
   * carry them up) and the Legend I ceiling, so the spread weight undersells them. Smaller than in the
   * 2026-11-04 fit (0.55): since TH19 took the top of TH18 away, a high TH18 tier is rarer, which the
   * percentile now carries itself. TH19 shares it — its own correction was not identifiable on 138 TH19
   * attacks (it drove TH19's league weight to ≤ 0); re-test with `model.py --th19-league`.
   */
  leagueTh18: 0.1608,
  leagueOnHitUp: -0.1161,
  leagueImputed: -0.1106,
  imputed: 0.0972,
  /**
   * Base strength. `baseRank`: per unit of the base's place among the opponent's bases of its TH (+0.5 the
   * strongest, −0.5 the weakest), so the top base of a TH block is about 1.0 logit harder than its
   * bottom one — about one TH level of hit-up. Bases are grouped by the TH they PLAY AS (`playedAsThs`).
   * Before that grouping, rushed bases sat at the bottom of their own TH block and made `mapGap` look
   * large (−0.45); with it, `mapGap` is small (−0.09). Fresh same-TH hits tripled 91% on the weakest quarter
   * of a block and 82% on the strongest. `mapGap`: per unit of map the base sits ABOVE the attacker's own
   * place (0 in a mirror hit). Without them, whoever takes the enemy's best bases is rated as if they had
   * hit average ones. Held out over five two-week periods: log loss 0.3941 → 0.3882, better in 4 of 5.
   */
  baseRank: -1.0266,
  mapGap: -0.0909,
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
   * A player new to our wars underperforms their TH + league in their first attacks (77% tripled vs
   * 83% predicted over the first five, z = −2.9), so the logit starts this much lower and the discount
   * fades with every attack: −newcomerPenalty · e^(−attacks / newcomerFadeAttacks). Counted inside the
   * rating window, on the PLAYER's attacks across all linked accounts (`AccountRating.playerAttacks`):
   * a known player's new or seldom-used alt is not a newcomer. Counted per account, such alts (under 8
   * attacks, 15+ on the player's other accounts) tripled 83% against 73% predicted (n 65, 2026-11-27
   * data). Held out over five two-week periods: no discount 0.3895, per account 0.3883, per player 0.3880.
   */
  newcomerPenalty: 0.6,
  newcomerFadeAttacks: 4,
} as const;

/** Expected stars of a non-triple. */
export const FAIL_STARS = { upToTwo: 1.743, threeOrMore: 1.334 } as const;

/** League strength used when an account's league is not known: a typical family account's. */
export const UNKNOWN_LEAGUE_STRENGTH = 1.643;

/**
 * Ranked League attacks as rating evidence (`ranked_attacks`, migration 049). An account's Ranked
 * results, measured against its league, predict its later WAR attacks beyond the war rating: on the
 * 2026-12-06 data, held out from 16 Nov, log loss 0.3883 → 0.3798 on war attacks and 0.3961 → 0.3867 on
 * CWL ones, with better calibration too. So they enter the rating filter like a war attack, at
 * `weight` (tuned on the dev period; 0.35–0.5 were equally good), and are never predicted for anything.
 *
 * A Ranked attack's expectation is the war model's base (`baseLogit`, as a fresh regular-war hit with no
 * map) plus Ranked's own terms (`rankedLogit`), fitted with that base as an offset:
 * - `levels`: one per league band, [from tier, to tier, logit]. In Ranked the opponent comes from the
 *   attacker's own league, and from Legend III up the game also weakens the attacker's heroes and troops,
 *   more in each Legend league; a level per band puts all of that on the league, so nobody is marked down
 *   for playing in a hard one. Legend I had no attacks to fit and takes Legend II's level.
 * - `hitDown` / `up1` / `up2Plus`: Ranked's own hit-up adjustment on top of the war model's steps (in war
 *   players choose their hit-ups, in Ranked the base is handed to them).
 * A bad Ranked run moves a rating like any other evidence, whatever its reason: leadership's call
 * (2026-12-06) is that players should aim to do well in Ranked too.
 */
export const RANKED = {
  weight: 0.35,
  levels: [[1, 28, -1.0041], [29, 29, -0.9544], [30, 30, -0.1693], [31, 31, -0.7495], [32, 32, -0.6053], [33, 33, -0.4191], [34, 34, -1.7896], [35, 35, -2.8526], [36, 36, -2.8526]] as readonly (readonly [number, number, number])[],
  hitDown: -0.4821,
  up1: 0.1779,
  up2Plus: 0.4293,
} as const;


/**
 * Players per Ranked tier at each TH (index 0 = tier 1 Skeleton I … index 35 = tier 36 Legend I),
 * from ClashSpot's population chart, 2026-12-03 (after the TH19 release; TH19 was still growing about 20%
 * a week, so refresh it with each refit). Only the shape matters: it turns a tier into "top x%".
 */
const PLAYERS_BY_TIER: Record<number, readonly number[]> = {
  7: [81542, 46410, 8219, 1091, 134, 17, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  8: [10380, 187324, 119466, 39363, 2236, 435, 221, 81, 19, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  9: [498, 6062, 290164, 226577, 138154, 58207, 13990, 2423, 683, 162, 20, 14, 7, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  10: [40, 38, 3968, 256603, 197499, 194197, 160147, 88658, 19619, 1994, 192, 148, 36, 1, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  11: [12, 8, 93, 3867, 3153, 391216, 273590, 285778, 214518, 109217, 34687, 12699, 1510, 222, 263, 153, 17, 32, 16, 1, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  12: [2, 1, 3, 19, 5, 2903, 3084, 403805, 322960, 264356, 212600, 174263, 75462, 19726, 12844, 2653, 275, 358, 174, 9, 45, 64, 0, 1, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  13: [0, 0, 0, 4, 4, 83, 37, 3255, 3042, 3215, 636981, 411972, 298663, 208038, 191874, 113154, 51833, 47569, 18774, 3570, 3930, 1369, 119, 206, 176, 4, 12, 20, 2, 0, 0, 0, 0, 0, 0, 0],
  14: [1, 0, 0, 0, 0, 8, 0, 31, 16, 9, 3468, 3187, 3100, 549694, 339843, 228482, 184772, 197110, 134624, 81267, 84095, 45214, 12677, 11917, 4672, 420, 629, 349, 95, 6, 0, 0, 0, 0, 0, 0],
  15: [1, 0, 0, 1, 0, 3, 0, 11, 4, 1, 195, 68, 59, 4123, 2493, 2299, 600223, 338254, 226989, 183574, 219723, 154270, 119067, 125178, 92140, 40178, 47787, 34290, 16921, 3923, 983, 187, 15, 0, 0, 0],
  16: [0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 6, 3, 1, 31, 6, 4, 2795, 1935, 1570, 601063, 302300, 163567, 149305, 163567, 134713, 103124, 132842, 133886, 107924, 49363, 16380, 3110, 382, 7, 0, 0],
  17: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 10, 2, 2, 1899, 1686, 1314, 480579, 242328, 149742, 143637, 180740, 202780, 213515, 166257, 106012, 47320, 12170, 796, 4, 0],
  18: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 6, 4, 2830, 1885, 1475, 521859, 310236, 280368, 281265, 272080, 253684, 197779, 149002, 50603, 2258, 47],
  19: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 2, 1, 0, 5, 4, 4, 147720, 158956, 174199, 191231, 232960, 301220, 320604, 390499, 392615, 111499, 14795],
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
 * and reaching the top takes many hard steps. The percentile is weighted by this (TH9 ×0.46, TH12
 * ×0.72, TH16 ×1.36, TH18 ×1, TH19 ×1.09; ClashSpot 2026-12-03), which on held-out weeks beat the plain percentile, a standard score and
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
  /**
   * Where the base sits among the opponent's bases of its own TH: +0.5 the strongest, −0.5 the weakest
   * (`baseRanks` / `warPositions`). Absent = a mid base.
   */
  baseRank?: number;
  /**
   * How far above the attacker's own map position the base sits, as a share of the map: the attacker's
   * place (slot / lineup size) minus the base's. 0 in a mirror hit, which is also what absent means.
   */
  mapGap?: number;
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
  z += c.baseRank * (ctx.baseRank ?? 0) + c.mapGap * (ctx.mapGap ?? 0);
  return z;
}

/** What a Ranked attack is expected to score, as a logit before the rating (see RANKED). */
export function rankedLogit(ctx: Pick<AttackContext, 'attackerTh' | 'defenderTh' | 'leagueTier' | 'leagueStrength'>): number {
  const up = ctx.defenderTh - ctx.attackerTh;
  const tier = ctx.leagueTier ?? 0;
  const band = RANKED.levels.find(([lo, hi]) => tier >= lo && tier <= hi) ?? RANKED.levels[tier < RANKED.levels[0][0] ? 0 : RANKED.levels.length - 1];
  const hit = up < 0 ? RANKED.hitDown : up === 1 ? RANKED.up1 : up >= 2 ? RANKED.up2Plus : 0;
  return baseLogit({ attackerTh: ctx.attackerTh, defenderTh: ctx.defenderTh, leagueTier: ctx.leagueTier, leagueStrength: ctx.leagueStrength, cwl: false }) + band[2] + hit;
}

export interface AccountRating {
  /** Logit offset on top of the base: +0.5 lifts an 86% mirror to ~91%, −0.5 drops it to ~79%. */
  mean: number;
  variance: number;
  /** Attacks the rating has seen. */
  attacks: number;
  /**
   * Attacks by the PLAYER behind the account, on all their linked accounts together (`rateAccounts`
   * with `personOf`), which is what the newcomer discount counts: a known player's new alt is not a
   * newcomer. Absent = the account's own `attacks`.
   */
  playerAttacks?: number;
  lastAt: number | null;
  lastTh: number | null;
}

/** A rating that has seen nothing: the population average, at full prior uncertainty. */
export const UNRATED: AccountRating = Object.freeze({ mean: 0, variance: RATING.priorVariance, attacks: 0, lastAt: null, lastTh: null });

/** The newcomer discount on the logit after this many attacks by the player (see RATING.newcomerPenalty). */
export function newcomerOffset(attacks: number): number {
  return -RATING.newcomerPenalty * Math.exp(-attacks / RATING.newcomerFadeAttacks);
}

/** The discount for the player behind this rating: counted on all their accounts when known. */
function newcomerDiscount(rating: AccountRating): number {
  return newcomerOffset(rating.playerAttacks ?? rating.attacks);
}

/** Chance of a triple, integrating over the rating's uncertainty (probit approximation). */
export function tripleChanceFromLogit(base: number, rating: AccountRating = UNRATED): number {
  return sigmoid((base + rating.mean + newcomerDiscount(rating)) / Math.sqrt(1 + (Math.PI * rating.variance) / 8));
}

export function tripleChance(ctx: AttackContext, rating: AccountRating = UNRATED): number {
  return tripleChanceFromLogit(baseLogit(ctx), rating);
}

export function expectedStars(ctx: AttackContext, rating: AccountRating = UNRATED): number {
  return starsFromTriple(tripleChance(ctx, rating), ctx);
}

const starsFromTriple = (p: number, ctx: AttackContext) =>
  3 * p + (1 - p) * (ctx.defenderTh - ctx.attackerTh >= 3 ? FAIL_STARS.threeOrMore : FAIL_STARS.upToTwo);

/** The chance of tripling a mid same-TH base in CWL — the headline number for an attacker. */
export function mirrorChance(thLevel: number, leagueTier: number | null, rating: AccountRating = UNRATED, league?: number): number {
  return tripleChance({ attackerTh: thLevel, defenderTh: thLevel, leagueTier, cwl: true, leagueStrength: league }, rating);
}

/**
 * `baseRank` of every base of a lineup, given its THs in map order (index 0 = #1): the base's place
 * among the lineup's bases of the same TH, +0.5 for the top one down to −0.5 for the bottom one (a TH's
 * only base reads 0). The game orders the map by war weight, so this is how developed a base is FOR
 * ITS TOWN HALL.
 */
export function baseRanks(ths: readonly number[]): number[] {
  const total = new Map<number, number>();
  for (const th of ths) total.set(th, (total.get(th) ?? 0) + 1);
  const seen = new Map<number, number>();
  return ths.map((th) => {
    const i = seen.get(th) ?? 0;
    seen.set(th, i + 1);
    return 0.5 - (i + 0.5) / total.get(th)!;
  });
}

/**
 * The TH each base of a lineup plays as, given its THs in map order (index 0 = #1): its own, or the
 * lowest TH above it on the map when that is lower. The game orders the map by war weight, so a TH19
 * placed below a TH18 weighs less than that TH18: a rushed base, as easy as a TH18 there. Read as a
 * plain TH19 (only its place among the TH19s counted) the model expected 76% triples on such bases,
 * held out, where players tripled 87%; read as the lower TH it expects 84%, and the windowed rating
 * scored better in 4 of 5 two-week periods (2026-12-06 local data, 0.3844 → 0.3761).
 */
export function playedAsThs(ths: readonly number[]): number[] {
  let lowest = Infinity;
  return ths.map((th) => (lowest = Math.min(lowest, th)));
}

/**
 * Each base of a lineup as the model reads it, given its THs in map order: the TH it plays as
 * (`playedAsThs`) and its `baseRank` among the bases playing as that TH. The real TH stays the
 * caller's to show; only the model reads these.
 */
export function mapBases(ths: readonly number[]): { th: number; baseRank: number }[] {
  const as = playedAsThs(ths);
  const ranks = baseRanks(as);
  return as.map((th, i) => ({ th, baseRank: ranks[i] }));
}

/** Where the bases and the attackers of one war sat on the map (`warPositions`). */
export interface WarPositions {
  /** Per opponent base: the TH it plays as (`playedAsThs`), its `baseRank`, and its place on the map as a share (slot / lineup size). */
  defenders: ReadonlyMap<string, { th: number; baseRank: number; share: number }>;
  /** Per account of ours: its place on the map as a share. */
  attackers: ReadonlyMap<string, number>;
}

/**
 * One war's map as the model reads it: the opponent lineup (`opponent_lineup`: tag, TH, map position)
 * and our members' map positions. Slots are RANKS of the stored positions, which have gaps in CWL.
 */
export function warPositions(
  opponents: readonly { tag: string; th: number; pos: number }[],
  members: readonly { tag: string; pos: number | null }[],
): WarPositions {
  const bases = [...opponents].sort((a, b) => a.pos - b.pos);
  const read = mapBases(bases.map((b) => b.th));
  const ours = members.filter((m): m is { tag: string; pos: number } => m.pos != null).sort((a, b) => a.pos - b.pos);
  return {
    defenders: new Map(bases.map((b, i) => [b.tag, { ...read[i], share: (i + 1) / bases.length }] as const)),
    attackers: new Map(ours.map((m, i) => [m.tag, (i + 1) / ours.length] as const)),
  };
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
 * rating and the newcomer discount — everything in the model except the TH and the matchup. Comparable
 * across THs, which the mirror chance is not (a TH18 mirror is harder than a TH16 one for everybody).
 */
export function attackerSkill(thLevel: number, leagueTier: number | null, rating: AccountRating = UNRATED, league?: number): number {
  return leagueWeight(thLevel) * (league ?? leagueStrength(thLevel, leagueTier)) + rating.mean + newcomerDiscount(rating);
}


/**
 * One attack through the rating filter: returns what was predicted BEFORE the result was known, and
 * the rating after it. Time passing widens the variance (drift), as does a TH change — never past
 * the prior. The update is the Laplace step of a logistic model, weighted by war type.
 */
export function stepRating(
  rating: AccountRating,
  base: number,
  attack: { tripled: boolean; at: number; attackerTh: number; cwl: boolean; ranked?: boolean },
): { predicted: number; rating: AccountRating } {
  let v = rating.variance;
  if (rating.lastAt != null) {
    v = Math.min(RATING.priorVariance, v + (RATING.driftPer30Days * (attack.at - rating.lastAt)) / (30 * 86_400_000));
    if (rating.lastTh != null && attack.attackerTh !== rating.lastTh) v = Math.min(RATING.priorVariance, v + RATING.thUpgradeVariance);
  }
  const predicted = tripleChanceFromLogit(base, { ...rating, variance: v });
  const p0 = sigmoid(base + rating.mean + newcomerDiscount(rating));
  const w = attack.ranked ? RANKED.weight : attack.cwl ? 1 : RATING.regularWarWeight;
  const vNew = 1 / (1 / v + w * p0 * (1 - p0));
  return {
    predicted,
    rating: {
      mean: rating.mean + vNew * w * ((attack.tripled ? 1 : 0) - p0),
      variance: vNew,
      attacks: rating.attacks + 1,
      ...(rating.playerAttacks != null ? { playerAttacks: rating.playerAttacks + 1 } : {}),
      lastAt: attack.at,
      lastTh: attack.attackerTh,
    },
  };
}

export interface RatedAttack extends AttackContext {
  attackerTag: string;
  /** When the attack was first seen (ms); a Ranked attack's own time. */
  at: number;
  tripled: boolean;
  /** A Ranked League attack (`rankedHistory`): rated on `rankedLogit`, at RANKED.weight. */
  ranked?: boolean;
}

/** The base logit the rating filter measures an attack against: a war attack's, or a Ranked one's. */
export function ratedBase(a: RatedAttack): number {
  return a.ranked ? rankedLogit(a) : baseLogit(a);
}

/**
 * Rate every account from its war history and its Ranked attacks (any order — processed oldest first).
 *
 * `personOf` (account tag → person id) links a player's accounts. Each account keeps its OWN rating:
 * a shared one predicted no better on held-out wars, and the same player's accounts do differ. Only
 * the newcomer discount is shared — it counts the player's attacks on every linked account, at the
 * time of each attack and in the rating returned (`playerAttacks`). An account in `personOf` with no
 * attacks of its own, whose player has some, comes back unrated but known.
 */
export function rateAccounts(attacks: readonly RatedAttack[], personOf?: ReadonlyMap<string, string>): Map<string, AccountRating> {
  const ratings = new Map<string, AccountRating>();
  const byPlayer = new Map<string, number>();
  const player = (tag: string) => personOf?.get(tag) ?? tag;
  const ordered = attacks.map((a, i) => ({ a, i })).sort((x, y) => x.a.at - y.a.at || x.i - y.i);
  for (const { a } of ordered) {
    const seen = byPlayer.get(player(a.attackerTag)) ?? 0;
    const step = stepRating({ ...(ratings.get(a.attackerTag) ?? UNRATED), playerAttacks: seen }, ratedBase(a), a);
    ratings.set(a.attackerTag, step.rating);
    byPlayer.set(player(a.attackerTag), seen + 1);
  }
  if (!personOf) return ratings;
  // A rating ends on everything its player has shown by now, later attacks on other accounts included.
  for (const [tag, r] of ratings) ratings.set(tag, { ...r, playerAttacks: byPlayer.get(player(tag)) ?? r.attacks });
  for (const [tag, person] of personOf) {
    const known = byPlayer.get(person);
    if (known && !ratings.has(tag)) ratings.set(tag, { ...UNRATED, playerAttacks: known });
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
 * unranked attackers. Each attack carries the strength of the base it hit (`positions`, per war): a war
 * without a stored map, or a tag missing from it, reads as a mid base in a mirror hit.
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
  /** Each war's map (`warPositions`), keyed by round id. */
  positions?: ReadonlyMap<string, WarPositions>;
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
        const map = params.positions?.get(a.round_id);
        const base = map?.defenders.get(a.defender_tag);
        const own = map?.attackers.get(a.attacker_tag);
        out.push({
          attackerTag: a.attacker_tag,
          at,
          tripled: a.stars === 3,
          attackerTh: a.attacker_th,
          // A base below a lower TH on the map plays as that TH (`playedAsThs`).
          defenderTh: base ? Math.min(a.defender_th, base.th) : a.defender_th,
          leagueTier: tier,
          leagueImputed: imputed,
          leagueStrength: carriedStanding(leagueTh, tier, weeks, at).strength,
          ...(leagueTh !== a.attacker_th ? { leagueTh } : {}),
          cwl,
          cleanup: a.kind === 'cleanup',
          secondAttack: nth >= 1,
          ...(base ? { baseRank: base.baseRank } : {}),
          ...(base && own != null ? { mapGap: own - base.share } : {}),
        });
      }
    }
  }
  return out;
}

/** A Ranked attack row as stored in `ranked_attacks` (migration 049; `opponent_th` corrected by 054). */
export interface StoredRankedAttack {
  player_tag: string;
  battle_at: string;
  attacker_th: number | null;
  opponent_th: number | null;
  /** Raw API tier id, recorded for battles in the week the attack was first seen; null otherwise. */
  attacker_league_tier_id: number | null;
  stars: number;
}

/**
 * Stored Ranked attacks → rating input (see RANKED). The league is the attack's own week's: the tier
 * stored with it, else the kept week it falls in (`weeks`); an attack whose week is not known is left
 * out, since its league is what says how hard its opponents were. The league feature is the carried
 * standing, as for a war attack.
 */
export function rankedHistory(params: {
  ranked: readonly StoredRankedAttack[];
  weeks?: ReadonlyMap<string, readonly WeekStanding[]>;
}): RatedAttack[] {
  const out: RatedAttack[] = [];
  for (const r of params.ranked) {
    if (r.attacker_th == null || r.opponent_th == null) continue;
    const at = Date.parse(r.battle_at);
    const weeks = params.weeks?.get(r.player_tag);
    const tier = r.attacker_league_tier_id
      ? r.attacker_league_tier_id - LEAGUE_TIER_ID_BASE
      : weeks?.find((w) => w.weekStart === lastEndedWeek(new Date(at)).end.getTime())?.tier ?? null;
    if (tier == null || tier <= 0) continue;
    out.push({
      attackerTag: r.player_tag,
      at,
      tripled: r.stars === 3,
      attackerTh: r.attacker_th,
      defenderTh: r.opponent_th,
      leagueTier: tier,
      leagueStrength: carriedStanding(r.attacker_th, tier, weeks, at).strength,
      cwl: false,
      ranked: true,
    });
  }
  return out;
}
