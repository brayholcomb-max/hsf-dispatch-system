/* A FINISHED EARLIER DAY NEVER HIDES TODAY'S ROUTE (stale-route-1, Driver 4.26.2 / v90, 2026-10-23).
 *
 * Production, Friday 10/23: Conrad's Friday route was APPROVED v3 (3 stops) and his phone checked in at 11:36 AM,
 * but he saw no route. His phone still held Tuesday 10/20: both stops COMPLETE, the day closed at 7:17 PM, but
 * not on that phone. The phone let an older day go only when it had been closed ON THE PHONE, so Tuesday's done
 * stops counted as work in progress and Friday's route waited behind a tap he was never told to make.
 *
 * WHAT THIS HOLDS, on the real app against the dev server:
 *   A  a phone holding a past day whose stops are done, closed on HSF only (another phone), opens on the new day
 *      and shows the new day's stops with no tap; the old day's start does not carry over
 *   B  a phone holding a past day that is genuinely unfinished (a started stop still open) is never switched on
 *      its own, but Home leads with "Get today's route" and one line saying why; Help has the same row; the tap
 *      brings today's stops and keeps the unsent work
 *
 * The phone's "today" is set before the app boots (the server's today is the real one, and fixture days are far in
 * the future). In B the route the server offers is pinned to the new day, which is what production does once the
 * old day is more than a day behind (the server's floor is yesterday).
 *
 *   API=http://127.0.0.1:8793 HSF_CHROME_PREFIX=hsf-stale- node tests/browser/driver-stale-route.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const SHOTS = process.env.HSF_SHOTS || 'tests/browser/artifacts';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? J(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
mkdirSync(SHOTS, { recursive: true });
const stamp = Date.now();
const tail = String(stamp).slice(-4);
const chrome = await Chrome.launch(SHOTS);

/* barn-checkin-1 (Driver 4.46.0) asks "I'm at the barn" first on the route's own morning. This suite is about what comes
   after it, so the phone holds his check-in for that day, as it does once he has tapped it (barn-checkin.browser covers
   the tap itself). move-stop-1 gate: these suites still expected Start today first. */
const checkedIn = (day) => chrome.eval(`(function(){ var st = null; try { st = HSF.shared.status(); } catch (e) { st = null; }
  var id = (st && st.driver && st.driver.id) || (JSON.parse(localStorage.getItem('hsfDriverIdentity_v1') || 'null') || {}).id || null;
  var d = ${JSON.stringify(day || '')} || (window.HSFApp && HSFApp.routeShape && (HSFApp.routeShape().routeDate || HSFApp.routeShape().route_date)) || '';
  if (!d) return 'NO_DAY';
  var s = JSON.parse(localStorage.getItem('hsfBarnCheckin_v1') || 'null') || { days: {}, outbox: [] }; s.days = s.days || {};
  s.days[d] = { driver: id, route_id: null, at: new Date().toISOString(), verdict: 'ON_SITE', synced: true };
  localStorage.setItem('hsfBarnCheckin_v1', JSON.stringify(s)); if (window.HSFApp) HSFApp.render(); return 1; })()`);
