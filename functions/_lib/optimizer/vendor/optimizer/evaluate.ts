/**
 * Scoring a candidate solution.
 *
 * The heavy lifting — shared barn loading, time-dependent travel, arrival
 * selection, return-to-barn rules — lives in `schedule.ts`. This file turns a
 * DaySchedule into one comparable number, in dollars, so every trade-off the
 * optimizer makes is in the same currency the business pays in.
 *
 * The score is:
 *
 *   labor                          the only real cash cost
 *   + fairness penalty             only past a configurable hour spread
 *   + preference adjustment        per driver-hour, by operator preference
 *   + soft window penalty          per minute outside an unconfirmed preference
 *   + short shift penalty          calling someone out for 70 minutes is rude
 *   + unassigned order penalty     dominates everything else
 */

import { laborDollars } from "../domain/cost.ts";
import { scheduleDay, type DaySchedule, type DriverSchedule, type Violation } from "./schedule.ts";
import type { OptInput, Solution } from "./model.ts";

export type { DaySchedule, DriverSchedule, Violation };
export { loadJE, pointById } from "./schedule.ts";

export interface Evaluation {
  feasible: boolean;
  violations: Violation[];
  schedules: DriverSchedule[];
  /** The headline business number. */
  paidMinutes: number;
  laborDollars: number;
  driveMinutes: number;
  serviceMinutes: number;
  barnMinutes: number;
  helpingMinutes: number;
  waitMinutes: number;
  /** no-idle-1: minutes drivers sit parked for a customer's window to open, and what the objective charged for it. */
  idleMinutes: number;
  idleOverGraceMinutes: number;
  idlePenalty: number;
  /** no-idle-1: minutes of arrival outside what customers were TOLD, and what it was priced. */
  toldEarlyMinutes: number;
  toldLateMinutes: number;
  slackShortMinutes?: number;
  toldPenalty: number;
  flexEarlyMinutes: number;
  flexLateMinutes: number;
  flexPenalty: number;
  miles: number;
  loadCount: number;
  stopCount: number;
  unassignedCount: number;
  /** Objective breakdown, all in dollars so the trade-offs stay comparable. */
  score: number;
  fairnessPenalty: number;
  preferenceAdjustment: number;
  softWindowPenalty: number;
  shortShiftPenalty: number;
  unassignedPenalty: number;
  /** SAT-CREW: owner-selected drivers left with no work, priced (0 when none were selected). */
  ownerIdlePenalty: number;
  /** SAT-CREW: loads finishing after OWNER OUT BY, priced (0 unless ownerOutPenalize). */
  ownerOutPenalty: number;
  /** logistics-next-1: visit minutes before sunrise or after sunset, and what they were priced. */
  afterDarkMinutes: number;
  afterDarkPenalty: number;
  /** SAT-CREW: when the last load or reload of the day finishes loading (the owner's barn work ends). */
  ownerOutMin: number | null;
  /** SAT-CREW: every load that finishes loading after ownerOutByMin. */
  ownerLateLoads: Array<{ driverIndex: number; loadIndex: number; loadStart: number; loadEnd: number; minutesLate: number }>;
  workloadSpreadHours: number;
  /** Arrival policy the scheduler chose, and what staggering was worth. */
  staggered: boolean;
  staggerSavingMinutes: number;
  staggerOpportunity: DaySchedule["staggerOpportunity"];
  barnOrder: number[];
  loadingStrategy: DaySchedule["loadingStrategy"];
  barnSearch: DaySchedule["barnSearch"];
}

export const INFEASIBLE_SCORE = Number.POSITIVE_INFINITY;

/* THE OWNER'S CREW AND THE OWNER'S BARN (SAT-CREW, 2026-09-29).
 *
 * The cheapest plan treats the fewest drivers it needs as the most it will use, so a third driver who
 * said YES got no work and silently disappeared. When the owner SELECTS a committed driver, leaving him
 * home is priced at OWNER_IDLE_PENALTY — far above what one more short shift costs (≈$35 of labour plus
 * at most $42 of short-shift penalty) and deliberately BELOW the $400 serve-everyone floor, so no customer
 * is ever dropped to give a selected driver work. A driver no feasible plan can use stays home and the
 * adapter names why.
 *
 * OWNER OUT BY: every load finishing after the owner's deadline is priced — a flat step plus a minute
 * rate, capped at OWNER_OUT_LOAD_CAP per load, so it is the first thing the search trades cost for and
 * still always below a customer (400). Hard limits (promises, trucks, driver hours) are violations and
 * are never traded for it. */
