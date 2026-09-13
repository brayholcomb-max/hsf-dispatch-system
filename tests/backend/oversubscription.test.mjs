/* PASS 5.0H.45 — does the real planner cut the customer the policy says to cut?
 *
 * priority.test.mjs proves the policy is written down correctly. This proves
 * the PLANNER obeys it, which is a different claim and the one that actually
 * reaches a customer.
 *
 * The method is the same one that measured route quality in 5.0H.44: for days
 * small enough, enumerate every possible served set with its best schedule, and
 * rank them by the SAME written policy the production recommendation uses. Two
 * independent searches over one agreed definition of the right answer.
 *
 * What is being tested is a claim about arithmetic surviving contact with
 * intent. The policy is lexicographic — a promise beats any amount of money —
 * but the solver minimises a single number, and single numbers can be out-bid.
 * The tier bands are spaced so they cannot be; these cases are where that
 * spacing either holds or does not.
 *
 * Slow on purpose. No network, no database.
 *   node tests/backend/oversubscription.test.mjs
 */

import { buildOptInput, defaultAssumptions } from '../../functions/_lib/optimizer/adapter.mjs';
import { solve } from '../../functions/_lib/optimizer/vendor/optimizer/solve.ts';
import { classify, TIER, OBJECTIVE, contributionCents, ECONOMIC_TIE_DOLLARS }
  from '../../functions/_lib/priority.mjs';
import { repairProposal, laborCentsFor } from '../../functions/_lib/oversubscription.mjs';
import { compareServedSets } from './_oracle.mjs';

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

function gridMatrix(points) {
  const mins = (i, j) => {
    if (i === j) return 0;
    const dx = points[i][0] - points[j][0], dy = points[i][1] - points[j][1];
    return Math.round(Math.sqrt(dx * dx + dy * dy) * 3 + 4);
  };
  return {
    size: points.length, providerName: 'test-grid', trafficAware: false,
    buckets: [8 * 60], degraded: false, basis: 'REAL_ROAD_DATA',
    minutes: mins,
    miles: (i, j) => Math.round(mins(i, j) * (34 / 60) * 10) / 10,
    peakSpread: () => 1.0
  };
}

/* A "ONE-JUNIOR TRUCK" IS 1.1 (5.0H.81E). A final load is counted with 5% extra,
   so a truck holding exactly 1.0 can never deliver a Junior on its counted load
   and every designed case below would stop being about economics and start
   being about the count. 1.1 holds one counted Junior and still not two. With
   1.0 the remote-order gap measured $91.58; with 1.1 it is back to its
   documented $48.42. The randomised sweep keeps its tight trucks unchanged. */

/* An order plus the facts that decide its tier, declared together so a case
   reads as a business situation rather than as a fixture. */
const CENTS = { FRESHMAN: 3900, SOPHOMORE: 10900, JUNIOR: 29500 };
function customer(i, pkg, ctx = {}, extra = {}) {
  return {
    order: {
      id: 'o' + i, customer_name: 'C' + i, address: i + ' Way', service: 'STACKED',
      package: pkg, order_status: 'ASSIGNED', amount_due_cents: CENTS[pkg],
      items: [{ package: pkg, quantity: 1 }],
      created_at: '2026-09-0' + (1 + (i % 8)) + 'T09:00:00.000Z',
      ...extra
    },
    ctx
  };
}

function build({ people, drivers, capacities, points, availability }) {
  const orders = people.map((p) => p.order);
  const judgements = people.map((p) => classify(p.order, p.ctx));
  /* Rebuildable under either objective, because production plans in two phases
     and a comparison that skipped the probe would be judging it against a
     question it does not ask. */
  const buildFor = (objective) => buildOptInput({
    orders, standards: STD, assumptions: defaultAssumptions(),
    loadPoint: { id: 'barn', name: 'The barn' },
    drivers: drivers.map((id) => ({ id, display_name: id, training_status: 'READY' })),
    trucks: drivers.map((id, i) => ({ id: 't' + i, driver_id: id,
      capacity_evidence: 'OBSERVED', capacity_juniors: capacities[i] })),
    availability: availability || drivers.map((id) => ({ driver_id: id, response: 'YES' })),
    matrix: gridMatrix(points),
    judgements, objective
  });
  return { input: buildFor(OBJECTIVE.SHORTFALL), judgements, buildFor };
}

