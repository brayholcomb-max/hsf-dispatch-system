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
 * 5.0H.81D: the day screen is a workspace (#availRegion first) and a separate
 * REVIEW with an EDIT ROUTE mode. The placeholder scan covers all three.
 *
 * 5.0H.81D, ALSO: the page-side regexes here were written `\\\\b` inside a
 * template literal, which reaches the page as /\\bundefined\\b/ — a literal
 * backslash — so the "undefined / NaN / Invalid Date" scans could never fail.
 * They are now `\\b`, which reaches the page as a word boundary.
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
    display_name: 'ZZ Flow Driver ' + i + ' ' + stamp,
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
    customer_name: 'ZZ Flow Cust ' + i + ' ' + stamp,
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

async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await chrome.eval(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}

/* ONE SCAN FOR WHAT A PERSON WOULD NOTICE, used on every day view. innerText
   for what is drawn, plus textContent so a collapsed Details block is read too. */
const SCAN = `(function(){
  var main = document.getElementById('main');
  var text = main ? (main.innerText + '\\n' + main.textContent).replace(/\\s+/g, ' ') : '';
  var ph = ['Loading…', 'Loading...', 'Loading the roster…', 'Loading the drivers…', 'Working out the day…'];
  /* A SURFACE WHOSE ONLY CONTENT IS A SPINNER MESSAGE. */
  var stuck = main ? Array.prototype.filter.call(main.querySelectorAll('.card, #reviewRoutes'), function (c) {
    if (c.hidden) return false;
    var h = c.querySelector('h2');
    var rest = c.textContent.replace(h ? h.textContent : '', '').replace(/\\s+/g, ' ').trim();
    return ph.indexOf(rest) !== -1;
  }).map(function (c) { var h = c.querySelector('h2'); return h ? h.textContent.trim() : (c.id || '?'); }) : ['NO MAIN'];
  return JSON.stringify({
    chars: text.length,
    stuck: stuck,
    undefinedOnScreen: /\\bundefined\\b/.test(text),
    nanOnScreen: /\\bNaN\\b/.test(text),
    invalidDate: /invalid date/i.test(text),
    dateAgrees: (window.__hsfDateTruth ? window.__hsfDateTruth() : 'NO DIAGNOSTIC')
  });
})()`;
function scanChecks(where, s) {
  ok('no surface on ' + where + ' is stuck saying Loading', s.stuck.length === 0, s.stuck);
  ok('nothing on ' + where + ' reads "undefined"', s.undefinedOnScreen === false, s);
  ok('  or NaN', s.nanOnScreen === false, s);
  ok('  or Invalid Date', s.invalidDate === false, s);
  ok('  and every surface is about the day he selected',
     Array.isArray(s.dateAgrees) && s.dateAgrees.length === 0, s.dateAgrees);
}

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
         nothing and has no way in. Since 5.0H.134 an enrolled phone has no PIN:
         it is the app itself, or (a new phone) the sign-in card. */
      appOpen: (function(){ var t = document.getElementById('tabs'); return !!(t && !t.hidden); })(),
      somethingToDo: !!((enroll && !enroll.hidden) ||
        (function(){ var t = document.getElementById('tabs'); return !!(t && !t.hidden); })())
    });
  })()`)));
  ok('the app is open, or asks a new phone to sign in', lock.somethingToDo === true, lock);
  ok('  and never asks for a PIN (5.0H.134)', lock.pinShown === false, lock);
}

const entered = String(await chrome.eval(`(function(){
  var e = document.getElementById('enrollCard');
  if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
    document.getElementById('deviceLabel').value='Flow ' + Date.now();
    document.getElementById('secretInput').value=${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
  var p = document.getElementById('pinCard');
  if (p && !p.hidden) { document.getElementById('pinInput').value=${JSON.stringify(PIN)};
    document.getElementById('pinBtn').click(); return 'PIN'; }
  return 'ALREADY_OPEN'; })()`));
await wait(3500);
/* TODAY's paths are drawn from its own reads: wait for them, not for a fixed time. */
await waitFor(`document.getElementById('todayBlocks') && !/Loading/.test(document.getElementById('todayBlocks').innerText)`, 30000);

console.log('\n== and he is in (' + entered + ') ==');
{
  const home = JSON.parse(String(await chrome.eval(`(function(){
    var main = document.getElementById('main');
    var text = main ? main.innerText.replace(/\\s+/g, ' ') : '';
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
      /* operator-redesign-1: TODAY is a title and a few paths (or "Nothing to do right now."), so a calm morning can be
         under 120 characters; what must be there is the title and something to do or the sentence that says nothing is. */
      today: !!document.querySelector('#todayLead .pg-title') &&
        !!document.querySelector('#todayBlocks .path, #todayClear, #urgentBody .exc'),
      /* THE FIRST THING ON SCREEN SHOULD BE THE DAY, not a menu of screens. */
      stageCard: !!document.querySelector('.card--stage'),
      firstButton: (function(){
        var b = main ? main.querySelector('button, .btn') : null;
        return b ? b.textContent.replace(/\\s+/g,' ').trim().slice(0, 44) : null;
      })(),
      /* NOTHING SHOWING A PLACEHOLDER VALUE. */
      undefinedOnScreen: /\\bundefined\\b/.test(text),
      nanOnScreen: /\\bNaN\\b/.test(text),
      invalidDate: /invalid date/i.test(text)
    });
  })()`)));
  ok('the lock screen is gone', home.locked === false, home);
  ok('  and there is something on the screen: TODAY with its paths, or "Nothing to do right now."', home.today === true && home.chars > 0, { chars: home.chars, today: home.today });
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
  await waitFor(`document.getElementById('routeDate') || document.querySelector('[data-act="close-review"]')`, 10000);
  await chrome.eval(`(function(){ var b=document.querySelector('[data-act="close-review"]'); if(b) b.click(); return 1; })()`);
  await waitFor(`document.getElementById('routeDate')`, 10000);
  await chrome.eval(`(function(){ var i=document.getElementById('routeDate'); if(!i) return 0;
    i.value=${JSON.stringify(DAY)}; i.dispatchEvent(new Event('change',{bubbles:true})); return 1; })()`);
  /* 5.0H.81D audit: wait for THIS day's stamped regions, not whatever plan is still on screen. */
  ok('the selected day opens on the workspace',
     await waitFor(`document.getElementById('planRegion') && document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(DAY)} && document.getElementById('availRegion') && document.getElementById('availRegion').getAttribute('data-for-date') === ${JSON.stringify(DAY)} && document.querySelector('#wsAvail .avl-counts') && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big')`, 30000));
  await wait(3000);

  const day = JSON.parse(String(await chrome.eval(`(function(){
    /* 5.0H.81D: ".card--decide" → #availRegion. */
    var avail = document.getElementById('availRegion');
    return JSON.stringify({
      decideFirst: !!avail && !avail.hidden,
      decideTop: avail ? Math.round(avail.getBoundingClientRect().top + window.scrollY) : null,
      updateButton: !!(avail && avail.querySelector('[data-act="open-availability"]'))
    });
  })()`)));

  ok('the driver decision is on the screen (' + went + ')', day.decideFirst === true, day);
  ok('  above the fold, without scrolling', day.decideTop !== null && day.decideTop < 400,
     { top: day.decideTop });
  /* 5.0H.81D: "a YES for each driver" → UPDATE AVAILABILITY here; the YES per driver is asserted in the sheet below. */
  ok('  with UPDATE AVAILABILITY in it', day.updateButton === true, day);

  /* THE DEFECT THAT SHIPPED. */
  scanChecks('the day workspace', JSON.parse(String(await chrome.eval(SCAN))));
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

  await chrome.eval(`(function(){ var b=document.querySelector('#availRegion [data-act="open-availability"]'); if(b) b.click(); return !!b; })()`);
  await waitFor(`document.querySelector('#opSheet [data-act="avail-set"]')`, 15000);
  /* 5.0H.81D: the YES buttons live in the availability sheet now. */
  const inSheet = await chrome.eval(`(function(){
    var ids = ${JSON.stringify(drivers)};
    return ids.filter(function (id) {
      return !!document.querySelector('#opSheet [data-act="avail-set"][data-response="YES"][data-driver="' + id + '"]'); }).length; })()`);
  ok('  the sheet has a YES for each driver to say', inSheet === drivers.length, { inSheet, drivers: drivers.length });

  const tapped = await chrome.eval(`(function(){
    var b = document.querySelector('#opSheet [data-act="avail-set"][data-response="YES"][data-driver="' + ${JSON.stringify(drivers[0] || '')} + '"]');
    if (!b) return 0; b.click(); return 1; })()`);
  await wait(3500);

  const after = await api('/api/operator/availability?date=' + DAY);
  const yesAfter = ((after.data && after.data.drivers) || [])
    .filter((d) => String(d.response).toUpperCase() === 'YES').length;

  ok('the YES button was there to tap', tapped === 1, tapped);
  ok('  and the server recorded an answer', yesAfter > yesBefore,
     { before: yesBefore, after: yesAfter });

  const shown = JSON.parse(String(await chrome.eval(`(function(){
    var b = document.querySelector('#opSheet [data-act="avail-set"][data-response="YES"][data-driver="' + ${JSON.stringify(drivers[0] || '')} + '"]');
    var s = document.getElementById('opSheet'); if (s) { var c = s.querySelector('[data-sheet-cancel]'); if (c) c.click(); }
    return JSON.stringify({ pressed: !!(b && b.className.indexOf('btn--ok') !== -1) });
  })()`)));
  /* 5.0H.81D: aria-pressed on the old roster → the sheet draws that YES as the chosen answer. */
  ok('  and the screen shows it was pressed', shown.pressed === true, shown);
  await waitFor(`/^1 yes/.test(((document.querySelector('#wsAvail .avl-counts')||{}).textContent||'').trim())`, 20000);
  const note = JSON.parse(String(await chrome.eval(`JSON.stringify({
    counts: ((document.querySelector('#wsAvail .avl-counts')||{}).textContent||'').trim(),
    yes: [].map.call(document.querySelectorAll('#wsAvail li.avl-yes'), function(li){ return li.textContent; }) })`)));
  /* 5.0H.81D: ".decide-n" → the availability summary: the driver listed and the counts line. */
  ok('  and says where the day stands',
     /* 5.0H.81D loop 1: labelled counts ("1 yes · N no · N not asked"), read by label. */
     /^1 yes · \d+ no\b/.test(note.counts) && note.yes.some((t) => t.indexOf('ZZ Flow Driver 0 ' + stamp) !== -1), note);
}

