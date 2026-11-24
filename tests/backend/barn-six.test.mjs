/* THE BARN LOADS UP TO SIX TRUCKS AT ONCE (barn-six-1, owner Sun 2026-11-23 night).
 *
 * Bray: "We can load multiple trucks at the same time... all the guys have been doing that at the same time. We've
 * been able to fit up to six in there, so you need to remember that when you're doing planning."
 *
 * Before: barn.load_positions was capped at 1..4 and a stored 6 silently became the default 2; the planner's hot
 * path loaded the MORNING one truck at a time (POOLED), so on a six-truck morning the sixth truck "left" hours after
 * it really does; and PARALLEL (every driver loads his own truck) had no limit at all.
 *
 * This suite holds:
 *   1. the setting: 1..8 accepted (6 and 8 too), 0 and 9 refused, a stored 6 stays 6;
 *   2. the morning (barn.ts PARALLEL): every driver loads his own truck in one of the barn's positions, never more at
 *      once than the setting, staggered told times included; POOLED and SPLIT2 do not read the setting;
 *   3. the planner (schedule.ts): six drivers at the barn together with 6 positions load six at once and every truck
 *      leaves within one load of 8:00; with 3 positions never more than 3 load at once, morning and reloads together;
 *      with 1 position the day is planned exactly as before (POOLED).
 *
 * No server.   node tests/backend/barn-six.test.mjs */

import { buildOptInput, defaultAssumptions } from '../../functions/_lib/optimizer/adapter.mjs';
import { simulateBarnWith } from '../../functions/_lib/optimizer/vendor/optimizer/barn.ts';
import { scheduleDay, MORNING_PARALLEL } from '../../functions/_lib/optimizer/vendor/optimizer/schedule.ts';
import { barnFrom, validateBarnSetting, assumptionOverrides, BARN_DEFAULTS } from '../../functions/_lib/barn-settings.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* Most trucks loading at the same instant, over [start, end) intervals. */
function maxAtOnce(intervals) {
  const ev = [];
  for (const [s, e] of intervals) { if (e > s + 1e-9) { ev.push([s, 1]); ev.push([e, -1]); } }
  ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]);   // an end before a start at the same minute
  let n = 0, most = 0;
  for (const [, d] of ev) { n += d; most = Math.max(most, n); }
  return most;
}
const morning = (b) => [...b.loadStart.keys()].map((d) => [b.loadStart.get(d), b.depart.get(d)]);

console.log('\n== 1. the setting: up to 8 positions ==');
{
  ok('6 positions accepted', validateBarnSetting('load_positions', 6).ok && validateBarnSetting('load_positions', 6).value === 6);
  ok('8 positions accepted (headroom past the 6 that fit)', validateBarnSetting('load_positions', 8).ok);
  ok('5 positions accepted (was refused before barn-six-1)', validateBarnSetting('load_positions', 5).ok);
  ok('1 position still accepted', validateBarnSetting('load_positions', 1).ok);
  ok('9 positions refused', !validateBarnSetting('load_positions', 9).ok);
  ok('0 positions refused', !validateBarnSetting('load_positions', 0).ok);
  ok('2.5 positions refused', !validateBarnSetting('load_positions', 2.5).ok);
  eq('the refusal names the range', validateBarnSetting('load_positions', 9).says, 'load_positions must be a whole number from 1 to 8');
  eq('a stored 6 stays 6 (it used to fall back to 2)', barnFrom({ load_positions: 6, latest_return: '21:00' }).load_positions, 6);
  eq('  and reaches the planner', assumptionOverrides(barnFrom({ load_positions: 6, latest_return: '21:00' })),
    { reloadPositions: 6, dayLatestReturnMin: 21 * 60 });
  eq('a stored 9 is still the default', barnFrom({ load_positions: 9 }).load_positions, BARN_DEFAULTS.load_positions);
  eq('the default for a missing row is unchanged (2)', barnFrom(null).load_positions, 2);
}

