'use client';

import { useMemo } from 'react';
import { useCwlPlannerStore } from '@/lib/stores/cwlPlannerStore';
import { buildPlannerInput, type PlannerSource } from '@/lib/cwl/plannerInput';
import { planSeason, type PlannerInput, type SeasonPlan } from '@/lib/cwl/planner';
import { nextWarGroups, type AttackGroupPlan } from '@/lib/cwl/attackGroups';
import { forecastGroup, type GroupForecast } from '@/lib/cwl/opponentForecast';

/**
 * Plan for a set of source rows, remembering the last result.
 *
 * Several components read the plan, and a 30v30 plan takes a few hundred milliseconds, so it is
 * cached against the identity of its inputs: every component gets the same object, and it is only
 * recomputed when a store mutation replaces one of the rows it was built from.
 */
interface Planned {
  input: PlannerInput;
  plan: SeasonPlan;
}

const planFor = (() => {
  let last: { src: PlannerSource; planned: Planned } | null = null;
  return (src: PlannerSource): Planned => {
    const keys = Object.keys(src) as (keyof PlannerSource)[];
    if (last && keys.every((k) => last!.src[k] === src[k])) return last.planned;
    const input = buildPlannerInput(src);
    const planned = { input, plan: planSeason(input) };
    last = { src, planned };
    return planned;
  };
})();

/**
 * The derived plan for the clan currently loaded in the planner store. Every input the server's plan
 * (the Discord post, `plannerLoad` → `buildPlannerInput`) reads must be passed here too, or the page
 * and the post plan differently — `PlannerSource` is spelled out field by field below for that reason.
 */
export function usePlan(): SeasonPlan {
  return usePlanned().plan;
}

/**
 * The next war's attack groups, when the clan assigns targets in groups of five and the opponent is
 * drawn; null otherwise (mirror hits, opponent unknown, or every war started). Derived from the same
 * plan and inputs as everything else on the page, exactly as the Discord post derives it.
 */
export function useAttackGroups(): AttackGroupPlan | null {
  const planned = usePlanned();
  const targeting = useCwlPlannerStore((s) => s.targeting);
  return useMemo(() => (targeting === 'groups' ? nextWarGroups(planned.input, planned.plan) : null), [planned, targeting]);
}

/**
 * The league group played out (opponentForecast.ts): standings, each clan's chance to go up or down,
 * and our open wars forecast from the plan — so a lineup change moves the win chance at once. Null
 * until the group's wars are stored.
 */
export function useGroupForecast(): GroupForecast | null {
  const planned = usePlanned();
  const opponents = useCwlPlannerStore((s) => s.opponents);
  return useMemo(() => (opponents ? forecastGroup(opponents, planned.input, planned.plan) : null), [planned, opponents]);
}

function usePlanned(): Planned {
  const warSize = useCwlPlannerStore((s) => s.warSize);
  const roster = useCwlPlannerStore((s) => s.roster);
  const rounds = useCwlPlannerStore((s) => s.rounds);
  const members = useCwlPlannerStore((s) => s.members);
  const overrides = useCwlPlannerStore((s) => s.overrides);
  const flags = useCwlPlannerStore((s) => s.flags);
  const optedOut = useCwlPlannerStore((s) => s.optedOut);
  const groupClans = useCwlPlannerStore((s) => s.groupClans);
  const lineupHistory = useCwlPlannerStore((s) => s.lineupHistory);
  const ranking = useCwlPlannerStore((s) => s.ranking);

  return useMemo(
    () =>
      planFor({
        warSize, roster, rounds, members, overrides, flags, optedOut, groupClans, lineupHistory, ranking,
        // Fails to compile if PlannerSource grows a field this hook does not pass (the clock excepted).
      } satisfies Record<Exclude<keyof PlannerSource, 'now'>, unknown>),
    [warSize, roster, rounds, members, overrides, flags, optedOut, groupClans, lineupHistory, ranking],
  );
}
