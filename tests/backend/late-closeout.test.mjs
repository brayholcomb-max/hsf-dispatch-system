/* THE DRIVER WHO DID THE WORK RECORDS IT, EVEN IF IT IS TUESDAY
   (5.0H.62, Phases 4 and 5).

   Conrad's two 5 September stops have to be closed honestly, and there are two
   tempting wrong ways to do it.

   The first is for Bray or Harlan to ring him, write down what he says and type
   it in. That makes the owner do a driver's job, and it turns a first-hand
   account into a second-hand one.

   The second is to let him walk the ordinary wizard three days later. That
   wizard stamps a completion time of NOW: a Saturday delivery becomes a Tuesday
   one, the service duration is measured in days, and both are handed to the
   learning layer as though somebody had measured how long stacking a Junior
   takes. THAT is the failure this suite spends most of its assertions on,
   because it is the one that would quietly corrupt the standards the business
   is planned from.

   UNKNOWN IS A FIRST-CLASS ANSWER. A driver forced to pick something to clear a
   card off his screen will pick something. Every case below that ends in "not
   sure" must leave the obligation with a person.

   Synthetic data only. No real customer, address, phone or payment.
*/

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { driverReminder, reminderFor } from '../../functions/_lib/driver-reminder.mjs';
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
   1. THE REMINDER, WITHOUT A DATABASE
   ========================================================================== */

console.log('\n== the message is generated from evidence, not written about anybody ==');
{
  /* Conrad's exact shape: one stop whose phone reached the customer card and
     stopped, one with arrival events and no post-arrival checkpoint at all. */
  const text = driverReminder({ driverName: 'ZZ Testdriver Halvard', stops: [
    { route_date: '2026-09-05', arrived: true,
      /* His real shape: five hours of checkpoints, all on the same step. The
         time that matters is when he FIRST reached it. */
      checkpoints: [
        { step: 'navigate', client_updated_at: '2026-09-05T10:50:59Z' },
        { step: 'parked',   client_updated_at: '2026-09-05T13:04:50Z' },
        { step: 'card',     client_updated_at: '2026-09-05T13:34:09Z' },
        { step: 'card',     client_updated_at: '2026-09-05T18:38:11Z' }
      ] },
    { route_date: '2026-09-05', arrived: true, checkpoints: [] }
  ]});

  ok('it uses his first name', /^Hey ZZ,/.test(text), text.slice(0, 30));
  ok('  says both deliveries are open', /both of your Saturday deliveries are still open/.test(text), text);
  ok('  names where the first one stopped', /reached the customer card at 9:34\s?AM/.test(text), text);
  /* THE TIME IS WHEN HE GOT THERE, NOT WHEN THE PHONE LAST SPOKE. The first
     version used the last checkpoint and produced "reached the customer card at
     2:38 PM" on this exact data — which reads as though he arrived in the
     afternoon, and would send him looking for a morning delivery. */
  ok('  and it is the time he ARRIVED at that screen', !/2:38\s?PM/.test(text), text);
  ok('  and that the second recorded nothing', /no app progress at all for the second stop/.test(text), text);
  ok('  tells him exactly what to tap', /Finish unresolved stops/.test(text), text);
  ok('  and that unknown beats guessing', /mark it unknown instead of guessing/.test(text), text);

  /* THE TONE IS THE DESIGN. Nobody knows whether he delivered — that is why
     the message is being sent — so it must not say he did not. */
  ok('it never accuses him of failing to deliver',
     !/did not deliver|failed to|you never delivered|missed/i.test(text), text);
  ok('it says the APP record is incomplete, not that he is',
     /the app (reached|recorded|never)/.test(text), text);
  ok('  and it is short enough to send as a text', text.length < 600, text.length);
}

console.log('\n== the wording follows the evidence, and changes when it changes ==');
{
  const oneStop = driverReminder({ driverName: 'ZZ Solo', stops: [
    { route_date: '2026-09-12', arrived: true,
      checkpoints: [{ step: 'card', client_updated_at: '2026-09-12T14:05:00Z' }] }
  ]});
  ok('one stop is described as one', /one of your Saturday deliveries is still open/.test(oneStop), oneStop);

  const never = driverReminder({ driverName: 'ZZ Neverwent', stops: [
    { route_date: '2026-09-05', arrived: false, checkpoints: [] }
  ]});
  ok('a stop he never reached says so',
     /no record of you reaching the first stop/.test(never), never);

  const three = driverReminder({ driverName: 'ZZ Three', stops: [
    { route_date: '2026-09-05', arrived: true, checkpoints: [] },
    { route_date: '2026-09-05', arrived: true, checkpoints: [] },
    { route_date: '2026-09-05', arrived: true, checkpoints: [] }
  ]});
  ok('three stops are counted', /all 3 of your Saturday deliveries/.test(three), three);

  eq('and no stops produces no message', driverReminder({ driverName: 'X', stops: [] }), null);
}

