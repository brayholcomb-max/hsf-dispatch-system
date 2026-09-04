/* OPEN → PIN → WORK, WITHOUT RECONSTRUCTING ANYTHING
 * (5.0H.56 continuation, Item 5).
 *
 * Harlan opens the Operator app on a Saturday morning holding a coffee. What has
 * to be true is not that every feature works — other suites hold that — but
 * that the path from the lock screen to the first decision is short, obvious,
 * and never asks him to remember where he was or what state the software is in.
 *
 * The failures this is looking for are the ones that do not throw:
 *
 *   A SCREEN THAT ASKS HIM TO CHOOSE BEFORE IT TELLS HIM ANYTHING. If the first
 *   thing after the PIN is a date field and six metrics, the decision he came
 *   to make is below the fold on every Saturday, forever.
 *
 *   A NUMBER THAT IS NOT A NUMBER. "declined undefined" shipped on the plan
 *   card in exactly the state he sees first — before anybody has accepted —
 *   because that one code path built its counts without one of them.
 *
 *   A CARD THAT NEVER FINISHES. Two cards on the day screen said "Loading…"
 *   permanently, because the code that painted them had been deleted and
 *   nothing replaced it.
 *
 *   A CONTROL THAT DOES NOTHING. Two functions were both called
 *   `setAvailability`; the later definition won, so the YES and NO buttons ran
 *   the wrong one with the wrong arguments and silently did nothing at all.
 *
 * So this walks the real path and asserts what a person would notice.
 */

import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const PIN = '7171';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

/* ---- a Saturday that needs deciding ---- */
/* A SATURDAY PROVED EMPTY, not one assumed empty. Two suites computing a far
   future date from the same clock can land on the same day; when that happened
   in the release gate, a correct suite failed because another suite's customers
   were already on its Saturday. `emptyDays` asks the server instead of
   reasoning about anybody else's date scheme. */
const runStamp = 5661 * 100000 + (Date.now() % 100000);
const stamp = String(runStamp).slice(-6);
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 5661, count: 1 });

