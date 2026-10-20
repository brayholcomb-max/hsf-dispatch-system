/* ROUTES AND TRUCKS, DRAWN (operator-map-1, owner 2026-10-19: "the Operator app needs good visuals of the routes and of
 * where the guys are").
 *
 * On the real Operator app in a real browser, against the dev server, at 390 x 844:
 *   1. NOW ("On the road") has a map at the top: one marker per driver at his last phone position, labelled
 *      "<first name> · <how old>", the day's stops as numbered pins in each driver's colour (grey once delivered), and the
 *      barn; the problem banners and the rows are below it, as they were. A tap on a driver's marker brings his row up.
 *   2. With the street-map script blocked: one quiet line ("Street map unavailable.") and the plain drawing in its place,
 *      never a blank box, the rows untouched.
 *   3. A day with drivers out but no position and no stop with a place on file: one quiet line, no box.
 *   4. SCHEDULE: a sent day is drawn as a route map (barn, numbered stops in each driver's colour); a tapped stop says
 *      its name and time.
 *   5. 320 wide and 200% text: no sideways scroll, the map fits its card.
 * Screenshots: HSF_SHOTS (default tests/browser/artifacts), operator-live-map-*.
 *
 *   node tests/browser/operator-live-map.browser.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const SHOTS = process.env.HSF_SHOTS || 'tests/browser/artifacts';
mkdirSync(SHOTS, { recursive: true });
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? J(opts.body) : undefined });
  const j = await res.json().catch(() => null);
  return { status: res.status, data: j };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
{
  const stale = ['index.html', 'operator.js', 'operator.css'].filter((f) => {
    try { return readFileSync('operator/' + f, 'utf8') !== readFileSync('deploy/operator/' + f, 'utf8'); } catch { return true; }
  });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', ')); process.exit(1); }
}
const DB_FILE = (() => { try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') +
  '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => (s === null || s === undefined ? 'NULL' : "'" + String(s).replace(/'/g, "''") + "'");

const stamp = String(Date.now()).slice(-6);
const tail = stamp.slice(-4);
let now = Date.now();
const ago = (m) => new Date(now - m * 60000).toISOString();
const [DAY, BARE] = await emptyDays(async (p) => (await api(p)).data, { seed: 9117, count: 2 });

/* ------------------------------------------------------------- fixtures: two drivers out on DAY, one with a phone */
const D = {};
const NAMES = { G: 'Gunnar', O: 'Owen' };
for (const [k, key] of ['G', 'O'].entries()) {
  const d = await api('/api/operator/drivers', { body: { display_name: 'ZZ ' + NAMES[key] + ' Livemap ' + tail,
    phone: '(555) 013-' + String(Number(tail) + k).padStart(4, '0').slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
  await api('/api/operator/trucks', { body: { driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'operator-live-map fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: d.data.driver_id, response: 'YES' } });
  D[key] = { id: d.data.driver_id, token: d.data.device_token, k, orders: [] };
  for (let j = 0; j < 2; j++) {
    const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'lmap-' + stamp + key + j,
      customer_name: 'ZZ Stop' + key + j + ' Lmap' + tail, phone: '(555) 016-' + String(Number(tail) + k * 7 + j).padStart(4, '0').slice(-4),
      address: (400 + k * 10 + j) + ' Invented Map Ln, Cumming, GA 30040', service: 'STACKED', requested_date: DAY,
      payment_preference: 'CASH', expected_home: 'YES', source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    const oid = o.data.order_id;
    sql(`UPDATE orders SET geocode_lat = ${34.22 + k * 0.04 + j * 0.012}, geocode_lng = ${-84.16 + j * 0.015 + k * 0.01} WHERE id = ${lit(oid)};`);
    await api('/api/operator/assign', { body: { order_id: oid, driver_id: d.data.driver_id, date: DAY } });
    D[key].orders.push(oid);
  }
}
const offered = await api('/api/operator/plan?date=' + DAY + '&source=MANUAL');
const sent = await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL', source: 'MANUAL',
  plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
  plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'lmap-' + stamp,
  assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
ok('fixture: the day is sent with two drivers, two stops each', sent.status === 200, sent.data && sent.data.error);
for (const key of ['G', 'O']) {
  const r = await api('/api/driver/route/current?date=' + DAY, { token: D[key].token });
  D[key].route = r.data && r.data.route && r.data.route.route_id;
  D[key].stops = ((r.data && r.data.stops) || []).map((s) => s.stop_id);
}
/* Gunnar is out, his first stop delivered, his phone reporting two minutes ago; Owen has not reported. */
now = Date.now();
await api('/api/driver/load', { token: D.G.token, body: { route_id: D.G.route, load_index: 1, event: 'LEFT_BARN', client_created_at: ago(40), write_key: 'lmap_left_' + stamp } });
await api('/api/driver/location', { method: 'POST', token: D.G.token, body: { action: 'START', route_id: D.G.route, date: DAY, provider: 'WEB_FOREGROUND', started_by: 'DEPARTED' } });
await api('/api/driver/events', { token: D.G.token, body: { event_id: 'lmap_a_' + stamp, route_stop_id: D.G.stops[0], event_type: 'ARRIVED', client_created_at: ago(25) } });
await api('/api/driver/events', { token: D.G.token, body: { event_id: 'lmap_c_' + stamp, route_stop_id: D.G.stops[0], event_type: 'COMPLETE', client_created_at: ago(18), payload: { method: 'CASH' } } });
{
  const s = [];
  for (let i = 0; i < 4; i++) s.push({ write_key: 'lmap_s_' + stamp + i, recorded_at: ago(8 - i * 2), lat: 34.225 + i * 0.002, lng: -84.155 + i * 0.002, accuracy_m: 9, speed_mps: 12 });
  const r = await api('/api/driver/location', { method: 'POST', token: D.G.token, body: { samples: s } });
  ok('fixture: Gunnar’s phone reported', r.data && r.data.accepted === 4, r.data);
}
const wt = (await api('/api/operator/where-trucks?date=' + DAY)).data;
const wd = (wt.drivers || []).find((x) => x.driver_id === D.G.id) || {};
ok('server: where-trucks carries each stop with its place and whether it is done', (wd.stops_map || []).length === 2 &&
  wd.stops_map.every((s) => typeof s.lat === 'number' && typeof s.lng === 'number') && wd.stops_map.filter((s) => s.done).length === 1, wd.stops_map);
ok('  and the barn’s point, or null when the home base has none', 'barn' in wt, Object.keys(wt));

/* ------------------------------------------------------------- the browser */
const chrome = await Chrome.launch(SHOTS);
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const js = (e) => chrome.eval(e);
const waitFor = async (cond, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(250); } return false; };
const shot = async (name) => { await js(`(function(){ var t = document.getElementById('toast'); if (t) t.hidden = true; return 1; })()`); return chrome.screenshot('operator-live-map-' + name); };
const geo = () => js(`(function(){ var c = document.getElementById('nowMapCard'); var r = c ? c.getBoundingClientRect() : null;
  return { sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth, cardW: r ? Math.round(r.width) : 0,
    cardR: r ? Math.round(r.right) : 0, cardH: r ? Math.round(r.height) : 0 }; })()`);
try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await js(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
      document.getElementById('deviceLabel').value='Livemap '+Date.now();document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${J(ADMIN)};document.getElementById('enrollBtn').click();}
    var p=document.getElementById('pinCard'); if(p&&!p.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
    return 1;})()`);
  ok('the Operator opens', await waitFor(`!document.getElementById('tabs').hidden`, 40000));

  /* 1. NOW, the map at the top */
  await js(`(function(){ location.hash = '#now:' + ${J(DAY)}; return 1; })()`);
  ok('NOW opens on the day', await waitFor(`document.querySelectorAll('#nowList .trk').length === 2`, 30000));
  ok('the map is drawn at the top of NOW', await waitFor(`/^(google|static);/.test(document.body.getAttribute('data-hsf-livemap') || '')`, 30000),
    await js(`document.body.getAttribute('data-hsf-livemap')`));
  const order = await js(`(function(){ var m = document.getElementById('nowMapCard'), l = document.getElementById('nowList'), p = document.getElementById('nowProblems');
    return { mapAboveRows: !!(m.compareDocumentPosition(l) & Node.DOCUMENT_POSITION_FOLLOWING), mapAboveProblems: !p || !!(m.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING) }; })()`);
  ok('  above the problem banners and the rows, which are still there', order.mapAboveRows && order.mapAboveProblems, order);
  /* With a street-map key the plain drawing holds the place while Google loads; give the street map its moment. */
  const KEYED = (((wt.basemap || {}).mode) === 'GOOGLE') && !!(wt.basemap || {}).browser_key;
  if (KEYED) await waitFor(`/^google;/.test(document.body.getAttribute('data-hsf-livemap') || '')`, 20000);
  await wait(KEYED ? 2500 : 300);
  const mode = await js(`document.body.getAttribute('data-hsf-livemap')`);
  ok('  one driver placed (Gunnar) and four stops', /drivers=1;stops=4/.test(mode), mode);
  if (/^google/.test(mode)) {
    ok('  on the street map: a marker per driver, every stop, the barn when it has a point', await waitFor(`window.__hsfNowMapCounts && window.__hsfNowMapCounts.drivers === 1 && window.__hsfNowMapCounts.stops === 4`, 15000),
      await js(`window.__hsfNowMapCounts`));
  } else {
    const svg = await js(`(function(){ var m = document.querySelector('#nowMap .rmap svg'); if (!m) return null;
      return { stops: m.querySelectorAll('.rmap-stop').length, done: m.querySelectorAll('.rmap-stop--done').length,
        nums: [].map.call(m.querySelectorAll('.rmap-stop text'), function (t) { return t.textContent; }),
        driver: (m.querySelector('.rmap-driver text') || {}).textContent || '' }; })()`);
    ok('  drawn plainly: four numbered stops, one grey (delivered)', svg && svg.stops === 4 && svg.done === 1 && svg.nums.every((n) => /^\d+$/.test(n)), svg);
    ok('  and Gunnar’s tag says how old his position is', svg && /^Gunnar · (just now|\d+ min ago)$/.test(svg.driver), svg);
  }
  await shot('now-390');

  /* A tap on Gunnar on the map brings his row up. */
  await js(`(function(){ var g = document.querySelector('#nowMap .rmap-driver'); if (g) { g.dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1; }
    window.__hsfFocusNow = 1; return 0; })()`);
  if (await js(`!!document.querySelector('#nowMap .rmap-driver')`)) {
    ok('tapping Gunnar on the map marks his row', await waitFor(`!!document.querySelector('#nowList .trk--focus[data-driver=${J(D.G.id)}]')`, 3000));
  }
  /* A tapped stop says its name and time (plain drawing). */
  if (await js(`!!document.querySelector('#nowMap .rmap-stop')`)) {
    await js(`document.querySelector('#nowMap .rmap-stop').dispatchEvent(new MouseEvent('click', { bubbles: true })); 1`);
    /* NOW names a stop the way its rows do: the surname (where-trucks customerLabel). */
    ok('tapping a stop says which customer it is', await waitFor(`/^\\d+\\. Lmap\\d+ · /.test((document.querySelector('#nowMap .rmap-cap')||{}).textContent||'')`, 3000),
      await js(`(document.querySelector('#nowMap .rmap-cap')||{}).textContent`));
  }

  /* 5. 320 and large text */
  for (const [w, h, fs] of [[320, 700, ''], [390, 844, '32px'], [320, 700, '32px']]) {
    await chrome.setViewport(w, h);
    await js(`document.documentElement.style.fontSize = ${J(fs)}; 1`);
    await wait(700);
    const g = await geo();
    ok(w + (fs ? ' at 200% text' : '') + ': no sideways scroll, the map fits its card', g.sw <= g.vw + 1 && g.cardR <= g.vw + 1 && g.cardH > 0, g);
    if (w === 320 && !fs) await shot('now-320');
  }
  await js(`document.documentElement.style.fontSize = ''; 1`);
  await chrome.setViewport(390, 844);

  /* 4. SCHEDULE, with the page's clock on DAY */
  await js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
    HSFBusinessDate.today = function (at) { return at === undefined || at === null ? ${J(DAY)} : window.__realToday(at); };
    document.querySelector('.tab[data-screen="schedule"]').click(); return 1; })()`);
  ok('SCHEDULE draws the sent day as a route map', await waitFor(`!!document.querySelector('.sch-day[data-date=${J(DAY)}] .sch-map .rmap svg')`, 30000));
  await js(`(function(){ var b = document.querySelector('.sch-day[data-date=${J(DAY)}] [data-act="sch-toggle"]'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return 1; })()`);
  ok('  and the day opens to show it', await waitFor(`(function(){ var m = document.querySelector('.sch-day[data-date=${J(DAY)}] .sch-map'); return !!m && m.getBoundingClientRect().height > 0; })()`, 5000));
  const sm = await js(`(function(){ var m = document.querySelector('.sch-day[data-date=${J(DAY)}] .sch-map'); var svg = m.querySelector('svg');
    return { stops: svg.querySelectorAll('.rmap-stop').length, colours: [].map.call(svg.querySelectorAll('.rmap-stop circle'), function (c) { return c.getAttribute('fill'); }),
      legend: [].map.call(m.querySelectorAll('.rmap-key'), function (k) { return k.textContent; }), people: svg.querySelectorAll('.rmap-driver').length }; })()`);
  ok('  four numbered stops in each driver’s colour, grey once delivered, and a key by first name', sm.stops === 4 &&
    new Set(sm.colours).size >= 2 && sm.legend.some((t) => /Gunnar/.test(t)) && sm.legend.some((t) => /Owen/.test(t)), sm);
  ok('  a plan map, not a tracker: no driver positions on it', sm.people === 0, sm);
  await js(`(function(){ var s = document.querySelector('.sch-day[data-date=${J(DAY)}] .sch-map .rmap-stop'); s.dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1; })()`);
  ok('  a tapped stop says its name and its time', await waitFor(`/^\\d+\\. ZZ Stop.*(about \\d{1,2}:\\d\\d [AP]M|delivered)/.test((document.querySelector('.sch-day[data-date=${J(DAY)}] .rmap-cap')||{}).textContent||'')`, 3000),
    await js(`(document.querySelector('.sch-day[data-date=${J(DAY)}] .rmap-cap')||{}).textContent`));
  await js(`(function(){ var m = document.querySelector('.sch-day[data-date=${J(DAY)}] .sch-map'); m.scrollIntoView({ block: 'start' }); return 1; })()`);
  await shot('schedule-390');
  await js(`(function(){ HSFBusinessDate.today = window.__realToday; return 1; })()`);

} finally {
  chrome.close();
}

/* 2. the street map cannot load: a fresh browser with the Maps script blocked */
{
  const c2 = await Chrome.launch(SHOTS);
  if (c2) {
    const js2 = (e) => c2.eval(e);
    const wf2 = async (cond, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) {
      if (await js2(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(250); } return false; };
    try {
      await c2.send('Network.enable');
      await c2.send('Network.setBlockedURLs', { urls: ['*maps.googleapis.com/maps/api/js*'] });
      await c2.setViewport(390, 844);
      await c2.goto(API + '/operator/');
      await wait(1800);
      await js2(`(function(){var e=document.getElementById('enrollCard');
        if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
          document.getElementById('deviceLabel').value='Livemap2 '+Date.now();document.getElementById('newPin').value='3131';
          document.getElementById('secretInput').value=${J(ADMIN)};document.getElementById('enrollBtn').click();}
        return 1;})()`);
      await wf2(`!document.getElementById('tabs').hidden`, 40000);
      await js2(`(function(){ location.hash = '#now:' + ${J(DAY)}; return 1; })()`);
      ok('NOW opens with the street map blocked', await wf2(`document.querySelectorAll('#nowList .trk').length === 2`));
      const basemap = ((await api('/api/operator/where-trucks?date=' + DAY)).data || {}).basemap || {};
      if (basemap.mode === 'GOOGLE' && basemap.browser_key) {
        ok('the street map cannot load: one quiet line says so', await wf2(`/Street map unavailable/.test((document.getElementById('nowMapLine')||{}).textContent||'')`, 30000),
          await js2(`(document.getElementById('nowMapLine')||{}).textContent`));
      } else {
        console.log('   (this dev server has no street-map key: the plain drawing is the map; the blocked script changes nothing)');
      }
      ok('  and the plain drawing stands in its place: never a blank box', await wf2(`!!document.querySelector('#nowMap .rmap svg .rmap-stop')`, 15000));
      ok('  the rows are untouched', (await js2(`document.querySelectorAll('#nowList .trk').length`)) === 2);
      await c2.screenshot('operator-live-map-blocked-390');
  /* 3. drivers out, nothing to place: one quiet line, no box */
  sql(`UPDATE orders SET geocode_lat = NULL, geocode_lng = NULL WHERE id IN (${D.G.orders.concat(D.O.orders).map(lit).join(',')});`);
  /* (This suite's own fixture positions, on its own far-future day.) */
  sql(`DELETE FROM driver_locations WHERE driver_id = ${lit(D.G.id)} AND delivery_date = ${lit(DAY)};`);
  await js2(`(function(){ location.hash = '#today'; return 1; })()`); await wait(600);
  await js2(`(function(){ location.hash = '#now:' + ${J(DAY)}; return 1; })()`);
  ok('nothing to place: one quiet line instead of a map', await wf2(`document.body.getAttribute('data-hsf-livemap') === 'empty'`, 30000) &&
    await js2(`(function(){ var l = document.getElementById('nowMapLine'); var b = document.getElementById('nowMap');
      return !!l && !l.hidden && /No map yet/.test(l.textContent) && (!b || b.hidden || b.getBoundingClientRect().height === 0); })()`));
  ok('  and the rows are still there', (await js2(`document.querySelectorAll('#nowList .trk').length`)) === 2);
  await c2.screenshot('operator-live-map-no-location-390');
    } finally { c2.close(); }
  }
}

/* tidy: this suite's day is finished */
try {
  sql(`UPDATE drivers SET active = 0 WHERE id IN (${lit(D.G.id)}, ${lit(D.O.id)});`);
  sql(`UPDATE operator_obligations SET completed_at = datetime('now'), completed_by = 'TEST_CLEANUP' WHERE completed_at IS NULL
       AND (entity_id IN (${lit(D.G.id)}, ${lit(D.O.id)}) OR entity_id LIKE ${lit(D.G.id + ':%')} OR entity_id LIKE ${lit(D.O.id + ':%')} OR entity_id LIKE ${lit(DAY + '%')});`);
} catch (e) { console.log('   (cleanup: ' + String(e.message).slice(0, 120) + ')'); }
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
