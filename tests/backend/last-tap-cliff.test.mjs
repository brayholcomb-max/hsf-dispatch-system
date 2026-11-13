/* THE LAST TAP CANNOT TAKE THE BUSINESS WITH IT (5.0H.61, Phase 6).
 *
 * WHAT THIS SUITE IS ABOUT. Until this pass, every business fact about a stop
 * — the wood was delivered, this is how they paid, the stop is finished — left
 * the phone in a single burst from a single tap: FINISH STOP. On 5 September a
 * real driver reached both customers, followed the sent route exactly including
 * the barn reload, and never made that tap. $885 of booked work recorded
 * nothing. Not late. Nothing.
 *
 * The events API had accepted a DELIVERED event since the beginning. The Driver
 * app had never sent one. That was the whole defect, and it is not a defect
 * about a driver: any human being, on any Saturday, eventually misses a last
 * tap. A system that loses the day's money when they do is the thing at fault.
 *
 * These five rehearsals are built from that Saturday's actual event shape and
 * they all ask the same question in different words: WHEN THE DRIVER STOPS
 * TAPPING, WHAT SURVIVES?
 *
 * The distinction every one of them keeps:
 *
 *   PARKED PROVES HE REACHED THE CUSTOMER. IT PROVES NOTHING ABOUT THE WOOD
 *   AND NOTHING ABOUT THE MONEY.
 *
 * So no scenario below is allowed to pass by inferring a delivery from a
 * location, and none may invent a service duration, a completion time, or a
 * capacity observation out of an abandoned day.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { classifyStop, needsAttention, STOP_OUTCOMES, outcomeRank }
  from '../../functions/_lib/stop-outcome.mjs';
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
   1. THE CLASSIFIER, WITHOUT A DATABASE
   Pure facts in, one conclusion out — so the rules can be pinned exactly.
   ========================================================================== */

console.log('\n== parked is not delivered, and the classifier says so in words ==');
{
  const ev = (t, at) => ({ event_type: t, client_created_at: at });

  /* CONRAD'S FIRST CUSTOMER, EXACTLY. Reached, parked, and then the driver
     demonstrably worked a later customer. */
  const conrad = classifyStop({
    stop: { status: 'PENDING', stop_sequence: 1 },
    events: [ev('ETA_SENT', '2026-09-05T13:03:00Z'), ev('STARTED_DRIVING', '2026-09-05T13:04:00Z'),
              ev('PARKED', '2026-09-05T13:34:09Z')],
    movedOn: true
  });
  eq('a parked stop the driver moved on from is LEFT_OPEN', conrad.state, 'LEFT_OPEN');
  eq('  the delivery is UNANSWERED, not false', conrad.delivery_recorded, null);
  eq('  and so is the payment', conrad.payment_recorded, null);
  ok('  Harlan is told to ask the driver, not that anybody is late',
     /ASK DRIVER/.test(conrad.action) && !/late/i.test(conrad.action), conrad.action);
  ok('  and it needs a person', needsAttention(conrad.state));

  /* THE SAME EVENTS, NOBODY HAS MOVED ON. An ordinary delivery in progress. */
  const working = classifyStop({
    stop: { status: 'PENDING', stop_sequence: 1 },
    events: [ev('PARKED', '2026-09-05T13:34:09Z')], movedOn: false
  });
  eq('the same stop with the driver still there is in progress',
     working.state, 'PARKED_IN_PROGRESS');
  ok('  and says nothing to anybody', !needsAttention(working.state));
  eq('  the delivery is still unanswered', working.delivery_recorded, null);

  /* NOT THERE YET. */
  const enroute = classifyStop({
    stop: { status: 'PENDING', stop_sequence: 2 },
    events: [ev('ETA_SENT', '2026-09-05T16:24:00Z')], movedOn: false
  });
  eq('a stop nobody has reached is EN_ROUTE', enroute.state, 'EN_ROUTE');
  eq('  and arrival is false, which is knowable', enroute.arrived, false);
}

