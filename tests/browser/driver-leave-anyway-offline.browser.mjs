/* OS1 FIELD LANE — DEPARTURE IS ALWAYS RECORDABLE, AND A BARN WITH NO SIGNAL KEEPS THE REAL TIME.
 *
 * The owner's rule: a checklist may refuse to bless a departure, it may not erase one. On
 * 2026-09-19 a driver left with items outstanding and HSF wrote down no departure time, which is
 * the time a shift's pay starts from. FR1 offered LEAVE ANYWAY only when everything outstanding
 * was a system check; with the fuel box unticked there was still no way to record leaving.
 *
 * THIS SUITE DRIVES THE REAL DRIVER APP (written by the OS1 field lane; the integrator runs it):
 *
 *   DP1: the checklist has no departure button of its own any more; GO / START THE ROUTE is the
 *     one departure, and with physical items outstanding it names them instead of leaving;
 *   LEAVE ANYWAY is offered anyway, and its confirm names the missing items;
 *   tapped with NO SIGNAL, the departure is saved on the phone with the phone's own time, and
 *     the screen says it left and that the office sees it when there is a bar;
 *   nothing reaches the server while offline, and nothing on the checklist resets;
 *   on reconnect it syncs EXACTLY ONCE: one departure, at the device time, one audit row naming
 *     MOISTURE_METER and STRAPS; a second sync changes nothing.
 *   driver-redesign-1 (owner's decision 2026-10-18): the required departure items are START TODAY's (the
 *     wheelbarrow, the strap, the moisture meter) plus the system load check, so the items left outstanding
 *     here are two of those; fuel and the rest of the list are optional and never hold the truck.
 *   OS1 review B1 (DP1: through the one departure, START THE ROUTE on a one-load day): everything
 *     ticked with no signal, then the ordinary departure tap with no signal, is recorded on
 *     reconnect at the device time as a clean departure, once, however many times it syncs.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/driver-leave-anyway-offline.browser.mjs */

import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 400) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const stamp = Date.now();
const date = new Date(stamp + 86400000 * (5600 + (Math.floor(stamp / 1000) % 17000)))
  .toISOString().slice(0, 10);
const chrome = await Chrome.launch('tests/browser/artifacts');
const artifacts = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const OUTSTANDING = ['MOISTURE_METER', 'STRAPS'];

/* THE NETWORK, CUT AT THE BROWSER (the driver-survives-saturday pattern): every request the app
   issues, the service worker's included, fails the way a dead spot makes it fail. */
async function network(online) {
  await chrome.send('Network.enable', {});
  await chrome.send('Network.emulateNetworkConditions', {
    offline: !online, latency: online ? 40 : 0,
    downloadThroughput: online ? 1500000 : 0, uploadThroughput: online ? 750000 : 0 });
  await chrome.eval(`(function(){ try { window.dispatchEvent(new Event(${
    JSON.stringify(online ? 'online' : 'offline')})); } catch(e){} return navigator.onLine; })()`);
}
const auditFor = async (routeId) => {
  const a = await api('/api/operator/export?entity=audit_log');
  return ((a.data && a.data.rows) || []).filter((r) => r.entity_id === routeId);
};

