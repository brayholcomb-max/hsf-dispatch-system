/* SHIP SAFETY: THE APPROVED SUNDAY SURVIVES THE DEPLOY (live-dispatch-1, coordinator 11/7 for Sun 11/8).
 *
 * Production is ae1d0f1e (migrations through 0116) and Sunday 11/8 is APPROVED (pcm_39baf8ca: 16 stops, 6 routes, pins
 * the owner set). This release ships split-order-1 + on-time-1 + maps-cost-1 + no-idle-1 + pay-later-1 + live-dispatch-1
 * on top of it, with migrations 0117-0121. Before the deploy the coordinator needs three answers, held here:
 *
 *   (a) the NEW code computes the SAME input hash as PRODUCTION's code for that approved day (no gps legs), so the day
 *       does not flip to "changed since it was approved" the moment the new code is live;
 *   (b) no automatic repair moves anybody: considerRepair, TODAY and the plan screen, run by the new code, leave every
 *       route (driver, stops, order, versions) and the commit count exactly as production approved them;
 *   (c) 0117-0121 apply cleanly on top of production's 0116 schema with the day's rows in it, and keep every row.
 *
 * HOW. Production's own tree (git archive ae1d0f1e, into a temp folder) builds the day with production's own code and
 * migrations: its memory database (0001-0116), its endpoints, its APPROVE_ALL, the owner's pins. Then this branch's
 * 0117-0121 are applied to that same database and this branch's code reads it. No production data, no network.
 * Without git or the commit (a shallow checkout) the suite says NOT RUN.
 *
 *   node tests/backend/ship-safety-sunday.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROD = 'ae1d0f1e';
let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 1200)); }
};

const OLD = mkdtempSync(join(tmpdir(), 'hsf-prod-' + PROD + '-'));
const arch = spawnSync('bash', ['-c', `git -C "${ROOT}" archive ${PROD} | tar -x -C "${OLD}"`], { encoding: 'utf8' });
if (arch.status !== 0 || !existsSync(join(OLD, 'tests/backend/_memory-db.mjs'))) {
  console.log('\nNOT RUN — production\'s tree (' + PROD + ') is not in this checkout: ' + String(arch.stderr || '').slice(0, 200));
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
const oldMod = (p) => import(pathToFileURL(join(OLD, p)).href);
const newMod = (p) => import(pathToFileURL(join(ROOT, p)).href);

const RealDate = Date;
let offset = 0;
class FakeDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); }
  static now() { return RealDate.now() + offset; }
}
globalThis.Date = FakeDate;
const setClock = (iso) => { offset = RealDate.parse(iso) - RealDate.now(); };

try { await main(); }
catch (e) { failures += 1; console.log('FAIL the suite threw: ' + ((e && e.stack) || e)); }
finally { globalThis.Date = RealDate; }
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);

async function main() {
  const { freshDb, ins } = await oldMod('tests/backend/_memory-db.mjs');
  const { approveDay } = await oldMod('tests/backend/_approve-helper.mjs');
  const { raw, db } = freshDb();
  const oldMigs = readdirSync(join(OLD, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  ok('production\'s tree ends at migration 0116', oldMigs[oldMigs.length - 1].startsWith('0116'), oldMigs.slice(-2));

  setClock('2031-07-19T23:30:00.000Z');                 // Saturday 7:30 PM in Georgia, the evening before
  const D = '2031-07-20';
  const TS = new Date().toISOString();
  ins(raw, 'standards_revisions', { id: 'std_ss', rev: 1, active: 1, created_at: TS, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  const ENV = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'zz-ss-admin-' + Math.random().toString(36).slice(2) };
  const callWith = (loader) => async (path, { body = null } = {}) => {
    const key = path.split('?')[0];
    const file = { '/api/operator/plan': 'functions/api/operator/plan.js', '/api/operator/crew-intent': 'functions/api/operator/crew-intent.js',
      '/api/operator/route-pins': 'functions/api/operator/route-pins.js', '/api/operator/today': 'functions/api/operator/today.js' }[key];
    const mod = await loader(file);
    const m = body ? 'POST' : 'GET';
    const bg = [];
    const res = await mod['onRequest' + m.charAt(0) + m.slice(1).toLowerCase()]({ request: new Request('https://hsf.test' + path, { method: m,
      headers: { Authorization: 'Bearer ' + ENV.HSF_OPERATOR_TOKEN, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
      env: ENV, params: {}, waitUntil: (p) => bg.push(p) });
    let j = null; try { j = await res.json(); } catch { j = null; }
    await Promise.allSettled(bg);
    return { status: res.status, data: j && j.data !== undefined ? j.data : j, raw: j };
  };
  const oldCall = callWith(oldMod), newCall = callWith(newMod);

  /* A Sunday shaped like production's 11/8: six drivers, sixteen deliveries (Juniors and Sophomores, website windows and
     a few hard ones), the owner's pins. */
  const drivers = [];
  for (let i = 0; i < 6; i++) {
    const id = 'drv_ss' + i;
    ins(raw, 'drivers', { id, display_name: ['ZZ Bowman', 'ZZ Barrett', 'ZZ Conrad', 'ZZ Warrick', 'ZZ Sawyer', 'ZZ Alton'][i] + ' Fixture',
      active: 1, training_status: 'READY', driver_tier: 1, preferred_group: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
    ins(raw, 'trucks', { id: 'trk_ss' + i, driver_id: id, name: 'truck ' + i, active: 1, capacity_evidence: 'MODEL_ESTIMATE', capacity_juniors: 0,
      model_planning_je: [1.55, 2.45, 2.45, 1.55, 1.55, 1.55][i], make: 'Toyota', model: 'Tacoma', created_at: TS, updated_at: TS });
    ins(raw, 'driver_availability', { id: 'av_ss' + i, driver_id: id, delivery_date: D, response: 'YES',
      requested_start: ['07:00', '09:00', '07:00', '11:00', '07:00', '11:30'][i], estimated_end: ['18:00', '18:00', '17:00', '18:00', '13:00', '15:00'][i],
      end_is_hard: i >= 4 ? 1 : 0, created_at: TS, updated_at: TS });
    drivers.push(id);
  }
  const orders = [];
  for (let i = 0; i < 16; i++) {
    const id = 'ord_ss' + i;
    const pkg = i % 4 === 3 ? 'SOPHOMORE' : 'JUNIOR';
    const win = i === 2 ? '9:00am-11:00am' : i === 7 ? '1:00pm-3:00pm' : i === 11 ? '3:00pm-5:00pm' : '8:00am-6:00pm';
    ins(raw, 'orders', { id, canonical_key: 'kss' + i, customer_name: 'ZZ Sunday Customer ' + i, phone: '(555) 010-01' + String(10 + i),
      address: (300 + i * 7) + ' Invented Sunday Ln, Cumming, GA', package: pkg, service: 'STACKED', order_status: 'ACKNOWLEDGED',
      requested_date: D, time_window: win, time_commitment: win === '8:00am-6:00pm' ? null : win,
      amount_due_cents: pkg === 'JUNIOR' ? 29500 : 10900, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
    ins(raw, 'order_items', { id: 'oi_ss' + i, order_id: id, seq: 1, package: pkg, quantity: 1, created_at: TS, updated_at: TS });
    orders.push(id);
  }
  await oldCall('/api/operator/crew-intent', { body: { date: D, mode: 'USE_ALL' } });
  const pin1 = await oldCall('/api/operator/route-pins', { body: { date: D, order_id: orders[0], action: 'ASSIGN', driver_id: drivers[0] } });
  const pin2 = await oldCall('/api/operator/route-pins', { body: { date: D, order_id: orders[5], action: 'ASSIGN', driver_id: drivers[2] } });
  ok('the owner\'s pins are set by production\'s code', pin1.status === 200 && pin2.status === 200, [pin1.raw, pin2.raw]);
  const sent = await approveDay(oldCall, D);
  ok('production\'s APPROVE_ALL sends the Sunday', sent.ok, sent);
  const snapRoutes = () => JSON.stringify(raw.prepare(
    `SELECT r.driver_id, r.status, r.version, s.order_id, s.stop_sequence, s.status AS st, s.version AS sv, s.planned_arrival_min
       FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE r.route_date = ? ORDER BY r.driver_id, s.stop_sequence`).all(D));
  const commits = () => raw.prepare(`SELECT COUNT(*) AS n FROM plan_commits WHERE delivery_date = ? AND status = 'COMMITTED'`).get(D).n;
  const stopsN = raw.prepare(`SELECT COUNT(*) AS n FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE r.route_date = ?`).get(D).n;
  const routesN = raw.prepare(`SELECT COUNT(DISTINCT r.id) AS n FROM routes r WHERE r.route_date = ? AND r.status = 'APPROVED'`).get(D).n;
  ok('  ' + stopsN + ' stops on ' + routesN + ' approved routes', stopsN === 16 && routesN >= 3, { stopsN, routesN });

  const { computeInputHash: oldHash } = await oldMod('functions/_lib/day-commit.mjs');
  const hashBefore = await oldHash(db, D);
  const routesBefore = snapRoutes(), commitsBefore = commits();
  const counts = () => Object.fromEntries(['orders', 'order_items', 'routes', 'route_stops', 'plan_commits', 'plan_versions', 'route_order_pins',
    'driver_availability', 'drivers', 'trucks', 'completion_events'].map((t) => [t, raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]));
  const countsBefore = counts();

  console.log('\n==== (c) 0117-0121 apply on top of production\'s 0116 ====');
  const newMigs = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort().filter((f) => f > '0117' && f >= '0117');
  /* price-photo-1 adds 0125 after them (0122-0124 are wood-from-order-1's and day-recovery-1's): it must apply on the same database too. */
  ok('the new migrations are 0117-0121, in order, then only later releases (0125 price-photo-1)',
    JSON.stringify(newMigs.slice(0, 5).map((f) => f.slice(0, 4))) === JSON.stringify(['0117', '0118', '0119', '0120', '0121']) &&
    newMigs.slice(5).every((f) => f.slice(0, 4) >= '0122'), newMigs);
  let applied = 0, migErr = null;
  for (const f of newMigs) {
    try { raw.exec(readFileSync(join(ROOT, 'migrations', f), 'utf8')); applied += 1; }
    catch (e) { migErr = f + ': ' + e.message; break; }
  }
  ok('(c) YES: all ' + newMigs.length + ' apply cleanly with the approved Sunday in the database', applied === newMigs.length && !migErr, migErr);
  ok('  and every row is still there', JSON.stringify(counts()) === JSON.stringify(countsBefore), { before: countsBefore, after: counts() });

  console.log('\n==== (a) the same input hash ====');
  const { computeInputHash: newHash } = await newMod('functions/_lib/day-commit.mjs');
  const hashAfter = await newHash(db, D);
  ok('(a) YES: the new code computes production\'s hash for the approved Sunday (no gps legs)', hashAfter === hashBefore, { hashBefore, hashAfter });
  ok('  (no gps legs in the travel cache)', raw.prepare(`SELECT COUNT(*) AS n FROM travel_matrix_cache WHERE origin_key LIKE 'gps:%' OR dest_key LIKE 'gps:%'`).get().n === 0, null);

  console.log('\n==== (b) no automatic repair moves anybody ====');
  setClock('2031-07-20T22:30:00.000Z');                 // Sunday 6:30 PM: deploy time, after the trucks are in
  const { considerRepair } = await newMod('functions/_lib/route-repair-auto.mjs');
  const triggers = ['DRIVER_DEVIATION', 'NEW_ORDER', 'TRUCK_FULL'];
  const verdicts = [];
  for (const trigger of triggers) {
    const r = await considerRepair(db, ENV, D, { trigger, now: Date.now() }).catch((e) => ({ verdict: 'THREW', error: String(e && e.message) }));
    verdicts.push(trigger + ':' + r.verdict);
  }
  const today = await newCall('/api/operator/today?date=' + D);
  const plan = await newCall('/api/operator/plan?date=' + D);
  ok('  TODAY and the plan screen answer with the new code', today.status === 200 && plan.status === 200, [today.status, plan.status]);
  ok('(b) YES: no automatic repair moved anybody (routes, stops, order, versions as approved; no new commit)',
    snapRoutes() === routesBefore && commits() === commitsBefore, { verdicts, commitsBefore, commitsAfter: commits() });
  ok('  and none of them threw', !verdicts.some((v) => /THREW/.test(v)), verdicts);
  console.log('   (repair verdicts: ' + verdicts.join(', ') + ')');
  const hashLater = await newHash(db, D);
  ok('  and the hash is still production\'s after all that reading', hashLater === hashBefore, { hashBefore, hashLater });
}
