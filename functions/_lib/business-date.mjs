/* WHAT DAY IT IS, WHERE HSF ACTUALLY DELIVERS (5.0H.60, Phase 3).

   HSF delivers firewood in Ball Ground, Georgia. The day it is there is the
   only day the business has. The server runs in UTC, and for four or five
   hours every evening those two disagree.

   THE DEFECT, EXACTLY. `new Date().toISOString().slice(0, 10)` is the UTC
   date. In daylight time Georgia is UTC-4, so at 8:00 PM on a Saturday evening
   the server's idea of "today" rolls over to Sunday while a driver is still
   out delivering. Fifteen places in the production code asked the question
   that way.

   WHAT THAT COSTS, in the order it would have hurt:

     A driver with an active Saturday route becomes CLOSED at 8 PM, because
     work-state compares the route's date against a "today" that has moved on.

     An unfinished stop flips from LEFT_OPEN to DAY_ENDED at 8 PM — the same
     evening the driver might still be at the customer's house.

     Tomorrow's day-before texts become due four hours early, so a customer
     expecting Saturday hears from HSF on Thursday evening.

     Readiness, money-by-driver, system health and the roster all quietly
     answer about the wrong day for the last four hours of every working
     evening — which is exactly when somebody is most likely to be looking.

   THE RULE, and it is one line:

     WHEN A REAL INSTANT BECOMES THE BUSINESS DATE "TODAY", ASK GEORGIA.

   And its counterpart, which matters just as much:

     PURE CALENDAR ARITHMETIC ON A YYYY-MM-DD STRING STAYS IN UTC.

   Adding a day to '2026-09-05' is not a question about time zones; it is
   string arithmetic, and doing it at UTC noon is safe across every DST
   boundary. Converting those to Eastern would be cargo-culting the fix into
   places that were never wrong.

   ONE POLICY, ONE MODULE. `reprediction.mjs` already had a correct local-time
   reader for its own projections, and `acknowledgment.mjs` had one for
   display. Neither was reachable as a general answer to "what day is it", so
   fifteen callers each invented the wrong one. This is the general answer. */

export const BUSINESS_TZ = 'America/New_York';

/* THE BUSINESS DATE OF AN INSTANT. Pass nothing for right now.

   Intl does the DST arithmetic, which is the entire reason not to hand-roll an
   offset: the second Sunday in March and the first in November move, and a
   hard-coded -4 or -5 is wrong for half the year either way. */
export function businessDate(instant = Date.now()) {
  const d = instant instanceof Date ? instant : new Date(instant);
  if (isNaN(d.getTime())) return null;
  try {
    /* en-CA formats as YYYY-MM-DD, which is the shape every date column here
       already holds. */
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: BUSINESS_TZ, year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(d);
  } catch {
    /* An engine with no time-zone data is worse than one with the wrong
       answer only if it pretends. UTC is the honest fallback and the caller
       gets the same answer it used to get. */
    return d.toISOString().slice(0, 10);
  }
}

/* Today, in Georgia. The replacement for
   `new Date().toISOString().slice(0, 10)` wherever that meant "today". */
export const businessToday = (now = Date.now()) => businessDate(now);

/* The clock time in Georgia, as minutes from midnight. Used where a decision
   depends on how far through the working day it is. */
export function businessMinutes(instant = Date.now()) {
  const d = instant instanceof Date ? instant : new Date(instant);
  if (isNaN(d.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: BUSINESS_TZ, hour: '2-digit', minute: '2-digit', hour12: false
    }).formatToParts(d);
    const get = (t) => (parts.find((p) => p.type === t) || {}).value;
    const h = Number(get('hour')), m = Number(get('minute'));
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return (h % 24) * 60 + m;
  } catch { return null; }
}

/* THE CLOCK TIME IN GEORGIA AS "HH:MM", for comparing with a stored setting
   like `day_before_send_by: '18:00'` (5.0H.79G).

   `messages.mjs` compared that setting with `new Date().toTimeString()`, which
   on a Worker is UTC. From about 2 PM on a Friday every day-before card read
   OVERDUE, and after 5:15 PM they told the owner to send Saturday's texts
   "first thing tomorrow morning" — the evening he was meant to send them. */
export function businessHHMM(instant = Date.now()) {
  const m = businessMinutes(instant);
  if (m === null) return null;
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

/* THE CLOCK TIME IN GEORGIA, IN WORDS. "9:34 AM".

   Added in 5.0H.62 because `driver-reminder.mjs` needed to tell a driver what
   time his phone stopped, and the guard below correctly refused to let it spell
   `America/New_York` out for itself. A second file naming the timezone is a
   second policy being born; the answer is to widen this module, not the
   allow-list. */
export function businessClock(instant) {
  const d = instant instanceof Date ? instant : new Date(instant);
  if (isNaN(d.getTime())) return null;
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: BUSINESS_TZ, hour: 'numeric', minute: '2-digit'
    }).format(d);
  } catch { return null; }
}

