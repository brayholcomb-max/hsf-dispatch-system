/**
 * Turning a set of assignments into an actual day.
 *
 * Three things make this harder than the previous version, and all three are
 * business realities rather than modelling taste:
 *
 *   1. The barn is shared. Drivers load each other's trucks in the morning, so
 *      one driver's departure depends on everyone else's arrival.
 *   2. Travel time depends on when you travel. A leg is priced at the moment the
 *      driver actually leaves, not at some average for the day.
 *   3. A driver does not always come back. Cash, checks, the shirt, the moisture
 *      meter and leftover wood normally bring him home, but that is a rule the
 *      operator can waive, and paid time ends differently when he does.
 *
 * Arrival times are chosen here too. The operational default is that everyone
 * shows up together, because that is the easiest thing to organise. We compute
 * that plan, then compute a staggered one, and only prefer the staggered version
 * when it saves enough paid time to be worth the extra phone calls.
 */

import type { Assumptions } from "../domain/assumptions.ts";
import { loadElapsedMinutes, loadWorkMinutes } from "../domain/cost.ts";
import {
  barnOrder as heuristicBarnOrder,
  LOADING_STRATEGIES,
  permutations,
  roundArrival,
  simulateBarn,
  simulateBarnWith,
  type BarnLoadRequest,
  type BarnSchedule,
  type LoadingStrategy,
  ReloadYard,
} from "./barn.ts";
import type { OptInput, OptLoadPoint, SolLoad, Solution } from "./model.ts";
import { countFits, countLoadJe } from "./count.ts";

export interface ScheduledStop {
  stopIndex: number;
  arrival: number;
  departure: number;
  serviceMinutes: number;
  waitMinutes: number;
  driveMinutes: number;
  miles: number;
  /** no-idle-1: when the driver could have been there with no wait (arrival minus the window wait). */
  readyAt?: number;
}

export interface ScheduledLoad {
  loadPointId: string;
  sequence: number;
  /** Position in the shared morning queue, or null for a reload. */
  barnQueuePosition: number | null;
  helperCount: number;
  loadStart: number;
  depart: number;
  returnAt: number;
  loadWorkMinutes: number;
  loadElapsedMinutes: number;
  travelToLoadPoint: number;
  juniorEquivalents: number;
  capacityJuniors: number;
  stops: ScheduledStop[];
}

export interface DriverSchedule {
  driverIndex: number;
  arriveBarn: number;
  /** When the driver's clock stops: barn departure, or wrap-up away from it. */
  end: number;
  paidMinutes: number;
  driveMinutes: number;
  serviceMinutes: number;
  /** Loading his own truck, plus startup and shutdown. */
  barnMinutes: number;
  /** At the barn on somebody else's truck. */
  helpingMinutes: number;
  /** Paid, doing nothing: waiting for a window to open. */
  waitMinutes: number;
  /**
   * IDLE (no-idle-1, owner 2026-11-07: "I do not want a driver to ever be waiting around"): the part of waitMinutes
   * spent parked for a CUSTOMER'S window to open. Not the reload queue, not a loading point's hours, not driving.
   */
  idleMinutes: number;
  /** The priced part: each wait's minutes past assumptions.idleGraceMinutes (a few minutes early is not idle). */
  idleOverGraceMinutes: number;
  /** Minutes of arrival before / after the window HSF told the customer (OptStop.toldStart/toldEnd). */
  toldEarlyMinutes: number;
  toldLateMinutes: number;
  /** live-dispatch-1: minutes short of the room the plan should leave before a window's end (30 / 45 / 60 for a 1st /
   *  2nd / 3rd-or-later stop, 60 right after a reload; assumptions.windowEndSlackMinutes). Priced, never a bound. */
  slackShortMinutes?: number;
  /** Minutes of arrival before / after a FLEXIBLE window (OptStop.flexStart/flexEnd: the website's 8-6). */
  flexEarlyMinutes: number;
  flexLateMinutes: number;
  miles: number;
  juniorEquivalents: number;
  softMissMinutes: number;
  returnToBarn: boolean;
  loads: ScheduledLoad[];
}

export interface Violation {
  kind:
    | "CAPACITY"
    | "HARD_WINDOW"
    | "DRIVER_END"
    | "MAX_HOURS"
    | "STAGING_SUPPLY"
    | "STAGING_DRIVER"
    | "SUPPLIER_MISUSE"
    /** The driver's final load cannot hold its own COUNT target (count.ts). */
    | "COUNT_TARGET";
  driverIndex: number;
  detail: string;
  /** COUNT_TARGET only: junior-equivalents the count target overruns the truck by. */
  excessJe?: number;
}

export interface DaySchedule {
  drivers: DriverSchedule[];
  violations: Violation[];
  feasible: boolean;
  /** True when arrivals were deliberately staggered. */
  staggered: boolean;
  /** Paid minutes saved by staggering, against the everyone-together plan. */
  staggerSavingMinutes: number;
  /** What a staggered plan would look like, when we chose not to use it. */
  staggerOpportunity: Array<{ driverIndex: number; from: number; to: number }> | null;
  barnOrder: number[];
  /** How the crew organises loading. Chosen by search on the detail path. */
  loadingStrategy: LoadingStrategy;
  /**
   * Result of the exhaustive order/strategy search, when it ran. `heuristicPaid`
   * is what the default heuristic would have cost — the honest measure of
   * whether searching was worth anything today.
   */
  barnSearch: { evaluated: number; heuristicPaid: number; bestPaid: number } | null;
}

const MAX_ARRIVAL_ITERATIONS = 4;
/* The loading-order rescue (see scheduleDay): only a timing violation can be fixed by loading in a
   different order, and only a small barn is worth trying every order for on the hot path. */
const MAX_RESCUE_BARN_TRUCKS = 3;
const RESCUABLE_BY_ORDER = new Set(["DRIVER_END", "HARD_WINDOW", "MAX_HOURS"]);