console.log('\n== 2. the morning: each driver loads his own truck, never more at once than the barn holds ==');
{
  const six = [0, 1, 2, 3, 4, 5];
  const req = six.map((d) => ({ driverIndex: d, workMinutes: 32, earliestArrival: 480, urgency: 600 + d, routeMinutes: 100 }));
  const together = new Map(six.map((d) => [d, 480]));
  const a6 = defaultAssumptions({ reloadPositions: 6 });
  const p6 = simulateBarnWith(req, together, a6, six, 'PARALLEL');
  eq('6 positions, 6 trucks at 8:00: six load at once', maxAtOnce(morning(p6)), 6);
  ok('  every truck starts the minute its driver is ready (8:08)', six.every((d) => p6.loadStart.get(d) === 480 + a6.barnStartupMinutes),
    six.map((d) => p6.loadStart.get(d)));
  ok('  and nobody waits', six.every((d) => p6.helping.get(d) === 0));

  const a3 = defaultAssumptions({ reloadPositions: 3 });
  const p3 = simulateBarnWith(req, together, a3, six, 'PARALLEL');
  eq('3 positions, 6 trucks at 8:00: never more than 3 at once', maxAtOnce(morning(p3)), 3);
  const firstWave = six.filter((d) => p3.loadStart.get(d) === 488).sort();
  eq('  the first three in the loading order go first', firstWave, [0, 1, 2]);
  ok('  the other three start the minute a position frees (8:40)', [3, 4, 5].every((d) => p3.loadStart.get(d) === 488 + 32),
    [3, 4, 5].map((d) => p3.loadStart.get(d)));
  ok('  and their wait is on the record', [3, 4, 5].every((d) => p3.helping.get(d) === 32));

  /* Told barn times 8:00, 8:30, 9:00 ... with a 45-minute load: 2 positions, never 3 at once. */
  const loadMin = 45;
  const reqS = six.map((d) => ({ driverIndex: d, workMinutes: loadMin, earliestArrival: 480 + 30 * d, urgency: 900, routeMinutes: 100 }));
  const stag = new Map(six.map((d) => [d, 480 + 30 * d]));
  const ps2 = simulateBarnWith(reqS, stag, defaultAssumptions({ reloadPositions: 2 }), six, 'PARALLEL');
  eq('staggered told times (8:00, 8:30, 9:00 ...), 2 positions: two load at once, never three', maxAtOnce(morning(ps2)), 2);
  ok('  nobody is held up: each truck starts when its driver is ready', six.every((d) => ps2.loadStart.get(d) === 480 + 30 * d + 8),
    six.map((d) => ps2.loadStart.get(d)));
  const ps1 = simulateBarnWith(reqS, stag, defaultAssumptions({ reloadPositions: 1 }), six, 'PARALLEL');
  eq('  the same morning with 1 position: one at a time', maxAtOnce(morning(ps1)), 1);
  ok('  and the second truck waits for the first', ps1.loadStart.get(1) === ps1.depart.get(0), [ps1.loadStart.get(1), ps1.depart.get(0)]);

  /* POOLED and SPLIT2 are the crew's ways of working and do not read the setting. */
  const pooled = (n) => simulateBarnWith(req, together, defaultAssumptions({ reloadPositions: n }), six, 'POOLED');
  const split = (n) => simulateBarnWith(req, together, defaultAssumptions({ reloadPositions: n }), six, 'SPLIT2');
  const flat = (b) => JSON.stringify([b.order, [...b.loadStart], [...b.depart], [...b.helpers], [...b.helping], b.strategy]);
  eq('POOLED with 1 position = POOLED with 6 (one truck at a time, every hand on it)', flat(pooled(1)), flat(pooled(6)));
  eq('  one at a time', maxAtOnce(morning(pooled(6))), 1);
  eq('SPLIT2 with 1 position = SPLIT2 with 6', flat(split(1)), flat(split(6)));
}

console.log('\n== 3. the planner: a six-truck morning ==');
/* Six drivers free all day, six one-Junior customers 20-30 minutes out who must have it by 11 AM. One load each. */
function day(positions, { stops = 6, window = '8:00am-11:00am' } = {}) {
  const ids = Array.from({ length: 6 }, (_, i) => 'bsd' + i);
  return buildOptInput({
    orders: Array.from({ length: stops }, (_, i) => ({ id: 'bs' + i, customer_name: 'ZZ Barn Six ' + i, address: (i + 1) + ' Invented Way',
      package: 'JUNIOR', service: 'DUMPED', order_status: 'ASSIGNED', amount_due_cents: 29500,
      items: [{ package: 'JUNIOR', quantity: 1 }], time_commitment: window, time_window: window })),
    standards: { rev: 1, packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } } },
    loadPoint: { id: 'barn', name: 'The barn' },
    assumptions: defaultAssumptions({ reloadPositions: positions }),
    drivers: ids.map((id) => ({ id, display_name: 'ZZ ' + id, training_status: 'READY' })),
    trucks: ids.map((id, i) => ({ id: 'bst' + i, driver_id: id, name: 'T' + i, capacity_evidence: 'OBSERVED', capacity_juniors: 1.55 })),
    availability: ids.map((id) => ({ driver_id: id, response: 'YES' })),
    matrix: { size: stops + 1, providerName: 'barn-six', trafficAware: false, buckets: [480], degraded: false, basis: 'REAL_ROAD_DATA',
      minutes: (i, j) => (i === j ? 0 : (i === 0 || j === 0) ? 20 + 2 * ((i + j) % 6) : 15), miles: () => 10, peakSpread: () => 1 }
  });
}
/* One driver, one load, one customer: driver d takes stop d. */
const oneEach = (input) => ({ driverLoads: input.drivers.map((_, d) => d < input.stops.length
  ? [{ loadPointId: input.homeBaseId, stops: [d] }] : []), unassigned: [] });
