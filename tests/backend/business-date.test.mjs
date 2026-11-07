/* WHAT DAY IT IS, WHERE HSF ACTUALLY DELIVERS (5.0H.60, Phase 3).
 *
 * HSF delivers firewood in Ball Ground, Georgia. The day it is there is the
 * only day the business has. The server runs in UTC, and in daylight time
 * those two disagree for four hours every evening.
 *
 * `new Date().toISOString().slice(0, 10)` is the UTC date. Fifteen places in
 * the production code asked "what is today" that way, so at 8:00 PM on a
 * Saturday evening — with a driver still out — the server's today rolled over
 * to Sunday.
 *
 * WHAT THAT WOULD HAVE COST, in the order it hurts:
 *
 *   a driver with an active Saturday route becomes CLOSED at 8 PM
 *   an unfinished stop flips to DAY_ENDED the same evening it happened
 *   tomorrow's day-before texts go out four hours early
 *   readiness, money, health and the roster answer about the wrong day for
 *   the last four hours of every working evening
 *
 * The rule is one line: WHEN A REAL INSTANT BECOMES THE BUSINESS DATE "TODAY",
 * ASK GEORGIA. And its counterpart matters as much: PURE CALENDAR ARITHMETIC
 * ON A YYYY-MM-DD STRING STAYS IN UTC, because adding a day to a string is not
 * a question about time zones and converting it would be cargo-culting the fix
 * into code that was never wrong.
 */

import { businessDate, businessToday, businessMinutes, addDays, tomorrowOf,
         yesterdayOf, daysBetween, isPastBusinessDate, dayOfWeek, BUSINESS_TZ,
         businessDayRange }
  from '../../functions/_lib/business-date.mjs';
import { workStateFor } from '../../functions/_lib/work-state.mjs';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const at = (iso) => new Date(iso);

/* ==========================================================================
   1. THE SATURDAY EVENING THE OWNER NAMED
   ========================================================================== */

console.log('\n== a Saturday does not end at eight in the evening ==');
{
  eq('the business runs on Georgia time', BUSINESS_TZ, 'America/New_York');

  /* September, so daylight time: Georgia is UTC-4. */
  eq('7:59 PM Eastern is Saturday', businessDate(at('2026-09-05T23:59:00Z')), '2026-09-05');
  eq('8:00 PM Eastern is STILL Saturday', businessDate(at('2026-09-06T00:00:00Z')), '2026-09-05');
  eq('  even though UTC has already rolled over',
     at('2026-09-06T00:00:00Z').toISOString().slice(0, 10), '2026-09-06');
  eq('11:59 PM Eastern is still Saturday', businessDate(at('2026-09-06T03:59:00Z')), '2026-09-05');
  eq('12:00 AM Eastern is Sunday', businessDate(at('2026-09-06T04:00:00Z')), '2026-09-06');

  /* THE FOUR HOURS THAT WERE WRONG. */
  const wrongFor = ['2026-09-06T00:00:00Z', '2026-09-06T01:30:00Z',
                    '2026-09-06T02:45:00Z', '2026-09-06T03:59:00Z'];
  for (const iso of wrongFor) {
    const utc = at(iso).toISOString().slice(0, 10);
    const biz = businessDate(at(iso));
    ok('  at ' + iso + ' UTC said ' + utc + ' and Georgia says ' + biz, utc !== biz, null);
  }
}

console.log('\n== the clock, for decisions that depend on how late it is ==');
{
  eq('8:00 PM Eastern is minute 1200', businessMinutes(at('2026-09-06T00:00:00Z')), 20 * 60);
  eq('9:00 AM Eastern is minute 540', businessMinutes(at('2026-09-05T13:00:00Z')), 9 * 60);
  eq('midnight Eastern is minute 0', businessMinutes(at('2026-09-06T04:00:00Z')), 0);
}

