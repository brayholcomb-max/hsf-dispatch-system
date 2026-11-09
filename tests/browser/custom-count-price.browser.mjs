/* THE COUNTED PRICE IS THE PRICE THE DRIVER SEES (LD-1, 2026-09-29)
 *
 * A connected custom ("fill my space") stop is approved at an ESTIMATE. At the
 * door the driver counts the real pieces and taps CUSTOMER SAID STOP. The
 * server reprices from that count (functions/api/driver/events.js,
 * CORRECTION:driver-custom-count) and the ledger books the counted price.
 *
 * The phone did not. driver-sync.mjs set `amountDue` from the approved estimate,
 * and app.js stopDueCents() prefers a set amount over the count formula — so the
 * payment screen told the driver to collect the ESTIMATE while the business
 * recorded the COUNT. The driver collects the wrong money, and the Operator is
 * handed a PAYMENT_MISMATCH for doing exactly what the phone said.
 *
 * This runs the real app on a real synced route, at 375 and at 320, once with
 * fewer pieces than the estimate and once with more. Everything from the count
 * to FINISH STOP happens OFFLINE, so the amount on screen can only have come
 * from the phone's own counted price. Then the phone reconnects and the
 * server's ledger has to agree with what the driver was shown.
 *
 *     node tests/browser/custom-count-price.browser.mjs
 *
 * price-photo-1 (owner 2026-11-09, Sarah Lallingham 11/7) adds two runs with an AGREED price ($190 for 140 pieces; Lambeth was $202): at 140
 * counted the phone and HSF say $190 (the old phone said $253.72-style count prices), and at 160 they say $190 plus
 * what the 20 extra pieces add, with both figures on screen and one AGREED_PRICE_EXTRA item for HSF.
 *
 * Synthetic ZZ customers, 555-01xx-style numbers, invented streets only. */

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

const priceOf = async (pieces) => {
  const p = await api('/api/operator/price', { body: {
    items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: pieces }], service: 'STACKED' } });
  const c = p.data && (p.data.amount_due_cents ?? (p.data.pricing && p.data.pricing.amount_due_cents));
  return Number(c);
};

const stamp = String(Date.now()).slice(-6);
const ESTIMATE = 200;
/* One under, one over: the phone must follow the count both ways. */
const RUNS = [
  { width: 375, height: 812, counted: 120, tag: 'under' },
  /* ...and the over-count also carries an ACCEPTED long-distance fee, which the
     server adds to the counted wood — so the phone has to add it too. */
  { width: 320, height: 640, counted: 260, tag: 'over', feeCents: 2500 },
  /* THE AGREED PRICE WINS (price-photo-1, Sarah Lallingham 11/7: $202 agreed for 140 pieces, $253.72 collected). Here
     $190 agreed for 140, 140 counted (not $202: 140 normal-wood pieces stacked are exactly $202, so the test could not
     tell the two apart). The old phone asked for the count's price; the agreed price is what he collects and HSF books. */
  { width: 375, height: 812, counted: 140, tag: 'agreed', estimate: 140, agreedCents: 19000 },
  /* ...and 20 pieces past the agreement: the agreed price + what the 20 extra pieces add on the curve. */
  { width: 320, height: 640, counted: 160, tag: 'agreed-over', estimate: 140, agreedCents: 19000 }
];
const DAYS = await emptyDays((p) => api(p).then((r) => r.data), { seed: 9533, count: RUNS.length });

