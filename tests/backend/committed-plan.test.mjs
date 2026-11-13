/* A DAY THAT HAS BEEN SENT DOES NOT CHANGE BECAUSE SOMEBODY LOOKED AT IT.
 * (5.0H.51, Parts 5–8.)
 *
 * The defect this suite ends:
 *
 *   `/api/operator/plan` re-ran the optimizer on every read, including after
 *   approval. The optimizer is free to prefer a different assignment, and once
 *   deliveries land it usually does. So the Saturday screen drifted away from
 *   the routes on the drivers' phones — Peter Ellery shown under Cole while
 *   Cole's phone had Dell Mercer — and nothing announced it.
 *
 * The invariant, stated once:
 *
 *   COMMITTED PLAN      who does what, in what order, through which reloads
 *   CURRENT PROJECTION  when the committed plan is now expected to happen
 *
 * Reading, refreshing, opening the map, a location update, a driver event and
 * an ETA recomputation may all move the second. NONE of them may move the
 * first. Only an explicit repair may, and a repair writes a new route version.
 *
 * A hundred reads is not superstition: the old behaviour was stable until an
 * order completed, so a suite that read twice would have passed.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const runStamp = 5117 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
/* A Saturday proved empty (81D): this suite approves a whole day, and a day
   another suite filled is refused. Null on no server; the health check says NOT RUN. */
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data).catch(() => null), { seed: 5117, count: 1 });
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

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const AREA = [
  '215 Valley St, Ball Ground, GA 30107',
  '110 Academy St, Canton, GA 30114',
  '3237 Holly Springs Pkwy, Holly Springs, GA 30115',
  '12453 Highway 92, Woodstock, GA 30188',
  '116 Brown Industrial Pkwy, Canton, GA 30114',
  '7735 Main St, Woodstock, GA 30188'
];

console.log('\n== a Saturday, planned and sent ==');
let drivers = [], orderIds = [], routeOf = new Map();
{
  for (let i = 0; i < 2; i++) {
    const d = await req('/api/operator/drivers', { method: 'POST', body: {
      display_name: 'Committed Driver ' + i + ' ' + stamp,
      phone: '(555) 031-' + String(runStamp + i).slice(-4),
      training_status: 'READY', driver_tier: 1, issue_device: true } });
    await req('/api/operator/trucks', { method: 'POST', body: {
      driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
      stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 2,
      evidence_note: 'Test fixture capacity. Not a real measurement.' } });
    await req('/api/operator/availability', { method: 'POST', body: {
      date: DAY, driver_id: d.data.driver_id, response: 'YES' } });
    drivers.push({ id: d.data.driver_id, token: d.data.device_token });
  }
  for (let i = 0; i < 6; i++) {
    const r = await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'MANUAL', source_key: 'cmt-' + stamp + '-' + i,
      customer_name: 'Committed Customer ' + i + ' ' + stamp,
      phone: '(555) 032-' + String(runStamp + i * 7).slice(-4),
      address: AREA[i % AREA.length], service: 'STACKED', requested_date: DAY,
      expected_home: 'YES', source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    if (r.data && r.data.order_id) orderIds.push(r.data.order_id);
  }
  ok('six orders on the day', orderIds.length === 6, { got: orderIds.length });

  await req('/api/operator/suggest-assignments', { method: 'POST',
    body: { date: DAY, write_key: 'cmt_' + stamp } });
  const board = await req('/api/operator/assignment-board?date=' + DAY);
  for (const o of (board.data && board.data.orders) || []) {
    if (!o.assigned_driver_id) {
      await req('/api/operator/assign', { method: 'POST',
        body: { order_id: o.order_id, driver_id: drivers[0].id, date: DAY } });
    }
  }
  const offered = await req('/api/operator/plan?date=' + DAY);
  ok('the day has a plan to send', !!(offered.data && offered.data.plan),
     { reason: offered.data && offered.data.reason });
  if (!(offered.data && offered.data.plan)) {
    console.log('\nPASSED ' + passes + '   FAILED ' + failures);
    process.exit(1);
  }
  const approved = await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
    plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'cmt_ap_' + stamp,
    assignments: offered.data.plan.assignments || [] } });
  eq('the day sends', approved.status, 200);

  for (const d of drivers) {
    const route = await req('/api/driver/route/current?date=' + DAY, { token: d.token });
    const rid = route.data && route.data.route && route.data.route.route_id;
    if (rid) routeOf.set(d.id, { route_id: rid, version: route.data.route.version });
  }
}

/* The fingerprint of a commitment: every driver, every customer, in order, on
   the load they were put on. Any change to any of those changes this string. */
