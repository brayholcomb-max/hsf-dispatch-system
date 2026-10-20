/* ONE ORDER, TWO TRIPS, ON THE SCREENS (order-split-trips-1, 2026-10-16).
 *
 * Saturday 10/17: Tobin's truck carries 2.24 Junior-equivalents and Raymond ordered three Juniors.
 * The backend suite (order-split-trips) proves the plan, the approval, the money and the ledger.
 * This proves what the two people actually read:
 *
 *   OPERATOR  the day's route shows Raymond twice — "Trip 1 of 2 · 2× Junior" and "Trip 2 of 2 ·
 *             1× Junior" — on one driver, and the earlier trip says payment is on the last trip.
 *   DRIVER    the phone has both trips as separate stops (route sync used to key a stop by order,
 *             so the second trip overwrote the first). Trip 1 says TRIP 1 OF 2, has NO payment step
 *             and says the $885 is collected on the last trip; trip 2 still asks how they paid.
 *
 * Fails before this pass: the plan leaves Raymond unassigned, so neither screen has him at all.
 *
 *     node tests/browser/order-split-trips.browser.mjs */

import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 500) : '')); }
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
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 11021, count: 1 });

const dv = await api('/api/operator/drivers', { body: {
  display_name: 'ZZ Trips Tobin ' + stamp, phone: '(555) 014-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DID = dv.data && dv.data.driver_id;
const TOKEN = dv.data && dv.data.device_token;
ok('a paired phone exists', !!TOKEN, dv.status);
await api('/api/operator/trucks', { body: { driver_id: DID,
  truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 2.24,
  evidence_note: 'Order split fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: DID, response: 'YES', requested_start: '06:45' } });

const made = await api('/api/operator/orders', { body: {
  source_type: 'MANUAL', source_key: 'trips-phone-' + stamp,
  customer_name: 'ZZ Raymond Tripcase' + stamp.slice(-4), phone: '(555) 015-' + stamp.slice(-4),
  address: '3 Tripcase Way, Cumming', service: 'STACKED', payment_preference: 'CASH',
  requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(),
  time_window: 'before 10:00am', time_commitment: 'before 10:00am',
  items: [{ package: 'JUNIOR', quantity: 3 }] } });
const ORDER = made.data && made.data.order_id;
ok('a 3-Junior order is on the day', !!ORDER, made.data);

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (expr) => chrome.eval(expr);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await sleep(300);
  }
  return false;
}
const click = (sel) => js(`(function(){var b=document.querySelector(${JSON.stringify(sel)});if(!b||b.disabled)return false;b.click();return true;})()`);
const screenText = () => js(`(function(){ var m = document.getElementById('main') || document.body; return m.innerText; })()`).then(String);

try {
  /* ---------------------------------------------------------------- OPERATOR */
  console.log('\n== the Operator sees two trips on one driver ==');
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await sleep(1800);
  await js(`(function(){
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return new Promise(function(r){setTimeout(function(){r('PIN')},2200)})}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      document.getElementById('deviceLabel').value='Trips '+Date.now();
      document.getElementById('newPin').value='3131';document.getElementById('secretInput').value=${JSON.stringify(OP)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){setTimeout(function(){r('ENROLLED')},3200)})}
    return 'OPEN';})()`);
  await sleep(800);
  await js(`(function(){var s=document.querySelector('[data-act="close-review"]');if(s)s.click();return 1;})()`);
  await sleep(300);
  await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s){s.click();return 1}
    var h=document.querySelector('.tab[data-screen="today"]');if(h)h.click();return 2;})()`);
  await sleep(2200);
  await waitFor(`document.querySelector('[data-act="stage-go"]')`, 20000);
  await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s)s.click();return 1;})()`);
  await waitFor(`document.getElementById('routeDate')`, 10000);
  await js(`(function(){var d=document.getElementById('routeDate');d.value=${JSON.stringify(DAY)};d.dispatchEvent(new Event('change'));return 1;})()`);
  const opened = await waitFor(`document.getElementById('planRegion') && document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(DAY)} && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big')`, 30000);
  ok('the day opens', opened);
  await click('[data-act="open-review"]');
  const routed = await waitFor(`document.querySelectorAll('.route[data-route=${JSON.stringify(DID)}] .ev--stop').length >= 2`, 30000);
  ok('the route is on screen', routed);
  const rows = await js(`JSON.stringify([].slice.call(document.querySelectorAll('.route[data-route=${JSON.stringify(DID)}] .ev--stop')).map(function(r){
    return { id: r.getAttribute('data-stop'), text: (r.textContent || '').replace(/\\s+/g, ' ').trim() }; }))`).then((t) => JSON.parse(String(t || '[]')));
  const trips = rows.filter((r) => r.id === ORDER);
  eq('Raymond is on the route twice, both on this driver', trips.length, 2);
  ok('the first says "Trip 1 of 2 · 2× Junior"', trips[0] && /Trip 1 of 2 · 2× Junior/.test(trips[0].text), trips);
  ok('  and that payment is on the last trip', trips[0] && /payment on the last trip/.test(trips[0].text), trips[0]);
  ok('the second says "Trip 2 of 2 · 1× Junior"', trips[1] && /Trip 2 of 2 · 1× Junior/.test(trips[1].text), trips);
  ok('  and does not say payment is elsewhere', trips[1] && !/payment on the last trip|NO PAYMENT DUE/.test(trips[1].text), trips[1]);
  await chrome.screenshot('split-1-operator-route-390');

  const approved = await approveDay((p, o = {}) => api(p, o), DAY);
  ok('the day is approved and sent', approved.ok, { status: approved.status, data: approved.data });

  /* ---------------------------------------------------------------- DRIVER */
  console.log('\n== the phone has both trips ==');
  await chrome.goto(API + '/');
  await sleep(900);
  await js(`(function(){
    try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(TOKEN)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({
      deliveryDate: ${JSON.stringify(DAY)}, configured: true, settingsVersion: 3,
      driverName: 'ZZ Trips Tobin ' + ${JSON.stringify(stamp)}, loadLocation: 'The barn' }));
    return 1; })()`);
  await chrome.goto(API + '/?trips=' + Date.now());
  await sleep(2200);
  await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: true }); return 1; })()`);
  await waitFor(`(window.HSFApp.getShift().stops || []).length >= 2`, 20000);

  const stops = await js(`JSON.stringify((window.HSFApp.getShift().stops || []).filter(function (x) {
    return x.sharedOrderId === ${JSON.stringify(ORDER)}; }).map(function (s) {
      return { id: s.id, visit: s.visit, obligation: s.paymentObligation, amountDue: s.amountDue }; }))`)
    .then((t) => JSON.parse(String(t || '[]')));
  eq('two stops for Raymond on the phone (the second trip did not overwrite the first)', stops.length, 2);
  ok('trip 1 of 2 owes nothing on this trip', stops[0] && stops[0].visit && stops[0].visit.index === 1 &&
    stops[0].obligation === 'NO_PAYMENT_DUE', stops[0]);
  ok('trip 2 of 2 collects $885', stops[1] && stops[1].visit && stops[1].visit.final === true &&
    stops[1].obligation === 'PAYMENT_DUE' && stops[1].amountDue === '885.00', stops[1]);

  console.log('\n== the route list names the trips ==');
  await js(`(function(){ window.location.hash = '#/stops'; window.HSFApp.render(); return 1; })()`);
  await sleep(900);
  const list = await screenText();
  ok('the list shows Trip 1 of 2 and Trip 2 of 2', /Trip 1 of 2/.test(list) && /Trip 2 of 2/.test(list), list.slice(0, 800));
  await chrome.screenshot('split-0-driver-list-390');

  const standAt = (localId, step) => js(`(function(){
    var a = window.HSFApp; var sh = a.getShift();
    if (!sh.startedAt) sh.startedAt = Date.now();
    (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
    sh.startRouteSent = true; sh.truckConfirmed = true;
    var s = (sh.stops || []).find(function (x) { return x.id === ${JSON.stringify(localId)}; });
    if (!s) return 'NO_STOP';
    s.flow.parked = true; s.flow.present = true; s.flow.cardReviewed = true; s.flow.enoughWood = true;
    s.flow.etaTextSent = true; s.flow.startedDriving = true;
    s.flow.arrivedAt = Date.now() - 900000; s.flow.serviceStartedAt = Date.now() - 900000;
    ['placement','agenda','moisture','delivered','neat','cleanup','photo','shown']
      .forEach(function (k) { s.flow.checks[k] = true; });
    s.flow.visual = { 0: 'MATCHES' }; s.flow.photoSent = true;
    s.flow.step = ${JSON.stringify(step)};
    a.saveShift();
    window.location.hash = '#/stop/' + s.id;
    a.render();
    return 'OK'; })()`);
  const tapNext = () => js(`(function(){
    var b = document.querySelector('[data-act="step-next"]');
    if (!b) return 'NO_NEXT'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
  const stepOf = (localId) => js(`(function(){ var s = (window.HSFApp.getShift().stops || []).find(function (x) {
    return x.id === ${JSON.stringify(localId)}; }); return s && s.flow ? s.flow.step : null; })()`);

  console.log('\n== trip 1: what Tobin reads, and no payment step ==');
  /* driver-redesign-1: what he reads before he starts is the stop's first page (drive there). */
  eq('he can stand at trip 1', stops[0] ? await standAt(stops[0].id, 'navigate') : 'NO_STOP', 'OK');
  await sleep(800);
  const card1 = await screenText();
  ok('the stop says TRIP 1 OF 2', /TRIP 1 OF 2/i.test(card1), card1.slice(0, 500));
  ok('  and to bring 2 Juniors this trip', /2× Junior|2 Juniors/.test(card1), card1.slice(0, 500));
  ok('  and that the $885 is collected on the last trip', /No payment this trip/.test(card1) && /\$885\.00\) is on the last trip/.test(card1), card1.slice(0, 600));
  ok('  and never asks how they paid', !/How did .* pay/i.test(card1));
  /* driver-parity-1: drive (with the arrival-time text), door, agenda, moisture, placement, count, photo match, after
     photo, show the result, "No payment this trip.", the thank-you page: eleven, and still no payment or review. */
  eq('  eleven pages on trip 1: no payment choice and no review (the review is on the last trip)', await js(`(document.querySelector('[data-step-label]') || {}).getAttribute ? document.querySelector('[data-step-label]').getAttribute('data-step-label') : null`), '1/11');
  await chrome.screenshot('split-2-driver-trip1-390');
  eq('trip 1: from the last delivery step (showing the result)', stops[0] ? await standAt(stops[0].id, 'final') : 'NO_STOP', 'OK');
  await sleep(600);
  eq('  he can move on', await js(`(function(){ var b = document.querySelector('#actionbar [data-act="rd-shown"]'); if (!b) return 'NO'; b.click(); return 'OK'; })()`), 'OK');
  await sleep(700);
  /* release-c-1 (owner 2026-10-16): the review is asked on the LAST trip only, so trip 1 has no review step either. */
  eq('  and the next page is "No payment this trip.", the last one: no payment and no review on trip 1',
    [stops[0] ? await stepOf(stops[0].id) : null, await js(`(document.querySelector('#actionbar .btn--primary') || {}).getAttribute('data-act')`)].join('/'), 'nopay/step-next');

  console.log('\n== trip 2: the payment is here ==');
  eq('he can stand at trip 2', stops[1] ? await standAt(stops[1].id, 'navigate') : 'NO_STOP', 'OK');
  await sleep(800);
  const card2 = await screenText();
  ok('the stop says TRIP 2 OF 2', /TRIP 2 OF 2/i.test(card2), card2.slice(0, 500));
  await chrome.screenshot('split-3-driver-trip2-390');
  eq('trip 2: from the last delivery step (showing the result)', stops[1] ? await standAt(stops[1].id, 'final') : 'NO_STOP', 'OK');
  await sleep(600);
  eq('  he can move on', await js(`(function(){ var b = document.querySelector('#actionbar [data-act="rd-shown"]'); if (!b) return 'NO'; b.click(); return 'OK'; })()`), 'OK');
  await sleep(700);
  eq('  and the next step is payment', stops[1] ? await stepOf(stops[1].id) : null, 'payment');
  const pay2 = await screenText();
  ok('  which asks how they paid', /How did .+ pay\?/i.test(pay2), pay2.slice(0, 300));
  ok('  and shows $885 due', /\$885\.00/.test(pay2), pay2.slice(0, 300));
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.message || e)));
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
