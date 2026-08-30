/**
 * High School Firewood operates in Forsyth County, Georgia. Business time is
 * America/New_York, full stop.
 *
 * The previous build leaned on the server's local timezone: `new Date()` for
 * "today", `getHours()` for minutes-after-midnight, a local-time Date for the
 * Google departure timestamp. On a laptop in Georgia that works by coincidence.
 * Deployed to any normal host — which runs UTC — every one of those breaks at
 * once: "today" flips over at 8 PM Eastern, an 8:00 AM plan means 8:00 UTC
 * (3 or 4 AM at the barn), and Google gets asked about traffic in the middle of
 * the night.
 *
 * So: every conversion between an absolute instant and a business date or
 * wall-clock minute goes through this module, and nothing else in the codebase
 * is allowed to call getHours()/getFullYear() on a Date that represents a real
 * moment. DST is handled by deriving the zone offset per-instant from
 * Intl.DateTimeFormat rather than hardcoding -5/-4.
 */

export const BUSINESS_TZ = "America/New_York";

const partsFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** What the clock on the barn wall reads at this instant. */
export function easternWallClock(instant: Date): WallClock {
  const parts = partsFormat.formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get("year"),
    month: get("month"),
    // hourCycle quirk: "24" for midnight under some ICU versions.
    day: get("day"),
    hour: get("hour") % 24,
    minute: get("minute"),
    second: get("second"),
  };
}

/** The business date ("YYYY-MM-DD") at this instant. */
export function easternDateISO(instant: Date = new Date()): string {
  const w = easternWallClock(instant);
  return `${w.year}-${String(w.month).padStart(2, "0")}-${String(w.day).padStart(2, "0")}`;
}

/** Minutes after Eastern midnight at this instant. */
export function easternMinuteOfDay(instant: Date = new Date()): number {
  const w = easternWallClock(instant);
  return w.hour * 60 + w.minute + w.second / 60;
}

/**
 * The UTC offset (minutes east of UTC, so Eastern is negative) in force at a
 * given instant. Derived, not hardcoded, which is what makes DST free.
 */
export function easternOffsetMinutes(instant: Date): number {
  const w = easternWallClock(instant);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return Math.round((asUtc - instant.getTime()) / 60_000);
}

/**
 * The absolute instant of "this business date, this many minutes after
 * midnight, Eastern time".
 *
 * Two-pass: guess the offset from noon of that date (safely inside the day for
 * any DST rule), build the instant, then re-derive the offset at that instant
 * and correct. Handles both DST transitions; for the 1-2 AM hole in spring the
 * result lands on the real instant the clock showed after springing forward,
 * which is the sane reading of "1:30 AM" on a day when 1:30 AM did not exist.
 */
export function easternToUtc(date: string, minuteOfDay: number): Date {
  const [y, m, d] = date.split("-").map(Number);

  const noonGuess = new Date(Date.UTC(y, m - 1, d, 12));
  let offset = easternOffsetMinutes(noonGuess);

  let instant = new Date(Date.UTC(y, m - 1, d, 0, minuteOfDay - offset));
  const check = easternOffsetMinutes(instant);
  if (check !== offset) {
    instant = new Date(Date.UTC(y, m - 1, d, 0, minuteOfDay - check));
    offset = check;
  }
  return instant;
}

/** Day of week (0 = Sunday) for a business date. */
export function easternDayOfWeek(date: string): number {
  // Noon UTC on that calendar date is the same weekday in Eastern time.
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
}
