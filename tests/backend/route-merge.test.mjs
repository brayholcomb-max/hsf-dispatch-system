/* A NEW ROUTE VERSION REPLACES THE PHONE'S LIST; IT NEVER ADDS ITS CUSTOMERS AGAIN (route-merge-fix-1, Driver 4.26.9 /
 * hsf-driver-v97).
 *
 * Rhett Thorsby, Sunday 2026-10-25 (production, read-only): his route rte_9bfc... had 4 stops, each its own load
 * (Colorado, 1.55 JE, one Junior per load). device_readiness from his phone said stop_count_local 4 (v2, Fri), 8 (v2,
 * Sat 7:22 PM), 6 (v4, 10:19 PM), 10 (v4, 11:18 PM), 14 (v5, Sun 8:14 AM). After he completed his first customer
 * (Deonna Berbridge) she was still on his list twice more, and the next "current stop" his phone reported was her
 * stop again. Every jump of +4 followed a WAITING -> APPLIED pair in route_version_accepted: a plan worked out while
 * the phone showed another stop list (the Practice shift: getShift() returns it while Practice is open, so the plan
 * was an INSTALL of all four customers) was accepted later onto the real shift, and applyRouteSync added the plan's
 * "add" list without looking at the stops already there. Once a customer was on the phone twice, nothing took the
 * copy off: every later plan matched the order and kept both, and GET LATEST ROUTE (repair) changed nothing.
 *
 * This suite holds, on driver-sync.mjs (pure, no server):
 *   1. Rhett's sequence: a stale INSTALL plan accepted onto the real shift, three re-approvals, early load taps on
 *      loads 2-4, first stop completed: every customer exactly once, the next stop is the next customer
 *      (fails on b9746663: 8, then 10 / 14 stops, Berbridge three times);
 *   2. applying the same plan twice (two syncs racing) gives the same phone;
 *   3. a phone that already holds duplicates is repaired at the same version without a question
 *      (REPAIR_DUPLICATES), keeping the copy with the recorded work;
 *   4. a started / completed stop keeps its recorded work and takes the new version's stop id and load;
 *   5. load-level state follows its customers to the new version (kept, moved, dropped);
 *   6. driver-shared.mjs: no route sync in Practice, the plan is worked out again at apply and at accept;
 *   7. the release labels.
 *
 *   node tests/backend/route-merge.test.mjs */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planRouteSync, applyRouteSync, rekeyLoadState, duplicateSharedStops, stopStarted } from '../../driver-sync.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let passes = 0, failures = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

let n = 0;
const makeStop = () => ({ id: 'snew' + (n++), name: '', status: 'PENDING', flow: { step: 'navigate' }, result: {} });
const RID = 'rte_zz_sunday';
/* Four Juniors, one per load, like Rhett's Sunday. stop ids may change between versions (an order moved from another
   route is a NEW stop row, day-commit.mjs), so v3 gives two of them new ids. */
const CUST = [['ord_zz_berbridge', 'ZZ Berbridge'], ['ord_zz_osgood', 'ZZ Osgood'], ['ord_zz_kilbane', 'ZZ Kilbane'], ['ord_zz_saviano', 'ZZ Saviano']];
const remoteV = (version, { ids = null, loads = [1, 2, 3, 4], status = {} } = {}) => ({
  route: { route_id: RID, route_date: '2026-10-25', version, load_count: Math.max(...loads) },
  stops: CUST.map(([oid, name], i) => ({
    stop_id: (ids && ids[i]) || ('stp_zz_' + i), order_id: oid, stop_sequence: i + 1,
    load_index: loads[i], load_je: 1, status: status[oid] || 'PENDING', amount_due_display: '295.00',
    snapshot: { name, address: (i + 1) + ' Invented Ln', pkg: 'JUNIOR', service: 'STACKED', route_version: version } }))
});
const names = (stops) => stops.map((s) => s.name);
const countOf = (stops, oid) => stops.filter((s) => s.sharedOrderId === oid).length;
const apply = (shift, remote, plan) => {
  const r = applyRouteSync(shift, remote, plan || planRouteSync(shift, remote), makeStop);
  if (!r.changed) return shift;
  return { ...shift, stops: r.stops, sharedRoute: r.sharedRoute, loads: r.loads || shift.loads || {} };
};
const nextPending = (stops) => stops.find((s) => s.status === 'PENDING') || null;

