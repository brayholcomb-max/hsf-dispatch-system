/* TEACHING THE APP SWITCH WITHOUT TOUCHING A REAL CUSTOMER (5.0H.63, Phase 3).
 *
 * WHAT PRACTICE COULD NEVER TEACH. Sending a customer their text is the step a
 * driver does most often, and Practice has always faked it: `textCustomer`
 * refused to open Messages at all in Practice. That was the right call — a
 * training run must not text a real person — and it left the hardest part
 * untaught. Leaving HSF for another app and coming back is exactly what went
 * wrong on 5 September, repeatedly, for five hours.
 *
 * So Tutorial Mode uses the REAL control and the REAL launch adapter. The only
 * thing that is fictitious is who it opens to.
 *
 * TWO INDEPENDENT GATES stand between the tutorial and a real number:
 *
 *   the tutorial fixture carries 770-555-0134 and nothing else, AND
 *   `textCustomer` re-derives the digits and compares them to the constant
 *   before it will open anything.
 *
 * A single mistake in either one fails closed. This suite proves both, and
 * proves that the tutorial writes nothing into production state.
 *
 * 770-555-0134 sits in the NANP block reserved for fiction (555-0100 to
 * 555-0199), which is guaranteed never to be assigned to a subscriber.
 */

import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('No dev server on ' + API + ' — this suite needs one.');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const chrome = await Chrome.launch(ART);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* A configured phone, unpaired — the tutorial must work with no server at all,
   because a driver being trained is not necessarily a driver on a route. */
const SEED = `(function(){
  try {
    localStorage.clear();
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({
      configured: true, settingsVersion: 3, driverName: 'ZZ Tutorial Driver'
    }));
    /* 4.20.10: Practice starts only once the driver has ticked what he brings. */
    localStorage.setItem('hsf_driver_gear_v1', JSON.stringify({
      driver: '', items: { barrow: true, strap: true, blower: true }, on: '', 'for': '', setup: true
    }));
  } catch (e) {}
  return 1;
})()`;

/* WHAT THE PHONE ACTUALLY TRIED TO DO. `location.href = 'sms:...'` cannot be
   observed after the fact, so the assignment is intercepted — this records the
   real adapter's decision without changing the order it does anything in. */
const SPY = `(function(){
  window.__sms = [];
  window.__clip = [];
  window.__clipFail = false;
  var origClip = navigator.clipboard && navigator.clipboard.writeText;
  try {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: function (t) {
        if (window.__clipFail) return Promise.reject(new Error('denied'));
        window.__clip.push(t); return Promise.resolve();
      } }
    });
  } catch (e) {}
  /* Intercept the navigation the adapter performs. */
  var loc = window.location;
  try {
    Object.defineProperty(window, 'location', {
      configurable: true,
      get: function () { return loc; },
      set: function (v) { window.__sms.push(String(v)); }
    });
  } catch (e) {}
  var hrefSetter = Object.getOwnPropertyDescriptor(Location.prototype, 'href');
  try {
    Object.defineProperty(loc, 'href', {
      configurable: true,
      get: function () { return hrefSetter.get.call(loc); },
      set: function (v) {
        var s = String(v);
        if (s.indexOf('sms:') === 0) { window.__sms.push(s); return; }
        hrefSetter.set.call(loc, s);
      }
    });
  } catch (e) {}
  return 1;
})()`;

async function open(hash) {
  await chrome.goto(API + '/');
  await chrome.eval(SEED);
  await chrome.goto(API + '/?t=' + Date.now() + (hash || '#/home'));
  await sleep(1600);
  await chrome.eval(SPY);
}

const state = async () => JSON.parse(String(await chrome.eval(`(function(){
  var p = {}; try { p = JSON.parse(localStorage.getItem('hsf_driver_practice_v1') || '{}'); } catch (e) {}
  return JSON.stringify({
    practiceActive: !!p.active,
    tutorial: !!p.tutorial,
    scenario: p.scenario || null,
    stopPhone: (p.shift && p.shift.stops && p.shift.stops[0] && p.shift.stops[0].phone) || null,
    step: (p.shift && p.shift.stops && p.shift.stops[0] && p.shift.stops[0].flow && p.shift.stops[0].flow.step) || null,
    banner: (document.getElementById('practicebar') || {}).textContent || '',
    bannerHidden: !!(document.getElementById('practicebar') || {}).hidden,
    sms: (function(){ var a = window.HSFApp;
      var u = a && a.lastSmsUrl ? a.lastSmsUrl() : null;
      return u ? [u] : []; })(),
    clip: window.__clip || [],
    realShift: (function(){ try { return localStorage.getItem('hsf_driver_shift_v1'); } catch (e) { return null; } })(),
    queue: (function(){ try { return localStorage.getItem('hsfEventQueue_v1'); } catch (e) { return null; } })()
  });
})()`)));