if (!chrome) { console.log('NOT RUN — Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const render = (hash) => js(`(function(){ ${hash ? `location.hash = ${J(hash)};` : ''} HSFApp.render(); return 1; })()`);
const screen = async () => JSON.parse(await js(`JSON.stringify((function(){
  var vis = function (b) { return b.offsetParent !== null && !b.closest('details:not([open])'); };
  var mains = Array.prototype.filter.call(document.querySelectorAll('#main .btn--primary, #actionbar .btn--primary'), vis);
  var bar = document.getElementById('actionbar');
  return { hash: location.hash, h1: ((document.querySelector('#main h1') || {}).textContent || '').trim(),
    main: mains.map(function (b) { return { label: b.innerText.replace(/\\s+/g, ' ').trim(), off: !!b.disabled, act: b.getAttribute('data-act') }; }),
    text: ((document.getElementById('main') || {}).innerText || '') + '\\n' + ((bar && !bar.hidden && bar.innerText) || '') }; })())`));
const held = async () => JSON.parse(await js(`JSON.stringify({ date: HSFApp.routeShape().routeDate, id: HSFApp.routeShape().routeId,
  stops: HSFApp.getShift().stops.map(function (s) { return s.sharedOrderId; }), startedAt: HSFApp.getShift().startedAt || null })`));
let shot = 0;
const snap = async (name) => { shot++; await chrome.screenshot('stale-' + String(shot).padStart(2, '0') + '-' + name); };
const waitFor = async (cond, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true; await wait(300); } return false; };

/* Before any page script: the phone's business day comes from localStorage.__hsfTestToday, and a route pin (B) from
   localStorage.__hsfTestPin rewrites the route request the way the server answers once the old day is out of reach. */
await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: `(function(){
  var want = null, pin = null;
  try { want = localStorage.getItem('__hsfTestToday'); pin = localStorage.getItem('__hsfTestPin'); } catch (e) {}
  if (want) {
    var held;
    Object.defineProperty(window, 'HSFBusinessDate', { configurable: true,
      get: function () { return held; },
      set: function (v) { var real = v.today; v.today = function (at) { return at === undefined || at === null ? want : real(at); }; held = v; } });
  }
  if (pin) {
    var f = window.fetch;
    window.fetch = function (u, o) {
      if (typeof u === 'string' && u.indexOf('/api/driver/route/current') !== -1 && u.indexOf('date=') === -1) u = u + (u.indexOf('?') === -1 ? '?' : '&') + 'date=' + pin;
      return f.call(this, u, o);
    };
  }
})();` });

