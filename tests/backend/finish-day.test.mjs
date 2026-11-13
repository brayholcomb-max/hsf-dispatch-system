/* FINISH DAY, AGAINST A REAL DATABASE (5.0H.66).

   `day-close.test.mjs` proves the rules. This proves the endpoint, the work
   state the Operator reads, and the learning layer — the three places where the
   old accidents actually did their damage:

     - a route was CLOSED with closed_at null the moment the last stop went
       COMPLETE, so HSF's cash was "finished" while it was still in a truck;
     - a tap on "End route" from a driveway wrote a barn arrival, and the paid
       shift was measured to it;
     - clearing customer data needed only a ticked checklist.

   Synthetic data only. Every name is prefixed ZZ. No real customer, address,
   phone or payment appears anywhere in this file.
*/

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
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

const up = await req('/api/health');
if (up.status !== 200) {
  console.log('NOT RUN — no server at ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6601, count: 1 });

/* --------------------------------------------------------------------------
   A SYNTHETIC SATURDAY: one driver, two customers, both delivered.
   -------------------------------------------------------------------------- */
let DRIVER = null, TOKEN = null, ROUTE = null, STOPS = [];
{
  const drv = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Finishday ' + stamp, phone: '(555) 086-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  DRIVER = drv.data.driver_id; TOKEN = drv.data.device_token;
  await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    name: 'ZZ Finish truck ' + stamp, described_as: 'ZZ Finish truck ' + stamp, add: false,
    evidence_note: 'Finish-day fixture. Not a measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: DRIVER, response: 'YES' } });

  for (let i = 0; i < 2; i++) {
    const o = await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'MANUAL', submission_id: 'fd-' + stamp + '-' + i,
      customer_name: 'ZZ Finish Cust ' + i + ' ' + stamp,
      phone: '(555) 087-' + i + stamp.slice(-3),
      address: (i + 1) + ' Finish Way, Cumming', service: 'STACKED',
      requested_date: DAY, items: [{ package: 'JUNIOR', quantity: 1 }] } });
    await req('/api/operator/assign', { method: 'POST', body: {
      order_id: o.data.order_id, driver_id: DRIVER, date: DAY } });
  }
  const plan = await req('/api/operator/plan?date=' + DAY);
  await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'fd-' + stamp,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });

  const routes = await req('/api/operator/routes?date=' + DAY);
  ROUTE = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === DRIVER).id;
  const detail = await req('/api/operator/routes/' + ROUTE);
  STOPS = (detail.data && detail.data.stops) || [];
  eq('the fixture Saturday has two customers', STOPS.length, 2);

  /* AND HE ACTUALLY LEAVES THE BARN. `route_departures` is what makes a driver
     ACTIVE_PRODUCTION, and a fixture that skips it would be testing closeout
     against a day nobody started. */
  let dep = await req('/api/driver/readiness', { method: 'POST', token: TOKEN, body: {
    date: DAY, action: 'DEPART', route_id: ROUTE } });
  /* THE CHECKLIST IS THE GATE, and it names exactly what is missing — so the
     fixture ticks what the server asks for rather than guessing at keys. */
  for (const m of ((dep.data && dep.data.error && dep.data.error.missing) || [])) {
    await req('/api/driver/readiness', { method: 'POST', token: TOKEN, body: {
      date: DAY, item_key: m.key, state: 'CONFIRMED', phase: 'DEPARTURE',
      route_id: ROUTE, write_key: 'fd-' + stamp + '-rdy-' + m.key } });
  }
  dep = await req('/api/driver/readiness', { method: 'POST', token: TOKEN, body: {
    date: DAY, action: 'DEPART', route_id: ROUTE } });
  ok('the driver left the barn', dep.status === 200,
     { status: dep.status, data: dep.data });
}

/* --------------------------------------------------------------------------
   1. AN OPEN STOP CANNOT BE CLOSED OVER
   -------------------------------------------------------------------------- */

