/* /api/driver/late-closeout — the driver who did the work records it, later.
 *
 * WHY THIS IS NOT THE ORDINARY WIZARD. Conrad's two 5 September stops need
 * closing honestly, and there are two tempting wrong ways to do it.
 *
 * The first is for Bray or Harlan to ring him, write down what he says, and type
 * it in. That makes the owner do a driver's job, and it puts a second-hand
 * account into the record as though it were first-hand.
 *
 * The second is to let him walk the normal wizard three days later. That stamps
 * a completion time of NOW: a Saturday delivery becomes a Tuesday one, the
 * service duration is measured in days, and both are handed to the learning
 * layer as though they were a measurement of how long stacking a Junior takes.
 *
 * So this asks only what a person can truthfully answer days afterwards — did
 * they get the wood, how did they pay — and records WHEN he answered separately
 * from WHEN the work happened. It never invents a service time, a completion
 * time, a load time, a review outcome or a capacity observation, because he
 * does not know those and neither does anybody else.
 *
 * UNKNOWN IS A FIRST-CLASS ANSWER. A driver forced to pick something in order
 * to clear a card off his screen will pick something. An honest "I don't
 * remember" leaves the obligation with a person, which is where it belongs.
 *
 *   GET                     → this driver's unresolved stops from earlier days
 *   POST { route_stop_id, delivered, payment_method?, amount?, note? }
 */

import { handler, ok, badRequest, notFound, unauthorized, forbidden, readJson, requireDb }
  from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { newId, nowIso, auditStatement } from '../../_lib/db.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { deliveredFeeSettleStatements, releaseSettledFeeObligations } from '../../_lib/delivered-fee-settle.mjs';
import { lateCloseoutSettleStatements, LATE_NOT_DELIVERED } from '../../_lib/stop-settle.mjs';
import { convergeLedger } from '../../_lib/money-truth.mjs';

const DELIVERED = new Set(['YES', 'NO', 'UNKNOWN']);
const METHODS = new Set(['CASH', 'CHECK', 'VENMO', 'ZELLE', 'UNPAID', 'UNKNOWN']);

/* How far back to offer. Beyond three weeks this is an accounting job for the
   Operator rather than something a driver can usefully remember. */
const LOOK_BACK_DAYS = 21;