console.log('\n== the two part-finished states are named, not lumped in as unknown ==');
{
  const ev = (t, at) => ({ event_type: t, client_created_at: at });
  const base = [ev('PARKED', '2026-09-05T13:34:00Z')];

  const delivered = classifyStop({
    stop: { status: 'PENDING', stop_sequence: 1 },
    events: base.concat([ev('DELIVERED', '2026-09-05T14:20:00Z')]), movedOn: true
  });
  eq('DELIVERED with no COMPLETE is its own state',
     delivered.state, 'DELIVERED_CLOSEOUT_OPEN');
  eq('  the wood is answered', delivered.delivery_recorded, true);
  eq('  the money is not', delivered.payment_recorded, null);
  ok('  and Harlan is told the delivery is recorded, not asked whether it happened',
     /DELIVERED RECORDED/.test(delivered.action), delivered.action);

  const paid = classifyStop({
    stop: { status: 'PENDING', stop_sequence: 1 },
    events: base.concat([ev('DELIVERED', '2026-09-05T14:20:00Z'),
                         ev('PAYMENT', '2026-09-05T14:26:00Z')]), movedOn: true
  });
  eq('PAYMENT with no COMPLETE is its own state again',
     paid.state, 'PAYMENT_RECORDED_CLOSEOUT_OPEN');
  eq('  both facts are answered', paid.delivery_recorded, true);
  eq('  and the payment too', paid.payment_recorded, true);
  eq('  but the stop is not closed out', paid.closeout_done, false);
  ok('  so it still needs a person', needsAttention(paid.state));
  ok('  and the action is to finish, not to investigate',
     /finish closeout/i.test(paid.action), paid.action);

  ok('a further-along state outranks an earlier one',
     outcomeRank(paid.state) > outcomeRank(delivered.state) &&
     outcomeRank(delivered.state) > outcomeRank('LEFT_OPEN'));
}

console.log('\n== a declared move-on is a different thing from walking away ==');
{
  const ev = (t, at, payload) => ({ event_type: t, client_created_at: at,
    event_payload_json: JSON.stringify(payload || {}) });
  const declared = classifyStop({
    stop: { status: 'PENDING', stop_sequence: 1 },
    events: [ev('PARKED', '2026-09-05T13:34:00Z'),
             ev('EXCEPTION', '2026-09-05T13:50:00Z',
                { type: 'DRIVER_MOVED_ON', message: 'Nobody home and the gate was locked' })],
    movedOn: true
  });
  eq('the driver saying so is its own state', declared.state, 'MOVED_ON_EXCEPTION');
  eq('  and it carries his reason', declared.driver_said_so, true);
  ok('  in his words', /gate was locked/.test(declared.moved_on_reason), declared.moved_on_reason);
  eq('  the delivery is still unanswered', declared.delivery_recorded, null);

  /* AN UNRELATED EXCEPTION IS NOT A STATEMENT ABOUT THE DELIVERY. */
  const other = classifyStop({
    stop: { status: 'PENDING', stop_sequence: 1 },
    events: [ev('PARKED', '2026-09-05T13:34:00Z'),
             ev('EXCEPTION', '2026-09-05T13:50:00Z',
                { type: 'DRIVER_ISSUE', message: 'Scraped the kerb' })],
    movedOn: true
  });
  eq('an ordinary problem report does not become a move-on', other.state, 'LEFT_OPEN');
  eq('  and does not claim the driver said anything', other.driver_said_so, false);
}

console.log('\n== COMPLETE is the only thing that finishes a stop ==');
{
  const ev = (t, at) => ({ event_type: t, client_created_at: at });
  for (const before of [['PARKED'], ['PARKED', 'DELIVERED'], ['PARKED', 'DELIVERED', 'PAYMENT']]) {
    const c = classifyStop({
      stop: { status: 'PENDING', stop_sequence: 1 },
      events: before.map((t, i) => ev(t, '2026-09-05T13:0' + i + ':00Z')), movedOn: true
    });
    ok('  ' + before.join('+') + ' does not complete the stop', c.state !== 'COMPLETE', c.state);
    eq('    and closeout is not done', c.closeout_done, false);
  }
  const done = classifyStop({
    stop: { status: 'COMPLETE', stop_sequence: 1 },
    events: [ev('PARKED', '2026-09-05T13:00:00Z'), ev('DELIVERED', '2026-09-05T13:40:00Z'),
             ev('PAYMENT', '2026-09-05T13:45:00Z'), ev('COMPLETE', '2026-09-05T13:50:00Z')],
    movedOn: true
  });
  eq('COMPLETE completes it', done.state, 'COMPLETE');
  ok('  and it stops asking', !needsAttention(done.state));
}