export const OWNER_IDLE_PENALTY = 350;
export const OWNER_OUT_LOAD_STEP = 150;
export const OWNER_OUT_PER_MINUTE = 1;
export const OWNER_OUT_LOAD_CAP = 300;

/** When the owner's barn work ends, and which loads end after his deadline. Pure over a schedule. */
export function ownerOut(schedules: DriverSchedule[], deadline: number | null | undefined) {
  let last: number | null = null;
  const late: Evaluation["ownerLateLoads"] = [];
  for (const sch of schedules) {
    sch.loads.forEach((l, i) => {
      /* THE OWNER LOADS THE MORNING, NOT THE RELOADS (owner, 2026-10-03). A reload follows a
         driver's first deliveries, so it can never finish before an owner who leaves mid-morning;
         counting it made OWNER OUT BY unreachable on any day with a reload. The rule the owner set:
         no reload after he leaves depends on him; the driver reloads from the staged piles. */
      if (i > 0) return;
      const end = Number.isFinite(l.depart) ? l.depart : l.loadStart + l.loadElapsedMinutes;
      if (!Number.isFinite(end)) return;
      if (last === null || end > last) last = end;
      if (deadline !== null && deadline !== undefined && Number.isFinite(deadline) && end > deadline + 1e-9) {
        late.push({ driverIndex: sch.driverIndex, loadIndex: i + 1, loadStart: l.loadStart, loadEnd: end,
          minutesLate: end - deadline });
      }
    });
  }
  return { last, late };
}

/* HOW MANY DAYS THE PLANNER HAS SCORED, EVER, IN THIS ISOLATE (planner-speed-2). A counter, not a
   clock: the search budget in solve.ts and scripts/planner-scale-bench.mjs read differences of it,
   so the work a plan may do is a property of the day, never of how busy the machine was. */
let evaluations = 0;
export function evaluationCount(): number { return evaluations; }

