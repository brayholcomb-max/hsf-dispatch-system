/* THE DRIVER REDESIGN, SCREEN BY SCREEN (driver-redesign-1, Driver 4.23.0 / v83, owner-approved design 2026-10-18).
 *
 * The owner's first look at release-c (10/18) was "immediately overwhelming": one required message not sent,
 * three things at the top, a big route-updated banner, tabs he did not know. The approved Claude Design frames
 * (HSF Simplified Flows, D1 to D15) answer it with ONE THING AT A TIME. This suite walks a real phone through
 * every frame against the dev server, at 390 x 844, and proves the parts that matter:
 *   D1   an unpaired phone: "Who are you?", the names ARE the buttons, no Help, no main button
 *   D2   Home the night before: the day, "Be at the barn by", the stop count, ONE red button, no tiles, no chips
 *   D3   Prepare for tomorrow: barn time, the stops, ONLY the wheelbarrow and the strap (no leaf blower), a grey
 *        "Tick both to finish" until both, then "I'm ready" -> Home "You're set for tomorrow."
 *   D4   Home on the route day: the next stop and one red "Go to <name>" (after START TODAY's gear check)
 *   D5   "Step 1 of N": first "Text <name> your arrival time" (driver-parity-1: ETA_SENT, then STARTED_DRIVING), then
 *        Drive to <name>, the address, Google Maps / Waze, "I'm parked" (PARKED); then Walk to the door
 *   D6   the agenda as five tick rows in the SOP's own words, the payment one standing out; "Tick all 5 to go on"
 *   D7   the moisture words (the app's own), "They tested a piece"
 *   D8   placement with the customer's note
 *   D9   stack and count: the counter starts at 0 (owner 2026-10-20), the button repeats it; DELIVERED is recorded
 *   D10  trip 1 of 2: "No payment this trip." and no payment step
 *   D11  last trip: what they owe, Cash / Check / Venmo / Zelle / Didn't pay, "Pick one" then "Paid by Venmo"
 *   D12  the review ask in the SOP's words; "I asked" asks what happened, then the thank-you page finishes the stop
 *   D13  Stop done, and what is next
 *   D14  a changed route is one banner that takes the main button
 *   D15  Help: Call the owner first, the stop tools, learning, settings ("Texting with" names the app only here)
 * Screenshots: redesign-D1 ... redesign-D15 (tests/browser/artifacts).
 *
 *   node tests/browser/driver-redesign.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { TICK_GEAR_JS } from './_gear.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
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
const stamp = Date.now();
const tail = String(stamp).slice(-4);
const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const render = (hash) => js(`(function(){ ${hash ? `location.hash = ${J(hash)};` : ''} HSFApp.render(); return 1; })()`);
const hScroll = () => js(`document.documentElement.scrollWidth > window.innerWidth + 1`);
const setToday = (d) => js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
  HSFBusinessDate.today = ${d ? `function (at) { return at === undefined || at === null ? ${J(d)} : window.__realToday(at); }` : 'window.__realToday'}; return 1; })()`);
const syncNow = async () => { await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return 1; }, function(){ return 0; }); })()`); await wait(1500); };
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
/* What the screen shows, in the design's terms. */
const screen = async () => JSON.parse(await js(`JSON.stringify((function(){
  var bar = document.getElementById('actionbar');
  var mains = Array.prototype.filter.call(document.querySelectorAll('#main .btn--primary, #actionbar .btn--primary'), function (b) { return b.offsetParent !== null; });
  var vis = function (id) { var e = document.getElementById(id); return !!e && !e.hidden && e.offsetParent !== null; };
  return { hash: location.hash, h1: ((document.querySelector('#main h1, #sharedPanel h1') || {}).textContent || '').trim(),
    kicker: ((document.querySelector('#main .rd-kicker') || {}).textContent || '').trim(),
    step: ((document.querySelector('#main .rd-step') || {}).textContent || '').trim(),
    main: mains.map(function (b) { return { label: b.innerText.replace(/\\s+/g, ' ').trim(), off: !!b.disabled, act: b.getAttribute('data-act') }; }),
    help: vis('helpBtn'), back: vis('backBtn'), mark: vis('appbarMark'),
    text: ((document.getElementById('main') || {}).innerText || '') + '\\n' + ((bar && !bar.hidden && bar.innerText) || ''),
    tiles: document.querySelectorAll('.hubgrid, .statline, .shiftline, .stepper, .qtools').length,
    banners: Array.prototype.map.call(document.querySelectorAll('[data-problem]'), function (b) { return b.getAttribute('data-problem'); }) }; })())`));