/* ==========================================================================
   2. AGAINST A REAL SERVER
   ========================================================================== */

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* A Saturday that happened, was never recorded, and is now in the past. The
   fixture day generator hands out FUTURE days, so the route date is written
   back to a past day directly — the same shape Conrad's is in. */
const [FUTURE] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6201, count: 1 });
const stamp = String(Date.now()).slice(-6);

let DRIVER = null, TOKEN = null, ROUTE = null, STOPS = [], PAST = null;
{
  const drv = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Lateclose ' + stamp, phone: '(555) 080-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  DRIVER = drv.data.driver_id; TOKEN = drv.data.device_token;
  await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    name: 'ZZ Late truck ' + stamp, described_as: 'ZZ Late truck ' + stamp, add: false,
    evidence_note: 'Late-closeout fixture. Not a measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: FUTURE, driver_id: DRIVER, response: 'YES' } });

  for (let i = 0; i < 2; i++) {
    const o = await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'MANUAL', submission_id: 'lc-' + stamp + '-' + i,
      customer_name: 'ZZ Late Cust ' + i + ' ' + stamp,
      phone: '(555) 081-' + i + stamp.slice(-3),
      address: (i + 1) + ' Late Way, Cumming', service: 'STACKED',
      requested_date: FUTURE, items: [{ package: 'JUNIOR', quantity: 1 }] } });
    await req('/api/operator/assign', { method: 'POST', body: {
      order_id: o.data.order_id, driver_id: DRIVER, date: FUTURE } });
  }
  const plan = await req('/api/operator/plan?date=' + FUTURE);
  await req('/api/operator/plan', { method: 'POST', body: {
    date: FUTURE, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'lc-' + stamp,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });

  const routes = await req('/api/operator/routes?date=' + FUTURE);
  ROUTE = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === DRIVER).id;
  const detail = await req('/api/operator/routes/' + ROUTE);
  STOPS = (detail.data && detail.data.stops) || [];
  eq('the fixture Saturday has two customers', STOPS.length, 2);

  /* He got there and recorded nothing else — Conrad's exact event shape. */
  for (let i = 0; i < 2; i++) {
    for (const type of ['ETA_SENT', 'STARTED_DRIVING', 'PARKED']) {
      await req('/api/driver/events', { method: 'POST', token: TOKEN, body: {
        route_stop_id: STOPS[i].id, event_type: type,
        event_id: 'lc-' + stamp + '-' + i + '-' + type,
        client_created_at: new Date().toISOString() } });
    }
  }

}

console.log('\n== a day that is not over cannot be closed out late ==');
{
  const r = await req('/api/driver/late-closeout', { method: 'POST', token: TOKEN, body: {
    route_stop_id: STOPS[0].id, delivered: 'YES', payment_method: 'CASH' } });
  eq('the server refuses a stop from today or later', r.status, 400);
  ok('  and says why in words a driver understands',
     /not over yet|normal way/i.test(JSON.stringify(r.data)), r.data);
}

/* NOW the day is over. Moved deliberately here, AFTER the guard above has been
   proved against a route that is still in the future — otherwise that guard
   would be asserted against a past day and would pass for the wrong reason. */
{
  PAST = '2026-08-15';
  const moved = await req('/api/test/backdate', { method: 'POST', body: {
    route_id: ROUTE, date: PAST } });
  /* A SKIPPED HALF IS A FAILING SUITE. The first version of this file fell back
     to "assert the guard instead" when the day could not be moved, which meant
     the assertions that actually matter — that a confirmation records the
     delivery, dates it to the day of the work, and invents no service time —
     never ran while the suite reported green. */
  eq('the fixture day can be moved into the past', moved.status, 200);
  if (moved.status !== 200) PAST = null;
}

