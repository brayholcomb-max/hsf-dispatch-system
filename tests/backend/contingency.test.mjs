/* WHO DO I CALL? (5.0H.78)
 *
 * HSF could always say a Saturday did not fit. It could never say what to do
 * about it, which leaves the owner holding the only question that matters: is
 * this rescuable by making a phone call, and whose number do I dial?
 *
 * The engine answers it by planning the day again as if the call had already
 * been made. This suite is about the judgement laid over those plans, because
 * that judgement is where a plausible-looking answer goes wrong:
 *
 *   - ranking rescues by the solver's objective score would recommend a phone
 *     call that changes nothing a person can see;
 *   - a scenario that changes nothing must SAY so, because "asking Cole will
 *     not help" is as useful to a person holding a phone as "ask Cole";
 *   - losing a driver who is not needed is not a risk, and reporting it as one
 *     teaches the owner to ignore the risk list;
 *   - a list that stops at six and looks complete lies about the sixth.
 */

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });

const { summarize, verdictFor, frontierFrom, MAX_SCENARIOS, EXTEND_MINUTES } =
  await import('../../functions/_lib/contingency.mjs');

/* ------------------------------------------------------------ summarize */

/* A plan shaped like the real Saturday: one driver, four stops, two loads,
   home at 5:22 PM. */
const plan = (over = {}) => ({
  objective: {
    drivers_used: 1, paid_minutes: 562, labor_cents: 14987, violations: 0,
    feasible: true, ...(over.objective || {})
  },
  /* THE ADAPTER'S REAL SHAPE, not a hand-invented one (5.0H.79).

     These fixtures used a `segments` key, which the optimizer has never
     emitted. The engine read the same wrong key, so the tests passed while
     `finish_at` was null in production for every plan. A fixture built from an
     assumption tests the assumption, not the code. The adapter emits a
     per-driver `finishes` clock and a `load_segments` list; both appear here. */
  assignments: over.assignments !== undefined ? over.assignments : [{
    driver_id: 'd1', driver_name: 'Alton Hixon',
    stops: [{ order_id: 'o1' }, { order_id: 'o2' }, { order_id: 'o3' }, { order_id: 'o4' }],
    starts_at_barn: '8:00 AM',
    finishes: '5:22 PM',
    load_segments: [
      { label: 'LOAD 1', first_arrival: '8:41 AM', last_finish: '12:10 PM' },
      { label: 'LOAD 2', first_arrival: '1:35 PM', last_finish: '5:22 PM' }
    ]
  }],
  unassigned: over.unassigned !== undefined ? over.unassigned : []
});

{
  console.log('\n-- what a plan is worth, in the numbers a person compares --');
  const s = summarize(plan());
  eq('four stops is four served', s.served, 4);
  eq('nothing deferred', s.deferred, 0);
  eq('the day ends at the last finish of the last load', s.finish_at, '5:22 PM');
  eq('  and in minutes for comparing', s.finish_minutes, 17 * 60 + 22);
  eq('one driver', s.drivers_used, 1);
  eq('paid minutes carried', s.paid_minutes, 562);
  ok('feasible', s.feasible === true);

  /* THE LAST FINISH IS THE LATEST ONE, NOT THE LAST IN THE ARRAY. Two drivers
     come back in whatever order the solver emitted them; a day "ends" when the
     last truck is home. */
  const two = plan({ assignments: [
    { driver_id: 'd1', stops: [{}, {}], load_segments: [{ last_finish: '5:22 PM' }] },
    { driver_id: 'd2', stops: [{}], load_segments: [{ last_finish: '2:05 PM' }] }
  ] });
  eq('the day ends when the LAST truck is home', summarize(two).finish_at, '5:22 PM');

  const short = plan({ assignments: [
    { driver_id: 'd2', stops: [{}], load_segments: [{ last_finish: '2:05 PM' }] },
    { driver_id: 'd1', stops: [{}, {}], load_segments: [{ last_finish: '5:22 PM' }] }
  ] });
  eq('  and array order does not decide it', summarize(short).finish_at, '5:22 PM');

  /* Noon and midnight are the two clock conversions that are wrong in most
     hand-rolled parsers, and a day that "ends at 12:10 AM" would read as a
     catastrophe rather than lunchtime. */
  const noon = plan({ assignments: [{ stops: [{}], load_segments: [{ last_finish: '12:10 PM' }] }] });
  eq('12:10 PM is after noon, not after midnight', summarize(noon).finish_minutes, 12 * 60 + 10);
  const mid = plan({ assignments: [{ stops: [{}], load_segments: [{ last_finish: '12:10 AM' }] }] });
  eq('12:10 AM is after midnight', summarize(mid).finish_minutes, 10);

  /* THE FIELD NAME IS THE BUG THAT SHIPPED (5.0H.78, found in production).

     The engine read `segments`; the adapter emits `load_segments` and a
     per-driver `finishes`. So `finish_at` was null for every plan and the HELPS
     verdict, the "served but hours later" risk and the whole staffing frontier
     were unreachable. These assertions pin the real field names. */
  {
    const clockOnly = plan({ assignments: [
      { stops: [{}], finishes: '4:15 PM' } ] });
    eq('the driver’s own finish clock is read', summarize(clockOnly).finish_at, '4:15 PM');

    const segsOnly = plan({ assignments: [
      { stops: [{}], load_segments: [{ last_finish: '3:05 PM' }] } ] });
    eq('load_segments works when there is no clock', summarize(segsOnly).finish_at, '3:05 PM');

    /* The preflight reads `finishes`, so this engine must too — two screens
       describing the same day must not quote different fields. */
    const both = plan({ assignments: [
      { stops: [{}], finishes: '5:22 PM',
        load_segments: [{ last_finish: '12:10 PM' }] } ] });
    eq('the clock wins over the segment list', summarize(both).finish_at, '5:22 PM');

    const nothing = plan({ assignments: [{ stops: [{}] }] });
    eq('a plan with no timing says so rather than guessing',
       summarize(nothing).finish_at, null);
  }

  eq('a missing plan summarizes to nothing', summarize(null), null);

  const deferred = plan({ unassigned: [{ customer_name: 'A Customer' }],
                          objective: { feasible: false } });
  eq('a deferred customer is counted', summarize(deferred).deferred, 1);
  eq('  and named, so the screen can say who', summarize(deferred).deferred_names.length, 1);
}

