/* STACKED OR DUMPED CHANGED AT THE DOOR: THE PHONE AND THE SERVER CHARGE THE SAME (LD-6, 2026-09-29)
 *
 * A custom ("fill my space") order is approved with the service the customer
 * pre-selected. At the door the driver records a change through the app's own
 * CHANGE STACKED / DUMPED screen (no approval; who may change it is unchanged):
 *
 *   DUMPED -> STACKED   full stacked price: the pre-selected 2.5% discount goes.
 *   STACKED -> DUMPED   no discount is created at the door: the same price.
 *
 * The phone priced the counted wood with the service it recorded, and the
 * server repriced the same count with the ORDER's service — so DUMPED ->
 * STACKED collected the full price, booked the discounted one, and opened a
 * PAYMENT_MISMATCH the phone caused. Both now use pricing.js
 * (serviceTotalCents), and the phone sends the service it recorded, and whether
 * a dump was decided at the door, with the count.
 *
 * Runs the real app on a synced route at 375 and 320, OFFLINE from the change
 * to FINISH STOP, so every figure on screen is the phone's own; then the
 * phone reconnects and the server's figures have to be the same number.
 *
 *     node tests/browser/custom-service-change-price.browser.mjs
 *
 * Synthetic ZZ customers, 555 numbers, invented streets only. */

import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try {
    return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
      { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dollars = (c) => (c / 100).toFixed(2);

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
if (health !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server on ' + API + ' or no local database');
  console.log('\n---------------------------------------------');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const priceOf = async (pieces, service) => {
  const p = await api('/api/operator/price', { body: {
    items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: pieces }], service } });
  return Number(p.data && (p.data.amount_due_cents ?? (p.data.pricing && p.data.pricing.amount_due_cents)));
};

const stamp = String(Date.now()).slice(-6);
const ESTIMATE = 200;
const COUNT = 180;   /* within 25% of the estimate: the LD-3 review flag stays out of this */
const RUNS = [
  { width: 375, height: 812, tag: 'dumptostack', ordered: 'DUMPED', door: 'STACKED' },
  { width: 320, height: 640, tag: 'stacktodump', ordered: 'STACKED', door: 'DUMPED' }
];
const DAYS = await emptyDays((p) => api(p).then((r) => r.data), { seed: 9563, count: RUNS.length });
const STACKED_PRICE = await priceOf(COUNT, 'STACKED');
const DUMPED_PRICE = await priceOf(COUNT, 'DUMPED');
ok('(context) ' + COUNT + ' pieces: stacked $' + dollars(STACKED_PRICE) + ', pre-selected dump $' + dollars(DUMPED_PRICE),
   DUMPED_PRICE > 0 && DUMPED_PRICE < STACKED_PRICE);

for (const [i, run] of RUNS.entries()) {
  run.day = DAYS[i];
  run.expect = STACKED_PRICE;   /* both directions end at the stacked price */
  const dv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ Doorchange Driver ' + run.tag + ' ' + stamp, phone: '(555) 014-' + String(2000 + i),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  run.driverId = dv.data && dv.data.driver_id;
  run.token = dv.data && dv.data.device_token;
  ok(run.tag + ': a paired phone exists', !!run.token, dv.status);
  await api('/api/operator/trucks', { body: { driver_id: run.driverId,
    truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 4,
    evidence_note: 'Door-change fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: run.day, driver_id: run.driverId, response: 'YES' } });
  const o = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'ld6-door-' + run.tag + '-' + stamp,
    customer_name: 'ZZ Doorchange ' + run.tag + ' ' + stamp, phone: '(555) 015-' + String(2000 + i),
    address: (50 + i) + ' Zzdoorchange Way, Cumming', service: run.ordered,
    requested_date: run.day, planned_date: run.day, source_timestamp: new Date().toISOString(),
    items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: ESTIMATE }] } });
  run.order = o.data && o.data.order_id;
  ok(run.tag + ': a ' + run.ordered + ' custom order exists', !!run.order, o.data);
  const ap = await approveDay((p, x = {}) => api(p, x), run.day);
  ok(run.tag + ': its day is approved and sent', ap.ok, { status: ap.status, data: ap.data });
  run.stopId = sql(`SELECT id FROM route_stops WHERE order_id = ${lit(run.order)} AND status != 'CANCELED'`);
}

const chrome = await Chrome.launch('tests/browser/artifacts');

