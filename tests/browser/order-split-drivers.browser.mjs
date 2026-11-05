/* ONE ORDER SPLIT BETWEEN TWO DRIVERS, ON THE SCREENS (split-order-1, Operator 5.0H.165.0, Driver 4.33.0 / v110).
 *
 * Owner 11/5: "make sure the app is ready to split one order across two drivers or multiple drivers." Ryan Hyllingham's three
 * Juniors for 8-11: 2 with Conrad, 1 with Sawyer. The backend suite (order-split-drivers) proves the plan, approval, money
 * and texts. This proves what the people read:
 *
 *   OPERATOR  (390, then 200% text) the order sheet: "Split between drivers" -> SPLIT BETWEEN DRIVERS (quiet, never a
 *             second primary) -> one block per driver, already Conrad 2 / Sawyer 1 -> SAVE SPLIT reads back
 *             "Conrad: 2 Juniors", "Sawyer: 1 Junior", "Whoever gets there last collects the payment". No sideways
 *             scroll at 390 or at 200% text.
 *   DRIVER    the driver whose part does not collect: only his part, "Part x of 2 · bring" his share, "No payment
 *             at this stop, collected by <first name>", the door statement and "What to say" name that driver, and the last page
 *             is "No payment at this stop." The driver who collects is asked how they paid, for the whole $885.
 *
 *     node tests/browser/order-split-drivers.browser.mjs
 *
 * Invented names and streets, 555-01xx numbers only. */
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
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 11106, count: 1 });
async function driver(first, cap, i) {
  const dv = await api('/api/operator/drivers', { body: { display_name: first + ' Zzsplit' + stamp, phone: '(555) 018-' + String(1000 + i),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = dv.data && dv.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: cap, evidence_note: 'split-drivers fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: id, response: 'YES', requested_start: '07:00' } });
  return { id, token: dv.data && dv.data.device_token, first, name: first + ' Zzsplit' + stamp };
}
const conrad = await driver('Conrad', 2.45, 1);
const sawyer = await driver('Sawyer', 1.9, 2);
ok('two paired phones', !!conrad.token && !!sawyer.token);
const made = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'splitdrv-phone-' + stamp,
  customer_name: 'Ryan Zzhybl' + stamp.slice(-3), title: 'Mr.', phone: '(555) 019-' + stamp.slice(-4), address: '7 Invented Splitway, Cumming',
  service: 'STACKED', payment_preference: 'CASH', requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(),
  time_window: '8:00am-11:00am', time_commitment: '8:00am-11:00am', items: [{ package: 'JUNIOR', quantity: 3 }] } });
const ORDER = made.data && made.data.order_id;
ok('a 3-Junior order, 8-11', !!ORDER, made.data);

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var b = document.querySelector(${J(sel)}); if (!b) return 'MISSING'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const waitFor = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(`(function(){ try { return !!(${expr}); } catch (e) { return false; } })()`)) return true; await sleep(250); } return false; };
const screenText = () => js(`(function(){ return ((document.getElementById('main') || document.body).innerText || '').replace(/\\s+/g, ' '); })()`).then(String);
const sideways = () => js(`document.documentElement.scrollWidth > window.innerWidth + 1`);
const boxText = () => js(`(function(){ var b = document.querySelector('#o_split'); return b ? b.innerText.replace(/\\s+/g, ' ') : ''; })()`).then(String);

