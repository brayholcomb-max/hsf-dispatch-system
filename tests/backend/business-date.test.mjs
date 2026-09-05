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
         yesterdayOf, daysBetween, isPastBusinessDate, dayOfWeek, BUSINESS_TZ }
  from '../../functions/_lib/business-date.mjs';
import { workStateFor } from '../../functions/_lib/work-state.mjs';
import { readdirSync, readFileSync, statSync } from 'node:fs';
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
  const files = walk(join(ROOT, 'functions'));
  ok('there is production code to check', files.length > 40, files.length);

  const offenders = [];
  for (const f of files) {
    if (/business-date\.mjs$/.test(f)) continue;    // the module that explains it
    const src = readFileSync(f, 'utf8');
    /* Comments describe the defect on purpose; only code counts. */
    const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
    if (/new Date\(\s*(?:now|Date\.now\(\))?\s*\)\.toISOString\(\)\.slice\(0,\s*10\)/.test(code)) {
      offenders.push(f.replace(ROOT + '/', ''));
    }
  }
  eq('no production file turns an instant into a UTC "today"', offenders.length, 0, offenders);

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
    'functions/api/reviews/bridge.js'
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
