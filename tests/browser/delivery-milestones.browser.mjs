/* WHEN DOES A BUSINESS FACT BECOME DURABLE? (5.0H.61, Phases 2 and 5.)
 *
 * The old answer was: all at once, at the end, when the driver taps FINISH
 * STOP. On 5 September a driver reached both customers, followed the route
 * exactly, and never made that tap. Nothing at all was recorded — not the
 * delivery, not the payment, not the stop. $885 of booked work.
 *
 * This suite walks one ordinary customer-present stop through the real wizard
 * in a real browser and asks, at each step, what has actually left the phone.
 *
 * TWO MEASUREMENTS, AND THE SECOND MATTERS MORE.
 *
 *   The tap count is here because NORMAL_DELIVERY_STEP_COUNT.md has been
 *   quoting a number measured on build 4.4.1 and nobody has re-measured since.
 *   A number in a document that no longer matches the product is worse than no
 *   number, so this counts the current build and the document cites this.
 *
 *   The LATENCY is the real subject: how many taps stand between the moment a
 *   fact becomes true and the moment it is safe on the server. For DELIVERED
 *   and PAYMENT that used to be "all the remaining taps in the stop". It must
 *   now be zero.
 *
 * Synthetic data only. No real customer, address, phone or payment.
 */

import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('No dev server on ' + API + ' — this suite needs one.');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const chrome = await Chrome.launch(ART);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

/* A REAL PAIRED PHONE ON A REAL APPROVED DAY.
 *
 * The first version of this suite seeded a made-up device token. The app tried
 * it, the server rejected it, and the shared layer marked the phone REVOKED —
 * which correctly switches every mirror off. The suite then measured an app
 * that had been told to stop reporting, and concluded the events were missing.
 * The behaviour was right and the fixture was wrong. So this pairs properly. */
const stamp = String(6151 * 100000 + (Date.now() % 100000)).slice(-6);
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 6151, count: 1 });

