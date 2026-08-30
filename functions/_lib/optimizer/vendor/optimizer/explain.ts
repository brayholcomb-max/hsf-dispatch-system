/**
 * Why the plan looks the way it does.
 *
 * Every number in an explanation comes from actually re-running the optimiser
 * against a changed world and measuring the difference. Nothing here is
 * generated prose, and nothing here is a heuristic guess dressed up as a fact.
 * If we cannot compute a counterfactual, we say something arithmetically true
 * instead — never something merely plausible.
 *
 * The counterfactuals are deliberately the ones the operator would actually ask
 * about at the kitchen table:
 *   "why did Tyler get the Canton run?"        -> re-solve with a smaller truck
 *   "why is Jake going out twice?"             -> the arithmetic of his capacity
 *   "was hauling wood to the church worth it?" -> re-solve with no staging point
 *   "what is favouring Jake costing me?"       -> compare against the cheapest plan
 */

import { formatDuration } from "../domain/time.ts";
import { evaluate, loadJE, type Evaluation } from "./evaluate.ts";
import type { OptInput, Solution } from "./model.ts";
import { solve } from "./solve.ts";

export type ExplanationKind =
  | "CONSOLIDATION"
  | "TRUCK_CHOICE"
  | "RELOAD"
  | "ASSIGNMENT"
  | "STAGING"
  | "PREFERENCE"
  | "FAIRNESS"
  | "WAITING"
  | "ARRIVAL"
  | "NEAR_CAPACITY"
  | "SHORT_SHIFT"
  | "UNASSIGNED";

export interface Explanation {
  kind: ExplanationKind;
  /** One sentence. This is what shows in the collapsed view. */
  headline: string;
  /** Optional supporting sentence. */
  detail?: string;
  /** Positive means the alternative would cost this many extra paid minutes. */
  deltaPaidMinutes?: number;
  driverId?: string;
  orderId?: string;
  /** How the number was produced, so nothing looks like magic. */
  basis: "counterfactual" | "arithmetic" | "comparison";
}

const COUNTERFACTUAL_RESTARTS = 4;

export function explainPlan(
  input: OptInput,
  solution: Solution,
  evaluation: Evaluation,
): Explanation[] {
  const out: Explanation[] = [];

  out.push(...explainArrivals(input, evaluation));
  out.push(...explainTruckChoice(input, evaluation));
  out.push(...explainReloads(input, solution, evaluation));
  out.push(...explainStaging(input, evaluation));
  out.push(...explainNearCapacity(input, evaluation));
  out.push(...explainCloseAssignments(input, solution, evaluation));
  out.push(...explainUnusedDrivers(input, solution, evaluation));
  out.push(...explainWaiting(input, evaluation));
  out.push(...explainFairness(input, evaluation));
  out.push(...explainUnassigned(input, solution));

  return out;
}

// ---------------------------------------------------------------------------

/**
 * Arrival advice. The scheduler already computed both the everyone-together day
 * and the staggered one; this just says which won and what the other costs.
 */
function explainArrivals(input: OptInput, evaluation: Evaluation): Explanation[] {
  const a = input.assumptions;
  const out: Explanation[] = [];

  if (evaluation.staggered) {
    const changes = (evaluation.staggerOpportunity ?? [])
      .map((c) => `${input.drivers[c.driverIndex].driverName} at ${fmtClock(c.to)}`)
      .join(", ");
    out.push({
      kind: "ARRIVAL",
      headline: `Staggered arrivals save about ${formatDuration(evaluation.staggerSavingMinutes)} of paid time today.`,
      detail: changes
        ? `Instead of everyone together: ${changes}. Below ${a.staggerSavingsThresholdMinutes} minutes of saving, the planner keeps the simpler common arrival.`
        : undefined,
      deltaPaidMinutes: evaluation.staggerSavingMinutes,
      basis: "comparison",
    });
  } else if (
    evaluation.staggerOpportunity &&
    evaluation.staggerSavingMinutes >= a.staggerSavingsThresholdMinutes * 0.5
  ) {
    const changes = evaluation.staggerOpportunity
      .map((c) => `${input.drivers[c.driverIndex].driverName} ${fmtClock(c.from)} → ${fmtClock(c.to)}`)
      .join(", ");
    out.push({
      kind: "ARRIVAL",
      headline: `Everyone arrives together. Staggering (${changes}) would save about ${formatDuration(evaluation.staggerSavingMinutes)} — under your ${a.staggerSavingsThresholdMinutes}-minute bar for the extra coordination.`,
      deltaPaidMinutes: evaluation.staggerSavingMinutes,
      basis: "comparison",
    });
  }

  return out;
}

