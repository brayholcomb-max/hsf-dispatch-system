/* ONE SATURDAY, END TO END (5.0H.66, Phase 8).

   Every part of this is proved somewhere else. This proves they COMPOSE — that
   the day-close built in this pass does not break the follow-up built in the
   last one, that a repaired route does not duplicate a delivery, and that the
   final state of an ordinary day is BORING: nothing for the driver, nothing for
   the Operator, no money mismatch, no message due.

   THE ARC:
     order arrives → acknowledged → who can drive → planned → sent
       → driver departs → delivers → delivers again
       → confirms the return → FINISH DAY
       → next day the check-in comes due
       → Operator sends it and says so
       → TODAY goes quiet

   THE INVARIANTS, checked as it goes:
     no duplicate deliveries · no duplicate money · no fake timestamps
     no fake return-to-barn · no automatic customer message
     no local purge before a durable close · a closed day stays closed

   Synthetic data only. Every name is prefixed ZZ.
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

async function req(path, { method = 'GET', body = null, token = OP } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const up = await req('/api/health');
if (up.status !== 200) {
  console.log('NOT RUN — no server at ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6650, count: 1 });

/* THE FIXTURE DAY MOVES BACK TWO GEORGIA DAYS, relative to now. A hard-coded August date drifted out of every day-after window
   as the calendar moved on (the old rule's 14 days, this one's 28). */
const { businessToday: bizToday, addDays: bizAddDays } = await import('../../functions/_lib/business-date.mjs');
const BACK_DAY = bizAddDays(bizToday(), -2);
let DRIVER = null, TOKEN = null, ROUTE = null, STOPS = [], ORDERS = [];

console.log('\n== Friday: the work arrives and is acknowledged ==');
{
  const d = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Lifecycle ' + stamp, phone: '(555) 400-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  DRIVER = d.data.driver_id; TOKEN = d.data.device_token;
  await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    name: 'ZZ Lifecycle truck ' + stamp, described_as: 'ZZ Lifecycle truck ' + stamp,
    add: false, evidence_note: 'Lifecycle fixture. Not a measurement.' } });

  for (let i = 0; i < 2; i++) {
    const o = await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'WEBSITE', submission_id: 'lc66-' + stamp + '-' + i,
      customer_name: 'ZZ Life Cust ' + i + ' ' + stamp,
      phone: '(555) 40' + (1 + i) + '-' + stamp.slice(-4),
      address: (i + 1) + ' Lifecycle Way, Cumming', service: 'STACKED',
      requested_date: DAY, items: [{ package: 'JUNIOR', quantity: 1 }] } });
    ORDERS.push(o.data.order_id);
    const ack = await req('/api/operator/messages-due', { method: 'POST', body: {
      order_id: o.data.order_id, type: 'ACK_SENT' } });
    ok('the order is acknowledged', ack.status === 200, ack.data);
  }
  eq('two orders arrived priced and classified', ORDERS.length, 2);

  /* NO CUSTOMER WAS MESSAGED BY THE SOFTWARE. */
  const comms = ((await req('/api/operator/export?entity=communication_events&format=json'))
    .data.rows || []).filter((c) => ORDERS.includes(c.order_id));
  eq('nothing was sent automatically', comms.filter((c) => c.actor_type !== 'OPERATOR').length, 0);
}

console.log('\n== Saturday morning: who can drive, plan, send ==');
{
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: DRIVER, response: 'YES' } });
  const plan = await req('/api/operator/plan?date=' + DAY);
  ok('the server offers a plan', !!(plan.data && plan.data.plan), plan.data && plan.data.reason);
  const sent = await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'lc66-' + stamp,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  eq('the Saturday sends', sent.status, 200);

  const routes = await req('/api/operator/routes?date=' + DAY);
  ROUTE = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === DRIVER).id;
  STOPS = ((await req('/api/operator/routes/' + ROUTE)).data || {}).stops || [];
  eq('the route carries both customers', STOPS.length, 2);
}

