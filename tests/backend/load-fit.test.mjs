/* WILL THESE TWO DELIVERIES ACTUALLY FIT? (5.0H.80)
 *
 * The owner looked at the real route review for 12 September and did not
 * believe it. The screen said:
 *
 *     LOAD 1     2 of 2.7 Juniors · 0.6 left
 *     1x Custom (220 pieces) · 1 Juniors · about 57 min
 *     1x Junior · 1 Junior · about 55 min
 *
 * Three separate problems in six numbers. The load is 2.048 junior-equivalents,
 * not 2 — rounding it down made a load at the edge of the model look like one
 * with room to spare. The 2.65 capacity is a MODEL_ESTIMATE derived from a
 * cargo-box volume and a generic forestry conversion, so "0.6 left" describes
 * space nobody has ever seen. And the stop rows said the same wood twice, in
 * two vocabularies, inventing "1 Juniors" on the way.
 *
 * Underneath the presentation is the real question: 220 large pieces and a
 * Junior, in one pickup bed. The model says yes. The owner, standing next to
 * the truck, doubts it. This suite is about HSF being able to hear that.
 *
 * Deterministic fixtures. No network, no database, no clock.
 *   node tests/backend/load-fit.test.mjs
 */

import { buildOptInput, defaultAssumptions, recommendPlan }
  from '../../functions/_lib/optimizer/adapter.mjs';
import { comboKey, separationsFrom, capsFrom, decisionFor, piecesFor, physicalWords,
         needsOwnerConfidence, confidenceWords, annotateLoadFit,
         FITS, DOES_NOT_FIT, OPERATOR_PRECHECK }
  from '../../functions/_lib/load-fit.mjs';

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

/* THE REAL SATURDAY'S SHAPE: a 220-piece complimentary make-good and three
   Juniors, on a truck whose 2.65 Juniors nobody has measured. */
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
/* A MODEL_ESTIMATE truck plans from `model_planning_je` — the volume model's
   number — not from a stated `capacity_juniors`, which is what an owner's own
   estimate would be. This is the real Saturday's truck. */
const TRUCKS = [{ id: 'trk_1', driver_id: 'drv_1', name: 'F-150',
                  model_planning_je: 2.65, model_capacity_je: 2.65,
                  capacity_evidence: 'MODEL_ESTIMATE' }];
const AVAIL = [{ driver_id: 'drv_1', requested_start: '08:00', estimated_end: '18:00' }];

function plan(separations, loadCaps) {
  const input = buildOptInput({
    orders: [MAKE_GOOD, junior(1), junior(2), junior(3)],
    drivers: DRIVERS, trucks: TRUCKS, availability: AVAIL,
    standards: STANDARDS, loadPoint: BARN, assumptions: defaultAssumptions(),
    separations: separations || [], loadCaps: loadCaps || []
  });
  return recommendPlan(input);
}
const segsOf = (p) => ((p.assignments || [])[0] || {}).load_segments || [];
const idsOn = (seg) => (seg.orders || []).map((o) => o.order_id).sort();
const together = (p, a, b) => segsOf(p).some((s) => {
  const ids = idsOn(s); return ids.includes(a) && ids.includes(b);
});

console.log('\n== the piece count is the physical truth, and it is knowable ==');
{
  eq('220 large pieces is 220 pieces', piecesFor(MAKE_GOOD, STANDARDS), 220);
  eq('a Junior is the standard count', piecesFor(junior(1), STANDARDS), 210);
  eq('two Juniors is twice that',
     piecesFor({ items: [{ package: 'JUNIOR', quantity: 2 }] }, STANDARDS), 420);
  eq('a mixed order adds up',
     piecesFor({ items: [{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }] },
               STANDARDS), 280);
  eq('a package nobody has a count for is unknown, not zero',
     piecesFor({ items: [{ package: 'MYSTERY', quantity: 1 }] }, STANDARDS), null);
}

console.log('\n== the wood is said once, in one vocabulary ==');
{
  const mg = physicalWords(MAKE_GOOD, STANDARDS, '1× Custom (220 pieces)');
  eq('a custom order IS its piece count', mg, '220 pieces');
  ok('  and does not say Custom twice', !/Custom.*Custom/.test(mg), mg);
  const j = physicalWords(junior(1), STANDARDS, '1× Junior');
  eq('a Junior says what it is and how many pieces', j, '1× Junior · 210 pieces');
  ok('  and never invents "1 Juniors"', !/\b1 Juniors\b/.test(j), j);
}

