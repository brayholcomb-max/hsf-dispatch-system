/* THE FREE DELIVERY, END TO END (5.0H.79)
 *
 * Saturday carries a complimentary 220-piece make-good. Before this pass the
 * Driver reached it and was shown "Amount due $0.00", then "How did they pay?",
 * then five collection methods, with the step gate refusing to let him continue
 * until he chose one. The only plausible choice is UNPAID, so a delivery HSF
 * chose to give away would have been recorded as a customer who did not pay.
 *
 * This proves the whole chain instead of the unit rule: an order priced at zero
 * is frozen as NO_PAYMENT_DUE at approve time, that decision reaches the phone
 * with the route, and a paid stop on the same day is untouched.
 *
 * IT ALSO PROVES THE FIX IS NOT ABOUT MAKE-GOODS. A $0 order that is not a
 * recovery must behave identically, or the next free delivery of some other
 * kind asks a customer to pay nothing.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from './_approve-helper.mjs';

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

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 7931, count: 1 });
const stamp = String(Date.now()).slice(-6);

let DRIVER = null, TOKEN = null;
{
  const d = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Free ' + stamp, phone: '(555) 071-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  DRIVER = d.data && d.data.driver_id;
  TOKEN = d.data && d.data.device_token;
  await giveTruck(call, DRIVER, { capacity_juniors: 8 });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: DRIVER, response: 'YES',
    requested_start: '08:00', estimated_end: '17:00' } });
}

/* Three stops on one day, so the free ones and the paid one are proved against
   the same approval rather than three separate worlds. */
let PAID = null, FREE_PLAIN = null, FREE_RECOVERY = null, UNCOUNTED = null;
{
  const paid = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', source_key: 'npd-paid-' + stamp,
    customer_name: 'ZZ Paid ' + stamp, phone: '(555) 072-' + stamp.slice(-4),
    address: '1 Paid Way, Cumming', service: 'STACKED',
    requested_date: DAY, planned_date: DAY,
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  PAID = paid.data && paid.data.order_id;

  /* A FREE DELIVERY THAT IS NOT A MAKE-GOOD. If the rule were keyed on the
     recovery id, this one would still ask the customer to pay nothing. */
  const free = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', source_key: 'npd-free-' + stamp,
    customer_name: 'ZZ Free Plain ' + stamp, phone: '(555) 073-' + stamp.slice(-4),
    address: '2 Free Way, Cumming', service: 'STACKED',
    requested_date: DAY, planned_date: DAY,
    source_timestamp: new Date().toISOString(),
    amount_override_cents: 0, amount_override_reason: 'Fixture: free, not a make-good',
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  FREE_PLAIN = free.data && free.data.order_id;

  /* AN UNCOUNTED CUSTOM ORDER, built exactly as money-zero-due.test.mjs builds
     one: package CUSTOM and no count. It prices to $0.00 until the pieces are
     counted — and it is a PAYING customer. The first version of the free rule
     would have removed its payment step. */
  const uncounted = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', source_key: 'npd-uncounted-' + stamp,
    customer_name: 'ZZ Uncounted ' + stamp, phone: '(555) 074-' + stamp.slice(-4),
    address: '3 Uncounted Way, Cumming', service: 'STACKED', package: 'CUSTOM',
    requested_date: DAY, planned_date: DAY,
    source_timestamp: new Date().toISOString() } });
  UNCOUNTED = uncounted.data && uncounted.data.order_id;

  ok('the fixture day has a paid stop, a free one and an uncounted custom one',
     !!PAID && !!FREE_PLAIN && !!UNCOUNTED, { paid: PAID, free: FREE_PLAIN, uncounted: UNCOUNTED });

  /* SINCE THE SATURDAY HOTFIX (5.0H.85.1): an uncounted custom order cannot be
     sent at all — it is refused by name, which is stronger than the rule this
     suite was written for (never let it reach a phone reading $0). The
     Operator counts it, and then it goes out as a PAYING stop. */
  const refused = await approveDay(call, DAY);
  const problems = JSON.stringify((refused.data && refused.data.error) || refused.data || {});
  ok('the day is refused while the custom order is uncounted', !refused.ok &&
     /ORDER_NOT_PRICED/.test(problems) && problems.includes(UNCOUNTED), problems.slice(0, 300));
  /* What the refusal tells the Operator to do: count it and set the price. */
  const counted = await req('/api/operator/orders/' + UNCOUNTED, { method: 'PATCH', body: {
    custom_pieces: 120, amount_override_cents: 18000, amount_override_reason: 'Counted at 120 pieces' } });
  ok('the Operator counts and prices it', counted.status === 200, counted.data);
  const a = await approveDay(call, DAY);
  ok('the day approves', a.ok, { status: a.status, reason: a.reason, data: a.data });
}