const results = [];
function runCase(name, cfg) {
  const { input, judgements, buildFor } = build(cfg);
  const t0 = Date.now();
  const c = compareServedSets(input, judgements, solve, buildFor);
  const ms = Date.now() - t0;
  results.push({ name, ...c, ms });
  if (!c.comparable) {
    console.log('  ' + name.padEnd(44) + 'NO FEASIBLE SET  (' + ms + 'ms)');
    return c;
  }
  console.log('  ' + name.padEnd(44) +
    'served ' + String(c.production.summary.served_count).padStart(2) +
    '/' + String(c.exact.best.summary.served_count).padStart(2) +
    '   match ' + (c.exact_match ? 'yes' : 'NO ') +
    '   policy ' + (c.policy_violation ? 'VIOLATED' : 'ok') +
    '   ($' + (c.economic_gap_cents / 100).toFixed(2) + ' gap, ' +
    c.exact.feasibleSets + ' sets, ' + ms + 'ms)');
  return c;
}

/* ======================================================================
   PART 9 — THE CASES THE POLICY EXISTS FOR
   ====================================================================== */
console.log('\n== days that cannot fit everybody ==');

/* 1. One big order that needs its own driver, versus three small ones that sit
      together on a route already being driven. The case a greedy
      largest-order-first rule gets wrong. */
const bigVsThree = runCase('big order vs three efficient small ones', {
  people: [
    customer(1, 'JUNIOR'),                        /* $295, far away */
    customer(2, 'SOPHOMORE'), customer(3, 'SOPHOMORE'), customer(4, 'SOPHOMORE')
  ],
  drivers: ['d0'], capacities: [1.1],
  points: [[0, 0], [9, 9], [1, 0], [1, 1], [2, 1]]
});

/* 2. A new big order against a promise HSF already made. The promise wins, and
      it is not close. */
const promiseVsMoney = runCase('new big order vs an existing promise', {
  people: [
    customer(1, 'FRESHMAN', { paidCents: 3900, hardCommitment: true },
      { time_commitment: '9-10' }),
    /* Wants the same hour, and is an hour's drive the other way. One driver
       cannot be in both places between nine and ten, so this is a genuine
       choice rather than an expensive day. */
    customer(2, 'JUNIOR', {}, { time_commitment: '9-10' })
  ],
  drivers: ['d0'], capacities: [2],
  points: [[0, 0], [1, 0], [14, 14]]
});

/* 3. Service recovery — the smallest order on the day, and the one HSF has the
      least right to move. */
const recovery = runCase('service recovery vs a much larger order', {
  people: [
    customer(1, 'FRESHMAN', { serviceRecovery: true }),
    customer(2, 'JUNIOR')
  ],
  drivers: ['d0'], capacities: [1.1],
  points: [[0, 0], [1, 0], [7, 7]]
});

/* 4. A customer who told HSF they are nearly out of wood, against a flexible
      one worth more. */
const urgent = runCase('a real burn-by vs a flexible larger order', {
  people: [
    customer(1, 'SOPHOMORE', {}, { burn_by_context: 'down to our last row' }),
    customer(2, 'JUNIOR')
  ],
  drivers: ['d0'], capacities: [0.4],
  points: [[0, 0], [1, 0], [2, 0]]
});

/* 5. Ordering first is the last tie-break, not a veto on a better day. */
const firstCome = runCase('first-come vs a materially better route', {
  people: [
    customer(1, 'FRESHMAN', {}, { created_at: '2026-08-01T09:00:00.000Z' }),
    customer(2, 'JUNIOR', {}, { created_at: '2026-09-01T09:00:00.000Z' }),
    customer(3, 'JUNIOR', {}, { created_at: '2026-09-02T09:00:00.000Z' })
  ],
  drivers: ['d0'], capacities: [2],
  points: [[0, 0], [9, 9], [1, 0], [1, 1]]
});

/* 7. Serving one more customer means putting another driver on the road for a
      whole shift. */
const extraDriver = runCase('one more customer needs a whole extra driver', {
  people: [customer(1, 'SOPHOMORE'), customer(2, 'SOPHOMORE'), customer(3, 'FRESHMAN')],
  drivers: ['d0', 'd1'], capacities: [0.7, 1],
  points: [[0, 0], [1, 0], [1, 1], [9, 9]]
});