console.log('\n== the screenshot, replanned honestly ==');
const p0 = plan([]);
{
  const segs = segsOf(p0);
  ok('the day is planned', segs.length > 0, segs.length);
  /* The load the make-good is on, wherever the solver put it: the screenshot's
     complaint is about what rides WITH it, not about its position. */
  const first = segs.find((sg) => idsOn(sg).includes('ord_makegood'));
  ok('the make-good is on a load', !!first, segs.map(idsOn));
  eq('that load carries two deliveries', first.deliveries, 2);
  ok('  the make-good and a Junior', idsOn(first).includes('ord_makegood'), idsOn(first));
  ok('  which is 2.048 junior-equivalents, not 2',
     Math.abs(Number(first.capacity_used) - 2.048) < 0.002, first.capacity_used);
  ok('  and it is NOT reported as a whole number',
     Number(first.capacity_used) !== Math.round(Number(first.capacity_used)), first.capacity_used);
  eq('  430 pieces of wood physically go on the truck', first.pieces_total, 430);
  const words = (first.orders || []).map((o) => o.physical_label).join(' | ');
  ok('  each delivery says its own pieces', /220 pieces/.test(words) && /210 pieces/.test(words), words);
  ok('  and nothing says "1 Juniors"', !/\b1 Juniors\b/.test(words), words);
}

console.log('\n== a capacity nobody measured never sounds measured ==');
{
  ok('the model estimate says so in words',
     /not been proven/.test(confidenceWords('MODEL_ESTIMATE')), confidenceWords('MODEL_ESTIMATE'));
  ok('an observed capacity reads differently',
     /Measured/.test(confidenceWords('OBSERVED')), confidenceWords('OBSERVED'));
  ok('an unknown one is not dressed up',
     /Nobody has measured/.test(confidenceWords(null)), confidenceWords(null));
}

console.log('\n== HSF asks once, where the model is closest to wrong ==');
{
  const p = plan([]);
  const fit = annotateLoadFit(p, { decisions: [], separations: [] });
  const segs = segsOf(p);
  const asked = segs.filter((s) => s.needs_owner_confidence);
  eq('exactly one load asks the owner anything', asked.length, 1, segs.map((s) => s.capacity_used));
  ok('  and it is the heaviest one',
     Number(asked[0].capacity_used) >= Math.max(...segs.map((s) => Number(s.capacity_used))),
     segs.map((s) => s.capacity_used));
  eq('  the review is reported to the screen', fit.reviews.length, 1);
  eq('    with the physical total', fit.reviews[0].pieces_total, 430);
  eq('    and the evidence behind the capacity', fit.reviews[0].capacity_evidence, 'MODEL_ESTIMATE');

  /* A single delivery riding alone is not a question about sharing. */
  const solo = needsOwnerConfidence({ capacityEvidence: 'MODEL_ESTIMATE',
    orderIds: ['ord_j1'], decisions: [] });
  eq('one delivery on a load is never a question', solo, false);
  eq('a measured truck is not a question either',
     needsOwnerConfidence({ capacityEvidence: 'OBSERVED', orderIds: ['a', 'b'], decisions: [] }),
     false);
}

