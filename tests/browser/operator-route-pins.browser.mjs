/* MAKE FIRST, ON THE REAL SCREEN (5.0H.79F, migrated 5.0H.81D)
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
 * 5.0H.81D: the plan card (#planCard, `pin-first`, the PINNED FIRST pill, "Your
 * route") is gone. MAKE FIRST now lives in REVIEW, on the stop's own small menu
 * (tap the stop → `.ev--open [data-act="stop-first"]`), the consequence is the
 * `#reviewEdit` banner, and "Includes your changes · Back to HSF's plan" is
 * `#reviewTools p.rv-mine` + `[data-act="pin-reset"]`. Every claim the old
 * suite made about the screen is now also checked against the SERVER.
 *
 *     node tests/browser/operator-route-pins.browser.mjs */

import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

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

/* A DATE THIS RUN OWNS — proved empty by asking the server, not assumed. */
const stamp = Date.now();
const tail = String(stamp).slice(-4);
const [DATE] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 7916, count: 1 });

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
await api('/api/operator/availability', { body: { date: DATE, driver_id: DRIVER, response: 'YES',
  requested_start: '08:00', estimated_end: '17:00' } });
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
const js = (expr) => chrome.eval(expr);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
const click = (sel) => js(`(function(){var b=document.querySelector(${JSON.stringify(sel)});if(!b||b.disabled)return false;b.click();return true;})()`);
const serverOrder = async () => ((((await api('/api/operator/plan?date=' + DATE)).data || {}).plan || {}).assignments || [])
  .filter((a) => a.driver_id === DRIVER).flatMap((a) => a.stops.map((s) => s.order_id));
const serverPins = async () => (((await api('/api/operator/route-pins?date=' + DATE)).data || {}).pins || []);
const domOrder = () => js(`[].slice.call(document.querySelectorAll('.route[data-route=${JSON.stringify(DRIVER)}] .ev--stop')).map(function(r){return r.getAttribute('data-stop');})`);
const waitForDomOrder = (want) => waitFor(`JSON.stringify([].slice.call(document.querySelectorAll('.route[data-route=${JSON.stringify(DRIVER)}] .ev--stop')).map(function(r){return r.getAttribute('data-stop');}))===${JSON.stringify(JSON.stringify(want))}`, 30000);
const editDone = () => waitFor(`!document.querySelector('.rvedit--busy') && document.querySelector('.rvedit--ok, .rvedit--no, .rvedit--unknown')`, 60000);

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
  await waitFor(`document.getElementById('routeDate')`, 10000);
  const set = await chrome.eval(`(function(){
    var d = document.getElementById('routeDate');
    if (!d) return 'NO_DATE';
    d.value = ${JSON.stringify(date)};
    d.dispatchEvent(new Event('change'));
    return 'OK'; })()`);
  if (set !== 'OK') return set;
  /* 5.0H.81D: the day is open when the workspace offers the one plan. */
  return (await waitFor(`document.querySelector('#wsPlan [data-act="open-review"]')`, 30000)) ? 'OK' : 'NO_PLAN_ON_WORKSPACE';
}

/* PUT THE THING BEING PROVEN IN THE FRAME.

   The first run's screenshots showed the day's availability card and the
   roster: the plan, with its PINNED FIRST label, was below the fold. The DOM
   assertions were right and the pictures proved nothing, so each screenshot now
   scrolls the pin controls — or the route, when there are none — into view.
   5.0H.81D: the targets are the review's (open stop menu, BACK TO HSF'S PLAN,
   the consequence banner, the route). */
/* 5.0H.81D audit: the fallback chain always found the route and said FRAMED; each shot now names the control it is about, and its absence is NOT_FRAMED. */
const framePins = (sel) => chrome.eval(`(function(){
  var t = document.querySelector(${JSON.stringify(sel)});
  if (!t) return 'NOT_FRAMED';
  /* THE ELEMENT, NOT ITS CARD. Centring the control itself is what puts it in
     the picture. */
  t.scrollIntoView({ block: 'center' });
  return 'FRAMED'; })()`);

const screenState = () => chrome.eval(`(function(){
  var mine = document.querySelector('#reviewTools p.rv-mine');
  var btn = document.querySelector('.ev--open [data-act="stop-first"]');
  var r = btn ? btn.getBoundingClientRect() : null;
  var banner = document.querySelector('#reviewEdit .rvedit');
  return { mine: mine ? mine.textContent.replace(/\\s+/g, ' ').trim() : '',
           reset: !!document.querySelector('#reviewTools [data-act="pin-reset"]'),
           banner: banner ? banner.className + ' :: ' + banner.textContent.replace(/\\s+/g, ' ').trim() : '',
           bannerOk: !!document.querySelector('#reviewEdit .rvedit--ok'),
           bannerNo: !!document.querySelector('#reviewEdit .rvedit--no'),
           why: ((document.querySelector('#reviewEdit .rvedit-why') || {}).textContent || '').trim(),
           btnHeight: r ? Math.round(r.height) : null,
           overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
})()`);

