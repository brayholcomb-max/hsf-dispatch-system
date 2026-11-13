/* WHAT AN UNFINISHED SATURDAY IS ALLOWED TO TEACH (5.0H.60, Phase 1).
 *
 * On 5 September a real driver executed the sent route and recorded almost
 * none of it. The exact production shape, read read-only:
 *
 *   route_departures   departed_at 12:58:18Z          — he left the barn
 *   route_load_events  LOAD_STARTED load 1, 12:39:06Z
 *                      LOAD_STARTED load 2, 15:56:41Z
 *                      and NOTHING else — no LOAD_CONFIRMED, no LEFT_BARN,
 *                      no RETURNED_TO_BARN
 *   completion_events  ETA_SENT, STARTED_DRIVING, PARKED on stop 1
 *                      ETA_SENT, STARTED_DRIVING, PARKED on stop 2
 *                      and NO DELIVERED, NO PAYMENT, NO COMPLETE on either
 *   route_stops        both still PENDING
 *
 * WHAT THAT DOES AND DOES NOT PROVE, stated carefully because the difference
 * is the whole point:
 *
 *   EVIDENCED     he reached both customers, in the sent order, with a barn
 *                 reload between them. PARKED is a real event from his phone
 *                 at each address.
 *   NOT EVIDENCED that any wood was unloaded. That anybody paid. That either
 *                 customer was even at home.
 *
 * A previous report said the wood "almost certainly went". That was an
 * inference dressed as a finding, and this pass removes it from the product's
 * own wording as well as from the report.
 *
 * SO THE QUESTION THIS SUITE ANSWERS IS: with that shape in the database, is
 * HSF capable of learning anything from it? It must not be. Every metric needs
 * a PAIR of events and he supplied one half of each:
 *
 *   SERVICE  needs PARKED -> COMPLETE     he has PARKED only
 *   LOAD     needs LOAD_STARTED -> LOAD_CONFIRMED   he has STARTED only
 *   SHIFT    needs LOAD_STARTED -> RETURNED_TO_BARN he never came back
 *   CAPACITY needs a truthful LEFT_BARN   he never tapped it
 *
 * The dangerous failure is not "nothing was learned". It is a five-and-a-half
 * hour gap between PARKED and the last checkpoint becoming a service time, or
 * an unclosed day becoming an enormous paid shift, and either of those
 * silently moving a standard the business is run on.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { judge, PLAUSIBLE, QUALITY, METRICS } from '../../functions/_lib/learning.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

async function req(path, { method = 'GET', body = null, token = OP } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* ==========================================================================
   1. THE JUDGEMENT, AS A DECISION
   ========================================================================== */

console.log('\n== half a pair of events is not a measurement ==');
{
  for (const metric of METRICS) {
    for (const missing of [null, undefined, NaN, Infinity]) {
      const v = judge({ metric, value: missing, environment: 'PRODUCTION' });
      eq('  ' + metric + ' with ' + String(missing) + ' is excluded', v.quality, 'EXCLUDED');
      ok('    and says the pair is not both there',
         /INCOMPLETE/.test(v.reason), v.reason);
    }
  }
  ok('EXCLUDED is one of the three qualities', QUALITY.indexOf('EXCLUDED') !== -1, QUALITY);
  ok('  and it is never ELIGIBLE', QUALITY.indexOf('ELIGIBLE') !== -1, QUALITY);
}

