/* THE MAP, MADE TO LOOK LIKE A MAP (map-visual-1, owner 2026-10-22: "it just doesn't have that visual feel. We need
 * to connect this to Google Maps. I want it to be visual, even if it shows almost like a Google Earth look").
 *
 * On the real Operator app, in a real browser, with the real browser map key, on a phone-sized screen:
 *   1. A Google basemap is chosen when the server hands over a key: NOW's map is Google's, with a SATELLITE button.
 *   2. What is on it: the barn, each driver's tag ("<first> · <truck>") with a "N min ago" chip (grey when old), the
 *      stops numbered in order with next / later / delivered told apart, each route along the roads (or, with no road
 *      geometry, a dashed order line the key names as such), a key under the map, a tapped stop naming its customer.
 *   3. SATELLITE switches every map on the page to Google's satellite photo with roads and names, and the choice is
 *      remembered on this phone: a reload opens on satellite, SCHEDULE and REVIEW open on satellite, and switching back
 *      from any one map switches them all.
 *   4. 390 and 320 wide, and 200% text: no sideways scroll, the map fits its card, the button stays inside the map.
 *   5. NOW is usable in under 2 s on this machine (its rows and its map placeholder), and the street map follows.
 *   6. WITHOUT A KEY (the server's basemap answer rewritten to NONE at the network, exactly what a keyless server
 *      sends): the plain drawing, one quiet line saying the street map is not set up, and Google is never asked.
 * Screenshots: HSF_SHOTS (default tests/browser/artifacts), operator-map-visual-*.
 *
 * THE PORT IS PART OF THE CREDENTIAL (HSF_MAP_COST.md): the dev browser key allows only 8799 and 8788 on this
 * machine, so like operator-map-usable this suite brings up its own server on 8799 with its own disposable database
 * (gate group map-port-8799). Without a browser key it says NOT RUN for the Google half and still runs the keyless half.
 *
 *   node tests/browser/operator-map-visual.browser.mjs
 */
import { Chrome } from './_chrome.mjs';
import { ensureServer, isUp, freePort, stopServer } from '../../scripts/test-server.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 8799;
const PERSIST = join(ROOT, 'tests/browser/.map-visual-state');
const API = 'http://127.0.0.1:' + PORT;
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const SHOTS = process.env.HSF_SHOTS || join(ROOT, 'tests/browser/artifacts');
mkdirSync(SHOTS, { recursive: true });

let failures = 0, passes = 0, notRun = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const server = { child: null, adopted: false, restarts: [], starts: 0 };
const browsers = [];
async function finish(code) {
  for (const b of browsers) { try { b.close(); } catch { /* gone */ } }
  try { await stopServer(server); } catch { /* already gone */ }
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + (notRun ? '   NOT RUN ' + notRun : ''));
  process.exit(code);
}
process.once('uncaughtException', (e) => { console.log('FAIL the run threw  ' + String((e && e.stack) || e)); failures++; finish(1); });
process.once('unhandledRejection', (e) => { console.log('FAIL the run threw  ' + String((e && e.stack) || e)); failures++; finish(1); });

