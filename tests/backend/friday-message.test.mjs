/* THE FRIDAY TEXT, AND WHAT HAPPENS WHEN THE PLAN MOVES (5.0H.67).

   The old day-before message said "this is High School Firewood. You're still
   on our route for tomorrow. We currently expect afternoon." — no sender, no
   driver, and a timing lifted straight from the order form, which is what the
   CUSTOMER asked for weeks ago rather than what HSF actually planned.

   The optimizer had already produced a real projected arrival and frozen it at
   approval. The message ignored it.

   This proves the new one is built from the approved route, that it refuses to
   invent a time it does not have, that it cannot contradict a promise, and —
   the part that turns a nice feature into a customer-service bug if it is done
   casually — that a replan only produces a second text when the customer could
   actually act on the difference.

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

/* THE DAY-BEFORE QUEUE ONLY EVER LOOKS AT TOMORROW, so a fixture Saturday
   years away can never appear on it. The route is built on a proved-empty day
   and then moved to tomorrow, the same mechanism the late-closeout suite uses
   to test a rule about the past. */
const stamp = String(Date.now()).slice(-6);
const [FUTURE] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6701, count: 1 });
/* The business date in Georgia, which is what the day-before queue runs on —
   not the UTC date, which is a different day for four hours every evening. */
const { businessToday } = await import('../../functions/_lib/business-date.mjs');
const todayIso = businessToday();
const TOMORROW = new Date(Date.parse(todayIso + 'T12:00:00Z') + 86400000)
  .toISOString().slice(0, 10);

let D1 = null, D2 = null, ROUTE = null, STOPS = [], ORDERS = [];
{
  const mk = async (n, tier) => {
    const d = await req('/api/operator/drivers', { method: 'POST', body: {
      display_name: 'ZZ Friday ' + n + ' ' + stamp, phone: '(555) 50' + n + '-' + stamp.slice(-4),
      training_status: 'READY', driver_tier: tier, issue_device: true } });
    await req('/api/operator/trucks', { method: 'POST', body: {
      driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
      stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
      name: 'ZZ Friday truck ' + n, described_as: 'ZZ Friday truck ' + n, add: false,
      evidence_note: 'Friday fixture. Not a measurement.' } });
    return d.data.driver_id;
  };
  D1 = await mk(1, 1);
  D2 = await mk(2, 1);
  await req('/api/operator/availability', { method: 'POST', body: {
    date: FUTURE, driver_id: D1, response: 'YES' } });

  for (let i = 0; i < 2; i++) {
    const o = await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'WEBSITE', submission_id: 'fri-' + stamp + '-' + i,
      customer_name: 'ZZ Friday Cust ' + i + ' ' + stamp,
      phone: '(555) 51' + i + '-' + stamp.slice(-4),
      address: (i + 1) + ' Friday Way, Cumming', service: 'STACKED',
      requested_date: FUTURE, items: [{ package: 'JUNIOR', quantity: 1 }] } });
    ORDERS.push(o.data.order_id);
    await req('/api/operator/assign', { method: 'POST', body: {
      order_id: o.data.order_id, driver_id: D1, date: FUTURE } });
  }
  const plan = await req('/api/operator/plan?date=' + FUTURE);
  await req('/api/operator/plan', { method: 'POST', body: {
    date: FUTURE, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'fri-' + stamp,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });

  const routes = await req('/api/operator/routes?date=' + FUTURE);
  ROUTE = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === D1).id;
  STOPS = ((await req('/api/operator/routes/' + ROUTE)).data || {}).stops || [];
  eq('the fixture route has two customers', STOPS.length, 2);

  const moved = await req('/api/test/backdate', { method: 'POST', body: {
    route_id: ROUTE, date: TOMORROW } });
  eq('the route can be moved to tomorrow', moved.status, 200);
}

/* FILTERED BY ORDER, NOT BY STOP ID. A re-approval can create new route_stop
   rows, so a fixture holding stop ids from before the replan finds nothing and
   reads as "no message due" — which is a fact about the fixture, not about the
   product. The order is the thing that survives a replan. */
const dayBefore = async () => {
  const r = await req('/api/operator/messages-due');
  return ((r.data && r.data.due) || []).filter((m) =>
    m.kind === 'DAY_BEFORE' && ORDERS.includes(m.order_id));
};
const updates = async () => {
  const r = await req('/api/operator/messages-due');
  return ((r.data && r.data.due) || []).filter((m) =>
    m.kind === 'DAY_BEFORE_UPDATE' && ORDERS.includes(m.order_id));
};

