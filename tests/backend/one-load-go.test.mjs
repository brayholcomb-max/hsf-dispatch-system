/* PL-2 (dp1-preflight-fixes) — ON A ONE-LOAD DAY, GO IS THE LOAD LEAVING THE BARN.
 *
 * THE DEFECT. On a day with a reload the truck is loaded on the load screen, which posts
 * LOAD_STARTED and LEFT_BARN to /api/driver/load. On a one-load day GO (START THE ROUTE) goes
 * straight to the departure (/api/driver/readiness, action DEPART) and nothing else, so the day
 * had a departure and no load at all. Everything that reads LEFT_BARN (the Operator map's anchor,
 * the mid-day repair, what is aboard the truck) went on saying "Still at the barn".
 *
 * THE FIX, held here. The server infers load 1's LOAD_STARTED and LEFT_BARN from the same GO, in
 * the same atomic write as the departure, with no new tap and no migration. This runs the REAL
 * phone module (driver-shared.mjs + driver-sync.mjs) in node against the dev server, with a
 * switchable network, and holds:
 *
 *   1  a one-load day's GO records the departure
 *   2  a load event (LOAD_STARTED) exists for load 1
 *   3  a left-barn event (LEFT_BARN) exists for load 1, with what was aboard
 *   4  a GO tapped with no signal keeps the phone's time of the tap, not the time it synced; and
 *      a LOAD_STARTED the phone still holds keeps ITS time
 *   5  reconnects, replays, a second tap and the phone's own load events add nothing
 *   6  a two-load day is unchanged: GO there infers nothing, the load flow records the loads
 *   7  the Operator sees the truck on the road (route map anchor and status)
 *   8  the Driver app is untouched by this fix (no new tap): checked by source, below
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/one-load-go.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from './_approve-helper.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

console.log('\n== 8: no new tap. GO on a one-load day is still the one departure call ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const start = (app.match(/'start-route-now': function[\s\S]*?\n    \},/) || [''])[0];
  ok('START THE ROUTE on a one-load day still only calls departNow (the server does the rest)',
     /departNow\(function \(\) \{ go\('stops'\); \}\);/.test(start) && !/sharedLoadEvent/.test(start), start.slice(0, 400));
  const dep = (app.match(/function departNow\(after\)[\s\S]*?\n  \}\n/) || [''])[0];
  ok('  and departNow posts no load event of its own', !/sharedLoadEvent|recordLoad/.test(dep));
}

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const realFetch = globalThis.fetch.bind(globalThis);
const call = async (path, { method, body, token } = {}) => {
  const res = await realFetch(API + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (token || ADMIN), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\n   (no dev server — the API half of this suite needs one)');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 7212, count: 1 });
const stamp = String(Date.now()).slice(-6);
const phoneNo = (pre) => '(555) ' + pre + '-' + String(Math.floor(Math.random() * 9000) + 1000);
const mkDriver = async (label, capacity) => {
  const d = await call('/api/operator/drivers', { body: { display_name: 'ZZ Oneload ' + label + ' ' + stamp,
    phone: phoneNo('017'), training_status: 'READY', driver_tier: 1, issue_device: true } });
  await giveTruck(call, d.data.driver_id, { capacity_juniors: capacity });
  await call('/api/operator/availability', { body: { date: DAY, driver_id: d.data.driver_id,
    response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
  return { driverId: d.data.driver_id, token: d.data.device_token, label };
};
const mkOrder = async (drv, n, pkg) => {
  const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL',
    submission_id: 'oneload-' + stamp + drv.label + n, customer_name: 'ZZ Oneload Cust ' + drv.label + n + ' ' + stamp,
    phone: phoneNo('018'),
    address: (40 + n) + drv.label.charCodeAt(0) + ' Loadbarn Rd ' + stamp + ', Cumming', service: 'STACKED',
    requested_date: DAY, time_window: '8:00am-6:00pm', items: [{ package: pkg, quantity: 1 }] } });
  await call('/api/operator/route-pins', { body: { date: DAY, order_id: o.data.order_id, action: 'ASSIGN',
    driver_id: drv.driverId } });
  return o.data.order_id;
};

/* A, B, C, E, F: one order each, a big truck: one load. M: four Juniors on a 2.2 truck: two loads. */
const A = await mkDriver('A', 8), B = await mkDriver('B', 8), C = await mkDriver('C', 8);
const E = await mkDriver('E', 8), F = await mkDriver('F', 8), M = await mkDriver('M', 2.2);
for (const d of [A, B, C, E, F]) await mkOrder(d, 1, 'SOPHOMORE');
for (let i = 1; i <= 4; i++) await mkOrder(M, i, 'JUNIOR');
const approved = await approveDay(call, DAY);
ok('the fixture day is approved and sent', approved.ok, approved.data);

