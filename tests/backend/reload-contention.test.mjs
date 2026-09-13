/* PASS 5.0H.28, Parts 13 & 14 — the barn is one barn.

   THE DEFECT THIS SUITE EXISTS FOR, in the optimizer's own words before it was
   fixed (barn.ts): "only the morning session is pooled. A driver reloading at
   1 PM is assumed to be on his own."

   Assumed to be on his own — and so was the next driver, and the one after
   that. Three trucks pulling into the yard within the same minute all began
   loading in that minute, because a midday reload set `loadStart = t` with no
   shared resource of any kind. Every stop after those reloads inherited a
   departure time that could not happen, and a 3–4 PM promise made on the far
   side of that queue looked perfectly safe on the screen.

   Deterministic fixtures. No network, no database, no clock.
     node tests/backend/reload-contention.test.mjs */

import { buildOptInput, defaultAssumptions, recommendPlan } from '../../functions/_lib/optimizer/adapter.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const STANDARDS = {
  rev: 1,
  packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
              JUNIOR: { count: 210, price: 295 } },
  inputs: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
            JUNIOR: { count: 210, price: 295 }, dump_discount_percent: 2.5 }
};
const BARN = { id: 'barn', name: 'The barn' };

const order = (n, over = {}) => Object.assign({
  id: 'ord_' + n, customer_name: 'Customer ' + n, package: 'JUNIOR', service: 'STACKED',
  amount_due_cents: 29500, items: [{ package: 'JUNIOR', quantity: 1 }], items_je: 1
}, over);
const driver = (n, over = {}) => Object.assign({ id: 'drv_' + n, display_name: 'Driver ' + n }, over);
const truck = (n, cap, over = {}) => Object.assign({
  id: 'trk_' + n, driver_id: 'drv_' + n, name: 'Truck ' + n,
  capacity_juniors: cap, capacity_evidence: 'OBSERVED' }, over);
const avail = (n, start, end) => ({ driver_id: 'drv_' + n, requested_start: start, estimated_end: end });

function plan({ orders, drivers, trucks, availability, assumptions }) {
  const input = buildOptInput({ orders, drivers, trucks, availability,
    standards: STANDARDS, loadPoint: BARN, assumptions: assumptions || defaultAssumptions() });
  return recommendPlan(input);
}

/* ============ PART 13 — one truck, three Juniors, two loads ============ */
console.log('== a 2-Junior truck delivering 3 Juniors must go back to the barn ==');
const p13 = plan({
  orders: [order(1), order(2), order(3)],
  drivers: [driver(1)], trucks: [truck(1, 2)], availability: [avail(1, '08:00', '18:00')]
});
const a13 = (p13.assignments || [])[0];
ok('the day is planned', !!a13, Object.keys(p13));
if (a13) {
  eq('two loads', a13.loads, 2);
  eq('one reload', a13.reloads, 1);
  const segs = a13.load_segments || [];
  eq('two load segments', segs.length, 2);
  ok('no load exceeds the truck  ' + JSON.stringify(segs.map((s) => s.capacity_used)),
     segs.every((s) => s.capacity_used <= s.capacity_juniors), segs.map((s) => s.capacity_used));
  eq('all three customers are served', segs.reduce((n, s) => n + s.stops, 0), 3);
  eq('the second segment starts at the barn', segs[1] && segs[1].starts_at, 'BARN RELOAD');
  eq('and is marked as a reload', segs[1] && segs[1].is_reload, true);
  eq('the capacity used is the CANONICAL item total, not the package field',
     a13.total_junior_equivalents, 3);
}

/* ============ PART 14 — three trucks, one barn ============ */
console.log('\n== three drivers reloading, ONE loading position vs THREE ==');
/* Six Juniors across three 1-Junior trucks: everyone must return to the barn,
   and the day is symmetric so they arrive back together.
   5.0H.81E: 1.1 rather than 1.0. A final load is counted with 5% extra, so a
   truck holding exactly one Junior cannot carry a counted Junior at all; 1.1
   holds one plus its count and still not two, which is what this part needs. */
const many = {
  orders: [1, 2, 3, 4, 5, 6].map((n) => order(n)),
  drivers: [driver(1), driver(2), driver(3)],
  trucks: [truck(1, 1.1), truck(2, 1.1), truck(3, 1.1)],
  availability: [avail(1, '08:00', '18:00'), avail(2, '08:00', '18:00'), avail(3, '08:00', '18:00')]
};
const one = plan({ ...many, assumptions: defaultAssumptions({ reloadPositions: 1 }) });
const three = plan({ ...many, assumptions: defaultAssumptions({ reloadPositions: 3 }) });
const oneObj = one.objective || {}, threeObj = three.objective || {};

ok('both plans are feasible', oneObj.feasible === true && threeObj.feasible === true,
   { one: oneObj.feasible, three: threeObj.feasible });
ok('everybody reloads  ' + oneObj.reloads, (oneObj.reloads || 0) >= 3, oneObj.reloads);

/* THE ASSERTION THAT WOULD HAVE CAUGHT THE BUG.

   Same orders, same trucks, same drivers, same number of loads and reloads —
   the ONLY difference is how many trucks the barn can serve at once. Before
   5.0H.28 these two numbers were identical, because a midday reload started
   the moment the truck arrived no matter how many other trucks were already
   there. A barn that can load three trucks at once is a different business
   from one that can load a single truck, and the plan must be able to tell. */
ok('one loading position costs MORE paid driver time than three  1=' +
   oneObj.paid_minutes + ' 3=' + threeObj.paid_minutes,
   Number(oneObj.paid_minutes) > Number(threeObj.paid_minutes),
   { one: oneObj.paid_minutes, three: threeObj.paid_minutes });

/* And the extra cost must be queueing, not a different plan: identical work,
   identical trucks, identical trips. */
eq('same number of loads either way', oneObj.loads, threeObj.loads);
eq('same number of reloads', oneObj.reloads, threeObj.reloads);
eq('same drivers used', oneObj.drivers_used, threeObj.drivers_used);

console.log('\n== the queue does not lose anybody ==');
const served = (p) => (p.assignments || [])
  .reduce((n, a) => n + (a.load_segments || []).reduce((m, s) => m + s.stops, 0), 0);
eq('all six orders are delivered with one position', served(one) + (one.unassigned || []).length, 6);
eq('and with three', served(three) + (three.unassigned || []).length, 6);

/* ============ a promise on the far side of the queue ============ */
console.log('\n== a hard promise after the queue is still judged ==');
const promised = {
  orders: [order(1), order(2), order(3), order(4),
           order(5, { time_commitment: 'between 3:00 PM and 4:00 PM' })],
  drivers: [driver(1), driver(2)],
  trucks: [truck(1, 1), truck(2, 1)],
  availability: [avail(1, '08:00', '18:00'), avail(2, '08:00', '18:00')]
};
const tight = plan({ ...promised, assumptions: defaultAssumptions({ reloadPositions: 1 }) });
const tServed = served(tight), tUnassigned = (tight.unassigned || []).length;
eq('every order is scheduled or visibly unassigned', tServed + tUnassigned, 5);
ok('nothing is silently dropped', tServed + tUnassigned === 5,
   { served: tServed, unassigned: tUnassigned });
ok('the plan states whether it is feasible', typeof (tight.objective || {}).feasible === 'boolean');

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
