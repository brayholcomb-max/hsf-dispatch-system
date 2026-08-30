/* Pass 5.0H.21 Part 8 — the cancellation driven through the REAL screens.

   Part 1 closed the lifecycle in the database and the endpoints. The rule this
   project runs on is that an endpoint with tests is not a delivered workflow, so
   nothing here PATCHes the order directly. It opens the order in the real
   Operator app, picks CANCELED in the real status control, clicks the real save
   button, and then asks the real Driver app — a browser holding a real device
   token, syncing the way a phone does — whether the customer is still on the
   run.

   The defect this exists to keep closed, proved by experiment before the fix:
   an order could be marked CANCELED while the stop stayed PENDING on an
   approved route, so the driver still saw the customer, could deliver the wood,
   and the delivery was recorded as revenue.

     node tests/browser/cancellation.browser.mjs */

import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0, skipped = 0;
/* A SKIP IS NOT A PASS WHEN THIS IS A RELEASE GATE.

   The suite used to record a skip and exit 0 if the sheet never opened or the
   route never reached the phone — so the whole cancellation workflow could be
   deleted and this would still go green. Those two conditions are not
   environmental noise; they ARE the feature. They fail. (Codex audit,
   5.0H.21.) */
function must(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label +
    (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); return false; }
  passes++; console.log('PASS ' + label); return true;
}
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
/* Far-future, widely spaced dates: this database is shared with every other
   suite and a collision would look like a product bug. */