const routeOf = async (drv) => ((await call('/api/driver/route/current?date=' + DAY, { token: drv.token })).data || {}).route || {};
for (const d of [A, B, C, E, F, M]) { const r = await routeOf(d); d.route = r.route_id || null; d.loadCount = r.load_count; }
ok('every driver has a route', [A, B, C, E, F, M].every((d) => !!d.route), [A, B, C, E, F, M].map((d) => d.route));
eq('the one-load drivers have one load', [A, B, C, E, F].map((d) => d.loadCount), [1, 1, 1, 1, 1]);
eq('the reload driver has two', M.loadCount, 2);

/* ---- what the server holds ---- */
const loadRows = async (route) => (((await call('/api/operator/export?entity=route_load_events&format=json')).data || {}).rows || [])
  .filter((r) => r.route_id === route);
const kinds = (rows) => rows.map((r) => r.event + ':' + r.load_index).sort();
const at = (row) => row ? (row.client_created_at || row.created_at) : null;
const departure = async (drv) => (await call('/api/driver/readiness?date=' + DAY, { token: drv.token })).data || {};
const loadRead = async (drv) => (((await call('/api/driver/load?date=' + DAY, { token: drv.token })).data || {}).loads || [])[0] || {};
const auditsFor = async (route) => ((await call('/api/operator/export?entity=audit_log')).data.rows || [])
  .filter((r) => r.entity_id === route).map((r) => r.action);
const requiredItems = async (drv) => ((await call('/api/driver/readiness?date=' + DAY, { token: drv.token })).data.items || [])
  .filter((i) => !i.optional).map((i) => i.key);

/* ---- the phone: localStorage, and a network that can be switched off ---- */
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => store.clear(),
  key: (i) => [...store.keys()][i] ?? null,
  get length() { return store.size; }
};
let offline = false;
globalThis.fetch = async (url, opts) => {
  if (offline) throw new TypeError('fetch failed');
  const u = String(url);
  return realFetch(/^https?:/.test(u) ? u : API + u, opts);
};
const TOKEN_KEY = 'hsfDriverDeviceToken_v1';
const DEPQ_KEY = 'hsfDepartureQueue_v1';
let generation = 0;
const phoneFor = async (drv) => {
  store.clear();
  store.set(TOKEN_KEY, drv.token);
  const url = pathToFileURL(join(ROOT, 'driver-shared.mjs')).href + '?phone=' + (++generation);
  return (await import(url)).default;
};
const tapTime = () => { try { return (JSON.parse(store.get(DEPQ_KEY) || '[]')[0] || {}).clientDepartedAt || null; } catch { return null; } };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('\n== A: one-load day, GO with signal ==');
{
  const phone = await phoneFor(A);
  for (const k of await requiredItems(A)) await phone.confirmReadiness(k, { date: DAY, routeId: A.route });
  const res = await phone.leaveBarn({ routeId: A.route, date: DAY });
  ok('GO is accepted', res.ok === true, res);
  const dep = await departure(A);
  ok('1  the departure is recorded', dep.departed === true && !!dep.departed_at, dep);
  const rows = await loadRows(A.route);
  const started = rows.find((r) => r.event === 'LOAD_STARTED'), left = rows.find((r) => r.event === 'LEFT_BARN');
  ok('2  a LOAD_STARTED exists for load 1', !!started && Number(started.load_index) === 1, rows);
  ok('3  a LEFT_BARN exists for load 1', !!left && Number(left.load_index) === 1, rows);
  ok('  the inferred LOAD_STARTED is marked as GO\'s, so shift learning does not read GO as the start of loading',
     started && started.note === 'Recorded from GO: a one-load day has no separate load step', started);
  {
    const learning = readFileSync(join(ROOT, 'functions/api/operator/learning.js'), 'utf8');
    ok('  and learning.js skips that mark when it finds the first LOAD_STARTED of a shift',
       /e\.event === 'LOAD_STARTED'\s*&& e\.note !== GO_INFERRED_LOAD_NOTE/.test(learning));
  }
  eq('  at the departure time, both', [at(started), at(left)], [dep.departed_at, dep.departed_at]);
  ok('  under the phone\'s own load-event keys', started && started.write_key === 'rle_' + A.route + '_1_LOAD_STARTED' &&
     left && left.write_key === 'rle_' + A.route + '_1_LEFT_BARN', rows.map((r) => r.write_key));
  let comp = null; try { comp = JSON.parse(left && left.composition_json); } catch { comp = null; }
  ok('  and the LEFT_BARN carries what was aboard (one customer\'s wood)', comp && Array.isArray(comp.lines) && comp.lines.length === 1, left);
  const lr = await loadRead(A);
  eq('the Driver\'s load read shows load 1 started and gone', [lr.started_at, lr.left_barn_at], [dep.departed_at, dep.departed_at]);
}

