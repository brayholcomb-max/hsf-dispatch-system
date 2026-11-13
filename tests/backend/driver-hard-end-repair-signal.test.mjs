/* S12 — A SENT ROUTE THAT NO LONGER FITS ITS OWN DRIVER'S HOURS IS A REPAIR SIGNAL.
 *
 * `repairSignals` (committed-plan.mjs) already catches a driver who withdrew, a customer's
 * promise changing, and a cancellation still on a route — but it never caught the one this
 * Saturday actually produced: a confirmed driver's YES stayed YES, and his HARD end tightened
 * after the day was sent. His sent route's last stop still ran an hour and a half past it, the
 * Operator screen's `env.repair.needed` stayed false, and UPDATE PLAN never appeared — a route
 * that no longer fit its own driver's day looked exactly like one that did.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/driver-hard-end-repair-signal.test.mjs
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from './_approve-helper.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const call = async (path, { method, body, headers = {} } = {}) => {
  const res = await fetch(API + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const health = await call('/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY, DAY2] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 6210, count: 2 });
const stamp = String(Date.now()).slice(-6);

const mkDriver = async (name) => {
  const d = await call('/api/operator/drivers', { body: { display_name: name,
    phone: '(555) 021-' + String(Math.floor(Math.random() * 9000) + 1000), training_status: 'READY', driver_tier: 1 } });
  await giveTruck(call, d.data.driver_id, { capacity_juniors: 8 });
  return d.data.driver_id;
};

console.log('\n== a day sent with plenty of margin, then a driver\'s hours tighten under his last stop ==');
let driverId = null, orderId1 = null, orderId2 = null;
{
  driverId = await mkDriver('ZZ Hardend ' + stamp);
  await call('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES',
    requested_start: '08:00', estimated_end: '18:00' } });
  const mk = async (n, window) => (await call('/api/operator/orders', { body: {
    source_type: 'MANUAL', submission_id: 'hend-' + stamp + n, customer_name: 'ZZ Hardend Cust ' + n + ' ' + stamp,
    phone: '(555) 022-' + String(Math.floor(Math.random() * 9000) + 1000), address: (60 + n) + ' Hardend Rd ' + stamp + ', Cumming',
    service: 'STACKED', requested_date: DAY, time_window: window, items: [{ package: 'JUNIOR', quantity: 1 }] } })).data.order_id;
  orderId1 = await mk(1, '8:00am-6:00pm');
  orderId2 = await mk(2, '8:00am-6:00pm');

  const approved = await approveDay(call, DAY);
  ok('the day sends', approved.ok, approved);

  const before = await call('/api/operator/plan?date=' + DAY);
  eq('freshly sent: no repair needed', before.data.repair && before.data.repair.needed, false);

  /* The owner tightens this driver to a HARD end early enough that the sent route's own last
     stop — unchanged since it was sent — now runs past it. */
  const endRes = await call('/api/operator/availability', { body: { date: DAY, driver_id: driverId,
    response: 'YES', requested_start: '08:00', must_be_done_by: '08:30' } });
  ok('the hard end is recorded', endRes.status === 200 && endRes.data.must_be_done_by === '08:30', endRes.data);

  const after = await call('/api/operator/plan?date=' + DAY);
  ok('now a repair is needed', after.data.repair && after.data.repair.needed === true, after.data.repair);
  const reasons = (after.data.repair && after.data.repair.reasons) || [];
  const mine = reasons.find((r) => r.kind === 'DRIVER_HARD_END_EXCEEDED' && r.driver_id === driverId);
  ok('  naming this driver and the hard end that was broken', !!mine && /08:30/.test(mine.what), mine);
  ok('  and the driver is still recorded YES — this is not a withdrawal', !reasons.some((r) => r.kind === 'DRIVER_WITHDREW' && r.driver_id === driverId), reasons);
}