async function network(online) {
  await chrome.send('Network.enable', {});
  await chrome.send('Network.emulateNetworkConditions', {
    offline: !online, latency: online ? 40 : 0,
    downloadThroughput: online ? 1500000 : 0, uploadThroughput: online ? 750000 : 0 });
  await chrome.eval(`(function(){ try { window.dispatchEvent(new Event(${
    JSON.stringify(online ? 'online' : 'offline')})); } catch(e){} return navigator.onLine; })()`);
}
const stopState = (orderId) => chrome.eval(`(function(){
  var sh = window.HSFApp && window.HSFApp.getShift ? window.HSFApp.getShift() : {};
  var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(orderId)}; });
  return s ? JSON.stringify({ id: s.id, step: s.flow && s.flow.step, pkg: s.pkg, service: s.service,
    atDoorDump: !!s.atDoorDump, amountDue: s.amountDue }) : 'null'; })()`)
  .then((t) => JSON.parse(String(t)));
const goHash = (h) => chrome.eval(`(function(){ window.location.hash = ${JSON.stringify(h)}; window.HSFApp.render(); return 1; })()`);
/* driver-parity-1: after the count come the after photo (cleanup first) and showing the customer the result, then
   payment. A custom order has no photo match. */
const walkToPayment = (orderId) => chrome.eval(`(function(){
  var a = window.HSFApp; var sh = a.getShift();
  var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(orderId)}; });
  if (!s) return 'NO_STOP';
  if (s.flow.step !== 'photo') return 'AT_' + s.flow.step;
  s.flow.checks.cleanup = true; s.flow.checks.photo = true; s.flow.photoSent = true; s.flow.step = 'final';
  a.saveShift(); a.render();
  var b = document.querySelector('#actionbar [data-act="rd-shown"]'); if (!b) return 'NO_SHOWN'; b.click();
  return 'OK'; })()`);

