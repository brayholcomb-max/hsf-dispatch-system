/* THE MATH DECIDES THE LOADS (owner decision, 2026-09-12)
 *
 * On the morning of a real delivery the Operator app asked the owner, twice,
 * whether ordinary loads would fit on the truck, and each NO turned a 5:32 PM
 * day into a 6:28 PM day with a third barn trip. The owner's rule, stated that
 * morning: the canonical truck capacity is the planning authority, the
 * optimizer packs against it, and a person is never asked to confirm ordinary
 * arithmetic. Humans review EVIDENCE about a truck, in the learning system,
 * before it changes the standard. They do not review dispatch math.
 *
 * What stays from 5.0H.80 is the honest presentation: what is physically on
 * each load, in pieces, and the engine's number without the rounding that once
 * made 2.048 read as 2.
 *
 * Deterministic fixtures. No network, no database, no clock.
 *   node tests/backend/physical-load.test.mjs
 */

import { buildOptInput, defaultAssumptions, recommendPlan }
  from '../../functions/_lib/optimizer/adapter.mjs';
import { piecesFor, physicalWords } from '../../functions/_lib/physical-load.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });

const STANDARDS = {
  rev: 1,
  packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
              JUNIOR: { count: 210, price: 295 } },
  inputs: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
            JUNIOR: { count: 210, price: 295 }, dump_discount_percent: 2.5 }
};
const BARN = { id: 'barn', name: 'The barn' };
const MAKE_GOOD = {
  id: 'ord_makegood', customer_name: 'Make Good', package: 'CUSTOM', service: 'STACKED',
  custom_pieces: 220, amount_override_cents: 0, amount_due_cents: 0,
  items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: 220 }]
};
const junior = (n) => ({
  id: 'ord_j' + n, customer_name: 'Junior Customer ' + n, package: 'JUNIOR', service: 'STACKED',
  amount_due_cents: 29500, items: [{ package: 'JUNIOR', quantity: 1 }], items_je: 1
});
const DRIVERS = [{ id: 'drv_1', display_name: 'Alton Hixon' }];
/* The real truck: 2.65 Juniors from the volume model. */
const TRUCKS = [{ id: 'trk_1', driver_id: 'drv_1', name: 'F-150',
                  model_planning_je: 2.65, model_capacity_je: 2.65,
                  capacity_evidence: 'MODEL_ESTIMATE' }];
const AVAIL = [{ driver_id: 'drv_1', requested_start: '08:00', estimated_end: '18:00' }];

const plan = () => recommendPlan(buildOptInput({
  orders: [MAKE_GOOD, junior(1), junior(2), junior(3)],
  drivers: DRIVERS, trucks: TRUCKS, availability: AVAIL,
  standards: STANDARDS, loadPoint: BARN, assumptions: defaultAssumptions()
}));
const segsOf = (p) => ((p.assignments || [])[0] || {}).load_segments || [];
const idsOn = (seg) => (seg.orders || []).map((o) => o.order_id).sort();

console.log('\n== the piece count is the physical truth ==');
{
  eq('220 large pieces is 220 pieces', piecesFor(MAKE_GOOD, STANDARDS), 220);
  eq('a Junior is the standard count', piecesFor(junior(1), STANDARDS), 210);
  eq('a mixed order adds up',
     piecesFor({ items: [{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }] },
               STANDARDS), 280);
  eq('an unknown package is unknown, not zero',
     piecesFor({ items: [{ package: 'MYSTERY', quantity: 1 }] }, STANDARDS), null);
  eq('a custom order IS its piece count',
     physicalWords(MAKE_GOOD, STANDARDS, '1× Custom (220 pieces)'), '220 pieces');
  eq('a Junior says what it is and how many pieces',
     physicalWords(junior(1), STANDARDS, '1× Junior'), '1× Junior · 210 pieces');
}

console.log('\n== the real Saturday, packed by the math alone ==');
{
  const p = plan();
  const segs = segsOf(p);
  eq('the optimizer packs the day into two loads', segs.length, 2, segs.map(idsOn));
  eq('  one barn reload', ((p.assignments || [])[0] || {}).reloads, 1);
  const mg = segs.find((s) => idsOn(s).includes('ord_makegood'));
  ok('  the make-good rides with a Junior, because 2.048 fits in 2.65',
     !!mg && mg.deliveries === 2, mg && idsOn(mg));
  ok('  and that load is reported as 2.048, not rounded to 2',
     !!mg && Math.abs(Number(mg.capacity_used) - 2.048) < 0.002, mg && mg.capacity_used);
  eq('  430 pieces of wood on that load', mg && mg.pieces_total, 430);
  ok('  every load says what is on it in pieces',
     segs.every((s) => (s.orders || []).every((o) => /pieces/.test(String(o.physical_label)))),
     segs.map((s) => (s.orders || []).map((o) => o.physical_label)));
  eq('  everyone is served', segs.reduce((n, s) => n + s.deliveries, 0), 4);
  ok('  no load exceeds the canonical capacity',
     segs.every((s) => Number(s.capacity_used) <= Number(s.capacity_juniors) + 1e-9));
}

console.log('\n== nobody is asked to confirm the arithmetic ==');
{
  const p = plan();
  const segs = segsOf(p);
  ok('no load carries a question for a person',
     segs.every((s) => s.needs_owner_confidence === undefined), segs.map((s) => Object.keys(s)));
  ok('no load carries an owner decision', segs.every((s) => s.owner_decision === undefined));
  ok('the plan carries no load-fit review', p.load_fit === undefined);
  const words = JSON.stringify(p);
  ok('and no copy asks anybody to measure the truck before sending',
     !/not been proven by a real load|Nobody has measured this truck|go on the truck together/.test(words));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