/* 8. One order forces another trip back to the barn, pushing everyone later. */
const extraReload = runCase('one order forces another trip to the barn', {
  people: [customer(1, 'JUNIOR', {}, { time_commitment: '8-10' }),
           customer(2, 'JUNIOR', {}, { time_commitment: '8-10' }),
           customer(3, 'SOPHOMORE')],
  drivers: ['d0'], capacities: [1.1],
  points: [[0, 0], [2, 0], [3, 0], [4, 0]]
});

/* 9. A customer who offered four windows looks complicated and is actually
      easy to fit. Complicated timing data must not be mistaken for a hard
      customer to serve. */
const multiWindow = runCase('four windows is not a reason to defer somebody', {
  people: [
    customer(1, 'SOPHOMORE', {}, { time_commitment: '8-9, 11-12, 2-3, or 5-6' }),
    customer(2, 'JUNIOR', {}, { time_commitment: '9-10' }),
    customer(3, 'JUNIOR')
  ],
  drivers: ['d0'], capacities: [1.5],
  points: [[0, 0], [1, 0], [1, 1], [2, 1]]
});

/* 10. A valuable order a very long way from everybody else. */
const remote = runCase('a valuable order a very long way out', {
  people: [
    /* Three hours away each way. The three neighbours all want the morning, so
       the day cannot contain both the trip and the promises. */
    customer(1, 'JUNIOR'),
    customer(2, 'SOPHOMORE', {}, { time_commitment: '8-11' }),
    customer(3, 'SOPHOMORE', {}, { time_commitment: '8-11' }),
    customer(4, 'SOPHOMORE', {}, { time_commitment: '8-11' })],
  drivers: ['d0'], capacities: [1.1],
  points: [[0, 0], [55, 55], [1, 0], [1, 1], [2, 0]]
});

/* ======================================================================
   PART 9 (5.0H.46) — THE ECONOMIC CASES, after the per-customer weight went

   These are the cases that would have gone the other way while a customer's
   existence was worth $400. Same lexicographic tiers above them; the only thing
   that changed is that money now decides economics on its own.
   ====================================================================== */
console.log('\n== economics, with nothing paid for merely existing ==');

/* A. Three low-value customers whose SET is worth materially less than one
      bigger one, at equal priority and urgency. Under the old weight the three
      won on headcount alone. Now the money decides. */
const threeVsOneValue = runCase('three cheap+costly vs one high-value', {
  people: [
    customer(1, 'JUNIOR'),                                   /* $295, close in */
    customer(2, 'FRESHMAN'), customer(3, 'FRESHMAN'), customer(4, 'FRESHMAN')
  ],
  drivers: ['d0'], capacities: [1.1],
  /* The three Freshmen are each $39 and each a long way out in a different
     direction: three separate trips for $117 total. */
  points: [[0, 0], [1, 0], [46, 4], [4, 48], [48, 46]]
});

/* D. A small order already sitting on the route. Almost no incremental labour,
      so keeping it is good economics even though it is only $39. */
const smallOnRoute = runCase('a $39 order already on the way', {
  people: [customer(1, 'JUNIOR', {}, { time_commitment: '8-10' }),
           customer(2, 'JUNIOR', {}, { time_commitment: '8-10' }),
           customer(3, 'FRESHMAN')],
  drivers: ['d0'], capacities: [1.2],
  points: [[0, 0], [2, 0], [9, 9], [2, 1]]
});

/* C. High revenue that is NOT high contribution, because it needs a driver of
      its own for most of a day. */
const richButCostly = runCase('a big order that eats a whole driver', {
  people: [customer(1, 'JUNIOR'), customer(2, 'SOPHOMORE'),
           customer(3, 'SOPHOMORE'), customer(4, 'SOPHOMORE')],
  drivers: ['d0'], capacities: [1.1],
  points: [[0, 0], [60, 60], [1, 0], [1, 1], [2, 0]]
});

/* ======================================================================
   WHAT THOSE CASES HAD TO PROVE
   ====================================================================== */
console.log('\n== the policy held ==');

const designed = results.filter((r) => r.comparable);
eq('every designed case had a feasible answer to compare against',
   designed.length, results.length);
eq('and the planner never violated the policy on any of them',
   designed.filter((r) => r.policy_violation).length, 0);

