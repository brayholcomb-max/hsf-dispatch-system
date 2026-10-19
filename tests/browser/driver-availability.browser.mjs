/* LC1 — THE DRIVER TELLS HSF WHEN HE CAN WORK, THROUGH THE REAL APP.

   THE DEFECT THIS EXISTS TO PREVENT is the one this project keeps making, and the one
   driver-readiness.browser.mjs was written about: an endpoint ships, handlers appear, backend
   tests pass — and no screen in the Driver app ever renders a control that reaches any of it.
   Before this pass `grep -i availab app.js` returned nothing but "offline storage not available".

   So this suite never calls the availability endpoint to make a claim about the experience. It
   opens the app as a paired driver, finds the screen from the home screen, taps the real buttons,
   and then asks the OPERATOR's own view whether anything actually landed.

   What it proves:

     the screen is REACHABLE from the driver's home screen;
     a yes with no work on the table reaches the Operator as "could work", not as a booking;
     hours he types arrive as hours, and a finish is an estimate unless he says otherwise;
     hours he does NOT type are not invented, and the app says what HSF will assume instead;
     evening-only hours are recorded and he is told the 7 PM barn reason in the owner's words;
     accepting real offered work is a commitment, and withdrawing it raises a card for Bray.

   PRACTICE-SAFE FIXTURE DATA ONLY. No real driver, no real customer, no message.

     npx wrangler pages dev --port 8788
     node tests/browser/driver-availability.browser.mjs */

import { Chrome } from './_chrome.mjs';
import { businessToday } from '../../functions/_lib/business-date.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();

/* WHY THIS SUITE DOES NOT USE THE FAR-FUTURE FIXTURE SATURDAY.
 *
 * Every other browser suite picks a Saturday thousands of days out so its fixtures can never
 * share a day with another suite's. This one cannot: a driver is only asked about days HSF is
 * actually planning, which is the staffing engine's own 21-day horizon, and a day in 2062 is
 * correctly invisible to him. Testing it on a far-future day would mean widening the horizon to
 * suit the test — which would put days on a teenager's screen that HSF has no plans for.
 *
 * Sharing a day is safe here because nothing in this suite reads the day. Every assertion is
 * scoped to THIS driver's own availability row, his own card and his own route; the fixture
 * collisions that convention exists to prevent were about two suites planning the same Saturday.
 *
 * A fortnight out: comfortably inside the horizon whatever weekday this runs on (15 to 21 days),
 * and far enough from the seeded demo Saturday not to disturb it. */
function saturdayAFortnightOut() {
  /* FROM THE BUSINESS DAY, NOT THE UTC CLOCK (FR1, 2026-09-25). This counted from `new Date()`'s
     UTC date. On a Friday evening in New York the UTC date is already Saturday, so "the next
     Saturday, plus a fortnight" landed 22 days after the business day, one past the driver
     screen's 21-day horizon, and the day was correctly not shown: release round 2 of rc-cp2-1
     failed exactly this way after 8 PM. The horizon is measured from businessToday(), so the
     fixture is too. */
  const d = new Date(businessToday() + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + ((6 - d.getUTCDay() + 7) % 7 || 7) + 14);
  return d.toISOString().slice(0, 10);
}
const date = saturdayAFortnightOut();

const chrome = await Chrome.launch('tests/browser/artifacts');
const artifacts = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* The operator's own view of this driver's day — the only place this suite reads answers from. */
const operatorSees = async (driverId) => {
  const v = await api('/api/operator/availability?date=' + date);
  return ((v.data && v.data.drivers) || []).find((d) => d.driver_id === driverId) || null;
};