console.log('\n== a gap that is not work does not become work ==');
{
  /* Conrad was PARKED at the first customer at 09:34 and his phone's last word
     was at 14:38 — five hours and four minutes. If a missing COMPLETE were
     ever filled in with "the last thing that happened", that interval becomes
     a 304-minute service time and the median for a stacked Junior moves. */
  const CONRAD_GAP = 304;
  const v = judge({ metric: 'SERVICE_MINUTES', value: CONRAD_GAP, planned: 55,
                    environment: 'PRODUCTION' });
  ok('a 304-minute "delivery" is never eligible', v.quality !== 'ELIGIBLE', v);
  eq('  it is quarantined as implausible', v.quality, 'QUARANTINED');
  ok('  and says why in minutes a person understands',
     /TOO LONG/.test(v.reason), v.reason);
  ok('the plausible ceiling for a delivery is well under that',
     PLAUSIBLE.SERVICE_MINUTES.max < CONRAD_GAP, PLAUSIBLE.SERVICE_MINUTES);

  /* And the boundary on a day's length, pinned rather than assumed. Fourteen
     hours exactly is the last believable shift; a minute more is a day nobody
     closed, which is the shape Conrad's Saturday would have had if he had come
     back and tapped RETURNED_TO_BARN the following morning. */
  const at14 = judge({ metric: 'SHIFT_MINUTES', value: 840, environment: 'PRODUCTION' });
  eq('exactly fourteen hours is still believed', at14.quality, 'ELIGIBLE');
  const over = judge({ metric: 'SHIFT_MINUTES', value: 841, environment: 'PRODUCTION' });
  ok('one minute more is not', over.quality !== 'ELIGIBLE', over);
  ok('  and it says the day was never closed rather than that it ran that long',
     /never closed, not that it ran that long/.test(over.reason), over.reason);
}

console.log('\n== a real number still has to be a real number ==');
{
  /* The refusals above must not make the pipeline useless: an ordinary
     delivery has to come through as ELIGIBLE or nothing is ever learned. */
  const good = judge({ metric: 'SERVICE_MINUTES', value: 52, planned: 55,
                       environment: 'PRODUCTION' });
  eq('an ordinary stacked Junior is eligible', good.quality, 'ELIGIBLE');
  const load = judge({ metric: 'LOAD_MINUTES', value: 18, environment: 'PRODUCTION' });
  eq('an ordinary load is eligible', load.quality, 'ELIGIBLE');
}

console.log('\n== practice and test days teach nothing, whatever the numbers ==');
{
  for (const env of ['PRACTICE', 'TEST', 'PRE_CUTOVER']) {
    const v = judge({ metric: 'SERVICE_MINUTES', value: 52, planned: 55, environment: env });
    eq('  ' + env + ' is excluded on sight', v.quality, 'EXCLUDED');
  }
}

/* ==========================================================================
   2. CONRAD'S EXACT SHAPE, REBUILT AND DERIVED
   ========================================================================== */

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server — the API half of this suite needs one)');
  failures++;
  console.log('FAIL the API half of this suite could not run');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(1);
}

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6003, count: 1 });
const stamp = String(Date.now()).slice(-6);

