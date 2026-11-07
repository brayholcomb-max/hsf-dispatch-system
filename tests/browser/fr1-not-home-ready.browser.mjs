/* NOT HOME IS AN EXPECTATION, NOT PERMISSION TO TAKE THINGS AWAY
 * (FIELD RELIABILITY SPRINT 1, job C2).
 *
 * Owner rule: a customer marked "not home" (orders.expected_home = 'NO') can
 * still open the door. When they do, the driver must still have who they are,
 * a way to call or text them, the placement instructions and notes, the whole
 * payment workflow with its QR codes, the in-person review ask, and a normal
 * customer-present finish, without redoing anything already recorded.
 *
 * What this suite found before the fix: the absent branch showed no customer
 * card, no call or text, and no notes; the only way back to a normal delivery
 * was tapping the progress tab the driver was already on; and taking it wiped
 * the knock, call, text and video record and sent him back to Placement even
 * with the wood stacked. A stop he had marked MOVED ON stayed moved on with
 * the customer standing in the driveway.
 *
 * driver-redesign-1 (Driver 4.23.0, owner-approved design 2026-10-18): "Is the customer here?" is no longer its own
 * page; the agenda page (said at the door) has "<name> isn't here" as its second choice, which is the way into the
 * same absent routine. Payment shows the Venmo code one tap away (full screen). The "show the result" and "pull
 * away" pages are gone, so BACK from payment is the count and the review answer finishes the stop.
 *
 *   API=http://127.0.0.1:8793 node tests/browser/fr1-not-home-ready.browser.mjs
 */

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';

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
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 6271, count: 1 });

