/* PASS 5.0H.49C — the map failing is not the route failing (Parts 20, 25).
 *
 * Three different things can go wrong and they must look different:
 *
 *   the street map cannot load      → "Map unavailable", one line; the route
 *                                     list and SEND are untouched
 *   the road geometry is missing    → pins and no line, with the reason named;
 *                                     never a straight line standing in
 *   the road DATA was never there   → the planner's own degraded warning, which
 *                                     is a planning fact and not a map fact
 *
 * This drives the real Operator app in a real browser with the Maps script
 * BLOCKED at the network, which is what a rejected key, a quota stop or an
 * outage all look like from the page's point of view.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/operator-map-failure.browser.mjs */

import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const health = await api('/api/health');
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = Date.now();
/* 5.0H.81D: the Saturday is proved empty by tests/fixture-day.mjs rather than
   picked with a hand-rolled RUN_BLOCK offset. */
const [day] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 7400 });

const d = await api('/api/operator/drivers', { body: { display_name: 'ZZ Map Fail ' + stamp,
  phone: '(555) 761-' + String(stamp).slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
await api('/api/operator/trucks', { body: { driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'Map-failure fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: day, driver_id: d.data.driver_id, response: 'YES' } });
const ids = [];
for (let i = 0; i < 3; i++) {
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'mf-' + stamp + '-' + i,
    customer_name: 'ZZ MapFail ' + i + ' ' + stamp, phone: '(555) 762-' + String(stamp + i).slice(-4),
    address: (40 + i * 13) + ' Failure Lane, Canton', service: 'STACKED', requested_date: day,
    source_timestamp: new Date().toISOString(), items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  ids.push(o.data.order_id);
}
/* Backend setup only: the screen no longer requests a plan (5.0H.81D, the plan
   is read), but the endpoint still exists and this keeps the fixture identical. */
await api('/api/operator/suggest-assignments', { body: { date: day, write_key: 'mf_' + stamp } });
await api('/api/operator/test-geocode', { body: { date: day, order_ids: ids } });

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* THE DAY WORKSPACE (5.0H.81D) — the helpers of
   tests/browser/day-workspace.browser.mjs. */
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await chrome.eval(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
async function openDay(date) {
  await chrome.eval(`(function(){var s=document.querySelector('[data-act="close-review"]');if(s)s.click();return 1;})()`);
  await wait(300);
  /* STRAIGHT TO THE DAY (gate 3acf793c, a17baa5e): TODAY is paths now (operator-redesign-1), and in a crowded database
     the first "stage-go" on the page can be another day's MONEY close (stage CLOSE_MONEY), which opens MONEY, not the
     day. A day-naming "go-routes" (the plan page's "Open the day") opens ROUTES on this day, whatever TODAY shows. */
  const goDay = () => chrome.eval(`(function(){var b=document.createElement('button');b.type='button';b.hidden=true;
    b.setAttribute('data-act','go-routes');b.setAttribute('data-date',${JSON.stringify(date)});
    document.getElementById('main').appendChild(b);b.click();return 1;})()`);
  await goDay();
  /* TODAY's own first paint can land after the tap on a slow server and put TODAY back: tap again once if so. */
  if (!(await waitFor(`document.getElementById('routeDate')`, 15000))) { await goDay(); await waitFor(`document.getElementById('routeDate')`, 15000); }
  await chrome.eval(`(function(){var d=document.getElementById('routeDate');if(!d)return 0;d.value=${JSON.stringify(date)};d.dispatchEvent(new Event('change'));return 1;})()`);
  /* THIS DAY'S OWN ANSWER: the previous day's plan stays on screen for a moment after the
     date changes, so waiting for "a plan" can act on the wrong day (screenshot loop 1). */
  return waitFor(`document.getElementById('planRegion') && document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(date)} && document.getElementById('availRegion') && document.getElementById('availRegion').getAttribute('data-for-date') === ${JSON.stringify(date)} && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big') && document.querySelector('#wsAvail .avl-counts')`, 30000);
}
async function openReview() {
  await chrome.eval(`(function(){var b=document.querySelector('[data-act="open-review"]');if(b&&!b.disabled)b.click();return 1;})()`);
  return waitFor(`document.querySelector('#reviewRoutes .route, #reviewRoutes .plan-big')`, 30000);
}

/* THE FAILURE: the Maps script never arrives. */
await chrome.send('Network.enable');
await chrome.send('Network.setBlockedURLs', { urls: ['*maps.googleapis.com/maps/api/js*'] });

await chrome.setViewport(390, 1200);
await chrome.goto(API + '/operator/');
/* THE ENROLMENT CARD IS UP before it is filled in (gate 3acf793c, a17baa5e): a fixed 1.8 s was the whole wait, and on a
   loaded gate the page was not there yet, so nothing was enrolled and every later screen said "This device is locked". */
await waitFor(`(document.getElementById('enrollCard') && !document.getElementById('enrollCard').hidden) || (document.getElementById('tabs') && !document.getElementById('tabs').hidden)`, 60000);
await wait(300);
await chrome.eval(`(function(){var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
  document.getElementById('deviceLabel').value='MapFail '+Date.now();
  document.getElementById('newPin').value='3131';
  document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};
  document.getElementById('enrollBtn').click();}})()`);
/* THE APP IS OPEN (its tabs are up) before anything is tapped: a fixed 3.2 s was the whole wait, and on a loaded gate the
   enrolment had not finished, so the taps landed on the enrolment card (gate 3acf793c, a17baa5e). */
await waitFor(`document.getElementById('tabs') && !document.getElementById('tabs').hidden`, 60000);
await wait(800);
const dayOpened = await openDay(day);
/* 5.0H.81D: the map is no longer on the planning screen; it is REVIEW → MAP ([data-act="review-map"]). */
const reviewOpened = dayOpened && await openReview();
/* owner-review-train-3: the map is shown from the start, so MAP is already pressed (HIDE MAP); never toggle it off. */
await chrome.eval(`(function(){var b=document.querySelector('[data-act="review-map"]');if(b&&b.getAttribute('aria-pressed')!=='true')b.click();return !!b;})()`);

let state = '';
for (let i = 0; i < 40; i++) {
  state = String(await chrome.eval(`document.body.getAttribute('data-hsf-map')||''`));
  const text = String(await chrome.eval(`((document.getElementById('mapBody')||{}).innerText||'')`));
  if (state === 'unavailable' || /Map unavailable/.test(text)) break;
  await wait(500);
}
const mapText = String(await chrome.eval(`((document.getElementById('mapBody')||{}).innerText||'').replace(/\\s+/g,' ')`));
const config = await api('/api/operator/route-map?date=' + day);

console.log('\n== the street map cannot load ==');
ok('the day opens, and its review, with MAP pressed', dayOpened === true && reviewOpened === true,
   { dayOpened, reviewOpened });
ok('the server offered a Google basemap (a key is configured here)',
   config.data && config.data.basemap && config.data.basemap.mode === 'GOOGLE', config.data && config.data.basemap && config.data.basemap.mode);
ok('and with the script blocked the card says so in one line',
   /Map unavailable/.test(mapText), mapText.slice(0, 160));
ok('  without drawing anything in its place', state === 'unavailable', state);
ok('  and without an essay', mapText.length < 220, mapText.length);
ok('  no dashed schematic, no straight lines', !/order of the visits|dashed/i.test(mapText));

console.log('\n== and nothing else cares ==');
const planEnv = (await api('/api/operator/plan?date=' + day)).data;
const shown = JSON.parse(String(await chrome.eval(`(function(){ return JSON.stringify({
  routes: [].slice.call(document.querySelectorAll('#reviewRoutes .route')).map(function(s){ return s.getAttribute('data-route'); }),
  stops: [].slice.call(document.querySelectorAll('#reviewRoutes .ev--stop')).map(function(s){ return s.getAttribute('data-stop'); }),
  text: ((document.getElementById('reviewRoutes')||{}).innerText||'').replace(/\\s+/g,' '),
  details: ((document.getElementById('reviewDetailsBody')||{}).textContent||'').replace(/\\s+/g,' ') }); })()`)));
const planDrivers = ((planEnv && planEnv.plan && planEnv.plan.assignments) || []).map((a) => a.driver_id).sort();
/* 5.0H.81D: the driver-by-driver card (#byDriverBody, "expected paid time") became REVIEW's #reviewRoutes (one section per plan driver) with the paid-time figure in #reviewDetailsBody; the routes drawn must be the server plan's. */
ok('the route list is still there',
   planDrivers.length === 1 && JSON.stringify(shown.routes.slice().sort()) === JSON.stringify(planDrivers) &&
     /paid driver time/.test(shown.details),
   { routes: shown.routes, planDrivers, details: shown.details.slice(0, 120) });
/* 5.0H.81D: every customer is on the review's stops — by the server's order id and by name. */
ok('  with every customer on it',
   ids.length === 3 && ids.every((id) => shown.stops.indexOf(id) !== -1) &&
     /ZZ MapFail 0/.test(shown.text) && /ZZ MapFail 2/.test(shown.text),
   { ids, stops: shown.stops });
/* 5.0H.81D: proved by SENDING with the map still unavailable — APPROVE & SEND in #reviewBar, confirm [data-yes], "Sent — the drivers have version N." — and the server records the day as approved; the button merely existing is no longer the evidence. */
const sendResult = JSON.parse(String(await chrome.eval(`(function(){
  var cb=document.getElementById('orderChecked'); if (cb) cb.checked = true;
  var b=document.querySelector('#reviewBar [data-act="approve-all"]');
  if (!b) return JSON.stringify({ pressed: false, bar: ((document.getElementById('reviewBar')||{}).textContent||'').slice(0,160) });
  b.click();
  return new Promise(function(r){ setTimeout(function(){
    var y=document.querySelector('.float-panel [data-yes]'); if (y) y.click();
    var t0=Date.now();
    (function poll(){
      var bar=(document.getElementById('reviewBar')||{}).textContent||'';
      if (!/Sent/.test(bar) && Date.now()-t0 < 30000) return void setTimeout(poll, 400);
      r(JSON.stringify({ pressed: true, confirmed: !!y, bar: bar.replace(/\\s+/g,' ').slice(0,120),
        map: document.body.getAttribute('data-hsf-map')||'' }));
    })();
  }, 1000); });
})()`)));
const sentEnv = (await api('/api/operator/plan?date=' + day)).data;
ok('  and the day can still be approved and sent',
   sendResult.pressed === true && sendResult.confirmed === true &&
     /Sent — the drivers have version \d+\./.test(sendResult.bar) && !!sentEnv && sentEnv.day_approved === true,
   { sendResult, day_approved: sentEnv && sentEnv.day_approved });
ok('  because the map failing is not the route failing',
   config.data && config.data.drivers && config.data.drivers.length === 1);

console.log('\n== the road geometry is a different failure, named differently ==');
const drv = config.data.drivers[0];
ok('geometry status is named, not blank', typeof drv.road.status === 'string' && drv.road.status.length > 0, drv.road.status);
ok('and when it is absent there is no line at all', drv.road.available === true ? drv.road.polylines.length > 0 : drv.road.polylines.length === 0, drv.road);
ok('and the reason is a sentence about roads, not about the map',
   drv.road.available || /road|route|Google|address|configured/i.test(String(drv.road.why)), drv.road.why);

chrome.close();
console.log('\n' + passes + ' passed, ' + failures + ' failed');
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