console.log('\n== 1. Rhett: a stale plan, three re-approvals, early load taps, the first stop done ==');
{
  const v2 = remoteV(2);
  let real = apply({ stops: [], loads: {} }, v2);
  eq('v2 installs four customers', names(real.stops), ['ZZ Berbridge', 'ZZ Osgood', 'ZZ Kilbane', 'ZZ Saviano']);

  /* Practice is open: getShift() is the Practice shift, one practice stop, already at the door. */
  const practice = { stops: [{ id: 'sprac', name: 'Practice customer', status: 'PENDING', flow: { parked: true, step: 'door' }, result: {} }] };
  const stale = planRouteSync(practice, v2);
  eq('  the plan made against the Practice shift is an INSTALL of all four', [stale.action, stale.add.length], ['INSTALL', 4]);
  ok('  and it waits, because the practice stop is started', stopStarted(practice.stops[0]));

  /* Back on the day, the driver taps the waiting route: the stale plan is applied to the real shift. */
  real = apply(real, v2, stale);
  eq('accepting it onto the real day leaves 4 stops, not 8', real.stops.length, 4);
  eq('  Berbridge once', countOf(real.stops, 'ord_zz_berbridge'), 1);

  /* v3: two orders moved in from another route, new stop rows; v4 restamp; v5 another driver's insert. */
  const v3 = remoteV(3, { ids: ['stp_zz_b3', null, null, 'stp_zz_s3'] });
  real = apply(real, v3, planRouteSync(practice, v3));
  real = apply(real, v3);
  eq('v3 accepted twice (once stale) -> 4 stops', real.stops.length, 4);
  eq('  the new stop ids are adopted', real.stops.map((s) => s.sharedStopId), ['stp_zz_b3', 'stp_zz_1', 'stp_zz_2', 'stp_zz_s3']);

  const v4 = remoteV(4, { ids: ['stp_zz_b3', null, null, 'stp_zz_s3'] });
  real = apply(real, v4);
  /* 6:06 AM: LOAD_STARTED for loads 2, 3, 4, then 1, on v4. */
  real.loads = { 2: { startedAt: '2026-10-25T10:06:37Z' }, 3: { startedAt: '2026-10-25T10:07:30Z' },
    4: { startedAt: '2026-10-25T10:07:36Z' }, 1: { startedAt: '2026-10-25T10:07:50Z' } };
  const v5 = remoteV(5, { ids: ['stp_zz_b3', null, null, 'stp_zz_s3'] });
  real = apply(real, v5, planRouteSync(practice, v5));
  eq('v5 (stale plan again) -> 4 stops', real.stops.length, 4);
  eq('  each load still has its one customer', real.stops.map((s) => s.loadIndex), [1, 2, 3, 4]);
  eq('  the early load taps stay with their loads', Object.keys(real.loads).sort(), ['1', '2', '3', '4']);

  /* 8:16 AM left the barn with load 1; Berbridge done at 9:16. */
  real.loads['1'].confirmedAt = '2026-10-25T12:15:59Z'; real.loads['1'].leftBarnAt = '2026-10-25T12:16:02Z';
  const b = real.stops[0];
  b.flow.serviceStartedAt = 1792931532854; b.status = 'COMPLETE'; b.result = { payMethod: 'ZELLE', completedAt: 1792934229019 };
  /* The server says COMPLETE on the next sync, at the same version. */
  const v5done = remoteV(5, { ids: ['stp_zz_b3', null, null, 'stp_zz_s3'], status: { ord_zz_berbridge: 'COMPLETE' } });
  const after = planRouteSync(real, v5done);
  eq('  the next sync is up to date', after.action, 'UP_TO_DATE');
  eq('every customer appears exactly once', CUST.map(([o]) => countOf(real.stops, o)), [1, 1, 1, 1]);
  eq('the next stop is Osgood, not Berbridge again', (nextPending(real.stops) || {}).name, 'ZZ Osgood');
  eq('Berbridge keeps her completion', [real.stops[0].status, real.stops[0].result.payMethod], ['COMPLETE', 'ZELLE']);
  eq('load 1 still left the barn', !!real.loads['1'].leftBarnAt, true);

  /* Stop to stop: Osgood, Kilbane, Saviano. */
  for (const want of ['ZZ Osgood', 'ZZ Kilbane', 'ZZ Saviano']) {
    const s = nextPending(real.stops);
    eq('  next: ' + want, s && s.name, want);
    s.status = 'COMPLETE'; s.result = { payMethod: 'CASH', completedAt: Date.now() };
    real = apply(real, v5done);
  }
  eq('  and then nothing is left', nextPending(real.stops), null);
}

