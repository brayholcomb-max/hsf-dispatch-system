/* A DELIVERED STOP WHOSE FINISH NEVER REACHED HSF (driver-close-1, 2026-11-14).
 *
 * WHAT HAPPENED. Saturday 11/14 two stops (Bowman's and Sawyer's, each the last of a load before a reload) had every fact on the server (PARKED,
 * DELIVERED, the stack photo, the cash and the tip, the thank-you sent) except the COMPLETE that one FINISH STOP tap
 * sends. The server rightly refused both days' close ("One stop is still open"), the phone said "Day closed" anyway,
 * and the office had no button that could finish a stop. Old days stayed open the same way: Bowman's and Barrett's 11/7
 * routes carry a stop the driver answered through late closeout on 11/8 and 11/10, and late closeout never set the
 * stop's status, so those days can never close.
 *
 * THE THREE HONEST WAYS A STOP IS NOW FINISHED AFTER THE FACT, and the one rule they share:
 *
 *   the driver, from the refused close   "Did you deliver the customer? DELIVERED" sends the missing COMPLETE through
 *                                         the phone's ordinary outbox, id `late-COMPLETE-<stop>` (driver-shared.mjs)
 *   the driver, from late closeout       "Yes, they got the wood" writes `late-<stop>-COMPLETE` beside its DELIVERED
 *   the office                           "Driver says delivered" writes `office-COMPLETE-<stop>` (operator/office-complete.js)
 *
 * NONE OF THEM IS A MEASUREMENT. Nobody watched the stop finish: the driver is remembering it, or the office is taking
 * his word. So an event whose id starts `late-` or `office-` carries no observed time, and every reader that turns
 * taps into minutes (learning's SERVICE_MINUTES, plan-actuals, driver-stats and the scorecard it feeds) skips it. A
 * PARKED at 2:31 PM and an office COMPLETE at 6:10 PM must never become "a Junior took 3 hours 39 minutes".
 *
 * THE STOP STILL COUNTS AS DELIVERED: the status is COMPLETE, the order completes when nothing else of it is still to
 * do, an unsettled long-distance fee is waived exactly as an ordinary delivery waives it, and the revenue ledger books
 * the line (money-truth convergeLedger reads the COMPLETE event). */

import { deliveredFeeSettleStatements } from './delivered-fee-settle.mjs';

/* Ids of completions nobody timed. */
export const UNTIMED_EVENT_PREFIXES = Object.freeze(['late-', 'office-']);

/* Was this event a contemporaneous tap, so its time may be measured? */
export function timingObserved(eventId) {
  const id = String(eventId || '');
  return !UNTIMED_EVENT_PREFIXES.some((p) => id.startsWith(p));
}

/* The same rule in SQL, for a reader that filters in its query. `col` is the event_id column expression. */
export function timedEventSql(col = 'event_id') {
  return '(' + UNTIMED_EVENT_PREFIXES.map((p) => col + " NOT LIKE '" + p + "%'").join(' AND ') + ')';
}

/* The statements that finish one delivered stop: the COMPLETE event (only when the stop has none), the stop, the order
   (only when no other live stop of it is still to do, as events.js COMPLETE) and the fee waiver. The caller adds its
   audit row to the same batch. A CANCELED stop is never touched (0029 refuses it anyway). */
export function settleDeliveredStatements(db, { stopId, orderId, eventId, payload, clientAt = null, ts }) {
  return [
    db.prepare(
      `INSERT INTO completion_events
         (event_id, route_stop_id, event_type, event_payload_json, client_created_at, server_received_at)
       SELECT ?, ?, 'COMPLETE', ?, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM completion_events WHERE route_stop_id = ? AND event_type = 'COMPLETE')
          AND EXISTS (SELECT 1 FROM route_stops WHERE id = ? AND status <> 'CANCELED')`
    ).bind(eventId, stopId, JSON.stringify(payload || {}), clientAt, ts, stopId, stopId),
    db.prepare(
      `UPDATE route_stops SET status = 'COMPLETE', updated_at = ?
        WHERE id = ? AND status NOT IN ('COMPLETE', 'CANCELED')`
    ).bind(ts, stopId),
    db.prepare(
      `UPDATE orders SET order_status = 'COMPLETED', updated_at = ?
        WHERE id = ? AND order_status NOT IN ('COMPLETED', 'CANCELED')
          AND NOT EXISTS (
            SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id
             WHERE s.order_id = ? AND s.id != ? AND s.status = 'PENDING' AND r.status != 'CANCELED')`
    ).bind(ts, orderId, orderId, stopId),
    ...deliveredFeeSettleStatements(db, orderId, { ts })
  ];
}