/* ------------------------------------------------------------- verdicts */

const base = summarize(plan());

{
  console.log('\n-- is this call worth making --');

  /* SERVING ONE MORE CUSTOMER IS THE ONLY OUTCOME THAT IS A PROMISE KEPT. It
     outranks a shorter day and a cheaper day, both. */
  const baseShort = summarize(plan({ unassigned: [{ customer_name: 'X' }],
                                     assignments: [{ stops: [{}, {}, {}], load_segments: [{ last_finish: '5:22 PM' }] }] }));
  const withHelp = summarize(plan());
  const fixes = verdictFor('ADD_DRIVER', baseShort, withHelp, 'Cole');
  eq('one more customer served is FIXES_IT', fixes.verdict, 'FIXES_IT');
  ok('  and says so in customers, not minutes', /customer/.test(fixes.says), fixes.says);

  /* An hour off the day is worth a call; four minutes is not, and offering it
     as one is how a rescue list becomes noise. */
  const earlier = summarize(plan({ assignments: [{ stops: [{}, {}, {}, {}], load_segments: [{ last_finish: '3:40 PM' }] }] }));
  const helps = verdictFor('ADD_DRIVER', base, earlier, 'Cole');
  eq('a much shorter day is HELPS', helps.verdict, 'HELPS');
  ok('  and names both times', /3:40 PM/.test(helps.says) && /5:22 PM/.test(helps.says), helps.says);

  const barely = summarize(plan({ assignments: [{ stops: [{}, {}, {}, {}], load_segments: [{ last_finish: '5:18 PM' }] }] }));
  eq('four minutes earlier is NO_CHANGE', verdictFor('ADD_DRIVER', base, barely, 'Cole').verdict, 'NO_CHANGE');
  ok('  and says plainly that it would not help',
     /would not change/.test(verdictFor('ADD_DRIVER', base, barely, 'Cole').says));

  eq('an identical day is NO_CHANGE', verdictFor('ADD_DRIVER', base, base, 'Cole').verdict, 'NO_CHANGE');

  /* RANK IS NOT THE SOLVER'S SCORE. A rescue that serves somebody must outrank
     one that only shortens the day, whatever the objective function thinks. */
  ok('serving beats shortening in the ranking',
     verdictFor('ADD_DRIVER', baseShort, withHelp, 'Cole').rank >
     verdictFor('ADD_DRIVER', base, earlier, 'Cole').rank);
  ok('and shortening beats changing nothing',
     verdictFor('ADD_DRIVER', base, earlier, 'Cole').rank >
     verdictFor('ADD_DRIVER', base, barely, 'Cole').rank);

  eq('an unplannable scenario is UNKNOWN', verdictFor('ADD_DRIVER', base, null, 'Cole').verdict, 'UNKNOWN');
}

