/* THE SATURDAY HSF WAS NOT USED FOR (5.0H.72, Phase 14).
 *
 * The owner's instruction that shaped this pass: do not design HSF around
 * perfect compliance. Deliveries happen off-app. Shifts never get started.
 * Cash changes hands in a driveway. Expenses are remembered on Sunday. A
 * customer is promised a make-good over the phone.
 *
 * So this reconstructs one of those Saturdays from nothing but what somebody
 * was told afterwards, and then holds the result to a harder standard than a
 * normal day: every fact must be recorded, AND the record must not have grown
 * a single thing nobody observed. No GPS. No service times. No arrival
 * windows. No learning. No route.
 *
 * The facts, learned later:
 *   · three deliveries happened;
 *   · the driver worked 7.25 hours;
 *   · customer A paid cash, customer B paid Venmo, customer C is unknown;
 *   · the driver was paid afterwards;
 *   · there was an $86.42 fuel expense;
 *   · one customer needs a make-up delivery;
 *   · the cash reached Bray later.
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
const eq = (label, a, b, x) => ok(label + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });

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

const runStamp = 7214 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
/* A DAY THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). The `3800 + 16 * block` Saturday kept two runs
   of this suite apart and nothing else: on the gate's shared database it could be a Saturday
   another suite had already filled. It is now asked of the server first (tests/fixture-day.mjs). */
const [DAY] = await emptyDays((path) => req(path).then((r) => r.data), { seed: 10515 });
const stamp = String(runStamp).slice(-6);

console.log('\n== the Saturday nobody opened the app on: ' + DAY + ' ==');

