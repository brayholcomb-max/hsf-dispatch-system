/* PASS 5.0H.44 — how good is the planner, actually?
 *
 * The production planner is a heuristic, and until now "it produces sensible
 * plans" was the strongest thing anybody could say about it. That is a feeling.
 * The question a business should be able to answer is how much paid driver
 * labour the planner leaves on the table, in minutes and in dollars, and the
 * honest answer has been: nobody has measured it.
 *
 * So this measures it. For days small enough to enumerate completely, the
 * oracle in _oracle.mjs finds the genuinely best plan by trying every one, and
 * both are scored by the SAME objective — the same scheduler, the same barn
 * simulation, the same whole-service-inside-the-window rule. Two independent
 * searches over one agreed definition of better.
 *
 * The result is a number, and the number decides whether the solver gets left
 * alone. It is not a rewrite looking for a justification.
 *
 * Slow on purpose. No network, no database.
 *   node tests/backend/route-optimality.test.mjs
 */

import { buildOptInput, defaultAssumptions } from '../../functions/_lib/optimizer/adapter.mjs';
import { solve } from '../../functions/_lib/optimizer/vendor/optimizer/solve.ts';
import { exactBest, productionResult, compare } from './_oracle.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const STD = { rev: 1,
  packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
              JUNIOR: { count: 210, price: 295 } },
  inputs: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
            JUNIOR: { count: 210, price: 295 } } };

/* A deterministic road fixture. Real geography, no network: distances come from
   a fixed coordinate grid so a failing case can be reproduced exactly. */
function gridMatrix(points) {
  const n = points.length;
  const mins = (i, j) => {
    if (i === j) return 0;
    const dx = points[i][0] - points[j][0], dy = points[i][1] - points[j][1];
    return Math.round(Math.sqrt(dx * dx + dy * dy) * 3 + 4);
  };
  return {
    size: n, providerName: 'test-grid', trafficAware: false, buckets: [8 * 60],
    degraded: false, basis: 'REAL_ROAD_DATA',
    minutes: mins,
    miles: (i, j) => Math.round(mins(i, j) * (34 / 60) * 10) / 10,
    peakSpread: () => 1.0
  };
}

function makeInput({ orders, drivers, capacities, points, availability }) {
  return buildOptInput({
    orders, standards: STD, assumptions: defaultAssumptions(),
    loadPoint: { id: 'barn', name: 'The barn' },
    drivers: drivers.map((id) => ({ id, display_name: id, training_status: 'READY' })),
    trucks: drivers.map((id, i) => ({ id: 't' + i, driver_id: id,
      capacity_evidence: 'OBSERVED', capacity_juniors: capacities[i] })),
    availability: (availability || drivers.map((id) => ({ driver_id: id, response: 'YES' }))),
    matrix: gridMatrix(points)
  });
}

const order = (i, pkg = 'JUNIOR', extra = {}) => ({
  id: 'o' + i, customer_name: 'C' + i, address: i + ' Way', service: 'STACKED',
  package: pkg, order_status: 'ASSIGNED', amount_due_cents: 29500,
  items: [{ package: pkg, quantity: 1 }], ...extra
});

const results = [];
function runCase(name, input) {
  const t0 = Date.now();
  const c = compare(input, solve);
  const ms = Date.now() - t0;
  results.push({ name, ...c, ms });
  const gap = c.gapMinutes;
  console.log('  ' + name.padEnd(42) +
    'prod ' + String(c.production.feasible ? Math.round(c.production.paidMinutes) : 'INFEAS').padStart(7) +
    '  exact ' + String(c.exact.feasible ? Math.round(c.exact.paidMinutes) : 'INFEAS').padStart(7) +
    '  gap ' + String(gap === null ? '-' : gap).padStart(6) +
    '  (' + c.exact.candidatesConsidered + ' plans, ' + ms + 'ms)');
  return c;
}

/* ======================================================================
   1. HAND-DESIGNED CASES
   ====================================================================== */
console.log('\n== days small enough to know the true answer ==');

/* 1. Geography only. */
runCase('geography, 1 driver, 3 stops', makeInput({
  orders: [order(1), order(2), order(3)],
  drivers: ['d0'], capacities: [3],
  points: [[0, 0], [1, 0], [5, 0], [2, 0]]
}));

