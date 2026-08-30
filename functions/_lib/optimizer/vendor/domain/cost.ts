/**
 * The cost model, and how long things take.
 *
 * Delivery cost at HSF is labor, and labor is a *span*, not a sum of tasks: the
 * clock starts when the driver reaches the barn and stops when he leaves it at
 * the end. Waiting for a customer's window is therefore just as expensive as
 * driving, which is why the optimizer is allowed to move soft windows.
 *
 * Fuel and mileage are not reimbursed, so miles are reported but never priced.
 *
 * SERVICE TIME. The previous build modelled time on site as a straight line in
 * volume, which is wrong in both directions at once. A Sophomore is a third of a
 * Junior of wood but nowhere near a third of the work — you still park, greet,
 * walk the barrow out, and tidy up. So each package carries its own measured
 * baseline instead, stacked and dumped separately, and dumped is emphatically
 * not a fixed fraction of stacked.
 */

import type { Assumptions } from "./assumptions.ts";
import type { DeliveryKind } from "./types.ts";

export function laborCents(paidMinutes: number, a: Assumptions): number {
  return Math.round((paidMinutes / 60) * a.driverHourlyCents);
}

export function laborDollars(paidMinutes: number, a: Assumptions): number {
  return (paidMinutes / 60) * (a.driverHourlyCents / 100);
}

export function formatCents(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatDollars(dollars: number): string {
  return formatCents(Math.round(dollars * 100));
}

// ---------------------------------------------------------------------------
// Service time
// ---------------------------------------------------------------------------

/** The per-package baselines. These come from the package definition. */
export interface PackageServiceBaseline {
  stackedMinutes: number;
  dumpedMinutes: number;
}

export interface ServiceTimeInput {
  baseline: PackageServiceBaseline;
  delivery: DeliveryKind;
  presenceRequired: boolean;
  collectsPaymentAtDoor: boolean;
  /** The operator's "this one will take longer" allowance. */
  extraMinutes?: number;
}

/** Estimated minutes on site for one delivery. */
export function serviceMinutes(input: ServiceTimeInput, a: Assumptions): number {
  const base =
    input.delivery === "DUMPED"
      ? input.baseline.dumpedMinutes
      : input.baseline.stackedMinutes;

  const presence = input.presenceRequired ? a.presentCustomerMinutes : 0;
  const payment = input.collectsPaymentAtDoor ? a.cashCollectionMinutes : 0;

  return base + presence + payment + (input.extraMinutes ?? 0);
}

export function collectsPaymentAtDoor(paymentMethod: string | null | undefined): boolean {
  if (!paymentMethod) return false;
  return paymentMethod === "CASH" || paymentMethod === "CHECK";
}

/**
 * Operational starting points, from the SOP. Every one is editable and every one
 * is a candidate for correction by real timestamps.
 *
 * Dumped figures are separate measurements, not a fraction of stacked: dumping a
 * Junior is ~30-35 minutes against ~60 stacked, which is a much smaller saving
 * than "no stacking" suggests, because most of the trip is not stacking.
 */
export const PACKAGE_SERVICE_BASELINES: Record<string, PackageServiceBaseline> = {
  FRESHMAN: { stackedMinutes: 10, dumpedMinutes: 6 },
  SOPHOMORE: { stackedMinutes: 30, dumpedMinutes: 18 },
  JUNIOR: { stackedMinutes: 60, dumpedMinutes: 32 },
  CUSTOM: { stackedMinutes: 55, dumpedMinutes: 30 },
};

export function defaultBaselineFor(code: string): PackageServiceBaseline {
  return PACKAGE_SERVICE_BASELINES[code] ?? PACKAGE_SERVICE_BASELINES.CUSTOM;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

/**
 * Loading effort in person-minutes. Divided among whoever is helping — see
 * `optimizer/barn.ts` for how that plays out across the morning queue.
 */
export function loadWorkMinutes(
  juniorEquivalents: number,
  point: { loadMinutesBase: number; loadMinutesPerJE: number },
): number {
  return point.loadMinutesBase + point.loadMinutesPerJE * juniorEquivalents;
}

/**
 * Elapsed time to load, given how many people are on it.
 *
 * Two people around one tailgate are not twice as fast as one, and a fifth
 * person is in the way. `loadingHelperEfficiency` is the honest unknown here;
 * it is configurable and flagged as the first thing real loading data should fix.
 */
export function loadElapsedMinutes(
  workMinutes: number,
  helpers: number,
  a: Assumptions,
): number {
  const effective = Math.max(1, Math.min(helpers, a.loadingMaxHelpers));
  const speedup = 1 + a.loadingHelperEfficiency * (effective - 1);
  return workMinutes / speedup;
}