console.log('\n== the day cannot close while a customer is unanswered ==');
{
  const r = await req('/api/driver/day-close', { method: 'POST', token: TOKEN, body: {
    route_id: ROUTE, return_kind: 'BARN', return_at: new Date().toISOString() } });
  eq('refused', r.status, 400);
  eq('  by name', r.data.error.reason, 'STOPS_UNRESOLVED');
  ok('  and it says how many, in words', /still open/i.test(JSON.stringify(r.data)), r.data);

  const g = await req('/api/driver/day-close?route_id=' + ROUTE, { token: TOKEN });
  eq('nothing was written', g.data.closed, false);
}

/* Deliver both, the ordinary way. */
{
  for (let i = 0; i < 2; i++) {
    for (const type of ['ETA_SENT', 'STARTED_DRIVING', 'PARKED', 'DELIVERED']) {
      await req('/api/driver/events', { method: 'POST', token: TOKEN, body: {
        route_stop_id: STOPS[i].id, event_type: type,
        event_id: 'fd-' + stamp + '-' + i + '-' + type,
        client_created_at: new Date().toISOString() } });
    }
    await req('/api/driver/events', { method: 'POST', token: TOKEN, body: {
      route_stop_id: STOPS[i].id, event_type: 'PAYMENT', payload: { method: 'CASH' },
      event_id: 'fd-' + stamp + '-' + i + '-PAY',
      client_created_at: new Date().toISOString() } });
    await req('/api/driver/events', { method: 'POST', token: TOKEN, body: {
      route_stop_id: STOPS[i].id, event_type: 'COMPLETE',
      event_id: 'fd-' + stamp + '-' + i + '-DONE',
      client_created_at: new Date().toISOString() } });
  }
  const detail = await req('/api/operator/routes/' + ROUTE);
  const done = (detail.data.stops || []).filter((s) => s.status === 'COMPLETE').length;
  eq('both stops are complete', done, 2);
}

/* --------------------------------------------------------------------------
   2. DELIVERIES DONE IS NOT THE DAY DONE
   -------------------------------------------------------------------------- */

console.log('\n== every stop complete does not close the day ==');
{
  const w = await req('/api/operator/roster?date=' + DAY);
  const me = ((w.data && (w.data.drivers || w.data.rows)) || []).find((d) => d.id === DRIVER);
  ok('the driver is on the roster', !!me, w.data && Object.keys(w.data));
  if (me) {
    /* THE OLD BEHAVIOUR: this said CLOSED, right here, with closed_at null. */
    ok('the state is not CLOSED', me.work_state !== 'CLOSED', me.work_state);
    ok('  and it is not "working" either — there is no customer left',
       me.working === false, me);
    /* THE EXACT STATE, not "one of these two". The looser assertion passed for
       the wrong reason while the fixture was not departing: NOT_STARTED is a
       driver who never left the barn, and reading it as success would have hidden
       the fact that the new state was never reached. */
    eq('  it names the real place they are in',
       me.work_state, 'DELIVERIES_DONE_CLOSEOUT_OPEN');
    ok('  in words a person would use', /back/i.test(me.work_words), me.work_words);
    ok('  and says HSF property is still out', /property|money/i.test(me.work_why), me.work_why);
    eq('  with no close time, because nobody closed it', me.closed_at, null);
  }
}

/* --------------------------------------------------------------------------
   3. THE CLOSE ITSELF
   -------------------------------------------------------------------------- */

console.log('\n== a hand-off has to say where ==');
{
  const r = await req('/api/driver/day-close', { method: 'POST', token: TOKEN, body: {
    route_id: ROUTE, return_kind: 'HANDOFF', return_at: new Date().toISOString() } });
  eq('refused', r.status, 400);
  eq('  by name', r.data.error.reason, 'HANDOFF_NEEDS_A_PLACE');
}

console.log('\n== an exception has to say what happened ==');
{
  const r = await req('/api/driver/day-close', { method: 'POST', token: TOKEN, body: {
    route_id: ROUTE, return_kind: 'BARN', return_at: new Date().toISOString(),
    money_handoff: 'EXCEPTION' } });
  eq('refused', r.status, 400);
  eq('  by name', r.data.error.reason, 'EXCEPTION_NEEDS_A_REASON');
}

