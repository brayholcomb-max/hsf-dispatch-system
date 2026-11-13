/* DID THE CHANGE ACTUALLY REACH HIM? (5.0H.57, Parts 39-41.)
 *
 * Harlan sends a change at half past eleven with a customer's promised time in
 * it. The only question he has for the next ten minutes is whether the driver
 * has it, and until now the software could not answer:
 *
 *   A PAIRED PHONE is a person who was approved to carry one, once, possibly
 *   weeks ago. It says nothing about today.
 *   A DOWNLOAD is the server's observation that bytes were fetched. The phone
 *   may have pulled a version and never shown it to anybody.
 *
 * Neither is "he is driving the new route". That fact can only come from the
 * app, and now it does — when the driver taps USE UPDATED ROUTE the phone says
 * so, and when it is deliberately holding an update because he is parked at a
 * customer, it says that too.
 *
 * THE DISTINCTION IS NOT ACADEMIC. It decides whether Harlan picks up the
 * telephone, and the wrong answer in either direction costs something: a false
 * "he has it" leaves a customer waiting for a truck that is going somewhere
 * else; a false alarm on every change teaches him to ignore the one that
 * matters.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { DELIVERY, CALL_HIM_AFTER_MINUTES, routeDeliveryState, deliveryStatesForDate }
  from '../../functions/_lib/delivery-state.mjs';
import { emptyDays } from '../fixture-day.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* A database made of answers, so the RULE is under test rather than SQLite. */
function fakeDb({ downloads = [], accepted = [], routes = [] }) {
  const pick = (text) => {
    if (/FROM route_version_accepted/.test(text)) return accepted;
    if (/FROM route_downloads/.test(text)) return downloads;
    if (/FROM routes/.test(text)) return routes;
    return [];
  };
  return {
    prepare(text) {
      const self = { bind() { return self; },
        async all() { return { results: pick(text) }; },
        async first() { return pick(text)[0] || null; },
        async run() { return { meta: { changes: 1 } }; } };
      return self;
    }
  };
}
const NOW = Date.parse('2026-09-05T11:40:00Z');
const minsAgo = (n) => new Date(NOW - n * 60000).toISOString();
const route = (extra = {}) => ({ id: 'rte1', driver_id: 'drv1', status: 'APPROVED',
                                 version: 3, approved_at: minsAgo(2), ...extra });

/* ==========================================================================
   1. WHAT THE PHONE SAYS OUTRANKS WHAT THE SERVER SAW
   ========================================================================== */

console.log('\n== the driver tapped it ==');
{
  const db = fakeDb({
    downloads: [{ route_id: 'rte1', route_version: 3, downloaded_at: minsAgo(3) }],
    accepted: [{ route_id: 'rte1', route_version: 3, state: 'APPLIED', accepted_at: minsAgo(1) }]
  });
  const d = await routeDeliveryState(db, route(), { now: NOW });
  eq('the board says he is working from it', d.state, DELIVERY.APPLIED);
  ok('  in words about a person, not a database',
     /tapped it|being driven/i.test(d.detail || ''), d.detail);
  eq('  and nobody needs to ring him', d.needs_a_call, false);
}

console.log('\n== the phone has it and is holding it ==');
{
  /* THE STATE THAT WOULD OTHERWISE LOOK LIKE SILENCE. The app refuses to swap
     a route while somebody is standing in a driveway with a customer. That is
     correct behaviour and Harlan must read it as "he has it". */
  const db = fakeDb({
    downloads: [{ route_id: 'rte1', route_version: 3, downloaded_at: minsAgo(2) }],
    accepted: [{ route_id: 'rte1', route_version: 3, state: 'WAITING', accepted_at: minsAgo(2) }]
  });
  const d = await routeDeliveryState(db, route(), { now: NOW });
  eq('it says the phone has it and is waiting', d.state, DELIVERY.WAITING);
  ok('  and explains that this is the app being careful',
     /finish the customer|mid-delivery|mid-drive/i.test(d.detail || ''), d.detail);
  eq('  so there is nothing to do', d.needs_a_call, false);
}