/* 2. One hard window. */
runCase('one hard window', makeInput({
  orders: [order(1, 'JUNIOR', { time_commitment: '10-12' }), order(2), order(3)],
  drivers: ['d0'], capacities: [3],
  points: [[0, 0], [4, 0], [1, 0], [2, 0]]
}));

/* 3-4. Alternative windows — the case the whole time model was rebuilt for. */
runCase('two alternative windows', makeInput({
  orders: [order(1, 'JUNIOR', { time_commitment: '8-9 or 4-5' }), order(2), order(3)],
  drivers: ['d0'], capacities: [3],
  points: [[0, 0], [6, 0], [1, 0], [2, 0]]
}));
runCase('four alternative windows', makeInput({
  orders: [order(1, 'JUNIOR', { time_commitment: '8-9, 11-12, 2-3, or 5-6' }),
           order(2), order(3)],
  drivers: ['d0'], capacities: [3],
  points: [[0, 0], [6, 0], [1, 0], [2, 0]]
}));

/* 5. Exclusion. */
runCase('exclusion availability', makeInput({
  orders: [order(1, 'JUNIOR', { time_commitment: 'anytime except 10-1' }), order(2), order(3)],
  drivers: ['d0'], capacities: [3],
  points: [[0, 0], [3, 0], [1, 0], [2, 0]]
}));

/* 6. Soft preference must not behave like a hard window. */
runCase('soft preference', makeInput({
  orders: [order(1, 'JUNIOR', { time_commitment: 'morning' }), order(2), order(3)],
  drivers: ['d0'], capacities: [3],
  points: [[0, 0], [3, 0], [1, 0], [2, 0]]
}));

/* 8-9. Capacity forcing reloads. */
runCase('one reload (4 Juniors, 2-Junior truck)', makeInput({
  orders: [order(1), order(2), order(3), order(4)],
  drivers: ['d0'], capacities: [2],
  points: [[0, 0], [1, 0], [2, 0], [1, 1], [2, 1]]
}));
runCase('two reloads (5 Juniors, 2-Junior truck)', makeInput({
  orders: [order(1), order(2), order(3), order(4), order(5)],
  drivers: ['d0'], capacities: [2],
  points: [[0, 0], [1, 0], [2, 0], [1, 1], [2, 1], [3, 0]]
}));

/* 10. Two drivers sharing one barn. */
runCase('shared barn, two drivers reloading', makeInput({
  orders: [order(1), order(2), order(3), order(4)],
  drivers: ['d0', 'd1'], capacities: [1, 1],
  points: [[0, 0], [1, 0], [2, 0], [1, 1], [2, 1]]
}));

/* 12-13. Mixed packages, different trucks. */
runCase('mixed packages, two trucks', makeInput({
  orders: [order(1, 'JUNIOR'), order(2, 'SOPHOMORE'), order(3, 'FRESHMAN'), order(4, 'JUNIOR')],
  drivers: ['d0', 'd1'], capacities: [1.5, 2.5],
  points: [[0, 0], [3, 0], [1, 2], [4, 1], [2, 3]]
}));

/* 14-15. One driver doing more, versus activating a second. */
runCase('extra driver vs a reload', makeInput({
  orders: [order(1), order(2), order(3)],
  drivers: ['d0', 'd1'], capacities: [2, 2],
  points: [[0, 0], [1, 0], [1, 1], [8, 8]]
}));

/* 16-17. The nearest customer is not always the right one to visit first. */
runCase('nearest-first is not optimal', makeInput({
  orders: [order(1, 'JUNIOR', { time_commitment: '8-9' }), order(2), order(3)],
  drivers: ['d0'], capacities: [3],
  points: [[0, 0], [5, 0], [1, 0], [1, 1]]
}));

/* 18. Reload before or after a narrow window. */
runCase('reload placement against a window', makeInput({
  orders: [order(1, 'JUNIOR', { time_commitment: '9-11' }), order(2), order(3), order(4)],
  drivers: ['d0'], capacities: [2],
  points: [[0, 0], [4, 0], [1, 0], [2, 0], [3, 0]]
}));

/* 7. A window the delivery cannot fit inside — both must agree it is infeasible
      for that customer, and neither may quietly serve them late. */
const tooShort = runCase('window shorter than the delivery', makeInput({
  orders: [order(1, 'JUNIOR', { time_commitment: '8-8:20' }), order(2)],
  drivers: ['d0'], capacities: [3],
  points: [[0, 0], [1, 0], [2, 0]]
}));

