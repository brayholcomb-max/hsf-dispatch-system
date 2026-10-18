/* IS ORDER INTAKE WORKING? One answer, used everywhere (order-sync-30min, 2026-10-17).
 *
 * WHY THIS EXISTS. The owner, 10/17: orders must never be lost, and the volume is about to grow three or four
 * times. The Google Apps Script bridge reports in once a minute (apps-script/Code.gs, 50 rows a sheet a minute),
 * and it reports in even when there is nothing new, so a working bridge is never quiet for more than a minute or
 * two. But the ORDER SYNC IS OFF card and Bray's SYSTEM_FAILURE alert waited for SIX HOURS of silence before they
 * said anything. On a busy Saturday that is a morning of orders nobody knows about.
 *
 * So a feed now counts as off after HALF AN HOUR of silence while HSF is open (7:00 AM to 10:00 PM, Georgia
 * time), and after THREE HOURS at night, so a quiet night does not wake Bray for nothing. The sources screen,
 * the system-status page, TODAY and the alert all ask this module, so they can never disagree about whether
 * intake is working.
 *
 * ONCE OFF, IT STAYS OFF UNTIL THE BRIDGE IS HEARD FROM. A feed that went quiet at 9:20 PM is off at 9:50 PM. At
 * 10:00 PM the night threshold applies, and a plain "silent for less than three hours" test would quietly switch
 * the card back off, then raise it again at 12:20 AM and buzz Bray twice for one outage. The rule is therefore
 * about the silence, not about the clock right now: the silence is too long if it has lasted three hours, or if
 * it passed the half-hour mark at any moment while HSF was open. (Any stretch shorter than the nine closed hours
 * whose two ends are both at night lies inside one night, so checking the two ends is enough.)
 *
 * A BRIDGE THAT REPORTS AN ERROR. The bridge records last_error when it reached HSF but the orders failed to save
 * (functions/api/intake/bridge.js), and clears it on the next good poll. That is a broken feed even though it is
 * not quiet, so it counts as off after ERROR_MINUTES without a good poll — a few failed polls in a row, not one
 * blip — on the same day/night terms.
 *
 * The clock is the shared business clock (business-date.mjs). Nothing here names a time zone. */

import { businessMinutes } from './business-date.mjs';

/* HSF's operating hours, as minutes from midnight in Georgia: 7:00 AM up to 10:00 PM. */
export const OPEN_FROM_MINUTE = 7 * 60;
export const OPEN_UNTIL_MINUTE = 22 * 60;

/* How long a feed may be silent before it is off: while open, and at night. */
export const QUIET_MINUTES_OPEN = 30;
export const QUIET_MINUTES_CLOSED = 180;

/* How long a feed may keep failing (bridge reaching HSF, orders not saving) before it is off. */
export const ERROR_MINUTES = 5;

/* The review sheet is not order intake: nothing about a delivery depends on it, it never alerts anybody, and it
   keeps its own slack threshold. */
export const REVIEW_QUIET_MINUTES = 6 * 60;

const at = (v) => (v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v));

/* Is HSF open at this instant? With no time-zone data the answer is yes: a missed alarm costs more than an
   early one. */
export function isOperatingHours(instant = Date.now()) {
  const m = businessMinutes(at(instant));
  if (m === null || m === undefined) return true;
  return m >= OPEN_FROM_MINUTE && m < OPEN_UNTIL_MINUTE;
}

/* Has a silence that began at `since` gone on too long by `now`? `openMinutes` is the limit while HSF is open;
   at night the limit is QUIET_MINUTES_CLOSED. See the header for why both ends of the silence are checked. */
export function silentTooLong(since, now = Date.now(), openMinutes = QUIET_MINUTES_OPEN) {
  const from = at(since), to = at(now);
  if (!Number.isFinite(from)) return true;
  const mins = (to - from) / 60000;
  if (mins >= QUIET_MINUTES_CLOSED) return true;
  if (mins < openMinutes) return false;
  return isOperatingHours(from + openMinutes * 60000) || isOperatingHours(to);
}

/* Whether an error on the source is current: the bridge clears it on a good poll, but a manual SYNC SOURCES NOW
   records a success without touching it, and an error older than the last success is history. */
function errorIsCurrent(s) {
  if (!s || !s.last_error) return false;
  if (!s.last_success_at || !s.last_error_at) return true;
  return at(s.last_error_at) >= at(s.last_success_at);
}

/* ONE ORDER FEED'S HEALTH.
 *
 *   NEVER_RAN  the bridge has never reported in
 *   QUIET      the bridge has stopped reporting in (half an hour while open, three hours at night)
 *   ERRORING   the bridge reports in, but the orders have been failing to save for a few minutes
 *   HEALTHY    anything else
 *
 * `last` is the moment the feed was last known to be working, for "Last arrived …". */
export function orderSourceHealth(s, now = Date.now()) {
  if (!s || !s.last_poll_at) return { state: 'NEVER_RAN', last: null };
  if (silentTooLong(s.last_poll_at, now, QUIET_MINUTES_OPEN)) return { state: 'QUIET', last: s.last_poll_at };
  if (errorIsCurrent(s) &&
      silentTooLong(s.last_success_at || s.last_error_at || s.last_poll_at, now, ERROR_MINUTES)) {
    return { state: 'ERRORING', last: s.last_success_at || null };
  }
  return { state: 'HEALTHY', last: s.last_poll_at };
}

/* The review sheet: quiet after six hours, whatever the time of day. */
export function reviewSourceQuiet(s, now = Date.now()) {
  if (!s || !s.last_poll_at) return false;
  return (at(now) - at(s.last_poll_at)) / 60000 >= REVIEW_QUIET_MINUTES;
}
