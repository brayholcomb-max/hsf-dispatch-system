/* THE DRIVER'S PHONE SAYS WHETHER IT IS ON ALWAYS (release-c location, owner 2026-10-16).
 *
 * On the real Driver app in a real browser, against the dev server, at 390 wide:
 *   1. inside the HSF Driver iPhone app (window.HSFLocationNative, as build 4 injects it), the phone-readiness
 *      check carries iOS's own answer (While Using) and HSF stores it; nothing is asked of the driver
 *   2. he comes back from Settings with Always set: the change is told to HSF by itself, once
 *   3. while a route is sharing, iOS saying the permission changed is told to HSF too
 *   4. he turns sharing off for the route in Settings: HSF hears it (DRIVER_STOPPED), the Operator's NOW card
 *      says so, and Settings offers TURN LOCATION SHARING BACK ON, which turns it back on
 *   5. in a browser (no iPhone app) the phone reports what a web page can know, never "Always"
 * No message goes to anybody. Creates one ZZ fixture driver, truck and order on an empty far-future Saturday.
 *
 *   node tests/browser/driver-location-permission.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { TICK_GEAR_JS } from './_gear.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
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
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (src) => chrome.eval(src);
const until = async (cond, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true; await wait(150); } return false; };
const hScroll = () => js(`document.documentElement.scrollWidth > window.innerWidth + 1`);

/* What the page sent to the two endpoints that matter here, and what came back. */
const SPY = `(function(){ if (window.__locSpy) return 1; window.__locSpy = [];
  var real = window.fetch;
  window.fetch = function (url, init) {
    var u = String(url && url.url || url);
    var p = real.apply(this, arguments);
    if (/\\/api\\/driver\\/(phone-ready|location)/.test(u) && init && init.method === 'POST') {
      var body = null; try { body = JSON.parse(init.body); } catch (e) {}
      var rec = { url: u.replace(/^https?:\\/\\/[^/]+/, ''), body: body, resp: null };
      window.__locSpy.push(rec);
      p.then(function (r) { return r.clone().json().then(function (j) { rec.resp = j; }); }).catch(function () {});
    }
    return p;
  };
  return 1; })()`;
const spied = async () => JSON.parse(await js(`JSON.stringify(window.__locSpy || [])`));
const resetSpy = () => js(`(function(){ window.__locSpy = []; return 1; })()`);
/* The HSF Driver iPhone app's bridge, as build 4 injects it: start / stop / status, and the permission event. */
const NATIVE = (perm) => `(function(){ window.__perm = ${J(perm)};
  window.HSFLocationNative = { isNative: true, bridgeVersion: 1,
    start: function (o) { window.__natOpts = o; if (o && o.onPermission) o.onPermission(window.__perm === 'DENIED' ? 'DENIED' : 'GRANTED'); return Promise.resolve('hsf-native'); },
    stop: function () { return Promise.resolve(true); },
    status: function () { return Promise.resolve({ active: true, permission: window.__perm, bridgeVersion: 1 }); } };
  return 1; })()`;