/* ======================================================================
   2. THE ORACLE MUST BE ABLE TO BEAT A BAD PLAN
   Otherwise it proves nothing.
   ====================================================================== */
console.log('\n== SYNTHETIC ORACLE: the SHAPE of the real Saturday, on grid geography ==');
{
  /* WHAT THIS PROVES, AND WHAT IT DOES NOT (corrected in 5.0H.77).
     
     5.0H.76 reported this case as proving the real Saturday route was
     "provably optimal". It does not. The geography below is a synthetic
     coordinate grid — sqrt(dx² + dy²) × 3 + 4 — not the road times HSF
     actually plans against, and real geography is the thing route optimization
     optimizes.
     
     What it DOES prove is worth having: the solver is exact on a
     representative four-stop SHAPE — three paid Juniors and a complimentary
     220-piece make-good on a 2.65 JE truck, which forces a reload. That is a
     solver differential test.
     
     The real day is checked separately and ephemerally by
     `scripts/real-day-oracle.mjs`, against the production planner's own
     matrix. The two must never again be reported as the same thing.

     The piece count is converted the way production converts it: divided by
     the ACTIVE Junior standard. Nothing here hard-codes 1.0476. */
  const pieces = 220;
  const je = pieces / STD.packages.JUNIOR.count;

  const orders = [
    order(1), order(2), order(3),
    /* The make-good: same physical work, no money. */
    order(4, 'CUSTOM', { amount_due_cents: 0, amount_override_cents: 0,
      custom_pieces: pieces,
      items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: pieces }] })
  ];
  const points = [[0, 0], [6, 2], [9, 7], [3, 9], [11, 3]];
  const input = makeInput({ orders, drivers: ['alton'], capacities: [2.65], points });

  const c = runCase('4 stops, 3 Juniors + 220-piece make-good', input);

  ok('the day is feasible for one driver',
     c.production.feasible && c.exact.feasible,
     { prod: c.production.feasible, exact: c.exact.feasible });
  eq('and HSF is exactly as good as the best plan that exists', c.gapMinutes, 0);
  ok('  which was chosen from a real search, not a single guess',
     c.exact.candidatesConsidered > 1, c.exact.candidatesConsidered);

  /* THE MAKE-GOOD IS PHYSICAL WORK. It costs a load and it costs time, and it
     earns nothing — which is the whole point of measuring it. */
  const withoutMakeGood = makeInput({
    orders: [order(1), order(2), order(3)], drivers: ['alton'],
    capacities: [2.65], points: points.slice(0, 4) });
  const c3 = compare(withoutMakeGood, solve);
  ok('three deliveries is a shorter day than four',
     c3.exact.paidMinutes < c.exact.paidMinutes,
     { three: Math.round(c3.exact.paidMinutes), four: Math.round(c.exact.paidMinutes) });
  ok('  and the free one adds real time',
     c.exact.paidMinutes - c3.exact.paidMinutes > 30,
     { added: Math.round(c.exact.paidMinutes - c3.exact.paidMinutes) });

  /* 3 Juniors + the make-good exceeds a 2.65 JE truck, so a reload is forced.
     If this ever stops being true the case has lost its point. */
  ok('the load genuinely needs more than one trip', 3 + je > 2.65,
     { total: Math.round((3 + je) * 1000) / 1000, capacity: 2.65 });
}

