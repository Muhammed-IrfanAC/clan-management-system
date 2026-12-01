/**
 * Zustand store for the CWL roster draft (`/dashboard/cwl/draft?season=`).
 *
 * Server truth from `/api/views/cwl/draft`: the season's clans, the ranked pool and who is crossed out.
 * The draft result is NOT stored — the board derives it with the pure `draft()` from these inputs, so
 * crossing someone out re-fills every list at once. Cross-outs are saved immediately and applied
 * optimistically, in two steps: out of the main clans (`notMain`, may still play in a mini clan) and out
 * of CWL this season (`crossed`, a season opt-out). Forcing an account into a clan (`forced`) is saved
 * the same way. The per-clan sizes, opponent choices and where the
 * mini clans start are local (remembered per season in this browser) until Apply writes the roster.
 */
import { create } from 'zustand';
import type { ToastState } from '@/components/ui/Toast';
import type { DraftData } from '@/lib/cwl/draftLoad';

export type CrossScope = 'main' | 'season';

type DraftState = {
  seasonId: string | null;
  data: DraftData | null;
  /** Out of CWL this season. */
  crossed: Set<string>;
  /** Out of the main clans only. */
  notMain: Set<string>;
  /** Forced into a clan: account tag → clan id. */
  forced: Map<string, string>;
  sizes: Record<string, number>;
  /** Whose last-season opponents each clan expects ('' = by family rank); unset = its own. */
  opponentsFrom: Record<string, string>;
  /** The first mini clan ('' = none); undefined = the default (first clan named "Mini"). */
  miniFrom: string | undefined;
  loading: boolean;
  error: string | null;
  savingTag: string | null;
  applying: boolean;
  readingPreferences: boolean;
  toast: ToastState | null;

  setToast: (toast: ToastState | null) => void;
  load: (seasonId: string) => Promise<void>;
  setSize: (clanId: string, size: number) => void;
  setOpponentsFrom: (clanId: string, from: string) => void;
  setMiniFrom: (clanId: string) => void;
  setCrossed: (playerTag: string, crossed: boolean, scope: CrossScope) => Promise<void>;
  /** Force an account into a clan (`clanId`), or release it (null). */
  setForced: (playerTag: string, clanId: string | null) => Promise<void>;
  apply: () => Promise<void>;
  /** Re-read everyone's in-game war preference, then reload the draft. */
  readPreferences: () => Promise<void>;
};

const SIZES_KEY = (seasonId: string) => `cwl-draft-sizes:${seasonId}`;
const OPPONENTS_KEY = (seasonId: string) => `cwl-draft-opponents:${seasonId}`;
const MINI_KEY = (seasonId: string) => `cwl-draft-mini-from:${seasonId}`;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* still applies for this visit */
  }
}