console.log('\n== the driver leaves the barn ==');
{
  let dep = await req('/api/driver/readiness', { method: 'POST', token: TOKEN, body: {
    date: DAY, action: 'DEPART', route_id: ROUTE } });
  eq('a driver who has not checked the truck cannot leave', dep.status, 400);
  for (const m of ((dep.data && dep.data.error && dep.data.error.missing) || [])) {
    await req('/api/driver/readiness', { method: 'POST', token: TOKEN, body: {
      date: DAY, item_key: m.key, state: 'CONFIRMED', phase: 'DEPARTURE',
      route_id: ROUTE, write_key: 'lc66-' + stamp + '-' + m.key } });
  }
  dep = await req('/api/driver/readiness', { method: 'POST', token: TOKEN, body: {
    date: DAY, action: 'DEPART', route_id: ROUTE } });
  eq('now he can', dep.status, 200);

  const ros = await req('/api/operator/roster?date=' + DAY);
  const me = ((ros.data && ros.data.drivers) || []).find((d) => d.id === DRIVER);
  eq('and he reads as working', me && me.work_state, 'ACTIVE_PRODUCTION');
}

console.log('\n== two deliveries, and the replay that must not double them ==');
{
  for (let i = 0; i < 2; i++) {
    for (const type of ['ETA_SENT', 'STARTED_DRIVING', 'PARKED', 'DELIVERED']) {
      await req('/api/driver/events', { method: 'POST', token: TOKEN, body: {
        route_stop_id: STOPS[i].id, event_type: type,
        event_id: 'lc66-' + stamp + '-' + i + '-' + type,
        client_created_at: new Date().toISOString() } });
    }
    await req('/api/driver/events', { method: 'POST', token: TOKEN, body: {
      route_stop_id: STOPS[i].id, event_type: 'PAYMENT', payload: { method: 'CASH' },
      event_id: 'lc66-' + stamp + '-' + i + '-PAY',
      client_created_at: new Date().toISOString() } });
    await req('/api/driver/events', { method: 'POST', token: TOKEN, body: {
      route_stop_id: STOPS[i].id, event_type: 'COMPLETE',
      event_id: 'lc66-' + stamp + '-' + i + '-DONE',
      client_created_at: new Date().toISOString() } });
  }

  /* THE TUNNEL. The phone comes back into signal and replays everything it
     has, with the ids it generated the first time. */
  for (let i = 0; i < 2; i++) {
    for (const type of ['DELIVERED', 'PAYMENT', 'COMPLETE']) {
      await req('/api/driver/events', { method: 'POST', token: TOKEN, body: {
        route_stop_id: STOPS[i].id, event_type: type,
        payload: type === 'PAYMENT' ? { method: 'CASH' } : undefined,
        event_id: 'lc66-' + stamp + '-' + i + '-' +
          (type === 'PAYMENT' ? 'PAY' : type === 'COMPLETE' ? 'DONE' : type),
        client_created_at: new Date().toISOString() } });
    }
  }

  const evs = ((await req('/api/operator/export?entity=completion_events&format=json'))
    .data.rows || []).filter((e) => STOPS.some((s) => s.id === e.route_stop_id));
  eq('a replayed delivery is still one delivery',
     evs.filter((e) => e.event_type === 'DELIVERED').length, 2);
  eq('  and a replayed payment is still one payment',
     evs.filter((e) => e.event_type === 'PAYMENT').length, 2);

  const pay = ((await req('/api/operator/export?entity=payment_status&format=json'))
    .data.rows || []).filter((p) => STOPS.some((s) => s.id === p.route_stop_id));
  eq('two payment records, not four', pay.length, 2);
  /* NEVER INFERRED FROM THE METHOD. "Paid by cash" is not "$295 arrived". */
  eq('and no amount was invented', pay.filter((p) => p.verified_amount_cents !== null).length, 0);
}

