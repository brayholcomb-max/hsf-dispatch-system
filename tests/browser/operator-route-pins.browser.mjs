/* MAKE FIRST, ON THE REAL SCREEN (5.0H.79F)
 *
 * The backend suite proves a pin is honoured by the planner. This proves Lyle
 * can actually do it: that the control is where he is looking, that pressing it
 * changes the route he is about to approve, that the screen then says what he
 * decided and what it cost, and that RESET takes him back without his having
 * to remember the original order.
 *
 * It also measures the controls. MAKE FIRST is deliberately a quiet button —
 * the one loud button on this screen is still APPROVE — but quiet must not mean
 * too small to hit with a thumb.
 *
 *     node tests/browser/operator-route-pins.browser.mjs */

import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\n---------------------------------------------');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* A DATE THIS RUN OWNS — the same collision-safe scheme as the other browser
   suites, in its own band. */
const stamp = Date.now();
const tail = String(stamp).slice(-4);
const RUN_BLOCK = (((stamp % 100000) * 7919) % 4000);
const DATE = new Date(stamp + 86400000 * (1700 + 16 * RUN_BLOCK)).toISOString().slice(0, 10);

let phoneSeq = 0;
const phone = () => '(555) 4' + String(100 + (++phoneSeq)).slice(-2) + '-' + tail;

const drv = await api('/api/operator/drivers', { body: {
  display_name: 'ZZ PinUI ' + stamp, phone: phone(),
  training_status: 'READY', driver_tier: 1 } });
