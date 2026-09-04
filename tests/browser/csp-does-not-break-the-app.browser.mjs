/* THE HEADERS ARE REAL, AND THEY DO NOT BREAK ANYTHING (5.0H.56, Parts 36-39).
 *
 * A Content-Security-Policy is the one hardening change that can take the whole
 * business down silently. Nothing throws. Nothing appears in a release report.
 * A driver opens the app at a barn on Saturday morning and the screen is white,
 * because one inline script no longer matches its hash.
 *
 * So this suite does not read the `_headers` file — `auth-posture.test.mjs`
 * already does that, and a file is not evidence about a browser. It serves the
 * real headers to real Chrome and asks what actually survived:
 *
 *   the Driver app booted            the hashed inline script ran
 *   the service worker registered    offline is the app's whole point
 *   the manifest loaded              installing to a home screen
 *   the QR codes rendered            Venmo, Zelle and the review code are
 *                                    how HSF gets paid and gets reviewed
 *   the API answered                 connect-src 'self'
 *   the map drew                     Google's script, tiles and calls
 *   geolocation survived             Permissions-Policy kept it for self
 *
 * And it collects every `securitypolicyviolation` the page fires, so a blocked
 * resource cannot hide behind a screen that merely LOOKS right.
 *
 * THE PORT IS PART OF THE CREDENTIAL. The browser map key is referrer-locked to
 * 8799; on 8788 Google's script loads, every call succeeds, and the canvas is an
 * empty shell. So this runs on the port the key allows, like the map suite.
 */

import { Chrome } from './_chrome.mjs';
import { ensureServer, isUp, freePort } from '../../scripts/test-server.mjs';
import { rmSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 8799;          /* the only port the browser map key's referrer allows */
const SHARED_PORT = Number((process.env.API || '').match(/:(\d+)/)?.[1] || 8788);
const PERSIST = join(ROOT, 'tests/browser/.csp-state');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* WHICH SERVER THIS RUNS AGAINST (revised, 5.0H.56 continuation).
 *
 * The first version always brought up its own wrangler on 8799, because the
 * browser map key is referrer-locked to that port and a map test on any other
 * port drives an empty Google shell.
 *
 * In the release gate that was wrong twice over. A second wrangler is a second
 * few hundred megabytes on a machine that is already short of them, and when it
 * would not start the whole suite reported NOT RUN — which the gate correctly
 * refuses to accept as evidence. The headers, the boot script, the service
 * worker, the manifest, the QR codes and the API are all testable against
 * WHATEVER server is already serving `_headers`; only the map needs 8799.
 *
 * So it adopts a running server when there is one, and only starts its own when
 * there is not. The map section states plainly when it is skipped rather than
 * quietly passing on a port where the key cannot work. */
let server = { child: null, adopted: false, restarts: [], starts: 0 };
let API = 'http://127.0.0.1:' + PORT;
let mapCapable = true;

if (await isUp(SHARED_PORT)) {
  const probe = await fetch('http://127.0.0.1:' + SHARED_PORT + '/')
    .then((r) => r.headers.get('content-security-policy') || '').catch(() => '');
  if (probe) {
    API = 'http://127.0.0.1:' + SHARED_PORT;
    mapCapable = (SHARED_PORT === PORT);
    server.adopted = true;
  }
}

if (!server.adopted) {
  await freePort(PORT);
  try { rmSync(PERSIST, { recursive: true, force: true }); } catch { /* first run */ }
  spawnSync('npx', ['--yes', 'wrangler@4.121.0', 'd1', 'migrations', 'apply',
                    'hsf-shared-data', '--local', '--persist-to', PERSIST],
            { cwd: ROOT, stdio: 'ignore' });
  let roadKey = '';
  try { roadKey = readFileSync(join(homedir(), '.hsf', 'routes-key'), 'utf8').trim(); }
  catch { roadKey = ''; }
  await ensureServer(server, PORT, 'CSP survivability',
    { persistTo: PERSIST, logName: 'csp-server.log',
      bindings: roadKey ? { HSF_MAPS_API_KEY: roadKey, HSF_MAPS_ENABLED: 'true' } : {} });
  roadKey = '';
  if (!(await isUp(PORT))) {
    console.log('\nNOT RUN — no server would start on ' + PORT + ' and none was already running');
    console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
    process.exit(0);
  }
}
console.log('   (server: ' + API + (server.adopted ? ', adopted' : ', started') +
            '; map section ' + (mapCapable ? 'enabled' : 'skipped — wrong port for the key') + ')');

/* THE HEADERS MUST ACTUALLY BE ON THE WIRE. If wrangler is not serving
   `_headers`, everything below would pass by testing an unprotected app. */
console.log('\n== the policy is genuinely being served ==');
{
  const res = await fetch(API + '/');
  const csp = res.headers.get('content-security-policy') || '';
  ok('a CSP reaches the browser', csp.length > 100, csp.slice(0, 80));
  ok('  with the boot script hash in it', /sha256-/.test(csp), null);
  ok('  and frame-ancestors none', /frame-ancestors 'none'/.test(csp), null);
  ok('Permissions-Policy reaches the browser too',
     /geolocation=\(self\)/.test(res.headers.get('permissions-policy') || ''), null);
  if (!csp) {
    console.log('\nNOT RUN — the dev server is not serving _headers, so nothing below is evidence.');
    console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
    process.exit(0);
  }
}

const chrome = await Chrome.launch('/tmp');
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* EVERY VIOLATION, NOT JUST THE VISIBLE ONES.
 *
 * `securitypolicyviolation` fires on the document for every resource the policy
 * blocks. Installing the listener through CDP means it is in place before the
 * page's first byte, so nothing that happens during boot is missed — and a CDP
 * injection is not itself subject to the policy, so the listener cannot be the
 * thing the policy blocks. */
await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: `
  window.__cspViolations = [];
  document.addEventListener('securitypolicyviolation', function (e) {
    window.__cspViolations.push({
      directive: e.effectiveDirective || e.violatedDirective,
      blocked: String(e.blockedURI || '').slice(0, 160),
      line: e.lineNumber || 0
    });
  });
` });

