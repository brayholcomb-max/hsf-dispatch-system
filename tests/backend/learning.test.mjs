/* PASS 5.0H.40 — learning from real Saturdays without letting one row move HSF.
 *
 * The whole risk of this pass is a single sentence: a true timestamp can
 * describe a false thing. A driver finishes a Junior in fifty minutes, drives
 * home, remembers at nine o'clock that he never pressed COMPLETE, presses it.
 * Every event is real and the service time is four hours. Averaged in, that one
 * row moves the number the entire business plans its Saturdays on.
 *
 * So these tests are almost entirely about REFUSAL: what must not count, what
 * must not be deleted, what must not change on its own. The parts that do learn
 * are the small remainder.
 *
 * The live half uses a dev server; the arithmetic half needs nothing.
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/learning.test.mjs
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { median, mad, modifiedZ, judge, environmentOf, structurallyExcluded,
         summarise, buildRecommendation, recommendedValue, PLAUSIBLE,
         MODIFIED_Z_THRESHOLD, MIN_SAMPLE } from '../../functions/_lib/learning.mjs';
import { readFileSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const TOKEN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }
function near(label, a, b, tol) { ok(label + '  got=' + a, Math.abs(a - b) <= tol, { expected: b }); }

const api = async (path, opts = {}) => {
  for (let i = 0; i < 6; i++) {
    try {
      const res = await fetch(API + path, {
        method: opts.method || (opts.body ? 'POST' : 'GET'),
        headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
      const text = await res.text();
      try { return { status: res.status, data: JSON.parse(text) }; } catch { /* restarting */ }
    } catch { /* restarting */ }
    await new Promise((r) => setTimeout(r, 1200));
  }
  return { status: 0, data: null };
};

const SEED = 3318;
const stamp = SEED * 100000 + (Date.now() % 100000);

/* ======================================================================
   1-3. WHAT MAY NEVER TRAIN
   ====================================================================== */
console.log('\n== rehearsals, fixtures and old work never train ==');
eq('practice is excluded', judge({ metric: 'SERVICE_MINUTES', value: 55,
   environment: 'PRACTICE' }).quality, 'EXCLUDED');
eq('tests are excluded', judge({ metric: 'SERVICE_MINUTES', value: 55,
   environment: 'TEST' }).quality, 'EXCLUDED');
eq('pre-cutover work is excluded', judge({ metric: 'SERVICE_MINUTES', value: 55,
   environment: 'PRE_CUTOVER' }).quality, 'EXCLUDED');
ok('and each says why in words', ['PRACTICE', 'TEST', 'PRE_CUTOVER']
   .every((e) => /rehearsal|fixture|did not measure/i.test(structurallyExcluded(e))));

eq('a practice route is recognised as practice',
   environmentOf({ dataMode: 'PRACTICE' }), 'PRACTICE');
eq('a cancelled day is not production evidence',
   environmentOf({ dataMode: 'PRODUCTION', routeStatus: 'CANCELED' }), 'PRE_CUTOVER');
eq('work before the cutover is not production evidence',
   environmentOf({ dataMode: 'PRODUCTION', cutoverAt: '2026-08-31T00:00:00Z',
                   observedAt: '2026-08-01T10:00:00Z' }), 'PRE_CUTOVER');
eq('and a real Saturday after it is', environmentOf({ dataMode: 'PRODUCTION',
   cutoverAt: '2026-08-31T00:00:00Z', observedAt: '2026-09-05T10:00:00Z' }), 'PRODUCTION');

/* ======================================================================
   6-8. ORDINARY COUNTS, SUSPICIOUS DOES NOT
   ====================================================================== */
console.log('\n== an ordinary delivery counts ==');
const normal = [52, 55, 58, 54, 60, 56, 53, 57, 59, 55];
eq('a plain 56-minute Junior is eligible',
   judge({ metric: 'SERVICE_MINUTES', value: 56, planned: 55, sample: normal }).quality, 'ELIGIBLE');

console.log('\n== the forgotten COMPLETE does not ==');
const forgotten = judge({ metric: 'SERVICE_MINUTES', value: 222, planned: 55, sample: normal });
eq('a 3h42m stop is quarantined', forgotten.quality, 'QUARANTINED');
ok('and the reason is readable', /unlike the others|much slower/i.test(forgotten.reason), forgotten);
ok('it is NOT excluded — the delivery really happened', forgotten.quality !== 'EXCLUDED');

const overnight = judge({ metric: 'SERVICE_MINUTES', value: 700, planned: 55 });
eq('an overnight stop is quarantined even with no sample to compare', overnight.quality, 'QUARANTINED');
ok('and blames the clock, not the driver', /pressed late/i.test(overnight.reason), overnight);

