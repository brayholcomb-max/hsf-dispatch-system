/* DP1 (2026-09-30) — GO IS THE DEPARTURE. Driven through the real Driver app, checked on the server.
 *
 * WHAT WAS WRONG, measured on production (fbdbb52): leaving the barn was LEAVE THE BARN at the
 * bottom of the departure checklist (the only control that told the server) plus START THE ROUTE
 * plus the load's GO. Drivers tap GO, because it is where the next step is, and the server never
 * heard: `departed=false`, the departure time pay is computed from was never written, and the
 * Operator's TODAY read "ROUTES GO OUT TODAY … Nothing needs you" with the truck on the road.
 *
 * THIS SUITE HOLDS:
 *   5. one GO tap records the departure (and the home screen offers GO once the truck is loaded);
 *   6. GO with no signal keeps the phone's time of the tap, and the server gets that time;
 *   7. reconnecting (twice) and tapping again records ONE departure, at the same time;
 *   8. the Operator's TODAY sees the truck on the road after GO (read from the Operator side only).
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/dp1-one-departure.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0, notRun = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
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
const stamp = Date.now();
const tail = String(stamp).slice(-4);
const auditFor = async (routeId) => (((await api('/api/operator/export?entity=audit_log')).data || {}).rows || [])
  .filter((r) => r.entity_id === routeId);
const departures = (rows) => rows.filter((r) => r.action === 'ROUTE_DEPARTED' || r.action === 'ROUTE_DEPARTED_WITH_OUTSTANDING');

/* A driver, a truck of `cap` Juniors, `n` Junior customers on `date`, approved and sent. */
async function day(label, date, { cap = 2, n = 3 } = {}) {
  const dv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Dpgo ' + label + ' ' + tail,
    phone: '(555) 01' + (40 + label.charCodeAt(0) % 50) + '-' + tail, training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: cap,
    evidence_note: 'DP1 departure fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });
  for (let i = 0; i < n; i++) {
    const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'dpgo-' + label + stamp + i,
      customer_name: 'ZZ Dpgo Cust ' + label + i + ' ' + tail, phone: '(555) 01' + (60 + i) + '-' + tail,
      address: (20 + i) + ' Invented Gate Rd ' + label + tail + ', Cumming', service: 'STACKED', requested_date: date,
      source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: driverId, date } });
  }
  const offered = await api('/api/operator/plan?date=' + date);
  const sent = offered.data && offered.data.plan ? await api('/api/operator/plan', { method: 'POST', body: { date, action: 'APPROVE_ALL',
    plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
    plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'dpgo-' + label + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } }) : { status: 0, data: offered.data };
  const cur = await api('/api/driver/route/current?date=' + date, { token: dv.data.device_token });
  return { date, driverId, token: dv.data.device_token, sent: sent.status === 200, sentData: sent.data,
    routeId: cur.data && cur.data.route && cur.data.route.route_id, loads: cur.data && cur.data.route && cur.data.route.load_count };
}