/* ---------------------------------------------------------------------------
   CALENDAR ARITHMETIC — deliberately NOT time-zone aware
   --------------------------------------------------------------------------- */

/* Days added to a YYYY-MM-DD string. Anchored at UTC noon so no DST shift can
   ever move it across a boundary: noon is twelve hours from either edge, and
   the largest DST jump is one. */
export function addDays(date, days) {
  const s = String(date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const t = Date.parse(s + 'T12:00:00Z');
  if (!isFinite(t)) return null;
  return new Date(t + Number(days) * 86400000).toISOString().slice(0, 10);
}

export const tomorrowOf = (date) => addDays(date, 1);
export const yesterdayOf = (date) => addDays(date, -1);

/* Whole days between two YYYY-MM-DD strings, positive when `b` is later. */
export function daysBetween(a, b) {
  const ta = Date.parse(String(a) + 'T12:00:00Z');
  const tb = Date.parse(String(b) + 'T12:00:00Z');
  if (!isFinite(ta) || !isFinite(tb)) return null;
  return Math.round((tb - ta) / 86400000);
}

/* Is this business date in the past, as Georgia counts it? The comparison that
   decides whether a day is over — and the one that must never say a Saturday
   ended at 8 PM on Saturday. */
export const isPastBusinessDate = (date, now = Date.now()) => {
  const d = String(date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  return d < businessToday(now);
};

/* The day of the week of a business date, 0 = Sunday. Pure string arithmetic:
   a date with no instant attached has no time zone to be wrong about. */
export function dayOfWeek(date) {
  const t = Date.parse(String(date) + 'T12:00:00Z');
  if (!isFinite(t)) return null;
  return new Date(t).getUTCDay();
}

/* ---------------------------------------------------------------------------
   THE UTC WINDOW OF A BUSINESS DAY
   --------------------------------------------------------------------------- */

/* THE FOURTH SHAPE OF THE SAME DEFECT, and the one that hides in SQL.

   `date(c.occurred_at) = date(?)` reads naturally and is wrong for the same
   reason everything else here was wrong: `occurred_at` is stored as a UTC
   instant, SQLite's `date()` returns its UTC date, and the bound parameter is
   a Georgia business date. A message confirmed at 8:20 PM on Saturday was
   stored as Sunday and vanished from "sent today" the moment it was sent.

   The fix is NOT `date(occurred_at, '-4 hours')`. A hard-coded offset is wrong
   for half the year and wrong on both DST weekends. Instead the caller asks
   for the half-open UTC window the business day occupies and compares
   instants:

     const { startIso, endIso } = businessDayRange(today);
     ... WHERE c.occurred_at >= ? AND c.occurred_at < ?

   Half-open on purpose: midnight belongs to the day that is starting, and a
   closed upper bound would count one instant twice. */
export function businessDayRange(date) {
  const d = String(date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  return { startIso: startOfBusinessDay(d), endIso: startOfBusinessDay(addDays(d, 1)) };
}

/* The UTC instant at which a Georgia calendar day begins.

   Found by asking what the offset is near that moment rather than by assuming
   one. Noon on the day is used as the probe because it is never inside a DST
   transition, then the midnight guess is corrected once using the offset that
   actually applies at the guess — which resolves the spring-forward hour, when
   local midnight itself is unambiguous but the offset either side is not. */
function startOfBusinessDay(date) {
  const guess = (off) => Date.parse(date + 'T00:00:00Z') + off;
  let offset = offsetMsAt(Date.parse(date + 'T12:00:00Z'));
  let t = guess(offset);
  const refined = offsetMsAt(t);
  if (refined !== offset) t = guess(refined);
  return new Date(t).toISOString();
}

/* How far UTC is ahead of Georgia at a given instant, in milliseconds.
   Positive: 4 hours in daylight time, 5 in standard time. */
function offsetMsAt(instant) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: BUSINESS_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    }).formatToParts(new Date(instant));
    const g = (t) => (parts.find((p) => p.type === t) || {}).value;
    const asUtc = Date.parse(
      g('year') + '-' + g('month') + '-' + g('day') + 'T' +
      String(g('hour') % 24).padStart(2, '0') + ':' + g('minute') + ':' + g('second') + 'Z');
    if (!isFinite(asUtc)) return 0;
    return instant - asUtc;
  } catch { return 0; }
}
