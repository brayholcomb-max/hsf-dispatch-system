/* THE SAVED WORK HSF HANDS BACK IS THE NEWEST, FROM A ROUTE THE PHONE COULD STILL BE WORKING (checkpoint-fix-1).
 *
 * Production, Mon 2026-11-23: Warrick Chalmers, Ansel Dalvane and Bowman Jolliffe saw "Your saved work is from a different
 * route. Call the owner" every time they opened the app. GET /api/driver/checkpoint picked the driver's latest
 * checkpoint by `sequence`, a per-phone counter that starts again at 1 when a phone is reset. Warrick's 11/08 route had a
 * checkpoint at sequence 2397; everything his new phone sent since was <= 641, so the 11/08 one won for ever, and the
 * phone's recovery check (compareProgress) answered DIFFERENT_ROUTE against the route he actually holds.
 *
 * WHAT THIS HOLDS, through the real handler on every migration in memory, and the phone's real recovery check:
 *   1. a phone reset (old sequence 2397 on an old route, new sequence 641 on today's): the newest by when HSF received
 *      it wins, and the recovery check is not DIFFERENT_ROUTE
 *   2. on the same route, a lower sequence received later wins (the counter restarted)
 *   3. a checkpoint on a route whose day is closed, or dated before yesterday, is never handed back as "your saved
 *      work": with nothing else the answer is no checkpoint, and the phone shows no banner
 *   4. yesterday's route, still open (a driver finishing after midnight), is still recoverable
 *   5. ?route_id= still answers for that route, whatever its date (an explicit question)
 *
 *   node tests/backend/checkpoint-latest.test.mjs */
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { freshDb, ins } from './_memory-db.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { onRequestPost as ckPost, onRequestGet as ckGet } from '../../functions/api/driver/checkpoint.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 900) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const TODAY = businessToday();
const YESTERDAY = addDays(TODAY, -1);
const OLD = addDays(TODAY, -15);
const TS = '2026-09-01T16:00:00.000Z';
const sha = (t) => createHash('sha256').update(t).digest('hex');
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const H = 3600000, D = 24 * H;

const { raw, db } = freshDb();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin', HSF_TEST_CONTROLS: '1' };

const call = async (fn, path, { token, body = null } = {}) => {
  const res = await fn({ request: new Request('https://hsf.test' + path, { method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
    env, params: {}, waitUntil: () => {} });
  const j = await res.json().catch(() => null);
  return { status: res.status, data: (j && (j.data || j)) || null };
};

function driver(key, name) {
  const token = 'tok_ckpt_' + key + '_' + Math.random().toString(36).slice(2);
  ins(raw, 'drivers', { id: 'drv_' + key, display_name: name, phone: '(555) 010-02' + String(10 + key.length),
    active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
  ins(raw, 'driver_devices', { id: 'dev_' + key, driver_id: 'drv_' + key, device_token_hash: sha(token), active: 1, created_at: TS });
  return { id: 'drv_' + key, token };
}
let n = 0;
function route(drv, id, date) {
  n++;
  ins(raw, 'routes', { id, route_date: date, driver_id: drv.id, status: 'APPROVED', version: 1, data_mode: 'PRODUCTION',
    load_count: 1, approved_at: TS, created_at: TS, updated_at: TS });
  ins(raw, 'orders', { id: 'ord_' + id, canonical_key: 'ord_' + id, customer_name: 'ZZ Ckpt ' + id, phone: '(555) 012-0' + (100 + n),
    address: n + ' Invented Ckpt Rd, Cumming, GA 30040', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 34500,
    requested_date: date, planned_date: date, order_status: 'ASSIGNED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: 'stp_' + id, route_id: id, order_id: 'ord_' + id, stop_sequence: 1, status: 'PENDING',
    load_index: 1, load_je: 1, created_at: TS, updated_at: TS });
  return id;
}
/* A checkpoint as production holds it: received `msAgo` ago. */
function stored(drv, routeId, sequence, msAgo) {
  ins(raw, 'driver_progress_checkpoints', { id: 'ckpt_' + routeId + '_' + sequence, route_id: routeId, route_stop_id: 'stp_' + routeId,
    driver_id: drv.id, route_version: 1, checkpoint_type: 'STEP', checkpoint_json: JSON.stringify({ step: 'navigate' }),
    client_updated_at: iso(msAgo), server_received_at: iso(msAgo), sequence, completed: 0 });
}
function closeDay(drv, routeId, date) {
  ins(raw, 'route_day_close', { route_id: routeId, driver_id: drv.id, delivery_date: date, return_kind: 'BARN',
    closed_at: iso(D), received_at: iso(D), closed_by: 'DRIVER', created_at: iso(D) });
}
const post = (drv, routeId, sequence) => call(ckPost, '/api/driver/checkpoint', { token: drv.token, body: {
  route_id: routeId, route_stop_id: 'stp_' + routeId, checkpoint_type: 'STEP', sequence,
  client_updated_at: new Date().toISOString(), state: { step: 'navigate' } } });
const latest = async (drv, q = '') => ((await call(ckGet, '/api/driver/checkpoint' + q, { token: drv.token })).data || {}).checkpoint || null;
const brief = (c) => c ? { route_id: c.route_id, sequence: c.sequence } : null;

/* ---- the phone's recovery check, the real one (driver-shared), against this handler ---- */
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); }, clear: () => store.clear(),
  key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; }
};
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('/api/driver/checkpoint')) {
    return (opts.method || 'GET') === 'POST' ? ckPost({ request: new Request('https://hsf.test' + u, opts), env, params: {}, waitUntil: () => {} })
      : ckGet({ request: new Request('https://hsf.test' + u, { headers: opts.headers }), env, params: {}, waitUntil: () => {} });
  }
  throw new TypeError('fetch failed');
};
const S = await import(pathToFileURL(join(ROOT, 'driver-sync.mjs')).href);
const shared = (await import(pathToFileURL(join(ROOT, 'driver-shared.mjs')).href)).default;
S.configureSharedData({ enabled: true, deviceToken: 'unused', fetchImpl: (u, o) => globalThis.fetch(u, o) });
let phone = null;
globalThis.window = { HSFApp: { getShift: () => phone, render() {}, renderIfIdle() {}, toast() {}, saveShift() {} } };
/* The phone holds `routeId` with one stop, its last progress `msAgo` ago; the recovery verdict HSF's answer gives. */
const recoveryOn = async (drv, routeId, msAgo = 0) => {
  store.set('hsfDriverDeviceToken_v1', drv.token);
  phone = { sharedRoute: { routeId, route_id: routeId, routeDate: TODAY }, lastProgressAt: iso(msAgo),
    stops: [{ id: 'l1', sharedStopId: 'stp_' + routeId, sharedOrderId: 'ord_' + routeId, status: 'PENDING', flow: {} }] };
  const r = await shared.checkForRecovery();
  const verdict = r && r.verdict ? r.verdict : 'NONE';
  try { shared.dismissRecovery && shared.dismissRecovery(); } catch { /* nothing waiting */ }
  return verdict;
};

