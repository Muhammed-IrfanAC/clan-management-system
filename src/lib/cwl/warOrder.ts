/**
 * The in-game war-map order, learned from the wars our accounts actually fought.
 *
 * The game orders a war map by "war weight", which the CoC API does not expose. Across town halls
 * the map is almost exactly TH order, but WITHIN a town hall none of the profile data predicts it:
 * tested against six real CWL lineups, hero levels, equipment, pets, troops, spells and league tier
 * each got roughly 40–45% of same-TH pairs wrong — about a coin flip. War weight evidently comes
 * mostly from defences, which the API does not report.
 *
 * What does predict it is where the game already PUT each account. War weight changes slowly, so an
 * account's map position relative to the others in its past lineups (CWL and regular wars alike) is
 * a good guide to where it will sit next time. Leave-one-war-out on the same data: 4.9% of pairs
 * wrong, against 14.6% for the best profile-based proxy.
 *
 * Each account's score is its share of lineup-mates it sat ABOVE, from −1 (below everyone it was
 * ever fielded with) to +1 (above everyone): normalised so an account with more wars is not ranked
 * higher merely for having more data. An account with no shared lineup has no score (null), and the
 * planner places it after the scored accounts of its town hall, since nothing says where it belongs.
 *
 * Across town halls the map is NOT always TH order: an account whose defences lag (a rushed TH17)
 * weighs less than the best accounts a TH below and is placed among them. 89 of 113 of our CWL wars
 * had at least one. `observedPlaysAs` reads, per account, the TH it was placed as in its latest war
 * (the lowest TH above it in the lineup, as attackModel `playedAsThs` does for enemy bases), and the
 * planner orders by that TH before this score. Each CWL war predicted from the 45 days before it
 * (2026-12-06 local data): cross-TH pairs wrong 4.4% → 1.6%, slots two or more off 32% → 24.5%. The
 * latest war beat the median of all (2.1%) and of the last two or three (1.8%): war weight only rises
 * as defences are built, so a freshly upgraded account climbs out of the TH below within days.
 *
 * Pure: no I/O, unit-tested beside it.
 */

/** One past war's lineup: each account's map position (1 = top) and its TH in that war, when known. */
export interface ObservedLineup {
  members: { tag: string; pos: number; th?: number | null }[];
  /** When the war started (ms), for `observedPlaysAs`; without it, later in the list counts as later. */
  at?: number | null;
}

export function observedWarOrder(lineups: ObservedLineup[]): Map<string, number> {
  const above = new Map<string, number>();
  const total = new Map<string, number>();
  for (const { members } of lineups) {
    for (const a of members) {
      for (const b of members) {
        if (a.tag === b.tag || a.pos === b.pos) continue;
        total.set(a.tag, (total.get(a.tag) ?? 0) + 1);
        if (a.pos < b.pos) above.set(a.tag, (above.get(a.tag) ?? 0) + 1);
      }
    }
  }
  const score = new Map<string, number>();
  for (const [tag, n] of total) score.set(tag, (2 * (above.get(tag) ?? 0)) / n - 1);
  return score;
}

/**
 * The TH each account was placed as in its latest war at its current TH: the lowest TH above it in that
 * lineup, or its own (a lineup's members without a TH are left out of it). Only accounts placed below
 * their own TH are returned: a TH17 last placed among the TH16s plays as a TH16.
 */
export function observedPlaysAs(lineups: ObservedLineup[], currentTh: ReadonlyMap<string, number>): Map<string, number> {
  const latest = new Map<string, { at: number; th: number }>();
  for (const { members, at } of lineups) {
    const when = at ?? -Infinity;
    const known = members.filter((m): m is { tag: string; pos: number; th: number } => m.th != null).sort((a, b) => a.pos - b.pos);
    let lowest = Infinity;
    for (const m of known) {
      lowest = Math.min(lowest, m.th);
      if (currentTh.get(m.tag) !== m.th) continue; // a war before its upgrade says nothing about now
      const seen = latest.get(m.tag);
      if (!seen || when >= seen.at) latest.set(m.tag, { at: when, th: lowest });
    }
  }
  const out = new Map<string, number>();
  for (const [tag, { th }] of latest) if (th < currentTh.get(tag)!) out.set(tag, th);
  return out;
}