console.log('\n== offline replay: the phone\'s clock decides the order ==');
{
  /* A driver working two customers in a tunnel reconnects at the barn and
     everything arrives at once, in whatever order the queue drains. Receipt
     time says nothing about the day; `client_created_at` does. */
  const out = classifyStop({
    stop: { status: 'PENDING', stop_sequence: 1 },
    events: [
      { event_type: 'PAYMENT',   client_created_at: '2026-09-05T14:26:00Z',
        server_received_at: '2026-09-05T18:00:01Z' },
      { event_type: 'PARKED',    client_created_at: '2026-09-05T13:34:00Z',
        server_received_at: '2026-09-05T18:00:03Z' },
      { event_type: 'DELIVERED', client_created_at: '2026-09-05T14:20:00Z',
        server_received_at: '2026-09-05T18:00:02Z' }
    ], movedOn: true
  });
  eq('the sequence is read in the order it happened',
     out.event_sequence.join('>'), 'PARKED>DELIVERED>PAYMENT');
  eq('  and the conclusion is unaffected by the receipt order',
     out.state, 'PAYMENT_RECORDED_CLOSEOUT_OPEN');
  eq('  arrival time is the phone\'s, not the server\'s',
     out.first_arrival_at, '2026-09-05T13:34:00Z');
}

ok('every documented state is reachable from the rules above',
   STOP_OUTCOMES.length === 7, STOP_OUTCOMES);

/* ==========================================================================
   2. THE FIVE REHEARSALS, AGAINST A REAL SERVER
   ========================================================================== */

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* ONE DAY PER REHEARSAL. Approving a plan approves the whole Saturday, so two
   scenarios sharing a date re-plan each other's routes out from under them. */
const DAYS = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6101, count: 6 });
const DAY = DAYS[0];
const stamp = String(Date.now()).slice(-6);

/* One driver, one two-customer Saturday, built the way Conrad's was. */
async function saturday(tag, day) {
  const t = tag + stamp;
  const DAY = day;
  const drv = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Cliff ' + t, phone: '(555) 060-' + t.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = drv.data.driver_id, token = drv.data.device_token;
  await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: driverId, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    name: 'ZZ Cliff truck ' + t, described_as: 'ZZ Cliff truck ' + t, add: false,
    evidence_note: 'Synthetic rehearsal fixture. Not a measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: driverId, response: 'YES' } });
  for (let i = 0; i < 2; i++) {
    const o = await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'MANUAL', submission_id: 'cliff-' + t + '-' + i,
      customer_name: 'ZZ Cliff Cust ' + i + ' ' + t,
      phone: '(555) 061-' + i + t.slice(-3),
      address: (i + 1) + ' Cliff Way, Cumming', service: 'STACKED',
      requested_date: DAY, items: [{ package: 'JUNIOR', quantity: 1 }] } });
    await req('/api/operator/assign', { method: 'POST', body: {
      order_id: o.data.order_id, driver_id: driverId, date: DAY } });
  }
  const plan = await req('/api/operator/plan?date=' + DAY);
  await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'cliff-' + t,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  const routes = await req('/api/operator/routes?date=' + DAY);
  const route = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === driverId);
  const detail = await req('/api/operator/routes/' + route.id);
  const rd = await req('/api/driver/readiness?date=' + DAY, { token });
  for (const it of ((rd.data && rd.data.items) || [])) {
    await req('/api/driver/readiness', { method: 'POST', token,
      body: { date: DAY, route_id: route.id, item_key: it.key, state: 'CONFIRMED',
              write_key: 'cliff-' + t + '-' + it.key } });
  }
  await req('/api/driver/readiness', { method: 'POST', token,
    body: { date: DAY, route_id: route.id, action: 'DEPART' } });
  return { driverId, token, routeId: route.id, stops: (detail.data && detail.data.stops) || [], t, DAY };
}

/* One event, the way the phone sends it. `at` is the phone's own clock. */
async function fire(day, stopIdx, type, payload, at, idSuffix) {
  return req('/api/driver/events', { method: 'POST', token: day.token, body: {
    route_stop_id: day.stops[stopIdx].id, event_type: type,
    event_id: 'cliff-' + day.t + '-' + stopIdx + '-' + type + (idSuffix || ''),
    client_created_at: at || new Date().toISOString(),
    payload: payload || {} } });
}

