/* WHAT DO I DO NOW? (5.0H.78)
 *
 * HSF knows a great many facts about Saturday. The owner should not have to
 * assemble them into a decision.
 *
 * The stage machine already answers "where is this day in its life". This
 * suite is about the narrower, more useful question a person actually has on a
 * Thursday evening: is anything stopping Saturday, and what is the ONE thing I
 * do next?
 *
 * The case that started it: a driver says yes to "can you work Saturday",
 * nobody asks "until when", and the plan runs nine and a half hours. Every
 * screen said the plan was ready. None of them said the driver had never
 * agreed to that day.
 *
 * AND BLOCKER VS WARNING IS A REAL DISTINCTION. A truck size nobody has
 * measured, with a quarter of a Junior spare on the fullest load, is worth
 * knowing and does not stop Saturday. A driver who has to be home two hours
 * before the route ends does.
 */

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });

const { preflightFrom, LONG_DAY_MINUTES } =
  await import('../../functions/_lib/saturday-preflight.mjs');

/* A day shaped like the real one: four deliveries, one driver, nine and a half
   hours, nothing wrong with the plan itself. */
const longDay = (over = {}) => preflightFrom({
  date: '2026-09-12', orders: 4, sales: 3, makeGoods: 1, availableDrivers: 1,
  routes: 0, approvedRoutes: 0,
  plan: { assignments: [{
    driver_id: 'd1', driver_name: 'Alton Hixon',
    paid_minutes: 562, starts_at_barn: '8:00 AM', finishes: '5:22 PM',
    loads: 2, reloads: 1, capacity_evidence: 'MODEL_ESTIMATE',
    load_segments: [{ capacity_remaining: 0.65 }, { capacity_remaining: 0.602 }]
  }], unassigned: [], violations: [] },
  availabilityRows: [{ driver_id: 'd1', response: 'YES', estimated_end: null, end_is_hard: 0 }],
  ...over
});

console.log('\n== nothing booked is not a problem ==');
{
  const p = preflightFrom({ date: '2026-09-12', orders: 0, availableDrivers: 2 });
  eq('it says so plainly', p.state, 'NOTHING_BOOKED');
  eq('  and asks for nothing', p.primary_action, null);
  eq('  and nothing is blocking anything', p.blockers.length, 0);
}

console.log('\n== deliveries with nobody to drive them ==');
{
  const p = preflightFrom({ date: '2026-09-12', orders: 4, sales: 3, makeGoods: 1,
    availableDrivers: 0 });
  eq('that is a blocker', p.state, 'NEEDS_A_DRIVER');
  eq('  named', p.blockers[0].code, 'NO_DRIVER');
  ok('  with one action', !!p.primary_action, p.primary_action);
  ok('  and it counts four deliveries in English',
     /4 deliveries/.test(p.headline), p.headline);
}

console.log('\n== a driver and no plan yet ==');
{
  const p = preflightFrom({ date: '2026-09-12', orders: 4, sales: 3, makeGoods: 1,
    availableDrivers: 1, plan: { assignments: [] } });
  eq('the next thing is to plan it', p.state, 'NEEDS_A_PLAN');
  eq('  with one action', p.primary_action.label, 'PLAN SATURDAY');
  ok('  and one driver reads as a driver, not drivers',
     /1 driver ready/.test(p.headline), p.headline);
}

console.log('\n== THE ONE THIS WEEK: a long day nobody agreed to ==');
{
  const p = longDay();
  eq('it is not called ready', p.state, 'NEEDS_DRIVER_CONFIRMATION');
  ok('  and it names the driver', /Alton/.test(p.detail), p.detail);
  ok('  says what he actually agreed to',
     /said yes to Saturday, not to a nine hour one/.test(p.detail), p.detail);
  ok('  asks about a time slightly after the finish, not the exact minute',
     /5:3\d PM/.test(p.detail), p.detail);
  eq('  and the action records his answer', p.primary_action.act, 'driver-hours');
  eq('    against that driver', p.primary_action.id, 'd1');
  /* NOT A BLOCKER. Nothing is wrong; something is unknown. */
  eq('  nothing is broken, so nothing is blocking', p.blockers.length, 0, p.blockers);
}

console.log('\n== a short day does not need the conversation ==');
{
  const p = longDay({ plan: { assignments: [{
    driver_id: 'd1', driver_name: 'Alton Hixon',
    paid_minutes: 240, starts_at_barn: '8:00 AM', finishes: '12:00 PM',
    loads: 1, reloads: 0, capacity_evidence: 'OBSERVED', load_segments: [] }],
    unassigned: [], violations: [] } });
  eq('four hours is just a Saturday', p.state, 'READY_TO_SEND', p);
  ok('  and nobody is asked to confirm anything',
     !/can work until/.test(String(p.detail)), p.detail);
  ok('  the threshold is a stated number, not a feeling',
     LONG_DAY_MINUTES > 0 && 240 < LONG_DAY_MINUTES, LONG_DAY_MINUTES);
}

console.log('\n== once he answers, it stops asking ==');
{
  const p = longDay({ availabilityRows: [
    { driver_id: 'd1', response: 'YES', estimated_end: '18:00', end_is_hard: 1 }] });
  eq('a finish after the route is fine', p.state, 'READY_TO_SEND', p);
  ok('  and it says what the day is',
     /4 deliveries · 3 paid and 1 make-good/.test(p.detail), p.detail);
}