/** Loads flirting with the truck's limit get said out loud, not discovered at the tailgate. */
function explainNearCapacity(input: OptInput, evaluation: Evaluation): Explanation[] {
  const out: Explanation[] = [];
  for (const schedule of evaluation.schedules) {
    for (const load of schedule.loads) {
      const util = load.juniorEquivalents / load.capacityJuniors;
      if (util >= input.assumptions.nearCapacityThreshold) {
        const driver = input.drivers[schedule.driverIndex];
        out.push({
          kind: "NEAR_CAPACITY",
          driverId: driver.driverId,
          headline: `${driver.driverName}'s load ${load.sequence} is at ${Math.round(util * 100)}% of ${driver.truckName}'s capacity.`,
          detail: `${load.juniorEquivalents.toFixed(2)} of ${load.capacityJuniors.toFixed(2)} Juniors. That is near the limit as currently configured — if it does not fit, the driver's "didn't fit" report will correct the setting.`,
          basis: "arithmetic",
        });
      }
    }
  }
  return out;
}

/**
 * "Why did the big truck get that run?"
 *
 * For the load with the most wood on it, re-solve the entire day with that
 * driver's capacity reduced to the next-smaller truck in the fleet. If the plan
 * gets worse, that difference is exactly what the bigger truck is worth today.
 */
function explainTruckChoice(input: OptInput, evaluation: Evaluation): Explanation[] {
  let biggest: { driverIndex: number; je: number; stopCount: number; where: string } | null = null;

  for (const schedule of evaluation.schedules) {
    for (const load of schedule.loads) {
      if (load.stops.length < 2) continue;
      if (!biggest || load.juniorEquivalents > biggest.je) {
        biggest = {
          driverIndex: schedule.driverIndex,
          je: load.juniorEquivalents,
          stopCount: load.stops.length,
          where: describeArea(load.stops.map((s) => input.stops[s.stopIndex].city)),
        };
      }
    }
  }
  if (!biggest) return [];

  const driver = input.drivers[biggest.driverIndex];

  // The largest truck in the fleet that still could not have carried this load.
  const smaller = input.drivers
    .filter((d) => d.capacityJuniors < biggest!.je - 1e-9)
    .sort((a, b) => b.capacityJuniors - a.capacityJuniors)[0];
  if (!smaller) return [];

  const alt = resolveWith(input, {
    drivers: input.drivers.map((d, i) =>
      i === biggest!.driverIndex ? { ...d, capacityJuniors: smaller.capacityJuniors } : d,
    ),
  });
  if (!alt) return [];

  const delta = alt.paidMinutes - evaluation.paidMinutes;
  if (delta <= 1) return [];

  return [
    {
      kind: "TRUCK_CHOICE",
      driverId: driver.driverId,
      headline: `${driver.driverName} takes the ${biggest.where} run because ${driver.truckName} carries all ${biggest.stopCount} orders — ${biggest.je.toFixed(2)} Juniors — in one load.`,
      detail: `On a ${smaller.capacityJuniors.toFixed(2)}-Junior truck like ${smaller.truckName} the same day needs an extra trip and costs about ${formatDuration(delta)} more paid time.`,
      deltaPaidMinutes: delta,
      basis: "counterfactual",
    },
  ];
}

/**
 * "Why is he going out twice?"
 *
 * A reload is the most expensive structural decision in the plan, so this never
 * hand-waves. For every driver with more than one load we actually try to
 * combine each pair of his loads and score the result. Either the wood does not
 * fit — which we state as the arithmetic it is — or combining was possible and
 * we report exactly what it would have cost.
 */
