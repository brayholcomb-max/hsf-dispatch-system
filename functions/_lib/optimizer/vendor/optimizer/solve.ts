/**
 * The solver.
 *
 * At HSF's scale — a dozen or two orders, a handful of drivers — an exact solver
 * is unnecessary and a metaheuristic is plenty. What matters far more than the
 * last two percent of optimality is that the plan is *explainable* and that the
 * structure the operator cares about (how many times a truck goes back to the
 * barn) is a first-class move in the search rather than an accident of routing.
 *
 * Two phases:
 *
 *   1. Construction. Randomised regret insertion, restarted from several seeds.
 *      Regret-2 means we place the order that will hurt most if we wait, which
 *      handles the tightly-constrained stops before the flexible ones.
 *
 *   2. Local search. Best-improvement over a neighbourhood that deliberately
 *      mixes two scales:
 *        - stop-level: relocate, swap, or-opt, 2-opt within a load
 *        - load-level: merge two loads, move a whole load to another driver,
 *          swap loads between drivers, change a load's load point
 *      The load-level moves are the ones that delete a barn trip. Sequence
 *      polishing saves minutes; deleting a reload saves an hour.
 *
 * The search never enters infeasible space — every candidate is scored with the
 * real evaluator and rejected if it breaks a hard constraint. Anything that
 * cannot be placed at all lands in `unassigned` with a large penalty, so the
 * operator sees it rather than the optimiser quietly dropping it.
 */

import type { DriverPin } from "./model.ts";
import {
  cloneSolution,
  emptySolution,
  newLoad,
  pruneEmptyLoads,
  type OptInput,
  type SolLoad,
  type Solution,
} from "./model.ts";
import { evaluate, evaluationCount, INFEASIBLE_SCORE, scoreSolution, type Evaluation } from "./evaluate.ts";
import { repairFinalLoad, countTargetPieces, type BandItem } from "./count.ts";

export interface SolveOptions {
  restarts?: number;
  maxPasses?: number;
  seed?: number;
  /** Days the whole solve may score (see searchBudget). Infinity turns the budget off. */
  budget?: number;
  /** Days scored after which no NEW restart begins (plan-cpu-1: what the plan request has left). Restart 0
   *  always runs, and a restart that has begun runs exactly as it would have, so the search itself is the
   *  same one; there are only fewer restarts once the request's budget is spent. */
  restartCap?: number;
  /** planner-fit-1: false turns the rescue of a day that leaves somebody out off (tests compare). */
  rescue?: boolean;
}

/** Tests only: turn the rescue off everywhere to compare against the search alone. */
export const RESCUE = { enabled: true };

export interface SolveResult {
  solution: Solution;
  evaluation: Evaluation;
  /** Restart index that produced the winner — useful when tuning. */
  fromRestart: number;
  /** Where restarts began and ended, in days scored since the solve began (plan-cpu-1): the last restart
   *  that ran began at `lastRestartAt`; `capStoppedAt` is set when restartCap ended the solve there. A
   *  memoised answer is the answer for another cap exactly when that cap falls in the same gap. */
  lastRestartAt?: number;
  capStoppedAt?: number | null;
}

/* How many restarts a day is worth.
 *
 * A flat six was costing real money on small days. Measured against the exact
 * oracle in tests/backend/_oracle.mjs, six restarts sometimes stopped in a
 * local optimum that had activated a SECOND DRIVER for a load one truck could
 * carry — paying a whole extra shift's barn-and-travel overhead to deliver one
 * Junior. On a five-stop day that was 85 wasted paid minutes, about $23.
 *
 * The reason six was chosen was CPU budget, and that reasoning was sound for a
 * big day and wrong for a small one: a restart on a five-stop day costs about a
 * millisecond, and on a twenty-eight-stop day about two hundred. Spending the
 * same six either way under-searches exactly where searching is cheap.
 *
 * So the budget is the product instead: roughly constant total work, with the
 * configured optimizerRestarts as a FLOOR so no day ever gets less search than
 * it used to. Deterministic in problem size and nothing else — same day, same
 * restarts, same plan, which is what route provenance depends on. */
const RESTART_WORK_BUDGET = 1200;
const RESTART_CEILING = 48;

export function restartBudget(input: OptInput): number {
  const floor = input.assumptions.optimizerRestarts ?? 6;
  const work = Math.max(1, input.stops.length) * Math.max(1, input.drivers.length);
  return Math.max(floor, Math.min(RESTART_CEILING, Math.round(RESTART_WORK_BUDGET / work)));
}

/* HOW MUCH SEARCHING ONE DAY MAY DO, COUNTED IN DAYS SCORED (planner-speed-2, 2026-10-17).
 *
 * Nothing bounded the search. Every pass scored the whole neighbourhood — about N squared
 * candidates — before taking one step, a day needs about N steps, and each score walks every stop:
 * N to the fourth. Measured on one laptop core: 20 deliveries 3.9 s, 30 took 9 s, 40 took 44 s, 60
 * took 209 s. A Pages Function is killed at 30 s of CPU, and a plan request solves the day two to
 * four times, so HSF at three times today's volume would get no plan at all.
 *
 * So the search is given a budget, and it is a COUNT, never a clock. A clock would make the plan
 * depend on how busy the machine was, and the release gate needs the same day to give the same plan
 * every time it runs. evaluate() counts every day it scores; the budget is how many it may score in
 * one solve, scaled so the CPU it buys is about constant: a score costs about one unit per stop and
 * driver plus a fixed twenty (measured 0.3-0.4 us a unit from 10 to 60 deliveries), so the budget is
 * SEARCH_WORK_BUDGET of those units — about 2.5 s on the laptop the audit used.
 *
 * Sized so it does not bind on the days HSF has today. Up to about 28 deliveries on 8 drivers the
 * unbudgeted search fits inside it (20 deliveries x 6 drivers scored 179k days against a budget of
 * 435k), so those plans are the plans they always were — tests/backend/route-optimality,
 * oversubscription and the rest still see the search they were written against. Past that the
 * search runs budgeted (see `budgeted` in solve()): quality degrades — fewer restarts, a shorter
 * walk — instead of the request dying. Measured on the synthetic days in
 * scripts/planner-scale-bench.mjs: 60 deliveries x 10 drivers went from 205 s to about 3 s and served
 * 45 customers against 46. */
const SEARCH_WORK_BUDGET = 20_000_000;
/* A score's fixed cost (the morning barn, two arrival policies) is worth about twenty stops. */
const SCORE_FIXED_UNITS = 20;
const UNBUDGETED_SCORES_PER_N3 = 2.5;

export function searchBudget(input: OptInput): number {
  return Math.round(SEARCH_WORK_BUDGET / searchUnitCost(input));
}

/** What one scored day costs in the budget's work units (plan-cpu-1 meters a whole request in these). */
export function searchUnitCost(input: OptInput): number {
  return SCORE_FIXED_UNITS + input.stops.length + input.drivers.length;
}

/* A restart is only worth starting if it can search for a few times what building it cost; on a
   day the budget cannot cover, fewer restarts each get a real walk instead of every restart getting
   a construction and nothing else. */
const RESTART_COST_MULTIPLE = 4;
/* One restart may spend up to twice its even share, so a restart that converges early hands its
   unspent share on; the whole solve still stops at the budget. */
const RESTART_SHARE_CAP = 2;

/* ON A DAY THE BUDGET BINDS, A STEP DOES NOT WAIT FOR THE WHOLE NEIGHBOURHOOD. Best-improvement
   scores every candidate (thousands, on a 60-delivery day) to take one step; with a budget that buys
   a handful of steps. Once the day is too big for every restart (the signal that the budget binds),
   a pass takes the best improvement among the first BUDGET_SCAN_WINDOW candidates that contain one,
   starting each pass at the next driver so the walk does not keep re-reading driver 0's stops. A day
   that keeps every restart searches exactly as before. */
const BUDGET_SCAN_WINDOW = 400;

export interface SearchLimit {
  /** evaluationCount() at which the search must stop. */
  until: number;
  /** Candidates a pass reads before taking the best improvement it has (Infinity: all of them). */
  window: number;
}

/* EVERY DRIVER'S FINAL LOAD CAN HOLD ITS COUNT TARGET (5.0H.81E).
 *
 * Applied wherever load structure is reasserted, and before scoring, so the
 * restart that wins is the best day WITH the 5% on the truck. The partition
 * logic itself lives in count.ts, which the approval pagett also uses; this is
 * only the translation between solver loads and band items. Delivery order
 * never changes: a boundary moves earlier, or the reload that is actually needed
 * is added. A split-off final load starts at the home base; applyReloadPins,
 * which runs next, restores an Operator's reload point by load index.
 */
export function repairFinalLoads(sol: Solution, input: OptInput): void {
  const home = input.loadPoints.find((p) => p.isHomeBase) || input.loadPoints[0];
  for (let d = 0; d < sol.driverLoads.length; d++) {
    const driver = input.drivers[d];
    if (!driver) continue;
    /* FAST PATH: this runs on every neighbour the search scores. When the last
       non-empty load already holds its count (the ordinary case), nothing is
       built or copied. Measured: +29% on a 20-delivery day without it. */
    const all = sol.driverLoads[d];
    let lastIdx = all.length - 1;
    while (lastIdx >= 0 && all[lastIdx].stops.length === 0) lastIdx--;
    if (lastIdx < 0) continue;
    const lastStops = all[lastIdx].stops;
    let lastJe = 0, lastPieces = 0, piecesKnown = true;
    for (const s of lastStops) {
      const st = input.stops[s];
      lastJe += st.juniorEquivalent;
      const p = st.pieces;
      if (p === null || p === undefined || !Number.isFinite(Number(p))) piecesKnown = false;
      else lastPieces += Number(p);
    }
    const need = piecesKnown && lastPieces > 0
      ? lastJe * countTargetPieces(lastPieces) / lastPieces
      : lastJe * 1.05;
    if (need <= driver.capacityJuniors + 1e-9) continue;
    const loads = all.filter((l) => l.stops.length > 0);
    const bands: BandItem[][] = loads.map((l) => l.stops.map((s) => ({
      id: String(s),
      je: input.stops[s].juniorEquivalent,
      pieces: input.stops[s].pieces === undefined ? null : (input.stops[s].pieces as number | null),
    })));
    const repaired = repairFinalLoad(bands, driver.capacityJuniors, loads.map((l) => l.locked));
    const same = repaired.length === loads.length &&
      repaired.every((b, i) => b.length === loads[i].stops.length);
    if (same) continue;
    const pinned = new Set<number>();
    for (const l of loads) for (const s of l.lockedStops) pinned.add(s);
    sol.driverLoads[d] = repaired.map((band, i) => {
      const stops = band.map((it) => Number(it.id));
      const base = i < loads.length ? loads[i] : null;
      return {
        loadPointId: base ? base.loadPointId : (home ? home.id : loads[0].loadPointId),
        stops,
        lockedStops: stops.filter((s) => pinned.has(s)),
        locked: base ? base.locked : false,
      };
    });
  }
}