console.log('\n== a finish BEFORE the route ends is a blocker ==');
{
  const p = longDay({ availabilityRows: [
    { driver_id: 'd1', response: 'YES', estimated_end: '16:00', end_is_hard: 1 }] });
  eq('it does not fit', p.state, 'DOES_NOT_FIT');
  eq('  and that is a blocker', p.blockers[0].code, 'PAST_HARD_END');
  eq('    by how much', p.blockers[0].over_by_minutes, 82,
     { finish: '5:22 PM', hardEnd: '4:00 PM' });
  ok('    said in clock time a person reads',
     /done by 4:00 PM/.test(p.blockers[0].says), p.blockers[0].says);
  ok('  and the action is about fixing it, not about sending it',
     p.primary_action.act === 'go-contingency', p.primary_action);
}

console.log('\n== an estimated truck is a warning, never a blocker ==');
{
  const p = longDay({ availabilityRows: [
    { driver_id: 'd1', response: 'YES', estimated_end: '18:00', end_is_hard: 1 }] });
  eq('Saturday is still ready', p.state, 'READY_TO_SEND');
  const w = (p.warnings || []).find((x) => x.code === 'CAPACITY_UNOBSERVED');
  ok('and the estimate is mentioned', !!w, p.warnings);
  ok('  in words about wood, not about data quality',
     /not something anybody has measured/.test(w.says), w.says);
  ok('  with the headroom that makes it survivable',
     /of a Junior spare/.test(w.says), w.says);
  eq('  and it blocks nothing', p.blockers.length, 0, p.blockers);
}

console.log('\n== a plan that cannot keep its promises is a blocker ==');
{
  const p = longDay({ plan: { assignments: [{
    driver_id: 'd1', driver_name: 'Alton Hixon', paid_minutes: 562,
    starts_at_barn: '8:00 AM', finishes: '5:22 PM', loads: 2, reloads: 1,
    capacity_evidence: 'OBSERVED', load_segments: [] }],
    unassigned: [{ order_id: 'o9' }], violations: ['x'] },
    availabilityRows: [{ driver_id: 'd1', response: 'YES', estimated_end: '18:00', end_is_hard: 1 }] });
  ok('it is blocked', p.state === 'BLOCKED', p.state);
  const codes = p.blockers.map((b) => b.code);
  ok('  naming the delivery nobody can take', codes.indexOf('UNASSIGNED') !== -1, codes);
  ok('  and the promise that cannot be kept',
     codes.indexOf('WINDOW_VIOLATION') !== -1, codes);
  ok('  in English rather than in codes',
     /nobody to take it/.test(p.blockers[0].says), p.blockers[0].says);

  /* A CUSTOMER NOBODY CAN TAKE IS A STAFFING QUESTION (5.0H.78). Sending Lyle
     to the routes screen means sending him to look at a plan that is already
     the best one available for the people who said yes. The action that
     actually fixes it is a phone call. */
  ok('  and the next action is finding somebody, not re-reading the route',
     p.primary_action && p.primary_action.act === 'go-contingency', p.primary_action);

  /* A DIFFERENT BLOCKER IS NOT A STAFFING QUESTION. A promise that cannot be
     kept by a driver who has room is something to look at on the route. */
  const windowOnly = longDay({ plan: { assignments: [{
    driver_id: 'd1', driver_name: 'Alton Hixon', paid_minutes: 562,
    starts_at_barn: '8:00 AM', finishes: '5:22 PM', loads: 2, reloads: 1,
    capacity_evidence: 'OBSERVED', load_segments: [] }],
    unassigned: [], violations: ['x'] },
    availabilityRows: [{ driver_id: 'd1', response: 'YES', estimated_end: '18:00', end_is_hard: 1 }] });
  ok('a broken promise with everybody assigned opens the route instead',
     windowOnly.state === 'BLOCKED' && windowOnly.primary_action.act === 'go-routes',
     { state: windowOnly.state, act: windowOnly.primary_action });
}

console.log('\n== once it is sent it says so, and no more than it knows ==');
{
  /* 5.0H.79G: "on the driver's phone" was a claim only the phone can make.
     Sent, with no texts owed, is ready tonight. */
  const p = longDay({ routes: 1, approvedRoutes: 1, textsOwed: 0,
    availabilityRows: [{ driver_id: 'd1', response: 'YES', estimated_end: '18:00', end_is_hard: 1 }] });
  eq('the day is sent', p.state, 'SENT');
  eq('  and nothing is left for tonight', p.headline, 'Saturday is ready tonight.');
  ok('  without claiming the phone has it', !/phone/.test(p.headline), p.headline);
}

console.log('\n== there is always exactly one primary action ==');
{
  /* THE RULE THE WHOLE THING EXISTS FOR. Every state a person can be in
     offers one button, or none because nothing is needed. Never two. */
  const states = [
    preflightFrom({ date: 'x', orders: 0 }),
    preflightFrom({ date: 'x', orders: 4, availableDrivers: 0 }),
    preflightFrom({ date: 'x', orders: 4, availableDrivers: 1, plan: { assignments: [] } }),
    longDay(),
    longDay({ availabilityRows: [{ driver_id: 'd1', response: 'YES', estimated_end: '16:00', end_is_hard: 1 }] }),
    longDay({ availabilityRows: [{ driver_id: 'd1', response: 'YES', estimated_end: '18:00', end_is_hard: 1 }] }),
    longDay({ routes: 1, approvedRoutes: 1, availabilityRows: [{ driver_id: 'd1', response: 'YES', estimated_end: '18:00', end_is_hard: 1 }] })
  ];
  for (const p of states) {
    ok('  ' + p.state + ' offers one action or none',
       p.primary_action === null || (!!p.primary_action.label && !!p.primary_action.act),
       p.primary_action);
    ok('    and always says what the day is', typeof p.headline === 'string' && p.headline.length > 0,
       p.headline);
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
