/**
 * The optimizer's world.
 *
 * Nothing in this directory imports Prisma, React, or the network. It takes a
 * plain OptInput and returns a plain Solution, which makes the engine testable
 * and replaceable — a better solver can be dropped in behind the same types.
 */

import type { Assumptions } from "../domain/assumptions.ts";
import type { DriverPreference } from "../domain/types.ts";
import type { TravelMatrix } from "../routing/types.ts";

export interface OptStop {
  orderId: string;
  /** Index into the travel matrix. */
  pointIndex: number;
  juniorEquivalent: number;
  /** Physical pieces of wood, for the COUNT target (count.ts). Null when unknown. */
  pieces?: number | null;
  serviceMinutes: number;
  /** Operator's extra-time allowance, already included in serviceMinutes. */
  extraServiceMinutes: number;
  /** Windows we may not violate (HARD, confirmed boundaries, or PROMISED). */
  hardStart: number | null;
  hardEnd: number | null;
  /**
   * Union of feasible arrival intervals, sorted and disjoint. Null means
   * unconstrained. "9 to noon or 3 to 6" is two entries here — the scheduler
   * picks whichever works, and never intersects them into an impossible window.
   */
  hardIntervals: Array<{ start: number; end: number }> | null;
  /** True when the binding window is a promise the operator actually made. */
  isCommitted: boolean;
  /** Windows we would like to hit but may move. Costed, not enforced. */
  softStart: number | null;
  softEnd: number | null;
  /**
   * WHAT HSF TOLD THE CUSTOMER (no-idle-1): the window the last day-before or update text named, when one was sent.
   * A soft promise: arriving before it costs an ask ("is it okay if I come a little earlier?"), arriving after it
   * costs an update text and a broken promise. Never a hard bound: the customer's own constraint is hardIntervals.
   */
  toldStart?: number | null;
  toldEnd?: number | null;
  /** A FLEXIBLE window (the website's all-day 8-6): arriving outside it is an ask, priced, never a hard bound. */
  flexStart?: number | null;
  flexEnd?: number | null;
  presenceRequired: boolean;
  /**
   * True when this stop's pin is a town-centroid guess or a failed geocode.
   * The plan is still produced, but it says so — a route through a fake point
   * must never look authoritative.
   */
  approximateLocation: boolean;
  /** Display only. */
  customerName: string;
  city: string;
  packageLabel: string;
  /**
   * What it costs the plan to leave THIS customer out, when the day cannot fit
   * everyone. Null falls back to the flat assumptions.unassignedOrderPenalty,
   * which is what every day used before there was a policy.
   *
   * The number is supplied by _lib/priority.mjs and the optimizer does not
   * interpret it: deciding that one customer matters more than another is a
   * business judgement, and a solver that formed its own opinion about customer
   * importance would be a second, invisible policy competing with the written
   * one. This is the whole of the optimizer's knowledge on the subject.
   */
  deferPenalty?: number | null;
}

export interface OptDriver {
  driverId: string;
  truckId: string;
  capacityJuniors: number;
  availableStart: number;
  /** live-dispatch-1: a driver on his first routes: extra barn minutes after his told time, and extra at his first stop. */
  extraStartupMinutes?: number;
  firstStopExtraMinutes?: number;
  /** HSF schedule-calendar-1: the second part of a two-window driver's day. Its first load is queued at the barn
   *  like a reload instead of joining the pooled morning session. Absent for every ordinary driver. */
  soloFirstLoad?: boolean;
  availableEnd: number;
  /* True only when the driver actually committed to that finish time. An
     estimated end is costed, not enforced — see schedule.ts. */
  availableEndIsHard?: boolean;
  /** HSF day-recovery-1 (owner 2026-11-08): what his stated end measures. LAST_DELIVERY (the default, absent): "till 4"
   *  means his last delivery is done by 4 and he goes home, so a hard end is checked against his last stop's finish.
   *  BACK_AT_BARN: he must be back at the barn by it (the drive back and shutdown count). The business ceiling
   *  (dayLatestReturnMin) is unchanged and still measured at the barn. */
  endMeasure?: "LAST_DELIVERY" | "BACK_AT_BARN";
  /** Hard ceiling on paid minutes, from the driver's max desired hours. */
  maxPaidMinutes: number | null;
  preference: DriverPreference;
  /**
   * Cash, checks, equipment and leftover wood normally bring a driver home.
   * False only when the operator has approved an exception for this day.
   */
  returnToBarnRequired: boolean;
  driverName: string;
  truckName: string;
  /**
   * THE OWNER PUT THIS DRIVER ON THE DAY (SAT-CREW, 2026-09-29). A committed driver the owner
   * selected ("use all committed", or "include"). The cheapest plan is free to leave a driver home;
   * a selected one is priced to be used (evaluate.ts OWNER_IDLE_PENALTY) and, if the search still
   * leaves him home, the adapter gives him the cheapest feasible delivery or names why none fits.
   */
  ownerRequired?: boolean;
}