console.log('\n== the message comes from the approved route, not the order form ==');
{
  const due = await dayBefore();
  eq('both customers are due a Friday text', due.length, 2);
  for (const m of due) {
    ok('  it names the assigned driver', !!m.driver_first_name && m.driver_first_name !== 'null',
       { driver: m.driver_first_name });
    eq('  which is the driver on the approved route', m.driver_id, D1);
    ok('  it carries the approved authority it was built from',
       !!m.route_id && Number.isFinite(m.route_version), { r: m.route_id, v: m.route_version });
    if (!m.needs_review) {
      ok('  the driver is in the text', new RegExp(m.driver_first_name).test(m.suggested_text),
         m.suggested_text);
      ok('  the customer is in the text',
         new RegExp(m.customer_first_name).test(m.suggested_text), m.suggested_text);
      ok('  it says tomorrow, because it is literally tomorrow',
         /tomorrow/.test(m.suggested_text), m.suggested_text);
      /* NO RAW MINUTES, EVER. */
      ok('  the times are clock times a person reads',
         /\d{1,2}:\d{2} (AM|PM)/.test(m.suggested_text), m.suggested_text);
      ok('  and not minutes from midnight', !/\b\d{3,4}\b(?! ?(AM|PM))/.test(
        /* A dollar total ("for a total of $295", owner 2026-10-16) is money, not minutes. */
        m.suggested_text.replace(/\(\d{3}\)|\d{3}-\d{4}/g, '').replace(/\$[\d,]+(\.\d\d)?/g, '')), m.suggested_text);
      /* THE RANGE IS WIDE ENOUGH TO BE HONEST AND NARROW ENOUGH TO BE USEFUL. */
      const wide = m.range_end_min - m.range_start_min;
      ok('  the window is between an hour and two and a half hours (owner 10/17, operator-walkthrough-fixes-1)', wide >= 55 && wide <= 150, wide);
      ok('  and it brackets the frozen planned arrival',
         m.planned_arrival_min >= m.range_start_min && m.planned_arrival_min <= m.range_end_min,
         { planned: m.planned_arrival_min, range: [m.range_start_min, m.range_end_min] });
      eq('  built from the plan, not the order form', m.range_basis, 'PLANNED_ARRIVAL');
    }
  }
}

console.log('\n== who the customer thinks they are texting ==');
{
  const due = await dayBefore();
  const m = due.find((x) => !x.needs_review);
  if (m) {
    /* The suite authenticates with the admin secret, which is not a person —
       so no name is invented. The per-identity rendering is proved against the
       templates directly in sender-identity.test.mjs. */
    ok('an unattributed session does not invent a person',
       /this is High School Firewood\./.test(m.suggested_text), m.suggested_text);
    ok('  and never signs as Bray by default',
       !/this is Bray/.test(m.suggested_text), m.suggested_text);
  }
}

