/**
 * Zustand store for the per-clan CWL war planner (/dashboard/cwl/[clanId]).
 *
 * Holds SERVER TRUTH for one clan in one season — its roster, rounds, war members, per-war overrides,
 * the standing CWL flags and the league group's other clans — plus the in-flight flags for the two
 * mutations. The plan itself is NOT stored: it is a pure function of these rows
 * (plannerInput.ts → planner.ts), so components derive it and it can never drift from its inputs.
 *
 * Mutations splice the one row the API returns, matching the other dashboard stores.
 */
import { create } from 'zustand';
import type { CWLSeason } from '@/types/database';
import type { RosterAccount, SourceGroupClan } from '@/lib/cwl/plannerInput';
import type { ObservedLineup } from '@/lib/cwl/warOrder';
import type { FamilyRanking } from '@/lib/cwl/familyStrength';
import type { Targeting } from '@/lib/cwl/attackGroups';
import type { FlagRow, OverrideRow, PlannerData, PlannerMember, PlannerRound } from '@/lib/cwl/plannerLoad';

import type { LineupPostPreview } from '@/lib/cwl/nextLineupPostNotify';
import type { IngamePreview } from '@/lib/cwl/ingamePostNotify';
import type { OpponentData } from '@/lib/cwl/opponentLoad';

export type { FlagRow, OverrideRow, PlannerMember, PlannerRound };

type ToastType = 'success' | 'error';
export type PlannerToast = { message: string; type: ToastType } | null;

/** One account on this clan's planner, with the person behind it (if any) for display. */
export type PlannerRosterAccount = RosterAccount;

interface PlannerState {
  seasons: CWLSeason[];
  seasonId: string | null;
  clanId: string | null;
  warSize: number;
  roster: PlannerRosterAccount[];
  rounds: PlannerRound[];
  members: PlannerMember[];
  overrides: OverrideRow[];
  flags: FlagRow[];
  optedOut: Set<string>;
  groupClans: SourceGroupClan[];
  /** Past lineups the roster was fielded in — the observed war-map order (warOrder.ts). */
  lineupHistory: ObservedLineup[];
  /** The family strength ranking the labels are read against (familyStrength.ts). */
  ranking: FamilyRanking | undefined;
  /** The 06:00 UTC (ISO) the roster's ratings describe; they are taken once a day (ratingSnapshot.ts). */
  ratingsAsOf: string | null;
  /** How the clan assigns targets this season: mirror hits or groups of five (attackGroups.ts). */
  targeting: Targeting;
  /** The league group's wars read through the opponent model (opponentLoad.ts); null before any is stored. */
  opponents: OpponentData | null;

  loading: boolean;
  savingTargeting: boolean;
  savingOverrideKey: string | null; // `${round}:${tag}`
  savingFlagTag: string | null;
  toast: PlannerToast;
  lineupPreview: LineupPostPreview | null;
  loadingLineupPreview: boolean;
  postingLineup: boolean;
  ingamePreview: IngamePreview | null;
  loadingIngamePreview: boolean;
  postingIngame: boolean;

  setToast: (t: PlannerToast) => void;
  loadSeasons: () => Promise<void>;
  load: (seasonId: string, clanId: string) => Promise<void>;
  setOverride: (roundNumber: number, playerTag: string, mode: 'in' | 'out' | null) => Promise<void>;
  setFlag: (playerTag: string, flag: 'banned' | 'rule_breaker', on: boolean) => Promise<void>;
  setTargeting: (targeting: Targeting) => Promise<void>;
  loadLineupPreview: (ping: boolean) => Promise<void>;
  clearLineupPreview: () => void;
  /** Resolves true when Discord accepted the post. */
  postLineup: (ping: boolean) => Promise<boolean>;
  loadIngamePreview: (limit: number) => Promise<void>;
  clearIngamePreview: () => void;
  /** Resolves true when Discord accepted every message. */
  postIngame: (limit: number) => Promise<boolean>;
}