{
  console.log('\n-- the risk the day is already carrying --');

  const withoutHim = summarize(plan({
    unassigned: [{ customer_name: 'X' }, { customer_name: 'Y' }],
    assignments: [{ stops: [{}, {}], load_segments: [{ last_finish: '3:00 PM' }] }],
    objective: { feasible: false, drivers_used: 0 }
  }));
  const risk = verdictFor('REMOVE_DRIVER', base, withoutHim, 'Alton');
  eq('losing the only driver is AT_RISK', risk.verdict, 'AT_RISK');
  ok('  and says how many customers, by name of the driver',
     /Alton/.test(risk.says) && /2 customers/.test(risk.says), risk.says);

  /* PLURALISATION IS NOT A DETAIL when the sentence is the product. */
  const loseOne = summarize(plan({
    unassigned: [{ customer_name: 'X' }],
    assignments: [{ stops: [{}, {}, {}], load_segments: [{ last_finish: '4:00 PM' }] }]
  }));
  ok('one customer, singular', /1 customer does not get wood/.test(
     verdictFor('REMOVE_DRIVER', base, loseOne, 'Alton').says));

  /* A DRIVER THE DAY DOES NOT NEED IS NOT A RISK. Reporting them as one is how
     an owner learns to skip the risk list. */
  const spare = summarize(plan({ assignments: [{ stops: [{}, {}, {}, {}], load_segments: [{ last_finish: '5:30 PM' }] }] }));
  eq('losing a driver the day can absorb is COVERED',
     verdictFor('REMOVE_DRIVER', base, spare, 'Cole').verdict, 'COVERED');
  ok('  and says the day still works',
     /still works/.test(verdictFor('REMOVE_DRIVER', base, spare, 'Cole').says));

  /* Everyone still served, but two hours later, is a real thing to know. */
  const later = summarize(plan({ assignments: [{ stops: [{}, {}, {}, {}], load_segments: [{ last_finish: '7:30 PM' }] }] }));
  const l = verdictFor('REMOVE_DRIVER', base, later, 'Cole');
  eq('everyone served but two hours later is AT_RISK', l.verdict, 'AT_RISK');
  ok('  and names the new finish', /7:30 PM/.test(l.says), l.says);

  ok('a risk outranks a covered driver',
     verdictFor('REMOVE_DRIVER', base, withoutHim, 'Alton').rank >
     verdictFor('REMOVE_DRIVER', base, spare, 'Cole').rank);
}

/* ------------------------------------------------------------- frontier */

{
  console.log('\n-- one driver or two, on the real roads --');

  const one = summarize(plan());
  const two = summarize(plan({
    objective: { drivers_used: 2, paid_minutes: 700, labor_cents: 18667, feasible: true },
    assignments: [
      { stops: [{}, {}], load_segments: [{ last_finish: '1:40 PM' }] },
      { stops: [{}, {}], load_segments: [{ last_finish: '2:10 PM' }] }
    ]
  }));

  const f = frontierFrom(one, [{ alt: two }]);
  eq('two points on the curve', f.points.length, 2);
  eq('  ordered by driver count', f.points[0].drivers, 1);
  eq('  and built from real solves', f.basis, 'REAL_SOLVES');
  ok('the sentence prices the second driver', /\$36\.80 more in wages/.test(f.says), f.says);
  ok('  and names both finish times', /2:10 PM/.test(f.says) && /5:22 PM/.test(f.says), f.says);
  eq('the extra wage is carried as a number too', f.extra_labor_cents, 18667 - 14987);

  /* A DAY WITH NO ALTERNATIVE HAS NO FRONTIER, and inventing a sentence for it
     would be inventing a comparison. */
  const alone = frontierFrom(one, []);
  eq('one point is not a curve', alone.basis, 'ONE_POINT_ONLY');
  eq('  and says nothing', alone.says, null);

  /* An infeasible scenario is not a point on a frontier. */
  const broken = summarize(plan({ objective: { drivers_used: 3, feasible: false } }));
  eq('an infeasible day is not on the curve', frontierFrom(one, [{ alt: broken }]).points.length, 1);

  /* Two scenarios that both use two drivers: the cheaper one is the point. */
  const twoDear = summarize(plan({
    objective: { drivers_used: 2, paid_minutes: 900, labor_cents: 24000, feasible: true },
    assignments: [{ stops: [{}, {}, {}, {}], load_segments: [{ last_finish: '6:00 PM' }] }]
  }));
  const cheapest = frontierFrom(one, [{ alt: twoDear }, { alt: two }]);
  eq('the cheapest way to use two drivers is the point', cheapest.points[1].paid_minutes, 700);

  /* MORE SERVED BEATS CHEAPER in the sentence, same as in the verdicts. */
  const twoServesMore = summarize(plan({
    objective: { drivers_used: 2, paid_minutes: 700, labor_cents: 18667, feasible: true },
    assignments: [
      { stops: [{}, {}, {}], load_segments: [{ last_finish: '1:40 PM' }] },
      { stops: [{}, {}, {}], load_segments: [{ last_finish: '2:10 PM' }] }
    ]
  }));
  ok('when two drivers serve more, the sentence says that first',
     /2 more than 1/.test(frontierFrom(one, [{ alt: twoServesMore }]).says),
     frontierFrom(one, [{ alt: twoServesMore }]).says);
}

/* -------------------------------------------------------------- limits */

{
  console.log('\n-- the shape of the answer --');
  ok('the scenario list is bounded', MAX_SCENARIOS > 0 && MAX_SCENARIOS <= 10, MAX_SCENARIOS);
  eq('an hour is the unit people negotiate in', EXTEND_MINUTES, 60);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
