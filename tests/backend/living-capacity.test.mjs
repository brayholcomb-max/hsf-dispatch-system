/* CAPACITY IS EVIDENCE, NOT A CONSTANT (5.0H.56, Parts 17-26).
 *
 * The Tacoma disagreement is what this suite is about. The model says roughly
 * 0.95 Juniors. HSF delivers Juniors in Tacomas every Saturday. The owner
 * believes a Tacoma may carry rather more than one.
 *
 * Three answers were available and two of them are wrong:
 *
 *   Keep 1.55        a number from a retired assumption nobody believes
 *   Write 1.25       a different guess, with the same standing as the last one
 *   LET IT LEARN     the truck proves what it holds, one real load at a time
 *
 * So no number is hard-coded. The model is a starting point that a real load
 * outranks, and the rules below are what make that safe:
 *
 *   A LOAD THAT FITTED can only raise the floor. A driver taking a small load
 *   on a quiet Saturday must never shrink his own truck.
 *
 *   A LOAD THAT DID NOT FIT can only lower the ceiling, and planning stays
 *   strictly BELOW the amount that was refused — never at it.
 *
 *   A CONTRADICTION IS NOT AVERAGED. If a truck has carried 1.4 and failed at
 *   1.2, both are things somebody watched, and no arithmetic reconciles them.
 *   It fails closed and asks a person, because planning against a number
 *   invented from a contradiction costs a Saturday.
 *
 * And the whole thing has to cost the business nothing: a normal Saturday
 * teaches the software through LEFT BARN, which a driver already taps.
 */

import { capacityOf, capacityDetail } from '../../functions/_lib/trucks.mjs';
import { learnFromEvidence } from '../../functions/_lib/capacity-learning.mjs';

/* P2R (2026-09-21): THE OWNER'S 1 / 2 / 3 RULE REPLACED "ONE LOAD AT A TIME".
 *
 * This suite was written for a truck that proves what it holds "one real load
 * at a time" — the first Junior that left moved the plan at once. The owner's
 * standing policy is now staged: one strong observation is STORED, two raise a
 * concern for Bray, and three consistent ones may promote a WORKING estimate.
 * The Tacoma still learns upward from real Saturdays, which was always the
 * point; it just needs three of them to agree. `plannedAfter` runs the real rule
 * over the loads seen so far and hands the result to the real planner. */
let seq = 0;
const fitObs = (je) => ({ kind: 'LOAD_FIT', je, quality: 'HIGH', eligible: 1,
  observed_at: '2026-09-' + String(10 + (seq++)).padStart(2, '0') + 'T12:00:00Z' });
function plannedAfter(loads, t) {
  const v = learnFromEvidence({ base: t.model_planning_je, observations: loads.map(fitObs) });
  return capacityDetail({ ...t, working_capacity_je: v.working_je,
    observed_lower_je: loads.length ? Math.max(...loads) : null });
}

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* A truck as the database holds one. */
const truck = (o = {}) => ({
  id: 'trk_test', capacity_evidence: 'MODEL_ESTIMATE',
  capacity_juniors: null, model_planning_je: null, model_capacity_je: null,
  observed_lower_je: null, observed_upper_je: null, planning_quantum_je: 0.05, ...o
});

/* ==========================================================================
   1. THE MODEL IS A STARTING POINT, NOT A VERDICT
   ========================================================================== */

console.log('\n== a truck with only arithmetic behind it ==');
{
  const t = truck({ model_planning_je: 0.95 });
  const d = capacityDetail(t);
  eq('plans at the model number', d.planning_je, 0.95);
  eq('  and says that is all it is', d.basis, 'MODEL_ESTIMATE');
}

console.log('\n== one real load is stored, and the plan waits for more ==');
{
  /* THE TACOMA, ON THE FIRST SATURDAY IT CARRIES A JUNIOR. */
  const t = truck({ model_planning_je: 0.95 });
  const d = plannedAfter([1.0], t);
  eq('one Junior that left does not move the plan yet', d.planning_je, 0.95);
  eq('  it is still planned on the model', d.basis, 'MODEL_ESTIMATE');
  eq('  but the load is kept, to explain it and to count', d.observed_lower_je, 1.0);
  ok('  and the model is still on file', d.model_planning_je === 0.95, d);
}

/* ==========================================================================
   2. LEARNING ONLY EVER MOVES THE RIGHT WAY
   ========================================================================== */

console.log('\n== three consistent loads raise the plan ==');
{
  const t = truck({ model_planning_je: 0.95 });
  eq('  after one', plannedAfter([1.0], t).planning_je, 0.95);
  eq('  after two', plannedAfter([1.0, 1.1], t).planning_je, 0.95);
  const three = plannedAfter([1.0, 1.1, 1.25], t);
  eq('  after three it plans at what ALL three proved', three.planning_je, 1.0);
  eq('    as a working estimate, not a measurement', three.basis, 'WORKING_ESTIMATE');
}

console.log('\n== a small load does NOT shrink the truck ==');
{
  /* The failure this prevents: a driver takes half a load on a quiet Saturday
     and the truck is permanently demoted to half a load. */
  const t = truck({ model_planning_je: 0.95 });
  const after = plannedAfter([0.4, 0.5, 0.45], t);
  eq('three small loads leave the plan at the model', after.planning_je, 0.95);
  ok('  because a load below the plan teaches nothing about the size of the truck',
     after.basis === 'MODEL_ESTIMATE', after);
}