console.log('\n== B: one-load day, GO with no signal, then a bar, then every kind of replay ==');
let bTapped = null;
{
  const phone = await phoneFor(B);
  const items = await requiredItems(B);
  offline = true;
  for (const k of items) await phone.confirmReadiness(k, { date: DAY, routeId: B.route });
  const left = await phone.leaveBarn({ routeId: B.route, date: DAY });
  ok('the tap with no signal is queued', left.offline === true, left);
  bTapped = tapTime();
  await pause(2500);
  offline = false;
  await phone.flushBarnOutboxes();
  const dep = await departure(B);
  eq('1  the departure is recorded at the tap', dep.departed_at, bTapped);
  const rows = await loadRows(B.route);
  const started = rows.find((r) => r.event === 'LOAD_STARTED'), lb = rows.find((r) => r.event === 'LEFT_BARN');
  eq('4  LEFT_BARN is the phone\'s time of the tap, not the sync', at(lb), bTapped);
  eq('4  LOAD_STARTED too', at(started), bTapped);
  ok('  and the sync really was later (the receipt is kept apart)', lb && Date.parse(lb.created_at) - Date.parse(bTapped) >= 2000, lb);

  /* every replay there is */
  await phone.flushBarnOutboxes();
  await Promise.all([phone.flushDepartures(), phone.flushBarnOutboxes()]);
  await phone.leaveBarn({ routeId: B.route, date: DAY });
  const raw = await call('/api/driver/readiness', { token: B.token, body: { action: 'DEPART', route_id: B.route,
    date: DAY, write_key: 'dep_' + B.route + '_' + DAY, client_departed_at: bTapped } });
  ok('a raw replay of the same queued GO is answered as already done', raw.status === 200 && raw.data && raw.data.already === true, raw.data);
  const twice = await Promise.all([1, 2].map(() => call('/api/driver/readiness', { token: B.token, body: {
    action: 'DEPART', route_id: B.route, date: DAY, client_departed_at: bTapped } })));
  ok('  two at once too', twice.every((r) => r.status === 200), twice.map((r) => r.status));
  /* the phone's own load flow, had the driver opened it: same keys, so the same facts */
  const own = await Promise.all(['LOAD_STARTED', 'LEFT_BARN'].map((ev) => call('/api/driver/load', { token: B.token,
    body: { route_id: B.route, load_index: 1, event: ev, write_key: 'rle_' + B.route + '_1_' + ev } })));
  ok('  the phone\'s own LOAD_STARTED / LEFT_BARN for load 1 are "already recorded"',
     own.every((r) => r.status === 200 && r.data && r.data.already_recorded === true), own.map((r) => r.data));
  const after = await loadRows(B.route);
  eq('5  still exactly one LOAD_STARTED and one LEFT_BARN', kinds(after), ['LEFT_BARN:1', 'LOAD_STARTED:1']);
  eq('5  and one departure in the record', (await auditsFor(B.route)).filter((a) => a === 'ROUTE_DEPARTED').length, 1);
  eq('  at the original tap', (await departure(B)).departed_at, bTapped);
}

