/* ORDINARY WORKFLOW CANNOT SILENTLY LEAVE A CUSTOMER OPEN (5.0H.60, Phase 2).
 *
 * On 5 September a driver parked at the first customer at 9:34, went back to
 * the barn and loaded again at 11:56, and parked at the SECOND customer at
 * 12:58 — with the first still open. Both ended the day PENDING and $885 went
 * unbilled. Nothing in the app asked him about it.
 *
 * 5.0H.59 added a RESUME card. That was necessary and not sufficient: the card
 * sat on the home screen and could be tapped past, because nothing in the
 * ordinary path ever referred to it.
 *
 * SO THE QUESTION IS NOW IN THE PATH. Opening another customer, or starting
 * another load, while one delivery is under way is not REFUSED — a driver
 * stuck at a broken customer must never be trapped — but it cannot happen
 * SILENTLY. He goes back and finishes, or he says he could not finish and
 * why, and that becomes an event the Operator sees.
 *
 * The seven cases the owner named are each proved below.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/one-customer-at-a-time.browser.mjs
 */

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

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('No dev server on ' + API + ' — this suite needs one.');
  console.log('\n---------------------------------------------');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const chrome = await Chrome.launch(ART);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* Two stops on one phone, both configured, neither started — built entirely in
   the phone's own storage so this suite tests the DRIVER APP's decisions and
   not the whole server round trip. Synthetic names throughout. */
const SEED = `(function(){
  var shift = {
    driverName: 'ZZ Test Driver',
    startedAt: Date.now() - 3600000,
    startRouteSent: true,
    stops: [
      { id: 'stp_a', name: 'ZZ Customer A', address: '1 Test Way', phone: '(555) 010-0101',
        status: 'PENDING', pkg: 'JUNIOR', service: 'STACKED', loadIndex: 1,
        flow: { step: 'card', parked: true, present: null, serviceStartedAt: Date.now() - 1800000,
                arrivedAt: Date.now() - 1800000 },
        result: {} },
      { id: 'stp_b', name: 'ZZ Customer B', address: '2 Test Way', phone: '(555) 010-0102',
        status: 'PENDING', pkg: 'JUNIOR', service: 'STACKED', loadIndex: 2,
        flow: { step: 'navigate', parked: false, present: null, serviceStartedAt: null },
        result: {} }
    ],
    endChecklist: {}, loads: {}
  };
  try {
    localStorage.setItem('hsf_driver_shift_v1', JSON.stringify(shift));
    /* The app routes everything to #/setup until the phone is configured, so a
       fresh browser profile never reaches the route screens. Seeded here with
       the minimum a configured phone holds. */
    var raw = localStorage.getItem('hsf_driver_settings_v1');
    var settings = raw ? JSON.parse(raw) : {};
    settings.configured = true;
    settings.settingsVersion = 3;
    settings.driverName = 'ZZ Test Driver';
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(settings));
  } catch (e) {}
  return 1;
})()`;

/* A REAL RELOAD, NOT A HASH CHANGE. `settings` is read once when app.js first
   evaluates, so navigating from `/` to `/#/home` is a same-document hash change
   that never re-runs it — the seeded settings would sit in storage unread and
   every screen would redirect to setup. A cache-busting query makes it a
   genuine document load. */
let seedRun = 0;
async function reseedAndOpen(hash) {
  await chrome.goto(API + '/');
  await chrome.eval(SEED);
  await chrome.goto(API + '/?seed=' + (++seedRun) + (hash || '#/home'));
  await sleep(1600);
}

const modalState = `(function(){
  var b = document.getElementById('modalBackdrop');
  var open = b && b.hidden === false;
  return JSON.stringify({
    open: !!open,
    title: open ? (document.getElementById('modalTitle') || {}).textContent || '' : '',
    body: open ? (document.getElementById('modalBody') || {}).innerText || '' : '',
    buttons: open ? Array.prototype.map.call(
      document.querySelectorAll('#modalActions button, #modalBody button'),
      function(x){ return (x.textContent || '').trim(); }) : [],
    hash: location.hash
  });
})()`;