try {
  const entered = await openOperator();
  ok('the Operator app opens', ['PIN', 'ENROLLED', 'ALREADY_OPEN'].includes(entered), { entered });
  await chrome.setViewport(390, 844);
  eq('the day for this run opens', await openDay(DATE), 'OK');

  console.log('\n== the suggested order, with a way to change it ==');
  const hsfOrder = await serverOrder();
  ok('HSF planned all three stops on the one driver', hsfOrder.length === 3 && IDS.every((id) => hsfOrder.includes(id)), hsfOrder);
  await click('#wsPlan [data-act="open-review"]');
  ok('REVIEW opens with the route', await waitFor(`document.querySelector('#reviewRoutes .route[data-route=${JSON.stringify(DRIVER)}] .ev--stop')`, 30000));
  ok('  and the screen shows HSF\'s order', await waitForDomOrder(hsfOrder), await domOrder());

  /* 5.0H.81D: "stops that are not first offer MAKE FIRST" — asserted on the stop's menu: the first stop's
     menu does NOT offer it, a later stop's does. */
  await click('[data-act="stop-open"][data-id="' + hsfOrder[0] + '"]');
  const firstOpened = await waitFor(`document.querySelector('.ev--open[data-stop=${JSON.stringify(hsfOrder[0])}] .ev-actions')`);
  ok('the first stop\'s menu opens', firstOpened);
  eq('  and the stop that is already first does not offer MAKE FIRST',
     await js(`document.querySelectorAll('.ev--open [data-act="stop-first"]').length`), 0);
  const target = hsfOrder[hsfOrder.length - 1];
  await click('[data-act="stop-open"][data-id="' + target + '"]');
  ok('stops that are not first offer MAKE FIRST',
     await waitFor(`document.querySelector('.ev--open[data-stop=${JSON.stringify(target)}] [data-act="stop-first"][data-id=${JSON.stringify(target)}]')`));

  const before = await screenState();
  /* 5.0H.81D: "nothing is pinned yet" (PINNED FIRST pill count) → the server holds no decision and the review does not say "Includes your changes". */
  eq('nothing is pinned yet (server decisions)', (await serverPins()).length, 0);
  ok('  and the screen does not claim changes', before.mine === '', before);
  ok('there is nothing to reset yet', !before.reset, before);
  /* A thumb, in a barn, with gloves: Apple's floor. */
  ok('MAKE FIRST is big enough to tap', before.btnHeight !== null && before.btnHeight >= 44,
     { height: before.btnHeight });
  eq('the pin controls are in frame for pin-1-suggested-390', await framePins('.ev--open [data-act="stop-first"]'), 'FRAMED');
  await wait(400);
  await chrome.screenshot('pin-1-suggested-390');

  console.log('\n== Lyle puts the last one first ==');
  await click('.ev--open [data-act="stop-first"]');
  ok('MAKE FIRST answers', await editDone());
  const after = await screenState();
  /* 5.0H.81D: the consequence banner replaces the silent re-render — it is either the change or a refusal with its reason. */
  /* 5.0H.81D audit: the ok class alone is not a consequence — it must say minutes or no real change. */
  ok('  with its consequence, or a refusal that says why',
     (after.bannerOk && /MIN|NO REAL CHANGE/.test(after.banner)) || (after.bannerNo && after.why.length > 0), after.banner);
  ok('  and this fixture is not one HSF should refuse', after.bannerOk, after.banner);
  const pins = await serverPins();
  /* 5.0H.81D: "one delivery is now marked PINNED FIRST" (pill) → the server has exactly one live decision, for that delivery. */
  eq('one delivery is now decided on the server', pins.length, 1);
  ok('  and it is that delivery, put first',
     pins.length === 1 && pins[0].order_id === target &&
       (pins[0].kind === 'FIRST' || (pins[0].kind === 'SEQUENCE' && Number(pins[0].seq_rank) === 0)), pins);
  eq('the plan the server will approve has it first', (await serverOrder())[0], target);
  const pinnedOrder = await serverOrder();
  ok('  and the screen shows the server\'s new order', await waitForDomOrder(pinnedOrder), await domOrder());
  /* 5.0H.81D: "the screen says this is his route now" ("Your route") → #reviewTools p.rv-mine "Includes your changes". */
  ok('the screen says this is his route now',
     await waitFor(`/Includes your changes/.test((document.querySelector('#reviewTools p.rv-mine')||{}).textContent||'')`, 30000),
     await screenState());
  ok('and offers a way back to HSF’s suggestion',
     await waitFor(`document.querySelector('#reviewTools p.rv-mine [data-act="pin-reset"]')`), await screenState());
  eq('the pin controls are in frame for pin-2-pinned-390', await framePins('#reviewTools [data-act="pin-reset"]'), 'FRAMED');
  await wait(400);
  await chrome.screenshot('pin-2-pinned-390');

  await chrome.setViewport(320, 640);
  await wait(900);
  const narrow = await screenState();
  ok('nothing scrolls sideways at 320', narrow.overflow <= 1, { overflow: narrow.overflow });
  eq('the pin controls are in frame for pin-3-pinned-320', await framePins('#reviewTools [data-act="pin-reset"]'), 'FRAMED');
  await wait(400);
  await chrome.screenshot('pin-3-pinned-320');
  await chrome.setViewport(390, 844);
  await wait(600);

  console.log('\n== RESET takes him back ==');
  await click('#reviewTools [data-act="pin-reset"]');
  ok('BACK TO HSF\'S PLAN answers', await waitFor(`!document.querySelector('#reviewTools p.rv-mine')`, 60000), await screenState());
  const reset = await screenState();
  /* 5.0H.81D: "nothing is pinned any more" (pill count) → the server's decisions are cleared. */
  eq('nothing is pinned any more (server decisions)', (await serverPins()).length, 0);
  ok('and the reset control is gone', !reset.reset, reset);
  eq('  and the server\'s order is HSF\'s again', JSON.stringify(await serverOrder()), JSON.stringify(hsfOrder));
  ok('  and so is the screen\'s', await waitForDomOrder(hsfOrder), await domOrder());
  eq('the pin controls are in frame for pin-4-reset-390', await framePins('#reviewRoutes .route[data-route=' + JSON.stringify(DRIVER) + ']'), 'FRAMED');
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