/* CAN THE OFFICE TAKE THE DRIVER'S WORD FOR IT? Only when HSF already holds the delivery, the payment and the after
   photo (a PHOTO event of any kind, including a skip with its reason, or a stack photo that reached HSF). Anything less
   is a question for the driver and the customer, not a button (unfinished-stops.mjs: never decide a delivery
   happened). Returns { ok, missing: ['DELIVERED'|'PAYMENT'|'PHOTO'], status }. */
export async function officeCompleteCheck(db, stopId) {
  const stop = await db.prepare(`SELECT id, status FROM route_stops WHERE id = ?`).bind(stopId).first();
  if (!stop) return { ok: false, missing: [], status: null };
  const { results: evs = [] } = await db.prepare(
    `SELECT DISTINCT event_type FROM completion_events
      WHERE route_stop_id = ? AND event_type IN ('DELIVERED', 'PAYMENT', 'PHOTO')`).bind(stopId).all();
  const have = new Set(evs.map((e) => e.event_type));
  if (!have.has('PHOTO')) {
    const ph = await db.prepare(`SELECT 1 AS x FROM photo_assets WHERE route_stop_id = ? LIMIT 1`)
      .bind(stopId).first().catch(() => null);
    if (ph) have.add('PHOTO');
  }
  const missing = ['DELIVERED', 'PAYMENT', 'PHOTO'].filter((t) => !have.has(t));
  const status = String(stop.status || '').toUpperCase();
  return { ok: !missing.length && status !== 'COMPLETE' && status !== 'CANCELED', missing, status };
}

/* The words for what is missing, for the office. */
export function missingWords(missing) {
  const w = { DELIVERED: 'the delivery', PAYMENT: 'the payment', PHOTO: 'the after photo' };
  const list = (missing || []).map((m) => w[m] || m.toLowerCase());
  if (list.length <= 1) return list.join('');
  return list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];
}

/* LATE CLOSEOUT SETTLES THE STOP IT ANSWERS (driver-close-1, 1c).
 *
 *   YES      the stop is COMPLETE: `late-<stop>-COMPLETE` beside the late DELIVERED, dated like it to the day of the
 *            work at noon (the hour is unknown; noon cannot fall across a business-date line), labelled a late
 *            confirmation with no observed timing, so no reader measures it.
 *   NO       the stop is closed at $0 (CANCELED, door_outcome NOT_DELIVERED, the driver's words), the ORDER is left
 *            open so it can be planned again (as a moved stop leaves it, moved-stop.mjs), and the office gets one card.
 *   UNKNOWN  nothing moves: "I don't remember" leaves the stop with a person, which is the point of the answer.
 *
 * Every statement is guarded by the stop still being PENDING, so a replay, or a stop another path finished first,
 * changes nothing. */
export const LATE_NOT_DELIVERED = 'NOT_DELIVERED';

