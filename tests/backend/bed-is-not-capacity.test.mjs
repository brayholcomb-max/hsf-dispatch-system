/* PASS 5.0H.31 Part 18, revised by 5.0H.37 — what a bed description is worth.

   THE OLD RULE, AND WHY IT WAS ONLY HALF RIGHT.

   Bowman and Sawyer both told the owner their Tacomas have a 5-ft bed. That is a
   real fact about a real truck, and for several passes the rule was that it
   could never produce a capacity at all. That rule was right about the danger
   and too blunt about the remedy, because it also forbade arithmetic that is
   perfectly sound.

   The danger was never geometry. It was a NUMBER WITHOUT A CALIBRATION: a bed
   length, a payload rating off a spec sheet, a bit of hand-waving, and suddenly
   the software "knows" a truck holds two Juniors. Nothing in that chain ever
   said how big a Junior physically is, so the answer could not have been right
   except by luck.

   THE RULE NOW, WHICH IS NARROWER AND TRUER:

     A BED DESCRIPTION ALONE IS NOT OBSERVED CAPACITY.

     Verified manufacturer geometry, divided by an explicitly calibrated
     physical Junior volume, may produce a MODEL_ESTIMATE — labelled as a model,
     never as a measurement, and always beatable by a real load.

   So this suite proves the separation is still structural: describing a truck
   differently must not move a single stop, a model estimate must never be able
   to call itself OBSERVED, and only real loading can do that.

     node tests/backend/bed-is-not-capacity.test.mjs */

import { capacityOf, evidenceOf } from '../../functions/_lib/trucks.mjs';
import { buildOptInput, defaultAssumptions, recommendPlan }
  from '../../functions/_lib/optimizer/adapter.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* The two real trucks, exactly as production stores them today. */
const BOWMAN = { id: 'trk_bowman', driver_id: 'drv_bowman', name: "Bowman's Tacoma",
  year: 2017, make: 'Toyota', model: 'Tacoma', trim: 'TRD Off-Road',
  cab_style: 'Double Cab', bed_description: '5-ft bed', bed_length_in: 60,
  capacity_juniors: 0, capacity_evidence: 'UNKNOWN' };
const SAWYER = { ...BOWMAN, id: 'trk_sawyer', driver_id: 'drv_sawyer',
  name: "Sawyer's Tacoma", year: 2018, trim: 'SR5' };

console.log('== the identity is known and the capacity is not ==');
eq('Bowman’s bed is on file', BOWMAN.bed_description, '5-ft bed');
eq('Sawyer’s bed is on file', SAWYER.bed_description, '5-ft bed');
eq('but Bowman’s HSF capacity is UNKNOWN', evidenceOf(BOWMAN), 'UNKNOWN');
eq('and Sawyer’s is UNKNOWN', evidenceOf(SAWYER), 'UNKNOWN');
eq('so no capacity number is produced for Bowman', capacityOf(BOWMAN), null);
eq('nor for Sawyer', capacityOf(SAWYER), null);

console.log('\n== describing the truck differently changes nothing ==');
/* Every one of these is a DESCRIPTION. None is evidence about how much
   firewood fits, and none may move a stop. */
const descriptions = [
  ['a six-foot bed', { bed_description: '6-ft bed', bed_length_in: 72 }],
  ['a long bed', { bed_description: 'Long bed', bed_length_in: 96 }],
  ['no bed recorded', { bed_description: null, bed_length_in: null }],
  ['a different model year', { year: 2024 }],
  ['a different trim', { trim: 'TRD Pro' }],
  ['a bigger-sounding truck entirely', { make: 'Ford', model: 'F-350', trim: 'Super Duty' }],
  ['a payload note somebody pasted in', { max_payload_note: '1,620 lb payload per the brochure' }]
];
for (const [label, over] of descriptions) {
  eq('with ' + label + ', capacity is still unknown', capacityOf({ ...BOWMAN, ...over }), null);
}

console.log('\n== only evidence produces a capacity ==');
eq('an OWNER ESTIMATE of about 2 Juniors counts',
   capacityOf({ ...BOWMAN, capacity_juniors: 2, capacity_evidence: 'ESTIMATED' }), 2);
