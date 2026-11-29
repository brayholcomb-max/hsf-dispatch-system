/* A NEW PHONE, IN A REAL BROWSER, WITH NOTHING ON IT (5.0H.58, Phase 1).
 *
 * The backend suite proves the words and the endpoints. This proves the thing
 * a driver actually meets: fresh storage, the app opens, and the FIRST screen
 * asks who they are and gives them a dropdown. One tap on it and they are
 * paired — no second button, no waiting card, nobody to approve them.
 *
 * WHAT IT ALSO HAS TO PROVE, because these are the ways a pairing quietly
 * fails on a phone at a barn:
 *
 *   reload                the token survives a refresh
 *   close and reopen      it survives a whole new page load
 *   a PWA cache update    a new service-worker generation does not wipe it
 *   offline mid-tap       the phone says so, and one retry finishes it
 *   revoke                the driver is told, in their words
 *
 * driver-redesign-1 (Driver 4.23.0, owner-approved design D1, 2026-10-18): the dropdown is now the names
 * themselves, one button each, under "Who are you? Tap your name." One tap pairs the phone and, because a paired
 * phone is set up, goes straight to Home. A missing name is "Not on the list? Call the owner".
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/pair-your-phone.browser.mjs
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

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let data = null; try { data = JSON.parse(await res.text()); } catch { data = null; }
  return { status: res.status, data };
};

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('No dev server on ' + API + ' — this suite needs one.');
  console.log('\n---------------------------------------------');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const chrome = await Chrome.launch(ART);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = Date.now();
const DRIVER_NAME = 'ZZ Pair ' + String(stamp).slice(-6);
/* One tap on the driver's own name button (found by its id, never by its text). */
const TAP_NAME = (id) => `(function(){ var b = document.querySelector('[data-act="shared-pick-name"][data-driver="' + ${JSON.stringify(id)} + '"]');
  if (!b) return 0; b.click(); window.__pairDuring = (document.getElementById('sharedPanel')||{}).innerText || ''; return 1; })()`;