const centsFrom = (v) => {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  if (!isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
};

/* Every stop of this driver's, on a PAST business day, that nobody ever
   resolved. Deliberately not today's: a stop in progress right now belongs to
   the ordinary workflow, and pulling it in here would invite a driver to close
   a customer he is standing in front of. */
async function unresolvedFor(db, driverId, today) {
  const from = new Date(Date.parse(today + 'T12:00:00Z') - LOOK_BACK_DAYS * 86400000)
    .toISOString().slice(0, 10);

  const { results = [] } = await db.prepare(
    `SELECT s.id AS route_stop_id, s.order_id, s.stop_sequence, s.status,
            r.route_date, r.id AS route_id,
            o.customer_name, o.address, o.package, o.service,
            COALESCE(o.amount_override_cents, o.amount_due_cents, 0) AS due_cents,
            (SELECT COUNT(*) FROM completion_events c
              WHERE c.route_stop_id = s.id AND c.event_type IN ('ARRIVED','PARKED')) AS arrived,
            (SELECT lc.id FROM late_closeouts lc WHERE lc.route_stop_id = s.id) AS already
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
      WHERE r.driver_id = ?
        AND r.route_date BETWEEN ? AND ?
        AND r.route_date < ?
        AND r.status = 'APPROVED'
        AND r.practice_session_id IS NULL
        AND (r.data_mode IS NULL OR r.data_mode = 'PRODUCTION')
        AND s.status NOT IN ('COMPLETE', 'CANCELED')
        AND o.order_status NOT IN ('CANCELED', 'VOID')
        AND o.archived_at IS NULL
      ORDER BY r.route_date DESC, s.stop_sequence`
  ).bind(driverId, from, today, today).all();

  return results.filter((r) => !r.already);
}

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const today = businessToday();
  const rows = await unresolvedFor(db, who.driverId, today);

  return ok({
    unresolved: rows.map((r) => ({
      route_stop_id: r.route_stop_id, order_id: r.order_id,
      route_id: r.route_id, route_date: r.route_date,
      stop_sequence: r.stop_sequence,
      customer_name: r.customer_name, address: r.address,
      package: r.package, service: r.service,
      due_cents: Number(r.due_cents || 0),
      /* Whether HSF has any record of him getting there. Shown so the question
         reads as "the app record is incomplete" rather than as an accusation. */
      reached_the_customer: Number(r.arrived || 0) > 0
    })),
    count: rows.length
  });
});

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const stopId = String(body.route_stop_id || '').trim();
  if (!stopId) return badRequest('Which stop is this about?');

  const delivered = String(body.delivered || '').toUpperCase().trim();
  if (!DELIVERED.has(delivered)) {
    return badRequest('delivered must be YES, NO or UNKNOWN');
  }

  /* ONLY THIS DRIVER'S OWN WORK. A late closeout is a first-hand account, so
     the phone making it has to be the phone that was assigned the day. */
  const stop = await db.prepare(
    `SELECT s.id, s.order_id, s.status, s.door_outcome, r.driver_id, r.route_date, r.status AS route_status,
            o.customer_name,
            (SELECT lc.delivered FROM late_closeouts lc WHERE lc.route_stop_id = s.id) AS answered
       FROM route_stops s JOIN routes r ON r.id = s.route_id JOIN orders o ON o.id = s.order_id
      WHERE s.id = ?`
  ).bind(stopId).first();
  if (!stop) return notFound('That stop does not exist.');
  if (stop.driver_id !== who.driverId) {
    return forbidden('That was not your stop.');
  }
  /* A STOP HIS OWN EARLIER ANSWER SETTLED (driver-close-1) can still be corrected in its details (how they paid, how
     much), never turned the other way: a delivery recorded is corrected by the office, not undone from a phone. */
  const settledByAnswer = !!stop.answered &&
    ((stop.status === 'COMPLETE' && stop.answered === 'YES') ||
     (stop.status === 'CANCELED' && stop.door_outcome === LATE_NOT_DELIVERED && stop.answered === 'NO'));
  if (stop.status === 'COMPLETE' && !settledByAnswer) {
    return ok({ recorded: false, already_complete: true,
      says: 'That stop is already finished. Nothing was changed.' });
  }
  if (settledByAnswer && String(body.delivered || '').toUpperCase().trim() !== stop.answered) {
    return ok({ recorded: false, already_settled: true,
      says: 'You already answered for that stop, and it is settled. Tell the office if that was wrong.' });
  }
  const today = businessToday();
  if (String(stop.route_date) >= today) {
    return badRequest('That day is not over yet — finish it in the normal way.');
  }

  const method = delivered === 'YES'
    ? (METHODS.has(String(body.payment_method || '').toUpperCase().trim())
        ? String(body.payment_method).toUpperCase().trim() : 'UNKNOWN')
    : null;
  const amount = delivered === 'YES' && method && method !== 'UNKNOWN' && method !== 'UNPAID'
    ? centsFrom(body.amount) : null;

  const ts = nowIso();
  const id = newId('lc');

  /* A second submission revises the first rather than stacking up. A driver who
     remembers something an hour later must be able to correct himself. */
  await db.prepare(
    `INSERT INTO late_closeouts
       (id, route_stop_id, order_id, driver_id, business_date, confirmed_at,
        delivered, payment_method, amount_cents, note, device_id, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(route_stop_id) DO UPDATE SET
       delivered = excluded.delivered,
       payment_method = excluded.payment_method,
       amount_cents = excluded.amount_cents,
       note = excluded.note,
       confirmed_at = excluded.confirmed_at`
  ).bind(id, stopId, stop.order_id, who.driverId, stop.route_date, ts,
    delivered, method, amount,
    String(body.note || '').trim().slice(0, 500) || null,
    who.deviceId || null, ts).run();

  /* WHAT THIS DOES AND DOES NOT WRITE.
   *
   * A confirmed delivery becomes a real DELIVERED completion event, dated to
   * the day the work happened — because it did happen, and the record should
   * say so. It is marked as a late confirmation in its payload so nothing
   * downstream can mistake it for a contemporaneous measurement.
   *
   * It does NOT write a service duration, a load time, a capacity observation
   * or a review outcome. (driver-close-1: a YES now also writes the stop's
   * COMPLETE, dated like the DELIVERED and labelled with no observed timing, so
   * the stop settles and the day can close; stop-settle.mjs.) Those were never observed and a
   * driver cannot supply them from memory. `learning.mjs` derives from PAIRS of
   * contemporaneous events; a lone DELIVERED with no PARKED-to-COMPLETE pair
   * produces nothing, which is the correct outcome and is proved by test. */
  const fx = [];
  if (delivered === 'YES') {
    fx.push(db.prepare(
      `INSERT INTO completion_events
         (event_id, route_stop_id, event_type, event_payload_json,
          client_created_at, server_received_at)
       SELECT ?, ?, 'DELIVERED', ?, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM completion_events
                           WHERE route_stop_id = ? AND event_type = 'DELIVERED')`
    ).bind('late-' + stopId + '-DELIVERED', stopId,
      JSON.stringify({ late_confirmation: true, confirmed_at: ts,
        confirmed_by: who.driverId, business_date: stop.route_date,
        /* Named so no reader has to infer it. */
        source: 'DRIVER_LATE_CLOSEOUT' }),
      /* The client time is the DAY OF THE WORK, at noon, because the real hour
         is unknown and noon cannot accidentally fall on the wrong side of a
         business-date boundary. Pretending to know the minute would be worse
         than admitting we do not. */
      stop.route_date + 'T12:00:00.000Z', ts, stopId));

    if (method && method !== 'UNKNOWN') {
      fx.push(db.prepare(
        `INSERT INTO completion_events
           (event_id, route_stop_id, event_type, event_payload_json,
            client_created_at, server_received_at)
         SELECT ?, ?, 'PAYMENT', ?, ?, ?
          WHERE NOT EXISTS (SELECT 1 FROM completion_events
                             WHERE route_stop_id = ? AND event_type = 'PAYMENT')`
      ).bind('late-' + stopId + '-PAYMENT', stopId,
        JSON.stringify({ late_confirmation: true, method,
          verified_amount_cents: amount, confirmed_at: ts,
          source: 'DRIVER_LATE_CLOSEOUT' }),
        stop.route_date + 'T12:00:00.000Z', ts, stopId));
    }
  }

  /* A DELIVERY THE DRIVER CONFIRMS IS A DELIVERY (5.0H.120.6): an order still "waiting on" a long-distance fee nobody asked
     for is settled in this same batch. Money is not touched. */
  if (delivered === 'YES') for (const st of deliveredFeeSettleStatements(db, stop.order_id, { ts })) fx.push(st);
  /* AND THE STOP IS SETTLED BY THE ANSWER (driver-close-1, 1c). Before this, the events above were written and the stop
     stayed PENDING for ever, so the day it belongs to could never close (Bowman's and Barrett's 11/7). YES finishes it
     with a late COMPLETE that carries no observed time; NO closes it at $0 and leaves the order open for the office;
     UNKNOWN moves nothing (stop-settle.mjs). */
  if (!settledByAnswer) {
    for (const st of lateCloseoutSettleStatements(db, { stop, delivered, note: body.note, ts,
      confirmedBy: who.driverId, customerName: stop.customer_name })) fx.push(st);
  }
  fx.push(auditFor(db, who, stopId, delivered, method, amount, ts));
  if (fx.length) await db.batch(fx);
  if (delivered === 'YES') await releaseSettledFeeObligations(db, [stop.order_id]);
  /* The delivery's revenue line, from the COMPLETE just written (money-truth): best-effort, TODAY converges it too. */
  if (delivered === 'YES' && !settledByAnswer) {
    try { await convergeLedger(db, { actor: 'SYSTEM:late-closeout' }); } catch (e) { /* TODAY books it */ }
  }

  return ok({
    recorded: true, late_closeout_id: id,
    delivered, payment_method: method, amount_cents: amount,
    business_date: stop.route_date, confirmed_at: ts,
    /* WHAT IS STILL OPEN, said plainly, so the phone can show it and the
       Operator's list agrees with what the driver was told. */
    still_needs_a_person: delivered !== 'YES' || !method || method === 'UNKNOWN',
    says: delivered === 'YES'
      ? (method && method !== 'UNKNOWN'
          ? 'Recorded. Thank you.'
          : 'Recorded that they got the wood. The payment is still unknown.')
      : delivered === 'NO'
        ? 'Recorded that they did not get the wood. The operator will sort out that customer.'
        : 'Recorded as not remembered. Somebody will follow it up rather than guess.'
  });
});

function auditFor(db, who, stopId, delivered, method, amount, ts) {
  return auditStatement(db, {
    actorType: 'DRIVER', actorId: who.driverId, action: 'LATE_CLOSEOUT',
    entityType: 'route_stop', entityId: stopId,
    after: { delivered, method, amount_cents: amount, confirmed_at: ts }
  });
}