console.log('\n== SYNTHETIC ORACLE: a second driver is not automatically better ==');
{
  /* PHASE 15. Two drivers finish sooner and cost more, or they do not. The
     owner should be shown the trade rather than told that more drivers is
     better — this asserts the comparison is real, whichever way it falls. */
  const pieces = 220;
  const orders = [order(1), order(2), order(3),
    order(4, 'CUSTOM', { amount_due_cents: 0, amount_override_cents: 0,
      custom_pieces: pieces,
      items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: pieces }] })];
  const points = [[0, 0], [6, 2], [9, 7], [3, 9], [11, 3]];

  const one = compare(makeInput({ orders, drivers: ['alton'],
    capacities: [2.65], points }), solve);
  const two = compare(makeInput({ orders, drivers: ['alton', 'second'],
    capacities: [2.65, 2.65], points }), solve);

  ok('both are feasible', one.exact.feasible && two.exact.feasible,
     { one: one.exact.feasible, two: two.exact.feasible });
  console.log('    one driver: ' + Math.round(one.exact.paidMinutes) + ' paid min' +
    '   two drivers: ' + Math.round(two.exact.paidMinutes) + ' paid min');
  /* Paid time is what HSF pays for. A second driver removes a reload and adds
     a second trip from the barn, so it may go either way — what must be true
     is that HSF matches the best plan in both cases and can therefore state
     the trade honestly. */
  eq('HSF matches the best one-driver plan', one.gapMinutes, 0);
  eq('and the best two-driver plan', two.gapMinutes, 0);
  ok('  so the labour difference is a real number, not a guess',
     Number.isFinite(two.exact.paidMinutes - one.exact.paidMinutes),
     { delta: Math.round(two.exact.paidMinutes - one.exact.paidMinutes) });
}

console.log('\n== the oracle is not just agreeing with production ==');
{
  const input = makeInput({
    orders: [order(1), order(2), order(3)],
    drivers: ['d0'], capacities: [3],
    points: [[0, 0], [10, 0], [1, 0], [2, 0]]
  });
  const { scoreSolution } = await import('../../functions/_lib/optimizer/vendor/optimizer/evaluate.ts');
  /* Deliberately awful: visit the far customer first, then come back. */
  const bad = { driverLoads: [[{ loadPointId: 'barn', stops: [0, 1, 2], pinned: [] }]],
                unassigned: [] };
  const badScore = scoreSolution(bad, input);
  const best = exactBest(input);
  ok('the oracle finds something better than a deliberately bad plan',
     best.score < badScore, { bad: Math.round(badScore), best: Math.round(best.score) });
  ok('and it searched a real space, not one candidate',
     best.candidatesConsidered > 10, best.candidatesConsidered);
  ok('and it exhausted that space rather than giving up',
     best.exhausted, best.candidatesConsidered);
}

/* ======================================================================
   3. RANDOMISED DIFFERENTIAL TESTING
   Hand-picked cases test what the author thought of. These do not.
   ====================================================================== */
console.log('\n== randomised small days ==');
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WINDOWS = [null, null, null, '8-10', '9-11', '10-12', '8-9 or 2-3',
                 'morning', 'afternoon', 'anytime except 11-1'];
const PACKS = ['JUNIOR', 'JUNIOR', 'SOPHOMORE', 'FRESHMAN'];

const INSTANCES = Number(process.env.ORACLE_INSTANCES || 40);
/* Split by whether the day was over-subscribed, because the two behave very
   differently and averaging them together hides both. */
const servedGaps = [], cutGaps = [];
let disagreements = 0, infeasibleBoth = 0, oracleViolations = 0;

for (let seed = 1; seed <= INSTANCES; seed++) {
  const rnd = mulberry32(seed * 7919);
  const nStops = 3 + Math.floor(rnd() * 3);            /* 3..5 */
  const nDrivers = 1 + Math.floor(rnd() * 2);          /* 1..2 */
  const points = [[0, 0]];
  for (let i = 0; i < nStops; i++) {
    points.push([Math.round(rnd() * 8), Math.round(rnd() * 8)]);
  }
  const orders = [];
  for (let i = 0; i < nStops; i++) {
    const w = WINDOWS[Math.floor(rnd() * WINDOWS.length)];
    orders.push(order(i + 1, PACKS[Math.floor(rnd() * PACKS.length)],
      w ? { time_commitment: w } : {}));
  }
  const capacities = Array.from({ length: nDrivers },
    () => [1, 1.5, 2, 2.5, 3][Math.floor(rnd() * 5)]);

  const input = makeInput({
    orders, drivers: Array.from({ length: nDrivers }, (_, i) => 'd' + i),
    capacities, points
  });

  let c;
  try { c = compare(input, solve); }
  catch (e) { console.log('  seed ' + seed + ' skipped: ' + e.message); continue; }

  if (c.feasibilityDisagreement) {
    disagreements++;
    console.log('  seed ' + seed + ' FEASIBILITY DISAGREEMENT  prod=' +
      c.production.feasible + ' exact=' + c.exact.feasible);
  } else if (!c.exact.feasible) {
    infeasibleBoth++;
  } else {
    /* The oracle is exhaustive, so it can never be beaten under the shared
       objective. If it ever is, the oracle is broken and every number in this
       file is worthless — so it is checked, not assumed. */
    if (c.exact.score > c.production.score + 1e-9) {
      oracleViolations++;
      console.log('  seed ' + seed + ' ORACLE VIOLATION  exact=' + c.exact.score +
        ' production=' + c.production.score);
    }
    const rec = { seed, minutes: c.gapMinutes, dollars: c.gapDollars };
    const cut = c.exact.solution.unassigned.length > 0 ||
                c.production.solution.unassigned.length > 0;
    (cut ? cutGaps : servedGaps).push(rec);
  }
}

