/**
 * The barn as a shared operation.
 *
 * The previous build priced every driver's loading as if he were alone. That is
 * not how the morning works. The crew arrives together, everyone loads the truck
 * that leaves first, that driver pulls out, and the remaining hands move to the
 * second truck. Modelling four solo loads got two things wrong at once: it
 * overstated how long each load takes, and it was completely blind to the paid
 * minutes a driver spends waiting for his turn.
 *
 * What we do NOT know is how much a second or third pair of hands is actually
 * worth around one tailgate. So loading is measured in person-minutes and
 * divided by a configurable, deliberately conservative speed-up curve. That
 * number is flagged in the settings screen as the first thing real loading
 * observations should replace, and nothing here pretends to more precision.
 *
 * BARN-SIX-1 (owner, 2026-11-23): the crew also loads several trucks at once,
 * each driver his own, up to six in the barn. That is PARALLEL below, bounded by
 * the barn's positions, and the scheduler weighs it against POOLED on every day
 * it scores (schedule.ts), not only on the displayed plan.
 *
 * Simplification worth stating plainly: only the morning session is pooled.
 * A driver reloading at 1 PM is assumed to be on his own, because by then the
 * crew is scattered across three counties. `reloadHelpers` makes that editable.
 */

import type { Assumptions } from "../domain/assumptions.ts";
import { loadElapsedMinutes } from "../domain/cost.ts";

export interface BarnLoadRequest {
  driverIndex: number;
  /** Person-minutes of work for this driver's first load. */
  workMinutes: number;
  /** Earliest this driver could be at the barn. */
  earliestArrival: number;
  /** live-dispatch-1: a driver on his first routes needs extra barn minutes after his told time (trainee rule). */
  extraStartupMinutes?: number;
  /**
   * Ordering key: the earliest hard deadline anywhere on his route, or Infinity.
   * The truck that has somewhere to be goes out first.
   */
  urgency: number;
  /** Tiebreak. Longer days leave earlier — the classic dispatch instinct. */
  routeMinutes: number;
}

export interface BarnSchedule {
  /** Driver indices in loading order. */
  order: number[];
  arrival: Map<number, number>;
  loadStart: Map<number, number>;
  /** When this truck pulls out. */
  depart: Map<number, number>;
  helpers: Map<number, number>;
  /** Minutes at the barn spent on somebody else's truck. Paid, and visible. */
  helping: Map<number, number>;
  strategy: LoadingStrategy;
}

/**
 * Decide the loading order. Urgency first, then the longest day.
 *
 * This is a heuristic rather than a search dimension on purpose. With four
 * trucks the ordering that matters is "whoever has a deadline goes first", and
 * that is fully captured here. Making it searchable would multiply the
 * optimizer's work for a decision an operator can already see and override.
 */
/* The startup at the barn for one request: the assumption, plus a first-routes driver's extra (live-dispatch-1). */
function su(a: Assumptions, r?: BarnLoadRequest): number {
  return a.barnStartupMinutes + (Number(r && r.extraStartupMinutes) || 0);
}

export function barnOrder(requests: BarnLoadRequest[]): number[] {
  return [...requests]
    .sort((a, b) => {
      if (a.urgency !== b.urgency) return a.urgency - b.urgency;
      if (b.routeMinutes !== a.routeMinutes) return b.routeMinutes - a.routeMinutes;
      return a.driverIndex - b.driverIndex;
    })
    .map((r) => r.driverIndex);
}

/**
 * How the crew organises itself around the trucks in the morning.
 *
 *   POOLED    everyone loads one truck at a time, in order. The Revision 1
 *             default and usually right with a small crew.
 *   PARALLEL  every driver loads his own truck alone, as many at once as the
 *             barn has positions (barn-six-1: the owner's load_positions, up
 *             to 6 seen). Wins when several trucks are there together.
 *   SPLIT2    the crew halves into two pooled teams working two queues.
 *
 * Which one is best depends on the whole day, not on the first departure — so
 * the scheduler evaluates the candidates against the full-day objective rather
 * than assuming. See schedule.ts.
 */
export type LoadingStrategy = "POOLED" | "PARALLEL" | "SPLIT2";

export const LOADING_STRATEGIES: LoadingStrategy[] = ["POOLED", "PARALLEL", "SPLIT2"];

/**
 * Run the morning barn session with the default heuristic order and pooled
 * strategy. This is the optimizer's hot path — cheap and deterministic. The
 * exhaustive order/strategy search happens once per displayed plan, not here.
 */
