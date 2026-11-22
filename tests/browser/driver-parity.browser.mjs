/* THE OLD APP'S CONCEPTS, IN THE NEW DESIGN (driver-parity-1, Driver 4.24.0 / v84, owner 2026-10-20).
 *
 * The owner on the live redesign: "the layout is fine, but concepts and progressions from the old app must still
 * be there". His example: tapping Waze or Maps used to lead to the customer's arrival-time text, and every text a
 * customer gets promises "your driver will text you an exact arrival time when he leaves". This suite walks a real
 * phone (390 x 844) through one delivery against the dev server and proves each restored step, and that the
 * records the old flow wrote are written again:
 *   ETA      Drive there starts with "Text <name> your arrival time": open the map, type its time, the text says
 *            that time + 5 minutes, Text opens Messages with the words (sms: with the body, copied first), and
 *            "I sent it. Start driving" records ETA_SENT then STARTED_DRIVING. "I'm parked" is not offered before.
 *   CALL     a live estimate outside the promised window says "Call <name> instead".
 *   DOOR     knock and say who you are ("Hi Mr. Zzbrandt, I'm Jake with High School Firewood ...") before the agenda.
 *   SCROLL   the agenda and the moisture pages hold their scroll through a refresh, and the last point and the red
 *            button can both be seen at the bottom (the bottom padding is the bar's real height).
 *   MOIST    the moisture words say other companies sell unseasoned wood and that we test to guarantee ours.
 *   COUNT    the counter starts at 0, says "N of <expected>", counts one wheelbarrow at a time, and DELIVERED is sent.
 *   MATCH    the photo match against the official package photo.
 *   PHOTO    clean up, then one tap opens the camera; the after photo is recorded (PHOTO event, photo status).
 *   SHOW     showing the customer the result before payment.
 *   PAY      Venmo asks the name on the payment.
 *   REVIEW   "I asked" asks what happened; "they want the link texted" puts the link in the thank-you text.
 *   LAST     pull away first, then the thank-you text and FINISH THE STOP (COMPLETE, with photo_sent); the Done page
 *            offers the COMPLETE update for the owner.
 *   SHOWCUST "Show customer" on every stop page: the package photos and every code, each full screen on white with
 *            nothing to press; a tap closes it.
 *   NOT HOME the not-home path takes the after photo before the video.
 *   PRACTICE the typical practice is scored like the old one and ends on its result (score, what was missed,
 *            Practice again / Done), never Home.
 * Screenshots: parity-* (tests/browser/artifacts), copied to ~/Downloads/HSF_DRIVER_PARITY_SHOTS by hand.
 *
 *   node tests/browser/driver-parity.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { TICK_GEAR_JS } from './_gear.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { join } from 'node:path';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? J(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const dbFile = (globSync(join(process.cwd(), '.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite')) || []).find((f) => !/metadata/.test(f));
const sql = (q) => dbFile ? execFileSync('sqlite3', ['-cmd', '.timeout 10000', dbFile, q], { encoding: 'utf8' }).trim() : '';
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";

const stamp = Date.now();
const tail = String(stamp).slice(-4);
const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const render = (hash) => js(`(function(){ ${hash ? `location.hash = ${J(hash)};` : ''} HSFApp.render(); return 1; })()`);
const setToday = (d) => js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
  HSFBusinessDate.today = ${d ? `function (at) { return at === undefined || at === null ? ${J(d)} : window.__realToday(at); }` : 'window.__realToday'}; return 1; })()`);
const syncNow = async () => { await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return 1; }, function(){ return 0; }); })()`); await wait(1500); };
const screen = async () => JSON.parse(await js(`JSON.stringify((function(){
  var bar = document.getElementById('actionbar');
  var mains = Array.prototype.filter.call(document.querySelectorAll('#main .btn--primary, #actionbar .btn--primary'), function (b) { return b.offsetParent !== null; });
  return { hash: location.hash, h1: ((document.querySelector('#main h1') || {}).textContent || '').trim(),
    step: ((document.querySelector('#main .rd-step') || {}).textContent || '').trim(),
    main: mains.map(function (b) { return { label: b.innerText.replace(/\\s+/g, ' ').trim(), off: !!b.disabled, act: b.getAttribute('data-act') }; }),
    text: ((document.getElementById('main') || {}).innerText || '') + '\\n' + ((bar && !bar.hidden && bar.innerText) || ''),
    why: Array.prototype.map.call(document.querySelectorAll('#actionbar .rd-why'), function (p) { return p.textContent.trim(); }),
    show: !!document.querySelector('#main [data-show-customer]') }; })())`));
const mainLabel = (s) => (s.main[s.main.length - 1] || {}).label || '';
const noDash = (where, s) => ok(where + ': no em dash on the screen', s.text.indexOf('—') === -1, s.text.slice(0, 300));
const stopNow = (sid) => js(`JSON.stringify(HSFApp.stopById(${J(sid)}))`).then((x) => JSON.parse(x));
/* The camera, as the phone hands it back: a picked file on the hidden input, then its change event. */
const takePhoto = () => js(`(function(){ var inp = document.querySelector('.rd-cam-input'); if (!inp) return Promise.resolve('MISSING');
  var c = document.createElement('canvas'); c.width = 8; c.height = 8; c.getContext('2d').fillRect(0, 0, 8, 8);
  return new Promise(function (res) { c.toBlob(function (b) { var dt = new DataTransfer(); dt.items.add(new File([b], 'after.jpg', { type: 'image/jpeg' }));
    inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true })); res('OK'); }, 'image/jpeg'); }); })()`);