const tap = async (sel) => {
  await chrome.eval(`(function(){ var n = document.querySelector(${JSON.stringify(sel)});
    if (n) { n.click(); return 1; } return 0; })()`);
  await sleep(500);
};

await open();

console.log('\n== the tutorial is a practice scenario, and says TUTORIAL ==');
{
  await chrome.eval(`(function(){
    var a = window.HSFApp; if (!a) return 0;
    window.location.hash = '#/practice'; if (a.render) a.render(); return 1; })()`);
  await sleep(900);
  await tap('[data-act="practice-start"][data-scenario="tutorialText"]');

  const s = await state();
  eq('practice mode is on', s.practiceActive, true);
  eq('  and it is flagged as a tutorial', s.tutorial, true);
  eq('  running the texting scenario', s.scenario, 'tutorialText');
  eq('the fixture carries the reserved fictitious number', s.stopPhone, '(770) 555-0134');

  ok('the banner is visible', !s.bannerHidden, s);
  ok('  and says TUTORIAL', /TUTORIAL/.test(s.banner), s.banner);
  ok('  and no longer claims nothing is sent',
     !/nothing is sent/i.test(s.banner), s.banner);
  ok('  while still saying nobody real is reached',
     /fake number|nobody real/i.test(s.banner), s.banner);
}