console.log('\n== only your own stop ==');
{
  const other = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Otherdriver ' + stamp, phone: '(555) 082-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const r = await req('/api/driver/late-closeout', { method: 'POST',
    token: other.data.device_token, body: {
      route_stop_id: STOPS[0].id, delivered: 'YES', payment_method: 'CASH' } });
  ok('another driver cannot close somebody else\'s customer', r.status === 403 || r.status === 400,
     { status: r.status, data: r.data });
}

console.log('\n== the shape of the answers is enforced ==');
{
  const bad = await req('/api/driver/late-closeout', { method: 'POST', token: TOKEN, body: {
    route_stop_id: STOPS[0].id, delivered: 'PROBABLY' } });
  eq('an answer that is not YES/NO/UNKNOWN is refused', bad.status, 400);

  const noStop = await req('/api/driver/late-closeout', { method: 'POST', token: TOKEN, body: {
    delivered: 'YES' } });
  eq('and a closeout with no stop is refused', noStop.status, 400);
}

console.log('\n== the reminder is built from the real checkpoint evidence ==');
{
  /* Checkpoints exactly like his: the first stop stuck on the customer card. */
  for (const [i, seq] of [[0, 1], [0, 2]]) {
    await req('/api/driver/checkpoint', { method: 'POST', token: TOKEN, body: {
      route_id: ROUTE, route_stop_id: STOPS[0].id, checkpoint_type: 'STEP',
      sequence: seq, client_updated_at: '2026-08-15T13:34:09.000Z',
      state: { step: 'card', parked: true, present: null, pieces_total: 0 } } });
  }

  const r = await req('/api/operator/driver-reminder?driver_id=' + DRIVER +
                      (PAST ? '&date=' + PAST : ''));
  ok('the endpoint answers', r.status === 200, r.status);
  if (r.data && r.data.reminder) {
    const text = r.data.reminder.text;
    ok('  it names the driver', /ZZ/.test(text), text);
    ok('  and carries the evidence it was built from',
       Array.isArray(r.data.reminder.evidence) && r.data.reminder.evidence.length > 0,
       r.data.reminder);
    ok('  with no customer name in the message',
       !/Late Cust/.test(text), text);
  }
}

console.log('\n== a late confirmation records the fact and invents nothing ==');
if (PAST) {
  const r = await req('/api/driver/late-closeout', { method: 'POST', token: TOKEN, body: {
    route_stop_id: STOPS[0].id, delivered: 'YES', payment_method: 'CASH', amount: '295.00' } });
  eq('the confirmation is accepted', r.status, 200);
  eq('  and recorded', r.data.recorded, true);
  eq('  against the day the work happened', r.data.business_date, PAST);
  ok('  with the confirmation time kept separately',
     r.data.confirmed_at && r.data.confirmed_at.slice(0, 10) !== PAST, r.data.confirmed_at);

  const evs = await req('/api/operator/export?entity=completion_events&format=json');
  const mine = ((evs.data && evs.data.rows) || []).filter((e) => e.route_stop_id === STOPS[0].id);
  ok('  a DELIVERED event exists', mine.some((e) => e.event_type === 'DELIVERED'),
     mine.map((e) => e.event_type));
  ok('  and a PAYMENT event', mine.some((e) => e.event_type === 'PAYMENT'), mine.map((e) => e.event_type));

  const del = mine.find((e) => e.event_type === 'DELIVERED');
  ok('  the delivery is dated to the day of the work, not today',
     String(del.client_created_at).slice(0, 10) === PAST, del.client_created_at);
  ok('  and is labelled a late confirmation so nothing mistakes it for live evidence',
     /late_confirmation/.test(String(del.event_payload_json)), del.event_payload_json);
  ok('  naming the path it came from',
     /DRIVER_LATE_CLOSEOUT/.test(String(del.event_payload_json)), del.event_payload_json);

  /* THE HALF THAT MATTERS MOST. No completion TIME is invented. driver-close-1: the answer now settles the stop (it
     stayed PENDING for ever, so its day could never close), with a COMPLETE dated like the DELIVERED and labelled as
     carrying no observed timing; every reader that measures minutes skips it (stop-settle.mjs). */
  const done = mine.filter((e) => e.event_type === 'COMPLETE');
  eq('  one COMPLETE settles the stop', done.length, 1);
  ok('  late, dated to the day of the work, not timed',
     done[0] && /^late-/.test(done[0].event_id) && String(done[0].client_created_at).slice(0, 10) === PAST &&
     /NOT_OBSERVED/.test(String(done[0].event_payload_json)), done[0]);

  const der = await req('/api/operator/learning', { method: 'POST', body: { action: 'DERIVE', date: PAST } });
  ok('  the day still derives', der.status === 200, der.status);
  const all = await req('/api/operator/learning');
  const rows = ((all.data && all.data.observations) || [])
    .filter((o) => o.driver_id === DRIVER);
  ok('  no service duration was learned from a memory',
     !rows.some((o) => o.metric === 'SERVICE_MINUTES' && o.quality === 'ELIGIBLE'),
     rows.map((o) => o.metric + ':' + o.quality));
  ok('  no load duration either',
     !rows.some((o) => o.metric === 'LOAD_MINUTES' && o.quality === 'ELIGIBLE'),
     rows.map((o) => o.metric + ':' + o.quality));
  const caps = await req('/api/operator/export?entity=capacity_observations&format=json');
  eq('  and no capacity evidence',
     ((caps.data && caps.data.rows) || []).filter((c) => c.driver_id === DRIVER).length, 0);
  const revs = await req('/api/operator/export?entity=review_events&format=json');
  eq('  nor a review outcome nobody gave',
     ((revs.data && revs.data.rows) || [])
       .filter((x) => x.order_id === STOPS[0].order_id).length, 0);

  /* A SECOND ANSWER REVISES, IT DOES NOT STACK. */
  const again = await req('/api/driver/late-closeout', { method: 'POST', token: TOKEN, body: {
    route_stop_id: STOPS[0].id, delivered: 'YES', payment_method: 'CHECK' } });
  eq('a corrected answer is accepted', again.status, 200);
  const lcs = await req('/api/operator/export?entity=late_closeouts&format=json');
  const forStop = ((lcs.data && lcs.data.rows) || []).filter((x) => x.route_stop_id === STOPS[0].id);
  if (lcs.status === 200) {
    eq('  and there is still one record, revised', forStop.length, 1);
    eq('  holding the corrected answer', forStop[0] && forStop[0].payment_method, 'CHECK');
  }
}