/* THE LAST RESORT FOR A COUNT THAT CANNOT FIT: take a customer off that load.
 *
 * After repartitioning, a final load that still cannot hold its count has no
 * arrangement on this truck that works. The biggest unpinned delivery on it goes
 * back to unassigned — the truthful state, and one the rescue pass may then
 * place on another truck or load where it does fit — and the check repeats. A
 * pinned stop is never removed; a day that only a pinned stop breaks stays
 * infeasible and is refused with its reason, as any other hard violation is.
 */
export function restoreCountFeasibility(sol: Solution, input: OptInput): void {
  for (let guard = 0; guard < input.stops.length + 1; guard++) {
    repairFinalLoads(sol, input);
    pruneEmptyLoads(sol);
    const e = evaluate(sol, input, false);
    const broken = e.violations.filter((v) => v.kind === "COUNT_TARGET");
    if (!broken.length) return;
    let removed = false;
    for (const v of broken) {
      const loads = sol.driverLoads[v.driverIndex].filter((l) => l.stops.length > 0);
      const last = loads[loads.length - 1];
      if (!last || last.locked) continue;
      const movable = last.stops.filter((s) => last.lockedStops.indexOf(s) === -1);
      if (!movable.length) continue;
      const biggest = movable.reduce((a, b) =>
        input.stops[b].juniorEquivalent > input.stops[a].juniorEquivalent ? b : a);
      last.stops.splice(last.stops.indexOf(biggest), 1);
      sol.unassigned.push(biggest);
      removed = true;
    }
    if (!removed) return;
  }
}

export function solve(input: OptInput, opts: SolveOptions = {}): SolveResult {
  const restarts = opts.restarts ?? restartBudget(input);
  const maxPasses = opts.maxPasses ?? 40;
  const seed = opts.seed ?? input.assumptions.optimizerSeed;
  const budget = opts.budget ?? searchBudget(input);
  const began = evaluationCount();
  /* How many restarts the budget can carry; decided once restart 0 has shown what building a day
     costs. Until then, all of them. */
  let planned = restarts;

  let best: Solution | null = null;
  let bestScore = INFEASIBLE_SCORE;
  let bestRestart = 0;
  /* WHAT LYLE ARRANGED, EVEN WHEN NO RESTART CAN MAKE IT WORK (5.0H.81D). A
     plan built from an Operator decision is only ever used to decide whether
     that decision is safe. If every restart is infeasible, falling back to the
     empty seed below would report every customer as unassigned — and the
     refusal would then describe a day nobody arranged. Keeping the arranged,
     infeasible solution lets evaluate() say which promise or truck it breaks. */
  const decided = !!((input.driverPins && input.driverPins.length) ||
    (input.sequencePins && input.sequencePins.length));
  let arranged: Solution | null = null;

  /* A day the budget cannot cover at the old pace is searched the budgeted way from the start:
     construction opens the crew first and reuses its insertion costs, and a pass takes the best of a
     window instead of the whole neighbourhood. The estimate is the measured shape of the unbudgeted
     search (about 2.5 N cubed scores a restart; 20 deliveries 18k, 30 63k, 40 254k), so a day that
     fits keeps exactly the search it always had. */
  const budgeted = Number.isFinite(budget) &&
    restarts * UNBUDGETED_SCORES_PER_N3 * Math.pow(Math.max(1, input.stops.length), 3) > budget;

  let lastRestartAt = 0;
  let capStoppedAt: number | null = null;
  for (let r = 0; r < restarts; r++) {
    /* Restart 0 always runs: a day must have a plan. Later ones only while the budget lasts. */
    if (r > 0 && (r >= planned || evaluationCount() - began >= budget)) break;
    if (r > 0 && opts.restartCap !== undefined && evaluationCount() - began >= opts.restartCap) {
      capStoppedAt = evaluationCount() - began;
      break;
    }
    lastRestartAt = evaluationCount() - began;
    const restartBegan = evaluationCount();
    const rng = mulberry32(seed + r * 7919);
    // First restart is greedy and deterministic; later ones add noise so the
    // search escapes the greedy basin.
    const noise = r === 0 ? 0 : 0.25 + 0.75 * rng();

    let sol = construct(input, rng, noise, budgeted ? seedDriverCount(input) : 0, budgeted);
    if (r === 0 && budgeted) {
      const built = Math.max(1, evaluationCount() - restartBegan);
      planned = Math.max(1, Math.min(restarts, Math.floor(budget / (built * RESTART_COST_MULTIPLE))));
    }
    applyDriverPins(sol, input);
    applySequencePins(sol, input);
    repairFinalLoads(sol, input);
    applyReloadPins(sol, input);
    applyFirstPins(sol, input);
    const limit: SearchLimit | undefined = Number.isFinite(budget) ? {
      until: Math.min(began + budget, restartBegan + Math.ceil(RESTART_SHARE_CAP * budget / planned)),
      window: budgeted ? BUDGET_SCAN_WINDOW : Infinity,
    } : undefined;
    sol = localSearch(sol, input, maxPasses, true, limit);
    /* The search cannot MOVE a pinned load (the neighbourhood skips it), but it
       can create, merge or reorder loads around one — so the pin is reasserted
       against the final structure and the candidate is scored as it will
       actually be flown. */
    applyDriverPins(sol, input);
    applySequencePins(sol, input);
    repairFinalLoads(sol, input);
    applyReloadPins(sol, input);
    /* Same reasoning for a stop the operator put first: resequencing within a
       load is always allowed (pinning fixes who delivers it, not the order), so
       the search is free to drift it off position 0. Reasserting HERE, before
       scoring, is what makes the best-of-restarts choice the best plan WITH the
       owner's decision rather than the best plan the decision was later forced
       onto. */
    applyFirstPins(sol, input);

    const s = scoreSolution(sol, input);
    if (decided && !arranged) arranged = sol;
    if (s < bestScore) {
      bestScore = s;
      best = sol;
      bestRestart = r;
    }
  }

  /* THE FALLBACK MUST ACCOUNT FOR EVERY STOP (5.0H.79F).

     If no restart produced a finite score, this returned the seed alone — and
     `seedSolution` builds on `emptySolution`, whose `unassigned` is []. So every
     stop the seed did not place disappeared: not on a route, not listed as
     unassigned, simply gone. Before operator pins existed no seed was ever
     passed and the same line returned an empty day that ALSO claimed nothing
     was left out; a "this customer first" pin made it reachable, and on a day with a
     customer promised 8 to 10 it quietly dropped that customer and reported the
     result as a saving of 117 minutes.

     A plan must say who it could not serve. Every stop the seed did not place
     is unassigned, which is the truth, and which every caller already knows how
     to explain to a person. */
  /* SOMEBODY LEFT OUT: THE RESCUE (planner-fit-1). See rescueUnassigned. It runs only when the request's
     budget can carry all of it (`restartCap`, plan-cpu-1), and it is all or nothing, so an answer remembered
     for one cap is the answer for every cap that would have run the same work (adapter.mjs fitsCap):
     `lastRestartAt` is moved to where the rescue's allowance ends when it ran, and `capStoppedAt` says where
     a cap stopped it when it did not. */
  if (best && best.unassigned.length > 0 && RESCUE.enabled && opts.rescue !== false) {
    const at = evaluationCount() - began;
    /* Inside the solve's own budget, never on top of it: a day the restarts already spent is not rescued. */
    const allowance = Math.min(rescueAllowance(input, budget), Number.isFinite(budget) ? Math.max(0, budget - at) : Infinity);
    if (allowance < RESCUE_MIN_EVALS) {
      /* nothing to spend: the plan is the search's */
    } else if (opts.restartCap !== undefined && at + allowance > opts.restartCap) {
      if (capStoppedAt === null) capStoppedAt = Math.max(at, at + allowance - 1);
    } else {
      const rescued = rescueUnassigned(best, input, allowance, seed);
      if (rescued !== best) {
        applyDriverPins(rescued, input);
        applySequencePins(rescued, input);
        repairFinalLoads(rescued, input);
        applyReloadPins(rescued, input);
        applyFirstPins(rescued, input);
        const s = scoreSolution(rescued, input);
        if (s < bestScore - 1e-9) { best = rescued; bestScore = s; }
      }
      lastRestartAt = Math.max(lastRestartAt, at + allowance - 1);
    }
  }

  /* THE MORE VALUABLE CUSTOMER TAKES THE PLACE (logistics-next-1). See valueSwap. */
  if (best && best.unassigned.length > 0 && VALUE_SWAP.enabled && opts.rescue !== false) {
    const swapped = valueSwap(best, input);
    if (swapped !== best) {
      const s = scoreSolution(swapped, input);
      if (s < bestScore - 1e-9) { best = swapped; bestScore = s; }
    }
  }

  let solution: Solution;
  if (best) {
    solution = best;
  } else if (arranged) {
    solution = arranged;
  } else {
    const fallback = seedSolution(input);
    solution = fallback.solution;
    solution.unassigned = input.stops.map((_, i) => i).filter((i) => !fallback.placed.has(i));
  }
  pruneEmptyLoads(solution);

  return {
    solution,
    evaluation: evaluate(solution, input, true),
    fromRestart: bestRestart,
    lastRestartAt,
    capStoppedAt,
  };
}

// ---------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------

