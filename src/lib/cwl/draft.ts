/**
 * The CWL roster draft: how leadership forms the initial rosters. Pure.
 *
 * Clans are taken in priority order (9.0, 9.1, Mini, …). Each clan's pool is its own members plus
 * whoever the clans above did not take, and it takes `size` of them: players only ever move DOWN — a
 * 9.1 player is never drafted into 9.0, however strong. Accounts whose clan is not in the season (a
 * feeder, or none) join the last clan's pool.
 *
 * Leaders cross out who should not play, in two steps. Crossed out of a MAIN clan (9.0, 9.1) = not in
 * any main clan: the account joins the pool of the first mini clan instead, and may still play there.
 * Crossed out of a mini clan = out of CWL this season. A CWL ban does not exclude anyone here: it is
 * shown, and leaders decide (the war planner still never fields a banned account). An account whose
 * in-game war preference is "out" is left out of the draft altogether: leadership asks everyone who
 * does not want to play CWL to opt out in game before the draft.
 *
 * Leaders can also FORCE an account into a clan the ranking did not pick it for: it takes a lineup place
 * there (the rest of the lineup is chosen around it) and no other clan drafts it. A force brings in an
 * account that opted out in game (leaders asked it to play anyway); out of CWL still wins over it.
 *
 * A clan with opponent scenarios (lineupValue.ts) takes the lineup with the most expected stars in a
 * mirror war against them — a strong TH17 can beat a weak TH19 to a place — then fills its bench by
 * expected stars per slot. A clan without them takes its strongest by family rank.
 */
import { bestLineup, mirrorStars, opponentScenarios, slotValue, type ThMix, type ValuedAccount } from './lineupValue';

export interface DraftClan {
  clanId: string;
  name: string;
  warSize: number;
  /** How many it takes: lineup + bench. */
  size: number;
  /** Opponent wars to plan against (one TH list per scenario, strongest first); none = by family rank. */
  opponents?: number[][] | null;
}

export interface DraftAccount extends ValuedAccount {
  homeClanId: string | null;
  /** Opted out of war in game (read recently): not drafted at all. */
  optedOut?: boolean;
}

export interface DraftPick<A extends DraftAccount = DraftAccount> {
  account: A;
  /** 1-based: the lineup in predicted map order, then the bench. */
  position: number;
  bench: boolean;
  /** Came from a clan above this one. */
  movedDown: boolean;
  /** Forced in by leaders, not picked by the ranking. */
  forced: boolean;
  /** Expected stars: at its mirror base for a lineup place, against an average base for the bench. */
  expected: number | null;
}

/** Why an account that could have played in a clan is not among its picks. */
export type NotPickedReason =
  /** In the pool, but the picks were better: `value` vs `cutoff` are expected stars a slot (opponents) or family ranks. */
  | 'not_taken'
  /** No league, so never planned (only taken when nobody else is left). */
  | 'unranked'
  /** Crossed out of the main clans; may still play in a mini clan. */
  | 'crossed_main'
  /** Crossed out of CWL this season. */
  | 'crossed_out'
  | 'opted_out'
  /** Forced into another clan (`endsUp`). */
  | 'forced_elsewhere';

export interface NotPicked<A extends DraftAccount = DraftAccount> {
  account: A;
  reason: NotPickedReason;
  /** not_taken: the account's expected stars a slot (with opponents) or its family rank. */
  value: number | null;
  /** not_taken: the same for the last place the clan filled. */
  cutoff: number | null;
  /** Where the account ends up: a later clan's pick, or null (not placed, or out). */
  endsUp: { clanId: string; bench: boolean } | null;
  /** Came from a clan above this one. */
  movedDown: boolean;
}

export interface DraftClanResult<A extends DraftAccount = DraftAccount> {
  clan: DraftClan;
  picks: DraftPick<A>[];
  /**
   * Everyone else who could have played here: the rest of the pool (best first), then this clan's own
   * members who were crossed out (of the main clans or of CWL) or opted out in game.
   */
  notPicked: NotPicked<A>[];
  poolSize: number;
  /** Expected stars of the lineup per war, averaged over the scenarios (null without opponents). */
  expected: number | null;
  /** Lineup places that are the same in the best lineup for EVERY scenario taken alone. */
  steady: number | null;
}

export interface DraftResult<A extends DraftAccount = DraftAccount> {
  clans: DraftClanResult<A>[];
  /** In play but no clan had room. */
  unplaced: A[];
  /** Crossed out of CWL this season. */
  out: A[];
  /** Opted out of war in game (and not crossed out). */
  optedOut: A[];
}

/** What leaders set on the draft page, per clan id. */
export interface DraftSettings {
  /** The first mini clan (a clan id); the clans before it are the main ones. '' = none. Default: defaultMiniFrom. */
  miniFrom?: string;
  /** How many each clan takes (lineup + bench). */
  sizes: Readonly<Record<string, number>>;
  /** Whose last-season opponents a clan expects (a clan id); '' = pick by family rank. Default: its own. */
  opponentsFrom: Readonly<Record<string, string>>;
}