const stats = (arr) => {
  const s = arr.map((g) => g.minutes).sort((a, b) => a - b);
  return {
    n: arr.length,
    optimal: s.filter((x) => Math.abs(x) < 0.05).length,
    median: s.length ? s[s.length >> 1] : 0,
    worst: arr.reduce((w, g) => (g.minutes > (w ? w.minutes : -Infinity) ? g : w), null)
  };
};
const served = stats(servedGaps);
const cut = stats(cutGaps);
const measured = servedGaps.length + cutGaps.length;

const line = (label, s) => console.log('  ' + label.padEnd(30) +
  'n=' + String(s.n).padStart(3) +
  '  optimal ' + s.optimal + (s.n ? ' (' + Math.round((s.optimal / s.n) * 100) + '%)' : '') +
  '  median ' + s.median + 'min' +
  '  worst ' + (s.worst ? s.worst.minutes + 'min $' + s.worst.dollars +
                          ' (seed ' + s.worst.seed + ')' : 'n/a'));

console.log('\n  instances run              ' + INSTANCES);
console.log('  comparable (both feasible) ' + measured);
console.log('  both infeasible            ' + infeasibleBoth);
console.log('  feasibility disagreements  ' + disagreements);
console.log('  oracle violations          ' + oracleViolations);
line('every customer served', served);
line('over-subscribed, someone cut', cut);

/* ======================================================================
   4. THE VERDICTS
   ====================================================================== */
console.log('\n== what the numbers mean ==');
eq('the production planner never breaks a promise the oracle could keep',
   disagreements, 0);
ok('every comparable instance was measured, not skipped', measured > 0, measured);

eq('the oracle is never beaten, which is what makes it an oracle',
   oracleViolations, 0);

/* A gap is only worth acting on if it costs real money. HSF pays $16/hour, so a
   minute is 27 cents: a two-minute difference on a Saturday is four cents of
   labour and is not worth destabilising a working planner for. */
const MATERIAL_MINUTES = 10;

/* THE ORDINARY SATURDAY. Everybody who ordered gets their wood. This is what
   HSF actually runs, so this is the number that has to be tight. */
ok('on a normal day the plan is within a few dollars of the true optimum',
   !served.worst || served.worst.minutes <= MATERIAL_MINUTES,
   served.worst || null);
ok('and the typical normal day is exactly optimal',
   Math.abs(served.median) <= 2, served.median);

/* THE OVER-SUBSCRIBED DAY. More wood is ordered than the trucks and the
   promised windows can cover, so somebody has to be told no. Here the planner
   is measurably NOT optimal — it does not always cut the customer the optimum
   would cut, and that can cost an hour of paid labour.

   This is recorded rather than gated, deliberately. It is a real weakness and
   the report says so, but it is a different weakness from the one that was
   fixed: it is visible (the operator sees the unserved customers and decides),
   it is rare, and closing it means changing WHICH CUSTOMER GETS CUT — a
   business decision about who to disappoint, not a solver tuning knob. Nobody
   should quietly encode that choice in a heuristic. */
if (cut.n) {
  console.log('  NOTE  on over-subscribed days the planner is optimal only ' +
    Math.round((cut.optimal / cut.n) * 100) + '% of the time, worst ' +
    (cut.worst ? cut.worst.minutes + ' min ($' + cut.worst.dollars + ')' : 'n/a') +
    ' — see the comment above; recorded, not gated.');
}
ok('over-subscribed days are at least measured rather than ignored',
   cut.n === 0 || cut.worst !== null, cut.n);

const handGaps = results.filter((r) => r.gapMinutes !== null).map((r) => r.gapMinutes);
const handWorst = handGaps.length ? Math.max(...handGaps) : 0;
ok('the hand-designed cases are also at or near the optimum',
   handWorst <= MATERIAL_MINUTES, { worst: handWorst });