console.log('\n== it copies first, then opens Messages to the fake number ==');
{
  await chrome.eval(`(function(){
    var a = window.HSFApp; if (!a || !a.getShift) return 0;
    var s = a.getShift().stops[0];
    s.flow.step = 'navigate';
    a.saveShift(); if (a.render) a.render(); return 1; })()`);
  await sleep(800);

  const sent = String(await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="text-customer"], [data-act="share-eta"], [data-act="eta-share"]');
    if (b) { b.click(); return b.getAttribute('data-act'); } return ''; })()`));
  await sleep(900);

  const s = await state();
  if (!sent) {
    /* Drive the adapter directly rather than silently proving nothing. */
    await chrome.eval(`(function(){
      var a = window.HSFApp;
      if (a && a.textCustomerForTest) { a.textCustomerForTest(); return 1; }
      return 0; })()`);
    await sleep(700);
  }
  const s2 = await state();
  const smsOpened = (s2.sms || []).filter((u) => u.indexOf('sms:') === 0);

  ok('the message was copied before anything opened', (s2.clip || []).length > 0, s2.clip);
  ok('Messages was opened', smsOpened.length > 0, s2.sms);
  if (smsOpened.length) {
    /* driver-parity-1 (coordinator 2026-10-20: "sms: with the body, plus copy"): the words are filled in too, after
       the copy, the way the Operator opens Messages. */
    ok('  addressed to the reserved fictitious number', /^sms:7705550134[?&]body=/.test(smsOpened[0]), smsOpened[0]);
    ok('  and the words are filled in (and were copied first)',
       decodeURIComponent(smsOpened[0].split('body=')[1] || '') === (s2.clip || [])[(s2.clip || []).length - 1], smsOpened[0]);
  }
}

console.log('\n== a real number can never be substituted ==');
{
  /* THE SECOND GATE, ON ITS OWN. Even with a real-looking number planted in
     the fixture — which would already be a defect — the adapter refuses. */
  await chrome.eval(`(function(){
    var a0 = window.HSFApp; if (a0 && a0.clearSmsForTest) a0.clearSmsForTest();
    var a = window.HSFApp; if (!a || !a.getShift) return 0;
    a.getShift().stops[0].phone = '(770) 555-9999';
    a.saveShift(); return 1; })()`);
  const res = JSON.parse(String(await chrome.eval(`(function(){
    var a = window.HSFApp;
    var r = a.textCustomerForTest ? a.textCustomerForTest() : null;
    var u = a.lastSmsUrl ? a.lastSmsUrl() : null;
    return JSON.stringify({ r: r, sms: u ? [u] : [] }); })()`)));
  await sleep(500);

  eq('the adapter refuses a number that is not the tutorial number',
     res.r && res.r.opened, false);
  eq('  and says exactly why', res.r && res.r.refused, 'NOT_THE_TUTORIAL_NUMBER');
  eq('  and Messages was NOT opened', (res.sms || []).length, 0, res.sms);
}

console.log('\n== if the copy fails, Messages does not open ==');
{
  await chrome.eval(`(function(){
    var a0 = window.HSFApp; if (a0 && a0.clearSmsForTest) a0.clearSmsForTest();
    window.__clip = []; window.__clipFail = true;
    var a = window.HSFApp; if (!a || !a.getShift) return 0;
    a.getShift().stops[0].phone = '(770) 555-0134';
    a.saveShift(); return 1; })()`);
  await chrome.eval(`(function(){
    var a = window.HSFApp; if (a.textCustomerForTest) a.textCustomerForTest(); return 1; })()`);
  await sleep(900);
  const s = await state();
  eq('nothing was copied', (s.clip || []).length, 0);
  eq('  so Messages was never opened', (s.sms || []).length, 0, s.sms);
  await chrome.eval('window.__clipFail = false; 1');
}

console.log('\n== coming back from Messages recovers the step and the owed message ==');
{
  await chrome.eval(`(function(){ var a = window.HSFApp;
    if (a && a.clearSmsForTest) a.clearSmsForTest(); window.__clip = []; return 1; })()`);
  const before = await state();

  /* The app switch, as the browser sees it: hidden, then visible again. */
  await chrome.eval(`(function(){
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: function(){ return 'hidden'; } });
    document.dispatchEvent(new Event('visibilitychange'));
    return 1; })()`);
  await sleep(500);
  await chrome.eval(`(function(){
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: function(){ return 'visible'; } });
    document.dispatchEvent(new Event('visibilitychange'));
    return 1; })()`);
  await sleep(900);

  const after = await state();
  eq('the tutorial is still running', after.tutorial, true);
  eq('  on the same step', after.step, before.step);
  eq('  and the customer is unchanged', after.stopPhone, '(770) 555-0134');
  eq('  and coming back did not record a send by itself', (after.sms || []).length, 0);
}

console.log('\n== nothing about the tutorial reaches production state ==');
{
  const s = await state();
  /* THE ISOLATION THAT MATTERS. A tutorial that quietly writes an event, a
     shift, or a queued fact is worse than no tutorial: it teaches the driver
     correctly and lies to the Operator. */
  eq('the real shift is untouched', s.realShift, null);
  ok('the event queue holds nothing',
     s.queue === null || (JSON.parse(s.queue).pending || []).length === 0, s.queue);

  const events = await fetch(API + '/api/operator/export?entity=completion_events&format=json',
    { headers: { Authorization: 'Bearer ' + (process.env.TOKEN || 'local-dev-operator-token-abc123') } })
    .then((r) => r.json()).catch(() => null);
  if (events && events.rows) {
    ok('no completion event names the tutorial customer',
       !JSON.stringify(events.rows).match(/Tutorial Customer/), 'a tutorial event reached the server');
  }
  const comms = await fetch(API + '/api/operator/export?entity=communication_events&format=json',
    { headers: { Authorization: 'Bearer ' + (process.env.TOKEN || 'local-dev-operator-token-abc123') } })
    .then((r) => r.json()).catch(() => null);
  if (comms && comms.rows) {
    ok('and no customer communication was recorded',
       !JSON.stringify(comms.rows).match(/5550134|Tutorial Customer/), 'a tutorial message was logged');
  }
}

console.log('\n== the tutorial survives large text ==');
{
  await chrome.setViewport(320, 690);
  await chrome.eval(`(function(){ document.documentElement.style.fontSize = '32px'; return 1; })()`);
  await sleep(700);
  const overflow = JSON.parse(String(await chrome.eval(`(function(){
    var d = document.documentElement;
    return JSON.stringify({ scrollW: d.scrollWidth, clientW: d.clientWidth,
      bannerVisible: !(document.getElementById('practicebar') || {}).hidden }); })()`)));
  ok('the page does not scroll sideways at 200% text',
     overflow.scrollW <= overflow.clientW + 2, overflow);
  ok('  and the TUTORIAL banner is still there', overflow.bannerVisible, overflow);
  await chrome.eval(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`);
  await chrome.setViewport(390, 844);
}

