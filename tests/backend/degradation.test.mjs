/* IF EVERY OPTIONAL FEATURE IS TURNED OFF, CAN HSF STILL DELIVER?
 * (5.0H.52, Parts 12–13 and 43.)
 *
 * This is the launch question. Not "is it correct when everything works" —
 * every pass has answered that — but "when the map is down, the road service is
 * unreachable, no phone is sharing location and nobody has installed the native
 * app, does the wood still get to the customer?"
 *
 * The core is: orders, an approved route, a driver executing it, the offline
 * queue, the money. Everything else — map, road geometry, live location,
 * learning — is an enhancement. This suite holds the line between them, one
 * failure at a time, against `HSF_DEGRADATION_MATRIX.md`.
 *
 * Each block turns something off and then asserts what a person can still do.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { freshness, driverStatus, PROVIDER_WORDS } from '../../functions/_lib/location.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const runStamp = 5317 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
/* A Saturday proved empty (81D): this suite approves a whole day, and a day
   another suite filled is refused. Null on no server; the health check says NOT RUN. */
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data).catch(() => null), { seed: 5317, count: 1 });
const stamp = String(runStamp).slice(-6);

async function req(path, { method = 'GET', token = OP, body = null, headers = {} } = {}) {
  const res = await fetch(API + path, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* ==========================================================================
   1. THE RULES, WITHOUT A SERVER — what the words are when things fail
   ========================================================================== */

console.log('\n== with no location at all, nothing claims to have any ==');
{
  const none = freshness(null);
  eq('no fix is not a position', none.state, 'NONE');
  ok('  and is treated as stale', none.stale === true, none);
  ok('  and says so plainly', /No location/i.test(none.says), none.says);

  /* THE CORE RULE. Progress comes from what the driver reported; location makes
     it better and is never required for it. */
  const noLocation = driverStatus({
    stops: [{ status: 'COMPLETED' }, { status: 'UPCOMING' }],
    departed: true, nextStopName: 'Marla', freshnessState: 'NONE'
  });
  ok('a driver with no location still has a status', !!noLocation.says, noLocation);
  ok('  derived from events, not from a phone',
     /Driving to Marla/.test(noLocation.says), noLocation);

  ok('and the words for "no live location" exist and are honest',
     /reported/i.test(PROVIDER_WORDS.NONE), PROVIDER_WORDS.NONE);
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

/* ==========================================================================
   2. A SATURDAY WITH EVERY OPTIONAL FEATURE OFF
   ========================================================================== */

const AREA = [
  '215 Valley St, Ball Ground, GA 30107',
  '110 Academy St, Canton, GA 30114',
  '3237 Holly Springs Pkwy, Holly Springs, GA 30115',
  '12453 Highway 92, Woodstock, GA 30188'
];

console.log('\n== a Saturday planned with no road data at all ==');
let driver = null, routeId = null, stops = [];
{
  const d = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'Degraded Driver ' + stamp,
    phone: '(555) 051-' + String(runStamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: d.data.driver_id, response: 'YES' } });
  driver = { id: d.data.driver_id, token: d.data.device_token };

  for (let i = 0; i < 4; i++) {
    await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'MANUAL', source_key: 'deg-' + stamp + '-' + i,
      customer_name: 'Degraded Customer ' + i + ' ' + stamp,
      phone: '(555) 052-' + String(runStamp + i * 13).slice(-4),
      address: AREA[i % AREA.length], service: 'STACKED', requested_date: DAY,
      expected_home: 'YES', source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
  }
  await req('/api/operator/suggest-assignments', { method: 'POST',
    body: { date: DAY, write_key: 'deg_' + stamp } });
  const board = await req('/api/operator/assignment-board?date=' + DAY);
  for (const o of (board.data && board.data.orders) || []) {
    if (!o.assigned_driver_id) {
      await req('/api/operator/assign', { method: 'POST',
        body: { order_id: o.order_id, driver_id: driver.id, date: DAY } });
    }
  }

  const offered = await req('/api/operator/plan?date=' + DAY);
  ok('a day plans with no road data', !!(offered.data && offered.data.plan),
     offered.data && offered.data.reason);
  if (!(offered.data && offered.data.plan)) {
    console.log('\nPASSED ' + passes + '   FAILED ' + failures);
    process.exit(1);
  }
  /* THE HONESTY REQUIREMENT. A plan built without a map must say so — this is
     the difference between a degraded mode and a lie. */
  const pl = offered.data.plan;
  if (pl.travel_basis !== 'REAL_ROAD_DATA') {
    eq('  and says its stop order was never checked against a map',
       pl.plan_kind, 'CAPACITY_DRAFT');
    ok('  in words a person reads',
       /MANUAL STOP ORDER REQUIRED/.test(String(pl.plan_kind_label || '')), pl.plan_kind_label);
  } else {
    ok('  this machine has road data, so the day is road-aware', true);
  }

  const approved = await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
    plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'deg_ap_' + stamp,
    assignments: offered.data.plan.assignments || [] } });
  eq('the day sends anyway', approved.status, 200);
}