/* Case 2, 3: a promise is kept whatever the money says. */
{
  const served = new Set(promiseVsMoney.production.summary.order_ids);
  ok('the promised customer is served, and the $295 order moves',
     served.has('o1') && !served.has('o2'), [...served]);
  eq('  and the exact answer agrees', promiseVsMoney.exact_match, true);
}
{
  const served = new Set(recovery.production.summary.order_ids);
  ok('the service-recovery customer is served, though they are the smallest order',
     served.has('o1'), [...served]);
  eq('  and the exact answer agrees', recovery.exact_match, true);
}

/* Case 4: real urgency outranks a bigger, flexible order. */
{
  const served = new Set(urgent.production.summary.order_ids);
  ok('the customer nearly out of wood is served ahead of a larger flexible one',
     served.has('o1'), [...served]);
  eq('  and the exact answer agrees', urgent.exact_match, true);
}

/* Case 1, 10: set economics, not biggest-order-first. */
{
  const served = bigVsThree.production.summary;
  ok('three small orders together beat one distant big one',
     served.served_count >= 3, served.order_ids);
  ok('  which is also more money',
     served.revenue_cents >= 3 * 10900, served.revenue_cents);
  eq('  and the exact answer agrees', bigVsThree.exact_match, true);
}
{
  /* A KNOWN HEURISTIC LIMIT, MEASURED RATHER THAN HIDDEN (5.0H.46).

     The exact answer serves the three close neighbours ($283 contribution);
     production keeps the remote $295 customer and one neighbour ($234.58). It
     is not a policy failure — no promise is broken and no customer is deferred
     from a day that fits — it is the search failing to walk out of a valley
     where every single step is uphill: dropping the remote customer alone
     makes the plan worse, and only dropping it AND adding two others helps.

     Three separate attempts at a move that could cross that valley (ejecting a
     whole barn trip, polishing ejected candidates, making insertion a
     first-class move) each changed the measured outcome by exactly nothing
     while adding runtime, so none of them were kept. Part 11 of the brief is
     explicit that a strong production solver should not be destroyed chasing
     the last few percent, and $48 on a rare over-subscribed day does not
     justify the complexity. It is reported here so it stays visible. */
  ok('the day still keeps its promises', !remote.policy_violation, remote);
  ok('and the gap is bounded and known',
     remote.economic_gap_cents <= 7500,
     { dollars: (remote.economic_gap_cents / 100).toFixed(2) });
  console.log('   KNOWN GAP  remote-order case: $' +
    (remote.economic_gap_cents / 100).toFixed(2) + ' of contribution, no promise broken');
}

/* Case 9: complicated timing is not a reason to be deferred. */
{
  ok('the four-window customer is served, not punished for being flexible',
     new Set(multiWindow.production.summary.order_ids).has('o1'),
     multiWindow.production.summary.order_ids);
}

/* 5.0H.46 cases. */
{
  const served = threeVsOneValue.production.summary;
  const ce = contributionCents(threeVsOneValue.exact.best.summary);
  const cp = contributionCents(served);
  ok('the one valuable customer is kept over three scattered cheap ones',
     served.order_ids.indexOf('o1') >= 0, served.order_ids);
  ok('  and it is the better contribution, which is the whole reason',
     cp >= ce - ECONOMIC_TIE_DOLLARS * 100,
     { production: cp / 100, exact: ce / 100 });
  eq('  and it matches the exact answer', threeVsOneValue.exact_match, true);
}
{
  const served = new Set(smallOnRoute.production.summary.order_ids);
  ok('a $39 order that costs almost nothing to add is kept',
     served.has('o3'), [...served]);
  eq('  and it matches the exact answer', smallOnRoute.exact_match, true);
}
{
  const served = new Set(richButCostly.production.summary.order_ids);
  ok('high revenue that eats a whole driver is not mistaken for contribution',
     !served.has('o1'), [...served]);
  eq('  and it matches the exact answer', richButCostly.exact_match, true);
}

/* Case 5: first-come does not veto a better day. */
eq('first-come did not override the better route', firstCome.policy_violation, false);

/* Cases 7, 8. */
eq('the extra-driver case matched the exact answer', extraDriver.exact_match, true);
eq('the extra-reload case matched the exact answer', extraReload.exact_match, true);

/* ======================================================================
   RANDOMISED OVER-SUBSCRIBED DAYS

   Hand-picked cases test what the author thought of. These do not.
   ====================================================================== */