export function simulateBarn(
  requests: BarnLoadRequest[],
  arrivals: Map<number, number>,
  a: Assumptions,
): BarnSchedule {
  const order = barnOrder(requests);
  if (!READY_ORDER.enabled) return simulateBarnWith(requests, arrivals, a, order, "POOLED");
  return simulateBarnWith(requests, arrivals, a, readyOrder(requests, arrivals, a, order), "POOLED");
}

/* A TRUCK THAT IS HERE IS LOADED BEFORE ONE THAT IS NOT (planner-fit-1, production Sun 2026-10-25).
 *
 * barnOrder() sorts by urgency alone — the earliest promised end anywhere on the route — and never asks
 * when each truck gets to the barn. Since every website order carries a window, "urgency" is now on every
 * truck, so on Sunday Lowell (at the barn at 10:00, a 12-2 customer) was queued ahead of Reed (at the barn
 * at 8:00, nothing before 5 PM): Reed stood in the barn from 8:08 to 10:44 waiting for a truck that had not
 * arrived, paid, and the search learned that Reed could never deliver before noon. Every plan of that day
 * left one to three customers out; with this rule the same search served all fifteen.
 *
 * The rule now is the one a crew follows: whenever the barn is free, load the most urgent truck that is
 * THERE; if nobody is there yet, the next truck to arrive. When everybody arrives together (the ordinary
 * morning) that is exactly barnOrder(), so those days plan as they always did. Hands are counted as before:
 * everybody present and not yet gone is on the truck being loaded. The exhaustive order search on the
 * displayed plan and the loading-order rescue still try every other order. */
export const READY_ORDER = { enabled: true };

function readyOrder(requests: BarnLoadRequest[], arrivals: Map<number, number>, a: Assumptions, priority: number[]): number[] {
  const byDriver = new Map(requests.map((r) => [r.driverIndex, r]));
  const readyAt = (d: number) => (arrivals.get(d) ?? byDriver.get(d)!.earliestArrival) + su(a, byDriver.get(d));
  const left = priority.slice();
  const out: number[] = [];
  let free = -Infinity;
  while (left.length) {
    let soonest = Infinity;
    for (const d of left) soonest = Math.min(soonest, readyAt(d));
    const start = Math.max(free, soonest);
    const k = left.findIndex((d) => readyAt(d) <= start + 1e-9);
    const d = left.splice(k, 1)[0];
    out.push(d);
    let hands = a.loadingBaseHelpers + 1;
    for (const j of left) if (readyAt(j) <= start + 1e-9) hands += 1;
    free = start + loadElapsedMinutes(byDriver.get(d)!.workMinutes, Math.max(1, hands), a);
  }
  return out;
}

/**
 * Run the morning barn session with an explicit loading order and strategy.
 *
 * `arrivals` is what the operator would actually tell people. In pooled modes,
 * everyone present and not yet departed counts as a pair of hands on the truck
 * currently being loaded — which is what makes a later arrival a real trade-off
 * rather than a free saving: showing up late means earlier trucks load slower.
 */
export function simulateBarnWith(
  requests: BarnLoadRequest[],
  arrivals: Map<number, number>,
  a: Assumptions,
  explicitOrder: number[],
  strategy: LoadingStrategy,
): BarnSchedule {
  if (strategy === "PARALLEL") return simulateParallel(requests, arrivals, a, explicitOrder);
  if (strategy === "SPLIT2" && requests.length >= 3) {
    return simulateSplit(requests, arrivals, a, explicitOrder);
  }
  const order = explicitOrder;
  const byDriver = new Map(requests.map((r) => [r.driverIndex, r]));

  const loadStart = new Map<number, number>();
  const depart = new Map<number, number>();
  const helpers = new Map<number, number>();
  const helping = new Map<number, number>();

  let previousEnd = -Infinity;

  /* Ready times by queue position, read once (planner-speed-2: this loop runs about ten times for
     every day the search scores, and the two map reads per pair were a sixth of the planner). */
  const ready: number[] = order.map((d) =>
    (arrivals.get(d) ?? byDriver.get(d)!.earliestArrival) + su(a, byDriver.get(d)));
  for (let k = 0; k < order.length; k++) {
    const d = order[k];
    const request = byDriver.get(d)!;
    const readyAt = ready[k];

    const start = Math.max(previousEnd, readyAt);

    // Everyone who is here and has not left yet is on this truck.
    let hands = a.loadingBaseHelpers;
    for (let j = k; j < order.length; j++) {   // trucks before k are already gone
      if (ready[j] <= start + 1e-9) hands += 1;
    }
    hands = Math.max(1, hands);

    const elapsed = loadElapsedMinutes(request.workMinutes, hands, a);
    const end = start + elapsed;

    loadStart.set(d, start);
    depart.set(d, end);
    helpers.set(d, hands);
    previousEnd = end;
  }

  // Time at the barn that was not this driver's own load: helping, or waiting.
  for (const d of order) {
    const arrive = arrivals.get(d) ?? byDriver.get(d)!.earliestArrival;
    const own = depart.get(d)! - loadStart.get(d)!;
    helping.set(d, Math.max(0, depart.get(d)! - arrive - su(a, byDriver.get(d)) - own));
  }

  return { order, arrival: new Map(arrivals), loadStart, depart, helpers, helping, strategy: "POOLED" };
}

