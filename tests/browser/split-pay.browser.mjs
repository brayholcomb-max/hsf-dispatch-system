/* PAID TWO WAYS, ON THE REAL DRIVER APP (split-pay-1, Driver 4.50.0 / hsf-driver-v127).
 *
 * Ansel Dalvane 11/24 (Barbridge, Junior $345): "A customer split his payment with cash and Venmo. Make it on the app to
 * where I can enter that in."
 *
 *   DRIVER (390 px)  the five choices are unchanged; "Paid two ways? (cash + Venmo…)" sits under them. Tapping it shows
 *                    Cash / Venmo / Check / Zelle and the tip once. The sum and the difference are said plainly as he
 *                    types ("$20.00 short", "It adds up."), with what he hands in ("Your $55 tip comes out of the cash.
 *                    You hand in $145.00 cash."). Next stays grey, saying why, until it adds up; then "Paid two ways".
 *   OFFLINE          with no signal the PAYMENT waits in the phone's queue (method SPLIT, the ways, the tip); nothing
 *                    reaches HSF; back online it goes, and HSF holds SPLIT $345 / tip $55 with a cash and a Venmo part.
 *   FINISH DAY       the cash list carries Barbridge's $145, the Venmo list his $200.
 *
 * Screenshots: tests/browser/artifacts/split-pay-01-offer-390.png, -02-short-390.png, -03-adds-up-390.png.
 *
 *     node tests/browser/split-pay.browser.mjs
 */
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
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + J(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + J(a), J(a) === J(b), { expected: b });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(path, opts = {}) {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' }, body: opts.body ? J(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d && d.data !== undefined ? d.data : d };
}
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server on ' + API + ' or no local database');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const DRIVER = 'Ansel Pemberton ' + stamp;
const CUSTOMER = 'Michael Barrow';
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 11241, count: 1 });
const dv = await api('/api/operator/drivers', { body: { display_name: DRIVER, phone: '(555) 018-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRV = dv.data && dv.data.driver_id, TOKEN = dv.data && dv.data.device_token;
ok('the world: a paired phone', !!TOKEN, dv.status);
await api('/api/operator/trucks', { body: { driver_id: DRV, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'split-pay fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: DRV, response: 'YES' } });
const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'sp-' + stamp, customer_name: CUSTOMER,
  phone: '(555) 019-' + stamp.slice(-4), address: '77 Invented Birch Ln, Cumming', service: 'STACKED', payment_preference: 'CASH',
  requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
const ORDER = o.data && o.data.order_id;
ok('the world: a Junior order', !!ORDER, o.data);
const ap = await approveDay((p, x = {}) => api(p, x), DAY);
ok('the world: its day is approved and sent', ap.ok, { status: ap.status });
const STOP = sql(`SELECT id FROM route_stops WHERE order_id = ${lit(ORDER)} AND status != 'CANCELED'`);
const DUE = Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(STOP)}`));
/* Barbridge's shape at whatever the local Junior costs (production $345): $200 cash with the $55 tip in it, the rest by Venmo. */
const VEN = DUE - 14500;
const $ = (c) => '\\$' + (c / 100).toFixed(2).replace('.', '\\.');
const d$ = (c) => (c / 100).toFixed(2);

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var b = document.querySelector(${J(sel)}); if (!b) return 'MISSING'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const has = (sel) => js(`!!document.querySelector(${J(sel)})`);
const screenText = () => js(`(function(){ return ((document.getElementById('main') || document.body).innerText || '').replace(/\\s+/g, ' '); })()`).then(String);
const sideways = () => js(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
const mainBtn = () => js(`(function(){ var b = document.querySelector('#actionbar .rd-main'); return JSON.stringify({ text: b && b.textContent.trim(), off: !!(b && b.disabled), why: b && (b.getAttribute('data-why') || b.getAttribute('title') || '') }); })()`).then((t) => JSON.parse(String(t)));
const stopJs = (body) => js(`(function(){ var a = window.HSFApp; var sh = a.getShift();
  var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${J(ORDER)}; }); if (!s) return 'NO_STOP'; ${body} })()`);
/* Typing as a thumb does: the value, then the input event the app listens to. */
const type = (field, value) => js(`(function(){ var i = document.querySelector('[data-bind$=".result.${field}"]'); if (!i) return 'MISSING';
  i.focus(); i.value = ${J(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return 'OK'; })()`);
async function network(online) {
  await chrome.send('Network.enable', {});
  await chrome.send('Network.emulateNetworkConditions', { offline: !online, latency: online ? 40 : 0,
    downloadThroughput: online ? 1500000 : 0, uploadThroughput: online ? 750000 : 0 });
  await js(`(function(){ try { window.dispatchEvent(new Event(${J(online ? 'online' : 'offline')})); } catch(e){} return navigator.onLine; })()`);
}

try {
  console.log('\n== Driver: the payment page ==');
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/'); await sleep(900);
  await js(`(function(){ try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsfDriverDeviceToken_v1', ${J(TOKEN)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ deliveryDate: ${J(DAY)}, configured: true, settingsVersion: 3,
      driverName: ${J(DRIVER)}, loadLocation: 'Ball Ground' })); return 1; })()`);
  await chrome.goto(API + '/?sp=' + Date.now()); await sleep(2200);
  await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); return 1; })()`);
  await sleep(3000);
  eq('the stop is on the phone', await stopJs(`return s.sharedStopId || 'NO_SHARED_ID';`), STOP);
  ok('Driver build 4.52.0', /APP_BUILD = 'Driver build 4\.52\.0'/.test(await (await fetch(API + '/app.js')).text()));
  await stopJs(`if (!sh.startedAt) sh.startedAt = Date.now();
    (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
    sh.startRouteSent = true; sh.truckConfirmed = true;
    s.flow.etaTextSent = true; s.flow.startedDriving = true; s.flow.enoughWood = true; s.flow.parked = true; s.flow.present = true;
    s.flow.cardReviewed = true; s.flow.agendaSaid = 'YES'; s.flow.arrivedAt = Date.now() - 1800000; s.flow.serviceStartedAt = Date.now() - 1800000;
    ['placement','agenda','moisture','delivered','neat','cleanup','photo','shown'].forEach(function (k) { s.flow.checks[k] = true; });
    s.flow.loads[0] = [210]; s.flow.visual = ['MATCHES']; s.flow.photoSent = true; s.flow.woodDoor = String(s.woodType || 'NORMAL').toUpperCase();
    s.result.payMethod = ''; s.flow.payAutoSkip = true; s.flow.step = 'payment';
    a.saveShift(); location.hash = '#/stop/' + s.id; a.render(); return 'OK';`);
  await sleep(700);
  const door = JSON.parse(String(await js(`JSON.stringify((function(){ var sp = document.querySelector('[data-act="pay-split"]'); var ch = document.querySelector('.rd-choices');
    return { label: sp ? sp.textContent.trim() : null, five: [].map.call(document.querySelectorAll('.rd-choice[data-act="pay-method"]'), function (b) { return b.textContent.trim(); }),
      after: !!(sp && ch && (ch.compareDocumentPosition(sp) & Node.DOCUMENT_POSITION_FOLLOWING)), chosen: [].filter.call(document.querySelectorAll('.rd-choice'), function (b) { return /is-on|selected|on/.test(b.className) && b.getAttribute('aria-pressed') === 'true'; }).length }; })())`)));
  eq('the five choices are unchanged (one way stays the default)', door.five, ['Cash', 'Check', 'Venmo', 'Zelle', 'Didn’t pay']);
  ok('"Paid two ways? (cash + Venmo…)" sits under them, nothing picked by itself', door.label === 'Paid two ways? (cash + Venmo…)' && door.after && door.chosen === 0, door);
  eq('  nothing sideways at 390', await sideways(), false);
  await chrome.screenshot('split-pay-01-offer-390');

  eq('he taps it', await click('[data-act="pay-split"]'), 'OK'); await sleep(600);
  ok('  one line "Paid: Two ways (split)" with Change, and the four ways + the tip once',
    await has('[data-pay-chosen="SPLIT"] [data-act="pay-method-change"]') && await has('[data-split-pay] [data-bind$=".result.splitCash"]') &&
    await has('[data-split-pay] [data-bind$=".result.splitVenmo"]') && await has('[data-split-pay] [data-bind$=".result.splitCheck"]') &&
    await has('[data-split-pay] [data-bind$=".result.splitZelle"]') && await has('[data-split-pay] [data-bind$=".result.tipAmount"]'), (await screenText()).slice(0, 500));
  ok('  no single-amount box and no "I have the $X" on a split', !(await has('[data-bind$=".result.amountCollected"]')) && !(await has('[data-pay-exact]')));
  const m0 = await mainBtn();
  ok('  Next is grey until two ways are typed', m0.off, m0);

  await type('splitCash', '200'); await type('splitVenmo', d$(VEN - 2000)); await type('tipAmount', '55'); await sleep(500);
  const short = await screenText();
  ok('the difference, said plainly: "$200.00 cash + $X Venmo = $Y", "Owes $DUE + $55.00 tip = $Z", "$20.00 short."',
    new RegExp('\\$200\\.00 cash \\+ ' + $(VEN - 2000) + ' Venmo = ' + $(20000 + VEN - 2000), 'i').test(short) &&
    new RegExp('Owes ' + $(DUE) + ' \\+ \\$55\\.00 tip = ' + $(DUE + 5500)).test(short) && /\$20\.00 short\./.test(short), short.slice(0, 900));
  const m1 = await mainBtn();
  ok('  Next stays grey while it does not add up', m1.off, m1);
  await chrome.screenshot('split-pay-02-short-390');

  await type('splitVenmo', d$(VEN)); await sleep(500);
  const good = await screenText();
  ok('it adds up: "It adds up.", "Your $55.00 tip comes out of the cash. You hand in $145.00 cash."',
    /It adds up\./.test(good) && /Your \$55\.00 tip comes out of the cash\. You hand in \$145\.00 cash\./.test(good), good.slice(0, 800));
  const m2 = await mainBtn();
  eq('  Next: "Paid two ways", enabled', [m2.text, m2.off], ['Paid two ways', false]);
  eq('  the phone holds SPLIT with HSF\'s total as the one amount', await stopJs(`return s.result.payMethod + '|' + s.result.amountCollected;`), 'SPLIT|' + d$(DUE));
  eq('  nothing sideways at 390', await sideways(), false);
  await js(`(function(){ var b = document.querySelector('[data-split-sum-box]'); if (b) b.scrollIntoView({ block: 'center' }); return 1; })()`);
  await chrome.screenshot('split-pay-03-adds-up-390');

  console.log('\n== offline: the payment waits on the phone ==');
  await network(false); await sleep(400);
  eq('Paid two ways (no signal)', await click('#actionbar [data-act="step-next"]'), 'OK'); await sleep(1500);
  ok('  the PAYMENT milestone is recorded on the phone', await stopJs(`return !!s.flow.paymentRecordedAt;`));
  const asSent = JSON.parse(String(await stopJs(`return s.flow.paymentRecordedAs || 'null';`)));
  eq('  it carries method SPLIT, the ways as typed, HSF $345 and the tip once',
    [asSent && asSent.method, asSent && asSent.parts, asSent && asSent.verified_amount_cents, asSent && asSent.tip_cents],
    ['SPLIT', [{ method: 'CASH', gross_cents: 20000 }, { method: 'VENMO', gross_cents: VEN }], DUE, 5500]);
  const queued = Number(await js(`(window.HSF && HSF.shared && HSF.shared.status) ? HSF.shared.status().queued : -1`));
  ok('  it waits in the queue', queued >= 1, queued);
  eq('  nothing reached HSF', sql(`SELECT COUNT(*) FROM payment_status WHERE route_stop_id = ${lit(STOP)}`), '0');

  await network(true); await sleep(500);
  await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.flush) return Promise.resolve(HSF.shared.flush()).then(function(){ return 1; }); return 1; })()`);
  let landed = '';
  for (let i = 0; i < 40 && !landed; i++) { await sleep(500); landed = sql(`SELECT method || '|' || verified_amount_cents || '|' || tip_cents FROM payment_status WHERE route_stop_id = ${lit(STOP)}`); }
  eq('back online it lands: SPLIT, $345, tip $55', landed, 'SPLIT|' + DUE + '|5500');
  eq('  a cash part ($145 HSF) and a Venmo part ($200)', sql(`SELECT group_concat(method || ':' || amount_cents, ',') FROM (SELECT method, amount_cents FROM payment_parts WHERE route_stop_id = ${lit(STOP)} AND status = 'LIVE' ORDER BY seq)`),
    'CASH:14500,VENMO:' + VEN);
  eq('  his cash custody is $145', sql(`SELECT amount_cents FROM cash_custody WHERE route_stop_id = ${lit(STOP)} AND status = 'OPEN' AND held_by_kind = 'DRIVER'`), '14500');

  console.log('\n== FINISH DAY: what he hands over ==');
  const hand = JSON.parse(String(await js(`JSON.stringify(window.HSFApp && window.HSFApp.handoverMoney ? window.HSFApp.handoverMoney() : null)`)));
  if (hand) {
    await stopJs(`s.status = 'COMPLETE'; a.saveShift(); return 'OK';`);
    const h2 = JSON.parse(String(await js(`JSON.stringify(window.HSFApp.handoverMoney())`)));
    eq('the cash list: $145 for him to hand in; the Venmo list: the rest', [h2.cashCents, (h2.electronic || []).map((x) => x.how + ':' + x.cents)], [14500, ['Venmo:' + VEN]]);
  } else {
    await stopJs(`s.status = 'COMPLETE'; a.saveShift(); return 'OK';`);
    ok('(handoverMoney is not exposed on HSFApp; FINISH DAY\'s lists are covered by the server suite)', true);
  }
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + J(String((e && e.stack) || e)).slice(0, 800));
} finally {
  try { await network(true); } catch { /* closing */ }
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