console.log('\n== daylight saving, both directions ==');
{
  /* Spring forward 2026: 2 AM becomes 3 AM on 8 March. */
  eq('1:59 AM before the jump is 8 March', businessDate(at('2026-03-08T06:59:00Z')), '2026-03-08');
  eq('3:00 AM after the jump is still 8 March', businessDate(at('2026-03-08T07:00:00Z')), '2026-03-08');
  eq('the evening before is 7 March', businessDate(at('2026-03-08T04:59:00Z')), '2026-03-07');

  /* Fall back 2026: 1 AM happens twice on 1 November. */
  eq('the first 1:30 AM is 1 November', businessDate(at('2026-11-01T05:30:00Z')), '2026-11-01');
  eq('the second 1:30 AM is also 1 November', businessDate(at('2026-11-01T06:30:00Z')), '2026-11-01');
  eq('and 8 PM on the Saturday before is 31 October',
     businessDate(at('2026-11-01T00:00:00Z')), '2026-10-31');

  /* A ROUTE DATE MUST NOT SHIFT ACROSS EITHER BOUNDARY. */
  eq('adding a day across spring forward', addDays('2026-03-07', 1), '2026-03-08');
  eq('  and the day after that', addDays('2026-03-08', 1), '2026-03-09');
  eq('adding a day across fall back', addDays('2026-10-31', 1), '2026-11-01');
  eq('  and the day after that', addDays('2026-11-01', 1), '2026-11-02');
  eq('going backwards across spring forward', addDays('2026-03-09', -1), '2026-03-08');
}

console.log('\n== calendar arithmetic is deliberately NOT time-zone aware ==');
{
  eq('tomorrow of a Saturday', tomorrowOf('2026-09-05'), '2026-09-06');
  eq('yesterday of a Saturday', yesterdayOf('2026-09-05'), '2026-09-04');
  eq('a week is seven days', daysBetween('2026-09-05', '2026-09-12'), 7);
  eq('  and it is signed', daysBetween('2026-09-12', '2026-09-05'), -7);
  eq('across spring forward it is still one day',
     daysBetween('2026-03-07', '2026-03-08'), 1);
  eq('across fall back too', daysBetween('2026-10-31', '2026-11-01'), 1);
  eq('Saturday is day 6', dayOfWeek('2026-09-05'), 6);
  eq('  and Sunday is day 0', dayOfWeek('2026-09-06'), 0);
  eq('nonsense in, null out', addDays('not a date', 1), null);
}

console.log('\n== a day in the past, as Georgia counts it ==');
{
  eq('Saturday is not past at 8 PM on Saturday',
     isPastBusinessDate('2026-09-05', at('2026-09-06T00:00:00Z')), false);
  eq('  nor at 11:59 PM',
     isPastBusinessDate('2026-09-05', at('2026-09-06T03:59:00Z')), false);
  eq('it IS past at midnight',
     isPastBusinessDate('2026-09-05', at('2026-09-06T04:00:00Z')), true);
  eq('and a future day is never past',
     isPastBusinessDate('2026-09-12', at('2026-09-06T04:00:00Z')), false);
}

/* ==========================================================================
   2. NO PRODUCTION CODE ASKS UTC WHAT DAY IT IS
   ========================================================================== */

