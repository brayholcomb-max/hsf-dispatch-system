/* EACH CUSTOMER ONCE, WHATEVER VERSION ARRIVES (route-merge-fix-1, Driver 4.26.9 / hsf-driver-v97).
 *
 * Production, Sun 2026-10-25: Rhett's 4-stop Sunday (one Junior per load, four loads) sat on his phone as 14 stops
 * (device_readiness stop_count_local 4 -> 8 -> 6 -> 10 -> 14 across v2, v4 and v5), and after he completed his first
 * customer she was on his list twice more; the next stop his phone reported was her stop again. Each +4 followed a
 * WAITING -> APPLIED pair: a route update worked out while Practice was open (getShift() is the Practice shift then, so
 * the plan installs every customer) was accepted later onto the real day, and the phone added the plan's customers
 * without looking at the ones it held. At 6:06 AM he had also opened loads 2, 3, 4 and then 1 from the route list,
 * which records LOAD_STARTED for each.
 *
 * The real app, a real fixture day (4 Juniors, a truck of 1 Junior: four loads, one customer each), at 390 px:
 *   v1 downloads; LOAD_STARTED on loads 2, 3, 4 and 1 from the list's "See what goes on this load";
 *   three re-approvals (v2, v3, v4), each with Practice opened and a sync while it is open, then Practice left and
 *     the waiting route taken ("See my new route"), then the app's own sync;
 *   after each one the phone holds 4 stops, every customer once, on its own load (fails on b9746663: 8, 12, 16);
 *   stop 1 done, then a fourth re-approval (v5) while work has started, taken by "See my new route": the list names
 *     every customer once, the first is Done, the Next is the second; the driver goes stop to stop to the end;
 *   a phone that already holds duplicates (what Rhett's phone held): Help -> This phone -> GET LATEST ROUTE (repair)
 *     puts it back to 4, the finished stop kept (on b9746663 the same button leaves all 14).
 *
 *   node tests/browser/route-merge-versions.browser.mjs
 *
 * Synthetic ZZ customers, 555-01xx numbers, invented streets only. */
import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { tickGear } from './_gear.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try { return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? J(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server on ' + API + ' or no local database'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const stamp = Date.now();
const tail = String(stamp).slice(-4);
const NAMES = ['ZZ Merge Bettisa', 'ZZ Merge Osterla', 'ZZ Merge Kirsona', 'ZZ Merge Sassana'].map((n) => n + ' ' + tail);

const [DATE] = await emptyDays(async (p) => (await api(p)).data, { seed: 9851, count: 1 });

/* One driver, a truck of ONE Junior, four Junior customers: four loads of one customer each (Rhett's shape). */
const dv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Merge Driver ' + tail,
  phone: '(555) 0144-' + tail, training_status: 'READY', driver_tier: 1, issue_device: true } });
const driverId = dv.data && dv.data.driver_id;
const TOKEN = dv.data && dv.data.device_token;
await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 1, evidence_note: 'route-merge-fix-1 fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DATE, driver_id: driverId, response: 'YES' } });
const ORDERS = [];
for (let i = 0; i < 4; i++) {
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'routemerge-' + stamp + '-' + i,
    customer_name: NAMES[i], phone: '(555) 01' + (80 + i) + '-' + tail,
    address: (40 + i) + ' Invented Merge Rd ' + tail + ', Cumming', service: 'STACKED', requested_date: DATE,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  ORDERS.push(o.data && o.data.order_id);
  await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: driverId, date: DATE } });
}
async function approve(replan, key) {
  const offered = await api('/api/operator/plan?date=' + DATE + (replan ? '&replan=1' : ''));
  const p = offered.data && offered.data.plan;
  if (!p) return { ok: false, status: offered.status, error: offered.data && offered.data.error };
  const res = await api('/api/operator/plan', { body: { date: DATE, action: 'APPROVE_ALL',
    plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
    plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'routemerge-' + key + '-' + stamp,
    assignments: p.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })),
    objective: p.objective, engine: p.engine } });
  const cur = await api('/api/driver/route/current?date=' + DATE, { token: TOKEN });
  return { ok: res.status === 200, status: res.status, error: res.data && res.data.error,
    routeId: cur.data && cur.data.route && cur.data.route.route_id,
    version: cur.data && cur.data.route && Number(cur.data.route.version),
    loads: cur.data && cur.data.route && cur.data.route.load_count };
}

