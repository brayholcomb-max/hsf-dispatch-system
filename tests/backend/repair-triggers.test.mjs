/* OS1 FIELD LANE — ROUTE REPAIR TRIGGERS AND THE OWNER'S WORD FOR THE ACTION (2026-09-27).
 *
 * WHAT THIS HOLDS:
 *
 *   the Operator's repair action says REVIEW REPAIR (owner wording), and nothing says UPDATE PLAN
 *   a new order on a day that was already sent gets its repair worked out at once (ORDER_ADDED),
 *     and it is NEVER applied by itself: the driver's route is untouched and Lyle gets one card
 *   classifyRepair: ORDER_ADDED downgrades a would-be auto reorder to NEEDS_APPROVAL; the
 *     owner's existing auto boundary is unchanged for every other trigger
 *   a new order on a day nothing was sent for starts no repair at all
 *   a driver's own truck save on a sent day is a TRUCK_CHANGED check too (OS1 review S7)
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/repair-triggers.test.mjs
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { classifyRepair } from '../../functions/_lib/route-repair-auto.mjs';
import { giveTruck } from './_approve-helper.mjs';
import { emptyDays } from '../fixture-day.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

console.log('\n== the owner\'s word for the action ==');
{
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  ok('the repair action is labelled REVIEW REPAIR',
     (op.match(/'REVIEW REPAIR'|>REVIEW REPAIR</g) || []).length >= 3);
  ok('  and no screen still says UPDATE PLAN', !/UPDATE PLAN/.test(op));
  ok('  the behaviour is the same action (plan-repair), renamed only',
     /act: 'plan-repair', key: 'repair', label: 'REVIEW REPAIR'/.test(op));
}

console.log('\n== classifyRepair: a new order never applies by itself ==');
{
  const before = [{ driver_id: 'd1', stops: [{ order_id: 'a' }, { order_id: 'b' }] }];
  const reordered = [{ driver_id: 'd1', stops: [{ order_id: 'b' }, { order_id: 'a' }] }];
  eq('control: a same-driver reorder after a deviation still applies by itself',
     classifyRepair({ before, after: reordered, trigger: 'DRIVER_DEVIATION' }).verdict, 'AUTO_APPLY');
  const added = classifyRepair({ before, after: reordered, trigger: 'ORDER_ADDED' });
  eq('the same reorder, set off by a new order, waits for a person', added.verdict, 'NEEDS_APPROVAL');
  ok('  and says why in words', /new order/i.test((added.reasons[0] || {}).what || ''), added.reasons);
  eq('nothing changed is still nothing changed',
     classifyRepair({ before, after: before, trigger: 'ORDER_ADDED' }).verdict, 'NO_CHANGE');
  const placed = classifyRepair({ before,
    after: [{ driver_id: 'd1', stops: [{ order_id: 'a' }, { order_id: 'b' }, { order_id: 'c' }] }],
    trigger: 'ORDER_ADDED' });
  eq('placing the new order is a new commitment', placed.verdict, 'NEEDS_APPROVAL');
  ok('  named as one', placed.reasons.some((r) => r.kind === 'NEW_COMMITMENT'), placed.reasons);
}

const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log(`\nPASSED ${passes}   FAILED ${failures}   NOT RUN 1`);
  process.exit(failures ? 1 : 0);
}

const stamp = Date.now();
const tail = String(stamp).slice(-4);
const [SENT_DAY, OPEN_DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9331, count: 2 });
let phoneSeq = 0;
const phone = () => '(555) 03' + String((++phoneSeq) % 10) + '-' + tail;

async function makeOrder(date, label) {
  const res = await call('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'trig-' + stamp + '-' + label,
    customer_name: 'ZZ Trig' + label + ' Hollowmere ' + stamp, phone: phone(),
    address: label + ' Trigger Ln ' + stamp, service: 'STACKED', requested_date: date,
    time_window: '8:00am-6:00pm',
    source_timestamp: new Date().toISOString(), items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  return { status: res.status, id: res.data && res.data.order_id };
}
const attemptsFor = async (date) => {
  const r = await call('/api/operator/export?entity=repair_attempts');
  return ((r.data && r.data.rows) || []).filter((x) => x.delivery_date === date);
};
/* The repair runs after the response (waitUntil). This polls for its OWN row to reach a verdict;
   it is not a wider timeout on anything the product does. */