/** The season's clans with the leaders' sizes and the opponent wars each one expects. */
export function planClans(
  clans: readonly DraftClan[],
  settings: DraftSettings,
  mixes: Readonly<Record<string, { mix: ThMix }>>,
  upgradeShares: Readonly<Record<number, number>>,
  maxTh: number,
): DraftClan[] {
  return clans.map((c) => {
    const raw = settings.sizes[c.clanId];
    const size = Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : c.size;
    const from = settings.opponentsFrom[c.clanId] ?? (mixes[c.clanId] ? c.clanId : '');
    const mix = from ? mixes[from]?.mix : undefined;
    return { ...c, size, opponents: mix ? opponentScenarios(mix, upgradeShares, c.warSize, maxTh) : null };
  });
}

/** The first clan named like a mini clan, else none: by default every clan is a main one. */
export function defaultMiniFrom(clans: readonly DraftClan[]): string {
  return clans.find((c) => /mini/i.test(c.name))?.clanId ?? '';
}

/** Index of the first mini clan (clans.length = none) under the leaders' settings. */
export function miniStartIndex(clans: readonly DraftClan[], settings: Pick<DraftSettings, 'miniFrom'>): number {
  const id = settings.miniFrom ?? defaultMiniFrom(clans);
  const i = id ? clans.findIndex((c) => c.clanId === id) : -1;
  return i >= 0 ? i : clans.length;
}

export interface DraftExclusions {
  /** Out of CWL this season (season opt-outs). */
  out: ReadonlySet<string>;
  /** Not in the main clans: they enter at the first mini clan instead (unplaced when there is none). */
  notMain?: ReadonlySet<string>;
  /** Index of the first mini clan (miniStartIndex); default clans.length = every clan is a main one. */
  miniFrom?: number;
  /** Forced into a clan: account tag → clan id (ignored for a clan not in the season). */
  forced?: ReadonlyMap<string, string>;
}

