/* CUSTOMER PROMISE 2, ON THE SCREEN LYLE USES (2026-09-25).
 *
 * `backend/customer-promise-2.test.mjs` proves the rules. This proves the Friday sheet a person
 * reads before sending: the driver, the window HSF is about to promise, and — new — the
 * customer's own window beside it, so "we'll say 8 to 2" is visibly the widest honest part of
 * "they said 8 to 4", not a planner minute. At 320, 375, 390 and 430 px and at 200% text the
 * three facts must not overlap and nothing may scroll sideways. Every state is photographed.
 *
 *     node tests/browser/customer-promise.browser.mjs
 */
import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { businessToday, dayOfWeek } from '../../functions/_lib/business-date.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = join(dirname(fileURLToPath(import.meta.url)), 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/* Polled from here in short evaluations: one long in-page wait outlives the 30-second CDP budget
   (second CI proof: "Runtime.evaluate timed out"). Returns the expression's value, or null. */
let chromeRef = null;
async function waitFor(expr, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await chromeRef.eval(`(function(){ try { return (${expr}) || null; } catch (e) { return null; } })()`);
    if (v) return v;
    await wait(400);
  }
  return null;
}
const api = async (path, opts = {}) => {
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const res = await fetch(API + path, {
        method: opts.method || (opts.body ? 'POST' : 'GET'),
        headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
        body: opts.body ? JSON.stringify(opts.body) : undefined });
      const text = await res.text();
      let data = null; try { data = JSON.parse(text); } catch { data = null; }
      if (data) return { status: res.status, data };
    } catch { /* retry */ }
    await wait(1500);
  }
  return { status: 0, data: null };
};

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
const chrome = await Chrome.launch(ART);
chromeRef = chrome;
if (!chrome) {
  console.log('\nNOT RUN — no Chrome/Chromium found.');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const TODAY = businessToday();
const TOMORROW = new Date(Date.parse(TODAY + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
const [FUTURE] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 6807, count: 1 });

try {
  /* ---- two customers who gave real windows, planned, approved, moved to tomorrow ---- */
  const dv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ Promise ' + stamp, phone: '(555) 081-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: driverId,
    truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    evidence_note: 'Customer promise UI fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: FUTURE, driver_id: driverId, response: 'YES' } });
  const custs = [['ZZ Broadwin ' + stamp, '8:00am-4:00pm', '4 Promise Way, Cumming'],
                 ['ZZ Tightwin ' + stamp, '10:00am-12:00pm', '9 Promise Way, Cumming']];
  const ids = [];
  for (let i = 0; i < custs.length; i++) {
    const o = await api('/api/operator/orders', { body: {
      source_type: 'WEBSITE', source_key: 'cp2ui-' + stamp + '-' + i, customer_name: custs[i][0],
      phone: '(555) 082-' + String(Number(stamp.slice(-4)) + i * 11).padStart(4, '0').slice(-4),
      address: custs[i][2], service: 'STACKED', requested_date: FUTURE,
      source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    const id = o.data && o.data.order_id;
    await api('/api/operator/orders/' + id, { method: 'PATCH', body: { time_commitment: custs[i][1] } });
    await api('/api/operator/assign', { body: { order_id: id, driver_id: driverId, date: FUTURE } });
    ids.push(id);
  }
  const plan = await api('/api/operator/plan?date=' + FUTURE);
  const ap = await api('/api/operator/plan', { method: 'POST', body: {
    date: FUTURE, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'cp2ui-' + stamp,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  ok('the fixture day is approved', ap.status === 200, ap.data && ap.data.error);
  const routes = await api('/api/operator/routes?date=' + FUTURE);
  const route = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === driverId);
  /* The orders move with the route, and the driver is available on the day they moved to: the
     Saturday card counts a day by its orders and its drivers, and a route alone reads as an empty
     day (third CI proof: NOTHING_BOOKED, 0 deliveries, no card). */
  const moved = await api('/api/test/backdate', { method: 'POST', body: {
    route_id: route && route.id, date: TOMORROW, with_orders: true } });
  ok('and moved to tomorrow, orders and all, so it is owed a day-before text today',
     moved.status === 200 && moved.data && moved.data.orders_moved > 0, moved.data);
  await api('/api/operator/availability', { body: { date: TOMORROW, driver_id: driverId, response: 'YES' } });

  const due = (((await api('/api/operator/messages-due')).data || {}).due || [])
    .filter((m) => m.kind === 'DAY_BEFORE' && ids.includes(m.order_id));
  const broad = due.find((m) => m.order_id === ids[0]);
  ok('the broad-window customer is promised a broad window, not ninety minutes',
     broad && broad.range_end_min - broad.range_start_min >= 300, broad && [broad.range_start_min, broad.range_end_min]);

  /* ---- the Operator app, enrolled the real way ---- */
  await chrome.goto(API + '/operator/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await chrome.setViewport(390, 844);
  const entry = await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var toggle = document.getElementById('bootstrapToggle'); if (toggle) toggle.click();
    /* The day-before customer texts are Bray's (owner 2026-10-11, ASKS_AND_TEXTS), so the device enrols as Bray. */
    var who = document.getElementById('identitySel'); if (who) who.value = 'BRAY';
    document.getElementById('deviceLabel').value = 'Promise UI ' + ${JSON.stringify(stamp)};
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3600); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });
  await chrome.eval(`(function(){ var o = document.querySelector('#tabs [data-screen="orders"]'); if (o) o.click(); return 1; })()`);
  await wait(1200);
  await chrome.eval(`(function(){ var t = document.querySelector('#tabs [data-screen="today"]'); if (t) t.click(); return 1; })()`);
  const onToday = await waitFor(`!!document.querySelector('[data-act="msg-open"][data-mtype="DAY_BEFORE_SENT"]')`, 20000);
  ok('TODAY offers the day-before texts', !!onToday);
  ok('TODAY was photographed', !!(await chrome.screenshot('cp2-a-today-texts-ready')));

  /* ---- the Saturday card, when tomorrow really is Saturday ---- */
  if (dayOfWeek(TOMORROW) === 6) {
    /* What the card is drawn from, asked directly, so a missing card says why. */
    const pfRes = await api('/api/operator/saturday-preflight?date=' + TOMORROW);
    const pf = pfRes.data && pfRes.data.preflight;
    const cm = pf && pf.customer_messages;
    console.log('   preflight: ' + JSON.stringify({ status: pfRes.status, error: pfRes.data && pfRes.data.error,
      state: pf && pf.state, deliveries: pf && pf.deliveries, cm }));
    ok('Friday: once the plan is sent, Saturday’s check counts the texts as ready',
       !!cm && cm.state === 'READY' && cm.ready >= 2, cm);
    /* The Saturday card needs a solved route, so it arrives after TODAY paints. */
    const card = await waitFor(`(function(){ var c = document.querySelector('.card--preflight');
      return c && c.innerText.trim() ? c.innerText.slice(0, 400) : null; })()`, 45000);
    ok('Friday: the Saturday card says where the customer texts stand',
       !!card && /customer texts?|day-before text/i.test(card), card);
    ok('the Saturday card was photographed', !!(await chrome.screenshot('cp2-b-friday-saturday-card')));
  } else {
    console.log('   NOTE: tomorrow is not a Saturday, so the Saturday card has no day-before line to show;' +
                ' its states are proved in backend/customer-promise-2.');
  }

  /* ---- each sheet, at every width and at 200% text ---- */
  const sheetFacts = () => chrome.eval(`(function(){
    var s = document.getElementById('msgSheet'); if (!s) return null;
    var blocks = Array.prototype.slice.call(s.querySelectorAll('.ackto > div'));
    var rects = blocks.map(function(b){ var r = b.getBoundingClientRect();
      return { l: r.left, r: r.right, t: r.top, b: r.bottom, text: b.innerText.replace(/\\s+/g, ' ').trim() }; });
    var overlap = false;
    for (var i = 0; i < rects.length; i++) for (var j = i + 1; j < rects.length; j++) {
      var a = rects[i], c = rects[j];
      if (a.l < c.r - 1 && c.l < a.r - 1 && a.t < c.b - 1 && c.t < a.b - 1) overlap = true; }
    var off = rects.some(function(x){ return x.l < -1 || x.r > window.innerWidth + 1; });
    var ta = document.getElementById('msgText');
    return { blocks: rects.map(function(x){ return x.text; }), overlap: overlap, off: off,
      sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
      body: ta ? ta.value : '', text: s.innerText.slice(0, 600) };
  })()`);
  const openSheet = async (orderId) => {
    /* A sheet already open would satisfy the wait below at once and the checks would read the
       previous customer (first CI run). Gone first, so only this customer's sheet can answer. */
    await chrome.eval(`(function(){ var x = document.getElementById('msgSheet'); if (x) x.remove(); return 1; })()`);
    await wait(500);
    await chrome.eval(`(function(){
      var b = Array.prototype.slice.call(document.querySelectorAll('[data-act="msg-open"]')).filter(function(x){
        return x.getAttribute('data-id') === ${JSON.stringify(orderId)} &&
               x.getAttribute('data-mtype') === 'DAY_BEFORE_SENT'; })[0];
      if (b) b.click(); return 1; })()`);
    return waitFor(`!!document.getElementById('msgSheet')`, 15000);
  };

  for (const [label, orderId, want] of [['broad', ids[0], /8:00 AM\s*–\s*4:00 PM/], ['tight', ids[1], /10:00 AM\s*–\s*12:00 PM/]]) {
    console.log('\n== the ' + label + '-window customer’s sheet ==');
    await chrome.setViewport(390, 844);
    await chrome.eval(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`);
    const opened = await openSheet(orderId);
    ok('the sheet opens', !!opened);
    const f = await sheetFacts();
    ok('  it shows the window HSF will promise', !!f && f.blocks.some((b) => /We are telling them/.test(b)), f && f.blocks);
    ok('  and the customer’s own window beside it', !!f && f.blocks.some((b) => /Their window/.test(b) && want.test(b)), f && f.blocks);
    ok('  the text gives the window, not a minute', !!f && /between \d{1,2}:\d{2} (AM|PM) and \d{1,2}:\d{2} (AM|PM)/.test(f.body), f && f.body);
    ok('  and has no em dash', !!f && !/—/.test(f.body), f && f.body);
    for (const big of [false, true]) {
      for (const w of [320, 375, 390, 430]) {
        await chrome.setViewport(w, 844);
        await chrome.eval(`(function(){ document.documentElement.style.fontSize = ${big ? "'32px'" : "''"}; return 1; })()`);
        await wait(350);
        const g = await sheetFacts();
        const tag = (big ? '200% ' : '') + w + 'px';
        ok('  ' + tag + ': driver, promise and their window do not overlap', !!g && !g.overlap, g && g.blocks);
        ok('  ' + tag + ': none of them runs off the screen', !!g && !g.off);
        ok('  ' + tag + ': nothing scrolls sideways', !!g && !g.sideways);
        if (w === 320 || w === 390) await chrome.screenshot('cp2-c-sheet-' + label + '-' + (big ? '200-' : '') + w);
      }
    }
    await chrome.eval(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`);
  }
} catch (e) {
  failures++;
  console.log('FAIL the run threw  ' + String((e && e.stack) || e).slice(0, 600));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