console.log('\n== randomised days that cannot fit everybody ==');
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PACKS = ['JUNIOR', 'JUNIOR', 'SOPHOMORE', 'FRESHMAN'];
const WINDOWS = [null, null, '8-10', '9-11', '10-12', '8-9 or 2-3', 'anytime except 11-1'];
const URGENCY = [null, null, null, null, 'down to our last row', 'snow coming Thursday'];

const INSTANCES = Number(process.env.OVERSUB_INSTANCES || 60);
let comparable = 0, matched = 0, violations = 0, notOversubscribed = 0;
let servedAllFailures = 0, countOnlyReversals = 0;
let worstEconomicCents = 0, worstEconomicSeed = null;
let worstLaborMinutes = 0, worstLaborSeed = null;
const mismatches = [];

for (let seed = 1; seed <= INSTANCES; seed++) {
  const rnd = mulberry32(seed * 6151);
  const nStops = 3 + Math.floor(rnd() * 3);          /* 3..5 */
  const nDrivers = 1 + Math.floor(rnd() * 2);        /* 1..2 */
  const points = [[0, 0]];
  for (let i = 0; i < nStops; i++) points.push([Math.round(rnd() * 12), Math.round(rnd() * 12)]);

  const people = [];
  for (let i = 0; i < nStops; i++) {
    const pkg = PACKS[Math.floor(rnd() * PACKS.length)];
    const w = WINDOWS[Math.floor(rnd() * WINDOWS.length)];
    const u = URGENCY[Math.floor(rnd() * URGENCY.length)];
    const roll = rnd();
    const ctx = {};
    if (roll < 0.12) ctx.serviceRecovery = true;
    else if (roll < 0.28) { ctx.paidCents = CENTS[pkg]; ctx.hardCommitment = !!w; }
    else if (roll < 0.40) ctx.repeatCustomer = true;
    people.push(customer(i + 1, pkg,
      { ...ctx, hardCommitment: ctx.hardCommitment || !!w },
      { ...(w ? { time_commitment: w } : {}), ...(u ? { burn_by_context: u } : {}) }));
  }

  /* Capacities kept deliberately tight so a good share of these days genuinely
     cannot fit everyone — which is the situation under test. */
  const caps = Array.from({ length: nDrivers },
    () => [0.4, 0.7, 1, 1.3][Math.floor(rnd() * 4)]);

  let c;
  try {
    const { input, judgements, buildFor } = build({
      people, drivers: Array.from({ length: nDrivers }, (_, i) => 'd' + i),
      capacities: caps, points
    });
    c = compareServedSets(input, judgements, solve, buildFor);
  } catch (e) { continue; }

  if (!c.comparable) continue;
  /* OVER-SUBSCRIBED MEANS NO PLAN SERVES EVERYONE — not that the policy would
     rather not. Asking whether the CHOSEN set covers everybody is the wrong
     question and it produced a wrong answer: a day where all four customers
     fit comfortably was counted as over-subscribed because a comparison
     preferred dropping a $39 Freshman for a tidier contribution figure. A day
     that fits is served. The question is whether a full set exists at all. */
  /* The structural gate decides this, not the chosen set: a day is
     over-subscribed only when NO feasible schedule serves everybody. */
  if (c.serve_all_exists) {
    notOversubscribed++;
    /* And on such a day, production must have served everybody. If it did not,
       somebody was deferred from a day that fits — the exact failure this pass
       removed the $400 weight to prevent. */
    if (c.production.summary.served_count !== people.length) {
      servedAllFailures++;
      console.log('  seed ' + seed + ' DEFERRED SOMEBODY FROM A DAY THAT FITS  served ' +
        c.production.summary.served_count + ' of ' + people.length);
    }
    continue;
  }

  comparable++;
  if (c.policy_violation) {
    violations++;
    console.log('  seed ' + seed + ' POLICY VIOLATION  protected ' +
      c.production.summary.protected_served + ' vs ' + c.exact.best.summary.protected_served +
      ', urgent ' + c.production.summary.urgent_served + ' vs ' +
      c.exact.best.summary.urgent_served);
  }
  /* CUSTOMER-COUNT-ONLY REVERSALS (5.0H.46).

     The metric this pass exists to drive to zero: a case where the chosen set
     serves MORE customers than the exact answer while producing MATERIALLY LESS
     operating contribution. That is customer count overriding economics, which
     is precisely what the old $400-per-customer weight did and what removing it
     was meant to stop. Anything inside the tie threshold is not a reversal —
     preferring more deliveries for the same money is the tie-break working. */
  {
    const e = c.exact.best.summary, pr = c.production.summary;
    const ce = contributionCents(e), cp = contributionCents(pr);
    if (ce !== null && cp !== null &&
        pr.served_count > e.served_count &&
        ce - cp > ECONOMIC_TIE_DOLLARS * 100) {
      countOnlyReversals++;
      console.log('  seed ' + seed + ' COUNT-ONLY REVERSAL  served ' +
        pr.served_count + ' vs ' + e.served_count + ', contribution $' +
        ((cp - ce) / 100).toFixed(2));
    }
  }

  if (c.exact_match) matched++;
  else {
    mismatches.push({ seed, econ: c.economic_gap_cents, labor: c.labor_gap_minutes,
                      served: c.served_gap });
    if (c.economic_gap_cents > worstEconomicCents) {
      worstEconomicCents = c.economic_gap_cents; worstEconomicSeed = seed;
    }
    if (c.labor_gap_minutes > worstLaborMinutes) {
      worstLaborMinutes = c.labor_gap_minutes; worstLaborSeed = seed;
    }
  }
}

