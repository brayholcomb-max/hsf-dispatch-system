/* FRIDAY EVENING (5.0H.79G)
 *
 * The owner's requirement for the day before a delivery is "all routes planned
 * today". Reading the real Friday of 11 September found three things that would
 * have stopped Lyle finishing it, none of them visible in any suite:
 *
 *   THE TEXTS CLOCK. The day-before cards compared the send-by setting with the
 *   Worker's clock, which is UTC. From about 2 PM every card read OVERDUE, and
 *   after 5:15 PM they told Lyle to send Saturday's texts "first thing tomorrow
 *   morning" — the evening he was meant to send them.
 *
 *   THE HOURS QUESTION COULD NOT BE ANSWERED. RECORD HIS ANSWER opened a sheet
 *   whose three buttons all read `state.today`, which is never set; nothing
 *   saved. And "he can work the whole day" was stored as no end at all, which
 *   the card could not tell apart from never having asked.
 *
 *   FRIDAY NEVER FINISHED. After the route was sent, the card said "on the
 *   driver's phone" — a claim only the phone can make — and nothing about the
 *   four customers still owed a time that evening.
 *
 * Pure: no server. The endpoint wiring is exercised by the gate's browser and
 * backend suites; these are the rules.
 */
import { readFileSync } from 'node:fs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });
const src = (rel) => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');

const { businessHHMM } = await import('../../functions/_lib/business-date.mjs');
const { preflightFrom } = await import('../../functions/_lib/saturday-preflight.mjs');

console.log('\n== the texts clock is Georgia, not the Worker ==');
{
  eq('6 PM on a September Friday is 18:00', businessHHMM(Date.parse('2026-09-11T22:00:00Z')), '18:00');
  eq('2 PM Eastern is 14:00, not overdue against 18:00',
     businessHHMM(Date.parse('2026-09-11T18:00:00Z')), '14:00');
  eq('winter is Eastern Standard', businessHHMM(Date.parse('2026-12-11T23:30:00Z')), '18:30');
  eq('just after midnight is padded', businessHHMM(Date.parse('2026-09-12T04:05:00Z')), '00:05');
  const m = src('functions/_lib/messages.mjs');
  ok('messages.mjs no longer reads the UTC clock for send-by', !/toTimeString\(\)/.test(m));
  ok('  it reads the Georgia clock', /businessHHMM\(\)/.test(m));
}

console.log('\n== the hours sheet can save ==');
{
  const op = src('operator/operator.js');
  const bad = op.match(/state\.today\.[A-Za-z]/g) || [];
  eq('operator.js never reads state.today (only state.todayData exists)', bad.length, 0, bad);
  ok('"whole day" sends the finish it was asked about',
     /data-until/.test(op) && /body\.estimated_end = until/.test(op));
}

/* The real Saturday's shape, after the make-good pin. */
const day = (over = {}) => preflightFrom({
  date: '2026-09-12', orders: 4, sales: 3, makeGoods: 1, availableDrivers: 1,
  routes: 0, approvedRoutes: 0,
  plan: { assignments: [{
    driver_id: 'd1', driver_name: 'Alton Hixon',
    paid_minutes: 571, starts_at_barn: '8:00 AM', finishes: '5:32 PM',
    loads: 2, reloads: 1, capacity_evidence: 'OBSERVED', load_segments: []
  }], unassigned: [], violations: [] },
  availabilityRows: [{ driver_id: 'd1', response: 'YES', estimated_end: '15:00', end_is_hard: 0 }],
  ...over
});

console.log('\n== an answer that covers the route is an answer ==');
{
  const asked = day();
  eq('an estimate that ends before the route still asks', asked.state, 'NEEDS_DRIVER_CONFIRMATION');
  eq('  and carries the finish to record, as a 24-hour time', asked.primary_action.until, '17:42');
  ok('  the question names the same time in words', /5:42 PM/.test(asked.detail), asked.detail);

  const answered = day({ availabilityRows: [{ driver_id: 'd1', response: 'YES',
    estimated_end: asked.primary_action.until, end_is_hard: 0 }] });
  ok('recording "the whole day" as that time stops the question',
     answered.state !== 'NEEDS_DRIVER_CONFIRMATION', answered.state);
  eq('  and it is not a limit, so nothing is blocking', answered.blockers.length, 0, answered.blockers);
}

console.log('\n== Saturday needs N things, in order ==');
{
  const p = day();
  eq('unanswered and unsent is two things', p.headline, 'Saturday needs 2 things.');
  eq('  the first is the hours question', p.things[0].code, 'DRIVER_HOURS');
  eq('  then sending it', p.things[1].code, 'SEND_ROUTE');
  eq('  one button, the first thing', p.primary_action.act, 'driver-hours');

  const ready = day({ availabilityRows: [{ driver_id: 'd1', response: 'YES', estimated_end: '17:42', end_is_hard: 0 }] });
  eq('answered and unsent is one thing', ready.headline, 'Saturday needs 1 thing.');
  eq('  send it', ready.primary_action.act, 'go-routes');
  eq('  for THAT day, not whichever day ROUTES last showed', ready.primary_action.date, '2026-09-12');
}

console.log('\n== a sent route is not a finished Friday ==');
{
  const answered = [{ driver_id: 'd1', response: 'YES', estimated_end: '17:42', end_is_hard: 0 }];
  const owed = day({ routes: 1, approvedRoutes: 1, availabilityRows: answered, textsOwed: 4 });
  eq('four texts owed is the one thing left', owed.state, 'NEEDS_TEXTS');
  eq('  said as one thing', owed.headline, 'Saturday needs 1 thing.');
  ok('  naming the four texts', /4 customer texts/.test(owed.detail), owed.detail);
  ok('  and that a more precise time comes tomorrow', /more precise time comes tomorrow/.test(owed.detail), owed.detail);
  eq('  the button opens the send queue', owed.primary_action.act, 'texts-open');
  eq('    for Saturday', owed.primary_action.date, '2026-09-12');

  const done = day({ routes: 1, approvedRoutes: 1, availabilityRows: answered, textsOwed: 0 });
  eq('nothing left is READY TONIGHT', done.headline, 'Saturday is ready tonight.');
  ok('  and never claims the phone has it', !/phone/i.test(done.headline + ' ' + done.detail),
     done.headline + ' ' + done.detail);

  const unknown = day({ routes: 1, approvedRoutes: 1, availabilityRows: answered, textsOwed: null });
  ok('an unreadable texts count is not "ready"', !/ready/i.test(unknown.headline), unknown.headline);

  const both = day({ routes: 1, approvedRoutes: 1, textsOwed: 4 });
  eq('sent with hours unanswered and texts owed is two things', both.headline, 'Saturday needs 2 things.');
  eq('  hours first, texts second', both.things.map((t) => t.code).join(','), 'DRIVER_HOURS,CUSTOMER_TEXTS');
}

console.log('\n== the words Lyle reads have no em dash ==');
{
  const cases = [day(), day({ routes: 1, approvedRoutes: 1, textsOwed: 4 }),
    day({ routes: 1, approvedRoutes: 1, textsOwed: 0,
          availabilityRows: [{ driver_id: 'd1', response: 'YES', estimated_end: '17:42', end_is_hard: 0 }] })];
  for (const p of cases) {
    const words = [p.headline, p.detail].concat((p.things || []).map((t) => t.says)).join(' ');
    ok('  ' + p.state + ' has no em dash', !/—/.test(words), words);
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