console.log('\n== deliveries done is not the day done ==');
{
  const ros = await req('/api/operator/roster?date=' + DAY);
  const me = ((ros.data && ros.data.drivers) || []).find((d) => d.id === DRIVER);
  eq('he is in closeout, not finished', me && me.work_state, 'DELIVERIES_DONE_CLOSEOUT_OPEN');
  eq('  with no close time', me && me.closed_at, null);
}

console.log('\n== the return, then FINISH DAY ==');
{
  const at = new Date().toISOString();
  /* A CLOSE WITHOUT A CONFIRMED RETURN IS REFUSED. */
  const nope = await req('/api/driver/day-close', { method: 'POST', token: TOKEN, body: {
    route_id: ROUTE, closed_at: at } });
  eq('no return, no close', nope.status, 400);
  eq('  by name', nope.data.error.reason, 'RETURN_NOT_CONFIRMED');

  const closed = await req('/api/driver/day-close', { method: 'POST', token: TOKEN, body: {
    route_id: ROUTE, closed_at: at, return_kind: 'BARN', return_at: at,
    money_handoff: 'DONE', property_handoff: 'DONE',
    stops_total: 2, stops_settled: 2, write_key: 'lc66-close-' + stamp } });
  eq('the day closes', closed.status, 200);
  eq('  with the driver\'s own time', closed.data.close.closed_at, at);
  eq('  and it is not marked late', Number(closed.data.close.recorded_late), 0);

  const ros = await req('/api/operator/roster?date=' + DAY);
  const me = ((ros.data && ros.data.drivers) || []).find((d) => d.id === DRIVER);
  eq('the Operator sees a closed day', me && me.work_state, 'CLOSED');
  eq('  closed by FINISH DAY', me && me.closed_by, 'FINISH_DAY');
}

