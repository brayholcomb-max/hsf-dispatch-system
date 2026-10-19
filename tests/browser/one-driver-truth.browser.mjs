/* ONE DRIVER TRUTH — the exact regression of 2026-09-12 (5.0H.81 Stage A)
 *
 * What happened: the Operator wrote drafts all morning and never approved; the
 * driver's phone said "ready", accepted every departure item, and had no route.
 * Three surfaces (readiness, Home, checklist) each had their own idea of the
 * route. This suite drives the REAL interfaces on both sides and fails if any
 * surface says the route is downloaded while another cannot read it.
 *
 *   Operator: four orders on one driver, plan, approve/send.
 *   Driver:   paired phone, app already open BEFORE approval, sync fails
 *             honestly, then succeeds; READY FOR TOMORROW, start checklist,
 *             Stops all read the same route; force quit; offline cold open;
 *             reconnect with no duplicate; v2 before work auto-installs; v3
 *             after work starts waits for USE UPDATED ROUTE.
 *
 *     node tests/browser/one-driver-truth.browser.mjs */

import { Chrome } from './_chrome.mjs';
import { GEAR_KEY } from './_gear.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b, x) { ok(label + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b }); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}
const call = (p, o = {}) => api(p, { method: o.method || (o.body ? 'POST' : 'GET'), body: o.body || null });

/* RE-SENDING A DAY THAT IS ALREADY SENT is the Operator's CHANGE THIS DAY: an
   approved day is read, never re-optimised, so a fresh offer has to be asked
   for explicitly with ?replan=1 (operator.js:4725). */
async function reapprove(date) {
  const fresh = await api('/api/operator/plan?date=' + encodeURIComponent(date) + '&replan=1');
  const p = fresh.data && fresh.data.plan;
  if (!p) return { ok: false, status: fresh.status, error: fresh.data && fresh.data.error };
  const res = await api('/api/operator/plan', { body: {
    date, action: 'APPROVE_ALL',
    plan_id: fresh.data.plan_id, server_plan_token: fresh.data.server_plan_token,
    input_hash: fresh.data.input_hash, plan_fingerprint: fresh.data.plan_fingerprint,
    idempotency_key: 'truth_' + date + '_' + Date.now(),
    assignments: (p.assignments || []).map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })),
    objective: p.objective, engine: p.engine } });
  return { ok: res.status === 200, status: res.status, error: res.data && res.data.error,
    version: (res.data && res.data.routes && res.data.routes[0] && res.data.routes[0].version) || null };
}

/* A screen only repaints on a hash CHANGE, so a test that pokes the shift and
   sets the same hash would read a stale render. */
async function repaint() {
  await chrome.eval(`(function(){ if (window.HSFApp && window.HSFApp.render) window.HSFApp.render(); return 1; })()`);
  await wait(600);
}

const runStamp = 8611 * 100000 + (Date.now() % 100000);
const stamp = String(runStamp).slice(-6);
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 8611, count: 1 });

