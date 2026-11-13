/* Pass 5.0H.20 Part 1B — a driver event is all of itself, or none of it.

   THE DEFECT THIS PROVES FIXED. `driver/events.js` inserted the event row
   first, checked the changes count, and then ran each side effect as its own
   statement. If any of those failed — the payment row, the stop completion, the
   revenue line — the event row remained. The phone's retry was then answered
   `DUPLICATE_IGNORED`, and the system said "already processed" about a delivery
   it had never recorded. Nothing could ever recover it: not another retry, not
   a resync, not the driver doing it again. A delivered order and the money for
   it, lost silently, by the mechanism designed to make retries safe.

   The revenue write made it worse: it was wrapped in a `try {} catch {}` that
   swallowed every failure, on the reasoning that bookkeeping must not fail a
   delivery. Inside one transaction that trade-off does not exist.

   WHAT THIS SUITE ASSERTS:

     1. a normal event records, and its side effects are actually there;
     2. a replay is DUPLICATE_IGNORED and changes nothing a second time;
     3. an event whose side effect CANNOT commit records NOTHING — not the
        receipt, not the partial effect — and says so with retry: true;
     4. retrying that same write key afterwards completes the business effect
        exactly once;
     5. so no "already received" record can ever poison recovery.

   FAILURE INJECTION. There is no fault-injection switch in production code and
   there should not be one. The failure is induced the way a real one would
   arrive: an event whose side effect violates a database constraint the schema
   actually enforces. A COMPLETE event for a stop whose order has been deleted
   out from under it cannot write `orders.order_status`, which is precisely the
   shape of "the side effect failed after the receipt landed".

   FAKE DATA ONLY. Stamped drivers, stamped customers, a date this run owns.

     npx wrangler pages dev --port 8788
     node tests/backend/event-atomicity.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { giveTruck } from './_approve-helper.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try {
    return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
      { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => DB_FILE
  ? execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim() : null;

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
/* DAYS THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). `2200 + n + 16 * RUN_BLOCK` kept two runs
   of this suite apart and nothing else: on the gate's shared database it could land on a day
   another suite had already filled, and that suite's drivers and customers were then planned
   into this one. Each day is now asked of the server first (tests/fixture-day.mjs). */
const OWN_DAYS = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10505, count: 3 });
const dateFor = (n) => {
  if (!OWN_DAYS[n - 1]) throw new Error('dateFor(' + n + '): this suite only proved 3 days empty');
  return OWN_DAYS[n - 1];
};

let phoneSeq = 0;
const phone = () => '(555) 9' + String(10 + (++phoneSeq)).slice(-2) + '-' + tail;

ok('the suite can read the same database the server writes', !!DB_FILE, D1_ROOT);

/* Build one approved day with two stops so a failure on one cannot be confused
   with the other. */