console.log('\n== 2. two syncs racing: the same plan applied twice gives the same phone ==');
{
  const v1 = remoteV(1);
  const empty = { stops: [], loads: {} };
  const plan = planRouteSync(empty, v1);
  let s = apply(empty, v1, plan);
  s = apply(s, v1, plan);
  eq('one INSTALL applied twice -> 4 stops', s.stops.length, 4);
  const v2 = remoteV(2, { loads: [1, 1, 2, 2] });
  const p2 = planRouteSync(s, v2);
  s = apply(s, v2, p2); s = apply(s, v2, p2);
  eq('one UPDATE applied twice -> 4 stops', s.stops.length, 4);
  eq('  re-banded as the server says', s.stops.map((x) => x.loadIndex), [1, 1, 2, 2]);
}

console.log('\n== 3. a phone already holding duplicates is repaired at the same version ==');
{
  const v5 = remoteV(5);
  let s = apply({ stops: [], loads: {} }, v5);
  /* The 14-stop phone: Berbridge x3 (one done), Osgood x4, Kilbane x4, Saviano x3, copies with stale bands. */
  const copy = (src, extra) => ({ ...JSON.parse(JSON.stringify(src)), id: 'sdup' + (n++), ...extra });
  const [B, O, K, S] = s.stops;
  B.status = 'COMPLETE'; B.flow.serviceStartedAt = 1; B.result = { payMethod: 'ZELLE', completedAt: 2 };
  const fourteen = [copy(B, { status: 'PENDING', result: {}, flow: { step: 'navigate' } }), B,
    copy(B, { status: 'PENDING', result: {}, flow: { step: 'navigate' }, loadIndex: 2 }),
    O, copy(O, { loadIndex: 1 }), copy(O), copy(O), K, copy(K), copy(K), copy(K), S, copy(S), copy(S)];
  s = { ...s, stops: fourteen, startRouteCustomerId: fourteen[0].id };
  eq('the phone holds 14 for 4', [s.stops.length, duplicateSharedStops(s.stops)], [14, 10]);
  const plan = planRouteSync(s, v5);
  eq('same version, same customers -> REPAIR_DUPLICATES (no question)', [plan.action, plan.duplicates], ['REPAIR_DUPLICATES', 10]);
  const r = applyRouteSync(s, v5, plan, makeStop);
  eq('  4 stops after the repair', r.stops.length, 4);
  eq('  the copy kept for Berbridge is the completed one', [r.stops[0].id, r.stops[0].status, r.stops[0].result.payMethod], [B.id, 'COMPLETE', 'ZELLE']);
  eq('  10 copies collapsed', r.summary.collapsed, 10);
  eq('  a dropped copy points at the kept one', r.replacedIds[fourteen[0].id], B.id);
  eq('  every stop on its server band', r.stops.map((x) => x.loadIndex), [1, 2, 3, 4]);
  eq('  the next sync is up to date', planRouteSync({ ...s, stops: r.stops, sharedRoute: r.sharedRoute }, v5).action, 'UP_TO_DATE');

  /* A newer version arriving on a duplicated phone also collapses. */
  const fresh = fourteen.map((x) => x);
  const v6 = remoteV(6, { loads: [1, 1, 2, 2] });
  const p6 = planRouteSync({ ...s, stops: fresh }, v6);
  eq('a newer version on a duplicated phone is an update', p6.action, 'UPDATE_AVAILABLE');
  const r6 = applyRouteSync({ ...s, stops: fresh }, v6, p6, makeStop);
  eq('  and leaves each customer once', CUST.map(([o]) => countOf(r6.stops, o)), [1, 1, 1, 1]);
}

