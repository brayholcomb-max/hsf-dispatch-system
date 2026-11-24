/* driver-close-1 ON THE REAL APPS (Operator 5.0H.183.0 / Driver 4.45.0 / hsf-driver-v122), Sat 2026-11-14.
 *
 *   DRIVER (390 px)  THE TIP: the tip box is in sight on the payment page. Cash $11 over what is owed, Next asks once
 *                    "Is the extra $11.00 a tip for you?"; YES leaves the amount at what is owed and $11 in the tip, and
 *                    the PAYMENT reaches HSF that way (no "Collected vs due" card, the tip on the record once).
 *                    THE REFUSED CLOSE: the phone finished Carol Whitley, the finish never reached HSF. FINISH DAY says
 *                    "Your day is NOT closed" and "Did you deliver Carol Whitley?"; DELIVERED sends the missing finish
 *                    (late-COMPLETE, no time made up) and the day closes. Home said NOT closed while it was refused.
 *   OPERATOR (390)   Nancy Pruett: delivered, paid, photographed, never finished. TODAY's card has DRIVER SAYS DELIVERED;
 *                    the sheet says what it does; YES finishes the stop as the office's.
 *
 * Screenshots (believable made-up names): tests/browser/artifacts/driver-close-01-tip-box-390.png,
 * driver-close-02-tip-ask-390.png, driver-close-03-not-closed-390.png, driver-close-04-closed-390.png,
 * driver-close-05-today-card-390.png, driver-close-06-sheet-390.png.
 *
 *     node tests/browser/driver-close.browser.mjs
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
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' }, body: opts.body ? J(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d && d.data !== undefined ? d.data : d };
}
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server on ' + API + ' or no local database');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 11413, count: 1 });
const mkDriver = async (name, tail) => {
  const dv = await api('/api/operator/drivers', { body: { display_name: name + ' ' + stamp, phone: '(555) 0' + tail + '-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = dv.data && dv.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 6, evidence_note: 'driver-close fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: id, response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
  return { id, token: dv.data && dv.data.device_token, name: name + ' ' + stamp };
};
let ordSeq = 0;
const mkOrder = async (drv, customer) => {
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'dcb-' + stamp + '-' + (++ordSeq), customer_name: customer,
    phone: '(555) 04' + ordSeq + '-' + stamp.slice(-4), address: (20 + ordSeq) + ' Invented Laurel Way, Cumming', service: 'STACKED',
    payment_preference: 'CASH', requested_date: DAY, planned_date: DAY, time_window: '8:00am-6:00pm', source_timestamp: new Date().toISOString(),
    items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  const id = o.data && o.data.order_id;
  await api('/api/operator/route-pins', { body: { date: DAY, order_id: id, action: 'ASSIGN', driver_id: drv.id } });
  return id;
};
const stopOf = (orderId) => sql(`SELECT id FROM route_stops WHERE order_id = ${lit(orderId)} AND status != 'CANCELED' LIMIT 1`);
const ev = (drv, stopId, type, payload = {}, minsAgo = 0) => api('/api/driver/events', { token: drv.token, body: { events: [{
  event_id: 'dcb-' + stamp + '-' + stopId + '-' + type, route_stop_id: stopId, event_type: type, payload,
  client_created_at: new Date(Date.now() - minsAgo * 60000).toISOString() }] } });

const D = await mkDriver('Mason Pelletier', '51');
const E = await mkDriver('Tyler Brannon', '52');
const O_WHIT = await mkOrder(D, 'Dana Whitfield'), O_MART = await mkOrder(D, 'Carol Whitley'), O_ELLI = await mkOrder(D, 'Greg Ellison');
const O_SHORT = await mkOrder(E, 'Nancy Pruett');
const ap = await approveDay((p, x = {}) => api(p, x), DAY);
ok('the world: the day is approved and sent', ap.ok, { status: ap.status });
const S_WHIT = stopOf(O_WHIT), S_MART = stopOf(O_MART), S_ELLI = stopOf(O_ELLI), S_SHORT = stopOf(O_SHORT);
const ROUTE_D = sql(`SELECT route_id FROM route_stops WHERE id = ${lit(S_WHIT)}`), ROUTE_E = sql(`SELECT route_id FROM route_stops WHERE id = ${lit(S_SHORT)}`);
ok('the world: four stops on two routes', !!(S_WHIT && S_MART && S_ELLI && S_SHORT && ROUTE_D && ROUTE_E));
const DUE = Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(S_ELLI)}`));
/* He left the barn (the close needs a departure), Dana Whitfield is finished on HSF, Carol Whitley has everything but the
   finish, and Nancy Pruett (Tyler's) too. */
