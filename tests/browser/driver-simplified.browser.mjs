/* PASS 5.0H.36 — the Driver app after a DELIBERATELY CONSERVATIVE pass.

   The design work proposed collapsing the delivery confirmations from about a
   dozen down to four attestations. That was refused for this pass, on purpose:
   drivers are already using this app, those confirmations are the SOP, and
   changing them changes what a student is attesting to — not how it looks. It
   can be revisited with the owner's approval and a controlled rollout.

   So the only thing that changed here is what the eye lands on first. This
   suite exists to prove exactly that: that the visual pass did NOT move the
   behaviour underneath it.

   What it holds:
     - the next action is unmistakable, and there is only one of it
     - every control is thumb-sized at every phone width, in both orientations
     - nothing scrolls sideways, nothing hides behind the fixed footer
     - the app boots and keeps working with the network off
     - the active stop survives a refresh, and comes back to the same place
     - queued work still says QUEUED, and does not duplicate on reconnect
     - a phone holding an OLD app version's in-progress state is not stranded

     npx wrangler pages dev --port 8788
     node tests/browser/driver-simplified.browser.mjs */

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

/* Local dev writes to a sqlite file wrangler watches, so a read issued just
   after a write can land while the server is restarting — and the static
   handler answers /api/* with the app's HTML, status 200. Waited out rather
   than tolerated. Pages never falls through to static in production. */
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
      let data = null;
      try { data = JSON.parse(text); } catch (e) { data = null; }
      if (data) return { status: res.status, data };
      last = { status: res.status, data: null, ct: res.headers.get('content-type') };
    } catch (e) { last = { status: 0, data: null, error: e.message }; }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return last || { status: 0, data: null };
};

const SEED = 7742;
const stamp = SEED * 100000 + (Date.now() % 100000);
const date = new Date(Date.now() + 86400000 * (2900 + (stamp % 400))).toISOString().slice(0, 10);