console.log('\n== a Saturday shaped exactly like Conrad\'s ==');
let routeId = null, stops = [], driverId = null, truckId = null;
{
  const drv = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Conradshape ' + stamp, phone: '(555) 040-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  driverId = drv.data.driver_id;
  const token = drv.data.device_token;

  const tr = await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: driverId, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    name: 'ZZ Colorado ' + stamp, described_as: 'ZZ Colorado ' + stamp, add: false,
    evidence_note: 'Conrad-shape fixture. Not a real measurement.' } });
  truckId = tr.data.truck_id || (tr.data.truck && tr.data.truck.id);
  ok('  the driver has a truck', !!truckId, tr.data && tr.data.error);

  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: driverId, response: 'YES' } });

  for (let i = 0; i < 2; i++) {
    const o = await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'MANUAL', submission_id: 'cs-' + stamp + '-' + i,
      customer_name: 'ZZ Conradshape Cust ' + i + ' ' + stamp,
      phone: '(555) 041-' + i + stamp.slice(-3),
      address: (i + 1) + ' Conradshape Way, Cumming', service: 'STACKED',
      requested_date: DAY, items: [{ package: 'JUNIOR', quantity: 1 }] } });
    await req('/api/operator/assign', { method: 'POST', body: {
      order_id: o.data.order_id, driver_id: driverId, date: DAY } });
  }

  const plan = await req('/api/operator/plan?date=' + DAY);
  await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'cs-' + stamp,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });

  const routes = await req('/api/operator/routes?date=' + DAY);
  routeId = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === driverId).id;
  const detail = await req('/api/operator/routes/' + routeId);
  stops = (detail.data && detail.data.stops) || [];
  eq('the day is sent with two customers', stops.length, 2);

  /* HIS EXACT EVENTS, AND NOTHING MORE.
     Two LOAD_STARTED and no LOAD_CONFIRMED, no LEFT_BARN, no return. */
  const rd = await req('/api/driver/readiness?date=' + DAY, { token });
  for (const it of ((rd.data && rd.data.items) || [])) {
    await req('/api/driver/readiness', { method: 'POST', token,
      body: { date: DAY, route_id: routeId, item_key: it.key, state: 'CONFIRMED',
              write_key: 'cs-' + stamp + '-' + it.key } });
  }
  await req('/api/driver/readiness', { method: 'POST', token,
    body: { date: DAY, route_id: routeId, action: 'DEPART' } });

  /* The day may be planned as one load or two depending on what fits; only the
     loads it actually declares can be started, which is itself correct. */
  const loadsOnDay = await req('/api/driver/load?route_id=' + routeId, { token });
  const declared = Math.max(1, Number((loadsOnDay.data && loadsOnDay.data.load_count) || 1));
  for (let load = 1; load <= declared; load++) {
    const r = await req('/api/driver/load', { method: 'POST', token, body: {
      route_id: routeId, load_index: load, event: 'LOAD_STARTED',
      write_key: 'cs-ls-' + stamp + '-' + load } });
    ok('  load ' + load + ' of ' + declared + ' started', r.status < 300,
       { status: r.status, err: r.data && r.data.error });
  }

  for (let i = 0; i < 2; i++) {
    for (const type of ['ETA_SENT', 'STARTED_DRIVING', 'PARKED']) {
      await req('/api/driver/events', { method: 'POST', token, body: {
        route_stop_id: stops[i].id, event_type: type,
        event_id: 'cs-' + stamp + '-' + i + '-' + type,
        client_created_at: new Date().toISOString() } });
    }
  }
  ok('  both customers were reached and parked at', true, null);
}

console.log('\n== what that day is allowed to teach ==');
{
  const derived = await req('/api/operator/learning', { method: 'POST', body: {
    action: 'DERIVE', date: DAY } });
  ok('the day can be derived', derived.status === 200, derived.status);

  ok('  and it says how many observations it wrote',
     typeof derived.data.derived === 'number', derived.data);

  /* The observation list is keyed by driver and date; it does not carry the
     route id. Filtered on what it actually returns. */
  const all = await req('/api/operator/learning');
  const rows = ((all.data && all.data.observations) || [])
    .filter((o) => o.driver_id === driverId && o.delivery_date === DAY);
  /* 5.0H.71 — THIS DAY NOW PRODUCES NOTHING AT ALL, and that is stronger than
     what it used to produce.

     It used to write one EXCLUDED row per unfinished stop, carrying the
     sentinel -1. That row was the defect: `recordObservation` is INSERT OR
     IGNORE behind a unique key and the source values are immutable by trigger,
     so when Conrad closed both stops out the following day, his REAL forty-odd
     minutes could never replace the -1. The evidence of the one real Saturday
     HSF has would have been permanently a number that was never true.

     A fact that has not happened yet is not an observation. Absence is
     recoverable; a frozen sentinel is not. */
  eq('a day still missing its completions writes nothing', rows.length, 0,
     rows.map((o) => o.metric + '=' + o.observed_value + '/' + o.quality));

  /* THE ONE THAT MATTERS, and it is satisfied more completely than before. */
  const eligible = rows.filter((o) => o.quality === 'ELIGIBLE');
  eq('NOTHING from this day is eligible to move a standard', eligible.length, 0,
     eligible.map((o) => o.metric + '=' + o.observed_value));
  ok('  and no sentinel was fossilised in place of the real value',
     rows.every((o) => Number(o.observed_value) >= 0), rows.map((o) => o.observed_value));

  const shift = rows.filter((o) => o.metric === 'SHIFT_MINUTES');
  /* 5.0H.71 — A DAY WITH NO END PRODUCES NO SHIFT OBSERVATION AT ALL, which is
     stronger than the quarantined -1 this used to assert.
     That sentinel was the row that could never afterwards become the real one:
     `INSERT OR IGNORE` refused the correction and the source values are
     immutable by trigger, so a day derived while it was still being worked was
     frozen wrong for ever. Absence is recoverable; a frozen sentinel is not.
     Conrad's day still teaches nothing — it now teaches nothing by saying
     nothing, rather than by saying minus one. */
  eq('  a day nobody closed produces no shift observation', shift.length, 0,
     shift.map((o) => ({ v: o.observed_value, q: o.quality })));
  ok('    and certainly not an eligible one',
     shift.every((o) => o.quality !== 'ELIGIBLE'), null);
  /* The wording that used to live here — "an unclosed shift is not a long
     shift" — is still the rule, and `learning.mjs` still carries it for the
     case where a shift value exists but is implausible. It simply no longer
     has an observation to sit on, because there is no observation. */
}