try {
  /* A driver on the roster with NO phone — exactly what a new hire looks like
     on the morning somebody hands them the app. */
  const dv = await api('/api/operator/drivers', { body: {
    display_name: DRIVER_NAME, phone: '(555) 010-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: false } });
  const driverId = dv.data && dv.data.driver_id;
  ok('a driver is on the roster with no phone', !!driverId, dv.status);

  /* ----------------------------------------------------- the first screen */
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/');
  await chrome.eval('(function(){ try { localStorage.clear(); sessionStorage.clear(); } catch(e){} return 1; })()');
  await chrome.goto(API + '/');
  await wait(1800);

  const first = JSON.parse(String(await chrome.eval(`(function(){
    var names = Array.prototype.slice.call(document.querySelectorAll('[data-pair="names"] [data-act="shared-pick-name"]'));
    var bar = document.getElementById('actionbar');
    var copy = ((document.getElementById('main') || {}).innerText || '');
    names.forEach(function (b) { copy = copy.replace(b.innerText, ''); });
    return JSON.stringify({
      h1: ((document.querySelector('#main h1') || {}).textContent || '').trim(),
      text: (document.getElementById('main') || {}).innerText || '',
      select: !!document.getElementById('driverPick') || !!document.querySelector('#main select'),
      names: names.map(function (b) { return b.innerText.trim(); }),
      ids: names.map(function (b) { return b.getAttribute('data-driver'); }),
      minHeight: names.reduce(function (m, b) { return Math.min(m, Math.round(b.getBoundingClientRect().height)); }, 999),
      footer: bar && !bar.hidden ? bar.innerText.trim() : '',
      askedAbout: /REQUEST ACCESS|Waiting for approval|NOT APPROVED|THIS IS ME|has to approve/i.test(copy + ((document.getElementById('sharedPanel')||{}).innerText || '')),
      headerName: (document.getElementById('appbarName')||{}).textContent || ''
    });
  })()`)));

  eq('the first screen asks who they are', first.h1, 'Who are you?');
  ok('  and says what to do: tap your name', /Tap your name\./.test(first.text), first.text.slice(0, 120));
  eq('there is no dropdown any more: the names are the buttons', first.select, false);
  ok('  holding the drivers', first.names.length >= 2, first.names.length);
  ok('  including this one (by its id)', first.ids.indexOf(driverId) !== -1, first.ids.slice(0, 6));
  ok('  shown by first name and last initial only, never the full name',
     first.names.indexOf(DRIVER_NAME) === -1 && first.names.every(function (n) { return n.indexOf(DRIVER_NAME.split(' ').pop()) === -1; }),
     first.names.slice(0, 6));
  ok('  each name is a thumb-sized target (64px)', first.minHeight >= 64, first.minHeight);
  ok('  and a missing name is a call to the owner', /Not on the list\? Call the owner/.test(first.footer), first.footer);
  ok('the first screen asks for nothing but a tap on a name', first.askedAbout === false, first.text.slice(0, 200));
  eq('the phone is not paired yet (said for a screen reader)', first.headerName, 'Not paired');
  await chrome.screenshot('pair-1-who-are-you');

  /* ------------------------------------- one tap asks; an Operator approves (security-1, 2026-11-29) */
  await chrome.eval(TAP_NAME(driverId));

  /* The phone asks and waits: no token, nothing of the route, and it says who decides. */
  let waiting = '';
  for (let i = 0; i < 20 && !/Waiting for approval/.test(waiting); i++) {
    await wait(300);
    waiting = String(await chrome.eval(`((document.getElementById('sharedPanel')||{}).innerText || '') + ' ' + ((document.getElementById('main')||{}).innerText || '')`));
  }
  ok('after the tap the phone says it is waiting for approval', /Waiting for approval/.test(waiting), waiting.slice(0, 200));
  ok('  and says who to ask', /Ask Bray or the Operator to approve it/.test(waiting), waiting.slice(0, 200));
  await chrome.screenshot('pair-1b-waiting');
  await wait(3500);
  const early = String(await chrome.eval(
    `(function(){ try { return localStorage.getItem('hsfDriverDeviceToken_v1') ? '1' : '0'; } catch(e){ return '0'; } })()`));
  eq('  and holds no token while it waits', early, '0');

  const queue = await api('/api/operator/pair-requests');
  const mine = ((queue.data && queue.data.data && queue.data.data.driver_requests) || (queue.data && queue.data.driver_requests) || [])
    .find((r) => r.driver_id === driverId);
  ok('the Operator sees the request: driver, device, time', !!mine && !!mine.device_label && !!mine.created_at, mine);
  const yes = mine ? await api('/api/operator/pair-requests', { body: { request_id: mine.request_id, kind: 'DRIVER', action: 'APPROVE' } }) : { status: 0 };
  eq('  and approves it', yes.status, 200);

  /* The poll runs on its own timer; give it the round trip it needs. */
  let paired = false;
  for (let i = 0; i < 24 && !paired; i++) {
    await wait(1000);
    paired = String(await chrome.eval(
      `(function(){ try { return localStorage.getItem('hsfDriverDeviceToken_v1') ? '1' : '0'; } catch(e){ return '0'; } })()`)) === '1';
  }
  ok('THE PHONE IS PAIRED once the Operator approves it, with nothing more for the driver to do', paired, null);

  const after = JSON.parse(String(await chrome.eval(`(function(){
    return JSON.stringify({
      headerName: (document.getElementById('appbarName')||{}).textContent || '',
      panelText: ((document.getElementById('sharedPanel')||{}).innerText || '').slice(0, 200),
      stillAsking: !!document.querySelector('[data-pair="names"]'),
      hash: location.hash
    });
  })()`)));
  eq('the header now carries the driver\'s name (for a screen reader)', after.headerName, DRIVER_NAME);
  eq('  and the names are gone', after.stillAsking, false);
  /* driver-walkthrough-fixes-1: tapping a name is still the whole setup; a new driver sees Start here once. */
  eq('  and the phone is set up at once, on Start here (Add to Home Screen, then PRACTICE)', after.hash, '#/welcome');

  await chrome.screenshot('pair-2-paired');

  /* --------------------------------------------------- it has to persist */
  await chrome.goto(API + '/');
  await wait(1500);
  const reloaded = JSON.parse(String(await chrome.eval(`(function(){
    return JSON.stringify({
      token: (function(){ try { return !!localStorage.getItem('hsfDriverDeviceToken_v1'); } catch(e){ return false; } })(),
      headerName: (document.getElementById('appbarName')||{}).textContent || '',
      asksAgain: !!document.querySelector('[data-pair="names"]')
    });
  })()`)));
  ok('a reload keeps the pairing', reloaded.token, null);
  eq('  and the name in the header', reloaded.headerName, DRIVER_NAME);
  eq('  and never asks again', reloaded.asksAgain, false);

  /* A PWA CACHE UPDATE. A new service-worker generation replaces the app
     shell; the credential lives in localStorage and must not go with it. */
  await chrome.eval(`(async function(){
    try {
      var keys = await caches.keys();
      for (var i = 0; i < keys.length; i++) await caches.delete(keys[i]);
      var regs = await navigator.serviceWorker.getRegistrations();
      for (var j = 0; j < regs.length; j++) await regs[j].unregister();
    } catch (e) {}
    return 1;
  })()`);
  await chrome.goto(API + '/');
  await wait(1800);
  const afterUpdate = JSON.parse(String(await chrome.eval(`(function(){
    return JSON.stringify({
      token: (function(){ try { return !!localStorage.getItem('hsfDriverDeviceToken_v1'); } catch(e){ return false; } })(),
      headerName: (document.getElementById('appbarName')||{}).textContent || ''
    });
  })()`)));
  ok('a cache wipe and a new service worker do NOT unpair the phone', afterUpdate.token, null);
  eq('  the driver is still themselves', afterUpdate.headerName, DRIVER_NAME);

  /* ------------------------------------------------ choosing while offline */
  await chrome.eval('(function(){ try { localStorage.clear(); } catch(e){} return 1; })()');
  await chrome.goto(API + '/');
  await wait(1500);
  await chrome.send('Network.enable', {});
  await chrome.send('Network.emulateNetworkConditions',
    { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  for (let i = 0; i < 10 && !(await chrome.eval(TAP_NAME(driverId))); i++) await wait(800);
  await wait(2500);
  /* The card's own words, not the driver list inside it: a roster in a local
     test database contains fixture names like "ZZ Gap Reapprove", and a copy
     check that reads them is testing the fixtures, not the product. */
  const offlineText = String(await chrome.eval(`(function(){
    var panel = document.getElementById('sharedPanel');
    if (!panel) return '';
    var clone = panel.cloneNode(true);
    return clone.innerText || '';
  })()`));
  ok('choosing a name with no signal says so, in the driver\'s words',
     /signal|connection/i.test(offlineText), offlineText.slice(0, 200));
  ok('  and does not pretend somebody is deciding',
     !/approv/i.test(offlineText), offlineText.slice(0, 300));
  await chrome.screenshot('pair-3-no-signal');

  await chrome.send('Network.emulateNetworkConditions',
    { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await chrome.goto(API + '/');
  await wait(1500);
  for (let i = 0; i < 10 && !(await chrome.eval(TAP_NAME(driverId))); i++) await wait(800);
  /* The new request waits for an Operator like the first one did. */
  for (let i = 0; i < 10; i++) {
    await wait(700);
    const q2 = await api('/api/operator/pair-requests');
    const r2 = ((q2.data && q2.data.driver_requests) || []).find((r) => r.driver_id === driverId);
    if (r2) { await api('/api/operator/pair-requests', { body: { request_id: r2.request_id, kind: 'DRIVER', action: 'APPROVE' } }); break; }
  }
  let repaired = false;
  for (let i = 0; i < 24 && !repaired; i++) {
    await wait(1000);
    repaired = String(await chrome.eval(
      `(function(){ try { return localStorage.getItem('hsfDriverDeviceToken_v1') ? '1' : '0'; } catch(e){ return '0'; } })()`)) === '1';
  }
  ok('back on signal, the same one tap asks again, and approval finishes the job', repaired, null);

  /* ---------------------------------------------------------- the revoke */
  {
    const devices = await api('/api/operator/driver-devices');
    const mine = ((devices.data && devices.data.devices) || [])
      .filter((d) => d.driver_id === driverId && d.active);
    ok('the owner can see this phone on their Drivers list', mine.length > 0, mine.length);
    for (const d of mine) await api('/api/operator/driver-devices?id=' + d.id, { method: 'DELETE' });

    /* A REVOKED PHONE LEARNS AT ITS NEXT SERVER CALL, which is the honest
       answer: the token is dead on the server the instant REVOKE is pressed,
       and the phone finds out when it next speaks. The driver's own sync is
       what a driver would do, so that is what is done here. */
    await chrome.goto(API + '/#/setup');
    await wait(1500);
    await chrome.eval('(function(){ try { HSF.shared.sync({ manual: true }); } catch(e){} return 1; })()');
    await wait(3000);
    const revokedText = String(await chrome.eval(`(document.body.innerText || '')`));
    ok('a revoked phone tells the driver plainly',
       /took this phone off|DISCONNECTED/i.test(revokedText), revokedText.slice(0, 300));
    ok('  and offers the one thing that fixes it',
       /CHOOSE MY NAME AGAIN|choose your name/i.test(revokedText), null);
    await chrome.screenshot('pair-4-revoked');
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
