/* THE PLANNER FITS MORE (planner-fit-1, owner 2026-10-24 night: "The planner needs to fit more. Fix that.")
 *
 * Production's Sunday 10/25: 15 deliveries, 4 drivers (a 2.3 truck 10:00-3:15 hard, a 1.55 from 11:00 to 6:45, a
 * 1.55 and a 2.2 all day), real road legs. The plan GET served 13 and left 2 out; five seeds of the same search left
 * 1, 2 or 3 out; a 25x budget changed nothing. This suite holds what fixed it, on that day reduced to numbers
 * (tests/backend/_sunday-1025-shape.json: matrix positions and minutes, no names, no addresses):
 *
 *   1. the morning barn loads a truck that is THERE before one that is not (barn.ts READY_ORDER);
 *   2. a day that leaves somebody out gets the rescue search (solve.ts rescueUnassigned), and a day that serves
 *      everybody is planned exactly as before;
 *   3. the barn's two numbers are the owner's settings (barn-settings.mjs): two trucks load at once (owner 10/24),
 *      and the 7 PM return is a setting that defaults to 19:00;
 *   4. a wide website window is kept by the arrival, an appointment or a done-by by the finish (commitments.mjs);
 *   5. DEFAULT crew tries every committed driver when somebody is left out (adapter.mjs recommendPlan);
 *   6. a pin is accepted when it leaves nobody MORE out (route-pins.mjs pinIsSafe);
 *   7. a deferred order leaves the day's whole-day check (day-commit.mjs eligibleOrderIds).
 *
 * No server.   node tests/backend/planner-fit.test.mjs */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOptInput, defaultAssumptions, recommendPlan, clearSolveMemo, searchMeter } from '../../functions/_lib/optimizer/adapter.mjs';
import { solve, RESCUE, searchBudget } from '../../functions/_lib/optimizer/vendor/optimizer/solve.ts';
import { evaluationCount, evaluate } from '../../functions/_lib/optimizer/vendor/optimizer/evaluate.ts';
import { READY_ORDER, simulateBarn, barnOrder } from '../../functions/_lib/optimizer/vendor/optimizer/barn.ts';
import { commitmentInterval, checkCommitments, finishLimit, WIDE_WINDOW_MINUTES } from '../../functions/_lib/commitments.mjs';
import { keepsPromise } from '../../functions/_lib/route-view.mjs';
import { pinIsSafe, planWithPins } from '../../functions/_lib/route-pins.mjs';
import { barnFrom, validateBarnSetting, readBarnSettings, assumptionOverrides, BARN_DEFAULTS } from '../../functions/_lib/barn-settings.mjs';
import { eligibleOrderIds } from '../../functions/_lib/day-commit.mjs';
import { freshDb } from './_memory-db.mjs';
import { productionShapeDay } from './_production-shape-day.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHAPE = JSON.parse(readFileSync(join(HERE, '_sunday-1025-shape.json'), 'utf8'));
const STD = { rev: 1, packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } } };
const hm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