export function lateCloseoutSettleStatements(db, { stop, delivered, note = null, ts, confirmedBy = null, customerName = null }) {
  const d = String(delivered || '').toUpperCase();
  if (d === 'YES') {
    return settleDeliveredStatements(db, {
      stopId: stop.id, orderId: stop.order_id, eventId: 'late-' + stop.id + '-COMPLETE',
      payload: { late_confirmation: true, source: 'DRIVER_LATE_CLOSEOUT', timing: 'NOT_OBSERVED',
        confirmed_at: ts, confirmed_by: confirmedBy, business_date: stop.route_date },
      clientAt: stop.route_date + 'T12:00:00.000Z', ts });
  }
  if (d === 'NO') {
    const words = 'Driver says they did not get the wood (late closeout' +
      (note ? ': ' + String(note).replace(/\s+/g, ' ').trim().slice(0, 200) : '') + ')';
    return [
      db.prepare(
        `UPDATE route_stops
            SET status = 'CANCELED', canceled_at = ?, canceled_reason = ?,
                door_outcome = ?, door_outcome_reason = ?, door_outcome_at = ?, door_outcome_by = 'DRIVER',
                finalized_amount_cents = 0, finalized_basis = 'LATE_CLOSEOUT', finalized_at = ?, updated_at = ?
          WHERE id = ? AND status = 'PENDING'`
      ).bind(ts, words, LATE_NOT_DELIVERED, words, ts, ts, ts, stop.id),
      db.prepare(
        `INSERT INTO exceptions (id, route_stop_id, order_id, severity, type, message, resolved, created_at)
         SELECT ?, ?, ?, 'WARN', 'LATE_CLOSEOUT_NOT_DELIVERED', ?, 0, ?
          WHERE NOT EXISTS (SELECT 1 FROM exceptions WHERE route_stop_id = ? AND type = 'LATE_CLOSEOUT_NOT_DELIVERED')`
      ).bind('exc_lcnd_' + stop.id, stop.id, stop.order_id,
        (customerName || 'The customer') + ' did not get the wood on ' + stop.route_date +
          ', the driver says. That stop is closed at $0. The order is still open: give it a new day or call them.',
        ts, stop.id)
    ];
  }
  return [];
}

/* THE ANSWERS GIVEN BEFORE THIS RELEASE (Bowman's and Barrett's 11/7 stops, answered 11/8 and 11/10). Their stops are
   still PENDING because late closeout never set the status; each one is settled now from the answer already given.
   Called by the reconcile convergence that TODAY and FINISH DAY already run. Returns the stops it settled. */
export function readLateCloseoutsToSettle(db, { limit = 100 } = {}) {
  return db.prepare(
    `SELECT lc.route_stop_id, lc.delivered, lc.note, lc.driver_id, s.id, s.order_id, r.route_date, o.customer_name
       FROM late_closeouts lc
       JOIN route_stops s ON s.id = lc.route_stop_id
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
      WHERE s.status = 'PENDING' AND lc.delivered IN ('YES', 'NO')
      LIMIT ?`).bind(limit).all().then((r) => (r && r.results) || []).catch(() => []);
}

export async function convergeLateCloseouts(db, { ts, limit = 100, rows = null } = {}) {
  /* `rows`: the read above, started by the caller beside its own reads, so TODAY waits no extra round trip for it
     (today-round-trips holds the budget). */
  rows = rows ? await rows : await readLateCloseoutsToSettle(db, { limit });
  const settled = [];
  for (const row of rows) {
    const st = lateCloseoutSettleStatements(db, { stop: row, delivered: row.delivered, note: row.note, ts,
      confirmedBy: row.driver_id, customerName: row.customer_name });
    if (!st.length) continue;
    st.push(db.prepare(
      `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
       VALUES (?, 'SYSTEM', 'SYSTEM:late-closeout', 'LATE_CLOSEOUT_SETTLED', 'route_stop', ?, ?, ?, ?)`
    ).bind('aud_lcs_' + row.id + '_' + Date.parse(ts), row.id, JSON.stringify({ status: 'PENDING' }),
      JSON.stringify({ delivered: row.delivered, status: row.delivered === 'YES' ? 'COMPLETE' : 'CANCELED',
        basis: 'LATE_CLOSEOUT_ANSWER' }), ts));
    try { await db.batch(st); settled.push({ stop_id: row.id, order_id: row.order_id, delivered: row.delivered }); }
    catch (e) { /* one stop that cannot settle never stops the others; TODAY asks again next load */ }
  }
  return settled;
}