for (const drv of [D, E]) {
  const route = drv === D ? ROUTE_D : ROUTE_E;
  let dep = await api('/api/driver/readiness', { token: drv.token, body: { date: DAY, action: 'DEPART', route_id: route } });
  for (const m of ((dep.data && dep.data.error && dep.data.error.missing) || [])) {
    await api('/api/driver/readiness', { token: drv.token, body: { date: DAY, item_key: m.key, state: 'CONFIRMED', phase: 'DEPARTURE',
      route_id: route, write_key: 'dcb-' + stamp + '-rdy-' + drv.id + m.key } });
  }
  dep = await api('/api/driver/readiness', { token: drv.token, body: { date: DAY, action: 'DEPART', route_id: route } });
  ok('the world: ' + drv.name + ' left the barn', dep.status === 200, dep.status);
}
for (const [t, m] of [['PARKED', 120], ['DELIVERED', 100], ['PAYMENT', 99], ['PHOTO', 98], ['COMPLETE', 97]]) {
  await ev(D, S_WHIT, t, t === 'PAYMENT' ? { method: 'CASH', verified_amount_cents: DUE, tip_cents: 0 } : {}, m);
}
for (const [t, m] of [['PARKED', 70], ['DELIVERED', 50], ['PAYMENT', 49], ['PHOTO', 48]]) {
  await ev(D, S_MART, t, t === 'PAYMENT' ? { method: 'CASH', verified_amount_cents: DUE, tip_cents: 1500 } : {}, m);
}
for (const [t, m] of [['PARKED', 60], ['DELIVERED', 40], ['PAYMENT', 39], ['PHOTO', 38]]) {
  await ev(E, S_SHORT, t, t === 'PAYMENT' ? { method: 'CASH', verified_amount_cents: DUE, tip_cents: 2500 } : {}, m);
}
await api('/api/driver/day-close', { token: E.token, body: { route_id: ROUTE_E, closed_at: new Date().toISOString(), return_kind: 'BARN',
  write_key: 'dcb-e-' + stamp } });
/* TODAY looks back three weeks from the real business day, and fixture days are far in the future: Tyler's day is put
   three days back (this suite's own restored database), as Bowman's 11/7 sat in the past. */
const etToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const PAST = new Date(Date.parse(etToday + 'T12:00:00Z') - 3 * 86400000).toISOString().slice(0, 10);
sql(`UPDATE routes SET route_date = ${lit(PAST)} WHERE id = ${lit(ROUTE_E)}`);

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var b = document.querySelector(${J(sel)}); if (!b) return 'MISSING'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const has = (sel) => js(`!!document.querySelector(${J(sel)})`);
const waitFor = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(`!!(${expr})`)) return true; await sleep(250); } return false; };
const screenText = () => js(`(function(){ return ((document.getElementById('main') || document.body).innerText || '').replace(/\\s+/g, ' '); })()`).then(String);
const sideways = () => js(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
const stopJs = (stopId, body) => js(`(function(){ var a = window.HSFApp; var sh = a.getShift();
  var s = (sh.stops || []).find(function (x) { return x.sharedStopId === ${J(stopId)}; }); if (!s) return 'NO_STOP'; ${body} })()`);
const shot = async (name) => { await waitFor(`(document.getElementById('toast') || {}).hidden !== false`, 7000); await sleep(250); await chrome.screenshot(name); };
const flush = () => js(`(function(){ try { if (HSF.shared.flush) return Promise.resolve(HSF.shared.flush()).then(function(){ return 1; }); } catch (e) {} return 1; })()`);

try {
  /* ================================================================ DRIVER */
  console.log('\n== Driver: the phone ==');
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/'); await sleep(900);
  await js(`(function(){ try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsfDriverDeviceToken_v1', ${J(D.token)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ deliveryDate: ${J(DAY)}, configured: true, settingsVersion: 3,
      driverName: ${J(D.name)}, loadLocation: 'Ball Ground' })); return 1; })()`);
  await chrome.goto(API + '/?dc=' + Date.now()); await sleep(2200);
  await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); return 1; })()`);
  await sleep(3000);
  eq('Greg Ellison is on the phone', await stopJs(S_ELLI, `return s.sharedStopId;`), S_ELLI);
  ok('Driver build 4.50.0', /APP_BUILD = 'Driver build 4\.50\.0'/.test(await (await fetch(API + '/app.js')).text()));

  console.log('\n== Driver: the tip box, and the one tip question ==');
  await stopJs(S_ELLI, `var a2 = a; if (!sh.startedAt) sh.startedAt = Date.now();
    (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
    sh.startRouteSent = true; sh.truckConfirmed = true;
    s.flow.etaTextSent = true; s.flow.startedDriving = true; s.flow.enoughWood = true; s.flow.parked = true; s.flow.present = true;
    s.flow.cardReviewed = true; s.flow.agendaSaid = 'YES'; s.flow.arrivedAt = Date.now() - 1800000; s.flow.serviceStartedAt = Date.now() - 1800000;
    ['placement','agenda','moisture','delivered','neat','cleanup','photo','shown'].forEach(function (k) { s.flow.checks[k] = true; });
    s.flow.loads[0] = [70]; s.flow.visual = ['MATCHES']; s.flow.photoSent = true; s.flow.woodDoor = String(s.woodType || 'NORMAL').toUpperCase();
    s.result.payMethod = 'CASH'; s.result.amountCollected = ''; s.result.tipAmount = ''; s.flow.payAutoSkip = true; s.flow.step = 'payment';
    a2.saveShift(); location.hash = '#/stop/' + s.id; a2.render(); return 'OK';`);
  await sleep(800);
  ok('the tip box is in sight, not folded under "A tip?"', await has('[data-tip-field="1"] input[data-bind$=".result.tipAmount"]') &&
    !(await js(`!!document.querySelector('details summary') && /A tip\\?/.test(document.querySelector('#main').innerText)`)), (await screenText()).slice(0, 400));
  eq('  nothing sideways at 390', await sideways(), false);
  await shot('driver-close-01-tip-box-390');
  const over = (DUE + 1100) / 100;
  await js(`(function(){ var i = document.querySelector('input[data-bind$=".result.amountCollected"]'); i.value = ${J(String(over))};
    i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await sleep(400);
  eq('Next', await click('#actionbar [data-act="step-next"]'), 'OK'); await sleep(700);
  ok('it asks: "Is the extra $11.00 a tip for you?"', /Is the extra \$11\.00 a tip for you\?/.test(await screenText()) && await has('[data-tip-ask="11.00"]'),
    (await screenText()).slice(0, 400));
  ok('  YES and NO, one each', await has('#actionbar [data-act="tip-extra-yes"]') && await has('#actionbar [data-act="tip-extra-no"]'));
  eq('  still on the payment step (nothing sent yet)', await stopJs(S_ELLI, `return s.flow.step + '|' + !!s.flow.paymentRecordedAt;`), 'payment|false');
  eq('  nothing sideways at 390', await sideways(), false);
  await shot('driver-close-02-tip-ask-390');
  eq('Yes, it is my tip', await click('#actionbar [data-act="tip-extra-yes"]'), 'OK'); await sleep(900);
  eq('the amount is what is owed, the $11 is the tip, and the step went on',
    await stopJs(S_ELLI, `return s.result.amountCollected + '|' + s.result.tipAmount + '|' + (s.flow.step !== 'payment') + '|' + !!s.flow.paymentRecordedAt;`),
    (DUE / 100).toFixed(2) + '|11.00|true|true');
  await flush();
  let pay = '';
  for (let t = 0; t < 20 && !pay; t++) {
    await sleep(700);
    pay = sql(`SELECT IFNULL(verified_amount_cents, 'null') || '|' || tip_cents FROM payment_status WHERE route_stop_id = ${lit(S_ELLI)}`);
    if (!pay && t % 4 === 3) await flush();
  }
  eq('HSF has the cash at what is owed and the tip once', pay, DUE + '|1100');
  eq('  no "Collected vs due" card', sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(S_ELLI)} AND type = 'PAYMENT_MISMATCH'`), '0');
  /* Greg Ellison's stop finishes on HSF the ordinary way, so only Carol Whitley is open at FINISH DAY. */
  await ev(D, S_ELLI, 'COMPLETE', {}, 0);

  console.log('\n== Driver: FINISH DAY that HSF refuses is NOT closed ==');
  await js(`(function(){ var a = window.HSFApp, sh = a.getShift();
    sh.stops.forEach(function (s) { s.status = 'COMPLETE'; if (!s.result.completedAt) s.result.completedAt = Date.now() - 600000; });
    sh.returnConfirmedAt = null; sh.returnKind = ''; a.saveShift(); location.hash = '#/endroute'; a.render(); return 1; })()`);
  await sleep(1200);
  await click('[data-act="confirm-return-barn"]'); await sleep(1500);
  await waitFor(`document.querySelector('[data-act="finish-cash"]:not([disabled])')`, 15000);
  await click('[data-act="finish-cash"]'); await sleep(1500);
  for (const k of ['HSF_SHIRT', 'MOISTURE_METER', 'EXTRA_WOOD']) {
    await click('[data-act="finish-gear"][data-key="' + k + '"][data-v="RETURNED"]'); await sleep(600);
  }
  await waitFor(`document.querySelector('[data-act="finish-gear-next"]:not([disabled])')`, 15000);
  await click('[data-act="finish-gear-next"]'); await sleep(1200);
  eq('FINISH DAY', await click('#actionbar [data-act="finish-day"]'), 'OK');
  ok('the page says "Your day is NOT closed"', await waitFor(`document.querySelector('[data-close-refused="STOPS_UNRESOLVED"]')`, 15000),
    (await screenText()).slice(0, 400));
  ok('  never "Day closed"', !(await has('[data-day-closed="1"]')) && !/Day closed/.test(await screenText()));
  const t1 = await screenText();
  ok('  and names her: "Did you deliver Carol Whitley?"', /Did you deliver Carol Whitley\?/.test(t1) &&
    await has('[data-open-stop="' + S_MART + '"] [data-act="close-ans-delivered"]') && await has('[data-open-stop="' + S_MART + '"] [data-act="close-ans-not"]'), t1.slice(0, 400));
  ok('  FINISH DAY waits for the answer', await js(`!!(document.querySelector('#actionbar [data-act="finish-day"]') || {}).disabled`));
  eq('  nothing sideways at 390', await sideways(), false);
  await shot('driver-close-03-not-closed-390');
  await js(`(function(){ location.hash = '#/home'; window.HSFApp.render(); return 1; })()`); await sleep(700);
  ok('Home says NOT closed too, and names her', /Your day is NOT closed\. HSF still has Carol Whitley open\./.test(await screenText()), (await screenText()).slice(0, 400));
  await js(`(function(){ location.hash = '#/endroute'; window.HSFApp.render(); return 1; })()`); await sleep(700);

  eq('DELIVERED', await click('[data-open-stop="' + S_MART + '"] [data-act="close-ans-delivered"]'), 'OK');
  ok('the day closes', await waitFor(`document.querySelector('[data-day-closed="1"]')`, 20000), (await screenText()).slice(0, 400));
  eq('  Carol Whitley is COMPLETE on HSF', sql(`SELECT status FROM route_stops WHERE id = ${lit(S_MART)}`), 'COMPLETE');
  ok('  through the outbox as late-COMPLETE, with no time made up',
    /^late-COMPLETE-.*\|.*"timing":"NOT_OBSERVED"/.test(sql(`SELECT event_id || '|' || event_payload_json FROM completion_events WHERE route_stop_id = ${lit(S_MART)} AND event_type = 'COMPLETE'`)));
  eq('  HSF has the day closed', sql(`SELECT COUNT(*) FROM route_day_close WHERE route_id = ${lit(ROUTE_D)}`), '1');
  await shot('driver-close-04-closed-390');

  /* ================================================================ OPERATOR */
  console.log('\n== Operator: DRIVER SAYS DELIVERED ==');
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/'); await sleep(1500);
  await js(`(function(){ var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    var s = document.getElementById('identitySel'); if (s) s.value = 'OPERATOR';
    document.getElementById('deviceLabel').value = 'Driver close ' + ${J(stamp)};
    var np = document.getElementById('newPin'); if (np) np.value = '3131';
    document.getElementById('secretInput').value = ${J(OP)}; document.getElementById('enrollBtn').click(); return 1; })()`);
  ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 30000));
  ok('Operator 5.0H.185.0', /OPERATOR_BUILD = 'Operator 5\.0H\.185\.0'/.test(await (await fetch(API + '/operator/operator.js')).text()));
  const btnSel = '[data-act="office-complete"][data-id="' + S_SHORT + '"]';
  /* TODAY for that day; the card may sit in the list, under "Show them", or on More (state-dependent). */
  /* Where it is drawn depends on what else TODAY holds (state-dependent): in the list, or a page of "Other things". It
     must be VISIBLE, not merely in the page. */
  const visible = `(function(){ var b = document.querySelector(${J(btnSel)}); return !!(b && b.offsetParent !== null); })()`;
  await waitFor(`document.getElementById('todayBlocks') || document.querySelector('[data-path]')`, 25000);
  await sleep(2500);
  let found = await js(visible);
  if (!found && await has('[data-path="more"]')) {
    await click('[data-path="more"]'); await sleep(900);
    for (let i = 0; i < 60 && !(await js(visible)); i++) { if ((await click('[data-act="more-next"]')) !== 'OK') break; await sleep(300); }
    found = await js(visible);
  }
  if (!found && await has('[data-act="today-later"]')) { await click('[data-act="today-later"]'); await sleep(700); found = await js(visible); }
  const viaApi = ((await api('/api/operator/today?date=' + etToday)).data.needs_you || []).find((n) => n.stop_id === S_SHORT);
  ok('TODAY\'s card for Nancy Pruett (server)', !!viaApi && viaApi.office_complete_ok === true && /delivered and paid, not finished/.test(viaApi.title), viaApi);
  ok('  has DRIVER SAYS DELIVERED (screen)', found, (await screenText()).slice(0, 500));
  if (found) {
    await js(`(function(){ var b = document.querySelector(${J(btnSel)}); var c = b && (b.closest('.exc') || b.parentNode); if (c) c.scrollIntoView({ block: 'start' }); window.scrollBy(0, -90); return 1; })()`);
    eq('  nothing sideways at 390', await sideways(), false);
    await shot('driver-close-05-today-card-390');
    eq('tap it', await click(btnSel), 'OK');
    ok('  the sheet says what it does', await waitFor(`document.querySelector('#opSheet [data-office-complete="1"]')`, 5000) &&
      /no time is made up/.test(String(await js(`(document.getElementById('opSheet') || {}).innerText || ''`))));
    await shot('driver-close-06-sheet-390');
    eq('  YES', await click('#opSheet [data-sheet-ok]'), 'OK');
    let st = '';
    for (let t = 0; t < 20 && st !== 'COMPLETE'; t++) { await sleep(500); st = sql(`SELECT status FROM route_stops WHERE id = ${lit(S_SHORT)}`); }
    eq('Nancy Pruett is finished', st, 'COMPLETE');
    ok('  as the office\'s, with no time', sql(`SELECT event_id || '|' || IFNULL(client_created_at, 'NULL') FROM completion_events WHERE route_stop_id = ${lit(S_SHORT)} AND event_type = 'COMPLETE'`) ===
      'office-COMPLETE-' + S_SHORT + '|NULL');
  }
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + J(String((e && e.stack) || e)).slice(0, 800));
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