const chrome = await Chrome.launch('tests/browser/artifacts');
const tap = (sel) => chrome.eval(`(function(){ var b=document.querySelector(${J(sel)}); if(!b) return 'MISSING'; if(b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
/* An action the app offers on another screen, tapped the way its own button would be. */
const act = (name, data = {}) => chrome.eval(`(function(){ var b = document.createElement('button'); b.type = 'button'; b.setAttribute('data-act', ${J(name)});
  var d = ${J(data)}; Object.keys(d).forEach(function (k) { b.setAttribute('data-' + k, d[k]); });
  (document.getElementById('main') || document.body).appendChild(b); b.click(); return 'OK'; })()`);
const hash = async () => String(await chrome.eval('location.hash'));
const text = async () => String(await chrome.eval(`((document.getElementById('main') || document.body).innerText || '').replace(/\\s+/g, ' ')`));
const renderError = async () => String(await chrome.eval(`window.__lastRenderError ? window.__lastRenderError.screen + ': ' + window.__lastRenderError.message : ''`));
const go = async (h) => { await chrome.eval(`(function(){ location.hash = ${J(h)}; HSFApp.render(); return 1; })()`); await wait(500); };
const sync = async () => { await chrome.eval(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(r){ window.__lastSync = r; return 1; }, function(){ return 1; }); })()`); await wait(800); };
/* What the phone holds, read from the shift the screens render. */
const held = async () => JSON.parse(String(await chrome.eval(`(function(){ var sh = HSFApp.getShift();
  return JSON.stringify({ n: sh.stops.length, version: sh.sharedRoute && sh.sharedRoute.version,
    stops: sh.stops.map(function (s) { return { id: s.id, name: s.name, order: s.sharedOrderId, stop: s.sharedStopId, load: s.loadIndex, status: s.status }; }),
    loads: Object.keys(sh.loads || {}).sort(),
    pending: !!(HSF.shared.pendingRouteSummary && HSF.shared.pendingRouteSummary()), practice: HSFApp.isPracticeMode() }); })()`)));
/* The route list as the driver reads it: each row's title and pill. */
const listRows = async () => { await go('#/stops'); return JSON.parse(String(await chrome.eval(`JSON.stringify([].slice.call(document.querySelectorAll('.list .rowlink[data-act="goto-stop"]')).map(function (b) {
  var t = b.querySelector('.rowlink-title'), p = b.querySelector('.pill'); return { id: b.getAttribute('data-id'), title: t ? t.textContent : '', pill: p ? p.textContent : '' }; }))`))); };
const once = (rows) => NAMES.map((n) => rows.filter((r) => r.title === n).length);

/* A driver opening Practice, a sync landing while it is open, leaving it, and taking whatever route waits. */
async function practiceCycle() {
  await tickGear(chrome);
  await act('goto-practice'); await wait(700);
  const started = await tap('[data-act="practice-start"][data-scenario="typical"]'); await wait(900);
  /* The practice stop is at the door, as when the driver taps "I'm parked" in it. */
  await chrome.eval(`(function(){ if (!HSFApp.isPracticeMode()) return 0; var s = HSFApp.getShift().stops[0]; if (s) { s.flow.parked = true; s.flow.startedDriving = true; } HSFApp.saveShift(); return 1; })()`);
  await sync();
  const during = await chrome.eval(`JSON.stringify(window.__lastSync || null)`);
  await act('practice-exit'); await wait(700);
  /* "See my new route", as Home offers it when an update waits. */
  const waiting = (await held()).pending;
  if (waiting) { await act('rd-new-route'); await wait(900); }
  await sync();
  if ((await held()).pending) { await act('rd-new-route'); await wait(900); }
  return { started, during, waiting };
}