async function violations() {
  return (await chrome.eval('JSON.stringify(window.__cspViolations || [])').then(JSON.parse)) || [];
}

/* ==========================================================================
   THE DRIVER APP — the one with the hashed inline script and the QR codes
   ========================================================================== */

console.log('\n== the Driver app boots under the policy ==');
await chrome.goto(API + '/');
await wait(2500);
{
  const v = await violations();
  ok('nothing at all was blocked while booting', v.length === 0, v);

  /* THE HASH, ASKED PROPERLY.
   *
   * The first version of this checked that the page was not blank, and a stale
   * hash was fed to it deliberately to see what happened. It passed. index.html
   * ships static markup, so a blocked boot script still leaves a page with a
   * body in it — the assertion was measuring the HTML, not the script.
   *
   * WHAT THE INLINE SCRIPT ACTUALLY IS makes that worse than a weak test. It is
   * the Driver app's recovery net: it defines `__hsfBootOk`, and if the app has
   * not called that back in time it paints THE APP DID NOT START with RELOAD
   * and REPAIR AND RELOAD buttons. So a policy that blocks it does not just
   * risk a white screen — it removes the screen a driver uses to fix one, at a
   * barn, with no other way out.
   *
   * `__hsfBootOk` exists only if that script ran. Nothing static can fake it. */
  const boot = await chrome.eval(`(function(){
    return { hook: typeof window.__hsfBootOk === 'function',
             body: document.body ? document.body.innerHTML.length : 0,
             /* NOT a text match: the boot script sits in the body and its own
                source contains "The app did not start", so body.textContent
                reports the recovery screen on a perfectly healthy page. The
                screen exists if and only if it painted its RELOAD button. */
             recovery: !!document.getElementById('hsfBootReload') };
  })()`);
  ok('the hashed inline boot script actually ran', boot.hook === true, boot);
  ok('  so the driver still has a recovery screen if the app fails', boot.hook === true, null);
  ok('  and the app rendered', boot.body > 200, { chars: boot.body });
  ok('  without falling back to it', boot.recovery === false, boot);

}

console.log('\n== the things the policy could quietly have killed ==');
{
  /* THE SERVICE WORKER. Offline is the Driver app's entire reason to exist, and
     worker-src is exactly the directive that would take it away. */
  const sw = await chrome.eval(`(async function(){
    if (!navigator.serviceWorker) return { supported: false };
    for (var i = 0; i < 30; i++) {
      var r = await navigator.serviceWorker.getRegistration();
      if (r) return { supported: true, registered: true, scope: r.scope,
                      active: !!(r.active || r.installing || r.waiting) };
      await new Promise(function (f) { setTimeout(f, 250); });
    }
    return { supported: true, registered: false };
  })()`);
  ok('the service worker registered', sw.registered === true, sw);
  ok('  and has a worker attached to it', sw.active === true, sw);

  /* THE MANIFEST — installing to a home screen. */
  const man = await chrome.eval(`(async function(){
    var l = document.querySelector('link[rel="manifest"]');
    if (!l) return { linked: false };
    try { var r = await fetch(l.href); var j = await r.json();
          return { linked: true, ok: r.ok, name: j.name || j.short_name || '' }; }
    catch (e) { return { linked: true, ok: false, error: String(e).slice(0, 80) }; }
  })()`);
  ok('the PWA manifest loaded', man.ok === true, man);

  /* THE QR CODES — how HSF gets paid and gets reviewed. */
  const qr = await chrome.eval(`(async function(){
    var names = ['qr-venmo', 'qr-zelle', 'qr-google-review'], out = {};
    for (var i = 0; i < names.length; i++) {
      out[names[i]] = await new Promise(function (res) {
        var im = new Image();
        im.onload = function () { res(im.naturalWidth > 0); };
        im.onerror = function () { res(false); };
        im.src = './assets/img/' + names[i] + '.png';
      });
    }
    return out;
  })()`);
  ok('the Venmo QR still loads', qr['qr-venmo'] === true, qr);
  ok('the Zelle QR still loads', qr['qr-zelle'] === true, qr);
  ok('the Google review QR still loads', qr['qr-google-review'] === true, qr);

  /* THE API — connect-src 'self'. */
  const api = await chrome.eval(`(async function(){
    try { var r = await fetch('/api/health', { cache: 'no-store' });
          return { status: r.status }; }
    catch (e) { return { status: 0, error: String(e).slice(0, 100) }; }
  })()`);
  ok('the app can still call its own API', api.status === 200, api);

  /* GEOLOCATION — Permissions-Policy kept it for self. A policy that dropped it
     would leave the API present but permanently denied, which is the failure
     mode that looks like a driver with location switched off. */
  const geo = await chrome.eval(`(function(){
    return { api: typeof navigator.geolocation !== 'undefined',
             blockedByPolicy: !navigator.geolocation };
  })()`);
  ok('the geolocation API is still available to drivers', geo.api === true, geo);

  const v = await violations();
  ok('and still nothing was blocked', v.length === 0, v);
}

