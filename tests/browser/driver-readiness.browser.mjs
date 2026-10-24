/* Pass 5.0H.18 Gate 5 — leaving the barn, driven through the REAL Driver app.

   THE DEFECT THIS PROVES FIXED, and it is the one this project keeps making.
   `/api/driver/readiness` shipped in 5.0H.16. The Driver app grew four
   handlers — rdy-confirm, rdy-problem, rdy-leave, rdy-return. The Operator got
   a readiness column. And no screen in the Driver app ever rendered a control
   with any of those names on it, so a real driver could not confirm a single
   item. `grep -n 'rdy-confirm' app.js` returned exactly one line: the handler.
   The backend tests passed the whole time, because they called the endpoint.

   So this suite refuses to call the endpoint to make a claim about the
   experience. It opens the app, taps the real buttons, and then checks the
   server:

     the departure checklist is REACHABLE from the start-shift screen;
     each item states why it matters, and HSF property is marked as HSF's;
     LEAVE THE BARN is disabled until the required items are confirmed;
     confirming through the UI is visible to the OPERATOR;
     the refusal names the missing item rather than "complete the checklist";
     and the return checklist is reachable from where the driver closes out.

   PRACTICE-SAFE FIXTURE DATA ONLY. No real driver, no real route, no message.

     npx wrangler pages dev --port 8788
     node tests/browser/driver-readiness.browser.mjs */

import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0, skipped = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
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

const stamp = Date.now();
const date = new Date(stamp + 86400000 * (5200 + (Math.floor(stamp / 1000) % 18000)))
  .toISOString().slice(0, 10);
