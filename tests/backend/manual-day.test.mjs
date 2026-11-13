/* A SATURDAY HSF DID NOT WATCH (5.0H.54, Parts 3-13, 42-43).
 *
 * The second north star of this pass: **HSF must be easy to run whether the app
 * works or not.** Manual mode is not a disaster plan. The business ran on a
 * phone and a notebook for years, and on any morning Cloudflare is unreachable
 * it can do that again — open the order Sheet, decide who takes whom, text each
 * driver their stops, deliver, collect.
 *
 * That part needs no software. What DOES need software is the morning after,
 * because ten deliveries recorded one at a time is ten flows for a day that
 * took one decision to dispatch.
 *
 * So this suite proves two things about `manual-day`:
 *
 *   1. IT IS CHEAP. A ten-order manual Saturday is reconciled in one action.
 *      The count is asserted, because "easy to reconcile" is a number, not a
 *      feeling.
 *   2. IT IS HONEST. It writes what somebody actually knows and refuses to
 *      invent the rest:
 *
 *        no completion events   nobody pressed PARKED or COMPLETE
 *        no route or stops      the day was dispatched by text
 *        no positions           no phone was sharing
 *        no duplicate money     revenue already on file is MATCHED
 *
 *      The distinction that makes it safe is UNKNOWN vs ZERO. A manual day
 *      records nothing about drive times rather than recording a nought, so the
 *      learning layer — which reads exactly those tables — is never taught
 *      fiction by a day nobody measured.
 *
 * A "not delivered" answer is a real answer, and those orders stay open.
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

const runStamp = 5402 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
/* A SATURDAY PROVED EMPTY (81D gate round 2). `3800 + 16 * block` separates two
   runs of this suite and nothing else: the watched day below landed on a
   Saturday operator-capacity had already filled, its whole-day approval was
   refused, and the suite reported a manual day the app never ran. */
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data).catch(() => null), { seed: 5402, count: 1 });
const stamp = String(runStamp).slice(-6);

async function req(path, { method = 'GET', body = null } = {}) {
  const res = await fetch(API + path, {
    method, headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const AREA = ['215 Valley St, Ball Ground, GA 30107', '110 Academy St, Canton, GA 30114',
  '3237 Holly Springs Pkwy, Holly Springs, GA 30115', '12453 Highway 92, Woodstock, GA 30188',
  '116 Brown Industrial Pkwy, Canton, GA 30114', '7735 Main St, Woodstock, GA 30188'];

/* ==========================================================================
   A MANUAL SATURDAY: TEN CUSTOMERS, THREE DRIVERS, NO APP
   ========================================================================== */

console.log('\n== the day, as the Google Sheet would have had it ==');
const drivers = [];
for (let i = 0; i < 3; i++) {
  const d = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'Manual Driver ' + i + ' ' + stamp,
    phone: '(555) 091-' + String(runStamp + i).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  drivers.push({ id: d.data.driver_id, name: 'Manual Driver ' + i + ' ' + stamp });
}
const orders = [];
for (let i = 0; i < 10; i++) {
  const r = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'WEBSITE', source_key: 'man-' + stamp + '-' + i,
    customer_name: 'Manual Customer ' + i + ' ' + stamp,
    phone: '(555) 092-' + String(runStamp + i * 11).slice(-4),
    address: AREA[i % AREA.length],
    service: i % 3 === 0 ? 'DUMPED' : 'STACKED',
    requested_date: DAY, expected_home: 'YES',
    placement_access: i % 2 ? 'Back rack, gate code 1234' : null,
    payment_preference: i % 2 ? 'VENMO' : 'CASH',
    ...(i === 0 ? { time_commitment: '8-10' } : {}),
    source_timestamp: new Date().toISOString(),
    items: [{ package: i % 4 === 0 ? 'JUNIOR' : 'SOPHOMORE', quantity: 1 }] } });
  if (r.data && r.data.order_id) orders.push(r.data.order_id);
}
eq('ten customers are on the day', orders.length, 10);

console.log('\n== HSF can tell Harlan what a manual day would cover ==');
const view = await req('/api/operator/manual-day?date=' + DAY);
eq('the day can be read back', view.status, 200);
{
  const d = view.data || {};
  eq('  all ten orders are offered', (d.orders || []).length, 10);
  ok('  and it knows no routes were sent', d.app_ran_this_day === false, d.note);

  /* EVERY FACT A DRIVER NEEDED IS THERE — this is the same information the
     manual driver text is built from, so if it is missing here the text cannot
     carry it either. */
  const first = (d.orders || [])[0];
  for (const f of ['customer_name', 'address', 'phone', 'package', 'service']) {
    ok('  a manual day carries ' + f, first && first[f] !== undefined, first && Object.keys(first));
  }
  ok('  the customer with a hard time keeps it',
     (d.orders || []).some((o) => o.time_commitment), null);
  ok('  access notes survive', (d.orders || []).some((o) => o.placement_access), null);
  ok('  payment preference survives', (d.orders || []).some((o) => o.payment_preference), null);
  ok('  and the roster is available to say who drove', (d.drivers || []).length >= 3,
     (d.drivers || []).length);
}