console.log('\n== 4. a started or completed stop keeps its work and takes the new identity ==');
{
  const v1 = remoteV(1);
  let s = apply({ stops: [], loads: {} }, v1);
  const K = s.stops[2];
  K.flow.parked = true; K.flow.loads = [[40, 40]]; K.name = 'ZZ Kilbane (as the driver saw it)';
  const v2 = remoteV(2, { ids: [null, null, 'stp_zz_kilbane_new', null], loads: [1, 1, 2, 2] });
  const p = planRouteSync(s, v2);
  eq('the parked stop is protected', p.protectedStops.length, 1);
  const r = applyRouteSync(s, v2, p, makeStop);
  const k2 = r.stops.find((x) => x.sharedOrderId === 'ord_zz_kilbane');
  eq('  same local stop (same id)', k2.id, K.id);
  eq('  the count and the card he worked from are kept', [k2.flow.loads, k2.name], [[[40, 40]], 'ZZ Kilbane (as the driver saw it)']);
  eq('  the new version\'s stop id and load', [k2.sharedStopId, k2.loadIndex, k2.sharedRouteVersion], ['stp_zz_kilbane_new', 2, 2]);
  eq('  an untouched stop is rewritten', r.stops[1].loadIndex, 1);

  /* The operator takes a started stop off: it stays once; an untouched one goes. */
  const v3 = { route: { ...v2.route, version: 3 }, stops: v2.stops.filter((x) => x.order_id !== 'ord_zz_kilbane' && x.order_id !== 'ord_zz_saviano') };
  const s3 = { ...s, stops: r.stops.concat([{ ...JSON.parse(JSON.stringify(k2)), id: 'sdupk' }]), sharedRoute: r.sharedRoute };
  const r3 = applyRouteSync(s3, v3, planRouteSync(s3, v3), makeStop);
  eq('  a started stop taken off stays, once', countOf(r3.stops, 'ord_zz_kilbane'), 1);
  eq('  an untouched stop taken off goes', countOf(r3.stops, 'ord_zz_saviano'), 0);
}

console.log('\n== 5. load state follows its customers ==');
{
  const st = (k, n) => ({ sharedOrderId: k, loadIndex: n });
  const before = [st('a', 1), st('b', 2), st('c', 3)];
  const loads = { 1: { leftBarnAt: 't1' }, 2: { startedAt: 't2' }, 3: { startedAt: 't3' } };
  eq('same bands -> kept', rekeyLoadState(before, before, loads, 3).loads, loads);
  const swapped = [st('a', 1), st('c', 2), st('b', 3)];
  const r = rekeyLoadState(before, swapped, loads, 3);
  eq('  loads 2 and 3 swapped -> their state swaps', [r.loads['2'], r.loads['3']], [{ startedAt: 't3' }, { startedAt: 't2' }]);
  const other = [st('a', 1), st('x', 2)];
  const r2 = rekeyLoadState(before, other, loads, 2);
  eq('  load 2 now carries other customers -> its old state is dropped', [r2.loads['2'], r2.dropped.sort()], [undefined, [2, 3]]);
  const grown = [st('a', 1), st('b', 2), st('y', 2)];
  eq('  load 2 re-planned with one more customer -> kept', rekeyLoadState(before, grown, loads, 2).loads['2'], { startedAt: 't2' });
  eq('  a load the phone held nobody for keeps its state while the day has it',
    rekeyLoadState([], before, { 2: { startedAt: 'early' } }, 3).loads['2'], { startedAt: 'early' });
}

console.log('\n== 6. driver-shared.mjs: Practice never syncs; plans are worked out at apply and accept ==');
{
  const sh = readFileSync(join(ROOT, 'driver-shared.mjs'), 'utf8');
  const syncBody = sh.slice(sh.indexOf('async function sync('), sh.indexOf('function refreshRouteFacts('));
  ok('sync() returns PRACTICE before asking the server', /if \(isPracticeMode\(\)\) \{[\s\S]{0,200}error: 'PRACTICE'/.test(syncBody.slice(0, 1200)));
  ok('sync() works the plan out again after the barn outboxes', /shift = a\.getShift\(\);\s*const plan = planRouteSync\(shift, result\.remote\);/.test(syncBody));
  ok('sync() repairs duplicates without asking', /plan\.action === 'REPAIR_DUPLICATES'[\s\S]{0,80}apply\(result\.remote, plan\)/.test(syncBody));
  const acc = sh.slice(sh.indexOf('function acceptPending('), sh.indexOf('function reportAcceptance('));
  ok('acceptPending() refuses in Practice', /isPracticeMode\(\)/.test(acc));
  ok('acceptPending() works the plan out against the phone at the tap', /planRouteSync\(a\.getShift\(\), remote\)/.test(acc));
  const ap = sh.slice(sh.indexOf('function apply('), sh.indexOf('const BOUNDARY_CHECK_MS'));
  ok('apply() writes the re-keyed loads back', /if \(applied\.loads\) shift\.loads = applied\.loads;/.test(ap));
}

console.log('\n== 7. labels ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('Driver 4.29.0', /var APP_BUILD = 'Driver build 4\.29\.0'/.test(app));
  ok('hsf-driver-v106', /self\.HSF_CACHE = 'hsf-driver-v106'/.test(readFileSync(join(ROOT, 'precache-manifest.js'), 'utf8')));
  ok('worker marker 4.29.0 / v106', /Driver build 4\.29\.0 \/ hsf-driver-v106/.test(readFileSync(join(ROOT, 'service-worker.js'), 'utf8')));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
