/* EXTRA WORK BY THE HOUR, ON THE REAL APPS (extra-work-hourly-1, Operator 5.0H.157.0 / Driver 4.31.0 / hsf-driver-v108).
 *
 * Sun 2026-11-01: a customer agreed to "$315 ($295 Junior + $20 long-distance fee) plus $32 an hour for moving the
 * old wood out of his porch rack". Conrad timed 1 h 13 min; the payment screen said $315 and the $39 was never collected.
 *
 * The real Operator and the real Driver app on a real approved route:
 *   OPERATOR  the order sheet: ADD EXTRA WORK -> what / $32 an hour / estimate -> SAVE EXTRA WORK; the line reads back
 *   DRIVER    (390 px, the TIMER) the stop card says the extra work; then, OFFLINE: "Show the finished wood" -> the
 *             Extra work page -> Start the timer -> FINISH is refused while it runs -> Stop the timer (1 h 13 min) ->
 *             $39 -> the payment page says $354.00 with the work and its time, and the Venmo/Zelle code would say the same
 *             -> cash, "I have the $354.00" -> finish. Back online: the server's stop, payment, ledger and line all say
 *             $354 / 73 min, and nobody is chased for a mismatch.
 *             (320 px, TYPED) "Type the minutes instead" -> 1:13 -> $39 -> $354.00 on payment.
 *
 *   node tests/browser/extra-work-hourly.browser.mjs
 *
 * Synthetic ZZ customers, 555-01xx numbers, invented streets only. */
import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try { return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const J = JSON.stringify;
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + J(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + J(a), J(a) === J(b), { expected: b });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(path, opts = {}) {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' }, body: opts.body ? J(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server on ' + API + ' or no local database');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const RUNS = [
  { tag: 'timer', width: 390, height: 844, how: 'TIMER' },
  { tag: 'typed', width: 320, height: 640, how: 'TYPED' }
];
const DAYS = await emptyDays((p) => api(p).then((r) => r.data), { seed: 9611, count: RUNS.length });
for (const [i, run] of RUNS.entries()) {
  run.day = DAYS[i];
  const dv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Extrawork Driver ' + run.tag + ' ' + stamp,
    phone: '(555) 016-' + String(1000 + i), training_status: 'READY', driver_tier: 1, issue_device: true } });
  run.driverId = dv.data && dv.data.driver_id; run.token = dv.data && dv.data.device_token;
  ok(run.tag + ': a paired phone', !!run.token, dv.status);
  await api('/api/operator/trucks', { body: { driver_id: run.driverId, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'extra-work fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: run.day, driver_id: run.driverId, response: 'YES' } });
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'xw-' + run.tag + '-' + stamp,
    customer_name: 'Tim Zzporchrack' + run.tag, phone: '(555) 017-' + String(1000 + i), address: (60 + i) + ' Invented Porchrack Ln, Cumming',
    service: 'STACKED', payment_preference: 'CASH', requested_date: run.day, planned_date: run.day,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  run.order = o.data && o.data.order_id;
  ok(run.tag + ': a Junior order', !!run.order, o.data);
  /* The state the Operator's fee answer leaves: a $20 long-distance fee, accepted (price-truth.mjs). */
  sql(`UPDATE orders SET distance_state = 'FEE_ACCEPTED', distance_fee_cents = 2000 WHERE id = ${lit(run.order)}`);
}

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var b = document.querySelector(${J(sel)}); if (!b) return 'MISSING'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const has = (sel) => js(`!!document.querySelector(${J(sel)})`);
const waitFor = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(`!!(${expr})`)) return true; await sleep(250); } return false; };
const screenText = () => js(`(function(){ return ((document.getElementById('main') || document.body).innerText || '').replace(/\\s+/g, ' '); })()`).then(String);
const barText = () => js(`(function(){ return ((document.getElementById('actionbar') || {}).innerText || '').replace(/\\s+/g, ' '); })()`).then(String);
const sideways = () => js(`document.documentElement.scrollWidth > window.innerWidth + 1`);
async function network(online) {
  await chrome.send('Network.enable', {});
  await chrome.send('Network.emulateNetworkConditions', { offline: !online, latency: online ? 40 : 0,
    downloadThroughput: online ? 1500000 : 0, uploadThroughput: online ? 750000 : 0 });
  await js(`(function(){ try { window.dispatchEvent(new Event(${J(online ? 'online' : 'offline')})); } catch(e){} return navigator.onLine; })()`);
}
const stopJs = (orderId, body) => js(`(function(){ var a = window.HSFApp; var sh = a.getShift();
  var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${J(orderId)}; }); if (!s) return 'NO_STOP'; ${body} })()`);