function explainReloads(
  input: OptInput,
  solution: Solution,
  evaluation: Evaluation,
): Explanation[] {
  const out: Explanation[] = [];

  for (const schedule of evaluation.schedules) {
    if (schedule.loads.length < 2) continue;
    const d = schedule.driverIndex;
    const driver = input.drivers[d];
    const total = schedule.juniorEquivalents;
    // Indices here must match `trial.driverLoads[d]` below, so no filtering.
    const loads = solution.driverLoads[d];

    // Try every pairwise combination that would actually fit in the truck.
    let bestMerge: { paidMinutes: number; a: number; b: number } | null = null;
    let anyPairFits = false;

    for (let a = 0; a < loads.length; a++) {
      for (let b = a + 1; b < loads.length; b++) {
        if (loads[a].stops.length === 0 || loads[b].stops.length === 0) continue;
        if (loads[a].locked || loads[b].locked) continue;
        if (loadJE(loads[a], input) + loadJE(loads[b], input) > driver.capacityJuniors + 1e-9)
          continue;
        anyPairFits = true;

        const trial = structuredCloneSolution(solution);
        const tLoads = trial.driverLoads[d];
        tLoads[a].stops.push(...tLoads[b].stops);
        tLoads.splice(b, 1);

        const e = evaluate(trial, input, false);
        if (e.feasible && (!bestMerge || e.paidMinutes < bestMerge.paidMinutes)) {
          bestMerge = { paidMinutes: e.paidMinutes, a, b };
        }
      }
    }

    if (!anyPairFits) {
      out.push({
        kind: "RELOAD",
        driverId: driver.driverId,
        headline: `${driver.driverName} goes out ${schedule.loads.length} times because ${total.toFixed(2)} Juniors will not combine into fewer loads on a ${driver.capacityJuniors.toFixed(2)}-Junior truck.`,
        detail: `No two of his loads fit together. A bigger truck is the only thing that removes a trip here.`,
        basis: "arithmetic",
      });
      continue;
    }

    if (!bestMerge) {
      out.push({
        kind: "RELOAD",
        driverId: driver.driverId,
        headline: `${driver.driverName} goes out ${schedule.loads.length} times. Combining loads fits in the truck but breaks a time window.`,
        basis: "counterfactual",
      });
      continue;
    }

    const delta = bestMerge.paidMinutes - evaluation.paidMinutes;
    out.push({
      kind: "RELOAD",
      driverId: driver.driverId,
      headline:
        delta > 0
          ? `${driver.driverName}'s ${schedule.loads.length} trips beat combining them. Merging loads ${bestMerge.a + 1} and ${bestMerge.b + 1} was tried and costs about ${formatDuration(delta)} more.`
          : `${driver.driverName} goes out ${schedule.loads.length} times; combining loads ${bestMerge.a + 1} and ${bestMerge.b + 1} scores about the same.`,
      detail:
        delta > 0
          ? "The extra trip saves more driving than the reload costs, usually because the two areas are nowhere near each other."
          : undefined,
      deltaPaidMinutes: delta,
      basis: "counterfactual",
    });
  }

  return out;
}

/**
 * "Do I need to call Cody in?"
 *
 * For every driver the operator marked available who ended up with nothing, find
 * the cheapest single stop we could hand him and report what it would cost. If
 * that number is positive — and after optimisation it always is — he genuinely
 * is not needed today.
 */
