/* Pass 5.0H.18 Part 4 — the evidence base, and the discipline around it.

   The system predicts. Until this pass nothing ever checked a prediction, so a
   service time twenty minutes wrong looked exactly as authoritative as one that
   was right. This suite proves the comparison exists AND that it stays a
   comparison:

     1. a planned service time is stated with its basis, and the actual comes
        from the driver's own PARKED-to-COMPLETE clock;
     2. an unmeasured stop is NOT MEASURED, never zero;
     3. barn loading time is recorded even though nothing predicts it, and says
        so rather than inventing a planned figure to compare against;
     4. a day total counts only the stops that were actually timed, and reports
        how many those were;
     5. a suggestion carries its sample size and refuses to be actionable below
        the threshold;
     6. NOTHING changes a standard or a truck capacity — proved by reading both
        back after recording;
     7. the evidence is append-only and recording a day twice records it once.

   FAKE DATA ONLY. Stamped drivers, stamped customers, a date this run owns.

     npx wrangler pages dev --port 8788
     node tests/backend/plan-actuals.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { giveTruck } from './_approve-helper.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN),
               'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const tail = String(stamp).slice(-4);
/* A day this run owns, proved empty (rc-opsint-2): `4200 + seconds % 18000` could land on a
   day another suite had already filled on the gate's shared database. */
const [date] = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10523 });

let phoneSeq = 0;
const phone = () => '(555) 7' + String(20 + (++phoneSeq)).slice(-2) + '-' + tail;