console.log('\n== UPDATE PLAN (?replan=1) actually offers a working fix, not a no-op ==');
{
  /* ROLLING's own job is inserting a NEW order, anchored to where trucks are — it has nothing to
     insert here (no order changed), so left to itself it hands back the day exactly as sent,
     which is no longer sendable now that a hard end was broken. This proves the escalation to the
     barn-start repair actually fires and produces a plan a person could send. Two drivers, so
     there is somewhere for the moved work to go — mirroring the real Saturday this pass fixed. */
  const primary = await mkDriver('ZZ Hardend Primary ' + stamp);
  const helper = await mkDriver('ZZ Hardend Helper ' + stamp);
  await call('/api/operator/availability', { body: { date: DAY2, driver_id: primary, response: 'YES',
    requested_start: '08:00', estimated_end: '18:00' } });
  await call('/api/operator/availability', { body: { date: DAY2, driver_id: helper, response: 'YES',
    requested_start: '08:00', estimated_end: '18:00' } });
  const mk = async (n) => (await call('/api/operator/orders', { body: {
    source_type: 'MANUAL', submission_id: 'hend2-' + stamp + n, customer_name: 'ZZ Hardend2 Cust ' + n + ' ' + stamp,
    phone: '(555) 023-' + String(Math.floor(Math.random() * 9000) + 1000), address: (80 + n) + ' Hardend2 Rd ' + stamp + ', Cumming',
    service: 'STACKED', requested_date: DAY2, time_window: '8:00am-6:00pm', items: [{ package: 'JUNIOR', quantity: 1 }] } })).data.order_id;
  const oA = await mk(1), oB = await mk(2);
  /* Pinned onto the primary driver so the sent day is deterministic: both orders start with him,
     and the helper starts with nothing to hand him. */
  await call('/api/operator/route-pins', { body: { date: DAY2, order_id: oA, action: 'ASSIGN', driver_id: primary } });
  await call('/api/operator/route-pins', { body: { date: DAY2, order_id: oB, action: 'ASSIGN', driver_id: primary } });

  const approved = await approveDay(call, DAY2);
  ok('the two-driver day sends', approved.ok, approved);

  await call('/api/operator/availability', { body: { date: DAY2, driver_id: primary, response: 'YES',
    requested_start: '08:00', must_be_done_by: '08:20' } });

  const before = await call('/api/operator/plan?date=' + DAY2);
  ok('flagged as needing a repair', before.data.repair && before.data.repair.needed, before.data.repair);

  const pressed = await call('/api/operator/plan?date=' + DAY2 + '&replan=1');
  eq('UPDATE PLAN offers the barn-start repair, not the rolling no-op', pressed.data.repair_kind, 'BARN_START');
  ok('  and it is actually sendable', pressed.data.repair_summary && pressed.data.repair_summary.sendable === true, pressed.data.repair_summary);
  ok('  with no orders left unplaced', !(pressed.data.repair_summary || {}).unplaced || pressed.data.repair_summary.unplaced.length === 0, pressed.data.repair_summary);
  const stopsOf = (id) => (pressed.data.plan.assignments.find((a) => a.driver_id === id) || { stops: [] }).stops.map((s) => s.order_id);
  const helperNow = new Set(stopsOf(helper));
  ok('  something actually moved onto the second driver', helperNow.has(oA) || helperNow.has(oB), pressed.data.plan.assignments);
}

console.log('\n== a finish a person typed is a bound (owner rule 2026-09-27) ==');
{
  /* ST1: an end the driver or Bray entered is an exact bound, hard, no grace — ticked or not. */
  await call('/api/operator/availability', { body: { date: DAY, driver_id: driverId,
    response: 'YES', requested_start: '08:00', estimated_end: '09:00', must_be_done_by: '' } });
  const p = await call('/api/operator/plan?date=' + DAY);
  const reasons = (p.data.repair && p.data.repair.reasons) || [];
  ok('a typed 09:00 the sent route runs past IS a DRIVER_HARD_END_EXCEEDED',
     reasons.some((r) => r.kind === 'DRIVER_HARD_END_EXCEEDED' && r.driver_id === driverId), reasons);
}

console.log('\n== an estimate HSF recorded (not a bound anybody gave) does not flag anything ==');
{
  /* The Saturday "he can work the whole day" answer records the plan's own finish so the question is
     answered: HSF's estimate, never his limit. must_be_done_by: '' clears the hard flag. */
  await call('/api/operator/availability', { body: { date: DAY, driver_id: driverId,
    response: 'YES', estimated_end: '09:00', must_be_done_by: '' } });
  const p = await call('/api/operator/plan?date=' + DAY);
  const reasons = (p.data.repair && p.data.repair.reasons) || [];
  ok('no DRIVER_HARD_END_EXCEEDED for a soft estimate, even one the route also runs past',
     !reasons.some((r) => r.kind === 'DRIVER_HARD_END_EXCEEDED' && r.driver_id === driverId), reasons);
}

console.log('\n== restoring a hard end that the sent route already fits clears the signal ==');
{
  await call('/api/operator/availability', { body: { date: DAY, driver_id: driverId,
    response: 'YES', requested_start: '08:00', must_be_done_by: '18:00' } });
  const p = await call('/api/operator/plan?date=' + DAY);
  const reasons = (p.data.repair && p.data.repair.reasons) || [];
  ok('the signal clears once the hard end covers the sent route again',
     !reasons.some((r) => r.kind === 'DRIVER_HARD_END_EXCEEDED' && r.driver_id === driverId), reasons);
}

console.log('\n== a cancelled stop is not counted as this driver\'s last stop ==');
{
  /* Cancel the later of the two stops, then tighten the hard end to just past the earlier one:
     the cancelled stop must not be read as still needing to be reached. */
  await call('/api/operator/orders/' + orderId2, { method: 'PATCH', body: { order_status: 'CANCELED' } });
  await call('/api/operator/availability', { body: { date: DAY, driver_id: driverId,
    response: 'YES', requested_start: '08:00', must_be_done_by: '18:00' } });
  const p = await call('/api/operator/plan?date=' + DAY);
  const reasons = (p.data.repair && p.data.repair.reasons) || [];
  ok('no false alarm from a stop nobody is driving to anymore',
     !reasons.some((r) => r.kind === 'DRIVER_HARD_END_EXCEEDED' && r.driver_id === driverId), reasons);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