/* SEVERAL TRUCKS LOAD AT ONCE IN THE MORNING (barn-six-1, owner Sun 2026-11-23 night: "We can load multiple trucks at
 * the same time... all the guys have been doing that at the same time. We've been able to fit up to six in there, so
 * you need to remember that when you're doing planning.")
 *
 * The search scored every day with the morning POOLED: the whole crew on one truck at a time. On a six-truck morning
 * that is a sixth truck leaving about three loads after 8:00, when in the barn all six leave after about one. Only the
 * displayed plan's barn search tried PARALLEL, so the search itself never planned with it, and that search ran only
 * for 2-5 trucks. Now, whenever the barn has two or more positions and two or more trucks start there, every day the
 * search scores is also run with each driver loading his own truck (PARALLEL, never more at once than the positions,
 * barn.ts), arriving when his own route needs him (the staggered told times), and the cheaper feasible morning is kept.
 * With one position the day is planned exactly as before. `enabled` is the switch the tests compare against. */
export const MORNING_PARALLEL = { enabled: true };

export function scheduleDay(sol: Solution, input: OptInput, detail = true): DaySchedule {
  const a = input.assumptions;
  const violations: Violation[] = [];

  const active = activeDrivers(sol, input, violations);
  if (active.length === 0) {
    return {
      drivers: [],
      violations,
      feasible: violations.length === 0,
      staggered: false,
      staggerSavingMinutes: 0,
      staggerOpportunity: null,
      barnOrder: [],
      loadingStrategy: "POOLED",
      barnSearch: null,
    };
  }

  /* ONE DAY IS RUN ONCE PER SET OF ARRIVALS (planner-speed-2). runDay is a pure function of the
     arrival times when the barn uses its heuristic order, and the two policies below asked it the
     same question several times: both start from the same earliest arrivals, an iteration that
     converges is re-run as `final` with the arrivals it just ran, and an infeasible first pass is
     run again the same way. Measured on a 40-delivery day that was about four runs in ten. Keyed
     on the exact numbers, so a hit returns precisely what the repeat would have computed. */
  const runs: RunMemo = [];
  // --- everyone arrives together -----------------------------------------
  const common = solveArrivals(active, input, "common", undefined, runs);
  // --- everyone arrives when their own truck is ready ----------------------
  const staggered = solveArrivals(active, input, "staggered", undefined, runs);

  const commonPaid = totalPaid(common.drivers);
  const staggeredPaid = totalPaid(staggered.drivers);
  const saving = commonPaid - staggeredPaid;

  const differences = active
    .map((d) => ({
      driverIndex: d.driverIndex,
      from: common.drivers.find((x) => x.driverIndex === d.driverIndex)?.arriveBarn ?? 0,
      to: staggered.drivers.find((x) => x.driverIndex === d.driverIndex)?.arriveBarn ?? 0,
    }))
    .filter((x) => Math.abs(x.to - x.from) >= 1);

  const useStaggered =
    staggered.feasible && saving >= a.staggerSavingsThresholdMinutes && differences.length > 0;

  let chosen = useStaggered ? staggered : common;
  let chosenStaggered = useStaggered;

  const barnTrucks = active.filter((d) => d.firstLoadAtBarn).map((d) => d.driverIndex);
  const positions = Math.max(1, Math.floor(Number(a.reloadPositions) || 1));
  if (MORNING_PARALLEL.enabled && positions >= 2 && barnTrucks.length >= 2) {
    const parallel = solveArrivals(active, input, "staggered", { strategy: "PARALLEL" });
    if (parallel.feasible && (!chosen.feasible || totalPaid(parallel.drivers) < totalPaid(chosen.drivers) - 1e-6)) {
      chosen = parallel;
      const arrive = parallel.drivers.map((x) => x.arriveBarn);
      chosenStaggered = arrive.some((t) => Math.abs(t - arrive[0]) >= 1);
    }
  }

  /* A LOADING ORDER IS NOT A REASON TO REFUSE A DAY (ST1, 2026-09-27).

     The hot path loads trucks in the heuristic order (earliest deadline first). On 9/26 that put
     Conrad's 9–12 Junior first; Lowell — at the barn from 6:00 with a hard 12:40 finish — loaded
     after him and his route ran to 12:45. So the one plan that carried Conrad's two Juniors in ONE
     load was judged infeasible, and the search split them into two trips (a reload and 70 extra
     minutes) just to shorten the morning barn session. The exhaustive order search below only ever
     IMPROVED a day that was already feasible, so it never saw this.

     When the heuristic morning breaks the day and the barn holds a few trucks, the other loading
     orders are tried (pooled, the crew's usual way), each with the same arrival iteration, and the
     cheapest feasible morning is kept. Bounded: at most 3 trucks (5 alternative orders); a day that
     no order can save is refused exactly as before. */
  if (!chosen.feasible && barnTrucks.length >= 2 && barnTrucks.length <= MAX_RESCUE_BARN_TRUCKS &&
      chosen.violations.every((v) => RESCUABLE_BY_ORDER.has(v.kind)) &&
      !rescueCannotHelp(chosen, active, input)) {
    const heuristic = chosen.barnOrder.join(',');
    let rescued: ArrivalSolution | null = null;
    for (const order of permutations(barnTrucks)) {
      if (order.join(',') === heuristic) continue;
      const candidate = solveArrivals(active, input, "common", { order, strategy: "POOLED" });
      if (!candidate.feasible) continue;
      if (!rescued || totalPaid(candidate.drivers) < totalPaid(rescued.drivers) - 1e-6) rescued = candidate;
    }
    if (rescued) chosen = rescued;
  }

  // A staggered plan that is feasible and meaningfully better, but not adopted,
  // is still worth telling the operator about.
  const opportunity =
    !chosenStaggered && staggered.feasible && saving > 1 && differences.length > 0
      ? differences
      : null;

  // --- exhaustive loading-order and strategy search -------------------------
  //
  // The hot path above used the heuristic (deadline-first, pooled) because the
  // optimizer scores thousands of candidates. But once per DISPLAYED plan we
  // can afford the real question: across every loading order (≤5 drivers is at
  // most 120 permutations) and every strategy, which morning makes the whole
  // day cheapest? A "+15 minutes per stop" proxy should not decide a dispatch
  // decision that exact evaluation can settle in milliseconds.
  let finalChoice = chosen;
  let barnSearch: DaySchedule["barnSearch"] = null;

  const barnDriverCount = active.filter((d) => d.firstLoadAtBarn).length;
  if (detail && chosen.feasible && barnDriverCount >= 2 && barnDriverCount <= 5) {
    const arrivalsUsed = new Map<number, number>();
    for (const s of chosen.drivers) arrivalsUsed.set(s.driverIndex, s.arriveBarn);

    const barnIndices = active.filter((d) => d.firstLoadAtBarn).map((d) => d.driverIndex);
    const heuristicPaid = totalPaid(chosen.drivers);
    let bestPaid = heuristicPaid;
    let evaluated = 0;

    for (const order of permutations(barnIndices)) {
      for (const strategy of LOADING_STRATEGIES) {
        evaluated++;
        const candidate = runDay(active, input, arrivalsUsed, { order, strategy });
        if (!candidate.feasible) continue;
        const paid = totalPaid(candidate.drivers);
        if (paid < bestPaid - 1e-6) {
          bestPaid = paid;
          finalChoice = candidate;
        }
      }
    }

    barnSearch = { evaluated, heuristicPaid, bestPaid };
  } else if (MORNING_PARALLEL.enabled && detail && chosen.feasible && barnDriverCount > 5 && positions >= 2) {
    /* barn-six-1: six or more trucks is too many orders to try them all (720+), but every way of working the
       barn is still worth one look with the heuristic order. Only with two or more positions: SPLIT2 loads two
       trucks at once, and a one-position barn keeps the day it always had. */
    const arrivalsUsed = new Map<number, number>();
    for (const s of chosen.drivers) arrivalsUsed.set(s.driverIndex, s.arriveBarn);
    const heuristicPaid = totalPaid(chosen.drivers);
    let bestPaid = heuristicPaid;
    let evaluated = 0;
    for (const strategy of LOADING_STRATEGIES) {
      evaluated++;
      const candidate = runDay(active, input, arrivalsUsed, { order: chosen.barnOrder, strategy });
      if (!candidate.feasible) continue;
      const paid = totalPaid(candidate.drivers);
      if (paid < bestPaid - 1e-6) { bestPaid = paid; finalChoice = candidate; }
    }
    barnSearch = { evaluated, heuristicPaid, bestPaid };
  }

  return {
    drivers: finalChoice.drivers,
    violations: [...violations, ...finalChoice.violations],
    feasible: violations.length === 0 && finalChoice.feasible,
    staggered: chosenStaggered,
    staggerSavingMinutes: saving,
    staggerOpportunity: opportunity,
    barnOrder: finalChoice.barnOrder,
    loadingStrategy: finalChoice.strategy,
    barnSearch,
  };
}