const byStrength = (a: DraftAccount, b: DraftAccount) =>
  (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.name.localeCompare(b.name) || a.playerTag.localeCompare(b.playerTag);

export function draft<A extends DraftAccount>(clans: readonly DraftClan[], accounts: readonly A[], exclusions: DraftExclusions): DraftResult<A> {
  const { out: crossed, notMain = new Set<string>(), miniFrom = clans.length, forced = new Map<string, string>() } = exclusions;
  const index = new Map(clans.map((c, i) => [c.clanId, i] as const));
  const homeIndex = (a: A) => index.get(a.homeClanId ?? '') ?? clans.length - 1;
  const forcedIndex = (a: A) => index.get(forced.get(a.playerTag) ?? '');
  // The clan whose pool an account joins: the one it is forced into, else its own, or the first mini
  // clan for one kept out of the main clans.
  const entryIndex = (a: A) => forcedIndex(a) ?? (notMain.has(a.playerTag) ? Math.max(homeIndex(a), miniFrom) : homeIndex(a));
  const isOut = (a: A) => crossed.has(a.playerTag);
  const out = accounts.filter(isOut).sort(byStrength);
  // A force brings an in-game opt-out back in; out of CWL (a season opt-out) still wins over a force.
  const sittingOut = (a: A) => Boolean(a.optedOut) && forcedIndex(a) == null;
  const optedOut = accounts.filter((a) => !isOut(a) && sittingOut(a)).sort(byStrength);
  const inPlay = accounts.filter((a) => !isOut(a) && !sittingOut(a));

  let carry: A[] = [];
  const result: DraftClanResult<A>[] = [];
  const placed = new Map<string, { clanId: string; bench: boolean }>();
  // Filled in once every clan has picked, since an account passed on ends up in a later clan.
  const pending: { notPicked: Omit<NotPicked<A>, 'endsUp'>[]; into: NotPicked<A>[] }[] = [];
  clans.forEach((clan, i) => {
    const pool = [...carry, ...inPlay.filter((a) => entryIndex(a) === i)].sort(byStrength);
    const isForced = (a: A) => forcedIndex(a) === i;
    const forcedHere = pool.filter(isForced);
    const rest = pool.filter((a) => !isForced(a));
    // A forced account always gets a place, even past the size leaders set.
    const size = Math.max(0, clan.size, forcedHere.length);
    const lineupSize = Math.min(clan.warSize, size);
    const movedDown = (a: A) => homeIndex(a) < i;
    const pick = (account: A, position: number, bench: boolean, expected: number | null): DraftPick<A> =>
      ({ account, position, bench, movedDown: movedDown(account), forced: isForced(account), expected });
    let picks: DraftPick<A>[];
    let expected: number | null = null;
    let steady: number | null = null;
    let valueOf: (a: A) => number | null = (a) => a.rank;

    const scenarios = clan.opponents?.filter((w) => w.length > 0) ?? [];
    if (scenarios.length) {
      const value = (a: A) => slotValue(a, scenarios);
      valueOf = (a) => (a.stars ? value(a) : null);
      const byValue = (a: A, b: A) => value(b) - value(a) || byStrength(a, b);
      const forcedSorted = [...forcedHere].sort(byValue);
      const fixed = forcedSorted.slice(0, lineupSize);
      const lineup = bestLineup(rest, lineupSize, scenarios, fixed);
      const perSlot = lineup.map((_, k) => scenarios.reduce((s, war) => s + mirrorStars(lineup, war).bySlot[k], 0) / scenarios.length);
      const bench = [...forcedSorted.slice(lineupSize), ...rest.filter((a) => !lineup.includes(a)).sort(byValue)].slice(0, Math.max(0, size - lineup.length));
      picks = [
        ...lineup.map((account, k) => pick(account, k + 1, false, account.stars ? perSlot[k] : null)),
        ...bench.map((account, k) => pick(account, lineup.length + k + 1, true, account.stars ? value(account) : null)),
      ];
      expected = perSlot.reduce((s, x) => s + x, 0);
      const alone = scenarios.map((war) => new Set(bestLineup(rest, lineup.length, [war], fixed).map((a) => a.playerTag)));
      steady = lineup.filter((a) => alone.every((s) => s.has(a.playerTag))).length;
    } else {
      // By family rank: forced accounts first into the lineup, then the strongest; bench after.
      const fixed = forcedHere.slice(0, lineupSize);
      const lineup = [...fixed, ...rest.slice(0, lineupSize - fixed.length)].sort(byStrength);
      const bench = [...forcedHere.slice(lineupSize), ...rest.slice(lineupSize - fixed.length)].slice(0, Math.max(0, size - lineup.length));
      picks = [...lineup, ...bench].map((account, k) => pick(account, k + 1, k >= lineup.length, null));
    }

    const taken = new Set(picks.map((p) => p.account.playerTag));
    for (const p of picks) placed.set(p.account.playerTag, { clanId: clan.clanId, bench: p.bench });
    carry = pool.filter((a) => !taken.has(a.playerTag));

    // What a passed-on account fell short of: the last place filled by a valued account. With opponents
    // that is the weakest bench place (filled by expected stars a slot, like the value shown), or, with no
    // bench, the weakest lineup slot; by family rank, the last pick's rank.
    const lastValued = [...picks].reverse().find((p) => !p.forced && (!scenarios.length || p.account.stars));
    let cutoff: number | null = null;
    if (lastValued && !scenarios.length) cutoff = lastValued.account.rank;
    else if (lastValued?.bench) cutoff = lastValued.expected;
    else if (lastValued) cutoff = Math.min(...picks.filter((p) => !p.forced && p.expected != null).map((p) => p.expected!));
    const passedOn = carry
      .map((account) => ({ account, value: valueOf(account) }))
      .sort((x, y) => (scenarios.length ? (y.value ?? -1) - (x.value ?? -1) : (x.value ?? Infinity) - (y.value ?? Infinity)) || byStrength(x.account, y.account));
    const own = (a: A) => homeIndex(a) === i;
    const excluded = (reason: NotPickedReason, list: A[]) => list.map((account) => ({ account, reason, value: null, cutoff: null, movedDown: false }));
    const notPickedHere: Omit<NotPicked<A>, 'endsUp'>[] = [
      ...passedOn.map(({ account, value }) => ({
        account,
        reason: (account.rank == null || (scenarios.length > 0 && !account.stars) ? 'unranked' : 'not_taken') as NotPickedReason,
        value,
        cutoff: value == null ? null : cutoff,
        movedDown: movedDown(account),
      })),
      ...excluded('crossed_main', i < miniFrom ? inPlay.filter((a) => own(a) && notMain.has(a.playerTag)).sort(byStrength) : []),
      ...excluded('crossed_out', out.filter(own)),
      ...excluded('opted_out', optedOut.filter(own)),
      ...excluded('forced_elsewhere', inPlay.filter((a) => own(a) && forcedIndex(a) != null && forcedIndex(a) !== i && !(i < miniFrom && notMain.has(a.playerTag))).sort(byStrength)),
    ];
    const clanResult: DraftClanResult<A> = { clan, picks, notPicked: [], poolSize: pool.length, expected, steady };
    pending.push({ notPicked: notPickedHere, into: clanResult.notPicked });
    result.push(clanResult);
  });
  for (const { notPicked, into } of pending) {
    for (const n of notPicked) into.push({ ...n, endsUp: placed.get(n.account.playerTag) ?? null });
  }
  const neverEntered = inPlay.filter((a) => entryIndex(a) >= clans.length);
  return { clans: result, unplaced: [...carry, ...neverEntered].sort(byStrength), out, optedOut };
}