for (const [i, run] of RUNS.entries()) {
  run.day = DAYS[i];
  /* One driver per run: a phone asks for its EARLIEST approved route, so a
     second day on the same driver would hand back the first. */
  const dv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ Countprice Driver ' + run.tag + ' ' + stamp, phone: '(555) 014-' + String(1000 + i),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  run.driverId = dv.data && dv.data.driver_id;
  run.token = dv.data && dv.data.device_token;
  ok(run.tag + ': a paired phone exists', !!run.token, dv.status);
  await api('/api/operator/trucks', { body: { driver_id: run.driverId,
    truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 4,
    evidence_note: 'Count-price fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: run.day, driver_id: run.driverId, response: 'YES' } });
  const o = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'ld1-count-' + run.tag + '-' + stamp,
    customer_name: 'ZZ Countprice ' + run.tag + ' ' + stamp, phone: '(555) 015-' + String(1000 + i),
    address: (40 + i) + ' Zzcount Ridge Way, Cumming', service: 'STACKED',
    requested_date: run.day, planned_date: run.day, source_timestamp: new Date().toISOString(),
    items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: run.estimate || ESTIMATE }] } });
  run.order = o.data && o.data.order_id;
  ok(run.tag + ': a custom order with an estimate of ' + (run.estimate || ESTIMATE) + ' pieces exists', !!run.order, o.data);
  if (run.agreedCents) {
    /* What the order sheet's "Order total override" leaves: the owner's agreed total and the reason. */
    sql(`UPDATE orders SET amount_override_cents = ${Number(run.agreedCents)}, amount_override_reason = 'ZZ confirmed $190 by text'
          WHERE id = ${lit(run.order)}`);
  }
  if (run.feeCents) {
    /* The state the Operator's fee answer leaves (price-truth.mjs): accepted, with the figure beside it. */
    sql(`UPDATE orders SET distance_state = 'FEE_ACCEPTED', distance_fee_cents = ${Number(run.feeCents)} WHERE id = ${lit(run.order)}`);
  }
  const ap = await approveDay((p, x = {}) => api(p, x), run.day);
  ok(run.tag + ': its day is approved and sent', ap.ok, { status: ap.status, data: ap.data });
  run.stopId = sql(`SELECT id FROM route_stops WHERE order_id = ${lit(run.order)} AND status != 'CANCELED'`);
  run.estimateCents = Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(run.stopId)}`));
  run.countedCents = (await priceOf(run.counted)) + (run.feeCents || 0);
  if (run.agreedCents) {
    /* The count's own price is NOT what he collects: the agreed price, plus what any extra pieces add. */
    run.countOnlyCents = run.countedCents;
    run.countedCents = run.agreedCents + (run.counted > run.estimate ? (await priceOf(run.counted)) - (await priceOf(run.estimate)) : 0);
    eq(run.tag + ': approval froze the agreed price', run.estimateCents, run.agreedCents);
    ok(run.tag + ': the count alone would charge something else (' + dollars(run.countOnlyCents) + ' vs ' + dollars(run.countedCents) + ')',
      run.countOnlyCents !== run.countedCents, { countOnly: run.countOnlyCents, collect: run.countedCents });
  } else {
  ok(run.tag + ': the approved estimate and the counted price differ (' + dollars(run.estimateCents) +
     ' vs ' + dollars(run.countedCents) + ')',
     run.estimateCents > 0 && run.countedCents > 0 && run.estimateCents !== run.countedCents,
     { estimate: run.estimateCents, counted: run.countedCents });
  }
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
  return s ? JSON.stringify({ id: s.id, step: s.flow && s.flow.step, pkg: s.pkg, amountDue: s.amountDue,
    customFinal: !!(s.flow && s.flow.customFinal), payMethod: s.result && s.result.payMethod }) : 'null'; })()`)
  .then((t) => JSON.parse(String(t)));

/* Everything before the count, as a driver who reached it would have it. The
   count itself, CUSTOMER SAID STOP, the payment choice and the amount typed are
   done through the real screen below. */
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