function shapeOf(plan) {
  const a = (plan && plan.assignments) || [];
  return a.slice().sort((x, y) => String(x.driver_id).localeCompare(String(y.driver_id)))
    .map((x) => x.driver_id + '=' + (x.stops || []).slice()
      .sort((p, q) => (p.stop_sequence || 0) - (q.stop_sequence || 0))
      .map((s) => s.stop_sequence + ':' + s.order_id + ':L' + s.load_index).join(','))
    .join(' | ');
}
function reloadShapeOf(plan) {
  return ((plan && plan.assignments) || []).slice()
    .sort((x, y) => String(x.driver_id).localeCompare(String(y.driver_id)))
    .map((x) => x.driver_id + '=' + (x.load_segments || [])
      .map((s) => s.segment + (s.is_reload ? (s.at_home_base ? 'barn' : 'custom:' + (s.load_point_name || '?')) : '')).join(','))
    .join(' | ');
}

console.log('\n== the sent day is a reading, not an opinion ==');
let baseline = null, baselineReloads = null;
{
  const p = await req('/api/operator/plan?date=' + DAY);
  eq('the plan says it is the committed one', p.data.source, 'COMMITTED');
  eq('  and says so as a fact, not by relabelling the day', p.data.plan.committed, true);
  /* THE DAY KEEPS ITS OWN DESCRIPTION. A capacity draft that was sent is still
     a capacity draft; being committed is a separate fact and is said
     separately. */
  ok('  and keeps its own description of how it was built',
     /ROUTE|CAPACITY DRAFT/.test(String(p.data.plan.plan_kind_label || '')),
     p.data.plan.plan_kind_label);
  eq('  and the day is approved', p.data.day_approved, true);
  /* A COMMITTED DAY IS NOT AN OFFER. Handing back an approval token for a day
     already sent is how a second approval gets submitted by accident. */
  eq('  it offers no approval token', p.data.server_plan_token, null);

  baseline = shapeOf(p.data.plan);
  baselineReloads = reloadShapeOf(p.data.plan);
  ok('the committed day has a shape', baseline.length > 0, baseline.slice(0, 80));

  /* AND IT IS THE SHAPE THE DRIVERS HOLD. */
  for (const d of drivers) {
    const route = await req('/api/driver/route/current?date=' + DAY, { token: d.token });
    const phone = ((route.data && route.data.stops) || [])
      .map((s) => s.order_id).sort().join(',');
    const screen = ((p.data.plan.assignments || []).find((a) => a.driver_id === d.id) || {})
      .stops || [];
    eq('  the screen and this phone agree on who they carry',
       screen.map((s) => s.order_id).sort().join(','), phone);
  }
}

console.log('\n== a hundred reads change nothing ==');
{
  let drift = null;
  for (let i = 0; i < 100; i++) {
    const p = await req('/api/operator/plan?date=' + DAY);
    const shape = shapeOf(p.data.plan);
    if (shape !== baseline) { drift = { at: i, shape }; break; }
    if (reloadShapeOf(p.data.plan) !== baselineReloads) {
      drift = { at: i, reloads: reloadShapeOf(p.data.plan) };
      break;
    }
  }
  ok('one hundred reads of the sent day return the same day', drift === null, drift || {});
}

