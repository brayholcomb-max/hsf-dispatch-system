/* Pass 5.0H.21 Part 1 — cancelling is not working, and it is not deleting.

   THE STATE THIS PROVES FIXED. Cancelling an order set `orders.order_status`
   and nothing else. Measured before the change, on a real approved day:

     * the driver's phone still listed the cancelled customer;
     * the driver could COMPLETE them — recorded successfully, creating a
       revenue line for somebody who had called off;
     * the truck still carried their junior-equivalents in every capacity and
       reload calculation.

   And the 0028 delete guard inferred "worked" from `status != 'PENDING'`, so
   the moment anything moved a stop out of PENDING it became undeletable — which
   is how a cancelled stop could block a re-plan of the rest of the day.

   THE STATES, KEPT SEPARATE:

     PENDING    nobody has touched it
     CANCELED   called off before the work happened — history, not work
     COMPLETE   delivered

   "Worked" is decided by what actually happened, never by "not PENDING".

   FAKE DATA ONLY. Stamped drivers, stamped customers, dates this run owns.

     npx wrangler pages dev --port 8788
     node tests/backend/cancellation.test.mjs */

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
/* Same, but returns what sqlite3 SAID when it refused, instead of throwing.
   A trigger firing is the expected result in some of these checks. */
const sqlRaw = (q) => {
  try { return execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (e) { return String((e && (e.stderr || e.message)) || 'refused'); }
};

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
/* DAYS THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). `6400 + n + 16 * RUN_BLOCK` kept two runs
   of this suite apart and nothing else: on the gate's shared database it could land on a day
   another suite had already filled, and that suite's drivers and customers were then planned
   into this one. Each day is now asked of the server first (tests/fixture-day.mjs). */
const OWN_DAYS = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10503, count: 7 });
const dateFor = (n) => {
  if (!OWN_DAYS[n - 1]) throw new Error('dateFor(' + n + '): this suite only proved 7 days empty');
  return OWN_DAYS[n - 1];
};

let phoneSeq = 0;
const phone = () => '(555) 7' + String(10 + (++phoneSeq)).slice(-2) + '-' + tail;

ok('the suite can read the database the server writes', !!DB_FILE, D1_ROOT);