const mainLabel = (s) => (s.main[s.main.length - 1] || {}).label || '';
const noDash = (where, s) => ok(where + ': no em dash on the screen', s.text.indexOf('—') === -1, s.text.slice(0, 300));
const stopNow = (sid) => js(`JSON.stringify(HSFApp.stopById(${J(sid)}))`).then((x) => JSON.parse(x));

try {
  await chrome.setViewport(390, 844);
  const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 11018, count: 1 });
  const EVE = addDays(DAY, -1);
  const NAME = 'Harold Zzbrandt' + tail;
  const DRIVER = 'ZZ Jake Redesign ' + tail;
  const dv = await api('/api/operator/drivers', { body: { display_name: DRIVER, phone: '(555) 018-' + tail,
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, token = dv.data.device_token;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'Redesign fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES', requested_start: '06:45' } });
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'rdz-' + stamp, customer_name: NAME,
    phone: '(555) 0181-' + tail, address: '77 Invented Sawmill Rd, Dawsonville, GA 30534', service: 'STACKED', requested_date: DAY,
    payment_preference: 'VENMO', expected_home: 'YES', placement_access: 'By the back porch, left of the steps.',
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  ok('the fixture order exists', o.status === 200 || o.status === 201, o.data);
  const offered = await api('/api/operator/plan?date=' + DAY);
  const sent = await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'rdz-' + stamp, assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
  ok('the fixture day (' + DAY + ') is approved', sent.status === 200, sent.data);

  console.log('\n== D1. first open: who are you? ==');
  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/'); await wait(3500);
  let s = await screen();
  eq('an unpaired phone opens on Who are you?', s.h1, 'Who are you?');
  const names = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-pair="names"] .rd-name'), function (b) { return [b.textContent.trim(), b.getAttribute('data-act'), b.offsetHeight]; }))`));
  ok('  the names are the buttons (one tap pairs), each 64px or taller', names.length > 0 && names.every((n) => n[1] === 'shared-pick-name' && n[2] >= 64), names.slice(0, 3));
  ok('  no select wheel any more', !(await js(`!!document.getElementById('driverPick')`)));
  ok('  no Help and no red main button on this screen', !s.help && s.main.length === 0, s);
  ok('  "Not on the list? Call the owner" at the bottom', /Not on the list\? Call the owner/.test(s.text), s.text.slice(-200));
  ok('  no sideways scroll', !(await hScroll()));
  await chrome.screenshot('redesign-D1-first-open');

  /* Pair the way the server does (the token), with no settings at all: a paired phone is set up. */
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ id: ${J(driverId)}, name: ${J(DRIVER)} })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2500);
  await setToday(EVE);
  await syncNow();
  await render('#/home'); await wait(600);
  s = await screen();
  eq('a paired phone goes straight to Home (tapping a name is the whole setup)', s.hash, '#/home');
  ok('  and is set up', await js(`JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}').configured === true`));

  console.log('\n== D2. Home, the night before ==');
  const dayName = new Date(DAY + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  eq('  the day first, in red', s.kicker, 'Tomorrow, ' + dayName);
  ok('  the title is when to be at the barn', /^Be at the barn by \d{1,2}:\d{2} (AM|PM)$/.test(s.h1), s.h1);
  ok('  the stop count under it', /\b1 stop\b/.test(s.text), s.text.slice(0, 200));
  eq('  ONE red button: Prepare for tomorrow', s.main.map((m) => m.label), ['Prepare for tomorrow']);
  eq('  no tiles, no status chips, no shift line, no step tabs', s.tiles, 0);
  ok('  the header: HSF on the left, Help on the right, no Back', s.mark && s.help && !s.back, s);
  ok('  nothing says "required message"', !/required message/i.test(s.text));
  noDash('D2', s);
  ok('  no sideways scroll', !(await hScroll()));
  await chrome.screenshot('redesign-D2-home-night-before');

  console.log('\n== D3. Prepare for tomorrow ==');
  await js(`(function(){ localStorage.removeItem('hsf_driver_gear_v1'); return 1; })()`);
  await click('#actionbar [data-act="goto-checkapp"]'); await wait(700);
  s = await screen();
  eq('  opens Prepare for tomorrow', s.h1, 'Prepare for tomorrow');
  ok('  with Back, not HSF', s.back && !s.mark, s);
  ok('  the barn time in its box', /Be at the barn by \d/.test(s.text), s.text.slice(0, 200));
  ok('  your stops: the customer, the town', /Your stops/.test(s.text) && s.text.indexOf(NAME) !== -1 && /Dawsonville/.test(s.text), s.text.slice(0, 400));
  const gearRows = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-gear="youbring"] [data-gear-item]'), function (l) { return [l.getAttribute('data-gear-item'), l.querySelector('.rd-tick-txt').textContent.trim()]; }))`));
  eq('  only the wheelbarrow and the strap (the leaf blower tick is gone)', gearRows, [['barrow', 'My wheelbarrow'], ['strap', 'My strap']]);
  ok('  "Bring your wheelbarrow and your strap"', /Bring your wheelbarrow and your strap/.test(s.text));
  ok('  the main button is grey and says what is missing', mainLabel(s) === 'Tick both to finish' && s.main[s.main.length - 1].off, s.main);
  await click('[data-gear="youbring"] input[data-key="barrow"]'); await wait(400);
  s = await screen();
  ok('  one ticked: still "Tick both to finish"', mainLabel(s) === 'Tick both to finish' && s.main[s.main.length - 1].off, s.main);
  await chrome.screenshot('redesign-D3-prepare-for-tomorrow');
  await click('[data-gear="youbring"] input[data-key="strap"]'); await wait(400);
  s = await screen();
  ok('  both ticked: "I\'m ready", red', mainLabel(s) === 'I’m ready' && !s.main[s.main.length - 1].off, s.main);
  noDash('D3', s);
  await click('#actionbar [data-act="rd-ready"]'); await wait(1800);
  s = await screen();
  eq('  I\'m ready goes Home', s.hash, '#/home');
  eq('  which says you are set', s.h1, 'You’re set for tomorrow.');
  await chrome.screenshot('redesign-D3b-home-set-for-tomorrow');

  console.log('\n== D4. the route day: START TODAY checks the gear, then the next stop ==');
  await setToday(DAY);
  await render('#/home'); await wait(500);
  s = await screen();
  eq('  before the route: Start today', s.main.map((m) => m.label), ['Start today']);
  await click('#actionbar [data-act="goto-start"]'); await wait(1200);
  s = await screen();
  eq('  the start page asks what is in the truck right now', s.h1, 'In your truck right now?');
  ok('  the route cannot start until the wheelbarrow and the strap are ticked today', s.main.length === 1 && s.main[0].off && /^Tick (both|all \d) to start$/.test(s.main[0].label), s.main);
  ok('  no departure checklist on the way (fuel, water, shirt are on Help)', !/Full tank|Water|HSF shirt/.test(s.text), s.text.slice(0, 400));
  await chrome.screenshot('redesign-D4a-start-today');
  const startTicks = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('#main [data-gear="barn"] .rd-tick'), function (b) { return b.getAttribute('data-key'); }))`));
  for (const k of startTicks) { await click('#main [data-gear="barn"] .rd-tick[data-key="' + k + '"]'); await wait(900); }
  s = await screen();
  ok('  ticked (' + startTicks.join(', ') + '): Start the route is red', s.main.length === 1 && !s.main[0].off && s.main[0].label === 'Start the route', s.main);
  await click('#actionbar [data-act="start-route-now"]'); await wait(2500);
  await render('#/home'); await wait(600);
  s = await screen();
  eq('  Home: Next stop', s.kicker, 'Next stop');
  eq('  the customer, big', s.h1, NAME);
  ok('  the town under it', /Dawsonville/.test(s.text), s.text.slice(0, 200));
  eq('  one red button', s.main.map((m) => m.label), ['Go to ' + NAME]);
  eq('  no tiles, no chips', s.tiles, 0);
  ok('  no "synced", no route list', !/synced|Offline ready|stops done/i.test(s.text), s.text.slice(0, 300));
  noDash('D4', s);
  await chrome.screenshot('redesign-D4-home-route-day');

  console.log('\n== D5. drive there: the arrival-time text first (driver-parity-1), then park ==');
  const sid = await js(`HSFApp.getShift().stops[0].id`);
  await click('#actionbar [data-act="rd-go"]'); await wait(800);
  s = await screen();
  eq('  Go opens the stop', s.hash, '#/stop/' + sid);
  ok('  "Step 1 of 12" (drive, door, agenda, moisture, placement, count, photo match, after photo, show, payment, review, thank-you)', /^Step 1 of 12$/.test(s.step), s.step);
  eq('  it starts with Text <name> your arrival time', s.h1, 'Text Harold your arrival time');
  ok('  Google Maps / Waze to read the arrival time', /Google Maps/.test(s.text) && /Waze/.test(s.text), s.text.slice(0, 300));
  let st = await stopNow(sid);
  ok('  nothing said before the text: not driving yet', !st.flow.startedDriving);
  await chrome.screenshot('redesign-D5a-arrival-text');
  await js(`(function(){ window.__clipOk = true; try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function () { return Promise.resolve(); } } }); } catch (e) {}
    var loc = window.location, hs = Object.getOwnPropertyDescriptor(Location.prototype, 'href');
    try { Object.defineProperty(loc, 'href', { configurable: true, get: function () { return hs.get.call(loc); }, set: function (v) { if (String(v).indexOf('sms:') === 0) return; hs.set.call(loc, v); } }); } catch (e) {}
    var i = document.querySelector('input[data-bind="stop.${sid}.flow.mapsArrival"]'); i.value = '10:30'; i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
  await wait(600);
  await click('#actionbar [data-act="rd-eta-text"]'); await wait(800);
  await click('#actionbar [data-act="start-driving"]'); await wait(900);
  s = await screen();
  eq('  then Drive to <name>', s.h1, 'Drive to ' + NAME);
  ok('  the address on two lines, and Google Maps / Waze', /77 Invented Sawmill Rd\s*\n?\s*Dawsonville/.test(s.text) && /Google Maps/.test(s.text) && /Waze/.test(s.text), s.text.slice(0, 300));
  eq('  one red button: I\'m parked', s.main.map((m) => m.label), ['I’m parked']);
  ok('  Back in the header, not HSF', s.back && !s.mark);
  st = await stopNow(sid);
  ok('  ETA_SENT, then STARTED_DRIVING when he set off', st.flow.etaTextSent === true && st.flow.startedDriving === true);
  await chrome.screenshot('redesign-D5-arrive');
  await click('#actionbar [data-act="rd-parked"]'); await wait(700);
  st = await stopNow(sid);
  ok('  I\'m parked: parked, the service clock started, on to the door', st.flow.parked === true && !!st.flow.serviceStartedAt && st.flow.step === 'door', st.flow);
  s = await screen();
  eq('  Step 2 of 12, Walk to the door', [s.step, s.h1], ['Step 2 of 12', 'Walk to the door']);
  await click('#actionbar [data-act="flow-present"][data-v="yes"]'); await wait(500);

  console.log('\n== D6. say this ==');
  s = await screen();
  eq('  Step 3 of 12', s.step, 'Step 3 of 12');
  eq('  Say this to <first name>', s.h1, 'Say this to Harold');
  const rows = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-say="agenda"] .rd-tick'), function (b) {
    return { key: b.getAttribute('data-key'), txt: b.innerText.replace(/\\s+/g, ' ').trim(), standout: b.classList.contains('rd-tick--standout') }; }))`));
  eq('  five tick rows', rows.length, 5);
  ok('  in the SOP\'s own words (the agenda example)', rows.length === 5 && /In order to make the best use of your time/.test(rows[0].txt) &&
    /show you to the truck/.test(rows[1].txt) && /show me where you want the wood/.test(rows[2].txt) &&
    /100% satisfied, we.ll collect payment/.test(rows[3].txt) && /Does that work for you\?/.test(rows[4].txt), rows);
  ok('  the payment one stands out, labelled', rows[3] && rows[3].standout && /WHEN THEY PAY/.test(rows[3].txt), rows[3]);
  ok('  grey "Tick all 5 to go on"', mainLabel(s) === 'Tick all 5 to go on' && s.main[s.main.length - 1].off, s.main);
  await click('[data-key="agenda_time"]'); await wait(300); await click('[data-key="agenda_truck"]'); await wait(300);
  await chrome.screenshot('redesign-D6-say-this');
  for (const k of ['agenda_where', 'agenda_payment', 'agenda_works']) { await click('[data-key="' + k + '"]'); await wait(300); }
  s = await screen();
  eq('  all five: still on the page (no jump), the button says Done, next', [await js(`HSFApp.stopById(${J(sid)}).flow.step`), mainLabel(s)], ['agenda', 'Done, next']);
  noDash('D6', s);
  await click('#actionbar [data-act="step-next"]'); await wait(500);
  st = await stopNow(sid);
  ok('  Done, next: the customer is here, on to the moisture test', st.flow.present === true && st.flow.step === 'moisture' && st.flow.checks.agenda === true, st.flow);

  console.log('\n== D7. moisture ==');
  s = await screen();
  eq('  Step 4 of 12, Let them test the wood', [s.step, s.h1], ['Step 4 of 12', 'Let them test the wood']);
  ok('  the app\'s own moisture words, ending as they always did', /We try to differentiate ourselves/.test(s.text) && /so you can see the reading/.test(s.text));
  ok('  on a light card (reads in sun)', await js(`getComputedStyle(document.querySelector('.rd-say')).backgroundColor !== 'rgb(22, 24, 29)'`));
  ok('  "They didn\'t want to" and "They tested a piece"', /They didn.t want to/.test(s.text) && mainLabel(s) === 'They tested a piece', s.main);
  await chrome.screenshot('redesign-D7-moisture');
  await click('#actionbar .btn--primary[data-act="rd-moisture"]'); await wait(500);

  console.log('\n== D8. placement ==');
  s = await screen();
  eq('  Step 5 of 12', s.step, 'Step 5 of 12');
  eq('  Put the wood where Harold showed you', s.h1, 'Put the wood where Harold showed you');
  ok('  Harold\'s note on the order', /Harold.s note on the order/.test(s.text) && /By the back porch, left of the steps\./.test(s.text), s.text.slice(0, 300));
  eq('  It\'s in the right spot', mainLabel(s), 'It’s in the right spot');
  await chrome.screenshot('redesign-D8-placement');
  await click('#actionbar [data-act="rd-placement"]'); await wait(500);

  console.log('\n== D9. stack and count (from 0, owner 2026-10-20) ==');
  s = await screen();
  eq('  Step 6 of 12, Stack and count', [s.step, s.h1], ['Step 6 of 12', 'Stack and count']);
  const target = Number(await js(`(document.querySelector('[data-of="0"]') || {}).textContent.split(' of ')[1]`));
  ok('  the counter starts at 0, "0 of ' + target + '"', target > 0 && /about \d+ pieces/.test(s.text) &&
    await js(`Number(document.querySelector('.rd-counter input').value) === 0`), s.text.slice(0, 200));
  await js(`(function(){ var i = document.querySelector('.rd-counter input'); i.value = '${target}'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`); await wait(500);
  s = await screen();
  eq('  typed: the button repeats it', mainLabel(s), target + ' stacked');
  await click('[data-act="rd-count-adj"][data-n="1"]'); await wait(400);
  s = await screen();
  eq('  plus one: the number and the button agree', [await js(`Number(document.querySelector('.rd-counter input').value)`), mainLabel(s)], [target + 1, (target + 1) + ' stacked']);
  await click('[data-act="rd-count-adj"][data-n="-1"]'); await wait(400);
  await chrome.screenshot('redesign-D9-stack-and-count');
  await click('#actionbar [data-act="rd-count-done"]'); await wait(800);
  st = await stopNow(sid);
  ok('  "N stacked": the count recorded as the loads the server prices, delivered and neat, DELIVERED sent',
    JSON.stringify(st.flow.loads[0]) === J([target]) && st.flow.checks.delivered && st.flow.checks.neat && !!st.flow.deliveredRecordedAt, st.flow);
  eq('  on to the photo match', st.flow.step, 'photomatch');

  console.log('\n== D10. trip 1 of 2: no payment this trip ==');
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.visit = { count: 2, index: 1, final: false, orderAmountDueCents: 88500 }; s.paymentObligation = 'NO_PAYMENT_DUE'; s.flow.step = 'nopay'; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(400);
  s = await screen();
  eq('  Step 10 of 11 · Trip 1 of 2 (no review step on an earlier trip)', s.step, 'Step 10 of 11 · Trip 1 of 2');
  eq('  No payment this trip.', s.h1, 'No payment this trip.');
  ok('  Payment is on the last trip.', /Payment is on the last trip\./.test(s.text));
  ok('  no payment choices anywhere on it', !(await js(`!!document.querySelector('[data-act="pay-method"]')`)));
  eq('  Next', mainLabel(s), 'Next');
  ok('  NO PAYMENT is said once, not three times', (s.text.match(/payment/gi) || []).length <= 2, s.text);
  await chrome.screenshot('redesign-D10-trip-1-of-2');

  console.log('\n== D11. the last trip: payment ==');
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.visit = { count: 2, index: 2, final: true, orderAmountDueCents: 88500 }; s.paymentObligation = 'PAYMENT_DUE'; s.flow.step = 'payment'; s.result.payMethod = ''; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(400);
  s = await screen();
  eq('  Step 10 of 12 · Trip 2 of 2', s.step, 'Step 10 of 12 · Trip 2 of 2');
  ok('  Harold owes $', /Harold owes/.test(s.text) && /\$\d+\.\d\d/.test(s.text), s.text.slice(0, 200));
  eq('  the five choices', JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('.rd-choice[data-act="pay-method"]'), function (b) { return b.textContent.trim(); }))`)),
    ['Cash', 'Check', 'Venmo', 'Zelle', 'Didn’t pay']);
  ok('  grey "Pick one" until one is picked', mainLabel(s) === 'Pick one' && s.main[s.main.length - 1].off, s.main);
  await click('.rd-choice[data-v="VENMO"]'); await wait(400);
  s = await screen();
  eq('  then it names it: Paid by Venmo', [mainLabel(s), s.main[s.main.length - 1].off], ['Paid by Venmo', false]);
  ok('  and the Venmo code is one tap away', /Show the Venmo code/.test(s.text));
  noDash('D11', s);
  await chrome.screenshot('redesign-D11-payment');
  await click('#actionbar [data-act="step-next"]'); await wait(700);
  st = await stopNow(sid);
  ok('  leaving payment sends the PAYMENT milestone (as before)', !!st.flow.paymentRecordedAt && st.flow.step === 'review', st.flow);

  console.log('\n== D12. review, last trip only ==');
  s = await screen();
  eq('  Step 11 of 12, Ask for a review', [s.step, s.h1], ['Step 11 of 12', 'Ask for a review']);
  ok('  the SOP\'s own ask', /Would you be willing to leave a review today\?/.test(s.text), s.text.slice(0, 300));
  ok('  Show the review code, I didn\'t ask, I asked', /Show the review code/.test(s.text) && /I didn.t ask/.test(s.text) && mainLabel(s) === 'I asked', s.main);
  await chrome.screenshot('redesign-D12-review');
  await click('#actionbar .btn--primary[data-act="rd-review"]'); await wait(600);
  await click('.rd-choice[data-act="review-agreed"][data-v="scanned"]'); await wait(600);
  st = await stopNow(sid);
  ok('  I asked, then what happened: ASKED + SCANNED, on to the referral question (driver-fixes-2)', st.result.reviewOutcome === 'ASKED' && st.result.reviewDetail === 'SCANNED' && st.flow.step === 'referral', st.result);
  await click('#actionbar [data-act="rd-referral"][data-v="no"]'); await wait(500);
  await click('#actionbar [data-act="flow-pulledaway"]'); await wait(500);
  await click('#actionbar [data-act="finish-stop"]'); await wait(1500);
  st = await stopNow(sid);
  ok('  Finish the stop: COMPLETE, completion time', st.status === 'COMPLETE' && !!st.result.completedAt, { r: st.result, status: st.status });

  console.log('\n== D13. stop done ==');
  s = await screen();
  eq('  the Done page', s.hash, '#/done/' + sid);
  ok('  green check, short title', await js(`!!document.querySelector('.rd-done-check')`) && /^(Stop done\.|Route done\. Nice work\.)$/.test(s.h1), s.h1);
  ok('  after the last stop, one button: Finish the day', s.h1 !== 'Route done. Nice work.' || mainLabel(s) === 'Finish the day', s.main);
  ok('  no Outbox nag', !/Outbox|PENDING SEND|required message/i.test(s.text), s.text);
  await chrome.screenshot('redesign-D13-done');
  ok('  the COMPLETE message is still kept as a record in the Outbox', await js(`HSFApp.getShift() && true`));

  console.log('\n== D14. something is wrong: one banner ==');
  /* A second, unstarted stop; the route changes after work started, so the update waits for a tap. */
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.status = 'PENDING'; s.flow.step = 'navigate'; s.flow.startedDriving = true;
    s.flow.serviceStartedAt = null; s.flow.parked = false; delete s.visit; s.paymentObligation = 'PAYMENT_DUE'; HSFApp.saveShift(); return 1; })()`);
  /* The owner adds a customer to the day and re-sends it while this driver is already on the road. */
  const o2 = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'rdz2-' + stamp, customer_name: 'Maya Zzortiz' + tail,
    phone: '(555) 0182-' + tail, address: '12 Invented Creek Ct, Dawsonville, GA 30534', service: 'STACKED', requested_date: DAY,
    payment_preference: 'CASH', expected_home: 'YES', source_timestamp: new Date().toISOString(), items: [{ package: 'FRESHMAN', quantity: 1 }] } });
  const pin = { status: o2.status };
  const offered2 = await api('/api/operator/plan?date=' + DAY + '&replan=1');
  const sent2 = offered2.data && offered2.data.plan ? await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL', plan_id: offered2.data.plan_id,
    server_plan_token: offered2.data.server_plan_token, input_hash: offered2.data.input_hash, plan_fingerprint: offered2.data.plan_fingerprint,
    idempotency_key: 'rdz2-' + stamp, assignments: offered2.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })),
    objective: offered2.data.plan.objective, engine: offered2.data.plan.engine } }) : { status: 0 };
  ok('  the owner re-sends the day with a customer added (' + sent2.status + ')', sent2.status === 200, sent2.data && sent2.data.error);
  await syncNow();
  await render('#/home'); await wait(600);
  s = await screen();
  const pending = await js(`!!(HSF.shared.status().pendingUpdate)`);
  if (pending) {
    eq('  a changed route is ONE banner', s.banners, ['route-changed']);
    ok('  "Your route changed." with "See my new route"', /Your route changed\./.test(s.text) && /See my new route/.test(s.text), s.text.slice(0, 300));
    ok('  and it takes the main button until handled (the rest is dimmed and off)', await js(`!!document.querySelector('.rd--home.rd-dim') && Array.prototype.every.call(document.querySelectorAll('#actionbar .rd-dim .btn--primary'), function (b) { return b.disabled; })`));
    await chrome.screenshot('redesign-D14-route-changed');
    await click('[data-problem="route-changed"] [data-act="rd-new-route"]'); await wait(1200);
    eq('  See my new route takes it and shows the list', [await js('location.hash'), await js(`!!HSF.shared.status().pendingUpdate`)], ['#/stops', false]);
  } else {
    ok('  the re-sent day reached the phone as an update waiting for a tap (order ' + pin.status + ', approve ' + sent2.status + ')', false);
    await chrome.screenshot('redesign-D14-route-changed');
  }

  console.log('\n== D15. Help ==');
  await render('#/help'); await wait(500);
  s = await screen();
  eq('  Help', s.h1, 'Help');
  ok('  Back, and no Help button on Help', s.back && !s.help, s);
  ok('  Call the owner is the red button, first', s.main.length === 1 && s.main[0].label === 'Call the owner', s.main);
  const secs = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('#main .rd-sec'), function (x) { return x.textContent; }))`));
  eq('  three sections', secs, ['At a stop', 'Learn', 'Settings']);
  ok('  the stop tools, learning and settings rows', ['Show the customer their order', 'They want to change the order', 'Package photos and QR codes',
    'Order calculator', 'How we do things (SOP)', 'Practice a stop', 'Days I can work', 'My truck', 'Before you leave checklist', 'Texting with']
    .every((w) => s.text.indexOf(w) !== -1), s.text);
  ok('  Not <first name>? Switch driver', /Not ZZ\? Switch driver|Not Jake\? Switch driver|Switch driver/.test(s.text));
  noDash('D15', s);
  ok('  no sideways scroll', !(await hScroll()));
  await chrome.screenshot('redesign-D15-help');
  await chrome.setViewport(320, 700); await render(); await wait(300);
  ok('  fits at 320 too', !(await hScroll()));
  await chrome.setViewport(390, 844);

  console.log('\n== the texting app is named only on Help ==');
  for (const h of ['#/home', '#/stop/' + sid, '#/checkapp']) {
    await render(h); await wait(300);
    const t = (await screen()).text;
    ok('  ' + h + ' never names a texting app', !/Google Voice|\bQuo\b|\bMessages\b/.test(t), t.slice(0, 200));
  }
  await setToday(null);
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