console.log('\n== nor does anything that happens during a shift ==');
{
  const d = drivers[0];
  const before = shapeOf((await req('/api/operator/plan?date=' + DAY)).data.plan);

  /* Leaving the barn. */
  const route = routeOf.get(d.id);
  if (route) {
    for (let i = 0; i < 20; i++) {
      const r = await req('/api/driver/readiness?date=' + DAY, { token: d.token });
      const items = ((r.data && r.data.items) || []).filter((x) => x.state !== 'CONFIRMED' && !x.optional);
      if (!items.length) break;
      await req('/api/driver/readiness', { method: 'POST', token: d.token, body: {
        item_key: items[0].key, state: 'CONFIRMED', date: DAY, phase: 'DEPARTURE',
        route_id: route.route_id, write_key: 'cmt_rdy_' + stamp + '_' + items[0].key } });
    }
    await req('/api/driver/readiness', { method: 'POST', token: d.token, body: {
      action: 'DEPART', route_id: route.route_id, date: DAY,
      write_key: 'cmt_dep_' + stamp } });
    eq('leaving the barn does not move anybody',
       shapeOf((await req('/api/operator/plan?date=' + DAY)).data.plan), before);

    /* Sharing location, and a handful of samples. */
    await req('/api/driver/location', { method: 'POST', token: d.token, body: {
      action: 'START', route_id: route.route_id, date: DAY, provider: 'WEB_FOREGROUND' } });
    const t0 = Date.now() - 6 * 60000;
    await req('/api/driver/location', { method: 'POST', token: d.token, body: {
      samples: [0, 1, 2].map((n) => ({
        write_key: 'cmt_loc_' + stamp + '_' + n,
        recorded_at: new Date(t0 + n * 120000).toISOString(),
        lat: 34.2368 - n * 0.01, lng: -84.4908 + n * 0.004, accuracy_m: 9, speed_mps: 14 })) } });
    eq('a location update does not move anybody',
       shapeOf((await req('/api/operator/plan?date=' + DAY)).data.plan), before);

    /* The map, which asks for geometry and live ETAs. */
    await req('/api/operator/route-map?date=' + DAY);
    await req('/api/operator/route-map?date=' + DAY);
    eq('opening the map twice does not move anybody',
       shapeOf((await req('/api/operator/plan?date=' + DAY)).data.plan), before);
  }

  /* THE ONE THAT USED TO BREAK IT: a completed delivery. */
  const mine = await req('/api/driver/route/current?date=' + DAY, { token: d.token });
  const stops = (mine.data && mine.data.stops) || [];
  let completed = 0;
  for (const st of stops.slice(0, 2)) {
    const id = st.stop_id || st.route_stop_id || st.id;
    const ev = await req('/api/driver/events', { method: 'POST', token: d.token, body: {
      event_id: 'cmt_ev_' + stamp + '_' + id, route_stop_id: id, event_type: 'COMPLETE',
      client_created_at: new Date().toISOString(), payload: { method: 'CASH' } } });
    if (ev.status === 200) completed += 1;
  }
  ok('deliveries were recorded', completed > 0, { completed });
  eq('a completed delivery does not move anybody',
     shapeOf((await req('/api/operator/plan?date=' + DAY)).data.plan), before);

  /* And the map still agrees with the phones after all of it. */
  const map = await req('/api/operator/route-map?date=' + DAY);
  for (const dd of drivers) {
    const phone = await req('/api/driver/route/current?date=' + DAY, { token: dd.token });
    const onPhone = ((phone.data && phone.data.stops) || []).map((s) => s.order_id).sort().join(',');
    const onMap = ((map.data.drivers || []).find((x) => x.driver_id === dd.id) || { legs: [] })
      .legs.flatMap((l) => l.stops).map((s) => s.order_id).sort().join(',');
    eq('  the map and this phone still agree', onMap, onPhone);
  }

  /* PROGRESS IS VISIBLE, THOUGH. A frozen plan that cannot show what happened
     would be a different failure. */
  const after = await req('/api/operator/route-map?date=' + DAY);
  const done = (after.data.drivers || []).flatMap((x) => x.legs).flatMap((l) => l.stops)
    .filter((s) => s.status === 'COMPLETED').length;
  ok('the completed deliveries are shown as delivered', done === completed, { done, completed });
}

console.log('\n== a repair is the only thing that may move somebody ==');
{
  const before = shapeOf((await req('/api/operator/plan?date=' + DAY)).data.plan);
  const versionsBefore = await req('/api/operator/plan?date=' + DAY);

  /* Moving a reload IS an explicit, audited change — the one this pass has to
     prove still works through the committed read. */
  const map = await req('/api/operator/route-map?date=' + DAY);
  const withReload = (map.data.drivers || []).find((x) =>
    (x.legs || []).some((l) => l.is_reload && l.at_home_base));
  if (withReload) {
    const seg = withReload.legs.find((l) => l.is_reload && l.at_home_base);
    /* A reload somewhere other than the barn has to be a real place, and this
       server has no Maps key. The fixture geocoder is the same door the visual
       matrix uses; the reload logic under test is unchanged by it. */
    const moved = await req('/api/operator/reload-point', { method: 'POST',
      headers: { 'X-HSF-Test-Geocode': '1' }, body: {
      date: DAY, driver_id: withReload.driver_id, load_index: seg.load_number,
      location: 'ELSEWHERE', address: AREA[5], label: 'Committed Corner', confirm: true } });
    ok('an explicit reload change is accepted', !!(moved.data && moved.data.changed), moved.data);

    const afterPlan = await req('/api/operator/plan?date=' + DAY);
    eq('  and it does not move a single customer between drivers',
       shapeOf(afterPlan.data.plan), before);
    const reloads = reloadShapeOf(afterPlan.data.plan);
    ok('  but the reload itself did move', /custom:/.test(reloads), reloads);
    /* SCOPED TO ONE LOAD (the 5.0H.49C invariant, re-proved through the new
       committed read). */
    const legs = (afterPlan.data.plan.assignments || []).flatMap((a) => a.load_segments || []);
    const custom = legs.filter((l) => l.is_reload && l.at_home_base === false).length;
    eq('  exactly one load is off the barn', custom, 1);
  } else {
    ok('this day has a barn reload to move', false, { drivers: (map.data.drivers || []).length });
  }
  void versionsBefore;
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