/**
 * WHERE THE OPERATOR SAID THIS RELOAD HAPPENS.
 *
 * Applied after construction and after every accepted move, so it is an
 * INVARIANT of any solution this file returns rather than a preference the
 * search might drift away from. Cheap: a pin is at most one field write per
 * driver per pass, and days have a handful of loads.
 *
 * Load 1 is where the driver's day starts, so a pin on it is ignored — the
 * question "where does this reload happen" only has meaning from load 2 on.
 * A pin naming a load the day no longer has is ignored too; days shrink when
 * customers move, and a stale pin must not invent a load to hold it.
 */
export function applyReloadPins(sol: Solution, input: OptInput): void {
  const pins = input.reloadPins;
  if (!pins || pins.length === 0) return;
  for (const pin of pins) {
    if (!pin || pin.loadIndex < 2) continue;
    const d = input.drivers.findIndex((x) => x.driverId === pin.driverId);
    if (d < 0) continue;
    const load = sol.driverLoads[d] && sol.driverLoads[d][pin.loadIndex - 1];
    if (!load) continue;
    if (!input.loadPoints.some((p) => p.id === pin.loadPointId)) continue;
    load.loadPointId = pin.loadPointId;
  }
}

/**
 * THIS CUSTOMER FIRST, BECAUSE THE OPERATOR SAID SO (5.0H.79F).
 *
 * The caller seeds a first-pinned stop as a LOCKED stop on its driver's first
 * load, so construction packs everything else around it and the search can
 * never carry it to another load or another driver (canRemoveStop). What the
 * search CAN do is resequence within that load, because pinning a stop has
 * always meant who delivers it, not in what order — so position 0 is restored
 * here as an invariant, the same way applyReloadPins restores a load point.
 *
 * If the stop is somehow not on its driver's first load, it is moved there
 * rather than left wherever it drifted: a "first" that is actually third is the
 * one thing this must never quietly produce. Any capacity consequence is left
 * for evaluate() to report as a violation, which the caller turns into a
 * refusal — a pin is never allowed to overload a truck silently.
 *
 * A pin naming a stop the day no longer has is ignored, like a stale reload
 * pin: days shrink when customers move, and a pin must not invent a stop.
 */
export function applyFirstPins(sol: Solution, input: OptInput): void {
  const pins = input.firstPins;
  if (!pins || pins.length === 0) return;
  for (const pin of pins) {
    if (!pin || !pin.orderId) continue;
    const stopIndex = input.stops.findIndex((s) => s.orderId === pin.orderId);
    if (stopIndex < 0) continue;

    let holderD = -1;
    let holderL = -1;
    for (let d = 0; d < sol.driverLoads.length && holderD < 0; d++) {
      const loads = sol.driverLoads[d];
      for (let l = 0; l < loads.length; l++) {
        if (loads[l].stops.includes(stopIndex)) { holderD = d; holderL = l; break; }
      }
    }
    if (holderD < 0) continue; // unassigned: nothing to put first

    const loads = sol.driverLoads[holderD];
    const from = loads[holderL];
    from.stops = from.stops.filter((s) => s !== stopIndex);
    const wasLocked = from.lockedStops.includes(stopIndex);
    if (wasLocked) from.lockedStops = from.lockedStops.filter((s) => s !== stopIndex);

    const first = loads[0];
    first.stops.unshift(stopIndex);
    if (wasLocked || !first.lockedStops.includes(stopIndex)) first.lockedStops.push(stopIndex);
  }
  pruneEmptyLoads(sol);
}

/** Where a stop currently is, or null when it is unassigned. */
function holderOf(sol: Solution, stopIndex: number): { d: number; l: number } | null {
  for (let d = 0; d < sol.driverLoads.length; d++) {
    const loads = sol.driverLoads[d];
    for (let l = 0; l < loads.length; l++) {
      if (loads[l].stops.includes(stopIndex)) return { d, l };
    }
  }
  return null;
}

/**
 * THIS DELIVERY GOES WITH THIS DRIVER (5.0H.81D).
 *
 * The same shape of invariant as a first pin, for the Operator's other common
 * decision. The stop is taken from wherever construction or the search put it,
 * placed on the named driver at the cheapest feasible position, and locked to
 * that driver — which is exactly what `lockedStops` has always meant: it may be
 * resequenced and may move between that driver's own loads, and never to
 * anybody else.
 *
 * If nowhere on that driver's day is feasible, it is given a load of its own at
 * the end rather than silently left with the driver Lyle moved it away from.
 * evaluate() then reports what that breaks, and the caller turns it into a
 * refusal in words. A decision is never quietly not kept.
 *
 * Members of a sequence pin are driver pins too: an order is only meaningful
 * among the deliveries of the driver it is about.
 */
export function applyDriverPins(sol: Solution, input: OptInput): void {
  const pins: DriverPin[] = [];
  for (const p of input.driverPins || []) if (p && p.orderId && p.driverId) pins.push(p);
  for (const g of input.sequencePins || []) {
    if (!g || !g.driverId) continue;
    for (const orderId of g.orderIds || []) pins.push({ orderId, driverId: g.driverId });
  }
  if (pins.length === 0) return;

  /* TWO PHASES, SO THE ORDER LYLE PINNED IN CANNOT MATTER (ST1, OS1 B5.2).

     Placing pins one at a time judged each insertion against an in-between day: a stop pinned to
     Lowell was tried while two stops a LATER pin would move off him still sat on his truck, found no
     room, and was given a load of its own (a reload) — or the day was refused — depending purely on
     the order the pins were made in. Now:

       1. every pinned stop that is not already with its driver is taken off the day first, so no
          pin is ever judged against a stop another pin is about to move;
       2. they are put back most-constrained first — the narrowest promised window, then the bigger
          load, then the delivery id — each at the cheapest place on ITS driver's day.

     A stop already with the driver it is pinned to stays exactly where it is (and is locked). */
  const resolved: { stopIndex: number; d: number }[] = [];
  const seen = new Set<number>();
  for (const pin of pins) {
    const stopIndex = input.stops.findIndex((s) => s.orderId === pin.orderId);
    const d = input.drivers.findIndex((x) => x.driverId === pin.driverId);
    if (stopIndex < 0 || d < 0) continue; // not on the day, or that driver is not driving it
    if (seen.has(stopIndex)) continue;
    seen.add(stopIndex);
    resolved.push({ stopIndex, d });
  }
  const toPlace: { stopIndex: number; d: number }[] = [];
  for (const r of resolved) {
    const here = holderOf(sol, r.stopIndex);
    if (here && here.d === r.d) {
      const load = sol.driverLoads[r.d][here.l];
      if (!load.lockedStops.includes(r.stopIndex)) load.lockedStops.push(r.stopIndex);
      continue;
    }
    if (here) {
      const from = sol.driverLoads[here.d][here.l];
      if (from.locked) continue; // a wholesale-pinned load is a prior, stronger decision
      from.stops = from.stops.filter((s) => s !== r.stopIndex);
      from.lockedStops = from.lockedStops.filter((s) => s !== r.stopIndex);
    } else {
      sol.unassigned = sol.unassigned.filter((s) => s !== r.stopIndex);
    }
    toPlace.push(r);
  }
  pruneEmptyLoads(sol);
  const span = (i: number): number => {
    const st = input.stops[i];
    const ivs = st.hardIntervals && st.hardIntervals.length ? st.hardIntervals
      : (st.hardStart !== null && st.hardEnd !== null ? [{ start: st.hardStart, end: st.hardEnd }] : []);
    return ivs.length ? ivs.reduce((n, iv) => n + Math.max(0, iv.end - iv.start), 0) : 24 * 60;
  };
  toPlace.sort((x, y) => (span(x.stopIndex) - span(y.stopIndex)) ||
    (input.stops[y.stopIndex].juniorEquivalent - input.stops[x.stopIndex].juniorEquivalent) ||
    (input.stops[x.stopIndex].orderId < input.stops[y.stopIndex].orderId ? -1 : 1));

  for (const { stopIndex, d } of toPlace) {
    const options = rankInsertions(sol, input, stopIndex, 100000).filter((o) => o.driver === d);
    if (options.length > 0) {
      applyPlacement(sol, options[0], stopIndex);
    } else {
      sol.driverLoads[d].push({ ...newLoad(input.homeBaseId), stops: [stopIndex] });
    }
    const now = holderOf(sol, stopIndex);
    if (now) {
      const load = sol.driverLoads[now.d][now.l];
      if (!load.lockedStops.includes(stopIndex)) load.lockedStops.push(stopIndex);
    }
  }
  pruneEmptyLoads(sol);
}

/**
 * THIS DRIVER'S DELIVERIES IN THE ORDER THE OPERATOR ARRANGED (5.0H.81D).
 *
 * Reasserted after construction and again after the search, before scoring,
 * for the reason applyFirstPins gives: resequencing within a load is always
 * allowed, so the search may drift a stop out of the arranged order, and the
 * best-of-restarts choice must be the best plan WITH Lyle's order rather than a
 * better plan his order was later forced onto.
 *
 * Relative order only. The arranged deliveries take the positions they already
 * hold in the driver's day, in Lyle's order; everything else keeps its place.
 *
 * THE LOADS ARE RECOMPUTED, NEVER TRUSTED. A new order changes what is on the
 * truck when, so the day is re-split into contiguous loads by capacity in the
 * new order. For a fixed sequence that is the fewest trips back to the barn
 * there can be, and it is what makes "one more reload" a consequence HSF
 * reports rather than something Lyle has to work out.
 */
export function applySequencePins(sol: Solution, input: OptInput): void {
  const groups = input.sequencePins;
  if (!groups || groups.length === 0) return;
  for (const g of groups) {
    if (!g || !g.driverId) continue;
    const d = input.drivers.findIndex((x) => x.driverId === g.driverId);
    if (d < 0) continue;
    const loads = sol.driverLoads[d];
    if (loads.some((l) => l.locked)) continue;

    const flat: number[] = [];
    for (const l of loads) flat.push(...l.stops);
    const wanted = (g.orderIds || [])
      .map((o) => input.stops.findIndex((s) => s.orderId === o))
      .filter((i) => i >= 0 && flat.includes(i));
    if (wanted.length < 2) continue;

    const slots: number[] = [];
    flat.forEach((s, i) => { if (wanted.includes(s)) slots.push(i); });
    const ordered = flat.slice();
    slots.forEach((slot, k) => { ordered[slot] = wanted[k]; });
    if (ordered.every((s, i) => s === flat[i])) continue;

    const lockedSet = new Set<number>();
    for (const l of loads) for (const s of l.lockedStops) lockedSet.add(s);
    const firstPoint = loads.length ? loads[0].loadPointId : input.homeBaseId;
    const cap = input.drivers[d].capacityJuniors;

    const rebuilt: SolLoad[] = [];
    let current: SolLoad | null = null;
    let weight = 0;
    for (const s of ordered) {
      const je = input.stops[s].juniorEquivalent;
      if (!current || (current.stops.length > 0 && weight + je > cap + 1e-9)) {
        current = newLoad(rebuilt.length === 0 ? firstPoint : input.homeBaseId);
        rebuilt.push(current);
        weight = 0;
      }
      current.stops.push(s);
      weight += je;
      if (lockedSet.has(s)) current.lockedStops.push(s);
    }
    sol.driverLoads[d] = rebuilt;
  }
  pruneEmptyLoads(sol);
}