const tooFast = judge({ metric: 'SERVICE_MINUTES', value: 2, planned: 55 });
eq('a two-minute Junior is quarantined too', tooFast.quality, 'QUARANTINED');

eq('a missing pair of events is excluded, not guessed',
   judge({ metric: 'SERVICE_MINUTES', value: null }).quality, 'EXCLUDED');
eq('and so is a negative duration',
   judge({ metric: 'SERVICE_MINUTES', value: -12 }).quality, 'EXCLUDED');

console.log('\n== the robust screen is robust ==');
eq('the median of a clean sample', median(normal), 55.5);
near('and its spread', mad(normal), 2, 0.01);
ok('one four-hour row barely moves the median',
   Math.abs(median(normal.concat([222])) - median(normal)) < 2,
   { with: median(normal.concat([222])), without: median(normal) });
ok('but it would have moved a mean by twenty minutes',
   (normal.concat([222]).reduce((a, b) => a + b, 0) / 11) - (normal.reduce((a, b) => a + b, 0) / 10) > 14);
ok('the outlier scores past the threshold',
   Math.abs(modifiedZ(222, normal)) > MODIFIED_Z_THRESHOLD, modifiedZ(222, normal));
eq('an identical sample does not flag its own members as outliers',
   modifiedZ(50, [50, 50, 50, 50, 50, 50, 50, 50, 50]), 0);

ok('the screen does not run on a sample too small to mean anything',
   judge({ metric: 'SERVICE_MINUTES', value: 90, planned: 55, sample: [55, 56, 57] }).quality
     === 'ELIGIBLE');

ok('the plausibility bounds document their own reasoning',
   Object.values(PLAUSIBLE).every((b) => b.why_min && b.why_max));

/* ======================================================================
   11-13. AGGREGATION, AND WHAT IT REFUSES TO DO
   ====================================================================== */
console.log('\n== a recommendation shows its working ==');
const obs = normal.map((v, i) => ({
  quality: 'ELIGIBLE', observed_value: v, planned_value: 55,
  delivery_date: '2026-09-0' + ((i % 5) + 1)
})).concat([
  { quality: 'QUARANTINED', observed_value: 222, planned_value: 55, delivery_date: '2026-09-05' },
  { quality: 'EXCLUDED', observed_value: 55, planned_value: 55, delivery_date: '2026-08-01' }
]);
const s = summarise(obs);
eq('only clean observations are counted', s.sample_size, 10);
eq('the quarantined one is counted separately, not silently dropped', s.quarantined_count, 1);
eq('and so is the excluded one', s.excluded_count, 1);
eq('the central figure is the median, not the mean', s.median_actual, 55.5);
ok('the date range is reported', !!s.date_from && !!s.date_to, s);
eq('and the confidence is named', s.confidence, 'LOW');

const rec = buildRecommendation({ metric: 'SERVICE_MINUTES', subject: 'JUNIOR/STACKED',
                                  currentValue: 55, observations: obs });
eq('the recommendation carries its sample size', rec.sample_size, 10);
eq('and rounds to something a person would type', rec.recommended_value, 55);
ok('and the basis names the median and the set-aside count',
   /median/i.test(rec.basis) && /set aside/i.test(rec.basis), rec.basis);
ok('and explains why a median rather than an average', /forgotten/i.test(rec.basis));

const thin = buildRecommendation({ metric: 'SERVICE_MINUTES', subject: 'SENIOR/STACKED',
  currentValue: 120, observations: obs.slice(0, 3) });
eq('too little evidence recommends nothing', thin.recommend, false);
eq('and says so rather than guessing', thin.confidence, 'TOO_FEW');
ok('the minimum sample is a stated number', MIN_SAMPLE >= 8);

eq('a value is rounded to five minutes', recommendedValue(62.4), 60);
eq('no fake precision', recommendedValue(57.6), 60);

/* ======================================================================
   16. AN OPEN SHIFT IS NOT A LONG SHIFT
   ====================================================================== */
console.log('\n== a day nobody closed is not fourteen hours of pay ==');
const openShift = judge({ metric: 'SHIFT_MINUTES', value: 1100 });
eq('an overnight shift is quarantined', openShift.quality, 'QUARANTINED');
ok('and says the day was never closed', /never closed/i.test(openShift.reason), openShift);
eq('an ordinary seven-hour Saturday is fine',
   judge({ metric: 'SHIFT_MINUTES', value: 420 }).quality, 'ELIGIBLE');

const learningSrc = readFileSync(new URL('../../functions/api/operator/learning.js', import.meta.url), 'utf8');
ok('a route with no end produces no shift number at all',
   /TIME NEEDS REVIEW/.test(learningSrc));