/* ============================================================================================================ */
console.log('\n== 1. Warrick: a phone reset, an old route with a higher sequence ==');
const will = driver('warrick', 'Warrick Chalmers');
const willOld = route(will, 'rte_warrick_old', OLD);
const willToday = route(will, 'rte_warrick_today', TODAY);
stored(will, willOld, 2397, 15 * D);
stored(will, willOld, 2396, 15 * D + 60000);
const p = await post(will, willToday, 641);
eq('  the new phone’s checkpoint on today’s route is stored', p.data && p.data.stored, true);
eq('  GET hands back today’s, not the 11/08-style sequence 2397', brief(await latest(will)), { route_id: willToday, sequence: 641 });
const v1 = await recoveryOn(will, willToday);
ok('  the phone’s recovery check is not DIFFERENT_ROUTE (got ' + v1 + ')', v1 !== 'DIFFERENT_ROUTE', v1);

console.log('\n== 2. the same route: a lower sequence received later wins ==');
const ansel = driver('ansel', 'Ansel Dalvane');
const aToday = route(ansel, 'rte_ansel_today', TODAY);
stored(ansel, aToday, 900, 2 * H);
await post(ansel, aToday, 3);
eq('  sequence 3 received now beats sequence 900 from two hours ago', brief(await latest(ansel)), { route_id: aToday, sequence: 3 });
stored(ansel, aToday, 4, 0);
/* the same instant: the sequence decides between two received in the same millisecond */
raw.prepare(`UPDATE driver_progress_checkpoints SET server_received_at = (SELECT server_received_at FROM driver_progress_checkpoints
  WHERE route_id = ? AND sequence = 3) WHERE route_id = ? AND sequence = 4`).run(aToday, aToday);
eq('  two received at the same instant: the higher sequence', brief(await latest(ansel)), { route_id: aToday, sequence: 4 });

console.log('\n== 3. a closed day, or a route before yesterday, is not "your saved work" ==');
const bowman = driver('bowman', 'Bowman Jolliffe');
const bOld = route(bowman, 'rte_bowman_old', OLD);
const bClosed = route(bowman, 'rte_bowman_closed', TODAY);
const bNext = route(bowman, 'rte_bowman_next', addDays(TODAY, 1));
stored(bowman, bOld, 1500, 10 * D);
eq('  only a checkpoint on a route from two weeks ago: none', await latest(bowman), null);
await post(bowman, bClosed, 20);
closeDay(bowman, bClosed, TODAY);
eq('  and one on today’s route, closed: still none', await latest(bowman), null);
const v3 = await recoveryOn(bowman, bNext);
eq('  the phone holding tomorrow’s route: no recovery, no banner', v3, 'NONE');
eq('  a checkpoint on tomorrow’s route is the one handed back', (await post(bowman, bNext, 21), brief(await latest(bowman))), { route_id: bNext, sequence: 21 });
/* a later checkpoint on the closed day (a straggler from the close-out) does not take its place */
stored(bowman, bClosed, 22, -1000);
eq('  a later straggler on the closed day does not take its place', brief(await latest(bowman)), { route_id: bNext, sequence: 21 });

console.log('\n== 4. yesterday, still open (finishing after midnight) ==');
const late = driver('late', 'Rhett Thorsby');
const lYest = route(late, 'rte_late_yest', YESTERDAY);
stored(late, lYest, 77, 30 * 60000);
eq('  yesterday’s open route is still recoverable', brief(await latest(late)), { route_id: lYest, sequence: 77 });
const v4 = await recoveryOn(late, lYest, 60 * 60000);
ok('  and recovers onto the same route (got ' + v4 + ')', v4 !== 'DIFFERENT_ROUTE' && v4 !== 'NONE', v4);

console.log('\n== 5. ?route_id= answers for that route ==');
eq('  Warrick’s old route, asked for by id', brief(await latest(will, '?route_id=' + willOld)), { route_id: willOld, sequence: 2397 });
eq('  Bowman’s closed day, asked for by id', brief(await latest(bowman, '?route_id=' + bClosed)), { route_id: bClosed, sequence: 22 });

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
