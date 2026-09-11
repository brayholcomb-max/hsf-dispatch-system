/* A PIN MAY COST MINUTES. IT MAY NOT LOSE A CUSTOMER. (5.0H.79F)
 *
 * Found by this pass's own route-pins suite, and worth a file of its own.
 *
 * On a day with a customer promised 8 to 10, pinning another stop first
 * produced a pinned plan with ONE stop on it. The promised customer was not on
 * the route and was not in `unassigned` either — the solver found nowhere
 * feasible to put them and did not say so. The safety check compared COUNTS
 * (unassigned 0 = 0, violations 0 = 0) and called it safe, and the dropped
 * customer was reported to Lyle as a saving of 117 minutes and one reload.
 *
 * Had that shipped, "make-good first" on a real Saturday could have silently taken
 * a paying customer off the driver's route. These are pure checks on the
 * safety rule itself, so they run in milliseconds and need no server.
 */

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });

const { pinIsSafe, planWithPins, pinExtrasFrom } = await import('../../functions/_lib/route-pins.mjs');

const plan = (stops, { unassigned = [], violations = 0 } = {}) => ({
  objective: { violations, paid_minutes: 100, labor_cents: 2667, reloads: 0 },
  assignments: stops.length ? [{ driver_id: 'd1', stops: stops.map((id) => ({ order_id: id })) }] : [],
  unassigned: unassigned.map((id) => ({ order_id: id }))
});

console.log('\n== the exact plan that shipped the wrong answer ==');
{
  /* The suggestion delivered to both. The pinned plan delivered to one and did
     not list the other anywhere. */
  const suggested = plan(['promised', 'later']);
  const pinnedVanished = plan(['later']);
  const r = pinIsSafe(suggested, pinnedVanished);
  eq('a customer who vanishes from the plan makes the pin unsafe', r.safe, false);
  eq('  and it is named as a customer left off the route', r.reason, 'UNSERVED');
  ok('  with the missing customer identified', (r.lost_order_ids || []).includes('promised'),
     r.lost_order_ids);
  ok('  and said in words', /off the route/.test(r.says || ''), r.says);
}

console.log('\n== deferral is caught the same way ==');
{
  /* The solver DID report this one as unassigned. The set check does not care
     which way the customer was lost. */
  const r = pinIsSafe(plan(['a', 'b']), plan(['b'], { unassigned: ['a'] }));
  eq('a customer moved to unassigned is also a lost customer', r.safe, false);
}

console.log('\n== what a pin is allowed to do ==');
{
  eq('reordering the same customers is safe', pinIsSafe(plan(['a', 'b', 'c']), plan(['c', 'a', 'b'])).safe, true);
  /* A customer the suggestion could not serve either is not the pin's fault. */
  eq('a customer neither plan could serve does not block the pin',
     pinIsSafe(plan(['a'], { unassigned: ['x'] }), plan(['a'], { unassigned: ['x'] })).safe, true);
  eq('a pinned plan that serves MORE is safe',
     pinIsSafe(plan(['a'], { unassigned: ['b'] }), plan(['b', 'a'])).safe, true);
}

console.log('\n== a broken promise is still refused ==');
{
  const r = pinIsSafe(plan(['a', 'b']), plan(['b', 'a'], { violations: 1 }));
  eq('more violations than the suggestion is unsafe', r.safe, false);
  eq('  and named as a broken promise', r.reason, 'BREAKS_PROMISE');
}

console.log('\n== the two-pass never hands back a plan that lost somebody ==');
{
  /* A fake planner that reproduces the defect: with a seed, it drops the
     other customer. planWithPins must fall back to the suggestion and say why,
     never return the pinned plan. */
  const pins = [{ order_id: 'later', kind: 'FIRST' }];
  const r = planWithPins({
    build: (extra) => ({ extra }),
    recommend: (input) => ((input.extra && input.extra.firstPins && input.extra.firstPins.length)
      ? plan(['later'])                  // pinned: 'promised' vanished
      : plan(['promised', 'later'])),    // suggestion: both served
    pins
  });
  eq('the pin is refused', r.pinned, false);
  eq('  the suggestion is what gets used', r.plan.assignments[0].stops.length, 2);
  ok('  and the refusal travels with it', r.refused && r.refused.reason === 'UNSERVED', r.refused);
  eq('  no cost is claimed for a plan that was not used', r.cost, null);
}

console.log('\n== two firsts on one driver ==');
{
  const ex = pinExtrasFrom(plan(['a', 'b']),
    [{ order_id: 'a', kind: 'FIRST' }, { order_id: 'b', kind: 'FIRST' }]);
  eq('only one can be first', ex.firstPins.length, 1);
  eq('  the other is reported, not dropped', ex.conflicts.length, 1);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