/** True when the search is free to move this load somewhere else. */
function loadPointIsPinned(input: OptInput, driverIndex: number, loadIndex: number): boolean {
  const pins = input.reloadPins;
  if (!pins || pins.length === 0) return false;
  const driverId = input.drivers[driverIndex] && input.drivers[driverIndex].driverId;
  return pins.some((p) => p && p.driverId === driverId && p.loadIndex === loadIndex + 1);
}

/** Place everything the operator has pinned. Those decisions are not negotiable. */
export function seedSolution(input: OptInput): { solution: Solution; placed: Set<number> } {
  const sol = emptySolution(input.drivers.length);
  const placed = new Set<number>();
  if (!input.seed || input.seed.length === 0) return { solution: sol, placed };

  const orderIndex = new Map(input.stops.map((s, i) => [s.orderId, i]));
  const driverIndex = new Map(input.drivers.map((d, i) => [d.driverId, i]));

  for (const seedLoad of input.seed) {
    const d = driverIndex.get(seedLoad.driverId);
    if (d === undefined) continue; // driver no longer available today

    const keepAll = seedLoad.locked;
    const stops: number[] = [];
    const locks: number[] = [];

    for (const s of seedLoad.stops) {
      const idx = orderIndex.get(s.orderId);
      if (idx === undefined) continue; // order was removed from the day
      if (keepAll || s.locked) {
        stops.push(idx);
        placed.add(idx);
        if (s.locked || keepAll) locks.push(idx);
      }
    }

    if (stops.length === 0) continue;

    sol.driverLoads[d].push({
      loadPointId: seedLoad.loadPointId,
      stops,
      lockedStops: locks,
      locked: seedLoad.locked,
    });
  }

  return { solution: sol, placed };
}

/* HOW MANY DRIVERS A BIG DAY OPENS BEFORE THE GREEDY BEGINS (planner-speed-2).
 *
 * Cheapest insertion never opens a driver while an existing one can take the stop: a new shift
 * costs its barn time, its drive out and the short-shift penalty. On a 60-delivery day that packed
 * three drivers until their reloads queued past their customers' windows, after which no stop fit
 * anywhere — 41 customers unassigned before the search began, and the unbudgeted search spent 200 s
 * of CPU walking out of it. So when the budget binds, construction first gives each of the drivers
 * the wood needs (total junior-equivalents over two loads a truck, the ordinary Saturday) one
 * delivery: the most urgent promise first, then the farthest out. The search can still send any of
 * them home. Days that keep every restart never come here. */
function seedDriverCount(input: OptInput): number {
  let je = 0;
  for (const st of input.stops) je += st.juniorEquivalent;
  let cap = 0;
  for (const d of input.drivers) cap += d.capacityJuniors;
  const avg = input.drivers.length ? cap / input.drivers.length : 0;
  if (!(avg > 0)) return 0;
  return Math.min(input.drivers.length, Math.ceil(je / (avg * 2)));
}

function construct(input: OptInput, rng: () => number, noise: number, seedDrivers = 0, reuse = false): Solution {
  const { solution, placed } = seedSolution(input);
  const pending = new Set<number>();
  for (let i = 0; i < input.stops.length; i++) if (!placed.has(i)) pending.add(i);

  if (seedDrivers > 0) {
    const home = input.loadPoints.find((p) => p.isHomeBase) || input.loadPoints[0];
    const homeIndex = home ? home.pointIndex : 0;
    const due = (i: number) => {
      const e = input.stops[i].hardEnd;
      return e === null || e === undefined ? Infinity : e;
    };
    const out = (i: number) => input.matrix.minutes(homeIndex, input.stops[i].pointIndex, 8 * 60);
    const order = [...pending].sort((x, y) => (due(x) - due(y)) || (out(y) - out(x)) || (x - y));
    let opened = 0;
    for (let d = 0; d < input.drivers.length && opened < seedDrivers; d++) {
      if (solution.driverLoads[d].length > 0) { opened++; continue; }
      if (!home || !loadPointAllowsDriver(home, input.drivers[d].driverId)) continue;
      for (const stopIndex of order) {
        if (!pending.has(stopIndex)) continue;
        if (input.stops[stopIndex].juniorEquivalent > input.drivers[d].capacityJuniors + 1e-9) continue;
        solution.driverLoads[d].push({ ...newLoad(home.id), stops: [stopIndex] });
        if (Number.isFinite(scoreWithRepair(solution, input, 0))) {
          pending.delete(stopIndex);
          opened++;
          break;
        }
        solution.driverLoads[d].pop();
      }
    }
  }

  if (reuse) return constructReusing(input, rng, noise, solution, pending);

  while (pending.size > 0) {
    let chosen = -1;
    let chosenPlacement: Placement | null = null;
    let chosenRegret = -Infinity;

    /* The day being inserted into is the same for every pending stop this round, so its score is
       taken once rather than once per stop (planner-speed-2; identical result). */
    const base = softScore(solution, input, 0).score;
    for (const stopIndex of pending) {
      const options = rankInsertions(solution, input, stopIndex, 3, 0, base);
      if (options.length === 0) continue;

      const best = options[0];
      const second = options[1];
      // Regret-2: how much worse off we are if we do not place this one now.
      const regret = second ? second.delta - best.delta : LARGE_REGRET;
      const jittered = regret * (1 + noise * (rng() - 0.5));

      if (jittered > chosenRegret) {
        chosenRegret = jittered;
        chosen = stopIndex;
        // GRASP-style: on noisy restarts, sometimes take the second- or
        // third-best placement instead of the best. Pure greedy placement sent
        // every restart into the same basin — ties between drivers always broke
        // the same way, and some two-move improvements (move BOTH stops to the
        // other driver) are invisible to single-move local search. Diversifying
        // the construction is what lets best-of-restarts actually differ.
        chosenPlacement = best;
        if (noise > 0 && options.length > 1 && rng() < 0.35 * noise) {
          chosenPlacement = options[1 + Math.floor(rng() * (options.length - 1))];
        }
      }
    }

    if (chosen < 0 || !chosenPlacement) break; // nothing else can be placed
    applyPlacement(solution, chosenPlacement, chosen, input);
    pending.delete(chosen);
  }

  solution.unassigned = [...pending];
  return solution;
}

const LARGE_REGRET = 1e6;

/* REGRET INSERTION THAT REMEMBERS WHAT IT ALREADY PRICED (planner-speed-2; budgeted days only).
 *
 * The plain loop re-prices every waiting stop on every driver after each placement: N rounds of N
 * stops of every slot on the day, which on a 60-delivery day was most of the budget before the
 * search began. A placement changes one driver's day, so here each stop keeps its best slots per
 * driver and only the drivers whose loads changed are priced again. The day is not perfectly
 * separable — the barn and the reload yard are shared — so a remembered price can be stale; the
 * placement chosen is therefore scored on the real day before it is kept, and a stale one is
 * re-priced in full rather than trusted. */
function constructReusing(
  input: OptInput,
  rng: () => number,
  noise: number,
  solution: Solution,
  pending: Set<number>,
): Solution {
  const D = input.drivers.length;
  const cache = new Map<number, Placement[][]>();
  /* Stops priced in full on the day as it stands; trusted without the check, as the plain loop is. */
  const exact = new Set<number>();
  const signature = (d: number) => solution.driverLoads[d]
    .map((l) => l.loadPointId + ":" + l.stops.join(".")).join("|");
  let sigs = Array.from({ length: D }, (_, d) => signature(d));
  let dirty: number[] = [];
  while (pending.size > 0) {
    const base = softScore(solution, input, 0).score;
    let chosen = -1;
    let chosenPlacement: Placement | null = null;
    let chosenRegret = -Infinity;
    let chosenFresh = true;

    for (const stopIndex of pending) {
      let per = cache.get(stopIndex);
      if (!per) {
        per = [];
        for (let d = 0; d < D; d++) per[d] = rankInsertions(solution, input, stopIndex, 3, 0, base, d);
        cache.set(stopIndex, per);
        exact.add(stopIndex);
      } else {
        for (const d of dirty) per[d] = rankInsertions(solution, input, stopIndex, 3, 0, base, d);
      }
      const fresh = exact.has(stopIndex);
      const options: Placement[] = [];
      for (const list of per) for (const o of list) options.push(o);
      if (options.length === 0) continue;
      options.sort((a, b) => a.delta - b.delta);
      if (options.length > 3) options.length = 3;

      const best = options[0];
      const second = options[1];
      const regret = second ? second.delta - best.delta : LARGE_REGRET;
      const jittered = regret * (1 + noise * (rng() - 0.5));

      if (jittered > chosenRegret) {
        chosenRegret = jittered;
        chosen = stopIndex;
        chosenFresh = fresh;
        chosenPlacement = best;
        if (noise > 0 && options.length > 1 && rng() < 0.35 * noise) {
          chosenPlacement = options[1 + Math.floor(rng() * (options.length - 1))];
        }
      }
    }

    if (chosen < 0 || !chosenPlacement) break; // nothing else can be placed
    const before = chosenFresh ? null : cloneSolution(solution);
    applyPlacement(solution, chosenPlacement, chosen, input);
    if (before && !Number.isFinite(softScore(solution, input, 0).score)) {
      /* A stale price: undo, and price this stop on today's day before it is chosen again. */
      solution.driverLoads = before.driverLoads;
      solution.unassigned = before.unassigned;
      const per = cache.get(chosen)!;
      for (let d = 0; d < D; d++) per[d] = rankInsertions(solution, input, chosen, 3, 0, base, d);
      exact.add(chosen);
      dirty = [];
      continue;
    }
    pending.delete(chosen);
    cache.delete(chosen);
    exact.clear();
    const now = Array.from({ length: D }, (_, d) => signature(d));
    dirty = [];
    for (let d = 0; d < D; d++) if (now[d] !== sigs[d]) dirty.push(d);
    sigs = now;
  }

  solution.unassigned = [...pending];
  return solution;
}