/* ==========================================================================
   3b. THE REVIEW, AND EDIT ROUTE, READ CLEANLY TOO (5.0H.81D)
   ========================================================================== */

console.log('\n== the review reads cleanly ==');
{
  const offered = await waitFor(`document.querySelector('#wsPlan [data-act="open-review"]')`, 30000);
  ok('once somebody can drive, the plan offers REVIEW', offered);
  await chrome.eval(`(function(){ var b=document.querySelector('[data-act="open-review"]'); if(b) b.click(); return !!b; })()`);
  ok('  and the review draws the routes', await waitFor(`document.querySelector('#reviewRoutes .route')`, 30000));
  await wait(1500);
  scanChecks('the review', JSON.parse(String(await chrome.eval(SCAN))));

  await chrome.eval(`(function(){ var b=document.querySelector('[data-act="edit-route"]'); if(b) b.click(); return !!b; })()`);
  ok('EDIT ROUTE opens edit mode', await waitFor(`document.querySelector('[data-drag-handle]') && document.querySelector('[data-act="stop-up"]')`, 15000));
  await chrome.eval(`(function(){ var b=document.querySelector('[data-act="stop-open"]'); if(b) b.click(); return !!b; })()`);
  ok('  and a tapped stop opens its menu', await waitFor(`document.querySelector('.ev--open .ev-actions')`, 10000)); /* 5.0H.81D audit: scan the open-stop state only once it exists. */
  scanChecks('the review in edit mode (a stop open)', JSON.parse(String(await chrome.eval(SCAN))));

  await chrome.eval(`(function(){ var b=document.querySelector('[data-act="edit-route"]'); if(b) b.click(); return 1; })()`);
  await wait(300);
  await chrome.eval(`(function(){ var b=document.querySelector('[data-act="close-review"]'); if(b) b.click(); return 1; })()`);
  await waitFor(`document.getElementById('wsPlan')`, 10000);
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
    /* RT2 (2026-09-27): the year card's figures sit side by side ("COLLECTED $0.00 / STILL
       OWED $0.00"), and flattened into one line the first AMOUNT reads as if it were "still
       owed". The figures are read as figures below; the free text is scanned without them. */
    var clone = main ? main.cloneNode(true) : null;
    if (clone) Array.prototype.forEach.call(clone.querySelectorAll('.figures'), function (f) { f.remove(); });
    if (clone) { clone.style.position = 'absolute'; clone.style.left = '-99999px'; document.body.appendChild(clone); }
    var text = clone ? clone.innerText.replace(/\\s+/g, ' ') : '';
    if (clone) clone.remove();
    var owedFigure = null;
    Array.prototype.forEach.call(document.querySelectorAll('#revBody .figure'), function (f) {
      var dt = f.querySelector('dt'), dd = f.querySelector('dd');
      if (dt && dd && /still owed/i.test(dt.textContent)) owedFigure = Number(dd.textContent.replace(/[^0-9.]/g, ''));
    });
    return JSON.stringify({
      chars: text.length,
      /* operator-redesign-1: TODAY is a title and a few paths (or "Nothing to do right now."), so a calm morning can be
         under 120 characters; what must be there is the title and something to do or the sentence that says nothing is. */
      today: !!document.querySelector('#todayLead .pg-title') &&
        !!document.querySelector('#todayBlocks .path, #todayClear, #urgentBody .exc'),
      undefinedOnScreen: /\\bundefined\\b/.test(text),
      nanOnScreen: /\\bNaN\\b/.test(text),
      dollarUndefined: /\\$\\s*(undefined|NaN)/i.test(text),
      /* THE CONTRADICTION: nothing outstanding, printed above what is
         outstanding. */
      /* 5.0H.81D rerun: the HEADLINE is where "nothing owed" would be claimed. Read
         over the whole screen, the revenue card's "RECEIVED $0.00 · OUTSTANDING
         $287.62" flattened into "$0.00 OUTSTANDING" and read as that claim. */
      saysNothingOwed: /\\$0\\.00 outstanding|nothing is outstanding|all the money is in/i.test(((document.getElementById('moneyHead')||{}).innerText||'').replace(/\\s+/g, ' ')),
      /* 5.0H.81D rerun: an AMOUNT owed, or a collect list that is not empty. The
         heading "GO AND COLLECT THIS — THE LAST 30 DAYS (0)" is not money owed. */
      listsOwed: /\\$[\\d,]+\\.\\d\\d\\s*(to collect|still owed)/i.test(text) ||
        /go and collect this[^()]*\\((?!0\\))\\d+\\)/i.test(text),
      owedFigure: owedFigure,
      headText: ((document.getElementById('moneyHead')||{}).innerText||'').replace(/\\s+/g, ' ').slice(0, 160),
      owedSample: ((text.match(/[^.]{0,60}\\$[\\d,]+\\.\\d\\d\\s*(to collect|still owed)/i) || [''])[0]).slice(0, 120)
    });
  })()`)));
  ok('the money screen opened (' + gone + ')', money.chars > 80, money);
  ok('  with no undefined in it', money.undefinedOnScreen === false, money);
  ok('  and no $undefined or $NaN', money.dollarUndefined === false, money);
  ok('  and it does not say nothing is owed while listing what is owed',
     !(money.saysNothingOwed && money.listsOwed), money);
  ok('  and it does not say nothing is owed while the year shows money still owed',
     !(money.saysNothingOwed && money.owedFigure > 0), money);
}

try { chrome.proc.kill(); } catch { /* already gone */ }
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
