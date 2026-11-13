/* LYLE'S ROUTE EDITS, THROUGH THE REAL ENDPOINT (5.0H.81D)
 *
 * The same decisions as route-decisions.test.mjs, against a live server and a
 * real day: recorded before anything is written, answered with a consequence,
 * safe to resend, exactly undoable, and still true when the day changes under
 * them — a new order arrives, a driver withdraws, a delivery leaves the day.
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
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
async function req(path, { method = 'GET', body = null } = {}) {
  const res = await fetch(API + path, { method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OP },
    body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}
const post = (path, body) => req(path, { method: 'POST', body });

const health = await req('/api/health');
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY, OTHER_DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 8166, count: 2 });
const stamp = String(Date.now()).slice(-5);
let seq = 0;
/* THE RUN'S OWN NUMBERS. Orders are deduplicated by phone and address, so a
   phone that repeats across runs quietly returns an order from an earlier day. */
const phone = () => '(555) ' + stamp.slice(0, 3) + '-' + String(stamp.slice(3) + (++seq)).slice(-4);

async function driver(name) {
  const d = await post('/api/operator/drivers', { display_name: 'ZZ ' + name + ' ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true });
  const id = d.data && d.data.driver_id;
  await post('/api/operator/trucks', { driver_id: id, truck_type: 'PICKUP', truck_size: 'HALF_TON',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 2.65,
    evidence_note: 'Decisions fixture. Not a real measurement.' });
  await post('/api/operator/availability', { date: DAY, driver_id: id, response: 'YES',
    requested_start: '08:00', estimated_end: '17:00' });
  return id;
}
async function order(label, extra = {}) {
  const r = await post('/api/operator/orders', { source_type: 'MANUAL',
    source_key: 'dec-' + stamp + '-' + label, customer_name: 'ZZ Decide ' + label + ' ' + stamp,
    phone: phone(), address: stamp + (seq * 17 + 5) + ' ' + label + ' Road, Canton', service: 'STACKED',
    requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }], payment_preference: 'CASH', ...extra });
  return r.data && r.data.order_id;
}
const plan = async () => (await req('/api/operator/plan?date=' + DAY)).data;
const holder = (p, id) => (((p && p.plan && p.plan.assignments) || []).find((a) =>
  (a.stops || []).some((s) => s.order_id === id)) || {}).driver_id || null;
const orderOf = (p, driverId) => ((((p && p.plan && p.plan.assignments) || [])
  .find((a) => a.driver_id === driverId) || { stops: [] }).stops).map((s) => s.order_id);
const decisions = async () => ((await req('/api/operator/route-pins?date=' + DAY)).data || {}).pins || [];
const decide = (body) => post('/api/operator/route-pins', { date: DAY, ...body });

const ANN = await driver('Ann'), BEN = await driver('Ben');
const ids = [];
for (const l of ['A', 'B', 'C', 'D']) ids.push(await order(l));
ok('a two-driver, four-delivery day was set up', !!ANN && !!BEN && ids.every(Boolean), { ANN, BEN, ids });

let p0 = await plan();
const served0 = ((p0.plan && p0.plan.assignments) || []).reduce((n, a) => n + a.stops.length, 0);
eq('HSF plans all four', served0, 4);

console.log('\n== ASSIGN: move a delivery to the other driver ==');
let assignResponse;
let assignedTo = null; /* 5.0H.81D audit: kept so the later section checks Lyle's decision, not whoever holds it by then. */
{
  const id = ids[0];
  const from = holder(p0, id);
  const to = from === ANN ? BEN : ANN;
  assignedTo = to;
  const r = await decide({ order_id: id, action: 'ASSIGN', driver_id: to });
  assignResponse = r.data;
  eq('it is accepted', r.status, 200);
  ok('  with a consequence in words', r.data && typeof r.data.says === 'string' && r.data.says.length > 5, r.data);
  ok('  that names who moved', ((r.data && r.data.change && r.data.change.moved) || []).some((m) => m.order_id === id), r.data && r.data.change);
  ok('  and hands back the exact undo', r.data && r.data.undo && r.data.undo.action === 'RESTORE', r.data && r.data.undo);
  const p1 = await plan();
  eq('the plan Lyle sees now has it with that driver', holder(p1, id), to);
  const again = await decide({ order_id: id, action: 'ASSIGN', driver_id: to });
  eq('sending the same edit again (a lost reply, a second tap) changes nothing', again.data && again.data.already, true);
  eq('  and there is still exactly one decision for that delivery',
     (await decisions()).filter((d) => d.order_id === id).length, 1);

  const refused = await decide({ order_id: ids[1], action: 'ASSIGN', driver_id: 'drv_nobody_today' });
  eq('a driver who is not driving this day is refused', refused.status, 409);
  ok('  in words', /not driving this day/.test(((refused.data || {}).error || {}).message || ''), refused.data);
  eq('  and nothing was stored for that delivery', (await decisions()).filter((d) => d.order_id === ids[1]).length, 0);
}