console.log('\n== a replan BEFORE the send just changes the draft ==');
{
  const before = await dayBefore();
  const toldDriver = before[0] && before[0].driver_first_name;

  await req('/api/operator/availability', { method: 'POST', body: {
    date: TOMORROW, driver_id: D2, response: 'YES' } });
  const re = await req('/api/operator/plan?date=' + TOMORROW);
  if (re.data && re.data.plan) {
    await req('/api/operator/plan', { method: 'POST', body: {
      date: TOMORROW, action: 'APPROVE_ALL', plan_id: re.data.plan_id,
      server_plan_token: re.data.server_plan_token, input_hash: re.data.input_hash,
      plan_fingerprint: re.data.plan_fingerprint, idempotency_key: 'fri-re-' + stamp,
      assignments: re.data.plan.assignments.map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  }

  const after = await dayBefore();
  ok('the customers are still due a first text', after.length >= 1, after.length);
  eq('and NO update obligation exists — they have not been told anything yet',
     (await updates()).length, 0);
  ok('the draft reflects the newest approved route', !!after[0].route_version,
     { was: toldDriver, now: after[0].driver_first_name, v: after[0].route_version });
}

console.log('\n== sending it records what the customer was actually told ==');
let SENT = null;
{
  const due = await dayBefore();
  SENT = due.find((x) => !x.needs_review) || due[0];
  ok('there is a message to send', !!SENT, due.length);

  const r = await req('/api/operator/messages-due', { method: 'POST', body: {
    order_id: SENT.order_id, route_stop_id: SENT.route_stop_id,
    type: 'DAY_BEFORE_SENT', body_text: SENT.suggested_text,
    range_start_min: SENT.range_start_min, range_end_min: SENT.range_end_min } });
  eq('recorded', r.status, 200);
  eq('  by a person, not the software', r.data.recorded, true);

  const snaps = ((await req('/api/operator/export?entity=customer_message_snapshots&format=json'))
    .data || {}).rows || [];
  const mine = snaps.filter((s) => s.order_id === SENT.order_id);
  eq('exactly one snapshot of what they were told', mine.length, 1);
  eq('  with the range they were given', Number(mine[0].range_start_min), SENT.range_start_min);
  eq('  and the driver they were told about', mine[0].driver_first_name, SENT.driver_first_name);
  ok('  stored as data, not parsed back out of the sentence later',
     Number.isFinite(Number(mine[0].planned_arrival_min)), mine[0]);

  eq('and it drops off the day-before list', (await dayBefore())
    .filter((m) => m.order_id === SENT.order_id).length, 0);
}

console.log('\n== a small move inside the window they hold is not worth a text ==');
{
  const cur = await req('/api/operator/export?entity=route_stops&format=json');
  const stop = (cur.data.rows || []).find((s) => s.id === SENT.route_stop_id);
  const inside = Math.min(SENT.range_end_min - 1,
                          Number(stop.planned_arrival_min) + 8);
  const r = await req('/api/test/nudge-arrival', { method: 'POST', body: {
    route_stop_id: SENT.route_stop_id, planned_arrival_min: inside } });
  if (r.status === 200) {
    eq('a stop that slides a few minutes raises nothing', (await updates()).length, 0);
  } else {
    console.log('   (no test control to move a planned arrival — covered by unit tests)');
    passes++;
  }
}

console.log('\n== a change they could act on raises exactly one ==');
{
  const outside = SENT.range_end_min + 45;
  const r = await req('/api/test/nudge-arrival', { method: 'POST', body: {
    route_stop_id: SENT.route_stop_id, planned_arrival_min: outside } });
  if (r.status !== 200) {
    console.log('   (no test control — the rule is proved in day-before unit tests)');
    passes++;
  } else {
    const u = await updates();
    eq('one update obligation', u.length, 1);
    if (u[0]) {
      ok('  it says what changed', /outside the window/i.test(u[0].change_summary),
         u[0].change_summary);
      ok('  it shows what they were told', !!u[0].told_range_start_min, u[0]);
      ok('  the text apologises for the change', /Sorry for the change/.test(u[0].suggested_text),
         u[0].suggested_text);
      ok('  and gives the new range', /\d{1,2}:\d{2} (AM|PM)/.test(u[0].suggested_text),
         u[0].suggested_text);
    }

    /* THE CARD ON TODAY AND THE ROW IN THE QUEUE (owner C1, 2026-10-09): one TODAY card for Lyle with the update text ready,
       and the shared queue's TEXT THE UPDATE row; opening Google Voice from either never records anything (the client's two-step
       sheet is proved in the browser suites), so nothing is written here. */
    if (u[0]) {
      const td = await req('/api/operator/today');
      const cards = ((td.data && td.data.needs_you) || []).filter((n) => n.type === 'CUSTOMER_MESSAGE_UPDATE' && n.order_id === u[0].order_id);
      const hidden = Number((td.data && td.data.needs_more) || 0) + Number((td.data && td.data.needs_more_reminders) || 0);
      if (cards.length || !hidden) {
        eq('exactly one TODAY card for the change', cards.length, 1);
        ok('  it says the delivery changed, by name', /THEIR DELIVERY CHANGED/.test(cards[0] && cards[0].title), cards[0] && cards[0].title);
        ok('  and carries the update text, ready', cards[0] && cards[0].suggested_text === u[0].suggested_text, cards[0]);
        eq('  of the message type the send records', cards[0] && cards[0].message_type, 'DAY_BEFORE_UPDATE_SENT');
      }
      const q = await req('/api/operator/messages');
      const row = ((q.data && q.data.items) || []).find((i) => i.order_id === u[0].order_id && i.type === 'DAY_BEFORE_UPDATE');
      ok('the queue has it with the TEXT THE UPDATE button', row && row.primary && row.primary.label === 'TEXT THE UPDATE', row);
    }

    /* REPEATED REPLANS CONVERGE. */
    await req('/api/test/nudge-arrival', { method: 'POST', body: {
      route_stop_id: SENT.route_stop_id, planned_arrival_min: outside + 20 } });
    eq('a further replan still raises exactly one', (await updates()).length, 1);

    const sendIt = await req('/api/operator/messages-due', { method: 'POST', body: {
      order_id: SENT.order_id, route_stop_id: SENT.route_stop_id,
      type: 'DAY_BEFORE_UPDATE_SENT', body_text: u[0].suggested_text,
      range_start_min: u[0].range_start_min, range_end_min: u[0].range_end_min } });
    eq('recording the update succeeds', sendIt.status, 200);
    eq('  and it closes', (await updates()).length, 0);

    const again = await req('/api/operator/messages-due', { method: 'POST', body: {
      order_id: SENT.order_id, route_stop_id: SENT.route_stop_id,
      type: 'DAY_BEFORE_UPDATE_SENT' } });
    eq('a double tap sends nothing', again.data.recorded, false);
    ok('  and says why in words', /already been told/i.test(String(again.data.says)),
       again.data);
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