export interface OptLoadPoint {
  id: string;
  pointIndex: number;
  /**
   * SUPPLIER is present so the optimizer can refuse it: wood is bought there,
   * carried to the barn on the trailer, and only then becomes deliverable.
   */
  kind: "BARN" | "SUPPLIER" | "STAGING" | "OTHER";
  isHomeBase: boolean;
  loadMinutesBase: number;
  loadMinutesPerJE: number;
  /** STAGING only: when the wood is actually there. */
  availableFrom: number | null;
  availableTo: number | null;
  /** STAGING only: how much wood is staged, in Junior-equivalents. */
  juniorsAvailable: number | null;
  /** null = any driver may use it. */
  allowedDriverIds: string[] | null;
  /**
   * STAGING only: what it costs the operator to put the wood there. The wood
   * never appears by magic — somebody drives it out on the trailer, and that
   * trip is always shown next to what the drivers save.
   */
  stagingTripMinutes: number | null;
  requiresTrailer: boolean;
  name: string;
}

/**
 * WHERE ONE PARTICULAR RELOAD HAPPENS, BECAUSE THE OPERATOR SAID SO.
 *
 * The barn is the default and stays the default: nobody should have to choose a
 * reload point on an ordinary Saturday. But sometimes Harlan brings the wood out
 * to the driver instead of making the driver drive back for it, and that is a
 * real change to the day rather than a label — the leg into the reload, the
 * reload itself, the leg out, and every arrival after it all move.
 *
 * A pin is scoped to ONE load of ONE driver on ONE day. Pinning load 2 says
 * nothing about load 3, about another driver, or about next Saturday.
 *
 * The solver may still arrange the stops however it likes; it may not move a
 * pinned load somewhere else. That division is deliberate: choosing to carry
 * wood across town is an owner decision with a cost the software cannot see
 * (Harlan's own driving), so the software must never make it on his behalf — and
 * must never quietly undo it either.
 */
export interface ReloadPin {
  driverId: string;
  /** 1-based. Load 1 is where the day starts; a pin on it is ignored. */
  loadIndex: number;
  loadPointId: string;
}

/** A load or stop the operator has pinned. Survives every re-optimization. */
export interface SeedLoad {
  key: string;
  driverId: string;
  loadPointId: string;
  locked: boolean;
  stops: Array<{ orderId: string; locked: boolean }>;
}

export interface OptInput {
  matrix: TravelMatrix;
  /**
   * The geographic points behind the matrix indices, when known. The engine
   * never reads them; the final-route refinement and the map do.
   */
  points?: Array<{ lat: number; lng: number }>;
  stops: OptStop[];
  drivers: OptDriver[];
  loadPoints: OptLoadPoint[];
  homeBaseId: string;
  assumptions: Assumptions;
  /** Weight overrides for alternative plan profiles. */
  weights: OptWeights;
  /** Previously-planned structure, used only to honor locks. */
  seed?: SeedLoad[];
  /** Reloads the operator has placed somewhere other than the barn. */
  reloadPins?: ReloadPin[];
  /**
   * Stops the operator has put FIRST on their driver's day (5.0H.79F).
   *
   * The narrowest route-order decision an owner makes: "this customer first",
   * and nothing about the rest. Reasserted after construction and after search,
   * exactly like a reload pin, so it is an invariant of any solution returned
   * rather than a preference the search might drift away from — and every other
   * stop is still optimised around it.
   */
  firstPins?: FirstPin[];
  /** Deliveries that may not share one truck load (5.0H.80). */
  separations?: LoadSeparation[];
  /** Ceilings a refused load proves, per delivery (5.0H.80). */
  loadCaps?: LoadCap[];
  /** Operator decisions about who delivers (5.0H.81D). */
  driverPins?: DriverPin[];
  /** Operator decisions about the order of a driver's day (5.0H.81D). */
  sequencePins?: SequencePin[];
  /**
   * OWNER OUT BY (SAT-CREW, 2026-09-29): minutes from midnight by which the owner's barn work —
   * every load and reload, including its loading time — should be finished. Drivers may keep
   * delivering after it. Null/absent: no deadline, and the plan is exactly as before.
   */
  ownerOutByMin?: number | null;
  /** Price a load that finishes after ownerOutByMin (first-order preference, below every customer). */
  ownerOutPenalize?: boolean;
}

/**
 * THIS DELIVERY GOES WITH THIS DRIVER, BECAUSE THE OPERATOR SAID SO (5.0H.81D).
 * The solver places it on that driver wherever it costs least and locks it
 * there; where on the route stays the optimizer's choice.
 */