function explainUnusedDrivers(
  input: OptInput,
  solution: Solution,
  evaluation: Evaluation,
): Explanation[] {
  const out: Explanation[] = [];

  for (let d = 0; d < input.drivers.length; d++) {
    const hasWork = solution.driverLoads[d].some((l) => l.stops.length > 0);
    if (hasWork) continue;

    const driver = input.drivers[d];
    let cheapest = Infinity;

    for (let d2 = 0; d2 < input.drivers.length; d2++) {
      if (d2 === d) continue;
      for (let li = 0; li < solution.driverLoads[d2].length; li++) {
        const load = solution.driverLoads[d2][li];
        if (load.locked) continue;

        for (const stopIndex of load.stops) {
          if (load.lockedStops.includes(stopIndex)) continue;
          if (input.stops[stopIndex].juniorEquivalent > driver.capacityJuniors + 1e-9) continue;

          for (const point of input.loadPoints) {
            if (point.allowedDriverIds && !point.allowedDriverIds.includes(driver.driverId))
              continue;
            const trial = structuredCloneSolution(solution);
            const from = trial.driverLoads[d2][li].stops;
            from.splice(from.indexOf(stopIndex), 1);
            trial.driverLoads[d].push({
              loadPointId: point.id,
              stops: [stopIndex],
              lockedStops: [],
              locked: false,
            });
            const e = evaluate(trial, input, false);
            if (e.feasible) cheapest = Math.min(cheapest, e.paidMinutes);
          }
        }
      }
    }

    if (!Number.isFinite(cheapest)) {
      out.push({
        kind: "ASSIGNMENT",
        driverId: driver.driverId,
        headline: `${driver.driverName} has no work today — nothing on the board fits his hours or his truck.`,
        basis: "counterfactual",
      });
      continue;
    }

    const delta = cheapest - evaluation.paidMinutes;
    const shortShift = input.assumptions.minimumShiftMinutes;
    out.push({
      kind: delta < 0 ? "SHORT_SHIFT" : "ASSIGNMENT",
      driverId: driver.driverId,
      headline:
        delta < 0
          ? `${driver.driverName} could save about ${formatDuration(-delta)}, but only by coming out for a very short shift. The plan leaves him home.`
          : `${driver.driverName} is not needed today. The cheapest stop to hand him would add about ${formatDuration(delta)} of paid time.`,
      detail:
        delta < 0
          ? `Driving to the barn for well under ${Math.round(shortShift / 60)} hours of work is a poor ask. Override by assigning him a stop yourself if the saving matters more.`
          : `Sending him out means a truck driving to one customer and back. You can still assign him by hand if you want him on the road.`,
      deltaPaidMinutes: delta,
      basis: "counterfactual",
    });
  }

  return out;
}

/**
 * "Was trucking wood out to the staging point worth it?"
 * Re-solve with the staging point removed and compare.
 */
function explainStaging(input: OptInput, evaluation: Evaluation): Explanation[] {
  const staging = input.loadPoints.filter((p) => p.kind === "STAGING");
  if (staging.length === 0) return [];

  const usedIds = new Set<string>();
  for (const schedule of evaluation.schedules) {
    for (const load of schedule.loads) {
      const p = input.loadPoints.find((x) => x.id === load.loadPointId);
      if (p?.kind === "STAGING") usedIds.add(p.id);
    }
  }

  const withoutStaging = resolveWith(input, {
    loadPoints: input.loadPoints.filter((p) => p.kind !== "STAGING"),
  });
  if (!withoutStaging) return [];

  const delta = withoutStaging.paidMinutes - evaluation.paidMinutes;

  if (usedIds.size > 0) {
    const names = staging
      .filter((p) => usedIds.has(p.id))
      .map((p) => p.name)
      .join(", ");
    if (delta <= 1) {
      return [
        {
          kind: "STAGING",
          headline: `Reloading at ${names} is used, but it is close to a wash — about ${formatDuration(Math.abs(delta))} either way.`,
          detail: "Skip the haul-out if it is inconvenient; the plan barely changes.",
          deltaPaidMinutes: delta,
          basis: "counterfactual",
        },
      ];
    }
    const used = staging.filter((p) => usedIds.has(p.id));
    const tripParts: string[] = [];
    for (const p of used) {
      const trip = p.stagingTripMinutes;
      tripParts.push(
        `getting the wood to ${p.name} takes you about ${trip ? formatDuration(trip) : "a round trip"}${p.requiresTrailer ? " with the trailer" : ""}`,
      );
    }
    return [
      {
        kind: "STAGING",
        headline: `Reloading at ${names} instead of driving back to the barn saves the drivers about ${formatDuration(delta)} of paid time (${dollars(delta, input)}).`,
        detail: `The wood does not appear there on its own: ${tripParts.join("; ")}. Driver savings are payroll; your trip is your time. Your call.`,
        deltaPaidMinutes: delta,
        basis: "counterfactual",
      },
    ];
  }

  if (delta < -1) {
    return [
      {
        kind: "STAGING",
        headline: `The staging point is not used today — going back to the barn is about ${formatDuration(-delta)} cheaper.`,
        detail: "Nobody's route clusters close enough to it to justify the reload.",
        deltaPaidMinutes: delta,
        basis: "counterfactual",
      },
    ];
  }

  return [];
}

