/* THE DRIVER APP AS APP REVIEW SEES IT (livefix-3-store-1, Driver 4.20.12 / hsf-driver-v78; section 5 livefix-3-store-3, 4.20.13 / v79).
 *
 * On the real Driver app in a real browser:
 *   1. in a browser (no HSFDriverNative token) Settings still has the Add to Home Screen steps, the privacy
 *      card (policy and support, each opened beside the app, and Delete my data), and /privacy.html and
 *      /support.html open as themselves even while the Driver service worker controls the site;
 *   2. with the iPhone app's user agent there is no Add to Home Screen card and no word "Safari" or "Home
 *      Screen" on Settings, the cards are numbered 1..n in order, boot diagnostics say it is the app, and
 *      the Location card says GO to FINISH DAY with the speed, accountability and performance purposes;
 *   3. Delete my data opens on a phone that is NOT set up yet, says nothing is deleted by the tap, and its
 *      button is an email to HSF with the right subject. Nothing is sent from the phone.
 *
 *   5. (livefix-3-store-3, Driver 4.20.13 / v79) a new phone whose driver has a truck on file starts with
 *      Save and start without retyping the truck (the gear check-off is still ticked); the phone's truck
 *      is the one on file. Creates one ZZ fixture driver and its truck through the Operator API.
 *
 * No customer or route is touched. Needs the dev server (API=http://127.0.0.1:<port>).
 *
 *   node tests/browser/appstore-native.browser.mjs */

import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const NATIVE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 HSFDriverNative/1';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const stamp = Date.now();
const chrome = await Chrome.launch('tests/browser/artifacts');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = async (src) => chrome.eval(src);
const text = async () => String(await js(`document.body.innerText || ''`));
const until = async (cond, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(cond)) return true; await wait(150); } return false; };
const click = (sel) => js(`(function(){ var e = document.querySelector(${JSON.stringify(sel)}); if (e) e.click(); return !!e; })()`);
const headings = () => js(`Array.prototype.map.call(document.querySelectorAll('h3.h3'), function (h) { return h.textContent; })`);