console.log('\n== the defect cannot come back one file at a time ==');
{
  const walk = (dir, out = []) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.(mjs|js)$/.test(name)) out.push(p);
    }
    return out;
  };
  /* EVERY ROOT THAT CAN DECIDE WHAT DAY IT IS (5.0H.71).
   *
   * This walked `functions/` and nothing else, so the whole CLIENT was exempt
   * from a guard whose entire purpose is to stop this defect coming back one
   * file at a time. It came back in six places: TODAY, MONEY, `nextSaturday`,
   * the Add-revenue and Record-past-delivery prefills, and the Driver's
   * readiness-date fallback — every one of them turning an instant into a date
   * through UTC, and every one of them wrong for the last four hours of every
   * working evening in Georgia.
   *
   * A guard that covers only the half of the codebase somebody remembered is
   * not a guard. `deploy/` is excluded because it is a generated copy of these
   * same files and would double-count every finding. */
  const CLIENT_FILES = ['app.js', 'driver-shared.mjs', 'driver-sync.mjs',
                        'driver-location.mjs', 'event-queue.mjs', 'sop-data.js',
                        'pricing.js', 'service-worker.js', 'precache-manifest.js',
                        'business-date-client.js'];
  const files = walk(join(ROOT, 'functions'))
    .concat(walk(join(ROOT, 'operator')))
    .concat(walk(join(ROOT, 'workers')))
    .concat(CLIENT_FILES.map((f) => join(ROOT, f)).filter((f) => existsSync(f)));
  ok('there is production code to check', files.length > 40, files.length);
  ok('  and it includes the Operator app',
     files.some((f) => /operator\/operator\.js$/.test(f)), null);
  ok('  and the Driver app',
     files.some((f) => /\/app\.js$/.test(f)), null);
  ok('  and the notifier Worker',
     files.some((f) => /workers\//.test(f)), null);
  ok('  and never the generated deploy copy',
     !files.some((f) => /\/deploy\//.test(f)), null);

  /* THREE SHAPES OF THE SAME MISTAKE, and the first version of this guard only
     caught one of them. That gap was not theoretical: it let eight files keep
     the defect through a pass that was specifically about fixing it, and the
     gate found them only because it happened to run at 8 PM Eastern.

       1. `new Date().toISOString().slice(0, 10)`            — today, in UTC
       2. `new Date(Date.now() ± N).toISOString().slice(0,10)` — a neighbouring
          day derived from an instant, which is the same bug one day over
       3. `someStoredTimestamp.slice(0, 10)`                 — an instant that
          was WRITTEN in UTC, sliced back into a date and compared to a
          business date. This is how a card checked ten seconds ago reported
          that it had not been checked today.

     Anchored string arithmetic — `Date.parse(day + 'T12:00:00Z')` — is
     deliberately NOT matched. That is the correct pattern and the policy says
     so; flagging it would push people away from the right answer. */
  const offenders = [];
  const sliceOffenders = [];
  for (const f of files) {
    if (/business-date\.mjs$/.test(f)) continue;    // the module that explains it
    if (/business-date-client\.js$/.test(f)) continue;  // its client twin, same reason
    const src = readFileSync(f, 'utf8');
    /* Comments describe the defect on purpose; only code counts. */
    const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
    const rel = f.replace(ROOT + '/', '');

    /* Shapes 1 and 2: an instant, optionally offset, turned into a date.
       `Date.parse(<string> + 'T12:00:00Z')` is excluded by requiring that what
       is inside `new Date(...)` is not a parse of an anchored day string. */
    for (const m of code.matchAll(/new Date\(([^()]*(?:\([^()]*\)[^()]*)*)\)\.toISOString\(\)\.slice\(0,\s*10\)/g)) {
      const inner = m[1];
      if (/T12:00:00Z/.test(inner)) continue;        // anchored calendar arithmetic — correct
      if (/^\s*(?:parsed|t|ta|tb)\s*$/.test(inner)) continue;  // a parsed external date, not "now"
      offenders.push(rel + '  ←  new Date(' + inner.trim().slice(0, 40) + ')');
    }

    /* Shape 3: a stored instant sliced back to a date. Only flagged where the
       result is compared with, or bound alongside, a business date — a bare
       slice for display is wrong more quietly and is caught by review. */
    for (const m of code.matchAll(/(\w+(?:\.\w+)*)\s*\|\|\s*''\)?\.slice\(0,\s*10\)\s*===|\bts\.slice\(0,\s*10\)/g)) {
      sliceOffenders.push(rel + '  ←  ' + m[0].slice(0, 44));
    }
  }
  eq('no production file turns an instant into a UTC "today"', offenders.length, 0, offenders);
  eq('and none compares a stored UTC instant against a business date',
     sliceOffenders.length, 0, sliceOffenders);

  /* SHAPE 4, AND THE ONE THAT HIDES BEST, because it reads like English:

       WHERE date(c.occurred_at) = date(?)

     `occurred_at` is a UTC instant, SQLite's `date()` gives its UTC date, and
     the bound parameter is a Georgia business date. A day-before text
     confirmed at 8:20 PM on Saturday was stored as Sunday and disappeared from
     "sent today" the instant it was recorded. Three library files and one
     endpoint carried this after the JavaScript had already been fixed.

     Also flagged: `date(<column>, '-4 hours')` and any other literal hour
     offset, which is the tempting wrong fix — right for half the year, wrong
     on both DST weekends. `businessDayRange()` exists so neither is needed. */
  const sqlOffenders = [];
  for (const f of files) {
    if (/business-date\.mjs$/.test(f)) continue;
    const code = readFileSync(f, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
    const rel = f.replace(ROOT + '/', '');
    for (const m of code.matchAll(/date\(\s*\w+(?:\.\w+)?\s*\)\s*=\s*date\(/g)) {
      sqlOffenders.push(rel + '  ←  ' + m[0]);
    }
    for (const m of code.matchAll(/date\(\s*\w+(?:\.\w+)?\s*,\s*'[+-]\d+\s*hours?'/g)) {
      sqlOffenders.push(rel + '  ←  hard-coded offset ' + m[0].slice(0, 40));
    }
  }
  eq('and no SQL compares a UTC instant date against a business date',
     sqlOffenders.length, 0, sqlOffenders);

  /* The window helper is DST-correct in both directions, which is the whole
     reason it exists rather than a subtracted constant. */
  const spring = businessDayRange('2026-03-08');   // clocks go forward
  const fall = businessDayRange('2026-11-01');     // clocks go back
  const hours = (w) => (Date.parse(w.endIso) - Date.parse(w.startIso)) / 3600000;
  eq('the spring-forward business day is 23 hours long', hours(spring), 23);
  eq('the fall-back business day is 25 hours long', hours(fall), 25);
  eq('an ordinary business day is 24 hours long', hours(businessDayRange('2026-09-05')), 24);
  eq('a business day starts at local midnight, expressed in UTC',
     businessDayRange('2026-09-05').startIso, '2026-09-05T04:00:00.000Z');
  ok('and the window is half-open, so midnight belongs to the day that starts',
     businessDayRange('2026-09-05').endIso === businessDayRange('2026-09-06').startIso);

  /* And the helper is genuinely used, not merely present. */
  let users = 0;
  for (const f of files) {
    if (/business-date\.mjs$/.test(f)) continue;
    if (/businessToday|businessDate\(/.test(readFileSync(f, 'utf8'))) users++;
  }
  ok('and the shared helper is used widely', users >= 15, users);

  /* ONE POLICY, AND THE FILES ALLOWED TO SPELL THE TIMEZONE OUT.

     A second timezone constant somewhere is how two answers start to exist.
     Every file below was read and is a clock READER — it turns an instant into
     a time or a date for display or projection, which is the same policy this
     module holds, not a competing one. A new name appearing in this list is a
     second policy being born, and that is what this assertion catches.

       business-date.mjs   this module: the policy itself
       reprediction.mjs    local minutes for the live projection
       acknowledgment.mjs  the business date, for display only
       live-eta.mjs        an arrival time in words
       location.mjs        a last-seen time in words
       delivery-window.mjs names it in a comment about not crossing midnight
       reviews/bridge.js   the business date a review arrived on */
  const ALLOWED_TZ_FILES = [
    'functions/_lib/business-date.mjs',
    'functions/_lib/reprediction.mjs',
    'functions/_lib/acknowledgment.mjs',
    'functions/_lib/live-eta.mjs',
    'functions/_lib/location.mjs',
    'functions/_lib/delivery-window.mjs',
    'functions/api/reviews/bridge.js',
    /* pay-later-1 (5.0H.168.0): "link sent 1:45 PM" / "Sat, Nov 7" in words, a display reader. It reached this
       integrated head without being listed here (found qualifying live-dispatch-1). */
    'functions/_lib/pay-later.mjs',
    /* 5.0H.71, once this guard began covering the client too. */
    'business-date-client.js',   // the client half of the policy — it IS the rule
    'operator/operator.js'       // localTime(): formats a stored instant for a
                                 // person to read in Georgia. A display format,
                                 // not a business-date decision.
  ];
  const tzFiles = files.filter((f) => /America\/New_York/.test(readFileSync(f, 'utf8')))
    .map((f) => f.replace(ROOT + '/', ''));
  const unexpected = tzFiles.filter((f) => ALLOWED_TZ_FILES.indexOf(f) === -1);
  eq('no NEW file invents its own timezone policy', unexpected.length, 0, unexpected);
  ok('  and the known clock readers are still the known ones',
     tzFiles.length <= ALLOWED_TZ_FILES.length, tzFiles);
}

/* ==========================================================================
   3. THE CONSEQUENCES, AS BEHAVIOUR
   ========================================================================== */

console.log('\n== a driver on a live Saturday is not CLOSED at 8 PM ==');
{
  /* work-state decides CLOSED by comparing the route's date to today. With a
     UTC today that comparison flips at 8 PM Eastern and a driver who is still
     out is reported as finished. Proved against the function, with a stub
     database, because the decision is what matters and not the plumbing. */
  const db = {
    prepare(sql) {
      return {
        bind() { return this; },
        async first() {
          if (/FROM driver_devices/.test(sql)) return { id: 'dev_1', last_seen_at: null };
          if (/FROM routes/.test(sql)) {
            return { id: 'rte_1', status: 'APPROVED', version: 1,
                     route_date: '2026-09-05', data_mode: 'PRODUCTION',
                     practice_session_id: null };
          }
          if (/FROM route_departures/.test(sql)) {
            return { departed_at: '2026-09-05T12:58:00Z', released_at: null,
                     blocked_reason: null };
          }
          if (/FROM route_stops/.test(sql)) return { total: 2, settled: 0 };
          return null;
        }
      };
    }
  };

  const eightPm = await workStateFor(db, 'drv_1',
    { date: '2026-09-05', now: Date.parse('2026-09-06T00:00:00Z') });
  eq('at 8:00 PM Eastern he is still working', eightPm.state, 'ACTIVE_PRODUCTION');

  const lateEvening = await workStateFor(db, 'drv_1',
    { date: '2026-09-05', now: Date.parse('2026-09-06T03:30:00Z') });
  eq('at 11:30 PM Eastern he is STILL working', lateEvening.state, 'ACTIVE_PRODUCTION');

  const nextDay = await workStateFor(db, 'drv_1',
    { date: '2026-09-05', now: Date.parse('2026-09-06T05:00:00Z') });
  eq('at 1:00 AM Sunday the day is finished', nextDay.state, 'CLOSED');
  eq('  because the day rolled, not because he stopped', nextDay.closed_by, 'DAY_ROLLED');
}

console.log('\n== and the default date is Georgia\'s, not UTC\'s ==');
{
  /* With no date supplied, work-state must fall back to the business date. */
  const emptyDb = { prepare() { return { bind() { return this; }, async first() { return null; } }; } };
  const s = await workStateFor(emptyDb, 'drv_1', { now: Date.parse('2026-09-06T02:00:00Z') });
  eq('an unqualified read on Saturday evening is about Saturday', s.date, '2026-09-05');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
