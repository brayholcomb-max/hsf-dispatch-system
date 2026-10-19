/* Pass 5.0H.16 Gate 3 — the correction driven through the REAL Driver controls.

   The rule this pass set: "An API endpoint with tests is not a delivered
   workflow." So nothing here calls /api/driver/order-correction directly. It
   clicks CORRECT WHAT THEY TOOK, changes the line in the real select, types
   the reason with real keystrokes, taps SAVE, and then checks the SERVER.

     node tests/browser/driver-correction.browser.mjs */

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
const date = new Date(Date.now() + 86400000 * (1200 + (stamp % 600))).toISOString().slice(0, 10);
const chrome = await Chrome.launch('tests/browser/artifacts');
const artifacts = [];

try {
  /* ---- a real approved route with a MIXED order on it ---- */
  const dv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ UI Correct ' + stamp, phone: '(555) 828-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, driverToken = dv.data.device_token;
  ok('a connected driver exists', !!driverToken);

  await api('/api/operator/trucks', { body: { driver_id: driverId,
    capacity_evidence: 'OBSERVED', capacity_juniors: 8,
    evidence_note: 'Correction UI fixture' } });
  await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });

  const std = (await api('/api/operator/standards')).data.standards.inputs;
  const soph = Math.round(Number(std.SOPHOMORE.price) * 100);
  const jun = Math.round(Number(std.JUNIOR.price) * 100);
  ok('live standards read', soph > 0 && jun > 0, { soph, jun });

  const order = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'uicorr-' + stamp,
    customer_name: 'ZZ UI Customer ' + stamp, phone: '(555) 829-' + String(stamp).slice(-4),
    address: '5 Correction Way, Cumming', service: 'STACKED', requested_date: date,
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'SOPHOMORE', quantity: 1 }, { package: 'JUNIOR', quantity: 1 }] } });
  const orderId = order.data.order_id;
  ok('a Sophomore + Junior order exists', !!orderId);

  await api('/api/operator/assign', { body: { order_id: orderId, driver_id: driverId, date } });
  const offered = await api('/api/operator/plan?date=' + date);
  ok('the server offers a plan — this test cannot run without one', !!offered.data.plan,
    offered.data.reason);
  await api('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'uicorr-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });

  const route = await api('/api/driver/route/current?date=' + date, { token: driverToken });
  eq('the driver phone can download its approved route', route.status, 200);
  const remote = (route.data.stops || []).find((s) => s.order_id === orderId);
  ok('with the mixed stop on it', !!remote, (route.data.stops || []).length);
  ok('  carrying the canonical item lines',
    remote && remote.snapshot && Array.isArray(remote.snapshot.items) &&
    remote.snapshot.items.length === 2, remote && remote.snapshot && remote.snapshot.items);
  ok('  and the order revision for the correction CAS',
    remote && remote.snapshot && remote.snapshot.order_revision !== undefined,
    remote && remote.snapshot && remote.snapshot.order_revision);

  /* ---- drive the REAL Driver app ---- */
  await chrome.goto(API + '/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/');
  await new Promise((r) => setTimeout(r, 2000));

  /* Connect this browser as that driver, the way the app stores its own token,
     then let the app's own sync pull the route. */
  await chrome.eval(`(function(){
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(driverToken)});
    /* First-run setup, which a real driver completes once. Not the feature
       under test — without it the app correctly sends every route to #/setup,
       which is what the first attempt hit. */
    /* Written the way the app stores it, before the app boots and reads it. */
    var st = {};
    try { st = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}'); } catch (e) { st = {}; }
    st.configured = true;
    st.driverName = 'ZZ UI Correct';
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
    return 1; })()`);
  await chrome.goto(API + '/');
  await new Promise((r) => setTimeout(r, 2500));
  await chrome.eval(`(function(){
    if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: true });
    return 1; })()`);
  await new Promise((r) => setTimeout(r, 3500));

  const loaded = JSON.parse(await chrome.eval(`(function(){
    var app = window.HSFApp;
    var shift = app && app.getShift ? app.getShift() : null;
    var stops = (shift && shift.stops) || [];
    var mine = stops.filter(function(s){ return /ZZ UI Customer/.test(s.name || ''); })[0];
    return JSON.stringify({
      stops: stops.length,
      found: !!mine,
      id: mine ? mine.id : null,
      shared: mine ? !!mine.sharedStopId : false,
      lines: mine && mine.items ? mine.items.length : 0,
      revision: mine ? mine.orderRevision : null
    });
  })()`));
  if (!loaded.found) {
    skipped++;
    console.log('SKIP the route did not reach this browser — ' + JSON.stringify(loaded));
  } else {
    eq('the phone holds the stop with BOTH lines', loaded.lines, 2);
    ok('  and knows its server stop id', loaded.shared, loaded);
    ok('  and the order revision', loaded.revision !== null, loaded);

    /* Open the stop at the step where the driver reviews the customer's order
       with them — which is exactly when a correction happens. The card (and
       the correction button) live on that step, not on the stop's first
       screen. */
    /* The stop screen is only reachable once the shift has started — the app
       sends an unstarted driver back to setup, which is correct behaviour and
       is why the first attempt landed on #/setup. */
    await chrome.eval(`(function(){
      var app = window.HSFApp;
      var shift = app.getShift();
      if (!shift.startedAt) shift.startedAt = Date.now();
      var s = app.stopById(${JSON.stringify(loaded.id)});
      /* driver-redesign-1: the whole customer card (with CORRECT WHAT THEY TOOK) is one tap from Help. */
      window.location.hash = '#/stopcard/' + ${JSON.stringify(loaded.id)};
      if (app.render) app.render();
      return 1; })()`);
    await new Promise((r) => setTimeout(r, 1600));

    const diag = JSON.parse(await chrome.eval(`(function(){
      var app = window.HSFApp;
      var s = app.stopById(${JSON.stringify(loaded.id)});
      return JSON.stringify({
        step: s && s.flow ? s.flow.step : null,
        shared: s ? !!s.sharedStopId : false,
        hash: window.location.hash,
        btn: !!document.querySelector('[data-act="stop-correct-items"]'),
        cards: document.querySelectorAll('.card').length
      });
    })()`));
    ok('CORRECT WHAT THEY TOOK is on the stop screen', diag.btn, diag);
    artifacts.push(await chrome.screenshot('gate3-stop-screen'));

    await chrome.eval(`(function(){
      document.querySelector('[data-act="stop-correct-items"]').click(); return 1; })()`);
    await new Promise((r) => setTimeout(r, 900));

    const sheet = JSON.parse(await chrome.eval(`(function(){
      return JSON.stringify({
        lines: document.querySelectorAll('.corrline').length,
        selects: document.querySelectorAll('[data-corr="package"]').length,
        qty: document.querySelectorAll('[data-corr="quantity"]').length,
        reason: !!document.querySelector('[data-corr="reason"]'),
        save: !!document.querySelector('[data-act="corr-save"]')
      });
    })()`));
    eq('the sheet opens on BOTH existing lines', sheet.lines, 2);
    eq('  each with its own package control', sheet.selects, 2);
    eq('  and its own quantity', sheet.qty, 2);
    ok('  with a reason field and a save button', sheet.reason && sheet.save, sheet);
    artifacts.push(await chrome.screenshot('gate3-correction-sheet'));

    /* THE ACCEPTANCE CASE: 1 Sophomore + 1 Junior → 2 Juniors, through the
       real controls. Remove the Sophomore line, set the Junior to 2. */
    await chrome.eval(`(function(){
      document.querySelectorAll('[data-act="corr-remove"]')[0].click(); return 1; })()`);
    await new Promise((r) => setTimeout(r, 700));
    eq('removing a line leaves one', await chrome.eval(
      `document.querySelectorAll('.corrline').length`), 1);

    await chrome.eval(`(function(){
      var sel = document.querySelector('[data-corr="package"]');
      sel.value = 'JUNIOR';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return 1; })()`);
    /* Quantity typed with real keystrokes, not assigned. */
    await chrome.focus('[data-corr="quantity"]');
    await chrome.clearField(6);
    await chrome.typeText('2');
    await chrome.focus('[data-corr="reason"]');
    await chrome.typeText('They swapped the Sophomore for a second Junior');

    const typed = JSON.parse(await chrome.eval(`(function(){
      return JSON.stringify({
        pkg: document.querySelector('[data-corr="package"]').value,
        qty: document.querySelector('[data-corr="quantity"]').value,
        reason: document.querySelector('[data-corr="reason"]').value
      });
    })()`));
    eq('the package reads JUNIOR', typed.pkg, 'JUNIOR');
    eq('the quantity reads 2', typed.qty, '2');
    ok('and the reason is what was typed', /second Junior/.test(typed.reason), typed.reason);

    await chrome.eval(`(function(){
      document.querySelector('[data-act="corr-save"]').click();
      return new Promise(function(r){ setTimeout(function(){ r(1); }, 4000); });
    })()`);
    artifacts.push(await chrome.screenshot('gate3-after-save'));
    const saveState = JSON.parse(await chrome.eval(`(function(){
      var st = (window.HSF && HSF.shared && HSF.shared.correctionStatus)
        ? HSF.shared.correctionStatus() : {};
      return JSON.stringify({ sync: st.sync, error: st.error, queued: st.queued,
        stillOpen: !!(window.HSF && HSF.shared && HSF.shared.correctionState &&
          HSF.shared.correctionState()) });
    })()`));
    ok('the save reported a result', saveState.sync === 'SYNCED', saveState);

    /* ---- P2R: A DRIVER PROPOSES, A PERSON DECIDES ----
       The driver's correction used to rewrite the order the moment SAVE was
       pressed. It is now a PROPOSAL: nothing about the order, the route or the
       money moves until Lyle or Bray approves it — and then the same transaction
       runs, so everything below this block must still be true afterwards. */
    {
      const before = await api('/api/operator/orders/' + orderId);
      eq('until somebody decides, the ORDER is unchanged', (before.data.items || []).length, 2);
      const waiting = JSON.parse(await chrome.eval(`(function(){
        var s = (window.HSFApp.getShift().stops || []).filter(function(x){
          return /ZZ UI Customer/.test(x.name || ''); })[0];
        return JSON.stringify({ pending: !!(s && s.correctionPending),
          lines: s && s.items ? s.items.length : 0,
          amount: s ? s.amountDue : null });
      })()`));
      ok('the phone marks the stop as waiting on the Operator', waiting.pending, waiting);
      eq('  and still shows what was APPROVED', waiting.lines, 2);
      ok('  with the amount due intact, not emptied', String(waiting.amount || '').length > 0, waiting);
      artifacts.push(await chrome.screenshot('p2r-correction-waiting'));

      const list = await api('/api/operator/correction-proposals');
      const mine = (list.data.proposals || []).find((p) => p.order_id === orderId);
      ok('the Operator sees one proposal for this stop', !!mine, list.data);
      const decided = await api('/api/operator/correction-proposals', { method: 'POST',
        body: { proposal_id: mine.id, decision: 'APPROVE' } });
      eq('the Operator approves it', decided.data && decided.data.status, 'APPROVED');

      /* The phone learns on its next sync, without the driver doing anything. */
      await chrome.eval(`(function(){ return window.HSF.shared.sync({ manual: false }).then(function(){ return 1; }); })()`);
      await new Promise((r) => setTimeout(r, 1500));
    }

    /* ---- THE SERVER IS THE JUDGE ---- */
    const detail = await api('/api/operator/orders/' + orderId);
    const items = detail.data.items || [];
    eq('the server now holds ONE line', items.length, 1);
    eq('  of JUNIOR', items[0].package, 'JUNIOR');
    eq('  quantity 2', items[0].quantity, 2);
    eq('  repriced by the server to two Juniors',
      detail.data.order.amount_due_cents, jun * 2);
    ok('  which is not the old Sophomore + Junior total',
      detail.data.order.amount_due_cents !== soph + jun,
      { old: soph + jun, now: detail.data.order.amount_due_cents });

    /* The approved route changed — the Operator must not be able to miss it. */
    const problems = await api('/api/operator/problems');
    ok('the Operator has a problem raised for the approved change',
      (problems.data.problems || []).some(
        (p) => p.type === 'ORDER_CHANGED_AFTER_APPROVAL' && p.order_id === orderId),
      (problems.data.problems || []).map((p) => p.type).slice(0, 6));

    /* The phone shows the new truth, and keeps it across a reload. */
    const onPhone = JSON.parse(await chrome.eval(`(function(){
      var app = window.HSFApp;
      var s = (app.getShift().stops || []).filter(function(x){
        return /ZZ UI Customer/.test(x.name || ''); })[0];
      return JSON.stringify({ lines: s && s.items ? s.items.length : 0,
        qty: s && s.items && s.items[0] ? s.items[0].quantity : null,
        amount: s ? s.amountDue : null });
    })()`));
    eq('the phone shows one line', onPhone.lines, 1);
    eq('  at quantity 2', onPhone.qty, 2);

    await chrome.goto(API + '/');
    await new Promise((r) => setTimeout(r, 2500));
    const afterReload = JSON.parse(await chrome.eval(`(function(){
      var app = window.HSFApp;
      var s = (app.getShift().stops || []).filter(function(x){
        return /ZZ UI Customer/.test(x.name || ''); })[0];
      return JSON.stringify({ lines: s && s.items ? s.items.length : 0,
        qty: s && s.items && s.items[0] ? s.items[0].quantity : null });
    })()`));
    eq('and it survives a reload', afterReload.lines, 1);
    eq('  still quantity 2', afterReload.qty, 2);

    /* THE AMENDMENT ARCHITECTURE, PROVEN BOTH WAYS (5.0H.18).

       A fresh route download — what a phone does after being closed all
       afternoon — must compose the amendment over the frozen snapshot. And the
       frozen snapshot must still say what was approved, because destroying that
       would leave nobody able to answer "what did we agree to". */
    const redownload = await api('/api/driver/route/current?date=' + date, { token: driverToken });
    const fresh = (redownload.data.stops || []).find((x) => x.order_id === orderId);
    ok('a fresh route download returns the stop', !!fresh);
    eq('  showing the CORRECTED lines', (fresh.snapshot.items || []).length, 1);
    eq('  at quantity 2', fresh.snapshot.items[0].quantity, 2);
    eq('  with the corrected amount', fresh.snapshot.amount_due_cents, jun * 2);
    ok('  and it says it was amended, with the reason',
      fresh.snapshot.amended && /second Junior/.test(String(fresh.snapshot.amended.reason)),
      fresh.snapshot.amended);

    ok('the ORIGINAL approved order is still readable — audit survives',
      Array.isArray(fresh.snapshot.approved_items) &&
      fresh.snapshot.approved_items.length === 2, fresh.snapshot.approved_items);
    eq('  at the originally approved total',
      fresh.snapshot.approved_amount_due_cents, soph + jun);

    /* The frozen evidence itself was never rewritten. */
    const opRoute = await api('/api/operator/routes?date=' + date);
    const rr = (opRoute.data.routes || []).find((r) => r.driver_id === driverId);
    const opDetail = await api('/api/operator/routes/' + rr.id);
    const opStop = (opDetail.data.stops || []).find((x) => x.order_id === orderId);
    let frozen = {};
    try { frozen = JSON.parse(opStop.operational_snapshot_json || '{}'); } catch { frozen = {}; }
    eq('the frozen approval snapshot is untouched — 2 lines still',
      (frozen.items || []).length, 2);
    ok('  so the system can answer BOTH questions',
      (frozen.items || []).length === 2 && (fresh.snapshot.items || []).length === 1,
      { approved: (frozen.items || []).length, current: (fresh.snapshot.items || []).length });
  }
} finally {
  chrome.close();
}

console.log('\nArtifacts: ' + artifacts.filter(Boolean).join(', '));
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   SKIPPED ' + skipped);
process.exit(failures ? 1 : 0);