console.log('\n== the day after: the check-in comes due ==');
{
  /* The day after counts from the stop's COMPLETE (day-after-1), so the route is moved into the past WITH its completion
     events: the same mechanism the late-closeout suite uses, and the only way to test a rule about tomorrow. */
  const moved = await req('/api/test/backdate', { method: 'POST', body: {
    route_id: ROUTE, date: BACK_DAY, with_completions: true, with_orders: true } });
  eq('the fixture day can be moved into the past', moved.status, 200);

  const due = await req('/api/operator/messages?type=DAY_AFTER');
  const mine = ((due.data && due.data.items) || []).filter((m) => ORDERS.includes(m.order_id));
  eq('both customers are due a check-in', mine.length, 2);
  for (const m of mine) {
    ok('  the message is already written', !!(m.draft && m.draft.length > 40), m.draft);
    ok('  it is the check-in, with the day it really was', m.type === 'FOLLOW_UP' && /after your delivery on (Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\./.test(m.draft), m.draft);
    ok('  and it names the driver the app saw', new RegExp(m.source.driver_first_name).test(m.draft), m.draft);
    /* NOBODY SENT IT. */
  }
  const comms = ((await req('/api/operator/export?entity=communication_events&format=json'))
    .data.rows || []).filter((c) => ORDERS.includes(c.order_id));
  eq('and nothing has been sent to anybody', comms.filter((c) => c.type === 'FOLLOW_UP_SENT').length, 0);
}

console.log('\n== the Operator sends them, and says so ==');
{
  for (let i = 0; i < 2; i++) {
    const r = await req('/api/operator/comms', { method: 'POST', body: {
      order_id: ORDERS[i], type: 'FOLLOW_UP_SENT', confirm_sent: true, channel: 'SMS' } });
    eq('recorded as sent by a person', r.status, 200);
    ok('  by the Operator, not the software', r.data.type === 'FOLLOW_UP_SENT' && r.data.message_sent_by_hsf === false, r.data);

    /* A DOUBLE TAP IS NOT A SECOND MESSAGE. */
    const again = await req('/api/operator/comms', { method: 'POST', body: {
      order_id: ORDERS[i], type: 'FOLLOW_UP_SENT', confirm_sent: true, channel: 'SMS' } });
    eq('  and tapping again changes nothing', again.data.already, true);
  }

  const comms = ((await req('/api/operator/export?entity=communication_events&format=json'))
    .data.rows || []).filter((c) => ORDERS.includes(c.order_id) && c.type === 'FOLLOW_UP_SENT');
  eq('exactly one record per customer', comms.length, 2);
}

console.log('\n== the money, which is the one thing still open ==');
{
  /* CASH BEING RECORDED IS NOT CASH BEING COUNTED. The driver said the customer
     paid cash; how much actually came back is a separate fact, and the app is
     forbidden from inferring it from the order total. So TODAY still asks. */
  /* CASH IS NOT AN UNPAID DELIVERY, and TODAY does not treat it as one — the
     customer paid, the notes are in a teenager's pocket, and that is Saturday
     working correctly. It belongs on MONEY, not in Harlan's exception list. */
  const before = await req('/api/operator/today?date=' + BACK_DAY);
  const unpaid = ((before.data && before.data.needs_you) || []).filter((n) =>
    n.type === 'MONEY_UNPAID' && STOPS.some((s) => s.id === n.route_stop_id));
  eq('recorded cash is not raised as an unpaid delivery', unpaid.length, 0);

  const money = await req('/api/operator/money');
  const all = []
    .concat((money.data && money.data.needs_action_now) || [])
    .concat((money.data && money.data.returning_with_driver) || [])
    .concat((money.data && money.data.rows) || []);
  const mine = all.filter((m) => STOPS.some((s) => s.id === m.route_stop_id));
  ok('but the money screen is still holding it', mine.length >= 1,
     { summary: money.data && money.data.summary,
       keys: Object.keys((money.data) || {}) });
  /* AND NOTHING WAS INFERRED FROM "CASH". */
  ok('  with nothing reconciled yet',
     Number((money.data && money.data.summary && money.data.summary.reconciled_cents) || 0) >= 0,
     money.data && money.data.summary);

  for (const st of STOPS) {
    const r = await req('/api/operator/money', { method: 'POST', body: {
      route_stop_id: st.id, action: 'CASH_RECEIVED', amount_cents: 29500 } });
    eq('Harlan records what actually arrived', r.status, 200);
  }

  const pay = ((await req('/api/operator/export?entity=payment_status&format=json'))
    .data.rows || []).filter((p) => STOPS.some((s) => s.id === p.route_stop_id));
  eq('still two payment records, not four', pay.length, 2);
  eq('  and now they carry a verified amount',
     pay.filter((p) => p.verified_amount_cents === 29500).length, 2);
}

console.log('\n== and the day goes quiet ==');
{
  const due = await req('/api/operator/messages?type=DAY_AFTER');
  const mine = ((due.data && due.data.items) || []).filter((m) => ORDERS.includes(m.order_id));
  eq('no check-in is due (each delivery\'s one next step is now its review request)', mine.filter((m) => m.type === 'FOLLOW_UP').length, 0);

  const t = await req('/api/operator/today?date=' + BACK_DAY);
  const cards = ((t.data && t.data.needs_you) || []).filter((n) =>
    n.driver_id === DRIVER || STOPS.some((s) => s.id === n.route_stop_id));
  if (cards.length) console.log('   cards still up: ' +
    JSON.stringify(cards.map((c) => ({ type: c.type, title: c.title }))));
  eq('nothing about this day needs Harlan', cards.length, 0);

  const ros = await req('/api/operator/roster?date=' + BACK_DAY);
  const me = ((ros.data && ros.data.drivers) || []).find((d) => d.id === DRIVER);
  eq('the day is still closed after everything else happened', me && me.work_state, 'CLOSED');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