console.log('\n== the obligation is frozen with the route ==');
let route = null;
{
  const r = await req('/api/driver/route/current', { token: TOKEN });
  eq('the driver has a route', r.status, 200);
  route = r.data && r.data.route;
  const stops = (r.data && r.data.stops) || [];
  ok('with both stops on it', stops.length >= 2, stops.length);

  const paid = stops.find((s) => (s.snapshot || {}).order_id === PAID);
  const free = stops.find((s) => (s.snapshot || {}).order_id === FREE_PLAIN);
  ok('the paid stop reached the phone', !!paid);
  ok('the free stop reached the phone', !!free);

  if (paid) {
    eq('a $295 Junior is collected', paid.payment_obligation, 'PAYMENT_DUE');
    ok('  and shows a real amount', /^\d+\.\d\d$/.test(paid.amount_due_display || ''),
       paid.amount_due_display);
    eq('  and is an ordinary delivery', paid.work_kind, 'DELIVERY');
  }

  const unc = stops.find((s) => (s.snapshot || {}).order_id === UNCOUNTED);
  ok('the counted custom stop reached the phone', !!unc);
  if (unc) {
    /* THE CASE THAT NEARLY SHIPPED. A custom order is a paying customer; once
       counted it carries a real amount and is collected. */
    eq('a CUSTOM order is collected', unc.payment_obligation, 'PAYMENT_DUE');
    ok('  at a real, non-zero amount', /^\d+\.\d\d$/.test(unc.amount_due_display || '') &&
       unc.amount_due_display !== '0.00', unc.amount_due_display);
  }

  if (free) {
    /* THE ASSERTION THE PASS EXISTS FOR. */
    eq('a $0 delivery owes nothing', free.payment_obligation, 'NO_PAYMENT_DUE');
    eq('  and its amount really is zero', free.amount_due_display, '0.00');
    /* AND IT IS NOT A MAKE-GOOD. Proves the rule is about money, not about the
       recovery id. */
    eq('  even though nobody owed it as a make-good', free.work_kind, 'DELIVERY');
  }
}

console.log('\n== the frozen snapshot carries it too ==');
{
  const board = await req('/api/operator/routes?date=' + DAY);
  const mine = ((board.data && board.data.routes) || []).find((r) => r.driver_id === DRIVER);
  ok('the route is on the board', !!mine);
  if (mine) {
    const detail = await req('/api/operator/routes/' + mine.id);
    const stops = (detail.data && detail.data.stops) || [];
    const free = stops.find((s) => s.order_id === FREE_PLAIN);
    if (free) {
      let snap = {};
      try { snap = JSON.parse(free.operational_snapshot_json || '{}'); } catch { snap = {}; }
      /* FROZEN, not recomputed on read. A route already on a phone keeps the
         pair it was approved with. */
      eq('the approved snapshot froze the obligation', snap.payment_obligation, 'NO_PAYMENT_DUE');
      eq('  beside the amount it was decided from', snap.amount_due_cents, 0);
    }
  }
}

console.log('\n== the paper packet says it too (5.0H.79G) ==');
{
  /* THE MANUAL FALLBACK IS THE SAME AUTHORITY. It printed "$0.00" beside a
     payment method for a stop the phone correctly said owed nothing. */
  const r = await req('/api/operator/fallback-packet?date=' + DAY);
  const all = ((r.data && r.data.drivers) || []).flatMap((d) => d.stops || []);
  const noPay = all.filter((s) => s.amount === 'NO PAYMENT DUE');
  eq('exactly one stop on the packet owes nothing', noPay.length, 1,
     all.map((s) => s.amount));
  ok('  and it says not to collect', !!noPay[0] && noPay[0].collect === false, noPay[0]);
  ok('  with no payment method printed', !!noPay[0] && !noPay[0].pays_by, noPay[0]);
  /* No stop on the packet reads $0.00 any more: the custom order could not be
     sent until it was priced, and now it is collected at its price. */
  ok('no stop on the packet reads $0.00', !all.some((s) => s.amount === '$0.00'),
     all.map((s) => [s.amount, s.collect]));
  ok('the custom order is something to collect', all.some((s) => s.amount === '$180.00' && s.collect === true),
     all.map((s) => [s.amount, s.collect]));
}

console.log('\n== a route approved before this release still behaves ==');
{
  /* An older route's snapshot has no payment_obligation at all. The endpoint
     must derive the same answer from the frozen amount rather than handing the
     phone an undefined that reads as free. */
  const m = await import('../../functions/_lib/payment-obligation.mjs');
  eq('a legacy $0 override derives to free',
     m.paymentObligationFor(0, 'ORDER_TOTAL_OVERRIDE'), 'NO_PAYMENT_DUE');
  eq('a legacy uncounted custom does NOT derive to free',
     m.paymentObligationFor(0, 'CUSTOM_FORMULA'), 'PAYMENT_DUE');
  eq('a legacy priced snapshot derives to collect',
     m.paymentObligationFor(29500, 'STANDARD'), 'PAYMENT_DUE');
  eq('a legacy unpriced snapshot does NOT derive to free',
     m.paymentObligationFor(null), 'PAYMENT_DUE');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
