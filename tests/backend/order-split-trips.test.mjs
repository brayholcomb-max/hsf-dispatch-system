/* ORDER SPLIT ACROSS TRIPS OF ONE DRIVER (order-split-trips-1, 2026-10-16).

   Saturday 10/17: one driver (Tobin) whose truck carries 2.24 Junior-equivalents, and two customers
   who each ordered three Juniors — Raymond ("before 10:00am") and Christopher ("8:00am-6:00pm"). The
   planner left both unassigned and approval refused them (ORDER_LARGER_THAN_TRUCK). Owner, 10/16:
   "the app should be ready for Tobin on Saturday and try to split the order so it is ready for more
   stuff like this in the future." Owner, 10/14: one worker per order — trips of ONE driver, never two.

   This suite is that Saturday, run through the real API:

     1. the pure split rule (whole packages, fewest trips, never a CUSTOM line, never a unit too big);
     2. the plan places both orders, every trip of an order on ONE driver, no trip bigger than the
        truck, "Trip 1 of 2" words, the money on the LAST trip only, the promise kept by the first;
     3. approval writes one stop per trip; the phone shows each trip, the earlier trip with no payment
        step, the last trip collecting the whole $885;
     4. finishing an earlier trip does not finish the order and books no money; the last trip, paid,
        finishes the order and books ONE ledger line of $885 on the paying stop;
     5. the database refuses a trip of the same order on a second driver's route;
     6. two drivers: the trips still all go with one of them;
     7. the customer's night-before text names every trip and says they pay once.

   Fails before this pass: the plan leaves both orders unassigned (2), nothing can be approved (3-5),
   and order-visits.mjs does not exist (1, 7).

   FAKE DATA ONLY. Stamped drivers and customers, days proved empty, 555-01xx numbers.

     npx wrangler pages dev --port 8788
     node tests/backend/order-split-trips.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { giveTruck } from './_approve-helper.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try {
    return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
      { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
/* A query that fails (a column this database does not have yet) answers null, so the suite reports
   FAIL lines rather than dying half way. */