console.log('\n== somebody else cannot close your day ==');
{
  const other = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Notyours ' + stamp, phone: '(555) 088-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const r = await req('/api/driver/day-close', { method: 'POST',
    token: other.data.device_token, body: {
      route_id: ROUTE, return_kind: 'BARN', return_at: new Date().toISOString() } });
  ok('refused', r.status === 403 || r.status === 400, { status: r.status, data: r.data });
  const g = await req('/api/driver/day-close?route_id=' + ROUTE, { token: TOKEN });
  eq('and still nothing is written', g.data.closed, false);
}

const RETURN_AT = new Date().toISOString();
const WRITE_KEY = 'dayclose:' + ROUTE + ':' + RETURN_AT;

console.log('\n== FINISH DAY writes one durable fact ==');
{
  const r = await req('/api/driver/day-close', { method: 'POST', token: TOKEN, body: {
    route_id: ROUTE, closed_at: RETURN_AT, return_kind: 'BARN', return_at: RETURN_AT,
    money_handoff: 'DONE', property_handoff: 'DONE',
    stops_total: 2, stops_settled: 2, write_key: WRITE_KEY } });
  eq('recorded', r.status, 200);
  eq('  and it is a first close', r.data.duplicate, false);
  eq('  with a real close time', r.data.close.closed_at, RETURN_AT);
  eq('  the barn, because that is where they were', r.data.close.return_kind, 'BARN');
  eq('  confirmed by a person', r.data.close.return_basis, 'DRIVER_CONFIRMED');
  eq('  on the day it describes', Number(r.data.close.recorded_late), 0);
  eq('  money handed over', r.data.close.money_handoff, 'DONE');
  ok('  and the driver is told plainly', /Day closed/.test(r.data.says), r.data.says);
}

console.log('\n== a replayed queue is still one close ==');
{
  /* The barn has no signal. The same event arrives twice, or five times. */
  const again = await req('/api/driver/day-close', { method: 'POST', token: TOKEN, body: {
    route_id: ROUTE, closed_at: RETURN_AT, return_kind: 'BARN', return_at: RETURN_AT,
    stops_total: 2, stops_settled: 2, write_key: WRITE_KEY } });
  eq('accepted rather than refused', again.status, 200);
  eq('  recognised as the same close', again.data.duplicate, true);
  eq('  and the original time is untouched', again.data.close.closed_at, RETURN_AT);

  /* A DIFFERENT time with the same route must not create a second close. */
  const later = await req('/api/driver/day-close', { method: 'POST', token: TOKEN, body: {
    route_id: ROUTE, closed_at: new Date(Date.now() + 60000).toISOString(),
    return_kind: 'BARN', return_at: RETURN_AT, write_key: 'dayclose:other' } });
  eq('a second close does not overwrite the first', later.data.close.closed_at, RETURN_AT);
}

console.log('\n== now the day is closed, and the Operator can see it ==');
{
  const w = await req('/api/operator/roster?date=' + DAY);
  const me = ((w.data && (w.data.drivers || w.data.rows)) || []).find((d) => d.id === DRIVER);
  if (me) {
    eq('the state is CLOSED', me.work_state, 'CLOSED');
    ok('  with a real close time, not null', !!me.closed_at, me);
    eq('  and it is the time the driver closed it', me.closed_at, RETURN_AT);
  }
}

console.log('\n== the TODAY screen is quiet about a day that closed normally ==');
{
  const t = await req('/api/operator/today?date=' + DAY);
  const mine = ((t.data && t.data.needs_you) || []).filter((n) =>
    n.type === 'DRIVER_CLOSEOUT_OPEN' && n.driver_id === DRIVER);
  eq('no closeout card for a closed day', mine.length, 0);
}

/* --------------------------------------------------------------------------
   4. WHAT HARLAN IS TOLD, AND WHEN HE IS NOT
   -------------------------------------------------------------------------- */

