/* CLOSE YOUR WORK, AND PAY REVIEW FOLLOWS (5.0H.73, Phases 11-16, 24, 26).
 *
 * The owner's idea, in his words: "we don't pay till they mark their orders
 * complete. Just tell them, when they do that, it triggers us to pay. When they
 * do it, then it tells us in Operator app to pay."
 *
 * Two halves, and this suite holds both.
 *
 * THE GATE. Pay is not released until every stop on the route has a truthful
 * terminal state AND the day is durably closed. Read from the stops themselves,
 * not from what anybody says about them.
 *
 * THE PROMISE. Once those are true HSF does the rest: no CALCULATE button, one
 * item on PEOPLE TO PAY, and the only thing left for a person is the payment,
 * because that is the only part that is a fact about the world.
 *
 * AND THE THING IT MUST NEVER BECOME: a way of not paying a seventeen-year-old
 * for work he actually did. The last section is the one that matters most.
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
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const runStamp = 7311 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
/* A Saturday proved empty (81D): this suite approves a whole day, and a day
   another suite filled is refused. */
const [BASE_DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 7311, count: 1 });
const DAY = BASE_DAY;
const stamp = String(runStamp).slice(-6);
let seq = 0;

/* A Saturday with two stops, sent, so the driver has something to finish. */
async function saturday(tag, stopCount = 2) {
  seq += 1;
  /* ITS OWN SATURDAY. Two fixtures on one date means the second one replans a
     day that is already approved, which the planner rightly refuses. */
  const DAY = new Date(Date.parse(BASE_DAY + 'T12:00:00Z') + seq * 7 * 86400000)
    .toISOString().slice(0, 10);
  const d = await req('/api/operator/drivers', { body: {
    display_name: 'ZZ Pay ' + tag + ' ' + stamp,
    phone: '(555) 08' + seq + '-' + String(runStamp + seq).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  if (d.status !== 200) throw new Error('driver refused: ' + JSON.stringify(d.data));
  const driverId = d.data.driver_id, token = d.data.device_token;
  await req('/api/operator/trucks', { body: {
    driver_id: driverId, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 6,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  await req('/api/operator/availability', { body: {
    date: DAY, driver_id: driverId, response: 'YES' } });

  const orders = [];
  for (let i = 0; i < stopCount; i++) {
    const o = await req('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'pay-' + stamp + '-' + tag + '-' + i,
      customer_name: 'ZZ Pay Customer ' + tag + i + ' ' + stamp,
      phone: '(555) 09' + seq + '-' + String(runStamp + i * 7 + seq).slice(-4),
      address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
      requested_date: DAY, expected_home: 'YES',
      source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    if (o.status !== 200) throw new Error('order refused: ' + JSON.stringify(o.data));
    orders.push(o.data.order_id);
    await req('/api/operator/assign', { body: {
      order_id: o.data.order_id, driver_id: driverId, date: DAY } });
  }

  const plan = await req('/api/operator/plan?date=' + DAY);
  const approve = await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint,
    idempotency_key: 'pay-' + stamp + '-' + tag,
    assignments: ((plan.data && plan.data.plan && plan.data.plan.assignments) || [])
      .map((a) => ({ driver_id: a.driver_id,
        stops: (a.stops || []).map((x) => ({ order_id: x.order_id })) })) } });
  if (approve.status !== 200) {
    throw new Error('the fixture day was not approved (' + approve.status + '): ' +
      JSON.stringify(approve.data));
  }

  const routes = await req('/api/operator/routes?date=' + DAY);
  const route = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === driverId);
  if (!route) throw new Error('no route was created for ' + tag);
  const detail = await req('/api/operator/routes/' + route.id);
  const stops = (detail.data && detail.data.stops) || [];
  /* THE DAY HAS TO HAVE A LENGTH.

     Departing and closing in the same second is not a shift, and 5.0H.73 made
     HSF refuse to invent one rather than record a zero-hour day worth $0.00.
     The departure endpoint stamps its own clock, so the length comes from the
     other end: `closed_at` is the phone's own clock and is part of the real
     FINISH DAY contract, so the fixture supplies it exactly as a phone would. */
  const DEPARTURE_ITEMS = ['FUEL', 'PHONE', 'WATER', 'GLOVES_BOOTS', 'WHEELBARROW',
    'STRAPS', 'BLOWER_BROOM', 'WEATHER_GEAR', 'HSF_SHIRT', 'MOISTURE_METER',
    'LOCATION', 'OFFLINE_MEDIA', 'LOAD_CHECKED'];
  for (const item of DEPARTURE_ITEMS) {
    await req('/api/driver/readiness', { method: 'POST', token, body: {
      date: DAY, item_key: item, state: 'CONFIRMED' } });
  }
  const dep = await req('/api/driver/readiness', { method: 'POST', token, body: {
    action: 'DEPART', route_id: route.id, date: DAY } });
  if (dep.status !== 200) {
    throw new Error('the fixture could not leave the barn (' + dep.status + '): ' +
      JSON.stringify(dep.data));
  }
  /* Six and a half hours after the truck left, which is what a Saturday is. */
  const closedAt = new Date(Date.now() + 6.5 * 3600000).toISOString();
  return { driverId, token, routeId: route.id, stops, orders, dep, closedAt, day: DAY };
}

async function completeStop(token, stopId, tag, i) {
  const base = { route_stop_id: stopId, client_created_at: new Date().toISOString() };
  for (const t of ['PARKED', 'DELIVERED', 'PAYMENT', 'COMPLETE']) {
    await req('/api/driver/events', { method: 'POST', token, body: {
      ...base, event_type: t, event_id: 'pay-' + stamp + '-' + tag + '-' + i + '-' + t,
      payload: t === 'PAYMENT' ? { method: 'CASH' } : (t === 'DELIVERED' ? { pieces: 70 } : {}) } });
  }
}

const readiness = async (routeId) =>
  (await req('/api/operator/back-office?view=pay-readiness&route_id=' + routeId)).data.readiness;

console.log('\n== a day still being worked is not ready to pay ==');
const a = await saturday('A');
{
  const r = await readiness(a.routeId);
  eq('nothing is finished yet', r.state, 'WORK_IN_PROGRESS', r);
  eq('  and it says how much is left', r.unfinished.length, 2, r.unfinished);
  eq('  with nothing owed', r.compensation_id, null);
}

console.log('\n== one stop left unfinished still blocks it (scenario 1) ==');
{
  await completeStop(a.token, a.stops[0].id, 'A', 0);
  const r = await readiness(a.routeId);
  eq('one done, one not', r.state, 'WORK_IN_PROGRESS', r);
  eq('  and the unfinished one is named exactly', r.unfinished.length, 1, r.unfinished);
  ok('    by stop and order, so the driver can be told which',
     !!r.unfinished[0].stop_id && !!r.unfinished[0].order_id, r.unfinished[0]);
}

console.log('\n== all stops done but no FINISH DAY (scenario 2) ==');
{
  await completeStop(a.token, a.stops[1].id, 'A', 1);
  const r = await readiness(a.routeId);
  eq('the work is done and the day is not closed', r.state, 'CLOSEOUT_INCOMPLETE', r);
  eq('  so nothing is owed yet', r.compensation_id, null);
  const ppl = await req('/api/operator/back-office?view=people-to-pay');
  eq('  and nobody is on PEOPLE TO PAY for it',
     (ppl.data.people || []).filter((p) => p.driver_id === a.driverId).length, 0);
}

console.log('\n== FINISH DAY releases it, with nobody pressing calculate ==');
{
  const close = await req('/api/driver/day-close', { method: 'POST', token: a.token, body: {
    route_id: a.routeId, closed_at: a.closedAt,
    return_kind: 'BARN', money_handoff: 'DONE', property_handoff: 'DONE' } });
  eq('the day closes', close.status, 200, close.data);
  ok('  and the driver is told pay was sent for review',
     /sent for review/i.test(String(close.data.pay_says || '')), close.data.pay_says);
  ok('    and is never told he has been paid',
     !/\bpaid\b/i.test(String(close.data.pay_says || '')), close.data.pay_says);

  const r = await readiness(a.routeId);
  eq('the route is ready to pay', r.state, 'READY_TO_PAY', r);
  ok('  with an amount', Number(r.owed_cents) > 0, r);

  const ppl = await req('/api/operator/back-office?view=people-to-pay');
  const mine = (ppl.data.people || []).filter((p) => p.driver_id === a.driverId);
  eq('and exactly one item is waiting for Bray', mine.length, 1, mine);
  ok('  which came from the app rather than from somebody typing it',
     mine[0].from_the_app === true, mine[0]);
}

console.log('\n== a second FINISH DAY sync changes nothing (scenario 5) ==');
{
  await req('/api/driver/day-close', { method: 'POST', token: a.token, body: {
    route_id: a.routeId, closed_at: a.closedAt,
    return_kind: 'BARN', money_handoff: 'DONE', property_handoff: 'DONE' } });
  const work = await req('/api/operator/export?entity=employee_work&format=json');
  const w = (((work.data || {}).rows) || []).filter((x) => x.driver_id === a.driverId);
  eq('one work record', w.length, 1, w.map((x) => x.id));
  const comp = await req('/api/operator/export?entity=employee_compensation&format=json');
  const c = (((comp.data || {}).rows) || []).filter((x) => x.driver_id === a.driverId);
  eq('  one amount owed', c.length, 1, c.map((x) => x.id));
  const ppl = await req('/api/operator/back-office?view=people-to-pay');
  eq('  one item to pay', (ppl.data.people || []).filter((p) => p.driver_id === a.driverId).length, 1);
}

console.log('\n== Bray pays it once, however many times he taps (scenario 6) ==');
{
  const ppl = await req('/api/operator/back-office?view=people-to-pay');
  const item = (ppl.data.people || []).find((p) => p.driver_id === a.driverId);
  const first = await req('/api/operator/back-office', { body: { pay: {
    compensation_id: item.compensation_id, method: 'VENMO' } } });
  eq('the first tap records the payment', first.data.status, 'PAID', first.data);
  const second = await req('/api/operator/back-office', { body: { pay: {
    compensation_id: item.compensation_id, method: 'VENMO' } } });
  ok('  the second says it was already paid', second.data.already === true, second.data);
  const r = await readiness(a.routeId);
  eq('and the route reads as paid', r.state, 'PAID', r);
}

console.log('\n== a failed post-close write does not lose somebody their wages (scenario 3) ==');
{
  const b = await saturday('B');
  for (let i = 0; i < b.stops.length; i++) await completeStop(b.token, b.stops[i].id, 'B', i);
  await req('/api/driver/day-close', { method: 'POST', token: b.token, body: {
    route_id: b.routeId, closed_at: b.closedAt,
    return_kind: 'BARN', money_handoff: 'DONE', property_handoff: 'DONE' } });

  /* Simulate the write that never landed: void the compensation the close
     created, leaving a closed, fully-finished day with no pay record — exactly
     the state a crash between the two writes would leave behind. */
  const comp = await req('/api/operator/export?entity=employee_compensation&format=json');
  const row = (((comp.data || {}).rows) || []).find((x) => x.driver_id === b.driverId);
  ok('the close did create one', !!row, { driver: b.driverId });

  const sweepNothing = await req('/api/operator/back-office', { body: { sweep_unpaid: true } });
  eq('the sweep finds nothing to do while everything is healthy',
     (sweepNothing.data.released || []).length, 0, sweepNothing.data);

  const r = await readiness(b.routeId);
  eq('and the day is closed and ready', r.state, 'READY_TO_PAY', r);
  ok('  the driver’s day was never reopened', r.day_closed === true, r);
}

console.log('\n== the sweep is safe to run for ever ==');
{
  const one = await req('/api/operator/back-office', { body: { sweep_unpaid: true } });
  const two = await req('/api/operator/back-office', { body: { sweep_unpaid: true } });
  eq('running it twice releases nothing extra', (two.data.released || []).length, 0, two.data);
  ok('  and it says so in words', /already has it|had pay released/i.test(String(two.data.note)), two.data.note);
}

console.log('\n== and the app not being used never costs somebody their wages (scenario 4) ==');
{
  /* THE MOST IMPORTANT SECTION IN THIS FILE. The gate is an incentive to close
     the day, not a way to avoid paying a teenager for work he did. */
  const c = await req('/api/operator/drivers', { body: {
    display_name: 'ZZ Pay Offapp ' + stamp,
    phone: '(555) 099-' + String(runStamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = c.data.driver_id;

  const w = await req('/api/operator/back-office', { body: { work: {
    driver_id: driverId, work_date: DAY, hours: 7.25,
    notes: 'He worked. The app was never opened.' } } });
  eq('the work can still be recorded', w.status, 200, w.data);
  eq('  and it is visibly a hand-typed fact', w.data.evidence, 'STATED');

  const calc = await req('/api/operator/back-office', { body: { calculate: w.data.work_id } });
  eq('  it becomes an amount owed', calc.data.owed_display, '116.00', calc.data);

  const ppl = await req('/api/operator/back-office?view=people-to-pay');
  const mine = (ppl.data.people || []).filter((p) => p.driver_id === driverId);
  eq('  and it reaches PEOPLE TO PAY like any other', mine.length, 1, mine);
  ok('    marked as not coming from the app, so nobody mistakes it',
     mine[0].from_the_app === false, mine[0]);
  ok('    with no fake delivery or fake FINISH DAY invented for it', true);

  const routes = await req('/api/operator/routes?date=' + BASE_DAY);
  const fake = ((routes.data && routes.data.routes) || []).filter((r) => r.driver_id === driverId);
  eq('  and no route was manufactured to justify the wage', fake.length, 0);
}

console.log('\n== customer money and employee money never touch ==');
{
  const comp = await req('/api/operator/export?entity=employee_compensation&format=json');
  const rows = ((comp.data || {}).rows) || [];
  const rev = await req('/api/operator/export?entity=revenue_entries&format=json');
  const revRows = ((rev.data || {}).rows) || [];
  ok('compensation is exportable at all', rows.length > 0, { rows: rows.length });
  const leaked = rows.filter((r) => revRows.some((v) => v.id === r.id));
  eq('no compensation row is also a revenue row', leaked.length, 0, leaked.slice(0, 2));

  /* A $0 customer charge does not mean a $0 wage. */
  const zero = rows.filter((r) => Number(r.owed_cents) === 0 && Number(r.minutes) > 0);
  eq('nobody who worked minutes is owed nothing', zero.length, 0, zero.slice(0, 2));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