const sql = (q) => {
  if (!DB_FILE) return null;
  try {
    return execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch { return null; }
};

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const tail = String(stamp).slice(-4);
let phoneSeq = 0;
const phone = () => '(555) 01' + String(10 + (++phoneSeq)).slice(-2) + '-' + tail;

/* ==========================================================================
   1 — THE SPLIT RULE, ON ITS OWN
   ========================================================================== */
console.log('\n== the split rule ==');
let visits = null;
try { visits = await import('../../functions/_lib/order-visits.mjs'); } catch { visits = null; }
ok('order-visits.mjs exists', !!visits);
let dayBefore = null;
try { dayBefore = await import('../../functions/_lib/day-before.mjs'); } catch { dayBefore = null; }
if (visits) {
  const je = (pkg) => ({ JUNIOR: 1, SOPHOMORE: 0.5, SENIOR: 3 }[pkg] || 0.5);
  const three = visits.planVisits([{ package: 'JUNIOR', quantity: 3 }], 2.24, { jeOf: je });
  ok('3 Juniors on a 2.24 truck: two trips', three && three.ok && three.portions.length === 2, three);
  eq('  the first portion is 2 Juniors', three && three.portions[0].items[0].quantity, 2);
  eq('  the second is 1 Junior', three && three.portions[1].items[0].quantity, 1);
  const five = visits.planVisits([{ package: 'JUNIOR', quantity: 5 }], 2.24, { jeOf: je });
  eq('5 Juniors on a 2.24 truck: three trips (2, 2, 1)', five && five.portions.map((p) => p.je).join(','), '2,2,1');
  eq('2 Juniors fit one trip: nothing to split', visits.planVisits([{ package: 'JUNIOR', quantity: 2 }], 2.24, { jeOf: je }), null);
  const mixed = visits.planVisits([{ package: 'JUNIOR', quantity: 2 }, { package: 'SOPHOMORE', quantity: 2 }], 2.24, { jeOf: je });
  ok('2 Juniors + 2 Sophomores (3 JE): whole packages only, every trip within the truck',
    mixed && mixed.ok && mixed.portions.every((p) => p.je <= 2.24) &&
    mixed.portions.reduce((n, p) => n + p.je, 0) === 3, mixed);
  eq('a Senior (3 JE) cannot go on a 2.24 truck in any trip',
    (visits.planVisits([{ package: 'SENIOR', quantity: 1 }], 2.24, { jeOf: je }) || {}).reason, 'UNIT_TOO_BIG');
  eq('a CUSTOM line is never split (priced from the count at the door)',
    (visits.planVisits([{ package: 'CUSTOM', quantity: 1, custom_pieces: 700 }], 2.24, { jeOf: () => 700 / 210 }) || {}).reason,
    'CUSTOM_COUNTED_AT_DOOR');
  const stops = [{ order_id: 'a', visit: { key: 2, count: 2 } }, { order_id: 'b' }, { order_id: 'a', visit: { key: 1, count: 2 } }];
  visits.numberVisits(stops);
  ok('trips are numbered by when the driver gets there, and the last one collects',
    stops[0].visit.index === 1 && !stops[0].visit.final && stops[2].visit.index === 2 && stops[2].visit.final, stops);
  eq('the words', visits.visitWords({ index: 1, count: 2 }), 'Trip 1 of 2');
}

/* ==========================================================================
   7 — THE NIGHT-BEFORE TEXT NAMES EVERY TRIP (pure; the queue builds it from the stops)
   ========================================================================== */
console.log('\n== the customer hears about both trips ==');
{
  const text = dayBefore && dayBefore.dayBeforeRouteText({ customerName: 'Raymond Willingham',
    customerTitle: 'Mr.', driverFirstName: 'Tobin', when: 'tomorrow',
    rangeStart: 465, rangeEnd: 705, tripCount: 2, what: '3 Juniors', totalCents: 88500 });
  /* release-c-1: the planner's trips are told in the same words as a hand-split pair (day-before-style-1): ONE window
     "between X and Y" holding every load (the send reads one window back), the whole total paid on the last trip. */
  ok('the text says two trips', /in two trips/.test(text || ''), text);
  ok('  and one window that holds both loads', /between 7:45 AM and 11:45 AM/.test(text || '') &&
    (text.match(/between /g) || []).length === 1, text);
  ok('  and that they pay once, on the last trip', /paid on the last trip/.test(text || ''), text);
  const one = dayBefore && dayBefore.dayBeforeRouteText({ customerName: 'Raymond Willingham',
    customerTitle: 'Mr.', driverFirstName: 'Tobin', when: 'tomorrow', rangeStart: 465, rangeEnd: 525 });
  ok('an ordinary delivery text is unchanged (no trips)', !/trip/.test(one || '') && /arriving between/.test(one || ''), one);
}

/* ==========================================================================
   2-5 — THE SATURDAY
   ========================================================================== */
const OWN_DAYS = await emptyDays((path) => call(path).then((r) => r.data), { seed: 11017, count: 2 });
const truck = { capacity_juniors: 2.24, evidence_note: 'Order split fixture: 2.24 JE observed. Not a real measurement.' };

async function driver(label, cap, date, start = '06:45') {
  const made = await call('/api/operator/drivers', { body: {
    display_name: 'ZZ Split ' + label + ' ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = made.data.driver_id;
  await giveTruck(call, id, { ...truck, capacity_juniors: cap });
  await call('/api/operator/availability', { body: { date, driver_id: id, response: 'YES', requested_start: start } });
  return { id, token: made.data.device_token };
}
async function order(date, label, extra) {
  const res = await call('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'split-' + stamp + '-' + label,
    customer_name: 'ZZ ' + label + ' Splitcase' + tail, phone: phone(),
    address: label + ' Splitcase Rd, Cumming', service: 'STACKED', requested_date: date,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 3 }], ...extra } });
  return res.data && res.data.order_id;
}

/* The whole order is three Juniors at the LIVE price, never a literal: operator-core runs earlier in gate order and
   leaves a Junior price revision active ($305), so a hard-coded $885 failed only in the gate (round 1 of 72290fa). */
const STD = (await call('/api/operator/standards')).data.standards.inputs;
const WHOLE = 3 * Math.round(Number(STD.JUNIOR.price) * 100);
ok('live Junior price read', WHOLE > 0, { WHOLE });
const DOLLARS = (WHOLE / 100).toFixed(2);

console.log('\n== one driver, a 2.24 truck, two 3-Junior orders ==');
const date = OWN_DAYS[0];
const tobin = await driver('Tobin', 2.24, date);
const R = await order(date, 'Raymond', { time_window: 'before 10:00am', time_commitment: 'before 10:00am', payment_preference: 'CASH' });
const C = await order(date, 'Christopher', { time_window: '8:00am-6:00pm', time_commitment: '8:00am-6:00pm', payment_preference: 'CHECK' });
ok('both orders exist', !!R && !!C);

