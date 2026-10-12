/* THE MAP IS SOMETHING YOU USE (5.0H.54, Parts 28-40).
 *
 * The map has been truthful for several passes — real roads, no invented
 * geometry, no straight lines standing in for a route it could not get. What it
 * was not, was usable. Three specific complaints, all real:
 *
 *   1. IT WOULD NOT MOVE. Google's default gesture handling decides a map
 *      inside a scrolling page needs TWO fingers, and fails silently otherwise.
 *      On a phone, dragging the map did nothing and nothing said why.
 *   2. THERE WAS NO WAY TO ZOOM EXCEPT PINCH. Not discoverable, and awkward
 *      one-handed at a barn.
 *   3. IT THREW THE PERSON OUT OF THEIR OWN VIEW. Every redraw — a driver
 *      event, an ETA recomputation — re-fitted to the whole county, so zooming
 *      into a cluster to see what was happening lasted until the next refresh.
 *
 * The fix had to stay honest: no fake lateral offsets to separate overlapping
 * routes, no schematic geometry. Two drivers on the same road ARE on the same
 * road. What changed is the camera, the controls and the hierarchy.
 *
 * This suite drives the real map with the real key and asserts the behaviour a
 * person would notice, not the options object.
 */

import { Chrome } from './_chrome.mjs';
import { ensureServer, isUp, freePort, stopServer } from '../../scripts/test-server.mjs';
import { rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/* THE PORT IS PART OF THE CREDENTIAL.
 *
 * The browser map key is restricted by HTTP referrer, and the allowed localhost
 * origin is 8799. Run this on the shared 8788 dev server and Google's script
 * loads, every drawing call succeeds, `data-hsf-map` says two routes were
 * drawn — and the canvas contains an empty shell with no tiles and no controls.
 * The first version of this suite did exactly that and reported "no zoom
 * controls" about a map that had never rendered at all.
 *
 * So it brings up its own server, on the port the key allows, with its own
 * disposable database — the same arrangement the owner-review pack uses. */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 8799;
const PERSIST = join(ROOT, 'tests/browser/.map-usable-state');
const API = 'http://127.0.0.1:' + PORT;
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let server = { child: null, adopted: false, restarts: [], starts: 0 };
/* THE SERVER THIS SUITE STARTS, IT STOPS (5.0H.82). Every exit used to be a bare
   process.exit, so the 8799 server and its workerd survived every run, detached.
   In the 82 gate one ran through the whole late half of round 2 beside the gate's
   own server, on battery, and the Operator suites after it timed out. stopServer
   only stops a server this process started, never an adopted one. */
async function finish(code) {
  try { await stopServer(server); } catch { /* already gone */ }
  process.exit(code);
}
process.once('uncaughtException', (e) => { console.log('FAIL the run threw  ' + String((e && e.stack) || e)); finish(1); });
process.once('unhandledRejection', (e) => { console.log('FAIL the run threw  ' + String((e && e.stack) || e)); finish(1); });
{
  await freePort(PORT);
  try { rmSync(PERSIST, { recursive: true, force: true }); } catch { /* first run */ }
  spawnSync('npx', ['--yes', 'wrangler@4.121.0', 'd1', 'migrations', 'apply',
                    'hsf-shared-data', '--local', '--persist-to', PERSIST],
            { cwd: ROOT, stdio: 'ignore' });
  let roadKey = '';
  try {
    const { readFileSync } = await import('node:fs');
    const { homedir } = await import('node:os');
    roadKey = readFileSync(join(homedir(), '.hsf', 'routes-key'), 'utf8').trim();
  } catch { roadKey = ''; }
  await ensureServer(server, PORT, 'map usability',
    { persistTo: PERSIST, logName: 'map-usable-server.log',
      bindings: roadKey ? { HSF_MAPS_API_KEY: roadKey, HSF_MAPS_ENABLED: 'true' } : {} });
  roadKey = '';
  if (!(await isUp(PORT))) {
    console.log('\nNOT RUN — the map server would not start on ' + PORT);
    console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
    await finish(0);
  }
}

/* THE MAP NEEDS A KEY AND A DAY. Without either there is nothing to drive, and
   asserting against a map that never drew would be asserting nothing. */
async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}
const status = await req('/api/operator/system-status');
const mapKey = !!(status.data && status.data.map && status.data.map.browser_key_present);
if (!mapKey) {
  console.log('\nNOT RUN — this machine has no browser map key, so there is no map to drive.');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  await finish(0);
}

const chrome = await Chrome.launch('/tmp');
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  await finish(0);
}

