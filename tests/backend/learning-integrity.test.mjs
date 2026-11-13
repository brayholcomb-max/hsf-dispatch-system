/* AN OBSERVATION IS ONLY WRITTEN ONCE THE FACT HAPPENED (5.0H.71).

   THE DEFECT THIS IS A REGRESSION FOR, proved against a real fixture before it
   was fixed:

     A driver is parked at his first customer, mid-Saturday. Something derives
     that date — the Operator opening the learning screen, or since 5.0H.70
     another driver on the same date tapping FINISH DAY, which swept the whole
     calendar day. Every unfinished stop has no PARKED→COMPLETE pair, so the
     observation was written with the sentinel -1 and quality EXCLUDED.

     He then finished properly: forty real minutes at each stop. Derivation ran
     again, `recordObservation` is INSERT OR IGNORE behind a unique key, and
     `observed_value` / `source_event_ids` are immutable by trigger. The
     corrected row was refused and the real evidence was gone for ever.

     Two of two service observations, in the run that found it.

   Immutability is right and was not weakened. The error was writing an
   observation before there was anything to derive.

   Synthetic data only.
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

async function req(path, { method = 'GET', body = null, token = OP } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const up = await req('/api/health');
if (up.status !== 200) {
  console.log('NOT RUN — no server at ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const observations = async () =>
  ((await req('/api/operator/export?entity=learning_observations&format=json')).data || {}).rows || [];

/* Build one worked day for a driver, returning the route and its stops. */
async function saturday(seed, label, stopCount) {
  const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed, count: 1 });
  const d = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ ' + label + ' ' + stamp,
    phone: '(555) ' + String(seed).slice(-3) + '-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    name: 'ZZ ' + label, described_as: 'ZZ ' + label, add: false,
    evidence_note: 'Learning-integrity fixture. Not a measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: d.data.driver_id, response: 'YES' } });
  for (let i = 0; i < stopCount; i++) {
    const o = await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'MANUAL', submission_id: 'li-' + seed + '-' + stamp + '-' + i,
      customer_name: 'ZZ ' + label + ' Cust ' + i + ' ' + stamp,
      phone: '(555) ' + String(seed).slice(-3) + '-' + String(i) + stamp.slice(-3),
      address: (i + 1) + ' Learning Way, Cumming', service: 'STACKED',
      requested_date: DAY, items: [{ package: 'JUNIOR', quantity: 1 }] } });
    /* SAY SO IF THE ORDER DID NOT LAND. A silent validation failure here
       surfaced twenty lines later as "No orders to plan for that date", which
       is a true statement about the wrong problem. */
    if (!o.data || !o.data.order_id) {
      throw new Error('order ' + i + ' for ' + label + ' was refused: ' +
        JSON.stringify(o.data).slice(0, 200));
    }
    await req('/api/operator/assign', { method: 'POST', body: {
      order_id: o.data.order_id, driver_id: d.data.driver_id, date: DAY } });
  }
  const plan = await req('/api/operator/plan?date=' + DAY);
  if (!plan.data || !plan.data.plan) {
    /* Say WHY rather than throwing a null-property error twenty lines later. */
    throw new Error('no plan for ' + label + ' on ' + DAY + ': ' +
      JSON.stringify({ reason: plan.data && plan.data.reason,
                       blockers: plan.data && plan.data.blockers }).slice(0, 200));
  }
  await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'li-' + seed + '-' + stamp,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  const route = ((await req('/api/operator/routes?date=' + DAY)).data.routes || [])
    .find((r) => r.driver_id === d.data.driver_id);
  const stops = ((await req('/api/operator/routes/' + route.id)).data || {}).stops || [];
  let dep = await req('/api/driver/readiness', { method: 'POST', token: d.data.device_token,
    body: { date: DAY, action: 'DEPART', route_id: route.id } });
  for (const m of ((dep.data && dep.data.error && dep.data.error.missing) || [])) {
    await req('/api/driver/readiness', { method: 'POST', token: d.data.device_token, body: {
      date: DAY, item_key: m.key, state: 'CONFIRMED', phase: 'DEPARTURE',
      route_id: route.id, write_key: 'li-' + seed + '-' + stamp + '-' + m.key } });
  }
  await req('/api/driver/readiness', { method: 'POST', token: d.data.device_token,
    body: { date: DAY, action: 'DEPART', route_id: route.id } });
  return { DAY, driver: d.data, route, stops };
}