const DRIVER = drv.data && drv.data.driver_id;
await api('/api/operator/trucks', { body: { driver_id: DRIVER,
  truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 8,
  evidence_note: 'Pin UI fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DATE, driver_id: DRIVER, response: 'YES' } });
const IDS = [];
for (const label of ['North', 'South', 'West']) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'pinui-' + stamp + '-' + label,
    customer_name: 'ZZ PinUI ' + label + ' ' + stamp, phone: phone(),
    address: label + ' PinUI Way, Cumming', service: 'STACKED',
    requested_date: DATE, planned_date: DATE, source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  IDS.push(r.data && r.data.order_id);
}
ok('a three-stop day was set up', !!DRIVER && IDS.every(Boolean), { DRIVER, IDS });

const chrome = await Chrome.launch('tests/browser/artifacts');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function openOperator() {
  await chrome.goto(API + '/operator/');
  await wait(1800);
  return chrome.eval(`(function(){
    var pc = document.getElementById('pinCard');
    if (pc && !pc.hidden) {
      document.getElementById('pinInput').value = '3131';
      document.getElementById('pinBtn').click();
      return new Promise(function(r){ setTimeout(function(){ r('PIN'); }, 2200); });
    }
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) {
      var toggle = document.getElementById('bootstrapToggle');
      if (toggle) toggle.click();
      document.getElementById('deviceLabel').value = 'PinUI ' + Date.now();
      document.getElementById('newPin').value = '3131';
      document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){ setTimeout(function(){ r('ENROLLED'); }, 3200); });
    }
    return 'ALREADY_OPEN'; })()`);
}

async function openDay(date) {
  const tab = await chrome.eval(`(function(){
    var s = document.querySelector('[data-act="stage-go"]');
    if (s) { s.click(); return 'OK'; }
    var home = document.querySelector('.tab[data-screen="today"]');
    if (!home) return 'NO_TAB';
    home.click(); return 'WENT_HOME'; })()`);
  if (tab === 'WENT_HOME') {
    await wait(2600);
    const second = await chrome.eval(`(function(){
      var s = document.querySelector('[data-act="stage-go"]');
      if (!s) return 'NO_STAGE_CARD';
      s.click(); return 'OK'; })()`);
    if (second !== 'OK') return second;
  } else if (tab !== 'OK') return tab;
  await wait(1800);
  const set = await chrome.eval(`(function(){
    var d = document.getElementById('routeDate');
    if (!d) return 'NO_DATE';
    d.value = ${JSON.stringify(date)};
    d.dispatchEvent(new Event('change'));
    return 'OK'; })()`);
  await wait(4500);
  return set;
}

/* PUT THE THING BEING PROVEN IN THE FRAME.

   The first run's screenshots showed the day's availability card and the
   roster: the plan, with its PINNED FIRST label, was below the fold. The DOM
   assertions were right and the pictures proved nothing, so each screenshot now
   scrolls the pin controls — or the plan card, when there are none — to the top
   of the viewport first. */
const framePins = () => chrome.eval(`(function(){
  var t = document.querySelector('[data-act="pin-reset"]') ||
          Array.prototype.find.call(document.querySelectorAll('.pill'),
            function (p) { return /PINNED FIRST/.test(p.textContent); }) ||
          document.querySelector('[data-act="pin-first"]') ||
          document.getElementById('planCard');
  if (!t) return 'NOTHING_TO_FRAME';
  /* THE ELEMENT, NOT ITS CARD. Scrolling the enclosing card to the top framed
     the plan's warnings: the card is the whole plan, and the pin controls sit
     below them. Centring the control itself is what puts it in the picture. */
  t.scrollIntoView({ block: 'center' });
  return 'FRAMED'; })()`);

const planState = () => chrome.eval(`(function(){
  var card = document.getElementById('planCard') || document.body;
  var firsts = Array.prototype.map.call(card.querySelectorAll('[data-act="pin-first"]'),
    function (b) { return b.getAttribute('data-id'); });
  var pinnedPills = Array.prototype.filter.call(card.querySelectorAll('.pill'),
    function (p) { return /PINNED FIRST/.test(p.textContent); }).length;
  var reset = !!card.querySelector('[data-act="pin-reset"]');
  var summary = /Your route/.test(card.textContent);
  var firstRow = card.querySelector('.stoprow');
  var firstName = firstRow ? firstRow.textContent : '';
  var btn = card.querySelector('[data-act="pin-first"]');
  var r = btn ? btn.getBoundingClientRect() : null;
  return { firsts: firsts, pinnedPills: pinnedPills, reset: reset, summary: summary,
           firstRowText: firstName.slice(0, 80),
           btnHeight: r ? Math.round(r.height) : null,
           overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
})()`);

try {
  const entered = await openOperator();
  ok('the Operator app opens', ['PIN', 'ENROLLED', 'ALREADY_OPEN'].includes(entered), { entered });
  await chrome.setViewport(390, 844);
  eq('the day for this run opens', await openDay(DATE), 'OK');

  console.log('\n== the suggested order, with a way to change it ==');
  const before = await planState();
  ok('stops that are not first offer MAKE FIRST', before.firsts.length >= 1, before);
  eq('nothing is pinned yet', before.pinnedPills, 0);
  ok('there is nothing to reset yet', !before.reset, before);
  /* A thumb, in a barn, with gloves: Apple's floor. */
  ok('MAKE FIRST is big enough to tap', before.btnHeight !== null && before.btnHeight >= 44,
     { height: before.btnHeight });
  eq('the pin controls are in frame for pin-1-suggested-390', await framePins(), 'FRAMED');
  await wait(400);
  await chrome.screenshot('pin-1-suggested-390');

  console.log('\n== Lyle puts the last one first ==');
  const target = before.firsts[before.firsts.length - 1];
  await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="pin-first"][data-id="${target}"]');
    if (b) b.click(); return 1; })()`);
  await wait(5000);
  const after = await planState();
  eq('one delivery is now marked PINNED FIRST', after.pinnedPills, 1);
  ok('the screen says this is his route now', after.summary, after);
  ok('and offers a way back to HSF’s suggestion', after.reset, after);
  const server = await api('/api/operator/plan?date=' + DATE);
  const mine = ((server.data && server.data.plan && server.data.plan.assignments) || [])
    .find((a) => a.driver_id === DRIVER);
  eq('the plan the server will approve has it first', mine && mine.stops[0].order_id, target);
  eq('the pin controls are in frame for pin-2-pinned-390', await framePins(), 'FRAMED');
  await wait(400);
  await chrome.screenshot('pin-2-pinned-390');

  await chrome.setViewport(320, 640);
  await wait(900);
  const narrow = await planState();
  ok('nothing scrolls sideways at 320', narrow.overflow <= 1, { overflow: narrow.overflow });
  eq('the pin controls are in frame for pin-3-pinned-320', await framePins(), 'FRAMED');
  await wait(400);
  await chrome.screenshot('pin-3-pinned-320');
  await chrome.setViewport(390, 844);
  await wait(600);

  console.log('\n== RESET takes him back ==');
  await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="pin-reset"]');
    if (b) b.click(); return 1; })()`);
  await wait(5000);
  const reset = await planState();
  eq('nothing is pinned any more', reset.pinnedPills, 0);
  ok('and the reset control is gone', !reset.reset, reset);
  eq('the pin controls are in frame for pin-4-reset-390', await framePins(), 'FRAMED');
  await wait(400);
  await chrome.screenshot('pin-4-reset-390');
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.message || e)));
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
