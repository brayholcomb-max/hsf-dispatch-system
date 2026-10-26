/* GO LEADS TO THE CUSTOMER, NOT TO A FORM (hotfix-stop-card-1, Driver 4.26.7 / hsf-driver-v95).
 *
 * Production, Sun 2026-10-25: Warrick F. loaded MEXICAN wood for two DUMPED Juniors, tapped LOAD READY and GO, and could
 * not get past his first customer's "card". HSF sends Expected home as UNKNOWN for nearly every order (61 of 63 October
 * stops); the phone reads that as blank, and v4.6's card gate sent GO (and "Go to <name>") to the raw Edit form with
 * a disabled "Choose: Expected home" button and the dropdown below the fold. No ETA_SENT, no STARTED_DRIVING.
 *
 * The real app on a real synced two-load route (DUMPED Juniors, no expected_home on the orders), at 390 px:
 *   load 1 -> MEXICAN WOOD -> LOAD READY -> GO lands on the first customer's arrival-time page (not #/stopedit);
 *   map time -> Text -> "I sent it. Start driving" -> HSF has ETA_SENT and STARTED_DRIVING for that stop;
 *   "I'm parked" opens the door page; "Go to <name>" from the stop list opens the stop too; and a stop typed on the
 *   phone with no Expected home still opens its card first (v4.6 unchanged for hand-typed stops).
 * Also once with STACKED + NORMAL (Rhett's shape that worked), so both woods and both services are covered.
 *
 *   node tests/browser/stop-card-unknown-home.browser.mjs
 *
 * Synthetic ZZ customers, 555-01xx numbers, invented streets only. */
import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try { return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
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
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server on ' + API + ' or no local database'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const stamp = Date.now();
const tail = String(stamp).slice(-4);

/* A driver, a truck of 2 Juniors, 3 Junior customers (two loads) with no expected_home, approved and sent. */
async function day(label, date, service) {
  const dv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Cardhome ' + label + ' ' + tail,
    phone: '(555) 01' + (30 + label.charCodeAt(0) % 50) + '-' + tail, training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 2, evidence_note: 'hotfix-stop-card-1 fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });
  for (let i = 0; i < 3; i++) {
    const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'cardhome-' + label + stamp + i,
      customer_name: 'ZZ Cardhome Cust ' + label + i + ' ' + tail, phone: '(555) 01' + (70 + i) + '-' + tail,
      address: (30 + i) + ' Invented Cardhome Rd ' + label + tail + ', Cumming', service, requested_date: date,
      source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: driverId, date } });
  }
  const offered = await api('/api/operator/plan?date=' + date);
  const sent = offered.data && offered.data.plan ? await api('/api/operator/plan', { method: 'POST', body: { date, action: 'APPROVE_ALL',
    plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
    plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'cardhome-' + label + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } }) : { status: 0, data: offered.data };
  const cur = await api('/api/driver/route/current?date=' + date, { token: dv.data.device_token });
  return { date, token: dv.data.device_token, sent: sent.status === 200, sentData: sent.data,
    routeId: cur.data && cur.data.route && cur.data.route.route_id, loads: cur.data && cur.data.route && cur.data.route.load_count };
}

