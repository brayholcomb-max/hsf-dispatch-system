/**
 * Shared vocabulary for the whole application.
 *
 * The single most important idea here: capacity and order size are always
 * expressed in Junior-equivalents (JE). Piece counts are loading instructions,
 * never capacity math.
 */

export const PACKAGE_CODES = ["JUNIOR", "SOPHOMORE", "FRESHMAN"] as const;
export type PackageCode = (typeof PACKAGE_CODES)[number];

export const DELIVERY_KINDS = ["STACKED", "DUMPED"] as const;
export type DeliveryKind = (typeof DELIVERY_KINDS)[number];

export const DRIVER_PREFERENCES = [
  "STRONGLY_PREFERRED",
  "PREFERRED",
  "NORMAL",
  "USE_LESS",
] as const;
export type DriverPreference = (typeof DRIVER_PREFERENCES)[number];

export const DRIVER_PREFERENCE_LABELS: Record<DriverPreference, string> = {
  STRONGLY_PREFERRED: "Strongly preferred",
  PREFERRED: "Preferred",
  NORMAL: "Normal",
  USE_LESS: "Use less",
};

/**
 * How much we believe a time constraint.
 *
 * The distinction is the whole point: an intake form that says "10:00 AM" is a
 * PREFERRED window, not a HARD one, until someone actually confirms it. Treating
 * every form entry as hard is what makes hand-built routes so expensive.
 */
export const WINDOW_KINDS = ["HARD", "PROMISED", "ACCEPTABLE", "PREFERRED"] as const;
export type WindowKind = (typeof WINDOW_KINDS)[number];

/** Windows the optimizer may not violate. */
export const BINDING_WINDOW_KINDS: readonly WindowKind[] = ["HARD", "PROMISED"];

export const WOOD_STATUSES = ["AVAILABLE", "TIGHT", "NEED_MORE", "OUT"] as const;
export type WoodStatus = (typeof WOOD_STATUSES)[number];

export const WOOD_STATUS_LABELS: Record<WoodStatus, string> = {
  AVAILABLE: "Wood available",
  TIGHT: "Getting tight",
  NEED_MORE: "Need additional wood",
  OUT: "Out",
};

export const LOAD_POINT_KINDS = ["BARN", "STAGING", "OTHER"] as const;
export type LoadPointKind = (typeof LOAD_POINT_KINDS)[number];

export const PLAN_PROFILES = [
  "RECOMMENDED",
  "LOWEST_COST",
  "BALANCED",
  "FAVOR_PREFERRED",
  "MANUAL",
] as const;
export type PlanProfile = (typeof PLAN_PROFILES)[number];

export const PLAN_PROFILE_LABELS: Record<PlanProfile, string> = {
  RECOMMENDED: "Recommended",
  LOWEST_COST: "Lowest expected paid time",
  BALANCED: "More balanced",
  FAVOR_PREFERRED: "Favor preferred drivers",
  MANUAL: "Manual edits",
};

export const DRIVER_EVENT_TYPES = [
  "ARRIVED_AT_BARN",
  "START_LOAD",
  "LEFT_LOAD_POINT",
  "ARRIVED_CUSTOMER",
  "DELIVERY_COMPLETE",
  "PROBLEM",
  "RELOAD_NEEDED",
  "RETURNED_TO_BARN",
  "ROUTE_COMPLETE",
] as const;
export type DriverEventType = (typeof DRIVER_EVENT_TYPES)[number];

export const PAYMENT_METHODS = ["CASH", "CHECK", "VENMO", "CARD", "PREPAID"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PERIODS = ["ANY", "MORNING", "AFTERNOON", "EVENING"] as const;
export type Period = (typeof PERIODS)[number];

/** Rough clock ranges used only to turn a fuzzy intake phrase into a soft window. */
export const PERIOD_RANGES: Record<Exclude<Period, "ANY">, [number, number]> = {
  MORNING: [8 * 60, 12 * 60],
  AFTERNOON: [12 * 60, 17 * 60],
  EVENING: [16 * 60, 19 * 60],
};