interface Placement {
  driver: number;
  /** Index into the driver's load list. */
  loadIndex: number;
  /** Position within the load's stop list. */
  position: number;
  /** Set when this placement opens a new load. */
  newLoadPointId?: string;
  delta: number;
}

/* A PLACEMENT IS JUDGED AS IT WILL BE FLOWN (5.0H.81E). Inserting a stop can
   leave a final load too full to count with its 5%, which scores infeasible —
   and the insertion used to be dropped, so construction and the rescue pass left
   customers unassigned on days that fit (oversubscription seed 3). The plain
   score is tried first; only an infeasible one is re-scored on a repaired copy,
   so ordinary insertions cost nothing extra. */
function scoreWithRepair(sol: Solution, input: OptInput, weight = 1): number {
  const s = softScore(sol, input, weight);
  if (s.feasible) return s.score;
  /* Only a count that does not fit can be repaired by moving a load boundary;
     softScore reports that case with a finite score. A missed promise or an
     overloaded truck is infinite and a second evaluation would be wasted (it was
     35% more evaluations on a 20-delivery day). */
  if (!Number.isFinite(s.score)) return s.score;
  const copy = cloneSolution(sol);
  repairFinalLoads(copy, input);
  const r = softScore(copy, input, weight);
  return r.feasible ? r.score : s.score;
}

/* THE SEARCH MAY WALK THROUGH A COUNT THAT DOES NOT FIT YET (5.0H.81E).
 *
 * A Junior on a one-Junior truck is only possible on a NO COUNT load, with a
 * smaller delivery counted after it. Reaching that day takes two moves, and the
 * first one alone (the Junior on the truck with nothing after it) is a final
 * load that cannot hold its count. Scored as impossible, the search could never
 * take that step, and customers the exact optimum serves were left unassigned.
 *
 * So, for the SEARCH only, a day whose sole violations are COUNT_TARGET is
 * priced rather than refused: a flat step plus the overrun. The step is below
 * the price of leaving a customer out, so placing them and then finding a
 * follower is a walk downhill. Every other violation stays infeasible. Nothing
 * scored this way can be returned: localSearch hands back only a fully
 * feasible day, and solve() compares restarts on the true score. */
const COUNT_SEARCH_STEP = 150;
const COUNT_SEARCH_PER_JE = 1000;
/* If the walk ends on an unfinished count, it continues from there with the
   price raised, until leaving the violation is cheaper than any saving it buys.
   The last level is effectively a hard constraint. */
const COUNT_SEARCH_LEVELS = [1, 4, 16, 64, 256];

/* GRADED INFEASIBILITY, FOR A DAY THE OPERATOR ARRANGED (ST1, OS1 B5.3). Every other violation
   scores +Infinity, which is a flat plateau: from a pinned day with two broken promises no single move
   can reach a feasible one, so the search stood still and the pin was refused. On a decided day only,
   and only inside localSearch, a day with fewer violations scores better than one with more, so the
   walk can find its way out. Nothing scored this way is returned: localSearch still hands back only a
   fully feasible day (bestFeasible), and construction/insertion keep the flat rule. */
const GRADED_VIOLATION = 1e7;

function softScore(sol: Solution, input: OptInput, weight = 1, graded = false): { score: number; feasible: boolean } {
  const e = evaluate(sol, input, false);
  if (e.feasible) return { score: e.score, feasible: true };
  let excess = 0;
  let hard = 0;
  for (const v of e.violations) {
    if (v.kind !== "COUNT_TARGET") {
      if (!graded) return { score: INFEASIBLE_SCORE, feasible: false };
      hard++;
      continue;
    }
    excess += Number.isFinite(Number(v.excessJe)) ? Number(v.excessJe) : 0.05;
  }
  const base = Number.isFinite(e.score) ? e.score : 0;
  return { score: base + weight * (COUNT_SEARCH_STEP + COUNT_SEARCH_PER_JE * excess) + GRADED_VIOLATION * hard, feasible: false };
}

/** The `count` cheapest feasible ways to add `stopIndex`, cheapest first. */
function rankInsertions(
  sol: Solution,
  input: OptInput,
  stopIndex: number,
  count: number,
  /* How much an unfinished count costs here. Construction passes 0: a partial
     day's last load is not its last load yet, and pricing it steered every
     Junior away from a small truck that should carry them on NO COUNT loads
     with a smaller delivery counted after (route-optimality seed 1). Local
     search then enforces the count with rising weight. */
  countWeight = 1,
  /* softScore(sol, input, countWeight).score when the caller already has it. */
  knownBase?: number,
  /* Price the slots on this one driver only (constructReusing). */
  onlyDriver?: number,
): Placement[] {
  const base = knownBase !== undefined ? knownBase : softScore(sol, input, countWeight).score;
  const baseline = Number.isFinite(base) ? base : 0;
  const found: Placement[] = [];

  const dFrom = onlyDriver !== undefined ? onlyDriver : 0;
  const dTo = onlyDriver !== undefined ? onlyDriver + 1 : input.drivers.length;
  for (let d = dFrom; d < dTo; d++) {
    const driver = input.drivers[d];
    const loads = sol.driverLoads[d];

    // Into an existing load.
    for (let li = 0; li < loads.length; li++) {
      const load = loads[li];
      if (load.locked) continue;
      if (loadWeight(load, input) + input.stops[stopIndex].juniorEquivalent >
        driver.capacityJuniors + 1e-9) continue;
      if (!loadAcceptsStop(load, stopIndex, input)) continue;

      for (let pos = 0; pos <= load.stops.length; pos++) {
        load.stops.splice(pos, 0, stopIndex);
        const s = scoreWithRepair(sol, input, countWeight);
        load.stops.splice(pos, 1);
        if (Number.isFinite(s)) {
          found.push({ driver: d, loadIndex: li, position: pos, delta: s - baseline });
        }
      }
    }

    // As a brand new load, at any point in the driver's day.
    for (const point of input.loadPoints) {
      /* NEW LOADS OPEN AT THE BARN, NEVER SOMEWHERE THE OWNER OFFERED ONCE.
         See the long note on the load-point move below: a place Harlan named for
         one reload is not a place HSF may decide to use for another. */
      if (!point.isHomeBase) continue;
      if (!loadPointAllowsDriver(point, driver.driverId)) continue;
      if (input.stops[stopIndex].juniorEquivalent > driver.capacityJuniors + 1e-9) continue;

      for (let li = 0; li <= loads.length; li++) {
        const fresh: SolLoad = { ...newLoad(point.id), stops: [stopIndex] };
        loads.splice(li, 0, fresh);
        const s = scoreWithRepair(sol, input, countWeight);
        loads.splice(li, 1);
        if (Number.isFinite(s)) {
          found.push({
            driver: d,
            loadIndex: li,
            position: 0,
            newLoadPointId: point.id,
            delta: s - baseline,
          });
        }
      }
    }
  }

  found.sort((a, b) => a.delta - b.delta);
  return found.slice(0, Math.max(count, 1));
}

function applyPlacement(sol: Solution, p: Placement, stopIndex: number, input?: OptInput): void {
  if (p.newLoadPointId) {
    const fresh: SolLoad = { ...newLoad(p.newLoadPointId), stops: [stopIndex] };
    sol.driverLoads[p.driver].splice(p.loadIndex, 0, fresh);
  } else {
    sol.driverLoads[p.driver][p.loadIndex].stops.splice(p.position, 0, stopIndex);
  }
  /* The placement was scored repaired (scoreWithRepair), so it is applied repaired. */
  if (input) repairFinalLoads(sol, input);
}

// ---------------------------------------------------------------------------
// Local search
// ---------------------------------------------------------------------------

/* How much tidying an ejected candidate gets before it is compared. Enough to
   undo the damage the ejection did to the stop order, not enough to matter to
   the clock. */
const EJECT_POLISH_PASSES = 3;

/* `allowSetChanges` is false while polishing a candidate produced by a
   set-changing move, which is what keeps that recursion one level deep. */