console.log('\n== a Saturday with work on it and nobody asked yet ==');
const drivers = [];
for (let i = 0; i < 2; i++) {
  const d = await api('/api/operator/drivers', { body: {
    display_name: 'Flow Driver ' + i + ' ' + stamp,
    phone: '(555) 071-' + String(runStamp + i * 17).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  if (d.data && d.data.driver_id) {
    drivers.push(d.data.driver_id);
    await api('/api/operator/trucks', { body: { driver_id: d.data.driver_id,
      truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: 3,
      evidence_note: 'Flow fixture. Not a real measurement.' } });
  }
}
for (let i = 0; i < 3; i++) {
  await api('/api/operator/orders', { body: {
    customer_name: 'Flow Cust ' + i + ' ' + stamp,
    phone: '(555) 072-' + String(runStamp + i * 23).slice(-4),
    address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
    requested_date: DAY, expected_home: 'YES',
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
}
ok('two drivers and three customers exist', drivers.length === 2, drivers.length);

const chrome = await Chrome.launch('/tmp');
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
await chrome.setViewport(390, 844);

/* ==========================================================================
   1. OPEN, AND THE PIN
   ========================================================================== */

console.log('\n== he opens the app ==');
await chrome.goto(API + '/operator/');
await wait(2200);
{
  const lock = JSON.parse(String(await chrome.eval(`(function(){
    var pin = document.getElementById('pinCard');
    var enroll = document.getElementById('enrollCard');
    return JSON.stringify({
      pinShown: !!(pin && !pin.hidden),
      enrollShown: !!(enroll && !enroll.hidden),
      /* Whatever is on screen, ONE of them must be, or he is looking at
         nothing and has no way in. */
      somethingToDo: !!((pin && !pin.hidden) || (enroll && !enroll.hidden))
    });
  })()`)));
  ok('the app asks him for something', lock.somethingToDo === true, lock);
}

const entered = String(await chrome.eval(`(function(){
  var e = document.getElementById('enrollCard');
  if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
    document.getElementById('deviceLabel').value='Flow ' + Date.now();
    document.getElementById('newPin').value=${JSON.stringify(PIN)};
    document.getElementById('secretInput').value=${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
  var p = document.getElementById('pinCard');
  if (p && !p.hidden) { document.getElementById('pinInput').value=${JSON.stringify(PIN)};
    document.getElementById('pinBtn').click(); return 'PIN'; }
  return 'ALREADY_OPEN'; })()`));
await wait(3500);

console.log('\n== and he is in (' + entered + ') ==');
{
  const home = JSON.parse(String(await chrome.eval(`(function(){
    var main = document.getElementById('main');
    var text = main ? main.innerText.replace(/\\\\s+/g, ' ') : '';
    /* THE SIGNAL IS data-locked ON THE BODY, not the auth shell's own hidden
       flag — the shell is a container that stays put while the PIN and
       enrolment cards inside it hide. Asserting on the wrapper reported a
       locked app while every button on the screen worked. */
    var pin = document.getElementById('pinCard');
    var enroll = document.getElementById('enrollCard');
    return JSON.stringify({
      locked: document.body.getAttribute('data-locked') === '1' ||
              !!(pin && !pin.hidden) || !!(enroll && !enroll.hidden),
      chars: text.length,
      /* THE FIRST THING ON SCREEN SHOULD BE THE DAY, not a menu of screens. */
      stageCard: !!document.querySelector('.card--stage'),
      firstButton: (function(){
        var b = main ? main.querySelector('button, .btn') : null;
        return b ? b.textContent.replace(/\\\\s+/g,' ').trim().slice(0, 44) : null;
      })(),
      /* NOTHING SHOWING A PLACEHOLDER VALUE. */
      undefinedOnScreen: /\\\\bundefined\\\\b/.test(text),
      nanOnScreen: /\\\\bNaN\\\\b/.test(text),
      invalidDate: /invalid date/i.test(text)
    });
  })()`)));
  ok('the lock screen is gone', home.locked === false, home);
  ok('  and there is something on the screen', home.chars > 120, { chars: home.chars });
  ok('the day is the first thing he sees', home.stageCard === true, home);
  ok('  with a button that finishes the sentence', !!home.firstButton, home.firstButton);
  if (home.firstButton) console.log('   first action: "' + home.firstButton + '"');

  ok('nothing on the home screen reads "undefined"', home.undefinedOnScreen === false, home);
  ok('  or NaN', home.nanOnScreen === false, home);
  ok('  or Invalid Date', home.invalidDate === false, home);
}

/* ==========================================================================
   2. ONE TAP TO THE DECISION
   ========================================================================== */

console.log('\n== one tap takes him to the decision ==');
{
  const went = String(await chrome.eval(`(function(){
    var s=document.querySelector('[data-act="stage-go"]'); if(s){ s.click(); return 'STAGE'; }
    var r=document.querySelector('[data-act="go-routes"]'); if(r){ r.click(); return 'ROUTES'; }
    return 'NONE'; })()`));
  await wait(1500);
  await chrome.eval(`(function(){ var i=document.getElementById('routeDate'); if(!i) return 0;
    i.value=${JSON.stringify(DAY)}; i.dispatchEvent(new Event('change',{bubbles:true})); return 1; })()`);
  await wait(6000);

  const day = JSON.parse(String(await chrome.eval(`(function(){
    var main = document.getElementById('main');
    var text = main ? main.innerText.replace(/\\\\s+/g, ' ') : '';
    var decide = document.querySelector('.card--decide');
    var yes = decide ? decide.querySelectorAll('[data-act="avail-set"][data-response="YES"]') : [];
    /* A CARD WHOSE ONLY CONTENT IS A SPINNER MESSAGE. */
    var stuck = Array.prototype.filter.call(main.querySelectorAll('.card'), function (c) {
      var h = c.querySelector('h2');
      var rest = c.textContent.replace(h ? h.textContent : '', '').replace(/\\\\s+/g, ' ').trim();
      return rest === 'Loading…' || rest === 'Loading...' || rest === 'Loading the roster…';
    }).map(function (c) { var h = c.querySelector('h2'); return h ? h.textContent.trim() : '?'; });
    return JSON.stringify({
      went: ${JSON.stringify('')} ,
      decideFirst: !!decide,
      decideTop: decide ? Math.round(decide.getBoundingClientRect().top + window.scrollY) : null,
      yesButtons: yes.length,
      stuck: stuck,
      undefinedOnScreen: /\\\\bundefined\\\\b/.test(text),
      nanOnScreen: /\\\\bNaN\\\\b/.test(text),
      invalidDate: /invalid date/i.test(text),
      dateAgrees: (window.__hsfDateTruth ? window.__hsfDateTruth() : 'NO DIAGNOSTIC')
    });
  })()`)));

  ok('the driver decision is on the screen (' + went + ')', day.decideFirst === true, day);
  ok('  above the fold, without scrolling', day.decideTop !== null && day.decideTop < 400,
     { top: day.decideTop });
  ok('  with a YES for each driver to say', day.yesButtons >= 2, day.yesButtons);

  /* THE DEFECT THAT SHIPPED. */
  ok('no card is stuck saying Loading', day.stuck.length === 0, day.stuck);
  ok('nothing on the day screen reads "undefined"', day.undefinedOnScreen === false, day);
  ok('  or NaN', day.nanOnScreen === false, day);
  ok('  or Invalid Date', day.invalidDate === false, day);
  ok('  and every card is about the day he selected',
     Array.isArray(day.dateAgrees) && day.dateAgrees.length === 0, day.dateAgrees);
}

/* ==========================================================================
   3. THE BUTTONS DO SOMETHING
   ========================================================================== */

console.log('\n== saying YES actually records it ==');
{
  /* TWO FUNCTIONS WERE NAMED `setAvailability` AND THE WRONG ONE WON, so these
     buttons did nothing at all — no request, no error, no toast. A test that
     only checks the button exists would have passed throughout. This checks the
     SERVER changed. */
  const before = await api('/api/operator/availability?date=' + DAY);
  const yesBefore = ((before.data && before.data.drivers) || [])
    .filter((d) => String(d.response).toUpperCase() === 'YES').length;

  const tapped = await chrome.eval(`(function(){
    var b = document.querySelector('.card--decide [data-act="avail-set"][data-response="YES"]');
    if (!b) return 0; b.click(); return 1; })()`);
  await wait(3500);

  const after = await api('/api/operator/availability?date=' + DAY);
  const yesAfter = ((after.data && after.data.drivers) || [])
    .filter((d) => String(d.response).toUpperCase() === 'YES').length;

  ok('the YES button was there to tap', tapped === 1, tapped);
  ok('  and the server recorded an answer', yesAfter > yesBefore,
     { before: yesBefore, after: yesAfter });

  const shown = JSON.parse(String(await chrome.eval(`(function(){
    var decide = document.querySelector('.card--decide');
    return JSON.stringify({
      pressed: decide ? decide.querySelectorAll('[data-act="avail-set"][aria-pressed="true"]').length : 0,
      note: decide ? (decide.querySelector('.decide-n') || {}).textContent || '' : ''
    });
  })()`)));
  ok('  and the screen shows it was pressed', shown.pressed >= 1, shown);
  ok('  and says where the day stands', /can drive|said yes|needs/i.test(shown.note), shown.note);
}

/* ==========================================================================
   4. HE CAN GET TO THE MONEY WITHOUT KNOWING HOW IT WORKS
   ========================================================================== */

console.log('\n== and to the money ==');
{
  const gone = String(await chrome.eval(`(function(){
    var m = document.querySelector('[data-act="go-money"]');
    if (m) { m.click(); return 'MONEY'; }
    var tabs = Array.prototype.slice.call(document.querySelectorAll('#tabs button, #tabs a'));
    var t = tabs.filter(function(x){ return /money/i.test(x.textContent); })[0];
    if (t) { t.click(); return 'TAB'; }
    return 'NONE'; })()`));
  await wait(4000);
  const money = JSON.parse(String(await chrome.eval(`(function(){
    var main = document.getElementById('main');
    var text = main ? main.innerText.replace(/\\\\s+/g, ' ') : '';
    return JSON.stringify({
      chars: text.length,
      undefinedOnScreen: /\\\\bundefined\\\\b/.test(text),
      nanOnScreen: /\\\\bNaN\\\\b/.test(text),
      dollarUndefined: /\\\\$\\\\s*(undefined|NaN)/i.test(text),
      /* THE CONTRADICTION: nothing outstanding, printed above what is
         outstanding. */
      saysNothingOwed: /\\\\$0\\\\.00 outstanding|nothing is outstanding/i.test(text),
      listsOwed: /to collect|still owed|go and collect/i.test(text)
    });
  })()`)));
  ok('the money screen opened (' + gone + ')', money.chars > 80, money);
  ok('  with no undefined in it', money.undefinedOnScreen === false, money);
  ok('  and no $undefined or $NaN', money.dollarUndefined === false, money);
  ok('  and it does not say nothing is owed while listing what is owed',
     !(money.saysNothingOwed && money.listsOwed), money);
}

try { chrome.proc.kill(); } catch { /* already gone */ }
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