try {
  await chrome.setViewport(390, 844);
  const dv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ Leave Anyway ' + stamp, phone: '(555) 086-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, driverToken = dv.data.device_token;
  ok('a connected driver exists', !!driverToken);
  await api('/api/operator/trucks', { body: { driver_id: driverId,
    truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 6,
    evidence_note: 'Leave-anyway fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });
  const order = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'leaveany-' + stamp,
    customer_name: 'ZZ Leaveany Customer ' + stamp, phone: '(555) 087-' + String(stamp).slice(-4),
    address: '14 Invented Barn Ln, Cumming', service: 'STACKED', requested_date: date,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await api('/api/operator/assign', { body: { order_id: order.data.order_id, driver_id: driverId, date } });
  const offered = await api('/api/operator/plan?date=' + date);
  ok('the server offers a plan', !!offered.data.plan, offered.data.reason);
  const sent = await api('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'leaveany-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  ok('the day is sent', sent.status === 200, sent.data);
  const cur = await api('/api/driver/route/current?date=' + date, { token: driverToken });
  const routeId = cur.data && cur.data.route && cur.data.route.route_id;
  ok('the driver has the route', !!routeId, cur.data);

  /* ---- the real app, fresh install, paired ---- */
  await chrome.goto(API + '/');
  await chrome.eval(`(async function(){
    try { localStorage.clear(); } catch(e){}
    try { var regs = await navigator.serviceWorker.getRegistrations();
      for (var i = 0; i < regs.length; i++) await regs[i].unregister(); } catch(e){}
    return 1; })()`);
  await chrome.goto(API + '/');
  await wait(1800);
  await chrome.eval(`(function(){
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(driverToken)});
    var st = {}; try { st = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}'); } catch (e) { st = {}; }
    st.configured = true; st.driverName = 'ZZ Leave Anyway';
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
    return 1; })()`);
  await chrome.goto(API + '/');
  await wait(2500);
  await chrome.eval(`(function(){ if (!(window.HSF && HSF.shared && HSF.shared.sync)) return 1; return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return HSF.shared.flushBarnOutboxes && HSF.shared.flushBarnOutboxes(); }).then(function(){ return 1; }); })()`);
  await wait(3500);
  await chrome.eval(`(function(){ window.location.hash = '#/readiness'; window.HSFApp.render(); return 1; })()`);
  await wait(3000);

  /* ---- confirm everything a person can confirm EXCEPT fuel and straps ---- */
  for (let round = 0; round < 16; round++) {
    const left = await chrome.eval(`(function(){
      var skip = ${JSON.stringify(OUTSTANDING)};
      var b = Array.prototype.find.call(document.querySelectorAll('[data-act="rdy-confirm"]'),
        function (x) { return skip.indexOf(x.getAttribute('data-item')) === -1; });
      if (!b) return 0; b.click(); return 1; })()`);
    await wait(1300);
    if (String(left) === '0') break;
  }
  await wait(1500);
  const confirmedBefore = ((await api('/api/driver/readiness?date=' + date, { token: driverToken })).data.items || [])
    .filter((i) => i.state === 'CONFIRMED').map((i) => i.key).sort();
  ok('everything but the moisture meter and the strap is confirmed on the server',
     confirmedBefore.length >= 8 && !confirmedBefore.includes('MOISTURE_METER') && !confirmedBefore.includes('STRAPS'), confirmedBefore);

  const screen = JSON.parse(String(await chrome.eval(`(function(){
    var leave = document.querySelector('[data-act="rdy-leave"]');
    var any = document.querySelector('[data-act="rdy-leave-anyway"]');
    return JSON.stringify({ leaveExists: !!leave,
      anyway: !!any, missing: any ? any.getAttribute('data-missing') : '' }); })()`)));
  eq('DP1: the checklist has no LEAVE THE BARN of its own (GO is the departure)', screen.leaveExists, false);
  ok('LEAVE ANYWAY is offered with physical items outstanding (FR1 hid it)', screen.anyway, screen);
  ok('  and it knows what is missing', /moisture meter/i.test(screen.missing) && /strap/i.test(screen.missing), screen);
  artifacts.push(await chrome.screenshot('os1-leave-anyway-offered'));

  /* ---- NO SIGNAL AT THE BARN ---- */
  await network(false);
  await chrome.eval(`(function(){ document.querySelector('[data-act="rdy-leave-anyway"]').click(); return 1; })()`);
  await wait(800);
  const modal = String(await chrome.eval(`(function(){ var b = document.getElementById('modalBody');
    return b ? b.innerText : ''; })()`));
  ok('the confirm names what was not confirmed', /Not confirmed:/.test(modal) && /moisture meter/i.test(modal), modal);
  await chrome.eval(`(function(){ document.querySelector('[data-modal="confirm"]').click(); return 1; })()`);
  await wait(2500);

  const local = JSON.parse(String(await chrome.eval(`(function(){
    var q = []; try { q = JSON.parse(localStorage.getItem('hsfDepartureQueue_v1') || '[]'); } catch (e) {}
    return JSON.stringify({ q: q, text: document.getElementById('main').innerText }); })()`)));
  eq('offline, the departure is saved on the phone (one entry)', local.q.length, 1);
  const deviceTime = local.q[0] && local.q[0].clientDepartedAt;
  ok('  with the phone\'s own time of the tap', !!deviceTime && Number.isFinite(Date.parse(deviceTime)), local.q[0]);
  ok('  marked as a leave-anyway', local.q[0] && local.q[0].leavingAnyway === true, local.q[0]);
  ok('the screen says he left, and that the office sees it with a bar',
     /You left the barn at/.test(local.text) && /Saved on this phone/.test(local.text), local.text.slice(0, 300));
  const serverWhileOffline = await api('/api/driver/readiness?date=' + date, { token: driverToken });
  eq('nothing reached the server while offline', serverWhileOffline.data.departed, false);
  const stillConfirmed = (serverWhileOffline.data.items || []).filter((i) => i.state === 'CONFIRMED').map((i) => i.key).sort();
  eq('and no completed step reset', JSON.stringify(stillConfirmed), JSON.stringify(confirmedBefore));
  artifacts.push(await chrome.screenshot('os1-left-offline'));

  /* A minute on the road before the signal comes back, so receipt and tap differ. */
  await wait(3000);

  /* ---- SIGNAL AGAIN ---- */
  await network(true);
  await chrome.eval(`(function(){ return Promise.resolve(HSF.shared.flushDepartures ? HSF.shared.flushDepartures()
    : HSF.shared.sync({ manual: false })).then(function(){ return HSF.shared.flushBarnOutboxes && HSF.shared.flushBarnOutboxes(); })
    .then(function(){ return 1; }); })()`);
  await wait(4000);
  const after = await api('/api/driver/readiness?date=' + date, { token: driverToken });
  eq('on reconnect the departure is recorded', after.data.departed, true);
  eq('  at the DEVICE time of the tap, not the receipt', after.data.departed_at, deviceTime);
  const rows = await auditFor(routeId);
  const withOutstanding = rows.filter((r) => r.action === 'ROUTE_DEPARTED_WITH_OUTSTANDING');
  eq('exactly one departure audit row', withOutstanding.length, 1);
  let aft = {}; try { aft = JSON.parse(withOutstanding[0].after_json || '{}'); } catch { aft = {}; }
  eq('  naming the physical items left outstanding', JSON.stringify((aft.physical_outstanding || []).slice().sort()),
     JSON.stringify(OUTSTANDING));
  const queueAfter = JSON.parse(String(await chrome.eval(`localStorage.getItem('hsfDepartureQueue_v1') || '[]'`)));
  eq('the phone queue is empty once the server has it', queueAfter.length, 0);

  /* ---- AND A SECOND SYNC CHANGES NOTHING ---- */
  await chrome.eval(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return HSF.shared.flushBarnOutboxes && HSF.shared.flushBarnOutboxes(); }).then(function(){ return 1; }); })()`);
  await wait(3500);
  const again = await api('/api/driver/readiness?date=' + date, { token: driverToken });
  eq('a second sync does not move the time', again.data.departed_at, deviceTime);
  eq('  or add a second departure audit', (await auditFor(routeId)).filter((r) => r.action === 'ROUTE_DEPARTED_WITH_OUTSTANDING').length, 1);
  const finalConfirmed = (again.data.items || []).filter((i) => i.state === 'CONFIRMED').map((i) => i.key).sort();
  eq('and still no completed step reset', JSON.stringify(finalConfirmed), JSON.stringify(confirmedBefore));
  artifacts.push(await chrome.screenshot('os1-left-synced'));

  /* ==== OS1 REVIEW B1: THE ORDINARY CASE, NOT THE OVERRIDE ====
     Everything ticked with no signal, then an ordinary LEAVE THE BARN with no signal. On
     reconnect the phone must send the checklist BEFORE the departure, so the departure is
     recorded once, at the device time, as a clean departure (never WITH_OUTSTANDING), and the
     driver never has to find LEAVE ANYWAY. A second driver on a second day, same phone. */
  const date2 = new Date(Date.parse(date + 'T12:00:00Z') + 7 * 86400000).toISOString().slice(0, 10);
  const dv2 = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ Nosignal Barn ' + stamp, phone: '(555) 088-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driver2 = dv2.data.driver_id, token2 = dv2.data.device_token;
  await api('/api/operator/trucks', { body: { driver_id: driver2,
    truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 6,
    evidence_note: 'No-signal fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: date2, driver_id: driver2, response: 'YES' } });
  const order2 = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'nosignal-' + stamp,
    customer_name: 'ZZ Nosignal Customer ' + stamp, phone: '(555) 089-' + String(stamp).slice(-4),
    address: '16 Invented Barn Ln, Cumming', service: 'STACKED', requested_date: date2,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await api('/api/operator/assign', { body: { order_id: order2.data.order_id, driver_id: driver2, date: date2 } });
  const offered2 = await api('/api/operator/plan?date=' + date2);
  const sent2 = await api('/api/operator/plan', { method: 'POST', body: {
    date: date2, action: 'APPROVE_ALL', plan_id: offered2.data.plan_id,
    server_plan_token: offered2.data.server_plan_token,
    input_hash: offered2.data.input_hash, plan_fingerprint: offered2.data.plan_fingerprint,
    idempotency_key: 'nosignal-' + stamp,
    assignments: offered2.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  ok('B1: a second day is sent', sent2.status === 200, sent2.data);
  const cur2 = await api('/api/driver/route/current?date=' + date2, { token: token2 });
  const route2 = cur2.data && cur2.data.route && cur2.data.route.route_id;
  ok('B1: the second driver has the route', !!route2, cur2.data);

  await network(true);
  await chrome.eval(`(function(){
    try { localStorage.clear(); } catch(e){}
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(token2)});
    var st = { configured: true, driverName: 'ZZ Nosignal Barn' };
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
    return 1; })()`);
  await chrome.goto(API + '/');
  await wait(2500);
  await chrome.eval(`(function(){ if (!(window.HSF && HSF.shared && HSF.shared.sync)) return 1; return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return HSF.shared.flushBarnOutboxes && HSF.shared.flushBarnOutboxes(); }).then(function(){ return 1; }); })()`);
  await wait(3500);
  await chrome.eval(`(function(){ window.location.hash = '#/readiness'; window.HSFApp.render(); return 1; })()`);
  await wait(3000);

  /* ---- NO SIGNAL: tick every item, then the ordinary departure (DP1: START THE ROUTE) ---- */
  await network(false);
  for (let round = 0; round < 20; round++) {
    const left = await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="rdy-confirm"]');
      if (!b) return 0; b.click(); return 1; })()`);
    await wait(900);
    if (String(left) === '0') break;
  }
  const serverTicks = await api('/api/driver/readiness?date=' + date2, { token: token2 });
  eq('B1: offline, no tick reached the server', (serverTicks.data.items || []).filter((i) => i.state === 'CONFIRMED' && !i.system).length, 0);
  await chrome.eval(`(function(){
    var sh = HSFApp.getShift(); sh.truckConfirmed = true;
    (window.HSF.START_CHECKLIST || []).forEach(function (it) { if (!it.departure) sh.startChecklist[it.id] = true; });
    HSFApp.saveShift(); location.hash = '#/start'; HSFApp.render(); return 1; })()`);
  await wait(1200);
  const leave2 = JSON.parse(String(await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="start-route-now"]');
    return JSON.stringify({ exists: !!b, disabled: b ? b.disabled : null, label: b ? b.textContent : '' }); })()`)));
  eq('B1: with everything ticked on the phone, the departure (START THE ROUTE) is enabled', leave2.disabled, false);
  const tapAt = Date.now();
  await chrome.eval(`(function(){ var b = document.querySelector('[data-act="start-route-now"]'); if (b) b.click(); return 1; })()`);
  await wait(2500);
  const modal2 = String(await chrome.eval(`!document.getElementById('modalBackdrop').hidden ? document.getElementById('modalBody').innerText : ''`));
  eq('B1: nothing was missing, so nothing was asked', modal2, '');
  const q2 = JSON.parse(String(await chrome.eval(`localStorage.getItem('hsfDepartureQueue_v1') || '[]'`)));
  eq('B1: the ordinary tap is saved on the phone', q2.length, 1);
  const deviceTime2 = q2[0] && q2[0].clientDepartedAt;
  ok('B1:   as an ordinary departure (not a leave-anyway)', q2[0] && q2[0].leavingAnyway === false, q2[0]);
  ok('B1:   stamped with the phone time of the tap', !!deviceTime2 && Math.abs(Date.parse(deviceTime2) - tapAt) < 5000,
     { deviceTime2, tapAt: new Date(tapAt).toISOString() });
  await wait(3000);

  /* ---- SIGNAL: the ordinary sync, nothing tapped ---- */
  await network(true);
  await chrome.eval(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return HSF.shared.flushBarnOutboxes && HSF.shared.flushBarnOutboxes(); }).then(function(){ return 1; }); })()`);
  await wait(6000);
  const after2 = await api('/api/driver/readiness?date=' + date2, { token: token2 });
  eq('B1: on reconnect the departure is recorded', after2.data.departed, true);
  eq('B1:   at the device time of the tap', after2.data.departed_at, deviceTime2);
  const rows2 = await auditFor(route2);
  eq('B1:   as a clean departure, once', rows2.filter((r) => r.action === 'ROUTE_DEPARTED').length, 1);
  eq('B1:   and NOT as WITH_OUTSTANDING', rows2.filter((r) => r.action === 'ROUTE_DEPARTED_WITH_OUTSTANDING').length, 0);
  const qAfter2 = JSON.parse(String(await chrome.eval(`localStorage.getItem('hsfDepartureQueue_v1') || '[]'`)));
  eq('B1: the phone queue is empty', qAfter2.length, 0);
  /* Reconnect twice more, and tap the departure again: still one departure, same time (DP1). */
  await chrome.eval(`(function(){ window.dispatchEvent(new Event('online')); return Promise.resolve(HSF.shared.sync({ manual: true }))
    .then(function(){ return HSF.shared.flushBarnOutboxes && HSF.shared.flushBarnOutboxes(); }).then(function(){ return 1; }); })()`);
  await chrome.eval(`(function(){ location.hash = '#/start'; HSFApp.render(); var b = document.querySelector('[data-act="start-route-now"]'); if (b && !b.disabled) b.click(); return 1; })()`);
  await wait(3500);
  const after3 = await api('/api/driver/readiness?date=' + date2, { token: token2 });
  eq('B1: a replay and a second tap do not move the time', after3.data.departed_at, deviceTime2);
  const rows3 = await auditFor(route2);
  eq('B1:   or add a second departure', rows3.filter((r) => /^ROUTE_DEPARTED/.test(r.action) && r.action !== 'ROUTE_DEPARTED_LATE_SYNC').length, 1);
  artifacts.push(await chrome.screenshot('os1-b1-ordinary-offline-departure'));
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await network(true); } catch { /* the page may be gone */ }
  try { await chrome.close(); } catch { /* already gone */ }
}

console.log('\n---------------------------------------------');
if (artifacts.length) console.log('screenshots: ' + artifacts.join(', '));
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