const SERVICE_MINUTES = 40;
/* ONE CLOCK FOR THE WHOLE FILE. The mid-route PARKED and the PARKED written
   when the day is properly worked must be the SAME instant — otherwise the
   fixture leaves two PARKED events on one stop and the service duration
   depends on which row the query returns first. */
const T0 = Date.now() - 3 * 3600 * 1000;
const parkAt = (i) => new Date(T0 + i * 3600 * 1000).toISOString();
const doneAt = (i) => new Date(T0 + i * 3600 * 1000 + SERVICE_MINUTES * 60000).toISOString();

async function work(day, stops, token, tag) {
  for (let i = 0; i < stops.length; i++) {
    const park = parkAt(i), done = doneAt(i);
    for (const [type, tm] of [['ETA_SENT', park], ['STARTED_DRIVING', park],
                              ['PARKED', park], ['DELIVERED', done]]) {
      await req('/api/driver/events', { method: 'POST', token, body: {
        route_stop_id: stops[i].id, event_type: type,
        event_id: tag + '-' + i + '-' + type, client_created_at: tm } });
    }
    await req('/api/driver/events', { method: 'POST', token, body: {
      route_stop_id: stops[i].id, event_type: 'PAYMENT', payload: { method: 'CASH' },
      event_id: tag + '-' + i + '-PAY', client_created_at: done } });
    await req('/api/driver/events', { method: 'POST', token, body: {
      route_stop_id: stops[i].id, event_type: 'COMPLETE',
      event_id: tag + '-' + i + '-DONE', client_created_at: done } });
  }
}

console.log('\n== a stop that has not finished writes no observation ==');
let A = null;
{
  A = await saturday(7111, 'Midflight', 2);
  eq('the fixture route has two customers', A.stops.length, 2);

  /* Parked at the first customer, nothing finished anywhere. */
  await req('/api/driver/events', { method: 'POST', token: A.driver.device_token, body: {
    route_stop_id: A.stops[0].id, event_type: 'PARKED',
    event_id: 'li-mid-' + stamp, client_created_at: parkAt(0) } });

  /* Somebody derives that date — the ordinary pull path. */
  await req('/api/operator/learning?date=' + A.DAY);
  const mid = (await observations()).filter((o) => o.route_id === A.route.id);
  eq('nothing was written about a day still being worked', mid.length, 0);
}

console.log('\n== and the real evidence survives once the work is done ==');
{
  await work(A.DAY, A.stops, A.driver.device_token, 'li-A-' + stamp);
  const at = new Date().toISOString();
  const closed = await req('/api/driver/day-close', { method: 'POST', token: A.driver.device_token,
    body: { route_id: A.route.id, closed_at: at, return_kind: 'BARN', return_at: at,
            stops_total: A.stops.length, stops_settled: A.stops.length,
            write_key: 'li-A-close-' + stamp } });
  eq('the day closes', closed.status, 200);

  const svc = (await observations()).filter((o) =>
    o.route_id === A.route.id && o.metric === 'SERVICE_MINUTES');
  eq('one service observation per stop', svc.length, A.stops.length);
  /* THE ASSERTION THE WHOLE FILE EXISTS FOR. Before the fix these were -1. */
  ok('each carries the REAL duration, not a sentinel',
     svc.every((o) => Math.round(Number(o.observed_value)) === SERVICE_MINUTES),
     svc.map((o) => o.observed_value));
  ok('  and none is the pending sentinel',
     svc.every((o) => Number(o.observed_value) !== -1), svc.map((o) => o.observed_value));
}

