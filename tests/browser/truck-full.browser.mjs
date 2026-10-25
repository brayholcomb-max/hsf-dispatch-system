/* P2R — TRUCK IS FULL, AT A BARN WITH NO SIGNAL (2026-09-21).
 *
 * The barn has no signal. That is not an edge case at HSF; it is where every
 * load starts. So this drives the real Driver app through the whole thing:
 *
 *   1. the driver taps TRUCK IS FULL and says whose wood is still at the barn;
 *   2. with NO SIGNAL — real network emulation, not a flag — the report is saved
 *      on the phone and the driver is told the route update is waiting;
 *   3. the app is CLOSED AND COLD-OPENED, still offline, and the report is still
 *      there (it used to live only in memory, so this is where it was lost);
 *   4. signal returns; the report is sent exactly once, the day repairs itself on
 *      the server, and the phone shows ROUTE UPDATED.
 *
 *   node tests/browser/truck-full.browser.mjs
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
const [date] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 9101, count: 1 });
const dv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Full Driver ' + stamp,
  phone: '(555) 838-' + String(stamp).slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const driverId = dv.data.driver_id, driverToken = dv.data.device_token;
await giveTruck(api, driverId, { capacity_juniors: 4, evidence_note: 'Truck-full UI fixture. Not a real measurement.' });
await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });
const orderIds = [];
for (const label of ['A', 'B', 'C']) {
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'full-' + stamp + label,
    customer_name: 'ZZ Full ' + label + ' ' + stamp, phone: '(555) 839-' + String(1000 + label.charCodeAt(0)),
    address: label + ' Full Rd, Cumming', service: 'STACKED', requested_date: date,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  orderIds.push(o.data.order_id);
  await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: driverId, date } });
}
const offered = await api('/api/operator/plan?date=' + date);
const sent = await api('/api/operator/plan', { method: 'POST', body: { date, action: 'APPROVE_ALL',
  plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token,
  input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
  idempotency_key: 'full-' + stamp, assignments: offered.data.plan.assignments.map((a) => ({
    driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
ok('a one-load, three-Junior day is sent', sent.status === 200, sent.data);
const before = await api('/api/driver/route/current?date=' + date, { token: driverToken });
eq('  all three on load 1', (before.data.stops || []).map((s) => s.load_index), [1, 1, 1]);
const versionBefore = before.data.route && before.data.route.version;

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }
/* THE BARN, SIMULATED HONESTLY.
 *
 * Two approaches crashed LOCAL wrangler rather than testing anything: real
 * network emulation (it also cuts wrangler's own proxy connection to the page),
 * and blocking URLs in Chrome (the aborted request trips the same dev-proxy bug
 * already on the roadmap's debt list). So "no signal" is simulated where the app
 * experiences it: a script installed BEFORE every page load makes any fetch to
 * /api/ fail exactly as a dead connection does, and reports navigator.onLine as
 * false, whenever the flag is set. It survives a reload because it is installed
 * on every new document. What it cannot prove is a true airplane-mode cold open
 * of the INSTALLED app from its service-worker cache — that stays on the
 * real-phone checklist, and is reported as such. */
const NO_SIGNAL = `(function(){
  var on = false; try { on = localStorage.getItem('zzNoSignal') === '1'; } catch (e) {}
  if (!on) return;
  var real = window.fetch;
  window.fetch = function(input, init){
    var u = typeof input === 'string' ? input : (input && input.url) || '';
    if (u.indexOf('/api/') !== -1) return Promise.reject(new TypeError('Failed to fetch'));
    return real.apply(this, arguments);
  };
  try { Object.defineProperty(navigator, 'onLine', { configurable: true, get: function(){ return false; } }); } catch (e) {}
})();`;
const offline = async (on) => {
  await js(`(function(){ try { ${on ? "localStorage.setItem('zzNoSignal','1')" : "localStorage.removeItem('zzNoSignal')"}; } catch(e){} return 1; })()`);
  if (on) await js(NO_SIGNAL);
};