console.log('\n== applied beats waiting for the same version ==');
{
  /* A phone that held an update and then took it is working from it. Reading
     the older WAITING row would report a driver as still waiting while he
     drives the new route. */
  const db = fakeDb({
    downloads: [],
    accepted: [
      { route_id: 'rte1', route_version: 3, state: 'WAITING', accepted_at: minsAgo(6) },
      { route_id: 'rte1', route_version: 3, state: 'APPLIED', accepted_at: minsAgo(1) }
    ]
  });
  const d = await routeDeliveryState(db, route(), { now: NOW });
  eq('the later, stronger fact wins', d.state, DELIVERY.APPLIED);
}

console.log('\n== an acceptance of an OLDER version is not this one ==');
{
  /* THE MOST DANGEROUS SHAPE: he accepted version 2 and is happily driving it.
     The phone looks perfect and the customer added in version 3 is not on it. */
  const db = fakeDb({
    downloads: [{ route_id: 'rte1', route_version: 2, downloaded_at: minsAgo(40) }],
    accepted: [{ route_id: 'rte1', route_version: 2, state: 'APPLIED', accepted_at: minsAgo(39) }]
  });
  const d = await routeDeliveryState(db, route(), { now: NOW });
  eq('he is named as having the older version', d.state, DELIVERY.STALE);
  ok('  and it says which one he has', /version 2/i.test(d.detail || ''), d.detail);
}

/* ==========================================================================
   2. THE ONE OBLIGATION, AND ONLY WHEN IT IS EARNED
   ========================================================================== */

console.log('\n== silence that has not gone on long enough ==');
{
  const db = fakeDb({ downloads: [], accepted: [] });
  const d = await routeDeliveryState(db, route({ approved_at: minsAgo(2) }), { now: NOW });
  eq('two minutes after sending, it is just waiting', d.state, DELIVERY.AVAILABLE);
  eq('  and nobody is told to ring anybody', d.needs_a_call, false);
  /* THE FAILURE THIS PREVENTS: an app that raises an alarm on every change
     teaches people to ignore the one that matters. */
  ok('  because a driver between two stops is unreachable by design',
     d.waited_minutes < CALL_HIM_AFTER_MINUTES, d.waited_minutes);
}

console.log('\n== silence that has ==');
{
  const db = fakeDb({ downloads: [], accepted: [] });
  const d = await routeDeliveryState(db, route({ approved_at: minsAgo(25) }), { now: NOW });
  eq('after long enough it becomes one obligation', d.needs_a_call, true);
  eq('  and says how long it has been', d.waited_minutes, 25);

  /* And a driver stuck on an older version earns the same call. */
  const stale = fakeDb({
    downloads: [{ route_id: 'rte1', route_version: 2, downloaded_at: minsAgo(50) }],
    accepted: [] });
  const s2 = await routeDeliveryState(stale, route({ approved_at: minsAgo(30) }), { now: NOW });
  eq('an old version left sitting is also worth a call', s2.needs_a_call, true);
}

console.log('\n== and an accepted route never asks for a call ==');
{
  /* However long ago it was sent. */
  const db = fakeDb({ downloads: [],
    accepted: [{ route_id: 'rte1', route_version: 3, state: 'APPLIED', accepted_at: minsAgo(50) }] });
  const d = await routeDeliveryState(db, route({ approved_at: minsAgo(60) }), { now: NOW });
  eq('he has it, so there is nothing to chase', d.needs_a_call, false);
}

/* ==========================================================================
   3. THE WHOLE BOARD, IN ONE PASS
   ========================================================================== */

console.log('\n== the day screen asks once for every driver ==');
{
  const db = fakeDb({
    routes: [
      { id: 'r1', driver_id: 'a', status: 'APPROVED', version: 2, approved_at: minsAgo(3) },
      { id: 'r2', driver_id: 'b', status: 'APPROVED', version: 2, approved_at: minsAgo(30) },
      { id: 'r3', driver_id: 'c', status: 'APPROVED', version: 2, approved_at: minsAgo(4) }
    ],
    downloads: [{ route_id: 'r3', route_version: 2, downloaded_at: minsAgo(1) }],
    accepted: [{ route_id: 'r1', route_version: 2, state: 'APPLIED', accepted_at: minsAgo(1) }]
  });
  const all = await deliveryStatesForDate(db, '2026-09-05', { now: NOW });
  eq('every route gets an answer', all.size, 3);
  eq('  the one who tapped it', all.get('r1').state, DELIVERY.APPLIED);
  eq('  the one who has not, for half an hour', all.get('r2').state, DELIVERY.AVAILABLE);
  eq('    and he is the one to ring', all.get('r2').needs_a_call, true);
  eq('  the one whose phone fetched it four minutes ago', all.get('r3').state, DELIVERY.DOWNLOADED);
  eq('    who is not worth a call yet', all.get('r3').needs_a_call, false);
}