// ---------------------------------------------------------------------------

interface ActiveDriver {
  driverIndex: number;
  loads: SolLoad[];
  firstLoadAtBarn: boolean;
}

/* A LOADING-ORDER RESCUE THAT CANNOT SUCCEED IS NOT RUN (plan-cpu-1, 2026-10-23).
 *
 * The rescue above tries every other morning loading order, each with its own arrival iteration, and
 * keeps one only if it makes the WHOLE day feasible. On a three-truck day the search scores mostly
 * infeasible candidates, so it ran on about four of every five days scored and cost six of every seven
 * runDay calls: production's 10/25 (13 deliveries, 3 trucks) spent ~2.0M explicit-order runs against
 * ~0.33M ordinary ones, and 92% of those rescues found nothing. That was the CPU that killed the plan.
 *
 * A rescue changes only the morning: the loading order and, through the arrival iteration, arrivals
 * that are never earlier than the earliest one. So a driver who breaks a promise or his hard end even
 * on the best morning any order could give him (he arrives at his earliest, his truck is loaded first
 * with every pair of hands, and nobody is ever ahead of him in the reload yard) breaks it on every
 * order, and the rescue cannot make the day feasible. Every quantity below is a lower bound on the
 * real schedule's, and every check is monotone in time, so this only ever skips a rescue that would
 * have returned nothing: the chosen schedule, and therefore the plan, is exactly what it was.
 *
 * Only on a matrix whose travel times do not depend on the hour (one bucket): with traffic buckets a
 * later departure can mean a shorter leg, and the bound would no longer hold. */
const RESCUE_BOUND_SLACK = 1e-3;
/** Tests turn the bound off to prove it changes no plan. Never written by product code. */
export const RESCUE_BOUND = { enabled: true };
/* How many days runDay simulated, by kind: a count (like evaluationCount), so a test can hold the work. */
/* barn-six-1: `parallel` is the PARALLEL morning on the heuristic order (MORNING_PARALLEL); `explicit` stays what it was,
   a day run on a loading order somebody chose (the rescue and the displayed plan's barn search). */
const runCounts = { heuristic: 0, explicit: 0, parallel: 0 };
export function scheduleRunCounts(): { heuristic: number; explicit: number; parallel: number } {
  return { heuristic: runCounts.heuristic, explicit: runCounts.explicit, parallel: runCounts.parallel };
}

function rescueCannotHelp(chosen: ArrivalSolution, active: ActiveDriver[], input: OptInput): boolean {
  if (!RESCUE_BOUND.enabled) return false;
  const m = input.matrix as { trafficAware?: boolean; buckets?: readonly number[] };
  if (m.trafficAware || (Array.isArray(m.buckets) && m.buckets.length > 1)) return false;
  const tried = new Set<number>();
  for (const v of chosen.violations) {
    if (v.kind !== "HARD_WINDOW" && v.kind !== "DRIVER_END") continue;
    if (tried.has(v.driverIndex)) continue;
    tried.add(v.driverIndex);
    const entry = active.find((x) => x.driverIndex === v.driverIndex);
    if (entry && !feasibleOnBestMorning(entry, input)) return true;
  }
  return false;
}