/* ------------------------------------------------------------- its own server, its own database */
{
  const stale = ['index.html', 'operator.js', 'operator.css'].filter((f) => {
    try { return readFileSync(join(ROOT, 'operator', f), 'utf8') !== readFileSync(join(ROOT, 'deploy/operator', f), 'utf8'); } catch { return true; }
  });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', ')); process.exit(1); }
  await freePort(PORT);
  try { rmSync(PERSIST, { recursive: true, force: true }); } catch { /* first run */ }
  spawnSync('npx', ['--yes', 'wrangler@4.121.0', 'd1', 'migrations', 'apply', 'hsf-shared-data', '--local', '--persist-to', PERSIST],
    { cwd: ROOT, stdio: 'ignore', env: { ...process.env, CI: 'true' } });
  /* The Routes key, when this machine has one, so the routes are drawn along real roads (a handful of Compute Routes
     requests per run, inside the free allowance; HSF_MAP_COST.md). Handed to this one server only, never .dev.vars. */
  let roadKey = '';
  try { roadKey = readFileSync(join(homedir(), '.hsf', 'routes-key'), 'utf8').trim(); } catch { roadKey = ''; }
  await ensureServer(server, PORT, 'map visual', { persistTo: PERSIST, logName: 'map-visual-server.log',
    bindings: roadKey ? { HSF_MAPS_API_KEY: roadKey, HSF_MAPS_ENABLED: 'true' } : {} });
  roadKey = '';
  if (!(await isUp(PORT))) { console.log('\nNOT RUN — the map server would not start on ' + PORT); notRun++; await finish(0); }
}
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? J(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const DB_FILE = (() => { try { return globSync(PERSIST + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => (s === null || s === undefined ? 'NULL' : "'" + String(s).replace(/'/g, "''") + "'");
ok('fixture: the disposable database is there', !!DB_FILE, PERSIST);
if (!DB_FILE) await finish(1);

const status = await api('/api/operator/system-status');
const KEYED = !!(status.data && status.data.map && status.data.map.browser_key_present);

/* ------------------------------------------------------------- a Saturday with two drivers out */
const runStamp = 6611 * 100000 + (Date.now() % 100000);
const rough = new Date(Date.now() + 86400000 * (3900 + ((runStamp % 997) * 3)));
const DAY = new Date(rough.getTime() + ((6 - rough.getUTCDay() + 7) % 7) * 86400000).toISOString().slice(0, 10);
const stamp = String(runStamp).slice(-6);
const now = Date.now();
const ago = (m) => new Date(now - m * 60000).toISOString();
/* Real public places across the service area (so Google can draw real roads between them), with their rough points. */
const PLACES = [
  ['110 Academy St, Canton, GA 30114', 34.2368, -84.4908], ['116 Brown Industrial Pkwy, Canton, GA 30114', 34.2209, -84.4750],
  ['3237 Holly Springs Pkwy, Holly Springs, GA 30115', 34.1720, -84.5006],
  ['215 Valley St, Ball Ground, GA 30107', 34.3381, -84.3766], ['100 Main St, Cumming, GA 30040', 34.2073, -84.1402],
  ['2520 Bethelview Rd, Cumming, GA 30040', 34.1820, -84.1990]];
const TRUCKS = [['Ford', 'F-150'], ['Chevrolet', 'Silverado']];
const NAMES = ['Gunnar', 'Owen'];
const D = [];
for (let k = 0; k < 2; k++) {
  const d = await api('/api/operator/drivers', { body: { display_name: NAMES[k] + ' Mapvis ' + stamp,
    phone: '(555) 014-' + String(Number(stamp.slice(-4)) + k).padStart(4, '0').slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
  await api('/api/operator/trucks', { body: { driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'operator-map-visual fixture. Not a real measurement.' } });
  sql(`UPDATE trucks SET make = ${lit(TRUCKS[k][0])}, model = ${lit(TRUCKS[k][1])} WHERE driver_id = ${lit(d.data.driver_id)};`);
  await api('/api/operator/availability', { body: { date: DAY, driver_id: d.data.driver_id, response: 'YES' } });
  D.push({ id: d.data.driver_id, token: d.data.device_token, orders: [] });
}
for (let i = 0; i < PLACES.length; i++) {
  const k = i < 3 ? 0 : 1;
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'mapvis-' + stamp + '-' + i,
    customer_name: 'ZZ Mapvis' + i + ' Stop' + stamp, phone: '(555) 015-' + String(Number(stamp.slice(-4)) + i * 11).padStart(4, '0').slice(-4),
    address: PLACES[i][0], service: 'STACKED', requested_date: DAY, expected_home: 'YES', payment_preference: 'CASH',
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const oid = o.data && o.data.order_id;
  sql(`UPDATE orders SET geocode_lat = ${PLACES[i][1]}, geocode_lng = ${PLACES[i][2]} WHERE id = ${lit(oid)};`);
  await api('/api/operator/assign', { body: { order_id: oid, driver_id: D[k].id, date: DAY } });
  D[k].orders.push(oid);
}
/* The barn has a point, as production's does. */
try {
  if (Number(sql(`SELECT COUNT(*) FROM load_points WHERE is_home_base = 1 AND active = 1;`)) > 0) {
    sql(`UPDATE load_points SET latitude = COALESCE(latitude, 34.2496), longitude = COALESCE(longitude, -84.3150) WHERE is_home_base = 1 AND active = 1;`);
  }
} catch { /* no barn point: the barn is simply not drawn */ }
const offered = await api('/api/operator/plan?date=' + DAY + '&source=MANUAL');
const sent = offered.data && offered.data.plan ? await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL', source: 'MANUAL',
  plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
  plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'mapvis-' + stamp,
  assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } }) : { status: 0 };
ok('fixture: the day plans and is sent with two drivers, three stops each', sent.status === 200, (sent.data && sent.data.error) || (offered.data && offered.data.reason));
for (const dv of D) {
  const r = await api('/api/driver/route/current?date=' + DAY, { token: dv.token });
  dv.route = r.data && r.data.route && r.data.route.route_id;
  dv.stops = ((r.data && r.data.stops) || []).map((s) => s.stop_id);
}
/* Gunnar: out, his first stop delivered, his phone live and driving east. Owen: his phone last heard 50 minutes ago. */
await api('/api/driver/load', { token: D[0].token, body: { route_id: D[0].route, load_index: 1, event: 'LEFT_BARN', client_created_at: ago(70), write_key: 'mapvis_left0_' + stamp } });
await api('/api/driver/load', { token: D[1].token, body: { route_id: D[1].route, load_index: 1, event: 'LEFT_BARN', client_created_at: ago(70), write_key: 'mapvis_left1_' + stamp } });
for (const dv of D) await api('/api/driver/location', { method: 'POST', token: dv.token, body: { action: 'START', route_id: dv.route, date: DAY, provider: 'WEB_FOREGROUND', started_by: 'DEPARTED' } });
await api('/api/driver/events', { token: D[0].token, body: { event_id: 'mapvis_a_' + stamp, route_stop_id: D[0].stops[0], event_type: 'ARRIVED', client_created_at: ago(30) } });
await api('/api/driver/events', { token: D[0].token, body: { event_id: 'mapvis_c_' + stamp, route_stop_id: D[0].stops[0], event_type: 'COMPLETE', client_created_at: ago(22), payload: { method: 'CASH' } } });
{
  const g = [], o = [];
  for (let i = 0; i < 4; i++) g.push({ write_key: 'mapvis_g_' + stamp + i, recorded_at: ago(4 - i), lat: 34.214 + i * 0.0015, lng: -84.470 + i * 0.004, accuracy_m: 8, speed_mps: 15, heading: 78 });
  for (let i = 0; i < 3; i++) o.push({ write_key: 'mapvis_o_' + stamp + i, recorded_at: ago(52 - i), lat: 34.196 + i * 0.001, lng: -84.205 + i * 0.001, accuracy_m: 9, speed_mps: 0 });
  const r0 = await api('/api/driver/location', { method: 'POST', token: D[0].token, body: { samples: g } });
  const r1 = await api('/api/driver/location', { method: 'POST', token: D[1].token, body: { samples: o } });
  ok('fixture: both phones reported', r0.data && r0.data.accepted === 4 && r1.data && r1.data.accepted === 3, { g: r0.data, o: r1.data });
}
const wt = (await api('/api/operator/where-trucks?date=' + DAY)).data || {};
const wG = (wt.drivers || []).find((x) => x.driver_id === D[0].id) || {};
const wO = (wt.drivers || []).find((x) => x.driver_id === D[1].id) || {};
console.log('\n== the server hands the map what it draws ==');
ok('where-trucks names each driver’s truck by its model', wG.truck === 'F-150' && wO.truck === 'Silverado', { G: wG.truck, O: wO.truck });
ok('  a live, moving phone carries its heading; an old position carries none', wG.position && wG.position.heading === 78 && wG.position.current === true &&
  wO.position && wO.position.heading === null && wO.position.current === false, { G: wG.position, O: wO.position });
ok('  and the basemap is offered as Google exactly when a browser key is configured', (wt.basemap || {}).mode === (KEYED ? 'GOOGLE' : 'NONE'), wt.basemap && wt.basemap.mode);

/* ------------------------------------------------------------- the browser */
async function open(c, label) {
  await c.setViewport(390, 844);
  await c.goto(API + '/operator/');
  const js = (e) => c.eval(e);
  for (let i = 0; i < 120; i++) {
    if (await js(`!!((document.getElementById('enrollCard') && !document.getElementById('enrollCard').hidden) || (document.getElementById('tabs') && !document.getElementById('tabs').hidden) || (document.getElementById('pinCard') && !document.getElementById('pinCard').hidden))`)) break;
    await wait(250);
  }
  await js(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
      document.getElementById('deviceLabel').value=${J(label)}+' '+Date.now();
      document.getElementById('secretInput').value=${J(OP)};document.getElementById('enrollBtn').click();}
    var p=document.getElementById('pinCard'); if(p&&!p.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
    return 1;})()`);
}
const waiter = (c) => async (cond, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) {
  if (await c.eval(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(200); } return false; };
const mapv = (s) => { const m = {}; String(s || '').split(';').forEach((kv) => { const [k, v] = kv.split('='); if (k) m[k] = /^\d+$/.test(v) ? Number(v) : v; }); return m; };

if (!KEYED) {
  console.log('\nNOT RUN — this machine has no browser map key: there is no Google map to look at (the keyless half still runs).');
  notRun++;
} else {
  const chrome = await Chrome.launch(SHOTS);
  if (!chrome) { console.log('\nNOT RUN — no Chrome'); notRun++; await finish(failures ? 1 : 0); }
  browsers.push(chrome);
  const js = (e) => chrome.eval(e);
  const waitFor = waiter(chrome);
  const shot = async (name) => { await js(`(function(){ var t = document.getElementById('toast'); if (t) t.hidden = true; return 1; })()`); return chrome.screenshot('operator-map-visual-' + name); };
  await open(chrome, 'Mapvis');
  ok('the Operator opens', await waitFor(`!document.getElementById('tabs').hidden`, 40000));
  await js(`(function(){ try { localStorage.removeItem('hsf-op-map-type'); } catch (e) {} return 1; })()`);

  console.log('\n== 1. NOW: a Google street map, quickly ==');
  const t0 = Date.now();
  await js(`(function(){ location.hash = '#now:' + ${J(DAY)}; return 1; })()`);
  ok('NOW lists both trucks', await waitFor(`document.querySelectorAll('#nowList .trk').length === 2`, 20000));
  const tRows = Date.now() - t0;
  ok('  usable in under 2 s: the rows and the map card are up (' + tRows + ' ms)', tRows < 2000 && await js(`!document.getElementById('nowMapCard').hidden`), tRows);
  ok('the Google basemap is chosen because the server has a key', await waitFor(`/^google;/.test(document.body.getAttribute('data-hsf-livemap') || '')`, 20000),
    await js(`document.body.getAttribute('data-hsf-livemap')`));
  const tMap = Date.now() - t0;
  console.log('   (street map drawn ' + tMap + ' ms after NOW was asked for)');
  ok('  and its routes are drawn (road lines, or dashed order lines when Google gave no road)', await waitFor(`/roads=\\d+;dashed=\\d+/.test(document.getElementById('nowMap').getAttribute('data-mapv') || '') &&
    (function(){ var m = document.getElementById('nowMap').getAttribute('data-mapv'); return /roads=[1-9]/.test(m) || /dashed=[1-9]/.test(m); })()`, 20000),
    await js(`document.getElementById('nowMap').getAttribute('data-mapv')`));
  await waitFor(`document.querySelector('#nowMap .mapv-type') && document.querySelectorAll('#nowMap img[src*="googleapis"], #nowMap img[src*="gstatic"]').length > 3`, 15000);
  await wait(1500);
  const cam = (await js(`window.__hsfMapCamera()`))[0] || {};
  const inside = (lat, lng) => !!cam.b && lat >= cam.b.south && lat <= cam.b.north && lng >= cam.b.west && lng <= cam.b.east;
  ok('the map is fitted to the day: every stop and both drivers in view, not zoomed past the streets',
    PLACES.every((p) => inside(p[1], p[2])) && inside(34.2185, -84.458) && inside(34.198, -84.203) && cam.z >= 8 && cam.z <= 15, cam);
  const facts = mapv(await js(`document.getElementById('nowMap').getAttribute('data-mapv')`));
  const counts = await js(`window.__hsfNowMapCounts`);
  ok('  it opens as the street map (roadmap), not satellite', facts.type === 'roadmap' && J(await js(`window.__hsfMapTypes()`)) === J(['roadmap']), { facts, types: await js(`window.__hsfMapTypes()`) });
  ok('two drivers placed, six stops, the barn', counts && counts.drivers === 2 && counts.stops === 6 && counts.barn === (wt.barn ? 1 : 0), { counts, barn: wt.barn });
  ok('  stops told apart: one next per driver, Gunnar’s first delivered, the rest later', counts.next === 2 && counts.done === 1 && counts.later === 3, counts);
  /* map-markers-1: every marker is one of the kit's SVG pictures; Owen, quiet for 50 minutes, is NOT HEARD FROM. */
  const kitImgs = await js(`[].filter.call(document.querySelectorAll('#nowMap img'), function (i) { return /^data:image\\/svg\\+xml/.test(i.getAttribute('src') || ''); }).length`);
  ok('  the markers are the kit’s pictures (barn, six stops, two badges, two pills), and Owen is “not heard from”',
    kitImgs >= 10 + (wt.barn ? 1 : 0) && counts.quiet === 1 && facts.quiet === 1, { kitImgs, counts, facts });
  const pins = await js(`(function(){ var t = [].map.call(document.querySelectorAll('#nowMap [title]'), function (e) { return e.getAttribute('title'); });
    return { stops: t.filter(function (x) { return /^\\d+\\. /.test(x); }), drivers: t.filter(function (x) { return /^(Gunnar|Owen) · /.test(x); }), barn: t.indexOf('The barn') !== -1 }; })()`);
  const uniq = (a) => Array.from(new Set(a));
  ok('  each stop is a numbered pin in his order; the next one says so, the delivered one says so',
    uniq(pins.stops).length === 6 && pins.stops.some((x) => /^1\. .* · delivered$/.test(x)) && pins.stops.filter((x) => / · next$/.test(x)).length >= 2, pins.stops);
  ok('  each driver’s tag is first name and truck with how old the position is; Owen’s is old and says “last seen”',
    pins.drivers.some((x) => /^Gunnar · F-150 · (just now|\d+ min ago)/.test(x)) && pins.drivers.some((x) => /^Owen · Silverado · last seen /.test(x)), uniq(pins.drivers));
  ok('  the barn is its own marker', !wt.barn || pins.barn, pins.barn);
  const key = await js(`(function(){ var k = document.getElementById('nowMapKey'); return k && !k.hidden ? [].map.call(k.querySelectorAll('.rmap-key'), function (x) { return x.textContent; }) : null; })()`);
  ok('  a key under the map names who is which colour (with the truck), the barn and delivered',
    key && key.some((x) => /Gunnar · F-150/.test(x)) && key.some((x) => /Owen · Silverado/.test(x)) && key.some((x) => /Delivered/.test(x)) &&
    (!/dashed=[1-9]/.test(await js(`document.getElementById('nowMap').getAttribute('data-mapv')`)) || key.some((x) => /order only, not the road/.test(x))), key);
  await js(`window.scrollTo(0, 0); 1`);
  await shot('roadmap-now-390');
  await js(`(function(){ var s = [].filter.call(document.querySelectorAll('#nowMap [title]'), function (e) { return / · next$/.test(e.getAttribute('title')); })[0];
    if (s) s.dispatchEvent(new MouseEvent('click', { bubbles: true })); return !!s; })()`);
  ok('a tapped stop names its customer in a bubble', await waitFor(`/^\\d+\\. Stop\\d+ · about \\d{1,2}:\\d\\d [AP]M · next$/.test(document.body.getAttribute('data-hsf-mapinfo') || '') && !!document.querySelector('#nowMap .mapv-info')`, 5000),
    await js(`document.body.getAttribute('data-hsf-mapinfo')`));
  await js(`(function(){ var c = document.querySelector('#nowMap .gm-ui-hover-effect'); if (c) c.click(); window.scrollTo(0, 0); return 1; })()`);
  await wait(600);

  console.log('\n== 2. SATELLITE, one tap, remembered ==');
  const btn = await js(`(function(){ var b = document.querySelector('#nowMap .mapv-type'); if (!b) return null; var r = b.getBoundingClientRect(), m = document.getElementById('nowMap').getBoundingClientRect();
    return { text: b.textContent, pressed: b.getAttribute('aria-pressed'), h: Math.round(r.height), inside: r.left >= m.left - 1 && r.right <= m.right + 1 && r.top >= m.top - 1 }; })()`);
  ok('the map has a Satellite button, 44 px tall, inside the map, not pressed', btn && btn.text === 'Satellite' && btn.pressed === 'false' && btn.h >= 44 && btn.inside, btn);
  await js(`window.__tilesBefore = [].map.call(document.querySelectorAll('#nowMap img'), function (i) { return i.src; }); document.querySelector('#nowMap .mapv-type').click(); 1`);
  ok('one tap: the map shows Google’s satellite photo with roads and names (hybrid)', await waitFor(`document.body.getAttribute('data-hsf-maptype') === 'hybrid' && window.__hsfMapTypes().join() === 'hybrid' &&
    document.querySelector('#nowMap .mapv-type').getAttribute('aria-pressed') === 'true'`, 5000), await js(`window.__hsfMapTypes()`));
  /* Google's tile addresses are its own business; what is observable is that a new set of picture tiles arrives. */
  ok('  and the satellite imagery actually arrives (new tiles, loaded)', await waitFor(`[].filter.call(document.querySelectorAll('#nowMap img'), function (i) {
      return window.__tilesBefore.indexOf(i.src) === -1 && /googleapis|gstatic|google\\.com/.test(i.src) && i.complete && i.naturalWidth >= 128; }).length >= 3`, 15000),
    await js(`[].slice.call(document.querySelectorAll('#nowMap img')).map(function(i){return i.src.slice(0,60)}).slice(0,4)`));
  await wait(2500);
  await shot('satellite-now-390');
  ok('  remembered on this phone', await js(`localStorage.getItem('hsf-op-map-type')`) === 'hybrid');
  await chrome.goto(API + '/operator/#now:' + DAY);
  await waitFor(`(document.getElementById('pinCard') && !document.getElementById('pinCard').hidden) || /^google;/.test(document.body.getAttribute('data-hsf-livemap') || '')`, 30000);
  await js(`(function(){ var p=document.getElementById('pinCard'); if(p&&!p.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();} return 1; })()`);
  ok('after a reload NOW opens on satellite, its button pressed', await waitFor(`/^google;/.test(document.body.getAttribute('data-hsf-livemap') || '') && window.__hsfMapTypes().join() === 'hybrid' &&
    (document.querySelector('#nowMap .mapv-type') || {}).getAttribute && document.querySelector('#nowMap .mapv-type').getAttribute('aria-pressed') === 'true'`, 30000),
    { types: await js(`window.__hsfMapTypes && window.__hsfMapTypes()`), live: await js(`document.body.getAttribute('data-hsf-livemap')`) });
  /* The whole day on satellite, fitted again by the reload (the tapped-stop bubble above had panned the first shot). */
  await js(`window.scrollTo(0, 0); 1`);
  await wait(2500);
  await shot('satellite-now-390-fitted');

  console.log('\n== 3. 390, 320 and 200% text ==');
  const geo = () => js(`(function(){ var c = document.getElementById('nowMapCard').getBoundingClientRect(), b = document.querySelector('#nowMap .mapv-type'), m = document.getElementById('nowMap').getBoundingClientRect();
    var br = b ? b.getBoundingClientRect() : null;
    return { sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth, cardR: Math.round(c.right), mapH: Math.round(m.height),
      btnIn: !!br && br.right <= m.right + 1 && br.left >= m.left - 1 }; })()`);
  for (const [w, h, fs] of [[390, 844, '32px'], [320, 700, ''], [320, 700, '32px']]) {
    await chrome.setViewport(w, h);
    await js(`document.documentElement.style.fontSize = ${J(fs)}; 1`);
    await wait(900);
    const g = await geo();
    ok(w + (fs ? ' at 200% text' : '') + ': no sideways scroll, the map fits its card, the Satellite button inside the map', g.sw <= g.vw + 1 && g.cardR <= g.vw + 1 && g.mapH > 150 && g.btnIn, g);
    if (w === 390 && fs) await shot('satellite-now-390-200pct');
  }
  await js(`document.documentElement.style.fontSize = ''; 1`);
  await chrome.setViewport(390, 844);
  await wait(600);

  console.log('\n== 4. SCHEDULE and REVIEW open on the same choice; switching back switches every map ==');
  await js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
    HSFBusinessDate.today = function (at) { return at === undefined || at === null ? ${J(DAY)} : window.__realToday(at); };
    document.querySelector('.tab[data-screen="schedule"]').click(); return 1; })()`);
  await waitFor(`!!document.querySelector('.sch-day[data-date=${J(DAY)}] [data-act="sch-toggle"]')`, 30000);
  /* Another day than the real today opens on a tap, and becomes a street map once it is on screen. */
  await js(`(function(){ var b = document.querySelector('.sch-day[data-date=${J(DAY)}] [data-act="sch-toggle"]'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click();
    var m = document.querySelector('.sch-map[data-sch-map=${J(DAY)}]'); if (m) m.scrollIntoView({ block: 'center' }); return 1; })()`);
  ok('SCHEDULE draws the sent day on the Google map, on satellite', await waitFor(`/^google/.test((document.querySelector('.sch-map[data-sch-map=${J(DAY)}]') || { getAttribute: function () { return ''; } }).getAttribute('data-map') || '') &&
    document.querySelector('.sch-map[data-sch-map=${J(DAY)}] .mapv-type').getAttribute('aria-pressed') === 'true'`, 30000),
    await js(`(document.querySelector('.sch-map[data-sch-map=${J(DAY)}]') || { getAttribute: function () { return 'NO SLOT'; } }).getAttribute('data-map')`));
  ok('  with its stops numbered and its routes drawn', await waitFor(`(function(){ var m = (document.querySelector('.sch-map[data-sch-map=${J(DAY)}] .daymap-google') || { getAttribute: function () { return ''; } }).getAttribute('data-mapv') || '';
    return /stops=6/.test(m) && (/roads=[1-9]/.test(m) || /dashed=[1-9]/.test(m)); })()`, 20000),
    await js(`(document.querySelector('.sch-map[data-sch-map=${J(DAY)}] .daymap-google') || { getAttribute: function () { return ''; } }).getAttribute('data-mapv')`));
  await js(`(function(){ var m = document.querySelector('.sch-map[data-sch-map=${J(DAY)}]'); m.scrollIntoView({ block: 'start' }); return 1; })()`);
  await wait(2500);
  await shot('satellite-schedule-390');
  await js(`(function(){ HSFBusinessDate.today = window.__realToday; return 1; })()`);
  const dayOpen = await chrome.openOperatorDay(DAY, 30000);
  const reviewOpen = dayOpen && await waitFor(`document.querySelector('#wsPlan [data-act="open-review"]')`, 30000) &&
    await (async () => { await js(`(function(){ var b = document.querySelector('#wsPlan [data-act="open-review"]'); if (b && !b.disabled) b.click(); return !!b; })()`);
      return waitFor(`document.getElementById('mapCanvas')`, 30000); })();
  ok('the day’s REVIEW opens with its map', dayOpen && reviewOpen, { dayOpen, reviewOpen });
  ok('  and its map is on satellite too', await waitFor(`/type=hybrid/.test(document.body.getAttribute('data-hsf-map') || '') && window.__hsfMapTypes().indexOf('hybrid') !== -1`, 30000),
    await js(`document.body.getAttribute('data-hsf-map')`));
  const rv = mapv(await js(`document.body.getAttribute('data-hsf-map')`));
  ok('  two drivers, every stop pinned, each route a road or a dashed order line', rv.drivers === 2 && rv.pins >= 6 && (rv.lines + rv.dashed) >= 2, rv);
  await js(`(function(){ var c = document.getElementById('mapCard'); if (c) c.scrollIntoView({ block: 'start' }); return 1; })()`);
  await wait(2000);
  await shot('satellite-review-390');
  await js(`document.querySelector('#mapCanvas .mapv-type').click(); 1`);
  ok('switching REVIEW back to the street map switches every map on the page and is remembered', await waitFor(`window.__hsfMapTypes().every(function (t) { return t === 'roadmap'; }) &&
    document.body.getAttribute('data-hsf-maptype') === 'roadmap' && localStorage.getItem('hsf-op-map-type') === 'roadmap' &&
    [].every.call(document.querySelectorAll('.mapv-type'), function (b) { return b.getAttribute('aria-pressed') === 'false'; })`, 5000), await js(`window.__hsfMapTypes()`));
  await wait(2000);
  await shot('roadmap-review-390');
  const sw = await js(`({ sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth })`);
  ok('  and REVIEW does not scroll sideways at 390', sw.sw <= sw.vw + 1, sw);
}

/* ------------------------------------------------------------- 5. no key: the server's basemap answer says NONE */
console.log('\n== 5. without a key: the plain drawing, said in one quiet line, and Google never asked ==');
{
  const c2 = await Chrome.launch(SHOTS);
  if (!c2) { console.log('NOT RUN — no Chrome'); notRun++; }
  else {
    browsers.push(c2);
    const js2 = (e) => c2.eval(e);
    const wf2 = waiter(c2);
    const googleAsked = [];
    await c2.send('Network.enable');
    c2.on('Network.requestWillBeSent', (p) => { const u = (p.request && p.request.url) || ''; if (/maps\.googleapis\.com\/maps\/api\/js/.test(u)) googleAsked.push(u.replace(/key=[^&]+/, 'key=…')); });
    /* EXACTLY WHAT A KEYLESS SERVER SENDS: every basemap answer rewritten to NONE on its way to the page. */
    await c2.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/operator/*', requestStage: 'Response' }] });
    c2.on('Fetch.requestPaused', async (p) => {
      try {
        const b = await c2.send('Fetch.getResponseBody', { requestId: p.requestId });
        let text = b.base64Encoded ? Buffer.from(b.body, 'base64').toString('utf8') : b.body;
        if (/"basemap"/.test(text)) {
          try { const j = JSON.parse(text); j.basemap = { mode: 'NONE', browser_key: null, attribution_required: false, note: 'No street map is configured.' }; text = JSON.stringify(j); } catch { /* not JSON: as it was */ }
        }
        await c2.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: p.responseStatusCode || 200,
          responseHeaders: (p.responseHeaders || []).filter((h) => !/^content-length$/i.test(h.name)), body: Buffer.from(text, 'utf8').toString('base64') });
      } catch { try { await c2.send('Fetch.continueRequest', { requestId: p.requestId }); } catch { /* gone */ } }
    });
    await open(c2, 'Mapvis2');
    ok('the Operator opens', await wf2(`!document.getElementById('tabs').hidden`, 40000));
    await js2(`(function(){ location.hash = '#now:' + ${J(DAY)}; return 1; })()`);
    ok('NOW draws the plain map', await wf2(`/^static;drivers=2;stops=6/.test(document.body.getAttribute('data-hsf-livemap') || '') && !!document.querySelector('#nowMap .rmap svg .rmap-stop')`, 30000),
      await js2(`document.body.getAttribute('data-hsf-livemap')`));
    ok('  and one quiet line says the street map is not set up', await wf2(`/no street map is set up/i.test((document.getElementById('nowMapLine') || {}).textContent || '') && !document.getElementById('nowMapLine').hidden`, 5000),
      await js2(`(document.getElementById('nowMapLine') || {}).textContent`));
    ok('  no Satellite button pretending there is a photo to show', await js2(`!document.querySelector('.mapv-type')`));
    const g = await js2(`({ sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth })`);
    ok('  nothing scrolls sideways at 390', g.sw <= g.vw + 1, g);
    await c2.screenshot('operator-map-visual-fallback-now-390');
    await js2(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
      HSFBusinessDate.today = function (at) { return at === undefined || at === null ? ${J(DAY)} : window.__realToday(at); };
      document.querySelector('.tab[data-screen="schedule"]').click(); return 1; })()`);
    ok('SCHEDULE keeps the plain drawing and says why in one line', await wf2(`(function(){ var s = document.querySelector('.sch-map[data-sch-map=${J(DAY)}]');
      return !!s && s.getAttribute('data-map') === 'static' && !!s.querySelector('.rmap svg') && /no street map is set up/i.test((s.querySelector('.mapv-why') || {}).textContent || ''); })()`, 30000));
    ok('Google’s map script was never asked for', googleAsked.length === 0, googleAsked);
  }
}

await finish(failures ? 1 : 0);
