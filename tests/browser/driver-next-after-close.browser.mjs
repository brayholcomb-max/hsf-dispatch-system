/* A ROUTE SENT AFTER THE DAY IS CLOSED IS OFFERED ON HOME THE SAME EVENING (checkpoint-fix-1, Driver 4.49.0 / v126).
 *
 * Production, Mon 2026-11-23: the office closed a driver's day and approved his next day later that evening. His phone's
 * Home said "Route done. Nice work. Your day is closed." and nothing else: no "Your next route is tomorrow", no "Prepare
 * for tomorrow". Home read the next day only from the held route's laterDates, which is refreshed on an "up to date"
 * answer about the held route, and once the day is closed HSF answers with the NEXT route instead. pendingNewDay only
 * acts after midnight.
 *
 * WHAT THIS HOLDS, on the real app against the dev server (the phone's "today" is the closed day):
 *   1  closed day, nothing sent after it: "Your day is closed." and no next-route line (nothing invented)
 *   2  the next day approved AFTER the close: Home offers "Your next route is tomorrow" and Prepare for tomorrow,
 *      though the held route's laterDates never heard of it
 *   3  the tap takes that route before midnight and opens Prepare, with nothing of the closed day carried over
 *
 *   API=http://127.0.0.1:8793 HSF_CHROME_PREFIX=hsf-nextclose- node tests/browser/driver-next-after-close.browser.mjs */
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
const snap = async (name) => { shot++; await chrome.screenshot('nextclose-' + String(shot).padStart(2, '0') + '-' + name); };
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
  const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 112301, count: 1 });
  const NEXT = new Date(Date.parse(DAY + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
  const nb = await api('/api/operator/assignment-board?date=' + NEXT);
  ok('the day after the fixture day (' + NEXT + ') is empty too', !((nb.data && (nb.data.orders || nb.data.cards)) || []).length, nb.data);

  console.log('\n== 1. a worked day, closed (here and on HSF), nothing sent after it ==');
  const A = await driverWithDays('Warrick Zznextclose ' + tail, [[DAY, 1, 'day']]);
  await openPhone(A, DAY);
  await waitFor(`HSFApp.routeShape().routeDate === ${J(DAY)}`);
  let h = await held();
  eq('  on ' + DAY + ' the phone holds that day: 1 stop', [h.date, h.stops.length], [DAY, 1]);
  const dayId = h.id;
  eq('  he works it: delivered', await workTheDay(DAY, 1, 0), 1);
  await checkedIn(DAY);
  const cur = await api('/api/driver/route/current?date=' + DAY, { token: A.token });
  for (const s of (cur.data && cur.data.stops) || []) {
    const ev = (event_type, payload) => api('/api/driver/events', { token: A.token,
      body: { event_id: randomUUID(), route_stop_id: s.stop_id, event_type, payload, client_created_at: new Date().toISOString() } });
    await ev('ARRIVED', {}); await ev('PAYMENT', { method: 'CASH', verified_amount_cents: 34500, tip_cents: 0 }); await ev('COMPLETE', { pkg: 'JUNIOR', service: 'STACKED' });
  }
  const wk = 'dayclose:' + dayId + ':' + stamp;
  const closed = await api('/api/driver/day-close', { token: A.token, body: { route_id: dayId, closed_at: new Date().toISOString(), return_kind: 'BARN',
    return_label: 'The barn', return_at: new Date().toISOString(), money_handoff: 'DONE', property_handoff: 'DONE', write_key: wk } });
  ok('  the day is closed on HSF', closed.status === 200 && closed.data && closed.data.recorded, closed.data);
  /* and on this phone, as FINISH DAY leaves it once HSF has it (driver-walkthrough-fixes covers the taps themselves) */
  await js(`(function(){ localStorage.setItem('hsfDayClose_v1', JSON.stringify({ route_id: ${J(dayId)}, closed_at: new Date().toISOString(),
    return_kind: 'BARN', return_at: new Date().toISOString(), return_label: 'The barn', money_handoff: 'DONE', property_handoff: 'DONE',
    stops_total: 1, stops_settled: 1, write_key: ${J(wk)}, synced_at: new Date().toISOString() })); return 1; })()`);
  eq('  and on this phone', await js(`!!HSF.shared.dayCloseState(${J(dayId)}).closed`), true);
  const none = await api('/api/driver/route/current', { token: A.token });
  eq('  HSF offers no route now (the day is closed, nothing later sent)', none.status, 404);

  await reopen(DAY);
  await waitFor(`HSF.shared.routeTruth().checkedAt`, 15000); await wait(800);
  await render('#/home'); await wait(800);
  let s = await screen();
  ok('  Home: Route done, Your day is closed.', /Route done/.test(s.text) && /Your day is closed\./.test(s.text), s.text.slice(0, 400));
  eq('  and no next-route line (nothing invented)', await js(`!!document.querySelector('[data-next-route]')`), false);
  ok('  no Prepare button', !s.main.some((m) => /^Prepare for/.test(m.label)), s.main);
  await snap('1-closed-nothing-next');

  console.log('\n== 2. the next day approved AFTER the close, the same evening ==');
  await api('/api/operator/availability', { body: { date: NEXT, driver_id: A.driverId, response: 'YES', requested_start: '09:00' } });
  const r = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'nextclose-' + stamp, customer_name: 'Grace Zznextclose' + tail,
    phone: '(555) 058-' + tail, address: '21 Invented Next Ct, Ball Ground, GA 30107', service: 'STACKED', requested_date: NEXT,
    expected_home: 'YES', payment_preference: 'CASH', source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await api('/api/operator/assign', { body: { order_id: r.data && r.data.order_id, driver_id: A.driverId, date: NEXT } });
  const sent = await approveDay(api, NEXT);
  ok('  ' + NEXT + ' is sent', sent.ok, sent);
  const offered = await api('/api/driver/route/current', { token: A.token });
  eq('  HSF now offers ' + NEXT, offered.data && offered.data.route && offered.data.route.route_date, NEXT);

  await reopen(DAY);
  const heard = await waitFor(`HSF.shared.routeTruth().serverRouteDate === ${J(NEXT)}`, 20000);
  ok('  the phone’s route check heard of ' + NEXT, heard, await js(`JSON.stringify(HSF.shared.routeTruth())`));
  h = await held();
  eq('  the closed day is still on the phone (the Prepare tap decides, owner 11/23)', h.date, DAY);
  ok('  and the held route’s laterDates never heard of ' + NEXT + ' (the gap this fixes)',
    (JSON.parse(await js(`JSON.stringify(HSFApp.routeShape().laterDates || [])`)) || []).indexOf(NEXT) === -1);
  await render('#/home'); await wait(800);
  s = await screen();
  ok('  Home: Your day is closed.', /Your day is closed\./.test(s.text), s.text.slice(0, 400));
  eq('  the next route line names ' + NEXT, await js(`(document.querySelector('[data-next-route]') || {}).getAttribute ? document.querySelector('[data-next-route]').getAttribute('data-next-route') : ''`), NEXT);
  ok('  "Your next route is tomorrow."', /Your next route is tomorrow\./.test(s.text), s.text.slice(0, 400));
  eq('  one red button: Prepare for tomorrow', s.main.map((m) => m.label + (m.off ? ' (off)' : '')), ['Prepare for tomorrow']);
  ok('  no "different route" or "new route" banner over it', !/different route|See my new route/.test(s.text), s.text.slice(0, 400));
  await snap('2-closed-next-offered');

  console.log('\n== 3. the tap takes it before midnight ==');
  eq('  tap Prepare for tomorrow', await click('#actionbar [data-act="rd-next-route"]'), 'OK');
  for (let i = 0; i < 30; i++) { await wait(500); if ((await js(`location.hash`)) === '#/checkapp') break; }
  eq('  the next route is on the phone and Prepare is open', [await js(`location.hash`), await js(`HSFApp.routeShape().routeDate`)], ['#/checkapp', NEXT]);
  h = await held();
  eq('  its 1 stop, and the closed day’s start does not carry over', [h.stops.length, h.startedAt], [1, null]);
  eq('  nothing waits behind a banner', await js(`!!HSF.shared.status().pendingUpdate`), false);
  await snap('3-prepare-next');
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