const chrome = await Chrome.launch('tests/browser/artifacts');
const tap = (sel) => chrome.eval(`(function(){ var b=document.querySelector(${J(sel)}); if(!b) return 'MISSING'; if(b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const hash = async () => String(await chrome.eval('location.hash'));
const text = async () => String(await chrome.eval(`((document.getElementById('main') || document.body).innerText || '').replace(/\\s+/g, ' ')`));
const renderError = async () => String(await chrome.eval(`window.__lastRenderError ? window.__lastRenderError.screen + ': ' + window.__lastRenderError.message : ''`));
async function home() { await chrome.eval(`(function(){ location.hash = '#/home'; HSFApp.render(); return 1; })()`); await wait(400); }
async function phone(d, name) {
  await chrome.goto(API + '/');
  await chrome.eval(`(async function(){ try { localStorage.clear(); } catch(e){}
    try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/'); await wait(1500);
  await chrome.eval(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(d.token)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, deliveryDate: ${J(d.date)}, driverName: ${J(name)},
      truck: { year: '2015', make: 'Invented', model: 'Hauler' } })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2200);
  await chrome.eval(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); })()`);
  await wait(2500);
}
async function startDay(wood) {
  await chrome.eval(`(function(){ location.hash = '#/readiness'; HSFApp.render(); return 1; })()`); await wait(1500);
  for (let i = 0; i < 40; i++) { if ((await tap('[data-act="rdy-confirm"]')) !== 'OK') { await wait(600); if ((await tap('[data-act="rdy-confirm"]')) !== 'OK') break; } await wait(450); }
  await home(); await tap('[data-act="goto-start"]'); await wait(1500);
  for (let i = 0; i < 40; i++) {
    const sel = '[data-act="toggle-start"][aria-pressed="false"]:not([disabled]), [data-act="rdy-toggle"][aria-pressed="false"]';
    if ((await tap(sel)) !== 'OK') { await wait(600); if ((await tap(sel)) !== 'OK') break; }
    await wait(350);
    if (await chrome.eval(`!!document.querySelector('[data-act="load-wood"]')`)) { await tap('[data-act="load-wood"][data-v="' + wood + '"]'); await wait(700); }
  }
  await wait(1200);
  await tap('[data-act="start-route-now"]'); await wait(900);
  for (let i = 0; i < 3 && (await hash()).indexOf('#/load/1') !== 0; i++) { await home(); await tap('[data-act="goto-load"][data-id="1"]'); await wait(700); }
}
const events = (stopId) => sql(`SELECT group_concat(event_type, ',') FROM (SELECT event_type FROM completion_events WHERE route_stop_id = ${lit(stopId)} ORDER BY server_received_at, rowid)`);

async function run(label, service, wood, seed) {
  console.log('\n== ' + service + ' Juniors, ' + wood + ' wood at the barn ==');
  const [DATE] = await emptyDays(async (p) => (await api(p)).data, { seed, count: 1 });
  const D = await day(label, DATE, service);
  ok('a two-load day of ' + service + ' Juniors is sent', D.sent && D.routeId && Number(D.loads) === 2, { sent: D.sent, loads: D.loads, d: D.sentData && J(D.sentData).slice(0, 200) });
  eq('  HSF sends Expected home as UNKNOWN on every stop', sql(`SELECT group_concat(DISTINCT json_extract(operational_snapshot_json, '$.expected_home')) FROM route_stops WHERE route_id = ${lit(D.routeId)}`), 'UNKNOWN');
  await phone(D, 'ZZ Cardhome ' + label);
  await startDay(wood);
  eq('the day leads to load 1', (await hash()).indexOf('#/load/1'), 0);
  if (await chrome.eval(`!!document.querySelector('[data-act="load-wood"]')`)) { await tap('[data-act="load-wood"][data-v="' + wood + '"]'); await wait(700); }
  ok('  ' + wood + ' wood is on the truck', /* pay-wood-1: the screen never says "Mexican"; the second wood is "Secondary wood". */
    new RegExp((wood === 'MEXICAN' ? 'Secondary' : 'Normal') + ' wood on the truck').test(await text()), (await text()).slice(0, 200));
  eq('LOAD READY', await tap('[data-act="load-confirm"]'), 'OK'); await wait(900);
  eq('GO', await tap('[data-act="load-left-barn"]'), 'OK'); await wait(3500);
  const h = await hash();
  ok('GO opens the first customer\'s stop, not the Edit form', /^#\/stop\//.test(h), h);
  const first = await chrome.eval(`(function(){ var id = location.hash.split('/')[2]; var s = HSFApp.getShift().stops.find(function (x) { return x.id === id; });
    return JSON.stringify(s ? { id: s.id, shared: s.sharedStopId, name: s.name, eh: s.expectedHome } : null); })()`);
  const S = JSON.parse(String(first || 'null')) || {};
  eq('  its Expected home is still unknown on the phone', S.eh, '');
  let page = await text();
  ok('  on its arrival-time page: "Text <name> your arrival time"', /your arrival time/.test(page) && !/Choose: Expected home/.test(page), page.slice(0, 300));
  eq('  no screen error', await renderError(), '');
  await chrome.screenshot('stopcard-' + label + '-first-stop-390');
  eq('he types the time his map shows', await chrome.eval(`(function(){ var i = document.querySelector('input[type="time"]'); if (!i) return 'MISSING';
    i.value = '10:30'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return 'OK'; })()`), 'OK');
  await wait(700);
  eq('Text <name>', await tap('[data-act="rd-eta-text"]'), 'OK'); await wait(900);
  eq('I sent it. Start driving', await tap('[data-act="start-driving"]'), 'OK'); await wait(900);
  ok('  the Drive there page with I\'m parked', !!(await chrome.eval(`!!document.querySelector('[data-act="rd-parked"]')`)), (await text()).slice(0, 300));
  let got = '';
  for (let t = 0; t < 15; t++) {
    await chrome.eval(`(function(){ try { return Promise.resolve(HSF.shared.flush ? HSF.shared.flush() : HSF.shared.sync({ manual: false })).then(function(){ return 1; }); } catch (e) { return 1; } })()`);
    await wait(1000);
    got = events(S.shared);
    if (/ETA_SENT/.test(got) && /STARTED_DRIVING/.test(got)) break;
  }
  ok('HSF has ETA_SENT and STARTED_DRIVING for that stop', /ETA_SENT/.test(got) && /STARTED_DRIVING/.test(got), got);
  eq('I\'m parked', await tap('[data-act="rd-parked"]'), 'OK'); await wait(900);
  page = await text();
  ok('  the door page', /^#\/stop\//.test(await hash()) && !!(await chrome.eval(`!!document.querySelector('[data-act="flow-present"], [data-act="rd-present"], [data-act="door-here"], .rd-h1')`)), page.slice(0, 300));
  eq('  no screen error', await renderError(), '');
  return { D, S };
}

try {
  await chrome.setViewport(390, 844);
  await run('A', 'DUMPED', 'MEXICAN', 9811);

  console.log('\n== "Go to <name>" from the list, and a hand-typed stop ==');
  const nextId = await chrome.eval(`(function(){ var s = HSFApp.getShift().stops.filter(function (x) { return x.status === 'PENDING' && x.sharedOrderId && !x.flow.parked; })[0]; return s ? s.id : ''; })()`);
  await chrome.eval(`(function(){ var s = HSFApp.getShift().stops.find(function (x) { return x.flow.parked; }); if (s) { s.status = 'COMPLETE'; s.result = s.result || {}; } HSFApp.saveShift(); return 1; })()`);
  await home();
  const goNext = await chrome.eval(`(function(id){ var b = document.createElement('button'); b.type = 'button'; b.setAttribute('data-act', 'goto-stop');
    b.setAttribute('data-id', id); document.getElementById('main').appendChild(b); b.click(); return location.hash; })(${J(String(nextId))})`);
  await wait(600);
  ok('  opens the stop, not its Edit form', String(await hash()).indexOf('#/stop/' + nextId) === 0, { goNext, hash: await hash() });
  eq('Add a stop (typed on the phone)', await chrome.eval(`(function(){ var b = document.createElement('button'); b.type = 'button'; b.setAttribute('data-act', 'add-stop');
    document.getElementById('main').appendChild(b); b.click(); return location.hash.indexOf('#/stopedit/'); })()`), 0);
  const typed = String(await chrome.eval(`location.hash.split('/')[2]`));
  await chrome.eval(`(function(id){ var s = HSFApp.getShift().stops.find(function (x) { return x.id === id; }); s.name = 'ZZ Typed Stop'; s.address = '1 Invented Typed Ln, Cumming';
    s.pkg = 'JUNIOR'; s.service = 'STACKED'; s.reviewStatus = 'ASK'; s.expectedHome = ''; HSFApp.saveShift(); return 1; })(${J(typed)})`);
  await home();
  await chrome.eval(`(function(id){ var b = document.createElement('button'); b.type = 'button'; b.setAttribute('data-act', 'goto-stop'); b.setAttribute('data-id', id);
    document.getElementById('main').appendChild(b); b.click(); return 1; })(${J(typed)})`);
  await wait(600);
  eq('  a hand-typed stop with no Expected home still opens its card first', (await hash()).indexOf('#/stopedit/' + typed), 0);
  ok('  and its button names what is missing', /Choose: Expected home/.test(await text()), (await text()).slice(-300));

  await run('B', 'STACKED', 'NORMAL', 9823);
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.message || e)));
} finally {
  try { await chrome.close(); } catch {}
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