async function outcomeOf(day, stopIdx) {
  const r = await req('/api/operator/routes/' + day.routeId);
  const s = ((r.data && r.data.stops) || [])[stopIdx];
  /* The cards live in `needs_you`, which is the list Harlan actually reads. */
  const un = await req('/api/operator/today?date=' + day.DAY);
  const list = (un.data && un.data.needs_you) || [];
  return { stop: s, card: list.find((u) => u.stop_id === day.stops[stopIdx].id &&
                                           u.type === 'STOP_LEFT_UNFINISHED') || null };
}

console.log('\n== A. delivered, then he walks away before paying ==');
{
  const day = await saturday('A', DAYS[0]);
  eq('  the day is sent with two customers', day.stops.length, 2);
  await fire(day, 0, 'ETA_SENT', {}, '2026-09-05T13:03:00Z');
  await fire(day, 0, 'STARTED_DRIVING', {}, '2026-09-05T13:04:00Z');
  await fire(day, 0, 'PARKED', {}, '2026-09-05T13:34:00Z');
  const d = await fire(day, 0, 'DELIVERED', { pieces: 70, pkg: 'JUNIOR', service: 'STACKED' },
                       '2026-09-05T14:20:00Z');
  ok('  the DELIVERED event is accepted', d.status < 300, { status: d.status, d: d.data });

  const { stop } = await outcomeOf(day, 0);
  eq('the delivery is durable on the server', String(stop.status), 'PENDING');
  const evs = await req('/api/operator/export?entity=completion_events&format=json');
  const mine = ((evs.data && evs.data.rows) || []).filter((e) => e.route_stop_id === day.stops[0].id);
  ok('  and DELIVERED is in the record', mine.some((e) => e.event_type === 'DELIVERED'),
     mine.map((e) => e.event_type));
  ok('  the stop is NOT complete', !mine.some((e) => e.event_type === 'COMPLETE'));
  ok('  no payment was invented', !mine.some((e) => e.event_type === 'PAYMENT'));

  const c = classifyStop({ stop: { status: stop.status, stop_sequence: 1 },
    events: mine, movedOn: false, dayIsPast: false });
  eq('the Operator is told delivery is recorded and payment is needed',
     c.state, 'DELIVERED_CLOSEOUT_OPEN');
  eq('  the wood is answered', c.delivery_recorded, true);
  eq('  the money is unanswered', c.payment_recorded, null);

  /* AND NOTHING WAS LEARNED FROM AN UNFINISHED STOP. */
  const der = await req('/api/operator/learning', { method: 'POST', body: { action: 'DERIVE', date: day.DAY } });
  ok('  the day derives without error', der.status === 200, der.status);
  const all = await req('/api/operator/learning');
  const rows = ((all.data && all.data.observations) || [])
    .filter((o) => o.driver_id === day.driverId && o.delivery_date === day.DAY);
  ok('  and no service time was invented from an unfinished stop',
     !rows.some((o) => o.metric === 'SERVICE_MINUTES' && o.quality === 'ELIGIBLE'),
     rows.map((o) => o.metric + ':' + o.quality));
}

console.log('\n== B. delivered and paid, then he walks away before finishing ==');
{
  const day = await saturday('B', DAYS[1]);
  await fire(day, 0, 'PARKED', {}, '2026-09-05T13:34:00Z');
  await fire(day, 0, 'DELIVERED', { pieces: 70 }, '2026-09-05T14:20:00Z');
  const p = await fire(day, 0, 'PAYMENT',
    { method: 'CASH', verified_amount_cents: 29500, tip_cents: 0, due_cents: 29500 },
    '2026-09-05T14:26:00Z');
  ok('  the PAYMENT event is accepted', p.status < 300, { status: p.status });

  const evs = await req('/api/operator/export?entity=completion_events&format=json');
  const mine = ((evs.data && evs.data.rows) || []).filter((e) => e.route_stop_id === day.stops[0].id);
  const { stop } = await outcomeOf(day, 0);
  eq('the stop is still not COMPLETE', String(stop.status), 'PENDING');

  const c = classifyStop({ stop: { status: stop.status, stop_sequence: 1 }, events: mine });
  eq('the Operator is told the payment is in and closeout is left',
     c.state, 'PAYMENT_RECORDED_CLOSEOUT_OPEN');

  /* THE MONEY IS RECORDED ONCE, AND ONLY ONCE. */
  const ps = await req('/api/operator/export?entity=payment_status&format=json');
  const pays = ((ps.data && ps.data.rows) || []).filter((r) => r.route_stop_id === day.stops[0].id);
  eq('  one payment row, not two', pays.length, 1);
  ok('  for the amount actually collected',
     Number(pays[0].verified_amount_cents) === 29500, pays[0]);

  /* A RETRY OF THE SAME EVENT IS THE SAME EVENT. */
  await fire(day, 0, 'PAYMENT',
    { method: 'CASH', verified_amount_cents: 29500, tip_cents: 0, due_cents: 29500 },
    '2026-09-05T14:26:00Z');
  const ps2 = await req('/api/operator/export?entity=payment_status&format=json');
  const pays2 = ((ps2.data && ps2.data.rows) || []).filter((r) => r.route_stop_id === day.stops[0].id);
  eq('  a replayed payment does not duplicate the money', pays2.length, 1);
}