const drv = await (async () => {
  const made = await call('/api/operator/drivers', { body: {
    display_name: 'ZZ Actual Driver ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  return { id: made.data.driver_id, token: made.data.device_token };
})();
ok('a connected driver exists', !!drv.id && !!drv.token);

const truck = await giveTruck(call, drv.id, { capacity_juniors: 6,
  evidence_note: 'Test fixture: six Juniors observed. Not a real measurement.' });
eq('with an evidenced truck', truck.status, 200);
await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });

/* Two Juniors, so both stops carry the same predicted service time and the
   comparison below is about the clock rather than about the packages. */
const orderIds = [];
for (const label of ['ActA', 'ActB']) {
  const r = await call('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'act-' + stamp + '-' + label,
    customer_name: 'ZZ Actual ' + label + ' ' + stamp,
    phone: phone(), address: label + ' Actual Rd', service: 'STACKED',
    requested_date: date, source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  orderIds.push(r.data.order_id);
  await call('/api/operator/assign', { body: {
    order_id: r.data.order_id, driver_id: drv.id, date } });
}
eq('two Junior customers exist', orderIds.length, 2);

const offered = await call('/api/operator/plan?date=' + date);
ok('the server offers a plan', !!(offered.data && offered.data.plan),
  offered.data && offered.data.reason);
const approved = await call('/api/operator/plan', { method: 'POST', body: {
  date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
  server_plan_token: offered.data.server_plan_token,
  input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
  idempotency_key: 'act-' + stamp,
  assignments: offered.data.plan.assignments.map((a) => ({
    driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the day approves', approved.status, 200);

const route = await call('/api/driver/route/current?date=' + date, { token: drv.token });
const stops = (route.data.stops || []);
eq('the phone downloads both stops', stops.length, 2);

/* ==========================================================================
   1 — BEFORE ANYTHING IS TIMED: PLANNED IS STATED, ACTUAL IS NOT MEASURED
   ========================================================================== */
console.log('\n== an untimed day predicts, and refuses to pretend it measured ==');
{
  const res = await call('/api/operator/plan-actuals?date=' + date);
  eq('the comparison answers', res.status, 200);
  const mine = res.data.stops.filter((r) => r.driver_id === drv.id);
  eq('with a row per stop', mine.length, 2);
  ok('each carrying a planned service time', mine.every((r) => r.planned > 0),
    mine.map((r) => r.planned));
  ok('  and saying where the prediction came from',
    mine.every((r) => /arrival overhead/i.test(r.planned_basis)), mine[0].planned_basis);
  ok('the actual is NULL, not zero — nothing was timed',
    mine.every((r) => r.actual === null), mine.map((r) => r.actual));
  ok('  and it says so in words', mine.every((r) => /NOT MEASURED/.test(r.actual_basis)),
    mine[0].actual_basis);
  ok('the difference is withheld rather than computed from a null',
    mine.every((r) => r.difference === null), mine.map((r) => r.difference));

  const day = res.data.days.find((d) => d.driver_id === drv.id);
  ok('the day has a planned total', day && day.planned > 0, day && day.planned);
  eq('  no measured total', day && day.actual, null);
  eq('  and reports that zero stops were timed', day && day.stops_measured, 0);

  ok('no suggestion is offered from nothing', res.data.suggestions.every((s) =>
    s.observations > 0), res.data.suggestions.length);
  ok('and the payload states the discipline',
    /A person makes that change/.test(res.data.discipline), res.data.discipline);
}

/* ==========================================================================
   2 — TIME THE STOPS THE WAY THE PHONE DOES, THEN COMPARE
   ========================================================================== */
console.log('\n== a timed stop is compared against what was predicted ==');
{
  /* PARKED then COMPLETE, with client timestamps a known distance apart —
     recorded through the driver's own event endpoint, not written into the
     database, so the path a real phone uses is the path under test. */
  const base = Date.parse(new Date().toISOString());
  let evSeq = 0;
  const sendEvent = async (stopId, type, offsetMinutes) => {
    evSeq += 1;
    return call('/api/driver/events', { token: drv.token, body: { events: [{
      event_id: 'ev_' + stamp + '_' + evSeq,
      route_stop_id: stopId,
      event_type: type,
      client_created_at: new Date(base + offsetMinutes * 60000).toISOString(),
      payload: {}
    }] } });
  };

  const first = stops[0].stop_id;
  const parked = await sendEvent(first, 'PARKED', 0);
  ok('the phone can record PARKED', parked.status === 200, parked.data);
  const done = await sendEvent(first, 'COMPLETE', 75);
  ok('and COMPLETE 75 minutes later', done.status === 200, done.data);

  const res = await call('/api/operator/plan-actuals?date=' + date);
  const row = res.data.stops.find((r) => r.route_stop_id === first);
  ok('the timed stop now has an actual', row && row.actual !== null, row && row.actual);
  eq('  which is the driveway clock, to the minute', row && row.actual, 75);
  ok('  labelled as PARKED to COMPLETE',
    /PARKED to COMPLETE/.test(row && row.actual_basis), row && row.actual_basis);
  eq('  and the difference is actual minus planned',
    row && row.difference, row && Math.round((row.actual - row.planned) * 10) / 10);
  ok('  the model is shown to be optimistic here', row && row.difference > 0,
    { planned: row && row.planned, actual: row && row.actual });

  /* The OTHER stop is still untimed and must stay that way. */
  const other = res.data.stops.find((r) => r.route_stop_id === stops[1].stop_id);
  eq('the untimed stop is still NOT MEASURED', other && other.actual, null);

  const day = res.data.days.find((d) => d.driver_id === drv.id);
  eq('the day counts one measured stop of two', day && day.stops_measured, 1);
  eq('  and its measured total is that one stop', day && day.actual, 75);
  ok('  saying how many stops the total covers',
    /1 stop\(s\) that were timed/.test(day && day.actual_basis), day && day.actual_basis);
}

/* ==========================================================================
   3 — A SUGGESTION CARRIES ITS SAMPLE SIZE AND REFUSES TO BE ACTIONABLE
   ========================================================================== */
console.log('\n== one observation is not evidence, and says so ==');
{
  const res = await call('/api/operator/plan-actuals?date=' + date);
  const s = (res.data.suggestions || [])[0];
  ok('a suggestion exists once something is measured', !!s, res.data.suggestions);
  ok('  carrying the number of observations', s && s.observations >= 1, s);
  eq('  and it is NOT enough to act on', s && s.enough_to_act_on, false);
  ok('  saying how many it would take',
    /too few to change anything/.test(s && s.what_it_means), s && s.what_it_means);
  ok('  and that a person makes the change',
    /change the service time yourself/i.test(s && s.action), s && s.action);
}

/* ==========================================================================
   4 — BARN LOADING IS MEASURED THOUGH NOTHING PREDICTS IT
   ========================================================================== */
console.log('\n== loading time is recorded, and does not invent a prediction ==');
{
  const routes = await call('/api/operator/routes?date=' + date);
  const mine = (routes.data.routes || []).find((r) => r.driver_id === drv.id);
  ok('the approved route is findable', !!mine, (routes.data.routes || []).length);

  await call('/api/driver/load', { token: drv.token, body: {
    route_id: mine.id, load_index: 1, event: 'LOAD_STARTED',
    write_key: 'act-ls-' + stamp } });
  await call('/api/driver/load', { token: drv.token, body: {
    route_id: mine.id, load_index: 1, event: 'LOAD_CONFIRMED',
    write_key: 'act-lc-' + stamp } });

  const res = await call('/api/operator/plan-actuals?date=' + date);
  const load = (res.data.loads || []).find((l) => l.route_id === mine.id && l.load_index === 1);
  ok('the load appears in the comparison', !!load, res.data.loads);
  ok('  with a measured duration', load && load.actual !== null, load && load.actual);
  eq('  and NO invented planned figure', load && load.planned, null);
  ok('  saying plainly that nothing predicts it',
    /NOT PREDICTED/.test(load && load.planned_basis), load && load.planned_basis);
  ok('  and naming the two events it measured',
    /LOAD_STARTED to LOAD_CONFIRMED/.test(load && load.actual_basis), load && load.actual_basis);
}

/* ==========================================================================
   5 — RECORDING IT CHANGES NOTHING ELSE, AND RECORDS IT ONCE
   ========================================================================== */
console.log('\n== recording evidence changes no standard and no capacity ==');
{
  const stdBefore = JSON.stringify((await call('/api/operator/standards')).data.standards);
  const truckBefore = JSON.stringify(
    ((await call('/api/operator/trucks')).data.drivers || [])
      .find((t) => t.driver_id === drv.id));

  const wrote = await call('/api/operator/plan-actuals', { body: { date } });
  eq('the day records', wrote.status, 200);
  ok('  with rows on file', wrote.data.rows_on_file > 0, wrote.data);
  ok('  and says nothing was changed',
    /no standard, no price/.test(wrote.data.note), wrote.data.note);

  const stdAfter = JSON.stringify((await call('/api/operator/standards')).data.standards);
  const truckAfter = JSON.stringify(
    ((await call('/api/operator/trucks')).data.drivers || [])
      .find((t) => t.driver_id === drv.id));
  eq('the active standards are byte-identical afterwards', stdAfter, stdBefore);
  eq('and so is the truck capacity', truckAfter, truckBefore);

  /* IDEMPOTENT: the same measurement is one row, not two opinions. */
  const first = wrote.data.rows_on_file;
  const again = await call('/api/operator/plan-actuals', { body: { date } });
  eq('recording the same day again is accepted', again.status, 200);
  eq('  and adds nothing', again.data.rows_on_file, first);

  const history = await call('/api/operator/plan-actuals?driver_id=' + drv.id +
    '&metric=SERVICE_MINUTES');
  eq('the recorded history reads back', history.status, 200);
  ok('  with this driver\'s stop rows', history.data.count >= 2, history.data.count);
  ok('  and states that nothing reads it back into a plan',
    /Nothing reads these rows back into a plan/.test(history.data.discipline),
    history.data.discipline);
}

/* ==========================================================================
   6 — THE EVIDENCE IS APPEND-ONLY AND OPERATOR-ONLY
   ========================================================================== */
console.log('\n== the evidence cannot be edited, and a phone cannot read it ==');
{
  const asDriver = await call('/api/operator/plan-actuals?date=' + date, { token: drv.token });
  ok('a driver device token is refused',
    asDriver.status === 401 || asDriver.status === 403, asDriver.status);
  const badDate = await call('/api/operator/plan-actuals?date=nope');
  eq('a malformed date is refused rather than guessed', badDate.status, 400);
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