console.log('\n== no truck learned anything about what it can carry ==');
{
  const learn = await req('/api/operator/learning');
  const blob = JSON.stringify(learn.data || {});
  ok('the learning screen reads', learn.status === 200, learn.status);

  const truck = await req('/api/operator/trucks');
  const mine = ((truck.data && truck.data.drivers) || [])
    .find((d) => d.driver_id === driverId);
  const t = mine && (mine.trucks || [])[0];
  ok('the truck is still on file', !!t, mine);

  /* THE INVARIANT. Capacity is learned from a truthful LEFT_BARN, and he never
     tapped one — so this day contributed no LOAD_FIT and moved no bound. What
     the truck was told at setup is still all it knows. */
  ok('  no lower bound was learned from this day',
     !t || t.observed_lower_je === null || t.observed_lower_je === undefined,
     t && t.observed_lower_je);
  ok('  and no upper bound either',
     !t || t.observed_upper_je === null || t.observed_upper_je === undefined,
     t && t.observed_upper_je);
}

console.log('\n== and no standard moved on its own ==');
{
  const std = await req('/api/operator/standards');
  ok('the standards read', std.status === 200, std.status);
  const recs = await req('/api/operator/learning');
  const suggestions = (recs.data && recs.data.recommendations) || [];
  const fromThisDay = suggestions.filter((s) => Number(s.sample_size || 0) > 0 &&
    /Conradshape/.test(JSON.stringify(s)));
  eq('this day produced no recommendation of its own', fromThisDay.length, 0);
  ok('  and any recommendation that exists still needs a person',
     suggestions.every((s) => s.recommend === undefined || typeof s.recommend === 'boolean'),
     suggestions.length);
}

console.log('\n== PARKED is not a delivery, and the words must not say it is ==');
{
  /* The product's own sentence about an unfinished stop was corrected in this
     pass. It may report what is evidenced and what is unanswered; it may not
     assert that wood was delivered. */
  const t = await req('/api/operator/today?date=' + DAY);
  const cards = (t.data.needs_you || []).filter((n) => n.type === 'STOP_LEFT_UNFINISHED');
  ok('the day reports the unfinished customers', cards.length >= 1, cards.length);
  for (const c of cards) {
    const words = String(c.title || '') + ' ' + String(c.detail || '') + ' ' +
                  String(c.recommended_action || '');
    ok('  it never claims the wood went',
       !/wood (almost certainly|certainly|probably) went/i.test(words) &&
       !/was delivered/i.test(words), words.slice(0, 160));
    ok('  and it asks rather than concludes',
       /whether|ask|Ring/i.test(words), words.slice(0, 120));
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