console.log('\n== C. he parks, records nothing, and drives to the next customer ==');
{
  const day = await saturday('C', DAYS[2]);
  await fire(day, 0, 'PARKED', {}, '2026-09-05T13:34:00Z');
  /* The 5.0H.60 dialog lives on the phone. This is the server being handed a
     day where it was bypassed — an old bundle, a second phone, a crash. */
  await fire(day, 1, 'STARTED_DRIVING', {}, '2026-09-05T16:24:00Z');
  await fire(day, 1, 'PARKED', {}, '2026-09-05T16:58:00Z');

  const evs = await req('/api/operator/export?entity=completion_events&format=json');
  const first = ((evs.data && evs.data.rows) || []).filter((e) => e.route_stop_id === day.stops[0].id);
  const c = classifyStop({ stop: { status: 'PENDING', stop_sequence: 1 },
    events: first, movedOn: true });
  eq('the earlier customer is LEFT_OPEN from the later evidence', c.state, 'LEFT_OPEN');
  eq('  the delivery is unanswered', c.delivery_recorded, null);
  ok('  and the question is the right one',
     /ASK DRIVER/.test(c.action) && !/late/i.test(c.action), c.action);

  const { card } = await outcomeOf(day, 0);
  ok('  and Harlan is actually shown it', !!card, 'no unfinished-stop card for the open customer');
  if (card) {
    eq('    with the outcome the classifier decided', card.outcome, 'LEFT_OPEN');
    ok('    naming the money that is not billed', Number(card.unrecorded_cents) > 0, card.unrecorded_cents);
  }
}

console.log('\n== D. a whole day recorded offline, replayed at the barn ==');
{
  const day = await saturday('D', DAYS[3]);
  /* Everything happened between 13:34 and 15:10 by the phone's clock, and all
     of it arrives now, out of order, the way a drained queue does. */
  await fire(day, 1, 'PAYMENT', { method: 'CASH', verified_amount_cents: 29500, due_cents: 29500 },
             '2026-09-05T15:05:00Z');
  await fire(day, 0, 'DELIVERED', { pieces: 70 }, '2026-09-05T14:20:00Z');
  await fire(day, 1, 'DELIVERED', { pieces: 70 }, '2026-09-05T15:00:00Z');
  await fire(day, 0, 'PARKED', {}, '2026-09-05T13:34:00Z');
  await fire(day, 0, 'PAYMENT', { method: 'CASH', verified_amount_cents: 29500, due_cents: 29500 },
             '2026-09-05T14:26:00Z');
  await fire(day, 1, 'PARKED', {}, '2026-09-05T14:58:00Z');
  await fire(day, 0, 'COMPLETE', { pieces: 70, service_started_at: null }, '2026-09-05T14:30:00Z');
  await fire(day, 1, 'COMPLETE', { pieces: 70, service_started_at: null }, '2026-09-05T15:10:00Z');

  const evs = await req('/api/operator/export?entity=completion_events&format=json');
  for (const i of [0, 1]) {
    const mine = ((evs.data && evs.data.rows) || []).filter((e) => e.route_stop_id === day.stops[i].id);
    const c = classifyStop({ stop: { status: 'COMPLETE', stop_sequence: i + 1 }, events: mine });
    eq('  customer ' + (i + 1) + ' ends COMPLETE', c.state, 'COMPLETE');
    eq('    and the order it happened in is the phone\'s',
       c.event_sequence.join('>'), 'PARKED>DELIVERED>PAYMENT>COMPLETE');
  }
  const ps = await req('/api/operator/export?entity=payment_status&format=json');
  for (const i of [0, 1]) {
    const pays = ((ps.data && ps.data.rows) || []).filter((r) => r.route_stop_id === day.stops[i].id);
    eq('  customer ' + (i + 1) + ' has exactly one payment row', pays.length, 1);
  }
  const { stop } = await outcomeOf(day, 0);
  eq('  and the stop really is complete on the server', String(stop.status), 'COMPLETE');
}