export function evaluate(sol: Solution, input: OptInput, detail = true): Evaluation {
  evaluations++;
  const a = input.assumptions;
  const w = input.weights;

  const day = scheduleDay(sol, input, detail);

  let paidMinutes = 0;
  let driveMinutes = 0;
  let serviceMinutes = 0;
  let barnMinutes = 0;
  let helpingMinutes = 0;
  let waitMinutes = 0;
  let idleMinutes = 0;
  let idleOverGraceMinutes = 0;
  let toldEarlyMinutes = 0;
  let toldLateMinutes = 0;
  let slackShortMinutes = 0;
  let flexEarlyMinutes = 0;
  let flexLateMinutes = 0;
  let miles = 0;
  let loadCount = 0;
  let stopCount = 0;
  let softMiss = 0;
  let labor = 0;
  let preferenceAdjustment = 0;
  let shortShiftPenalty = 0;
  let minHours = Infinity;
  let maxHours = 0;

  for (const schedule of day.drivers) {
    const driver = input.drivers[schedule.driverIndex];

    paidMinutes += schedule.paidMinutes;
    driveMinutes += schedule.driveMinutes;
    serviceMinutes += schedule.serviceMinutes;
    barnMinutes += schedule.barnMinutes;
    helpingMinutes += schedule.helpingMinutes;
    waitMinutes += schedule.waitMinutes;
    idleMinutes += schedule.idleMinutes || 0;
    idleOverGraceMinutes += schedule.idleOverGraceMinutes || 0;
    toldEarlyMinutes += schedule.toldEarlyMinutes || 0;
    toldLateMinutes += schedule.toldLateMinutes || 0;
    slackShortMinutes += schedule.slackShortMinutes || 0;
    flexEarlyMinutes += schedule.flexEarlyMinutes || 0;
    flexLateMinutes += schedule.flexLateMinutes || 0;
    miles += schedule.miles;
    loadCount += schedule.loads.length;
    for (const l of schedule.loads) stopCount += l.stops.length;
    softMiss += schedule.softMissMinutes;

    const hours = schedule.paidMinutes / 60;
    if (hours < minHours) minHours = hours;
    if (hours > maxHours) maxHours = hours;
    labor += laborDollars(schedule.paidMinutes, a);
    preferenceAdjustment += (w.preferenceValuePerHour[driver.preference] ?? 0) * hours;

    // Drivers travel a real distance just to reach the barn. A mathematically
    // cheap 70-minute shift is an operationally unreasonable ask, so it carries
    // a cost — soft, so overwhelming value can still justify it.
    if (schedule.paidMinutes < a.minimumShiftMinutes) {
      shortShiftPenalty +=
        (a.minimumShiftMinutes - schedule.paidMinutes) * a.shortShiftPenaltyPerMinute;
    }
  }

  /* DAYLIGHT IS SOFT (logistics-next-1, owner 2026-10-31: "I don't think there should be a hard deadline around
     daylight"). Minutes of a visit outside sunrise-sunset are priced at afterDarkPenaltyPerMinute (the soft-window
     rate, $3 an hour): enough to prefer the same day in daylight, never enough to leave a customer out (the cheapest
     customer is worth more than a whole evening of it). No daylight on the input (tests, old callers): nothing. */
  const light = a.daylight;
  let afterDarkMinutes = 0;
  if (light && (Number.isFinite(light.sunset_min) || Number.isFinite(light.sunrise_min))) {
    for (const schedule of day.drivers) {
      for (const l of schedule.loads) {
        for (const st of l.stops) {
          const arr = st.arrival, dep = Number.isFinite(st.departure) ? st.departure : st.arrival;
          if (Number.isFinite(light.sunset_min)) afterDarkMinutes += Math.max(0, dep - Math.max(arr, light.sunset_min));
          if (Number.isFinite(light.sunrise_min)) afterDarkMinutes += Math.max(0, Math.min(dep, light.sunrise_min) - arr);
        }
      }
    }
  }
  const afterDarkPenalty = afterDarkMinutes * (Number(a.afterDarkPenaltyPerMinute) || 0);

  /* A DRIVER IS NEVER WAITING AROUND (no-idle-1, owner 2026-11-07: "I do not want a driver to ever be waiting around.
     This should never, ever happen."). Labour already pays for a parked hour at $16; that made a 2 h 47 min wait
     before a 5:00 PM window cost $45, cheaper than almost any re-arrangement, so the search kept it. Each minute
     parked for a customer's window now also costs idlePenaltyPerMinute (default $1, about $76 an hour with the
     wage): the search moves a stop, swaps a driver or arrives early with an ask before it waits. Still far below a
     customer left out (400), so nobody is dropped to avoid a wait. Absent (old callers): 0, plans as before.

     WHAT HSF TOLD THEM IS A SOFT PROMISE. Arriving before the told window is an ask, priced lightly
     (toldEarlyPenaltyPerMinute, well below idle, so asking beats waiting); arriving after it is a broken promise
     and an update text, priced above idle (toldLatePenaltyPerMinute), so a told window is never broken to save a
     wait. Neither is ever a hard bound: the customer's own constraint is the stop's hardIntervals. */
  /* Priced past a short grace per wait (idleGraceMinutes, 15): a few minutes early at a door is arrival rounding,
     not a driver waiting around, and pricing it traded a 9-minute first-stop wait for a whole extra afternoon on
     another driver. Every wait over the grace is priced from its first minute past it. */
  const idlePenalty = idleOverGraceMinutes * (Number(a.idlePenaltyPerMinute) || 0);
  const toldPenalty = toldEarlyMinutes * (Number(a.toldEarlyPenaltyPerMinute) || 0) +
    toldLateMinutes * (Number(a.toldLatePenaltyPerMinute) || 0) +
    /* live-dispatch-1: too little room before a window's end, priced below a broken told window. */
    slackShortMinutes * (Number((a as { windowEndSlackPenaltyPerMinute?: number }).windowEndSlackPenaltyPerMinute) || 0);
  /* OUTSIDE A FLEXIBLE WINDOW (the website's 8-6, owner default 11/7): allowed, as an ask, and priced so the plan only
     goes there when it saves real waiting or serves somebody. */
  const flexPenalty = flexEarlyMinutes * (Number(a.flexEarlyPenaltyPerMinute) || 0) +
    flexLateMinutes * (Number(a.flexLatePenaltyPerMinute) || 0);

  const spread = day.drivers.length > 1 ? maxHours - minHours : 0;
  const fairnessPenalty =
    Math.max(0, spread - w.fairnessSpreadToleranceHours) * w.fairnessPenaltyPerHour;
  const softWindowPenalty = softMiss * w.softWindowPenaltyPerMinute;
  /* WHO gets left out is priced per customer, not per head.
   *
   * A flat penalty says every customer is worth exactly the same to leave
   * behind, which is only true if HSF has no promises and no economics — and it
   * has both. The per-stop figure comes from _lib/priority.mjs; a stop without
   * one falls back to the flat number, so a caller that knows nothing about
   * priority behaves exactly as it did before. */
  const unassignedPenalty = sol.unassigned.reduce((n, stopIndex) => {
    const stop = input.stops[stopIndex];
    const own = stop && stop.deferPenalty;
    return n + (own === null || own === undefined || !Number.isFinite(own)
      ? w.unassignedOrderPenalty : own);
  }, 0);

  let ownerIdlePenalty = 0;
  input.drivers.forEach((dr, d) => {
    if (!dr.ownerRequired) return;
    const has = (sol.driverLoads[d] || []).some((l) => l.stops.length > 0);
    if (!has) ownerIdlePenalty += OWNER_IDLE_PENALTY;
  });
  const out = ownerOut(day.drivers, input.ownerOutByMin);
  const ownerOutPenalty = input.ownerOutPenalize
    ? out.late.reduce((n, l) => n + Math.min(OWNER_OUT_LOAD_CAP, OWNER_OUT_LOAD_STEP + OWNER_OUT_PER_MINUTE * l.minutesLate), 0)
    : 0;

  const score =
    labor +
    fairnessPenalty +
    preferenceAdjustment +
    softWindowPenalty +
    shortShiftPenalty +
    unassignedPenalty +
    ownerIdlePenalty +
    ownerOutPenalty +
    afterDarkPenalty +
    idlePenalty +
    toldPenalty +
    flexPenalty;

  return {
    feasible: day.feasible,
    violations: day.violations,
    schedules: day.drivers,
    paidMinutes,
    laborDollars: labor,
    driveMinutes,
    serviceMinutes,
    barnMinutes,
    helpingMinutes,
    waitMinutes,
    idleMinutes,
    idleOverGraceMinutes,
    idlePenalty,
    toldEarlyMinutes,
    toldLateMinutes,
    slackShortMinutes,
    toldPenalty,
    flexEarlyMinutes,
    flexLateMinutes,
    flexPenalty,
    miles,
    loadCount,
    stopCount,
    unassignedCount: sol.unassigned.length,
    score,
    fairnessPenalty,
    preferenceAdjustment,
    softWindowPenalty,
    shortShiftPenalty,
    unassignedPenalty,
    ownerIdlePenalty,
    ownerOutPenalty,
    afterDarkMinutes,
    afterDarkPenalty,
    ownerOutMin: out.last,
    ownerLateLoads: out.late,
    workloadSpreadHours: spread,
    staggered: day.staggered,
    loadingStrategy: day.loadingStrategy,
    barnSearch: day.barnSearch,
    staggerSavingMinutes: day.staggerSavingMinutes,
    staggerOpportunity: day.staggerOpportunity,
    barnOrder: day.barnOrder,
  };
}

/** Objective only. Infinity when infeasible, so callers can reject by comparison. */
export function scoreSolution(sol: Solution, input: OptInput): number {
  const e = evaluate(sol, input, false);
  return e.feasible ? e.score : INFEASIBLE_SCORE;
}

export function isFeasible(sol: Solution, input: OptInput): boolean {
  return evaluate(sol, input, false).feasible;
}