export function localSearch(
  start: Solution,
  input: OptInput,
  maxPasses: number,
  allowSetChanges = true,
  limit?: SearchLimit,
): Solution {
  let current = start;
  /* Set when the budget ran out mid-walk: the step in hand is taken and the walk ends there. */
  let exhausted = false;
  let rotation = 0;
  const graded = !!((input.driverPins && input.driverPins.length) || (input.sequencePins && input.sequencePins.length));
  const first = softScore(current, input);
  let currentScore = first.score;
  /* The best day with no violation at all, kept so the walk through an
     unfinished count (softScore) can never be what this returns. */
  let bestFeasible: Solution | null = first.feasible ? current : null;
  let bestFeasibleScore = first.feasible ? first.score : INFEASIBLE_SCORE;

  for (const weight of COUNT_SEARCH_LEVELS) {
  if (exhausted) break;
  currentScore = softScore(current, input, weight, graded).score;
  for (let pass = 0; pass < maxPasses; pass++) {
    let bestNeighbour: Solution | null = null;
    let bestScore = currentScore;
    let scanned = 0;
    const windowed = !!limit && Number.isFinite(limit.window);
    const rotate = windowed ? rotation++ % Math.max(1, input.drivers.length) : 0;

    for (const candidate of neighbours(current, input, allowSetChanges, rotate)) {
      /* 5.0H.81E: a move that leaves a final load too full to count is not
         thrown away; its loads are repartitioned first (every neighbour is a
         fresh clone), so merges and cross-driver moves stay in the search. */
      repairFinalLoads(candidate, input);
      const judged = softScore(candidate, input, weight, graded);
      if (judged.feasible && judged.score < bestFeasibleScore - 1e-9) {
        bestFeasibleScore = judged.score;
        bestFeasible = candidate;
      }
      const s = judged.score;
      if (s < bestScore - 1e-9) {
        bestScore = s;
        bestNeighbour = candidate;
      }
      scanned++;
      if (limit) {
        if (evaluationCount() >= limit.until) { exhausted = true; break; }
        if (bestNeighbour && scanned >= limit.window) break;
      }
    }

    if (!bestNeighbour) break;
    current = bestNeighbour;
    currentScore = bestScore;
    if (exhausted) break;
  }
  /* A finished count ends the walk; an unfinished one continues, dearer. */
  if (softScore(current, input).feasible) break;
  }

  // A last attempt to place anything that never fit — the structure has changed
  // a lot since construction, so a slot may have opened up.
  //
  // ONLY IF PLACING THEM ACTUALLY IMPROVES THE PLAN (5.0H.46).
  //
  // This used to place anybody a feasible slot could be found for, whatever it
  // did to the score, and it ran AFTER local search had converged — so it could
  // and did undo the search's own conclusion. On one four-customer day the
  // search correctly settled on a plan scoring 150 and this pass put two $39
  // customers back at about two hundred paid minutes each, handing back 213.
  //
  // It was harmless for as long as every order carried a flat $400 "serve
  // everyone" term, because adding somebody was then almost always an
  // improvement and the check would have passed anyway. Removing that term from
  // the shortfall objective in 5.0H.46 is what exposed it.
  //
  // The behaviour on a normal day is unchanged, and deliberately so: under the
  // serve-all objective the floor still makes adding a customer an improvement,
  // so everyone who can be placed still is. What this stops is placing somebody
  // on a day where doing so costs HSF more than they are paying — which only
  // ever happens once the day is already known not to fit.
  /* 5.0H.81E: the search may have stopped on a day with an unfinished count.
     It lands on a feasible day from where it stopped (the customers a count
     cannot hold go back to unassigned, for the rescue below to place where they
     truly fit), or on the best feasible day it saw, whichever scores better.
     Falling back to an early day alone left a Saturday with nobody served. */
  if (!softScore(current, input).feasible) {
    const restored = cloneSolution(current);
    restoreCountFeasibility(restored, input);
    const r = softScore(restored, input);
    if (r.feasible && r.score < bestFeasibleScore) current = restored;
    else if (bestFeasible) current = cloneSolution(bestFeasible);
  }
  if (allowSetChanges && current.unassigned.length > 0) {
    for (const stopIndex of current.unassigned.slice()) {
      const options = rankInsertions(current, input, stopIndex, 1);
      if (options.length > 0 && options[0].delta < 0) {
        const trial = cloneSolution(current);
        applyPlacement(trial, options[0], stopIndex, input);
        trial.unassigned = trial.unassigned.filter((s) => s !== stopIndex);
        if (scoreSolution(trial, input) < scoreSolution(current, input) - 1e-9) current = trial;
      }
    }
  }

  if (!softScore(current, input).feasible && bestFeasible) return bestFeasible;
  return current;
}

/**
 * The neighbourhood. Generated as whole candidate solutions: at this scale the
 * clarity is worth more than the allocation, and every candidate is scored by
 * the same evaluator the UI sees, so nothing can drift between search and display.
 */
function* neighbours(
  sol: Solution,
  input: OptInput,
  allowSetChanges = true,
  /* Which driver the per-driver sections start from. 0 is the order the search always used. */
  rotate = 0,
): Generator<Solution> {
  const D = input.drivers.length;

  // --- stop-level ---------------------------------------------------------
  for (let k = 0; k < D; k++) {
    const d = (k + rotate) % D;
    const loads = sol.driverLoads[d];
    for (let li = 0; li < loads.length; li++) {
      const load = loads[li];
      if (load.locked) continue;

      for (let pos = 0; pos < load.stops.length; pos++) {
        const stopIndex = load.stops[pos];
        const je = input.stops[stopIndex].juniorEquivalent;
        const pinned = load.lockedStops.includes(stopIndex);

        // Resequence within this load. Always allowed, even for a pinned stop —
        // pinning fixes who delivers it, not what order the driver drives in.
        for (let p2 = 0; p2 < load.stops.length; p2++) {
          if (p2 === pos) continue;
          const next = cloneSolution(sol);
          const stops = next.driverLoads[d][li].stops;
          stops.splice(pos, 1);
          stops.splice(p2, 0, stopIndex);
          yield next;
        }

        // Relocate into any other load. A pinned stop may still move between
        // its own driver's loads — pinning fixes *who* delivers it, which is
        // the decision the operator actually made.
        for (let d2 = 0; d2 < D; d2++) {
          if (pinned && d2 !== d) continue;
          const driver2 = input.drivers[d2];
          const loads2 = sol.driverLoads[d2];

          for (let lj = 0; lj < loads2.length; lj++) {
            if (d2 === d && lj === li) continue;
            if (loads2[lj].locked) continue;
            if (loadWeight(loads2[lj], input) + je > driver2.capacityJuniors + 1e-9) continue;
            if (!loadAcceptsStop(loads2[lj], stopIndex, input)) continue;

            for (let p2 = 0; p2 <= loads2[lj].stops.length; p2++) {
              const next = cloneSolution(sol);
              next.driverLoads[d][li].stops.splice(pos, 1);
              next.driverLoads[d2][lj].stops.splice(p2, 0, stopIndex);
              if (pinned) {
                const from = next.driverLoads[d][li];
                from.lockedStops = from.lockedStops.filter((s) => s !== stopIndex);
                next.driverLoads[d2][lj].lockedStops.push(stopIndex);
              }
              yield next;
            }
          }

          // A pinned stop is never worth putting in a load of its own; skip the
          // new-load branch for it and keep the neighbourhood smaller.
          if (pinned) continue;

          // Open a brand new load. Sometimes an extra trip really is cheaper,
          // and the optimiser is allowed to say so.
          if (je > driver2.capacityJuniors + 1e-9) continue;
          for (const point of input.loadPoints) {
            /* Same rule when a stop moves to another driver: the new load opens
               at the barn. */
            if (!point.isHomeBase) continue;
            if (!loadPointAllowsDriver(point, driver2.driverId)) continue;
            for (let lj = 0; lj <= loads2.length; lj++) {
              const next = cloneSolution(sol);
              next.driverLoads[d][li].stops.splice(pos, 1);
              next.driverLoads[d2].splice(lj, 0, {
                ...newLoad(point.id),
                stops: [stopIndex],
              });
              yield next;
            }
          }
        }
      }

      // 2-opt inside the load: reverse a segment.
      for (let i = 0; i < load.stops.length - 1; i++) {
        for (let j = i + 1; j < load.stops.length; j++) {
          const next = cloneSolution(sol);
          const seg = next.driverLoads[d][li].stops.slice(i, j + 1).reverse();
          next.driverLoads[d][li].stops.splice(i, j - i + 1, ...seg);
          yield next;
        }
      }
    }
  }

  // --- swap two stops anywhere -------------------------------------------
  const positions = allPositions(sol);
  for (let x = 0; x < positions.length; x++) {
    for (let y = x + 1; y < positions.length; y++) {
      const A = positions[x];
      const B = positions[y];
      if (A.d === B.d && A.li === B.li) continue;
      const loadA = sol.driverLoads[A.d][A.li];
      const loadB = sol.driverLoads[B.d][B.li];
      if (loadA.locked || loadB.locked) continue;
      if (loadA.lockedStops.includes(A.stopIndex) || loadB.lockedStops.includes(B.stopIndex))
        continue;

      const jeA = input.stops[A.stopIndex].juniorEquivalent;
      const jeB = input.stops[B.stopIndex].juniorEquivalent;
      if (loadWeight(loadA, input) - jeA + jeB > input.drivers[A.d].capacityJuniors + 1e-9) continue;
      if (loadWeight(loadB, input) - jeB + jeA > input.drivers[B.d].capacityJuniors + 1e-9) continue;
      if (!loadAcceptsStop(loadA, B.stopIndex, input, A.stopIndex)) continue;
      if (!loadAcceptsStop(loadB, A.stopIndex, input, B.stopIndex)) continue;

      const next = cloneSolution(sol);
      next.driverLoads[A.d][A.li].stops[A.pos] = B.stopIndex;
      next.driverLoads[B.d][B.li].stops[B.pos] = A.stopIndex;
      yield next;
    }
  }

  // --- load-level: the moves that delete a barn trip ----------------------
  for (let k = 0; k < D; k++) {
    const d = (k + rotate) % D;
    const loads = sol.driverLoads[d];

    // Merge one load into another for the same driver.
    for (let a = 0; a < loads.length; a++) {
      for (let b = 0; b < loads.length; b++) {
        if (a === b) continue;
        if (loads[a].locked || loads[b].locked) continue;
        if (
          loadWeight(loads[a], input) + loadWeight(loads[b], input) >
          input.drivers[d].capacityJuniors + 1e-9
        )
          continue;
        /* A MERGE IS A MEMBERSHIP CHANGE (5.0H.80). Two loads the owner's
           decision kept apart could otherwise be put back together here, which
           is how a refused pile of wood was quietly rebuilt one customer at a
           time. */
        if (!loadsMayMerge(loads[a], loads[b], input)) continue;
        const next = cloneSolution(sol);
        const from = next.driverLoads[d][a];
        const into = next.driverLoads[d][b];
        into.stops.push(...from.stops);
        into.lockedStops.push(...from.lockedStops);
        from.stops = [];
        from.lockedStops = [];
        next.driverLoads[d].splice(a, 1);
        yield next;
      }
    }

    // Hand a whole load to a different driver. A load carrying pinned stops
    // cannot go — moving the load would move the stop off its driver, which is
    // exactly what the pin forbids.
    for (let li = 0; li < loads.length; li++) {
      if (loads[li].locked || loads[li].lockedStops.length > 0) continue;
      const weight = loadWeight(loads[li], input);
      for (let d2 = 0; d2 < D; d2++) {
        if (d2 === d) continue;
        if (weight > input.drivers[d2].capacityJuniors + 1e-9) continue;
        if (!loadPointAllowsDriver(pointOf(input, loads[li].loadPointId), input.drivers[d2].driverId))
          continue;
        for (let at = 0; at <= sol.driverLoads[d2].length; at++) {
          const next = cloneSolution(sol);
          const [moved] = next.driverLoads[d].splice(li, 1);
          next.driverLoads[d2].splice(at, 0, moved);
          yield next;
        }
      }
    }

    // Reorder a driver's own loads.
    for (let a = 0; a < loads.length - 1; a++) {
      if (loads[a].locked || loads[a + 1].locked) continue;
      const next = cloneSolution(sol);
      const arr = next.driverLoads[d];
      [arr[a], arr[a + 1]] = [arr[a + 1], arr[a]];
      yield next;
    }

    // Load somewhere else — staging instead of the barn, or the reverse.
    for (let li = 0; li < loads.length; li++) {
      if (loads[li].locked) continue;
      // The operator placed this reload deliberately. Moving it back to the
      // barn because that is cheaper in driver minutes would be the software
      // overruling a decision made for reasons it cannot see.
      if (loadPointIsPinned(input, d, li)) continue;
      for (const point of input.loadPoints) {
        if (point.id === loads[li].loadPointId) continue;
        // THE SEARCH MAY ONLY EVER SEND A TRUCK TO THE BARN (5.0H.49B).
        //
        // Found by looking at a screenshot. The operator moved LOAD 2 to a
        // street corner across town; the day had four loads; and the search
        // moved loads 3 and 4 there as well, because from where those customers
        // are it is nearer than the barn. Every assertion passed — the suite
        // that covers this had two loads, so there was no third one to leak on
        // to — and the route card cheerfully said "You are bringing this load to
        // Maple Ridge" three times.
        //
        // It is cheaper. It is also the software committing the owner to two
        // trips he never agreed to, in his own truck, on time it does not model.
        // That decision is his, it is made per load, and the settled policy says
        // plainly: HSF does not choose remote reload points to save driver
        // minutes. Anywhere that is not the barn arrives here ONLY by an owner's
        // pin, which applyReloadPins puts in and this loop must not take out.
        if (!point.isHomeBase) continue;
        if (!loadPointAllowsDriver(point, input.drivers[d].driverId)) continue;
        const next = cloneSolution(sol);
        next.driverLoads[d][li].loadPointId = point.id;
        yield next;
      }
    }
  }

  // --- swap whole loads between drivers -----------------------------------
  const loadRefs = allLoads(sol);
  for (let x = 0; x < loadRefs.length; x++) {
    for (let y = x + 1; y < loadRefs.length; y++) {
      const A = loadRefs[x];
      const B = loadRefs[y];
      if (A.d === B.d) continue;
      const la = sol.driverLoads[A.d][A.li];
      const lb = sol.driverLoads[B.d][B.li];
      if (la.locked || lb.locked) continue;
      // Same reason as above: swapping loads across drivers would carry pinned
      // stops away from the driver they were pinned to.
      if (la.lockedStops.length > 0 || lb.lockedStops.length > 0) continue;
      if (loadWeight(la, input) > input.drivers[B.d].capacityJuniors + 1e-9) continue;
      if (loadWeight(lb, input) > input.drivers[A.d].capacityJuniors + 1e-9) continue;

      const next = cloneSolution(sol);
      const tmp = next.driverLoads[A.d][A.li];
      next.driverLoads[A.d][A.li] = next.driverLoads[B.d][B.li];
      next.driverLoads[B.d][B.li] = tmp;
      yield next;
    }
  }

  // --- eject one customer, then refill with whoever was left out -----------
  //
  // The move that makes an over-subscribed day solvable, and the one that was
  // missing. Every move above REARRANGES the customers already in the plan; the
  // rescue pass at the end of localSearch can only ADD. Nothing could take a
  // customer OUT to make room, so once construction committed to an expensive
  // one the choice was permanent.
  //
  // That is not theoretical. On a day with one customer three hours out and
  // three close together, the planner served the distant one plus a neighbour —
  // two customers, $404 — while the true best answer served all three
  // neighbours for $327 with a quarter of the driving. The exact oracle scored
  // that answer at 739 against production's 1192, so the objective already
  // preferred it. The search simply could not get there: dropping the distant
  // customer alone is worse, adding a neighbour alone is impossible, and every
  // single step out of that valley goes uphill.
  //
  // So the step is compound. Take one customer out, then greedily put back
  // whoever now fits, and offer the whole thing as one candidate. Best-
  // improvement still decides — this only widens what it may choose from.
  //
  // On a day where everybody fits, this move can never be accepted: leaving a
  // customer out costs more than the worst case of serving them (see
  // SERVE_EVERYONE_WHO_FITS in _lib/priority.mjs), so every ejection scores
  // worse and is discarded. Normal Saturdays are unaffected, which
  // tests/backend/oversubscription.test.mjs checks directly rather than
  // assuming.
  if (allowSetChanges && sol.unassigned.length > 0) {
    for (const ref of allPositions(sol)) {
      const load = sol.driverLoads[ref.d][ref.li];
      if (load.locked) continue;
      if (load.lockedStops.includes(ref.stopIndex)) continue;

      let next = cloneSolution(sol);
      next.driverLoads[ref.d][ref.li].stops.splice(ref.pos, 1);
      next.unassigned.push(ref.stopIndex);
      pruneEmptyLoads(next);

      // Refill with whoever is now WORTH adding — cheapest first, and only
      // while adding somebody actually improves the plan.
      //
      // The `delta < 0` test is load-bearing and was missing until 5.0H.46.
      // Without it the refill put customers back in whenever a feasible slot
      // existed, whether or not doing so made the day better, so the move could
      // only ever swap one customer for another and never simply drop one. That
      // was invisible while every order carried a $400 "serve everyone" term,
      // because adding anybody was then almost always an improvement. The
      // moment that term was removed from the shortfall objective the defect
      // showed: the planner kept two $39 Freshmen that cost about two hundred
      // paid minutes each, scoring 213 where 150 was available, and the
      // objective already preferred the smaller day.
      let placed = true;
      while (placed) {
        placed = false;
        let bestStop = -1, bestPlacement: Placement | null = null;
        /* Scored once per refill round, not once per waiting customer (planner-speed-2). */
        const refillBase = softScore(next, input, 1).score;
        for (const candidate of next.unassigned) {
          if (candidate === ref.stopIndex) continue;   // not straight back in
          const options = rankInsertions(next, input, candidate, 1, 1, refillBase);
          if (!options.length) continue;
          if (options[0].delta >= 0) continue;         // not worth adding
          if (!bestPlacement || options[0].delta < bestPlacement.delta) {
            bestPlacement = options[0];
            bestStop = candidate;
          }
        }
        if (bestPlacement && bestStop >= 0) {
          applyPlacement(next, bestPlacement, bestStop);
          next.unassigned = next.unassigned.filter((s) => s !== bestStop);
          placed = true;
        }
      }
      yield next;
    }
  }
}