/**
 * Every driver loads his own truck, alone, starting when he is ready — in one of
 * the barn's loading positions.
 *
 * BARN-SIX-1 (owner, Sun 2026-11-23 night): "We can load multiple trucks at the
 * same time... all the guys have been doing that at the same time. We've been
 * able to fit up to six in there." Until then PARALLEL had no limit at all: ten
 * trucks at 8:00 all began loading at 8:08. Now there are `reloadPositions`
 * positions (the owner's barn.load_positions, the same number the reload yard
 * uses), and a truck whose driver is ready while every position is busy waits for
 * the first one to free. Among the trucks waiting, the explicit order decides who
 * goes first. When the barn has a position for every truck this is exactly the
 * old PARALLEL: every truck starts the minute its driver is ready. The wait is
 * recorded in `helping` (at the barn, not on his own truck), as POOLED does.
 */
function simulateParallel(
  requests: BarnLoadRequest[],
  arrivals: Map<number, number>,
  a: Assumptions,
  order: number[],
): BarnSchedule {
  const byDriver = new Map(requests.map((r) => [r.driverIndex, r]));
  const loadStart = new Map<number, number>();
  const depart = new Map<number, number>();
  const helpers = new Map<number, number>();
  const helping = new Map<number, number>();

  const positions = Math.max(1, Math.floor(Number(a.reloadPositions) || 1));
  const lanes: number[] = Array.from({ length: positions }, () => -Infinity);
  const readyAt = new Map<number, number>();
  for (const d of order) {
    const r = byDriver.get(d)!;
    readyAt.set(d, (arrivals.get(d) ?? r.earliestArrival) + su(a, r));
  }
  const hands = Math.max(1, 1 + a.loadingBaseHelpers / Math.max(1, requests.length));

  const left = order.slice();
  while (left.length) {
    let lane = 0;
    for (let i = 1; i < lanes.length; i++) if (lanes[i] < lanes[lane]) lane = i;
    let soonest = Infinity;
    for (const d of left) soonest = Math.min(soonest, readyAt.get(d)!);
    const start = Math.max(lanes[lane], soonest);
    /* First in the explicit order among the trucks ready by then. */
    const k = left.findIndex((d) => readyAt.get(d)! <= start + 1e-9);
    const d = left.splice(k, 1)[0];
    const elapsed = loadElapsedMinutes(byDriver.get(d)!.workMinutes, hands, a);
    loadStart.set(d, start);
    depart.set(d, start + elapsed);
    helpers.set(d, hands);
    helping.set(d, Math.max(0, start - readyAt.get(d)!));
    lanes[lane] = start + elapsed;
  }

  return { order, arrival: new Map(arrivals), loadStart, depart, helpers, helping, strategy: "PARALLEL" };
}

/**
 * Two pooled teams working two queues at once. The explicit order interleaves:
 * positions 0,2,4… form queue A, positions 1,3,5… queue B, so "who goes first"
 * still means something. Crew splits as evenly as the count allows.
 */
function simulateSplit(
  requests: BarnLoadRequest[],
  arrivals: Map<number, number>,
  a: Assumptions,
  order: number[],
): BarnSchedule {
  const byDriver = new Map(requests.map((r) => [r.driverIndex, r]));
  const queueA = order.filter((_, i) => i % 2 === 0);
  const queueB = order.filter((_, i) => i % 2 === 1);

  const loadStart = new Map<number, number>();
  const depart = new Map<number, number>();
  const helpers = new Map<number, number>();
  const helping = new Map<number, number>();

  for (const queue of [queueA, queueB]) {
    let previousEnd = -Infinity;
    for (const d of queue) {
      const request = byDriver.get(d)!;
      const readyAt = (arrivals.get(d) ?? request.earliestArrival) + su(a, request);
      const start = Math.max(previousEnd, readyAt);

      // Hands: the members of THIS queue who are present and not yet departed,
      // plus half of any non-driver helpers.
      let hands = a.loadingBaseHelpers / 2;
      for (const other of queue) {
        if (depart.has(other)) continue;
        const otherReady = (arrivals.get(other) ?? byDriver.get(other)!.earliestArrival) +
          su(a, byDriver.get(other));
        if (otherReady <= start + 1e-9) hands += 1;
      }
      hands = Math.max(1, hands);

      const elapsed = loadElapsedMinutes(request.workMinutes, hands, a);
      loadStart.set(d, start);
      depart.set(d, start + elapsed);
      helpers.set(d, hands);
      previousEnd = start + elapsed;
    }
  }

  for (const d of order) {
    const arrive = arrivals.get(d) ?? byDriver.get(d)!.earliestArrival;
    const own = depart.get(d)! - loadStart.get(d)!;
    helping.set(d, Math.max(0, depart.get(d)! - arrive - su(a, byDriver.get(d)) - own));
  }

  return { order, arrival: new Map(arrivals), loadStart, depart, helpers, helping, strategy: "SPLIT2" };
}

