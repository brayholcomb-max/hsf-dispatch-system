/* COUNT / NO COUNT IS A PROPERTY OF THE LOAD, NOT A SETTING (5.0H.81E, Stage C1).
 *
 * Every driver's day is a sequence of barn departures. Which of them are
 * counted follows from one physical fact:
 *
 *   A departure with ANOTHER barn reload after it is NO COUNT. More wood has to
 *   be fetched later anyway, so counting an exact outbound amount is paid
 *   labour that buys nothing. The driver fills the truck.
 *
 *   The driver's LAST departure to make deliveries is COUNT. The target is one
 *   total, ceil(remaining pieces x 1.05). Each customer's own counter still
 *   dispenses that customer's exact quantity; the spare comes home.
 *
 * The 5% is wood, so it takes room on the truck. A final load whose deliveries
 * fit exactly but whose count target does not is NOT a feasible final load.
 * `repairFinalLoad` moves work earlier (or adds the reload that is actually
 * needed) until it is; nothing here caps the overage or overloads a truck.
 *
 * This file is the ONLY place the rule is computed. The solver, the approval
 * pagett (loads.mjs), the plan envelope and the stored route snapshot all call
 * it, so the Operator, the Driver and the printed packet cannot disagree.
 *
 * Units, kept apart on purpose: `je` is the planner's capacity unit
 * (junior-equivalents); `pieces` are sticks of wood a person counts. A null
 * `pieces` is UNKNOWN, never zero.
 */

export const COUNT_OVERAGE_PERCENT = 5;

export type BarnCount = "COUNT" | "NO_COUNT";

export interface BandItem {
  id: string;
  je: number;
  pieces: number | null;
  /** A stop an Operator decision fixed to this load. It is never moved. */
  locked?: boolean;
}

const EPS = 1e-9;

export function sumJe(items: BandItem[]): number {
  let n = 0;
  for (const it of items) n += Number(it.je) || 0;
  return n;
}

/** Physical pieces on these deliveries, or null when any of them is unknown. */
export function sumPieces(items: BandItem[]): number | null {
  let n = 0;
  for (const it of items) {
    if (it.pieces === null || it.pieces === undefined || !Number.isFinite(Number(it.pieces))) return null;
    n += Number(it.pieces);
  }
  return n;
}

/* ceil(pieces x 1.05), computed in integers so no rounding mode or float
   representation is ever the thing deciding a count. Always UP: 221 pieces is
   232.05 with the 5%, and the driver counts 233, never 232. */
export function countTargetPieces(pieces: number): number {
  const p = Math.max(0, Math.round(Number(pieces) || 0));
  return Math.ceil((p * (100 + COUNT_OVERAGE_PERCENT)) / 100);
}

/* How much truck the COUNT target itself occupies. With known pieces it is the
   load's own wood scaled by target / pieces, so the rounding up of the target
   is included; with unknown pieces it is the load plus 5%. */
export function countLoadJe(items: BandItem[]): number {
  const je = sumJe(items);
  const pieces = sumPieces(items);
  if (pieces !== null && pieces > 0) return je * countTargetPieces(pieces) / pieces;
  return je * (100 + COUNT_OVERAGE_PERCENT) / 100;
}

export function countFits(items: BandItem[], capacityJe: number): boolean {
  if (!items.length) return true;
  if (countLoadJe(items) <= capacityJe + EPS) return true;
  /* ONE DELIVERY THAT FITS, ITS SPARE BEST EFFORT (owner, 2026-10-02). A last
     load of a single delivery cannot be repartitioned, so a 5% spare that does
     not fit beside it used to make that delivery impossible for the truck: a
     Junior (221 counted, 1.0524 JE) on a 1.05 truck. The owner's rule: the
     delivery goes, the driver fits as much of the spare as he can, and a load
     that carried more is evidence the truck holds more. Two or more deliveries
     still repartition or reload until their spare fits. */
  return items.length === 1 && sumJe(items) <= capacityJe + EPS;
}

/**
 * Make the final load's COUNT target physically fit, keeping delivery order.
 *
 * `loads` are one driver's loads in order. Returns new arrays; the flattened
 * delivery sequence is identical to the input's. Two moves, in this order:
 *
 *   1. the final load's first delivery joins the load before it, when that load
 *      (a NO COUNT load, so its limit is the plain capacity) has room;
 *   2. otherwise the front of the final load becomes its own NO COUNT load and a
 *      reload is added before the rest.
 *
 * A single delivery whose own count target is bigger than the truck cannot be
 * repaired by partitioning; it is returned as it is, and the solver's
 * evaluation names it (COUNT_TARGET) instead of pretending.
 */
export function repairFinalLoad(
  loads: BandItem[][],
  capacityJe: number,
  lockedLoads?: boolean[],
): BandItem[][] {
  const out: BandItem[][] = [];
  const locked: boolean[] = [];
  loads.forEach((l, i) => {
    if (l.length) { out.push(l.slice()); locked.push(!!(lockedLoads && lockedLoads[i])); }
  });
  if (!(capacityJe > 0) || !out.length) return out;

  for (let guard = 0; guard < 10000; guard++) {
    const L = out.length;
    const last = out[L - 1];
    if (countFits(last, capacityJe)) break;
    if (L > 1 && last.length > 1 && !last[0].locked && !locked[L - 1] && !locked[L - 2] &&
        sumJe(out[L - 2]) + last[0].je <= capacityJe + EPS) {
      out[L - 2].push(last.shift() as BandItem);
      continue;
    }
    if (last.length > 1 && !locked[L - 1]) {
      const front: BandItem[] = [];
      while (last.length > 1 && !last[0].locked && !countFits(last, capacityJe) &&
             sumJe(front) + last[0].je <= capacityJe + EPS) {
        front.push(last.shift() as BandItem);
      }
      if (front.length) {
        out.splice(L - 1, 0, front);
        locked.splice(L - 1, 0, false);
        continue;
      }
    }
    break;
  }
  return out;
}