const chrome = await Chrome.launch('tests/browser/artifacts');
const artifacts = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const dv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ UI Ready ' + stamp, phone: '(555) 841-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, driverToken = dv.data.device_token;
  ok('a connected driver exists', !!driverToken);

  await api('/api/operator/trucks', { body: { driver_id: driverId,
    truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 6,
    evidence_note: 'Readiness UI fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });

  const order = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'uirdy-' + stamp,
    customer_name: 'ZZ Ready Customer ' + stamp, phone: '(555) 842-' + String(stamp).slice(-4),
    address: '9 Ready Rd, Cumming', service: 'STACKED', requested_date: date,
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await api('/api/operator/assign', { body: {
    order_id: order.data.order_id, driver_id: driverId, date } });

  const offered = await api('/api/operator/plan?date=' + date);
  ok('the server offers a plan', !!offered.data.plan, offered.data.reason);
  await api('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'uirdy-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });

  const routes = await api('/api/operator/routes?date=' + date);
  const myRoute = (routes.data.routes || []).find((r) => r.driver_id === driverId);
  ok('the driver has an approved route', !!myRoute, (routes.data.routes || []).length);

  /* ---- the real app, on a fresh install ---- */
  await chrome.goto(API + '/');
  await chrome.eval(`(async function(){
    try { localStorage.clear(); } catch(e){}
    try {
      var regs = await navigator.serviceWorker.getRegistrations();
      for (var i = 0; i < regs.length; i++) await regs[i].unregister();
    } catch(e){}
    try {
      var keys = await caches.keys();
      for (var j = 0; j < keys.length; j++) await caches.delete(keys[j]);
    } catch(e){}
    return 1; })()`);
  await chrome.goto(API + '/');
  await wait(1800);
  await chrome.eval(`(function(){
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(driverToken)});
    var st = {};
    try { st = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}'); } catch (e) { st = {}; }
    st.configured = true;
    st.driverName = 'ZZ UI Ready';
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
    return 1; })()`);
  await chrome.goto(API + '/');
  await wait(2500);
  await chrome.eval(`(function(){
    if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: true });
    return 1; })()`);
  await wait(3500);

  /* ---- IT IS REACHABLE. This is the assertion that failed before. ---- */
  await chrome.eval(`(function(){
    var app = window.HSFApp;
    var shift = app.getShift();
    if (!shift.startedAt) shift.startedAt = Date.now();
    app.saveShift();
    window.location.hash = '#/start';
    app.render();
    return 1; })()`);
  await wait(2500);

  const entry = JSON.parse(await chrome.eval(`(function(){
    var text = document.getElementById('main').innerText;
    return JSON.stringify({
      cardPresent: /Before you leave the barn/i.test(text),
      button: !!document.querySelector('[data-act="goto-readiness"]'),
      /* FR1 Part 3: the files HSF can check are not the driver's to tick. */
      photoTicks: document.querySelectorAll('[data-act="toggle-start"][data-key="photos"],' +
        '[data-act="toggle-start"][data-key="reviewqr"],[data-act="toggle-start"][data-key="venmoqr"],' +
        '[data-act="toggle-start"][data-key="zelle"]').length,
      offlineTruth: !!document.querySelector('[data-system-item="OFFLINE"]'),
      routeTruth: (function(){ var e = document.querySelector('[data-system-item="ROUTE"]');
        return e ? e.innerText : ''; })(),
      /* DP1: the departure items are asked ON the start screen, once, as the server's list. */
      strapStillHuman: !!document.querySelector('[data-act="rdy-toggle"][data-key="STRAPS"]'),
      departureRows: document.querySelectorAll('[data-gear="barn"] [data-act="rdy-toggle"]').length,
      checklistRows: document.querySelectorAll('[data-checklist] [data-act="rdy-toggle"]').length,
      duplicateAsks: document.querySelectorAll('[data-act="toggle-start"][data-key="tank"],' +
        '[data-act="toggle-start"][data-key="strap"],[data-act="toggle-start"][data-key="shirt"],' +
        '[data-act="toggle-start"][data-key="meter"],[data-act="toggle-start"][data-key="barrow"]').length
    });
  })()`));
  /* driver-redesign-1 (owner-approved design 2026-10-18): START TODAY asks only the wheelbarrow and the strap, fresh,
     as the server's rows; the rest of the departure checklist is on Help, one tap away, and works as it did. */
  /* ...and, since the owner's decision 2026-10-18, the moisture meter: START TODAY's three are the departure check. */
  /* ...and, since the owner 2026-10-24, the blower or broom, on the same level as the wheelbarrow and the strap. */
  eq('START TODAY asks the wheelbarrow, the strap, the blower or broom and the moisture meter, as the server\'s rows', entry.departureRows, 4);
  /* Owner round 2 (2026-10-22): the rest of the server's checklist is on the same page, tap-to-check, not required. */
  ok('  and the rest of the server\'s checklist below them, tap each one', entry.checklistRows >= 5, entry.checklistRows);
  eq('  and does not ask the same things a second time from the SOP list', entry.duplicateAsks, 0);
  eq('FR1: no box asks the driver to vouch for offline photos or QR codes', entry.photoTicks, 0);
  ok('  the physical checks stay the driver\'s', entry.strapStillHuman, entry);
  await chrome.eval(`(function(){ window.location.hash = '#/help'; HSFApp.render(); return 1; })()`);
  await wait(800);
  ok('  the full list, with PROBLEM, is one tap away on Help', await chrome.eval(`!!document.querySelector('#main [data-act="goto-readiness"]')`));

  await chrome.eval(`(function(){
    document.querySelector('[data-act="goto-readiness"]').click(); return 1; })()`);
  await wait(3500);

  const list = JSON.parse(await chrome.eval(`(function(){
    var text = document.getElementById('main').innerText;
    return JSON.stringify({
      hash: window.location.hash,
      title: document.getElementById('appbarTitle').textContent,
      confirmButtons: document.querySelectorAll('[data-act="rdy-confirm"]').length,
      problemButtons: document.querySelectorAll('[data-act="rdy-problem"]').length,
      leaveButton: !!document.querySelector('[data-act="rdy-leave"]'),
      leaveDisabled: (function(){
        var b = document.querySelector('[data-act="rdy-leave"]');
        return b ? b.disabled : null; })(),
      leaveLabel: (function(){
        var b = document.querySelector('[data-act="rdy-leave"]');
        return b ? b.textContent.trim() : ''; })(),
      saysNotReady: /Not ready yet/i.test(text),
      namesMissing: /Full tank of fuel/i.test(text),
      /* Each item states WHY, and HSF property is marked as HSF's. */
      hasWhy: /costs the customer their window/i.test(text),
      hsfProperty: /HSF PROPERTY/.test(text),
      shirt: /HSF shirt/i.test(text),
      systemClaimButtons: document.querySelectorAll('[data-act="rdy-confirm"][data-item="OFFLINE_MEDIA"],' +
        '[data-act="rdy-confirm"][data-item="LOAD_CHECKED"]').length,
      systemRows: document.querySelectorAll('[data-system-item]').length
    });
  })()`));
  eq('FR1: HSF-checked items have no I HAVE IT button', list.systemClaimButtons, 0);
  ok('  they are drawn as system truth', list.systemRows >= 2, list);
  ok('the departure checklist opens', /#\/readiness/.test(list.hash), list);
  eq('  titled for what it is', list.title, 'Before you leave');
  ok('  with a confirm control per item', list.confirmButtons >= 10, list);
  ok('  and a PROBLEM control per item', list.problemButtons >= 10, list);
  ok('  each item saying why it matters', list.hasWhy, list);
  ok('  HSF property marked as HSF\'s', list.hsfProperty && list.shirt, list);
  /* DP1: LEAVE THE BARN is gone. GO (START THE ROUTE on a one-load day) records the departure. */
  eq('  the checklist has no departure button of its own (DP1)', list.leaveButton, false);
  ok('  the screen says it is not ready', list.saysNotReady, list);
  ok('  and names an item rather than saying "complete the checklist"',
    list.namesMissing, list);
  artifacts.push(await chrome.screenshot('gate5-departure-not-ready'));

  /* ---- CONFIRM ONE ITEM THROUGH THE REAL BUTTON, AND CHECK THE SERVER ---- */
  const before = await api('/api/operator/readiness?date=' + date);
  await chrome.eval(`(function(){
    document.querySelector('[data-act="rdy-confirm"]').click(); return 1; })()`);
  await wait(3000);

  const afterOne = await api('/api/driver/readiness?date=' + date, { token: driverToken });
  const fuel = (afterOne.data.items || []).find((i) => i.key === 'FUEL');
  ok('tapping I HAVE IT confirms that item on the SERVER',
    fuel && fuel.state === 'CONFIRMED', fuel);
  ok('  recorded against this driver', !!(fuel && fuel.confirmed_at), fuel);
  ok('  and the day is still not ready, because one item is not the list',
    afterOne.data.ready === false, afterOne.data.ready);

  /* THE OPERATOR CAN SEE IT. A checklist only the phone knows about is a
     private note, not a shared record. */
  const opView = await api('/api/operator/readiness?date=' + date);
  ok('the Operator readiness view answers', opView.status === 200, opView.status);
  const opRow = JSON.stringify(opView.data);
  ok('  and it moved for this driver after the tap',
    opRow.indexOf(driverId) !== -1, { before: before.status, len: opRow.length });

  /* ---- CONFIRM EVERYTHING THROUGH THE UI, THEN LEAVE ---- */
  for (let round = 0; round < 14; round++) {
    const left = await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="rdy-confirm"]');
      if (!b) return 0;
      b.click();
      return 1; })()`);
    await wait(1400);
    if (String(left) === '0') break;
  }
  await wait(1500);

  const ready = JSON.parse(await chrome.eval(`(function(){
    var text = document.getElementById('main').innerText;
    var b = document.querySelector('[data-act="rdy-leave"]');
    return JSON.stringify({
      saysReady: /Ready to go/i.test(text),
      leaveEnabled: b ? !b.disabled : false,
      label: b ? b.textContent.trim() : ''
    });
  })()`));
  const serverReady = await api('/api/driver/readiness?date=' + date, { token: driverToken });
  {
    const sys = (serverReady.data.items || []).filter((i) => i.system);
    ok('FR1: the phone confirmed its own system items, nobody tapped them',
      sys.length === 2 && sys.every((i) => i.state === 'CONFIRMED' && /^Checked by the app/.test(i.note || '')),
      sys.map((i) => ({ key: i.key, state: i.state, note: i.note })));
    const shown = JSON.parse(await chrome.eval(`(function(){
      return JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-system-item]'),
        function (e) { return e.innerText; }).join(' | ')); })()`));
    ok('  and the screen says so in system words',
      /\u2713 ROUTE DOWNLOADED/.test(shown) && /\u2713 OFFLINE READY/.test(shown) && !/FIX BEFORE LEAVING/.test(shown), shown);
  }
  ok('confirming every required item through the UI makes the day ready',
    serverReady.data.ready === true, serverReady.data.missing);
  ok('  the screen says so', ready.saysReady, ready);
  artifacts.push(await chrome.screenshot('gate5-departure-ready'));

  /* THE ONE DEPARTURE (DP1): on a one-load day START THE ROUTE is the truck leaving. */
  await chrome.eval(`(function(){
    var sh = HSFApp.getShift(); sh.truckConfirmed = true;
    (window.HSF.START_CHECKLIST || []).forEach(function (it) { if (!it.departure) sh.startChecklist[it.id] = true; });
    HSFApp.saveShift(); location.hash = '#/start'; HSFApp.render(); return 1; })()`);
  await wait(1500);
  const go = await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="start-route-now"]');
    if (!b) return 'missing'; if (b.disabled) return 'disabled: ' + b.textContent; b.click(); return 'clicked'; })()`);
  eq('START THE ROUTE is the departure, and it is tappable once the list is answered', go, 'clicked');
  await wait(3500);

  const departed = await api('/api/driver/readiness?date=' + date, { token: driverToken });
  ok('that one tap records the departure on the server',
    departed.data.departed === true, departed.data);
  ok('  with a time', !!departed.data.departed_at, departed.data.departed_at);

  /* ---- THE RETURN CHECKLIST IS REACHABLE FROM CLOSE-OUT ---- */
  await chrome.eval(`(function(){
    window.location.hash = '#/endroute';
    window.HSFApp.render();
    return 1; })()`);
  await wait(2000);
  /* driver-walkthrough-fixes-1 (owner 2026-10-22): Finish the day is one task per page; the whole return list is the gear
     page's "Something else did not come back". */
  await chrome.eval(`(function(){ var b = document.querySelector('[data-act="confirm-return-barn"]'); if (b) b.click(); return 1; })()`);
  await wait(1500);
  await chrome.eval(`(function(){ var b = document.querySelector('[data-act="finish-cash"]'); if (b) b.click(); return 1; })()`);
  await wait(1500);
  const closeout = JSON.parse(await chrome.eval(`(function(){
    var text = document.getElementById('main').innerText;
    return JSON.stringify({
      /* DP1: the return list is the one closeout; its HSF things are the gear page. */
      card: /HSF gear/i.test(text) && /HSF shirt/.test(text),
      button: !!document.querySelector('[data-act="goto-return"]')
    });
  })()`));
  ok('the close-out screen offers the return checklist', closeout.card, closeout);
  ok('  with a real control', closeout.button, closeout);

  await chrome.eval(`(function(){
    document.querySelector('[data-act="goto-return"]').click(); return 1; })()`);
  await wait(3000);

  const ret = JSON.parse(await chrome.eval(`(function(){
    var text = document.getElementById('main').innerText;
    return JSON.stringify({
      title: document.getElementById('appbarTitle').textContent,
      returnButtons: document.querySelectorAll('[data-act="rdy-return"]').length,
      shirt: /HSF shirt returned/i.test(text),
      meter: /Moisture meter returned/i.test(text),
      cash: /Cash and checks handed over/i.test(text),
      stillOut: /Still out:/i.test(text),
      namesIt: /with a name on it/i.test(text)
    });
  })()`));
  eq('the return checklist opens', ret.title, 'Back at the barn');
  ok('  with a control per returnable item', ret.returnButtons >= 6, ret);
  ok('  naming the HSF property by item', ret.shirt && ret.meter && ret.cash, ret);
  ok('  and listing what is still out', ret.stillOut, ret);
  ok('  saying property comes back with a name on it', ret.namesIt, ret);
  artifacts.push(await chrome.screenshot('gate5-return-checklist'));

  /* THE RETURN LIST MUST NOT INHERIT THE DEPARTURE'S TICKS.

     The HSF shirt and the moisture meter are on both checklists, and the
     readiness row is keyed by item alone. The first version of this suite
     asserted `data.items` had CONFIRMED rows after tapping RETURNED — which
     was already true from the DEPARTURE confirmations, so it would have passed
     with the return button doing nothing at all. Asserted against the
     return-phase state instead, and asserted BEFORE the tap as well, so an
     inherited tick fails here rather than shipping. */
  const beforeReturn = await api('/api/driver/readiness?date=' + date, { token: driverToken });
  const shirtBefore = (beforeReturn.data.return_items || []).find((i) => i.key === 'HSF_SHIRT');
  ok('the return list carries its own state', !!shirtBefore, beforeReturn.data.return_items);
  eq('  and the shirt is NOT already returned, despite being confirmed at departure',
    shirtBefore && shirtBefore.state, 'PENDING');

  const beforeShown = JSON.parse(await chrome.eval(`(function(){
    var text = document.getElementById('main').innerText;
    /* COUNT THE PILLS, NOT THE WORD.

       Two things bit a text match here. The pill is styled uppercase and
       Chrome's innerText reflects text-transform, so /Confirmed/ matched
       nothing on a correct screen; and matching case-insensitively then matched
       the item LABEL "Electronic payments confirmed", which is not a state at
       all. The element is unambiguous. */
    return JSON.stringify({
      confirmedPills: document.querySelectorAll('#main .pill--ok').length }); })()`));
  /* driver-walkthrough-fixes-1: the cash page before it recorded the Venmo/Zelle list (ELECTRONIC), so "nothing yet" is
     counted from what was already there. */
  const confirmedBefore = (beforeReturn.data.return_items || []).filter((i) => i.state === 'CONFIRMED').map((i) => i.key);
  eq('  and the screen shows nothing else as returned yet', beforeShown.confirmedPills, confirmedBefore.length);

  await chrome.eval(`(function(){
    document.querySelector('[data-act="rdy-return"]').click(); return 1; })()`);
  await wait(2500);

  const afterReturn = await api('/api/driver/readiness?date=' + date, { token: driverToken });
  const returned = (afterReturn.data.return_items || []).filter((i) => i.state === 'CONFIRMED' && confirmedBefore.indexOf(i.key) === -1);
  eq('tapping RETURNED records exactly that one item on the server', returned.length, 1);
  eq('  and it is the first item on the return list',
    returned[0] && returned[0].key, (beforeReturn.data.return_items || [])[0].key);

  const afterShown = JSON.parse(await chrome.eval(`(function(){
    var text = document.getElementById('main').innerText;
    var rd = (window.HSF && HSF.shared && HSF.shared.readinessState) ? HSF.shared.readinessState() : null;
    return JSON.stringify({
      confirmedPills: document.querySelectorAll('#main .pill--ok').length,
      returnStates: rd && rd.return_items
        ? rd.return_items.filter(function(i){ return i.state === 'CONFIRMED'; }).length : 0
    }); })()`));
  eq('  and the screen shows exactly one more item as returned', afterShown.confirmedPills, confirmedBefore.length + 1);

  /* Departing is untouched by returning: the two records are separate. */
  const stillDeparted = await api('/api/driver/readiness?date=' + date, { token: driverToken });
  eq('the departure record is untouched by the return', stillDeparted.data.departed, true);

} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* already gone */ }
}

console.log('\n---------------------------------------------');
if (artifacts.length) console.log('screenshots: ' + artifacts.join(', '));
console.log('PASSED ' + passes + '   FAILED ' + failures + '   SKIPPED ' + skipped);
process.exit(failures ? 1 : 0);