/* ==========================================================================
   4. THE WIRING, THROUGH THE REAL API
   ========================================================================== */

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server — the wiring half needs one)');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(failures ? 1 : 0);
}
async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

console.log('\n== a real driver, a real route, and a real acceptance ==');
{
  const stamp = String(5704 * 100000 + (Date.now() % 100000)).slice(-6);
  const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5704, count: 1 });

  const dv = await req('/api/operator/drivers', { body: {
    display_name: 'Reached ' + stamp, phone: '(555) 095-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const DID = dv.data && dv.data.driver_id, TOKEN = dv.data && dv.data.device_token;
  await req('/api/operator/trucks', { body: { driver_id: DID,
    truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    evidence_note: 'Reached fixture. Not a real measurement.' } });
  await req('/api/operator/availability', { body: { date: DAY, driver_id: DID, response: 'YES' } });
  const o = await req('/api/operator/orders', { body: {
    customer_name: 'Reached Cust ' + stamp, phone: '(555) 096-' + stamp.slice(-4),
    address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
    requested_date: DAY, expected_home: 'YES',
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await req('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: DID, date: DAY } });

  const offered = await req('/api/operator/plan?date=' + DAY);
  await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    source: offered.data.source || 'OPTIMIZER', idempotency_key: 'reached-' + stamp,
    assignments: (offered.data.plan.assignments || []).map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((st) => ({ order_id: st.order_id })) })) } });

  const rt = await req('/api/driver/route/current?date=' + DAY, { token: TOKEN });
  const routeId = rt.data && rt.data.route && rt.data.route.route_id;
  const version = rt.data && rt.data.route && rt.data.route.version;
  ok('the driver can fetch his route', !!routeId, rt.status);

  const before = await req('/api/operator/assignment-board?date=' + DAY);
  const rowBefore = ((before.data && before.data.drivers) || []).find((r) => r.driver_id === DID);
  ok('the board reports how the route stands', !!(rowBefore && rowBefore.route_delivery),
     rowBefore && rowBefore.route_delivery);
  ok('  and a fetch alone is not "working from it"',
     rowBefore && rowBefore.route_delivery.state !== DELIVERY.APPLIED,
     rowBefore && rowBefore.route_delivery.state);

  /* THE PHONE SAYS IT TOOK IT. */
  const applied = await req('/api/driver/route-accepted', { token: TOKEN, method: 'POST', body: {
    route_id: routeId, route_version: version, state: 'APPLIED',
    recorded_at: new Date().toISOString() } });
  ok('the phone can report that it applied the route', applied.status === 200, applied.status);

  /* IDEMPOTENT: a reload, or a replayed queue, is the same fact. */
  const again = await req('/api/driver/route-accepted', { token: TOKEN, method: 'POST', body: {
    route_id: routeId, route_version: version, state: 'APPLIED' } });
  ok('  and saying it twice is the same fact, not two', again.status === 200, again.status);

  const after = await req('/api/operator/assignment-board?date=' + DAY);
  const rowAfter = ((after.data && after.data.drivers) || []).find((r) => r.driver_id === DID);
  eq('the board now says he is working from it',
     rowAfter && rowAfter.route_delivery && rowAfter.route_delivery.state, DELIVERY.APPLIED);
  eq('  and nobody is asked to ring him',
     rowAfter && rowAfter.route_delivery && rowAfter.route_delivery.needs_a_call, false);
  console.log('   board says: "' + (rowAfter.route_delivery.state) + ' — ' +
              rowAfter.route_delivery.detail + '"');

  /* ANOTHER DRIVER'S ROUTE IS NOT HIS TO SPEAK FOR. */
  const other = await req('/api/operator/drivers', { body: {
    display_name: 'Reached Other ' + stamp, phone: '(555) 097-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const otherToken = other.data && other.data.device_token;
  const stolen = await req('/api/driver/route-accepted', { token: otherToken, method: 'POST', body: {
    route_id: routeId, route_version: version, state: 'APPLIED' } });
  ok('a driver cannot accept somebody else\'s route', stolen.status >= 400, stolen.status);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