const chrome = await Chrome.launch('tests/browser/artifacts');
async function network(online) {
  await chrome.send('Network.enable', {});
  await chrome.send('Network.emulateNetworkConditions', { offline: !online, latency: online ? 40 : 0,
    downloadThroughput: online ? 1500000 : 0, uploadThroughput: online ? 750000 : 0 });
  await chrome.eval(`(function(){ try { window.dispatchEvent(new Event(${J(online ? 'online' : 'offline')})); } catch(e){} return 1; })()`);
}
async function phone(d, name) {
  await network(true);
  await chrome.goto(API + '/');
  await chrome.eval(`(async function(){ try { localStorage.clear(); } catch(e){}
    try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){}
    return 1; })()`);
  await chrome.goto(API + '/'); await wait(1500);
  await chrome.eval(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(d.token)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, driverName: ${J(name)},
      truck: { year: '2015', make: 'Invented', model: 'Hauler' } })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2200);
  await chrome.eval(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); })()`);
  await wait(2500);
}
const tap = (sel) => chrome.eval(`(function(){ var b=document.querySelector(${J(sel)}); if(!b) return 'MISSING'; if(b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const hash = () => chrome.eval('location.hash');
const modal = () => chrome.eval(`!document.getElementById('modalBackdrop').hidden ? document.getElementById('modalBody').innerText : ''`);
async function home() { await chrome.eval(`(function(){ location.hash = '#/home'; HSFApp.render(); return 1; })()`); await wait(400); }
/* START TODAY, the truck, and every question the start screen asks, answered by real taps. */
async function startDay() {
  await home();
  await tap('[data-act="goto-start"]'); await wait(1500);
  await tap('[data-act="truck-confirm"]'); await wait(300);
  for (let i = 0; i < 40; i++) {
    const r = await tap('[data-act="toggle-start"][aria-pressed="false"]:not([disabled]), [data-act="rdy-toggle"][aria-pressed="false"]');
    if (r !== 'OK') { await wait(600); if ((await tap('[data-act="toggle-start"][aria-pressed="false"]:not([disabled]), [data-act="rdy-toggle"][aria-pressed="false"]')) !== 'OK') break; }
    await wait(350);
  }
  await wait(1500);
}
async function toLoad1() {
  await tap('[data-act="start-route-now"]'); await wait(900);
  for (let i = 0; i < 3 && (await hash()).indexOf('#/load/1') !== 0; i++) {
    await home();
    await tap('[data-act="goto-load"][data-id="1"]'); await wait(700);
  }
}

try {
  await chrome.setViewport(390, 844);
  const [D1, D2] = await emptyDays(async (p) => (await api(p)).data, { seed: 7731, count: 2 });

  console.log('\n== 5. ONE GO TAP RECORDS THE DEPARTURE ==');
  const A = await day('A', D1);
  ok('a two-load day is sent to the driver', A.sent && A.routeId && Number(A.loads) === 2, { sent: A.sent, loads: A.loads, d: A.sentData && J(A.sentData).slice(0, 200) });
  await phone(A, 'ZZ Dpgo A');
  await startDay();
  await toLoad1();
  eq('the start of the day leads to load 1', (await hash()).indexOf('#/load/1'), 0);
  eq('LOAD READY is tapped once', await tap('[data-act="load-confirm"]'), 'OK');
  await wait(800);
  await home();
  const primary = await chrome.eval(`(function(){ var b=document.querySelector('#main .btn--big'); return b ? { act: b.getAttribute('data-act'), text: b.textContent.trim() } : null; })()`);
  eq('loaded and still at the barn, the next action on home is GO', primary, { act: 'load-left-barn', text: 'GO' });
  const beforeGo = await api('/api/driver/readiness?date=' + D1, { token: A.token });
  eq('before GO the server has no departure', beforeGo.data.departed, false);
  const tapAt = Date.now();
  eq('ONE tap: GO', await tap('#main .btn--big'), 'OK');
  await wait(3500);
  eq('  nothing else is asked', await modal(), '');
  ok('  and the driver is on the route', (await hash()).indexOf('#/stops') === 0, await hash());
  const afterGo = await api('/api/driver/readiness?date=' + D1, { token: A.token });
  eq('that one tap recorded the departure on the server', afterGo.data.departed, true);
  ok('  at the time of the tap', Math.abs(Date.parse(afterGo.data.departed_at) - tapAt) < 5000, { at: afterGo.data.departed_at, tapAt });
  eq('  as one clean departure', departures(await auditFor(A.routeId)).map((r) => r.action), ['ROUTE_DEPARTED']);
  eq('no screen offers LEAVE THE BARN', await chrome.eval(`document.querySelectorAll('[data-act="rdy-leave"]').length`), 0);
  await chrome.screenshot('dp1-go-on-the-route');

  console.log('\n== 6 + 7. GO WITH NO SIGNAL KEEPS THE PHONE TIME; RECONNECTING RECORDS IT ONCE ==');
  const B = await day('B', D2);
  ok('a second two-load day is sent', B.sent && B.routeId && Number(B.loads) === 2, { sent: B.sent, loads: B.loads });
  await phone(B, 'ZZ Dpgo B');
  await startDay();
  await toLoad1();
  await tap('[data-act="load-confirm"]'); await wait(800);
  await network(false);
  const tapB = Date.now();
  eq('GO with no signal', await tap('[data-act="load-left-barn"]'), 'OK');
  await wait(2500);
  eq('  nothing is asked', await modal(), '');
  const q = JSON.parse(String(await chrome.eval(`localStorage.getItem('hsfDepartureQueue_v1') || '[]'`)));
  eq('the departure is saved on the phone', q.length, 1);
  const deviceTime = q[0] && q[0].clientDepartedAt;
  ok('  with the phone time of the tap', !!deviceTime && Math.abs(Date.parse(deviceTime) - tapB) < 3000, { deviceTime, tapB: new Date(tapB).toISOString() });
  ok('  as an ordinary departure, not a leave-anyway', q[0] && q[0].leavingAnyway === false, q[0]);
  eq('the server has not heard yet', (await api('/api/driver/readiness?date=' + D2, { token: B.token })).data.departed, false);
  await wait(4000);                                              // on the road before the bar comes back
  await network(true);
  await chrome.eval(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return HSF.shared.flushBarnOutboxes && HSF.shared.flushBarnOutboxes(); }).then(function(){ return 1; }); })()`);
  await wait(4000);
  const b1 = await api('/api/driver/readiness?date=' + D2, { token: B.token });
  eq('on reconnect the departure is recorded', b1.data.departed, true);
  eq('  at the phone time of the tap, not the time the signal came back', b1.data.departed_at, deviceTime);
  /* Reconnect again, twice, and tap GO once more: the same departure. */
  await network(false); await network(true);
  await chrome.eval(`(function(){ return Promise.all([HSF.shared.sync({ manual: true }), HSF.shared.flushBarnOutboxes && HSF.shared.flushBarnOutboxes()]).then(function(){ return 1; }); })()`);
  await chrome.eval(`(function(){ location.hash = '#/load/1'; HSFApp.render(); return 1; })()`); await wait(500);
  await tap('[data-act="load-left-barn"]');
  await wait(3000);
  const b2 = await api('/api/driver/readiness?date=' + D2, { token: B.token });
  eq('a second reconnect and a second tap do not move the time', b2.data.departed_at, deviceTime);
  eq('  and there is exactly one departure record', departures(await auditFor(B.routeId)).length, 1);
  eq('  and the phone queue is empty', JSON.parse(String(await chrome.eval(`localStorage.getItem('hsfDepartureQueue_v1') || '[]'`))).length, 0);

  console.log('\n== 8. THE OPERATOR SEES THE TRUCK ON THE ROAD ==');
  const today = String((await api('/api/operator/today')).data.date || '');
  /* TODAY is the only day TODAY reads a run for, so this half books a delivery today. It must not
     approve anybody else's day in a shared database: if today already has work, it does not run. */
  const pre = await api('/api/operator/plan?date=' + today);
  const busy = !!(pre.data && pre.data.plan && (pre.data.plan.assignments || []).some((a) => (a.stops || []).length)) ||
    ((await api('/api/operator/routes?date=' + today)).data.routes || []).length > 0;
  const C = busy ? { sent: false, sentData: 'today already has other work in this database' } : await day('C', today, { cap: 8, n: 1 });
  if (!C.sent || !C.routeId) {
    notRun++;
    console.log('NOT RUN the Operator half: today\'s fixture day could not be approved  ' + J(C.sentData).slice(0, 300));
  } else {
    const cycle = async () => { const d = (await api('/api/operator/today?date=' + today + '&focus=' + today)).data || {};
      return (d.saturday && d.saturday.cycle) || d.cycle || null; };
    const runStep = (c) => ((c && c.steps) || []).find((s) => s.step === 'ROUTES_COMPLETE') || null;
    const c0 = await cycle();
    if (runStep(c0) && runStep(c0).state === 'RUNNING') {
      console.log('   (another route left today already, so "before" cannot be read for this truck alone)');
    } else eq('before GO the Operator reads the routes as not started', runStep(c0) && runStep(c0).state, 'WAITING');
    await phone(C, 'ZZ Dpgo C');
    await startDay();
    const go = await tap('[data-act="start-route-now"]');     // a one-load day: START THE ROUTE is GO
    eq('the one departure tap on a one-load day', go, 'OK');
    await wait(3500);
    eq('  nothing else is asked', await modal(), '');
    const c1 = await cycle();
    eq('after GO the Operator reads the truck as on the road', runStep(c1) && runStep(c1).state, 'RUNNING');
    ok('  and TODAY does not say "ROUTES GO OUT TODAY … Nothing needs you" about it',
       !(c1 && c1.concern && c1.concern.code === 'NOT_STARTED'), c1 && c1.concern);
    ok('  it says ON THE ROAD when that is the card', !(c1 && c1.stage === 'ROUTES_COMPLETE') || c1.concern.code === 'ON_THE_ROAD', c1 && c1.concern);
  }
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await network(true); } catch { /* page gone */ }
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + (notRun ? '   NOT RUN ' + notRun : ''));
process.exit(failures ? 1 : 0);