try {
  /* ================================================================ OPERATOR */
  console.log('\n== Operator: the order sheet, SPLIT BETWEEN DRIVERS ==');
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await sleep(1800);
  await js(`(function(){
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return new Promise(function(r){setTimeout(function(){r('PIN')},2200)})}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      document.getElementById('deviceLabel').value='Split drivers '+Date.now();
      var np=document.getElementById('newPin'); if(np) np.value='3131';
      document.getElementById('secretInput').value=${J(OP)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){setTimeout(function(){r('ENROLLED')},3200)})}
    return 'OPEN';})()`);
  ok('signed in', await chrome.waitForOperator('open', 30000));
  await js(`(function(){var b=document.createElement('button');b.setAttribute('data-act','order-edit');b.setAttribute('data-id',${J(ORDER)});b.hidden=true;(document.getElementById('main')||document.body).appendChild(b);b.click();b.remove();return 1;})()`);
  ok('the order sheet opens with "Split between drivers"', await waitFor(`document.querySelector('#opSheet #o_split[data-has-split="0"]')`, 15000));
  const before = await js(`(function(){ var b = document.querySelector('#o_split'); return JSON.stringify({
    go: !!b.querySelector('[data-act="ospl-edit"]'), primary: b.querySelectorAll('.btn--primary').length, formHidden: b.querySelector('[data-ospl-form]').hidden }); })()`).then((t) => JSON.parse(String(t)));
  ok('  SPLIT BETWEEN DRIVERS, quiet, the form folded away', before.go && before.primary === 0 && before.formHidden, before);
  eq('  tap SPLIT BETWEEN DRIVERS', await click('#o_split [data-act="ospl-edit"]'), 'OK');
  ok('  one block per driver', await waitFor(`document.querySelectorAll('#o_split [data-ospl-row]').length === 2`, 10000));
  eq('  and the button that opened it is out of the way', await js(`(function(){ var b = document.querySelector('#o_split [data-ospl-buttons]');
    return !!b && b.getBoundingClientRect().height === 0; })()`), true);
  const form = await js(`JSON.stringify({ d1: document.getElementById('o_spl_d1').value, d2: document.getElementById('o_spl_d2').value,
    q1: document.getElementById('o_spl_q1_JUNIOR').value, q2: document.getElementById('o_spl_q2_JUNIOR').value,
    collects: document.getElementById('o_spl_collects').value,
    add: !!document.querySelector('#o_split [data-act="ospl-add"]') })`).then((t) => JSON.parse(String(t)));
  eq('  already Conrad 2 Juniors, Sawyer 1, whoever gets there last collects', [form.d1, form.q1, form.d2, form.q2, form.collects],
    [conrad.id, '2', sawyer.id, '1', '']);
  eq('  nothing sideways at 390', await sideways(), false);
  await js(`(function(){ document.querySelector('#o_split').scrollIntoView({ block: 'start' }); return 1; })()`);
  await chrome.screenshot('split-drivers-operator-form-390');
  /* 200% text: the phone's own setting must still fit (hsf-operator-css-is-rem). */
  await js(`(function(){ document.documentElement.style.fontSize = '200%'; return 1; })()`); await sleep(300);
  eq('  nothing sideways at 200% text', await sideways(), false);
  await chrome.screenshot('split-drivers-operator-form-390-200pct');
  await js(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`); await sleep(200);
  eq('  SAVE SPLIT', await click('#o_split [data-act="ospl-save"]'), 'OK');
  ok('  the sheet reads it back', await waitFor(`document.querySelector('#o_split[data-has-split="1"]')`, 15000));
  const saved = await boxText();
  ok('  "Conrad: 2 Juniors", "Sawyer: 1 Junior", "Whoever gets there last collects the payment"',
    /Conrad: 2 Juniors/.test(saved) && /Sawyer: 1 Junior/.test(saved) && /Whoever gets there last collects the payment/.test(saved), saved);
  ok('  with CHANGE and MERGE BACK INTO ONE', await js(`!!document.querySelector('#o_split [data-act="ospl-edit"]') && !!document.querySelector('#o_split [data-act="ospl-merge"]')`));
  eq('  stored on the server', sql(`SELECT GROUP_CONCAT(part_key || ':' || items_json, ' ') FROM (SELECT * FROM order_split_parts WHERE order_id = ${lit(ORDER)} AND merged_at IS NULL ORDER BY part_key)`),
    '1:[{"package":"JUNIOR","quantity":2}] 2:[{"package":"JUNIOR","quantity":1}]');
  await js(`(function(){ document.querySelector('#o_split').scrollIntoView({ block: 'start' }); return 1; })()`); await sleep(200);
  await chrome.screenshot('split-drivers-operator-saved-390');

  const ap = await approveDay((p, x = {}) => api(p, x), DAY);
  ok('the day is approved and sent', ap.ok, { status: ap.status, data: ap.data && J(ap.data).slice(0, 400) });
  const payerId = sql(`SELECT r.driver_id FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.order_id = ${lit(ORDER)}
    AND json_extract(s.operational_snapshot_json, '$.visit.final') = 1`);
  const payer = payerId === conrad.id ? conrad : sawyer;
  const other = payer === conrad ? sawyer : conrad;
  ok('one of the two collects', payerId === conrad.id || payerId === sawyer.id, payerId);

  /* ================================================================ DRIVER */
  const phoneFor = async (d) => {
    await chrome.goto(API + '/');
    await sleep(900);
    await js(`(function(){
      try { localStorage.clear(); } catch (e) {}
      localStorage.setItem('hsfDriverDeviceToken_v1', ${J(d.token)});
      localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ deliveryDate: ${J(DAY)}, configured: true, settingsVersion: 3,
        driverName: ${J(d.name)}, loadLocation: 'The barn' }));
      return 1; })()`);
    await chrome.goto(API + '/?split=' + Date.now());
    await sleep(2200);
    await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: true }); return 1; })()`);
    await waitFor(`(window.HSFApp.getShift().stops || []).some(function (x) { return x.sharedOrderId === ${J(ORDER)}; })`, 20000);
    return js(`JSON.stringify((window.HSFApp.getShift().stops || []).filter(function (x) { return x.sharedOrderId === ${J(ORDER)}; })
      .map(function (s) { return { id: s.id, visit: s.visit, obligation: s.paymentObligation, amountDue: s.amountDue }; }))`)
      .then((t) => JSON.parse(String(t || '[]')));
  };
  const standAt = (localId, step) => js(`(function(){
    var a = window.HSFApp; var sh = a.getShift();
    if (!sh.startedAt) sh.startedAt = Date.now();
    (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
    sh.startRouteSent = true; sh.truckConfirmed = true;
    var s = (sh.stops || []).find(function (x) { return x.id === ${J(localId)}; });
    if (!s) return 'NO_STOP';
    s.flow.parked = true; s.flow.present = true; s.flow.cardReviewed = true; s.flow.enoughWood = true;
    s.flow.etaTextSent = true; s.flow.startedDriving = true;
    s.flow.arrivedAt = Date.now() - 900000; s.flow.serviceStartedAt = Date.now() - 900000;
    ['placement','agenda','moisture','delivered','neat','cleanup','photo','shown'].forEach(function (k) { s.flow.checks[k] = true; });
    s.flow.visual = { 0: 'MATCHES' }; s.flow.photoSent = true;
    s.flow.step = ${J(step)};
    a.saveShift();
    window.location.hash = '#/stop/' + s.id;
    a.render();
    return 'OK'; })()`);
  const stepOf = (localId) => js(`(function(){ var s = (window.HSFApp.getShift().stops || []).find(function (x) {
    return x.id === ${J(localId)}; }); return s && s.flow ? s.flow.step : null; })()`);

  console.log('\n== ' + other.first + ': his part, nothing to collect ==');
  const mine = await phoneFor(other);
  eq('his phone has only his part', mine.length, 1);
  ok('  a part of 2, NO_PAYMENT_DUE, collected by ' + payer.first, mine[0] && mine[0].visit && mine[0].visit.split && mine[0].visit.count === 2 &&
    mine[0].obligation === 'NO_PAYMENT_DUE' && mine[0].visit.collectorFirstName === payer.first, mine[0]);
  eq('he can stand at his part', mine[0] ? await standAt(mine[0].id, 'navigate') : 'NO_STOP', 'OK');
  await sleep(800);
  const drive = await screenText();
  ok("  \"Part x of 2 · bring\" his part", /Part [12] of 2 · bring /.test(drive) && !/Trip: /.test(drive), drive.slice(0, 500));
  ok('  "No payment at this stop, collected by ' + payer.first + '."', new RegExp('No payment at this stop, collected by ' + payer.first + '\\.').test(drive), drive.slice(0, 600));
  ok('  never "Trip" or "last trip"', !/Trip [12] of 2|last trip/.test(drive), drive.slice(0, 600));
  eq('  nothing sideways at 390', await sideways(), false);
  await chrome.screenshot('split-drivers-driver-part-390');
  eq('at the door', mine[0] ? await standAt(mine[0].id, 'door') : 'NO_STOP', 'OK');
  await sleep(600);
  const door = await screenText();
  ok('  the door statement says ' + payer.first + ' will collect payment', new RegExp(payer.first + ' will collect payment').test(door), door.slice(0, 600));
  eq('the agenda', mine[0] ? await standAt(mine[0].id, 'agenda') : 'NO_STOP', 'OK');
  await sleep(600);
  const words = String(await js(`(function(){ var d = document.querySelector('[data-agenda-words]'); return d ? d.textContent.replace(/\\s+/g, ' ') : ''; })()`));
  ok('  "What to say" there says ' + payer.first + ' will collect payment', new RegExp(payer.first + ' will collect payment').test(words), words.slice(0, 500));
  eq('from the last delivery step', mine[0] ? await standAt(mine[0].id, 'final') : 'NO_STOP', 'OK');
  await sleep(600);
  eq('  he can move on', await js(`(function(){ var b = document.querySelector('#actionbar [data-act="rd-shown"]'); if (!b) return 'NO'; b.click(); return 'OK'; })()`), 'OK');
  await sleep(700);
  eq('  the next page is "no payment" (no payment step, no review)', mine[0] ? await stepOf(mine[0].id) : null, 'nopay');
  const nopay = await screenText();
  ok('  "No payment at this stop." and "' + payer.first + ' collects the payment for the whole order."',
    /No payment at this stop\./.test(nopay) && new RegExp(payer.first + ' collects the payment for the whole order').test(nopay), nopay.slice(0, 400));
  await chrome.screenshot('split-drivers-driver-nopay-390');

  console.log('\n== ' + payer.first + ': his part collects the whole order ==');
  const his = await phoneFor(payer);
  eq('his phone has only his part', his.length, 1);
  ok('  it collects the whole $' + '(3 Juniors)', his[0] && his[0].obligation === 'PAYMENT_DUE' && his[0].visit && his[0].visit.final === true, his[0]);
  eq('from the last delivery step', his[0] ? await standAt(his[0].id, 'final') : 'NO_STOP', 'OK');
  await sleep(600);
  eq('  he can move on', await js(`(function(){ var b = document.querySelector('#actionbar [data-act="rd-shown"]'); if (!b) return 'NO'; b.click(); return 'OK'; })()`), 'OK');
  await sleep(700);
  eq('  and the next step is payment', his[0] ? await stepOf(his[0].id) : null, 'payment');
  const pay = await screenText();
  ok('  which asks how they paid, for the whole order', /How did .+ pay\?/i.test(pay) && new RegExp('\\$' + his[0].amountDue.replace('.', '\\.')).test(pay), pay.slice(0, 300));
  await chrome.screenshot('split-drivers-driver-payment-390');
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + J(String(e && e.message || e)));
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
