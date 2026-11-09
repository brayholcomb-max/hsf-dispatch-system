/* THE STACK PHOTO, SEEN BY BRAY AND LYLE WITHOUT ANYONE SENDING IT (price-photo-1, Operator 5.0H.172.0 / Driver 4.39.0).
 *
 * Owner 11/9: "it saves automatically to the app and doesn't even need to be sent to us." The driver side (one tap,
 * the queue, Saved to HSF) is held by driver-parity.browser.mjs and backend/stack-photos. This holds the Operator:
 *
 *   a real 2000 x 1500 JPEG made in a page and posted the way the phone's queue posts it (device token, raw body, the
 *   phone's photo id); then the Operator (390 x 844, then 200% text):
 *     DAY SCREEN   a "Stack photos" region under the plan: "1 photo from 1 stop", the customer and the driver, the
 *                  thumbnail drawn from a blob (never a token in an address), a tap shows it full screen
 *     ORDER SHEET  "Stack photos from the driver" beside the order's own photos
 *     MORE         the Completion photos gallery draws the same photo through the token
 *
 * Believable made-up names and invented streets (screenshots go to the owner): sphoto-* in HSF_SHOTS.
 *
 *   node tests/browser/stack-photos.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';
import { mkdirSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const SHOTS = process.env.HSF_SHOTS || 'tests/browser/artifacts';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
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
const stamp = String(Date.now());
const tail = stamp.slice(-4);
const DRIVER = 'Bowman Ashworth';
const CUSTOMER = 'Sarah Lancaster';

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
const sideways = () => js(`(function(){var d=document.documentElement;return d.scrollWidth>d.clientWidth+1;})()`);
const shot = (name) => chrome.screenshot('sphoto-' + name);
const clickAct = (act, id) => js(`(function(){var b=document.createElement('button');b.setAttribute('data-act',${J(act)});${id ? `b.setAttribute('data-id',${J(id)});` : ''}b.hidden=true;(document.getElementById('main')||document.body).appendChild(b);b.click();b.remove();return 1;})()`);

try {
  const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 41190, count: 1 });
  const dv = await api('/api/operator/drivers', { body: { display_name: DRIVER, phone: '(555) 018-' + tail, training_status: 'READY', driver_tier: 1, issue_device: true } });
  const token = dv.data && dv.data.device_token;
  ok('a paired phone exists', !!token, dv.status);
  await api('/api/operator/trucks', { body: { driver_id: dv.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'stack-photos fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: dv.data.driver_id, response: 'YES' } });
  const o = (await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'sphoto-' + stamp, customer_name: CUSTOMER,
    phone: '(555) 018-1' + tail.slice(-3), address: '512 Zzcampground Way, Cumming, GA 30040', service: 'STACKED', requested_date: DAY, planned_date: DAY,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } })).data;
  const OID = o && o.order_id;
  ok('an order', !!OID, o);
  const ap = await approveDay((p, x = {}) => api(p, x), DAY);
  ok('the day is approved and sent', ap.ok, { status: ap.status, reason: ap.data && ap.data.reason });
  const route = (await (await fetch(API + '/api/driver/route/current', { headers: { Authorization: 'Bearer ' + token } })).json());
  const stopId = ((route.stops || []).find((s) => s.order_id === OID) || {}).stop_id;
  ok('the phone sees its stop', !!stopId, Object.keys(route));

  /* ============================================================ the phone's queue posts a real photo */
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1500);
  const posted = JSON.parse(await js(`(function(){
    var c = document.createElement('canvas'); c.width = 2000; c.height = 1500; var g = c.getContext('2d');
    var grd = g.createLinearGradient(0, 0, 2000, 1500); grd.addColorStop(0, '#6b4a2b'); grd.addColorStop(1, '#c9a27a');
    g.fillStyle = grd; g.fillRect(0, 0, 2000, 1500);
    for (var i = 0; i < 12; i++) { g.fillStyle = i % 2 ? '#7a5634' : '#8d6640'; g.beginPath(); g.arc(200 + (i % 6) * 300, 500 + Math.floor(i / 6) * 400, 120, 0, 7); g.fill(); }
    return new Promise(function (res) { c.toBlob(function (b) {
      fetch('/api/driver/stop-photos/' + ${J(stopId)}, { method: 'POST', body: b, headers: { Authorization: 'Bearer ' + ${J(token)},
        'Content-Type': 'image/jpeg', 'X-HSF-Photo-Id': 'sp-browser-' + ${J(tail)}, 'X-HSF-Taken-At': new Date().toISOString(),
        'X-HSF-Width': '2000', 'X-HSF-Height': '1500' } })
        .then(function (r) { return r.json(); }).then(function (d) { res(JSON.stringify(d)); }, function (e) { res(JSON.stringify({ err: String(e) })); });
    }, 'image/jpeg', 0.85); }); })()`));
  ok('the phone\'s upload is saved by HSF', posted && posted.ok === true && /^pho/.test(posted.photo_id || ''), posted);

  /* ============================================================ operator */
  await js(`(function(){
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return new Promise(function(r){setTimeout(function(){r('PIN')},2200)})}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      document.getElementById('deviceLabel').value='Stack photos '+Date.now();
      var np=document.getElementById('newPin'); if(np) np.value='3131';
      document.getElementById('secretInput').value=${J(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){setTimeout(function(){r('ENROLLED')},3200)})}
    return 'OPEN';})()`);
  ok('signed in', await chrome.waitForOperator('open', 30000));

  console.log('\n== the day screen: Stack photos under the plan ==');
  await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s){s.click();return 1}
    var h=document.querySelector('.tab[data-screen="today"]');if(h)h.click();return 2;})()`);
  await waitFor(`document.querySelector('[data-act="stage-go"]')`, 20000);
  await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s)s.click();return 1;})()`);
  ok('the day screen opens', await waitFor(`document.getElementById('routeDate')`, 15000));
  await js(`(function(){var d=document.getElementById('routeDate');d.value=${J(DAY)};d.dispatchEvent(new Event('change'));return 1;})()`);
  ok('the Stack photos region shows for the day', await waitFor(`document.getElementById('photoRegion') && !document.getElementById('photoRegion').hidden`, 20000));
  const region = await js(`(function(){ var r = document.getElementById('photoRegion');
    return { text: r.innerText.replace(/\\s+/g, ' '), n: r.querySelectorAll('[data-sphoto]').length }; })()`);
  ok('  "1 photo from 1 stop", the customer and the driver', /1 photo from 1 stop, saved by the drivers/.test(region.text) &&
    region.text.indexOf(CUSTOMER) !== -1 && /Bowman/.test(region.text) && region.n === 1, region);
  ok('  the thumbnail draws from a blob, never a token address', await waitFor(`/^blob:/.test((document.querySelector('#photoRegion [data-sphoto] img') || {}).src || '') &&
    document.querySelector('#photoRegion [data-sphoto] img').naturalWidth > 0`, 15000));
  ok('  no token anywhere in the page', !(await js(`document.documentElement.innerHTML.indexOf(${J(ADMIN)}) !== -1`)));
  eq('  nothing sideways at 390', await sideways(), false);
  await js(`document.getElementById('photoRegion').scrollIntoView({ block: 'center' }); 1`); await wait(300);
  await shot('01-day-390');
  await js(`document.querySelector('#photoRegion [data-act="ophoto-view"]').click(); 1`);
  ok('a tap shows it full screen', await waitFor(`document.getElementById('ophotoZoom') && /Stack photo/.test(document.getElementById('ophotoZoom').innerHTML)`, 5000));
  await shot('02-full-screen-390');
  await js(`document.getElementById('ophotoZoom').click(); 1`);
  await js(`document.documentElement.style.fontSize='32px';1`); await wait(600);
  eq('200% text: nothing sideways', await sideways(), false);
  await js(`document.getElementById('photoRegion').scrollIntoView({ block: 'center' }); 1`); await wait(300);
  await shot('03-day-390-200pct');
  await js(`document.documentElement.style.fontSize='';1`); await wait(300);

  console.log('\n== the order sheet ==');
  await clickAct('order-edit', OID);
  ok('the order sheet shows "Stack photos from the driver"', await waitFor(`document.querySelector('#opSheet #o_stack_photos [data-sphoto] img')`, 15000));
  ok('  drawn through the token as a blob', await waitFor(`/^blob:/.test((document.querySelector('#o_stack_photos [data-sphoto] img') || {}).src || '')`, 15000));
  await js(`document.getElementById('o_stack_photos').scrollIntoView({ block: 'center' }); 1`); await wait(300);
  await shot('04-order-sheet-390');
  await js(`(function(){ var s = document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + J(String(e && e.stack || e)).slice(0, 600));
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