const barnLoads = (sch) => sch.drivers.flatMap((s) => s.loads.map((l) => [l.loadStart, l.loadStart + l.loadElapsedMinutes]));
const firstLoads = (sch) => sch.drivers.map((s) => [s.loads[0].loadStart, s.loads[0].loadStart + s.loads[0].loadElapsedMinutes]);
{
  const in6 = day(6);
  eq('the day: 6 customers, 6 drivers, one barn', [in6.stops.length, in6.drivers.length, in6.loadPoints.length], [6, 6, 1]);
  for (const detail of [false, true]) {
    const tag = detail ? '(the displayed plan)' : '(the search\'s hot path)';
    const s6 = scheduleDay(oneEach(in6), in6, detail);
    ok('6 positions ' + tag + ': feasible, every 8-11 customer kept', s6.feasible, s6.violations);
    eq('  each driver loads his own truck (PARALLEL)', s6.loadingStrategy, 'PARALLEL');
    eq('  six trucks load at once', maxAtOnce(firstLoads(s6)), 6);
    const lastOut = Math.max(...s6.drivers.map((s) => s.loads[0].depart));
    const oneLoad = Math.max(...s6.drivers.map((s) => s.loads[0].loadElapsedMinutes));
    ok('  the last truck leaves within one load of its driver being ready, not hours later', lastOut <= Math.max(...s6.drivers.map((s) => s.arriveBarn)) + 8 + oneLoad + 1e-6,
      { lastOut, oneLoad, arrive: s6.drivers.map((s) => s.arriveBarn) });
  }

  const in3 = day(3);
  for (const detail of [false, true]) {
    const tag = detail ? '(displayed)' : '(hot path)';
    const s3 = scheduleDay(oneEach(in3), in3, detail);
    ok('3 positions ' + tag + ': never more than 3 trucks loading at once, morning and reloads together',
      maxAtOnce(barnLoads(s3)) <= 3, { most: maxAtOnce(barnLoads(s3)), strategy: s3.loadingStrategy });
  }

  /* Reloads share the same positions as a PARALLEL morning: 12 customers on 6 one-and-a-half Junior trucks means a
     reload each, and with 3 positions no more than 3 trucks are ever at the tailgates. */
  const in3r = day(3, { stops: 12, window: '8:00am-6:00pm' });
  const twoEach = { driverLoads: in3r.drivers.map((_, d) => [{ loadPointId: in3r.homeBaseId, stops: [d] }, { loadPointId: in3r.homeBaseId, stops: [d + 6] }]), unassigned: [] };
  for (const detail of [false, true]) {
    const s = scheduleDay(twoEach, in3r, detail);
    ok('3 positions, a reload each ' + (detail ? '(displayed)' : '(hot path)') + ': feasible and never more than 3 at once',
      s.feasible && maxAtOnce(barnLoads(s)) <= 3, { feasible: s.feasible, most: maxAtOnce(barnLoads(s)), strategy: s.loadingStrategy, v: s.violations });
  }

  /* With 1 position the day is planned exactly as before barn-six-1 (the switch off = the old code). */
  const in1 = day(1, { window: '8:00am-6:00pm' });
  const flat = (s) => JSON.stringify([s.loadingStrategy, s.barnOrder, s.feasible, s.drivers.map((x) => [x.arriveBarn, x.end, x.loads.map((l) => [l.loadStart, l.depart])])]);
  for (const detail of [false, true]) {
    const now = scheduleDay(oneEach(in1), in1, detail);
    MORNING_PARALLEL.enabled = false;
    let before;
    try { before = scheduleDay(oneEach(in1), in1, detail); } finally { MORNING_PARALLEL.enabled = true; }
    eq('1 position ' + (detail ? '(displayed)' : '(hot path)') + ': the same day as before barn-six-1', flat(now), flat(before));
    eq('  one truck at a time', maxAtOnce(firstLoads(now)), 1);
  }
  /* And the switch is what made the six-position morning: off, the hot path loads one at a time. */
  MORNING_PARALLEL.enabled = false;
  let off;
  try { off = scheduleDay(oneEach(in6), in6, false); } finally { MORNING_PARALLEL.enabled = true; }
  eq('switch off, 6 positions (hot path): one truck at a time, as before', [off.loadingStrategy, maxAtOnce(firstLoads(off))], ['POOLED', 1]);
}

console.log(`\nPASSED ${passes}  FAILED ${failures}`);
process.exit(failures ? 1 : 0);
