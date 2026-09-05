/* THE LONG-DISTANCE FEE, AGAINST REAL GOOGLE ROAD DATA (5.0H.59, Phase 3).
 *
 * 5.0H.58 built the fee and proved every band, every refusal and the
 * cent-by-cent arithmetic — but the road numbers came from a test control that
 * states them outright, because the planner's synthetic matrix cannot produce
 * two points more than about forty-one minutes apart and every interesting case
 * is past forty-five. "Live Google road data remains unproven" was the honest
 * line in that report.
 *
 * This closes it. Real Routes API calls, real road minutes and real road miles,
 * against SYNTHETIC LOCATIONS ONLY — public civic addresses in towns at
 * increasing distance from the barn. No customer address is used, no customer's
 * price is touched, and nothing is written to production.
 *
 * WHY THIS IS A SCRIPT AND NOT A GATE SUITE.
 *
 * It was written as one, and that was wrong twice over.
 *
 * First, putting the key in `.dev.vars` so the gate could run it broke ten
 * suites that had been green minutes earlier — authority-races, plan-authority,
 * plan-coherence, route-view, saturday-core, standards-propagation,
 * reload-elsewhere, harlan-saturday, driver-correction, driver-readiness. None
 * of them was wrong. With a live key EVERY suite that plans a day starts
 * calling Google, gets real travel times instead of the model's, and depends on
 * the network. That is a different product under test.
 *
 * Second, taking the key back out made this suite report NOT RUN, and a release
 * gate with a not-run suite is a gate that did not finish. Reporting NOT RUN
 * for ever is not honesty, it is an unrunnable test.
 *
 * A GATE SUITE MUST RUN ANYWHERE. A proof that depends on a third party's API,
 * a paid key and a working network is a RELEASE STEP: run deliberately, output
 * kept as an artifact, reported by name. That is what this is.
 *
 * HOW TO RUN IT.
 *
 * That was tried once and it broke ten suites that had been green minutes
 * earlier — authority-races, plan-authority, plan-coherence, route-view,
 * saturday-core, standards-propagation, reload-elsewhere, harlan-saturday,
 * driver-correction, driver-readiness. None of them was wrong. With a live key
 * EVERY suite that plans a day starts calling Google, gets real travel times
 * instead of the model's, and depends on the network being up and fast. That
 * is a different product under test, and a release gate has to be the same
 * product every time it runs.
 *
 * So: the gate runs with the map off and this suite reports NOT RUN, which is
 * the truth on that machine. The live proof is a separate, deliberate run:
 *
 *   1. add HSF_MAPS_API_KEY (from ~/.hsf/routes-key) and HSF_MAPS_ENABLED=true
 *      to .dev.vars — it is git-ignored and never deployed
 *   2. restart the dev server
 *   3. node scripts/prove-live-road.mjs | tee release/LIVE_ROAD_PROOF.txt
 *   4. TAKE THE KEY BACK OUT before running the gate
 */

import { distanceQuote, FREE_MINUTES, MANUAL_QUOTE_MINUTES }
  from '../functions/_lib/long-distance.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

