/* THE OPTIMIZER SUGGESTS; THE OPERATOR DECIDES (5.0H.79F)
 *
 * Lyle's instruction for a real Saturday: the make-good owed to a customer HSF
 * let down goes FIRST, so that customer is looked after as early as possible.
 * The optimizer cannot know that — on minutes alone the make-good lands last.
 *
 * HSF already had EARLIER and LATER, and they could not do this: they swap two
 * rows on a DRAFT route, and approving the day rewrites every route_stop from a
 * fresh solve, so a Friday reorder would be undone by the approval that sends
 * it. This suite proves the replacement is a real decision rather than a
 * rearranged screen:
 *
 *   - the pin is honoured by the planner, and survives being asked again;
 *   - every OTHER stop is still optimised around it;
 *   - the price is stated in driver minutes, not hidden;
 *   - a pin changes the plan's identity, so it cannot slip past an approval;
 *   - a pin that would break a customer's promised time is refused, with the
 *     reason, and nothing is stored;
 *   - two deliveries cannot both be first for one driver;
 *   - RESET returns the suggestion without Lyle remembering it;
 *   - the route the driver actually receives has the pinned stop first.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, routeForDriver, giveTruck } from './_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });

async function req(path, { method = 'GET', body = null, token = OP } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}
const call = (p, o = {}) => req(p, { method: o.method || (o.body ? 'POST' : 'GET'), body: o.body || null });
const pin = (body) => req('/api/operator/route-pins', { method: 'POST', body });

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY, PROMISE_DAY] = await emptyDays((p) => req(p).then((r) => r.data),
  { seed: 7979, count: 2 });
const stamp = String(Date.now()).slice(-6);

async function driverWithTruck(tag, day) {
  const d = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Pin ' + tag + ' ' + stamp, phone: '(555) 081-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  const id = d.data && d.data.driver_id;
  await giveTruck(call, id, { capacity_juniors: 8 });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: day, driver_id: id, response: 'YES', requested_start: '08:00', estimated_end: '17:00' } });
  return id;
}

async function order(tag, day, extra = {}) {
  const o = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', source_key: 'pin-' + tag + '-' + stamp,
    customer_name: 'ZZ Pin ' + tag + ' ' + stamp, phone: '(555) 082-' + stamp.slice(-4),
    address: tag + ' Pin Lane, Cumming', service: 'STACKED',
    requested_date: day, planned_date: day,
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }], ...extra } });
  return o.data && o.data.order_id;
}

const firstStopOf = (plan, driverId) => {
  const a = ((plan && plan.assignments) || []).find((x) => x.driver_id === driverId);
  return a && a.stops && a.stops[0] ? a.stops[0].order_id : null;
};

/* ------------------------------------------------------------------ a day */
const DRIVER = await driverWithTruck('A', DAY);
const IDS = [];
for (const t of ['Alpha', 'Bravo', 'Chester', 'Delta']) IDS.push(await order(t, DAY));
ok('a four-stop day was set up', !!DRIVER && IDS.every(Boolean), { driver: DRIVER, ids: IDS });

console.log('\n== HSF suggests an order ==');
const before = await req('/api/operator/plan?date=' + DAY);
const suggestedOrder = (((before.data && before.data.plan && before.data.plan.assignments) || [])
  .find((a) => a.driver_id === DRIVER) || { stops: [] }).stops.map((s) => s.order_id);
ok('the plan serves all four', suggestedOrder.length === 4, suggestedOrder.length);
eq('nothing is pinned yet', ((before.data.plan.route_pins || {}).applied || []).length, 0);

/* Pin whichever stop the optimizer put LAST, so the pin genuinely changes
   something — the real case, where the make-good landed last. */
const LAST = suggestedOrder[suggestedOrder.length - 1];

console.log('\n== Lyle puts the last stop first ==');
{
  const r = await pin({ date: DAY, order_id: LAST, action: 'FIRST', reason: 'CUSTOMER_PRIORITY' });
  eq('the pin is accepted', r.status, 200);
  ok('  and says what it costs', r.data && r.data.cost && typeof r.data.cost.says === 'string',
     r.data && r.data.cost);
}

const after = await req('/api/operator/plan?date=' + DAY);
{
  const plan = after.data && after.data.plan;
  eq('the pinned stop is now first', firstStopOf(plan, DRIVER), LAST);
  const rp = plan.route_pins || {};
  ok('  the plan says it applied the pin', (rp.applied || []).includes(LAST), rp.applied);
  /* THE SUGGESTION IS STILL THERE, UNCHANGED, so the screen can show both. */
  const sug = (rp.suggested || []).find((a) => a.driver_id === DRIVER);
  eq('  and still shows what HSF suggested', sug && sug.order_ids[sug.order_ids.length - 1], LAST);
  ok('  with the price in driver minutes, not a score',
     rp.cost && (rp.cost.extra_paid_minutes === null || Number.isFinite(rp.cost.extra_paid_minutes)),
     rp.cost);
  /* EVERY OTHER STOP IS STILL SERVED — the rest is optimised around the pin,
     not dropped to make room for it. */
  const mine = (plan.assignments || []).find((a) => a.driver_id === DRIVER);
  eq('  and every other customer is still on the route', mine && mine.stops.length, 4);

  /* THE PIN IS PART OF THE PLAN'S IDENTITY. Otherwise a pin set after
     approval would leave the day reading as approved while the route Lyle now
     wants is not the one the driver holds. */
  ok('the plan id changed when the pin was set',
     before.data.plan_id !== after.data.plan_id, { before: before.data.plan_id, after: after.data.plan_id });
}

