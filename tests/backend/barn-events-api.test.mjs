/* BARN EVENTS TRAVEL WITH THE APPROVED ROUTE (5.0H.81E, Stage C1)
 *
 * The engine derives COUNT / NO COUNT once (count.ts). This proves, against a
 * real server and database, that the one answer is what every surface gets:
 *
 *   1. approval freezes the barn events beside the load bands;
 *   2. the plan envelope, the Driver's route download, the Driver's load read
 *      and the printed packet all carry the SAME events;
 *   3. when a driver starts a load, that departure's event is photographed and
 *      becomes history (route_load_events.barn_event_json);
 *   4. leaving the barn is no longer filed as capacity evidence, and a returning
 *      truck proves exactly the wood it delivered from that load.
 *
 * FAKE DATA ONLY. Every driver, customer and date is stamped to this run; no
 * message is sent and no real route is touched.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/barn-events-api.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { randomUUID } from 'node:crypto';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d && d.data !== undefined && d.ok !== undefined ? d.data : d };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 8105, count: 1 });
const stamp = String(Date.now()).slice(-6);

const drv = await req('/api/operator/drivers', { body: {
  display_name: 'ZZ Count Driver ' + stamp, phone: '(555) 081-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data && drv.data.driver_id, TOKEN = drv.data && drv.data.device_token;
ok('the driver exists with a phone', !!DRIVER && !!TOKEN, drv.status);

/* Two Juniors plus their counted 5% (441 pieces, 2.1 Juniors) fit; three do not. */
const truck = await req('/api/operator/trucks', { body: {
  driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 2.2,
  name: 'ZZ Count Truck ' + stamp, described_as: 'ZZ Count Truck ' + stamp,
  evidence_note: 'Barn events fixture. Not a real measurement.' } });
const TRUCK = truck.data && (truck.data.truck_id || (truck.data.truck && truck.data.truck.id));
ok('the truck exists', !!TRUCK, truck.status);