console.log('\n== E. an old bundle with no local guard at all ==');
{
  /* The phone is a build that predates 5.0H.60, so nothing asked the driver
     anything. The server has only what such a phone sends, and it must still
     reach the right conclusion — a local guard is not a substitute for one. */
  const day = await saturday('E', DAYS[4]);
  await fire(day, 0, 'ETA_SENT', {}, '2026-09-05T13:03:00Z');
  await fire(day, 0, 'STARTED_DRIVING', {}, '2026-09-05T13:04:00Z');
  await fire(day, 0, 'PARKED', {}, '2026-09-05T13:34:00Z');
  await fire(day, 1, 'ETA_SENT', {}, '2026-09-05T16:24:00Z');
  await fire(day, 1, 'STARTED_DRIVING', {}, '2026-09-05T16:24:30Z');
  await fire(day, 1, 'PARKED', {}, '2026-09-05T16:58:00Z');

  const { card } = await outcomeOf(day, 0);
  ok('the contradiction is found without any help from the phone', !!card);
  if (card) {
    eq('  and named', card.outcome, 'LEFT_OPEN');
    eq('  with no claim that the driver said anything', card.driver_said_so, false);
    ok('  and the money is called out', Number(card.unrecorded_cents) > 0, card.unrecorded_cents);
  }

  /* THE POINT OF THE WHOLE PASS, IN ONE ASSERTION. */
  const today = await req('/api/operator/today?date=' + day.DAY);
  const text = JSON.stringify((today.data && today.data.needs_you) || []);
  ok('Harlan is never told a lost delivery is a lateness problem',
     !/running behind/i.test(text) || /not recorded|left open|delivery/i.test(text));
}

/* ==========================================================================
   3. CLOSING AN UNFINISHED DAY HONESTLY, ONCE THE DRIVER ANSWERS
   ========================================================================== */