const offered = await call('/api/operator/plan?date=' + date);
const plan = offered.data && offered.data.plan;
ok('a plan is offered', !!plan, offered.data && offered.data.reason);
const unassigned = ((plan && plan.unassigned) || []).map((u) => u.order_id);
ok('neither 3-Junior order is left unassigned', !unassigned.includes(R) && !unassigned.includes(C), plan && plan.unassigned);
const mineStops = ((plan && plan.assignments) || []).flatMap((a) => a.stops.map((s) => ({ ...s, driver_id: a.driver_id })));
const rTrips = mineStops.filter((s) => s.order_id === R);
const cTrips = mineStops.filter((s) => s.order_id === C);
eq('Raymond comes in 2 trips', rTrips.length, 2);
eq('Christopher comes in 2 trips', cTrips.length, 2);
ok('every trip is on Tobin (one worker per order)', [...rTrips, ...cTrips].every((s) => s.driver_id === tobin.id), mineStops);
ok('no trip is bigger than the truck', [...rTrips, ...cTrips].every((s) => Number(s.junior_equivalent) <= 2.24), mineStops.map((s) => s.junior_equivalent));
eq('the trips carry the whole order (Raymond)', rTrips.reduce((n, s) => n + Number(s.junior_equivalent), 0), 3);
ok('each trip has a different load', new Set(rTrips.map((s) => s.load_index)).size === 2 && new Set(cTrips.map((s) => s.load_index)).size === 2,
  mineStops.map((s) => [s.order_id === R ? 'R' : 'C', s.load_index]));
ok('trips say "Trip 1 of 2" and "Trip 2 of 2" in delivery order',
  rTrips[0] && /^Trip 1 of 2 · /.test(rTrips[0].package_label) && rTrips[1] && /^Trip 2 of 2 · /.test(rTrips[1].package_label),
  rTrips.map((s) => s.package_label));
eq('the earlier trip collects nothing', rTrips[0] && rTrips[0].amount_due_cents, 0);
eq('the last trip collects the whole order (3 Juniors)', rTrips[1] && rTrips[1].amount_due_cents, WHOLE);
const promiseTrip = rTrips.find((s) => s.visit && s.visit.key === 1);
ok('Raymond\'s "before 10:00am" is kept by his first portion (done by 10:00)',
  promiseTrip && promiseTrip.planned_departure_min !== null && promiseTrip.planned_departure_min <= 600, promiseTrip);
ok('  and that portion is his first trip', promiseTrip && promiseTrip.visit.index === 1, promiseTrip && promiseTrip.visit);
ok('the day keeps every truckload within the truck',
  ((plan && plan.assignments) || []).every((a) => (a.load_segments || []).every((g) => Number(g.capacity_used) <= 2.24 + 1e-9)),
  ((plan && plan.assignments) || []).map((a) => (a.load_segments || []).map((g) => g.capacity_used)));

console.log('\n== approval: one stop per trip ==');
const approve = plan ? await call('/api/operator/plan', { body: { date, action: 'APPROVE_ALL',
  plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token,
  input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
  idempotency_key: 'split-' + stamp,
  assignments: plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } })
  : { status: 0, data: null };
eq('the day is approved', approve.status, 200);
if (approve.status !== 200) console.log(JSON.stringify(approve.data).slice(0, 1500));

const rows = sql(`SELECT order_id || '|' || COALESCE(visit_key,'') || '|' || COALESCE(visit_index,'') || '|' ||
  COALESCE(visit_count,'') || '|' || COALESCE(finalized_amount_cents,'') FROM route_stops
  WHERE order_id IN ('${R}','${C}') ORDER BY stop_sequence`) || '';
const rRows = rows.split('\n').filter((l) => l.startsWith(R + '|')).map((l) => l.split('|'));
eq('two route stops for Raymond', rRows.length, 2);
ok('  numbered 1 and 2 of 2', rRows.map((r) => r[2] + '/' + r[3]).join(',') === '1/2,2/2', rRows);
ok('  frozen at $0 then the whole order', rRows.map((r) => r[4]).join(',') === '0,' + WHOLE, rRows);

console.log('\n== the phone ==');
const rt = await call('/api/driver/route/current?date=' + date + '&view=full', { token: tobin.token });
const phoneStops = (rt.data && rt.data.stops) || [];
eq('Tobin\'s phone has 4 stops', phoneStops.length, 4);
const pR = phoneStops.filter((s) => s.order_id === R);
ok('Raymond\'s first trip: "Trip 1 of 2", no payment step, 2 Juniors',
  pR[0] && pR[0].visit && pR[0].visit.label === 'Trip 1 of 2' && pR[0].payment_obligation === 'NO_PAYMENT_DUE' &&
  pR[0].snapshot && pR[0].snapshot.items_summary === '2× Junior', pR[0]);
ok('  and it knows what the last trip collects', pR[0] && pR[0].visit && pR[0].visit.order_amount_due_cents === WHOLE, pR[0] && pR[0].visit);
ok('Raymond\'s last trip collects the whole order for 1 Junior',
  pR[1] && pR[1].visit && pR[1].visit.final === true && pR[1].payment_obligation === 'PAYMENT_DUE' &&
  pR[1].amount_due_display === DOLLARS && pR[1].snapshot.items_summary === '1× Junior', pR[1]);