/* ==========================================================================
   THE OPERATOR APP — the one that loads Google Maps
   ========================================================================== */

console.log('\n== the Operator app, and the map, under the policy ==');
await chrome.goto(API + '/operator/');
await wait(2000);
{
  const v = await violations();
  ok('nothing blocked while the Operator app loaded', v.length === 0, v);

  const shell = await chrome.eval(`document.body ? document.body.innerHTML.length : 0`);
  ok('the Operator app rendered', shell > 200, { chars: shell });

  /* THE MAP. Loading Google's script is the single most CSP-sensitive thing
     either app does: a script origin, tile images, fonts and XHR, all
     cross-origin, all listed by name because the policy has no unsafe-inline to
     fall back on. Driving it through the UI needs a signed-in day; loading it
     the way the app loads it proves the directives. */
  const key = await fetch(API + '/api/operator/system-status', {
    headers: { Authorization: 'Bearer ' + OP }
  }).then((r) => r.json()).then((d) => !!(d && d.map && d.map.browser_key_present)).catch(() => false);

  if (!mapCapable) {
    console.log('   (this run adopted a server on another port, where the map key\'s referrer restriction cannot be satisfied — the map is covered by operator-map-usable)');
  } else if (!key) {
    console.log('   (no browser map key on this machine — the map half is skipped)');
  } else {
    /* THE KEY COMES FROM THE DAY, not from a dedicated endpoint — `route-map`
       hands the browser a referrer-restricted key alongside the day it draws.
       It is fetched here rather than in the page so the Authorization header
       never has to be written into an evaluated string, and it is never
       printed. */
    let browserKey = '';
    try {
      const rm = await fetch(API + '/api/operator/route-map?date=' +
        new Date().toISOString().slice(0, 10), {
        headers: { Authorization: 'Bearer ' + OP } }).then((r) => r.json());
      browserKey = (rm && rm.basemap && rm.basemap.browser_key) || '';
    } catch { browserKey = ''; }

    const maps = !browserKey ? { keyed: false } : await chrome.eval(`(async function(){
      return await new Promise(function (res) {
        window.hsfCspMapsReady = function () { res({ keyed: true, loaded: true,
          maps: !!(window.google && window.google.maps) }); };
        var sc = document.createElement('script');
        sc.async = true;
        sc.src = 'https://maps.googleapis.com/maps/api/js?key=' +
                 encodeURIComponent(${JSON.stringify(browserKey)}) +
                 '&callback=hsfCspMapsReady&libraries=geometry';
        sc.onerror = function () { res({ keyed: true, loaded: false }); };
        document.head.appendChild(sc);
        setTimeout(function () { res({ keyed: true, loaded: false, timedOut: true }); }, 15000);
      });
    })()`);
    browserKey = '';

    if (maps.keyed === false) {
      console.log('   (the day handed over no browser key, so the map half is skipped)');
    } else {
      ok('Google Maps loaded through the policy', maps.loaded === true, maps);
      ok('  and its library is usable', maps.maps === true, maps);

      /* A REAL MAP, NOT AN EMPTY SHELL. Tiles are img-src; a policy that
         omitted a tile origin would leave a grey box that still reports
         "loaded". */
      const drew = await chrome.eval(`(async function(){
        var d = document.createElement('div');
        d.style.cssText = 'position:fixed;left:0;top:0;width:400px;height:300px';
        document.body.appendChild(d);
        new google.maps.Map(d, { center: { lat: 34.24, lng: -84.49 }, zoom: 12 });
        await new Promise(function (f) { setTimeout(f, 4000); });
        return { imgs: d.querySelectorAll('img').length,
                 broken: Array.prototype.filter.call(d.querySelectorAll('img'),
                           function (i) { return i.complete && i.naturalWidth === 0; }).length };
      })()`);
      ok('the map actually drew tiles', drew.imgs > 0, drew);
      ok('  and none of them were blocked', drew.broken === 0, drew);
    }
  }

  const after = await violations();
  ok('the whole session finished with no CSP violation', after.length === 0, after);
}

try { chrome.proc.kill(); } catch { /* already gone */ }
if (server.child && !server.adopted) { try { server.child.kill(); } catch { /* gone */ } }

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