function shapeMatrix() {
  const M = SHAPE.matrix, B = M.buckets;
  const k = (t) => { let best = 0, gap = Infinity; B.forEach((b, i) => { const g = Math.abs(b - (Number.isFinite(t) ? t : B[0])); if (g < gap) { gap = g; best = i; } }); return best; };
  return { size: M.size, providerName: 'sunday-1025-shape', trafficAware: false, buckets: B, degraded: false, basis: 'REAL_ROAD_DATA',
    minutes: (i, j, t) => M.minutes[k(t)][i][j], miles: (i, j) => M.miles[i][j], peakSpread: () => 1 };
}
/* The day, through buildOptInput, so every planner rule applies. `over` changes drivers' hours or the barn. */
function sunday({ positions = 2, latest = 19 * 60, driverEnds = {}, pins = true, extra = {} } = {}) {
  const orders = SHAPE.stops.map((s, i) => {
    const je = s.juniorEquivalent;
    const pkg = Math.abs(je - 1) < 1e-6 ? 'JUNIOR' : (Math.abs(je - 1 / 3) < 0.01 ? 'SOPHOMORE' : 'CUSTOM');
    const custom = pkg === 'CUSTOM' ? Math.round(je * 210) : null;
    return { id: s.orderId, customer_name: 'ZZ Sunday ' + ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir', 'Gum', 'Hazel', 'Ivy', 'Juniper', 'Kapok', 'Larch', 'Maple', 'Nutmeg', 'Oak'][i],
      address: (i + 1) + ' Invented Way', package: pkg, service: s.serviceMinutes === 37 ? 'DUMPED' : 'STACKED', order_status: 'ASSIGNED',
      amount_due_cents: pkg === 'JUNIOR' ? 29500 : 10900, ...(custom ? { custom_pieces: custom } : {}),
      items: [{ package: pkg, quantity: 1, ...(custom ? { custom_pieces: custom } : {}) }],
      time_commitment: s.window, time_window: s.window };
  });
  const drivers = SHAPE.drivers.map((d) => ({ id: d.driverId, display_name: 'ZZ ' + d.driverId, training_status: 'READY' }));
  return buildOptInput({ orders, standards: STD, loadPoint: { id: 'barn', name: 'The barn' },
    assumptions: defaultAssumptions({ reloadPositions: positions, dayLatestReturnMin: latest }),
    drivers, trucks: SHAPE.drivers.map((d, i) => ({ id: 'trk-' + i, driver_id: d.driverId, name: 'T' + i, capacity_evidence: 'OBSERVED', capacity_juniors: d.capacityJuniors })),
    availability: SHAPE.drivers.map((d) => {
      const end = driverEnds[d.driverId] !== undefined ? driverEnds[d.driverId] : (d.availableEndIsHard ? d.availableEnd : null);
      return { driver_id: d.driverId, response: 'YES', requested_start: d.availableStart === 480 ? null : hm(d.availableStart),
        estimated_end: end === null ? null : hm(end), end_basis: end === null ? null : 'STATED' };
    }),
    matrix: shapeMatrix(),
    ...(pins ? { driverPins: SHAPE.referral_pin.map((p) => ({ orderId: SHAPE.stops[p.orderIdx - 1].orderId, driverId: SHAPE.drivers[p.driverIdx].driverId })) } : {}),
    ...extra });
}
const left = (r) => r.solution.unassigned.length;
const shapeOf = (sol) => JSON.stringify([sol.driverLoads.map((ls) => ls.map((l) => l.stops)), [...sol.unassigned].sort()]);
const old = (fn) => { READY_ORDER.enabled = false; RESCUE.enabled = false; try { return fn(); } finally { READY_ORDER.enabled = true; RESCUE.enabled = true; } };

console.log('\n== 0. the fixture is the day production planned ==');
{
  const input = sunday();
  eq('15 deliveries, 4 drivers', [input.stops.length, input.drivers.length], [15, 4]);
  eq('service minutes as production had them', input.stops.map((s) => s.serviceMinutes), SHAPE.stops.map((s) => s.serviceMinutes));
  eq('driver hours as production had them', input.drivers.map((d) => [d.availableStart, d.availableEnd, d.availableEndIsHard]),
    SHAPE.drivers.map((d) => [d.availableStart, d.availableEnd, d.availableEndIsHard]));
}