async function getJson(url: string) {
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

async function send(url: string, method: 'POST' | 'DELETE' | 'PATCH', body: unknown) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

export const useCwlPlannerStore = create<PlannerState>((set, get) => ({
  seasons: [],
  seasonId: null,
  clanId: null,
  warSize: 15,
  roster: [],
  rounds: [],
  members: [],
  overrides: [],
  flags: [],
  optedOut: new Set(),
  groupClans: [],
  lineupHistory: [],
  ranking: undefined,
  ratingsAsOf: null,
  targeting: 'mirror',
  opponents: null,
  loading: true,
  savingTargeting: false,
  savingOverrideKey: null,
  savingFlagTag: null,
  toast: null,
  lineupPreview: null,
  loadingLineupPreview: false,
  postingLineup: false,
  ingamePreview: null,
  loadingIngamePreview: false,
  postingIngame: false,

  setToast: (toast) => set({ toast }),

  loadSeasons: async () => {
    const res = await fetch('/api/views/cwl/seasons').catch(() => null);
    const data = res?.ok ? await res.json() : [];
    set({ seasons: Array.isArray(data) ? (data as CWLSeason[]) : [] });
  },

  load: async (seasonId, clanId) => {
    set({ loading: true, seasonId, clanId });
    try {
      const params = new URLSearchParams({ season: seasonId, clan: clanId });
      const data = (await getJson(`/api/views/cwl/planner?${params}`)) as Omit<PlannerData, 'optedOut'> & { optedOut: string[]; opponents: OpponentData | null };
      set({ ...data, optedOut: new Set(data.optedOut), opponents: data.opponents ?? null, loading: false });
    } catch (err) {
      console.error('CWL planner load error:', err);
      set({ loading: false, toast: { message: 'Failed to load the planner', type: 'error' } });
    }
  },

  setOverride: async (roundNumber, playerTag, mode) => {
    const { seasonId, clanId } = get();
    if (!seasonId || !clanId) return;
    set({ savingOverrideKey: `${roundNumber}:${playerTag}` });
    try {
      if (mode === null) {
        await send('/api/cwl/overrides', 'DELETE', { seasonId, roundNumber, playerTag });
      } else {
        await send('/api/cwl/overrides', 'POST', { seasonId, clanId, roundNumber, playerTag, mode });
      }
      set((s) => {
        const rest = s.overrides.filter((o) => !(o.round_number === roundNumber && o.player_account_tag === playerTag));
        return {
          overrides: mode === null ? rest : [...rest, { round_number: roundNumber, player_account_tag: playerTag, mode, reason: null }],
        };
      });
    } catch (err) {
      set({ toast: { message: err instanceof Error ? err.message : 'Could not save the override', type: 'error' } });
    } finally {
      set({ savingOverrideKey: null });
    }
  },

  setFlag: async (playerTag, flag, on) => {
    set({ savingFlagTag: playerTag });
    try {
      await send('/api/cwl/flags', on ? 'POST' : 'DELETE', { playerTag, flag });
      set((s) => {
        const rest = s.flags.filter((f) => !(f.player_account_tag === playerTag && f.flag === flag));
        return { flags: on ? [...rest, { player_account_tag: playerTag, flag, reason: null }] : rest };
      });
    } catch (err) {
      set({ toast: { message: err instanceof Error ? err.message : 'Could not save the flag', type: 'error' } });
    } finally {
      set({ savingFlagTag: null });
    }
  },

  setTargeting: async (targeting) => {
    const { seasonId, clanId } = get();
    if (!seasonId || !clanId || get().targeting === targeting) return;
    set({ savingTargeting: true });
    try {
      const data = await send(`/api/cwl/seasons/${seasonId}/targeting`, 'PATCH', { clanId, targeting });
      set({ targeting: data.targeting });
    } catch (err) {
      set({ toast: { message: err instanceof Error ? err.message : 'Could not change how targets are assigned', type: 'error' } });
    } finally {
      set({ savingTargeting: false });
    }
  },

  loadLineupPreview: async (ping) => {
    const { seasonId, clanId } = get();
    if (!seasonId || !clanId) return;
    set({ loadingLineupPreview: true });
    try {
      const { preview } = await getJson(`/api/cwl/seasons/${seasonId}/post-lineup?clanId=${clanId}&ping=${ping ? 1 : 0}`);
      set({ lineupPreview: preview });
    } catch (err) {
      set({ toast: { message: err instanceof Error ? err.message : 'Could not build the lineup post', type: 'error' } });
    } finally {
      set({ loadingLineupPreview: false });
    }
  },

  clearLineupPreview: () => set({ lineupPreview: null }),

  postLineup: async (ping) => {
    const { seasonId, clanId } = get();
    if (!seasonId || !clanId) return false;
    set({ postingLineup: true });
    try {
      const { roundNumber, updated } = await send(`/api/cwl/seasons/${seasonId}/post-lineup`, 'POST', { clanId, ping });
      set({ toast: { message: `War ${roundNumber} lineup ${updated ? 'updated' : 'posted'} on Discord`, type: 'success' } });
      return true;
    } catch (err) {
      set({ toast: { message: err instanceof Error ? err.message : 'Posting failed', type: 'error' } });
      return false;
    } finally {
      set({ postingLineup: false });
    }
  },

  loadIngamePreview: async (limit) => {
    const { seasonId, clanId } = get();
    if (!seasonId || !clanId) return;
    set({ loadingIngamePreview: true });
    try {
      const { preview } = await getJson(`/api/cwl/seasons/${seasonId}/post-ingame?clanId=${clanId}&limit=${limit}`);
      set({ ingamePreview: preview });
    } catch (err) {
      set({ toast: { message: err instanceof Error ? err.message : 'Could not build the in-game messages', type: 'error' } });
    } finally {
      set({ loadingIngamePreview: false });
    }
  },

  clearIngamePreview: () => set({ ingamePreview: null }),

  postIngame: async (limit) => {
    const { seasonId, clanId } = get();
    if (!seasonId || !clanId) return false;
    set({ postingIngame: true });
    try {
      const { total, roundNumber } = await send(`/api/cwl/seasons/${seasonId}/post-ingame`, 'POST', { clanId, limit });
      set({ toast: { message: `War ${roundNumber}: ${total} in-game messages posted to the leadership channel`, type: 'success' } });
      return true;
    } catch (err) {
      set({ toast: { message: err instanceof Error ? err.message : 'Posting failed', type: 'error' } });
      return false;
    } finally {
      set({ postingIngame: false });
    }
  },
}));