/** runDriver's timeline on the most favourable morning any loading order could give this driver. */
function feasibleOnBestMorning(entry: ActiveDriver, input: OptInput): boolean {
  const a = input.assumptions;
  const driver = input.drivers[entry.driverIndex];
  const home = pointById(input, input.homeBaseId);
  const eps = RESCUE_BOUND_SLACK;
  let t = Math.max(driver.availableStart, a.dayEarliestStartMin) + a.barnStartupMinutes + (Number(driver.extraStartupMinutes) || 0);
  let cursor = home.pointIndex;
  let firstExtraLeft = Number(driver.firstStopExtraMinutes) || 0;
  for (let li = 0; li < entry.loads.length; li++) {
    const load = entry.loads[li];
    const point = pointById(input, load.loadPointId);
    const work = loadWorkMinutes(loadJE(load, input), point);
    if (li === 0 && entry.firstLoadAtBarn) {
      /* Loading starts no earlier than he is ready, and no number of hands loads faster than the
         fastest the speed-up curve allows (it is linear in the clamped helper count, so an end is best). */
      t += Math.min(loadElapsedMinutes(work, 1, a), loadElapsedMinutes(work, a.loadingMaxHelpers, a));
    } else {
      t += input.matrix.minutes(cursor, point.pointIndex, t);
      if (point.availableFrom !== null && t < point.availableFrom) t = point.availableFrom;
      const elapsed = loadElapsedMinutes(work, li === 0 ? 1 : a.reloadHelpers, a);
      /* No wait in the yard: the real one can only start later. */
      if (point.availableTo !== null && t + elapsed > point.availableTo + 1e-6 + eps) return false;
      t += elapsed;
    }
    /* Nothing is proved from a number that is not one: the rescue runs as it always did. */
    if (!Number.isFinite(t)) return true;
    cursor = point.pointIndex;
    for (const stopIndex of load.stops) {
      const stop = input.stops[stopIndex];
      t += input.matrix.minutes(cursor, stop.pointIndex, t);
      if (!Number.isFinite(t)) return true;
      const svc0 = stop.serviceMinutes + firstExtraLeft;
      firstExtraLeft = 0;
      const fitted = fitIntoIntervals(stop.hardIntervals, t - eps, svc0);
      if (fitted === null) return false;
      t = Math.max(t - eps, fitted) + svc0;
      cursor = stop.pointIndex;
    }
  }
  let end: number;
  const lastDone = t;
  if (driver.returnToBarnRequired) end = t + input.matrix.minutes(cursor, home.pointIndex, t) + a.barnShutdownMinutes;
  else end = t + a.noReturnWrapUpMinutes;
  if (!Number.isFinite(end)) return true;
  /* day-recovery-1: a stated end measured at his LAST DELIVERY (the default) is checked there; the business ceiling at
     the barn as always. */
  if (driver.availableEndIsHard && driver.endMeasure !== "BACK_AT_BARN") {
    return !(lastDone > driver.availableEnd + 1e-6 + eps) && !(end > a.dayLatestReturnMin + 1e-6 + eps);
  }
  const hardEnd = driver.availableEndIsHard
    ? Math.min(driver.availableEnd, a.dayLatestReturnMin)
    : a.dayLatestReturnMin;
  return !(end > hardEnd + 1e-6 + eps);
}

function activeDrivers(sol: Solution, input: OptInput, violations: Violation[]): ActiveDriver[] {
  const out: ActiveDriver[] = [];

  for (let d = 0; d < input.drivers.length; d++) {
    const loads = sol.driverLoads[d].filter((l) => l.stops.length > 0);
    if (loads.length === 0) continue;

    const driver = input.drivers[d];

    /* THE 5% IS WOOD (5.0H.81E). The last load is counted to ceil(pieces x 1.05),
       and that target has to be on the truck. A final load whose deliveries fit
       but whose count does not is infeasible; solve() repartitions before
       scoring, so this only survives when no partition can help. */
    const finalLoad = loads[loads.length - 1];
    const finalItems = finalLoad.stops.map((s) => ({
      id: String(s), je: input.stops[s].juniorEquivalent,
      pieces: input.stops[s].pieces === undefined ? null : (input.stops[s].pieces as number | null),
    }));
    if (!countFits(finalItems, driver.capacityJuniors)) {
      violations.push({
        kind: "COUNT_TARGET",
        driverIndex: d,
        excessJe: Math.max(0, countLoadJe(finalItems) - driver.capacityJuniors),
        detail: `${driver.driverName}'s last load would need ${countLoadJe(finalItems).toFixed(2)} Juniors counted onto a ${driver.capacityJuniors.toFixed(2)} truck.`,
      });
    }

    for (const load of loads) {
      const je = loadJE(load, input);
      if (je > driver.capacityJuniors + 1e-9) {
        violations.push({
          kind: "CAPACITY",
          driverIndex: d,
          detail: `${driver.driverName}'s ${driver.truckName} would be loaded to ${je.toFixed(2)} Juniors against a ${driver.capacityJuniors.toFixed(2)} capacity.`,
        });
      }
      const point = pointById(input, load.loadPointId);

      // The supplier is where wood is bought, not where a delivery truck loads.
      if (point.kind === "SUPPLIER") {
        violations.push({
          kind: "SUPPLIER_MISUSE",
          driverIndex: d,
          detail: `${point.name} is a supplier pickup, not a driver load point. Wood goes supplier to barn on the trailer first.`,
        });
      }
      if (point.kind === "STAGING") {
        if (point.allowedDriverIds && !point.allowedDriverIds.includes(driver.driverId)) {
          violations.push({
            kind: "STAGING_DRIVER",
            driverIndex: d,
            detail: `${driver.driverName} is not on the approved list for ${point.name}.`,
          });
        }
      }
    }

    out.push({
      driverIndex: d,
      loads,
      /* A SECOND PART OF A DAY (HSF schedule-calendar-1) starts after the driver's break: its first load is an
         afternoon load at the barn, queued like any reload, never part of the pooled morning session. */
      firstLoadAtBarn: pointById(input, loads[0].loadPointId).isHomeBase && !driver.soloFirstLoad,
    });
  }

  // Staged wood is a shared budget across every driver who draws from it.
  const stagingUsed = new Map<string, number>();
  for (const entry of out) {
    for (const load of entry.loads) {
      const point = pointById(input, load.loadPointId);
      if (point.kind !== "STAGING") continue;
      stagingUsed.set(point.id, (stagingUsed.get(point.id) ?? 0) + loadJE(load, input));
    }
  }
  for (const [pointId, used] of stagingUsed) {
    const point = pointById(input, pointId);
    if (point.juniorsAvailable !== null && used > point.juniorsAvailable + 1e-9) {
      violations.push({
        kind: "STAGING_SUPPLY",
        driverIndex: -1,
        detail: `${point.name} has ${point.juniorsAvailable.toFixed(2)} Juniors staged but the plan draws ${used.toFixed(2)}.`,
      });
    }
  }

  return out;
}

interface ArrivalSolution {
  drivers: DriverSchedule[];
  violations: Violation[];
  feasible: boolean;
  barnOrder: number[];
  strategy: LoadingStrategy;
}