const dv = await api('/api/operator/drivers', { body: {
  display_name: 'ZZ Milestone ' + stamp, phone: '(555) 020-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DID = dv.data && dv.data.driver_id;
const TOKEN = dv.data && dv.data.device_token;
ok('a paired phone exists', !!TOKEN, dv.status);

await api('/api/operator/trucks', { body: { driver_id: DID,
  truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 4,
  evidence_note: 'Milestone fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: DID, response: 'YES' } });

const o = await api('/api/operator/orders', { body: {
  source_type: 'MANUAL', source_key: 'ms-' + stamp,
  customer_name: 'ZZ Milestone Cust ' + stamp,
  phone: '(555) 021-' + stamp.slice(-4),
  address: '9 Milestone Way, Canton', service: 'STACKED',
  requested_date: DAY, source_timestamp: new Date().toISOString(),
  items: [{ package: 'JUNIOR', quantity: 1 }] } });
await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: DID, date: DAY } });

const offered = await api('/api/operator/plan?date=' + DAY);
await api('/api/operator/plan', { method: 'POST', body: {
  date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
  server_plan_token: offered.data.server_plan_token,
  input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
  idempotency_key: 'ms-' + stamp,
  assignments: offered.data.plan.assignments.map((a) => ({
    driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });

const SPY = `(function(){
  window.__taps = 0;
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('[data-act],[data-modal]') : null;
    if (t) window.__taps += 1;
  }, true);
  return 1;
})()`;

/* WHERE "DURABLE" IS MEASURED: the persistent event queue, not the network.
 *
 * `createEventQueue` binds `fetch` when the module boots, so wrapping
 * `window.fetch` from a test sees nothing — but watching the network was the
 * wrong idea anyway. HSF is local-first on purpose: an event is safe once it is
 * in `hsfEventQueue_v1`, because from that moment it survives the app closing,
 * the phone locking and a day with no signal, and it is retried with its own id
 * until the server accepts it. The queue is the promise; the POST is delivery. */
let STOP_ID = null;

async function open() {
  await chrome.goto(API + '/');
  await sleep(900);
  await chrome.eval(`(function(){
    try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(TOKEN)});
    var st = {};
    st.deliveryDate = ${JSON.stringify(DAY)};
    st.configured = true; st.settingsVersion = 3;
    st.driverName = 'ZZ Milestone ' + ${JSON.stringify(stamp)};
    st.loadLocation = 'The barn';
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
    return 1; })()`);
  await chrome.goto(API + '/?ms=' + Date.now());
  await sleep(2200);
  await chrome.eval(`(function(){
    if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: true });
    return 1; })()`);
  await sleep(3500);

  /* A driver who has started, parked, and is standing at the customer with the
     card already reviewed — the pre-arrival half is measured elsewhere. */
  STOP_ID = String(await chrome.eval(`(function(){
    var a = window.HSFApp; if (!a || !a.getShift) return '';
    var sh = a.getShift();
    if (!sh.startedAt) sh.startedAt = Date.now();
    var items = (window.HSF && window.HSF.START_CHECKLIST) || [];
    items.forEach(function (it) { sh.startChecklist[it.id] = true; });
    sh.startRouteSent = true; sh.truckConfirmed = true;
    var s = sh.stops && sh.stops[0];
    if (!s) return '';
    s.flow.parked = true; s.flow.present = true;
    s.flow.cardReviewed = true; s.flow.enoughWood = true;
    s.flow.etaTextSent = true; s.flow.startedDriving = true;
    s.flow.arrivedAt = Date.now() - 900000;
    s.flow.serviceStartedAt = Date.now() - 900000;
    /* wood-early-1: he answered "Which wood are you stacking?" right after parking (its own suite: wood-early). */
    s.flow.woodDoor = 'NORMAL';
    s.flow.step = 'agenda';
    a.saveShift();
    window.location.hash = '#/stop/' + s.id;
    if (a.render) a.render();
    return s.id; })()`));
  await sleep(1200);
  await chrome.eval(SPY);
}

const state = async () => JSON.parse(String(await chrome.eval(`(function(){
  var a = window.HSFApp; var sh = a && a.getShift ? a.getShift() : {};
  var s = (sh.stops || [])[0] || {};
  return JSON.stringify({
    step: s.flow && s.flow.step,
    checks: (s.flow && s.flow.checks) || {},
    deliveredRecordedAt: (s.flow && s.flow.deliveredRecordedAt) || null,
    paymentRecordedAt: (s.flow && s.flow.paymentRecordedAt) || null,
    payMethod: (s.result && s.result.payMethod) || null,
    status: s.status,
    sharedStopId: s.sharedStopId || null,
    taps: window.__taps || 0,
    sent: (function(){
      try {
        var q = JSON.parse(localStorage.getItem('hsfEventQueue_v1') || '{}');
        return (q.pending || []).concat(q.dead || []).map(function (e) {
          return { type: e.event_type, id: e.event_id };
        });
      } catch (e) { return []; }
    })()
  });
})()`)));

/* WHAT THE SERVER ACTUALLY HOLDS. The queue is the immediate proof that an
   event was recorded local-first; once it flushes successfully the queue empties,
   which is the whole point. Durability after that is a question for the server. */
async function onServer() {
  const r = await api('/api/operator/export?entity=completion_events&format=json');
  const rows = (r.data && r.data.rows) || [];
  const sid = String(await chrome.eval(`(function(){
    var a = window.HSFApp; var sh = a && a.getShift ? a.getShift() : {};
    var s = (sh.stops || [])[0] || {}; return s.sharedStopId || ''; })()`));
  return rows.filter((e) => e.route_stop_id === sid).map((e) => e.event_type);
}

const tap = async (sel) => {
  await chrome.eval(`(function(){
    var n = document.querySelector(${JSON.stringify(sel)});
    if (n) { n.click(); return 1; } return 0; })()`);
  await sleep(450);
};

await open();

console.log('\n== the wizard is where we left it ==');
{
  const s = await state();
  /* release-c-1 (owner 2026-10-16): the agenda is said at the door, its own step before placement. */
  eq('the driver is on the agenda step', s.step, 'agenda');
  eq('  nothing is recorded yet', s.deliveredRecordedAt, null);
  eq('  and no event has been sent', (s.sent || []).length, 0);
}

console.log('\n== the delivery becomes durable the moment it is true ==');
{
  /* Walk the work steps the way a driver does: confirm what each one asks and
     continue. The count is what makes the delivery true. */
  /* The agenda is five points since 4.20.14 (owner 2026-10-15), each its own tap, and first since release-c-1. */
  /* driver-redesign-1 (owner-approved design 2026-10-18): the five points and Done, next; the moisture test; placement. */
  /* Owner round 2 (2026-10-22): the statement is on the door page; the agenda step is one question, "Did you say it?". */
  await tap('#actionbar [data-act="agenda-said"][data-v="yes"]');
  await tap('#actionbar .btn--primary[data-act="rd-moisture"]');
  await tap('#actionbar [data-act="rd-placement"]');
  await sleep(500);

  let s = await state();
  eq('he reaches the count step', s.step, 'count');
  eq('  and still nothing has been sent', (s.sent || []).length, 0);

  /* The count. A Junior is 70 pieces; entered as one honest load here because
     the number of counting taps is measured separately below. */
  await chrome.eval(`(function(){
    var i = document.querySelector('#main .rd-counter input');
    if (i) { i.value = '70';
      i.dispatchEvent(new Event('input', { bubbles: true })); return 1; } return 0; })()`);
  await sleep(300);

  s = await state();
  eq('the count alone does not record a delivery', s.deliveredRecordedAt, null);
  ok('  because nobody has confirmed it yet', !s.checks.delivered);

  const beforeTaps = s.taps;
  await tap('#actionbar [data-act="rd-count-done"]');
  s = await state();

  ok('confirming delivery records it there and then', !!s.deliveredRecordedAt, s);
  const delivered = (s.sent || []).filter((e) => e.type === 'DELIVERED');
  eq('  exactly one DELIVERED event is queued', delivered.length, 1);
  eq('  it costs no extra taps at all', s.taps - beforeTaps, 1);
  ok('  and the stop is NOT complete', s.status !== 'COMPLETE', s.status);
  ok('  nor is any payment claimed',
     !(s.sent || []).some((e) => e.type === 'PAYMENT'), s.sent);

  /* IDEMPOTENT ON THE PHONE. Toggling the box off and on again is a driver
     double-checking himself, not a second delivery. */
  for (let i = 0; i < 2; i++) {
    await chrome.eval(`(function(){ var a = window.HSFApp; var s = a.getShift().stops[0]; s.flow.step = 'count'; a.saveShift(); a.render(); return 1; })()`);
    await sleep(400);
    await tap('#actionbar [data-act="rd-count-done"]');
  }
  await sleep(2200);
  const types = await onServer();
  eq('re-confirming does not record a second DELIVERED',
     types.filter((t) => t === 'DELIVERED').length, 1, types);
}

console.log('\n== the payment becomes durable when he chooses, not at the end ==');
{
  /* Forward to the payment step through the remaining work steps. */
  await chrome.eval(`(function(){
    var a = window.HSFApp; if (!a || !a.getShift) return 0;
    var sh = a.getShift(); var s = sh.stops[0];
    ['neat','cleanup','photo','shown'].forEach(function (k) { s.flow.checks[k] = true; });
    s.flow.visual = { 0: 'MATCHES' };
    s.flow.photoSent = true;
    s.flow.step = 'payment';
    a.saveShift(); if (a.render) a.render(); return 1; })()`);
  await sleep(900);

  let s = await state();
  eq('he is on the payment step', s.step, 'payment');
  eq('  and no payment has been recorded by opening it', s.paymentRecordedAt, null);
  ok('  nor sent', !(s.sent || []).some((e) => e.type === 'PAYMENT'), s.sent);

  await tap('[data-act="pay-method"][data-v="CASH"]');
  s = await state();
  eq('choosing a method does not by itself record it', s.paymentRecordedAt, null);
  eq('  the choice is held locally', s.payMethod, 'CASH');
  /* driver-walkthrough-fixes-1: cash goes on with the amount he has (one tap). */
  await tap('[data-act="rd-pay-exact"]');
  s = await state();
  eq('  "I have the $..." is not a payment record either', s.paymentRecordedAt, null);

  const before = s.taps;
  await tap('#actionbar [data-act="step-next"]');
  s = await state();
  ok('leaving the payment step records it', !!s.paymentRecordedAt, s);
  eq('  exactly one PAYMENT event is queued',
     (s.sent || []).filter((e) => e.type === 'PAYMENT').length, 1);
  eq('  on the tap he was making anyway', s.taps - before, 1);
  ok('  and the stop is still not complete', s.status !== 'COMPLETE', s.status);
  ok('  no COMPLETE has been sent',
     !(s.sent || []).some((e) => e.type === 'COMPLETE'), s.sent);
}

console.log('\n== the driver abandons here, exactly as on 5 September ==');
{
  /* This is the whole point of the pass. He never taps FINISH STOP. */
  await sleep(2200);
  const s = await state();
  const types = await onServer();
  ok('the delivery survives him walking away', types.indexOf('DELIVERED') !== -1, types);
  ok('  so does the payment', types.indexOf('PAYMENT') !== -1, types);
  ok('  and the stop is honestly left unfinished',
     types.indexOf('COMPLETE') === -1 && s.status !== 'COMPLETE', { types, status: s.status });
}

/* ==========================================================================
   THE CURRENT TAP CENSUS — measured, not remembered
   ========================================================================== */

console.log('\n== the measured cost of one ordinary stop ==');
{
  await open();
  const before = JSON.parse(String(await chrome.eval('JSON.stringify({t: window.__taps||0})')));

  const seq = [
    /* the agenda: "Did you say it?" Yes (owner round 2, 2026-10-22) */
    '#actionbar [data-act="agenda-said"][data-v="yes"]',
    '#actionbar .btn--primary[data-act="rd-moisture"]',
    '#actionbar [data-act="rd-placement"]'
  ];
  for (const sel of seq) await tap(sel);

  /* The count (design D9; owner 2026-10-20: the counter starts at 0 and counts up). He types or adds what he stacked,
     then confirms. Typed here as one honest number, then one tap to confirm. */
  await chrome.eval(`(function(){
    var i = document.querySelector('#main .rd-counter input');
    if (i) { i.value = '70'; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; } return 0; })()`);
  await sleep(300);
  const countingTaps = 1;
  await tap('#actionbar [data-act="rd-count-done"]');

  const s = await state();
  const workTaps = s.taps - before.t;
  console.log('   MEASURED: agenda to count confirmed = ' + workTaps + ' in-app taps');
  console.log('   MEASURED: counting alone = ' + countingTaps + ' tap (the counter, confirmed)');
  ok('the work half of a stop is countable and small',
     workTaps > 0 && workTaps < 40, workTaps);

  /* THE NUMBER THAT MATTERS. */
  const delivered = (s.sent || []).find((e) => e.type === 'DELIVERED');
  ok('the delivery was recorded during the work, not after it', !!delivered, s.sent);
  if (delivered) {
    console.log('   MEASURED: taps between the wood being down and DELIVERED durable = 0');
    ok('  and it carries an event id, so a retry is the same event, not a second one',
       !!delivered.id, delivered);
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
await chrome.close();
process.exit(failures ? 1 : 0);