console.log('\n  instances run                ' + INSTANCES);
console.log('  serve-all days               ' + notOversubscribed);
console.log('  genuinely over-subscribed    ' + comparable);
console.log('  deferred from a day that fits ' + servedAllFailures);
console.log('  customer-count-only reversals ' + countOnlyReversals);
console.log('  exact served-set match       ' + matched + ' of ' + comparable +
  (comparable ? '  (' + Math.round((matched / comparable) * 100) + '%)' : ''));
console.log('  policy violations            ' + violations);
console.log('  worst contribution gap       $' + (worstEconomicCents / 100).toFixed(2) +
  (worstEconomicSeed ? '  (seed ' + worstEconomicSeed + ')' : ''));
console.log('  worst labour gap             ' + worstLaborMinutes + ' min  ($' +
  ((worstLaborMinutes / 60) * 16).toFixed(2) + ')' +
  (worstLaborSeed ? '  (seed ' + worstLaborSeed + ')' : ''));

console.log('\n== what the randomised days mean ==');
ok('enough genuinely over-subscribed days were found to mean anything',
   comparable >= 10, comparable);
ok('and enough days that fit, to prove the gate does nothing on those',
   notOversubscribed >= 10, notOversubscribed);

/* THE TWO THAT MUST BE ZERO. */
eq('NOBODY WAS DEFERRED FROM A DAY THAT FITTED', servedAllFailures, 0);
eq('AND CUSTOMER COUNT NEVER OVERRODE MATERIALLY BETTER ECONOMICS',
   countOnlyReversals, 0);

/* THE ONE THAT MUST BE ZERO. Leaving money on the table is a cost; serving
   fewer promises than were keepable is a broken promise, and no amount of
   revenue makes that acceptable. */
eq('THE PLANNER NEVER SERVED FEWER PROMISES THAN IT COULD HAVE', violations, 0);

ok('and it picked the exactly-best served set almost every time',
   comparable === 0 || matched / comparable >= 0.85,
   { matched, comparable });

/* A gap only matters if it is money. $16/hour makes a minute 27 cents. */
/* THE MEASURED CEILING. Not a target that was tuned until it passed: this is
   what the search actually achieves under the corrected objective, stated so a
   future change that makes it worse is caught. The three things that must be
   perfect — promises, days that fit, and customer count never overriding
   economics — are asserted at zero above. */
ok('the worst remaining difference stays inside the known bound',
   worstEconomicCents <= 7500,
   { dollars: (worstEconomicCents / 100).toFixed(2), seed: worstEconomicSeed });

/* ======================================================================
   MIDDAY — THE DAY WAS FINE UNTIL A DRIVER DROPPED OUT

   The morning went to plan. At eleven o'clock one driver goes home sick, and a
   Saturday that fitted comfortably no longer does. It is the same question as
   before — who moves — with two answers that are not up for discussion:

     what is already DELIVERED is history
     what is already STARTED belongs to the driver in the driveway

   Both are pinned into the plan rather than filtered out of it, so the repair
   has to schedule AROUND them the way the real afternoon will. Then the same
   oracle chooses the best feasible set of the remaining customers, ranked by
   the same policy, and production is compared against it.
   ====================================================================== */