/**
 * Iterate to a set of arrival times.
 *
 * Both policies start from the earliest legal arrival and then push people later
 * until somebody's finish would slip. The difference is only whether the crew
 * moves together or individually. Iteration matters because a later arrival
 * means fewer hands on the earlier trucks, which pushes departures back, which
 * changes how late anyone can afford to be.
 */
type RunMemo = Array<{ arrivals: number[]; out: ArrivalSolution }>;

function solveArrivals(
  active: ActiveDriver[],
  input: OptInput,
  policy: "common" | "staggered",
  barnPlan?: { order?: number[]; strategy: LoadingStrategy },
  memo?: RunMemo,
): ArrivalSolution {
  const a = input.assumptions;
  /* The heuristic barn order is memoised across both policies (the caller's memo). An explicit order is a
     different day, so it gets a memo of its own for this one call (plan-cpu-1): runDay is a pure function of
     the arrivals and the order, and an order that is infeasible at the earliest arrivals used to be run a
     second time, unchanged, as `final`. */
  const runs: RunMemo | undefined = barnPlan ? [] : memo;
  const run = (arr: Map<number, number>): ArrivalSolution => {
    if (!runs) return runDay(active, input, arr, barnPlan);
    const key = active.map((d) => arr.get(d.driverIndex) as number);
    for (const m of runs) {
      let same = true;
      for (let i = 0; i < key.length; i++) if (m.arrivals[i] !== key[i]) { same = false; break; }
      if (same) return m.out;
    }
    const out = runDay(active, input, arr, barnPlan);
    runs.push({ arrivals: key, out });
    return out;
  };

  const arrivals = new Map<number, number>();
  for (const d of active) {
    arrivals.set(
      d.driverIndex,
      Math.max(input.drivers[d.driverIndex].availableStart, a.dayEarliestStartMin),
    );
  }

  let best: ArrivalSolution | null = null;

  for (let iteration = 0; iteration < MAX_ARRIVAL_ITERATIONS; iteration++) {
    const result = run(arrivals);
    if (!best || (result.feasible && totalPaid(result.drivers) < totalPaid(best.drivers))) {
      best = result;
    }
    if (!result.feasible) break;

    // How much later could each driver show up without finishing later?
    const latest = new Map<number, number>();
    for (const schedule of result.drivers) {
      const earliest = Math.max(
        input.drivers[schedule.driverIndex].availableStart,
        a.dayEarliestStartMin,
      );
      const slack = latestArrivalFor(schedule, input);
      latest.set(schedule.driverIndex, Math.max(earliest, roundArrival(slack, a)));
    }

    const next = new Map<number, number>();
    if (policy === "common") {
      // The whole crew shifts together, limited by whoever has the least slack.
      let shared = Infinity;
      for (const [, v] of latest) shared = Math.min(shared, v);
      for (const d of active) {
        const earliest = Math.max(
          input.drivers[d.driverIndex].availableStart,
          a.dayEarliestStartMin,
        );
        next.set(d.driverIndex, Math.max(earliest, Math.min(shared, latest.get(d.driverIndex)!)));
      }
    } else {
      for (const [k, v] of latest) next.set(k, v);
    }

    let changed = false;
    for (const [k, v] of next) {
      if (Math.abs((arrivals.get(k) ?? 0) - v) > 0.5) changed = true;
      arrivals.set(k, v);
    }
    if (!changed) break;
  }

  const final = run(arrivals);
  if (best && best.feasible && !final.feasible) return best;
  if (best && best.feasible && totalPaid(best.drivers) < totalPaid(final.drivers)) return best;
  return final;
}

/**
 * One full pass: load the trucks at the barn, then run everybody's route.
 */
function runDay(
  active: ActiveDriver[],
  input: OptInput,
  arrivals: Map<number, number>,
  barnPlan?: { order?: number[]; strategy: LoadingStrategy },
): ArrivalSolution {
  const a = input.assumptions;
  const violations: Violation[] = [];
  if (!barnPlan) runCounts.heuristic++; else if (barnPlan.order) runCounts.explicit++; else runCounts.parallel++;

  // --- morning barn session ------------------------------------------------
  const barnRequests: BarnLoadRequest[] = active
    .filter((d) => d.firstLoadAtBarn)
    .map((d) => {
      const point = pointById(input, d.loads[0].loadPointId);
      const je = loadJE(d.loads[0], input);
      return {
        driverIndex: d.driverIndex,
        workMinutes: loadWorkMinutes(je, point),
        earliestArrival: Math.max(
          input.drivers[d.driverIndex].availableStart,
          a.dayEarliestStartMin,
        ),
        urgency: earliestDeadline(d.loads, input),
        routeMinutes: roughRouteMinutes(d.loads, input),
        extraStartupMinutes: Number(input.drivers[d.driverIndex].extraStartupMinutes) || 0,
      };
    });

  const barn: BarnSchedule = barnPlan
    ? simulateBarnWith(barnRequests, arrivals, a, barnPlan.order ?? heuristicBarnOrder(barnRequests), barnPlan.strategy)
    : simulateBarn(barnRequests, arrivals, a);

  // --- each driver's route --------------------------------------------------
  const drivers: DriverSchedule[] = [];

  /* ONE barn, shared by everybody, for the whole day. */
  const yard = new ReloadYard(a.reloadPositions ?? 1);
  /* barn-six-1: a PARALLEL morning holds the same positions a reload needs, so its loads are booked first and a truck
     back early for a reload queues behind them. (POOLED and SPLIT2 mornings are booked as they always were: not.) */
  if (barn.strategy === "PARALLEL") {
    const morning = barn.order.slice().sort((x, y) => (barn.loadStart.get(x)! - barn.loadStart.get(y)!) || (x - y));
    for (const d of morning) {
      const start = barn.loadStart.get(d)!;
      yard.reserve(start, barn.depart.get(d)! - start);
    }
  }

  for (const entry of active) {
    const schedule = runDriver(entry, input, arrivals, barn, violations, yard);
    if (schedule) drivers.push(schedule);
  }

  return {
    drivers,
    violations,
    feasible: violations.length === 0,
    barnOrder: barn.order,
    strategy: barn.strategy,
  };
}