ok('and the shift comes from actions drivers already take',
   /LOAD_STARTED/.test(learningSrc) && /RETURNED_TO_BARN/.test(learningSrc));
ok('with the reasoning written down', /without asking a driver for anything new|anything new/i.test(learningSrc));

/* ======================================================================
   13. NOTHING HERE EDITS A STANDARD
   ====================================================================== */
console.log('\n== the system cannot retune itself ==');
ok('the learning endpoint never writes to the standards table',
   !/INSERT INTO standards_revisions|UPDATE standards_revisions/i.test(learningSrc));
ok('and says so in its own response', /automatic_standard_retuning: false/.test(learningSrc));
ok('accepting is an explicit, separate act', /'ACCEPT'/.test(learningSrc));
ok('and declining is recorded rather than being a no-op', /'KEEP'/.test(learningSrc));

/* ======================================================================
   4-5, 17-20. THE LIVE HALF
   ====================================================================== */
const health = await api('/api/health');
if (health.status !== 200) {
  failures++;
  console.log('FAIL the live half of this suite needs a dev server on ' + API);
} else {
  console.log('\n== raw evidence survives everything ==');
  const learn = await api('/api/operator/learning');
  eq('the learning surface answers', learn.status, 200);
  eq('and states plainly that it does not retune anything',
     learn.data.automatic_standard_retuning, false);

  /* An observation may be re-judged; what it was derived from may not move. */
  const exp = await api('/api/operator/export?entity=learning_observations&format=json');
  eq('learning evidence is exportable', exp.status, 200);
  const recExp = await api('/api/operator/export?entity=standards_recommendations&format=json');
  eq('and so are the recommendations', recExp.status, 200);
  const pdExp = await api('/api/operator/export?entity=past_deliveries&format=json');
  eq('and past deliveries', pdExp.status, 200);

  console.log('\n== RECORD PAST DELIVERY tells the truth ==');
  const made = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'pd-' + stamp,
    customer_name: 'ZZ Past Delivery ' + stamp,
    phone: '(555) 331-' + String(stamp).slice(-4),
    address: '9 Past Way, Cumming', service: 'STACKED',
    requested_date: '2026-09-12', source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const orderId = made.data && made.data.order_id;
  ok('an order exists to record against', !!orderId);

  const moneyBefore = ((await api('/api/operator/revenue')).data || {}).totals || {};

  const bad = await api('/api/operator/past-delivery', { body: { order_id: orderId } });
  ok('recording one without a date is refused', bad.status >= 400, bad.status);
  const noReason = await api('/api/operator/past-delivery', {
    body: { order_id: orderId, delivered_on: '2026-09-12' } });
  ok('and without a reason is refused', noReason.status >= 400, noReason.status);

  const done = await api('/api/operator/past-delivery', { body: {
    order_id: orderId, delivered_on: '2026-09-12', payment_state: 'PAID',
    payment_method: 'CASH', reason: 'Customer caught the driver at the barn' } });
  eq('a complete one is recorded', done.status, 200);
  ok('and says no timing was invented', /no service, loading or travel time/i
     .test(String(done.data.timing)), done.data.timing);

  /* THE DOUBLE-COUNT TEST. */
  const twice = await api('/api/operator/past-delivery', { body: {
    order_id: orderId, delivered_on: '2026-09-12', payment_state: 'PAID',
    reason: 'pressed it again' } });
  eq('recording it twice is refused', twice.data && twice.data.already, true);
  eq('and nothing was written the second time', twice.data && twice.data.recorded, false);

  const moneyAfter = ((await api('/api/operator/revenue')).data || {}).totals || {};
  const delta = Number(moneyAfter.received_cents || 0) - Number(moneyBefore.received_cents || 0);
  eq('the money went up exactly once, by the order amount', delta, 29500);

  /* No fake timing reached the learning layer. */
  const after = await api('/api/operator/export?entity=learning_observations&format=json');
  const rows = (after.data && (after.data.rows || after.data.results)) || [];
  const fromPast = rows.filter((r) => r.order_id === orderId);
  eq('a hand-recorded delivery created no timing evidence', fromPast.length, 0);

  console.log('\n== and it is not the other truthful actions ==');
  const pd = readFileSync(new URL('../../functions/api/operator/past-delivery.js', import.meta.url), 'utf8');
  ok('it names what it is not', /ALREADY HANDLED/.test(pd) && /MARK PAID/.test(pd) &&
     /CORRECT BALANCE/.test(pd) && /ADD REVENUE/.test(pd));
  ok('and refuses to be a generic DONE', /generic DONE/i.test(pd));
  ok('it matches existing money rather than adding a second entry',
     /MATCH BEFORE RECORDING/i.test(pd));
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