console.log('\n== the owner says it will not fit, and the day really changes ==');
{
  const decisions = [{ verdict: DOES_NOT_FIT, source: OPERATOR_PRECHECK,
    order_ids: ['ord_makegood', 'ord_j1'], combo_key: comboKey(['ord_makegood', 'ord_j1']),
    je_total: 2.048,
    contents: [{ order_id: 'ord_makegood', junior_equivalent: 1.048, pieces: 220 },
               { order_id: 'ord_j1', junior_equivalent: 1, pieces: 210 }] }];
  const seps = separationsFrom(decisions);
  eq('one rejected combination is one separation', seps.length, 1);
  eq('  naming both deliveries', seps[0].orderIdA + '+' + seps[0].orderIdB, 'ord_j1+ord_makegood');

  /* AND THE SIZE IT PROVES. Separating those two customers alone would let the
     planner swap in an identical Junior and rebuild the same pile of wood. */
  const caps = capsFrom(decisions);
  eq('the ceiling follows the bulky delivery, not every customer on the trip',
     caps.length, 1, caps);
  eq('  which is the 220-piece make-good', caps[0].orderId, 'ord_makegood');
  ok('  strictly below the load that was refused, with room for rounding',
     caps[0].maxJuniorEquivalents < 2.0476, caps);

  const p1 = plan(seps, caps);
  ok('the two are never on the same load again',
     !together(p1, 'ord_makegood', 'ord_j1'), segsOf(p1).map(idsOn));
  ok('and no equivalent Junior is swapped into its place',
     segsOf(p1).every((s) => !(idsOn(s).includes('ord_makegood') && s.deliveries > 1)),
     segsOf(p1).map((s) => ({ ids: idsOn(s), je: s.capacity_used })));
  eq('every customer is still served',
     segsOf(p1).reduce((n, s) => n + s.deliveries, 0), 4, segsOf(p1).map(idsOn));
  ok('no load is over the truck',
     segsOf(p1).every((s) => Number(s.capacity_used) <= Number(s.capacity_juniors) + 1e-9),
     segsOf(p1).map((s) => s.capacity_used));
  ok('it costs at least one more trip to the barn',
     segsOf(p1).length > segsOf(p0).length,
     { before: segsOf(p0).length, after: segsOf(p1).length });
  ok('and the loads it did not refuse are still packed normally',
     segsOf(p1).some((s) => s.deliveries > 1), segsOf(p1).map(idsOn));

  /* AND THE DECISION IS NOT A NEW TRUCK SIZE. Nothing in the plan claims the
     capacity changed — only that these two do not ride together. */
  const capsBefore = segsOf(p0).map((s) => s.capacity_juniors);
  const capsAfter = segsOf(p1).map((s) => s.capacity_juniors);
  ok('the truck capacity is untouched by the decision',
     capsAfter.every((c) => Math.abs(Number(c) - 2.65) < 1e-9) &&
     capsBefore.every((c) => Math.abs(Number(c) - 2.65) < 1e-9),
     { capsBefore, capsAfter });
}

console.log('\n== a decision is about one combination, and only that one ==');
{
  const decisions = [{ verdict: FITS, source: OPERATOR_PRECHECK,
    order_ids: ['ord_makegood', 'ord_j1'], combo_key: comboKey(['ord_makegood', 'ord_j1']) }];
  eq('the same pair in the other order is the same decision',
     !!decisionFor(decisions, ['ord_j1', 'ord_makegood']), true);
  eq('a different pair is not', decisionFor(decisions, ['ord_j2', 'ord_j3']), null);
  eq('and "it fits" creates no separation', separationsFrom(decisions).length, 0);

  const p = plan([]);
  annotateLoadFit(p, { decisions, separations: [] });
  const first = segsOf(p).find((s) => idsOn(s).includes('ord_makegood'));
  eq('the load he ruled on stops asking', first.needs_owner_confidence, false);
  eq('  and says what he decided', first.owner_decision.verdict, FITS);
}

console.log('\n== a plan that breaks a decision says so out loud ==');
{
  const decisions = [{ verdict: DOES_NOT_FIT, source: OPERATOR_PRECHECK,
    order_ids: ['ord_makegood', 'ord_j1'], combo_key: comboKey(['ord_makegood', 'ord_j1']) }];
  /* A day that ignored the constraint — what a seeded pin could still produce. */
  const pretend = { assignments: [{ driver_id: 'drv_1', capacity_evidence: 'MODEL_ESTIMATE',
    load_segments: [{ segment: 1, label: 'LOAD 1', capacity_used: 2.048, capacity_juniors: 2.65,
      orders: [{ order_id: 'ord_makegood' }, { order_id: 'ord_j1' }] }] }] };
  const fit = annotateLoadFit(pretend, { decisions, separations: separationsFrom(decisions) });
  eq('the violation is reported', fit.violations.length, 1);
  eq('  on the load itself', pretend.assignments[0].load_segments[0].separation_violation, true);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
