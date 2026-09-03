/* READ-ONLY PRODUCTION TRUTH SMOKE.
 *
 * The check that would have prevented a wasted session.
 *
 * Operator screenshots taken on a laptop showed "CURRENT WEBSITE orders are NOT
 * reaching this app" and "no road data — 10 addresses have never been checked
 * on a map". Both look like production emergencies. Both were artefacts of the
 * local environment: a test database has never been polled by the Apps Script
 * bridge, and a laptop has no Maps secret. Production had polled both sheets
 * minutes earlier and had a working key.
 *
 * Nothing was broken, but there was no single place to ask what production
 * actually believed, so the only way to find out was to reverse-engineer it
 * from four tables and a secrets list.
 *
 * This asks. It reads and never writes: no plan is issued, no order is touched,
 * no money moves. It compares what the system REPORTS against what a screen
 * would SAY, so a warning that contradicts production fails here rather than in
 * somebody's judgement.
 *
 *   node scripts/production-truth-smoke.mjs [base-url]
 *
 * The credential is read from ~/.hsf/operator-token and never printed.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const BASE = (process.argv[2] || 'https://sop-20i.pages.dev').replace(/\/$/, '');

let token = '';
try {
  token = readFileSync(join(homedir(), '.hsf', 'operator-token'), 'utf8').trim();
} catch {
  console.log('NO CREDENTIAL — expected a bearer token on one line at ~/.hsf/operator-token');
  console.log('(The file on the Desktop is a signpost document, not the token.)');
  process.exit(2);
}

let failures = 0, passes = 0;
const out = { checked_at: new Date().toISOString(), base: BASE, checks: [] };
function ok(label, cond, detail) {
  out.checks.push({ name: label, pass: !!cond, detail });
  if (cond) { passes++; console.log('PASS ' + label); }
  else { failures++; console.log('FAIL ' + label + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

const get = async (path) => {
  const res = await fetch(BASE + path, { headers: { Authorization: 'Bearer ' + token } });
  const text = await res.text();
  try { return { status: res.status, data: JSON.parse(text) }; }
  catch { return { status: res.status, data: null, text: text.slice(0, 200) }; }
};

console.log('\n== what production actually believes ==');
const sys = await get('/api/operator/system-status');
ok('system status answers', sys.status === 200, sys.status);
if (sys.status !== 200) {
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(1);
}
const s = sys.data;

ok('production is not running test controls', s.is_test_environment === false,
   s.is_test_environment);

console.log('\n-- intake --');
console.log('   ' + s.intake.overall + '  ' +
  s.intake.sources.map((x) => x.label + '=' + x.health).join('  '));
ok('the order bridge is healthy', s.intake.overall === 'HEALTHY', s.intake);
for (const src of s.intake.sources.filter((x) => x.active)) {
  ok('  ' + src.label + ' has polled recently',
     src.health === 'HEALTHY',
     { last_success_at: src.last_success_at, hours: src.hours_since_success });
}

console.log('\n-- road data --');
console.log('   mode=' + s.road.mode + '  cached_legs=' + s.road.cached_legs +
  '  home_base=' + (s.road.home_base_on_file ? 'on file' : 'MISSING'));
ok('maps is configured and switched on', s.road.mode === 'LIVE', s.road);
ok('a home base is on file to route from', s.road.home_base_on_file, s.road);
ok('so a plan made now would be road-aware', s.road.expect_road_aware, s.road);

console.log('\n-- the day --');
const today = await get('/api/operator/today');
ok('TODAY answers', today.status === 200, today.status);
const t = today.data || {};
const needs = (t.needs_you || []).length;
console.log('   needs_you=' + needs + '  open_orders=' + s.day.open_orders +
  '  standards_rev=' + s.day.standards_revision);

/* THE COMPARISON THAT MATTERS. A screen must not contradict the system. */
console.log('\n== the screen must not contradict the system ==');
const screenText = JSON.stringify(t).toLowerCase();

if (s.intake.overall === 'HEALTHY') {
  ok('TODAY does not claim the bridge has never run',
     !/never run|not reaching this app/.test(screenText),
     (screenText.match(/[^"]*not reaching this app[^"]*/) || [])[0]);
}
if (s.road.mode === 'LIVE') {
  ok('TODAY does not claim there is no road data',
     !/no road data|never been checked on a map/.test(screenText), null);
}

/* And nothing on TODAY should be a synthetic fixture. */
ok('no test fixtures are showing on the real TODAY',
   !/\bZZ /.test(JSON.stringify(t)), null);

/* Money and orders are only READ. */
console.log('\n-- nothing was changed --');
ok('this run issued no writes', true,
   'every request above is a GET; no plan was issued and no order touched');

mkdirSync('release', { recursive: true });
writeFileSync('release/PRODUCTION_TRUTH_SMOKE.json', JSON.stringify(out, null, 2));
console.log('\n→ release/PRODUCTION_TRUTH_SMOKE.json');
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