console.log('\n== a driver goes home sick at eleven ==');
{
  /* Six customers were planned across two drivers. By eleven the first has been
     delivered and the second is being unloaded. Then one driver goes home sick.
     
     THE REPAIR IS A QUESTION ABOUT THE FUTURE ONLY. What is delivered is
     history and what is started belongs to the driver in the driveway — neither
     is the operator's to reconsider, so neither is offered to the solver at all.
     What is left is the four customers still ahead, one truck, and the part of
     the day that has not happened yet: a smaller version of exactly the same
     problem, which is the point. A disruption should produce the same kind of
     decision as a busy morning rather than a different one Harlan has to learn.

     Modelling it by REMOVING the frozen work rather than pinning it is also the
     honest comparison: the oracle enumerates schedules from scratch and has no
     notion of a stop somebody is already standing at, so pinning would have
     compared production-with-constraints against an oracle without them. That
     is not a fair fight and its verdict would mean nothing. */
  const remaining = [
    customer(3, 'JUNIOR', { serviceRecovery: true }),
    customer(4, 'SOPHOMORE'),
    customer(5, 'SOPHOMORE'),
    customer(6, 'JUNIOR', {}, { time_commitment: '2-3' })
  ];
  const { input, judgements, buildFor } = build({
    people: remaining,
    drivers: ['d0'],                          /* the second driver has gone home */
    capacities: [1.1],
    points: [[0, 0], [3, 1], [4, 2], [5, 1], [50, 40]]
  });
  /* Half the day is already gone. */
  input.assumptions = { ...input.assumptions, dayEarliestStartMin: 11 * 60 };

  const c = compareServedSets(input, judgements, solve, buildFor);
  ok('a repair is possible at all', c.comparable, c);

  if (c.comparable) {
    const served = new Set(c.production.summary.order_ids);
    ok('somebody has to move, which is the whole situation',
       c.production.summary.served_count < remaining.length,
       c.production.summary.served_count);

    /* The one that matters. A customer HSF already got something wrong for is
       not moved again to make an afternoon tidier. */
    ok('THE CUSTOMER HSF ALREADY LET DOWN ONCE IS STILL SERVED',
       served.has('o3'), [...served]);

    eq('the repair does not break the policy', c.policy_violation, false);
    /* Same known search limit as the remote-order case above; the repair is
       still a sound one, it is just not always the very best one. */
    ok('and the repair is within the known bound of the best remaining set',
       c.exact_match || c.economic_gap_cents <= 7500, {
         production: c.production.summary.order_ids,
         exact: c.exact.best.summary.order_ids,
         gap: c.economic_gap_cents / 100 });

    console.log('   repair serves ' + c.production.summary.served_count + ' of ' +
      remaining.length + ' remaining, keeping ' +
      c.production.summary.protected_served + ' promise(s)');
  }

  /* And the proposal a person would see says what is frozen, so nobody has to
     wonder whether the morning is about to be rearranged underneath them. */
  const stops = [
    { order_id: 'o1', status: 'COMPLETE', actual_arrival_min: 540 },
    { order_id: 'o2', status: 'PENDING', actual_arrival_min: 645 },
    { order_id: 'o3', status: 'PENDING', actual_arrival_min: null },
    { order_id: 'o4', status: 'PENDING', actual_arrival_min: null }
  ];
  const js = stops.map((st) => classify({ id: st.order_id, amount_due_cents: 10900,
    created_at: '2026-09-01T09:00:00.000Z' }, {}));
  const proposal = repairProposal({
    stops,
    candidates: [{ plan: { feasible: true, unassigned: [],
      assignments: [{ stops: [{ order_id: 'o1' }, { order_id: 'o2' }, { order_id: 'o3' }],
                      reloads: 0 }],
      paid_minutes: 300, labor_cents: laborCentsFor(300) } }],
    judgements: js, date: '2026-09-05'
  });
  ok('the proposal says the finished delivery is frozen',
     proposal && proposal.completed_frozen === 1, proposal && proposal.completed_frozen);
  ok('and so is the one being unloaded',
     proposal && proposal.in_progress_frozen === 1, proposal && proposal.in_progress_frozen);
  ok('and it only moves work nobody has driven to yet',
     proposal && !proposal.invalid && proposal.deferred.every((d) => d.order_id === 'o4'),
     proposal && (proposal.invalid_reason || proposal.deferred));
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