export interface DriverPin {
  orderId: string;
  driverId: string;
}

/**
 * THIS DRIVER'S DELIVERIES IN THIS ORDER, BECAUSE THE OPERATOR ARRANGED THEM
 * (5.0H.81D). Relative order only: the loads, where the reload falls, and the
 * times are recomputed from it, and any delivery not named is placed by the
 * optimizer around the ones that are.
 */
export interface SequencePin {
  driverId: string;
  orderIds: string[];
}

export interface FirstPin {
  orderId: string;
}

/**
 * Two deliveries the owner says cannot be on the truck at the same time
 * (5.0H.80).
 *
 * The narrowest physical fact an owner can give the engine, and deliberately
 * not a capacity correction: junior-equivalents are a model, and a person who
 * has seen the wood and the truck bed knows something the model does not. It
 * constrains membership of a load and nothing else — the search is still free
 * to decide the order, the driver and where the extra reload goes.
 */
export interface LoadSeparation {
  orderIdA: string;
  orderIdB: string;
}

/**
 * A ceiling on any load carrying one particular delivery (5.0H.80).
 *
 * What a refusal actually proves. When the owner says a 2.05-junior-equivalent
 * load with a bulky 220-piece delivery on it will not go on the truck, the
 * honest reading is neither "the truck is smaller than 2.65" nor "those two
 * customers specifically" — swapping in an equivalent delivery would rebuild
 * the same pile of wood. It is: not that much wood, with that delivery aboard.
 * Strictly below the amount that was refused, and never applied to loads the
 * delivery is not on.
 */
export interface LoadCap {
  orderId: string;
  maxJuniorEquivalents: number;
}

export interface OptWeights {
  fairnessSpreadToleranceHours: number;
  fairnessPenaltyPerHour: number;
  preferenceValuePerHour: Record<string, number>;
  softWindowPenaltyPerMinute: number;
  unassignedOrderPenalty: number;
}

export function weightsFromAssumptions(a: Assumptions): OptWeights {
  return {
    fairnessSpreadToleranceHours: a.fairnessSpreadToleranceHours,
    fairnessPenaltyPerHour: a.fairnessPenaltyPerHour,
    preferenceValuePerHour: a.preferenceValuePerHour,
    softWindowPenaltyPerMinute: a.softWindowPenaltyPerMinute,
    unassignedOrderPenalty: a.unassignedOrderPenalty,
  };
}

// --- solution ---------------------------------------------------------------

export interface SolLoad {
  loadPointId: string;
  /** Indices into OptInput.stops. */
  stops: number[];
  /**
   * Stops pinned to this driver. They may be resequenced, and may move between
   * this driver's own loads, but they never end up with a different driver —
   * which is the decision the operator actually made when he pinned them.
   */
  lockedStops: number[];
  /** The whole load is pinned: driver, truck, contents, load point and order. */
  locked: boolean;
}

export interface Solution {
  /** driverLoads[d] is driver d's ordered list of loads for the day. */
  driverLoads: SolLoad[][];
  unassigned: number[];
}

export function emptySolution(driverCount: number): Solution {
  return {
    driverLoads: Array.from({ length: driverCount }, () => []),
    unassigned: [],
  };
}

export function cloneSolution(s: Solution): Solution {
  return {
    driverLoads: s.driverLoads.map((loads) =>
      loads.map((l) => ({
        loadPointId: l.loadPointId,
        stops: l.stops.slice(),
        // Always copied, never shared. Local-search moves mutate these arrays,
        // so handing out a shared "empty" array to save an allocation would let
        // one candidate's pin leak into every other candidate.
        lockedStops: l.lockedStops.slice(),
        locked: l.locked,
      })),
    ),
    unassigned: s.unassigned.slice(),
  };
}

export function newLoad(loadPointId: string): SolLoad {
  return { loadPointId, stops: [], lockedStops: [], locked: false };
}

/** A load the operator has pinned wholesale may not be touched at all. */
export function canModifyLoad(load: SolLoad): boolean {
  return !load.locked;
}

/** A pinned stop stays with its driver and its load. */
export function canRemoveStop(load: SolLoad, stopIndex: number): boolean {
  return !load.locked && !load.lockedStops.includes(stopIndex);
}

/** Drop loads that ended up with no stops. Never drops a locked load. */
export function pruneEmptyLoads(s: Solution): void {
  for (const loads of s.driverLoads) {
    for (let i = loads.length - 1; i >= 0; i--) {
      if (loads[i].stops.length === 0 && !loads[i].locked) loads.splice(i, 1);
    }
  }
}

export function totalStopCount(s: Solution): number {
  let n = 0;
  for (const loads of s.driverLoads) for (const l of loads) n += l.stops.length;
  return n;
}
