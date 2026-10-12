/* A STOP HSF FINISHED NEVER SAYS "UNPAID" ON A PHONE THAT DID NOT FINISH IT (4.20.5, livefix-2)
 *
 * livefix-2 4.20.3 made a stop the server says is COMPLETE stay Done when the route is downloaded again. But the
 * finished-stop screen and the COMPLETE text read LOCAL state: `s.result.payMethod || 'UNPAID'`. A stop finished
 * on the server (re-download, reinstall, a second phone) has no local payment method, so the driver was shown
 * "Payment: UNPAID $295.00" for a stop that was paid, and could try to collect again.
 *
 * On the real app, with the real route from the real server:
 *   - a stop HSF recorded as paid shows what HSF recorded (CASH), never UNPAID
 *   - a stop HSF finished with no payment row shows "Recorded by HSF" and no payment line at all
 *   - a stop THIS driver finished and marked UNPAID on this phone still shows UNPAID
 *   - none of the taps on a server-done stop creates an Outbox message (COMPLETE, CORRECTION) or reopens it
 *
 *     node tests/browser/server-done-no-unpaid.browser.mjs */

import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = join(dirname(fileURLToPath(import.meta.url)), 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const api = async (path, opts = {}) => {
  let last = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const res = await fetch(API + path, {
        method: opts.method || (opts.body ? 'POST' : 'GET'),
        headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
      const text = await res.text();
      let data = null; try { data = JSON.parse(text); } catch (e) { data = null; }
      if (data) return { status: res.status, data };
      last = { status: res.status, data: null };
    } catch (e) { last = { status: 0, data: null, error: e.message }; }
    await wait(1200);
  }
  return last || { status: 0, data: null };
};

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome/Chromium found.');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 4205, count: 1 });

try {
  const dv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ Serverdone ' + stamp, phone: '(555) 420-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const DID = dv.data && dv.data.driver_id, TOKEN = dv.data && dv.data.device_token;
  ok('a paired phone exists', !!TOKEN, dv.status);
  await api('/api/operator/trucks', { body: { driver_id: DID, truck_type: 'PICKUP', truck_size: 'HALF_TON',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4,
    evidence_note: 'Server-done fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: DID, response: 'YES' } });

  const orderIds = [];
  for (let i = 0; i < 3; i++) {
    const r = await api('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'sdnu-' + stamp + '-' + i,
      customer_name: 'ZZ Serverdone Cust ' + i + ' ' + stamp,
      phone: '(555) 42' + i + '-' + stamp.slice(-4), address: (i + 1) + ' Recorded Way, Cumming',
      service: 'STACKED', requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    if (r.data && r.data.order_id) {
      orderIds.push(r.data.order_id);
      await api('/api/operator/assign', { body: { order_id: r.data.order_id, driver_id: DID, date: DAY } });
    }
  }
  eq('three customers are assigned', orderIds.length, 3);

  const offered = await api('/api/operator/plan?date=' + DAY);
  const approved = await api('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'sdnu-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  eq('the day approves', approved.status, 200);

  const routes0 = await api('/api/operator/routes?date=' + DAY);
  const routeId = ((routes0.data && routes0.data.routes) || []).find((r) => r.driver_id === DID).id;
  const serverStops = ((await api('/api/operator/routes/' + routeId)).data || {}).stops || [];
  eq('the route has three stops', serverStops.length, 3);

  let dep = await api('/api/driver/readiness', { token: TOKEN, body: { date: DAY, action: 'DEPART', route_id: routeId } });
  for (const m of ((dep.data && dep.data.error && dep.data.error.missing) || [])) {
    await api('/api/driver/readiness', { token: TOKEN, body: { date: DAY, item_key: m.key, state: 'CONFIRMED',
      phase: 'DEPARTURE', route_id: routeId, write_key: 'sdnu-' + stamp + '-rdy-' + m.key } });
  }
  dep = await api('/api/driver/readiness', { token: TOKEN, body: { date: DAY, action: 'DEPART', route_id: routeId } });
  eq('the driver left the barn', dep.status, 200);

  /* Stop 0: delivered and PAID in cash (the phone that did it is gone). Stop 1: done, no payment row at all.
     Stop 2: left to do; the test finishes it on the phone itself, UNPAID. */
  const ev = (i, type, payload, suffix) => api('/api/driver/events', { token: TOKEN, body: {
    route_stop_id: serverStops[i].id, event_type: type, event_id: 'sdnu-' + stamp + '-' + i + '-' + (suffix || type),
    client_created_at: new Date().toISOString(), payload: payload || {} } });
  for (const i of [0, 1]) for (const t of ['ETA_SENT', 'STARTED_DRIVING', 'PARKED', 'DELIVERED']) await ev(i, t);
  await ev(0, 'PAYMENT', { method: 'CASH', verified_amount_cents: 29500 });
  const done0 = await ev(0, 'COMPLETE');
  const done1 = await ev(1, 'COMPLETE');
  ok('the server finished two stops', done0.status === 200 && done1.status === 200, [done0.status, done1.status]);

  /* ------------------------------------------------ a phone that downloads the route afresh */
  await chrome.goto(API + '/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/');
  await wait(1200);
  await chrome.eval(`(function(){
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(TOKEN)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, settingsVersion: 3,
      driverName: 'ZZ Serverdone', deliveryDate: ${JSON.stringify(DAY)}, loadLocation: 'The barn' }));
    return 1; })()`);
  await chrome.goto(API + '/?date=' + DAY);
  await wait(2500);
  await chrome.eval(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: true }); return 1; })()`);
  await wait(4000);
  await chrome.setViewport(390, 844);

  const stopOf = (stopId) => chrome.eval(`(function(){
    var sh = window.HSFApp.getShift();
    var s = (sh.stops || []).find(function (x) { return x.sharedStopId === ${JSON.stringify(stopId)}; });
    return s ? JSON.stringify({ id: s.id, status: s.status, serverDone: !!s.serverDone, serverPay: s.serverPay,
      payMethod: s.result && s.result.payMethod, reopened: !!s.reopened }) : 'null'; })()`).then((t) => JSON.parse(String(t)));
  const A = await stopOf(serverStops[0].id), B = await stopOf(serverStops[1].id), C = await stopOf(serverStops[2].id);
  ok('all three stops reached the phone', !!A && !!B && !!C, [A, B, C]);
  eq('the paid stop is Done', A && A.status, 'COMPLETE');
  eq('  and is marked as the server’s record', A && A.serverDone, true);
  ok('  carrying the payment HSF recorded', A && A.serverPay && A.serverPay.method === 'CASH' && A.serverPay.cents === 29500, A);
  eq('  and the phone has no payment method of its own for it', A && A.payMethod, '');
  eq('the stop with no payment row is Done', B && B.status, 'COMPLETE');
  eq('  with no payment on it', B && B.serverPay, null);
  eq('the third stop is still to do', C && C.status, 'PENDING');

  /* The driver finishes the third on this phone and marks it UNPAID. */
  await chrome.eval(`(function(){
    var a = window.HSFApp, sh = a.getShift();
    var s = sh.stops.find(function (x) { return x.id === ${JSON.stringify(C.id)}; });
    s.status = 'COMPLETE'; s.result.payMethod = 'UNPAID'; s.result.amountCollected = '';
    s.result.completedAt = Date.now(); s.result.reviewOutcome = 'NOT ASKED';
    a.saveShift(); return 1; })()`);

  const screen = async (id) => {
    await chrome.eval(`(function(){ window.location.hash = '#/stop/' + ${JSON.stringify(id)}; window.HSFApp.render(); return 1; })()`);
    await wait(700);
    return String(await chrome.eval(`(function(){ var m = document.getElementById('main') || document.body; return m.innerText; })()`));
  };

  console.log('\n== the paid stop, downloaded again ==');
  const tA = await screen(A.id);
  ok('it says Done, recorded by HSF', /Recorded by HSF/i.test(tA), tA.slice(0, 300));
  ok('it shows the payment HSF recorded: CASH $295.00', /CASH \$295\.00/.test(tA), tA.slice(0, 400));
  ok('it NEVER says UNPAID', !/UNPAID/i.test(tA), tA.slice(0, 400));
  ok('it offers no COMPLETE message to copy or share', await chrome.eval(`!document.querySelector('[data-act="complete-copy"],[data-act="complete-share"]')`));
  ok('it offers no payment correction', await chrome.eval(`!document.querySelector('[data-act="reopen-stop"]')`));
  await chrome.screenshot('server-done-1-paid-390');

  console.log('\n== a phone that laid this stop down on 4.20.3 / 4.20.4 (no serverDone, no serverPay) ==');
  await chrome.eval(`(function(){ var s = window.HSFApp.getShift().stops.find(function (x) { return x.id === ${JSON.stringify(A.id)}; });
    delete s.serverDone; delete s.serverPay; window.HSFApp.saveShift(); return 1; })()`);
  const tOld = await screen(A.id);
  ok('it still says Done, recorded by HSF', /Recorded by HSF/i.test(tOld), tOld.slice(0, 300));
  ok('it NEVER says UNPAID', !/UNPAID/i.test(tOld), tOld.slice(0, 400));
  await chrome.eval(`(function(){ var s = window.HSFApp.getShift().stops.find(function (x) { return x.id === ${JSON.stringify(A.id)}; });
    s.serverDone = true; s.serverPay = { method: 'CASH', cents: 29500 }; window.HSFApp.saveShift(); return 1; })()`);

  console.log('\n== the stop HSF finished with no payment on record ==');
  const tB = await screen(B.id);
  ok('it says Done, recorded by HSF', /Recorded by HSF/i.test(tB), tB.slice(0, 300));
  ok('it NEVER says UNPAID', !/UNPAID/i.test(tB), tB.slice(0, 400));
  ok('and prints no payment line at all', !/Payment/i.test(tB), tB.slice(0, 400));
  await chrome.screenshot('server-done-2-no-payment-390');

  console.log('\n== the stop this driver marked UNPAID on this phone ==');
  const tC = await screen(C.id);
  ok('it still shows UNPAID $295.00', /UNPAID \$295\.00/.test(tC), tC.slice(0, 500));
  ok('  and still offers the COMPLETE message', await chrome.eval(`!!document.querySelector('[data-act="complete-copy"]')`));
  await chrome.screenshot('server-done-3-local-unpaid-390');

  console.log('\n== no tap on a server-done stop makes a message ==');
  const press = (act, id, extra) => chrome.eval(`(function(){
    var b = document.createElement('button'); b.setAttribute('data-act', ${JSON.stringify(act)});
    b.setAttribute('data-id', ${JSON.stringify(id)}); ${extra ? `b.setAttribute('data-step', ${JSON.stringify(extra)});` : ''}
    document.body.appendChild(b); b.click(); b.remove(); return 1; })()`);
  const outboxCount = () => chrome.eval(`(function(){
    try { var ob = JSON.parse(localStorage.getItem('hsf_driver_outbox_v1') || '[]');
      return JSON.stringify(ob.filter(function (e) { return e.stopId === ${JSON.stringify(A.id)} || e.stopId === ${JSON.stringify(B.id)}
        || e.stopId === ${JSON.stringify(A.id + ':corr')} || e.stopId === ${JSON.stringify(B.id + ':corr')}; })
        .map(function (e) { return e.type; })); } catch (e) { return 'ERR'; } })()`).then((t) => JSON.parse(String(t)));
  for (const id of [A.id, B.id]) {
    for (const act of ['complete-copy', 'complete-share', 'finish-stop', 'correction-review']) await press(act, id);
    await press('reopen-stop', id, 'payment');
    await wait(300);
  }
  eq('the Outbox holds no message for either stop', JSON.stringify(await outboxCount()), '[]');
  const after = [await stopOf(serverStops[0].id), await stopOf(serverStops[1].id)];
  eq('neither stop was reopened for editing', JSON.stringify(after.map((x) => x.reopened)), '[false,false]');
  eq('both are still Done', JSON.stringify(after.map((x) => x.status)), '["COMPLETE","COMPLETE"]');
  const events = await chrome.eval(`(function(){
    try { var q = JSON.parse(localStorage.getItem('hsfEventQueue_v1') || '{}');
      return JSON.stringify((q.pending || []).concat(q.dead || []).filter(function (e) {
        return e.event_type === 'PAYMENT' || e.event_type === 'COMPLETE' || e.event_type === 'CORRECTION'; }).length); }
    catch (e) { return '-1'; } })()`);
  eq('and the phone queued no PAYMENT, COMPLETE or CORRECTION for them', String(events).replace(/"/g, ''), '0');
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.message || e)));
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