console.log('\n== Harlan is not given a closeout dashboard ==');
{
  /* A SECOND SYNTHETIC DRIVER who finished deliveries a few minutes ago and is
     driving back. That is not an exception, it is Saturday, and it must not
     appear on TODAY at all. */
  const d2 = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Drivingback ' + stamp, phone: '(555) 089-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const D2 = d2.data.driver_id, T2 = d2.data.device_token;
  await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: D2, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    name: 'ZZ Back truck ' + stamp, described_as: 'ZZ Back truck ' + stamp, add: false,
    evidence_note: 'Closeout-grace fixture. Not a measurement.' } });

  const [DAY2] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6602, count: 1 });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY2, driver_id: D2, response: 'YES' } });
  const o2 = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', submission_id: 'fdg-' + stamp,
    customer_name: 'ZZ Grace Cust ' + stamp, phone: '(555) 090-' + stamp.slice(-4),
    address: '9 Grace Way, Cumming', service: 'STACKED',
    requested_date: DAY2, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await req('/api/operator/assign', { method: 'POST', body: {
    order_id: o2.data.order_id, driver_id: D2, date: DAY2 } });
  const p2 = await req('/api/operator/plan?date=' + DAY2);
  await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY2, action: 'APPROVE_ALL', plan_id: p2.data.plan_id,
    server_plan_token: p2.data.server_plan_token, input_hash: p2.data.input_hash,
    plan_fingerprint: p2.data.plan_fingerprint, idempotency_key: 'fdg-' + stamp,
    assignments: p2.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  const rr = await req('/api/operator/routes?date=' + DAY2);
  const R2 = ((rr.data && rr.data.routes) || []).find((r) => r.driver_id === D2).id;
  const dd = await req('/api/operator/routes/' + R2);
  const S2 = (dd.data && dd.data.stops) || [];

  let dep2 = await req('/api/driver/readiness', { method: 'POST', token: T2, body: {
    date: DAY2, action: 'DEPART', route_id: R2 } });
  for (const m of ((dep2.data && dep2.data.error && dep2.data.error.missing) || [])) {
    await req('/api/driver/readiness', { method: 'POST', token: T2, body: {
      date: DAY2, item_key: m.key, state: 'CONFIRMED', phase: 'DEPARTURE',
      route_id: R2, write_key: 'fdg-' + stamp + '-' + m.key } });
  }
  await req('/api/driver/readiness', { method: 'POST', token: T2, body: {
    date: DAY2, action: 'DEPART', route_id: R2 } });

  /* Delivered NINE MINUTES AGO: he is on the road home. */
  const recent = new Date(Date.now() - 9 * 60000).toISOString();
  for (const type of ['DELIVERED', 'COMPLETE']) {
    await req('/api/driver/events', { method: 'POST', token: T2, body: {
      route_stop_id: S2[0].id, event_type: type,
      event_id: 'fdg-' + stamp + '-' + type, client_created_at: recent } });
  }

  const t1 = await req('/api/operator/today?date=' + DAY2);
  const cards1 = ((t1.data && t1.data.needs_you) || []).filter((n) =>
    n.type === 'DRIVER_CLOSEOUT_OPEN' && n.driver_id === D2);
  eq('a driver driving back is not on TODAY', cards1.length, 0);

  /* THREE HOURS AGO: the phone went in a pocket and never came out. HSF's
     cash, the shirt and any extra wood are still out there, and now it needs a
     person. */
  const old = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
  await req('/api/driver/events', { method: 'POST', token: T2, body: {
    route_stop_id: S2[0].id, event_type: 'COMPLETE',
    event_id: 'fdg-' + stamp + '-OLD', client_created_at: old } });

  /* The card reads the LAST completion, so this only proves the rule if the
     later timestamp is the one that counts — which is why the recent event was
     written first and this one is older. A MAX() over the two still returns the
     recent one, so the day stays quiet. */
  const t2 = await req('/api/operator/today?date=' + DAY2);
  const cards2 = ((t2.data && t2.data.needs_you) || []).filter((n) =>
    n.type === 'DRIVER_CLOSEOUT_OPEN' && n.driver_id === D2);
  eq('an older duplicate event does not raise the alarm', cards2.length, 0);
}