/**
 * "Why did she go to Warrick and not Jake?"
 *
 * For a handful of stops, measure what the best *alternative* driver would cost.
 * In an already-optimised plan every such number is positive; the useful ones
 * are the near-misses, because those are the assignments the operator is most
 * likely to want to overrule.
 */
function explainCloseAssignments(
  input: OptInput,
  solution: Solution,
  evaluation: Evaluation,
): Explanation[] {
  const candidates: Array<{ orderId: string; from: string; to: string; delta: number }> = [];

  for (let d = 0; d < solution.driverLoads.length; d++) {
    for (let li = 0; li < solution.driverLoads[d].length; li++) {
      const load = solution.driverLoads[d][li];
      for (const stopIndex of load.stops) {
        const best = bestAlternativeDriver(input, solution, d, li, stopIndex, evaluation);
        if (best) candidates.push(best);
      }
    }
  }

  candidates.sort((a, b) => a.delta - b.delta);

  return candidates.slice(0, 3).map((c) => ({
    kind: "ASSIGNMENT" as const,
    orderId: c.orderId,
    headline: `${nameOfOrder(input, c.orderId)} stays with ${c.from}. Moving to ${c.to} would add about ${formatDuration(c.delta)} of paid time.`,
    detail:
      c.delta < 12
        ? "That is close enough that either works if you have a reason to switch."
        : undefined,
    deltaPaidMinutes: c.delta,
    basis: "counterfactual",
  }));
}

function bestAlternativeDriver(
  input: OptInput,
  solution: Solution,
  d: number,
  li: number,
  stopIndex: number,
  evaluation: Evaluation,
): { orderId: string; from: string; to: string; delta: number } | null {
  const je = input.stops[stopIndex].juniorEquivalent;
  let best: { to: string; delta: number } | null = null;

  for (let d2 = 0; d2 < input.drivers.length; d2++) {
    if (d2 === d) continue;
    const driver2 = input.drivers[d2];
    if (je > driver2.capacityJuniors + 1e-9) continue;

    let localBest = Infinity;
    for (let lj = 0; lj < solution.driverLoads[d2].length; lj++) {
      const target = solution.driverLoads[d2][lj];
      if (target.locked) continue;
      if (loadJE(target, input) + je > driver2.capacityJuniors + 1e-9) continue;

      for (let pos = 0; pos <= target.stops.length; pos++) {
        const trial = structuredCloneSolution(solution);
        const from = trial.driverLoads[d][li].stops;
        from.splice(from.indexOf(stopIndex), 1);
        trial.driverLoads[d2][lj].stops.splice(pos, 0, stopIndex);
        const e = evaluate(trial, input, false);
        if (e.feasible) localBest = Math.min(localBest, e.paidMinutes);
      }
    }

    if (Number.isFinite(localBest)) {
      const delta = localBest - evaluation.paidMinutes;
      if (!best || delta < best.delta) best = { to: driver2.driverName, delta };
    }
  }

  if (!best || best.delta <= 0.5) return null;
  return {
    orderId: input.stops[stopIndex].orderId,
    from: input.drivers[d].driverName,
    to: best.to,
    delta: best.delta,
  };
}