console.log('\n== 1. the morning barn loads the truck that is there ==');
{
  const a = defaultAssumptions();
  /* Driver 0 is at the barn at 8:00 with nothing urgent; driver 1 arrives at 10:00 with a 2 PM promise. */
  const req = [{ driverIndex: 0, workMinutes: 32, earliestArrival: 480, urgency: 1020, routeMinutes: 100 },
               { driverIndex: 1, workMinutes: 57, earliestArrival: 600, urgency: 840, routeMinutes: 100 }];
  const arr = new Map([[0, 480], [1, 600]]);
  eq('urgency alone would queue the 10:00 truck first', barnOrder(req), [1, 0]);
  const b = simulateBarn(req, arr, a);
  eq('the truck that is there loads first', b.order, [0, 1]);
  ok('  and leaves before 9 instead of waiting for the other truck until after 10', b.depart.get(0) < 540, b.depart.get(0));
  eq('  and the late truck is not delayed: it starts loading the minute it is ready', b.loadStart.get(1), 600 + a.barnStartupMinutes);
  const same = new Map([[0, 480], [1, 480]]);
  eq('everybody arriving together: exactly the urgency order, as before', simulateBarn(req, same, a).order, barnOrder(req));
  READY_ORDER.enabled = false;
  eq('the switch puts the old order back (tests compare)', simulateBarn(req, arr, a).order, [1, 0]);
  READY_ORDER.enabled = true;
}

console.log('\n== 2. tonight\'s 15: before and after ==');
{
  const seeds = [20260809, 7, 99, 1234, 555, 31337];
  const before = seeds.map((seed) => old(() => left(solve(sunday({ positions: 1 }), { seed }))));
  const after = seeds.map((seed) => left(solve(sunday(), { seed })));
  console.log('   left out per seed, before: ' + before.join(',') + '   after: ' + after.join(','));
  ok('before planner-fit-1 the search left somebody out on every seed', before.every((n) => n >= 1), before);
  ok('after: all 15 served on every seed', after.every((n) => n === 0), after);
  const lowell14 = seeds.map((seed) => left(solve(sunday({ driverEnds: { 'drv-a': 14 * 60 } }), { seed })));
  ok('and with the 2.3 truck\'s hard end at 2:00 PM (owner 10/24: Lowell 10-2): still all 15', lowell14.every((n) => n === 0), lowell14);
  const one = sunday();
  const e0 = evaluationCount();
  const r1 = solve(one);
  const used = evaluationCount() - e0;
  const r2 = solve(sunday());
  eq('the same day gives the same plan twice', shapeOf(r1.solution), shapeOf(r2.solution));
  ok('inside the solve\'s own budget', used <= searchBudget(one), [used, searchBudget(one)]);
  const ev = evaluate(r1.solution, one, true);
  ok('feasible, nothing broken', ev.feasible && ev.violations.length === 0, ev.violations);
  const owner = r1.solution.driverLoads.findIndex((ls, d) => one.drivers[d].driverId === 'drv-b');
  const pinned = one.stops.findIndex((s) => s.orderId === SHAPE.stops[SHAPE.referral_pin[0].orderIdx - 1].orderId);
  ok('the referral pin is kept (the 12-2 customer rides with the driver who referred them)',
    r1.solution.driverLoads[owner].some((l) => l.stops.includes(pinned)));
}

console.log('\n== 2b. a day that serves everybody is planned exactly as before ==');
for (const [n, d] of [[13, 3], [9, 2], [6, 2]]) {
  const a = solve(productionShapeDay(n, d));
  RESCUE.enabled = false;
  const b = solve(productionShapeDay(n, d));
  RESCUE.enabled = true;
  if (a.solution.unassigned.length === 0) eq(`${n}x${d}: the rescue never runs on a day that fits (same plan)`, shapeOf(a.solution), shapeOf(b.solution));
  else ok(`${n}x${d}: the rescue only ever helps`, a.solution.unassigned.length <= b.solution.unassigned.length);
}

console.log('\n== 2c. the rescue spends the request\'s budget honestly (plan-cpu-1 memo) ==');
{
  clearSolveMemo();
  const input = old(() => sunday({ positions: 1 }));
  /* A request with nothing left gets restart 0 only; the rescue is all-or-nothing and says where the cap stopped it. */
  const r = solve(sunday({ positions: 1 }), { restartCap: 1 });
  ok('a capped solve still returns a plan', r.solution && Array.isArray(r.solution.unassigned));
  ok('  and records where the cap stopped it', r.capStoppedAt !== null && r.capStoppedAt !== undefined, r.capStoppedAt);
  void input;
  const m = searchMeter();
  const p1 = recommendPlan(sunday(), { meter: m });
  const p2 = recommendPlan(sunday(), { meter: searchMeter() });
  eq('a remembered answer is the same plan (memo hit)', p1.assignments.map((a) => a.stops.map((s) => s.order_id)), p2.assignments.map((a) => a.stops.map((s) => s.order_id)));
}

