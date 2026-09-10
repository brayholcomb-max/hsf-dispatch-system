/* Pass 5.0H.15 Gate 3 — a driver corrects an order LINE BY LINE.

   The old change flow replaced the whole order: one package in, one out. For a
   mixed order that says nothing about which line changed and prices from a
   package that never existed.

     node tests/backend/item-correction.test.mjs */

import { emptyDays } from '../fixture-day.mjs';
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
/* A DAY THIS RUN OWNS AGAINST EVERY OTHER SUITE (5.0H.76).

   `(stamp % N)` stops a suite colliding with its own earlier runs and does
   nothing about the other 178. Three suites failed gates that way in 5.0H.75,
   every one of them passing alone, which is how a collision announces itself.
   `emptyDays` asks the server which days are actually free. */
const date = (await emptyDays((path) => call(path).then((r) => r.data), { seed: 7611, count: 1 }))[0];

const made = await call('/api/operator/drivers', { body: {
  display_name: 'ZZ Correct Driver ' + stamp, phone: '(555) 717-' + String(stamp).slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const driverId = made.data.driver_id, driverToken = made.data.device_token;
ok('a driver with a phone exists', !!driverToken);

await call('/api/operator/trucks', { body: { driver_id: driverId,
  capacity_evidence: 'OBSERVED', capacity_juniors: 8,
  evidence_note: 'Correction fixture' } });
await call('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });

const order = await call('/api/operator/orders', { body: {
  source_type: 'MANUAL', source_key: 'corr-' + stamp,
  customer_name: 'ZZ Correction ' + stamp, phone: '(555) 718-' + String(stamp).slice(-4),
  address: '4 Correction Rd', service: 'STACKED', requested_date: date,
  source_timestamp: new Date().toISOString(),
  items: [{ package: 'SOPHOMORE', quantity: 1 }, { package: 'JUNIOR', quantity: 1 }] } });
const orderId = order.data.order_id;
ok('a Sophomore + Junior order exists', !!orderId);

const std = (await call('/api/operator/standards')).data.standards.inputs;
const soph = Math.round(Number(std.SOPHOMORE.price) * 100);
const jun = Math.round(Number(std.JUNIOR.price) * 100);
ok('live standards are readable', soph > 0 && jun > 0, { soph, jun });

/* Put it on a DRAFT route belonging to this driver. */
await call('/api/operator/assign', { body: { order_id: orderId, driver_id: driverId, date } });
const board = await call('/api/operator/assignment-board?date=' + date);
const card = (board.data.orders || []).find((o) => o.order_id === orderId);
ok('the order is on the driver\'s draft', card && card.assigned_driver_id === driverId, card);
const routes = await call('/api/operator/routes?date=' + date);
const route = (routes.data.routes || []).find((r) => r.driver_id === driverId);
const detail = await call('/api/operator/routes/' + route.id);
const stop = (detail.data.stops || []).find((s) => s.order_id === orderId);
ok('and has a stop', !!stop);

console.log('\n== the correction names the LINE that changed ==');
{
  const noReason = await call('/api/driver/order-correction', { token: driverToken, body: {
    route_stop_id: stop.id, items: [{ package: 'JUNIOR', quantity: 2 }] } });
  ok('a correction with no reason is refused', noReason.status >= 400, noReason.status);

  /* The customer took a second Junior instead of the Sophomore. */
  const corrected = await call('/api/driver/order-correction', { token: driverToken, body: {
    route_stop_id: stop.id,
    items: [{ package: 'JUNIOR', quantity: 2 }],
    reason: 'Customer swapped the Sophomore for a second Junior at the door',
    write_key: 'corr-' + stamp } });
  eq('the correction is accepted', corrected.status, 200);
  eq('  and the lines are what the driver said', corrected.data.items.length, 1);
  eq('  with the quantity they said', corrected.data.items[0].quantity, 2);
  eq('  priced by the SERVER from live standards', corrected.data.amount_due_cents, jun * 2);
  ok('  which is not the old total', corrected.data.amount_due_cents !== soph + jun,
    { old: soph + jun, now: corrected.data.amount_due_cents });
  ok('  and the summary reads as two Juniors',
    /2/.test(corrected.data.items_summary) && /JUNIOR/i.test(corrected.data.items_summary),
    corrected.data.items_summary);
}

console.log('\n== an offline replay changes nothing twice ==');
{
  const replay = await call('/api/driver/order-correction', { token: driverToken, body: {
    route_stop_id: stop.id, items: [{ package: 'JUNIOR', quantity: 2 }],
    reason: 'Customer swapped the Sophomore for a second Junior at the door',
    write_key: 'corr-' + stamp } });
  eq('the replay is accepted', replay.status, 200);
  eq('  and reports it was already applied', replay.data.already_applied, true);
  const d = await call('/api/operator/orders/' + orderId);
  eq('  the order still has exactly one line', (d.data.items || []).length, 1);
  eq('  with quantity 2, not 4', d.data.items[0].quantity, 2);
}

console.log('\n== a stale correction is refused and changes nothing ==');
{
  const stale = await call('/api/driver/order-correction', { token: driverToken, body: {
    route_stop_id: stop.id, items: [{ package: 'FRESHMAN', quantity: 1 }],
    reason: 'stale attempt', expected_revision: 0, write_key: 'stale-' + stamp } });
  ok('refused', stale.status >= 400, stale.status);
  ok('  telling the driver the Operator changed it',
    /Operator changed this order/.test(String((stale.data.error || stale.data).message)),
    (stale.data.error || stale.data).message);
  const d = await call('/api/operator/orders/' + orderId);
  eq('  and the lines are untouched', d.data.items[0].package, 'JUNIOR');
  eq('  still quantity 2', d.data.items[0].quantity, 2);
}

console.log('\n== another driver cannot correct this stop ==');
{
  const other = await call('/api/operator/drivers', { body: {
    display_name: 'ZZ Other Correct ' + stamp, phone: '(555) 719-' + String(stamp).slice(-4),
    training_status: 'READY', issue_device: true } });
  const hijack = await call('/api/driver/order-correction', { token: other.data.device_token, body: {
    route_stop_id: stop.id, items: [{ package: 'FRESHMAN', quantity: 1 }],
    reason: 'not my stop', write_key: 'hijack-' + stamp } });
  ok('refused', hijack.status >= 400, hijack.status);
  const d = await call('/api/operator/orders/' + orderId);
  eq('  and nothing changed', d.data.items[0].quantity, 2);
}

console.log('\n== a correction on an APPROVED route tells the Operator ==');
{
  const offered = await call('/api/operator/plan?date=' + date);
  if (offered.data.plan) {
    await call('/api/operator/plan', { method: 'POST', body: {
      date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
      server_plan_token: offered.data.server_plan_token,
      input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
      idempotency_key: 'corr-approve-' + stamp,
      assignments: offered.data.plan.assignments.map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  }
  const rts = await call('/api/operator/routes?date=' + date);
  const r2 = (rts.data.routes || []).find((r) => r.driver_id === driverId);
  ok('the day is approved', r2 && r2.status === 'APPROVED', r2 && r2.status);

  const d2 = await call('/api/operator/routes/' + r2.id);
  const stop2 = (d2.data.stops || []).find((s) => s.order_id === orderId);
  const after = await call('/api/driver/order-correction', { token: driverToken, body: {
    route_stop_id: stop2.id, items: [{ package: 'JUNIOR', quantity: 1 }],
    reason: 'Customer only wanted one after all', write_key: 'corr-appr-' + stamp } });
  eq('the correction is accepted', after.status, 200);
  eq('  and the Operator is told the approved route moved', after.data.operator_notified, true);
  eq('  repriced to one Junior', after.data.amount_due_cents, jun);

  const problems = await call('/api/operator/problems');
  const raised = (problems.data.problems || []).some(
    (p) => p.type === 'ORDER_CHANGED_AFTER_APPROVAL' && p.order_id === orderId);
  ok('  and it is on the Operator\'s problems list', raised,
    (problems.data.problems || []).map((p) => p.type).slice(0, 6));
}

console.log('\n' + passes + ' passed / ' + failures + ' failed');
process.exit(failures ? 1 : 0);
