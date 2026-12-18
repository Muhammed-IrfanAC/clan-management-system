/**
 * A CWL group's standings and how the season is likely to end. PURE, client-safe.
 *
 * The group ranks its clans by stars, a won war adding 10 bonus stars, and settles a tie on stars by
 * destruction. `groupStandings` reads that from the group's wars; `simulateGroup` plays out every war
 * still to come, attack by attack, from the opponent model's chances (opponentModel.ts), and counts
 * how often each clan finishes in each place, goes up and goes down.
 */
import { slotGain, type AttackSlot } from './opponentModel';
import type { GroupWar } from './groupWars';

/** Bonus stars for winning a war. */
export const WIN_BONUS = 10;

/**
 * How many clans of a group of eight go up and down, by war league: Clash Levels' table, matching
 * Supercell's post of 2026-09-29 on the October season's return to the standard numbers (Master League I
 * and the Champion leagues back to one promotion and two demotions). Keyed by the league's name as the
 * API gives it (`clan.warLeague.name`). Re-check after a CWL change.
 */
export const LEAGUE_MOVES: Readonly<Record<string, { promoted: number; demoted: number }>> = {
  'Legend League': { promoted: 0, demoted: 2 },
  'Titan League I': { promoted: 1, demoted: 2 },
  'Titan League II': { promoted: 1, demoted: 2 },
  'Titan League III': { promoted: 1, demoted: 2 },
  'Champion League I': { promoted: 1, demoted: 2 },
  'Champion League II': { promoted: 1, demoted: 2 },
  'Champion League III': { promoted: 1, demoted: 2 },
  'Master League I': { promoted: 1, demoted: 2 },
  'Master League II': { promoted: 2, demoted: 2 },
  'Master League III': { promoted: 2, demoted: 2 },
  'Crystal League I': { promoted: 2, demoted: 2 },
  'Crystal League II': { promoted: 2, demoted: 2 },
  'Crystal League III': { promoted: 2, demoted: 2 },
  'Gold League I': { promoted: 2, demoted: 2 },
  'Gold League II': { promoted: 2, demoted: 2 },
  'Gold League III': { promoted: 2, demoted: 2 },
  'Silver League I': { promoted: 2, demoted: 2 },
  'Silver League II': { promoted: 2, demoted: 2 },
  'Silver League III': { promoted: 2, demoted: 1 },
  'Bronze League I': { promoted: 3, demoted: 1 },
  'Bronze League II': { promoted: 3, demoted: 1 },
  'Bronze League III': { promoted: 3, demoted: 0 },
};

/**
 * The moves for a league, or null when the league is not known. The table is for groups of eight; a
 * smaller group may send fewer clans down, so demotions are only counted in a group of eight.
 */
export function leagueMoves(name: string | null | undefined, clans: number): { promoted: number; demoted: number } | null {
  const moves = name ? LEAGUE_MOVES[name] : undefined;
  if (!moves) return null;
  return clans >= 8 ? moves : { promoted: moves.promoted, demoted: 0 };
}

export interface ClanStanding {
  tag: string;
  name: string;
  /** Stars from ended wars, war-win bonuses included. */
  stars: number;
  /** Destruction (percentage points) summed over ended wars: the tie-break. */
  destruction: number;
  wins: number;
  losses: number;
  ties: number;
  warsEnded: number;
  /** Stars so far in a war still being fought (no bonus yet). */
  live: number;
}

type Outcome = 'win' | 'loss' | 'tie';

/** How a war ended for side A against side B: stars first, then destruction. */
export function warOutcome(a: { stars: number; destruction: number }, b: { stars: number; destruction: number }): Outcome {
  if (a.stars !== b.stars) return a.stars > b.stars ? 'win' : 'loss';
  if (a.destruction !== b.destruction) return a.destruction > b.destruction ? 'win' : 'loss';
  return 'tie';
}