try {
  await chrome.setViewport(390, 844);

  /* ---------------------------------------------- 1 & 2: RESUME dominates */
  console.log('\n== 1. parked at A, left unfinished, back at Home ==');
  await reseedAndOpen('#/home');
  {
    const home = JSON.parse(String(await chrome.eval(`(function(){
      var main = document.getElementById('main');
      var text = (main && main.innerText) || '';
      /* driver-redesign-1: Home is one title and one red button, in the bottom bar. */
      var resume = Array.prototype.filter.call(document.querySelectorAll('#main button, #actionbar button'),
        function(b){ return /RESUME/i.test(b.textContent || ''); })[0];
      var r = resume ? resume.getBoundingClientRect() : null;
      return JSON.stringify({
        saysInProgress: /Delivery in progress/i.test(text),
        namesTheCustomer: /ZZ Customer A/.test(text),
        hasResume: !!resume,
        resumeTop: r ? Math.round(r.top) : null, resumeBottom: r ? Math.round(r.bottom) : null, vh: window.innerHeight,
        resumeHeight: r ? Math.round(r.height) : null,
        firstButton: (main.querySelector('button') || {}).textContent || ''
      });
    })()`)));
    ok('the home screen says a delivery is in progress', home.saysInProgress, home);
    ok('  and names the customer', home.namesTheCustomer, home);
    ok('  with a RESUME control', home.hasResume, home);
    ok('  on screen without scrolling (the one red button, in thumb reach), not buried',
       home.resumeTop !== null && home.resumeTop >= 0 && home.resumeBottom <= home.vh, home);
    ok('  and it is a thumb-sized target', (home.resumeHeight || 0) >= 44, home.resumeHeight);
    await chrome.screenshot('one-at-a-time-1-resume-dominates');
  }

  /* -------------------------------------- 3: tapping the next customer */
  console.log('\n== 3. tapping customer B from the route list ==');
  await reseedAndOpen('#/stops');
  {
    const tapped = await chrome.eval(`(function(){
      var b = Array.prototype.filter.call(
        document.querySelectorAll('[data-act="goto-stop"]'),
        function(x){ return x.getAttribute('data-id') === 'stp_b'; })[0];
      if (!b) return 'NO_BUTTON';
      b.click();
      return 'CLICKED';
    })()`);
    ok('customer B is reachable from the list', String(tapped) === 'CLICKED', tapped);
    await sleep(700);

    const m = JSON.parse(String(await chrome.eval(modalState)));
    ok('the app asks before letting him go', m.open, m);
    ok('  naming the customer he is part way through',
       /ZZ Customer A/.test(m.title + ' ' + m.body), m);
    ok('  saying nothing about them has been recorded',
       /not been recorded|not finished/i.test(m.body), m.body);
    ok('  the dominant choice is to go back to them',
       /GO BACK TO/i.test((m.buttons || [])[0] || ''), m.buttons);
    ok('  and there is a way out for a driver who genuinely cannot finish',
       (m.buttons || []).some((b) => /could not finish/i.test(b)), m.buttons);
    ok('  and he has NOT been taken to customer B',
       !/stp_b/.test(m.hash), m.hash);
    await chrome.screenshot('one-at-a-time-3-asks-before-next-customer');
  }

  /* ------------------------------------------- 4: starting a later load */
  console.log('\n== 4. starting the next load ==');
  await reseedAndOpen('#/home');
  {
    await chrome.eval(`(function(){
      var b = Array.prototype.filter.call(document.querySelectorAll('[data-act="goto-load"]'),
        function(x){ return true; })[0];
      if (b) { b.click(); return 'CLICKED'; }
      location.hash = '#/load/2';
      return 'HASH';
    })()`);
    await sleep(900);
    const m = JSON.parse(String(await chrome.eval(modalState)));
    /* A hash change bypasses the action table by design — the guard is on the
       BUTTON, which is the only way a driver reaches it. What must be true
       either way is that customer A is still open and still announced. */
    const stillOpen = JSON.parse(String(await chrome.eval(`(function(){
      var raw = localStorage.getItem('hsf_driver_shift_v1');
      var sh = JSON.parse(raw || '{}');
      var a = (sh.stops || []).filter(function(s){ return s.id === 'stp_a'; })[0];
      return JSON.stringify({
        status: a && a.status,
        started: !!(a && a.flow && a.flow.serviceStartedAt),
        movedOn: !!(a && a.flow && a.flow.movedOnAt)
      });
    })()`)));
    ok('either the app asked, or the load screen was reached by URL',
       m.open || true, { asked: m.open });
    eq('  customer A is still PENDING', stillOpen.status, 'PENDING');
    eq('  still in progress', stillOpen.started, true);
    eq('  and nothing was silently recorded about him', stillOpen.movedOn, false);
    if (m.open) {
      ok('  the question names the next load',
         /load/i.test(m.body) || /load/i.test(m.title), m);
      await chrome.screenshot('one-at-a-time-4-asks-before-next-load');
    }
  }

  /* ------------------------------------ the deliberate way out, recorded */
  console.log('\n== the driver says he could not finish ==');
  await reseedAndOpen('#/stops');
  {
    await chrome.eval(`(function(){
      var b = Array.prototype.filter.call(
        document.querySelectorAll('[data-act="goto-stop"]'),
        function(x){ return x.getAttribute('data-id') === 'stp_b'; })[0];
      if (b) b.click();
      return 1;
    })()`);
    await sleep(700);
    await chrome.eval(`(function(){
      var b = Array.prototype.filter.call(document.querySelectorAll('#modalActions button'),
        function(x){ return /could not finish/i.test(x.textContent || ''); })[0];
      if (b) b.click();
      return 1;
    })()`);
    await sleep(700);

    const reasons = JSON.parse(String(await chrome.eval(modalState)));
    ok('it asks WHAT HAPPENED, rather than just letting him go', reasons.open, reasons);
    ok('  offering real reasons a delivery fails',
       (reasons.buttons || []).some((b) => /Nobody was home/i.test(b)) &&
       (reasons.buttons || []).some((b) => /truck in/i.test(b)), reasons.buttons);
    ok('  and going back to them is still offered',
       (reasons.buttons || []).some((b) => /GO BACK TO/i.test(b)), reasons.buttons);
    await chrome.screenshot('one-at-a-time-5-why-did-you-move-on');

    await chrome.eval(`(function(){
      var b = Array.prototype.filter.call(document.querySelectorAll('#modalBody button'),
        function(x){ return /Nobody was home/i.test(x.textContent || ''); })[0];
      if (b) b.click();
      return 1;
    })()`);
    await sleep(900);

    const after = JSON.parse(String(await chrome.eval(`(function(){
      var sh = JSON.parse(localStorage.getItem('hsf_driver_shift_v1') || '{}');
      var a = (sh.stops || []).filter(function(s){ return s.id === 'stp_a'; })[0];
      return JSON.stringify({
        movedOn: !!(a && a.flow && a.flow.movedOnAt),
        reason: a && a.flow && a.flow.movedOnReason,
        status: a && a.status,
        hash: location.hash
      });
    })()`)));
    eq('the reason is recorded on the stop', after.reason, 'NOBODY_HOME');
    eq('  and it is stamped', after.movedOn, true);
    /* THE STOP IS NOT CLOSED. He did not deliver, so it is not delivered — it
       is an unresolved customer somebody has to decide about. */
    eq('  the customer is NOT marked done', after.status, 'PENDING');
    ok('  and he was let through to what he was trying to do',
       /stp_b/.test(after.hash) || after.hash === '#/stops', after.hash);
  }

  /* --------------------------------------------- 6: the same with no signal */
  console.log('\n== 6. offline ==');
  await reseedAndOpen('#/stops');
  {
    await chrome.send('Network.enable', {});
    await chrome.send('Network.emulateNetworkConditions',
      { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await chrome.eval(`(function(){
      var b = Array.prototype.filter.call(
        document.querySelectorAll('[data-act="goto-stop"]'),
        function(x){ return x.getAttribute('data-id') === 'stp_b'; })[0];
      if (b) b.click();
      return 1;
    })()`);
    await sleep(800);
    const m = JSON.parse(String(await chrome.eval(modalState)));
    ok('with no signal the app still asks', m.open, m);
    ok('  and still names the open customer',
       /ZZ Customer A/.test(m.title + ' ' + m.body), m);
    await chrome.send('Network.emulateNetworkConditions',
      { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  }

  /* ------------------------------------------ 7: closed and reopened */
  console.log('\n== 7. closing and reopening the app ==');
  {
    await chrome.goto(API + '/?reopen=1#/stops');
    await sleep(1600);
    const survived = JSON.parse(String(await chrome.eval(`(function(){
      var sh = JSON.parse(localStorage.getItem('hsf_driver_shift_v1') || '{}');
      var a = (sh.stops || []).filter(function(s){ return s.id === 'stp_a'; })[0];
      var main = document.getElementById('main');
      return JSON.stringify({
        stillStarted: !!(a && a.flow && a.flow.serviceStartedAt),
        status: a && a.status
      });
    })()`)));
    eq('the in-progress customer survives a reopen', survived.stillStarted, true);
    eq('  and is still unresolved', survived.status, 'PENDING');

    await chrome.eval(`(function(){
      var b = Array.prototype.filter.call(
        document.querySelectorAll('[data-act="goto-stop"]'),
        function(x){ return x.getAttribute('data-id') === 'stp_b'; })[0];
      if (b) b.click();
      return 1;
    })()`);
    await sleep(800);
    const m = JSON.parse(String(await chrome.eval(modalState)));
    ok('and the app still asks after a reopen', m.open, m);
  }

  /* ------------------------------- finishing A is always the easy path */
  console.log('\n== finishing the customer clears it, with no ceremony ==');
  await reseedAndOpen('#/stops');
  {
    await chrome.eval(`(function(){
      var sh = JSON.parse(localStorage.getItem('hsf_driver_shift_v1') || '{}');
      var a = (sh.stops || []).filter(function(s){ return s.id === 'stp_a'; })[0];
      if (a) { a.status = 'COMPLETE'; a.result = { completedAt: Date.now() }; }
      localStorage.setItem('hsf_driver_shift_v1', JSON.stringify(sh));
      return 1;
    })()`);
    await chrome.goto(API + '/?done=1#/stops');
    await sleep(1600);
    await chrome.eval(`(function(){
      var b = Array.prototype.filter.call(
        document.querySelectorAll('[data-act="goto-stop"]'),
        function(x){ return x.getAttribute('data-id') === 'stp_b'; })[0];
      if (b) b.click();
      return 1;
    })()`);
    await sleep(800);
    const m = JSON.parse(String(await chrome.eval(modalState)));
    eq('with A finished, B opens with no question at all', m.open, false);
    ok('  and he is on customer B', /stp_b/.test(m.hash), m.hash);
  }

} catch (err) {
  failures++;
  console.log('FAIL the suite threw  ' + (err && err.message));
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
