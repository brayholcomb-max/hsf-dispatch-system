/* GEORGIA'S DATE, IN THE BROWSER (5.0H.71).

   `toISOString()` is UTC and Georgia runs four hours behind it in summer, so
   for the last four hours of every working evening the Operator and Driver apps
   asked about TOMORROW. TODAY fetched the wrong day. MONEY defaulted to the
   wrong day. "Add revenue" and "Record a past delivery" pre-filled tomorrow's
   date onto work that happened tonight. And `nextSaturday()` did its arithmetic
   on local parts and serialised through UTC, so after 8pm on a Saturday it
   returned NEXT Saturday — skipping the day the drivers were still finishing.

   5.0H.60 found exactly this on the SERVER, at 8:12pm on a real Saturday. The
   fix never crossed into the client, and the static guard that should have
   caught it walked only `functions/`.

   This runs in a real browser at the instants that matter, because that is the
   only way to prove the shipped page behaves — the module can be right while
   the page still calls something else.

     node tests/browser/client-business-date.browser.mjs */

import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome/Chromium found.');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* The instants that matter, expressed in UTC so there is no ambiguity about
   what is being asserted. Saturday 12 September 2026 is EDT (UTC-4). */
const MOMENTS = [
  ['7:59 PM Eastern, Saturday', '2026-09-12T23:59:00Z', '2026-09-12'],
  ['8:00 PM Eastern, Saturday', '2026-09-13T00:00:00Z', '2026-09-12'],
  ['11:59 PM Eastern, Saturday', '2026-09-13T03:59:00Z', '2026-09-12'],
  ['12:00 AM Eastern, Sunday', '2026-09-13T04:00:00Z', '2026-09-13'],
  /* DST boundaries: EST is UTC-5. */
  ['1:30 AM Eastern, the Sunday clocks go back', '2026-11-01T06:30:00Z', '2026-11-01'],
  ['3:00 AM Eastern, the Sunday clocks go forward', '2026-03-08T07:00:00Z', '2026-03-08']
];

try {
  for (const page of ['/', '/operator/']) {
    await chrome.goto(API + page);
    await wait(1800);
    const loaded = await chrome.eval(`(function(){ return typeof HSFBusinessDate; })()`);
    ok(page + ' loads the business-date policy', loaded === 'object', { loaded });
    if (loaded !== 'object') continue;

    console.log('\n== ' + page + ': the business date at each instant ==');
    for (const [words, iso, expected] of MOMENTS) {
      const got = await chrome.eval(
        `(function(){ return HSFBusinessDate.today(new Date(${JSON.stringify(iso)})); })()`);
      eq('  ' + words, got, expected);
    }

    console.log('\n== ' + page + ': nextSaturday is always a Saturday ==');
    for (const [words, iso] of MOMENTS) {
      const r = await chrome.eval(`(function(){
        var day = HSFBusinessDate.today(new Date(${JSON.stringify(iso)}));
        var sat = HSFBusinessDate.nextSaturday(day);
        return { day: day, sat: sat, dow: HSFBusinessDate.dayOfWeek(sat) };
      })()`);
      eq('  ' + words + ' -> a Saturday', r.dow, 6);
      ok('    and never before the business date', r.sat >= r.day, r);
    }

    /* THE ONE THAT BIT. At 8:01 PM on a Saturday the drivers may still be
       finishing, and the Saturday everybody means is TODAY. */
    const stillToday = await chrome.eval(`(function(){
      var day = HSFBusinessDate.today(new Date('2026-09-13T00:01:00Z'));
      return HSFBusinessDate.nextSaturday(day);
    })()`);
    eq('  8:01 PM on Saturday still means THAT Saturday', stillToday, '2026-09-12');

    /* The old expression, for contrast — this is what shipped. */
    const utc = await chrome.eval(
      `(function(){ return new Date('2026-09-13T00:00:00Z').toISOString().slice(0,10); })()`);
    eq('  (the UTC expression that used to be here returned)', utc, '2026-09-13');
    ok('    which is the day AFTER the business date', utc !== '2026-09-12', null);
  }

  console.log('\n== the Operator app itself asks for Georgia\'s date ==');
  {
    await chrome.goto(API + '/operator/');
    await wait(1800);
    /* Not the helper — the app's own functions, reached through the page. */
    const src = await chrome.eval(`(function(){
      var s = document.querySelector('script[src*="operator.js"]');
      return s ? s.getAttribute('src') : null;
    })()`);
    ok('the Operator script is on the page', !!src, src);
    const noUtc = await chrome.eval(`(function(){
      return fetch('/operator/operator.js').then(function(r){ return r.text(); })
        .then(function(t){
          var code = t.replace(/\\/\\*[\\s\\S]*?\\*\\//g, ' ');
          return code.indexOf('new Date().toISOString().slice(0, 10)') === -1;
        });
    })()`);
    ok('  and it contains no UTC instant-to-date conversion', noUtc === true, { noUtc });
  }

  console.log('\n== the Driver app carries the policy offline ==');
  {
    const cached = await chrome.eval(`(function(){
      return fetch('/precache-manifest.js').then(function(r){ return r.text(); })
        .then(function(t){ return t.indexOf('business-date-client.js') !== -1; });
    })()`);
    /* A cold launch at a barn with no signal would otherwise find
       HSFBusinessDate undefined and the Driver app would not start. */
    ok('it is in the offline cache list', cached === true, { cached });
  }
} catch (e) {
  failures++;
  console.log('FAIL suite threw: ' + (e && e.message || e));
} finally {
  await chrome.close();
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