try {
  const dv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ UI Avail ' + stamp, phone: '(555) 843-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, driverToken = dv.data.device_token;
  ok('a connected driver exists', !!driverToken);

  await api('/api/operator/trucks', { body: { driver_id: driverId,
    truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 6,
    evidence_note: 'Availability UI fixture. Not a real measurement.' } });

  await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'uiavl-' + stamp,
    customer_name: 'ZZ Avail Customer ' + stamp, phone: '(555) 844-' + String(stamp).slice(-4),
    address: '900 Fixture Lane', package: 'JUNIOR', service: 'STACKED',
    requested_date: date, planned_date: date } });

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
    st.driverName = 'ZZ UI Avail';
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
    return 1; })()`);
  await chrome.goto(API + '/');
  await wait(2500);

  /* ---- 1. IT IS REACHABLE. The assertion that would have failed before this pass. ----
     driver-redesign-1 (owner-approved design D15): Home is the next thing only; "Days I can work" is on Help. */
  await chrome.eval(`(function(){ location.hash = '#/help'; HSFApp.render(); return 1; })()`);
  await wait(800);
  const entry = JSON.parse(await chrome.eval(`(function(){
    return JSON.stringify({
      button: !!document.querySelector('[data-act="goto-availability"]'),
      words: (document.querySelector('[data-act="goto-availability"]') || {}).innerText || null
    }); })()`));
  ok('1. Help offers a way to say when he can work', entry.button, entry);
  ok('   in words a driver would recognise', /days i can work/i.test(entry.words || ''), entry.words);

  await chrome.eval(`(function(){ document.querySelector('[data-act="goto-availability"]').click(); return 1; })()`);
  await wait(3000);

  const screen = JSON.parse(await chrome.eval(`(function(){
    var t = document.getElementById('main').innerText;
    return JSON.stringify({
      text: t,
      day: t.indexOf(${JSON.stringify(date)}) !== -1,
      answerBtn: !!document.querySelector('[data-act="avail-open"]')
    }); })()`));
  ok('2. the day HSF is working is on the screen', screen.day, { date, has: screen.text.slice(0, 300) });
  ok('   with something to tap', screen.answerBtn);
  ok('3. and it says plainly that answering is not the same as being given work',
    /not the same as being given work/i.test(screen.text), screen.text.slice(0, 300));
  artifacts.push(await chrome.screenshot('lc1-avail-1-days'));

  /* ---- 2. A YES WITH HOURS ---- */
  await chrome.eval(`(function(){
    document.querySelector('[data-act="avail-open"][data-date=${JSON.stringify(date)}]').click(); return 1; })()`);
  await wait(1200);

  const choices = JSON.parse(await chrome.eval(`(function(){
    var t = document.getElementById('main').innerText;
    return JSON.stringify({
      yes: !!document.querySelector('[data-act="avail-pick"][data-v="YES"]'),
      maybe: !!document.querySelector('[data-act="avail-pick"][data-v="MAYBE"]'),
      no: !!document.querySelector('[data-act="avail-pick"][data-v="NO"]'),
      text: t
    }); })()`));
  ok('4. he is offered yes, maybe and no', choices.yes && choices.maybe && choices.no, choices);

  await chrome.eval(`(function(){
    document.querySelector('[data-act="avail-pick"][data-v="YES"]').click(); return 1; })()`);
  await wait(900);

  const hoursUi = JSON.parse(await chrome.eval(`(function(){
    var t = document.getElementById('main').innerText;
    return JSON.stringify({
      start: !!document.getElementById('availStart'),
      end: !!document.getElementById('availEnd'),
      assumed: /ordinary day/i.test(t),
      blankOk: /leave these blank/i.test(t),
      text: t
    }); })()`));
  ok('5. picking yes asks what times, and says blank is allowed', hoursUi.start && hoursUi.end && hoursUi.blankOk, hoursUi);
  ok('6. and tells him what HSF will assume if he leaves them blank', hoursUi.assumed,
    (hoursUi.text.match(/ordinary day[^.]*\./) || [])[0]);
  artifacts.push(await chrome.screenshot('lc1-avail-2-answering'));

  await chrome.eval(`(function(){
    var s = document.getElementById('availStart'), e = document.getElementById('availEnd');
    s.value = '09:00'; e.value = '14:00';
    document.querySelector('[data-act="avail-send"]').click(); return 1; })()`);
  await wait(3500);

  let seen = await operatorSees(driverId);
  eq('7. a yes with nothing offered reaches the Operator as CAN DRIVE (the stored YES), not as accepted work',
    seen && [seen.response, seen.commit_offer_id || null], ['YES', null]);
  eq('8. with the hours he typed', [seen && seen.requested_start, seen && seen.estimated_end], ['09:00', '14:00']);
  ok('9. and a finish he did not call a deadline is not stored as one', !seen.end_is_hard, seen.end_is_hard);

  const said = await chrome.eval(`(function(){ return document.getElementById('main').innerText; })()`);
  ok('10. the app tells him what was recorded, in HSF’s own words',
    /Recorded/i.test(said), (said.match(/Recorded[^.]*\./) || [])[0]);
  artifacts.push(await chrome.screenshot('lc1-avail-3-recorded'));

  /* ---- 3. A HARD FINISH ---- */
  await chrome.eval(`(function(){
    document.querySelector('[data-act="avail-open"][data-date=${JSON.stringify(date)}]').click(); return 1; })()`);
  await wait(1200);
  await chrome.eval(`(function(){
    document.querySelector('[data-act="avail-pick"][data-v="YES"]').click(); return 1; })()`);
  await wait(800);
  const hardBefore = await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="avail-hard"]');
    return b ? b.getAttribute('aria-pressed') : 'MISSING'; })()`);
  await chrome.eval(`(function(){
    document.querySelector('[data-act="avail-hard"]').click(); return 1; })()`);
  await wait(800);
  const hardAfter = await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="avail-hard"]');
    return b ? b.getAttribute('aria-pressed') : 'MISSING'; })()`);
  ok('10b. ticking "I have to be done by then" registers on the screen',
    /false/.test(String(hardBefore)) && /true/.test(String(hardAfter)), { hardBefore, hardAfter });
  await chrome.eval(`(function(){
    var s = document.getElementById('availStart'), e = document.getElementById('availEnd');
    s.value = '09:00'; e.value = '14:00';
    document.querySelector('[data-act="avail-send"]').click(); return 1; })()`);
  await wait(3500);

  seen = await operatorSees(driverId);
  ok('11. when he says he HAS to be done, it is stored as a real deadline', !!seen.end_is_hard,
    { end_is_hard: seen.end_is_hard, response: seen.response,
      start: seen.requested_start, end: seen.estimated_end, source: seen.source });
  const hardSaid = await chrome.eval(`(function(){ return document.getElementById('main').innerText; })()`);
  ok('12. and he is told the planner will not build a day past it',
    /No route will be built/i.test(hardSaid) && /2:00 PM/.test(hardSaid),
    (hardSaid.match(/Recorded as a hard[\s\S]{0,90}/) || [])[0]);

  /* ---- 4. EVENING-ONLY HOURS: the owner's Colby case ---- */
  await chrome.eval(`(function(){
    document.querySelector('[data-act="avail-open"][data-date=${JSON.stringify(date)}]').click(); return 1; })()`);
  await wait(1200);
  await chrome.eval(`(function(){
    document.querySelector('[data-act="avail-pick"][data-v="YES"]').click(); return 1; })()`);
  await wait(800);
  await chrome.eval(`(function(){
    var s = document.getElementById('availStart'), e = document.getElementById('availEnd');
    s.value = '18:30'; e.value = '19:30';
    document.querySelector('[data-act="avail-send"]').click(); return 1; })()`);
  await wait(3500);

  seen = await operatorSees(driverId);
  eq('13. evening hours are recorded exactly as given, never clipped into range',
    [seen.requested_start, seen.estimated_end], ['18:30', '19:30']);
  const evening = await chrome.eval(`(function(){ return document.getElementById('main').innerText; })()`);
  ok('14. and he is told why, in the owner’s own reason',
    /back at the barn by 7:00 PM/.test(evening), (evening.match(/HSF needs[^.]*\./) || [])[0]);
  ok('15. without refusing him or blaming him',
    !/not allowed|rejected|cannot work/i.test(evening));
  artifacts.push(await chrome.screenshot('lc1-avail-4-evening'));

  /* ---- 5. ACCEPTING REAL WORK, AND THEN WITHDRAWING IT ---- */
  /* Bray records that he can drive (the per-driver 'sent' work-offer call is gone with the per-driver drafts: asking is the group text). */
  await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });

  /* Back to the home screen and in through the real door, so the screen loads the server's view
     afresh rather than re-rendering whatever this page already had in memory. */
  await chrome.goto(API + '/#/help');
  await wait(2500);
  await chrome.eval(`(function(){
    document.querySelector('[data-act="goto-availability"]').click(); return 1; })()`);
  await wait(3500);

  const committed = JSON.parse(await chrome.eval(`(function(){
    var t = document.getElementById('main').innerText;
    return JSON.stringify({ text: t, warns: /down as working|on the route|you can drive this day/i.test(t) }); })()`));
  ok('16. once HSF has him down as able to drive, his screen says so before he changes anything',
    committed.warns, committed.text.slice(0, 400));
  artifacts.push(await chrome.screenshot('lc1-avail-5-committed'));

  await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="avail-open"][data-date=${JSON.stringify(date)}]');
    if (b) b.click(); return 1; })()`);
  await wait(1200);
  await chrome.eval(`(function(){
    document.querySelector('[data-act="avail-pick"][data-v="NO"]').click(); return 1; })()`);
  await wait(900);

  const noUi = JSON.parse(await chrome.eval(`(function(){
    return JSON.stringify({ startField: !!document.getElementById('availStart') }); })()`));
  ok('17. answering no does not ask him for hours he is withdrawing', !noUi.startField, noUi);

  await chrome.eval(`(function(){
    document.querySelector('[data-act="avail-send"]').click(); return 1; })()`);
  await wait(4000);

  seen = await operatorSees(driverId);
  eq('18. his withdrawal reaches the Operator', seen && seen.response, 'NO');
  eq('19. and his old window is cleared rather than left under a no',
    [seen.requested_start, seen.estimated_end], [null, null]);

  /* Scoped to THIS driver: another suite's withdrawal must not be able to pass this. */
  const cards = await api('/api/operator/today');
  const raised = JSON.stringify(cards.data || {});
  /* The card names him by first name, as every driver-facing card does, so this matches on the
     day instead — another suite's withdrawal would be on another day. */
  ok('20. somebody running the day is told a confirmed driver changed his plans, on this day',
    /changed plans/i.test(raised) && raised.indexOf(driverId) !== -1,
    (raised.match(/[^"]*changed plans[^"]*/) || [])[0]);
  artifacts.push(await chrome.screenshot('lc1-avail-6-withdrawn'));

  /* ---- 6. NOTHING HERE ASSIGNS ANYBODY ---- */
  const routes = await api('/api/operator/routes?date=' + date);
  const mine = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === driverId);
  ok('21. answering never put him on a route', !mine || !Number(mine.stops), mine || null);

  /* ---- 7. ON THE PHONE IT IS ACTUALLY USED ON ----
   *
   * 320 is the narrowest screen HSF has to work on; 430 is the largest a driver is holding. The
   * one that really breaks layouts is 200% text, which is not an accessibility nicety here: a
   * teenager reading this in a truck at dusk is exactly who turns the type up. */
  for (const [w, h, label] of [[320, 680, '320'], [375, 812, '375'], [390, 844, '390'], [430, 932, '430']]) {
    await chrome.setViewport(w, h);
    await chrome.goto(API + '/#/help');
    await wait(2200);
    await chrome.eval(`(function(){ document.querySelector('[data-act="goto-availability"]').click(); return 1; })()`);
    await wait(2800);
    await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="avail-open"]'); if (b) b.click(); return 1; })()`);
    await wait(900);
    await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="avail-pick"][data-v="YES"]'); if (b) b.click(); return 1; })()`);
    await wait(900);
    artifacts.push(await chrome.screenshot('lc1-avail-w' + label));
    const fit = JSON.parse(await chrome.eval(`(function(){
      var de = document.documentElement;
      return JSON.stringify({ overflow: de.scrollWidth - de.clientWidth,
        fields: !!document.getElementById('availStart') }); })()`));
    ok('22/' + label + '. nothing runs off the side of a ' + label + 'px screen', fit.overflow <= 1, fit);
    ok('   and he can still enter his hours at ' + label + 'px', fit.fields, fit);
  }

  await chrome.setViewport(320, 680);
  await chrome.goto(API + '/#/help');
  await wait(2000);
  await chrome.eval(`(function(){ document.documentElement.style.fontSize = '200%'; return 1; })()`);
  await chrome.eval(`(function(){ document.querySelector('[data-act="goto-availability"]').click(); return 1; })()`);
  await wait(2800);
  await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="avail-open"]'); if (b) b.click(); return 1; })()`);
  await wait(1000);
  artifacts.push(await chrome.screenshot('lc1-avail-w320-200pct'));
  const big = JSON.parse(await chrome.eval(`(function(){
    var de = document.documentElement;
    return JSON.stringify({ overflow: de.scrollWidth - de.clientWidth,
      answerable: !!document.querySelector('[data-act="avail-pick"]') }); })()`));
  ok('23. at 320px and 200% text it still fits sideways', big.overflow <= 1, big);
  ok('   and he can still answer', big.answerable, big);
  await chrome.clearViewport();

} catch (e) {
  failures++;
  console.log('FAIL suite threw: ' + (e && e.message));
} finally {
  try { await chrome.close(); } catch { /* already gone */ }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
if (artifacts.length) console.log('artifacts: ' + artifacts.join(', '));
process.exit(failures ? 1 : 0);
