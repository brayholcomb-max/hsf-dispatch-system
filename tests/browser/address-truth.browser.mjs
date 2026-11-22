/* ADDRESS TRUTH IN A REAL BROWSER (address-truth-1, Operator 5.0H.144.0 / Driver 4.26.3 / v91).
 *
 * Production 2026-10-23: Conrad's map button took him to the wrong town (the customer typed Cumming with a Roswell ZIP,
 * and the map app trusted the town).
 *
 *   OPERATOR (390 x 844, then 200% text): an order typed "..., Cumming, 30076" has a TODAY card in the card's words, and
 *   the order sheet says "CHECK THIS ADDRESS" with USE THIS / KEEP AS TYPED; USE THIS changes the address to the
 *   suggested one, the sheet then says it was checked on the map, and the TODAY card is gone.
 *   DRIVER (iPhone, 390 x 844): a verified stop shows the verified address big with "Checked on the map", and Apple Maps,
 *   Google Maps and Waze all open at the address's coordinates (daddr=lat,lng&q=label; destination=lat,lng; ll=lat,lng).
 *
 * The map is the test-controls fixture (X-HSF-Test-Geocoder: fixture on the order requests): no Google, deterministic.
 * Screenshots: addr-* in HSF_SHOTS (default tests/browser/artifacts).
 *
 *   API=http://127.0.0.1:8794 HSF_CHROME_PREFIX=hsf-addr- node tests/browser/address-truth.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { mkdirSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const SHOTS = process.env.HSF_SHOTS || 'tests/browser/artifacts';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const FIX = { 'X-HSF-Test-Geocoder': 'fixture' };
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? J(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN - no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
mkdirSync(SHOTS, { recursive: true });
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
const stamp = Date.now();
const tail = String(stamp).slice(-4);
/* Invented streets in real ZIPs; believable names (screenshots go to the owner). */
const WRONG = '48 Holden Creek Ct, Cumming, 30076';
const FIXED = '48 Holden Creek Ct, Roswell, GA 30076';
const GOOD = '215 Ashbury Glen Way, Cumming, GA 30040';
const CUSTOMER_W = 'Gregory Whitfield';
const CUSTOMER_G = 'Nora Castellano';
const DRIVER = 'Owen Marchetti';

const chrome = await Chrome.launch(SHOTS);
if (!chrome) { console.log('\nNOT RUN - no Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (src) => chrome.eval(src);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
const setToday = (d) => js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
  HSFBusinessDate.today = ${d ? `function (at) { return at === undefined || at === null ? ${J(d)} : window.__realToday(at); }` : 'window.__realToday'}; return 1; })()`);
const syncNow = async () => { await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return 1; }, function(){ return 0; }); })()`); await wait(1500); };
const sideways = () => js(`(function(){var d=document.documentElement;return {sw:d.scrollWidth,vw:d.clientWidth,bad:d.scrollWidth>d.clientWidth+1};})()`);
const shot = (name) => chrome.screenshot('addr-' + name);
const clickAct = (act, id) => js(`(function(){var b=document.createElement('button');b.setAttribute('data-act',${J(act)});${id ? `b.setAttribute('data-id',${J(id)});` : ''}b.hidden=true;(document.getElementById('main')||document.body).appendChild(b);b.click();b.remove();return 1;})()`);