/* A day with two customers, so "the other one is untouched" is a real claim. */
async function approvedDay(n, label, opts = {}) {
  const date = dateFor(n);
  const made = await call('/api/operator/drivers', { body: {
    display_name: 'ZZ Cx ' + label + ' ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = made.data.driver_id, token = made.data.device_token;
  await giveTruck(call, driverId, { capacity_juniors: 12,
    evidence_note: 'Cancellation fixture. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });

  const orderIds = [];
  for (const c of ['A', 'B']) {
    const r = await call('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'cx-' + stamp + '-' + label + c,
      customer_name: 'ZZ Cx ' + label + c + ' ' + stamp,
      phone: phone(), address: c + ' Cx Rd', service: 'STACKED',
      requested_date: date, source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    orderIds.push(r.data.order_id);
    await call('/api/operator/assign', { body: {
      order_id: r.data.order_id, driver_id: driverId, date } });
  }

  if (opts.draftOnly) return { date, driverId, token, orderIds, approved: false };

  const offered = await call('/api/operator/plan?date=' + date);
  if (!offered.data || !offered.data.plan || !offered.data.plan_fingerprint) {
    return { date, driverId, token, orderIds, approved: false };
  }
  await call('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'cx-' + stamp + '-' + label,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });

  const rt = await call('/api/driver/route/current?date=' + date, { token });
  return { date, driverId, token, orderIds, approved: true, stops: rt.data.stops || [] };
}

const cancel = (orderId, reason) => call('/api/operator/orders/' + orderId,
  { method: 'PATCH', body: { order_status: 'CANCELED', correction_reason: reason } });

/* ==========================================================================
   A — ASSIGNED BUT UNTOUCHED
   ========================================================================== */
console.log('\n== A: cancelled before any work ==');
let caseA = null;
{
  caseA = await approvedDay(1, 'Untouched');
  ok('an approved day with two customers exists', caseA.approved && caseA.stops.length === 2,
    caseA.stops && caseA.stops.length);
  const doomed = caseA.stops[0];
  const survivor = caseA.stops[1];

  const boardBefore = await call('/api/operator/assignment-board?date=' + caseA.date);
  const rowBefore = (boardBefore.data.drivers || []).find((d) => d.driver_id === caseA.driverId);
  eq('the truck is carrying both', rowBefore && rowBefore.assigned_stops, 2);

  const res = await cancel(doomed.order_id, 'Customer called and cancelled');
  eq('the cancellation is accepted', res.status, 200);

  /* THE STOP IS CANCELLED, NOT DELETED. */
  eq('the stop is marked CANCELED', sql(
    `SELECT status FROM route_stops WHERE id='${doomed.stop_id}'`), 'CANCELED');
  ok('  with when it happened', !!sql(
    `SELECT canceled_at FROM route_stops WHERE id='${doomed.stop_id}'`));
  ok('  and why, in the Operator\'s words', /called and cancelled/.test(sql(
    `SELECT canceled_reason FROM route_stops WHERE id='${doomed.stop_id}'`)));
  eq('  and the row still exists as history', sql(
    `SELECT COUNT(*) FROM route_stops WHERE id='${doomed.stop_id}'`), '1');

  /* THE DRIVER NO LONGER HAS THEM. */
  const rt = await call('/api/driver/route/current?date=' + caseA.date, { token: caseA.token });
  const stops = rt.data.stops || [];
  eq('the driver now has one stop', stops.length, 1);
  ok('  and it is the other customer', stops[0].order_id === survivor.order_id, stops[0].order_id);
  eq('  the route says how many were cancelled', rt.data.route.canceled_stops, 1);
  ok('  in words that tell the driver not to deliver',
    /do not deliver/i.test(rt.data.route.canceled_note || ''), rt.data.route.canceled_note);

  /* NO CAPACITY, NO RELOAD DEMAND, NO REVENUE. */
  const board = await call('/api/operator/assignment-board?date=' + caseA.date);
  const row = (board.data.drivers || []).find((d) => d.driver_id === caseA.driverId);
  eq('the truck is no longer carrying them', row && row.assigned_stops, 1);
  ok('  and their junior-equivalents are gone from the load',
    Number(row.assigned_je) < Number(rowBefore.assigned_je), 
    { before: rowBefore.assigned_je, after: row.assigned_je });

  const econ = await call('/api/operator/day-economics?date=' + caseA.date);
  const inRevenue = JSON.stringify(econ.data).indexOf(doomed.order_id) !== -1;
  ok('the cancelled order is not counted as scheduled revenue',
    econ.data.revenue.order_count === 1, econ.data.revenue.order_count);
  ok('  nor sitting in the at-risk list', !inRevenue || econ.data.revenue.at_risk_cents === 0,
    { at_risk: econ.data.revenue.at_risk_display });

  /* NO COMPLETION IS POSSIBLE. */
  const ev = await call('/api/driver/events', { token: caseA.token, body: { events: [{
    event_id: 'cx_a_' + stamp, route_stop_id: doomed.stop_id, event_type: 'COMPLETE',
    client_created_at: new Date().toISOString(), payload: {} }] } });
  eq('a completion for a cancelled stop is refused', ev.data.results[0].ok, false);
  eq('  by name', ev.data.results[0].code, 'STOP_CANCELED');
  ok('  telling the driver why', /cancelled/i.test(ev.data.results[0].message || ''),
    ev.data.results[0].message);
  eq('  and it is NOT a retry — nothing will make this work',
    ev.data.results[0].retry, false);
  eq('  the stop is still CANCELED', sql(
    `SELECT status FROM route_stops WHERE id='${doomed.stop_id}'`), 'CANCELED');
  eq('  and no revenue line was created', sql(
    `SELECT COUNT(*) FROM revenue_entries WHERE source_ref='stop:${doomed.stop_id}'`), '0');
}

/* ==========================================================================
   B — A STALE PHONE CANNOT RESURRECT IT
   ========================================================================== */
console.log('\n== B: an offline replay cannot deliver a cancelled customer ==');
{
  const doomed = caseA.stops[0];
  /* The phone queued this before the cancellation and flushes it now. Same
     write key replayed twice, the way an outbox actually behaves. */
  for (const attempt of [1, 2]) {
    const ev = await call('/api/driver/events', { token: caseA.token, body: { events: [{
      event_id: 'cx_replay_' + stamp, route_stop_id: doomed.stop_id,
      event_type: 'COMPLETE', client_created_at: new Date(stamp - 60000).toISOString(),
      payload: {} }] } });
    eq('replay ' + attempt + ' is refused', ev.data.results[0].ok, false);
    eq('  as STOP_CANCELED', ev.data.results[0].code, 'STOP_CANCELED');
  }
  eq('no event row was ever written for it', sql(
    `SELECT COUNT(*) FROM completion_events WHERE event_id='cx_replay_${stamp}'`), '0');
  eq('the stop never became COMPLETE', sql(
    `SELECT status FROM route_stops WHERE id='${doomed.stop_id}'`), 'CANCELED');

  /* AND THE DATABASE ITSELF REFUSES, in case a read and a cancellation cross. */
  let raced = '';
  try {
    sql(`UPDATE route_stops SET status='COMPLETE' WHERE id='${doomed.stop_id}'`);
  } catch (e) { raced = String(e.message || e); }
  ok('a direct write to COMPLETE is refused by the database',
    /canceled and cannot be completed/i.test(raced), raced.slice(0, 120));
  let revived = '';
  try {
    sql(`UPDATE route_stops SET status='PENDING' WHERE id='${doomed.stop_id}'`);
  } catch (e) { revived = String(e.message || e); }
  ok('  and it cannot be quietly put back on the route',
    /canceled/i.test(revived), revived.slice(0, 120));
}

/* ==========================================================================
   C — WORK ALREADY DONE IS NOT ERASED BY A CANCELLATION
   ========================================================================== */
console.log('\n== C: a delivered customer is not un-delivered ==');
{
  const day = await approvedDay(2, 'Done');
  ok('an approved day exists', day.approved && day.stops.length === 2, day.stops && day.stops.length);
  const delivered = day.stops[0];

  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'cx_done_' + stamp, route_stop_id: delivered.stop_id,
    event_type: 'COMPLETE', client_created_at: new Date().toISOString(), payload: {} }] } });
  eq('the stop is delivered', sql(
    `SELECT status FROM route_stops WHERE id='${delivered.stop_id}'`), 'COMPLETE');
  const ledgerBefore = sql(
    `SELECT amount_cents FROM revenue_entries WHERE source_ref='stop:${delivered.stop_id}'`);
  ok('and it is on the ledger', ledgerBefore !== '', ledgerBefore);

  /* Cancelling the ORDER afterwards must not rewrite what happened. */
  const res = await cancel(delivered.order_id, 'Cancelled after the fact');
  ok('the order can be marked cancelled', res.status === 200, res.status);
  eq('but the delivered stop is STILL COMPLETE', sql(
    `SELECT status FROM route_stops WHERE id='${delivered.stop_id}'`), 'COMPLETE');
  eq('  and the ledger line is untouched', sql(
    `SELECT amount_cents FROM revenue_entries WHERE source_ref='stop:${delivered.stop_id}'`),
    ledgerBefore);
  ok('  because unwinding a delivery is an explicit adjustment, not a status edit', true ===
    (sql(`SELECT status FROM route_stops WHERE id='${delivered.stop_id}'`) === 'COMPLETE'));
}

/* ==========================================================================
   D — A CANCELLED STOP DOES NOT BLOCK RE-PLANNING THE REST OF THE DAY
   ========================================================================== */
console.log('\n== D: the day can still be re-planned around it ==');
{
  const day = await approvedDay(3, 'Replan', { draftOnly: true });
  const doomed = day.orderIds[0];
  await cancel(doomed, 'Called off before approval');

  /* 0028 refused to delete any stop that was not PENDING. A cancelled stop was
     therefore undeletable, and a re-plan of the remaining day could not
     proceed. Deleting it must now be possible — it is not work. */
  const stopId = sql(`SELECT id FROM route_stops WHERE order_id='${doomed}' LIMIT 1`);
  ok('the cancelled stop exists', !!stopId, stopId);
  let blocked = '';
  try { sql(`DELETE FROM route_stops WHERE id='${stopId}'`); }
  catch (e) { blocked = String(e.message || e); }
  eq('a cancelled stop CAN be removed when the day is re-planned', blocked, '');

  /* But a stop somebody actually worked still cannot be. */
  const worked = await approvedDay(4, 'Worked');
  if (worked.approved && worked.stops.length) {
    const s = worked.stops[0];
    await call('/api/driver/events', { token: worked.token, body: { events: [{
      event_id: 'cx_parked_' + stamp, route_stop_id: s.stop_id, event_type: 'PARKED',
      client_created_at: new Date().toISOString(), payload: {} }] } });
    let refused = '';
    try { sql(`DELETE FROM route_stops WHERE id='${s.stop_id}'`); }
    catch (e) { refused = String(e.message || e); }
    ok('a stop the driver has actually worked still cannot be removed',
      /already been worked on/i.test(refused), refused.slice(0, 120));
  }
}

/* ==========================================================================
   E — CANCEL THEN REBOOK
   ========================================================================== */
console.log('\n== E: rebooking is a new order, not a revived one ==');
{
  const day = await approvedDay(5, 'Rebook');
  ok('an approved day exists', day.approved, day);
  const doomed = day.stops[0];
  await cancel(doomed.order_id, 'Cancelled, will rebook');

  const rebooked = await call('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'cx-rebook-' + stamp,
    customer_name: 'ZZ Cx Rebooked ' + stamp,
    phone: phone(), address: 'Rebook Rd', service: 'STACKED',
    requested_date: day.date, source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const newId = rebooked.data.order_id;
  ok('the rebooking is a new order', !!newId && newId !== doomed.order_id,
    { old: doomed.order_id, new: newId });

  eq('  it has no stop of its own yet', sql(
    `SELECT COUNT(*) FROM route_stops WHERE order_id='${newId}'`), '0');
  eq('  the cancelled stop is still cancelled', sql(
    `SELECT status FROM route_stops WHERE id='${doomed.stop_id}'`), 'CANCELED');
  eq('  and carries no finalized amount for the new booking', sql(
    `SELECT COUNT(*) FROM revenue_entries WHERE source_ref='stop:${doomed.stop_id}'`), '0');

  /* The original driver's day is already APPROVED, and assigning onto an
     approved route is correctly refused — a sent day changes through the
     whole-day replan. So the rebooking goes to a driver whose day is still a
     draft, which is what an Operator would actually do. */
  const refused = await call('/api/operator/assign', { body: {
    order_id: newId, driver_id: day.driverId, date: day.date } });
  ok('a rebooking cannot be pushed onto an already-approved day',
    refused.status >= 400 && /approved/i.test(JSON.stringify(refused.data)),
    { status: refused.status });

  const second = await call('/api/operator/drivers', { body: {
    display_name: 'ZZ Cx Rebook Taker ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  await giveTruck(call, second.data.driver_id, { capacity_juniors: 8,
    evidence_note: 'Cancellation fixture. Not a real measurement.' });
  await call('/api/operator/availability', { body: {
    date: day.date, driver_id: second.data.driver_id, response: 'YES' } });
  await call('/api/operator/assign', { body: {
    order_id: newId, driver_id: second.data.driver_id, date: day.date } });

  const freshStop = sql(`SELECT id FROM route_stops WHERE order_id='${newId}' LIMIT 1`);
  ok('assigning the rebooking creates a NEW stop', !!freshStop && freshStop !== doomed.stop_id,
    { old: doomed.stop_id, new: freshStop });
  eq('  with no old payment state attached', sql(
    `SELECT COUNT(*) FROM payment_status WHERE route_stop_id='${freshStop}'`), '0');
  eq('  and no old completion evidence', sql(
    `SELECT COUNT(*) FROM completion_events WHERE route_stop_id='${freshStop}'`), '0');
}

/* ==========================================================================
   F — A CANCELLATION CANNOT BE UNDONE BY EDITING IT

   Rebooking (E) is the supported path. This is the path an Operator would try
   first: open the canceled order, set it back to CONFIRMED, and expect it to
   reappear in the day. If that worked, it would produce an order that reads as
   live while no driver is scheduled to deliver it — the route was re-planned
   around the gap the moment it was canceled.
   ========================================================================== */
console.log('\n== F: a canceled order cannot be reopened ==');
{
  const day = await approvedDay(6, 'Reopen', { draftOnly: true });
  const orderId = day.orderIds[0];
  await cancel(orderId, 'Customer called it off');
  eq('the order is canceled', sql(
    `SELECT order_status FROM orders WHERE id='${orderId}'`), 'CANCELED');

  /* The plain attempt: no correction reason, straight status change. */
  const plain = await call('/api/operator/orders/' + orderId, {
    method: 'PATCH', body: { order_status: 'CONFIRMED' } });
  ok('reopening it is refused', plain.status >= 400, { status: plain.status });

  /* The determined attempt: with a correction reason, which is the door that
     legitimately exists for fixing a canceled record's details. */
  const forced = await call('/api/operator/orders/' + orderId, {
    method: 'PATCH', body: { order_status: 'CONFIRMED',
      correction_reason: 'Customer changed their mind' } });
  ok('  and still refused when a correction reason is given',
    forced.status >= 400, { status: forced.status });
  ok('  in a sentence that names booking a new order instead',
    /new order/i.test(JSON.stringify(forced.data)), forced.data);
  ok('  without a raw database error reaching the screen',
    !/RAISE|ABORT|SQLITE|constraint/i.test(JSON.stringify(forced.data)), forced.data);

  eq('  the order is still canceled afterwards', sql(
    `SELECT order_status FROM orders WHERE id='${orderId}'`), 'CANCELED');

  /* Correcting the record itself is still allowed — the refusal is about
     revival, not about touching a canceled order at all. */
  const fixed = await call('/api/operator/orders/' + orderId, {
    method: 'PATCH', body: { notes: 'Called off by voicemail, not by text',
      correction_reason: 'Recording how the cancellation actually came in' } });
  ok('  but the record can still be corrected', fixed.status < 400, fixed.data);

  /* And the database refuses it even with the endpoint bypassed entirely. */
  if (DB_FILE) {
    const direct = sqlRaw(
      `UPDATE orders SET order_status='CONFIRMED' WHERE id='${orderId}'`);
    ok('  the database refuses it too, with no endpoint involved',
      /canceled|abort/i.test(direct), direct.slice(0, 120));
    eq('  leaving it canceled', sql(
      `SELECT order_status FROM orders WHERE id='${orderId}'`), 'CANCELED');
  }
}

/* ==========================================================================
   G — THE CANCELLATION THAT ARRIVES MID-FLIGHT

   The endpoint reads the stop, then writes its batch. A cancellation committing
   between those two moments is refused by the 0029/0031 triggers — correctly —
   but the phone was told NOT_RECORDED, retry: true. A truck with no signal
   would then re-send that COMPLETE forever, failing every time, with the driver
   given no reason. Same fact as the read-path check, so it must get the same
   terminal answer. (Codex audit, 5.0H.21.)
   ========================================================================== */
console.log('\n== a cancellation landing mid-flight is terminal, not a retry ==');
{
  const day = await approvedDay(7, 'Race');
  ok('an approved day exists', day.approved, day);
  const doomed = day.stops[0];

  /* The completion starts, and pauses inside the endpoint between reading the
     stop and writing the batch. */
  const completing = fetch(API + '/api/driver/events', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + day.token, 'Content-Type': 'application/json',
               'X-HSF-Test-Pause-Ms': '3000' },
    body: JSON.stringify({ events: [{
      event_id: 'cx_race_' + stamp, route_stop_id: doomed.stop_id,
      event_type: 'COMPLETE', client_created_at: new Date().toISOString(),
      payload: {} }] } )
  });

  /* The cancellation lands IN that gap. */
  await new Promise((r) => setTimeout(r, 800));
  await cancel(doomed.order_id, 'Called off while the driver was reporting');
  eq('the stop was cancelled mid-flight', sql(
    `SELECT status FROM route_stops WHERE id='${doomed.stop_id}'`), 'CANCELED');

  const res = await completing;
  const body = await res.json().catch(() => null);
  const verdict = ((body && body.results) || [])[0] || {};

  eq('the completion is refused', verdict.ok, false);
  eq('  named as a cancellation, not a generic failure', verdict.code, 'STOP_CANCELED');
  eq('  and the phone is told NOT to retry', verdict.retry, false);
  ok('  in words the driver can act on',
    /no longer on your route|do not deliver/i.test(String(verdict.message || '')),
    verdict.message);

  eq('no completion was recorded', sql(
    `SELECT COUNT(*) FROM completion_events
      WHERE route_stop_id='${doomed.stop_id}' AND event_type='COMPLETE'`), '0');
  eq('  and the stop is still cancelled, not complete', sql(
    `SELECT status FROM route_stops WHERE id='${doomed.stop_id}'`), 'CANCELED');
  eq('  and no revenue was created', sql(
    `SELECT COUNT(*) FROM revenue_entries WHERE route_stop_id='${doomed.stop_id}'`), '0');
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