const click = (sel) => chrome.eval(`(function(){
  var b = document.querySelector(${JSON.stringify(sel)});
  if (!b) return 'MISSING'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const screenText = () => chrome.eval(`(function(){
  var m = document.getElementById('main') || document.body; return m.innerText; })()`).then(String);
const standAtCount = (orderId, pieces) => chrome.eval(`(function(){
  var a = window.HSFApp; var sh = a.getShift();
  if (!sh.startedAt) sh.startedAt = Date.now();
  (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
  sh.startRouteSent = true; sh.truckConfirmed = true;
  var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(orderId)}; });
  if (!s) return 'NO_STOP';
  s.flow.parked = true; s.flow.present = true; s.flow.cardReviewed = true; s.flow.enoughWood = true;
  s.flow.etaTextSent = true; s.flow.startedDriving = true;
  s.flow.arrivedAt = Date.now() - 900000; s.flow.serviceStartedAt = Date.now() - 900000;
  ['placement','agenda','moisture','delivered','neat'].forEach(function (k) { s.flow.checks[k] = true; });
  s.flow.loads[0] = [${Number(pieces)}];
  s.flow.adj[0] = 0;
  s.flow.customFinal = false;
  s.flow.step = 'count';
  a.saveShift();
  window.location.hash = '#/stop/' + s.id;
  a.render();
  return 'OK'; })()`);
const finishDelivery = (orderId) => chrome.eval(`(function(){
  var a = window.HSFApp; var sh = a.getShift();
  var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(orderId)}; });
  if (!s) return 'NO_STOP';
  ['cleanup','photo','shown'].forEach(function (k) { s.flow.checks[k] = true; });
  s.flow.photoSent = true;
  s.flow.step = 'final';
  a.saveShift(); a.render(); return 'OK'; })()`);

try {
  for (const run of RUNS) {
    console.log('\n== ' + run.width + ' px: ordered ' + run.ordered + ', changed to ' + run.door +
      ' at the door, counted ' + COUNT + ' (expect $' + dollars(run.expect) + ') ==');
    await network(true);
    await chrome.goto(API + '/');
    await sleep(900);
    await chrome.eval(`(function(){
      try { localStorage.clear(); } catch (e) {}
      localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(run.token)});
      localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({
        deliveryDate: ${JSON.stringify(run.day)}, configured: true, settingsVersion: 3,
        driverName: ${JSON.stringify('ZZ Doorchange Driver ' + run.tag + ' ' + stamp)}, loadLocation: 'The barn' }));
      return 1; })()`);
    await chrome.goto(API + '/?ld6=' + Date.now());
    await sleep(2200);
    await chrome.eval(`(function(){
      if (window.HSF && HSF.shared && HSF.shared.sync) return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; });
      return 1; })()`);
    await sleep(3000);
    await chrome.setViewport(run.width, run.height);

    const before = await stopState(run.order);
    ok('the custom stop is on the phone as ' + run.ordered, !!before && before.pkg === 'CUSTOM' && before.service === run.ordered, before);
    if (!before) continue;

    await network(false);

    /* The change, through the app's own screens. */
    await goHash('#/change/' + before.id);
    await sleep(500);
    eq('he opens CHANGE STACKED / DUMPED', await click('[data-act="change-type"][data-v="SERVICE"]'), 'OK');
    await sleep(500);
    eq('he picks ' + run.door, await click('[data-act="change-pick-service"][data-v="' + run.door + '"]'), 'OK');
    await sleep(500);
    eq('he applies the change', await click('[data-act="change-apply"]'), 'OK');
    await sleep(600);
    const changed = await stopState(run.order);
    eq('  the stop is now ' + run.door, changed && changed.service, run.door);

    eq('he stands at the count with ' + COUNT + ' pieces', await standAtCount(run.order, COUNT), 'OK');
    await sleep(600);
    /* driver-redesign-1 (owner-approved design D9): the counter shows what is stacked; "Customer said stop: N
       stacked" makes it final and moves straight on to payment, where the counted price is what he says. */
    eq('he taps CUSTOMER SAID STOP', await click('#actionbar [data-act="rd-count-done"][data-v="CUSTOMER_SAID_STOP"]'), 'OK');
    await sleep(600);
    /* wood-early-1 (owner 2026-10-26): a change made at the door still gets the wood question before the total, with
       "Not sure which wood? Call ..." under the secondary wood, and no dollar figure on it. */
    const ask = JSON.parse(String(await chrome.eval(`JSON.stringify((function(){ var m = (document.getElementById('main') || document.body).innerText;
      return { q: /Which wood did you stack\\?/.test(m), help: !!document.querySelector('[data-wood-help]'),
        money: /\\$\\d/.test(m.slice(m.indexOf('Which wood'))), side: document.documentElement.scrollWidth > innerWidth + 1 }; })())`)));
    ok('  wood-early-1: after the change, the wood question before the total, with the call hint, no money, nothing sideways',
      ask.q && ask.help && !ask.money && !ask.side, ask);
    /* pay-wood-1: on a custom stop the wood is asked after the final count, before the total; the truck's wood is
       pre-selected and one tap confirms it. */
    eq('  "Which wood did you stack?" comes next; he confirms the pre-selected wood', await click('[data-act="rd-wood"].btn--primary'), 'OK');
    await sleep(600);
    eq('  then the after photo and showing the result, on to payment', await walkToPayment(run.order), 'OK');
    await sleep(600);
    const countScreen = await screenText() + await chrome.eval(`(document.getElementById('actionbar') || {}).innerText || ''`);
    ok('the count screen shows $' + dollars(run.expect), countScreen.includes('$' + dollars(run.expect)), countScreen.slice(0, 600));
    ok('  and not the pre-selected dump price $' + dollars(DUMPED_PRICE), !countScreen.includes('$' + dollars(DUMPED_PRICE)), countScreen.slice(0, 600));

    eq('he is on payment', await chrome.eval(`(function(){ var s = (HSFApp.getShift().stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(run.order)}; }); return s.flow.step === 'payment' ? 'OK' : s.flow.step; })()`), 'OK');
    const shown = await chrome.eval(`(function(){
      var v = document.querySelector('.rd-money'); if (!v) return null;
      var r = v.getBoundingClientRect();
      return JSON.stringify({ text: v.textContent.trim(), left: r.left, right: r.right, vw: window.innerWidth,
        scrollW: document.documentElement.scrollWidth }); })()`).then((t) => t ? JSON.parse(t) : null);
    eq('PAYMENT SCREEN amount due', shown && shown.text, '$' + dollars(run.expect));
    ok('  fully on screen at ' + run.width + ' px',
      !!shown && shown.left >= 0 && shown.right <= shown.vw + 0.5 && shown.scrollW <= shown.vw + 1, shown);
    await chrome.screenshot('ld6-payment-' + run.tag + '-' + run.width);

    eq('he picks CASH', await click('[data-act="pay-method"][data-v="CASH"]'), 'OK');
    await sleep(500);
    const placeholder = await chrome.eval(`(function(){
      var i = document.querySelector('input[data-bind$=".result.amountCollected"]');
      return i ? i.getAttribute('placeholder') : null; })()`);
    eq('COLLECT PROMPT', placeholder, 'Due: $' + dollars(run.expect));
    await chrome.eval(`(function(){ var d = document.querySelector('#main details.help'); if (d) d.open = true; return 1; })()`);
    await chrome.focus('input[data-bind$=".result.amountCollected"]');
    await chrome.typeText(dollars(run.expect));
    await sleep(400);
    eq('he continues to the review', await click('#actionbar [data-act="step-next"]'), 'OK');
    await sleep(700);
    await chrome.eval(`(function(){
      var a = window.HSFApp; var sh = a.getShift();
      var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(run.order)}; });
      s.result.reviewOutcome = 'ALREADY REVIEWED';
      s.flow.pulledAway = true;
      s.flow.step = 'complete';
      a.saveShift(); a.render(); return 1; })()`);
    await sleep(600);
    const closeout = await screenText();
    ok('CLOSEOUT reads CASH $' + dollars(run.expect), closeout.includes('CASH $' + dollars(run.expect)), closeout.slice(0, 500));
    eq('he finishes the stop', await click('[data-act="finish-stop"]'), 'OK');
    await sleep(800);
    const msg = await chrome.eval(`(function(){
      try { var ob = JSON.parse(localStorage.getItem('hsf_driver_outbox_v1') || '[]');
        var c = ob.filter(function (e) { return e.type === 'COMPLETE'; }).pop();
        return c ? c.text : ''; } catch (e) { return ''; } })()`);
    ok('COMPLETE message reports $' + dollars(run.expect), String(msg).includes('$' + dollars(run.expect)), msg);

    console.log('\n-- signal back: the server has to agree with the phone --');
    await network(true);
    await chrome.eval(`(function(){ try { if (HSF.shared.flush) HSF.shared.flush(); } catch (e) {} return 1; })()`);
    let ledger = '';
    for (let t = 0; t < 30 && !ledger; t++) {
      await sleep(1000);
      if (t % 5 === 4) await chrome.eval(`(function(){ try { if (HSF.shared.flush) HSF.shared.flush(); } catch (e) {} return 1; })()`);
      ledger = sql(`SELECT amount_cents FROM revenue_entries WHERE route_stop_id = ${lit(run.stopId)} AND status <> 'VOID'`);
    }
    const payPayload = sql(`SELECT COALESCE(event_payload_json, '') FROM completion_events WHERE route_stop_id = ${lit(run.stopId)} AND event_type = 'PAYMENT' ORDER BY server_received_at LIMIT 1`);
    let pp = {}; try { pp = JSON.parse(payPayload || '{}'); } catch { pp = {}; }
    eq('the phone sent the service it recorded with the payment', pp.service, run.door);
    eq('  and whether the dump was decided at the door', pp.at_door_dump, run.door === 'DUMPED' && run.ordered === 'STACKED');
    /* THE ASSERTIONS THAT FAIL ON THE OLD CODE (DUMPED -> STACKED). */
    eq('LEDGER == what the phone collected', Number(ledger), run.expect);
    eq('FINALIZED amount == what the phone collected',
      Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(run.stopId)}`)), run.expect);
    eq('cash recorded == what the payment screen said',
      Number(sql(`SELECT COALESCE(verified_amount_cents, -1) FROM payment_status WHERE route_stop_id = ${lit(run.stopId)}`)), run.expect);
    const routeId = sql(`SELECT route_id FROM route_stops WHERE id = ${lit(run.stopId)}`);
    const board = await api('/api/operator/routes/' + routeId);
    const onBoard = ((board.data && board.data.stops) || []).find((s) => s.id === run.stopId);
    eq('OPERATOR route board == the same figure', onBoard && Number(onBoard.amount_due_cents), run.expect);
    eq('no PAYMENT_MISMATCH the phone caused',
      sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(run.stopId)} AND type = 'PAYMENT_MISMATCH' AND resolved = 0`), '0');
  }
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.message || e)));
} finally {
  try { await network(true); } catch {}
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