/** The group table from its wars, best first (stars with bonuses and the live war's, then destruction). */
export function groupStandings(clans: readonly { tag: string; name: string }[], wars: readonly GroupWar[]): ClanStanding[] {
  const table = new Map<string, ClanStanding>(
    clans.map((c) => [c.tag, { tag: c.tag, name: c.name, stars: 0, destruction: 0, wins: 0, losses: 0, ties: 0, warsEnded: 0, live: 0 }]),
  );
  for (const w of wars) {
    for (const [own, other] of [[w.clan, w.opponent], [w.opponent, w.clan]] as const) {
      const row = table.get(own.tag);
      if (!row) continue;
      if (w.state === 'inWar') row.live += own.stars;
      if (w.state !== 'warEnded') continue;
      const outcome = warOutcome(own, other);
      row.stars += own.stars + (outcome === 'win' ? WIN_BONUS : 0);
      row.destruction += own.destruction;
      row.warsEnded++;
      if (outcome === 'win') row.wins++;
      else if (outcome === 'loss') row.losses++;
      else row.ties++;
    }
  }
  return [...table.values()].sort((a, b) => b.stars + b.live - (a.stars + a.live) || b.destruction - a.destruction || a.name.localeCompare(b.name));
}

/** A war still to be decided: each side's attacks to come, and the stars each already has (a war at battle day). */
export interface SimWar {
  a: string;
  b: string;
  slotsA: AttackSlot[];
  slotsB: AttackSlot[];
  starsA?: number;
  starsB?: number;
}

export interface ClanOutlook {
  /** Chance of finishing in each place, index 0 = first. */
  places: number[];
  promoted: number;
  demoted: number;
  /** Expected final stars, bonuses included. */
  stars: number;
}

/** A small seeded generator (mulberry32), so the same inputs always give the same outlook. */
function rng(seed: number) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = t;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Play the rest of the season `runs` times. Every attack to come is drawn from its distribution
 * (`slotGain`), a war's winner takes the bonus (a tie on stars falls either way: destruction is not
 * simulated), and clans level on stars are split by the destruction they have so far, then at random.
 */
export function simulateGroup(
  standings: readonly ClanStanding[],
  wars: readonly SimWar[],
  moves: { promoted: number; demoted: number } | null,
  opts: { runs?: number; seed?: number } = {},
): Map<string, ClanOutlook> {
  const runs = opts.runs ?? 3000;
  const rand = rng(opts.seed ?? 1);
  const n = standings.length;
  const index = new Map(standings.map((s, i) => [s.tag, i] as const));
  const cumulative = (slots: AttackSlot[]) =>
    slots.map((s) => {
      const d = slotGain(s);
      return [d[0], d[0] + d[1], d[0] + d[1] + d[2]];
    });
  const plays = wars
    .filter((w) => index.has(w.a) && index.has(w.b))
    .map((w) => ({ a: index.get(w.a)!, b: index.get(w.b)!, ca: cumulative(w.slotsA), cb: cumulative(w.slotsB), sa: w.starsA ?? 0, sb: w.starsB ?? 0 }));
  const draw = (c: number[][]) => {
    let s = 0;
    for (const cut of c) {
      const u = rand();
      s += u < cut[0] ? 0 : u < cut[1] ? 1 : u < cut[2] ? 2 : 3;
    }
    return s;
  };

  const places = standings.map(() => new Array<number>(n).fill(0));
  const starSums = new Array<number>(n).fill(0);
  const totals = new Array<number>(n);
  const order = standings.map((_, i) => i);
  const tie = new Array<number>(n);
  for (let run = 0; run < runs; run++) {
    for (let i = 0; i < n; i++) totals[i] = standings[i].stars;
    for (const p of plays) {
      const sa = p.sa + draw(p.ca);
      const sb = p.sb + draw(p.cb);
      totals[p.a] += sa;
      totals[p.b] += sb;
      if (sa > sb || (sa === sb && rand() < 0.5)) totals[p.a] += WIN_BONUS;
      else totals[p.b] += WIN_BONUS;
    }
    for (let i = 0; i < n; i++) tie[i] = standings[i].destruction + rand() * 1e-3;
    order.sort((x, y) => totals[y] - totals[x] || tie[y] - tie[x]);
    order.forEach((clan, place) => {
      places[clan][place]++;
      starSums[clan] += totals[clan];
    });
  }

  const out = new Map<string, ClanOutlook>();
  standings.forEach((s, i) => {
    const share = places[i].map((c) => c / runs);
    out.set(s.tag, {
      places: share,
      promoted: moves ? share.slice(0, moves.promoted).reduce((a, b) => a + b, 0) : 0,
      demoted: moves && moves.demoted ? share.slice(n - moves.demoted).reduce((a, b) => a + b, 0) : 0,
      stars: starSums[i] / runs,
    });
  });
  return out;
}
