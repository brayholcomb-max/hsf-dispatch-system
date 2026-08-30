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

import {
  cloneSolution,
  emptySolution,
  newLoad,
  pruneEmptyLoads,
  type OptInput,
  type SolLoad,
  type Solution,
} from "./model.ts";
import { evaluate, INFEASIBLE_SCORE, scoreSolution, type Evaluation } from "./evaluate.ts";

export interface SolveOptions {
  restarts?: number;
  maxPasses?: number;
  seed?: number;
}

export interface SolveResult {
  solution: Solution;
  evaluation: Evaluation;
  /** Restart index that produced the winner — useful when tuning. */
  fromRestart: number;
}

export function solve(input: OptInput, opts: SolveOptions = {}): SolveResult {
  const restarts = opts.restarts ?? input.assumptions.optimizerRestarts;
  const maxPasses = opts.maxPasses ?? 40;
  const seed = opts.seed ?? input.assumptions.optimizerSeed;

  let best: Solution | null = null;
  let bestScore = INFEASIBLE_SCORE;
  let bestRestart = 0;

  for (let r = 0; r < restarts; r++) {
    const rng = mulberry32(seed + r * 7919);
    // First restart is greedy and deterministic; later ones add noise so the
    // search escapes the greedy basin.
    const noise = r === 0 ? 0 : 0.25 + 0.75 * rng();

    let sol = construct(input, rng, noise);
    sol = localSearch(sol, input, maxPasses);

    const s = scoreSolution(sol, input);
    if (s < bestScore) {
      bestScore = s;
      best = sol;
      bestRestart = r;
    }
  }

  const solution = best ?? seedSolution(input).solution;
  pruneEmptyLoads(solution);

  return {
    solution,
    evaluation: evaluate(solution, input, true),
    fromRestart: bestRestart,
  };
}

// ---------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------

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

function construct(input: OptInput, rng: () => number, noise: number): Solution {
  const { solution, placed } = seedSolution(input);
  const pending = new Set<number>();
  for (let i = 0; i < input.stops.length; i++) if (!placed.has(i)) pending.add(i);

  while (pending.size > 0) {
    let chosen = -1;
    let chosenPlacement: Placement | null = null;
    let chosenRegret = -Infinity;

    for (const stopIndex of pending) {
      const options = rankInsertions(solution, input, stopIndex, 3);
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
    applyPlacement(solution, chosenPlacement, chosen);
    pending.delete(chosen);
  }

  solution.unassigned = [...pending];
  return solution;
}

const LARGE_REGRET = 1e6;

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

/** The `count` cheapest feasible ways to add `stopIndex`, cheapest first. */
function rankInsertions(
  sol: Solution,
  input: OptInput,
  stopIndex: number,
  count: number,
): Placement[] {
  const base = scoreSolution(sol, input);
  const baseline = Number.isFinite(base) ? base : 0;
  const found: Placement[] = [];

  for (let d = 0; d < input.drivers.length; d++) {
    const driver = input.drivers[d];
    const loads = sol.driverLoads[d];

    // Into an existing load.
    for (let li = 0; li < loads.length; li++) {
      const load = loads[li];
      if (load.locked) continue;
      if (loadWeight(load, input) + input.stops[stopIndex].juniorEquivalent >
        driver.capacityJuniors + 1e-9) continue;

      for (let pos = 0; pos <= load.stops.length; pos++) {
        load.stops.splice(pos, 0, stopIndex);
        const s = scoreSolution(sol, input);
        load.stops.splice(pos, 1);
        if (Number.isFinite(s)) {
          found.push({ driver: d, loadIndex: li, position: pos, delta: s - baseline });
        }
      }
    }

    // As a brand new load, at any point in the driver's day.
    for (const point of input.loadPoints) {
      if (!loadPointAllowsDriver(point, driver.driverId)) continue;
      if (input.stops[stopIndex].juniorEquivalent > driver.capacityJuniors + 1e-9) continue;

      for (let li = 0; li <= loads.length; li++) {
        const fresh: SolLoad = { ...newLoad(point.id), stops: [stopIndex] };
        loads.splice(li, 0, fresh);
        const s = scoreSolution(sol, input);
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

function applyPlacement(sol: Solution, p: Placement, stopIndex: number): void {
  if (p.newLoadPointId) {
    const fresh: SolLoad = { ...newLoad(p.newLoadPointId), stops: [stopIndex] };
    sol.driverLoads[p.driver].splice(p.loadIndex, 0, fresh);
  } else {
    sol.driverLoads[p.driver][p.loadIndex].stops.splice(p.position, 0, stopIndex);
  }
}

// ---------------------------------------------------------------------------
// Local search
// ---------------------------------------------------------------------------

export function localSearch(start: Solution, input: OptInput, maxPasses: number): Solution {
  let current = start;
  let currentScore = scoreSolution(current, input);

  for (let pass = 0; pass < maxPasses; pass++) {
    let bestNeighbour: Solution | null = null;
    let bestScore = currentScore;

    for (const candidate of neighbours(current, input)) {
      const s = scoreSolution(candidate, input);
      if (s < bestScore - 1e-9) {
        bestScore = s;
        bestNeighbour = candidate;
      }
    }

    if (!bestNeighbour) break;
    current = bestNeighbour;
    currentScore = bestScore;
  }

  // A last attempt to place anything that never fit — the structure has changed
  // a lot since construction, so a slot may have opened up.
  if (current.unassigned.length > 0) {
    const rescued: number[] = [];
    for (const stopIndex of current.unassigned) {
      const options = rankInsertions(current, input, stopIndex, 1);
      if (options.length > 0) {
        applyPlacement(current, options[0], stopIndex);
        rescued.push(stopIndex);
      }
    }
    current.unassigned = current.unassigned.filter((s) => !rescued.includes(s));
  }

  return current;
}

/**
 * The neighbourhood. Generated as whole candidate solutions: at this scale the
 * clarity is worth more than the allocation, and every candidate is scored by
 * the same evaluator the UI sees, so nothing can drift between search and display.
 */
function* neighbours(sol: Solution, input: OptInput): Generator<Solution> {
  const D = input.drivers.length;

  // --- stop-level ---------------------------------------------------------
  for (let d = 0; d < D; d++) {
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

      const next = cloneSolution(sol);
      next.driverLoads[A.d][A.li].stops[A.pos] = B.stopIndex;
      next.driverLoads[B.d][B.li].stops[B.pos] = A.stopIndex;
      yield next;
    }
  }

  // --- load-level: the moves that delete a barn trip ----------------------
  for (let d = 0; d < D; d++) {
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
      for (const point of input.loadPoints) {
        if (point.id === loads[li].loadPointId) continue;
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