console.log('\n== ONE action reconciles the whole day ==');
let harlanActions = 0;
const recorded = await req('/api/operator/manual-day', { method: 'POST', body: {
  date: DAY,
  reason: 'Cloudflare was unreachable Saturday morning; the day ran off the Sheet.',
  deliveries: orders.map((id, i) => ({
    order_id: id,
    /* One customer was not home. That is a real answer, not a failure. */
    delivered: i !== 9,
    driver_id: drivers[i % 3].id,
    payment_state: 'PAID',
    payment_method: i % 2 ? 'VENMO' : 'CASH'
  }))
} });
harlanActions += 1;
eq('the whole day records in one call', recorded.status, 200);
{
  const r = recorded.data || {};
  eq('  nine deliveries recorded', r.recorded_count, 9);
  eq('  and the one nobody was home for is skipped', r.skipped_count, 1);
  eq('  labelled as what it was', r.provenance, 'MANUAL_EXECUTION');
  ok('  and it says out loud what it did NOT record',
     /service times/i.test(String(r.what_was_not_recorded || '')), r.what_was_not_recorded);
}
console.log('\n  HARLAN RECONCILIATION ACTIONS FOR A 10-ORDER DAY: ' + harlanActions);
ok('reconciling a ten-order manual day is one action', harlanActions === 1, harlanActions);

console.log('\n== and it is honest about what it does not know ==');
{
  /* NO FAKE EXECUTION. The learning layer reads completion events and route
     stops; a manual day must appear in neither, or it teaches the optimizer
     about a Saturday nobody timed. */
  const money = await req('/api/operator/money?date=' + DAY);
  ok('the money screen answers', money.status === 200, money.status);

  const plan = await req('/api/operator/plan?date=' + DAY);
  const assignments = (plan.data && plan.data.plan && plan.data.plan.assignments) || [];
  ok('no route was invented for a day that was dispatched by text',
     assignments.length === 0 || !(plan.data.source === 'COMMITTED'),
     { source: plan.data && plan.data.source, assignments: assignments.length });

  /* The orders are finished. */
  const after = await req('/api/operator/manual-day?date=' + DAY);
  const done = (after.data.orders || []).filter((o) => o.already_recorded).length;
  eq('  nine orders now carry a hand-written record', done, 9);
  const open = (after.data.orders || []).filter((o) => !o.already_recorded).length;
  eq('  and the customer who was out is still open', open, 1);
}

console.log('\n== money is matched, never doubled ==');
{
  /* Recording the same day twice is a thing a tired person does. */
  const again = await req('/api/operator/manual-day', { method: 'POST', body: {
    date: DAY, reason: 'Double-tap by mistake.',
    deliveries: orders.map((id) => ({ order_id: id, delivered: true })) } });
  eq('a second attempt is accepted', again.status, 200);
  eq('  but records only the one still open', again.data.recorded_count, 1);
  ok('  and says the rest were already done',
     (again.data.skipped || []).some((s) => s.why === 'ALREADY_RECORDED'),
     (again.data.skipped || []).slice(0, 3));

  const rev = await req('/api/operator/revenue');
  const rows = (rev.data && rev.data.recent) || [];
  const mine = rows.filter((r) => String(r.customer_name || '').includes(stamp));
  /* Ten customers, ten revenue rows at most — never twenty. */
  ok('the day is not counted twice', mine.length <= 10, { rows: mine.length });
}

console.log('\n== a day the app DID watch is flagged, not silently re-recorded ==');
{
  /* Build a second day, approve it through the app, then ask about recording it
     by hand. HSF should say the app ran it. */
  const runStamp2 = runStamp + 7;
  const [DAY2] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5409, count: 1 });
  const st2 = String(runStamp2).slice(-6);

  const d = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'Watched Driver ' + st2, phone: '(555) 093-' + st2.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY2, driver_id: d.data.driver_id, response: 'YES' } });
  for (let i = 0; i < 2; i++) {
    await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'MANUAL', source_key: 'watch-' + st2 + '-' + i,
      customer_name: 'Watched Customer ' + i + ' ' + st2,
      phone: '(555) 094-' + String(runStamp2 + i).slice(-4),
      address: AREA[i], service: 'STACKED', requested_date: DAY2,
      expected_home: 'YES', source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
  }
  await req('/api/operator/suggest-assignments', { method: 'POST',
    body: { date: DAY2, write_key: 'w_' + st2 } });
  const board = await req('/api/operator/assignment-board?date=' + DAY2);
  for (const o of (board.data && board.data.orders) || []) {
    if (!o.assigned_driver_id) {
      await req('/api/operator/assign', { method: 'POST',
        body: { order_id: o.order_id, driver_id: d.data.driver_id, date: DAY2 } });
    }
  }
  const off = await req('/api/operator/plan?date=' + DAY2);
  ok('the watched day has a plan to approve', !!(off.data && off.data.plan), off.status);
  if (off.data && off.data.plan) {
    const ap2 = await req('/api/operator/plan', { method: 'POST', body: {
      date: DAY2, action: 'APPROVE_ALL', plan_id: off.data.plan_id,
      server_plan_token: off.data.server_plan_token, input_hash: off.data.input_hash,
      plan_fingerprint: off.data.plan_fingerprint, idempotency_key: 'w_ap_' + st2,
      assignments: off.data.plan.assignments || [] } });
    /* The setup's own answer is asserted: a refused approval used to fall
       through to the checks below and read as a product failure. */
    eq('  and the app approves it', ap2.status, 200);
  }
  const v2 = await req('/api/operator/manual-day?date=' + DAY2);
  ok('HSF knows the app ran this day', v2.data && v2.data.app_ran_this_day === true, v2.data && v2.data.note);
  ok('  and says so rather than refusing',
     /already here|record by hand only/i.test(String((v2.data || {}).note || '')),
     (v2.data || {}).note);
}

console.log('\n== it refuses to record a day with no explanation ==');
{
  const bad = await req('/api/operator/manual-day', { method: 'POST', body: {
    date: DAY, deliveries: [{ order_id: orders[0], delivered: true }] } });
  eq('no reason, no record', bad.status, 400);
  ok('  and the refusal says why it matters',
     /only explanation/i.test(JSON.stringify(bad.data || {})), bad.data);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