/* The people and the customers exist in HSF; the DAY does not. */
const drv = await req('/api/operator/drivers', { body: {
  display_name: 'ZZ Offapp Driver ' + stamp,
  phone: '(555) 072-' + String(runStamp).slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
ok('a driver exists in HSF', drv.status === 200 && !!drv.data.driver_id, drv.data);
const DRIVER = drv.data.driver_id;

const orders = [];
for (let i = 0; i < 3; i++) {
  const o = await req('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'offapp-' + stamp + '-' + i,
    customer_name: 'ZZ Offapp Customer ' + i + ' ' + stamp,
    phone: '(555) 073-' + String(runStamp + i * 11).slice(-4),
    address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
    requested_date: DAY, expected_home: 'YES',
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  if (o.status !== 200) throw new Error('fixture order refused (' + o.status + '): ' + JSON.stringify(o.data));
  orders.push(o.data.order_id);
}
eq('three customers were booked', orders.length, 3);

/* Nothing else happened in HSF. No availability, no plan, no route, no
   download, no delivery, no close. */
const before = await req('/api/operator/routes?date=' + DAY);
eq('and no route was ever made', ((before.data && before.data.routes) || []).length, 0);

console.log('\n== reconstructing it, from what people said afterwards ==');

/* ---- 1. three deliveries happened ----
   Note the third: the customer paid by a method nobody can remember, for an
   amount nobody wrote down. UNKNOWN is the honest answer and the existing
   manual-day path already refuses to turn it into UNPAID or into zero. */
const manual = await req('/api/operator/manual-day', { body: {
  date: DAY,
  reason: 'Nobody opened the app. Reconstructed from what the driver said afterwards.',
  deliveries: [
    { order_id: orders[0], delivered: true, driver_id: DRIVER,
      amount: '295.00', payment_state: 'PAID', payment_method: 'CASH' },
    { order_id: orders[1], delivered: true, driver_id: DRIVER,
      amount: '295.00', payment_state: 'PAID', payment_method: 'VENMO' },
    { order_id: orders[2], delivered: true, driver_id: DRIVER,
      payment_state: 'UNKNOWN' }
  ] } });
eq('the day was accepted', manual.status, 200, manual.data);
eq('  three deliveries recorded', (manual.data.recorded || []).length, 3,
   manual.data);
ok('  and it refused to run without a reason',
   (await req('/api/operator/manual-day', { body: { date: DAY, deliveries: [
     { order_id: orders[0], delivered: true } ] } })).status === 400);

/* ---- 2. the driver worked 7.25 hours ---- */
const work = await req('/api/operator/back-office', { body: { work: {
  driver_id: DRIVER, work_date: DAY, hours: 7.25,
  notes: 'Told to Bray on Sunday. No times, only the total.' } } });
eq('the work record was accepted', work.status, 200, work.data);
eq('  and it is 7.25 hours', work.data.hours_display, '7.25');
eq('  recorded as a stated fact, not a watched one', work.data.evidence, 'STATED');
eq('  and it did not claim to come from the app', work.data.source, 'MANUAL_CONFIRMED');
ok('  and nothing was flagged as a duplicate, because the app recorded nothing',
   work.data.possible_duplicate === false, work.data);

/* ---- 3. what he is owed, calculated ---- */
const calc = await req('/api/operator/back-office', { body: { calculate: work.data.work_id } });
eq('HSF calculated the pay itself', calc.status, 200, calc.data);
eq('  7.25 hours at $16.00', calc.data.owed_display, '116.00', calc.data);
ok('  and it says out loud that owed is not paid',
   /Nobody is paid until a payment is recorded/i.test(String(calc.data.note || '')),
   calc.data.note);

/* ---- 4. the driver was actually paid ---- */
const paid = await req('/api/operator/back-office', { body: { pay: {
  compensation_id: calc.data.compensation_id, method: 'VENMO' } } });
eq('the payment was recorded', paid.status, 200, paid.data);
eq('  for the amount owed', paid.data.paid_display, '116.00');
eq('  and the record now says PAID', paid.data.status, 'PAID');

/* ---- 5. the fuel ---- */
const exp = await req('/api/operator/expenses', { body: {
  amount: '86.42', description: 'Fuel, Saturday run' } });
eq('the expense saved on two fields', exp.status, 200, exp.data);
eq('  $86.42', exp.data.amount_display, '86.42');
const det = await req('/api/operator/expenses', { body: {
  id: exp.data.id, details: { category: 'FUEL_VEHICLE', business_date: DAY,
    vendor: 'ZZ Fuel Stop', payment_method: 'CASH' } } });
eq('  and the detail was added afterwards, not demanded up front', det.status, 200, det.data);

/* ---- 6. the cash, and where it went ---- */
const cash = await req('/api/operator/back-office', { body: { custody: {
  amount: '295.00', held_by_kind: 'DRIVER', driver_id: DRIVER, order_id: orders[0],
  notes: 'He had it in his pocket on the day.' } } });
eq('the cash was recorded as being with the driver', cash.status, 200, cash.data);
const moved = await req('/api/operator/back-office', { body: { custody: {
  settle: cash.data.custody_id, to: 'OWNER', notes: 'Handed to Bray on Sunday.' } } });
eq('  and the handoff was recorded as a move, not an edit', moved.status, 200, moved.data);
eq('    to the owner', moved.data.to, 'OWNER');

/* ---- 7. the make-up delivery ---- */
const rec = await req('/api/operator/back-office', { body: { recovery: {
  original_order_id: orders[2], original_date: DAY,
  reason: 'Short load on the day; agreed a make-up by phone.',
  custom_description: '220 large sticks', custom_quantity: 220, custom_unit: 'LARGE_STICK',
  pricing_treatment: 'COMPLIMENTARY' } } });
eq('the make-up delivery was recorded', rec.status, 200, rec.data);
eq('  as complimentary, so $0 is charged', rec.data.charge_display, '0.00');
/* 5.0H.74: HSF sizes it itself, from the piece count and the active Junior
   standard, so a make-good recorded off-app is plannable the moment it is
   recorded. */
ok('  and HSF can already size it for a Saturday',
   rec.data.plannable === true &&
   rec.data.load_basis === 'PIECES_OVER_ACTIVE_JUNIOR_STANDARD', rec.data);

console.log('\n== what the reconstruction is now worth ==');
{
  const bo = await req('/api/operator/back-office');
  eq('the back office reads', bo.status, 200);
  const t = bo.data.totals;
  ok('  revenue, expenses and pay are three separate totals',
     t.revenue && t.expenses && t.compensation, Object.keys(t));
  eq('  and no profit figure is offered', t.profit_cents, null);
  ok('    because HSF says it does not know every cost',
     /does not know every cost/i.test(String(t.profit_basis)), t.profit_basis);
}

console.log('\n== and nothing was invented to make it look complete ==');
{
  /* THE HALF THAT MATTERS. A manual record that quietly grew a GPS trace, a
     service time or a route would be worse than no record: it would be a lie
     the learning layer eventually believes. */
  const stops = await req('/api/operator/export?entity=route_stops&format=json');
  const mine = (((stops.data || {}).rows) || []).filter(
    (r) => orders.includes(r.order_id));
  ok('no route stop was manufactured for the day', mine.length === 0, { rows: mine.length });

  const routes = await req('/api/operator/routes?date=' + DAY);
  eq('no route was manufactured either', ((routes.data && routes.data.routes) || []).length, 0);

  const obs = await req('/api/operator/export?entity=learning_observations&format=json');
  const learned = (((obs.data || {}).rows) || []).filter((r) => r.driver_id === DRIVER);
  eq('the day taught the learning layer nothing', learned.length, 0,
     learned.slice(0, 2));
}

console.log('\n== and the money it produced is honest ==');
{
  const bo = await req('/api/operator/back-office');
  /* Customer C paid by no method anybody knows. That has to stay unresolved:
     a delivery is not a payment, and "we do not know" is the correct answer.

     5.0H.82: the delivery happened, so it is charged exactly once, and the
     payment stays unknown. This assertion used to demand NO revenue line at all,
     which left a real delivery out of the books; the owner's rule now is one
     charge, nothing received, PAYMENT_UNKNOWN, never RECEIVED.

     Asked about THIS customer rather than about a global count, which was the
     earlier version and depended on whatever other suites had left behind. */
  const rev = await req('/api/operator/export?entity=revenue_entries&format=json');
  const forC = (((rev.data || {}).rows) || []).filter((r) => r.order_id === orders[2] && r.status !== 'VOID');
  eq('the customer nobody could account for is charged once, with nothing received and payment unknown',
     JSON.stringify(forC.map((r) => [r.status, Number(r.received_cents), r.source_key === 'HSF-ORDER-' + orders[2]])),
     JSON.stringify([['PAYMENT_UNKNOWN', 0, true]]), forC.map((r) => [r.status, r.amount_cents, r.received_cents]));

  const past = await req('/api/operator/export?entity=past_deliveries&format=json');
  const rowC = (((past.data || {}).rows) || []).find((r) => r.order_id === orders[2]);
  ok('  but the delivery itself is recorded', !!rowC, { order: orders[2] });
  eq('    with the money state left as UNKNOWN, not UNPAID and not zero',
     rowC && rowC.payment_state, 'UNKNOWN', rowC);

  const ppl = await req('/api/operator/back-office?view=people-to-pay');
  const still = (ppl.data.people || []).filter((p) => p.driver_id === DRIVER);
  eq('the driver is not owed anything any more, because he was paid', still.length, 0,
     still);

  eq('and the cash is no longer with a driver',
     (bo.data.cash_with_driver || []).filter((c) => /Offapp/.test(String(c.driver_name))).length,
     0, bo.data.cash_with_driver);
}

console.log('\n== paying the same day twice is refused ==');
{
  const again = await req('/api/operator/back-office', { body: { pay: {
    compensation_id: calc.data.compensation_id, method: 'CASH' } } });
  eq('a second payment on the same record is not a second payment', again.status, 200);
  ok('  it says it was already paid', again.data.already === true, again.data);

  const recalc = await req('/api/operator/back-office', { body: { calculate: work.data.work_id } });
  ok('  and recalculating the same work does not create a second amount owed',
     recalc.data.already === true, recalc.data);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
