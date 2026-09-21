/* P2R — THE OWNER'S 1 / 2 / 3 CAPACITY RULE (2026-09-21).
 *
 *   ONE strong observation    stored. Canonical capacity is not rewritten.
 *   TWO consistent            flagged: "truck capacity may be off" — for Bray.
 *   THREE consistent          may promote a WORKING estimate, unless something
 *                             contradicts it. Never called measured.
 *
 * THE DEFECT IT REPLACES. `capacityDetail` planned a truck at the smallest
 * "did not fit" minus a quantum — for every future day, permanently, from ONE
 * report of any quality. A driver who chose two easy trips shrank his truck.
 *
 *   node tests/backend/capacity-policy.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { learnFromEvidence, recordObservation, qualityOf, CAPACITY_POLICY }
  from '../../functions/_lib/capacity-learning.mjs';
import { capacityDetail, capacityOf } from '../../functions/_lib/trucks.mjs';
import { deriveObligations } from '../../functions/_lib/obligations.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

let t = 0;
const at = () => '2026-09-' + String(10 + (t++)).padStart(2, '0') + 'T12:00:00.000Z';
const miss = (fit, planned = 2.0, cause = 'SPACE_LIMITED') => ({ kind: 'LOAD_DID_NOT_FIT', je: planned,
  fit_je: fit, cause, quality: qualityOf({ kind: 'LOAD_DID_NOT_FIT', cause }), eligible: 1, observed_at: at() });
const fit = (je) => ({ kind: 'LOAD_FIT', je, quality: 'HIGH', eligible: 1, observed_at: at() });

console.log('\n== what counts as strong ==');
eq('the truck physically would not take it', qualityOf({ kind: 'LOAD_DID_NOT_FIT', cause: 'SPACE_LIMITED' }), 'HIGH');
for (const c of ['DRIVER_CHOICE', 'SCHEDULE_CHANGED', 'CUSTOMER_CHANGED', 'UNSURE', 'OTHER', null]) {
  eq('  ' + (c || 'no reason given') + ' is weak', qualityOf({ kind: 'LOAD_DID_NOT_FIT', cause: c }), 'WEAK');
}
eq('a load that actually fitted is a physical fact', qualityOf({ kind: 'LOAD_FIT' }), 'HIGH');

console.log('\n== ONE strong miss: stored, nothing moves ==');
{
  const v = learnFromEvidence({ base: 2.0, observations: [miss(1.5)] });
  eq('no working estimate', v.working_je, null);
  eq('no concern', v.concern, null);
  eq('  but it is counted', v.count, 1);
  ok('  and it says one changes nothing', /nothing changes on one/i.test(v.why), v.why);
}

console.log('\n== TWO consistent: Bray is asked, the plan does not move ==');
{
  const v = learnFromEvidence({ base: 2.0, observations: [miss(1.5), miss(1.55)] });
  eq('it is flagged', v.concern, 'TRUCK_CAPACITY_MAY_BE_OFF');
  eq('  but the plan is unchanged', v.working_je, null);
  eq('  and it knows which way', v.direction, 'DOWN');
  ok('  in words', /one more would change the plan/i.test(v.why), v.why);
}

console.log('\n== THREE consistent: a working estimate, never called measured ==');
{
  const v = learnFromEvidence({ base: 2.0, observations: [miss(1.5), miss(1.55), miss(1.6)] });
  /* Every value proved to fit, so the smallest is the largest number HSF can stand behind. */
  eq('the estimate moves to what all three proved', v.working_je, 1.5);
  eq('  with no leftover concern', v.concern, null);
  ok('  and it says it is not a measurement', /not a measurement/i.test(v.why), v.why);
}

console.log('\n== three that DISAGREE with each other are not three ==');
{
  const v = learnFromEvidence({ base: 2.0, observations: [miss(1.0), miss(1.5), miss(1.9)] });
  ok('a spread wider than the tolerance is not "consistent"',
     v.working_je === null && v.count < CAPACITY_POLICY.PROMOTE_AT, v);
}

console.log('\n== contradictory evidence: nothing is learned ==');
{
  /* It carried 1.8 once; later a 1.7 "did not fit". Both were watched happening. */
  const v = learnFromEvidence({ base: 2.0, observations: [fit(1.8), miss(1.2, 1.7), miss(1.25, 1.7), miss(1.2, 1.7)] });
  eq('no promotion', v.working_je, null);
  eq('  and it says why', v.concern, 'CONTRADICTORY_EVIDENCE');
}

console.log('\n== weak evidence is stored and never counted ==');
{
  const weak = [1.2, 1.2, 1.2, 1.2].map((f) => miss(f, 2.0, 'DRIVER_CHOICE'));
  const v = learnFromEvidence({ base: 2.0, observations: weak });
  eq('four drivers choosing two trips teach the truck nothing', [v.working_je, v.concern, v.count], [null, null, 0]);
}

console.log('\n== ineligible evidence (practice, tests) is never counted ==');
{
  const practice = [1.2, 1.2, 1.2].map((f) => ({ ...miss(f), eligible: 0 }));
  eq('three rehearsals are not three Saturdays', learnFromEvidence({ base: 2.0, observations: practice }).working_je, null);
}