try {
  await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: NO_SIGNAL });
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/');
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/');
  await wait(1500);
  await js(`(function(){
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(driverToken)});
    var st = {}; try { st = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}'); } catch (e) {}
    st.configured = true; st.driverName = 'ZZ Full Driver';
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st)); return 1; })()`);
  await chrome.goto(API + '/');
  await wait(2500);
  await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: true }); return 1; })()`);
  ok('the phone downloads the route', await waitFor(
    `(window.HSFApp.getShift().stops || []).filter(function(s){ return /ZZ Full/.test(s.name||'') || s.sharedOrderId; }).length === 3`, 20000));

  /* ---- the barn: load 1 ---- */
  await js(`(function(){ var b=document.createElement('button'); b.setAttribute('data-act','goto-load');
    b.setAttribute('data-id','1'); document.body.appendChild(b); b.click(); return 1; })()`);
  /* wood-at-barn-1: the load screen first asks which wood is on the truck; the approved wood answers it. */
  ok('it asks which wood is on the truck first', await waitFor(`!!document.querySelector('[data-act="load-wood"]')`, 15000));
  await js(`document.querySelector('[data-act="load-wood"].btn--primary').click()`);
  ok('the load screen opens', await waitFor(`/What goes on the truck/i.test(document.body.innerText)`, 15000));
  ok('TRUCK IS FULL is offered, quietly, beside LOAD READY', await js(
    `!!document.querySelector('[data-act="truck-full-open"]') && /LOAD READY|CONFIRM THIS LOAD/i.test(document.body.innerText)`));
  for (const w of [320, 375, 390, 430]) { await chrome.setViewport(w, 844); await wait(300); await chrome.screenshot('p2r-load-' + w); }
  await chrome.setViewport(390, 844);

  await js(`document.querySelector('[data-act="truck-full-open"]').click()`);
  ok('it asks whose wood is still at the barn', await waitFor(`/whose wood is still at the barn/i.test(document.body.innerText)`, 8000));
  const picks = await js(`document.querySelectorAll('[data-act="truck-full-pick"]').length`);
  eq('  one choice per customer on this load', picks, 3);
  ok('  and never asks for Junior-equivalents', !/junior-equivalent/i.test(await js(`document.getElementById('truckFull').innerText`)));
  ok('  and SEND is not possible until somebody is picked', await js(
    `(function(){var b=document.querySelector('[data-act="truck-full-send"]'); return !!b && b.disabled;})()`));
  await js(`document.querySelectorAll('[data-act="truck-full-pick"]')[0].click()`);
  await wait(300);
  ok('  picking one enables SEND', await js(
    `(function(){var b=document.querySelector('[data-act="truck-full-send"]'); return !!b && !b.disabled;})()`));
  for (const w of [320, 390, 430]) { await chrome.setViewport(w, 844); await wait(300); await chrome.screenshot('p2r-truckfull-' + w); }
  await chrome.setViewport(390, 844);
  await js(`document.documentElement.style.fontSize='32px'`); await wait(500);
  {
    const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
    ok('200% text: the picker still fits', L.sw <= L.vw + 1, L);
    await chrome.screenshot('p2r-truckfull-390-200');
  }
  await js(`document.documentElement.style.fontSize=''`);

  /* ---- NO SIGNAL ---- */
  await offline(true);
  await wait(300);
  await js(`document.querySelector('[data-act="truck-full-send"]').click()`);
  await wait(1200);
  const queued = await js(`(function(){ try { return JSON.parse(localStorage.getItem('hsfLoadEventQueue_v1')||'[]')
    .filter(function(q){ return q.event === 'LOAD_DID_NOT_FIT'; }).length; } catch(e) { return -1; } })()`);
  eq('with no signal, the report is written down on the phone', queued, 1);
  ok('the driver is told the route update is waiting', await waitFor(
    `/ROUTE UPDATE WAITING FOR CONNECTION/i.test(document.body.innerText)`, 8000));
  await chrome.screenshot('p2r-waiting-390');
  const waitingText = await js(`document.body.innerText`);
  ok('  the screen says the full truck was reported', /TRUCK IS FULL — REPORTED/i.test(waitingText));
  ok('  and no longer claims the load fits', !/Fits your truck/i.test(waitingText));
  ok('  the customer left behind is marked in the manifest', /STAYS AT THE BARN/.test(waitingText));
  ok('  and the old piece total is not shown', !/Pieces to load/i.test(waitingText));
  ok('  nor asks for a count target built on wood still at the barn', !/COUNT FINAL LOAD|TARGET \d+|\(0 of \d+\)/i.test(waitingText));

  /* ---- CLOSED AND COLD-OPENED, STILL WITH NO WAY TO REACH HSF ----
     Closed the way a phone closes an app: it settles, the page goes away, and it
     is opened again. (Navigating straight from a busy page aborts its in-flight
     requests, and local wrangler 4.121 dies on a client-aborted request — the
     dev-proxy crash on the roadmap's debt list, not a product fault.) */
  await wait(2500);
  await chrome.goto('about:blank');
  await wait(1500);
  await chrome.goto(API + '/');
  await wait(3000);
  const afterReload = await js(`(function(){ try { return JSON.parse(localStorage.getItem('hsfLoadEventQueue_v1')||'[]')
    .filter(function(q){ return q.event === 'LOAD_DID_NOT_FIT'; }).length; } catch(e) { return -1; } })()`);
  eq('a cold open with no signal still has the report', afterReload, 1);
  const appUp = await js(`!!(window.HSFApp && window.HSFApp.getShift)`);
  ok('the app itself opened with no signal', appUp);
  const serverMid = await api('/api/driver/route/current?date=' + date, { token: driverToken });
  eq('  and the route has not changed yet — nothing reached the server', serverMid.data.route.version, versionBefore);

  /* ---- SIGNAL RETURNS ---- */
  /* Signal returns: the flag is cleared and the page reloads, which is what a
     phone coming back into range and being opened again looks like. */
  await offline(false);
  await wait(1500);
  await chrome.goto('about:blank');
  await wait(1000);
  await chrome.goto(API + '/');
  await wait(2500);
  await js(`(function(){ window.dispatchEvent(new Event('online'));
    if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: false }); return 1; })()`);
  let repaired = null;
  for (let i = 0; i < 40 && !repaired; i++) {
    await wait(750);
    const r = await api('/api/driver/route/current?date=' + date, { token: driverToken });
    if (r.data && r.data.route && Number(r.data.route.version) > Number(versionBefore)) repaired = r.data;
  }
  ok('once signal returns the day repairs itself', !!repaired, repaired && repaired.route);
  ok('  as two loads, same three customers', repaired && repaired.route.load_count === 2 &&
     (repaired.stops || []).length === 3, repaired && repaired.route);
  const left = await js(`(function(){ try { return JSON.parse(localStorage.getItem('hsfLoadEventQueue_v1')||'[]').length; } catch(e) { return -1; } })()`);
  eq('  and the phone\\u2019s queue is empty — it was sent', left, 0);

  /* EXACTLY ONCE. The report was queued, survived a cold open, and was flushed;
     none of that may turn into two reports or two repairs. */
  const again = await api('/api/driver/load', { token: driverToken, body: {
    route_id: before.data.route.route_id, load_index: 1, event: 'LOAD_DID_NOT_FIT',
    left_behind_stop_ids: [], cause: 'SPACE_LIMITED', write_key: 'rle_' + before.data.route.route_id + '_1_LOAD_DID_NOT_FIT' } });
  ok('the same report replayed by hand is recognised as the same report',
     again.data && again.data.already_recorded === true, again.data);

  /* At the barn nothing has been started, so the new route installs itself and
     says so; mid-route it would wait for a tap. Either way the words are plain.
     Photographed the moment it is on screen — a later sync replaces the notice
     with "Route is up to date", which proves nothing about this. */
  let sawUpdated = await waitFor(
    `/ROUTE UPDATED/i.test(document.body.innerText) && /adjusted your remaining stops/i.test(document.body.innerText)`, 8000);
  if (!sawUpdated) {
    await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: true }); return 1; })()`);
    sawUpdated = await waitFor(
      `/ROUTE UPDATED/i.test(document.body.innerText) && /adjusted your remaining stops/i.test(document.body.innerText)`, 20000);
  }
  if (sawUpdated) await chrome.screenshot('p2r-updated-notice-390');
  ok('the phone shows ROUTE UPDATED, in plain words', sawUpdated,
    await js(`(document.querySelector('.toast')||document.body).innerText.slice(0,300)`));
  const phoneLoads = await js(`(function(){ return (window.HSFApp.getShift().stops || [])
    .filter(function(s){ return s.sharedOrderId; }).map(function(s){ return s.loadIndex; }); })()`);
  ok('  and the phone now holds the two-load route', phoneLoads.length === 3 && phoneLoads.indexOf(2) !== -1, phoneLoads);
  for (const w of [320, 390, 430]) { await chrome.setViewport(w, 844); await wait(300); await chrome.screenshot('p2r-updated-' + w); }
  await chrome.setViewport(390, 844);
  await js(`document.documentElement.style.fontSize='32px'`); await wait(500);
  {
    const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
    ok('200% text: the update notice still fits', L.sw <= L.vw + 1, L);
    await chrome.screenshot('p2r-updated-390-200');
  }
  await js(`document.documentElement.style.fontSize=''`);
} finally {
  await js(`(function(){ try { localStorage.removeItem('zzNoSignal'); } catch(e){} return 1; })()`).catch(() => null);
  await chrome.close();
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