function runDriver(
  entry: ActiveDriver,
  input: OptInput,
  arrivals: Map<number, number>,
  barn: ReturnType<typeof simulateBarn>,
  violations: Violation[],
  yard: ReloadYard,
): DriverSchedule | null {
  const a = input.assumptions;
  const d = entry.driverIndex;
  const driver = input.drivers[d];
  const home = pointById(input, input.homeBaseId);

  const arriveBarn = arrivals.get(d) ?? Math.max(driver.availableStart, a.dayEarliestStartMin);

  const loads: ScheduledLoad[] = [];
  let drive = 0;
  let service = 0;
  /* A DRIVER ON HIS FIRST ROUTES (live-dispatch-1, Barrett 11/7: 91 min at the barn with a trainer, 73 at his first
     stop): extra barn minutes after the time he is told, and extra minutes at his first stop (OptDriver fields, set by
     the adapter from the trainee rule). Zero for everybody else. */
  const extraStartup = Number(driver.extraStartupMinutes) || 0;
  let firstStopExtraLeft = Number(driver.firstStopExtraMinutes) || 0;
  let barnMinutes = a.barnStartupMinutes + extraStartup;
  let wait = 0;
  let idle = 0;
  let idleOver = 0;
  const idleGrace = Number.isFinite(Number((a as { idleGraceMinutes?: number }).idleGraceMinutes))
    ? Number((a as { idleGraceMinutes?: number }).idleGraceMinutes) : 15;
  let toldEarly = 0;
  let toldLate = 0;
  let slackShort = 0;
  let stopOrdinal = 0;
  const slackRule = Array.isArray((a as { windowEndSlackMinutes?: number[] }).windowEndSlackMinutes)
    ? (a as { windowEndSlackMinutes?: number[] }).windowEndSlackMinutes as number[] : null;
  let flexEarly = 0;
  let flexLate = 0;
  let miles = 0;
  let softMiss = 0;

  let t = arriveBarn + a.barnStartupMinutes + extraStartup;
  let cursor = home.pointIndex;

  for (let li = 0; li < entry.loads.length; li++) {
    const load = entry.loads[li];
    const point = pointById(input, load.loadPointId);
    const je = loadJE(load, input);
    const work = loadWorkMinutes(je, point);

    let loadStart: number;
    let elapsed: number;
    let helpers: number;
    let travelToPoint = 0;
    let queuePosition: number | null = null;

    if (li === 0 && entry.firstLoadAtBarn) {
      // Handled by the shared morning session.
      loadStart = barn.loadStart.get(d) ?? t;
      elapsed = (barn.depart.get(d) ?? t) - loadStart;
      helpers = barn.helpers.get(d) ?? 1;
      queuePosition = barn.order.indexOf(d);
      t = barn.depart.get(d) ?? loadStart + elapsed;
    } else {
      travelToPoint = input.matrix.minutes(cursor, point.pointIndex, t);
      miles += input.matrix.miles(cursor, point.pointIndex);
      drive += travelToPoint;
      t += travelToPoint;

      if (point.availableFrom !== null && t < point.availableFrom) {
        wait += point.availableFrom - t;
        t = point.availableFrom;
      }

      helpers = li === 0 ? 1 : a.reloadHelpers;
      elapsed = loadElapsedMinutes(work, helpers, a);

      /* ARRIVE -> maybe WAIT -> LOAD -> DEPART.
         The barn can only load so many trucks at once. Before 5.0H.28 this line
         was `loadStart = t`, which let every truck that pulled in at 1:04 begin
         loading at 1:04. The wait is paid time and it moves every stop after
         it — which is exactly why it has to be here and not in a footnote. */
      const slot = yard.reserve(t, elapsed);
      loadStart = slot.start;
      if (slot.wait > 0) {
        wait += slot.wait;
        queuePosition = slot.queuedBehind;
      }
      t = loadStart;

      if (point.availableTo !== null && loadStart + elapsed > point.availableTo + 1e-6) {
        violations.push({
          kind: "HARD_WINDOW",
          driverIndex: d,
          detail: `${driver.driverName} cannot finish reloading at ${point.name} before it closes.`,
        });
        return null;
      }
      t += elapsed;
    }

    barnMinutes += elapsed;
    cursor = point.pointIndex;

    const scheduled: ScheduledLoad = {
      loadPointId: load.loadPointId,
      sequence: li + 1,
      barnQueuePosition: queuePosition,
      helperCount: helpers,
      loadStart,
      depart: t,
      returnAt: t,
      loadWorkMinutes: work,
      loadElapsedMinutes: elapsed,
      travelToLoadPoint: travelToPoint,
      juniorEquivalents: je,
      capacityJuniors: driver.capacityJuniors,
      stops: [],
    };

    for (const stopIndex of load.stops) {
      const stop = input.stops[stopIndex];
      const legMinutes = input.matrix.minutes(cursor, stop.pointIndex, t);
      const legMiles = input.matrix.miles(cursor, stop.pointIndex);
      drive += legMinutes;
      miles += legMiles;
      t += legMinutes;

      // Fit the arrival into the customer's feasible intervals. "9 to noon or
      // 3 to 6" is two intervals: arriving at 1:15 means waiting until 3, and
      // arriving after 6 means the route is infeasible.
      // THE WHOLE VISIT HAS TO FIT (5.0H.48B).
      //
      // This asked only whether the driver could ARRIVE inside the window. A
      // Junior takes 55 minutes, so an arrival at 9:55 for a customer promised
      // "8 to 10" was scheduled without complaint and the driver was still
      // unloading at 10:50 — fifty minutes past a promise the plan reported
      // zero violations against.
      //
      // HSF's rule, which _lib/commitments.mjs has enforced since the day it
      // was written: ARRIVE at or after the window opens AND BE FINISHED at or
      // before it closes. The advisory checker on the assignment board knew
      // that; the planner that actually builds the day did not, so the two
      // authorities disagreed and the optimistic one was the one drivers were
      // sent out on.
      const svc = stop.serviceMinutes + firstStopExtraLeft;
      firstStopExtraLeft = 0;
      const fitted = fitIntoIntervals(stop.hardIntervals, t, svc);
      if (fitted === null) {
        violations.push({
          kind: "HARD_WINDOW",
          driverIndex: d,
          detail: `${driver.driverName} cannot finish at ${stop.customerName} inside any acceptable window (the visit takes ${Math.round(stop.serviceMinutes)} minutes and the last window closes ${fmtMin(lastIntervalEnd(stop.hardIntervals))}).`,
        });
        return null;
      }
      const stopWait = fitted - t;
      wait += stopWait;
      idle += stopWait;
      if (stopWait > idleGrace) idleOver += stopWait - idleGrace;
      const readyAt = t;
      t = fitted;

      const arrival = t;
      t += svc;
      service += svc;
      softMiss += softMissMinutes(stop, arrival);
      if (stop.toldStart !== null && stop.toldStart !== undefined && arrival < stop.toldStart) toldEarly += stop.toldStart - arrival;
      if (stop.toldEnd !== null && stop.toldEnd !== undefined && arrival > stop.toldEnd) toldLate += arrival - stop.toldEnd;
      /* ROOM BEFORE THE WINDOW ENDS (live-dispatch-1, Mr. Mullingham 11/7: planned 16 min before his 4:30 end, 4th stop after a
         reload; the season's median day ends 30 min after plan, the 80th percentile 86). */
      stopOrdinal += 1;
      if (slackRule) {
        const hit = (stop.hardIntervals || []).find((iv) => arrival >= iv.start - 1e-6 && arrival <= iv.end + 1e-6);
        const end = stop.toldEnd !== null && stop.toldEnd !== undefined ? stop.toldEnd : (hit ? hit.end : null);
        if (end !== null && end !== undefined && arrival <= end) {
          const afterReload = li > 0 && scheduled.stops.length === 0;
          const need = afterReload ? slackRule[2] : slackRule[Math.min(stopOrdinal, 3) - 1];
          const room = end - arrival;
          if (Number.isFinite(need) && room < need) slackShort += need - room;
        }
      }
      /* Priced past the same short grace as idle: a few minutes either side of an all-day window is rounding (the ask
         is still listed on the plan, from the times). */
      if (stop.flexStart !== null && stop.flexStart !== undefined && arrival < stop.flexStart - idleGrace) flexEarly += stop.flexStart - idleGrace - arrival;
      if (stop.flexEnd !== null && stop.flexEnd !== undefined && arrival > stop.flexEnd + idleGrace) flexLate += arrival - stop.flexEnd - idleGrace;

      scheduled.stops.push({
        stopIndex,
        arrival,
        departure: t,
        serviceMinutes: svc,
        waitMinutes: stopWait,
        driveMinutes: legMinutes,
        miles: legMiles,
        readyAt,
      });

      cursor = stop.pointIndex;
    }

    scheduled.returnAt = t;
    loads.push(scheduled);
  }

  // --- getting home (or not) -------------------------------------------------
  const returnToBarn = driver.returnToBarnRequired;
  let end: number;
  /* His last delivery done: what a stated end measures unless he must be back at the barn by it (day-recovery-1). */
  const lastDeliveryDone = t;

  if (returnToBarn) {
    const legMinutes = input.matrix.minutes(cursor, home.pointIndex, t);
    drive += legMinutes;
    miles += input.matrix.miles(cursor, home.pointIndex);
    t += legMinutes;
    barnMinutes += a.barnShutdownMinutes;
    end = t + a.barnShutdownMinutes;
  } else {
    // Approved exception: the clock stops where he stands, after wrapping up.
    end = t + a.noReturnWrapUpMinutes;
    barnMinutes += a.noReturnWrapUpMinutes;
  }

  if (loads.length > 0) loads[loads.length - 1].returnAt = returnToBarn ? t : end;
  for (let i = 0; i < loads.length - 1; i++) loads[i].returnAt = loads[i + 1].loadStart;

  const paid = end - arriveBarn;

  /* AN ESTIMATE IS NOT A DEADLINE.

     `availableEnd` comes from `driver_availability.estimated_end`, and until
     5.0H.29 overrunning it by one minute was a hard violation. So "we expect
     you'll be done around five" failed the plan at 5:01 and the only repair
     was to write down a time nobody had agreed.

     A driver who has actually said "I have to leave at five" is a different
     fact, and `availableEndIsHard` carries it. The business ceiling
     (`dayLatestReturnMin`) is always hard — nobody is delivering firewood at
     midnight — but a soft end is costed rather than refused, so the optimizer
     still prefers to finish on time without pretending it must. */
  /* WHERE A STATED END IS MEASURED (day-recovery-1, owner 2026-11-08: "till 4" means his last delivery is done by 4 and
     he goes home). LAST_DELIVERY (the default): his own hard end against his last stop's finish, the business ceiling
     against his return as always. BACK_AT_BARN: both against his return, as before. */
  const atLastDelivery = !!driver.availableEndIsHard && driver.endMeasure !== "BACK_AT_BARN";
  if (atLastDelivery && lastDeliveryDone > driver.availableEnd + 1e-6) {
    violations.push({
      kind: "DRIVER_END",
      driverIndex: d,
      detail: `${driver.driverName} said his last delivery is done by ${fmtMin(driver.availableEnd)}, and this route has him delivering until ${fmtMin(lastDeliveryDone)}.`,
    });
  }
  const hardEnd = driver.availableEndIsHard && !atLastDelivery
    ? Math.min(driver.availableEnd, a.dayLatestReturnMin)
    : a.dayLatestReturnMin;
  if (end > hardEnd + 1e-6) {
    violations.push({
      kind: "DRIVER_END",
      driverIndex: d,
      detail: driver.availableEndIsHard && !atLastDelivery
        ? `${driver.driverName} said he has to finish by ${fmtMin(driver.availableEnd)}, and this route runs to ${fmtMin(end)}.`
        : `${driver.driverName} would not be finished until ${fmtMin(end)}, past ${fmtMin(hardEnd)}.`,
    });
  } else if (!driver.availableEndIsHard && end > driver.availableEnd + 1e-6) {
    /* Over the estimate but inside the business day: worth minimising, not
       worth refusing. Costed as soft time so the plan still prefers the
       driver's expected finish. */
    softMiss += end - driver.availableEnd;
  }
  if (driver.maxPaidMinutes !== null && paid > driver.maxPaidMinutes + 1e-6) {
    violations.push({
      kind: "MAX_HOURS",
      driverIndex: d,
      detail: `${driver.driverName} would be paid ${(paid / 60).toFixed(2)} hrs against a ${(driver.maxPaidMinutes / 60).toFixed(2)} hr limit.`,
    });
  }

  const helping = barn.helping.get(d) ?? 0;

  return {
    driverIndex: d,
    arriveBarn,
    end,
    paidMinutes: paid,
    driveMinutes: drive,
    serviceMinutes: service,
    barnMinutes,
    helpingMinutes: helping,
    waitMinutes: wait,
    idleMinutes: idle,
    idleOverGraceMinutes: idleOver,
    toldEarlyMinutes: toldEarly,
    toldLateMinutes: toldLate,
    slackShortMinutes: slackShort,
    flexEarlyMinutes: flexEarly,
    flexLateMinutes: flexLate,
    miles,
    juniorEquivalents: loads.reduce((n, l) => n + l.juniorEquivalents, 0),
    softMissMinutes: softMiss,
    returnToBarn,
    loads,
  };
}

