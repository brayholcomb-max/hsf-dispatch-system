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

/* ---------------------------------------------------------------------------
   STORED VALUES THAT MAY BE A DATE OR AN INSTANT (ops-integrity-1, 2026-10-07)
   --------------------------------------------------------------------------- */

/* The Georgia day of a stored value. A bare YYYY-MM-DD is already a business date and is returned as
   it is. An instant with its zone written on it (`...Z`, `...-04:00`) is asked of Georgia: from 8 PM
   EDT (7 PM EST) its UTC date is already tomorrow. A stamp with no zone at all is taken at its word
   (its own written date), because guessing a zone for it would be a second policy. */
const ZONED_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;
export function businessDayOf(value) {
  const s = String(value === null || value === undefined ? '' : value).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (ZONED_INSTANT.test(s)) return businessDate(Date.parse(s));
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

/* "2026-10-03 9:41 PM": an instant as a person in Georgia reads it, for words on a card. Never a
   UTC clock dressed as a local one. */
export function businessStamp(value) {
  const s = String(value === null || value === undefined ? '' : value).trim();
  if (!ZONED_INSTANT.test(s)) return s ? s.slice(0, 16).replace('T', ' ') : '';
  const ms = Date.parse(s);
  return businessDate(ms) + ' ' + (businessClock(ms) || '');
}

/* The half-open UTC window from the start of business day `from` to the end of business day `to`
   (inclusive days). For SQL over instant columns: `col >= startIso AND col < endIso`. */
export function businessWindow(from, to = from) {
  const a = businessDayRange(from), b = businessDayRange(to);
  if (!a || !b) return null;
  return { startIso: a.startIso, endIso: b.endIso };
}

/* The UTC window of a business YEAR ('2026'): Georgia's New Year to Georgia's New Year. */
export function businessYearWindow(year) {
  const y = String(year || '');
  if (!/^\d{4}$/.test(y)) return null;
  return businessWindow(y + '-01-01', y + '-12-31');
}

/* SQL: does a row's business day fall in [from, to]? For tables that hold a stated business date
   (may be NULL) beside an instant, e.g. expenses (business_date, occurred_at), or only an instant,
   e.g. cash_custody.created_at. The stated date wins; a UTC instant (`...Z`) is placed by Georgia's
   window; anything else is taken at its written date. `substr(stamp, 1, 10)` alone put everything
   recorded after 8 PM EDT on the next day (ops-integrity-1). Returns { sql, binds }. */
export function storedDaySql({ dateCol = null, stampCol }, from, to = from) {
  const w = businessWindow(from, to);
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  if (!stampCol || !DAY.test(String(from)) || !DAY.test(String(to))) return { sql: '0', binds: [] };
  /* An open-ended range ('0000-01-01' .. '9999-12-31') has no real window edge: keep it open rather
     than compare against '+010000-…', which sorts below every real instant. */
  const iso4 = (x) => typeof x === 'string' && /^\d{4}-/.test(x);
  const startIso = w && iso4(w.startIso) ? w.startIso : '0000';
  const endIso = w && iso4(w.endIso) ? w.endIso : '9999-12-31T99';
  const sql = '(CASE' +
    (dateCol ? ` WHEN ${dateCol} IS NOT NULL THEN ${dateCol} BETWEEN ? AND ?` : '') +
    ` WHEN ${stampCol} LIKE '%Z' THEN (${stampCol} >= ? AND ${stampCol} < ?)` +
    ` ELSE substr(${stampCol}, 1, 10) BETWEEN ? AND ? END)`;
  return { sql, binds: [...(dateCol ? [from, to] : []), startIso, endIso, from, to] };
}

/* The UTC instant of a Georgia WALL-CLOCK time on a business date ("back at 19:40" on 2026-11-01).
   Not the day's start plus minutes: on the two DST days the wall clock and elapsed time part by an
   hour (on 2026-11-01, midnight + 20 h is 7 PM EST, not 8 PM). The offset is asked at the moment
   itself, the way startOfBusinessDay does it. */
export function businessInstant(date, hhmm) {
  const d = String(date || '');
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || '').trim());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !m) return null;
  const wall = Date.parse(d + 'T' + String(m[1]).padStart(2, '0') + ':' + m[2] + ':00Z');
  if (!isFinite(wall)) return null;
  const offset = offsetMsAt(Date.parse(d + 'T12:00:00Z'));
  let t = wall + offset;
  const refined = offsetMsAt(t);
  if (refined !== offset) t = wall + refined;
  return new Date(t).toISOString();
}