/* ---- the Operator's side: one driver, four deliveries ---- */
console.log('\n== the Operator puts four deliveries on one driver ==');
const dv = await api('/api/operator/drivers', { body: {
  display_name: 'Truth ' + stamp, phone: '(555) 086-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DID = dv.data && dv.data.driver_id;
const TOKEN = dv.data && dv.data.device_token;
ok('a connected driver exists', !!TOKEN, dv.status);
await api('/api/operator/trucks', { body: { driver_id: DID,
  truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 2.65,
  evidence_note: 'Truth fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: DID, response: 'YES',
  requested_start: '08:00', estimated_end: '18:00' } });
const ORDERS = [];
const mk = async (i, body) => {
  const r = await api('/api/operator/orders', { body: Object.assign({
    source_type: 'MANUAL', source_key: 'truth-' + stamp + '-' + i,
    customer_name: 'Truth Cust ' + i + ' ' + stamp,
    phone: '(555) 087-' + String(runStamp + i * 13).slice(-4),
    address: (i + 1) + ' Truth Way, Canton', service: 'STACKED',
    requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString() }, body) });
  if (r.data && r.data.order_id) {
    ORDERS.push(r.data.order_id);
    await api('/api/operator/assign', { body: { order_id: r.data.order_id, driver_id: DID, date: DAY } });
  }
};
await mk(0, { items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: 220 }],
  amount_override_cents: 0, amount_override_reason: 'Complimentary make-good' });
for (let i = 1; i < 4; i++) await mk(i, { items: [{ package: 'JUNIOR', quantity: 1 }] });
eq('four customers are on his day', ORDERS.length, 4);

/* ---- the Driver's side: a phone that is already open, BEFORE approval ---- */
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
await chrome.setViewport(390, 844);

async function network(online) {
  await chrome.send('Network.enable', {});
  await chrome.send('Network.emulateNetworkConditions', {
    offline: !online, latency: online ? 40 : 0,
    downloadThroughput: online ? 1500000 : 0, uploadThroughput: online ? 750000 : 0 });
  await chrome.eval(`(function(){ try { window.dispatchEvent(new Event(${
    JSON.stringify(online ? 'online' : 'offline')})); } catch(e){} return navigator.onLine; })()`);
}
const nav = async (path, ms) => { await chrome.eval(`(function(){ location.hash = '#/' + ${JSON.stringify(path)}; return 1; })()`); await wait(ms || 900); };

/* EVERY SURFACE, READ IN ONE BREATH, so a disagreement between them is a
   failure rather than a story. */
const surfaces = () => chrome.eval(`(function(){
  var body = document.body ? document.body.textContent.replace(/\\s+/g,' ') : '';
  var app = window.HSFApp; var shift = app && app.getShift ? app.getShift() : null;
  var truth = (window.HSF && HSF.shared && HSF.shared.routeTruth) ? HSF.shared.routeTruth() : null;
  var st = (window.HSF && HSF.shared && HSF.shared.status) ? HSF.shared.status() : null;
  var act = function (a) { return !!document.querySelector('[data-act="' + a + '"]'); };
  return JSON.stringify({
    hash: location.hash, blank: body.trim().length < 60,
    words: body.slice(0, 900),
    /* Matched over the WHOLE body: the card under test is often below the
       standards strip and the truck card. */
    saysNeedsRoute: /not on this phone/i.test(body),
    saysBeingPlanned: /still being planned/i.test(body),
    /* driver-redesign-1: Prepare for tomorrow's one button is the verdict: red "I'm ready", or grey with what is missing. */
    saysReady: (function(){ var b = document.querySelector('#actionbar [data-act="rd-ready"]'); return !!b && !b.disabled; })(),
    saysNotReady: (function(){ var b = document.querySelector('#actionbar [data-act="rd-ready"]'); return !!b && b.disabled; })(),
    prepStops: document.querySelectorAll('#main [data-night-stops] li').length,
    startRouteLabel: (function(){ var b = document.querySelector('[data-act="start-route-now"]'); return b ? b.textContent.trim() : null; })(),
    truckConfirmed: !!(shift && shift.truckConfirmed),
    checklistDone: (function(){
      var items = (window.HSF && window.HSF.START_CHECKLIST) || [];
      if (!shift || !items.length) return null;
      return items.every(function(i){ return !!shift.startChecklist[i.id]; });
    })(),
    stops: shift ? shift.stops.length : -1,
    shiftRoute: shift && shift.sharedRoute ? (shift.sharedRoute.routeId + '@' + shift.sharedRoute.routeVersion) : null,
    truth: truth, paired: st ? st.paired : null, driver: st && st.driver ? st.driver.name : null,
    manualMode: shift ? !!shift.manualMode : null,
    hasRouteGet: act('route-get'), hasStartToday: act('goto-start') && /Start today/i.test(body),
    hasAccept: act('rd-new-route'),
    startRouteDisabled: (function(){ var b = document.querySelector('[data-act="start-route-now"]'); return b ? !!b.disabled : null; })(),
    stopRows: (function(){
      var ids = {}; var n = 0;
      Array.prototype.forEach.call(document.querySelectorAll('[data-act="goto-stop"]'), function (b) {
        var id = b.getAttribute('data-id') || String(n);
        if (!ids[id]) { ids[id] = 1; n++; }
      });
      return n;
    })()
  }); })()`).then((s) => JSON.parse(String(s)));

await chrome.goto(API + '/');
await wait(1500);
await chrome.eval(`(async function(){
  try { localStorage.clear(); } catch(e){}
  if (navigator.serviceWorker) { var rs = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<rs.length;i++) await rs[i].unregister(); }
  if (window.caches) { var ks = await caches.keys(); for (var j=0;j<ks.length;j++) await caches.delete(ks[j]); }
  return 1; })()`);
await chrome.goto(API + '/');
await wait(1200);
await chrome.eval(`(function(){
  localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(TOKEN)});
  localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ id: ${JSON.stringify(DID)}, name: 'Truth ' + ${JSON.stringify(stamp)}, training_status: 'READY' }));
  var st; try { st = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}'); } catch (e) { st = {}; }
  st.deliveryDate = ${JSON.stringify(DAY)}; st.configured = true; st.loadLocation = st.loadLocation || 'The barn';
  localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
  /* 4.20.10: this driver has ticked what he brings (READY FOR TOMORROW will not say YOU'RE READY without it). */
  localStorage.setItem(${JSON.stringify(GEAR_KEY)}, JSON.stringify({ driver: ${JSON.stringify(DID)}, items: { barrow: true, strap: true, blower: true }, on: ${JSON.stringify(DAY)}, 'for': ${JSON.stringify(DAY)}, setup: true }));
  return 1; })()`);
await chrome.goto(API + '/');
await wait(3500);

console.log('\n== before approval, no surface pretends there is a route ==');
{
  const s = await surfaces();
  eq('the phone is paired', s.paired, true);
  eq('  as the one driver', s.driver, 'Truth ' + stamp);
  eq('nothing is on the phone', s.stops, 0);
  ok('Home offers to GET the route, not to start a checklist', s.hasRouteGet && !s.hasStartToday, { get: s.hasRouteGet, start: s.hasStartToday });
  ok('  and says the route is still being planned', /still being planned/.test(s.words), s.words.slice(0, 300));
  await nav('start');
  const st = await surfaces();
  ok('the start screen will not start the route', st.startRouteDisabled === true, st.startRouteDisabled);
  ok('  and says the route is needed first', st.saysNeedsRoute, st.words.slice(0, 200));
  await nav('checkapp');
  await chrome.eval(`(function(){ try { HSF.shared.reportReadiness(); } catch (e) {} return 1; })()`);
  await wait(4500); await repaint();
  const rt = await surfaces();
  ok('Prepare for tomorrow will not say ready: its button is grey, not "your route is saved"', rt.saysNotReady && !rt.saysReady, { notReady: rt.saysNotReady, ready: rt.saysReady });
  await chrome.screenshot('truth-1-before-approval-390');
  const receipt = await api('/api/driver/phone-ready', { token: TOKEN });
  eq('the receipt Lyle sees says the phone holds no route', Number(receipt.data && receipt.data.readiness && receipt.data.readiness.route_ready), 0);
  eq('  and that a route is being planned', receipt.data && receipt.data.readiness && receipt.data.readiness.route_on_server, 'DRAFT');
}

console.log('\n== the Operator approves; the sync that failed now succeeds ==');
let V1 = null, ROUTE = null;
{
  const a = await approveDay(call, DAY);
  ok('the day is approved and sent', a.ok, { status: a.status, reason: a.reason });
  await nav('home');
  await chrome.eval(`(function(){ var b = document.querySelector('[data-act="route-get"]'); if (b) b.click(); return !!b; })()`);
  await wait(4000);
  const s = await surfaces();
  eq('the route is on the phone: four stops', s.stops, 4, s);
  ok('  Home now offers START TODAY', s.hasStartToday, s.words.slice(0, 200));
  ROUTE = s.truth && s.truth.routeId; V1 = s.truth && s.truth.version;
  ok('  the route truth names a route and a version', !!ROUTE && Number(V1) >= 1, s.truth);
  eq('  and the execution store holds exactly that', s.shiftRoute, ROUTE + '@' + V1);
  await nav('checkapp');
  await chrome.eval(`(function(){ try { HSF.shared.reportReadiness(); } catch (e) {} return 1; })()`);
  await wait(4500); await repaint();
  const rt = await surfaces();
  ok('Prepare for tomorrow offers I\'m ready, with the 4 stops listed', rt.saysReady && rt.prepStops === 4, { ready: rt.saysReady, stops: rt.prepStops, words: rt.words.slice(0, 200) });
  await chrome.screenshot('truth-2-ready-390');
  const receipt = await api('/api/driver/phone-ready', { token: TOKEN });
  eq('the receipt now says the phone holds the route', Number(receipt.data.readiness.route_ready), 1);
  eq('  the same route', receipt.data.readiness.local_route_id, ROUTE);
}

console.log('\n== pre-checklist, then the route: the same four stops ==');
{
  await nav('start');
  const st = await surfaces();
  ok('the start screen no longer asks for the route', !st.saysNeedsRoute, st.words.slice(0, 200));
  await chrome.eval(`(function(){
    var app = window.HSFApp; var shift = app.getShift();
    shift.truckConfirmed = true;
    var items = (window.HSF && window.HSF.START_CHECKLIST) || [];
    items.forEach(function (it) { shift.startChecklist[it.id] = true; });
    if (app.saveShift) app.saveShift();
    return 1; })()`);
  await repaint();
  const s2 = await surfaces();
  eq('START THE ROUTE is offered once the checklist is done', s2.startRouteDisabled, false,
     { label: s2.startRouteLabel, truck: s2.truckConfirmed, checklist: s2.checklistDone });
  await chrome.eval(`(function(){ var b = document.querySelector('[data-act="start-route-now"]'); if (b) b.click(); return !!b; })()`);
  await wait(1200);
  let s3 = await surfaces();
  /* DP1: on a day with a reload the truck is loaded next, so START THE ROUTE opens load 1 (whose
     GO is the departure); a one-load day goes straight to the route. */
  const loads = await chrome.eval(`(function(){ var sh = HSFApp.getShift(); var n = 1;
    (sh.stops || []).forEach(function (x) { if (Number(x.loadIndex) > n) n = Number(x.loadIndex); }); return n; })()`);
  ok('it lands on the route, or on load 1 when the day has a reload',
     String(s3.hash).indexOf('/stops') !== -1 || (loads > 1 && String(s3.hash).indexOf('/load/1') !== -1), { hash: s3.hash, loads });
  await nav('stops');
  s3 = await surfaces();
  eq('  with four stop rows', s3.stopRows, 4);
  eq('  reading the same route', s3.shiftRoute, ROUTE + '@' + V1);
}

console.log('\n== force quit, then a cold open with no signal ==');
{
  await network(false);
  await chrome.goto(API + '/');
  await wait(3000);
  const s = await surfaces();
  ok('the app is up with no network', !s.blank, s.words.slice(0, 120));
  eq('the four stops are still on the phone', s.stops, 4);
  eq('  the same route and version', s.shiftRoute, ROUTE + '@' + V1);
  ok('  and it never asks to GET the route it already has', !s.hasRouteGet, s.words.slice(0, 300));
  await nav('stops');
  const st = await surfaces();
  eq('the route screen shows them offline', st.stopRows, 4);
  await chrome.screenshot('truth-3-offline-390');
}

console.log('\n== reconnect: nothing duplicated, nothing lost ==');
{
  await network(true);
  await wait(4500);
  const s = await surfaces();
  eq('still four stops', s.stops, 4);
  eq('  same route and version', s.shiftRoute, ROUTE + '@' + V1);
}

console.log('\n== a newer route BEFORE work starts installs by itself ==');
let V2 = null;
{
  const pin = await api('/api/operator/route-pins', { body: { date: DAY, order_id: ORDERS[3], action: 'FIRST', reason: 'OWNER_DECISION' } });
  ok('the Operator changes the order (pin a different stop first)', pin.status === 200, pin.data);
  const a = await reapprove(DAY);
  ok('and re-sends the day', a.ok, { status: a.status, error: a.error });
  await chrome.eval(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: false }); return 1; })()`);
  await wait(4500);
  const s = await surfaces();
  V2 = s.truth && s.truth.version;
  ok('the phone holds a newer version', Number(V2) > Number(V1), { before: V1, after: V2 });
  eq('  with no decision asked of the driver', s.hasAccept, false);
  eq('  still four stops', s.stops, 4);
  eq('  and the execution store agrees', s.shiftRoute, ROUTE + '@' + V2);
}

console.log('\n== a newer route AFTER work starts waits for the driver ==');
{
  await chrome.eval(`(function(){
    var app = window.HSFApp; var shift = app.getShift();
    if (shift.stops[0]) { shift.stops[0].status = 'ARRIVED'; shift.stops[0].flow = shift.stops[0].flow || {}; shift.stops[0].flow.startedDriving = Date.now(); }
    if (app.saveShift) app.saveShift();
    return 1; })()`);
  await repaint();
  await api('/api/operator/route-pins', { body: { date: DAY, action: 'RESET' } });
  const pin = await api('/api/operator/route-pins', { body: { date: DAY, order_id: ORDERS[2], action: 'FIRST', reason: 'OWNER_DECISION' } });
  ok('the Operator changes the day again', pin.status === 200, pin.data);
  const a = await reapprove(DAY);
  ok('and re-sends it', a.ok, { status: a.status, error: a.error });
  await chrome.eval(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: false }); return 1; })()`);
  await wait(4500);
  await nav('home');
  const s = await surfaces();
  eq('the live work is not replaced underneath him', s.shiftRoute, ROUTE + '@' + V2);
  ok('  an updated route is offered instead', s.hasAccept || (s.truth && s.truth.pendingUpdate), { accept: s.hasAccept, truth: s.truth });
  await chrome.screenshot('truth-4-update-waiting-390');
  await chrome.eval(`(function(){ var b = document.querySelector('[data-act="rd-new-route"]'); if (b) b.click(); return !!b; })()`);
  await wait(1500);
  const s2 = await surfaces();
  ok('See my new route takes the newer version', Number(s2.truth && s2.truth.version) > Number(V2), { before: V2, after: s2.truth && s2.truth.version });
  eq('  still four stops, none duplicated', s2.stops, 4);
}

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