// ---------------------------------------------------------------------------
// Rescue: take a few customers off, put everybody back (planner-fit-1)
// ---------------------------------------------------------------------------

/* A DAY THAT LEAVES SOMEBODY OUT GETS A SECOND KIND OF SEARCH (planner-fit-1, production Sun 2026-10-25).
 *
 * The walk above moves one customer at a time, and the one compound step it has (eject one, refill)
 * cannot reach a day that needs three or four customers to change trucks at once to open a slot. On
 * production's Sunday (15 deliveries, 4 drivers) five seeds of the same search left 1, 2 or 3 customers
 * out, and a 25x larger budget changed nothing: every restart stopped in the same kind of valley, so
 * more of the same search was not the answer. Different inputs gave very different plans, which is the
 * signature of a search that cannot cross the gap between two good days.
 *
 * So, only on a day where somebody is left out, the best day is taken apart a little and rebuilt:
 *
 *   1. TAKE A FEW OFF (2 to 5): the customers nearest a waiting one (they compete for the same driving),
 *      a random few, or a whole trip (which frees a barn reload);
 *   2. PUT EVERYBODY BACK, waiting customers included, by regret insertion over every driver, every
 *      trip and every position (a new trip at the barn included, so a reload is placed where it fits),
 *      most constrained first — the same construction the restarts use, on a day that is mostly built;
 *   3. KEEP IT ONLY IF IT IS BETTER on the true score: fewer customers left out, then lower cost.
 *
 * Pinned stops are never taken off (a driver pin stays with its driver; a locked load is not touched),
 * so every decision the owner made is still true of the day this returns. Deterministic: its own seeded
 * random numbers and a count of days scored, never a clock, so the same day gives the same plan.
 *
 * A day that serves everybody never comes here, so its plan is exactly the plan it always was. */
const RESCUE_SHARE = 0.25;
const RESCUE_MIN_EVALS = 20_000;
const RESCUE_MAX_REMOVE = 5;
/* Rebuilds that may fail in a row before the rescue gives up early (it can never get worse). */
const RESCUE_PATIENCE = 400;

export function rescueAllowance(input: OptInput, budget: number): number {
  if (!Number.isFinite(budget)) return Math.max(RESCUE_MIN_EVALS, Math.round(RESCUE_SHARE * searchBudget(input)));
  return Math.max(RESCUE_MIN_EVALS, Math.round(RESCUE_SHARE * budget));
}

function removable(sol: Solution): PositionRef[] {
  return allPositions(sol).filter((p) => {
    const l = sol.driverLoads[p.d][p.li];
    return !l.locked && !l.lockedStops.includes(p.stopIndex);
  });
}

function recreate(sol: Solution, input: OptInput, rng: () => number): void {
  const pending = new Set<number>(sol.unassigned);
  sol.unassigned = [];
  while (pending.size > 0) {
    let chosen = -1;
    let chosenPlacement: Placement | null = null;
    let chosenRegret = -Infinity;
    const base = softScore(sol, input, 0).score;
    for (const stopIndex of pending) {
      const options = rankInsertions(sol, input, stopIndex, 3, 0, base);
      if (options.length === 0) continue;
      const regret = options[1] ? options[1].delta - options[0].delta : LARGE_REGRET;
      const jittered = regret * (1 + 0.3 * (rng() - 0.5));
      if (jittered > chosenRegret) { chosenRegret = jittered; chosen = stopIndex; chosenPlacement = options[0]; }
    }
    if (chosen < 0 || !chosenPlacement) break;
    applyPlacement(sol, chosenPlacement, chosen, input);
    pending.delete(chosen);
  }
  sol.unassigned = [...pending];
}