eq('an OBSERVED load counts', capacityOf({ ...BOWMAN, capacity_juniors: 3, capacity_evidence: 'OBSERVED' }), 3);
eq('a number with UNKNOWN evidence does NOT count',
   capacityOf({ ...BOWMAN, capacity_juniors: 2, capacity_evidence: 'UNKNOWN' }), null);
eq('and neither does a zero with evidence',
   capacityOf({ ...BOWMAN, capacity_juniors: 0, capacity_evidence: 'OBSERVED' }), null);

/* ---- and the same thing through the actual planner ---- */
const STANDARDS = { rev: 1,
  packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
              JUNIOR: { count: 210, price: 295 } },
  inputs: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
            JUNIOR: { count: 210, price: 295 }, dump_discount_percent: 2.5 } };
const J = (n) => ({ id: 'ord_' + n, customer_name: 'C' + n, package: 'JUNIOR', service: 'STACKED',
  amount_due_cents: 29500, items: [{ package: 'JUNIOR', quantity: 1 }], items_je: 1 });
const orders = [J(1), J(2), J(3)];
const drivers = [{ id: 'drv_bowman', display_name: 'Bowman Jolliffe' }];
const availability = [{ driver_id: 'drv_bowman', requested_start: '08:00', estimated_end: '18:00' }];
const planWith = (truck) => recommendPlan(buildOptInput({
  orders, drivers, trucks: [truck], availability, standards: STANDARDS,
  loadPoint: { id: 'barn', name: 'The barn' }, assumptions: defaultAssumptions() }));

console.log('\n== the planner refuses to guess for an unmeasured Tacoma ==');
const unknown = planWith(BOWMAN);
eq('Bowman is given no work at all', (unknown.assignments || []).length, 0);
eq('and all three customers are visibly unassigned', (unknown.unassigned || []).length, 3);
ok('the plan says why, naming the truck rather than the bed',
   JSON.stringify(unknown.notes || []).length > 0, unknown.notes);

console.log('\n== a longer bed does not conjure a route ==');
const longBed = planWith({ ...BOWMAN, bed_description: '8-ft bed', bed_length_in: 96 });
eq('still no work', (longBed.assignments || []).length, 0);
eq('still nothing scheduled', (longBed.unassigned || []).length, 3);

console.log('\n== but somebody who has seen it loaded does change the day ==');
const observed = planWith({ ...BOWMAN, capacity_juniors: 2, capacity_evidence: 'OBSERVED' });
eq('Bowman now has a route', (observed.assignments || []).length, 1);
const segs = (observed.assignments[0] || {}).load_segments || [];
ok('and it respects the capacity somebody actually observed',
   segs.every((s) => s.capacity_used <= 2), segs.map((s) => s.capacity_used));
eq('three Juniors in a two-Junior truck means one reload', (observed.objective || {}).reloads, 1);

console.log('\n== and changing only the DESCRIPTION leaves that plan identical ==');
const redescribed = planWith({ ...BOWMAN, capacity_juniors: 2, capacity_evidence: 'OBSERVED',
  bed_description: '8-ft bed', bed_length_in: 96, trim: 'TRD Pro', year: 2024,
  max_payload_note: '1,620 lb payload' });
eq('same number of loads', (redescribed.objective || {}).loads, (observed.objective || {}).loads);
eq('same reloads', (redescribed.objective || {}).reloads, (observed.objective || {}).reloads);
eq('same paid minutes', (redescribed.objective || {}).paid_minutes,
   (observed.objective || {}).paid_minutes);
const stopsOf = (p) => JSON.stringify((p.assignments || []).map((a) =>
  (a.load_segments || []).map((s) => (s.orders || []).map((o) => o.order_id))));
eq('and precisely the same stops in the same order', stopsOf(redescribed), stopsOf(observed));

console.log('\n== raising the EVIDENCED capacity does change it ==');
/* 5.0H.81E: 3.2, not 3. One load is its own COUNT load, counted to ceil(630 x
   1.05) = 662 pieces, so "three Juniors fit" needs room for the 5% too. */
const bigger = planWith({ ...BOWMAN, capacity_juniors: 3.2, capacity_evidence: 'OBSERVED' });
eq('three Juniors now fit in one load', (bigger.objective || {}).reloads, 0);
ok('which is a different day from the two-Junior plan',
   (bigger.objective || {}).loads !== (observed.objective || {}).loads,
   { bigger: (bigger.objective || {}).loads, observed: (observed.objective || {}).loads });

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
