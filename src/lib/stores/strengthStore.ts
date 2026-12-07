/**
 * Zustand store for the Strength page (`/dashboard/strength`): the family ranking from
 * `/api/views/strength` (server truth, read-only — the page has no mutations), the Trend column's
 * data, each opened account's strength series (fetched once, on first open), and the transient UI
 * state: the search box, the table's sort and which account's chart is open.
 */
import { create } from 'zustand';
import type { FamilyStrengthAccount, SkillCuts } from '@/lib/cwl/familyStrength';
import type { HistoryDay, StrengthPoint } from '@/lib/cwl/strengthHistory';

export type StrengthSortKey = 'rank' | 'name' | 'skill' | 'trend' | 'th' | 'league' | 'cwl' | 'war' | 'ranked' | 'clan';

export type AccountSeries = { days: HistoryDay[]; points: StrengthPoint[] };
/** The Trend column: each account's strength per day over the last TREND_DAYS stored days. */
export type Trends = { days: string[]; skills: Record<string, (number | null)[]> };

type StrengthState = {
  accounts: FamilyStrengthAccount[];
  cuts: SkillCuts | null;
  /** The 06:00 UTC (ISO) the ratings describe; they are taken once a day (ratingSnapshot.ts). */
  ratingsAsOf: string | null;
  trend: Trends | null;
  loading: boolean;
  error: string | null;
  search: string;
  sort: { key: StrengthSortKey; desc: boolean };
  /** The account whose chart is open, and every series opened so far, by tag. */
  openTag: string | null;
  series: Record<string, AccountSeries>;
  loadingSeries: string | null;
  seriesError: string | null;

  fetchAll: () => Promise<void>;
  setSearch: (search: string) => void;
  /** Sort by a column; the same column again flips the direction. */
  sortBy: (key: StrengthSortKey) => void;
  /** Open an account's chart (the same account again closes it); its series is fetched once. */
  toggleOpen: (tag: string) => Promise<void>;
};

/** The direction a column sorts in first: best first for the numbers, A–Z for the names. */
const DESC_FIRST: Record<StrengthSortKey, boolean> = {
  rank: false, name: false, skill: true, trend: true, th: true, league: true, cwl: true, war: true, ranked: true, clan: false,
};

export const useStrengthStore = create<StrengthState>((set, get) => ({
  accounts: [],
  cuts: null,
  ratingsAsOf: null,
  trend: null,
  loading: true,
  error: null,
  search: '',
  sort: { key: 'rank', desc: false },
  openTag: null,
  series: {},
  loadingSeries: null,
  seriesError: null,

  async fetchAll() {
    set({ loading: true, error: null });
    try {
      const res = await fetch('/api/views/strength');
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || 'Failed to load strength');
      // A fresh load may follow a new day's ratings: drop the series fetched for the old ones.
      set({ accounts: body.accounts ?? [], cuts: body.cuts ?? null, ratingsAsOf: body.ratingsAsOf ?? null, trend: body.trend ?? null, series: {}, loading: false });
    } catch (err) {
      set({ loading: false, error: err instanceof Error ? err.message : 'Failed to load strength' });
    }
  },

  setSearch: (search) => set({ search }),

  sortBy(key) {
    const { sort } = get();
    set({ sort: sort.key === key ? { key, desc: !sort.desc } : { key, desc: DESC_FIRST[key] } });
  },

  async toggleOpen(tag) {
    if (get().openTag === tag) {
      set({ openTag: null, seriesError: null });
      return;
    }
    set({ openTag: tag, seriesError: null });
    if (get().series[tag]) return;
    set({ loadingSeries: tag });
    try {
      const res = await fetch(`/api/views/strength/history?tag=${encodeURIComponent(tag)}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || 'Failed to load the history');
      set((s) => ({ series: { ...s.series, [tag]: { days: body.days ?? [], points: body.points ?? [] } } }));
    } catch (err) {
      if (get().openTag === tag) set({ seriesError: err instanceof Error ? err.message : 'Failed to load the history' });
    } finally {
      if (get().loadingSeries === tag) set({ loadingSeries: null });
    }
  },
}));