try {
  await chrome.setViewport(390, 844);
  console.log('\n== v1: four customers, four loads, downloaded ==');
  const v1 = await approve(false, 'v1');
  ok('the day is sent: v1, four loads', v1.ok && v1.version === 1 && Number(v1.loads) === 4, v1);
  await chrome.goto(API + '/');
  await chrome.eval(`(async function(){ try { localStorage.clear(); } catch(e){}
    try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/'); await wait(1500);
  await chrome.eval(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(TOKEN)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, deliveryDate: ${J(DATE)}, driverName: 'ZZ Merge Driver',
      truck: { year: '2015', make: 'Invented', model: 'Hauler' } })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2200);
  await sync(); await wait(1200);
  let h = await held();
  eq('the phone holds four stops at v1', [h.n, h.version], [4, 1]);
  eq('  one customer per load', h.stops.map((s) => s.load), [1, 2, 3, 4]);

  console.log('\n== 6:06 AM: loads 2, 3, 4 and then 1 opened from the route list (LOAD_STARTED) ==');
  for (const n of [2, 3, 4, 1]) {
    await go('#/stops');
    eq('  "See what goes on this load" for load ' + n, await tap('[data-act="goto-load"][data-id="' + n + '"]'), 'OK');
    await wait(700);
    if (await chrome.eval(`!!document.querySelector('[data-modal="confirm"]')`)) { await tap('[data-modal="confirm"]'); await wait(500); }
  }
  for (let t = 0; t < 10; t++) {
    await chrome.eval(`(function(){ return Promise.resolve(HSF.shared.flushLoadEvents ? HSF.shared.flushLoadEvents() : HSF.shared.sync({ manual: false })).then(function(){ return 1; }, function(){ return 1; }); })()`);
    await wait(800);
    if (sql(`SELECT COUNT(*) FROM route_load_events WHERE route_id = ${lit(v1.routeId)} AND event = 'LOAD_STARTED'`) === '4') break;
  }
  eq('HSF has LOAD_STARTED for all four loads', sql(`SELECT group_concat(load_index, ',') FROM (SELECT load_index FROM route_load_events WHERE route_id = ${lit(v1.routeId)} AND event = 'LOAD_STARTED' ORDER BY created_at)`), '2,3,4,1');
  h = await held();
  eq('  the phone remembers each load as started', h.loads, ['1', '2', '3', '4']);

  for (const v of [2, 3, 4]) {
    console.log('\n== v' + v + ': the day is re-approved; Practice is open when the phone checks ==');
    const a = await approve(true, 'v' + v);
    ok('  the Operator re-sends the day: v' + v, a.ok && a.version === v, a);
    const c = await practiceCycle();
    eq('  Practice started', c.started, 'OK');
    h = await held();
    ok('  back on the day, not in Practice', !h.practice, h);
    eq('the phone holds v' + v + ' with four stops (not ' + (4 * v) + ')', [h.version, h.n], [v, 4]);
    eq('  every customer exactly once', NAMES.map((n) => h.stops.filter((s) => s.name === n).length), [1, 1, 1, 1]);
    eq('  each on its own load', h.stops.map((s) => s.load), [1, 2, 3, 4]);
    eq('  no screen error', await renderError(), '');
  }
  const rows = await listRows();
  eq('the route list names each customer once', once(rows), [1, 1, 1, 1]);
  await chrome.screenshot('routemerge-1-list-after-v4-390');

  console.log('\n== the first customer done, then v5 while work has started ==');
  /* The route's own order (the planner's), as the phone holds it. */
  const SEQ = (await held()).stops.map((s) => s.name);
  const first = (await held()).stops[0];
  await chrome.eval(`(function(id){ var s = HSFApp.getShift().stops.find(function (x) { return x.id === id; });
    s.flow.startedDriving = true; s.flow.parked = true; s.flow.serviceStartedAt = Date.now() - 600000;
    s.status = 'COMPLETE'; s.result = s.result || {}; s.result.payMethod = 'ZELLE'; s.result.completedAt = Date.now(); HSFApp.saveShift(); return 1; })(${J(first.id)})`);
  const a5 = await approve(true, 'v5');
  ok('  the Operator re-sends the day again: v5', a5.ok && a5.version === 5, a5);
  await sync();
  h = await held();
  ok('  with work started the new route waits for a tap', h.pending && h.version === 4, h);
  await act('rd-new-route'); await wait(1200);
  h = await held();
  eq('"See my new route": v5, four stops', [h.version, h.n], [5, 4]);
  eq('  the first customer is still Done, once', h.stops.filter((s) => s.order === first.order).map((s) => s.status), ['COMPLETE']);
  let list = await listRows();
  eq('the route list names each customer once', once(list), [1, 1, 1, 1]);
  eq('  Done, then Next on the second customer', list.map((r) => r.pill), ['Done', 'Next', '', '']);
  eq('  no screen error', await renderError(), '');
  await chrome.screenshot('routemerge-2-list-after-first-done-390');

  console.log('\n== stop to stop ==');
  for (let i = 1; i < 4; i++) {
    list = await listRows();
    const next = list.find((r) => r.pill === 'Next');
    eq('  Next is ' + SEQ[i], next && next.title, SEQ[i]);
    if (!next) break;
    await tap('.list .rowlink[data-act="goto-stop"][data-id="' + next.id + '"]'); await wait(700);
    ok('  tapping it opens that customer', (await hash()).indexOf('#/stop/' + next.id) === 0, await hash());
    const addr = (await chrome.eval(`(function(id){ var s = HSFApp.getShift().stops.find(function (x) { return x.id === id; }); return s ? s.address : ''; })(${J(next.id)})`));
    ok('  and it is ' + SEQ[i] + '\'s page (' + addr + ')', !!addr && (await text()).indexOf(String(addr).split(',')[0]) >= 0, (await text()).slice(0, 200));
    await chrome.eval(`(function(id){ var s = HSFApp.getShift().stops.find(function (x) { return x.id === id; });
      s.flow.startedDriving = true; s.flow.parked = true; s.status = 'COMPLETE'; s.result = s.result || {}; s.result.payMethod = 'CASH'; s.result.completedAt = Date.now(); HSFApp.saveShift(); return 1; })(${J(next.id)})`);
    await sync();
  }
  list = await listRows();
  eq('every customer Done, once each', list.map((r) => r.pill), ['Done', 'Done', 'Done', 'Done']);

  console.log('\n== a phone that already holds duplicates: Help -> This phone -> GET LATEST ROUTE (repair) ==');
  /* What Rhett's phone held at 9:22 AM: the finished first customer, plus extra copies of every customer
     (the copies not started, some on another load). */
  await chrome.eval(`(function(){ var sh = HSFApp.getShift(); var src = sh.stops.slice(); var extra = [];
    src.forEach(function (s, i) { for (var k = 0; k < (i === 0 || i === 3 ? 2 : 3); k++) { var c = JSON.parse(JSON.stringify(s)); c.id = s.id + 'd' + k; c.status = 'PENDING';
      c.result = { completedAt: null }; c.flow = { step: 'navigate' }; if (k === 0) c.loadIndex = 1; extra.push(c); } });
    src.forEach(function (s, i) { if (i > 0) { s.status = 'PENDING'; s.result = { completedAt: null }; s.flow = { step: 'navigate' }; } });
    sh.stops = src.concat(extra); HSFApp.saveShift(); return sh.stops.length; })()`);
  h = await held();
  eq('the phone holds 14 stops for 4', h.n, 14);
  await go('#/help');
  eq('Help -> This phone', await tap('[data-act="goto-setup"]'), 'OK'); await wait(700);
  eq('GET LATEST ROUTE (repair)', await tap('[data-act="shared-sync"]'), 'OK'); await wait(3500);
  h = await held();
  eq('  four stops again, no question asked', [h.n, h.pending], [4, false]);
  eq('  the finished first customer is the copy kept', h.stops.filter((s) => s.order === first.order).map((s) => s.status), ['COMPLETE']);
  list = await listRows();
  eq('  the route list names each customer once', once(list), [1, 1, 1, 1]);
  eq('  and the Next is the second customer', (list.find((r) => r.pill === 'Next') || {}).title, SEQ[1]);
  eq('  no screen error', await renderError(), '');
  await chrome.screenshot('routemerge-3-repaired-390');
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.message || e)));
} finally {
  try { await chrome.close(); } catch {}
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