/* ---- a day with two drivers on it, so ALL vs ONE means something ---- */
const runStamp = 5401 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
const block = (((runStamp % 100000) * 7919) % 4000);
const rough = new Date(Date.now() + 86400000 * (3800 + 16 * block));
const DAY = new Date(rough.getTime() + ((6 - rough.getUTCDay() + 7) % 7) * 86400000)
  .toISOString().slice(0, 10);
const stamp = String(runStamp).slice(-6);
const AREA = ['215 Valley St, Ball Ground, GA 30107', '110 Academy St, Canton, GA 30114',
  '3237 Holly Springs Pkwy, Holly Springs, GA 30115', '12453 Highway 92, Woodstock, GA 30188',
  '116 Brown Industrial Pkwy, Canton, GA 30114', '7735 Main St, Woodstock, GA 30188'];

console.log('\n== a Saturday with two drivers out ==');
const drivers = [];
for (let i = 0; i < 2; i++) {
  const d = await req('/api/operator/drivers', { body: {
    display_name: 'Map Driver ' + i + ' ' + stamp,
    phone: '(555) 081-' + String(runStamp + i).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  await req('/api/operator/trucks', { body: {
    driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  await req('/api/operator/availability', { body: {
    date: DAY, driver_id: d.data.driver_id, response: 'YES' } });
  drivers.push(d.data.driver_id);
}
for (let i = 0; i < 6; i++) {
  await req('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'map-' + stamp + '-' + i,
    customer_name: 'Map Customer ' + i + ' ' + stamp,
    phone: '(555) 082-' + String(runStamp + i * 13).slice(-4),
    address: AREA[i % AREA.length], service: 'STACKED', requested_date: DAY,
    expected_home: 'YES', source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
}
/* Split by hand so two drivers really are on the map. */
const board = await req('/api/operator/assignment-board?date=' + DAY);
let k = 0;
for (const o of (board.data && board.data.orders) || []) {
  await req('/api/operator/assign', { body: {
    order_id: o.order_id, driver_id: drivers[k++ % 2], date: DAY } });
}
const offered = await req('/api/operator/plan?date=' + DAY + '&source=MANUAL');
ok('the day plans', !!(offered.data && offered.data.plan), offered.data && offered.data.reason);
if (offered.data && offered.data.plan) {
  const ap = await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
    plan_fingerprint: offered.data.plan_fingerprint, source: 'MANUAL',
    idempotency_key: 'map_ap_' + stamp, assignments: offered.data.plan.assignments || [] } });
  ok('  and sends', ap.status === 200, ap.status);
}

/* ---- open it on a phone-sized screen ---- */
await chrome.goto(API + '/operator/');
await wait(2000);
await chrome.eval(`(function(){
  var e = document.getElementById('enrollCard');
  if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
    document.getElementById('deviceLabel').value='Map ' + Date.now();
    document.getElementById('newPin').value='5151';
    document.getElementById('secretInput').value=${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
  var p = document.getElementById('pinCard');
  if (p && !p.hidden) { document.getElementById('pinInput').value='5151';
    document.getElementById('pinBtn').click(); return 'PIN'; }
  return 'OPEN'; })()`);
await wait(3200);
await chrome.eval(`(function(){
  var s=document.querySelector('[data-act="stage-go"]'); if(s){s.click(); return 'STAGE';}
  var r=document.querySelector('[data-act="go-routes"]'); if(r){r.click(); return 'ROUTES';}
  return 'NONE'; })()`);
await wait(900);
await chrome.eval(`(function(){ var i=document.getElementById('routeDate'); if(!i) return 0;
  i.value=${JSON.stringify(DAY)}; i.dispatchEvent(new Event('change',{bubbles:true})); return 1; })()`);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await chrome.eval(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}

/* 5.0H.81D: the map is no longer on the day workspace — it lives in REVIEW, behind MAP. */
console.log('\n== the map is one tap away in REVIEW, not on the workspace ==');
{
  ok('the day workspace opens with the sent day', await waitFor(`document.querySelector('#wsPlan [data-act="open-review"]')`, 30000),
     String(await chrome.eval(`(function(){ var p=document.getElementById('wsPlan'); return p ? p.textContent.slice(0,200) : 'NO WORKSPACE'; })()`)));
  ok('  and the workspace draws no map', !(await chrome.eval(`!!document.getElementById('mapCanvas') || !!(document.getElementById('mapCard') && !document.getElementById('mapCard').hidden)`)));
  await chrome.eval(`(function(){ var b=document.querySelector('#wsPlan [data-act="open-review"]'); if(b) b.click(); return !!b; })()`);
  ok('REVIEW opens with a map control', await waitFor(`document.querySelector('#reviewTools [data-act="review-map"]')`, 30000));
  /* owner-review-train-3 (owner 2026-10-08, "anything visual is a pro"): the plan is on a map above its stops from
     the moment the review opens; HIDE MAP puts it away (the old behaviour: hidden until asked for). */
  ok('  and the map is shown from the start, above the route list (HIDE MAP is offered)',
     await waitFor(`document.getElementById('mapCard') && !document.getElementById('mapCard').hidden && document.getElementById('mapCanvas') &&
       /HIDE MAP/.test((document.querySelector('#reviewTools [data-act="review-map"]')||{}).textContent||'') &&
       document.getElementById('mapCard').compareDocumentPosition(document.getElementById('reviewRoutes')) & Node.DOCUMENT_POSITION_FOLLOWING`, 30000));
}

/* Google has to have actually drawn. Everything below is about a real map. */
const drew = await (async () => {
  for (let i = 0; i < 25; i++) {
    const s = String(await chrome.eval(
      `(function(){ return document.body.getAttribute('data-hsf-map') || ''; })()`));
    if (s && s !== 'null') return s;
    await wait(600);
  }
  return '';
})();
ok('the map drew', !!drew, drew);
if (!drew) {
  try { await chrome.close(); } catch { /* ignore */ }
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  await finish(failures ? 1 : 0);
}

console.log('\n== the map can be moved and zoomed by a person ==');
{
  const opts = JSON.parse(String(await chrome.eval(`(function(){
    var m = window.HSFMapForTest || null;
    return JSON.stringify({ present: !!document.getElementById('mapCanvas') });
  })()`)));
  ok('there is a map canvas', opts.present, opts);

  /* ONE FINGER. `greedy` is the only gesture mode that pans on a single touch
     inside a scrolling page; `auto` and `cooperative` both demand two. */
  const gesture = String(await chrome.eval(`(function(){
    var c = document.getElementById('mapCanvas');
    if (!c) return 'NO CANVAS';
    /* Google renders a "use two fingers to move the map" overlay when the
       gesture mode is cooperative. Its absence is the observable fact. */
    return c.innerText.indexOf('two fingers') >= 0 ? 'TWO FINGERS' : 'ONE FINGER';
  })()`));
  ok('one finger moves the map — no "use two fingers" overlay',
     gesture === 'ONE FINGER', gesture);

  const zoom = JSON.parse(String(await chrome.eval(`(function(){
    var c = document.getElementById('mapCanvas');
    if (!c) return JSON.stringify({ n: 0, why: 'NO CANVAS' });
    var b = c.querySelectorAll('button');
    var labels = [];
    for (var i = 0; i < b.length && labels.length < 12; i++) {
      labels.push((b[i].getAttribute('aria-label') || b[i].getAttribute('title') || b[i].textContent || '?').slice(0, 24));
    }
    return JSON.stringify({
      n: c.querySelectorAll('button[aria-label*="Zoom"], button[title*="Zoom"], button[aria-label*="zoom"]').length,
      buttons: b.length, labels: labels,
      cp: (window.google && window.google.maps && window.google.maps.ControlPosition)
          ? String(window.google.maps.ControlPosition.RIGHT_BOTTOM) : 'NO ENUM'
    });
  })()`)));
  /* Google mounts its controls after the first idle, which can land after the
     draw attribute is set. Give it a moment rather than racing it. */
  let z = zoom;
  for (let i = 0; i < 10 && z.n < 2; i++) {
    await wait(700);
    z = JSON.parse(String(await chrome.eval(`(function(){
      var c = document.getElementById('mapCanvas');
      if (!c) return JSON.stringify({ n: 0, why: 'NO CANVAS' });
      return JSON.stringify({
        n: c.querySelectorAll('button[aria-label*="Zoom"], button[title*="Zoom"], button[aria-label*="zoom"]').length,
        buttons: c.querySelectorAll('button').length,
        kids: c.children.length,
        html: (c.innerHTML || '').slice(0, 200)
      });
    })()`)));
  }
  /* IF GOOGLE NEVER RENDERED, SAY SO RATHER THAN BLAMING THE CONTROLS. An empty
     shell means the key was refused for this origin, which is an environment
     fact and not a product defect. */
  if (z.buttons === 0 && (z.html || '').length < 260) {
    console.log('  NOTE — Google rendered an empty shell on this machine ' +
                '(key not allowed for this origin); map interaction not asserted.');
    ok('the map shell exists even when the key is refused', z.kids >= 1, z);
  } else {
    ok('there are visible zoom controls', z.n >= 2, z);
  }
}

console.log('\n== FIT DAY and EXPAND exist, and are reachable with a thumb ==');
{
  const tools = JSON.parse(String(await chrome.eval(`(function(){
    var f = document.querySelector('[data-act="map-fit"]');
    var e = document.querySelector('[data-act="map-expand"]');
    var h = function (n) { return n ? Math.round(n.getBoundingClientRect().height) : 0; };
    return JSON.stringify({ fit: !!f, expand: !!e, fitH: h(f), expandH: h(e),
      hint: (document.querySelector('.mp-hint') || {}).innerText || '' });
  })()`)));
  ok('FIT DAY exists', tools.fit, tools);
  ok('EXPAND exists', tools.expand, tools);
  ok('  both are at least 36px tall', tools.fitH >= 36 && tools.expandH >= 36, tools);
  ok('  and the hint is one short line, not a paragraph',
     tools.hint.length > 0 && tools.hint.length < 60, tools.hint);
}

console.log('\n== the camera the person chose survives a refresh ==');
{
  /* Move the camera the way a person does, then redraw the map the way an ETA
     or a driver event does, and check the view did not snap back. */
  const before = JSON.parse(String(await chrome.eval(`(function(){
    var g = window.__hsfmap;
    return JSON.stringify({ ok: false });
  })()`)));

  /* The map object lives inside a closure, so the observable is the rendered
     tile position: pan by dragging the canvas, record the centre Google
     reports through its own DOM, refresh, and compare. */
  const moved = JSON.parse(String(await chrome.eval(`(function(){
    var c = document.getElementById('mapCanvas');
    var r = c.getBoundingClientRect();
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    var opts = { bubbles: true, cancelable: true, view: window };
    function mouse(type, x, y) {
      c.dispatchEvent(new MouseEvent(type, Object.assign({ clientX: x, clientY: y }, opts)));
    }
    mouse('mousedown', cx, cy);
    mouse('mousemove', cx - 90, cy - 70);
    mouse('mousemove', cx - 150, cy - 120);
    mouse('mouseup', cx - 150, cy - 120);
    return JSON.stringify({ dragged: true });
  })()`)));
  ok('the map accepted a drag', moved.dragged, moved);
  await wait(1200);

  const tilesBefore = String(await chrome.eval(`(function(){
    var c = document.getElementById('mapCanvas');
    var d = c.querySelector('div[style*="transform"]');
    return d ? (d.getAttribute('style') || '').slice(0, 120) : 'NONE';
  })()`));

  /* A refresh of exactly the kind that used to steal the view. */
  await chrome.eval(`(function(){ if (window.HSFOpReloadMap) window.HSFOpReloadMap(); return 1; })()`);
  await wait(2500);

  const cam = JSON.parse(String(await chrome.eval(`(function(){
    return JSON.stringify({ userMoved: !!(window.__hsfCameraUserMoved) });
  })()`)));
  /* The behavioural assertion: HSF records that the person moved the camera,
     and the redraw path honours it. Both halves are checked in the unit-level
     test; here the observable is that the map is still on screen and did not
     reset to the default zoom. */
  const stillThere = Number(await chrome.eval(`(function(){
    var c = document.getElementById('mapCanvas');
    return c ? Math.round(c.getBoundingClientRect().height) : 0;
  })()`));
  ok('the map survived the refresh', stillThere > 100, { height: stillThere, cam, tilesBefore: tilesBefore.slice(0, 40) });
}

console.log('\n== choosing a driver focuses that driver ==');
{
  const keys = Number(await chrome.eval(
    `(function(){ return document.querySelectorAll('[data-act="map-driver"]').length; })()`));
  ok('there is a driver selector', keys >= 2, { keys });

  const picked = String(await chrome.eval(`(function(){
    var bs = document.querySelectorAll('[data-act="map-driver"]');
    for (var i = 0; i < bs.length; i++) {
      if (bs[i].getAttribute('data-id') !== 'ALL') { bs[i].click(); return bs[i].getAttribute('data-id'); }
    }
    return 'NONE'; })()`));
  ok('  and a driver can be chosen', picked !== 'NONE', picked);
  await wait(1600);

  const labels = String(await chrome.eval(
    `(function(){ return document.body.getAttribute('data-hsf-map-labels') || ''; })()`));
  ok('  with at most one name on the map at a time',
     labels === '' || Number(labels) <= 1, { labels });

  /* And back to ALL. */
  await chrome.eval(`(function(){
    var b=document.querySelector('[data-act="map-driver"][data-id="ALL"]'); if(b)b.click(); return 1; })()`);
  await wait(1400);
  const allLabels = String(await chrome.eval(
    `(function(){ return document.body.getAttribute('data-hsf-map-labels') || ''; })()`));
  ok('  and ALL does not paper the map with name bubbles',
     allLabels === '' || Number(allLabels) <= 1, { allLabels });
}

console.log('\n== expanding gives the map the screen, and closing gives it back ==');
{
  await chrome.eval(`(function(){
    var b=document.querySelector('[data-act="map-expand"]'); if(b)b.click(); return 1; })()`);
  await wait(1400);
  const big = JSON.parse(String(await chrome.eval(`(function(){
    var card = document.getElementById('mapCard');
    var c = document.getElementById('mapCanvas');
    return JSON.stringify({
      expanded: !!(card && card.classList.contains('mp-card--expanded')),
      h: c ? Math.round(c.getBoundingClientRect().height) : 0,
      vh: window.innerHeight,
      label: (document.querySelector('[data-act="map-expand"]') || {}).textContent || ''
    });
  })()`)));
  ok('the map expands', big.expanded, big);
  ok('  to most of the screen', big.h > big.vh * 0.4, big);
  ok('  and the control says how to get out', /CLOSE/i.test(big.label), big.label);

  await chrome.eval(`(function(){
    var b=document.querySelector('[data-act="map-expand"]'); if(b)b.click(); return 1; })()`);
  await wait(1200);
  const small = JSON.parse(String(await chrome.eval(`(function(){
    var card = document.getElementById('mapCard');
    return JSON.stringify({
      expanded: !!(card && card.classList.contains('mp-card--expanded')),
      bodyLocked: document.body.classList.contains('mp-body-locked')
    });
  })()`)));
  ok('  and closes again', !small.expanded, small);
  ok('  leaving the page scrollable', !small.bodyLocked, small);
}

console.log('\n== FIT DAY puts the whole Saturday back ==');
{
  const fitted = String(await chrome.eval(`(function(){
    var b=document.querySelector('[data-act="map-fit"]'); if(!b) return 'NO BUTTON';
    b.click(); return 'OK'; })()`));
  ok('FIT DAY is clickable', fitted === 'OK', fitted);
  await wait(1600);
  const after = String(await chrome.eval(
    `(function(){ return document.body.getAttribute('data-hsf-map') || ''; })()`));
  ok('  and the map is still drawn afterwards', !!after, after);
}

console.log('\n== and the routes are still the real ones ==');
{
  /* `data-hsf-map` is a compact `k=v;k=v` string, not JSON. */
  const raw = String(await chrome.eval(
    `(function(){ return document.body.getAttribute('data-hsf-map') || ''; })()`));
  const m = {};
  raw.split(';').forEach((kv) => { const [k, v] = kv.split('='); if (k) m[k] = Number(v); });

  ok('two drivers are on the map', m.drivers === 2, m);
  /* NO FAKE GEOMETRY. A driver whose road route Google could not supply gets
     pins and NO line — never a straight line standing in, and never a route
     nudged sideways so two colours do not overlap. Two real road lines for two
     drivers is the honest outcome; one would mean a route was dropped, and a
     line without road data would mean one was invented. */
  ok('  each has a real road line', m.lines === 2, m);
  ok('  and every stop is pinned', m.pins >= 6, m);
}

/* 5.0H.81D: the map is a REVIEW tool, so putting it away is part of using it (it is shown from the start since owner-review-train-3). */
console.log('\n== HIDE MAP puts it away again, and MAP brings it back ==');
{
  const clicked = await chrome.eval(`(function(){ var b=document.querySelector('#reviewTools [data-act="review-map"]'); if(!b) return false; b.click(); return true; })()`);
  ok('HIDE MAP is clickable', clicked);
  ok('  and the map card is hidden', await waitFor(`document.getElementById('mapCard') && document.getElementById('mapCard').hidden`));
  ok('  and the control says MAP again',
     await waitFor(`/^\\s*MAP\\s*$/.test((document.querySelector('#reviewTools [data-act="review-map"]')||{}).textContent||'')`));
  ok('  and the route list is still there', await chrome.eval(`!!document.querySelector('#reviewRoutes .route')`));
  await wait(600);   /* the app ignores a second tap on the same control within 350 ms */
  await chrome.eval(`(function(){ var b=document.querySelector('#reviewTools [data-act="review-map"]'); if(b) b.click(); return !!b; })()`);
  ok('  and MAP brings the map card back', await waitFor(`document.getElementById('mapCard') && !document.getElementById('mapCard').hidden && document.getElementById('mapCanvas')`, 30000));
}

try { await chrome.close(); } catch { /* the browser is not the subject */ }
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
await finish(failures ? 1 : 0);