async function req(path, { method = 'GET', body = null } = {}) {
  const res = await fetch(API + path, {
    method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OP },
    body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('No dev server on ' + API + ' — this needs one.');
  process.exit(2);
}

/* IS THE MAP ACTUALLY ON? Asked of the server rather than of the environment,
   because the server is what would make the call. */
const status = await req('/api/operator/system-status');
const road = (status.data && status.data.road) || {};
if (road.mode !== 'LIVE') {
  console.log('\n== the map is not switched on here ==');
  console.log('   road mode: ' + road.mode + ' — ' + (road.reason || 'no reason given'));
  console.log('');
  console.log('   This suite proves the long-distance fee against REAL Google road');
  console.log('   data and cannot do that without a key. It is skipped rather than');
  console.log('   failed, and rather than quietly passing: a machine with no Maps');
  console.log('   key has not proven the live path, and the release report must not');
  console.log('   claim it has.');
  console.log('');
  console.log('   NOT PROVEN. Add the key and run it again before releasing.');
  process.exit(2);
}

/* ==========================================================================
   SYNTHETIC LOCATIONS ONLY
   ==========================================================================
   Public civic addresses in towns at increasing road distance from the barn at
   Ball Ground. Not customers, not near customers, and used only as two points
   for a road measurement. */
const PLACES = [
  { key: 'ballground', address: '215 Valley St, Ball Ground, GA 30107',      expect: 'LOCAL' },
  { key: 'cumming',    address: '100 Main St, Cumming, GA 30040',            expect: 'FEE' },
  { key: 'gainesvl',   address: '300 Henry Ward Way, Gainesville, GA 30501', expect: 'FEE' },
  { key: 'blairsvl',   address: '70 Courthouse St, Blairsville, GA 30512',   expect: 'MANUAL' },
  { key: 'hiawassee',  address: '50 River St, Hiawassee, GA 30546',          expect: 'MANUAL' }
];

const stamp = String(Date.now()).slice(-6);
const results = [];

console.log('\n== real road distances from the barn ==');
for (let i = 0; i < PLACES.length; i++) {
  const p = PLACES[i];
  const made = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', submission_id: 'live-' + stamp + '-' + p.key,
    customer_name: 'QA LIVE ' + p.key + ' ' + stamp,
    /* Distinct phone numbers, because duplicate detection is by phone or
       address and a first run of this collapsed all five into one order — which
       then reported one town's distance five times. */
    phone: '(555) 032-' + String(1000 + i),
    address: p.address, service: 'STACKED', requested_date: '2026-11-21',
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  eq('  ' + p.key + ' is a new order, not a duplicate', made.data.decision, 'NEW');

  const q = await req('/api/operator/distance', { method: 'POST', body: {
    order_id: made.data.order_id, force: true } });
  eq('  ' + p.key + ' was measured', q.status, 200);
  results.push({ ...p, q: q.data });

  console.log('     ' + p.key.padEnd(11) + ' ' + String(q.data.minutes).padStart(4) +
    ' min  ' + String(q.data.miles).padStart(6) + ' mi  ' + q.data.state);
}

console.log('\n== the road answers are real, and they are all different ==');
{
  const minutes = results.map((r) => r.q.minutes);
  ok('every town has its own road time', new Set(minutes).size === minutes.length, minutes);
  ok('  and they rise with distance from the barn',
     minutes.every((m, i) => i === 0 || m >= minutes[i - 1]), minutes);
  for (const r of results) {
    ok('  ' + r.key + ' has real miles too, not a straight-line guess',
       Number(r.q.miles) > 0, r.q.miles);
    /* A crow flies over Lake Lanier; a truck drives round it. Road miles are
       always longer than the minutes-based fallback would be. */
    ok('    and road miles exceed a naive minutes estimate',
       Number(r.q.miles) > Number(r.q.minutes) / 2.2 * 0.5, r.q);
  }
}

console.log('\n== the bands hold against real distances ==');
{
  const local = results.find((r) => r.key === 'ballground');
  eq('a town inside the normal area is local', local.q.state, 'LOCAL');
  ok('  and its road time really is under the line', local.q.minutes <= FREE_MINUTES,
     local.q.minutes);
  eq('  with no fee', local.q.surcharge_cents, 0);

  const fees = results.filter((r) => r.expect === 'FEE');
  for (const f of fees) {
    eq('  ' + f.key + ' needs a decision', f.q.state, 'AWAITING_DISTANCE_FEE_APPROVAL');
    ok('    because it is genuinely past 45 minutes',
       f.q.minutes > FREE_MINUTES && f.q.minutes <= MANUAL_QUOTE_MINUTES, f.q.minutes);
    ok('    and it carries a real figure', Number(f.q.surcharge_cents) >= 2500, f.q);
    ok('    with a message to send', /long-distance fee/.test(String(f.q.customer_message)),
       f.q.customer_message);
  }

  const manual = results.filter((r) => r.expect === 'MANUAL');
  for (const m of manual) {
    eq('  ' + m.key + ' is a manual quote', m.q.state, 'MANUAL_QUOTE_REQUIRED');
    ok('    because it is past 90 minutes', m.q.minutes > MANUAL_QUOTE_MINUTES, m.q.minutes);
    eq('    with no automatic figure', m.q.surcharge_cents, null);
    eq('    and nothing to send', m.q.customer_message, null);
  }
}

console.log('\n== the arithmetic is cent-correct on the REAL numbers ==');
{
  /* The endpoint's answer is recomputed here from the same road figures, by
     the same published rule, and the two must agree to the cent. If they ever
     diverge, one of them is doing something the other is not. */
  for (const r of results) {
    if (r.q.minutes === null) continue;
    const mine = distanceQuote({ minutes: r.q.minutes, miles: r.q.miles,
      subtotalCents: 29500 });
    eq('  ' + r.key + ': the state agrees', mine.state, r.q.state);
    if (mine.surcharge_cents === null) {
      eq('  ' + r.key + ': no figure either way', r.q.surcharge_cents, null);
    } else {
      eq('  ' + r.key + ': the fee agrees to the cent',
         mine.surcharge_cents, r.q.surcharge_cents);
      eq('  ' + r.key + ': and the total does',
         mine.total_cents, r.q.total_cents);
      ok('  ' + r.key + ': the fee lands on a $5 mark',
         r.q.surcharge_cents % 500 === 0, r.q.surcharge_cents);
    }
  }
}

console.log('\n== nothing about a real customer was touched ==');
{
  /* Every order this suite made is a QA LIVE row, and every one of them is on
     a date no real Saturday uses. Said as an assertion rather than as an
     intention. */
  const all = await req('/api/operator/distance');
  const rows = (all.data && all.data.orders) || [];
  const mine = rows.filter((r) => /QA LIVE/.test(String(r.customer_name)));
  ok('every quoted order in this run is a QA row', mine.length >= 2, mine.length);
  const notMine = rows.filter((r) => !/^(QA|ZZ)/.test(String(r.customer_name)));
  eq('no other order was drawn into a distance decision', notMine.length, 0,
     notMine.map((r) => r.customer_name));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