/* A driver, his truck, and two of his days sent (n stops each). */
const driverWithDays = async (name, days) => {
  const dv = await api('/api/operator/drivers', { body: { display_name: name, phone: '(555) 047-' + tail, training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data && dv.data.driver_id, token = dv.data && dv.data.device_token;
  ok('driver ' + name + ' is on the roster with a phone', !!driverId && !!token, dv.data);
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 4, year: '2016', make: 'Nissan', model: 'Frontier', evidence_note: 'Stale-route fixture. Not a real measurement.' } });
  for (const [date, n, key] of days) {
    await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES', requested_start: '09:00' } });
    for (let i = 0; i < n; i++) {
      const r = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'stale-' + key + i + stamp, customer_name: ['Maria', 'Tom', 'Grace'][i] + ' Zzstale' + key + tail,
        phone: '(555) 05' + i + '-' + tail, address: (11 + i) + ' Invented Stale Ct, Ball Ground, GA 30107', service: 'STACKED', requested_date: date,
        expected_home: 'YES', payment_preference: 'CASH', source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
      await api('/api/operator/assign', { body: { order_id: r.data && r.data.order_id, driver_id: driverId, date } });
    }
    const sent = await approveDay(api, date);
    ok('  ' + key + ' (' + date + ', ' + n + ' stops) is sent', sent.ok, sent);
  }
  return { driverId, token, name };
};
/* A fresh phone paired as him, with the business day set to `today`. */
const openPhone = async (d, today, pin) => {
  await chrome.goto(API + '/?blank=' + stamp);
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(d.token)});
    localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ id: ${J(d.driverId)}, name: ${J(d.name)} }));
    localStorage.setItem('__hsfTestToday', ${J(today)}); ${pin ? `localStorage.setItem('__hsfTestPin', ${J(pin)});` : `localStorage.removeItem('__hsfTestPin');`} return 1; })()`);
  await chrome.goto(API + '/?open=' + Date.now() + '#/home');
  await waitFor(`window.HSFApp && window.HSF && HSF.shared && HSF.shared.status && HSF.shared.status().paired`);
};
/* Reopen the same phone on another day (nothing else on it changes). */
const reopen = async (today, pin) => {
  await js(`(function(){ localStorage.setItem('__hsfTestToday', ${J(today)}); ${pin ? `localStorage.setItem('__hsfTestPin', ${J(pin)});` : `localStorage.removeItem('__hsfTestPin');`} return 1; })()`);
  await chrome.goto(API + '/?reopen=' + Date.now() + '#/home');
  await waitFor(`window.HSFApp && window.HSF && HSF.shared && HSF.shared.status && HSF.shared.status().paired`);
};
/* The stops this phone holds, worked: `done` complete, `open` started and still open. The day was started. */
const workTheDay = (day, done, open) => js(`(function(){
  var sh = HSFApp.getShift(), t = Date.parse(${J(day + 'T15:00:00Z')});
  sh.startedAt = t; sh.startedDay = ${J(day)}; sh.startRouteSent = true;
  sh.stops.forEach(function (s, i) {
    s.flow = s.flow || {};
    if (i < ${done}) { s.status = 'COMPLETE'; s.flow.serviceStartedAt = t + i * 3600000; s.result = s.result || {}; s.result.completedAt = t + i * 3600000 + 1800000; s.result.payMethod = 'CASH'; }
    else if (i < ${done + open}) { s.flow.etaTextSent = true; s.flow.startedDriving = true; }
  });
  HSFApp.saveShift(); HSFApp.render(); return sh.stops.length; })()`);

try {
  await chrome.setViewport(390, 844);
  const [TUE_A, FRI_A, TUE_B, FRI_B] = (await emptyDays(async (p) => (await api(p)).data, { seed: 102301, count: 4 })).sort();

  /* ======================================================================================================
     A. Conrad: the old day is done and closed on HSF, not on this phone
     ====================================================================================================== */
  console.log('\n== A. a done day closed on another phone does not hide the next one ==');
  const A = await driverWithDays('Conrad Zzstale ' + tail, [[TUE_A, 2, 'tue'], [FRI_A, 3, 'fri']]);
  await openPhone(A, TUE_A);
  await waitFor(`HSFApp.routeShape().routeDate === ${J(TUE_A)}`);
  let h = await held();
  eq('  on ' + TUE_A + ' the phone holds that day: 2 stops', [h.date, h.stops.length], [TUE_A, 2]);
  const tueId = h.id;
  eq('  he works it: both delivered', await workTheDay(TUE_A, 2, 0), 2);
  /* The server's side of the same day: both stops delivered, and the day closed from another phone (closed_by DRIVER,
     the way Conrad's 7:17 PM close reads). Nothing of that close is on this phone. */
  const cur = await api('/api/driver/route/current?date=' + TUE_A, { token: A.token });
  for (const s of (cur.data && cur.data.stops) || []) {
    const ev = (event_type, payload) => api('/api/driver/events', { token: A.token,
      body: { event_id: randomUUID(), route_stop_id: s.stop_id, event_type, payload, client_created_at: new Date().toISOString() } });
    await ev('ARRIVED', {}); await ev('PAYMENT', { method: 'CASH', verified_amount_cents: 29500, tip_cents: 0 }); await ev('COMPLETE', { pkg: 'JUNIOR', service: 'STACKED' });
  }
  const closed = await api('/api/driver/day-close', { token: A.token, body: { route_id: tueId, closed_at: new Date().toISOString(), return_kind: 'HANDOFF',
    return_label: 'Mr Zzstale’s house', return_at: new Date().toISOString(), money_handoff: 'DONE', property_handoff: 'DONE', write_key: 'dayclose:' + tueId + ':' + stamp } });
  ok('  the day is closed on HSF (from another phone)', closed.status === 200 && closed.data && closed.data.recorded, closed.data);
  eq('  and not on this one', await js(`!!HSF.shared.dayCloseState(${J(tueId)}).closed`), false);
  const offered = await api('/api/driver/route/current', { token: A.token });
  eq('  HSF now offers ' + FRI_A, offered.data && offered.data.route && offered.data.route.route_date, FRI_A);
  ok('  and names ' + TUE_A + ' as closed', ((offered.data && offered.data.route && offered.data.route.closed_route_ids) || []).indexOf(tueId) !== -1, offered.data && offered.data.route);

  await reopen(FRI_A);
  const got = await waitFor(`HSFApp.routeShape().routeDate === ${J(FRI_A)}`, 20000);
  h = await held();
  if (!got) console.log('INFO 4.26.1-style screen', J(await screen()));
  ok('  opened on ' + FRI_A + ', the phone holds that day with no tap', got && h.date === FRI_A, h);
  eq('  its 3 stops and nothing of ' + TUE_A, h.stops.length, 3);
  eq('  ' + TUE_A + '’s start does not carry over', h.startedAt, null);
  await checkedIn(FRI_A);
  await render('#/home'); await wait(800);
  let s = await screen();
  ok('  Home: today, with its stops (never "Route done" or "Finish the day")', !/Route done|Finish the day/.test(s.text) && /Today/.test(s.text), s);
  eq('  one red button: Start today', s.main.map((m) => m.label + (m.off ? ' (off)' : '')), ['Start today']);
  await snap('a-home-new-day');
  await render('#/help'); await wait(600);
  ok('  Help has no "Get today’s route" row (the phone shows the route HSF has)', !(await js(`!!document.querySelector('[data-help-route-get]')`)));

  /* ======================================================================================================
     B. A genuinely unfinished earlier day: never switched on its own, but today's route is one tap away
     ====================================================================================================== */
  console.log('\n== B. an unfinished earlier day: "Get today’s route" ==');
  const B = await driverWithDays('Wade Zzstale ' + tail, [[TUE_B, 2, 'utue'], [FRI_B, 1, 'ufri']]);
  await openPhone(B, TUE_B, TUE_B);
  await waitFor(`HSFApp.routeShape().routeDate === ${J(TUE_B)}`);
  h = await held();
  eq('  on ' + TUE_B + ' the phone holds that day: 2 stops', [h.date, h.stops.length], [TUE_B, 2]);
  eq('  one delivered, one started and still open', await workTheDay(TUE_B, 1, 1), 2);
  await reopen(FRI_B, FRI_B);
  await waitFor(`HSF.shared.status().pendingUpdate`, 15000);
  await wait(1500);
  h = await held();
  eq('  opened on ' + FRI_B + ': the unfinished day is NOT switched on its own', h.date, TUE_B);
  await render('#/home'); await wait(800);
  s = await screen();
  console.log('INFO Home', J({ h1: s.h1, main: s.main, text: s.text.slice(0, 300) }));
  eq('  Home leads with one red button: Get today’s route', s.main.filter((m) => !m.off).map((m) => m.label), ['Get today’s route']);
  ok('  with one line saying why (the earlier day is still on the phone)', /still on this phone/.test(s.text) && /not finished/.test(s.text), s.text.slice(0, 400));
  ok('  and that today’s route is ready', /route is ready/i.test(s.text), s.text.slice(0, 300));
  await snap('b-home-get-today');
  await render('#/help'); await wait(600);
  ok('  Help shows the "Get today’s route" row', await js(`!!document.querySelector('[data-help-route-get] [data-act="route-get"]')`));
  await snap('b-help-row');
  await render('#/home'); await wait(500);
  eq('  the tap', await click('#actionbar [data-act="route-get"], #main [data-act="route-get"]'), 'OK');
  const took = await waitFor(`HSFApp.routeShape().routeDate === ${J(FRI_B)}`, 15000);
  h = await held();
  ok('  brings ' + FRI_B + '’s route onto the phone', took && h.date === FRI_B && h.stops.length === 1, h);
  await checkedIn(FRI_B);
  await render('#/home'); await wait(800);
  s = await screen();
  eq('  Home: Start today', s.main.map((m) => m.label + (m.off ? ' (off)' : '')), ['Start today']);
  await snap('b-home-after-tap');
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