try {
  const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 23110, count: 1 });
  const mk = (name, address, n) => api('/api/operator/orders', { headers: FIX, body: { source_type: 'MANUAL', source_key: 'addr-' + stamp + '-' + n,
    customer_name: name, phone: '(555) 555-01' + String((Number(tail) + n) % 100).padStart(2, '0'), address, service: 'STACKED',
    requested_date: DAY, expected_home: 'YES', source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const w = await mk(CUSTOMER_W, WRONG, 1);
  const wrongId = w.data && w.data.order_id;
  const g = await mk(CUSTOMER_G, GOOD, 2);
  const goodId = g.data && g.data.order_id;
  ok('two orders arrive', !!wrongId && !!goodId, [w.data, g.data]);
  const wrongSheet = await api('/api/operator/orders/' + wrongId);
  eq('the Cumming / 30076 order is NEEDS_LOOK with the Roswell suggestion', [wrongSheet.data.address_check.status, wrongSheet.data.address_check.suggested],
    ['NEEDS_LOOK', FIXED]);
  const goodSheet = await api('/api/operator/orders/' + goodId);
  eq('the other is VERIFIED', goodSheet.data.address_check.status, 'VERIFIED');

  /* ============================================================================ operator */
  console.log('\n== Operator: the card, the order sheet, USE THIS ==');
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1800);
  await js(`(function(){
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return new Promise(function(r){setTimeout(function(){r('PIN')},2200)})}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      document.getElementById('deviceLabel').value='Address '+Date.now();
      var np=document.getElementById('newPin'); if(np) np.value='3131';
      document.getElementById('secretInput').value=${J(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){setTimeout(function(){r('ENROLLED')},3200)})}
    return 'OPEN';})()`);
  ok('signed in', await chrome.waitForOperator('open', 30000));

  const cardSel = `[data-act="addr-use"][data-id=${J(wrongId)}]`;
  let onToday = await waitFor(`document.querySelector('#main ${cardSel.replace(/"/g, '\\"')}')`, 20000);
  if (!onToday) {
    /* A busy TODAY keeps ten things; the rest are one tap away under "can wait". */
    await clickAct('today-later');
    onToday = await waitFor(`document.querySelector('#opSheet ${cardSel.replace(/"/g, '\\"')}')`, 8000);
  }
  ok('TODAY has the "Check this address" card with USE THIS', onToday);
  const cardText = await js(`(function(){ var b = document.querySelector(${J(cardSel)}); var c = b && (b.closest('.exc') || b.closest('.rowcard') || b.parentNode.parentNode); return c ? c.innerText.replace(/\\s+/g, ' ') : ''; })()`);
  ok('  in the card\'s words, with what was typed', /Check this address: typed Cumming, but 30076 is Roswell\. Use 48 Holden Creek Ct, Roswell, GA 30076\?/.test(cardText) &&
    /Typed: 48 Holden Creek Ct, Cumming, 30076/.test(cardText) && /KEEP AS TYPED/.test(cardText), cardText);
  await js(`(function(){ var b = document.querySelector(${J(cardSel)}); b.scrollIntoView({ block: 'center' }); return 1; })()`); await wait(300);
  await shot('01-operator-today-card-390');
  await js(`(function(){ var s = document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);

  await clickAct('order-edit', wrongId);
  ok('the order sheet: CHECK THIS ADDRESS', await waitFor(`document.querySelector('#opSheet [data-addr-check="NEEDS_LOOK"]')`, 15000));
  const banner = await js(`document.querySelector('#opSheet [data-addr-check]').innerText.replace(/\\s+/g, ' ')`);
  ok('  the words and both answers', /CHECK THIS ADDRESS/.test(banner) && /typed Cumming, but 30076 is Roswell/.test(banner) && /USE THIS/.test(banner) && /KEEP AS TYPED/.test(banner), banner);
  eq('  nothing sideways at 390', (await sideways()).bad, false);
  await shot('02-operator-order-sheet-needs-look-390');
  await js(`document.documentElement.style.fontSize='32px';1`); await wait(600);
  eq('  200% text: nothing sideways', (await sideways()).bad, false);
  await js(`(function(){ document.querySelector('#opSheet [data-addr-check]').scrollIntoView({ block: 'center' }); return 1; })()`); await wait(300);
  await shot('03-operator-order-sheet-needs-look-390-200pct');
  await js(`document.documentElement.style.fontSize='';1`); await wait(400);

  await js(`document.querySelector('#opSheet [data-act="addr-use"]').click();1`);
  ok('USE THIS: the sheet comes back checked on the map', await waitFor(`document.querySelector('#opSheet [data-addr-check="VERIFIED"]')`, 20000));
  const verified = await js(`document.querySelector('#opSheet [data-addr-check="VERIFIED"]').innerText`);
  ok('  with the Roswell address', verified.indexOf(FIXED) !== -1, verified);
  eq('  and the address field says it', await js(`document.getElementById('o_address').value`), FIXED);
  const after = await api('/api/operator/orders/' + wrongId);
  eq('the server agrees: the address changed and is VERIFIED', [after.data.order.address, after.data.address_check.status], [FIXED, 'VERIFIED']);
  await shot('04-operator-order-sheet-verified-390');
  await js(`(function(){ var s = document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
  await js(`(function(){ var t = document.querySelector('[data-screen="today"]'); if (t) t.click(); return 1; })()`);
  await wait(3000);
  eq('the TODAY card is gone', await js(`!!document.querySelector(${J(cardSel)})`), false);

  /* ============================================================================ driver */
  console.log('\n== the driver: the map apps go to the coordinates ==');
  const dv = await api('/api/operator/drivers', { body: { display_name: DRIVER + ' ' + tail, phone: '(555) 555-01' + tail.slice(-2),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, token = dv.data.device_token;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 2, evidence_note: 'address-truth fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES', requested_start: '09:00' } });
  await api('/api/operator/assign', { body: { order_id: goodId, driver_id: driverId, date: DAY } });
  await api('/api/operator/assign', { body: { order_id: wrongId, driver_id: driverId, date: DAY } });
  const offered = await api('/api/operator/plan?date=' + DAY);
  const sent = await api('/api/operator/plan', { body: { date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'addr-' + stamp, assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
  ok('the day is sent', sent.status === 200, sent.data);
  const served = await api('/api/driver/route/current?date=' + DAY, { token });
  const sv = ((served.data && served.data.stops) || []).find((s) => s.order_id === goodId);
  const np = sv && sv.nav_point;
  ok('the route payload carries the verified point', !!np && typeof np.lat === 'number' && typeof np.lng === 'number' && np.label === '215 Ashbury Glen Way, Cumming, GA 30040', sv);
  const ll = np ? np.lat + ',' + np.lng : 'none';

  await chrome.setViewport(390, 844);
  await chrome.send('Emulation.setUserAgentOverride', { userAgent: IPHONE });
  const EVE = (() => { const d = new Date(DAY + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await js(`(function(){ localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, settingsVersion: 3, driverName: ${J(DRIVER)} }));
    localStorage.setItem('hsf_driver_gear_v1', JSON.stringify({ driver: '', items: { barrow: true, strap: true }, on: '', 'for': '', setup: true }));
    localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ id: ${J(driverId)}, name: ${J(DRIVER + ' ' + tail)} })); return 1; })()`);
  await chrome.goto(API + '/?addr=' + stamp + '#/home'); await wait(2500);
  await setToday(EVE);
  await syncNow();
  const held = JSON.parse(await js(`JSON.stringify((HSFApp.getShift().stops.filter(function (s) { return s.sharedOrderId === ${J(goodId)}; })[0] || {}).navPoint || null)`));
  ok('the phone holds the point on the stop', !!held && held.lat === np.lat && held.lng === np.lng, held);
  await setToday(DAY);
  /* The route's day on an iPhone in the browser, not sharing: live-track-1's "Get the HSF Driver app" sheet covers the stop
     (barn-checkin-1 moved sharing to the barn check-in, so it now shows here). This suite is about the address, so it
     answers "Use the browser today" for that day, as a driver would (the sheet has its own suites). */
  await js(`(function(){ try { localStorage.setItem('hsfGetAppLater_v1', ${J(DAY)}); } catch (e) {} HSFApp.render(); return 1; })()`);
  const sid = await js(`HSFApp.getShift().stops.filter(function (s) { return s.sharedOrderId === ${J(goodId)}; })[0].id`);

  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.flow.mapsArrival = '10:00'; s.flow.etaTextSent = true; s.flow.startedDriving = true; s.flow.step = 'navigate'; HSFApp.saveShift(); location.hash = '#/stop/' + s.id; HSFApp.render(); return 1; })()`); await wait(800);
  const page = JSON.parse(await js(`JSON.stringify((function(){
    var addr = document.querySelector('#main [data-verified-addr]'), note = document.querySelector('#main [data-nav-verified]');
    var n = document.querySelector('#main .rd-nav'), a = n && n.querySelector('a.rd-quiet');
    var all = n ? Array.prototype.map.call(n.querySelectorAll('a[data-nav-app]'), function (x) { return [x.getAttribute('data-nav-app'), x.getAttribute('href'), x.getAttribute('data-nav-point')]; }) : [];
    return { h1: (document.querySelector('#main h1') || {}).textContent, addr: addr && addr.innerText.replace(/\\s+/g, ' '), size: addr && parseFloat(getComputedStyle(addr).fontSize),
      note: note && note.textContent, mine: a && a.getAttribute('href'), all: all }; })())`));
  ok('Drive there: the verified address, big, with "Checked on the map"', /^Drive to /.test(page.h1 || '') && /215 Ashbury Glen Way/.test(page.addr || '') &&
    /Cumming, GA 30040/.test(page.addr || '') && page.size >= 18 && /Checked on the map/.test(page.note || ''), page);
  const apple = 'https://maps.apple.com/?daddr=' + ll + '&q=' + encodeURIComponent(np.label) + '&dirflg=d';
  eq('his map button (Apple Maps on an iPhone) opens at the coordinates, the address as the label', page.mine, apple);
  const by = Object.fromEntries(page.all.map((x) => [x[0], x[1]]));
  eq('Google Maps goes to destination=lat,lng', by.GOOGLE, 'https://www.google.com/maps/dir/?api=1&destination=' + ll + '&travelmode=driving&dir_action=navigate');
  eq('Waze goes to ll=lat,lng', by.WAZE, 'https://waze.com/ul?ll=' + ll + '&navigate=yes');
  ok('  every link carries the point', page.all.length === 3 && page.all.every((x) => x[2] === ll), page.all);
  ok('  and every destination is a number pair, not the town text', page.all.every((x) => /(daddr|destination|ll)=\d+\.\d+,-\d+\.\d+/.test(x[1])), page.all);
  eq('nothing sideways at 390', (await sideways()).bad, false);
  await shot('10-driver-drive-there-verified-390');

  /* The arrival-time page (the first half of Drive there) uses the same point. */
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.flow.mapsArrival = ''; s.flow.etaTextSent = false; s.flow.startedDriving = false; s.flow.parked = false; HSFApp.saveShift(); location.hash = '#/stop/' + s.id; HSFApp.render(); return 1; })()`); await wait(700);
  const eta = JSON.parse(await js(`JSON.stringify((function(){ var a = document.querySelector('#main .rd-nav a.rd-quiet');
    return { page: !!document.querySelector('[data-eta-page]'), href: a && a.getAttribute('href'), addr: !!document.querySelector('#main [data-verified-addr]') }; })())`));
  ok('the arrival-time page: same point, verified address shown', eta.page && eta.href === apple && eta.addr, eta);
  await shot('11-driver-arrival-time-verified-390');
  await js(`(function(){ document.documentElement.style.zoom = '2'; HSFApp.render(); return 1; })()`); await wait(500);
  eq('200%: nothing sideways', (await sideways()).bad, false);
  await shot('12-driver-arrival-time-verified-390-200pct');
  await js(`(function(){ document.documentElement.style.zoom = ''; return 1; })()`);
  await chrome.send('Emulation.setUserAgentOverride', { userAgent: '' }).catch(() => null);
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
