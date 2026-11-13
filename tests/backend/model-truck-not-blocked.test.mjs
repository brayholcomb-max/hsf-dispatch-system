/* A TRUCK THE PLANNER CAN PLAN IS NOT A BLOCKER (5.0H.81E, Stage C1)
 *
 * TRUCK_CAPACITY_UNKNOWN used to count a truck as usable only when a person had
 * typed OBSERVED or ESTIMATED. A truck whose measured bed gives the capacity
 * model a number (MODEL_ESTIMATE) was planned by the solver and blocked by the
 * day at the same time, and the blocker's advice was to type an estimate, which
 * the owner has retired. Now the blocker asks the planner's own capacity reader,
 * and its fix is the truck bed.
 *
 * FAKE DATA ONLY, against a real server and database.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/model-truck-not-blocked.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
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
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 8106, count: 1 });
const stamp = String(Date.now()).slice(-6);

async function driverWith(label, truckBody) {
  const d = await req('/api/operator/drivers', { body: {
    display_name: 'ZZ Bed ' + label + ' ' + stamp, phone: '(555) 086-' + String(Number(stamp) + label.length).slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  const id = d.data && d.data.driver_id;
  const t = await req('/api/operator/trucks', { body: { driver_id: id, truck_type: 'PICKUP',
    truck_size: 'HALF_TON', stacking_method: 'STACKED', ...truckBody } });
  await req('/api/operator/availability', { body: { date: DAY, driver_id: id, response: 'YES' } });
  return { id, truck: t };
}

const measured = await driverWith('Measured', { bed_length_in: 78.9, bed_width_in: 62.5, side_height_in: 20.8 });
const bare = await driverWith('Bare', { make: 'Ford' });
ok('both drivers and trucks exist', !!measured.id && !!bare.id && measured.truck.status === 200 && bare.truck.status === 200,
  { m: measured.truck.status, b: bare.truck.status });
eq('the measured bed became a model estimate', measured.truck.data && measured.truck.data.profile && measured.truck.data.profile.capacity_evidence, 'MODEL_ESTIMATE');

const o = await req('/api/operator/orders', { body: {
  source_type: 'MANUAL', submission_id: 'bed-' + stamp, customer_name: 'ZZ Bed Cust ' + stamp,
  phone: '(555) 087-' + stamp.slice(-4), address: '1 Bed Way, Cumming', service: 'STACKED',
  requested_date: DAY, items: [{ package: 'JUNIOR', quantity: 1 }] } });
ok('an order is on the day', !!(o.data && o.data.order_id), o.status);

const plan = await req('/api/operator/plan?date=' + DAY);
const blockers = (plan.data && plan.data.eligibility && plan.data.eligibility.day_blockers) || [];
const onMeasured = blockers.filter((b) => b.driver_id === measured.id);
const onBare = blockers.filter((b) => b.driver_id === bare.id);

eq('the truck HSF can plan from its bed raises no blocker', onMeasured.map((b) => b.kind), []);
const planned = ((plan.data && plan.data.plan && plan.data.plan.assignments) || []).some((a) => a.driver_id === measured.id && a.stops.length);
ok('  and the planner does plan it', planned, plan.data && plan.data.reason);
eq('the truck with nothing measured still does', onBare.map((b) => b.kind), ['TRUCK_CAPACITY_UNKNOWN']);
ok('  and its fix is the truck bed', onBare.length === 1 && /bed/i.test(onBare[0].action || ''), onBare[0]);
ok('  never an estimate to type', onBare.length === 1 && !/ESTIMATED|estimate/i.test((onBare[0].action || '') + ' ' + (onBare[0].who || '')), onBare[0]);

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