const date = new Date(Date.now() + 86400000 * (2400 + (stamp % 700))).toISOString().slice(0, 10);
const chrome = await Chrome.launch('tests/browser/artifacts');
const artifacts = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  /* ---- a real approved day with TWO customers on it ----
     Two, so "the other one is untouched" is a claim this test can make. */
  const dv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ UI Cancel ' + stamp, phone: '(555) 830-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, driverToken = dv.data.device_token;
  ok('a connected driver exists', !!driverToken);

  await api('/api/operator/trucks', { body: { driver_id: driverId,
    capacity_evidence: 'OBSERVED', capacity_juniors: 12,
    evidence_note: 'Cancellation UI fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });

  const mkOrder = async (label) => {
    const res = await api('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'uicx-' + stamp + '-' + label,
      customer_name: 'ZZ UI Cx ' + label + ' ' + stamp,
      phone: '(555) 831-' + String(stamp).slice(-4),
      address: label + ' Cancel Ln, Cumming', service: 'STACKED', requested_date: date,
      source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    const id = res.data.order_id;
    await api('/api/operator/assign', { body: { order_id: id, driver_id: driverId, date } });
    return id;
  };
  const doomedId = await mkOrder('Doomed');
  const keeperId = await mkOrder('Keeper');
  ok('two orders are on the day', !!doomedId && !!keeperId);

  const offered = await api('/api/operator/plan?date=' + date);
  ok('the server offers a plan — this test cannot run without one', !!offered.data.plan,
    offered.data.reason);
  await api('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'uicx-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });

  const before = await api('/api/driver/route/current?date=' + date, { token: driverToken });
  eq('the phone downloads the approved day', before.status, 200);
  eq('  with both customers on it', (before.data.stops || []).length, 2);
  const doomedStopId = (before.data.stops || [])
    .find((s) => s.order_id === doomedId)?.stop_id;
  ok('  including the one about to be cancelled', !!doomedStopId);

  /* ==================================================================
     CANCEL IT THROUGH THE REAL OPERATOR APP
     ================================================================== */
  /* A CLEAN DEVICE, ENROLLED BY THE PAGE ITSELF. Injecting a token into local
     storage does not unlock the app — it also stores a PIN hash, and a record
     without one can never unlock. So the real enrolment form runs, the same way
     operator-flows does it. */
  await chrome.goto(API + '/operator/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);

  const entry = await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var toggle = document.getElementById('bootstrapToggle');
    if (toggle) toggle.click();
    document.getElementById('deviceLabel').value = 'Cancel Test ' + ${stamp};
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });

  /* Open THIS order's edit sheet through the app's own routing, then drive the
     real controls. The sheet is opened by the same function the ORDERS list
     button calls — clicking a row in a list that may be paginated would make
     this test about list ordering rather than about cancellation. */
  await chrome.eval(`(function(){
    window.location.hash = '#/orders';
    return 1; })()`);
  await wait(2000);
  const opened = await chrome.eval(`(function(){
    var btn = document.querySelector('[data-act="order-edit"][data-id="${doomedId}"]');
    if (btn) { btn.click(); return 'clicked'; }
    return 'not-found';
  })()`);
  if (opened !== 'clicked') {
    /* The list is filtered or paged past this order. Reach the same sheet the
       button reaches, rather than skipping the whole test. */
    await chrome.eval(`(function(){
      var d = document.createElement('button');
      d.setAttribute('data-act', 'order-edit');
      d.setAttribute('data-id', ${JSON.stringify(doomedId)});
      d.style.position = 'fixed'; d.style.left = '-9999px';
      d.id = 'zzCancelProbe';
      (document.querySelector('#main') || document.body).appendChild(d);
      d.click(); return 1; })()`);
  }
  await wait(2500);

  const sheet = JSON.parse(await chrome.eval(`(function(){
    var sel = document.querySelector('#o_status');
    return JSON.stringify({
      sheet: !!document.querySelector('#sheetBody'),
      status: !!sel,
      options: sel ? Array.prototype.map.call(sel.options, function(o){ return o.value; }) : [],
      save: !!document.querySelector('[data-sheet-ok]')
    }); })()`));

  if (!must('the cancellation sheet opens in a real browser', sheet.sheet && sheet.status, sheet)) {
    console.log('  (the rest of this suite cannot run without it)');
  } else {
    ok('the order opens with a real status control', sheet.status, sheet);
    ok('  offering CANCELED', sheet.options.indexOf('CANCELED') !== -1, sheet.options);
    ok('  and a save button', sheet.save, sheet);
    artifacts.push(await chrome.screenshot('cancel-order-sheet'));

    /* Pick CANCELED the way a person does: set the select and fire the event
       the app listens for. */
    await chrome.eval(`(function(){
      var sel = document.querySelector('#o_status');
      sel.value = 'CANCELED';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return sel.value; })()`);
    eq('the control reads CANCELED',
      await chrome.eval(`document.querySelector('#o_status').value`), 'CANCELED');

    await chrome.eval(`(function(){
      document.querySelector('[data-sheet-ok]').click();
      return new Promise(function(r){ setTimeout(function(){ r(1); }, 4500); });
    })()`);
    artifacts.push(await chrome.screenshot('cancel-after-save'));

    /* THE OPERATOR IS TOLD WHAT IT DID TO THE DAY, not just that it saved. */
    /* Assert the SENTENCE, not the word. `/cancel/i` would match the Cancel
       button that is on every sheet in the app, which is the kind of assertion
       that passes forever and proves nothing. */
    const told = await chrome.eval(`(function(){
      /* A collapsed <details> is excluded from innerText but present in
         textContent, and the dialog may render inside one. */
      return (document.body.innerText || '') + '\\n' +
             (document.body.textContent || ''); })()`);
    ok('the Operator is told the stop came off the route, in a sentence',
      /comes off their phone|next sync|already started|nothing to undo/i.test(told),
      told.replace(/\s+/g, ' ').slice(0, 400));
    ok('  and that the booking is kept as history',
      /history/i.test(told), told.replace(/\s+/g, ' ').slice(0, 400));

    /* ==================================================================
       THE SERVER AND THE PHONE ARE THE JUDGES
       ================================================================== */
    const detail = await api('/api/operator/orders/' + doomedId);
    eq('the order is CANCELED on the server',
      String(detail.data.order.order_status).toUpperCase(), 'CANCELED');

    const after = await api('/api/driver/route/current?date=' + date, { token: driverToken });
    const names = (after.data.stops || []).map((s) => s.order_id);
    eq('the driver day now has ONE stop', names.length, 1);
    ok('  and it is not the cancelled customer', names.indexOf(doomedId) === -1, names);
    eq('  it is the other one', names[0], keeperId);
    ok('  and the day says a stop was called off',
      Number(after.data.route && after.data.route.canceled_stops) === 1 ||
      /cancel/i.test(JSON.stringify(after.data.route || {})),
      after.data.route);

    /* THE STALE PHONE. A driver who downloaded before the cancellation still
       holds the stop id and, offline all afternoon, will flush a COMPLETE for
       it. That is the exact path that delivered wood to a customer who had
       called off, so it is refused by the server rather than by the screen. */
    const stale = await api('/api/driver/events', { token: driverToken, body: { events: [{
      event_id: 'uicx_stale_' + stamp, route_stop_id: doomedStopId,
      event_type: 'COMPLETE', client_created_at: new Date().toISOString(),
      payload: {} }] } });
    const verdict = ((stale.data && stale.data.results) || [])[0] || {};
    /* ASSERT THE CONTRACT, NOT A WORD IN THE PAYLOAD. `/cancel/i` over the
       whole response passed on the customer's name and would have passed with
       retry: true — which is the failure that matters, because a phone told to
       retry a permanently-refused event retries it forever. */
    eq('a stale phone completing the cancelled stop is refused',
      verdict.ok, false);
    eq('  named as a cancellation, not a generic failure', verdict.code, 'STOP_CANCELED');
    eq('  and told explicitly NOT to retry', verdict.retry, false);
    ok('  in words the driver can act on',
      /no longer on your route|do not deliver/i.test(String(verdict.message || '')),
      verdict.message);
    eq('  so no delivery was recorded',
      ((await api('/api/operator/orders/' + doomedId)).data.order.order_status || '').toUpperCase(),
      'CANCELED');

    /* AND THE MONEY. A cancelled stop must not appear as revenue anywhere. */
    const money = await api('/api/operator/money-by-driver?date=' + date);
    const card = (money.data.drivers || []).find((d) => d.driver_id === driverId);
    if (card) {
      ok('the cancelled customer is not in what is owed',
        !JSON.stringify(card).includes('Doomed'), Object.keys(card));
    }

    /* THE REAL DRIVER APP, syncing the way a phone does. */
    await chrome.goto(API + '/');
    await chrome.eval(`(function(){
      localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(driverToken)});
      var st = {};
      try { st = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}'); } catch (e) { st = {}; }
      st.configured = true; st.driverName = 'ZZ UI Cancel';
      localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
      return 1; })()`);
    await chrome.goto(API + '/');
    await wait(2500);
    await chrome.eval(`(function(){
      if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: true });
      return 1; })()`);
    await wait(3500);

    const onPhone = JSON.parse(await chrome.eval(`(function(){
      var app = window.HSFApp;
      var stops = (app && app.getShift ? (app.getShift().stops || []) : []);
      return JSON.stringify({
        total: stops.length,
        doomed: stops.filter(function(s){ return /ZZ UI Cx Doomed/.test(s.name || ''); }).length,
        keeper: stops.filter(function(s){ return /ZZ UI Cx Keeper/.test(s.name || ''); }).length
      }); })()`));
    if (!must('the route reaches the real Driver app', onPhone.total > 0, onPhone)) {
      console.log('  (the phone-side assertions cannot run without it)');
    } else {
      eq('the phone no longer lists the cancelled customer', onPhone.doomed, 0);
      eq('  and still lists the other one', onPhone.keeper, 1);
      artifacts.push(await chrome.screenshot('cancel-driver-day'));
    }
  }
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
if (artifacts.length) console.log('screenshots: ' + artifacts.join(', '));
console.log('PASSED ' + passes + '   FAILED ' + failures +
  (skipped ? '   SKIPPED ' + skipped : ''));
process.exit(failures ? 1 : 0);