try {
  for (const run of RUNS) {
    console.log('\n== ' + run.width + ' px: estimate ' + (run.estimate || ESTIMATE) + ' pieces, counted ' + run.counted +
      (run.agreedCents ? ', agreed $' + dollars(run.agreedCents) : '') + ' ==');
    await network(true);
    await chrome.goto(API + '/');
    await sleep(900);
    await chrome.eval(`(function(){
      try { localStorage.clear(); } catch (e) {}
      localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(run.token)});
      localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({
        deliveryDate: ${JSON.stringify(run.day)}, configured: true, settingsVersion: 3,
        driverName: ${JSON.stringify('ZZ Countprice Driver ' + run.tag + ' ' + stamp)}, loadLocation: 'The barn' }));
      return 1; })()`);
    await chrome.goto(API + '/?ld1=' + Date.now());
    await sleep(2200);
    await chrome.eval(`(function(){
      if (window.HSF && HSF.shared && HSF.shared.sync) return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; });
      return 1; })()`);
    await sleep(3000);
    await chrome.setViewport(run.width, run.height);

    const before = await stopState(run.order);
    ok('the custom stop is on the phone', !!before && before.pkg === 'CUSTOM', before);
    if (!before) continue;
    eq('  and it arrived carrying the approved estimate', before.amountDue, dollars(run.estimateCents));

    /* From here the phone has no signal: whatever it shows, it worked out itself. */
    await network(false);

    eq('he stands at the count with ' + run.counted + ' pieces recorded', await standAtCount(run.order, run.counted), 'OK');
    await sleep(600);
    /* driver-redesign-1 (owner-approved design D9): the counter shows what is stacked; "Customer said stop: N
       stacked" makes it final and moves straight on to payment, where the counted price is what he says. */
    /* wood-early-1 (owner 2026-10-26): he said the wood at the door, before stacking (the stop's own wood here, so the
       price under test is unchanged). The after-count question is pre-selected from that answer. */
    const doorWood = String(await chrome.eval(`(function(){ var a = window.HSFApp; var s = (a.getShift().stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(run.order)}; });
      s.flow.woodDoor = String(s.woodType || 'NORMAL').toUpperCase(); a.saveShift(); a.render(); return s.flow.woodDoor; })()`));
    await sleep(300);
    eq('he taps CUSTOMER SAID STOP', await click('#actionbar [data-act="rd-count-done"][data-v="CUSTOMER_SAID_STOP"]'), 'OK');
    await sleep(600);
    const ask = JSON.parse(String(await chrome.eval(`JSON.stringify({ lit: (document.querySelector('[data-act="rd-wood"].btn--primary') || {}).getAttribute ? document.querySelector('[data-act="rd-wood"].btn--primary').getAttribute('data-v') : '',
      said: /At the door you said/.test((document.getElementById('main') || document.body).innerText), help: !!document.querySelector('[data-wood-help]'),
      side: document.documentElement.scrollWidth > innerWidth + 1 })`)));
    ok('  wood-early-1: the question names the door answer, pre-selects it, and has "Not sure which wood? Call ..."',
      ask.lit === doorWood && ask.said && ask.help && !ask.side, { ask, doorWood });
    /* pay-wood-1: on a custom stop the wood is asked after the final count, before the total; the truck's wood is
       pre-selected and one tap confirms it. */
    eq('  "Which wood did you stack?" comes next; he confirms the pre-selected wood', await click('[data-act="rd-wood"].btn--primary'), 'OK');
    await sleep(600);
    eq('  then the after photo and showing the result, on to payment', await walkToPayment(run.order), 'OK');
    await sleep(600);
    const countScreen = await screenText() + await chrome.eval(`(document.getElementById('actionbar') || {}).innerText || ''`);
    ok('the count screen shows the counted total $' + dollars(run.countedCents),
      countScreen.includes('$' + dollars(run.countedCents)), countScreen.slice(0, 600));
    if (run.agreedCents) {
      ok('  and never the count\'s own price $' + dollars(run.countOnlyCents),
        !countScreen.includes('$' + dollars(run.countOnlyCents)), countScreen.slice(0, 600));
      const said = await chrome.eval(`(document.querySelector('[data-pay-agreed]') || {}).getAttribute ? document.querySelector('[data-pay-agreed]').getAttribute('data-pay-agreed') + '|' + document.querySelector('[data-pay-agreed]').textContent : ''`);
      ok('  the agreed price is said under the total' + (run.counted > run.estimate ? ', with the extra pieces' : ''),
        run.counted > run.estimate ? /^AGREED_PLUS_EXTRA\|\$190\.00 agreed for 140 pieces \+ \$[\d.]+ for the 20 extra pieces/.test(String(said))
          : /^AGREED\|The agreed price: \$190\.00 for 140 pieces/.test(String(said)), said);
    } else {
    ok('  and not the estimate $' + dollars(run.estimateCents),
      !countScreen.includes('$' + dollars(run.estimateCents)), countScreen.slice(0, 600));
    }

    eq('he is on payment', await chrome.eval(`(function(){ var s = (HSFApp.getShift().stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(run.order)}; }); return s.flow.step === 'payment' ? 'OK' : s.flow.step; })()`), 'OK');
    const atPay = await stopState(run.order);
    eq('  the payment screen is open', atPay && atPay.step, 'payment');

    const shown = await chrome.eval(`(function(){
      var v = document.querySelector('.rd-money');
      if (!v) return null;
      var r = v.getBoundingClientRect();
      return JSON.stringify({ text: v.textContent.trim(), left: r.left, right: r.right, vw: window.innerWidth,
        scrollW: document.documentElement.scrollWidth }); })()`).then((t) => t ? JSON.parse(t) : null);
    ok('there is an Amount due on the payment screen', !!shown, shown);
    /* THE ASSERTION THAT FAILS ON THE OLD CODE: it showed the estimate here. */
    eq('PAYMENT SCREEN amount due is the COUNTED price', shown && shown.text, '$' + dollars(run.countedCents));
    ok('  and the amount is fully on screen at ' + run.width + ' px',
      !!shown && shown.left >= 0 && shown.right <= shown.vw + 0.5 && shown.scrollW <= shown.vw + 1, shown);
    await chrome.screenshot('ld1-payment-' + run.tag + '-' + run.width);

    /* He takes cash and types exactly what the screen told him to collect. */
    eq('he picks CASH', await click('[data-act="pay-method"][data-v="CASH"]'), 'OK');
    await sleep(500);
    const placeholder = await chrome.eval(`(function(){
      var i = document.querySelector('input[data-bind$=".result.amountCollected"]');
      return i ? i.getAttribute('placeholder') : null; })()`);
    eq('the collect prompt names the counted price', placeholder, 'Due: $' + dollars(run.countedCents));
    await chrome.eval(`(function(){ var d = document.querySelector('#main details.help'); if (d) d.open = true; return 1; })()`);
    await chrome.focus('input[data-bind$=".result.amountCollected"]');
    await chrome.typeText(shown ? shown.text.replace('$', '') : '0');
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
    ok('the closeout reads CASH $' + dollars(run.countedCents),
      closeout.includes('CASH $' + dollars(run.countedCents)), closeout.slice(0, 500));
    eq('he finishes the stop', await click('[data-act="finish-stop"]'), 'OK');
    await sleep(800);
    const msg = await chrome.eval(`(function(){
      try { var ob = JSON.parse(localStorage.getItem('hsf_driver_outbox_v1') || '[]');
        var c = ob.filter(function (e) { return e.type === 'COMPLETE'; }).pop();
        return c ? c.text : ''; } catch (e) { return ''; } })()`);
    ok('the COMPLETE message reports the counted cash', String(msg).includes('$' + dollars(run.countedCents)), msg);
    if (!run.agreedCents || run.counted > run.estimate) ok('  and never the estimate', !String(msg).includes('$' + dollars(run.estimateCents)), msg);
    const nothingSent = Number(sql(`SELECT COUNT(*) FROM revenue_entries WHERE route_stop_id = ${lit(run.stopId)}`));
    eq('nothing reached the server while offline', nothingSent, 0);

    console.log('\n-- signal back: the server has to agree with the phone --');
    await network(true);
    await chrome.eval(`(function(){ try { if (HSF.shared.flush) HSF.shared.flush(); } catch (e) {} return 1; })()`);
    let ledger = '';
    for (let t = 0; t < 30 && !ledger; t++) {
      await sleep(1000);
      if (t % 5 === 4) await chrome.eval(`(function(){ try { if (HSF.shared.flush) HSF.shared.flush(); } catch (e) {} return 1; })()`);
      ledger = sql(`SELECT amount_cents FROM revenue_entries WHERE route_stop_id = ${lit(run.stopId)} AND status <> 'VOID'`);
    }
    eq('the ledger booked the counted price', Number(ledger), run.countedCents);
    eq('the stop is finalized at the counted price',
      Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(run.stopId)}`)), run.countedCents);
    eq('the cash recorded is what the payment screen said',
      Number(sql(`SELECT COALESCE(verified_amount_cents, -1) FROM payment_status WHERE route_stop_id = ${lit(run.stopId)}`)),
      run.countedCents);
    eq('PAYMENT SCREEN == LEDGER', shown && shown.text, '$' + dollars(Number(ledger)));
    eq('and nobody is chased for a mismatch that the phone caused',
      sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(run.stopId)} AND type = 'PAYMENT_MISMATCH' AND resolved = 0`), '0');
    if (run.agreedCents) {
      eq('HSF is told about extra pieces past the agreement, and only then',
        sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(run.stopId)} AND type = 'AGREED_PRICE_EXTRA' AND resolved = 0`),
        run.counted > run.estimate ? '1' : '0');
    }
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