try {
  await chrome.setViewport(390, 844);
  await chrome.send('Network.enable', {});

  console.log('\n== 1. in a browser: the web app keeps its Safari steps; the pages open as themselves ==');
  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){}
    try { var r = await navigator.serviceWorker.getRegistrations(); for (var i = 0; i < r.length; i++) await r[i].unregister(); } catch(e){}
    return 1; })()`);
  await chrome.goto(API + '/#/setup');
  ok('the app is up on Settings', await until(`!!document.getElementById('privacyCard')`));
  ok('the Add to Home Screen card is there in a browser', await js(`!!document.querySelector('[data-install-hint="home-screen"]')`));
  const webLinks = await js(`Array.prototype.map.call(document.querySelectorAll('#privacyCard a'), function (a) {
    return [a.textContent, a.getAttribute('href'), a.getAttribute('target')]; })`);
  eq('the privacy card links the policy and support, each opened beside the app', webLinks,
    [['Privacy policy', './privacy.html', '_blank'], ['Help and support', './support.html', '_blank']]);
  ok('  and offers Delete my data', await js(`!!document.querySelector('#privacyCard [data-act="goto-mydata"]')`));

  ok('the Driver service worker controls the site', await until(`(navigator.serviceWorker && navigator.serviceWorker.controller) ? true : (location.reload(), false)`, 15000));
  await chrome.goto(API + '/privacy.html');
  await until(`document.readyState === 'complete'`);
  eq('with the worker in control, /privacy.html is the privacy policy (not the app)', await js(`document.title`), 'HSF Driver Privacy Policy');
  ok('  it names the support email and says drivers are 18 or older', /highschool\.firewood@gmail\.com/.test(await text()) && /Drivers must be 18 or older/.test(await text()));
  await chrome.goto(API + '/support.html');
  await until(`document.readyState === 'complete'`);
  eq('/support.html is the support page', await js(`document.title`), 'HSF Driver Support');

  console.log('\n== 2. inside the iPhone app: no Safari, no Add to Home Screen ==');
  await chrome.send('Emulation.setUserAgentOverride', { userAgent: NATIVE_UA, platform: 'iPhone' });
  await chrome.goto(API + '/#/setup');
  ok('the app sees the iPhone app\'s user agent', await until(`/HSFDriverNative\\/1/.test(navigator.userAgent) && !!document.getElementById('privacyCard')`));
  eq('no Add to Home Screen card', await js(`!!document.querySelector('[data-install-hint="home-screen"]')`), false);
  const native = await text();
  ok('  no "Add to Home Screen" anywhere on Settings', !/Add to Home Screen/i.test(native), native.slice(0, 300));
  ok('  and no "Safari"', !/Safari/.test(native), (native.match(/.{0,60}Safari.{0,60}/) || [''])[0]);
  ok('  and no "Home Screen"', !/Home Screen/i.test(native), (native.match(/.{0,60}Home Screen.{0,60}/i) || [''])[0]);
  const hs = await headings();
  const nums = hs.map((h) => (/^(\d+)\. /.exec(h) || [])[1]).filter(Boolean).map(Number);
  eq('the cards are numbered 1..n in order', nums, nums.map((_, i) => i + 1));
  ok('  and the privacy card is on the page', hs.some((h) => /^Privacy and your data$/.test(h)), hs);
  ok('the Location card says GO to FINISH DAY', /from GO to FINISH DAY/.test(native), (native.match(/.{0,80}Location.{0,200}/) || [''])[0]);
  ok('  and the owner\'s purposes: arrival times, dispatch, safety, speed, accountability, performance',
     /arrival times and dispatch/.test(native) && /for your safety/.test(native) && /including speed/.test(native) && /evaluate driver\s+performance|evaluate driver performance/.test(native), native.slice(0, 200));
  ok('  and no "leave the barn" start; says raw points are deleted after 90 days, summaries kept',
     !/when you leave the barn/.test(native) && /location points are deleted after 90 days/.test(native) && /daily summaries are kept/.test(native));
  eq('  the Location card links the privacy policy',
     await js(`Array.prototype.map.call(document.querySelectorAll('a[href="./privacy.html"]'), function (a) { return a.getAttribute('target'); }).length >= 2`), true);
  console.log('\n== 3. Delete my data, before the phone is set up ==');
  await js(`(function(){ location.hash = '#/setup'; return 1; })()`);
  await until(`!!document.getElementById('privacyCard')`);
  await click('#privacyCard [data-act="goto-mydata"]');
  ok('the screen opens (a phone that is not set up is not bounced back to Settings)', await until(`!!document.getElementById('myDataEmail')`));
  eq('  the route is the Delete my data screen', await js(`location.hash`), '#/mydata');
  const t = await text();
  ok('  it says the tap deletes nothing', /Nothing is deleted when you tap the button below/.test(t));
  ok('  and that HSF deletes within 30 days and says what it kept', /within 30 days/.test(t) && /what it kept and why/.test(t));
  const href = await js(`document.getElementById('myDataEmail').getAttribute('href')`);
  ok('  the button is an email to HSF with the subject Delete my HSF Driver data',
     /^mailto:highschool\.firewood@gmail\.com\?subject=Delete%20my%20HSF%20Driver%20data&body=/.test(href), href);
  ok('  the address is also written out (no mail app set up on the phone)', /highschool\.firewood@gmail\.com/.test(t));
  ok('  SWITCH DRIVER and deleting the app are explained as not deleting what HSF holds', /Neither one deletes what HSF holds/.test(t));
  ok('  no word Safari', !/Safari/.test(t));
  await chrome.screenshot('appstore-mydata-390');

  console.log('\n== 4. boot diagnostics, on a phone that has been set up ==');
  await js(`(function(){ var st = {}; try { st = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}'); } catch (e) { st = {}; }
    st.configured = true; localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st)); return 1; })()`);
  await chrome.send('Page.reload', {});
  await wait(1500);
  await js(`(function(){ location.hash = '#/bootdiag'; return 1; })()`);
  ok('boot diagnostics say it is the iPhone app', await until(`/HSF Driver iPhone app/.test(document.body.innerText)`));

  console.log('\n== 5. a new phone whose driver has a truck on file starts without retyping it (4.20.13) ==');
  const tname = 'ZZ Truckonfile ' + stamp;
  const tv = await api('/api/operator/drivers', { body: { display_name: tname, phone: '(555) 017-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const tId = tv.data && tv.data.driver_id, tTok = tv.data && tv.data.device_token;
  ok('a fixture driver with a phone', !!(tId && tTok), tv.status);
  const tr = await api('/api/operator/trucks', { body: { driver_id: tId, truck_type: 'PICKUP', stacking_method: 'STACKED',
    cover_method: 'TARP', capacity_evidence: 'OBSERVED', evidence_note: 'fixture', year: '2017', make: 'ZZ-Fixture',
    model: 'Ridgeline', truck_size: 'HALF_TON', capacity_juniors: 3 } });
  ok('the driver has a truck on the server', tr.status === 200, tr.data);
  await js(`(function(){ localStorage.clear();
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(tTok || '')});
    localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ id: ${JSON.stringify(tId || '')}, name: ${JSON.stringify(tname)} }));
    return 1; })()`);
  await chrome.send('Page.reload', {});
  await wait(1500);
  await js(`(function(){ location.hash = '#/setup'; return 1; })()`);
  ok('a paired, not-yet-set-up phone is on Settings', await until(`!!(HSF.shared.status().paired) && !!document.querySelector('[data-act="finish-setup"]')`));
  ok('  and has read its truck from HSF', await until(`!!(HSF.shared.serverTruck && HSF.shared.serverTruck() && HSF.shared.serverTruck().model === 'Ridgeline')`));
  eq('  the phone\'s own truck draft is empty', await js(`(function(){ var s = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}');
    return s.truck ? [s.truck.year || '', s.truck.make || '', s.truck.model || ''].join('') : ''; })()`), '');
  /* Each tick re-renders Settings, so tick one box at a time against the fresh page. */
  for (let i = 0; i < 12; i++) {
    const left = await js(`(function(){ var cb = document.querySelector('[data-act="gear-tick"][data-ctx="setup"]:not(:checked)');
      if (cb) cb.click(); return !!cb; })()`);
    if (!left) break;
    await wait(200);
  }
  ok('  the gear check-off is ticked (still required)', await js(`document.querySelectorAll('[data-act="gear-tick"][data-ctx="setup"]').length > 0 &&
    !document.querySelector('[data-act="gear-tick"][data-ctx="setup"]:not(:checked)')`));
  await click('[data-act="finish-setup"]');
  ok('Save and start goes home without typing the truck', await until(`location.hash === '#/home'`));
  eq('  the phone\'s truck is the one on file', await js(`(function(){ var s = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}');
    return s.truck ? [s.truck.year, s.truck.make, s.truck.model].join(' ') : null; })()`), '2017 ZZ-Fixture Ridgeline');
} finally {
  chrome.close();
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