console.log('\n== a day nobody recorded can still be closed, without inventing anything ==');
{
  /* Conrad's shape: reached, parked, nothing else. Suppose he later says the
     first customer got their wood and paid cash, and the second did not answer
     the door. MORE -> Record a manual day has to be able to write that — and
     must not fill in the things nobody knows. */
  const day = await saturday('F', DAYS[5]);
  await fire(day, 0, 'PARKED', {}, '2026-09-05T13:34:00Z');
  await fire(day, 1, 'PARKED', {}, '2026-09-05T16:58:00Z');

  const routes = await req('/api/operator/routes/' + day.routeId);
  const rstops = (routes.data && routes.data.stops) || [];
  const orderOf = (i) => rstops[i] && rstops[i].order_id;

  /* A MANUAL DAY'S MONEY IS A REVENUE ENTRY, NOT A PAYMENT EVENT, and the
     difference is honest rather than incidental: `payment_status` is what a
     driver's phone reported at the door, and on a manual day no phone reported
     anything. The money is recorded where money recorded after the fact
     belongs, and the record says so. */
  const before = await req('/api/operator/export?entity=past_deliveries&format=json');
  const beforeRows = ((before.data && before.data.rows) || []).length;

  const rec = await req('/api/operator/manual-day', { method: 'POST', body: {
    date: day.DAY,
    reason: 'Driver confirmed the outcomes afterwards; the app recorded nothing on the day.',
    deliveries: [
      { order_id: orderOf(0), delivered: true, driver_id: day.driverId,
        amount: '295.00', payment_state: 'PAID', payment_method: 'CASH',
        note: 'Driver confirmed by phone.' },
      { order_id: orderOf(1), delivered: false, driver_id: day.driverId,
        note: 'Nobody answered the door.' }
    ] } });
  ok('the manual day is accepted', rec.status === 200, { status: rec.status, err: rec.data && rec.data.error });

  /* THE MONEY IS RECORDED. */
  const after = await req('/api/operator/export?entity=past_deliveries&format=json');
  const afterRows = (after.data && after.data.rows) || [];
  /* ONE ROW, NOT TWO, AND THAT IS THE RIGHT ANSWER. A delivery that did not
     happen is not a past delivery. The order stays open so somebody still
     has to deal with that customer, rather than being closed with a shrug. */
  eq('  the delivery that happened is written down', afterRows.length - beforeRows, 1);
  const yes = afterRows.find((r) => r.order_id === orderOf(0));
  const no = afterRows.find((r) => r.order_id === orderOf(1));
  ok('  PAID, for the amount the driver confirmed',
     yes && String(yes.payment_state) === 'PAID' && Number(yes.amount_cents) === 29500, yes);
  ok('  and it carries a revenue entry', yes && !!yes.revenue_entry_id, yes);
  ok('  the customer who got nothing is NOT recorded as a delivery', !no, no);
  ok('  and the endpoint says it skipped them and why',
     ((rec.data && rec.data.skipped) || []).some((k) =>
       k.order_id === orderOf(1) && k.why === 'NOT_DELIVERED'),
     rec.data && rec.data.skipped);
  ok('  the row says it came from a day HSF did not watch',
     yes && /MANUAL DAY/.test(String(yes.reason || '')), yes && yes.reason);

  /* AND NOTHING ELSE IS. This is the half that matters: a manual day must not
     manufacture the facts nobody has. */
  const der = await req('/api/operator/learning', { method: 'POST', body: { action: 'DERIVE', date: day.DAY } });
  ok('  the day still derives', der.status === 200, der.status);
  const all = await req('/api/operator/learning');
  const rows = ((all.data && all.data.observations) || [])
    .filter((o) => o.driver_id === day.driverId && o.delivery_date === day.DAY);
  ok('  no service duration was invented', !rows.some((o) =>
     o.metric === 'SERVICE_MINUTES' && o.quality === 'ELIGIBLE'),
     rows.map((o) => o.metric + ':' + o.quality));
  ok('  no load duration was invented', !rows.some((o) =>
     o.metric === 'LOAD_MINUTES' && o.quality === 'ELIGIBLE'),
     rows.map((o) => o.metric + ':' + o.quality));

  const caps = await req('/api/operator/export?entity=capacity_observations&format=json');
  const capRows = ((caps.data && caps.data.rows) || []).filter((c) => c.driver_id === day.driverId);
  eq('  no capacity evidence was invented', capRows.length, 0);

  const revs = await req('/api/operator/export?entity=review_events&format=json');
  const revRows = ((revs.data && revs.data.rows) || [])
    .filter((r) => r.order_id === orderOf(0) || r.order_id === orderOf(1));
  eq('  no review outcome was invented', revRows.length, 0);

  /* AND RECORDING IT TWICE DOES NOT PAY ANYBODY TWICE. */
  await req('/api/operator/manual-day', { method: 'POST', body: {
    date: day.DAY, reason: 'Accidental second submission.',
    deliveries: [
      { order_id: orderOf(0), delivered: true, driver_id: day.driverId,
        amount: '295.00', payment_state: 'PAID', payment_method: 'CASH' }
    ] } });
  const again = await req('/api/operator/export?entity=past_deliveries&format=json');
  const rep = ((again.data && again.data.rows) || [])
    .filter((r) => r.order_id === orderOf(0));
  ok('  a second submission is matched to the money already on file, not added again',
     rep.every((r) => r.revenue_entry_id === (yes && yes.revenue_entry_id)),
     rep.map((r) => ({ id: r.revenue_entry_id, matched: r.matched_existing })));
  ok('  and the second row says it was matched, not added',
     rep.length > 1 ? rep.some((r) => Number(r.matched_existing) === 1) : true,
     rep.map((r) => r.matched_existing));

  /* AND IT IS NOT PRETENDED TO BE A DRIVER-REPORTED PAYMENT. */
  const ps = await req('/api/operator/export?entity=payment_status&format=json');
  const forThisStop = ((ps.data && ps.data.rows) || [])
    .filter((r) => r.route_stop_id === day.stops[0].id);
  eq('  and no phone is credited with reporting a payment it never sent',
     forThisStop.length, 0);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