/**
 * The latest this driver could reach the barn without finishing any later.
 *
 * Walks his day backwards from the end, pushing each activity as late as its own
 * window allows. Travel times are the ones the forward pass recorded — repricing
 * them for a shifted schedule would need another fixed-point solve for a
 * second-order effect, and the outer iteration already converges on the answer.
 */
function latestArrivalFor(schedule: DriverSchedule, input: OptInput): number {
  const a = input.assumptions;

  let latestFinish = schedule.end;
  // Undo the tail: either the drive home plus shutdown, or the wrap-up.
  if (schedule.returnToBarn) {
    const last = schedule.loads[schedule.loads.length - 1];
    const lastStop = last?.stops[last.stops.length - 1];
    const homeLeg = lastStop ? schedule.end - a.barnShutdownMinutes - lastStop.departure : 0;
    latestFinish = schedule.end - a.barnShutdownMinutes - homeLeg;
  } else {
    latestFinish = schedule.end - a.noReturnWrapUpMinutes;
  }

  for (let li = schedule.loads.length - 1; li >= 0; li--) {
    const load = schedule.loads[li];

    for (let si = load.stops.length - 1; si >= 0; si--) {
      const stop = load.stops[si];
      const spec = input.stops[stop.stopIndex];
      let start = latestFinish - stop.serviceMinutes;
      start = latestArrivalWithin(spec.hardIntervals, start, stop.serviceMinutes);
      latestFinish = start - stop.driveMinutes;
    }

    let loadStart = latestFinish - load.loadElapsedMinutes;
    const point = pointById(input, load.loadPointId);
    if (point.availableTo !== null) {
      loadStart = Math.min(loadStart, point.availableTo - load.loadElapsedMinutes);
    }
    if (point.availableFrom !== null && loadStart < point.availableFrom) {
      loadStart = point.availableFrom;
    }
    latestFinish = loadStart - load.travelToLoadPoint;
  }

  return latestFinish - a.barnStartupMinutes - (Number(input.drivers[schedule.driverIndex]?.extraStartupMinutes) || 0);
}