console.log('\n== but a phone that went in a pocket does reach him ==');
{
  /* A THIRD DRIVER whose ONLY completion is hours old. This is the real
     failure: the last customer was served, the driver drove home, and the app
     was never opened again. Nothing on the server says the day ended, and HSF's
     cash is in a teenager's truck overnight unless somebody asks. */
  const d3 = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Pocketed ' + stamp, phone: '(555) 091-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const D3 = d3.data.driver_id, T3 = d3.data.device_token;
  await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: D3, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    name: 'ZZ Pocket truck ' + stamp, described_as: 'ZZ Pocket truck ' + stamp, add: false,
    evidence_note: 'Closeout-alarm fixture. Not a measurement.' } });

  const [DAY3] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6603, count: 1 });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY3, driver_id: D3, response: 'YES' } });
  const o3 = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', submission_id: 'fdp-' + stamp,
    customer_name: 'ZZ Pocket Cust ' + stamp, phone: '(555) 092-' + stamp.slice(-4),
    address: '11 Pocket Way, Cumming', service: 'STACKED',
    requested_date: DAY3, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await req('/api/operator/assign', { method: 'POST', body: {
    order_id: o3.data.order_id, driver_id: D3, date: DAY3 } });
  const p3 = await req('/api/operator/plan?date=' + DAY3);
  await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY3, action: 'APPROVE_ALL', plan_id: p3.data.plan_id,
    server_plan_token: p3.data.server_plan_token, input_hash: p3.data.input_hash,
    plan_fingerprint: p3.data.plan_fingerprint, idempotency_key: 'fdp-' + stamp,
    assignments: p3.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  const rr3 = await req('/api/operator/routes?date=' + DAY3);
  const R3 = ((rr3.data && rr3.data.routes) || []).find((r) => r.driver_id === D3).id;
  const dd3 = await req('/api/operator/routes/' + R3);
  const S3 = (dd3.data && dd3.data.stops) || [];

  let dep3 = await req('/api/driver/readiness', { method: 'POST', token: T3, body: {
    date: DAY3, action: 'DEPART', route_id: R3 } });
  for (const m of ((dep3.data && dep3.data.error && dep3.data.error.missing) || [])) {
    await req('/api/driver/readiness', { method: 'POST', token: T3, body: {
      date: DAY3, item_key: m.key, state: 'CONFIRMED', phase: 'DEPARTURE',
      route_id: R3, write_key: 'fdp-' + stamp + '-' + m.key } });
  }
  await req('/api/driver/readiness', { method: 'POST', token: T3, body: {
    date: DAY3, action: 'DEPART', route_id: R3 } });

  const longAgo = new Date(Date.now() - 4 * 3600 * 1000).toISOString();
  for (const type of ['DELIVERED', 'COMPLETE']) {
    await req('/api/driver/events', { method: 'POST', token: T3, body: {
      route_stop_id: S3[0].id, event_type: type,
      event_id: 'fdp-' + stamp + '-' + type, client_created_at: longAgo } });
  }

  const ros3 = await req('/api/operator/roster?date=' + DAY3);
  const me3 = ((ros3.data && ros3.data.drivers) || []).find((d) => d.id === D3);
  eq('  he reads as deliveries-done-closeout-open', me3 && me3.work_state,
     'DELIVERIES_DONE_CLOSEOUT_OPEN');

  const t = await req('/api/operator/today?date=' + DAY3);
  /* SHOWN OR COUNTED, NEVER SILENTLY DROPPED. TODAY caps each band at forty
     cards and reports the overflow per band, so on a developer database with a
     year of accumulated fixtures a new card can legitimately be below the line.
     Asserting only on the visible list would make this suite pass or fail on
     how much junk the local database happens to be holding — which is not a
     fact about the product. */
  const shown3 = (t.data && t.data.needs_you) || [];
  const hidden3 = (t.data && t.data.needs_more) || [];
  const pool = shown3.concat(Array.isArray(hidden3) ? hidden3 : []);
  const card = pool.find((n) => n.type === 'DRIVER_CLOSEOUT_OPEN' && n.driver_id === D3);
  /* needs_more is the COUNT of actionable cards below the forty-card line (the approvals band
     sits in needs_you too, so comparing the actionable total with the shown list undercounts). */
  const overflow = Number((t.data && t.data.needs_more) || 0) > 0;
  ok('the card is raised once it has been long enough', !!card || overflow,
     { shown: shown3.length, actionable: t.data && t.data.needs_totals,
       why: me3 && me3.work_why });
  if (!card) {
    console.log('   (below the forty-card cap on this database; the card itself ' +
                'is asserted in full by the fresh-database gate round)');
  }
  if (card) {
    ok('  it names the driver', /ZZ/.test(card.title), card.title);
    ok('  it says deliveries are done and the day is not',
       /DELIVERIES DONE/.test(card.title) && /FINISH DAY STILL OPEN/.test(card.title), card.title);
    ok('  it says what is still out there',
       /cash|shirt|wood/i.test(card.detail), card.detail);
    /* HARLAN SHOULD NOT HAVE TO COMPOSE THIS. The text is built from the facts
       and is ready to send. */
    ok('  and hands him the exact message', /FINISH DAY/.test(card.recommended_action),
       card.recommended_action);
    ok('  which asks rather than accuses',
       !/why|forgot|failed/i.test(card.recommended_action), card.recommended_action);
    /* NOT AN EMERGENCY. A forgotten closeout is worth a text, not a siren. */
    eq('  and it is a WARN, not a CRITICAL', card.severity, 'WARN');
  }

  /* AND IT GOES AWAY WHEN HE CLOSES THE DAY. */
  const closed = await req('/api/driver/day-close', { method: 'POST', token: T3, body: {
    route_id: R3, closed_at: new Date().toISOString(), return_kind: 'BARN',
    return_at: new Date().toISOString(), write_key: 'fdp-close-' + stamp } });
  eq('the driver closes the day', closed.status, 200);
  const after = await req('/api/operator/today?date=' + DAY3);
  const gone = ((after.data && after.data.needs_you) || []).filter((n) =>
    n.type === 'DRIVER_CLOSEOUT_OPEN' && n.driver_id === D3);
  eq('the card disappears', gone.length, 0);
}