/** All permutations of a small array. Guarded by callers to reasonable sizes. */
export function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items.slice()];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i++) {
    const rest = items.slice(0, i).concat(items.slice(i + 1));
    for (const tail of permutations(rest)) out.push([items[i], ...tail]);
  }
  return out;
}

/** Round an arrival down to something a person would actually be told. */
export function roundArrival(minute: number, a: Assumptions): number {
  const step = a.arrivalRoundingMinutes;
  return Math.floor(minute / step) * step;
}

/**
 * The barn during the day: a small number of loading positions, shared.
 *
 * The morning is a pooled session — everyone is there, they load trucks in
 * order, and `simulateBarn` already models that — or a PARALLEL one, whose loads
 * are booked into this same yard first (barn-six-1), so a reload that comes back
 * while the morning trucks are still loading queues behind them. Midday was
 * modelled as nothing at all: each driver's reload was priced on its own, so
 * three trucks rolling in at 1:04 all started loading at 1:04.
 *
 * This is the smallest thing that is actually true instead: there are N
 * positions, a truck occupies one for the length of its load, and a truck that
 * arrives when all N are busy WAITS. The wait is real paid time and it pushes
 * every stop after it, which is the whole point — a promise that was only
 * keepable because the queue was invisible should fail the plan, loudly, at
 * planning time rather than at the customer's door.
 *
 * Bookings can arrive out of chronological order, because drivers are simulated
 * one after another rather than by the clock. So each position keeps its own
 * sorted list of occupied intervals and a request is fitted into the earliest
 * gap that can hold it. That makes the result independent of the order the
 * drivers happen to be processed in, which a simple "next free time" counter
 * would not be.
 */
export interface ReloadSlot {
  /** When loading actually starts — arrival, or later if every position was busy. */
  start: number;
  /** Minutes spent waiting for a position. */
  wait: number;
  /** 1-based position, for explaining the plan. */
  position: number;
  /** How many trucks were ahead of this one. */
  queuedBehind: number;
}

export class ReloadYard {
  private readonly lanes: { start: number; end: number }[][];

  constructor(positions: number) {
    const n = Math.max(1, Math.floor(positions || 1));
    this.lanes = Array.from({ length: n }, () => []);
  }

  /** Book the earliest position that can take `duration` at or after `arrival`. */
  reserve(arrival: number, duration: number): ReloadSlot {
    let bestStart = Infinity;
    let bestLane = 0;
    for (let i = 0; i < this.lanes.length; i++) {
      const start = this.earliestFit(this.lanes[i], arrival, duration);
      if (start < bestStart - 1e-9) { bestStart = start; bestLane = i; }
    }
    const lane = this.lanes[bestLane];
    /* Inserted in place, after any booking that starts at the same minute — exactly where the
       stable sort this replaced put it, without sorting the lane on every reload. */
    let at = lane.length;
    while (at > 0 && lane[at - 1].start > bestStart) at--;
    lane.splice(at, 0, { start: bestStart, end: bestStart + duration });
    return {
      start: bestStart,
      wait: Math.max(0, bestStart - arrival),
      position: bestLane + 1,
      queuedBehind: this.busyAt(arrival),
    };
  }

  /** Earliest time ≥ arrival where `duration` fits between existing bookings. */
  private earliestFit(lane: { start: number; end: number }[], arrival: number, duration: number): number {
    let t = arrival;
    for (const b of lane) {
      if (b.end <= t + 1e-9) continue;
      if (b.start >= t + duration - 1e-9) return t;   // fits in the gap before b
      t = Math.max(t, b.end);
    }
    return t;
  }

  private busyAt(time: number): number {
    let n = 0;
    for (const lane of this.lanes) {
      for (const b of lane) {
        if (b.start <= time + 1e-9 && b.end > time + 1e-9) { n++; break; }
      }
    }
    return n;
  }
}