export const useCwlDraftStore = create<DraftState>((set, get) => ({
  seasonId: null,
  data: null,
  crossed: new Set(),
  notMain: new Set(),
  forced: new Map(),
  sizes: {},
  opponentsFrom: {},
  miniFrom: undefined,
  loading: true,
  error: null,
  savingTag: null,
  applying: false,
  readingPreferences: false,
  toast: null,

  setToast: (toast) => set({ toast }),

  async load(seasonId) {
    set({ loading: true, error: null, seasonId });
    try {
      const res = await fetch(`/api/views/cwl/draft?season=${encodeURIComponent(seasonId)}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || 'Failed to load the draft');
      const data = body as DraftData;
      // Settings a leader made earlier for this season survive a reload; new clans start at war size + bench.
      const saved = readJson<Record<string, number>>(SIZES_KEY(seasonId), {});
      const sizes = Object.fromEntries(data.clans.map((c) => [c.clanId, Number.isFinite(saved[c.clanId]) ? saved[c.clanId] : c.size]));
      const known = new Set(['', ...Object.keys(data.mixes)]);
      const opponentsFrom = Object.fromEntries(
        Object.entries(readJson<Record<string, string>>(OPPONENTS_KEY(seasonId), {})).filter(([, v]) => typeof v === 'string' && known.has(v)),
      );
      const savedMini = readJson<string | null>(MINI_KEY(seasonId), null);
      const miniFrom = typeof savedMini === 'string' && (savedMini === '' || data.clans.some((c) => c.clanId === savedMini)) ? savedMini : undefined;
      set({
        data,
        sizes,
        opponentsFrom,
        miniFrom,
        crossed: new Set(data.crossed.map((c) => c.playerTag)),
        notMain: new Set(data.notMain),
        forced: new Map(data.forced.map((f) => [f.playerTag, f.clanId])),
        loading: false,
      });
    } catch (err) {
      set({ loading: false, error: err instanceof Error ? err.message : 'Failed to load the draft' });
    }
  },

  setSize(clanId, size) {
    const sizes = { ...get().sizes, [clanId]: Math.max(0, Math.floor(size || 0)) };
    set({ sizes });
    const seasonId = get().seasonId;
    if (seasonId) writeJson(SIZES_KEY(seasonId), sizes);
  },

  setOpponentsFrom(clanId, from) {
    const opponentsFrom = { ...get().opponentsFrom, [clanId]: from };
    set({ opponentsFrom });
    const seasonId = get().seasonId;
    if (seasonId) writeJson(OPPONENTS_KEY(seasonId), opponentsFrom);
  },

  setMiniFrom(clanId) {
    set({ miniFrom: clanId });
    const seasonId = get().seasonId;
    if (seasonId) writeJson(MINI_KEY(seasonId), clanId);
  },

  async setCrossed(playerTag, crossed, scope) {
    const { seasonId } = get();
    if (!seasonId) return;
    const key = scope === 'main' ? 'notMain' : 'crossed';
    const before = get()[key];
    const next = new Set(before);
    if (crossed) next.add(playerTag);
    else next.delete(playerTag);
    set({ [key]: next, savingTag: playerTag } as Partial<DraftState>);
    try {
      const res = await fetch(`/api/cwl/seasons/${seasonId}/draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playerTag, crossed, scope }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || 'Could not save');
    } catch (err) {
      set({ [key]: before, toast: { message: err instanceof Error ? err.message : 'Could not save', type: 'error' } } as Partial<DraftState>);
    } finally {
      set({ savingTag: null });
    }
  },

  async setForced(playerTag, clanId) {
    const { seasonId, forced: before } = get();
    if (!seasonId) return;
    const next = new Map(before);
    if (clanId) next.set(playerTag, clanId);
    else next.delete(playerTag);
    set({ forced: next, savingTag: playerTag });
    try {
      const res = await fetch(`/api/cwl/seasons/${seasonId}/draft/force`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playerTag, clanId }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || 'Could not save');
    } catch (err) {
      set({ forced: before, toast: { message: err instanceof Error ? err.message : 'Could not save', type: 'error' } });
    } finally {
      set({ savingTag: null });
    }
  },

  async apply() {
    const { seasonId, sizes, opponentsFrom, miniFrom } = get();
    if (!seasonId) return;
    set({ applying: true });
    try {
      const res = await fetch(`/api/cwl/seasons/${seasonId}/draft/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sizes, opponentsFrom, miniFrom }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || 'Could not apply the draft');
      const skipped: string[] = body.skippedUnlinked ?? [];
      set({
        toast: {
          message: `Roster written: ${body.placed} placed, ${body.removed} out.${skipped.length ? ` Not saved (unlinked): ${skipped.join(', ')}.` : ''}`,
          type: skipped.length ? 'error' : 'success',
        },
      });
    } catch (err) {
      set({ toast: { message: err instanceof Error ? err.message : 'Could not apply the draft', type: 'error' } });
    } finally {
      set({ applying: false });
    }
  },

  async readPreferences() {
    const { seasonId } = get();
    if (!seasonId) return;
    set({ readingPreferences: true });
    try {
      const res = await fetch(`/api/cwl/seasons/${seasonId}/draft/preferences`, { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || 'Could not read the opt-outs');
      await get().load(seasonId);
      set({
        toast: {
          message: `Read ${body.checked} profiles, ${body.out} opted out.${body.remaining ? ` ${body.remaining} still to read — click again.` : ''}`,
          type: 'success',
        },
      });
    } catch (err) {
      set({ toast: { message: err instanceof Error ? err.message : 'Could not read the opt-outs', type: 'error' } });
    } finally {
      set({ readingPreferences: false });
    }
  },
}));