ok('each trip is its own load on the phone', pR[0] && pR[1] && pR[0].load_index < pR[1].load_index, pR.map((s) => s.load_index));

console.log('\n== an earlier trip is not the order ==');
if (pR[0]) {
  await call('/api/driver/events', { token: tobin.token, body: { events: [{
    event_id: 'split_t1_' + stamp, route_stop_id: pR[0].stop_id, event_type: 'COMPLETE',
    client_created_at: new Date().toISOString(), payload: {} }] } });
}
eq('Raymond is not COMPLETED after trip 1', sql(`SELECT order_status FROM orders WHERE id='${R}'`), 'ASSIGNED');
eq('  and no money is booked for trip 1', sql(`SELECT COUNT(*) FROM revenue_entries WHERE source_key='HSF-ORDER-${R}'`), '0');
if (pR[1]) {
  await call('/api/driver/events', { token: tobin.token, body: { events: [{
    event_id: 'split_pay_' + stamp, route_stop_id: pR[1].stop_id, event_type: 'PAYMENT',
    client_created_at: new Date().toISOString(), payload: { method: 'CASH', verified_amount_cents: WHOLE } }] } });
  await call('/api/driver/events', { token: tobin.token, body: { events: [{
    event_id: 'split_t2_' + stamp, route_stop_id: pR[1].stop_id, event_type: 'COMPLETE',
    client_created_at: new Date().toISOString(), payload: {} }] } });
}
eq('Raymond is COMPLETED after the last trip', sql(`SELECT order_status FROM orders WHERE id='${R}'`), 'COMPLETED');
eq('  ONE ledger line for the order', sql(`SELECT COUNT(*) FROM revenue_entries WHERE source_key='HSF-ORDER-${R}'`), '1');
eq('  of the whole order', sql(`SELECT amount_cents FROM revenue_entries WHERE source_key='HSF-ORDER-${R}'`), String(WHOLE));
eq('  on the stop that collected', sql(`SELECT source_ref FROM revenue_entries WHERE source_key='HSF-ORDER-${R}'`), 'stop:' + (pR[1] && pR[1].stop_id));
const money = await call('/api/operator/money-by-driver?date=' + date);
const card = ((money.data && money.data.drivers) || []).find((d) => d.driver_id === tobin.id);
eq('MONEY expects the whole order from Tobin for Raymond, once', card && Number(card.expected_cents), WHOLE);

console.log('\n== the database keeps one worker per order ==');
{
  const other = await driver('Other', 2.24, date);
  const routeId = 'rte_split_other_' + tail;
  sql(`INSERT INTO routes (id, route_date, driver_id, status, version, created_at, updated_at)
       VALUES ('${routeId}', '${date}', '${other.id}', 'DRAFT', 0, '2026-10-16T00:00:00Z', '2026-10-16T00:00:00Z')`);
  let refused = null;
  try {
    execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, `INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status, version, visit_key, created_at, updated_at)
         VALUES ('stp_split_other_${tail}', '${routeId}', '${C}', 1, 'PENDING', 1, 3, '2026-10-16T00:00:00Z', '2026-10-16T00:00:00Z')`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    refused = false;
  } catch (e) { refused = /ONE_WORKER_PER_ORDER/.test(String(e.stderr || e.message)); }
  ok('a trip of Christopher\'s order on another driver\'s route is refused by the database', refused === true, refused);
  sql(`DELETE FROM routes WHERE id = '${routeId}'`);
  sql(`DELETE FROM driver_availability WHERE driver_id = '${other.id}'`);
}

/* ==========================================================================
   6 — TWO DRIVERS: THE TRIPS STILL GO WITH ONE
   ========================================================================== */
console.log('\n== two drivers, one 3-Junior order ==');
{
  const d2 = OWN_DAYS[1];
  const big = await driver('Big', 2.24, d2);
  const small = await driver('Small', 1.5, d2, '07:00');
  const O = await order(d2, 'Pair', {});
  const p2 = await call('/api/operator/plan?date=' + d2);
  const pl = p2.data && p2.data.plan;
  const trips = ((pl && pl.assignments) || []).flatMap((a) => a.stops.filter((s) => s.order_id === O).map((s) => a.driver_id));
  eq('the order comes in 2 trips', trips.length, 2);
  ok('  both with the same driver', new Set(trips).size === 1, trips);
  ok('  the driver whose truck carries the bigger portion', trips[0] === big.id, { trips, big: big.id, small: small.id });
}

console.log('\nPASSED ' + passes + ' FAILED ' + failures);
process.exit(failures ? 1 : 0);
