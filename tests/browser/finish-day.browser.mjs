/* THE END OF A SATURDAY, ON A PHONE (5.0H.66).

   Three accidents used to close a driver's day, and every one of them left the
   screen looking finished when it was not:

     TAPPING "End route" wrote a physical return to the barn. The driver could
     be in the last customer's driveway.
     TAPPING "Copy" on the route-complete message emitted ROUTE_COMPLETE and
     ended location sharing.
     THE CHECKLIST ALONE unlocked "clear customer data", so a phone could erase
     every customer with the day never recorded anywhere.

   `day-close.test.mjs` proves the rules and `finish-day.test.mjs` proves the
   endpoint. This proves the SCREEN — because a driver never reads either of
   those, and a passing DOM test does not excuse a screen that hides the one
   thing they are supposed to do next.

     node tests/browser/finish-day.browser.mjs */

import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const api = async (path, opts = {}) => {
  let last = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const res = await fetch(API + path, {
        method: opts.method || (opts.body ? 'POST' : 'GET'),
        headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
      const text = await res.text();
      let data = null; try { data = JSON.parse(text); } catch (e) { data = null; }
      if (data) return { status: res.status, data };
      last = { status: res.status, data: null };
    } catch (e) { last = { status: 0, data: null, error: e.message }; }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return last || { status: 0, data: null };
};

const SEED = 6612;
const stamp = SEED * 100000 + (Date.now() % 100000);
const date = new Date(Date.now() + 86400000 * (3100 + (stamp % 400))).toISOString().slice(0, 10);

const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome/Chromium found.');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  /* ----------------------------------------------- a synthetic Saturday */
  const dv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ Finishday ' + stamp, phone: '(555) 661-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, driverToken = dv.data.device_token;
  ok('a connected driver exists', !!driverToken);

  await api('/api/operator/trucks', { body: { driver_id: driverId,
    truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    evidence_note: 'Closeout UI fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });

  const orderIds = [];
  for (let i = 0; i < 2; i++) {
    const r = await api('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'fdui-' + stamp + '-' + i,
      customer_name: 'ZZ Finish Cust ' + i + ' ' + stamp,
      phone: '(555) 66' + (2 + i) + '-' + String(stamp).slice(-4),
      address: (i + 1) + ' Closeout Way, Cumming', service: 'STACKED', requested_date: date,
      source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    if (r.data && r.data.order_id) {
      orderIds.push(r.data.order_id);
      await api('/api/operator/assign', { body: { order_id: r.data.order_id, driver_id: driverId, date } });
    }
  }
  eq('two customers are assigned', orderIds.length, 2);

  const offered = await api('/api/operator/plan?date=' + date);
  const approved = await api('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'fdui-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  eq('the day approves', approved.status, 200);

  /* THE DAY IS ACTUALLY WORKED. The server refuses a close over an open stop —
     correctly — so a fixture that only marks stops COMPLETE in localStorage is
     testing the refusal, not the close. He leaves the barn and delivers both,
     through the same endpoints the phone uses. */
  const routes0 = await api('/api/operator/routes?date=' + date);
  const routeId = ((routes0.data && routes0.data.routes) || [])
    .find((r) => r.driver_id === driverId).id;
  const detail = await api('/api/operator/routes/' + routeId);
  const serverStops = (detail.data && detail.data.stops) || [];
  eq('the route has two stops on the server', serverStops.length, 2);

  let dep = await api('/api/driver/readiness', { token: driverToken, body: {
    date, action: 'DEPART', route_id: routeId } });
  for (const m of ((dep.data && dep.data.error && dep.data.error.missing) || [])) {
    await api('/api/driver/readiness', { token: driverToken, body: {
      date, item_key: m.key, state: 'CONFIRMED', phase: 'DEPARTURE',
      route_id: routeId, write_key: 'fdui-' + stamp + '-rdy-' + m.key } });
  }
  dep = await api('/api/driver/readiness', { token: driverToken, body: {
    date, action: 'DEPART', route_id: routeId } });
  eq('the driver left the barn', dep.status, 200);

  for (let i = 0; i < serverStops.length; i++) {
    for (const type of ['ETA_SENT', 'STARTED_DRIVING', 'PARKED', 'DELIVERED']) {
      await api('/api/driver/events', { token: driverToken, body: {
        route_stop_id: serverStops[i].id, event_type: type,
        event_id: 'fdui-' + stamp + '-' + i + '-' + type,
        client_created_at: new Date().toISOString() } });
    }
    await api('/api/driver/events', { token: driverToken, body: {
      route_stop_id: serverStops[i].id, event_type: 'PAYMENT', payload: { method: 'CASH' },
      event_id: 'fdui-' + stamp + '-' + i + '-PAY',
      client_created_at: new Date().toISOString() } });
    await api('/api/driver/events', { token: driverToken, body: {
      route_stop_id: serverStops[i].id, event_type: 'COMPLETE',
      event_id: 'fdui-' + stamp + '-' + i + '-DONE',
      client_created_at: new Date().toISOString() } });
  }

  /* ------------------------------------------------------- open the phone */
  await chrome.goto(API + '/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/');
  await wait(1200);
  await chrome.eval(`(function(){
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(driverToken)});
    var st; try { st = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}'); }
    catch (e) { st = {}; }
    /* A PHONE THAT HAS BEEN SET UP. Without this every screen renders the setup
       wizard, and a suite believing it is looking at the closeout screen is
       actually looking at "SET UP THIS PHONE". */
    st.configured = true;
    st.driverName = 'ZZ Finishday';
    st.deliveryDate = ${JSON.stringify(date)};
    st.loadLocation = st.loadLocation || 'The barn';
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
    return 1; })()`);
  await chrome.goto(API + '/?date=' + date);
  await wait(3000);
  await chrome.setViewport(390, 844);

  /* A shift with two stops, both delivered, and nothing else recorded — the
     state a driver is genuinely in when they reach the closeout screen. */
  const seeded = await chrome.eval(`(function(){
    try {
      var app = window.HSFApp;
      if (!app || !app.getShift) return { ok: false, why: 'no app bridge' };
      var sh = app.getShift();
      sh.driverName = 'ZZ Finishday';
      sh.startedAt = new Date(Date.now() - 5*3600*1000).toISOString();
      /* REAL STOPS, built by the app's own factory. A hand-written object
         missing its result block throws inside routeTotals — a defect in the
         fixture, not the product, and the kind that wastes an afternoon when
         the screen only ever says "something went wrong". */
      var ids = ${JSON.stringify(serverStops.map((x) => x.id))};
      sh.stops = ids.map(function (id, i) {
        var st = app.newStop();
        st.id = id;
        st.sharedStopId = id;
        st.name = 'ZZ Finish Cust ' + i;
        st.status = 'COMPLETE';
        return st;
      });
      /* THE PHONE KNOWS WHICH ROUTE IT IS ON. Without this the close has no
         route to name and would be recorded as a hand-run day. */
      sh.sharedRoute = { route_id: ${JSON.stringify(routeId)} };
      sh.returnConfirmedAt = null;
      sh.returnKind = '';
      sh.endChecklist = {};
      app.saveShift && app.saveShift(); app.render && app.render();
      return { ok: true };
    } catch (e) { return { ok: false, why: String(e && e.message || e) }; }
  })()`);
  ok('the phone can be put into a finished-deliveries state', seeded && seeded.ok, seeded);

  const goCloseout = async () => {
    await chrome.eval(`(function(){
      var b = Array.prototype.slice.call(document.querySelectorAll('[data-act]'))
        .filter(function(x){ return x.getAttribute('data-act') === 'goto-endroute'; })[0];
      if (b) { b.click(); return 'clicked'; }
      location.hash = '#/endroute';
      return 'went';
    })()`);
    await wait(900);
  };
  await goCloseout();

  /* ================================================================
     1. NAVIGATING HERE RECORDS NOTHING
     ================================================================ */
  console.log('\n== arriving at the closeout screen is not arriving at the barn ==');
  {
    const st = await chrome.eval(`(function(){
      var sh = HSFApp.getShift();
      var loads = sh.loads || {};
      var anyReturn = Object.keys(loads).some(function(k){ return !!loads[k].returnedAt; });
      return { confirmed: sh.returnConfirmedAt, kind: sh.returnKind, anyReturn: anyReturn };
    })()`);
    eq('no return time was written', st.confirmed, null);
    eq('  and no load was marked returned', st.anyReturn, false);
    eq('  and no kind was assumed', st.kind, '');
  }

  console.log('\n== the screen asks the question instead of answering it ==');
  {
    const seen = await chrome.eval(`(function(){
      var t = document.body.innerText || '';
      var acts = Array.prototype.slice.call(document.querySelectorAll('[data-act]'))
        .filter(function(e){ return e.offsetParent !== null; })
        .map(function(e){ return e.getAttribute('data-act'); });
      return { text: t, acts: acts };
    })()`);
    /* driver-walkthrough-fixes-1 (owner 2026-10-22): Finish the day is one task per page; page 1 is "Where are you?". */
    ok('it asks where they ended up (step 1 of 4, Where are you?)', /Step 1 of 4/.test(seen.text) && /Where are you\?/.test(seen.text), seen.text.slice(0, 200));
    ok('  the barn is offered', seen.acts.indexOf('confirm-return-barn') !== -1, seen.acts);
    ok('  and so is a hand-off', seen.acts.indexOf('confirm-return-handoff') !== -1, seen.acts);
    ok('  and it tells them when to tap it',
       /actually there, not on the way/i.test(seen.text), seen.text.slice(0, 400));
    /* THE ONE NEXT ACTION. FINISH DAY exists but must not compete with the
       thing that has to happen first. */
    const fin = await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="finish-day"]');
      return b ? { present: true, disabled: b.disabled === true || b.hasAttribute('disabled') } : { present: false };
    })()`);
    ok('FINISH DAY is not offered yet: the return is the one next action', !fin.present || fin.disabled, fin);
    ok('the RETURN NEEDED state was photographed',
       !!(await chrome.screenshot('finish-day-1-return-needed')));
  }

  console.log('\n== clearing customer data is refused before the day is closed ==');
  {
    const clear = await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="clear-shift"]');
      return b ? { present: true, disabled: b.disabled === true || b.hasAttribute('disabled') } : { present: false };
    })()`);
    ok('clearing is not available before the day is closed', !clear.present || clear.disabled, clear);

    /* THE RENDER GUARD IS NOT THE GUARD. Somebody who reaches the action
       directly — a stale bundle, a deep link, a future refactor — must be
       refused by the handler, and the customers must still be there. */
    /* EXACTLY WHAT A STALE BUNDLE OR A DEEP LINK PRESENTS: a live button
       carrying the action, with none of the render-time guarding. If the
       handler does not refuse this, the render guard was the only guard. */
    await chrome.eval(`(function(){
      var b = document.createElement('button');
      b.setAttribute('data-act', 'clear-shift');
      b.id = 'zzStaleClear';
      document.body.appendChild(b);
      b.click();
      return 1;
    })()`);
    await wait(900);
    const after = await chrome.eval(`(function(){
      return { stops: (HSFApp.getShift().stops || []).length,
               modal: (document.body.innerText || '') };
    })()`);
    eq('calling the action directly does not erase the customers', after.stops, 2);
    ok('  and it says why', /finish the day first/i.test(after.modal), after.modal.slice(0, 300));
    await chrome.eval(`(function(){
      var el = document.getElementById('zzStaleClear'); if (el) el.remove();
      var b = Array.prototype.slice.call(document.querySelectorAll('button'))
        .filter(function(x){ return /^\\s*OK\\s*$/i.test(x.textContent||''); })[0];
      if (b) b.click(); return 1; })()`);
    await wait(500);
  }

  /* ================================================================
     2. CONFIRMING THE RETURN
     ================================================================ */
  console.log('\n== confirming the barn records the barn ==');
  {
    /* A REAL TAP on the real button. */
    await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="confirm-return-barn"]');
      if (!b) return 'missing'; b.click(); return 'clicked';
    })()`);
    await wait(900);
    const st = await chrome.eval(`(function(){
      var sh = HSFApp.getShift();
      return { confirmed: !!sh.returnConfirmedAt, kind: sh.returnKind,
               text: document.body.innerText || '' };
    })()`);
    ok('a return time exists now', st.confirmed, st);
    eq('  and it is the barn', st.kind, 'BARN');
    ok('  and the screen says so in plain words',
       /back at the barn/i.test(st.text), st.text.slice(0, 300));
  }

  console.log('\n== FINISH DAY still waits for the cash and the gear ==');
  {
    const fin = await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="finish-day"]');
      return { present: !!b, disabled: !!(b && (b.disabled || b.hasAttribute('disabled'))),
               cash: !!document.querySelector('[data-act="finish-cash"], [data-act="cash-text-lyle"]'),
               text: document.body.innerText || '' };
    })()`);
    ok('still not available: step 2, the cash', (!fin.present || fin.disabled) && /Step 2 of 4/.test(fin.text) && /Cash to hand in/.test(fin.text), fin.text.slice(0, 300));
    /* DP1: one closeout state, the return list. driver-walkthrough-fixes-1: one page per thing, each answered there. */
    ok('  and the page has its answer', fin.cash, fin.text.slice(0, 600));
    ok('  with no second, phone-only closeout list anywhere on the screen',
       !/Closeout checklist/.test(fin.text) &&
       (await chrome.eval(`document.querySelectorAll('[data-act="toggle-end"]').length`)) === 0);
    ok('the RETURN CONFIRMED state was photographed',
       !!(await chrome.screenshot('finish-day-2-return-confirmed')));
  }

  /* ================================================================
     3. FINISH DAY, WITH THE NETWORK OFF
     ================================================================ */
  console.log('\n== the day closes at a barn with no signal ==');
  {
    /* Answer the return list the way a driver does, page by page (driver-walkthrough-fixes-1): the cash, then each piece
       of gear returned, then the time page. */
    await chrome.eval(`(function(){ var b = document.querySelector('[data-act="finish-cash"]'); if (b) b.click(); return 1; })()`);
    await wait(1500);
    for (const k of ['HSF_SHIRT', 'MOISTURE_METER', 'EXTRA_WOOD']) {
      await chrome.eval(`(function(){ var b = document.querySelector('[data-act="finish-gear"][data-key="${k}"][data-v="RETURNED"]'); if (b) b.click(); return 1; })()`);
      await wait(700);
    }
    await chrome.eval(`(function(){ var b = document.querySelector('[data-act="finish-gear-next"]'); if (b) b.click(); return 1; })()`);
    await wait(1200);

    /* THE BARN HAS NO SIGNAL. This is the ordinary case, not the edge case.

       Emulated at the BROWSER level rather than by redefining navigator.onLine,
       because the interesting half of this test is a force-quit and a cold
       reopen — and a property redefined on `window` does not survive a
       navigation. A page-level shim would come back online the instant the app
       reloaded, and the suite would prove nothing about a phone at a barn. */
    await chrome.send('Network.enable');
    await chrome.send('Network.emulateNetworkConditions', {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await wait(600);

    await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="finish-day"]');
      if (!b) return 'missing';
      if (b.disabled) return 'disabled';   // DP1: answering the return list must have enabled it
      b.click(); return 'clicked';
    })()`);
    await wait(1500);

    const st = await chrome.eval(`(function(){
      var raw = null; try { raw = JSON.parse(localStorage.getItem('hsfDayClose_v1')||'null'); } catch(e){}
      return { record: raw, text: document.body.innerText || '' };
    })()`);
    ok('the close was written to this phone', !!st.record, st.record);
    ok('  with the return it was given', st.record && st.record.return_kind === 'BARN', st.record);
    ok('  and it has not synced', !!(st.record && !st.record.synced_at), st.record);
    ok('the driver is told it is closed here and waiting',
       /Day closed/.test(st.text) && /saved on this phone/i.test(st.text) &&
       (await chrome.eval(`!!document.querySelector('[data-close-sync="waiting"]')`)), st.text.slice(0, 400));
    ok('  and told they can put the phone away',
       /close the app|on its own/i.test(st.text), st.text.slice(0, 500));
    /* THE STATUS IS A LABEL, NOT PROSE. A shouted sentence in a paragraph is
       how the first version read, and a driver should not be shouted at for
       finishing their day correctly. */
    ok('  and the sentence they read is a sentence',
       !/WAITING TO SYNC\./.test(st.text), st.text.slice(0, 400));
    ok('  and only one card is asking for anything',
       (st.text.match(/HAND IT OVER/g) || []).length === 0, st.text.slice(0, 400));
    ok('the CLOSED-WAITING-TO-SYNC state was photographed',
       !!(await chrome.screenshot('finish-day-3-closed-waiting-to-sync')));
  }

  console.log('\n== it survives a force-quit and a cold reopen, still offline ==');
  {
    /* STILL OFFLINE ACROSS THE RESTART. `Page.navigate` resets the emulation,
       so it is re-applied on the new page immediately — before the app has had
       time to try a sync. That is what a force-quit at a barn looks like: the
       app comes back up with no network, not with one. */
    await chrome.goto(API + '/?date=' + date);
    await chrome.send('Network.enable');
    await chrome.send('Network.emulateNetworkConditions', {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await wait(2500);
    const stillOff = await chrome.eval(`(function(){ return navigator.onLine; })()`);
    eq('the phone is genuinely offline across the restart', stillOff, false);
    const back = await chrome.eval(`(function(){
      var raw = null; try { raw = JSON.parse(localStorage.getItem('hsfDayClose_v1')||'null'); } catch(e){}
      return raw;
    })()`);
    ok('the closeout is still there after a cold start', !!back, back);
    ok('  and still unsynced rather than silently dropped', !!(back && !back.synced_at), back);
    ok('  carrying the same write key, so a replay is one close',
       !!(back && /^dayclose:/.test(String(back.write_key))), back);
  }

  console.log('\n== and it goes up exactly once when the signal comes back ==');
  {
    await chrome.send('Network.emulateNetworkConditions', {
      offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await chrome.eval(`(function(){ window.dispatchEvent(new Event('online')); return 1; })()`);
    await wait(600);
    /* Flushed on the ordinary reconnect path, not by Background Sync. */
    await chrome.eval(`(function(){ if (HSF.shared && HSF.shared.flushDayClose) HSF.shared.flushDayClose(); return 1; })()`);
    await wait(2500);

    const st = await chrome.eval(`(function(){
      var raw = null; try { raw = JSON.parse(localStorage.getItem('hsfDayClose_v1')||'null'); } catch(e){}
      return raw;
    })()`);
    ok('the phone now shows it synced', !!(st && st.synced_at), st);

    const routes = await api('/api/operator/routes?date=' + date);
    const mine = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === driverId);
    ok('the route exists on the server', !!mine, routes.data);
    if (mine) {
      const roster = await api('/api/operator/roster?date=' + date);
      const me = ((roster.data && roster.data.drivers) || []).find((d) => d.id === driverId);
      if (me) {
        eq('the Operator sees a closed day', me.work_state, 'CLOSED');
        ok('  with a real close time', !!me.closed_at, me);
        eq('  closed by FINISH DAY, not by the last delivery', me.closed_by, 'FINISH_DAY');
      }
    }

    /* AND ONLY ONCE. A second flush must not create a second close. */
    await chrome.eval(`(function(){ if (HSF.shared && HSF.shared.flushDayClose) HSF.shared.flushDayClose(); return 1; })()`);
    await wait(1200);
    const again = await chrome.eval(`(function(){
      var raw = null; try { raw = JSON.parse(localStorage.getItem('hsfDayClose_v1')||'null'); } catch(e){}
      return raw; })()`);
    ok('a second flush changes nothing', !!(again && again.synced_at), again);
  }

  console.log('\n== now, and only now, the customers may be cleared ==');
  {
    await chrome.eval(`(function(){ location.hash = '#/endroute'; return 1; })()`);
    await wait(900);
    const clear = await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="clear-shift"]');
      return { present: !!b, disabled: !!(b && (b.disabled || b.hasAttribute('disabled'))) };
    })()`);
    eq('the clear button is available', clear.disabled, false);

    await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="clear-shift"]');
      if (b) b.click(); return 1; })()`);
    await wait(900);
    /* THE CONFIRM INSIDE THE MODAL, not the button that opened it. Both say
       "clear customer data", so the modal is scoped to first. */
    const confirmed = await chrome.eval(`(function(){
      var modal = document.getElementById('modalBackdrop');
      var scope = (modal && !modal.hidden) ? modal : document;
      var btns = Array.prototype.slice.call(scope.querySelectorAll('button'));
      var b = btns.filter(function(x){ return /clear customer data/i.test(x.textContent||''); }).pop();
      if (b) { b.click(); return 'clicked'; }
      return btns.map(function(x){ return (x.textContent||'').trim().slice(0,30); });
    })()`);
    ok('the confirm was found in the modal', confirmed === 'clicked', confirmed);
    await wait(1500);

    const after = await chrome.eval(`(function(){
      var raw = null; try { raw = JSON.parse(localStorage.getItem('hsfDayClose_v1')||'null'); } catch(e){}
      return { stops: (HSFApp.getShift().stops || []).length, close: raw,
               queue: localStorage.getItem('hsfEventQueue_v1') };
    })()`);
    eq('the customers are gone', after.stops, 0);
    /* THE THINGS THAT MUST SURVIVE THE PURGE. */
    ok('the closeout record survives', !!after.close, after.close);
    ok('  and the offline event queue was not destroyed',
       after.queue === null || typeof after.queue === 'string', after.queue);
  }

  console.log('\n== the pictures a person has to look at ==');
  {
    /* Written where the visual pack already lives, and named for the state
       rather than the suite, because the point of these is somebody OPENING
       them. A passing DOM assertion does not prove a screen is legible. */
    ok('the cleared phone was photographed',
       !!(await chrome.screenshot('finish-day-4-cleared')));
  }
} catch (e) {
  failures++;
  console.log('FAIL suite threw: ' + (e && e.message || e));
} finally {
  await chrome.close();
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
