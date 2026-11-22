/* I'M AT THE BARN, ON THE REAL APP (barn-checkin-1, Driver 4.46.0 / hsf-driver-v123, migration 0128; owner 2026-11-22).
 *
 * "These guys need to login when they get to the barn." The backend suite (barn-checkin.test) holds the rules; this walks
 * the Driver app at 390 x 844 on a real route sent for the business TODAY (the check-in is only ever this day's):
 *
 *   Home's main button on the route's morning is I'M AT THE BARN; Start asks "At the barn?" first. Tapped with the phone
 *   at the barn: a BARN_ARRIVAL row on the server (CHECKIN:TAP, ON_SITE, the fix kept), location sharing open for the
 *   route (BARN_CHECKIN), then the gear screen says "Checked in at the barn" and Home goes back to Start today.
 *   A LOAD STARTED tapped with the phone 5.5 km up the road: recorded (never refused), its row OFF_SITE with the fix the
 *   tap carried. The Operator's plan-actuals barn row: checked in, ON_SITE, LOAD_1_OFF_SITE.
 *
 * Screenshots: barn-checkin-* (tests/browser/artifacts). The barn's coordinates are put back and the route cancelled at the end.
 *
 *   node tests/browser/barn-checkin.browser.mjs */
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { businessToday, businessMinutes } from '../../functions/_lib/business-date.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0, notRun = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? J(opts.body) : undefined });
  const j = await res.json().catch(() => null);
  return { status: res.status, data: j && j.data !== undefined && j.ok !== undefined ? j.data : j };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
{
  const stale = [['app.js', 'deploy/app.js'], ['driver-shared.mjs', 'deploy/driver-shared.mjs'], ['driver-sync.mjs', 'deploy/driver-sync.mjs']]
    .filter(([a, b]) => { try { return readFileSync(a, 'utf8') !== readFileSync(b, 'utf8'); } catch { return true; } });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/ is behind the source for ' + stale.map((x) => x[0]).join(', ')); process.exit(1); }
}
const DB_FILE = (() => {
  try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
if (!DB_FILE) { console.log('\nNOT RUN — no local D1 file to read the rows from'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : "'" + String(v).replace(/'/g, "''") + "'");

/* The check-in belongs to the business TODAY, so this suite runs on it. Too close to midnight Eastern the taps would
   straddle two days: said, not failed. */
if (businessMinutes(Date.now()) < 30 || businessMinutes(Date.now()) > 23 * 60 + 15) {
  console.log('\nNOT RUN — within 45 minutes of midnight Eastern'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const D = businessToday();
const board = await api('/api/operator/assignment-board?date=' + D);
if (((board.data && (board.data.orders || board.data.cards)) || []).length) {
  console.log('\nNOT RUN — today already has orders on this database, so a plan for it would not be this suite’s alone');
  console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const BARN = { lat: 34.3101, lng: -84.1702 };
const ROAD = { lat: BARN.lat + 0.05, lng: BARN.lng };
const barnBefore = sql(`SELECT COALESCE(latitude, 'NULL') || '|' || COALESCE(longitude, 'NULL') FROM load_points WHERE id = 'barn';`);
sql(`UPDATE load_points SET latitude = ${BARN.lat}, longitude = ${BARN.lng} WHERE id = 'barn';`);
/* LATE IN THE DAY (driver-undo-1 qualification, 2026-11-22). This route is planned from NOW, and the barn's 7:00 PM return
   is a planning limit: at 4:55 PM the one stop came back BARN_RETURN ("fits if trucks may be back by 7:15 PM"), so the
   suite failed every evening run. For the suite's own life the barn return is the latest the setting allows (22:00), put
   back in finally. Later than that a route for today cannot be planned at all: said (NOT RUN), not failed, like midnight. */
const barnSettingBefore = sql(`SELECT value_json FROM operator_settings WHERE key = 'barn';`);
{
  let v = {}; try { v = barnSettingBefore ? JSON.parse(barnSettingBefore) : {}; } catch { v = {}; }
  sql(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES ('barn', ${lit(JSON.stringify({ ...v, latest_return: '22:00' }))},
    ${lit(new Date().toISOString())}, 'test:barn-checkin') ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json;`);
}

const stamp = Date.now();
const tail = String(stamp).slice(-4);
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const render = (hash) => js(`(function(){ ${hash ? `location.hash = ${J(hash)};` : ''} HSFApp.render(); return 1; })()`);
const syncNow = async () => { await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return 1; }, function(){ return 0; }); })()`); await wait(1500); };
/* The phone's position, as the page's geolocation will report it. watchPosition reports nothing, so every judgement
   below is from the fix a tap carried. */
const placePhone = (p) => js(`(function(){ var pos = { coords: { latitude: ${p.lat}, longitude: ${p.lng}, accuracy: 8 }, timestamp: Date.now() };
  navigator.geolocation.getCurrentPosition = function (ok) { pos.timestamp = Date.now(); setTimeout(function () { ok(pos); }, 50); };
  navigator.geolocation.watchPosition = function () { return 1; }; navigator.geolocation.clearWatch = function () {}; return 1; })()`);
async function until(fn, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await wait(300); }
  return null;
}
const LAYOUT = `(function(){ var vw = document.documentElement.clientWidth; return JSON.stringify({ sideways: document.documentElement.scrollWidth > vw + 1 }); })()`;
const screen = async () => JSON.parse(await js(`JSON.stringify((function(){
  var q = function (s) { return document.querySelector(s); };
  var main = q('.rd-main[data-act]') || q('[data-act].rd-main');
  return { h1: ((q('#main h1') || {}).textContent || '').trim(), main: main ? main.getAttribute('data-act') : null,
    mainText: main ? main.textContent.trim() : null, ask: !!q('[data-checkin-ask]'),
    checked: q('[data-checked-in]') ? [q('[data-checked-in]').getAttribute('data-checked-in'), q('[data-checked-in]').textContent.trim()] : null };
})())`));

let ROUTE = null;
try {
  await chrome.setViewport(390, 844);
  console.log('\n== a route sent for today ==');
  const drv = (await api('/api/operator/drivers', { body: { display_name: 'Caleb Hart ' + tail, phone: '(555) 041-' + tail,
    training_status: 'READY', driver_tier: 1, issue_device: true } })).data;
  await api('/api/operator/trucks', { body: { driver_id: drv.driver_id, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'Barn check-in fixture. Not a real measurement.', name: 'Truck',
    year: '2018', make: 'Ford', model: 'F-150' } });
  await api('/api/operator/availability', { body: { date: D, driver_id: drv.driver_id, response: 'YES' } });
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'barnci-' + stamp,
    customer_name: 'Nora Whitfield ' + tail, phone: '(555) 042-' + tail, address: '41 Invented Barnlot Rd, Cumming, GA 30040',
    service: 'STACKED', requested_date: D, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await api('/api/operator/assign', { body: { order_id: o.data && o.data.order_id, driver_id: drv.driver_id, date: D } });
  /* A same-day plan starts from now (PLAN FROM NOW, crew-intent starts_from NOW), or it is refused for times already past. */
  await api('/api/operator/crew-intent', { body: { date: D, mode: 'DEFAULT', starts_from: 'NOW' } });
  const offered = await api('/api/operator/plan?date=' + D + '&replan=1');
  const unplacedWhy = (((offered.data && offered.data.plan && offered.data.plan.unassigned) || [])[0] || {}).why_not_placed || {};
  if (offered.status === 200 && !((offered.data.plan.assignments || []).length) && unplacedWhy.code === 'BARN_RETURN') {
    throw { notRun: 'too late in the day to plan a route for today (' + (unplacedWhy.says || 'BARN_RETURN') + ')' };
  }
  const sent = await api('/api/operator/plan', { body: { date: D, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'barnci-' + stamp, assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })),
    objective: offered.data.plan.objective, engine: offered.data.plan.engine } });
  ok('today is sent', sent.status === 200, { status: sent.status, data: sent.data, offered: offered.status, why: offered.data && (offered.data.reason || offered.data.error) });
  ROUTE = sql(`SELECT id FROM routes WHERE driver_id = ${lit(drv.driver_id)} AND route_date = ${lit(D)} AND status = 'APPROVED';`);
  ok('  his route is approved', !!ROUTE, ROUTE);

  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(drv.device_token)});
    localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ id: ${J(drv.driver_id)}, name: ${J('Caleb Hart ' + tail)} })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2500);
  await syncNow();
  eq('the phone holds today’s route', await js(`HSFApp.getShift().sharedRoute && HSFApp.getShift().sharedRoute.routeDate`), D);

  console.log('\n== the morning: I’m at the barn comes first ==');
  await render('#/home'); await wait(700);
  let s = await screen();
  eq('Home’s main button is I’m at the barn', [s.main, s.mainText], ['barn-checkin', 'I’m at the barn']);
  eq('  nothing scrolls sideways', JSON.parse(await js(LAYOUT)).sideways, false);
  await chrome.screenshot('barn-checkin-1-home');
  await render('#/start'); await wait(700);
  s = await screen();
  eq('Start asks "At the barn?" before the gear', [s.h1, s.ask, s.main], ['At the barn?', true, 'barn-checkin']);
  await chrome.screenshot('barn-checkin-2-start-ask');

  console.log('\n== tapped at the barn ==');
  await placePhone(BARN);
  eq('I’m at the barn', await click('[data-act="barn-checkin"]'), 'OK');
  const row = await until(() => {
    const r = sql(`SELECT evidence || '|' || source || '|' || location_verdict || '|' || COALESCE(fix_source, '') || '|' || COALESCE(barn_distance_m, '')
      FROM shift_events WHERE route_id = ${lit(ROUTE)} AND evidence = 'CHECKIN:TAP';`);
    return r || null;
  });
  eq('a BARN_ARRIVAL from the phone, ON_SITE, with the fix it carried', row, 'CHECKIN:TAP|PHONE|ON_SITE|TAP|0');
  const sess = await until(() => sql(`SELECT started_by FROM driver_tracking_sessions WHERE route_id = ${lit(ROUTE)} AND ended_at IS NULL;`) || null);
  eq('  location sharing is on for the route, opened by the check-in', sess, 'BARN_CHECKIN');
  await wait(500); await render('#/start'); await wait(700);
  s = await screen();
  eq('the gear comes next, saying he checked in', [s.h1, s.checked && s.checked[0]], ['In your truck right now?', 'ON_SITE']);
  ok('  "Checked in at the barn h:mm"', /^Checked in at the barn \d{1,2}:\d{2} [AP]M\.$/.test((s.checked || [])[1] || ''), s.checked);
  eq('  nothing scrolls sideways', JSON.parse(await js(LAYOUT)).sideways, false);
  await chrome.screenshot('barn-checkin-3-checked-in');
  await render('#/home'); await wait(700);
  s = await screen();
  eq('Home goes back to Start today', s.main, 'goto-start');

  console.log('\n== a load tapped on the road ==');
  await placePhone(ROAD);
  await js(`(function(){ HSF.shared.recordLoad({ routeId: ${J(ROUTE)}, loadIndex: 1, event: 'LOAD_STARTED', note: '' }); return 1; })()`);
  const lrow = await until(() => sql(`SELECT location_verdict || '|' || COALESCE(honesty_flags, '') || '|' || COALESCE(fix_source, '')
    FROM route_load_events WHERE route_id = ${lit(ROUTE)} AND event = 'LOAD_STARTED';`) || null);
  eq('LOAD STARTED is recorded, OFF_SITE, flagged, judged by the fix the tap carried', lrow, 'OFF_SITE|OFF_SITE|TAP');

  console.log('\n== what the office sees ==');
  const pa = await api('/api/operator/plan-actuals?date=' + D);
  const b = ((pa.data && pa.data.barn) || []).find((x) => x.driver_id === drv.driver_id) || {};
  eq('plan-actuals: checked in ON_SITE, arrival = the check-in, load 1 flagged', [!!b.checked_in_at, b.checkin_verdict, b.arrival_basis, b.flags],
    [true, 'ON_SITE', 'CHECKIN:TAP', ['LOAD_1_OFF_SITE']]);
} catch (err) {
  if (err && err.notRun) { notRun++; console.log('\nNOT RUN — ' + err.notRun); }
  else { failures++; console.log('FAIL the run threw  ' + String((err && err.stack) || err)); }
} finally {
  try {
    const [lat, lng] = barnBefore.split('|');
    sql(`UPDATE load_points SET latitude = ${lat === 'NULL' || lat === '' ? 'NULL' : Number(lat)}, longitude = ${lng === 'NULL' || lng === '' ? 'NULL' : Number(lng)} WHERE id = 'barn';`);
    sql(barnSettingBefore ? `UPDATE operator_settings SET value_json = ${lit(barnSettingBefore)} WHERE key = 'barn';`
      : `DELETE FROM operator_settings WHERE key = 'barn';`);
    if (ROUTE) sql(`UPDATE driver_tracking_sessions SET ended_at = ${lit(new Date().toISOString())}, ended_by = 'DRIVER_STOPPED' WHERE route_id = ${lit(ROUTE)} AND ended_at IS NULL;
      UPDATE routes SET status = 'CANCELED' WHERE id = ${lit(ROUTE)};
      UPDATE route_stops SET status = 'CANCELED' WHERE route_id = ${lit(ROUTE)};`);
  } catch (e) { console.log('   (cleanup: ' + String(e.message || e).slice(0, 200) + ')'); }
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + (notRun ? '   NOT RUN ' + notRun : ''));
process.exit(failures ? 1 : 0);
