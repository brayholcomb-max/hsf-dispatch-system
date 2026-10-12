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
    var panel = document.getElementById('sharedPanel');
    var sel = document.getElementById('driverPick');
    var text = document.body.innerText || '';
    return JSON.stringify({
      panelText: (panel && panel.innerText || '').slice(0, 400),
      hasSelect: !!sel,
      selectTag: sel ? sel.tagName : null,
      optionCount: sel ? sel.options.length : 0,
      firstOption: sel && sel.options[0] ? sel.options[0].text : null,
      lastOption: sel && sel.options[sel.options.length-1] ? sel.options[sel.options.length-1].text : null,
      names: sel ? Array.prototype.map.call(sel.options, function(o){ return o.text; }) : [],
      ids: sel ? Array.prototype.map.call(sel.options, function(o){ return o.value; }) : [],
      selectHeight: sel ? Math.round(sel.getBoundingClientRect().height) : 0,
      askedAbout: (function(){
        /* The card's copy, with the driver list taken out — see the note on
           the offline check below. */
        var p = document.getElementById('sharedPanel');
        if (!p) return false;
        var c = p.cloneNode(true);
        var s2 = c.querySelector('#driverPick');
        if (s2) s2.remove();
        return /REQUEST ACCESS|Waiting for approval|NOT APPROVED|THIS IS ME|has to approve/i
          .test(c.innerText || '');
      })(),
      headerName: (document.getElementById('appbarName')||{}).textContent || ''
    });
  })()`)));

  ok('the first screen asks who they are', /WHO ARE YOU\?/.test(first.panelText), first.panelText.slice(0, 120));
  ok('  and calls it pairing this phone', /PAIR YOUR PHONE/.test(first.panelText), null);
  eq('the control is a real dropdown', first.selectTag, 'SELECT');
  ok('  holding the drivers', first.optionCount >= 3, first.optionCount);
  ok('  including this one (by its id)', first.ids.indexOf(driverId) !== -1, first.ids.slice(0, 6));
  ok('  shown by first name and last initial only, never the full name',
     first.names.indexOf(DRIVER_NAME) === -1 && first.names.every(function (n) { return n.indexOf(DRIVER_NAME.split(' ').pop()) === -1 || n.indexOf('Tap here') === 0; }),
     first.names.slice(0, 6));
  ok('  led by an instruction, not by somebody else\'s name',
     /choose your name/i.test(String(first.firstOption)), first.firstOption);
  ok('  and ending with a way out for a missing name',
     /not on this list/i.test(String(first.lastOption)), first.lastOption);
  ok('the dropdown is a thumb-sized target', first.selectHeight >= 44, first.selectHeight);
  ok('NOTHING on screen mentions an approval, a request or a second tap',
     first.askedAbout === false, first.panelText.slice(0, 200));
  eq('the header says the phone is not paired yet', first.headerName, 'Not paired');

  await chrome.screenshot('pair-1-who-are-you');

  /* ------------------------------------------------- one tap, and paired */
  await chrome.eval(`(function(){
    var sel = document.getElementById('driverPick');
    var want = ${JSON.stringify(driverId)};   /* the option VALUE is the opaque id; its text is a short name */
    for (var i = 0; i < sel.options.length; i++) {
      if (sel.options[i].value === want) { sel.selectedIndex = i; break; }
    }
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    /* DP1: the token is now collected on a poll a quarter of a second after the request, so the
       card that shows while it works is read in the same turn as the tap, not 400 ms later. */
    window.__pairDuring = (document.getElementById('sharedPanel')||{}).innerText || '';
    return 1;
  })()`);

  /* The card that shows while the token is collected. */
  await wait(400);
  const during = String(await chrome.eval(`window.__pairDuring || ''`));
  ok('while it works, it says it is pairing the phone',
     /Pairing this phone/i.test(during) || /set up as/i.test(during), during.slice(0, 160));
  ok('  and never says anybody is deciding',
     !/approv|waiting for/i.test(during), during.slice(0, 160));

  /* The poll runs on its own timer; give it the round trip it needs. */
  let paired = false;
  for (let i = 0; i < 24 && !paired; i++) {
    await wait(1000);
    paired = String(await chrome.eval(
      `(function(){ try { return localStorage.getItem('hsfDriverDeviceToken_v1') ? '1' : '0'; } catch(e){ return '0'; } })()`)) === '1';
  }
  ok('THE PHONE IS PAIRED, with one tap and nothing else', paired, null);

  const after = JSON.parse(String(await chrome.eval(`(function(){
    return JSON.stringify({
      headerName: (document.getElementById('appbarName')||{}).textContent || '',
      panelText: ((document.getElementById('sharedPanel')||{}).innerText || '').slice(0, 200),
      stillAsking: !!document.getElementById('driverPick')
    });
  })()`)));
  eq('the header now carries the driver\'s name beside the logo', after.headerName, DRIVER_NAME);
  eq('  and the pairing card is gone', after.stillAsking, false);

  await chrome.screenshot('pair-2-paired');

  /* --------------------------------------------------- it has to persist */
  await chrome.goto(API + '/');
  await wait(1500);
  const reloaded = JSON.parse(String(await chrome.eval(`(function(){
    return JSON.stringify({
      token: (function(){ try { return !!localStorage.getItem('hsfDriverDeviceToken_v1'); } catch(e){ return false; } })(),
      headerName: (document.getElementById('appbarName')||{}).textContent || '',
      asksAgain: !!document.getElementById('driverPick')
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
  await chrome.eval(`(function(){
    var sel = document.getElementById('driverPick');
    if (!sel) return 0;
    var want = ${JSON.stringify(driverId)};   /* the option VALUE is the opaque id; its text is a short name */
    for (var i = 0; i < sel.options.length; i++) {
      if (sel.options[i].value === want) { sel.selectedIndex = i; break; }
    }
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return 1;
  })()`);
  await wait(2500);
  /* The card's own words, not the driver list inside it: a roster in a local
     test database contains fixture names like "ZZ Gap Reapprove", and a copy
     check that reads them is testing the fixtures, not the product. */
  const offlineText = String(await chrome.eval(`(function(){
    var panel = document.getElementById('sharedPanel');
    if (!panel) return '';
    var clone = panel.cloneNode(true);
    var sel = clone.querySelector('#driverPick');
    if (sel) sel.remove();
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
  await chrome.eval(`(function(){
    var sel = document.getElementById('driverPick');
    if (!sel) return 0;
    var want = ${JSON.stringify(driverId)};   /* the option VALUE is the opaque id; its text is a short name */
    for (var i = 0; i < sel.options.length; i++) {
      if (sel.options[i].value === want) { sel.selectedIndex = i; break; }
    }
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return 1;
  })()`);
  let repaired = false;
  for (let i = 0; i < 24 && !repaired; i++) {
    await wait(1000);
    repaired = String(await chrome.eval(
      `(function(){ try { return localStorage.getItem('hsfDriverDeviceToken_v1') ? '1' : '0'; } catch(e){ return '0'; } })()`)) === '1';
  }
  ok('back on signal, the same one tap finishes the job', repaired, null);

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