console.log('\n== it learns UPWARD too ==');
{
  const v2 = learnFromEvidence({ base: 1.5, observations: [fit(1.8), fit(1.85)] });
  eq('two loads bigger than planned raise a concern', v2.concern, 'TRUCK_CAPACITY_MAY_BE_OFF');
  eq('  pointing up', v2.direction, 'UP');
  const v3 = learnFromEvidence({ base: 1.5, observations: [fit(1.8), fit(1.85), fit(1.9)] });
  eq('three raise the working estimate', v3.working_je, 1.8);
  eq('  a fit BELOW the plan teaches nothing about more room',
     learnFromEvidence({ base: 1.5, observations: [fit(1.0), fit(1.1), fit(1.2)] }).working_je, null);
}

console.log('\n== the planner obeys it ==');
{
  const truck = { id: 't', capacity_evidence: 'ESTIMATED', capacity_juniors: 2.0, planning_quantum_je: 0.05 };
  eq('no evidence: the owner’s number', capacityOf(truck), 2);
  /* THE OLD BEHAVIOUR, pinned: one strong upper bound used to plan at 1.95 for ever. */
  eq('one strong "did not fit" at 2.0 does NOT lower tomorrow',
     capacityOf({ ...truck, observed_upper_je: 2.1 }), 2);
  eq('a promoted working estimate is what gets planned',
     capacityOf({ ...truck, working_capacity_je: 1.5 }), 1.5);
  eq('  and it says what it is', capacityDetail({ ...truck, working_capacity_je: 1.5 }).basis, 'WORKING_ESTIMATE');
  eq('today’s truth lowers today only',
     capacityOf({ ...truck, day_capacity_je: 1.052381 }), 1.052381);
  eq('  and it is never floored below what the truck just carried',
     capacityDetail({ ...truck, day_capacity_je: 1.052381 }).basis, 'TODAY_OBSERVED');
  eq('today’s truth never RAISES today', capacityOf({ ...truck, day_capacity_je: 3.0 }), 2);
  eq('a contradiction still fails closed',
     capacityDetail({ ...truck, observed_lower_je: 2.2, observed_upper_je: 2.1 }).basis, 'EVIDENCE_CONFLICT');
}

console.log('\n== recorded end to end, against the real schema ==');
{
  const { raw, db } = freshDb();
  ins(raw, 'drivers', { id: 'drv_p', display_name: 'Bowman Jolliffe', active: 1, training_status: 'READY',
    driver_tier: 1, role: 'DRIVER', created_at: at(), updated_at: at() });
  ins(raw, 'trucks', { id: 'trk_p', driver_id: 'drv_p', capacity_evidence: 'ESTIMATED', capacity_juniors: 2.0,
    evidence_note: 'Test fixture: two Juniors stated. Not a real measurement.',
    active: 1, created_at: at(), updated_at: at() });
  const rec = (fitJe, cause = 'SPACE_LIMITED') => recordObservation(db, { truckId: 'trk_p', driverId: 'drv_p',
    kind: 'LOAD_DID_NOT_FIT', je: 2.0, fitJe, cause, observedAt: at() });
  const row = () => raw.prepare('SELECT * FROM trucks WHERE id = ?').get('trk_p');

  const r1 = await rec(1.5);
  eq('one: recorded as strong', r1.quality, 'HIGH');
  eq('  the owner’s number is untouched', row().capacity_juniors, 2);
  eq('  nothing promoted', row().working_capacity_je, null);
  eq('  still planned at 2', capacityOf(row()), 2);

  await rec(1.52);
  eq('two: a concern for Bray', row().capacity_concern, 'TRUCK_CAPACITY_MAY_BE_OFF');
  eq('  still planned at 2', capacityOf(row()), 2);
  /* The flag has to reach a screen. Its query once named a column trucks does
     not have, failed quietly, and no card was ever raised anywhere. */
  await deriveObligations(db).catch((e) => console.log('derive threw', e && e.message));
  const flag = raw.prepare(`SELECT * FROM operator_obligations WHERE type = 'TRUCK_CAPACITY_CONCERN'
    AND entity_id = 'trk_p' AND completed_at IS NULL`).get();
  ok('  and it is a card on TODAY', !!flag);
  ok('  naming the driver whose truck it is', flag && /Bowman Jolliffe/.test(flag.summary), flag && flag.summary);

  await rec(1.55);
  eq('three: a working estimate', row().working_capacity_je, 1.5);
  await deriveObligations(db).catch(() => null);
  ok('  and the question is closed, because the evidence answered it', !raw.prepare(`SELECT 1 FROM operator_obligations
    WHERE type = 'TRUCK_CAPACITY_CONCERN' AND entity_id = 'trk_p' AND completed_at IS NULL`).get());
  eq('  now planned at it', capacityOf(row()), 1.5);
  eq('  the owner’s stated number is STILL untouched', row().capacity_juniors, 2);
  ok('  the basis says it was learned, not measured', /LEARNED_3_CONSISTENT_DOWN/.test(row().working_capacity_basis || ''),
     row().working_capacity_basis);
  const weak = await rec(0.5, 'DRIVER_CHOICE');
  eq('a weak report afterwards is stored as weak', weak.quality, 'WEAK');
  eq('  and moves nothing', capacityOf(row()), 1.5);
  eq('every observation is kept', raw.prepare('SELECT COUNT(*) n FROM capacity_observations').get().n, 4);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