console.log('\n== a single failed load does not cap the truck for ever ==');
{
  /* It used to: one "did not fit" at 1.40 pulled a 2.0 truck under 1.40 for every
     future day. Now that one report is stored, and TODAY is planned from what
     actually fit (truck_day_capacity) without touching tomorrow. */
  const tight = capacityDetail(truck({ model_planning_je: 2.0, observed_upper_je: 1.40 }));
  eq('one report leaves tomorrow at the model', tight.planning_je, 2.0);
  const today = capacityDetail(truck({ model_planning_je: 2.0, observed_upper_je: 1.40, day_capacity_je: 1.35 }));
  eq('  while today is planned at what really went on', today.planning_je, 1.35);
  eq('  and says so', today.basis, 'TODAY_OBSERVED');
}

/* ==========================================================================
   3. A CONTRADICTION IS NOT A NUMBER
   ========================================================================== */

console.log('\n== two events that cannot both be true ==');
{
  /* Carried 1.4. Failed at 1.2. Somebody watched each of these. */
  const d = capacityDetail(truck({ model_planning_je: 0.95,
    observed_lower_je: 1.40, observed_upper_je: 1.20 }));

  ok('the truck cannot be planned', d.planning_je === null, d.planning_je);
  eq('  and says exactly why', d.basis, 'EVIDENCE_CONFLICT');
  ok('  naming both real amounts', d.conflict &&
     /1\.4/.test(d.conflict.what) && /1\.2/.test(d.conflict.what), d.conflict);
  ok('  suggesting what usually causes it', d.conflict &&
     /stacking|wrong truck|written down wrong/i.test(d.conflict.why), d.conflict);
  ok('  and giving it to a person', d.conflict && /CHECK/i.test(d.conflict.action), d.conflict);

  /* THE THING IT MUST NOT DO. */
  ok('it does NOT split the difference', d.planning_je !== 1.3, d.planning_je);
  ok('  and does not quietly believe one witness', d.planning_je !== 1.15 && d.planning_je !== 1.40,
     d.planning_je);

  eq('capacityOf agrees the truck is unplannable', capacityOf(truck({
    model_planning_je: 0.95, observed_lower_je: 1.40, observed_upper_je: 1.20 })), null);
}

console.log('\n== equal bounds are also a contradiction ==');
{
  /* 1.2 fitted AND 1.2 did not fit. */
  const d = capacityDetail(truck({ observed_lower_je: 1.20, observed_upper_je: 1.20 }));
  eq('the same amount cannot both fit and not fit', d.basis, 'EVIDENCE_CONFLICT');
  ok('  so it fails closed', d.planning_je === null, d.planning_je);
}

/* ==========================================================================
   4. THE TACOMA IS NOT PINNED TO ANYTHING
   ========================================================================== */

console.log('\n== the Tacoma can learn upward, which is the point ==');
{
  /* The sequence the owner described, under the owner's staged rule. */
  const model = 0.95;
  const t = truck({ model_planning_je: model });
  const journey = [
    { loads: [],                 expect: 0.95, why: 'model only, before any real Saturday' },
    { loads: [1.00],             expect: 0.95, why: 'the first Junior that actually left — stored' },
    { loads: [1.00, 1.10],       expect: 0.95, why: 'a second agrees — a concern for Bray, no change' },
    { loads: [1.00, 1.10, 1.25], expect: 1.00, why: 'a third agrees — the plan moves' }
  ];
  for (const step of journey) {
    const d = plannedAfter(step.loads, t);
    ok('  ' + step.why + ' → ' + step.expect, d.planning_je === step.expect,
       { got: d.planning_je, expected: step.expect });
  }
  const v2 = learnFromEvidence({ base: model, observations: [1.0, 1.1].map(fitObs) });
  eq('  two loads raise exactly one flag', v2.concern, 'TRUCK_CAPACITY_MAY_BE_OFF');

  /* NOT PINNED TO THE OLD GUESS EITHER. Nothing anywhere returns 1.55 unless a
     real load proves it. */
  const noEvidence = capacityDetail(truck({ model_planning_je: model }));
  ok('and nothing invents the retired 1.55', noEvidence.planning_je !== 1.55,
     noEvidence.planning_je);
}

console.log('\n== a model revision cannot erase a promoted estimate ==');
{
  /* A new brochure formula lowers the model. Three Saturdays still said what they said. */
  const before = capacityDetail(truck({ model_planning_je: 1.20, working_capacity_je: 1.25 }));
  const after = capacityDetail(truck({ model_planning_je: 0.80, working_capacity_je: 1.25 }));
  eq('the learned estimate survives a worse model', after.planning_je, before.planning_je);
  eq('  and is still the reason', after.basis, 'WORKING_ESTIMATE');
}

console.log('\n== volume and fit only, never weight ==');
{
  const d = capacityDetail(truck({ model_planning_je: 0.95, observed_lower_je: 1.25 }));
  ok('nothing here claims a payload or a safety rating',
     !('payload' in d) && !('weight' in d) && !('safe' in d), Object.keys(d));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