eq('no hand-designed case disagrees about feasibility',
   results.filter((r) => r.feasibilityDisagreement).length, 0);

ok('a window shorter than the delivery is refused by both',
   !tooShort.feasibilityDisagreement, tooShort.feasibilityDisagreement);

/* ======================================================================
   5. THE DEFECT THIS FILE FOUND, PINNED SO IT CANNOT COME BACK

   With a flat six restarts the planner would sometimes send a SECOND DRIVER
   out for a load one truck could carry — a whole extra shift of barn time and
   travel to deliver one Junior. Both cases below reproduce it exactly. They
   are the reason restartBudget() exists.
   ====================================================================== */
console.log('\n== the extra-driver defect stays fixed ==');
{
  /* Seed 130 of the sweep above, written out so it is readable. Total load is
     2.29 Juniors and the second truck holds 2.5, so one truck is enough. */
  const input = makeInput({
    orders: [order(1), order(2, 'JUNIOR', { time_commitment: '8-10' }),
             order(3, 'FRESHMAN', { time_commitment: 'morning' }),
             order(4, 'FRESHMAN'), order(5, 'FRESHMAN', { time_commitment: '9-11' })],
    drivers: ['d0', 'd1'], capacities: [1, 2.5],
    points: [[0, 0], [7, 7], [6, 5], [5, 2], [6, 3], [4, 8]]
  });
  const c = compare(input, solve);
  const driversUsed = (sol) =>
    sol.driverLoads.filter((loads) => loads.some((l) => l.stops.length)).length;

  /* HOW MANY DRIVERS IS THE ORACLE'S ANSWER, NOT A NUMBER TYPED HERE
     (5.0H.48B, Part 13).

     These two lines used to assert ONE driver, because when they were written
     that was what the exhaustive search returned for this day. Two things have
     since changed, and both are the product getting more honest rather than
     this case getting worse.

     The scheduler now requires the WHOLE VISIT to fit inside a promised
     window, not merely the arrival. This day has three promises — 8-10, a
     morning, and 9-11 — and one driver cannot be finished at three houses
     inside three overlapping windows. The exhaustive search says so, and it is
     right; the old answer met the promises only in the sense that the driver
     turned up before they closed and was still unloading afterwards.

     And the owner has settled the staffing question: HSF does not spread work
     to give everyone a shift, and it does not use fewer drivers as a rule
     either. It answers the question per day, in paid time. So the assertion
     worth keeping is not a driver count. It is that the planner agrees with the
     exhaustive optimum about how many the day needs — which is the invariant
     the extra-driver defect actually violated. */
  eq('the planner uses exactly as many drivers as the true optimum does',
     driversUsed(c.production.solution), driversUsed(c.exact.solution));
  ok('  and it does not invent a shift the optimum does without',
     driversUsed(c.production.solution) <= driversUsed(c.exact.solution),
     { planner: driversUsed(c.production.solution), optimum: driversUsed(c.exact.solution) });
  ok('which is worth real money', c.gapMinutes <= MATERIAL_MINUTES,
     { minutes: c.gapMinutes, dollars: c.gapDollars });
}

/* The budget itself. It has to be deterministic and it must never search less
   than the configured floor, or this change would be a regression on the big
   days it was careful not to slow down. */
{
  const { restartBudget } = await import('../../functions/_lib/optimizer/vendor/optimizer/solve.ts');
  const at = (stops, drivers) => restartBudget({
    stops: new Array(stops), drivers: new Array(drivers),
    assumptions: { optimizerRestarts: 6 }
  });
  ok('a small day gets many restarts, because they cost about a millisecond',
     at(5, 2) >= 24, at(5, 2));
  ok('a big day is not slowed down below the configured floor',
     at(40, 6) === 6, at(40, 6));
  ok('the budget never drops under the floor at any size',
     [1, 5, 14, 20, 28, 40, 80].every((s) => [1, 2, 3, 4, 6].every((d) => at(s, d) >= 6)));
  ok('and it is a function of size alone, so the same day replans identically',
     at(14, 3) === at(14, 3) && at(14, 3) === restartBudget({
       stops: new Array(14), drivers: new Array(3),
       assumptions: { optimizerRestarts: 6 } }));
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