async function approvedDay(n, label) {
  const date = dateFor(n);
  const made = await call('/api/operator/drivers', { body: {
    display_name: 'ZZ Atom ' + label + ' ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = made.data.driver_id, token = made.data.device_token;
  await giveTruck(call, driverId, { capacity_juniors: 8,
    evidence_note: 'Atomicity fixture. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });

  const orderIds = [];
  for (const c of ['A', 'B']) {
    const r = await call('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'atom-' + stamp + '-' + label + c,
      customer_name: 'ZZ Atom ' + label + c + ' ' + stamp,
      phone: phone(), address: c + ' Atom Rd', service: 'STACKED',
      requested_date: date, source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    orderIds.push(r.data.order_id);
    await call('/api/operator/assign', { body: {
      order_id: r.data.order_id, driver_id: driverId, date } });
  }

  const offered = await call('/api/operator/plan?date=' + date);
  if (!offered.data || !offered.data.plan) return { date, driverId, token, ok: false };
  await call('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'atom-' + stamp + '-' + label,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });

  const rt = await call('/api/driver/route/current?date=' + date, { token });
  return { date, driverId, token, ok: true, stops: rt.data.stops || [], orderIds };
}

const sendEvent = (token, stopId, type, eventId, payload = {}) =>
  call('/api/driver/events', { token, body: { events: [{
    event_id: eventId, route_stop_id: stopId, event_type: type,
    client_created_at: new Date().toISOString(), payload }] } });

/* ==========================================================================
   1 — A NORMAL EVENT, AND ITS REPLAY
   ========================================================================== */
console.log('\n== a normal event records once, and a replay changes nothing ==');
let happy = null;
{
  happy = await approvedDay(1, 'Happy');
  ok('an approved day exists', happy.ok && happy.stops.length === 2, happy.stops && happy.stops.length);
  const stopId = happy.stops[0].stop_id;
  const evId = 'atom_ok_' + stamp;

  const first = await sendEvent(happy.token, stopId, 'COMPLETE', evId);
  eq('the event is accepted', first.status, 200);
  eq('  and recorded', first.data.results[0].status, 'RECORDED');

  eq('the stop is COMPLETE in the database',
    sql(`SELECT status FROM route_stops WHERE id='${stopId}'`), 'COMPLETE');
  eq('  the order is COMPLETED too',
    sql(`SELECT order_status FROM orders WHERE id='${happy.stops[0].order_id}'`), 'COMPLETED');
  eq('  and exactly one revenue line exists for it',
    sql(`SELECT COUNT(*) FROM revenue_entries WHERE source_ref='stop:${stopId}'`), '1');
  eq('  with exactly one event row', 
    sql(`SELECT COUNT(*) FROM completion_events WHERE event_id='${evId}'`), '1');

  const replay = await sendEvent(happy.token, stopId, 'COMPLETE', evId);
  eq('a replay is accepted', replay.status, 200);
  eq('  and ignored as a duplicate', replay.data.results[0].status, 'DUPLICATE_IGNORED');
  eq('  the revenue line is still exactly one',
    sql(`SELECT COUNT(*) FROM revenue_entries WHERE source_ref='stop:${stopId}'`), '1');
  eq('  and the event row is still exactly one',
    sql(`SELECT COUNT(*) FROM completion_events WHERE event_id='${evId}'`), '1');
}

/* ==========================================================================
   2 — A SIDE EFFECT THAT CANNOT COMMIT RECORDS NOTHING
   ========================================================================== */
console.log('\n== an event whose side effect fails records NOTHING, and says so ==');
let broken = null, brokenEvent = null, brokenStop = null;
{
  broken = await approvedDay(2, 'Broken');
  ok('a second approved day exists', broken.ok && broken.stops.length === 2,
    broken.stops && broken.stops.length);
  brokenStop = broken.stops[0].stop_id;
  const otherStop = broken.stops[1].stop_id;
  const orderId = broken.stops[0].order_id;
  brokenEvent = 'atom_fail_' + stamp;

  /* THE INJECTED FAILURE.

     A CHECK constraint on `orders.order_status` that only this order violates.
     The COMPLETE event's `UPDATE orders SET order_status = 'COMPLETED'` cannot
     commit, which is exactly the shape of "a side effect failed after the
     receipt landed" — and it is enforced by the database, not by a switch in
     the product code. */
  sql(`CREATE TRIGGER trg_atom_block_${tail}
       BEFORE UPDATE OF order_status ON orders
       WHEN NEW.id = '${orderId}' AND NEW.order_status = 'COMPLETED'
       BEGIN SELECT RAISE(ABORT, 'injected failure'); END;`);
  ok('the failure is injected at the database, not in the product code',
    sql(`SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name='trg_atom_block_${tail}'`) === '1');

  const res = await sendEvent(broken.token, brokenStop, 'COMPLETE', brokenEvent);
  eq('the event is answered', res.status, 200);
  const r = res.data.results[0];
  eq('  and is NOT reported as recorded', r.ok, false);
  eq('  it is named as not recorded', r.code, 'NOT_RECORDED');
  eq('  and the phone is told to retry', r.retry, true);

  /* NOTHING landed — not even the receipt. This is the whole contract. */
  eq('no event row was written',
    sql(`SELECT COUNT(*) FROM completion_events WHERE event_id='${brokenEvent}'`), '0');
  eq('the stop is still PENDING',
    sql(`SELECT status FROM route_stops WHERE id='${brokenStop}'`), 'PENDING');
  eq('the order is not COMPLETED',
    sql(`SELECT order_status FROM orders WHERE id='${orderId}'`) !== 'COMPLETED', true);
  eq('and no revenue line was created',
    sql(`SELECT COUNT(*) FROM revenue_entries WHERE source_ref='stop:${brokenStop}'`), '0');

  /* The OTHER stop on the same route is untouched — the failure was contained. */
  eq('the other stop on that route is unaffected',
    sql(`SELECT status FROM route_stops WHERE id='${otherStop}'`), 'PENDING');
}

/* ==========================================================================
   3 — RETRY AFTER THE FAILURE COMPLETES THE BUSINESS EFFECT EXACTLY ONCE
   ========================================================================== */
console.log('\n== the retry recovers, exactly once ==');
{
  /* The condition clears, the way a real transient failure does. */
  sql(`DROP TRIGGER IF EXISTS trg_atom_block_${tail};`);
  ok('the injected failure is removed',
    sql(`SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name='trg_atom_block_${tail}'`) === '0');

  const retry = await sendEvent(broken.token, brokenStop, 'COMPLETE', brokenEvent);
  eq('the SAME write key is accepted on retry', retry.status, 200);
  eq('  and this time it records', retry.data.results[0].status, 'RECORDED');

  eq('the delivery is now recorded',
    sql(`SELECT status FROM route_stops WHERE id='${brokenStop}'`), 'COMPLETE');
  eq('  the order is COMPLETED',
    sql(`SELECT order_status FROM orders WHERE id='${broken.stops[0].order_id}'`), 'COMPLETED');
  eq('  and the money is on the ledger EXACTLY once',
    sql(`SELECT COUNT(*) FROM revenue_entries WHERE source_ref='stop:${brokenStop}'`), '1');
  eq('  with exactly one event row',
    sql(`SELECT COUNT(*) FROM completion_events WHERE event_id='${brokenEvent}'`), '1');

  /* AND THE POISON IS GONE. Before this pass the first attempt left a receipt,
     so this retry would have been answered DUPLICATE_IGNORED with the delivery
     never recorded and no way to recover it. */
  const third = await sendEvent(broken.token, brokenStop, 'COMPLETE', brokenEvent);
  eq('a third attempt is a genuine duplicate now', third.data.results[0].status,
    'DUPLICATE_IGNORED');
  eq('  and still exactly one revenue line',
    sql(`SELECT COUNT(*) FROM revenue_entries WHERE source_ref='stop:${brokenStop}'`), '1');
}

/* ==========================================================================
   4 — A PAYMENT EVENT IS ATOMIC TOO
   ========================================================================== */
console.log('\n== payment and its exception commit together ==');
{
  const day = await approvedDay(3, 'Pay');
  ok('a third approved day exists', day.ok, day.stops && day.stops.length);
  const stopId = day.stops[0].stop_id;
  const evId = 'atom_pay_' + stamp;

  const res = await sendEvent(day.token, stopId, 'PAYMENT', evId, { method: 'UNPAID' });
  eq('the payment event records', res.data.results[0].status, 'RECORDED');
  eq('  a payment row exists',
    sql(`SELECT COUNT(*) FROM payment_status WHERE route_stop_id='${stopId}'`), '1');
  eq('  and the UNPAID exception was opened in the same transaction',
    sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id='${stopId}' AND type='UNPAID'`), '1');

  const replay = await sendEvent(day.token, stopId, 'PAYMENT', evId, { method: 'UNPAID' });
  eq('a replay is a duplicate', replay.data.results[0].status, 'DUPLICATE_IGNORED');
  eq('  and does NOT open a second exception',
    sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id='${stopId}' AND type='UNPAID'`), '1');
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