console.log('\n== MOVE: put a stop first, and undo it exactly ==');
let moveResponse;
{
  const p = await plan();
  const busy = (p.plan.assignments || []).slice().sort((a, b) => b.stops.length - a.stops.length)[0];
  const route = busy.stops.map((s) => s.order_id);
  ok('one driver has at least two stops to rearrange', route.length >= 2, route);
  const last = route[route.length - 1];
  const r = await decide({ order_id: last, action: 'MOVE', after_order_id: null, driver_id: busy.driver_id });
  moveResponse = r.data;
  eq('the move is accepted', r.status, 200);
  const moved = await plan();
  eq('  and that stop is now first on the route', orderOf(moved, busy.driver_id)[0], last);
  ok('  with every stop still timed', moved.plan.assignments.every((a) => a.stops.every((s) => Number.isFinite(s.planned_arrival_min))));
  const again = await decide({ order_id: last, action: 'MOVE', after_order_id: null, driver_id: busy.driver_id });
  eq('sending the same move again moves nothing', again.data && again.data.already, true);

  const undo = await post('/api/operator/route-pins', { date: DAY, ...r.data.undo });
  eq('the undo is accepted', undo.status, 200);
  const back = await plan();
  eq('  and the route is exactly as it was before the move', orderOf(back, busy.driver_id), route);
}

console.log('\n== the day changes under Lyle\'s decisions ==');
{
  const moved = ids[0];
  const keptWith = holder(await plan(), moved);
  const late = await order('Late');
  const p = await plan();
  const served = p.plan.assignments.reduce((n, a) => n + a.stops.length, 0);
  eq('a new order is folded into the plan', served, 5);
  eq('  and Lyle\'s earlier decision still stands', holder(p, moved), keptWith);
  /* 5.0H.81D audit: keptWith is read from the same server, so it certified itself; the holder must be the driver Lyle chose, with his DRIVER row still stored. */
  ok('  it is still with the driver Lyle chose', !!assignedTo && holder(p, moved) === assignedTo, { holder: holder(p, moved), assignedTo });
  ok('  and the server still holds that DRIVER decision',
     (await decisions()).some((d) => d.order_id === moved && d.kind === 'DRIVER' && d.target_driver_id === assignedTo),
     await decisions());
  eq('  with nothing refused', p.plan.route_pins && p.plan.route_pins.refused, null);

  /* A delivery with a decision leaves the day. */
  const o = await req('/api/operator/orders/' + moved);
  const mv = await post('/api/operator/orders/' + moved + '/move',
    { date: OTHER_DAY, expected_revision: o.data && o.data.order && o.data.order.revision });
  ok('the moved delivery can leave the day', mv.status === 200, mv.data);
  const p2 = await plan();
  eq('  and the plan simply no longer has it', holder(p2, moved), null);
  eq('  without refusing anything else', p2.plan.route_pins && p2.plan.route_pins.refused, null);

  /* The driver a decision names withdraws. */
  const target = holder(p2, late) || BEN;
  const pinTo = target === ANN ? BEN : ANN;
  const pin = await decide({ order_id: late, action: 'ASSIGN', driver_id: pinTo });
  eq('the late order is given to the other driver', pin.status, 200);
  await post('/api/operator/availability', { date: DAY, driver_id: pinTo, response: 'NO' });
  const p3 = await plan();
  ok('when that driver says no, the plan says the decision cannot be kept',
     p3.plan && p3.plan.route_pins && p3.plan.route_pins.refused &&
     /not driving this day/.test(p3.plan.route_pins.refused.says || ''), p3.plan && p3.plan.route_pins);
  eq('  and every delivery is still planned on the driver who is left',
     p3.plan.assignments.reduce((n, a) => n + a.stops.length, 0), 4);
}

console.log('\n== what the screen will render (real payloads, customer names redacted) ==');
const redact = (x) => JSON.parse(JSON.stringify(x || null).replace(/ZZ Decide [A-Za-z]+ \d+/g, 'CUSTOMER')
  .replace(/ZZ (Ann|Ben) \d+/g, 'DRIVER'));
console.log('ASSIGN →', JSON.stringify(redact({ says: assignResponse && assignResponse.says,
  change: assignResponse && assignResponse.change, undo: assignResponse && assignResponse.undo })));
console.log('MOVE   →', JSON.stringify(redact({ says: moveResponse && moveResponse.says,
  change: moveResponse && moveResponse.change })));

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
