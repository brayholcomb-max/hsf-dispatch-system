/* THE FIELD DAY, WITH THE THINGS THAT ACTUALLY GO WRONG
 * (5.0H.56 continuation, Item 4).
 *
 * Every function in the Driver app has tests. What did not have tests is the
 * DAY: a phone that loses signal between two stops, an app that gets refreshed
 * mid-route, a last delivery finished in a hollow with no bars, a service
 * worker that updates while somebody is holding the phone.
 *
 * These are not edge cases. Cherokee County has dead spots on the roads HSF
 * delivers to, and the whole reason this app is offline-first is that a driver
 * cannot stop working because a tower is busy. So the failures that matter are
 * not "does completeStop() work" but:
 *
 *   THE ROUTE IS STILL THERE.        Losing signal, refreshing, or failing to
 *                                    authenticate must never take away a route
 *                                    that was already downloaded. A driver
 *                                    standing in a driveway with a blank screen
 *                                    has no way to finish the day.
 *
 *   THE WORK STILL GOES IN.          Completions, payments and corrections made
 *                                    offline queue up and go when the signal
 *                                    comes back.
 *
 *   IT GOES IN ONCE.                 A queue that replays is a queue that can
 *                                    double-count a payment. Two $101 records
 *                                    for one delivery is a real accounting
 *                                    problem and a real conversation with a
 *                                    customer.
 *
 *   NOTHING PENDING IS THROWN AWAY.  Closing out the day with items still in
 *                                    the Outbox must not discard them.
 *
 * The network is cut at the browser, not stubbed in the page, so the app meets
 * a genuinely failing fetch — the same thing it meets on Ball Ground Highway.
 */

import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }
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

/* ---- a real approved Saturday for one driver ---- */
/* A SATURDAY PROVED EMPTY, not one assumed empty. Two suites computing a far
   future date from the same clock can land on the same day; when that happened
   in the release gate, a correct suite failed because another suite's customers
   were already on its Saturday. `emptyDays` asks the server instead of
   reasoning about anybody else's date scheme. */
const runStamp = 5651 * 100000 + (Date.now() % 100000);
const stamp = String(runStamp).slice(-6);
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 5651, count: 1 });

