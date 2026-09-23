/* LC1 — AN OBSERVATION THAT KEPT BOTH HALVES OF ITSELF (2026-09-23).
 *
 * The learning layer exists to answer one question: is HSF's picture of a Saturday right. That
 * needs two numbers beside each other — what was predicted, and what happened.
 *
 * Production had eight observations from the one real Saturday with checkpoints good enough to
 * derive. Six of them, all SERVICE_MINUTES, carried both. The load and the shift carried only
 * what happened: `planned_value` was hardcoded null at both call sites, so the screen reported a
 * median planned figure of 0 — which does not read as "we did not look", it reads as "we thought
 * it would take no time at all", and it makes the forecast error for two of the three metrics
 * uncomputable.
 *
 * The prediction was never missing. `planned_schedule_json` is frozen onto the route at approval
 * for exactly this purpose — day-commit.mjs says so in as many words, because a plan that could
 * be rewritten afterwards would make every Saturday look like it went to plan. It was simply not
 * being read.
 *
 * NOTHING HERE APPLIES ANYTHING. A standard still only moves when a person accepts a
 * recommendation, and these tests check that too.
 */
import { freshDb, ins } from './_memory-db.mjs';
import { deriveDay } from '../../functions/api/operator/learning.js';
import { MIN_SAMPLE, summarise } from '../../functions/_lib/learning.mjs';
import { getActiveStandards } from '../../functions/_lib/standards.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what + (got === undefined ? '' : '  got=' + JSON.stringify(got))); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), a);

const DAY = '2031-06-14';
const T = (hhmm) => DAY + 'T' + hhmm + ':00.000Z';

/* A Saturday that was approved against a plan, and then actually happened. */
function world({ withPlan = true } = {}) {
  const { raw, db } = freshDb();
  ins(raw, 'drivers', { id: 'drv_1', display_name: 'Bowman Hart', phone: '(555) 010-0001', active: 1,
    role: 'DRIVER', training_status: 'READY', created_at: T('06:00'), updated_at: T('06:00') });
  ins(raw, 'routes', { id: 'rte_1', route_date: DAY, driver_id: 'drv_1', status: 'APPROVED',
    data_mode: 'PRODUCTION', created_at: T('06:00'), updated_at: T('06:00'),
    /* THE PLAN, FROZEN AT APPROVAL, in the planner's own clock words. The times are printed
       ("8:00 AM"), not instants — reading them with Date.parse silently yields null, which is
       how a prediction goes missing without anything failing. */
    planned_schedule_json: withPlan ? JSON.stringify({
      frozen_at: T('06:00'), route_version: 1,
      starts_at_barn: '8:00 AM', finishes: '2:00 PM', paid_minutes: 360,
      load_segments: [{ segment: 1, label: 'First load', is_reload: false,
        loading_starts: '8:00 AM', leaves_barn: '8:30 AM',
        first_arrival: '8:45 AM', last_finish: '1:30 PM' }]
    }) : null });
  /* What actually happened: the load took 45 minutes against a planned 30. */
  ins(raw, 'route_load_events', { id: 'rle_1', route_id: 'rte_1', load_index: 1,
    event: 'LOAD_STARTED', created_at: T('08:00') });
  ins(raw, 'route_load_events', { id: 'rle_2', route_id: 'rte_1', load_index: 1,
    event: 'LOAD_CONFIRMED', created_at: T('08:45') });
  return { raw, db };
}

const observations = (raw, metric) => raw.prepare(
  `SELECT * FROM learning_observations WHERE metric = ? ORDER BY created_at`).all(metric);

console.log('\n== 1-4. a load now carries what HSF thought it would take ==');
{
  const { raw, db } = world();
  await deriveDay(db, DAY);
  const rows = observations(raw, 'LOAD_MINUTES');
  eq('1. the load was observed', rows.length, 1);
  eq('2. and what really happened is unchanged', rows[0].observed_value, 45);
  eq('3. beside what the approved plan predicted', rows[0].planned_value, 30);
  ok('4. so the forecast error is a number rather than a missing one',
    Number.isFinite(rows[0].observed_value - rows[0].planned_value),
    rows[0].observed_value - rows[0].planned_value);
}

console.log('\n== 5-7. the plan’s clock is read with the plan’s own parser ==');
{
  /* THE TRAP THIS PINS. Every other time in this file is an ISO instant; the frozen baseline
     alone is printed clock words. A prediction read with the wrong parser comes back null, which
     looks exactly like "there was no plan" — so the defect would have survived its own fix. */
  const { raw, db } = world();
  await deriveDay(db, DAY);
  const row = observations(raw, 'LOAD_MINUTES')[0];
  ok('5. a planned value of 30 minutes is read, not swallowed', row.planned_value === 30, row.planned_value);
  ok('6. and it is not zero, which would read as "we predicted no time at all"',
    row.planned_value !== 0, row.planned_value);

  const { raw: raw2, db: db2 } = world({ withPlan: false });
  await deriveDay(db2, DAY);
  const none = observations(raw2, 'LOAD_MINUTES')[0];
  eq('7. a day that was never approved carries no prediction, which is the truth', none.planned_value, null);
}

console.log('\n== 8-10. what this deliberately does not do ==');
{
  const { raw, db } = world();
  /* The observation is evidence, not a decision. Nothing about recording a prediction beside it
     may make a standard move on its own.
     Counted around the derivation rather than from zero: the first read of the standards on a
     fresh database writes the baseline revision the business starts from, which is HSF settling
     its own prices and has nothing to do with learning. */
  await getActiveStandards(db);
  const revsBefore = raw.prepare(`SELECT COUNT(*) AS n FROM standards_revisions`).get().n;
  await deriveDay(db, DAY);
  eq('8. deriving evidence writes no standards revision', raw.prepare(
    `SELECT COUNT(*) AS n FROM standards_revisions`).get().n, revsBefore);

  const s = summarise(observations(raw, 'LOAD_MINUTES').map((r) => ({
    observed_value: r.observed_value, planned_value: r.planned_value,
    quality: r.quality, delivery_date: r.delivery_date })));
  ok('9. one Saturday is not enough to recommend anything', !s.enough_to_recommend,
    { sample: s.sample_size, needs: MIN_SAMPLE });
  ok('10. and it says so rather than guessing', s.confidence === 'TOO_FEW', s.confidence);
}

console.log('\n== 11-12. deriving the same day twice ==');
{
  const { raw, db } = world();
  await deriveDay(db, DAY);
  await deriveDay(db, DAY);
  eq('11. a Saturday opened twice is counted once', observations(raw, 'LOAD_MINUTES').length, 1);
  eq('12. with the prediction it was first derived with', observations(raw, 'LOAD_MINUTES')[0].planned_value, 30);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
