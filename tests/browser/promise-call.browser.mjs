/* P2R — WHEN THE DRIVER MUST CALL (2026-09-21).
 *
 * The CALL THE CUSTOMER alarm used to compare the new ETA with the time the
 * customer was "last told": a field the driver typed, or that the previous ETA
 * text filled in. A stale communication timestamp was making a live decision —
 * a driver on time for the promise could be told to call, and a driver about to
 * break it could be told nothing, because the last text happened to say
 * something close.
 *
 * The rule now: the LIVE estimate against the window HSF actually PROMISED.
 * This drives the real Driver app on a real sent route whose customer was
 * promised 10–11, and moves only the live estimate:
 *
 *   on time for the promise            → no alarm, whatever was "last told"
 *   would finish after 11              → CALL, and says how late
 *   would arrive before 10             → CALL, and says how early
 *
 *   node tests/browser/promise-call.browser.mjs
 */
import { Chrome } from './_chrome.mjs';
import { giveTruck } from '../backend/_approve-helper.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const api = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const stamp = Date.now();
/* A day nobody else has booked (P2R-FINAL): a hand-rolled far-future date collided with
   another suite's fixture in a gate round and the plan came back empty. */
const [date] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 9102, count: 1 });
const dv = await api('/api/operator/drivers', { body: { display_name: 'Zzcall Driver ' + String(stamp).slice(-4),
  phone: '(555) 848-' + String(stamp).slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const driverId = dv.data.driver_id, driverToken = dv.data.device_token;
await giveTruck(api, driverId, { capacity_juniors: 4, evidence_note: 'Promise-call UI fixture. Not a real measurement.' });
await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });
const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'call-' + stamp,
  customer_name: 'Zzcall Customer ' + String(stamp).slice(-4), phone: '(555) 849-' + String(stamp).slice(-4),
  address: '1 Promise Rd, Cumming', service: 'STACKED', requested_date: date,
  source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
const orderId = o.data.order_id;
const pat = await api('/api/operator/orders/' + orderId, { method: 'PATCH', body: { time_commitment: '10:00-11:00' } });
ok('the customer is promised 10 to 11', pat.status === 200, pat.data);
await api('/api/operator/assign', { body: { order_id: orderId, driver_id: driverId, date } });
const offered = await api('/api/operator/plan?date=' + date);
const sent = await api('/api/operator/plan', { method: 'POST', body: { date, action: 'APPROVE_ALL',
  plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token,
  input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
  idempotency_key: 'call-' + stamp, assignments: offered.data.plan.assignments.map((a) => ({
    driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
ok('the day is sent', sent.status === 200, sent.data);
const cur = await api('/api/driver/route/current?date=' + date, { token: driverToken });
const srv = (cur.data.stops || [])[0] || {};
eq('the route carries the promise, not a last-told time', [srv.promise_open_min, srv.promise_close_min], [600, 660]);
ok('  and no last-told field at all', !('last_told_eta' in srv) && !('lastToldEta' in srv), Object.keys(srv));

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/');
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/');
  await wait(1500);
  await js(`(function(){
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(driverToken)});
    var st = {}; try { st = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}'); } catch (e) {}
    st.configured = true; st.driverName = 'Zzcall Driver';
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st)); return 1; })()`);
  await chrome.goto(API + '/');
  await wait(2500);
  await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: true }); return 1; })()`);
  ok('the phone downloads the route', await waitFor(
    `(window.HSFApp.getShift().stops || []).some(function(s){ return s.sharedOrderId === ${JSON.stringify(orderId)}; })`, 20000));
  const seeded = await js(`(function(){ var s = window.HSFApp.getShift().stops.filter(function(x){ return x.sharedOrderId === ${JSON.stringify(orderId)}; })[0];
    return { open: s.promiseOpenMin, close: s.promiseCloseMin, service: s.serviceMinutes, id: s.id }; })()`);
  eq('  the phone holds the promise', [seeded.open, seeded.close], [600, 660]);
  eq('  and the planner\u2019s time for the work at the door (a Junior, stacked)', seeded.service, 55);

  /* One live estimate at a time, on the real navigate screen. A "last told"
     value is planted every time — the old rule's input — so the only thing
     that can explain the screen is the promise. */
  const showWith = async (mapsArrival, lastTold) => {
    await js(`(function(){ var s = window.HSFApp.getShift().stops.filter(function(x){ return x.id === ${JSON.stringify(seeded.id)}; })[0];
      /* The two card answers a driver gives before the wizard runs. */
      if (!s.expectedHome) s.expectedHome = 'YES'; if (!s.reviewStatus) s.reviewStatus = 'NOT_REVIEWED';
      s.flow.step = 'navigate'; s.flow.mapsArrival = ${JSON.stringify(mapsArrival)};
      s.lastToldEta = ${JSON.stringify(lastTold)}; s.flow.lastToldEta = ${JSON.stringify(lastTold)};
      /* driver-redesign-1: the arrival text and its promise check are on Help (Text the customer when you will be there). */
      window.HSFApp.saveShift(); location.hash = '#/eta/' + s.id; window.HSFApp.render(); return 1; })()`);
    await wait(600);
    return js(`document.body.innerText`);
  };

  /* A Junior is 55 minutes of work. Estimated 9:55, +5 buffer = 10:00: arrives
     as the window opens and finishes at 10:55, inside the promise. The last
     text said 9:00 — an hour off, which the old rule would have called about. */
  let t = await showWith('09:55', '09:00');
  ok('the real arrival-text screen is showing', /What time does your map say you get there\?/i.test(t) && /when you will be there/i.test(t), t.slice(0, 300));
  ok('on time for the promise: no alarm, even though the last text said 9:00', !/CALL THE CUSTOMER/i.test(t), t.slice(Math.max(0, t.indexOf('Call the')), t.indexOf('Call the') + 500));
  await chrome.screenshot('p2r-call-ontime-390');

  /* Estimated 10:03 → told 10:08 → finished 11:03: three minutes past the
     promise. The last text said 10:05 — three minutes off, which the old rule
     would have let pass. */
  t = await showWith('10:03', '10:05');
  ok('late for the promise: CALL THE CUSTOMER', /CALL THE CUSTOMER/i.test(t), t.slice(0, 400));
  ok('  saying what was promised', /promised/i.test(t) && /10/.test(t) && /11/.test(t), t.slice(0, 400));
  ok('  and how far past it', /\d+ minutes past it/.test(t), t.slice(0, 400));
  await chrome.screenshot('p2r-call-late-390');

  /* Estimated 9:20 → told 9:25: before the window opens. */
  t = await showWith('09:20', '09:25');
  ok('early for the promise: CALL THE CUSTOMER', /CALL THE CUSTOMER/i.test(t) && /early/.test(t), t.slice(0, 400));

  const shiftText = await js(`JSON.stringify(window.HSFApp.getShift().stops.map(function(s){ return Object.keys(s); }))`);
  ok('the route the phone was sent never carries lastToldEta', !/lastToldEta"/.test(
    await js(`JSON.stringify((window.HSFApp.routeShape() || {}))`)), shiftText.slice(0, 200));
} finally {
  await chrome.close();
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