await req('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
await req('/api/operator/day-truck', { body: { date: DAY, driver_id: DRIVER, truck_id: TRUCK } });
const orderIds = [];
for (let i = 0; i < 4; i++) {
  const o = await req('/api/operator/orders', { body: {
    source_type: 'MANUAL', submission_id: 'cnt-' + stamp + '-' + i,
    customer_name: 'ZZ Count Cust ' + i + ' ' + stamp,
    phone: '(555) 082-' + i + stamp.slice(-3),
    address: (i + 1) + ' Count Way, Cumming', service: 'STACKED',
    /* price-calc-1: no wood is SECONDARY now (owner 11/8); these targets are normal-wood pieces, so the orders say NORMAL. */
    requested_date: DAY, items: [{ package: 'JUNIOR', quantity: 1 }], wood_type: 'NORMAL' } });
  if (o.data && o.data.order_id) orderIds.push(o.data.order_id);
  await req('/api/operator/assign', { body: { order_id: o.data && o.data.order_id, driver_id: DRIVER, date: DAY } });
}
eq('four Junior orders are on the day', orderIds.length, 4);

const shape = (events) => (events || []).map((e) => [e.count, e.deliveries, e.count_target_pieces]);

console.log('\n== the plan HSF offers carries COUNT / NO COUNT ==');
const plan = await req('/api/operator/plan?date=' + DAY);
const asg = ((plan.data && plan.data.plan && plan.data.plan.assignments) || []).find((a) => a.driver_id === DRIVER);
ok('the plan has this driver', !!asg, plan.status);
const planShape = shape(asg && asg.barn_events);
eq('LOAD 1 NO COUNT with two deliveries, LOAD 2 COUNT with two, target 441', planShape,
   [['NO_COUNT', 2, null], ['COUNT', 2, 441]]);

console.log('\n== approval freezes the same answer ==');
const ap = await req('/api/operator/plan', { body: {
  date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
  server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
  plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'cnt-' + stamp,
  assignments: plan.data.plan.assignments.map((a) => ({
    driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the day is approved', ap.status, 200);
const routes = await req('/api/operator/routes?date=' + DAY);
const ROUTE = (((routes.data && routes.data.routes) || []).find((r) => r.driver_id === DRIVER) || {}).id || null;
ok('the route exists', !!ROUTE, routes.status);

const current = await req('/api/driver/route/current?date=' + DAY, { token: TOKEN });
const routeView = (current.data && current.data.route) || {};
eq('the Driver\'s download carries the frozen events', shape(routeView.barn_events), planShape);
eq('  and its load count agrees with them', routeView.load_count, (routeView.barn_events || []).length);

const loads = await req('/api/driver/load?date=' + DAY, { token: TOKEN });
eq('the Driver\'s load read says the same per load',
   ((loads.data && loads.data.loads) || []).map((l) => l.count && [l.count.count, l.count.count_target_pieces]),
   planShape.map((s) => [s[0], s[2]]));

const packet = await req('/api/operator/fallback-packet?date=' + DAY);
const printed = ((packet.data && packet.data.drivers) || []).find((d) => d.driver_id === DRIVER) || {};
eq('the printed packet carries the same events, no arithmetic of its own', shape(printed.barn_events), planShape);

console.log('\n== starting a load makes that departure history ==');
const started = await req('/api/driver/load', { token: TOKEN, body: {
  route_id: ROUTE, load_index: 1, event: 'LOAD_STARTED', write_key: 'cnt-ls-' + stamp } });
ok('the driver starts load 1', started.status < 300, started.status);
const rle = await req('/api/operator/export?entity=route_load_events&format=json');
const myRows = ((rle.data && rle.data.rows) || []).filter((r) => r.route_id === ROUTE);
const startRow = myRows.find((r) => r.event === 'LOAD_STARTED' && Number(r.load_index) === 1) || null;
let frozen = null;
try { frozen = startRow && startRow.barn_event_json ? JSON.parse(startRow.barn_event_json) : null; } catch { frozen = null; }
ok('the start row photographs the barn event', !!frozen, startRow);
eq('  as NO COUNT, executed, for the approved route version',
   frozen && [frozen.count, frozen.executed, Number.isFinite(Number(frozen.route_version))], ['NO_COUNT', true, true]);
eq('  with the deliveries it was loaded for', frozen && frozen.order_ids && frozen.order_ids.length, 2);

console.log('\n== leaving the barn proves nothing about the truck yet ==');
const left = await req('/api/driver/load', { token: TOKEN, body: {
  route_id: ROUTE, load_index: 1, event: 'LEFT_BARN', write_key: 'cnt-lb-' + stamp } });
ok('the truck leaves the barn', left.status < 300, left.status);
const obsOf = async () => ((await req('/api/operator/export?entity=capacity_observations&format=json')).data || {}).rows || [];
eq('no capacity observation is filed for a departure', (await obsOf()).filter((r) => r.route_id === ROUTE).length, 0);

console.log('\n== a returning truck proves what it delivered ==');
const stops = (current.data && current.data.stops) || [];
const loadOne = stops.filter((s) => Number(s.load_index) === 1);
eq('load 1 has two stops on the download', loadOne.length, 2);
for (const s of loadOne) {
  const done = await req('/api/driver/events', { token: TOKEN, body: {
    event_id: randomUUID(), route_stop_id: s.route_stop_id || s.stop_id || s.id,
    event_type: 'COMPLETE', payload: {}, client_created_at: new Date().toISOString() } });
  ok('  a stop on load 1 is completed', done.status < 300, done.data);
}
const back = await req('/api/driver/load', { token: TOKEN, body: {
  route_id: ROUTE, load_index: 1, event: 'RETURNED_TO_BARN', write_key: 'cnt-rb-' + stamp } });
ok('the truck comes back for LOAD 2', back.status < 300, back.status);
const mine = (await obsOf()).filter((r) => r.route_id === ROUTE);
eq('one observation is filed', mine.length, 1);
eq('  a load that fitted, of exactly the two Juniors delivered',
   mine[0] && [mine[0].kind, Math.round(Number(mine[0].je) * 1000) / 1000, Number(mine[0].load_index)], ['LOAD_FIT', 2, 1]);
eq('  against the truck the day was approved with', mine[0] && mine[0].truck_id, TRUCK);

console.log('\n== C2: a sent day shows Lyle the frozen COUNT / NO COUNT ==');
const sent = await req('/api/operator/plan?date=' + DAY);
eq('the approved day reads back as COMMITTED', sent.data && sent.data.source, 'COMMITTED');
const sentDriver = (((sent.data && sent.data.plan && sent.data.plan.route_view) || {}).drivers || [])
  .find((d) => d.driver_id === DRIVER) || {};
eq('  its review segments carry COUNT / NO COUNT and the target',
   (sentDriver.segments || []).map((s) => [s.count, s.count_target_pieces]), [['NO_COUNT', null], ['COUNT', 441]]);

console.log('\n== C2: only a COUNT load is counted ==');
const countOn = (load, body, key) => req('/api/driver/load', { token: TOKEN, body: {
  route_id: ROUTE, load_index: load, event: 'LOAD_COUNTED', write_key: key, ...body } });
const wrongLoad = await countOn(1, { counted_pieces: 220 }, 'cnt-c1-' + stamp);
eq('a count against the NO COUNT load is refused', wrongLoad.status, 400);
const reasonOf = (d) => (d && (d.reason || (d.error && d.error.reason) || (d.details && d.details.reason))) || null;
eq('  saying why', reasonOf(wrongLoad.data), 'NOT_A_COUNT_LOAD');
const badCount = await countOn(2, { counted_pieces: -3 }, 'cnt-bad-' + stamp);
eq('a count that is not a whole number of pieces is refused', badCount.status, 400);

const began = new Date(Date.now() - 9 * 60000).toISOString(), ended = new Date().toISOString();
const counted = await countOn(2, { counted_pieces: 448, count_started_at: began, count_completed_at: ended }, 'cnt-c2-' + stamp);
ok('the final load count is recorded', counted.status < 300 && counted.data && counted.data.recorded !== false, counted);

/* TEST 10, A LOST RESPONSE: the phone never heard back and sends the same count again. */
const replay = await countOn(2, { counted_pieces: 448, count_started_at: began, count_completed_at: ended }, 'cnt-c2-' + stamp);
ok('a replay of the same count is the same count', replay.status < 300 && replay.data && replay.data.already_recorded === true, replay.data);
const rows2 = ((await req('/api/operator/export?entity=route_load_events&format=json')).data || {}).rows || [];
const countRows = rows2.filter((r) => r.route_id === ROUTE && r.event === 'LOAD_COUNTED');
eq('  one count row exists, for load 2', countRows.map((r) => [Number(r.load_index), Number(r.counted_pieces)]), [[2, 448]]);
eq('  with the phone\'s start and finish times, not invented ones',
   countRows[0] && [countRows[0].count_started_at, countRows[0].count_completed_at], [began, ended]);

const readBack = await req('/api/driver/load?date=' + DAY, { token: TOKEN });
const l2 = ((readBack.data && readBack.data.loads) || []).find((l) => l.load_index === 2) || {};
eq('the load read gives the count and how long it took',
   l2.counted && [l2.counted.pieces, l2.counted.seconds], [448, 540]);
const l1 = ((readBack.data && readBack.data.loads) || []).find((l) => l.load_index === 1) || {};
eq('  and nothing for the NO COUNT load', l1.counted, null);

const impossible = await countOn(2, { counted_pieces: 450, count_started_at: ended, count_completed_at: began }, 'cnt-c3-' + stamp);
ok('a recount with times out of order is kept as a count', impossible.status < 300, impossible.status);
const rows3 = ((await req('/api/operator/export?entity=route_load_events&format=json')).data || {}).rows || [];
const recount = rows3.find((r) => r.route_id === ROUTE && r.write_key === 'cnt-c3-' + stamp) || {};
eq('  with no times at all, because those times were not possible', [recount.count_started_at, recount.count_completed_at], [null, null]);

/* A COUNT IS NOT CAPACITY EVIDENCE. It is wood put on a truck, not wood that fit a trip. */
eq('no capacity observation comes from counting', (await obsOf()).filter((r) => r.route_id === ROUTE).length, 1);

console.log('\n== C2: a re-approved day keeps the departure that happened ==');
const replan = await req('/api/operator/plan?date=' + DAY + '&source=MANUAL');
if (replan.data && replan.data.plan && replan.data.plan_id) {
  const again = await req('/api/operator/plan', { body: {
    date: DAY, action: 'APPROVE_ALL', source: 'MANUAL', plan_id: replan.data.plan_id,
    server_plan_token: replan.data.server_plan_token, input_hash: replan.data.input_hash,
    plan_fingerprint: replan.data.plan_fingerprint, idempotency_key: 'cnt-again-' + stamp,
    assignments: replan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  if (again.status === 200) {
    const pk = await req('/api/operator/fallback-packet?date=' + DAY);
    const after = (((pk.data && pk.data.drivers) || []).find((d) => d.driver_id === DRIVER) || {}).barn_events || [];
    eq('  load 1 is still NO COUNT and marked as history', after[0] && [after[0].count, after[0].executed], ['NO_COUNT', true]);
    eq('  and the last load is still the counted one', after.length && after[after.length - 1].count, 'COUNT');
  } else {
    ok('  the re-approval answers with a reason a person can act on', again.status >= 400 && again.status < 500, again.status);
  }
} else {
  ok('  a sent day with a started load is not silently re-planned', !!(replan.data && (replan.data.source === 'COMMITTED' || replan.data.reason)), replan.data && replan.data.source);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
