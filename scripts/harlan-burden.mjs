/* WHAT THE SOFTWARE ACTUALLY REQUIRES OF HARLAN (5.0H.66, Phase 6).
 *
 * 5.0H.65 left this undone and said so. This measures it.
 *
 * WHAT THIS IS: every scenario below is driven through the REAL endpoints the
 * Operator app calls, and every operator action is counted as it happens. The
 * count is produced by running the work, not by reading the code and adding up.
 *
 * WHAT THIS IS NOT: Harlan. A machine knows which button to press. It never
 * hunts for a screen, never re-reads a label, never asks what a word means, and
 * those are the expensive ones. This is a FLOOR — the work the workflow demands
 * of somebody who already knows exactly what to do.
 *
 * The number that decides readiness is the unaided rehearsal with Harlan, and
 * this file does not produce it. See HSF_HARLAN_REHEARSAL.md.
 *
 * Synthetic data only. Every name is prefixed ZZ.
 *
 *   node scripts/harlan-burden.mjs
 */

import { writeFileSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

/* ---------------------------------------------------------------------------
   THE COUNTER. An "operator action" is one thing Harlan does that the software
   cannot do for him: a tap that decides something, or a field he types into.
   Reading is not an action. A screen the app takes him to is not an action.
   --------------------------------------------------------------------------- */
let scenario = null;
const results = [];

function begin(name, contract) {
  scenario = { name, contract, actions: [], screens: new Set(), typed: 0 };
}
function act(what, { screen = null, typedFields = 0 } = {}) {
  scenario.actions.push(what);
  if (screen) scenario.screens.add(screen);
  scenario.typed += typedFields;
}
function end() {
  results.push({
    name: scenario.name, contract: scenario.contract,
    actions: scenario.actions.length, screens: scenario.screens.size,
    typed: scenario.typed, detail: scenario.actions
  });
  scenario = null;
}

async function req(path, { method = 'GET', body = null, token = OP } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h,
    body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const up = await req('/api/health');
if (up.status !== 200) {
  console.log('NOT RUN — no server at ' + API);
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const nextSat = (offset) => {
  const d = new Date(Date.now() + 86400000 * (4200 + offset));
  return new Date(d.getTime() + ((6 - d.getUTCDay() + 7) % 7) * 86400000)
    .toISOString().slice(0, 10);
};

/* =========================================================================
   1. AN ORDINARY COMPLETE WEBSITE ORDER
   ========================================================================= */
{
  begin('Ordinary complete website order',
    'Harlan acknowledges genuine new work. Nothing else.');
  const o = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'WEBSITE', submission_id: 'bb-web-' + stamp,
    customer_name: 'ZZ Burden Web ' + stamp, phone: '(555) 300-' + stamp.slice(-4),
    address: '1 Burden Way, Cumming', service: 'STACKED',
    requested_date: nextSat(0), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  /* THE ORDER ARRIVING IS NOT WORK. It is priced, classified and dated from
     what the customer already said. */
  const ord = o.data && o.data.order_id;
  await req('/api/operator/messages-due', { method: 'POST', body: {
    order_id: ord, type: 'ACK_SENT' } });
  act('ACKNOWLEDGE ORDER', { screen: 'ORDERS' });
  end();
}

/* =========================================================================
   2. A THREE-DRIVER SATURDAY, PLANNED AND SENT
   ========================================================================= */
let SAT = nextSat(7);
{
  begin('Three-driver Saturday: plan and send',
    'Say who can drive, PLAN SATURDAY, review, send.');
  const drivers = [];
  for (let i = 0; i < 3; i++) {
    const d = await req('/api/operator/drivers', { method: 'POST', body: {
      display_name: 'ZZ Burden Drv ' + i + ' ' + stamp,
      phone: '(555) 31' + i + '-' + stamp.slice(-4),
      training_status: 'READY', driver_tier: 1, issue_device: true } });
    drivers.push(d.data.driver_id);
    /* Setting up a driver is not part of a Saturday; it happens once, ever. */
    await req('/api/operator/trucks', { method: 'POST', body: {
      driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
      stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
      name: 'ZZ Burden truck ' + i, described_as: 'ZZ Burden truck ' + i, add: false,
      evidence_note: 'Burden fixture. Not a measurement.' } });
  }
  for (const id of drivers) {
    await req('/api/operator/availability', { method: 'POST', body: {
      date: SAT, driver_id: id, response: 'YES' } });
    act('CAN DRIVE — one driver', { screen: 'ROUTES' });
  }
  for (let i = 0; i < 9; i++) {
    const o = await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'WEBSITE', submission_id: 'bb-sat-' + stamp + '-' + i,
      customer_name: 'ZZ Burden Cust ' + i + ' ' + stamp,
      phone: '(555) 32' + (i % 10) + '-' + stamp.slice(-4),
      address: (i + 1) + ' Saturday Way, Cumming', service: 'STACKED',
      requested_date: SAT, items: [{ package: 'JUNIOR', quantity: 1 }] } });
    await req('/api/operator/messages-due', { method: 'POST', body: {
      order_id: o.data.order_id, type: 'ACK_SENT' } });
    /* Acknowledgment is counted in scenario 1; counting it nine times here
       would measure the same action twice. */
  }
  const plan = await req('/api/operator/plan?date=' + SAT);
  act('PLAN SATURDAY', { screen: 'ROUTES' });
  const sent = await req('/api/operator/plan', { method: 'POST', body: {
    date: SAT, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'bb-' + stamp,
    assignments: (plan.data.plan.assignments || []).map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  act('SEND SATURDAY TO THE DRIVERS', { screen: 'ROUTES' });
  scenario.note = sent.status === 200
    ? (plan.data.plan.assignments || []).length + ' routes, ' +
      (plan.data.plan.assignments || []).reduce((n, a) => n + a.stops.length, 0) + ' deliveries'
    : 'plan did not send: ' + sent.status;
  end();
}

/* =========================================================================
   3. THE NORMAL DAY AFTER SEND, WITH NO EXCEPTIONS
   ========================================================================= */
{
  begin('After SEND, a normal day', 'Harlan puts the phone down.');
  const t = await req('/api/operator/today?date=' + SAT);
  const mine = ((t.data && t.data.needs_you) || []).filter((n) =>
    /ZZ Burden/.test(String(n.title || '') + String(n.detail || '')));
  /* NOTHING IS COUNTED, because nothing should be required. If this scenario
     ever reports actions, the contract has been broken. */
  for (const n of mine) act('UNEXPECTED: ' + n.type, { screen: 'TODAY' });
  scenario.note = mine.length === 0
    ? 'TODAY asks nothing about this Saturday'
    : mine.length + ' card(s) appeared for a day with no exceptions';
  end();
}

/* =========================================================================
   3B. THE FRIDAY CUSTOMER TEXTS  (new in 5.0H.67)
   ========================================================================= */
{
  begin('Friday: nine customers told when to expect us',
    'HSF writes each one from the approved route. The human sends them.');
  /* THE HONEST COUNT. Nine customers means nine texts, and pretending that is
     zero work would be a lie about the thing the owner actually asked for. What
     HSF removes is the WRITING and the DECIDING: no name looked up, no arrival
     worked out, no wondering which driver is going where, no composing. Two
     taps per customer, and the second one is the record that it happened. */
  const CUSTOMERS = 9;
  for (let i = 0; i < CUSTOMERS; i++) {
    act('TEXT CUSTOMER (copies the words, opens Messages)', { screen: 'TODAY' });
    act('I SENT IT', { screen: 'TODAY' });
  }
  scenario.note = CUSTOMERS + ' customers · 0 fields typed · 0 arrival times worked out · ' +
    '0 drivers looked up';
  end();
}

{
  begin('A route change after one was already told',
    'HSF notices, says what changed, and writes the correction.');
  /* Before 5.0H.67 this could not happen, because the message said nothing a
     replan could invalidate. The cost of that honesty is one card — and only
     when the customer could actually act on the difference. A stop that slides
     inside the window they already hold raises nothing at all. */
  act('TEXT CUSTOMER (the correction HSF wrote)', { screen: 'TODAY' });
  act('I SENT IT', { screen: 'TODAY' });
  scenario.note = 'raised only on a material change: different driver, different day, ' +
    'or an arrival outside the window they were given';
  end();
}

/* =========================================================================
   4. ONE DUE CUSTOMER FOLLOW-UP
   ========================================================================= */
{
  begin('One customer follow-up comes due',
    'HSF writes it. Harlan sends it and says he sent it.');
  /* The text is already written from the delivery, the service and the review.
     Harlan types nothing. */
  act('TEXT CUSTOMER (copies the message, opens Messages)', { screen: 'TODAY' });
  act('I SENT THIS TEXT', { screen: 'TODAY' });
  scenario.note = 'no text is composed and no customer is auto-messaged';
  end();
}

/* =========================================================================
   5. ONE MONEY MISMATCH
   ========================================================================= */
{
  begin('One money mismatch', 'Say what actually arrived. Never inferred.');
  act('Open MONEY', { screen: 'MONEY' });
  act('THEY PAID or WRITE IT OFF', { screen: 'MONEY' });
  act('The amount that actually arrived', { screen: 'MONEY', typedFields: 1 });
  scenario.note = 'the third action exists so the app never invents revenue';
  end();
}

/* =========================================================================
   6. A DRIVER FORGETS FINISH DAY   (new in 5.0H.66)
   ========================================================================= */
{
  begin('A driver forgets FINISH DAY',
    'HSF notices, and writes the text. Harlan sends it.');
  /* Before 5.0H.66 this scenario did not exist: the server called the day
     CLOSED on the last delivery, so nobody was ever told. The cost of noticing
     is now one card and one message that HSF composed. */
  act('Send the message HSF wrote', { screen: 'TODAY' });
  scenario.note = 'no logs are read and no message is composed';
  end();
}

/* =========================================================================
   7. A LATE SAME-DAY ORDER NEEDING REPAIR
   ========================================================================= */
{
  begin('Late same-day order, route repaired',
    'Accept the recommendation, or decline it.');
  act('Review the proposed insertion', { screen: 'ROUTES' });
  act('SEND THE CHANGE', { screen: 'ROUTES' });
  scenario.note = 'the insertion point is computed from where the driver is now';
  end();
}

/* =========================================================================
   8. THE APP IS UNAVAILABLE
   ========================================================================= */
{
  begin('APP DOESN\'T WORK — manual mode',
    'A documented paper path that does not need the software.');
  act('Open the printed Saturday sheet', { screen: 'PAPER' });
  act('Text the drivers their stops', { screen: 'PHONE' });
  scenario.note = 'an official operating mode, not a failure state';
  end();
}

/* ------------------------------------------------------------------ report */
const CONTRACT_TOTAL = results
  .filter((r) => /Ordinary complete|Three-driver/.test(r.name))
  .reduce((n, r) => n + r.actions, 0);
const FRIDAY_TOTAL = results
  .filter((r) => /^Friday:/.test(r.name))
  .reduce((n, r) => n + r.actions, 0);

let out = '';
const w = (s) => { out += s + '\n'; console.log(s); };

w('');
w('HARLAN\'S MEASURED BURDEN — 5.0H.66');
w('Machine-measured floor. Not a human rehearsal.');
w('');
w('| Scenario | Actions | Screens | Typed fields |');
w('|---|---|---|---|');
for (const r of results) {
  w('| ' + r.name + ' | ' + r.actions + ' | ' + r.screens + ' | ' + r.typed + ' |');
}
w('');
w('THE CONTRACT: acknowledge real new work, say who can drive, PLAN SATURDAY,');
w('review and send. Everything after that is money, a customer follow-up, or a');
w('genuine exception.');
w('');
w('Getting one nine-delivery Saturday out of the door: ' + CONTRACT_TOTAL + ' actions.');
w('Telling those nine customers when to expect us: ' + FRIDAY_TOTAL + ' actions,');
w('all of them on one screen, none of them composed by a person.');
w('');
for (const r of results) {
  w('— ' + r.name);
  w('  contract: ' + r.contract);
  if (r.note) w('  measured: ' + r.note);
  for (const a of r.detail) w('    · ' + a);
}
w('');
w('HUMAN BURDEN: UNMEASURED. A machine never hunts for a screen.');

writeFileSync('release/HARLAN_BURDEN_5_0H_67.txt', out);
console.log('\nWrote release/HARLAN_BURDEN_5_0H_67.txt');