try {
  await chrome.setViewport(390, 844);
  const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 10716, count: 1 });
  const NAME = 'ZZ Locperm ' + tail;
  const dv = await api('/api/operator/drivers', { body: { display_name: NAME, phone: '(555) 017-' + tail,
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, token = dv.data.device_token;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'Location permission fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES' } });
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'lpm-' + stamp,
    customer_name: 'ZZ Customer Locperm ' + tail, phone: '(555) 018-' + tail, address: '71 Invented Permission Ln, Cumming',
    service: 'STACKED', requested_date: DAY, payment_preference: 'CASH', expected_home: 'YES',
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: driverId, date: DAY } });
  const offered = await api('/api/operator/plan?date=' + DAY + '&source=MANUAL');
  const sent = await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL', source: 'MANUAL',
    plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
    plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'lpm-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  const cur = await api('/api/driver/route/current?date=' + DAY, { token });
  const routeId = cur.data && cur.data.route && cur.data.route.route_id;
  ok('the fixture day (' + DAY + ') is sent and the driver has the route', sent.status === 200 && !!routeId, [sent.status, cur.data && cur.data.route]);

  /* Pair the phone the way the other Driver suites do. */
  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){}
    try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/'); await wait(1200);
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, driverName: ${J(NAME)},
      truck: { year: '2015', make: 'Invented', model: 'Hauler' }, deliveryDate: ${J(DAY)} })); return 1; })()`);
  /* The spy goes in before the app's own scripts, the way the iPhone app injects its bridge: the Driver's
     poster keeps the fetch it found at load. */
  await chrome.send('Page.enable', {});
  await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: SPY });
  await chrome.goto(API + '/'); await wait(2000);
  await js(TICK_GEAR_JS);
  ok('the page is watched from the start', await js(`Array.isArray(window.__locSpy)`));

  console.log('\n== 1. inside the iPhone app, the readiness check carries iOS’s own answer ==');
  await js(NATIVE('WHEN_IN_USE'));
  await js(`(function(){ return HSF.shared.reportReadiness({ date: ${J(DAY)} }).then(function(){ return 1; }, function(){ return 0; }); })()`);
  await until(`(window.__locSpy || []).some(function (r) { return /phone-ready/.test(r.url) && r.resp && r.body && r.body.location && r.body.location.provider === 'NATIVE_BACKGROUND'; })`);
  let calls = await spied();
  const ready = calls.find((c) => /phone-ready/.test(c.url) && c.body && c.body.location &&
    c.body.location.provider === 'NATIVE_BACKGROUND');
  eq('the check sends what the phone is allowed to do: the iPhone app, While Using',
     ready && ready.body && ready.body.location && [ready.body.location.provider, ready.body.location.permission],
     ['NATIVE_BACKGROUND', 'WHEN_IN_USE']);
  ok('  nothing it does not know is claimed (precision, Location Services, Low Power: UNKNOWN)',
     !!ready && !!ready.body.location && ready.body.location.precision === 'UNKNOWN' &&
     ready.body.location.services === 'UNKNOWN' && ready.body.location.low_power === 'UNKNOWN', ready && ready.body.location);
  ok('  and no position rides with it', !!ready && !('lat' in (ready.body.location || {})) && !('lng' in (ready.body.location || {})));
  eq('HSF stored it', ready && ready.resp && ready.resp.location && ready.resp.location.permission, 'WHEN_IN_USE');

  console.log('\n== 2. back from Settings with Always: told to HSF by itself, once ==');
  await resetSpy();
  await js(`(function(){ window.__perm = 'ALWAYS'; document.dispatchEvent(new Event('visibilitychange')); return 1; })()`);
  await until(`(window.__locSpy || []).some(function (r) { return r.body && r.body.action === 'PERMISSION' && r.resp; })`);
  calls = await spied();
  const back = calls.filter((c) => c.body && c.body.action === 'PERMISSION');
  eq('one PERMISSION report: Always', back.map((c) => c.body.permission), ['ALWAYS']);
  /* The foreground sync may send a readiness check carrying the same answer at the same moment; HSF keeps one
     row either way, so what matters is that HSF now holds Always. */
  ok('  and HSF holds Always', !!back[0] && back[0].resp && back[0].resp.ok === true && back[0].resp.state &&
     back[0].resp.state.permission === 'ALWAYS', back[0] && back[0].resp);
  await resetSpy();
  await js(`(function(){ document.dispatchEvent(new Event('visibilitychange')); return 1; })()`);
  await wait(1500);
  eq('  coming back again with nothing changed sends nothing', (await spied()).filter((c) => c.body && c.body.action === 'PERMISSION').length, 0);

  console.log('\n== 3. while the route is sharing, iOS changing the permission is told to HSF ==');
  await resetSpy();
  const started = JSON.parse(await js(`(function(){ return HSF.shared.startLocationSharing({ routeId: ${J(routeId)}, date: ${J(DAY)}, startedBy: 'DEPARTED' })
    .then(function (r) { return JSON.stringify(r || null); }, function (e) { return JSON.stringify({ error: String(e) }); }); })()`));
  ok('sharing starts on the iPhone app for the route', started && started.ok === true && started.provider === 'NATIVE_BACKGROUND', started);
  await js(`(function(){ window.__perm = 'WHEN_IN_USE'; window.__natOpts.onPermission('GRANTED'); return 1; })()`);
  await until(`(window.__locSpy || []).some(function (r) { return r.body && r.body.action === 'PERMISSION' && r.body.permission === 'WHEN_IN_USE' && r.resp; })`);
  const changed = (await spied()).filter((c) => c.body && c.body.action === 'PERMISSION');
  ok('the iOS event is read through to the full answer (While Using, not just "granted")',
     changed.some((c) => c.body.permission === 'WHEN_IN_USE' && c.resp && c.resp.recorded === true), changed.map((c) => c.body));
  const nowRows = (await api('/api/operator/where-trucks?date=' + DAY)).data;
  const mine = ((nowRows && nowRows.drivers) || []).find((d) => d.driver_id === driverId);
  eq('the Operator’s NOW card for him says it', mine && mine.location_check && mine.location_check.problem, 'NOT_ALWAYS');

  console.log('\n== 4. he turns sharing off for the route, and back on, in Settings ==');
  await js(`(function(){ window.__perm = 'ALWAYS'; location.hash = '#/setup'; HSFApp.render(); return 1; })()`);
  await until(`document.querySelector('#main [data-act="loc-stop"]')`);
  await resetSpy();
  await js(`(function(){ document.querySelector('#main [data-act="loc-stop"]').click(); return 1; })()`);
  await until(`(window.__locSpy || []).some(function (r) { return r.body && r.body.action === 'STOP' && r.resp; })`);
  const stop = (await spied()).find((c) => c.body && c.body.action === 'STOP');
  eq('HSF hears that HE turned it off', stop && stop.body.reason, 'DRIVER_STOPPED');
  ok('Settings now offers to turn it back on', await until(`document.querySelector('#main [data-act="loc-restart"]')`));
  const restartBtn = JSON.parse(await js(`JSON.stringify((function(){ var b = document.querySelector('#main [data-act="loc-restart"]');
    var r = b.getBoundingClientRect(); return { text: b.innerText.trim(), h: r.height, primary: /btn--primary/.test(b.className) }; })())`));
  ok('  one plain button, thumb-sized', restartBtn.text === 'TURN LOCATION SHARING BACK ON' && restartBtn.h >= 44 && restartBtn.primary, restartBtn);
  ok('  and no "turn off" beside it', !(await js(`!!document.querySelector('#main [data-act="loc-stop"]')`)));
  await js(`(function(){ var b = document.querySelector('#main [data-act="loc-restart"]'); b.scrollIntoView({ block: 'center' }); return 1; })()`);
  ok('no sideways scroll at 390', !(await hScroll()));
  await chrome.screenshot('driver-location-turned-off-390');
  const nowOff = ((await api('/api/operator/where-trucks?date=' + DAY)).data.drivers || []).find((d) => d.driver_id === driverId);
  eq('the Operator’s NOW says the location was turned off by the driver', nowOff && nowOff.seen && nowOff.seen.state, 'TURNED_OFF');
  await resetSpy();
  await js(`(function(){ document.querySelector('#main [data-act="loc-restart"]').click(); return 1; })()`);
  await until(`(window.__locSpy || []).some(function (r) { return r.body && r.body.action === 'START' && r.resp; })`);
  const restart = (await spied()).find((c) => c.body && c.body.action === 'START');
  ok('TURN LOCATION SHARING BACK ON starts it again for that route', !!restart && restart.body.route_id === routeId &&
     restart.resp && restart.resp.tracking === true, restart);
  ok('  and Settings goes back to offering only "turn off"', await until(`document.querySelector('#main [data-act="loc-stop"]') && !document.querySelector('#main [data-act="loc-restart"]')`));

  console.log('\n== 5. in a browser, only what a web page can know ==');
  await js(`(function(){ return HSF.shared.stopLocationSharing('DAY_CLOSED').then(function(){ return 1; }); })()`);
  await js(`(function(){ delete window.HSFLocationNative; return 1; })()`);
  await resetSpy();
  await js(`(function(){ return HSF.shared.reportReadiness({ date: ${J(DAY)} }).then(function(){ return 1; }, function(){ return 0; }); })()`);
  await until(`(window.__locSpy || []).some(function (r) { return /phone-ready/.test(r.url) && r.resp; })`);
  const web = (await spied()).filter((c) => /phone-ready/.test(c.url)).pop();
  const wl = web && web.body && web.body.location;
  ok('the web app says it is the web app, and one of the three things a browser can say (never "Always")',
     !!wl && wl.provider === 'WEB_FOREGROUND' && ['GRANTED', 'PROMPT', 'DENIED', 'UNKNOWN'].indexOf(wl.permission) !== -1, wl);
  ok('  and Settings no longer offers turning back on once the day is closed',
     !(await js(`(function(){ location.hash = '#/setup'; HSFApp.render(); return !!document.querySelector('#main [data-act="loc-restart"]'); })()`)));
} catch (e) {
  failures++; console.log('FAIL the suite threw  ' + String((e && e.stack) || e).slice(0, 600));
} finally {
  chrome.close();
}
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