console.log('\n== C: a load opened at the barn with no signal, then GO: the load keeps its own time ==');
{
  const phone = await phoneFor(C);
  const items = await requiredItems(C);
  offline = true;
  await phone.recordLoad({ routeId: C.route, loadIndex: 1, event: 'LOAD_STARTED', note: '' });
  const held = (JSON.parse(store.get('hsfLoadEventQueue_v1') || '[]').find((q) => q.event === 'LOAD_STARTED') || {}).clientAt || null;
  ok('the phone holds its LOAD_STARTED with the time of the tap', !!held, [...store.keys()]);
  await pause(1500);
  for (const k of items) await phone.confirmReadiness(k, { date: DAY, routeId: C.route });
  await phone.leaveBarn({ routeId: C.route, date: DAY });
  const tapped = tapTime();
  await pause(1500);
  offline = false;
  await phone.flushBarnOutboxes();
  const rows = await loadRows(C.route);
  eq('4  LOAD_STARTED keeps the load tap, earlier than GO', at(rows.find((r) => r.event === 'LOAD_STARTED')), held);
  ok('  and is marked as the phone\'s load start, so shift learning keeps it',
     (rows.find((r) => r.event === 'LOAD_STARTED') || {}).note === 'Load start from the phone, sent with GO', rows);
  eq('4  LEFT_BARN is GO', at(rows.find((r) => r.event === 'LEFT_BARN')), tapped);
  ok('  and the load tap really was before GO', held && tapped && Date.parse(held) < Date.parse(tapped), [held, tapped]);
  eq('5  one of each, though the departure synced before the held load event', kinds(rows), ['LEFT_BARN:1', 'LOAD_STARTED:1']);
  eq('  and the phone\'s queue drained', JSON.parse(store.get('hsfLoadEventQueue_v1') || '[]').length, 0);
}

console.log('\n== E: LEAVE ANYWAY on a one-load day is a departure too ==');
{
  const res = await call('/api/driver/readiness', { token: E.token, body: { action: 'DEPART', route_id: E.route,
    date: DAY, leaving_anyway: true } });
  ok('the driver leaves with the checklist outstanding', res.status === 200 && res.data.left_with_outstanding === true, res.data);
  eq('2,3  the load is recorded as started and gone', kinds(await loadRows(E.route)), ['LEFT_BARN:1', 'LOAD_STARTED:1']);
}

console.log('\n== F: a refused GO (nothing ticked, no override) records nothing ==');
{
  const res = await call('/api/driver/readiness', { token: F.token, body: { action: 'DEPART', route_id: F.route, date: DAY } });
  eq('the refusal stands', res.status, 400);
  eq('  and no load event is invented for a truck that did not leave', kinds(await loadRows(F.route)), []);
}

console.log('\n== 6: a two-load day is unchanged ==');
{
  for (const k of await requiredItems(M)) {
    await call('/api/driver/readiness', { token: M.token, body: { item_key: k, state: 'CONFIRMED', date: DAY, route_id: M.route } });
  }
  const ls = await call('/api/driver/load', { token: M.token, body: { route_id: M.route, load_index: 1,
    event: 'LOAD_STARTED', write_key: 'rle_' + M.route + '_1_LOAD_STARTED' } });
  ok('the load flow starts load 1', ls.status === 200 && ls.data.recorded === true, ls.data);
  const lsAt = at((await loadRows(M.route)).find((r) => r.event === 'LOAD_STARTED'));
  await pause(1200);
  const go = await call('/api/driver/readiness', { token: M.token, body: { action: 'DEPART', route_id: M.route, date: DAY } });
  ok('GO records the departure', go.status === 200 && go.data.departed === true, go.data);
  eq('  and infers nothing: the only load event is the one the load flow wrote', kinds(await loadRows(M.route)), ['LOAD_STARTED:1']);
  eq('  with its own time', at((await loadRows(M.route)).find((r) => r.event === 'LOAD_STARTED')), lsAt);
  const lb = await call('/api/driver/load', { token: M.token, body: { route_id: M.route, load_index: 1,
    event: 'LEFT_BARN', write_key: 'rle_' + M.route + '_1_LEFT_BARN' } });
  ok('the load flow records load 1 leaving', lb.status === 200 && lb.data.recorded === true, lb.data);
  eq('  load 2 has nothing yet', kinds(await loadRows(M.route)).filter((k) => /:2$/.test(k)), []);
}

console.log('\n== 7: the Operator sees the one-load truck on the road ==');
{
  const map = await call('/api/operator/route-map?date=' + DAY);
  const drivers = (map.data && map.data.drivers) || [];
  const mine = (drv) => drivers.find((d) => d.driver_id === drv.driverId) || {};
  const a = mine(A), f = mine(F);
  ok('the map has the driver who left', !!a.driver_id, drivers.map((d) => d.driver_id));
  ok('7  his anchor is no longer "Still at the barn"', a.anchor && a.anchor.kind !== 'BARN', a.anchor);
  ok('7  and his status is not "Loading at the barn"', a.status && a.status.code !== 'AT_BARN', a.status);
  ok('  while the driver who never left is still at the barn', f.anchor && f.anchor.kind === 'BARN' &&
     f.status && f.status.code === 'AT_BARN', [f.anchor, f.status]);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