console.log('\n== 3. the barn is the owner\'s: two positions, and the return limit ==');
{
  eq('defaults: two trucks at once (owner 10/24), back by 7 PM', [BARN_DEFAULTS.load_positions, BARN_DEFAULTS.latest_return], [2, '19:00']);
  eq('the planner\'s own default agrees', [defaultAssumptions().reloadPositions, defaultAssumptions().dayLatestReturnMin], [2, 19 * 60]);
  eq('a stored setting becomes the planner\'s numbers', assumptionOverrides(barnFrom({ load_positions: 1, latest_return: '19:30' })),
    { reloadPositions: 1, dayLatestReturnMin: 19 * 60 + 30 });
  eq('a corrupted value falls back to the default', barnFrom({ load_positions: 'x', latest_return: '25:00' }).load_positions, 2);
  ok('9 positions refused (1..8 since barn-six-1; 5 was refused before)', !validateBarnSetting('load_positions', 9).ok);
  ok('a return at noon refused (a typo, not a rule)', !validateBarnSetting('latest_return', '12:00').ok);
  ok('19:45 accepted', validateBarnSetting('latest_return', '19:45').ok);
  const { db } = freshDb();
  eq('no row: the defaults', (await readBarnSettings(db)).load_positions, 2);
  await db.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES ('barn', ?, 'now', 'test')`)
    .bind(JSON.stringify({ load_positions: 1, latest_return: '20:00' })).run();
  const read = await readBarnSettings(db);
  eq('a row: the owner\'s numbers', [read.load_positions, read.latest_return_min, read.stored], [1, 20 * 60, true]);

  /* One all-day driver, one far customer that cannot be back by 7 PM: the return limit decides it. */
  const late = (latest) => buildOptInput({
    orders: [{ id: 'lr1', customer_name: 'ZZ Return Quince', address: '1 Invented Way', package: 'JUNIOR', service: 'STACKED',
      order_status: 'ASSIGNED', items: [{ package: 'JUNIOR', quantity: 1 }], time_commitment: '6:00pm-7:00pm' }],
    standards: STD, loadPoint: { id: 'barn', name: 'The barn' },
    assumptions: defaultAssumptions({ dayLatestReturnMin: latest }),
    drivers: [{ id: 'lrd', display_name: 'ZZ Return Driver', training_status: 'READY' }],
    trucks: [{ id: 'lrt', driver_id: 'lrd', name: 'T', capacity_evidence: 'OBSERVED', capacity_juniors: 1.55 }],
    availability: [{ driver_id: 'lrd', response: 'YES', requested_start: '14:00' }],
    matrix: { size: 2, providerName: 't', trafficAware: false, buckets: [480], basis: 'REAL_ROAD_DATA',
      minutes: (i, j) => (i === j ? 0 : 50), miles: () => 20, peakSpread: () => 1 } });
  eq('back by 7 PM: a 6-7 PM customer 50 minutes out (finished 6:55) cannot be home in time', solve(late(19 * 60)).solution.unassigned.length, 1);
  eq('the owner allows 8:15 PM: served (home about 7:50)', solve(late(20 * 60 + 15)).solution.unassigned.length, 0);
}

console.log('\n== 4. arrive inside it, or be done by it ==');
{
  eq('the website\'s 8:00am-6:00pm is kept by the arrival', commitmentInterval('8:00am-6:00pm').measures, 'ARRIVAL');
  eq('10:00am-6:00pm too', commitmentInterval('10:00am-6:00pm').measures, 'ARRIVAL');
  eq('an appointment (12:00pm-2:00pm) keeps the finish', commitmentInterval('12:00pm-2:00pm').measures, 'FINISH');
  eq('a done-by (before 11am) keeps the finish', commitmentInterval('before 11am').measures, 'FINISH');
  eq('two windows keep the finish', commitmentInterval('8:00am-10:00am or 1:00pm-6:00pm').measures, 'FINISH');
  eq('an exclusion keeps the finish', commitmentInterval('8:00am-6:00pm except 10:00am-11:00am').measures, 'FINISH');
  eq('the line is six hours', WIDE_WINDOW_MINUTES, 360);
  eq('finishLimit: an arrival window lets a 55-minute visit run 55 past the end', finishLimit({ start: 480, end: 1080 }, 'ARRIVAL', 55), 1135);
  eq('finishLimit: a finish window does not', finishLimit({ start: 720, end: 840 }, 'FINISH', 55), 840);
  /* The approval preflight's walk: an 8-6 customer reached at 5:40 is MET; a 12-2 customer reached at 1:40 is not. */
  const late = checkCommitments([{ id: 'w', customer_name: 'ZZ Window Rowan', service_minutes: 55, time_commitment: '8:00am-6:00pm' }],
    { startMinutes: 17 * 60 + 28, firstLegMinutes: 12 });
  eq('preflight: arriving 5:40 for 8-6 (finishing 6:35) keeps the promise', late.conflict_count, 0);
  const appt = checkCommitments([{ id: 'a', customer_name: 'ZZ Window Sorrel', service_minutes: 55, time_commitment: '12:00pm-2:00pm' }],
    { startMinutes: 13 * 60 + 28, firstLegMinutes: 12 });
  eq('preflight: arriving 1:40 for 12-2 (finishing 2:35) does not', appt.conflict_count, 1);
  eq('route card: 8-6 arriving 5:40 finishing 6:35 keeps it',
    keepsPromise({ committed: true, commitment_intervals: [{ start: 480, end: 1080 }], commitment_measures: 'ARRIVAL', planned_arrival_min: 1060, planned_departure_min: 1115 }), true);
  eq('route card: 12-2 arriving 1:40 finishing 2:35 does not',
    keepsPromise({ committed: true, commitment_intervals: [{ start: 720, end: 840 }], commitment_measures: 'FINISH', planned_arrival_min: 820, planned_departure_min: 875 }), false);
  /* The planner: one driver free from 4:30 PM, one 8-6 Junior 20 minutes out. Arrival ~5:10: only reachable as an
     arrival window (finish 6:05). As an appointment-length window ending at 6 it would be refused. */
  const one = (tc) => buildOptInput({
    orders: [{ id: 'aw1', customer_name: 'ZZ Arrive Tamarack', address: '2 Invented Way', package: 'JUNIOR', service: 'STACKED',
      order_status: 'ASSIGNED', items: [{ package: 'JUNIOR', quantity: 1 }], time_commitment: tc }],
    standards: STD, loadPoint: { id: 'barn', name: 'The barn' }, assumptions: defaultAssumptions(),
    drivers: [{ id: 'awd', display_name: 'ZZ Arrive Driver', training_status: 'READY' }],
    trucks: [{ id: 'awt', driver_id: 'awd', name: 'T', capacity_evidence: 'OBSERVED', capacity_juniors: 1.55 }],
    availability: [{ driver_id: 'awd', response: 'YES', requested_start: '16:30' }],
    matrix: { size: 2, providerName: 't', trafficAware: false, buckets: [480], basis: 'REAL_ROAD_DATA',
      minutes: (i, j) => (i === j ? 0 : 20), miles: () => 8, peakSpread: () => 1 } });
  const wide = recommendPlan(one('8:00am-6:00pm'));
  eq('planner: an 8-6 customer reached ~5:10 is served (arrival inside the window)', wide.unassigned.length, 0);
  const st = wide.assignments[0] && wide.assignments[0].stops[0];
  ok('  and the stop carries the customer\'s own window and how it is measured', st && st.commitment_intervals[0].end === 1080 && st.commitment_measures === 'ARRIVAL', st);
  eq('planner: a 4-6 appointment reached ~5:10 (finishing ~6:05) is not', recommendPlan(one('4:00pm-6:00pm')).unassigned.length, 1);
}

console.log('\n== 5. DEFAULT tries every committed driver when somebody is left out ==');
{
  /* The old search on the old barn, so the first plan leaves customers out; recommendPlan then tries the whole crew. */
  const p = old(() => recommendPlan(sunday({ positions: 1 })));
  const retry = p.owner && p.owner.crew_retry;
  const idleBefore = retry && retry.idle_driver_ids && retry.idle_driver_ids.length;
  if (retry) {
    ok('when a committed driver sat home with customers left out, the whole crew was tried', retry.tried === true, retry);
    ok('  and kept only if it left fewer out', retry.kept ? retry.left_out_after < retry.left_out_before : retry.left_out_after >= retry.left_out_before, retry);
  } else {
    ok('every committed driver already had work, so nothing needed retrying', p.assignments.length === 4 || !p.unassigned.length, { drivers: p.assignments.length, idleBefore });
  }
  /* A synthetic case that always triggers it: two drivers, the cheap one cannot reach the second customer in time,
     and with the retry switched off the plan keeps the second driver home. */
  const two = buildOptInput({
    orders: [
      { id: 'cr1', customer_name: 'ZZ Crew Umber', address: '3 Invented Way', package: 'JUNIOR', service: 'STACKED', order_status: 'ASSIGNED',
        items: [{ package: 'JUNIOR', quantity: 1 }], time_commitment: '9:00am-11:00am' },
      { id: 'cr2', customer_name: 'ZZ Crew Viridian', address: '4 Invented Way', package: 'JUNIOR', service: 'STACKED', order_status: 'ASSIGNED',
        items: [{ package: 'JUNIOR', quantity: 1 }], time_commitment: '9:00am-11:00am' }],
    standards: STD, loadPoint: { id: 'barn', name: 'The barn' }, assumptions: defaultAssumptions(),
    drivers: [{ id: 'crA', display_name: 'ZZ Crew A', training_status: 'READY' }, { id: 'crB', display_name: 'ZZ Crew B', training_status: 'READY' }],
    trucks: [{ id: 'ctA', driver_id: 'crA', name: 'A', capacity_evidence: 'OBSERVED', capacity_juniors: 2.2 },
             { id: 'ctB', driver_id: 'crB', name: 'B', capacity_evidence: 'OBSERVED', capacity_juniors: 1.55 }],
    availability: [{ driver_id: 'crA', response: 'YES' }, { driver_id: 'crB', response: 'YES' }],
    matrix: { size: 3, providerName: 't', trafficAware: false, buckets: [480], basis: 'REAL_ROAD_DATA',
      minutes: (i, j) => (i === j ? 0 : (i === 0 || j === 0 ? 40 : 30)), miles: () => 10, peakSpread: () => 1 } });
  const both = recommendPlan(two);
  eq('two 9-11 customers 40 minutes out: both served (two drivers)', both.unassigned.length, 0);
  eq('  by two drivers', both.assignments.length, 2);
}

console.log('\n== 6. a pin is accepted when it leaves nobody MORE out ==');
{
  const plan = (stops, { unassigned = [], violations = 0 } = {}) => ({
    objective: { violations, paid_minutes: 100, labor_cents: 2667, reloads: 0 },
    assignments: stops.length ? [{ driver_id: 'd1', stops: stops.map((id) => ({ order_id: id })) }] : [],
    unassigned: unassigned.map((id) => ({ order_id: id })) });
  const day = plan(['a', 'b', 'c'], { unassigned: ['x', 'y'] });
  const sameCount = pinIsSafe(day, plan(['a', 'b', 'x'], { unassigned: ['c', 'y'] }));
  eq('the day already leaves 2 out; a pin that leaves 2 out (different ones) is accepted', sameCount.safe, true);
  eq('  and says who changed places', [sameCount.lost_order_ids, sameCount.back_on_order_ids], [['c'], ['x']]);
  eq('  and who is still off the route', sameCount.unserved_order_ids.sort(), ['c', 'y']);
  eq('a pin that leaves fewer out is accepted', pinIsSafe(day, plan(['a', 'b', 'c', 'x'], { unassigned: ['y'] })).safe, true);
  const worse = pinIsSafe(day, plan(['a', 'b'], { unassigned: ['c', 'x', 'y'] }));
  eq('a pin that leaves MORE out is refused', [worse.safe, worse.reason], [false, 'UNSERVED']);
  ok('  in words that say how many were already off', /1 more|another/.test(worse.says) && /2 already are off/.test(worse.says), worse.says);
  eq('a customer who silently vanishes still counts as left out', pinIsSafe(plan(['a', 'b']), plan(['b'])).safe, false);
  eq('a broken promise is still refused', pinIsSafe(day, plan(['c', 'b', 'a'], { unassigned: ['x', 'y'], violations: 1 })).safe, false);
  const r = planWithPins({ build: (extra) => ({ extra }),
    recommend: (inp) => (inp.extra && inp.extra.driverPins && inp.extra.driverPins.length ? plan(['x', 'b', 'c'], { unassigned: ['a', 'y'] }) : day),
    pins: [{ order_id: 'x', kind: 'DRIVER', target_driver_id: 'd1' }] });
  eq('planWithPins keeps the pinned plan on a short day', r.pinned, true);
  eq('  and carries who is still off the route', r.unserved.sort(), ['a', 'y']);
}

console.log('\n== 7. a deferred order leaves the whole-day check ==');
{
  const { db, raw } = freshDb();
  raw.exec('PRAGMA foreign_keys = OFF;');
  const D = '2031-10-25', ts = '2031-10-20T12:00:00.000Z';
  for (const [id, name] of [['dfo1', 'ZZ Defer Wren'], ['dfo2', 'ZZ Defer Yarrow'], ['dfo3', 'ZZ Defer Zinnia']]) {
    raw.prepare(`INSERT INTO orders (id, canonical_key, customer_name, phone, address, package, order_status, created_at, updated_at, planned_date, requested_date)
      VALUES (?, ?, ?, '555-0101', '1 Invented Way', 'JUNIOR', 'ASSIGNED', ?, ?, ?, ?)`).run(id, 'ck-' + id, name, ts, ts, D, D);
  }
  raw.prepare(`INSERT INTO plan_commits (id, delivery_date, plan_id, input_hash, idempotency_key, status, committed_state_json, created_at, created_by)
    VALUES ('pcm_dfr', ?, 'plan_x', 'h', 'k-dfr', 'COMMITTED', ?, ?, 'test')`).run(D,
    JSON.stringify({ routes: [{ driver_id: 'drv1', stops: [{ order_id: 'dfo1' }, { order_id: 'dfo2' }, { order_id: 'dfo3' }] }] }), ts);
  eq('all three were promised by the last approval', await eligibleOrderIds(db, D), ['dfo1', 'dfo2', 'dfo3']);
  /* What POST /defer writes: planned_date moves, the deferral FROM this day is recorded. */
  raw.prepare(`UPDATE orders SET planned_date = '2031-10-27', deferred_from_date = ?, deferred_at = ? WHERE id = 'dfo2'`).run(D, ts);
  /* An edit to another day with no deferral recorded is still held (that is a silent drop, not a decision). */
  raw.prepare(`UPDATE orders SET planned_date = '2031-10-27' WHERE id = 'dfo3'`).run();
  eq('the deferred order leaves the day; the merely re-dated one is still held', await eligibleOrderIds(db, D), ['dfo1', 'dfo3']);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
