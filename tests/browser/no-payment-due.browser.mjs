/* THE FREE MAKE-GOOD, ON THE PHONE (5.0H.79)
 *
 * Saturday carries a complimentary 220-piece make-good. Before this pass the
 * Driver reached it and was shown "Amount due $0.00", then "How did they pay?",
 * then five collection methods — and the step gate refused to let him continue
 * until he picked one. The only plausible choice was UNPAID, so a delivery HSF
 * chose to give away would have been recorded as a customer who did not pay, and
 * the COMPLETE message would have said "Payment: UNPAID $0.00".
 *
 * The backend suites prove the route carries NO_PAYMENT_DUE. This proves what
 * Alton actually sees and does, on the real app, with the real route synced
 * from the server — built the same way the real make-good was: a COMPLIMENTARY
 * recovery, and an order made from it.
 *
 * AND IT PROVES THE REMOVAL IS CONDITIONAL. A paid Junior on the same route must
 * still get its payment step. Deleting the step for everybody would pass every
 * assertion about the free stop and break every paid delivery.
 *
 *     node tests/browser/no-payment-due.browser.mjs */

import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\n---------------------------------------------');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 7955, count: 1 });

const dv = await api('/api/operator/drivers', { body: {
  display_name: 'ZZ Free Phone ' + stamp, phone: '(555) 091-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DID = dv.data && dv.data.driver_id;
const TOKEN = dv.data && dv.data.device_token;
ok('a paired phone exists', !!TOKEN, dv.status);
await api('/api/operator/trucks', { body: { driver_id: DID,
  truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 4,
  evidence_note: 'No-payment fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: DID, response: 'YES' } });

/* THE SAME PATH THE REAL MAKE-GOOD TOOK: a COMPLIMENTARY recovery, then an
   order made from it. orders.js sets the $0 override from the treatment. */
const rec = await api('/api/operator/back-office', { body: { recovery: {
  reason: 'Fixture: the first delivery was short.',
  custom_description: '220 large sticks', custom_quantity: 220, custom_unit: 'large sticks',
  pricing_treatment: 'COMPLIMENTARY' } } });
const RID = rec.data && (rec.data.service_recovery_id || rec.data.id);
ok('a complimentary make-good is owed', !!RID, rec.data);

const free = await api('/api/operator/orders', { body: {
  service_recovery_id: RID, source_type: 'MANUAL', source_key: 'npd-phone-free-' + stamp,
  customer_name: 'ZZ Free Phone Cust ' + stamp, phone: '(555) 092-' + stamp.slice(-4),
  address: '1 Free Phone Way, Canton', service: 'STACKED',
  requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(),
  items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: 220 }] } });
const FREE_ORDER = free.data && free.data.order_id;
const paid = await api('/api/operator/orders', { body: {
  source_type: 'MANUAL', source_key: 'npd-phone-paid-' + stamp,
  customer_name: 'ZZ Paid Phone Cust ' + stamp, phone: '(555) 093-' + stamp.slice(-4),
  address: '2 Paid Phone Way, Canton', service: 'STACKED',
  requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(),
  items: [{ package: 'JUNIOR', quantity: 1 }] } });
const PAID_ORDER = paid.data && paid.data.order_id;
ok('a make-good and a paid Junior are on one day', !!FREE_ORDER && !!PAID_ORDER,
   { free: free.data, paid: paid.data });

const approved = await approveDay((p, o = {}) => api(p, o), DAY);
ok('the day is approved and sent', approved.ok, { status: approved.status, data: approved.data });

const chrome = await Chrome.launch('tests/browser/artifacts');

const stopFor = (orderId) => chrome.eval(`(function(){
  var sh = window.HSFApp && window.HSFApp.getShift ? window.HSFApp.getShift() : {};
  var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(orderId)}; });
  return s ? JSON.stringify({ id: s.id, step: s.flow && s.flow.step,
    paymentObligation: s.paymentObligation, workKind: s.workKind,
    amountDue: s.amountDue, payMethod: s.result && s.result.payMethod }) : 'null'; })()`)
  .then((t) => JSON.parse(String(t)));

/* Put a stop at a given step, as a driver who has reached it would be. */
const standAt = (orderId, step) => chrome.eval(`(function(){
  var a = window.HSFApp; var sh = a.getShift();
  if (!sh.startedAt) sh.startedAt = Date.now();
  (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
  sh.startRouteSent = true; sh.truckConfirmed = true;
  var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(orderId)}; });
  if (!s) return 'NO_STOP';
  s.flow.parked = true; s.flow.present = true; s.flow.cardReviewed = true; s.flow.enoughWood = true;
  s.flow.etaTextSent = true; s.flow.startedDriving = true;
  s.flow.arrivedAt = Date.now() - 900000; s.flow.serviceStartedAt = Date.now() - 900000;
  ['placement','agenda','moisture','delivered','neat','cleanup','photo','shown']
    .forEach(function (k) { s.flow.checks[k] = true; });
  s.flow.customFinal = true; s.flow.visual = { 0: 'MATCHES' }; s.flow.photoSent = true;
  s.flow.step = ${JSON.stringify(step)};
  a.saveShift();
  window.location.hash = '#/stop/' + s.id;
  a.render();
  return 'OK'; })()`);

const screenText = () => chrome.eval(`(function(){
  var m = document.getElementById('main') || document.body; return m.innerText; })()`)
  .then(String);

const tapNext = () => chrome.eval(`(function(){
  var b = document.querySelector('[data-act="step-next"]');
  if (!b) return 'NO_NEXT'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);

try {
  await chrome.goto(API + '/');
  await sleep(900);
  await chrome.eval(`(function(){
    try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(TOKEN)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({
      deliveryDate: ${JSON.stringify(DAY)}, configured: true, settingsVersion: 3,
      driverName: 'ZZ Free Phone ' + ${JSON.stringify(stamp)}, loadLocation: 'The barn' }));
    return 1; })()`);
  await chrome.goto(API + '/?npd=' + Date.now());
  await sleep(2200);
  await chrome.eval(`(function(){
    if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: true }); return 1; })()`);
  await sleep(4000);
  await chrome.setViewport(390, 844);

  console.log('\n== the route reached the phone with the decision on it ==');
  const f = await stopFor(FREE_ORDER);
  const p = await stopFor(PAID_ORDER);
  ok('the make-good is on the phone', !!f, f);
  ok('the paid Junior is on the phone', !!p, p);
  if (f) {
    eq('the make-good owes nothing', f.paymentObligation, 'NO_PAYMENT_DUE');
    eq('  and the phone knows it is a make-good', f.workKind, 'MAKE_GOOD');
  }
  if (p) eq('the Junior is collected', p.paymentObligation, 'PAYMENT_DUE');

  console.log('\n== what Alton reads before he starts ==');
  /* driver-redesign-1: what he reads before he starts is the first page of the stop (drive there). */
  eq('he can stand at the make-good\'s first page', await standAt(FREE_ORDER, 'navigate'), 'OK');
  await sleep(800);
  const card = await screenText();
  ok('it says make-good', /make-good/i.test(card), card.slice(0, 400));
  ok('  and no payment due', /No payment due/i.test(card), card.slice(0, 400));
  /* The two sentences that used to send a driver the wrong way at this door. */
  ok('  and never "Priced from the count on site"', !/Priced from the count on site/.test(card));
  ok('  and never asks how they paid', !/How did .* pay/i.test(card));
  /* No reference value, no discount, no revenue on a phone a customer can read. */
  ok('  and shows no dollar figure for this job', !/\$\s?\d/.test(card), card.slice(0, 400));
  const payTab = await chrome.eval(`(function(){
    var n = document.querySelector('.stepper');
    return n ? /\\bPay\\b/.test(n.textContent) : false; })()`);
  eq('the progress bar has no Pay step', payTab, false);
  await chrome.screenshot('npd-1-makegood-card-390');

  console.log('\n== the payment step does not exist for him ==');
  /* driver-parity-1: the last delivery page is showing the customer the result; the payment page comes after it. */
  eq('he can stand at the last delivery step (showing the result)', await standAt(FREE_ORDER, 'final'), 'OK');
  await sleep(600);
  eq('they are happy with it', await chrome.eval(`(function(){ var b = document.querySelector('#actionbar [data-act="rd-shown"]'); if (!b) return 'NO'; b.click(); return 'OK'; })()`), 'OK');
  await sleep(700);
  ok('  the next page says so, once: no payment due', /No payment due\./.test(await screenText()) && !(await chrome.eval(`!!document.querySelector('[data-act="pay-method"]')`)));
  eq('he can move on', await tapNext(), 'OK');
  await sleep(700);
  const after = await stopFor(FREE_ORDER);
  eq('the next step is the review, not payment', after && after.step, 'review');
  const queued = await chrome.eval(`(function(){
    try { var q = JSON.parse(localStorage.getItem('hsfEventQueue_v1') || '{}');
      return (q.pending || []).concat(q.dead || []).filter(function (e) {
        return e.event_type === 'PAYMENT'; }).length; } catch (e) { return -1; } })()`);
  eq('no payment event exists for a delivery nobody paid for', queued, 0);
  eq('  and no payment method was ever recorded', after && after.payMethod ? after.payMethod : '', '');

  console.log('\n== what the Operator is told when he finishes ==');
  await chrome.eval(`(function(){
    var a = window.HSFApp; var sh = a.getShift();
    var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(FREE_ORDER)}; });
    s.result.reviewOutcome = 'ALREADY REVIEWED';
    s.flow.pulledAway = true;
    s.flow.step = 'complete';
    a.saveShift(); a.render(); return 1; })()`);
  await sleep(700);
  const fin = await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="finish-stop"]');
    if (!b) return 'NO_FINISH'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
  eq('he can finish the stop', fin, 'OK');
  await sleep(900);
  const msg = await chrome.eval(`(function(){
    try { var ob = JSON.parse(localStorage.getItem('hsf_driver_outbox_v1') || '[]');
      var c = ob.filter(function (e) { return e.type === 'COMPLETE'; }).pop();
      return c ? c.text : ''; } catch (e) { return ''; } })()`);
  ok('the COMPLETE message says NO PAYMENT DUE', /NO PAYMENT DUE/.test(String(msg)), msg);
  ok('  and never UNPAID', !/UNPAID/.test(String(msg)), msg);

  console.log('\n== the paid Junior is exactly as it was ==');
  eq('he can stand at the Junior’s last delivery step (showing the result)', await standAt(PAID_ORDER, 'final'), 'OK');
  await sleep(600);
  eq('he can move on', await chrome.eval(`(function(){ var b = document.querySelector('#actionbar [data-act="rd-shown"]'); if (!b) return 'NO'; b.click(); return 'OK'; })()`), 'OK');
  await sleep(700);
  const paidAfter = await stopFor(PAID_ORDER);
  /* The removal is conditional. A paid delivery still collects. */
  eq('a paid delivery still reaches the payment step', paidAfter && paidAfter.step, 'payment');
  const payScreen = await screenText();
  ok('  and it asks how they paid', /How did .+ pay\?/i.test(payScreen), payScreen.slice(0, 300));
  await chrome.screenshot('npd-2-paid-junior-payment-390');
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.message || e)));
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