// ---------------------------------------------------------------------------

export function loadJE(load: SolLoad, input: OptInput): number {
  let je = 0;
  for (const s of load.stops) je += input.stops[s].juniorEquivalent;
  return je;
}

const pointIndexCache = new WeakMap<OptInput, Map<string, OptLoadPoint>>();

export function pointById(input: OptInput, id: string): OptLoadPoint {
  let index = pointIndexCache.get(input);
  if (!index) {
    index = new Map(input.loadPoints.map((p) => [p.id, p]));
    pointIndexCache.set(input, index);
  }
  const p = index.get(id);
  if (!p) throw new Error(`Unknown load point: ${id}`);
  return p;
}

function earliestDeadline(loads: SolLoad[], input: OptInput): number {
  let earliest = Infinity;
  for (const load of loads) {
    for (const s of load.stops) {
      const hardEnd = input.stops[s].hardEnd;
      if (hardEnd !== null && hardEnd < earliest) earliest = hardEnd;
    }
  }
  return earliest;
}

/** Cheap size proxy for queue ordering: service time plus stop count. */
function roughRouteMinutes(loads: SolLoad[], input: OptInput): number {
  let total = 0;
  for (const load of loads) {
    for (const s of load.stops) total += input.stops[s].serviceMinutes + 15;
  }
  return total;
}

function softMissMinutes(stop: OptInput["stops"][number], arrival: number): number {
  if (stop.softStart !== null && arrival < stop.softStart) return stop.softStart - arrival;
  if (stop.softEnd !== null && arrival > stop.softEnd) return arrival - stop.softEnd;
  return 0;
}

function totalPaid(drivers: DriverSchedule[]): number {
  return drivers.reduce((n, d) => n + d.paidMinutes, 0);
}

/**
 * Earliest feasible arrival at or after `t`, given a union of acceptable
 * intervals. Null when every interval has already closed.
 */
/**
 * Earliest arrival at or after `t` at which THE WHOLE VISIT still fits inside
 * one of the customer's windows. A window narrower than the visit itself can
 * never be kept, and says so by returning null rather than by scheduling a
 * driver into an overrun.
 */
export function fitIntoIntervals(
  intervals: Array<{ start: number; end: number }> | null,
  t: number,
  serviceMinutes = 0,
): number | null {
  if (!intervals || intervals.length === 0) return t;
  for (const iv of intervals) {
    const arrive = Math.max(t, iv.start);
    if (arrive + serviceMinutes <= iv.end + 1e-6) return arrive;
  }
  return null;
}

/**
 * Latest feasible arrival at or before `desired`. Used by the backward pass;
 * the forward pass has already proven feasibility, so a defensive clamp to the
 * first interval start is enough for the degenerate case.
 */
export function latestArrivalWithin(
  intervals: Array<{ start: number; end: number }> | null,
  desired: number,
  serviceMinutes = 0,
): number {
  if (!intervals || intervals.length === 0) return desired;
  for (let i = intervals.length - 1; i >= 0; i--) {
    const iv = intervals[i];
    // The latest arrival that still LEAVES inside the window, not the latest
    // that still enters it — the same containment the forward pass proved.
    if (iv.start <= desired + 1e-9) return Math.min(desired, iv.end - serviceMinutes);
  }
  return intervals[0].start;
}

function lastIntervalEnd(intervals: Array<{ start: number; end: number }> | null): number {
  if (!intervals || intervals.length === 0) return 0;
  return intervals[intervals.length - 1].end;
}

export function fmtMin(min: number): string {
  const total = Math.round(min);
  const h24 = Math.floor(total / 60);
  const mm = ((total % 60) + 60) % 60;
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(mm).padStart(2, "0")} ${suffix}`;
}