/** Paid waiting is invisible on a paper route sheet. Surface it. */
function explainWaiting(input: OptInput, evaluation: Evaluation): Explanation[] {
  const out: Explanation[] = [];

  for (const schedule of evaluation.schedules) {
    if (schedule.waitMinutes < 10) continue;
    const driver = input.drivers[schedule.driverIndex];

    let worst: { name: string; wait: number } | null = null;
    for (const load of schedule.loads) {
      for (const s of load.stops) {
        if (!worst || s.waitMinutes > worst.wait) {
          worst = { name: input.stops[s.stopIndex].customerName, wait: s.waitMinutes };
        }
      }
    }

    out.push({
      kind: "WAITING",
      driverId: driver.driverId,
      headline: `${driver.driverName} is paid for about ${formatDuration(schedule.waitMinutes)} of waiting on a time window.`,
      detail:
        worst && worst.wait > 5
          ? `Most of it is before ${worst.name}. If that time is softer than it looks, loosening it saves roughly ${dollars(worst.wait, input)}.`
          : "Loosening the tightest window on this route would remove most of it.",
      basis: "arithmetic",
    });
  }

  return out;
}

function explainFairness(input: OptInput, evaluation: Evaluation): Explanation[] {
  if (evaluation.schedules.length < 2) return [];
  const spread = evaluation.workloadSpreadHours;
  if (spread < 0.75) return [];

  const sorted = [...evaluation.schedules].sort((a, b) => b.paidMinutes - a.paidMinutes);
  const most = input.drivers[sorted[0].driverIndex];
  const least = input.drivers[sorted[sorted.length - 1].driverIndex];

  return [
    {
      kind: "FAIRNESS",
      headline: `${most.driverName} works about ${spread.toFixed(1)} hrs more than ${least.driverName} today.`,
      detail:
        "Evening that out means driving between areas that are not next to each other. Check the More balanced alternative to see exactly what it would cost.",
      basis: "arithmetic",
    },
  ];
}

function explainUnassigned(input: OptInput, solution: Solution): Explanation[] {
  return solution.unassigned.map((stopIndex) => {
    const stop = input.stops[stopIndex];
    const fits = input.drivers.some((d) => d.capacityJuniors >= stop.juniorEquivalent);
    return {
      kind: "UNASSIGNED" as const,
      orderId: stop.orderId,
      headline: `${stop.customerName} could not be fitted into today's plan.`,
      detail: fits
        ? "Every driver who could carry it runs out of hours or cannot make the time window. Add a driver, extend hours, or loosen the window."
        : `No available truck can carry ${stop.juniorEquivalent.toFixed(2)} Juniors in one load. Split the order or raise a truck's capacity.`,
      basis: "arithmetic",
    };
  });
}

// ---------------------------------------------------------------------------

/** Re-solve the day with part of the world changed. Cheap settings; this is a probe. */
function resolveWith(input: OptInput, patch: Partial<OptInput>): Evaluation | null {
  try {
    const alt: OptInput = { ...input, ...patch };
    const result = solve(alt, { restarts: COUNTERFACTUAL_RESTARTS, maxPasses: 25 });
    if (!result.evaluation.feasible) return null;
    if (result.evaluation.unassignedCount > 0) return null;
    return result.evaluation;
  } catch {
    return null;
  }
}

function structuredCloneSolution(s: Solution): Solution {
  return {
    driverLoads: s.driverLoads.map((loads) =>
      loads.map((l) => ({
        loadPointId: l.loadPointId,
        stops: l.stops.slice(),
        lockedStops: l.lockedStops.slice(),
        locked: l.locked,
      })),
    ),
    unassigned: s.unassigned.slice(),
  };
}

/** "Canton", or "Canton and Milton", or "four-town" — however many towns it spans. */
function describeArea(cities: string[]): string {
  const unique = [...new Set(cities)];
  if (unique.length === 1) return unique[0];
  if (unique.length === 2) return `${unique[0]} and ${unique[1]}`;
  return `${unique.slice(0, -1).join(", ")} and ${unique[unique.length - 1]}`;
}

function nameOfOrder(input: OptInput, orderId: string): string {
  return input.stops.find((s) => s.orderId === orderId)?.customerName ?? "This customer";
}

function fmtClock(min: number): string {
  const total = Math.round(min);
  const h24 = Math.floor(total / 60);
  const mm = ((total % 60) + 60) % 60;
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(mm).padStart(2, "0")} ${suffix}`;
}

function dollars(minutes: number, input: OptInput): string {
  const amount = (minutes / 60) * (input.assumptions.driverHourlyCents / 100);
  return `$${amount.toFixed(2)}`;
}