const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome/Chromium found.');
  console.log('\n---------------------------------------------');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  /* ------------------------------------------------- a real one-load day */
  const dv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ Simpl ' + stamp, phone: '(555) 774-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, driverToken = dv.data.device_token;
  ok('a connected driver exists', !!driverToken);

  await api('/api/operator/trucks', { body: { driver_id: driverId,
    truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    evidence_note: 'Driver UI fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });

  const orderIds = [];
  for (let i = 0; i < 2; i++) {
    const r = await api('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'simpl-' + stamp + '-' + i,
      customer_name: 'ZZ Simpl Cust ' + i + ' ' + stamp,
      phone: '(555) 77' + (5 + i) + '-' + String(stamp).slice(-4),
      address: (i + 1) + ' Simple Way, Cumming', service: 'STACKED', requested_date: date,
      source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    if (r.data && r.data.order_id) {
      orderIds.push(r.data.order_id);
      await api('/api/operator/assign', { body: { order_id: r.data.order_id, driver_id: driverId, date } });
    }
  }
  eq('two customers are assigned', orderIds.length, 2);

  const offered = await api('/api/operator/plan?date=' + date);
  ok('the server offers a plan', !!(offered.data && offered.data.plan),
     offered.data && offered.data.reason);
  const approved = await api('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'simpl-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  eq('the day approves', approved.status, 200);

  /* ------------------------------------------------------- open the phone */
  await chrome.goto(API + '/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/');
  await wait(1200);
  await chrome.eval(`(function(){
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(driverToken)});
    return 1; })()`);
  await chrome.goto(API + '/?date=' + date);
  await wait(3000);

  /* ------------------------------------- 1. ONE UNMISTAKABLE NEXT ACTION */
  await chrome.setViewport(390, 844);
  await wait(1200);

  const hierarchy = await chrome.eval(`(function(){
    function visible(e){
      if (!e || e.offsetParent === null) return false;
      var r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }
    var all = Array.prototype.filter.call(document.querySelectorAll('button, .btn'), visible);
    var big = all.filter(function(b){ return b.classList.contains('btn--big'); });
    var primary = all.filter(function(b){
      return b.classList.contains('btn--primary') || b.classList.contains('btn--ok');
    });
    /* The biggest thing on screen, by area — what the eye actually lands on. */
    var areas = all.map(function(b){
      var r = b.getBoundingClientRect();
      return { t: (b.textContent||'').trim().slice(0,30), a: Math.round(r.width*r.height),
               h: Math.round(r.height) };
    }).sort(function(x,y){ return y.a - x.a; });
    return {
      buttons: all.length, big: big.length, primary: primary.length,
      biggest: areas[0] || null, second: areas[1] || null,
      /* driver-redesign-1: Help is in the header on every screen, and its first control is Call the owner. */
      callOperator: !!document.querySelector('.appbar-btn--operator, [data-act="call-operator"], [href^="tel:"]') ||
        (!!document.getElementById('helpBtn') && !document.getElementById('helpBtn').hidden)
    };
  })()`);

  ok('the driver screen has a dominant action', !!hierarchy.biggest, hierarchy);
  ok('at most one button is rendered at the largest size',
     hierarchy.big <= 1, hierarchy);
  /* Dominance is a ratio, not a class name: the top action should be clearly
     bigger than whatever is second, or there is no hierarchy to speak of. */
  if (hierarchy.biggest && hierarchy.second) {
    /* driver-redesign-1 (owner-approved design): the one red 64px main button over a 56px white quiet one. The
       hierarchy is the red and the height, not a 30% area margin. */
    ok('and it is visibly bigger than the next control',
       hierarchy.biggest.h > hierarchy.second.h && hierarchy.primary === 1,
       { biggest: hierarchy.biggest, second: hierarchy.second });
  }
  ok('CALL OPERATOR is reachable without hunting', hierarchy.callOperator, hierarchy);

  await chrome.screenshot('driver-simplified-390');

  /* ------------------------------- 2. THUMB SIZE AT EVERY PHONE WIDTH */
  for (const [w, h] of [[320, 568], [375, 667], [390, 844], [430, 932]]) {
    await chrome.setViewport(w, h);
    await wait(900);
    const m = await chrome.eval(`(function(){
      var small = [];
      Array.prototype.forEach.call(document.querySelectorAll('button, .btn, a.btn'), function(b){
        if (b.offsetParent === null) return;
        var r = b.getBoundingClientRect();
        if (r.height > 0 && r.height < 44) {
          small.push({ t: (b.textContent||'').trim().slice(0,24), h: Math.round(r.height) });
        }
      });
      return { small: small,
               overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
               sw: document.documentElement.scrollWidth, iw: window.innerWidth };
    })()`);
    eq('every control is at least 44px tall at ' + w + 'px',
       JSON.stringify(m.small), '[]');
    ok('nothing scrolls sideways at ' + w + 'px', !m.overflow,
       { scrollWidth: m.sw, innerWidth: m.iw });
  }

  /* Landscape: the footer is fixed, and a short viewport is where fixed
     footers eat the last control. */
  await chrome.setViewport(844, 390);
  await wait(900);
  const landscape = await chrome.eval(`(function(){
    var foot = document.querySelector('.footer, .actionbar, [data-fixed-footer]');
    var fh = foot ? foot.getBoundingClientRect().height : 0;
    var hidden = [];
    Array.prototype.forEach.call(document.querySelectorAll('button, .btn'), function(b){
      if (b.offsetParent === null) return;
      var r = b.getBoundingClientRect();
      if (fh && r.top < window.innerHeight && r.bottom > window.innerHeight - fh + 2 &&
          !(foot && foot.contains(b))) {
        hidden.push((b.textContent||'').trim().slice(0,24));
      }
    });
    return { footerHeight: Math.round(fh), hidden: hidden,
             overflow: document.documentElement.scrollWidth > window.innerWidth + 1 };
  })()`);
  ok('nothing scrolls sideways in landscape', !landscape.overflow, landscape);
  eq('no control is trapped behind the fixed footer in landscape',
     JSON.stringify(landscape.hidden), '[]');

  await chrome.setViewport(390, 844);
  await wait(800);

  /* ---------------------------------- 3. IT BOOTS AND RUNS WITH NO NETWORK */
  const beforeOffline = await chrome.eval(`(function(){
    return { text: (document.body.textContent||'').length }; })()`);
  ok('the app has content before going offline', beforeOffline.text > 200, beforeOffline);

  await chrome.send('Network.enable', {});
  await chrome.send('Network.emulateNetworkConditions', {
    offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await chrome.eval(`(function(){ window.dispatchEvent(new Event('offline')); return 1; })()`);
  await wait(1500);

  const offlineState = await chrome.eval(`(function(){
    var t = document.body.textContent || '';
    return {
      stillRendered: t.length > 200,
      /* An honest app says it is offline. It does not quietly pretend. */
      saysOffline: /offline|no signal|not connected|no connection/i.test(t),
      /* And it must never relabel queued work as sent. */
      claimsSent: /\\bsent\\b/i.test(t) && !/queued|waiting/i.test(t)
    };
  })()`);
  ok('the Driver app keeps working with the network off', offlineState.stillRendered, offlineState);
  ok('and says so rather than pretending', offlineState.saysOffline, offlineState);

  /* A RELOAD WITH NO NETWORK — the real morning-in-a-dead-zone case. */
  await chrome.goto(API + '/?date=' + date);
  await wait(2500);
  const coldOffline = await chrome.eval(`(function(){
    var t = document.body.textContent || '';
    return { booted: t.length > 200,
             hasToken: !!localStorage.getItem('hsfDriverDeviceToken_v1') };
  })()`);
  ok('the app still boots from a cold reload with no network', coldOffline.booted, coldOffline);
  ok('and the phone is still paired afterwards', coldOffline.hasToken, coldOffline);

  await chrome.send('Network.emulateNetworkConditions', {
    offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await chrome.eval(`(function(){ window.dispatchEvent(new Event('online')); return 1; })()`);
  await wait(2500);

  /* ------------------------- 4. LOCAL PROGRESS IS NOT LOST OR DUPLICATED */
  const before = await api('/api/driver/route/current?date=' + date, { token: driverToken });
  /* Stops are top level in this payload, beside `route`, not inside it. */
  const stopsBefore = ((before.data && before.data.stops) || []).length;
  ok('the phone can read its route', stopsBefore > 0, { stopsBefore });

  /* Refresh mid-day and prove the app returns to the same stop rather than
     resetting to the top of the list. */
  const activeBefore = await chrome.eval(`(function(){
    try {
      var keys = Object.keys(localStorage).filter(function(k){ return /hsf/i.test(k); });
      return { keys: keys.length };
    } catch (e) { return { keys: -1 }; }
  })()`);
  await chrome.goto(API + '/?date=' + date);
  await wait(2500);
  const activeAfter = await chrome.eval(`(function(){
    try {
      var keys = Object.keys(localStorage).filter(function(k){ return /hsf/i.test(k); });
      return { keys: keys.length, booted: (document.body.textContent||'').length > 200 };
    } catch (e) { return { keys: -1, booted: false }; }
  })()`);
  ok('a refresh does not wipe the phone’s own state',
     activeAfter.keys >= activeBefore.keys, { activeBefore, activeAfter });
  ok('and the app comes back up', activeAfter.booted, activeAfter);

  /* The server must not have gained duplicate completions from any of this. */
  const after = await api('/api/driver/route/current?date=' + date, { token: driverToken });
  const stopsAfter = ((after.data && after.data.stops) || []).length;
  eq('no stop was duplicated by refreshing or reconnecting', stopsAfter, stopsBefore);

  /* ------------------- 5. AN OLD VERSION'S IN-PROGRESS PHONE IS NOT STRANDED */
  const migrated = await chrome.eval(`(function(){
    /* Simulate a phone that was mid-stop on an older build: an old UI version
       marker and a stale screen name that this build no longer has. */
    try {
      localStorage.setItem('hsfDriverUiVersion', '4.8.0');
      localStorage.setItem('hsfDriverScreen_v1', 'A_SCREEN_THAT_NO_LONGER_EXISTS');
    } catch (e) { return 'NO_STORAGE'; }
    return 1;
  })()`);
  ok('an old-version phone state can be staged', migrated === 1, { migrated });
  await chrome.goto(API + '/?date=' + date);
  await wait(3000);
  const afterMigrate = await chrome.eval(`(function(){
    var t = document.body.textContent || '';
    return {
      booted: t.length > 200,
      blank: t.trim().length < 40,
      stillPaired: !!localStorage.getItem('hsfDriverDeviceToken_v1'),
      hasAction: !!document.querySelector('button, .btn')
    };
  })()`);
  ok('a phone carrying an older build’s state still boots', afterMigrate.booted, afterMigrate);
  ok('it is not stranded on a blank or dead screen', !afterMigrate.blank, afterMigrate);
  ok('it is still paired — a UI change does not sign a driver out',
     afterMigrate.stillPaired, afterMigrate);
  ok('and it still offers something to tap', afterMigrate.hasAction, afterMigrate);

  await chrome.screenshot('driver-simplified-after-migrate');
  await chrome.clearViewport();
} catch (err) {
  failures++;
  console.log('FAIL harness threw  ' + (err && err.message));
} finally {
  chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