/** What an executed departure froze, as far as the derivation needs it. */
export interface ExecutedBarnEvent {
  load_index: number;
  count: BarnCount;
  count_target_pieces: number | null;
}

export interface InventoryStep {
  order_id: string;
  demand_je: number;
  demand_pieces: number | null;
  before_je: number;
  after_je: number;
}

export interface BarnEvent {
  load_index: number;
  count: BarnCount;
  /** Why, as a code a screen turns into words. */
  why: "ANOTHER_RELOAD_LATER" | "FINAL_DELIVERY_LOAD";
  /** True when this departure already happened; its fields are the frozen ones. */
  executed: boolean;
  deliveries: number;
  order_ids: string[];
  demand_je: number;
  demand_pieces: number | null;
  /** COUNT only, and only when every delivery's pieces are known. */
  count_target_pieces: number | null;
  /** COUNT only: the room the target takes. NO COUNT carries the plain demand. */
  count_target_je: number | null;
  /** Room the planned outbound wood takes: target for COUNT, demand for NO COUNT. */
  outbound_je: number;
  capacity_je: number | null;
  fits: boolean;
  inventory: InventoryStep[];
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * The barn events of one driver's day.
 *
 * `executed` holds departures that already happened. They are copied as frozen
 * and never re-derived: a load that left as NO COUNT stays NO COUNT when a later
 * cancellation changes the day. The FINAL rule is applied to the future loads
 * only, so a day whose remaining deliveries need no more barn trips has no
 * future COUNT at all — which is the truth.
 */
export function deriveBarnEvents(
  loads: BandItem[][],
  capacityJe: number | null,
  executed: ExecutedBarnEvent[] = [],
): BarnEvent[] {
  const present = loads.filter((l) => l.length);
  const done = new Map<number, ExecutedBarnEvent>();
  for (const e of executed || []) done.set(Number(e.load_index), e);
  let lastFuture = -1;
  present.forEach((_, i) => { if (!done.has(i + 1)) lastFuture = i; });
  const cap = capacityJe !== null && capacityJe !== undefined && capacityJe > 0 ? capacityJe : null;

  return present.map((items, i) => {
    const frozen = done.get(i + 1) || null;
    const count: BarnCount = frozen ? frozen.count : (i === lastFuture ? "COUNT" : "NO_COUNT");
    const demandJe = sumJe(items);
    const demandPieces = sumPieces(items);
    const target = count === "COUNT"
      ? (frozen ? frozen.count_target_pieces : (demandPieces !== null ? countTargetPieces(demandPieces) : null))
      : null;
    const targetJe = count === "COUNT" ? countLoadJe(items) : null;
    const outbound = count === "COUNT" ? (targetJe as number) : demandJe;
    let aboard = outbound;
    const inventory: InventoryStep[] = items.map((it) => {
      const before = aboard;
      aboard = before - (Number(it.je) || 0);
      return { order_id: it.id, demand_je: round3(Number(it.je) || 0),
        demand_pieces: it.pieces === undefined ? null : it.pieces,
        before_je: round3(before), after_je: round3(aboard) };
    });
    return {
      load_index: i + 1,
      count,
      why: count === "COUNT" ? "FINAL_DELIVERY_LOAD" : "ANOTHER_RELOAD_LATER",
      executed: !!frozen,
      deliveries: items.length,
      order_ids: items.map((it) => it.id),
      demand_je: round3(demandJe),
      demand_pieces: demandPieces,
      count_target_pieces: target,
      count_target_je: targetJe === null ? null : round3(targetJe),
      outbound_je: round3(outbound),
      capacity_je: cap,
      fits: cap === null ? false : outbound <= cap + EPS,
      inventory,
    };
  });
}

/**
 * The physical invariants of one driver's derived day. Empty means consistent.
 * Checked by the tests and by the approval path before a snapshot is stored.
 */
export function inventoryViolations(events: BarnEvent[], expectedOrderIds?: string[]): string[] {
  const bad: string[] = [];
  const seen = new Set<string>();
  let counts = 0;
  events.forEach((e, i) => {
    if (e.load_index !== i + 1) bad.push("LOAD_INDEX_GAP at " + (i + 1));
    if (e.capacity_je !== null && e.outbound_je > e.capacity_je + EPS && !e.executed) {
      bad.push("OVER_CAPACITY load " + e.load_index + ": " + e.outbound_je + " > " + e.capacity_je);
    }
    for (const step of e.inventory) {
      if (step.before_je < step.demand_je - EPS) bad.push("NEGATIVE_BEFORE_STOP " + step.order_id);
      if (seen.has(step.order_id)) bad.push("DELIVERED_TWICE " + step.order_id);
      seen.add(step.order_id);
    }
    if (e.count === "COUNT" && !e.executed) counts += 1;
    if (e.count === "COUNT" && !e.executed && i !== events.length - 1) bad.push("COUNT_NOT_FINAL load " + e.load_index);
  });
  const future = events.filter((e) => !e.executed);
  if (future.length && counts !== 1) bad.push("FUTURE_COUNT_EVENTS " + counts);
  if (expectedOrderIds) {
    for (const id of expectedOrderIds) if (!seen.has(id)) bad.push("UNACCOUNTED " + id);
    if (seen.size !== expectedOrderIds.length) bad.push("DEMAND_MISMATCH " + seen.size + " vs " + expectedOrderIds.length);
  }
  return bad;
}