console.log('\n== it survives being asked again ==');
{
  const again = await req('/api/operator/plan?date=' + DAY);
  eq('a fresh plan still has it first', firstStopOf(again.data && again.data.plan, DRIVER), LAST);
  const repeat = await pin({ date: DAY, order_id: LAST, action: 'FIRST' });
  ok('pinning it again is the same decision, not a second one',
     repeat.status === 200 && repeat.data && repeat.data.already === true, repeat.data);
}

console.log('\n== two deliveries cannot both be first ==');
{
  const other = IDS.find((id) => id !== LAST);
  const r = await pin({ date: DAY, order_id: other, action: 'FIRST' });
  eq('a second first for the same driver is refused', r.status, 409);
  const still = await req('/api/operator/plan?date=' + DAY);
  eq('  and the original pin is untouched', firstStopOf(still.data && still.data.plan, DRIVER), LAST);
}

console.log('\n== a delivery that is not on the day cannot go first on it ==');
{
  const r = await pin({ date: DAY, order_id: 'ord_does_not_exist', action: 'FIRST' });
  eq('refused', r.status, 400);
}

console.log('\n== the driver receives the final order ==');
{
  const a = await approveDay(call, DAY);
  ok('the day approves with the pin in force', a.ok, { status: a.status, data: a.data });
  const route = await routeForDriver(call, DAY, DRIVER);
  ok('the driver has a route', !!route);
  if (route) {
    const detail = await req('/api/operator/routes/' + route.id);
    const stops = ((detail.data && detail.data.stops) || [])
      .slice().sort((x, y) => x.stop_sequence - y.stop_sequence);
    /* ONE ORDER, THE FINAL ONE. The driver never sees "HSF suggested #4 but
       Lyle pinned #1" — only the route that is actually happening. */
    eq('stop 1 on the approved route is the pinned delivery', stops[0] && stops[0].order_id, LAST);
  }
}

console.log('\n== RESET returns HSF’s suggestion ==');
{
  const r = await pin({ date: DAY, action: 'RESET' });
  eq('reset is accepted', r.status, 200);
  ok('  and removed the pin', r.data && r.data.removed >= 1, r.data);
  const back = await req('/api/operator/plan?date=' + DAY);
  eq('nothing is pinned any more', ((back.data.plan.route_pins || {}).applied || []).length, 0);
  const pins = await req('/api/operator/route-pins?date=' + DAY);
  eq('  and no live pin is left behind', ((pins.data && pins.data.pins) || []).length, 0);
}

/* ------------------------------------------------ a pin that breaks a promise */
console.log('\n== a pin may cost minutes; it may not break a promise ==');
{
  const drv = await driverWithTruck('B', PROMISE_DAY);
  /* A customer promised 8 to 10. First on the day they finish around half past
     nine; second, behind another Junior, they finish after ten.

     (The first version asked for 8:00-8:40 and HSF refused to take the order —
     a 40-minute window cannot hold a 55-minute Junior. HSF was right, the
     fixture was wrong, and with that order missing the refusal logic below was
     never actually exercised.) */
  const promised = await order('Early', PROMISE_DAY, { time_commitment: '8-10' });
  const later = await order('Later', PROMISE_DAY);
  ok('a day with an early promise was set up', !!drv && !!promised && !!later);

  const plan = await req('/api/operator/plan?date=' + PROMISE_DAY);
  eq('HSF puts the promised customer first on its own',
     firstStopOf(plan.data && plan.data.plan, drv), promised);

  const r = await pin({ date: PROMISE_DAY, order_id: later, action: 'FIRST' });
  eq('putting another stop first is refused', r.status, 409);
  /* EITHER HARD LIMIT IS A CORRECT REFUSAL. The solver may keep everybody and
     miss the promise, or keep the promise and leave the other customer with
     nobody. Both cross a line a pin is not allowed to cross; the sentence names
     whichever one it was. */
  ok('  and the refusal says why in words',
     r.data && r.data.error && /promise|off the route/i.test(r.data.error.message || ''), r.data);
  const pins = await req('/api/operator/route-pins?date=' + PROMISE_DAY);
  eq('  and nothing was stored', ((pins.data && pins.data.pins) || []).length, 0);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