console.log('\n== closing the day is what makes it teach us something ==');
{
  /* THE LEARNING LAYER USED TO BE PULL-BASED (5.0H.70). Real evidence sat in
     completion_events all along, but no observation existed until a person
     opened the learning screen with a date — so production had one real
     Saturday and zero observations. Closing the day is the natural boundary:
     every event that day will ever have now exists. */
  const obs = ((await req('/api/operator/export?entity=learning_observations&format=json'))
    .data || {}).rows || [];
  const mine = obs.filter((o) => o.route_id === ROUTE);
  ok('closing the day produced evidence on its own', mine.length > 0, mine.length);

  /* AND IT IS GRADED, NOT SWALLOWED. Every observation carries a quality and a
     reason; nothing real disappears silently. */
  for (const o of mine) {
    ok('  ' + o.metric + ' is graded', ['ELIGIBLE', 'QUARANTINED', 'EXCLUDED'].includes(o.quality),
       { metric: o.metric, quality: o.quality });
    ok('    and says why', !!o.quality_reason || o.quality === 'ELIGIBLE',
       { quality: o.quality, reason: o.quality_reason });
    ok('    and names its source events', !!o.source_event_ids, o.source_event_ids);
  }

  /* IDEMPOTENT. The queued close can arrive twice; the evidence must not
     double. */
  const before = mine.length;
  await req('/api/driver/day-close', { method: 'POST', token: TOKEN, body: {
    route_id: ROUTE, closed_at: RETURN_AT, return_kind: 'BARN', return_at: RETURN_AT,
    stops_total: 2, stops_settled: 2, write_key: WRITE_KEY } });
  const again = (((await req('/api/operator/export?entity=learning_observations&format=json'))
    .data || {}).rows || []).filter((o) => o.route_id === ROUTE);
  eq('  and a replayed close does not double the evidence', again.length, before);

  /* IT STILL LEARNS NOTHING BY ITSELF. No standard may move without a person. */
  const revs = ((await req('/api/operator/export?entity=standards_revisions&format=json'))
    .data || {}).rows || [];
  const auto = revs.filter((r) => /learn|auto|derive/i.test(String(r.created_by || '')));
  eq('  and no standard was auto-applied', auto.length, 0);
}

console.log('\n== a practice route closes nothing ==');
{
  const r = await req('/api/driver/day-close', { method: 'POST', token: TOKEN, body: {
    route_id: 'rte_does_not_exist', return_kind: 'BARN' } });
  eq('an unknown route is not found', r.status, 404);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