console.log('\n== deriving again changes nothing ==');
{
  const before = (await observations()).filter((o) => o.route_id === A.route.id);
  await req('/api/operator/learning?date=' + A.DAY);
  await req('/api/driver/day-close', { method: 'POST', token: A.driver.device_token, body: {
    route_id: A.route.id, closed_at: new Date().toISOString(), return_kind: 'BARN',
    return_at: new Date().toISOString(), write_key: 'li-A-close-' + stamp } });
  const after = (await observations()).filter((o) => o.route_id === A.route.id);
  eq('no duplicate observations', after.length, before.length);
  ok('  and no value was rewritten',
     after.every((o) => {
       const was = before.find((b) => b.id === o.id);
       return !was || String(was.observed_value) === String(o.observed_value);
     }), null);
}

console.log('\n== one driver finishing says nothing about a driver still out ==');
{
  /* The production shape: two routes on ONE Saturday, one closed, one not.
     Built as two separate days only if the planner refuses to split a single
     day — the property under test is that a close derives its OWN route. */
  const B = await saturday(7112, 'Stillout', 2);
  await req('/api/driver/events', { method: 'POST', token: B.driver.device_token, body: {
    route_stop_id: B.stops[0].id, event_type: 'PARKED',
    event_id: 'li-B-park-' + stamp, client_created_at: parkAt(0) } });

  const before = (await observations()).filter((o) => o.route_id === B.route.id);
  eq('B has no observations while he is still out', before.length, 0);

  /* A closes again — the sweep that used to reach across the whole date. */
  await req('/api/driver/day-close', { method: 'POST', token: A.driver.device_token, body: {
    route_id: A.route.id, closed_at: new Date().toISOString(), return_kind: 'BARN',
    return_at: new Date().toISOString(), write_key: 'li-A-close2-' + stamp } });
  const after = (await observations()).filter((o) => o.route_id === B.route.id);
  eq('and still none after another driver closes', after.length, 0);

  /* B finishes for real. His evidence must be his own, and real. */
  await work(B.DAY, B.stops, B.driver.device_token, 'li-B-' + stamp);
  const at = new Date().toISOString();
  await req('/api/driver/day-close', { method: 'POST', token: B.driver.device_token, body: {
    route_id: B.route.id, closed_at: at, return_kind: 'BARN', return_at: at,
    stops_total: B.stops.length, stops_settled: B.stops.length,
    write_key: 'li-B-close-' + stamp } });
  const svcB = (await observations()).filter((o) =>
    o.route_id === B.route.id && o.metric === 'SERVICE_MINUTES');
  eq('B gets one service observation per stop', svcB.length, B.stops.length);
  ok('  each with his real duration',
     svcB.every((o) => Math.round(Number(o.observed_value)) === SERVICE_MINUTES),
     svcB.map((o) => o.observed_value));
}

console.log('\n== a day nobody ever closes produces no shift observation ==');
{
  const C = await saturday(7113, 'Neverclosed', 1);
  await work(C.DAY, C.stops, C.driver.device_token, 'li-C-' + stamp);
  await req('/api/operator/learning?date=' + C.DAY);
  const shifts = (await observations()).filter((o) =>
    o.route_id === C.route.id && o.metric === 'SHIFT_MINUTES');
  /* A day with no end is not a shift of unknown length; it is not a shift
     observation yet. Writing -1 here is what could never be corrected. */
  eq('no shift observation for an unclosed day', shifts.length, 0);
  const svc = (await observations()).filter((o) =>
    o.route_id === C.route.id && o.metric === 'SERVICE_MINUTES');
  ok('  but its finished stops still teach us their real durations',
     svc.length === C.stops.length &&
     svc.every((o) => Math.round(Number(o.observed_value)) === SERVICE_MINUTES),
     svc.map((o) => o.observed_value));
}

console.log('\n== immutability was not weakened to achieve any of this ==');
{
  const sql = (await import('node:fs')).readFileSync(
    new URL('../../migrations/0044_learning_quality_layer.sql', import.meta.url), 'utf8');
  ok('the source-immutability trigger is still there',
     /learning_obs_source_immutable/.test(sql) && /RAISE\(ABORT/.test(sql), null);
  const lib = (await import('node:fs')).readFileSync(
    new URL('../../functions/_lib/learning.mjs', import.meta.url), 'utf8');
  ok('  and observations are still written INSERT OR IGNORE',
     /INSERT OR IGNORE INTO learning_observations/.test(lib), null);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