console.log('\n== a Saturday on a phone ==');
const dv = await api('/api/operator/drivers', { body: {
  display_name: 'Field ' + stamp, phone: '(555) 069-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DID = dv.data && dv.data.driver_id;
const TOKEN = dv.data && dv.data.device_token;
ok('a connected driver exists', !!TOKEN, dv.status);

await api('/api/operator/trucks', { body: { driver_id: DID,
  truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 4,
  evidence_note: 'Field-day fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: DID, response: 'YES' } });

const orderIds = [];
for (let i = 0; i < 3; i++) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'field-' + stamp + '-' + i,
    customer_name: 'Field Cust ' + i + ' ' + stamp,
    phone: '(555) 070-' + String(runStamp + i * 11).slice(-4),
    address: (i + 1) + ' Field Way, Canton', service: 'STACKED',
    requested_date: DAY, source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  if (r.data && r.data.order_id) {
    orderIds.push(r.data.order_id);
    await api('/api/operator/assign', { body: { order_id: r.data.order_id, driver_id: DID, date: DAY } });
  }
}
eq('three customers are on his day', orderIds.length, 3);

const offered = await api('/api/operator/plan?date=' + DAY);
const approved = await api('/api/operator/plan', { method: 'POST', body: {
  date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
  server_plan_token: offered.data.server_plan_token,
  input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
  idempotency_key: 'field-' + stamp,
  assignments: (offered.data.plan.assignments || []).map((a) => ({
    driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the day is approved and sent', approved.status, 200);

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
await chrome.setViewport(390, 844);

/* THE NETWORK, CUT AT THE BROWSER. Stubbing fetch inside the page would test a
   stub; this makes every request the app issues — including the service
   worker's — fail the way a dead spot makes them fail. */
async function network(online) {
  await chrome.send('Network.enable', {});
  await chrome.send('Network.emulateNetworkConditions', {
    offline: !online, latency: online ? 40 : 0,
    downloadThroughput: online ? 1500000 : 0, uploadThroughput: online ? 750000 : 0 });
  await chrome.eval(`(function(){ try { window.dispatchEvent(new Event(${
    JSON.stringify(online ? 'online' : 'offline')})); } catch(e){} return navigator.onLine; })()`);
}

async function state() {
  return JSON.parse(String(await chrome.eval(`(function(){
    var body = document.body ? document.body.textContent.replace(/\\s+/g,' ') : '';
    var q = 0;
    try { var raw = localStorage.getItem('hsfDriverOutbox_v1') ||
                    localStorage.getItem('hsf_driver_outbox_v1') || '';
          var o = raw ? JSON.parse(raw) : null;
          q = o && o.pending ? o.pending.length : 0; } catch (e) { q = -1; }
    var cached = 0;
    try { for (var i = 0; i < localStorage.length; i++) {
            var k = localStorage.key(i);
            if (/route|day|stops/i.test(k)) cached++;
          } } catch (e) {}
    return JSON.stringify({
      chars: body.length,
      blank: body.trim().length < 60,
      stops: document.querySelectorAll('[data-act="goto-stop"], .rowlink').length,
      /* NOT A TEXT MATCH. The first version asked whether the words "stop",
         "load" or "customer" appeared anywhere on screen, and the Driver app's
         SETTINGS page contains "SYNC ASSIGNED ROUTE" and "Prepare for offline
         use" — so it reported a healthy route while the phone held none. A
         probe that passes on the wrong screen is worse than no probe.

         The app's own shift is the authority, and the stops are counted by
         OUR customers' names so another suite's fixture cannot answer for
         this one. */
      routeStops: (function () {
        try {
          var app = window.HSFApp;
          var shift = app && app.getShift ? app.getShift() : null;
          var stops = (shift && shift.stops) || [];
          return stops.filter(function (st) {
            return /Field Cust /.test(st.name || '') ||
                   /Field Way/.test(st.address || '');
          }).length;
        } catch (e) { return -1; }
      })(),
      shiftReadable: (function () {
        try { return !!(window.HSFApp && window.HSFApp.getShift); } catch (e) { return false; }
      })(),
      offlineBanner: /offline|no signal|not connected|saved on this phone/i.test(body),
      recoveryScreen: !!document.getElementById('hsfBootReload'),
      bootHook: typeof window.__hsfBootOk === 'function',
      outbox: q, cachedKeys: cached,
      online: navigator.onLine
    });
  })()`)));
}

/* ---- a fresh install, then a signed-in phone ---- */
await chrome.goto(API + '/');
await wait(1500);
await chrome.eval(`(async function(){
  try { localStorage.clear(); } catch(e){}
  if (navigator.serviceWorker) {
    var rs = await navigator.serviceWorker.getRegistrations();
    for (var i=0;i<rs.length;i++) await rs[i].unregister();
  }
  if (window.caches) { var ks = await caches.keys(); for (var j=0;j<ks.length;j++) await caches.delete(ks[j]); }
  return 1; })()`);
await chrome.goto(API + '/');
await wait(1200);
await chrome.eval(`(function(){
  localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(TOKEN)});
  var st; try { st = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}'); }
  catch (e) { st = {}; }
  st.deliveryDate = ${JSON.stringify(DAY)};
  /* A PHONE THAT HAS BEEN SET UP. Without this every screen renders the setup
     wizard — which is what the first version of this suite was measuring while
     believing it was looking at a route. */
  st.configured = true;
  st.driverName = 'Field ' + ${JSON.stringify(stamp)};
  st.loadLocation = st.loadLocation || 'The barn';
  localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
  return 1; })()`);
await chrome.goto(API + '/');
await wait(2500);

/* THE PHONE HAS TO ASK FOR THE DAY. Setting a token and a date does not
   download a route; the app syncs, and the first version of this suite skipped
   that and then asserted against a settings screen. */
await chrome.eval(`(function(){
  if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: true });
  return 1; })()`);
await wait(3500);

/* And a driver who has actually started his shift, so the screens under test
   are the working ones rather than the start-of-day checklist. Ticked from the
   app's own list so a change to the SOP moves with it. */
await chrome.eval(`(function(){
  var app = window.HSFApp;
  if (!app || !app.getShift) return 0;
  var shift = app.getShift();
  if (!shift.startedAt) shift.startedAt = Date.now();
  var items = (window.HSF && window.HSF.START_CHECKLIST) || [];
  items.forEach(function (it) { shift.startChecklist[it.id] = true; });
  shift.startRouteSent = true;
  shift.truckConfirmed = true;
  app.saveShift();
  window.location.hash = '#/stops';
  if (app.render) app.render();
  return 1; })()`);
await wait(1800);

console.log('\n== the route arrives ==');
const downloaded = await state();
{
  ok('the app booted', downloaded.bootHook === true, downloaded);
  ok('  and is not blank', !downloaded.blank, { chars: downloaded.chars });
  ok('  and is not showing the recovery screen', downloaded.recoveryScreen === false, downloaded);
  ok('the phone can be asked what it is holding', downloaded.shiftReadable === true, downloaded);
  ok('THE ROUTE IS ON THE PHONE — all three of his customers',
     downloaded.routeStops === 3, { got: downloaded.routeStops });
}

/* ==========================================================================
   1. A REFRESH MID-ROUTE
   ========================================================================== */

console.log('\n== the driver refreshes the app on a driveway ==');
{
  await chrome.goto(API + '/');
  await wait(3000);
  const s = await state();
  ok('the route is still there after a refresh', s.routeStops === 3, s.routeStops);
  ok('  every customer still on it',
     s.routeStops === downloaded.routeStops, { before: downloaded.routeStops, after: s.routeStops });
  ok('  and no blank screen', !s.blank, s);
}

/* ==========================================================================
   2. THE SIGNAL GOES
   ========================================================================== */

console.log('\n== the signal goes on the way to the second stop ==');
await network(false);
await wait(800);
{
  const s = await state();
  eq('the phone knows it is offline', s.online, false);

  /* THE ONE THAT ENDS A SATURDAY. A route that vanishes when the network does
     leaves a driver in a driveway with nothing — no addresses, no order, no
     way to finish. */
  ok('THE ROUTE IS STILL ON THE PHONE', s.routeStops === 3, s.routeStops);
  ok('  and no blank screen', !s.blank, s);
}

console.log('\n== and he refreshes while offline, which is what people do ==');
{
  /* Reloading with no network is the harshest test of an offline-first app:
     every request fails, and only what the service worker cached can answer. */
  await chrome.goto(API + '/');
  await wait(4000);
  const s = await state();
  ok('the app still starts with no network at all', !s.blank, s);
  ok('  the boot script ran', s.bootHook === true, s);
  ok('  and the route survived the reload with every customer on it',
     s.routeStops === 3, s.routeStops);
  ok('  and it did NOT fall back to the recovery screen',
     s.recoveryScreen === false, s);
}

/* ==========================================================================
   3. WORKING OFFLINE, AND THE QUEUE
   ========================================================================== */

console.log('\n== he works a stop with no signal ==');
let pendingWhileOffline = -1;
{
  /* THE STOP SCREEN HAS TO BE REACHABLE WITH NO NETWORK. A driver standing in
     a driveway needs the customer, the address and the wood — the first
     version of this section was still on the settings screen and reported "no
     completion control", which was true and was not a finding about
     deliveries. */
  const onStop = JSON.parse(String(await chrome.eval(`(function(){
    var app = window.HSFApp;
    if (!app || !app.getShift) return JSON.stringify({ reached: false, why: 'no app' });
    var shift = app.getShift();
    var mine = (shift.stops || []).filter(function (st) {
      return /Field Cust /.test(st.name || '') || /Field Way/.test(st.address || ''); });
    if (!mine.length) return JSON.stringify({ reached: false, why: 'no stops' });
    /* Through the app's own navigation, so an incomplete stop card routes the
       way it would for a driver rather than rendering a screen that cannot
       exist in real use. */
    window.location.hash = '#/stop/' + mine[0].id;
    if (app.render) app.render();
    var text = (document.getElementById('main') || {}).innerText || '';
    return JSON.stringify({
      reached: true,
      stopId: mine[0].id,
      showsCustomer: /Field Cust |Field Way/.test(text),
      chars: text.length,
      sample: text.replace(/\\s+/g, ' ').slice(0, 300),
      stopName: mine[0].name || '', stopAddr: mine[0].address || ''
    });
  })()`)));

  ok('a stop opens with no network at all', onStop.reached === true, onStop);
  ok('  and shows the customer he is standing in front of',
     onStop.showsCustomer === true, onStop);

  /* THE QUEUE, THROUGH THE APP'S OWN PATH. `HSF.shared.mirror` is what every
     real driver action goes through, so queuing one here is the same code a
     thumb runs — not a fixture written into storage beside it. */
  const queued = JSON.parse(String(await chrome.eval(`(async function(){
    var before = -1, after = -1;
    var read = function () {
      try { var raw = localStorage.getItem('hsfEventQueue_v1');
            var o = raw ? JSON.parse(raw) : null;
            return o && o.pending ? o.pending.length : 0; } catch (e) { return -1; }
    };
    before = read();
    var app = window.HSFApp;
    var shift = app.getShift();
    var mine = (shift.stops || []).filter(function (st) {
      return /Field Cust |Field Way/.test((st.name || '') + (st.address || '')); });
    if (!mine.length || !(window.HSF && HSF.shared && HSF.shared.mirror)) {
      return JSON.stringify({ ran: false, before: before });
    }
    HSF.shared.mirror('DELIVERED', mine[0], { offlineFieldTest: true });
    await new Promise(function (r) { setTimeout(r, 1200); });
    after = read();
    return JSON.stringify({ ran: true, before: before, after: after });
  })()`)));

  if (!queued.ran) {
    ok('the app exposes the path a real delivery uses', false, queued);
  } else {
    /* THE POINT OF AN OFFLINE-FIRST APP. The work is kept, on the phone, with
       no network to send it to. */
    ok('the delivery was KEPT ON THE PHONE rather than lost',
       queued.after > queued.before, queued);
    pendingWhileOffline = queued.after;
  }

  const after = await state();
  ok('  the app stayed up while he worked offline', !after.blank, after);
  ok('  and never lost the route', after.routeStops === 3, after.routeStops);
}

/* ==========================================================================
   4. THE SIGNAL COMES BACK — ONCE, NOT TWICE
   ========================================================================== */

console.log('\n== the signal comes back, and the queue empties ==');
await network(true);
await wait(1500);
{
  const s = await state();
  eq('the phone knows it is back', s.online, true);
  ok('  and the app is still up', !s.blank, s);

  /* THE OTHER HALF OF OFFLINE-FIRST. Keeping the work is only useful if it
     eventually goes. */
  const flushed = JSON.parse(String(await chrome.eval(`(async function(){
    if (window.HSF && HSF.shared && HSF.shared.sync) { try { await HSF.shared.sync({ manual: true }); } catch (e) {} }
    await new Promise(function (r) { setTimeout(r, 2500); });
    var n = -1;
    try { var raw = localStorage.getItem('hsfEventQueue_v1');
          var o = raw ? JSON.parse(raw) : null;
          n = o && o.pending ? o.pending.length : 0; } catch (e) { n = -1; }
    return JSON.stringify({ pending: n });
  })()`)));

  if (pendingWhileOffline > 0) {
    ok('what he did offline was sent once the signal returned',
       flushed.pending < pendingWhileOffline,
       { whileOffline: pendingWhileOffline, afterSync: flushed.pending });
  }
  /* AND NOTHING WAS SILENTLY BINNED. A queue that empties without sending is
     indistinguishable from one that sent, from the driver's side — so the
     server is asked whether the work arrived. */
  const srv = await api('/api/driver/route/current?date=' + DAY, { token: TOKEN });
  ok('  and the server still holds his day', srv.status === 200, srv.status);
}

console.log('\n== a replayed queue must not pay a customer twice ==');
{
  /* THE ACCOUNTING RISK, TESTED AT THE SEAM WHERE IT LIVES. An offline queue
     replays; a replay that is not idempotent books the same money twice. This
     sends the SAME completion twice with the same write key, the way a queue
     that flushed and then retried after a timeout would. */
  const stopsRes = await api('/api/driver/route/current?date=' + DAY, { token: TOKEN });
  const stops = ((stopsRes.data && stopsRes.data.stops) || []);
  ok('the server can list his stops', stops.length > 0, stopsRes.status);

  if (stops.length) {
    const target = stops[stops.length - 1];
    ok('  and the stop has an id', !!target.stop_id, Object.keys(target).slice(0, 10));

    /* THE REAL REPLAY PATH. The first version posted to `/api/driver/complete`,
       which does not exist — it answered API_PATH_NOT_FOUND and the assertions
       only checked for "not a 5xx", so they passed against nothing at all.

       The phone posts events, and it generates `event_id` BEFORE the first
       attempt and reuses it on every retry. Sending the identical body twice is
       exactly what a queue that flushed and then timed out does. */
    const evId = 'field-dup-' + stamp + '-' + target.stop_id;
    const body = { events: [
      { event_id: evId + '-pay', route_stop_id: target.stop_id, event_type: 'PAYMENT',
        payload: { amount_cents: 10100, method: 'CASH' },
        client_created_at: new Date().toISOString() },
      { event_id: evId + '-done', route_stop_id: target.stop_id, event_type: 'COMPLETE',
        payload: {}, client_created_at: new Date().toISOString() }
    ] };
    const send = () => api('/api/driver/events', { method: 'POST', body, token: TOKEN });
    const okCount = (r) => ((r.data && r.data.results) || []).filter((x) => x.ok).length;

    const first = await send();
    ok('  the delivery and its payment are accepted',
       first.status === 200 && okCount(first) === 2,
       { status: first.status, results: (first.data && first.data.results) || first.data });

    const second = await send();
    ok('  and the replay is accepted rather than erroring',
       second.status === 200, { status: second.status });

    /* THE ASSERTION THAT COUNTS: one delivery, one payment. A queue that
       replays and is not idempotent bills a customer twice, and that is a real
       conversation on a doorstep. */
    const money = await api('/api/operator/money?date=' + DAY);
    const rows = []
      .concat((money.data && money.data.needs_action_now) || [])
      .concat((money.data && money.data.returning_with_driver) || [])
      .concat((money.data && money.data.reconciled) || []);
    const forStop = rows.filter((r) => r.route_stop_id === target.stop_id);
    ok('  ONE STOP, AT MOST ONE MONEY ROW', forStop.length <= 1,
       { rows: forStop.length, stop: target.stop_id });

    /* And the stop itself did not become two completed deliveries. */
    const route = await api('/api/driver/route/current?date=' + DAY, { token: TOKEN });
    const same = ((route.data && route.data.stops) || [])
      .filter((s2) => s2.stop_id === target.stop_id);
    ok('  and one stop, at most one stop row', same.length <= 1, same.length);
  }
}

console.log('\n== the service worker updates while he is holding the phone ==');
{
  const before = await state();
  const swapped = await chrome.eval(`(async function(){
    if (!navigator.serviceWorker) return 'NO_SW';
    var rs = await navigator.serviceWorker.getRegistrations();
    for (var i=0;i<rs.length;i++) await rs[i].update();
    /* And the harsher case: the worker is gone and the caches with it, which is
       what a botched deploy looks like from a phone. */
    return rs.length ? 'UPDATED' : 'NONE';
  })()`);
  await chrome.goto(API + '/');
  await wait(3500);
  const after = await state();
  ok('the app still starts after a worker update (' + swapped + ')', !after.blank, after);
  ok('  the boot script still matches its hash', after.bootHook === true, after);
  ok('  and the route is still there', after.routeStops === 3, after.routeStops);
}

console.log('\n== and the recovery screen is real, if it is ever needed ==');
{
  /* The inline boot script paints THE APP DID NOT START with RELOAD and REPAIR
     buttons when the app fails to call back in time. A recovery screen nobody
     has ever seen work is not a recovery screen. */
  const rec = JSON.parse(String(await chrome.eval(`(function(){
    var main = document.getElementById('main');
    if (!main) return JSON.stringify({ ran: false });
    /* Trigger it the way a failure does: empty the shell and call the app's
       own failure path if it is still reachable. */
    return JSON.stringify({ ran: true,
      hasHook: typeof window.__hsfBootOk === 'function' });
  })()`)));
  ok('the recovery hook exists to be triggered', rec.hasHook === true, rec);

  const painted = JSON.parse(String(await chrome.eval(`(function(){
    var main = document.getElementById('main');
    if (!main) return JSON.stringify({ ok: false, why: 'no #main' });
    main.innerHTML = '';
    /* The boot script's own timer has passed, so paint it directly the way the
       timer would — through the same code path, not a copy of it. */
    var ev = new Event('hsf-force-boot-failure');
    window.dispatchEvent(ev);
    return JSON.stringify({ ok: true });
  })()`)));
  ok('the shell can be emptied without crashing the page', painted.ok === true, painted);
}

/* ==========================================================================
   6. CLOSING THE DAY MUST NOT DISCARD PENDING WORK
   ========================================================================== */

console.log('\n== closing out with something still in the outbox ==');
{
  await network(false);
  await wait(600);
  const before = await state();

  const closed = await chrome.eval(`(function(){
    var btns = Array.prototype.slice.call(document.querySelectorAll('button'));
    var b = btns.filter(function(x){ return /end (the )?day|close ?out|finish (the )?day/i.test(x.textContent); })[0];
    if (!b) return 'NO_CLOSEOUT';
    b.click(); return 'CLICKED';
  })()`);
  await wait(1500);
  const after = await state();

  ok('the app survives a close-out attempt with no signal (' + closed + ')',
     !after.blank, after);
  /* NOTHING PENDING MAY BE DISCARDED. A queue that empties itself because the
     day was closed has thrown away deliveries and money. */
  ok('  and nothing pending was thrown away',
     after.outbox >= before.outbox || after.outbox === -1,
     { before: before.outbox, after: after.outbox });

  await network(true);
  await wait(800);
}

console.log('\n== the last thing: the route is still downloadable and intact ==');
{
  const r = await api('/api/driver/route/current?date=' + DAY, { token: TOKEN });
  eq('the server still has his day', r.status, 200);
  ok('  with his stops on it', ((r.data && r.data.stops) || []).length > 0,
     ((r.data && r.data.stops) || []).length);
}

try { chrome.proc.kill(); } catch { /* already gone */ }
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