try {
  /* ================================================================ OPERATOR */
  console.log('\n== Operator: the order sheet, ADD EXTRA WORK ==');
  const A = RUNS[0];
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await sleep(1800);
  await js(`(function(){
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return new Promise(function(r){setTimeout(function(){r('PIN')},2200)})}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      document.getElementById('deviceLabel').value='Extra work '+Date.now();
      var np=document.getElementById('newPin'); if(np) np.value='3131';
      document.getElementById('secretInput').value=${J(OP)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){setTimeout(function(){r('ENROLLED')},3200)})}
    return 'OPEN';})()`);
  ok('signed in', await chrome.waitForOperator('open', 30000));
  await js(`(function(){var b=document.createElement('button');b.setAttribute('data-act','order-edit');b.setAttribute('data-id',${J(A.order)});b.hidden=true;(document.getElementById('main')||document.body).appendChild(b);b.click();b.remove();return 1;})()`);
  ok('the order sheet opens with "Extra work by the hour"', await waitFor(`document.querySelector('#opSheet #o_xw[data-has-line="0"]')`, 15000));
  const before = await js(`(function(){ var b = document.querySelector('#o_xw'); return JSON.stringify({ text: b.innerText.replace(/\\s+/g, ' '),
    add: !!b.querySelector('[data-act="oxw-edit"]'), primary: b.querySelectorAll('.btn--primary').length, formHidden: b.querySelector('[data-oxw-form]').hidden }); })()`).then((t) => JSON.parse(String(t)));
  ok('  ADD EXTRA WORK, quiet (never a second primary button), the form folded away', before.add && before.primary === 0 && before.formHidden, before);
  eq('  tap ADD EXTRA WORK', await click('#o_xw [data-act="oxw-edit"]'), 'OK'); await sleep(300);
  eq('  the rate is pre-filled at $32', await js(`document.getElementById('o_xw_rate').value`), '32');
  await js(`(function(){ document.getElementById('o_xw_desc').value = 'Move old wood out of porch rack'; document.getElementById('o_xw_est').value = '60'; return 1; })()`);
  await js(`(function(){ var b = document.querySelector('#o_xw'); b.scrollIntoView({ block: 'center' }); return 1; })()`);
  await chrome.screenshot('extra-work-operator-form-390');
  eq('  SAVE EXTRA WORK', await click('#o_xw [data-act="oxw-save"]'), 'OK');
  ok('  the sheet reads it back', await waitFor(`document.querySelector('#o_xw[data-has-line="1"] [data-oxw-line]')`, 10000));
  const after = await js(`document.querySelector('#o_xw').innerText.replace(/\\s+/g, ' ')`).then(String);
  ok('  "Move old wood out of porch rack", "$32 an hour", "about 1 h", "not timed yet"',
    /Move old wood out of porch rack/.test(after) && /\$32 an hour/.test(after) && /about 1 h/.test(after) && /not timed yet/.test(after), after);
  eq('  nothing sideways at 390', await sideways(), false);
  await chrome.screenshot('extra-work-operator-saved-390');
  const stored = sql(`SELECT description || '|' || rate_cents_per_hour || '|' || estimate_minutes FROM order_extra_work WHERE order_id = ${lit(A.order)} AND removed_at IS NULL`);
  eq('  stored on the server', stored, 'Move old wood out of porch rack|3200|60');
  /* The typed run's order gets its line through the same API. */
  const pB = await api('/api/operator/orders/' + RUNS[1].order + '/extra-work', { method: 'PUT', body: { description: 'Move old wood out of porch rack', rate: '32' } });
  eq('the second order’s line (API)', pB.status, 200);

  for (const run of RUNS) {
    const ap = await approveDay((p, x = {}) => api(p, x), run.day);
    ok(run.tag + ': its day is approved and sent', ap.ok, { status: ap.status, data: ap.data && J(ap.data).slice(0, 300) });
    run.stopId = sql(`SELECT id FROM route_stops WHERE order_id = ${lit(run.order)} AND status != 'CANCELED'`);
    eq(run.tag + ':   frozen at $315 (wood + accepted fee; the work is not timed yet)', Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(run.stopId)}`)), 31500);
  }

  /* ================================================================ DRIVER */
  for (const run of RUNS) {
    console.log('\n== Driver, ' + run.width + ' px, ' + run.how + ' ==');
    await network(true);
    await chrome.setViewport(run.width, run.height);
    await chrome.goto(API + '/'); await sleep(900);
    await js(`(function(){ try { localStorage.clear(); } catch (e) {}
      localStorage.setItem('hsfDriverDeviceToken_v1', ${J(run.token)});
      localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ deliveryDate: ${J(run.day)}, configured: true, settingsVersion: 3,
        driverName: ${J('ZZ Extrawork Driver ' + run.tag + ' ' + stamp)}, loadLocation: 'The barn' })); return 1; })()`);
    await chrome.goto(API + '/?xw=' + Date.now()); await sleep(2200);
    await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); return 1; })()`);
    await sleep(3000);
    const held = await stopJs(run.order, `return JSON.stringify({ x: s.extraWork, amount: s.amountDue });`).then((t) => JSON.parse(String(t)));
    eq('the stop arrives with the extra work and $315', [held.x && held.x.description, held.x && held.x.rateCents, held.amount],
      ['Move old wood out of porch rack', 3200, '315.00']);

    /* The stop card: "Drive to ..." with the order check. */
    await stopJs(run.order, `if (!sh.startedAt) sh.startedAt = Date.now();
      (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
      sh.startRouteSent = true; sh.truckConfirmed = true;
      s.flow.etaTextSent = true; s.flow.startedDriving = true; s.flow.enoughWood = true; s.flow.step = 'navigate';
      a.saveShift(); location.hash = '#/stop/' + s.id; a.render(); return 'OK';`);
    await sleep(700);
    const card = await js(`(function(){ var b = document.querySelector('#main [data-extra-work]'); return b ? b.innerText.replace(/\\s+/g, ' ') : ''; })()`).then(String);
    ok('the stop card says it: what, $32 an hour, time it', /Extra work by the hour/i.test(card) && /Move old wood out of porch rack/.test(card) &&
      /\$32 an hour/.test(card) && /Time it/.test(card), card);
    if (run.how === 'TIMER') ok('  with the estimate ("about 1 h")', /about 1 h/.test(card), card);
    ok('  and "They owe" adds "+ $32 an hour for the extra work"', /\+ \$32 an hour for the extra work/.test(await screenText()), (await screenText()).slice(0, 400));
    if (run.how === 'TIMER') await chrome.screenshot('extra-work-stop-card-' + run.width);

    /* From here, no signal. */
    await network(false);
    await stopJs(run.order, `s.flow.parked = true; s.flow.present = true; s.flow.cardReviewed = true; s.flow.agendaSaid = 'YES';
      s.flow.arrivedAt = Date.now() - 5400000; s.flow.serviceStartedAt = Date.now() - 5400000;
      ['placement','agenda','moisture','delivered','neat','cleanup','photo','shown'].forEach(function (k) { s.flow.checks[k] = true; });
      s.flow.checks.shown = false; s.flow.loads[0] = [210]; s.flow.visual = ['MATCHES']; s.flow.photoSent = true;
      s.flow.woodDoor = String(s.woodType || 'NORMAL').toUpperCase();
      s.flow.step = 'final'; a.saveShift(); a.render(); return 'OK';`);
    await sleep(500);
    eq('"<name> is happy with it" on the last work page', await click('#actionbar [data-act="rd-shown"]'), 'OK'); await sleep(600);
    ok('the next page is EXTRA WORK, before payment', await has('[data-extra-page]'), (await screenText()).slice(0, 300));
    const pg = await screenText();
    ok('  what and the rate, in sight', /Move old wood out of porch rack/.test(pg) && /\$32 an hour/.test(pg), pg.slice(0, 300));
    const step = await js(`(function(){ var l = document.querySelector('[data-step-label]'); return l ? l.getAttribute('data-step-label') : ''; })()`);
    ok('  it is one numbered step of the stop', /^\d+\/\d+$/.test(String(step)), step);

    if (run.how === 'TIMER') {
      eq('  one main button: Start the timer', await js(`(document.querySelector('#actionbar .rd-main') || {}).getAttribute ? document.querySelector('#actionbar .rd-main').getAttribute('data-act') : ''`), 'xw-start');
      eq('Start the timer', await click('#actionbar [data-act="xw-start"]'), 'OK'); await sleep(1300);
      const c1 = await js(`(document.getElementById('xwClock') || {}).textContent || ''`);
      ok('  the clock runs on screen', /^0:00:0[1-9]$/.test(String(c1)) || /^0:00:\d\d$/.test(String(c1)), c1);
      eq('  the one main button is now Stop the timer', await js(`document.querySelector('#actionbar .rd-main').getAttribute('data-act')`), 'xw-stop');
      /* FINISH from anywhere is refused while the work is not timed. */
      await js(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act', 'finish-stop'); b.setAttribute('data-id', ${J('')} );
        var s = (HSFApp.getShift().stops || []).find(function (x) { return x.sharedOrderId === ${J(run.order)}; }); b.setAttribute('data-id', s.id);
        b.hidden = true; document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
      await sleep(500);
      const st0 = await stopJs(run.order, `return JSON.stringify({ status: s.status, step: s.flow.step });`).then((t) => JSON.parse(String(t)));
      eq('  FINISH THE STOP is refused while the timer runs (still PENDING, back on Extra work)', [st0.status, st0.step], ['PENDING', 'extrawork']);
      /* 1 h 13 min of work. */
      await stopJs(run.order, `s.flow.extraStartedAt = Date.now() - 73 * 60000 - 10000; a.saveShift(); a.render(); return 'OK';`);
      await sleep(400);
      await chrome.screenshot('extra-work-timer-running-' + run.width);
      eq('Stop the timer', await click('#actionbar [data-act="xw-stop"]'), 'OK'); await sleep(500);
    } else {
      eq('"Type the minutes instead"', await click('#actionbar [data-act="xw-type"]'), 'OK'); await sleep(400);
      eq('  Next waits for the minutes', await js(`(document.querySelector('#actionbar [data-act="step-next"]') || {}).disabled === true`), true);
      await chrome.focus('input[data-bind$=".flow.extraTyped"]');
      await chrome.typeText('1:13');
      await sleep(400);
      await js(`(function(){ var i = document.querySelector('input[data-bind$=".flow.extraTyped"]'); i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
      await sleep(400);
    }
    const done = await js(`(function(){ var m = document.querySelector('[data-extra-minutes]'); var c = document.querySelector('[data-extra-charge]');
      return JSON.stringify({ minutes: m ? m.getAttribute('data-extra-minutes') : null, charge: c ? c.getAttribute('data-extra-charge') : null,
        text: (c ? c.innerText : '').replace(/\\s+/g, ' ') }); })()`).then((t) => JSON.parse(String(t)));
    if (run.how === 'TIMER') eq('  73 minutes on the timer', done.minutes, '73');
    eq('  $39 (1 h 13 min at $32 an hour, to the nearest dollar)', done.charge, '3900');
    ok('  in words', /1 h 13 min at \$32 an hour = \$39/.test(done.text), done);
    eq('  nothing sideways', await sideways(), false);
    await chrome.screenshot('extra-work-timed-' + run.how.toLowerCase() + '-' + run.width);
    eq('Next', await click('#actionbar [data-act="step-next"]'), 'OK'); await sleep(600);

    /* PAYMENT: package + accepted fee + rate x time. */
    const pay = await js(`(function(){ var v = document.querySelector('.rd-money'); var x = document.querySelector('[data-extra-line]'); var f = document.querySelector('[data-fee-line]');
      var r = v ? v.getBoundingClientRect() : null;
      return JSON.stringify({ owes: v ? v.textContent.trim() : null, extra: x ? x.innerText.replace(/\\s+/g, ' ') : '', fee: f ? f.innerText.replace(/\\s+/g, ' ') : '',
        inside: !!r && r.left >= 0 && r.right <= window.innerWidth + 0.5 }); })()`).then((t) => JSON.parse(String(t)));
    eq('PAYMENT SCREEN: they owe $354.00 ($295 + $20 fee + $39 work)', pay.owes, '$354.00');
    ok('  the work and its time are said', /\+ \$39\.00 extra work: 1 h 13 min at \$32 an hour = \$39/.test(pay.extra), pay);
    ok('  the wood and fee line still splits the package from the fee ($295 + $20)', /\$295\.00 for the wood \+ \$20\.00 delivery fee/.test(pay.fee), pay);
    ok('  the amount is fully on screen', pay.inside, pay);
    /* The code screen a Venmo or Zelle customer would see shows the same figure (payCodeHtml reads stopDueCents). */
    eq('  the Venmo code screen would show $354.00 too', await stopJs(run.order, `s.result.payMethod = 'VENMO'; s.flow.payCodeDone = false; a.render();
      var t = (document.querySelector('[data-pay-code-amount]') || {}).textContent || ''; s.result.payMethod = ''; s.flow.payAutoSkip = true; a.saveShift(); a.render(); return t;`), '$354.00');
    await sleep(400);
    await chrome.screenshot('extra-work-payment-' + run.how.toLowerCase() + '-' + run.width);
    eq('he picks CASH', await click('[data-act="pay-method"][data-v="CASH"]'), 'OK'); await sleep(400);
    eq('  "I have the $354.00"', await js(`(function(){ var b = document.querySelector('[data-pay-exact] [data-act="rd-pay-exact"]'); if (!b) return 'MISSING';
      var t = b.textContent.trim(); b.click(); return t; })()`), 'I have the $354.00');
    await sleep(400);
    eq('he moves on', await click('#actionbar [data-act="step-next"]'), 'OK'); await sleep(600);
    await stopJs(run.order, `s.result.reviewOutcome = 'ALREADY REVIEWED'; s.flow.pulledAway = true; s.flow.thankYouSent = true; s.flow.step = 'complete';
      a.saveShift(); a.render(); return 'OK';`);
    await sleep(500);
    eq('FINISH THE STOP', await click('[data-act="finish-stop"]'), 'OK'); await sleep(800);
    eq('  the stop is done on the phone', await stopJs(run.order, `return s.status;`), 'COMPLETE');
    eq('  nothing reached the server while offline', Number(sql(`SELECT COUNT(*) FROM revenue_entries WHERE route_stop_id = ${lit(run.stopId)}`)), 0);

    console.log('-- signal back --');
    await network(true);
    await js(`(function(){ try { if (HSF.shared.flush) HSF.shared.flush(); } catch (e) {} return 1; })()`);
    let ledger = '';
    for (let t = 0; t < 30 && !ledger; t++) {
      await sleep(1000);
      if (t % 5 === 4) await js(`(function(){ try { if (HSF.shared.flush) HSF.shared.flush(); } catch (e) {} return 1; })()`);
      ledger = sql(`SELECT amount_cents FROM revenue_entries WHERE route_stop_id = ${lit(run.stopId)} AND status <> 'VOID'`);
    }
    eq('the ledger booked $354', Number(ledger), 35400);
    eq('the stop collects $354', Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(run.stopId)}`)), 35400);
    eq('the cash recorded is $354', Number(sql(`SELECT COALESCE(verified_amount_cents, -1) FROM payment_status WHERE route_stop_id = ${lit(run.stopId)}`)), 35400);
    eq('the line: 73 minutes, ' + run.how + ', $39', sql(`SELECT minutes || '|' || minutes_source || '|' || charge_cents FROM order_extra_work WHERE order_id = ${lit(run.order)} AND removed_at IS NULL`),
      '73|' + run.how + '|3900');
    eq('the order is charged $39', sql(`SELECT extra_work_cents FROM orders WHERE id = ${lit(run.order)}`), '3900');
    eq('nobody is chased for a mismatch or an untimed job', sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(run.stopId)}
      AND type IN ('PAYMENT_MISMATCH', 'EXTRA_WORK_NOT_TIMED') AND resolved = 0`), '0');
    const evs = sql(`SELECT group_concat(json_extract(event_payload_json, '$.extra_work_minutes'), ',') FROM completion_events WHERE route_stop_id = ${lit(run.stopId)} AND event_type IN ('PAYMENT', 'COMPLETE')`);
    ok('  the minutes went out with PAYMENT and COMPLETE', /^73,73$/.test(evs), evs);
  }
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + J(String((e && e.stack) || e)).slice(0, 800));
} finally {
  try { await network(true); } catch {}
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