console.log('\n== "I do not remember" is a real answer and stays unresolved ==');
if (PAST) {
  const r = await req('/api/driver/late-closeout', { method: 'POST', token: TOKEN, body: {
    route_stop_id: STOPS[1].id, delivered: 'UNKNOWN' } });
  eq('it is accepted', r.status, 200);
  eq('  recorded as unknown', r.data.delivered, 'UNKNOWN');
  eq('  and it still needs a person', r.data.still_needs_a_person, true);
  ok('  and says so without making him guess',
     /follow it up rather than guess/i.test(r.data.says || ''), r.data.says);

  const evs = await req('/api/operator/export?entity=completion_events&format=json');
  const mine = ((evs.data && evs.data.rows) || []).filter((e) => e.route_stop_id === STOPS[1].id);
  ok('  no DELIVERED was written from a shrug',
     !mine.some((e) => e.event_type === 'DELIVERED'), mine.map((e) => e.event_type));
  ok('  and no payment', !mine.some((e) => e.event_type === 'PAYMENT'), mine.map((e) => e.event_type));
}

console.log('\n== "they did not get it" leaves the customer needing somebody ==');
if (PAST) {
  const r = await req('/api/driver/late-closeout', { method: 'POST', token: TOKEN, body: {
    route_stop_id: STOPS[1].id, delivered: 'NO', note: 'Nobody was home.' } });
  eq('it is accepted', r.status, 200);
  eq('  and still needs a person', r.data.still_needs_a_person, true);
  const evs = await req('/api/operator/export?entity=completion_events&format=json');
  const mine = ((evs.data && evs.data.rows) || []).filter((e) => e.route_stop_id === STOPS[1].id);
  ok('  nothing was marked delivered', !mine.some((e) => e.event_type === 'DELIVERED'),
     mine.map((e) => e.event_type));
}

console.log('\n== the driver is shown his own unresolved stops without being told where ==');
{
  const r = await req('/api/driver/late-closeout', { token: TOKEN });
  eq('the list answers', r.status, 200);
  ok('  and it is his own', Array.isArray(r.data.unresolved), r.data);
  for (const u of (r.data.unresolved || [])) {
    ok('    every entry says whether HSF has him reaching them',
       typeof u.reached_the_customer === 'boolean', u);
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