const SPY = `(function(){
  window.__sms = []; window.__clip = [];
  try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__clip.push(t); return Promise.resolve(); } } }); } catch (e) {}
  var loc = window.location, hs = Object.getOwnPropertyDescriptor(Location.prototype, 'href');
  try { Object.defineProperty(loc, 'href', { configurable: true, get: function () { return hs.get.call(loc); },
    set: function (v) { var s = String(v); if (s.indexOf('sms:') === 0) { window.__sms.push(s); return; } hs.set.call(loc, s); } }); } catch (e) {}
  return 1; })()`;
const showCustomerCheck = async (where) => {
  const s = await screen();
  ok(where + ': the Show customer button is on the page', s.show);
};

try {
  await chrome.setViewport(390, 844);
  const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 12020, count: 1 });
  const NAME = 'Harold Zzbrandt' + tail;
  const DRIVER = 'Jake Zzparity ' + tail;
  const dv = await api('/api/operator/drivers', { body: { display_name: DRIVER, phone: '(555) 019-' + tail,
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, token = dv.data.device_token;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'Parity fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES', requested_start: '06:45' } });
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'par-' + stamp, customer_name: NAME,
    phone: '(555) 0191-' + tail, address: '77 Invented Sawmill Rd, Dawsonville, GA 30534', service: 'STACKED', requested_date: DAY,
    payment_preference: 'VENMO', expected_home: 'YES', placement_access: 'By the back porch, left of the steps.',
    source_timestamp: new Date().toISOString(), items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  ok('the fixture order exists', o.status === 200 || o.status === 201, o.data);
  const offered = await api('/api/operator/plan?date=' + DAY);
  const sent = await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'par-' + stamp, assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })),
    objective: offered.data.plan.objective, engine: offered.data.plan.engine } });
  ok('the fixture day (' + DAY + ') is approved', sent.status === 200, sent.data);

  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ id: ${J(driverId)}, name: ${J(DRIVER)} })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2500);
  await setToday(DAY);
  await syncNow();
  await js(SPY);

  console.log('\n== Start today, then the next stop ==');
  await render('#/start'); await wait(1500);
  let s = await screen();
  /* barn-checkin-1 (Driver 4.46.0): on the route's own morning Start asks "At the barn?" first; he taps in, then the gear. */
  eq('  on the route morning Start asks "At the barn?" first', [s.h1, await click('#actionbar [data-act="barn-checkin"]')], ['At the barn?', 'OK']);
  await wait(900); await render('#/start'); await wait(700);
  s = await screen();
  ok('  Start today keeps the old start\'s other parts, quietly: the truck, the rest of the checklist, the start notice',
    /Truck:/.test(s.text) && /The rest of the checklist/.test(s.text) && /Starting away from the barn\?/.test(s.text) &&
    (await js(`document.querySelectorAll('[data-checklist] .rd-tick').length`)) >= 5, s.text.slice(0, 600));
  const startTicks = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('#main [data-gear="barn"] .rd-tick'), function (b) { return b.getAttribute('data-key'); }))`));
  for (const k of startTicks) { await click('#main [data-gear="barn"] .rd-tick[data-key="' + k + '"]'); await wait(900);
    /* wood-at-barn-1: the one-load day's "loaded" tick asks which wood is on the truck first; the approved wood answers. */
    if (await js(`!!document.querySelector('[data-act="load-wood"]')`)) { await click('[data-act="load-wood"].btn--primary'); await wait(900); } }
  await click('#actionbar [data-act="start-route-now"]'); await wait(2500);
  await render('#/home'); await wait(600);
  const sid = await js(`HSFApp.getShift().stops[0].id`);
  const sharedStop = await js(`HSFApp.getShift().stops[0].sharedStopId || ''`);
  await click('#actionbar [data-act="rd-go"]'); await wait(800);

  console.log('\n== ETA: drive there starts with the arrival-time text ==');
  s = await screen();
  eq('  Go opens the stop', s.hash, '#/stop/' + sid);
  eq('  "Text <first name> your arrival time"', s.h1, 'Text Harold your arrival time');
  ok('  Step 1 of 13 (drive, the wood, door, agenda, moisture, placement, count, photo match, photo, show, pay, review, thank-you)', /^Step 1 of 13$/.test(s.step), s.step);
  ok('  open the map first: Google Maps and Waze are here', /Google Maps/.test(s.text) && /Waze/.test(s.text));
  ok('  no "I\'m parked" before the text', !/I.m parked/.test(s.text));
  /* driver-walkthrough-fixes-1: a grey button names its action and says why in one line under it. */
  ok('  the red button waits for the map\'s time, and says so under it', mainLabel(s) === 'Text Harold' && s.main[s.main.length - 1].off &&
    s.why[0] === 'Tap the minutes your map shows first.', s);   /* driver-flow-next-1: one-tap minutes, the time box under them */
  let st = await stopNow(sid);
  ok('  nothing said yet: not driving, no ETA', !st.flow.startedDriving && !st.flow.etaTextSent);
  await showCustomerCheck('ETA');
  await chrome.screenshot('parity-01-eta-empty');
  /* The map says 10:30. */
  await js(`(function(){ var i = document.querySelector('input[data-bind="stop.${sid}.flow.mapsArrival"]'); i.value = '10:30'; i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
  await wait(600);
  s = await screen();
  ok('  "Harold will be told 10:35 AM" (5 minutes to spare)', /will be told 10:35 AM/.test(s.text), s.text.slice(0, 500));
  const etaText = await js(`(document.querySelector('textarea[data-bind="stop.${sid}.flow.prearrivalText"]') || {}).value || ''`);
  ok('  the prepared text: the greeting, the driver, the real time', /^Good morning, Mr\. Zzbrandt/.test(etaText) && /This is Jake Zzparity/.test(etaText) && /10:35 AM/.test(etaText) && etaText.indexOf('—') === -1, etaText);
  eq('  the red button: Text Harold', mainLabel(s), 'Text Harold');
  noDash('ETA', s);
  await chrome.screenshot('parity-02-eta-text');
  await click('#actionbar [data-act="rd-eta-text"]'); await wait(900);
  const smsUrl = await js(`(window.__sms || [])[0] || (HSFApp.lastSmsUrl ? HSFApp.lastSmsUrl() : '') || ''`);
  ok('  Text copies the words first, then opens Messages to them with the words filled in', (await js(`(window.__clip || []).length`)) > 0 &&
    /^sms:\d{10,11}[?&]body=/.test(smsUrl) && decodeURIComponent(smsUrl.split('body=')[1] || '') === etaText, smsUrl.slice(0, 120));
  s = await screen();
  eq('  then: I sent it. Start driving', mainLabel(s), 'I sent it. Start driving');
  await click('#actionbar [data-act="start-driving"]'); await wait(1200);
  st = await stopNow(sid);
  ok('  ETA_SENT and STARTED_DRIVING are recorded, in that order (the old rule)', st.flow.etaTextSent && st.flow.startedDriving && st.plannedEta === '10:35', st.flow);
  s = await screen();
  eq('  then the drive page: Drive to <name>', s.h1, 'Drive to ' + NAME);
  ok('  it says what Harold was told', /Harold was told about 10:35 AM/.test(s.text), s.text.slice(0, 300));
  eq('  and I\'m parked', mainLabel(s), 'I’m parked');
  await chrome.screenshot('parity-03-drive');
  if (sharedStop) {
    await wait(2500);
    const order = sql(`SELECT group_concat(event_type, ',') FROM (SELECT event_type FROM completion_events WHERE route_stop_id = ${lit(sharedStop)} AND event_type IN ('ETA_SENT','STARTED_DRIVING') ORDER BY server_received_at, rowid)`);
    eq('  the server has ETA_SENT then STARTED_DRIVING', order, 'ETA_SENT,STARTED_DRIVING');
  }

  console.log('\n== CALL: a promise at risk ==');
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.promiseOpenMin = 540; s.promiseCloseMin = 600; s.promiseKind = 'WINDOW'; s.serviceMinutes = 30;
    s.flow.etaTextSent = false; s.flow.etaTextOpenedAt = null; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(500);
  s = await screen();
  ok('  a live time past the promised window says Call Harold instead', /Call Harold instead/.test(s.text) && /promised Between 9:00 AM and 10:00 AM/.test(s.text), s.text.slice(0, 600));
  await chrome.screenshot('parity-04-call-instead');
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.promiseOpenMin = null; s.promiseCloseMin = null; s.flow.etaTextSent = true; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(400);
  await click('#actionbar [data-act="rd-parked"]'); await wait(800);

  /* price-calc-1: the order has no wood, so it is SECONDARY (owner 11/8) and the truck went out with secondary wood. */
  console.log('\n== WOOD: which wood he is stacking (wood-early-1, owner 2026-10-26) ==');
  s = await screen();
  eq('  Which wood are you stacking?', s.h1, 'Which wood are you stacking?');
  ok('  Step 2 of 13, the truck\'s wood lit, with the call hint', /^Step 2 of 13$/.test(s.step) && /Your truck has secondary wood\./.test(s.text) &&
    /Not sure which wood\? Call/.test(s.text), s.text.slice(0, 400));
  noDash('WOOD', s);
  await click('[data-act="rd-wood-door"].btn--primary'); await wait(600);

  console.log('\n== DOOR: knock and say who you are ==');
  s = await screen();
  eq('  Walk to the door', s.h1, 'Walk to the door');
  /* Owner round 2: the one agenda statement, big, before he walks up (the owner's door agenda). */
  ok('  knock, say who you are, then the agenda statement, big', /Knock, say who you are/.test(s.text) &&
    /In order to make the best use of your time/.test(await js(`(document.querySelector('[data-agenda-statement]') || {}).textContent || ''`)), s.text.slice(0, 400));
  ok('  "Harold isn\'t here" is the way to the not-home pages', /Harold isn.t here/.test(s.text));
  eq('  Harold answered', mainLabel(s), 'Harold answered');
  noDash('DOOR', s);
  await chrome.screenshot('parity-05-door');
  await click('#actionbar [data-act="flow-present"][data-v="yes"]'); await wait(600);

  console.log('\n== AGENDA: one question (owner round 2) ==');
  s = await screen();
  eq('  then the agenda question', s.h1, 'Did you say it?');
  const scrollCheck = async (where) => {
    await js(`window.scrollTo(0, document.documentElement.scrollHeight)`); await wait(300);
    const before = await js(`window.pageYOffset`);
    /* A refresh tick: the same re-render a background sync, the location ping or a saved tick causes. */
    await js(`HSFApp.render()`); await wait(400);
    await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return 1; }, function(){ return 0; }); })()`); await wait(1500);
    const after = await js(`window.pageYOffset`);
    ok(where + ': scrolled to the bottom (' + before + 'px), it stays there through a refresh (' + after + 'px)', before > 0 && Math.abs(after - before) <= 2, { before, after });
    const vis = JSON.parse(await js(`JSON.stringify((function(){ var bar = document.getElementById('actionbar').getBoundingClientRect();
      var items = document.querySelectorAll('#main .rd-tick, #main .rd-say'); var last = items[items.length - 1].getBoundingClientRect();
      var red = document.querySelector('#actionbar .btn--primary').getBoundingClientRect();
      return { lastBottom: Math.round(last.bottom), barTop: Math.round(bar.top), redBottom: Math.round(red.bottom), vh: window.innerHeight }; })())`));
    ok(where + ': the last point ends above the bar, and the red button is on screen', vis.lastBottom <= vis.barTop && vis.redBottom <= vis.vh, vis);
  };
  await click('#actionbar [data-act="agenda-said"][data-v="yes"]'); await wait(500);
  eq('  Yes: recorded', await js(`HSFApp.stopById(${J(sid)}).flow.agendaSaid`), 'YES');

  console.log('\n== MOIST: the moisture words ==');
  s = await screen();
  eq('  Let them test the wood', s.h1, 'Let them test the wood');
  ok('  other companies sell unseasoned wood; we test so we can guarantee ours', /A lot of firewood companies sell wood that is not seasoned/.test(s.text) &&
    /so we can guarantee our wood is seasoned/.test(s.text) && /use the moisture meter yourself so you can see the reading/.test(s.text), s.text.slice(0, 700));
  /* The bar the owner saw on both pages (4.23 agenda and moisture): a text button over the red one. With an iPhone's
     34px home-indicator area it is taller than the old fixed 160px bottom padding, so the last lines sat under it and
     the end of the page bounced back up. Placement, with one button, was not affected, which matches the report. */
  await scrollCheck('moisture');
  await js(`document.documentElement.style.setProperty('--safe-b', '34px')`); await js(`HSFApp.render()`); await wait(300);
  /* Measured on the iPhone-sized safe area (before round 2 the agenda page had set it already by this point). */
  const barH = await js(`Math.round(document.getElementById('actionbar').getBoundingClientRect().height)`);
  ok('  the cause, measured: this two-button bar is ' + barH + 'px on an iPhone-sized safe area, taller than the old fixed 160px padding', barH > 160, barH);
  await scrollCheck('moisture on an iPhone-sized safe area');
  await js(`document.documentElement.style.fontSize = '125%'`); await js(`HSFApp.render()`); await wait(300);
  await scrollCheck('moisture at large text');
  await js(`document.documentElement.style.fontSize = ''`); await js(`HSFApp.render()`); await wait(300);
  await chrome.screenshot('parity-07-moisture');
  await click('#actionbar .btn--primary[data-act="rd-moisture"]'); await wait(500);
  s = await screen();
  eq('  then placement', s.h1, 'Put the wood where Harold showed you');
  await click('#actionbar [data-act="rd-placement"]'); await wait(500);

  console.log('\n== COUNT: from 0, one wheelbarrow at a time ==');
  s = await screen();
  eq('  Stack and count', s.h1, 'Stack and count');
  const target = Number(await js(`(document.querySelector('[data-of="0"]') || {}).textContent.split(' of ')[1]`));
  eq('  the counter starts at 0', await js(`Number(document.querySelector('.rd-counter input').value)`), 0);
  ok('  "0 of ' + target + '"', target > 0 && await js(`(document.querySelector('[data-of="0"]') || {}).textContent === '0 of ${target}'`));
  ok('  nothing counted: the red button waits, and says why', mainLabel(s) === '0 stacked' && s.main[s.main.length - 1].off &&
    s.why[0] === 'Count what you stack first.', s);
  const first = Math.floor(target / 2), second = target - first;
  for (const n of [first, second]) {
    await js(`(function(){ var i = document.getElementById('rdload-${sid}-0'); i.value = '${n}'; return 1; })()`);
    await click('[data-act="rd-count-load"]'); await wait(400);
  }
  s = await screen();
  ok('  two wheelbarrows: "' + target + ' of ' + target + '", and the loads are listed', await js(`(document.querySelector('[data-of="0"]') || {}).textContent === '${target} of ${target}'`) &&
    new RegExp('Loads: ' + first + ' \\+ ' + second).test(s.text), s.text.slice(0, 400));
  await click('[data-act="rd-count-adj"][data-n="1"]'); await wait(300);
  eq('  plus one counts up from there, never back to 0', await js(`Number(document.querySelector('.rd-counter input').value)`), target + 1);
  await click('[data-act="rd-count-adj"][data-n="-1"]'); await wait(300);
  await chrome.screenshot('parity-08-count');
  await click('#actionbar [data-act="rd-count-done"]'); await wait(900);
  st = await stopNow(sid);
  ok('  the count is recorded as its two loads, delivered and neat, DELIVERED sent', J(st.flow.loads[0]) === J([first, second]) && st.flow.checks.delivered && !!st.flow.deliveredRecordedAt, st.flow.loads);

  console.log('\n== MATCH: the official photo ==');
  s = await screen();
  eq('  Does it look like the photo?', s.h1, 'Does it look like the photo?');
  ok('  the official Sophomore photo is on the page', await js(`!!document.querySelector('#main img[alt="Official Sophomore package reference photo"]')`));
  eq('  It matches the Sophomore photo', mainLabel(s), 'It matches the Sophomore photo');
  await chrome.screenshot('parity-09-photo-match');
  await click('#actionbar [data-act="visual-set"][data-v="MATCHES"]'); await wait(600);

  console.log('\n== PHOTO: clean up, then one tap opens the camera, and the photo saves itself to HSF ==');
  s = await screen();
  /* price-photo-1 (owner 2026-11-09): "Take stack photo", saved to HSF by itself; nothing to send. */
  eq('  Clean up, then take the stack photo', s.h1, 'Clean up, then take the stack photo');
  ok('  the camera waits for the cleanup, and says so', mainLabel(s) === 'Take stack photo' && s.main[s.main.length - 1].off &&
    s.why[0] === 'Tick “I cleaned up” first.', s);
  ok('  and says the photo saves itself', /It saves to HSF by itself\. You never have to send it\./.test(s.text), s.text.slice(0, 400));
  await click('[data-key="cleanup"]'); await wait(400);
  s = await screen();
  ok('  cleaned up: the red button opens the camera', mainLabel(s) === 'Take stack photo' &&
    await js(`!!document.querySelector('#actionbar label.rd-cam input[type="file"][accept="image/*"][capture="environment"]')`), s.main);
  await chrome.screenshot('parity-10-photo-camera');
  eq('  the camera hands back a picture', await takePhoto(), 'OK'); await wait(900);
  s = await screen();
  st = await stopNow(sid);
  ok('  the photo is recorded and shown, with its own id for HSF', st.flow.checks.photo && !!st.flow.afterPhotoAt && /^sp-/.test(st.flow.stackPhotoId || '') &&
    await js(`!!document.querySelector('[data-after-photo] img')`), st.flow);
  ok('  a retake is one tap, and Next', /Retake the photo/.test(s.text) && mainLabel(s) === 'Next', s.main);
  ok('  no "I texted it": the page says Saving or Saved to HSF', !/I texted it/.test(s.text) && /(Saving|Saved) to HSF/.test(s.text), s.text.slice(0, 500));
  if (sharedStop) {
    /* HSF has it within a few seconds on a good connection; the stop then says so with no tap from the driver. */
    let saved = false;
    for (let t = 0; t < 20 && !saved; t++) { await wait(500); saved = (await stopNow(sid)).flow.photoSent === true; }
    ok('  HSF has it: the stop is marked sent by itself', saved);
    await render(); await wait(400);
    s = await screen();
    ok('  the page says Saved to HSF, nothing to send', /Saved to HSF\. Bray and Mr. Ashcroft can see it\. Nothing to send\./.test(s.text), s.text.slice(0, 500));
    const row = sql(`SELECT kind || ':' || content_type || ':' || (bytes > 0) || ':' || (client_photo_id = ${lit((await stopNow(sid)).flow.stackPhotoId)}) FROM photo_assets WHERE route_stop_id = ${lit(sharedStop)}`);
    eq('  one STACK photo on the server for this stop, the phone\'s own id', row, 'STACK:image/jpeg:1:1');
    await wait(2000);
    const ph = sql(`SELECT group_concat(json_extract(event_payload_json, '$.kind') || ':' || json_extract(event_payload_json, '$.sent_to_owner') || ':' || COALESCE(json_extract(event_payload_json, '$.stored'), ''), ',') FROM completion_events WHERE route_stop_id = ${lit(sharedStop)} AND event_type = 'PHOTO'`);
    ok('  the server holds the PHOTO records (taken QUEUED, then sent, stored HSF)', /AFTER:0:QUEUED/.test(ph) && /AFTER:1:HSF/.test(ph), ph);
  } else {
    await click('[data-act="rd-photo-sent"]'); await wait(600);
    st = await stopNow(sid);
    ok('  "I texted it to the owner" records it sent', st.flow.photoSent === true);
  }
  await chrome.screenshot('parity-11-photo-taken');
  await click('#actionbar [data-act="step-next"]'); await wait(500);

  console.log('\n== SHOW: the result before the money ==');
  s = await screen();
  eq('  Show Harold the finished wood', s.h1, 'Show Harold the finished wood');
  ok('  one true thing beyond the job; the wrong-or-short way in', /one true thing you did beyond the job/.test(s.text) && /says it looks wrong or short/.test(s.text));
  await chrome.screenshot('parity-12-show-result');
  await click('#actionbar [data-act="rd-shown"]'); await wait(500);

  console.log('\n== PAY: Venmo asks the name on the payment ==');
  s = await screen();
  ok('  Harold owes', /Harold owes/.test(s.text));
  await click('.rd-choice[data-v="VENMO"]'); await wait(400);
  ok('  the name on the Venmo payment is asked', await js(`!!document.querySelector('input[data-bind="stop.${sid}.result.payerName"]')`));
  await js(`(function(){ var i = document.querySelector('input[data-bind="stop.${sid}.result.payerName"]'); i.value = 'Harold Z'; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await chrome.screenshot('parity-13-payment');
  await click('#actionbar [data-act="step-next"]'); await wait(700);
  st = await stopNow(sid);
  ok('  PAYMENT recorded, with the payer name kept', !!st.flow.paymentRecordedAt && st.result.payMethod === 'VENMO' && st.result.payerName === 'Harold Z', st.result);

  console.log('\n== REVIEW: what happened after asking ==');
  s = await screen();
  eq('  Ask for a review', s.h1, 'Ask for a review');
  ok('  I didn\'t ask / I asked', /I didn.t ask/.test(s.text) && mainLabel(s) === 'I asked');
  await click('#actionbar .btn--primary[data-act="rd-review"]'); await wait(500);
  s = await screen();
  eq('  I asked: what happened?', s.h1, 'What happened when you asked?');
  ok('  scanned / wants the link texted / did not say yes', /They scanned the code/.test(s.text) && /They want the link texted/.test(s.text) && /They didn.t say yes/.test(s.text));
  ok('  and the stop is not finished by "I asked" alone', (await stopNow(sid)).status === 'PENDING');
  await chrome.screenshot('parity-14-review-what-happened');
  await click('.rd-choice[data-act="review-agreed"][data-v="link"]'); await wait(600);
  st = await stopNow(sid);
  /* driver-fixes-2: a customer who said yes to the review is asked for referrals next (here: No). */
  /* Owner round 2: a referral is asked only of a customer who reviewed; wanting the link texted is not a review yet. */
  ok('  ASKED + NEEDS_LINK recorded, and no referral question (no review yet)', st.result.reviewOutcome === 'ASKED' && st.result.reviewDetail === 'NEEDS_LINK' &&
    st.flow.step === 'complete', st.result);
  ok('  No: on to the last page', (await stopNow(sid)).flow.step === 'complete');

  console.log('\n== LAST: pull away, thank them, finish ==');
  s = await screen();
  eq('  Pull away first', s.h1, 'Pull away first');
  eq('  I have pulled away and parked safely (the old words)', mainLabel(s), 'I have pulled away and parked safely');
  await chrome.screenshot('parity-15-pull-away');
  await click('#actionbar [data-act="flow-pulledaway"]'); await wait(500);
  s = await screen();
  eq('  Text Harold thank you', s.h1, 'Text Harold thank you');
  const thanks = await js(`(document.querySelector('textarea[data-bind="stop.${sid}.flow.thankYouText"]') || {}).value || ''`);
  const link = await js(`(JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}').reviewLink) || ''`);
  ok('  the thank-you text, with the review link they asked for', /^Thank you, Mr\. Zzbrandt/.test(thanks) && /Here is the link:\n\n\S+$/.test(thanks) && (!link || thanks.endsWith('\n\n' + link)), thanks);
  ok('  "Anything the owner should know?"', /Anything the owner should know\?/.test(s.text));
  eq('  one red button: Finish the stop', mainLabel(s), 'Finish the stop');
  noDash('LAST', s);
  await chrome.screenshot('parity-16-thank-you');
  await js(`window.__sms = []`);
  await click('#actionbar [data-act="rd-thanks-text"]'); await wait(800);
  const thanksSms = await js(`(window.__sms || [])[0] || (HSFApp.lastSmsUrl ? HSFApp.lastSmsUrl() : '') || ''`);
  ok('  Text Harold thank you opens Messages with the words', /body=Thank%20you/.test(thanksSms), thanksSms.slice(0, 120));
  await click('[data-key="thankYouSent"]'); await wait(400);
  await click('#actionbar [data-act="finish-stop"]'); await wait(1500);
  st = await stopNow(sid);
  ok('  FINISH THE STOP: COMPLETE, the completion time', st.status === 'COMPLETE' && !!st.result.completedAt && st.flow.thankYouSent, { status: st.status });
  s = await screen();
  eq('  the Done page', s.hash, '#/done/' + sid);
  ok('  "Send the owner the stop update" (the COMPLETE update, from the Outbox)', /Send the owner the stop update/.test(s.text), s.text);
  await chrome.screenshot('parity-17-done');
  if (sharedStop) {
    await wait(2500);
    const c = sql(`SELECT json_extract(event_payload_json, '$.photo_sent') FROM completion_events WHERE route_stop_id = ${lit(sharedStop)} AND event_type = 'COMPLETE' LIMIT 1`);
    eq('  the server\'s COMPLETE says the photo was sent', c, '1');
    const rv = sql(`SELECT json_extract(event_payload_json, '$.outcome') || '|' || json_extract(event_payload_json, '$.detail') FROM completion_events WHERE route_stop_id = ${lit(sharedStop)} AND event_type = 'REVIEW_STATUS' LIMIT 1`);
    eq('  and REVIEW_STATUS says asked, link wanted', rv, 'ASKED|NEEDS_LINK');
  }

  console.log('\n== SHOWCUST: the customer\'s materials ==');
  /* (The payment page has no Show customer chip any more: its code screen is the customer's. Opened from Show the result.) */
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.status = 'PENDING'; s.flow.step = 'final'; HSFApp.saveShift(); location.hash = '#/stop/${sid}'; HSFApp.render(); return 1; })()`); await wait(500);
  await click('#main [data-show-customer]'); await wait(500);
  const mats = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-materials] [data-show-material]'), function (b) { return b.getAttribute('data-show-material'); }))`));
  eq('  their order, every package photo and every code', mats, ['order', 'pkg-FRESHMAN', 'pkg-SOPHOMORE', 'pkg-JUNIOR', 'qr-review', 'qr-venmo', 'qr-zelle']);
  await chrome.screenshot('parity-18-show-customer-list');
  await click('[data-show-material="qr-review"]'); await wait(500);
  const view = JSON.parse(await js(`JSON.stringify((function(){ var z = document.getElementById('zoomView'); var cs = getComputedStyle(z);
    var buttons = Array.prototype.filter.call(z.querySelectorAll('button'), function (b) { return b.offsetParent !== null; }).length;
    return { open: !z.hidden, bg: cs.backgroundColor, img: !!z.querySelector('img'), cap: (z.querySelector('.zoom-cap') || {}).textContent || '', buttons: buttons,
      imgW: Math.round(z.querySelector('img').getBoundingClientRect().width), vw: window.innerWidth }; })())`));
  ok('  a code fills the screen on pure white, with only the picture and its caption (no buttons)', view.open && view.bg === 'rgb(255, 255, 255)' && view.img &&
    view.cap === 'SCAN TO LEAVE A GOOGLE REVIEW' && view.buttons === 0 && view.imgW >= view.vw - 40, view);
  await chrome.screenshot('parity-19-show-customer-qr');
  await click('#zoomView'); await wait(400);
  ok('  a tap anywhere closes it', await js(`document.getElementById('zoomView').hidden === true`));
  await click('#main [data-show-customer]'); await wait(400);
  await click('[data-show-material="pkg-SOPHOMORE"]'); await wait(400);
  ok('  a package photo opens the same way', await js(`!document.getElementById('zoomView').hidden && /SOPHOMORE/.test(document.querySelector('#zoomView .zoom-cap').textContent)`));
  await chrome.screenshot('parity-20-show-customer-package');
  await click('#zoomView'); await wait(300);
  for (const step of ['navigate', 'door', 'agenda', 'moisture', 'placement', 'count', 'photomatch', 'photo', 'final', 'review', 'complete']) {
    await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.flow.step = ${J(step)}; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(150);
    await showCustomerCheck('  ' + step);
  }

  console.log('\n== NOT HOME: the after photo comes before the video ==');
  /* (driver-fixes-2: the referral answer given above is set aside, so this is a not-home customer with no review on file.) */
  const seqAbsent = await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); var ra = s.flow.referralAnswer; s.flow.referralAnswer = null; s.flow.present = false;
    var seq = HSFApp.stepSequenceForTest ? HSFApp.stepSequenceForTest(s) : null; s.flow.present = true; s.flow.referralAnswer = ra; return JSON.stringify(seq); })()`);
  /* wood-early-1: the wood he is stacking is asked right after parking, home or not. */
  eq('  drive, the wood, not home, count, photo match, after photo, video, payment, review, thank-you', JSON.parse(seqAbsent),
    ['navigate', 'wood', 'absent', 'count', 'photomatch', 'photo', 'video', 'payment', 'review', 'complete']);
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.status = 'COMPLETE'; HSFApp.saveShift(); return 1; })()`);

  console.log('\n== PRACTICE: scored, and the result comes first ==');
  await setToday(null);
  await js(TICK_GEAR_JS);
  await render('#/practice'); await wait(700);
  await click('[data-act="practice-start"][data-scenario="typical"]'); await wait(800);
  s = await screen();
  eq('  practice starts on the arrival-time text', s.h1, 'Text Sam your arrival time');
  /* practice-eta-1: Practice shows the on-my-way text at once (a sample map time) and requires it before I'm parked. */
  const pEta = JSON.parse(await js(`JSON.stringify((function(){ var t = document.querySelector('textarea[data-bind$=".flow.prearrivalText"]');
    return { text: t ? t.value : '', practiceLine: !!document.querySelector('[data-practice-time]') }; })())`));
  ok('  Practice shows the on-my-way text at once, with the sample map time', /I am headed your way now and expect to arrive around \d{1,2}:\d{2} (AM|PM)\./.test(pEta.text) && pEta.practiceLine, pEta);
  await js(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act', 'rd-parked'); b.setAttribute('data-id', HSFApp.getShift().stops[0].id); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  await wait(400);
  ok('  and I\'m parked is refused until the text is sent, in Practice too', await js(`!HSFApp.getShift().stops[0].flow.parked`));
  /* Finish it quickly, as a driver who skipped most of it would. */
  await js(`(function(){ var st = HSFApp.getShift().stops[0]; st.flow.step = 'complete'; st.flow.pulledAway = true; st.result.payMethod = 'CASH'; st.result.amountCollected = st.amountDue; st.result.reviewOutcome = 'ALREADY REVIEWED';
    HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(500);
  await click('#actionbar [data-act="finish-stop"]'); await wait(1200);
  s = await screen();
  eq('  finishing practice shows the result, not Home', s.hash, '#/presult');
  ok('  the score, "N of M"', /^\d+ of \d+$/.test(s.h1), s.h1);
  ok('  what was missed, listed (the ETA text first)', /What you missed/.test(s.text) && /sent the ETA text BEFORE driving/.test(s.text), s.text.slice(0, 500));
  ok('  Practice again / Done', mainLabel(s) === 'Practice again' && /Done/.test(s.text), s.main);
  await chrome.screenshot('parity-21-practice-result');
  await click('#actionbar [data-act="practice-exit"]'); await wait(600);
  eq('  Done leaves practice for Home', await js('location.hash'), '#/home');
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