async function settledAttempt(date, trigger) {
  for (let i = 0; i < 60; i++) {
    const mine = (await attemptsFor(date)).filter((x) => x.trigger_kind === trigger);
    const done = mine.find((x) => x.verdict !== 'RUNNING');
    if (done) return done;
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

console.log('\n== a new order on a day that was already sent ==');
{
  const made = await call('/api/operator/drivers', { body: {
    display_name: 'ZZ Trigger Driver ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  ok('fixture driver', made.status === 200, made.data);
  const driverId = made.data.driver_id, token = made.data.device_token;
  await giveTruck(call, driverId, { capacity_juniors: 8 });
  const av = await call('/api/operator/availability', { body: { date: SENT_DAY, driver_id: driverId,
    response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
  ok('the driver is available', av.status === 200, av.data);
  const o1 = await makeOrder(SENT_DAY, 'A'), o2 = await makeOrder(SENT_DAY, 'B');
  ok('two orders on the day', o1.status === 200 && o2.status === 200, [o1, o2]);

  const offered = await call('/api/operator/plan?date=' + SENT_DAY);
  const sent = offered.data && offered.data.plan ? await call('/api/operator/plan', { body: {
    date: SENT_DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
    plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'trig-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } }) : null;
  ok('the day is sent', sent && sent.status === 200, sent && sent.data);
  const before = ((await call('/api/driver/route/current?date=' + SENT_DAY, { token })).data || {}).route || {};
  ok('the driver has the route', !!before.route_id, before);

  const late = await makeOrder(SENT_DAY, 'C');
  ok('a third order arrives after the day was sent', late.status === 200 && !!late.id, late);
  const attempt = await settledAttempt(SENT_DAY, 'ORDER_ADDED');
  ok('HSF works the repair out at once (ORDER_ADDED)', !!attempt, await attemptsFor(SENT_DAY));
  ok('  and it is never applied by itself',
     attempt && attempt.verdict !== 'AUTO_APPLIED', attempt && attempt.verdict);
  ok('  it waits for a person (or there was nothing to change)',
     attempt && ['NEEDS_APPROVAL', 'NO_CHANGE'].includes(attempt.verdict), attempt);
  eq('  naming the new order as what set it off', attempt && attempt.trigger_ref, late.id);

  const after = ((await call('/api/driver/route/current?date=' + SENT_DAY, { token })).data || {}).route || {};
  eq('the driver\'s route is untouched until a person approves', after.version, before.version);

  if (attempt && attempt.verdict === 'NEEDS_APPROVAL') {
    const today = await call('/api/operator/today?date=' + SENT_DAY);
    const cards = (today.data.needs_you || []).filter((n) =>
      n.obligation_type === 'ROUTE_REPAIR_NEEDS_APPROVAL' && n.entity_id === SENT_DAY);
    eq('Lyle gets exactly one card for it', cards.length, 1);
    ok('  saying what happened in his words',
       cards[0] && /a new order arrived after the day was sent/.test(cards[0].detail), cards[0] && cards[0].detail);
  }

  const plan = await call('/api/operator/plan?date=' + SENT_DAY);
  ok('the day screen still names the order as not on a route until then',
     ((plan.data && plan.data.not_on_a_route) || []).some((o) => o.order_id === late.id),
     plan.data && plan.data.not_on_a_route);

  /* OS1 review S7 + B2: the driver's own truck save on a sent day is a TRUCK_CHANGED check, the
     same as the Operator's; and with a review held open nothing on this day applies by itself. */
  const saved = await call('/api/driver/truck', { token, body: {
    truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 7,
    evidence_note: 'Test fixture: the driver corrects his own truck.' } });
  ok('S7: the driver saves his own truck', saved.status === 200, saved.data);
  const truckRun = await settledAttempt(SENT_DAY, 'TRUCK_CHANGED');
  ok('S7: his save starts a TRUCK_CHANGED repair check for the sent day', !!truckRun, await attemptsFor(SENT_DAY));
  eq('S7:   naming him as what set it off', truckRun && truckRun.trigger_ref, driverId);
  ok('S7:   and it never applies by itself',
     truckRun && ['NEEDS_APPROVAL', 'NO_CHANGE'].includes(truckRun.verdict), truckRun);
  eq('  the driver\'s route is still the one that was sent', (((await call('/api/driver/route/current?date=' + SENT_DAY, { token })).data || {}).route || {}).version, before.version);
}

console.log('\n== a new order on a day nothing was sent for starts nothing ==');
{
  const o = await makeOrder(OPEN_DAY, 'D');
  ok('the order is saved', o.status === 200, o);
  await new Promise((r) => setTimeout(r, 1500));
  eq('no repair attempt exists for an unsent day', (await attemptsFor(OPEN_DAY)).length, 0);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