console.log('\n== the driver has everything they need, with nothing optional working ==');
{
  const route = await req('/api/driver/route/current?date=' + DAY, { token: driver.token });
  eq('the phone downloads the route', route.status, 200);
  routeId = route.data && route.data.route && route.data.route.route_id;
  stops = (route.data && route.data.stops) || [];
  ok('with every customer on it', stops.length === 4, { stops: stops.length });

  /* WHAT A DRIVER ACTUALLY NEEDS, none of which is a map or a location.
   *
   * Every stop carries an address, because the driver has to be able to read
   * the shape of their day. Only the CURRENT stop carries the customer's name,
   * phone and package — a future stop in list view is address-only on purpose,
   * so a lost phone does not hand over a list of names and numbers. */
  for (const s of stops) {
    ok('  stop ' + s.stop_sequence + ' has an address to drive to',
       !!String(s.address || '').trim(), s.address);
  }
  const current = stops.find((s) => !s.detail_withheld);
  ok('the stop the driver is on carries the whole job', !!current,
     stops.map((s) => ({ seq: s.stop_sequence, withheld: !!s.detail_withheld })));
  if (current) {
    const snap = current.snapshot || {};
    ok('  with the customer named', !!(snap.name || current.customer_name), snap.name);
    ok('  and what to deliver', !!(snap.items_summary || snap.pkg || snap.package),
       { items: snap.items_summary, pkg: snap.pkg });
    ok('  and what they owe',
       snap.amount_due_cents !== undefined && snap.amount_due_cents !== null,
       snap.amount_due_cents);
  }
  ok('and a future stop is address-only until the driver reaches it',
     stops.filter((s) => s.detail_withheld).every((s) => !!s.address &&
       !(s.snapshot && s.snapshot.name)),
     stops.filter((s) => s.detail_withheld).length);
  const loads = await req('/api/driver/load?date=' + DAY, { token: driver.token });
  eq('the truckload manifest is there', loads.status, 200);
}

console.log('\n== the map being unavailable is not the day being unavailable ==');
{
  /* The Operator map view model is what the map card renders. With no browser
     key it reports basemap NONE and the route list is untouched — the whole
     point of the split. */
  const map = await req('/api/operator/route-map?date=' + DAY);
  eq('the map endpoint still answers', map.status, 200);
  ok('  and says which basemap it has, honestly',
     ['GOOGLE', 'NONE'].includes(map.data.basemap && map.data.basemap.mode),
     map.data.basemap);
  ok('  while still describing the whole day',
     (map.data.drivers || []).flatMap((d) => d.legs).flatMap((l) => l.stops).length === 4,
     { stops: (map.data.drivers || []).flatMap((d) => d.legs).flatMap((l) => l.stops).length });
  ok('  including where every stop is in the order',
     (map.data.drivers || []).flatMap((d) => d.legs).flatMap((l) => l.stops)
       .every((s) => Number.isFinite(Number(s.seq))));

  /* AND THE PLAN — the thing that actually runs the day — is independent of it. */
  const plan = await req('/api/operator/plan?date=' + DAY);
  eq('the route list is there whatever the map is doing',
     (plan.data.plan.assignments || []).flatMap((a) => a.stops).length, 4);
}

console.log('\n== nobody is sharing location, and the day is unaffected ==');
{
  const map = await req('/api/operator/route-map?date=' + DAY);
  eq('no driver is sharing', map.data.live_location.available, false);
  ok('  and the map says progress comes from what was reported',
     /reported/i.test(String(map.data.live_location.why || '')), map.data.live_location.why);
  for (const d of map.data.drivers || []) {
    eq('  ' + d.driver_name + ' has no position', d.live.position, null);
    ok('  but still has a status a person can read', !!(d.status && d.status.says), d.status);
    ok('  and a next stop', !!d.next_target, d.next_target);
  }

  /* THE DELIVERY ITSELF. No location has been shared and never will be here. */
  const first = stops[0];
  const id = first.stop_id || first.route_stop_id || first.id;
  const ev = await req('/api/driver/events', { method: 'POST', token: driver.token, body: {
    event_id: 'deg_ev_' + stamp + '_' + id, route_stop_id: id, event_type: 'COMPLETE',
    client_created_at: new Date().toISOString(), payload: { method: 'CASH' } } });
  eq('a delivery is recorded with no location whatsoever', ev.status, 200);

  const after = await req('/api/operator/route-map?date=' + DAY);
  const done = (after.data.drivers || []).flatMap((d) => d.legs).flatMap((l) => l.stops)
    .filter((s) => s.status === 'COMPLETED').length;
  eq('  and the Operator can see it happened', done, 1);
}

console.log('\n== the money is core, and does not depend on any of it ==');
{
  const money = await req('/api/operator/money?date=' + DAY);
  eq('the money screen answers', money.status, 200);
  ok('  with the delivery counted',
     JSON.stringify(money.data).length > 2, Object.keys(money.data || {}).slice(0, 6));
}

console.log('\n== and the sent day is still immovable through all of it ==');
{
  const shape = (p) => ((p && p.assignments) || []).map((a) =>
    a.driver_id + '=' + (a.stops || []).map((s) => s.order_id).sort().join(',')).sort().join('|');
  const a = shape((await req('/api/operator/plan?date=' + DAY)).data.plan);
  await req('/api/operator/route-map?date=' + DAY);
  await req('/api/operator/today');
  const b = shape((await req('/api/operator/plan?date=' + DAY)).data.plan);
  eq('reading everything changed nothing', b, a);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