export function rescueUnassigned(start: Solution, input: OptInput, allowance: number, seed: number): Solution {
  const began = evaluationCount();
  const rng = mulberry32((seed ^ 0x2545f491) >>> 0);
  let best = start;
  let bestScore = scoreSolution(best, input);
  let misses = 0;
  let iteration = 0;
  while (best.unassigned.length > 0 && evaluationCount() - began < allowance && misses < RESCUE_PATIENCE) {
    iteration++;
    const trial = cloneSolution(best);
    const can = removable(trial);
    if (!can.length && !trial.unassigned.length) break;
    const q = Math.min(can.length, 2 + Math.floor(rng() * (RESCUE_MAX_REMOVE - 1)));
    const kind = iteration % 3;
    let take: PositionRef[] = [];
    if (kind === 0 && trial.unassigned.length) {
      /* Nearest a waiting customer, both ways: they compete for the same driving. */
      const u = input.stops[trial.unassigned[Math.floor(rng() * trial.unassigned.length)]];
      const away = (p: PositionRef) => {
        const s = input.stops[p.stopIndex];
        return input.matrix.minutes(u.pointIndex, s.pointIndex, 12 * 60) + input.matrix.minutes(s.pointIndex, u.pointIndex, 12 * 60);
      };
      take = can.slice().sort((x, y) => (away(x) - away(y)) || (x.stopIndex - y.stopIndex)).slice(0, q);
    } else if (kind === 1) {
      const pool = can.slice();
      for (let i = 0; i < q && pool.length; i++) take.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
    } else {
      /* A whole trip: the barn reload it needed goes with it. */
      const loads = allLoads(trial).filter((r) => {
        const l = trial.driverLoads[r.d][r.li];
        return !l.locked && l.stops.length && l.stops.every((s) => !l.lockedStops.includes(s));
      });
      if (loads.length) {
        const r = loads[Math.floor(rng() * loads.length)];
        take = trial.driverLoads[r.d][r.li].stops.map((stopIndex, pos) => ({ d: r.d, li: r.li, pos, stopIndex }));
      }
    }
    if (!take.length) { misses++; continue; }
    const out = new Set(take.map((t) => t.stopIndex));
    for (const loads of trial.driverLoads) for (const l of loads) l.stops = l.stops.filter((s) => !out.has(s));
    trial.unassigned.push(...out);
    pruneEmptyLoads(trial);
    recreate(trial, input, rng);
    restoreCountFeasibility(trial, input);
    pruneEmptyLoads(trial);
    const s = scoreSolution(trial, input);
    if (s < bestScore - 1e-9) { best = trial; bestScore = s; misses = 0; } else misses++;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Value swap: a waiting customer worth more takes a cheaper one's place (logistics-next-1)
// ---------------------------------------------------------------------------

/* WHEN SOMEBODY MUST WAIT, IT IS THE ONE WORTH LEAST (logistics-next-1, production Sun 2026-11-01).
 *
 * On 11/1 the same day, asked twice with small changes, left out a $330 customer once and a $0 friend
 * delivery the next time. The objective already prefers losing the $0 one (each customer left out costs
 * their own deferPenalty: the promise band plus what they pay, priority.mjs); the search simply stopped in
 * whichever valley it reached first. The walk's eject-and-refill step refills with the CHEAPEST insertion,
 * not the most valuable customer, so it rarely makes this trade.
 *
 * So, on a day that leaves somebody out, one deterministic pass: for each waiting customer, most valuable
 * first, try every served customer worth LESS (cheapest first): take that one off, put the waiting one in its
 * best feasible slot, then try to put the one taken off back anywhere it now fits. Keep the first trade that
 * improves the true score, and go on from there. A few thousand days scored at most (|waiting| x |served| x
 * the slots), against the ~200k a solve spends; no randomness, so the same day gives the same plan. A day
 * that serves everybody never comes here. Pinned or locked stops are never taken off. */
export const VALUE_SWAP = { enabled: true };

const penaltyOf = (input: OptInput, stopIndex: number): number => {
  const st = input.stops[stopIndex];
  const own = st && st.deferPenalty;
  return own === null || own === undefined || !Number.isFinite(own) ? input.weights.unassignedOrderPenalty : own;
};

export function valueSwap(start: Solution, input: OptInput): Solution {
  let best = start;
  let bestScore = scoreSolution(best, input);
  if (!Number.isFinite(bestScore)) return start;
  const pinnedOrders = new Set((input.driverPins || []).map((p) => p.orderId));
  const waiting = best.unassigned.slice().sort((a, b) => (penaltyOf(input, b) - penaltyOf(input, a)) || (a - b));
  for (const u of waiting) {
    if (!best.unassigned.includes(u)) continue;
    const pu = penaltyOf(input, u);
    const served = removable(best)
      .filter((p) => !pinnedOrders.has(input.stops[p.stopIndex].orderId) && penaltyOf(input, p.stopIndex) < pu - 1e-9)
      .sort((x, y) => (penaltyOf(input, x.stopIndex) - penaltyOf(input, y.stopIndex)) || (x.stopIndex - y.stopIndex));
    for (const v of served) {
      const trial = cloneSolution(best);
      const load = trial.driverLoads[v.d][v.li];
      const at = load.stops.indexOf(v.stopIndex);
      if (at < 0) continue;
      load.stops.splice(at, 1);
      pruneEmptyLoads(trial);
      trial.unassigned = trial.unassigned.filter((s) => s !== u);
      const into = rankInsertions(trial, input, u, 1, 1);
      if (!into.length) continue;
      applyPlacement(trial, into[0], u, input);
      trial.unassigned.push(v.stopIndex);
      const back = rankInsertions(trial, input, v.stopIndex, 1, 1);
      if (back.length && back[0].delta < 0) {
        const again = cloneSolution(trial);
        applyPlacement(again, back[0], v.stopIndex, input);
        again.unassigned = again.unassigned.filter((s) => s !== v.stopIndex);
        if (scoreSolution(again, input) < scoreSolution(trial, input) - 1e-9) {
          trial.driverLoads = again.driverLoads; trial.unassigned = again.unassigned;
        }
      }
      restoreCountFeasibility(trial, input);
      pruneEmptyLoads(trial);
      const s = scoreSolution(trial, input);
      if (s < bestScore - 1e-9) { best = trial; bestScore = s; break; }
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

interface PositionRef {
  d: number;
  li: number;
  pos: number;
  stopIndex: number;
}

function allPositions(sol: Solution): PositionRef[] {
  const out: PositionRef[] = [];
  for (let d = 0; d < sol.driverLoads.length; d++) {
    for (let li = 0; li < sol.driverLoads[d].length; li++) {
      const stops = sol.driverLoads[d][li].stops;
      for (let pos = 0; pos < stops.length; pos++) {
        out.push({ d, li, pos, stopIndex: stops[pos] });
      }
    }
  }
  return out;
}

function allLoads(sol: Solution): Array<{ d: number; li: number }> {
  const out: Array<{ d: number; li: number }> = [];
  for (let d = 0; d < sol.driverLoads.length; d++) {
    for (let li = 0; li < sol.driverLoads[d].length; li++) out.push({ d, li });
  }
  return out;
}

/* MAY THIS STOP RIDE WITH THE ONES ALREADY ON THIS LOAD? (5.0H.80)
 *
 * Capacity asks how much wood fits. This asks whether the owner has said these
 * particular deliveries cannot go on the truck together — a physical fact he
 * can see and the junior-equivalent model cannot. Checked wherever the search
 * changes which stops share a load, so a separation is an invariant of any
 * solution rather than a preference the search can drift away from.
 *
 * `ignoreStopIndex` is for a swap, where one stop is leaving as another lands.
 */
export function loadAcceptsStop(
  load: SolLoad,
  stopIndex: number,
  input: OptInput,
  ignoreStopIndex?: number,
): boolean {
  const incoming = input.stops[stopIndex];
  if (!incoming) return true;
  const id = incoming.orderId;
  const seps = input.separations;
  if (seps && seps.length) {
    for (const s of load.stops) {
      if (s === stopIndex || s === ignoreStopIndex) continue;
      const other = input.stops[s];
      if (!other) continue;
      for (const sep of seps) {
        if ((sep.orderIdA === id && sep.orderIdB === other.orderId) ||
            (sep.orderIdB === id && sep.orderIdA === other.orderId)) return false;
      }
    }
  }

  /* AND NOT THAT MUCH WOOD WITH THIS DELIVERY ABOARD. A refused load is only
     evidence about loads carrying the delivery that was refused; swapping an
     equivalent customer in would rebuild the same pile. */
  const caps = input.loadCaps;
  if (caps && caps.length) {
    const ids: string[] = [id];
    let je = incoming.juniorEquivalent;
    for (const s of load.stops) {
      if (s === stopIndex || s === ignoreStopIndex) continue;
      const other = input.stops[s];
      if (!other) continue;
      ids.push(other.orderId);
      je += other.juniorEquivalent;
    }
    for (const cap of caps) {
      if (ids.indexOf(cap.orderId) === -1) continue;
      if (je > cap.maxJuniorEquivalents + 1e-9) return false;
    }
  }
  return true;
}

/* May every stop of one load join another? Used by the merge operator, which
   changes who rides with whom without ever adding a single stop. */
export function loadsMayMerge(a: SolLoad, b: SolLoad, input: OptInput): boolean {
  if (!input.separations?.length && !input.loadCaps?.length) return true;
  const merged: SolLoad = { ...b, stops: b.stops.concat(a.stops) };
  for (const s of a.stops) {
    if (!loadAcceptsStop(merged, s, input)) return false;
  }
  return true;
}

export function loadWeight(load: SolLoad, input: OptInput): number {
  let je = 0;
  for (const s of load.stops) je += input.stops[s].juniorEquivalent;
  return je;
}

function pointOf(input: OptInput, id: string) {
  const p = input.loadPoints.find((x) => x.id === id);
  if (!p) throw new Error(`Unknown load point ${id}`);
  return p;
}

export function loadPointAllowsDriver(
  point: OptInput["loadPoints"][number],
  driverId: string,
): boolean {
  return point.allowedDriverIds === null || point.allowedDriverIds.includes(driverId);
}

/** Small deterministic PRNG so a given plan request always yields the same plan. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
