/* THE BUSINESS DATE, ON A PHONE (5.0H.71).
 *
 * WHAT WENT WRONG, and it is the same defect 5.0H.60 fixed on the server.
 *
 * The Operator and Driver apps both turned "now" into a date with
 * `new Date().toISOString().slice(0, 10)`. `toISOString` is UTC. Georgia runs
 * four hours behind it in summer, so for the last four hours of every working
 * evening — 8pm to midnight Eastern — that expression returns TOMORROW.
 *
 * The consequences were not cosmetic. TODAY asked the server about the wrong
 * day. MONEY defaulted to the wrong day. "Add revenue" and "Record a past
 * delivery" pre-filled tomorrow's date onto work that happened tonight. And
 * `nextSaturday()` did its arithmetic on local parts and then serialised
 * through UTC, so after 8pm on a Saturday it could return the NEXT Saturday —
 * skipping the day the drivers were still finishing.
 *
 * 5.0H.60 found exactly this on the server, at 8:12pm on a real Saturday, and
 * the fix never crossed into the client. The static gate that was supposed to
 * prevent it walked only `functions/`.
 *
 * THE RULE, and it is the only rule:
 *
 *   ANY conversion of a real INSTANT into HSF's calendar date is done in
 *   America/New_York, on the server and on the phone.
 *
 * Arithmetic on a date that is ALREADY a YYYY-MM-DD string may safely anchor at
 * noon UTC — noon is far enough from either midnight that no timezone can move
 * the day — and that is what `addDays` below does.
 *
 * WHY Intl RATHER THAN AN OFFSET. A fixed -4 or -5 is wrong twice a year, and
 * on the wrong side of a DST boundary it is wrong for an hour in a way nobody
 * would ever notice. `Intl.DateTimeFormat` with an explicit timeZone asks the
 * platform, which knows when the rules changed. It does NOT depend on the
 * device's own timezone or locale — a driver whose phone is set to UTC still
 * gets Georgia's date. */
(function (root) {
  'use strict';

  var ZONE = 'America/New_York';

  /* formatToParts rather than a formatted string, because the parts are
     unambiguous and no locale can reorder them into d/m/y underneath us. */
  function partsIn(instant) {
    var fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false
    });
    var out = {};
    fmt.formatToParts(instant).forEach(function (p) { out[p.type] = p.value; });
    return out;
  }

  /* The business date for an instant. Defaults to now. */
  function businessToday(at) {
    var d = at === undefined || at === null ? new Date() : new Date(at);
    if (isNaN(d.getTime())) d = new Date();
    var p = partsIn(d);
    return p.year + '-' + p.month + '-' + p.day;
  }

  /* Georgia's wall clock, as HH:MM. The day-before send-by rule reads this. */
  function businessClock(at) {
    var p = partsIn(at === undefined || at === null ? new Date() : new Date(at));
    return p.hour + ':' + p.minute;
  }

  /* Date-only arithmetic, anchored at noon so no zone can move the day. */
  function addDays(dateStr, n) {
    var t = Date.parse(String(dateStr) + 'T12:00:00Z');
    if (!isFinite(t)) return null;
    return new Date(t + n * 86400000).toISOString().slice(0, 10);
  }

  /* Which day of the week a YYYY-MM-DD is, without touching a timezone. */
  function dayOfWeek(dateStr) {
    var t = Date.parse(String(dateStr) + 'T12:00:00Z');
    return isFinite(t) ? new Date(t).getUTCDay() : null;
  }

  /* The next Saturday ON OR AFTER the business date.
   *
   * "On or after" is deliberate: at eight o'clock on a Saturday evening the
   * drivers may still be finishing, and the Saturday everybody means is TODAY.
   * The old version computed the delta from local parts and then serialised
   * through UTC, which after 8pm produced next week. */
  function nextSaturday(from) {
    var day = from || businessToday();
    var dow = dayOfWeek(day);
    if (dow === null) return day;
    return addDays(day, (6 - dow + 7) % 7);
  }

  root.HSFBusinessDate = {
    ZONE: ZONE,
    today: businessToday,
    clock: businessClock,
    addDays: addDays,
    dayOfWeek: dayOfWeek,
    nextSaturday: nextSaturday
  };
})(typeof window !== 'undefined' ? window : globalThis);
