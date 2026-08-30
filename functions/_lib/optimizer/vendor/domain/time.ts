/**
 * Times of day are minutes after local midnight. Dates are "YYYY-MM-DD" strings.
 *
 * This operation runs in one county. Storing wall-clock minutes avoids an entire
 * class of timezone bugs and keeps the optimizer arithmetic trivially inspectable.
 */

export function minutesToClock(min: number): string {
  const m = Math.round(min);
  const total = ((m % 1440) + 1440) % 1440;
  const h24 = Math.floor(total / 60);
  const mm = total % 60;
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(mm).padStart(2, "0")} ${suffix}`;
}

/** Compact form for dense tables: "9:05a". */
export function minutesToShortClock(min: number): string {
  const m = Math.round(min);
  const total = ((m % 1440) + 1440) % 1440;
  const h24 = Math.floor(total / 60);
  const mm = total % 60;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(mm).padStart(2, "0")}${h24 >= 12 ? "p" : "a"}`;
}

/** Accepts "9", "9:30", "9:30 AM", "0930", "14:05", "2pm". Returns null if unparseable. */
export function parseClock(input: string): number | null {
  const s = input.trim().toLowerCase().replace(/\./g, "");
  if (!s) return null;

  const m = s.match(/^(\d{1,2})(?::?(\d{2}))?\s*(am|pm|a|p)?$/);
  if (!m) return null;

  let hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const mer = m[3];

  if (minute > 59) return null;
  if (mer) {
    if (hour < 1 || hour > 12) return null;
    const pm = mer.startsWith("p");
    if (hour === 12) hour = pm ? 12 : 0;
    else if (pm) hour += 12;
  } else if (hour > 23) return null;

  return hour * 60 + minute;
}

export function formatDuration(minutes: number): string {
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `${h} hr` : `${h} hr ${rem} min`;
}

export function formatHours(minutes: number): string {
  return `${(minutes / 60).toFixed(2)} hrs`;
}

/** Round a minute value to the nearest `step`, away from zero on ties. */
export function roundToStep(min: number, step: number): number {
  return Math.round(min / step) * step;
}

// --- date helpers -------------------------------------------------------------
//
// Anything that turns a real instant into a business date or wall-clock minute
// goes through the Eastern-time module. The server may be anywhere; the barn is
// in Georgia. See domain/tz.ts for the reasoning.

import { easternDateISO, easternDayOfWeek, easternMinuteOfDay } from "./tz.ts";

/** Today's business date, Eastern time — regardless of server timezone. */
export function todayISO(now: Date = new Date()): string {
  return easternDateISO(now);
}

export function addDaysISO(date: string, days: number): string {
  // Pure calendar arithmetic on the date string; UTC noon avoids any DST edge.
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  dt.setUTCDate(dt.getUTCDate() + days);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function dayOfWeek(date: string): string {
  return DAY_NAMES[easternDayOfWeek(date)];
}

export function formatDateLong(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return `${DAY_NAMES[easternDayOfWeek(date)]}, ${MONTH_NAMES[m - 1]} ${d}`;
}

export function formatDateShort(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return `${DAY_NAMES[easternDayOfWeek(date)].slice(0, 3)}, ${MONTH_NAMES[m - 1].slice(0, 3)} ${d}`;
}

/**
 * Minutes after Eastern midnight for an instant — used when capturing driver
 * events and completion-text timestamps, so an event at 1:00 PM at the barn is
 * minute 780 even when the server thinks it is 5:00 PM UTC.
 */
export function dateToMinutes(d: Date): number {
  return easternMinuteOfDay(d);
}