const dv = await api('/api/operator/drivers', { body: {
  display_name: 'ZZ NotHome Phone ' + stamp, phone: '(555) 071-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DID = dv.data && dv.data.driver_id;
const TOKEN = dv.data && dv.data.device_token;
ok('a paired phone exists', !!TOKEN, dv.status);
await api('/api/operator/trucks', { body: { driver_id: DID,
  truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 4,
  evidence_note: 'Not-home fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: DID, response: 'YES' } });

/* Two not-home customers, each with everything a driver would want if they
   came out: phone, placement, notes, a payment preference, a review ask.
   Distinct surnames (the tracker matcher treats a shared word as one person). */
const mk = (label, surname) => api('/api/operator/orders', { body: {
  source_type: 'MANUAL', source_key: 'fr1-nothome-' + label + '-' + stamp,
  customer_name: 'Pat ' + surname + ' ' + stamp, phone: '(555) 07' + (label === 'a' ? '2' : '3') + '-' + stamp.slice(-4),
  address: (label === 'a' ? '11' : '12') + ' Porch Light Rd, Canton', service: 'STACKED',
  requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(),
  expected_home: 'NO', placement_access: 'Left side of the garage, under the eave',
  notes: 'Side gate latch sticks. Dog is friendly.', payment_preference: 'VENMO', review_status: 'ASK',
  items: [{ package: 'JUNIOR', quantity: 1 }] } });
const a = await mk('a', 'Quillfeather');
const b = await mk('b', 'Brindlewood');
const A = a.data && a.data.order_id, B = b.data && b.data.order_id;
ok('two not-home orders exist', !!A && !!B, { a: a.data, b: b.data });

const approved = await approveDay((p, o = {}) => api(p, o), DAY);
ok('the day is approved and sent', approved.ok, { status: approved.status, data: approved.data });

const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

const stopFor = (orderId) => chrome.eval(`(function(){
  var sh = window.HSFApp.getShift();
  var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(orderId)}; });
  return s ? JSON.stringify({ id: s.id, step: s.flow.step, far: s.flow.far, present: s.flow.present,
    status: s.status, expectedHome: s.expectedHome, placement: s.placement, notes: s.notes, phone: s.phone,
    name: s.name, payMethodKnown: s.payMethodKnown, expectedAbsence: s.flow.expectedAbsence,
    infoSufficient: s.flow.infoSufficient, knocked: s.flow.knocked, absentTextSent: s.flow.absentTextSent,
    videoSent: s.flow.videoSent, payMethod: s.result.payMethod, issue: s.result.issue }) : 'null'; })()`)
  .then((t) => JSON.parse(String(t)));

/* Stand at a step as a driver who reached it would, on the given branch. */
const standAt = (orderId, step, present, extra) => chrome.eval(`(function(){
  var a = window.HSFApp; var sh = a.getShift();
  if (!sh.startedAt) sh.startedAt = Date.now();
  (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
  sh.startRouteSent = true; sh.truckConfirmed = true;
  var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(orderId)}; });
  if (!s) return 'NO_STOP';
  s.flow.parked = true; s.flow.cardReviewed = true; s.flow.enoughWood = true;
  s.flow.etaTextSent = true; s.flow.startedDriving = true;
  s.flow.arrivedAt = s.flow.arrivedAt || Date.now() - 900000;
  s.flow.serviceStartedAt = s.flow.serviceStartedAt || Date.now() - 900000;
  s.flow.present = ${JSON.stringify(present)};
  var x = ${JSON.stringify(extra || {})};
  Object.keys(x).forEach(function (k) {
    if (k === 'checks') Object.keys(x.checks).forEach(function (c) { s.flow.checks[c] = x.checks[c]; });
    else s.flow[k] = x[k];
  });
  s.flow.step = ${JSON.stringify(step)};
  a.saveShift();
  window.location.hash = '#/stop/' + s.id;
  a.render();
  return 'OK'; })()`);

const screen = () => chrome.eval(`(document.getElementById('main') || document.body).innerText`).then(String);
const tap = (sel) => chrome.eval(`(function(){ var b = document.querySelector(${JSON.stringify(sel)});
  if (!b) return 'MISSING'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const door = () => chrome.eval(`(function(){
  var p = document.querySelector('[data-door-ready]');
  if (!p) return JSON.stringify({ shown: false });
  var d = p.querySelector('details'); if (d) d.open = true;
  var tel = p.querySelector('a[href^="tel:"]'), sms = p.querySelector('a[href^="sms:"]');
  var here = p.querySelector('[data-act="customer-here"]');
  var r = here ? here.getBoundingClientRect() : null;
  return JSON.stringify({ shown: true, text: p.innerText,
    tel: tel ? tel.getAttribute('href') : '', sms: sms ? sms.getAttribute('href') : '',
    qr: !!p.querySelector('[data-act="qt-qrcodes"]'),
    here: !!here, hereVisible: !!r && r.width > 0 && r.height >= 40 });
})()`).then((t) => JSON.parse(String(t)));

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/');
  await sleep(900);
  await chrome.eval(`(function(){
    try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(TOKEN)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({
      deliveryDate: ${JSON.stringify(DAY)}, configured: true, settingsVersion: 3,
      driverName: 'ZZ NotHome Phone ' + ${JSON.stringify(stamp)}, loadLocation: 'The barn' }));
    return 1; })()`);
  await chrome.goto(API + '/?fr1nh=' + Date.now());
  await sleep(2200);
  /* Synced, not slept on: the route arrives when it arrives. */
  for (let i = 0; i < 8; i++) {
    await chrome.eval(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: true }); return 1; })()`);
    await sleep(2500);
    if (await stopFor(A)) break;
  }

  console.log('\n== the route carries the expectation, and everything else ==');
  const s0 = await stopFor(A);
  ok('the not-home stop is on the phone', !!s0, s0);
  if (!s0) throw new Error('no stop');
  eq('  marked Expected home: NO', s0.expectedHome, 'NO');
  ok('  with its phone, placement and notes', !!s0.phone && /garage/.test(s0.placement) && /gate/i.test(s0.notes), s0);

  console.log('\n== at the door the driver still answers for himself ==');
  eq('he stands at "Is the customer here?"', await standAt(A, 'presentQ', null), 'OK');
  await sleep(500);
  const q = await screen();
  /* driver-parity-1: the door page asks it (knock and say who you are, or "<name> isn't here"). */
  ok('the question is his, not pre-answered by the expectation: the door page with "isn\'t here" as the other answer',
     /Walk to the door/.test(q) && /may not be home/.test(q) &&
     (await chrome.eval(`!!document.querySelector('#actionbar [data-act="flow-present"][data-v="no"]')`)) === true, q.slice(0, 300));
  eq('  and presence is still undecided', (await stopFor(A)).present, null);
  await chrome.screenshot('fr1-nothome-1-presentq-390');

  console.log('\n== nobody answers: the absent routine, with the card one tap away ==');
  eq('he taps NO', await tap('[data-act="flow-present"][data-v="no"]'), 'OK');
  await sleep(500);
  let d = await door();
  ok('a "customer came to the door" panel is on the absent screen', d.shown && d.here && d.hereVisible, d);
  ok('  it names the customer and the address', d.shown && /Quillfeather/.test(d.text) && /Porch Light/.test(d.text), d.text);
  ok('  it can call them', /^tel:\d{7,}/.test(d.tel || ''), d);
  ok('  and text them', /^sms:\d{7,}/.test(d.sms || ''), d);
  ok('  it carries placement and notes', /garage/.test(d.text) && /gate latch/i.test(d.text), d.text);
  /* The amount due and the payment row. (The Operator's payment PREFERENCE
     does not reach the phone's route at all today, on either branch; that is
     a separate gap, noted in the FR1 hand-off, not a not-home one.) */
  ok('  and the money: amount due and the payment row', /\$\d/.test(d.text) && /Payment if known/.test(d.text), d.text);
  ok('  and the QR codes', d.qr, d);
  await chrome.screenshot('fr1-nothome-2-absent-door-390');

  eq('it was a planned absence', await tap('[data-act="absent-expected"][data-v="yes"]'), 'OK');
  await sleep(400);
  const planned = await screen();
  ok('the planned-absence screen shows placement AND notes', /garage/.test(planned) && /gate latch/i.test(planned), planned.slice(0, 500));
  ok('  and the door panel is still there', (await door()).here);
  eq('placement is enough', await tap('[data-act="absent-info"][data-v="yes"]'), 'OK');
  await sleep(300);
  eq('he continues to the delivery', await tap('[data-act="step-next"]'), 'OK');
  await sleep(400);
  const s1 = await stopFor(A);
  eq('he is counting, on the absent branch', s1.step + '/' + s1.present, 'count/false');
  ok('  and the door panel follows him', (await door()).here);

  console.log('\n== nobody home: the completion photo is still the proof ==');
  /* driver-redesign-1 dropped the completion photo for a customer who is home (they saw the wood go down); with
     nobody home the photo of the stacked wood is HSF's proof, so the not-home path still requires it. */
  eq('he stands at the absent video, video sent', await standAt(A, 'video', false,
    { checks: { delivered: true, neat: true }, videoSent: true }), 'OK');
  await chrome.eval(`(function(){ var a = window.HSFApp; var s = a.getShift().stops.find(function (x) { return x.sharedOrderId === ${JSON.stringify(A)}; });
    (window.HSF.VIDEO_STEPS || []).forEach(function (v) { s.flow.videoChecks[v.id] = true; });
    s.flow.checks.photo = false; s.flow.photoSent = false; a.saveShift(); a.render(); return 1; })()`);
  await sleep(400);
  const vid = await screen();
  ok('the not-home page asks for the completion photo', /COMPLETION PHOTO TAKEN AND TEXTED/i.test(vid), vid.slice(0, 500));
  const blocked = await chrome.eval(`(function(){ var b = document.querySelector('#actionbar .btn--primary'); var w = document.querySelector('#actionbar .rd-why');
    return b ? (b.disabled ? 'OFF ' : 'ON ') + b.innerText.trim() + (w ? ' / ' + w.textContent.trim() : '') : ''; })()`);
  /* driver-walkthrough-fixes-1: the grey button names its action and says why under it. */
  eq('  and he cannot move on without it', blocked, 'OFF Done, next / Take the completion photo first.');
  eq('he takes it and texts it', await tap('[data-act="flow-photo"][data-v="sent"]'), 'OK');
  await sleep(400);
  const open = await chrome.eval(`(function(){ var b = document.querySelector('#actionbar .btn--primary'); return b ? (b.disabled ? 'OFF ' : 'ON ') + b.innerText.trim() : ''; })()`);
  eq('  then he can', open, 'ON Done, next');
  ok('  and the photo is recorded on the stop', await chrome.eval(`(function(){ var s = window.HSFApp.getShift().stops.find(function (x) { return x.sharedOrderId === ${JSON.stringify(A)}; });
    return !!(s.flow.checks.photo && s.flow.photoSent); })()`));

  console.log('\n== payment is never taken away from a not-home stop ==');
  eq('he stands at payment on the absent branch', await standAt(A, 'payment', false,
    { checks: { delivered: true, neat: true, cleanup: true, photo: true }, videoSent: true, photoSent: true }), 'OK');
  await sleep(400);
  /* Owner round 2: the order says Venmo, so the Venmo code is up at once, full screen, for the customer. */
  ok('the order says Venmo: its code is up at once, full screen', await chrome.eval(`!!document.querySelector('[data-pay-code="VENMO"] img.paycode-qr')`));
  eq('  "Paying another way?"', await tap('[data-act="pay-method-change"]'), 'OK');
  await sleep(400);
  const pay = await screen();
  ok('it asks how they paid', /How did .+ pay\?|Or, if .+ paid:/i.test(pay), pay.slice(0, 300));
  for (const m of ['CASH', 'CHECK', 'VENMO', 'ZELLE']) ok('  ' + m + ' is offered', new RegExp('\\b' + m + '\\b', 'i').test(pay));
  eq('he picks VENMO', await tap('[data-act="pay-method"][data-v="VENMO"]'), 'OK');
  await sleep(400);
  const qr = await chrome.eval(`(function(){ var i = document.querySelector('[data-pay-code] img[src*="qr-venmo"]');
    if (!i) return false; var r = i.getBoundingClientRect(); return r.width > 80; })()`);
  ok('  and the Venmo QR is on screen at once to hand over', qr === true);
  eq('  Paid, continue', await tap('[data-act="pay-code-paid"]'), 'OK');
  await sleep(300);
  await chrome.screenshot('fr1-nothome-3-absent-payment-390');

  console.log('\n== the customer opens the door ==');
  eq('he taps THE CUSTOMER IS HERE', await tap('[data-act="customer-here"]'), 'OK');
  await sleep(500);
  const s2 = await stopFor(A);
  eq('the stop is now customer-present', s2.present, true);
  eq('  and he is still on payment, not sent back to the start', s2.step, 'payment');
  ok('  and the absent record was kept (planned absence, placement ok)',
     s2.expectedAbsence === true && s2.infoSufficient === true, s2);
  ok('  and the door panel is gone', !(await door()).shown);
  /* The customer-present steps are really there: BACK from payment is
     "show the customer the result" (driver-parity-1), and doing it brings him straight back. */
  eq('BACK from payment', await tap('#backBtn'), 'OK');
  await sleep(300);
  eq('  is the customer-present "show them the result" page', (await stopFor(A)).step, 'final');
  eq('  he shows them', await tap('#actionbar [data-act="rd-shown"]'), 'OK');
  await sleep(300);
  eq('  and is back at payment', (await stopFor(A)).step, 'payment');
  /* driver-walkthrough-fixes-1: a picked method folds to one line; Change brings the choices back. */
  eq('he changes Venmo', await tap('[data-act="pay-method-change"]'), 'OK');
  await sleep(300);
  eq('he records cash in hand', await tap('[data-act="pay-method"][data-v="CASH"]'), 'OK');
  await sleep(300);
  /* driver-walkthrough-fixes-1: and the amount he has, one tap. */
  eq('  "I have the $..."', await tap('[data-act="rd-pay-exact"]'), 'OK');
  await sleep(300);
  eq('and continues', await tap('#actionbar [data-act="step-next"]'), 'OK');
  await sleep(400);
  eq('the review step comes next', (await stopFor(A)).step, 'review');
  const rv = await screen();
  ok('the review ask is the in-person one', /leave a review today\?/.test(rv), rv.slice(0, 600));
  await chrome.screenshot('fr1-nothome-4-present-review-390');
  eq('"I asked"', await tap('#actionbar .btn--primary[data-act="rd-review"]'), 'OK');
  await sleep(400);
  eq('  what happened: they scanned the code', await tap('.rd-choice[data-act="review-agreed"][data-v="scanned"]'), 'OK');
  await sleep(400);
  eq('  the referral question, at the end of the review step: no', await tap('#actionbar [data-act="rd-referral"][data-v="no"]'), 'OK');
  await sleep(400);
  eq('  pull away', await tap('#actionbar [data-act="flow-pulledaway"]'), 'OK');
  await sleep(300);
  const fin = await tap('#actionbar [data-act="finish-stop"]');
  eq('Finish the stop finishes it as a normal delivery', fin, 'OK');
  await sleep(900);
  const s3 = await stopFor(A);
  eq('  the stop is COMPLETE', s3.status, 'COMPLETE');
  eq('  paid in CASH', s3.payMethod, 'CASH');
  const msg = await chrome.eval(`(function(){
    try { var ob = JSON.parse(localStorage.getItem('hsf_driver_outbox_v1') || '[]');
      var c = ob.filter(function (e) { return e.type === 'COMPLETE' && /Quillfeather/.test(e.text); }).pop();
      return c ? c.text : ''; } catch (e) { return ''; } })()`);
  ok('  and the COMPLETE message says CASH and ASKED', /CASH/.test(String(msg)) && /ASKED/.test(String(msg)), msg);
  await chrome.screenshot('fr1-nothome-5-complete-390');

  console.log('\n== moved on, then the customer pulls into the driveway ==');
  eq('second stop: absent, not enough information', await standAt(B, 'absent', false,
    { expectedAbsence: false, infoSufficient: false, absentTextSent: true, knocked: true, calledOnce: true }), 'OK');
  await sleep(400);
  eq('he marks it moved on', await tap('[data-act="absent-moveon"]'), 'OK');
  await sleep(300);
  eq('  and confirms', await tap('[data-modal="confirm"]'), 'OK');
  await sleep(500);
  eq('it is moved on', (await stopFor(B)).status, 'SKIPPED');
  await chrome.eval(`(function(){ var s = window.HSFApp.getShift().stops.find(function (x) {
    return x.sharedOrderId === ${JSON.stringify(B)}; }); window.location.hash = '#/stop/' + s.id;
    window.HSFApp.render(); return 1; })()`);
  await sleep(500);
  d = await door();
  ok('the moved-on stop still offers THE CUSTOMER IS HERE', d.here, d);
  eq('he taps it', await tap('[data-act="customer-here"]'), 'OK');
  await sleep(500);
  const s4 = await stopFor(B);
  eq('  the stop is live again', s4.status, 'PENDING');
  /* release-c-1 (owner 2026-10-16): "the agenda is said as soon as they walk up to the door, the first time they see the
     customer" -- its own step, first. driver-redesign-1 (owner-approved design): then the moisture test, then placement. */
  eq('  on the customer-present branch at the agenda (the first time he sees the customer)', s4.present + '/' + s4.step, 'true/agenda');
  ok('  the knock and the text stay on the record', s4.knocked === true && s4.absentTextSent === true, s4);
  ok('  and the moved-on reason is gone from the issue', !/insufficient placement/i.test(String(s4.issue || '')), s4);
  const pl = await screen();
  /* Owner round 2: one question, "Did you say it?", with the agenda one tap away for a driver who never saw the door page. */
  ok('  the agenda is what he says first', /Did you say it\?/.test(pl), pl.slice(0, 400));
  await tap('#actionbar [data-act="agenda-said"][data-v="yes"]');
  await sleep(400);
  eq('  Yes: the moisture test (design order), then placement', (await stopFor(B)).step, 'moisture');
  await chrome.screenshot('fr1-nothome-6-movedon-back-390');

  console.log('\n== back and forth at the door loses nothing ==');
  /* driver-parity-1: the question is the door page ("<name> answered" or "<name> isn't here"). */
  eq('he goes back to the question', await standAt(B, 'door', true), 'OK');
  await sleep(300);
  eq('the customer went back inside: NO', await tap('[data-act="flow-present"][data-v="no"]'), 'OK');
  await sleep(300);
  await tap('[data-modal="confirm"]');
  await sleep(400);
  const s5 = await stopFor(B);
  ok('  the absent answers are still there (resolved, not restarted)', s5.present === false && s5.knocked === true && s5.absentTextSent === true, s5);
  eq('and out again: THE CUSTOMER IS HERE', await standAt(B, 'presentQ', false), 'OK');
  await sleep(300);
  await tap('[data-act="customer-here"]');
  await sleep(300);
  await tap('[data-modal="confirm"]');
  await sleep(400);
  const s6 = await stopFor(B);
  ok('  present again, record intact', s6.present === true && s6.knocked === true && s6.absentTextSent === true, s6);

  console.log('\n== mid-video: the customer comes out ==');
  eq('first stop reset to the absent video', await chrome.eval(`(function(){
    var sh = window.HSFApp.getShift(); var s = sh.stops.find(function (x) { return x.sharedOrderId === ${JSON.stringify(B)}; });
    s.flow.present = false; s.flow.checks.photo = true; s.flow.step = 'video';
    window.HSFApp.saveShift(); window.location.hash = '#/stop/' + s.id; window.HSFApp.render(); return 'OK'; })()`), 'OK');
  await sleep(400);
  eq('he taps THE CUSTOMER IS HERE', await tap('[data-act="customer-here"]'), 'OK');
  await sleep(400);
  eq('  he lands on the count (the count was never confirmed on this stop)', (await stopFor(B)).step, 'count');
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.stack || e)));
} finally {
  chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