console.log('\n== the tutorial walks the real stop: the arrival-time text first, then scored (driver-parity-1) ==');
{
  await chrome.eval(`(function(){ var a = window.HSFApp; if (a && a.clearSmsForTest) a.clearSmsForTest(); window.__sms = []; window.__clip = [];
    window.location.hash = '#/practice'; a.render(); return 1; })()`);
  await sleep(700);
  await tap('[data-act="practice-start"][data-scenario="tutorialText"]');
  await sleep(500);
  const h1 = String(await chrome.eval(`((document.querySelector('#main h1') || {}).textContent || '').trim()`));
  eq('the tutorial stop opens on the arrival-time text', h1, 'Text Tutorial your arrival time');
  /* practice-eta-1: the on-my-way text is already on screen (a sample map time is filled in). */
  ok('  with the on-my-way text already on screen', /I am headed your way now/.test(String(await chrome.eval(`(document.querySelector('textarea[data-bind$=".flow.prearrivalText"]') || {}).value || ''`))));
  await chrome.eval(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act', 'rd-parked'); b.setAttribute('data-id', HSFApp.getShift().stops[0].id); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  await sleep(400);
  ok('  and I\'m parked is refused until the text is sent', await chrome.eval(`!HSFApp.getShift().stops[0].flow.parked`));
  await chrome.eval(`(function(){ var a = window.HSFApp; var st = a.getShift().stops[0];
    var i = document.querySelector('input[data-bind="stop.' + st.id + '.flow.mapsArrival"]'); i.value = '09:10'; i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
  await sleep(600);
  await tap('#actionbar [data-act="rd-eta-text"]');
  await sleep(700);
  const t = await state();
  const opened = (t.sms || []).filter((u) => u.indexOf('sms:') === 0);
  ok('Text opens Messages to the fake number with the ETA words (9:15 AM, five minutes to spare)',
     opened.length === 1 && /^sms:7705550134[?&]body=/.test(opened[0]) && /9%3A15%20AM/.test(opened[0]), opened);
  await tap('#actionbar [data-act="start-driving"]');
  const after = JSON.parse(String(await chrome.eval(`JSON.stringify((function(){ var st = HSFApp.getShift().stops[0];
    return { eta: !!st.flow.etaTextSent, driving: !!st.flow.startedDriving, h1: ((document.querySelector('#main h1') || {}).textContent || '').trim() }; })())`)));
  ok('"I sent it. Start driving" records the ETA and the drive, and shows Drive to', after.eta && after.driving && /^Drive to Tutorial Customer$/.test(after.h1), after);
  /* Finish at once: the score must say what was skipped. */
  await chrome.eval(`(function(){ var a = window.HSFApp; var st = a.getShift().stops[0]; st.flow.step = 'complete'; st.flow.pulledAway = true;
    /* driver-walkthrough-fixes-1: cash is recorded with the amount he has, or the stop does not finish. */
    st.result.payMethod = 'CASH'; st.result.amountCollected = st.amountDue || '255.00'; st.result.reviewOutcome = 'ALREADY REVIEWED'; a.saveShift(); a.render(); return 1; })()`);
  await sleep(400);
  await tap('#actionbar [data-act="finish-stop"]');
  await sleep(800);
  const res = JSON.parse(String(await chrome.eval(`JSON.stringify({ hash: location.hash, h1: ((document.querySelector('#main h1') || {}).textContent || '').trim(),
    missed: Array.prototype.map.call(document.querySelectorAll('[data-result="miss"]'), function (r) { return r.textContent.trim(); }),
    passed: Array.prototype.map.call(document.querySelectorAll('[data-result="pass"]'), function (r) { return r.textContent.trim(); }) })`)));
  eq('finishing the tutorial shows its score', res.hash, '#/presult');
  ok('  scored like the old practice: the ETA steps passed', res.passed.some((x) => /Opened the arrival-time text in Messages/.test(x)) &&
     res.passed.some((x) => /ETA text was sent BEFORE driving/.test(x)), res.passed);
  ok('  and what was skipped is listed as missed', res.missed.some((x) => /Explained the agenda/.test(x)) && res.missed.some((x) => /After photo taken/.test(x)), res.missed);
  await tap('#actionbar [data-act="practice-exit"]');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
await chrome.close();
process.exit(failures ? 1 : 0);
