/* /api/operator/past-delivery — "we already delivered this, the app missed it."
 *
 * This happens. A customer catches a driver at the barn, a phone dies halfway
 * through a stop, somebody runs a load on a Tuesday because it was on the way.
 * Until now the only options were to leave the order open forever or to press
 * things in the normal flow until the app believed it had watched a delivery it
 * never saw.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO, and why each one matters:
 *
 *   no service time      there is no PARKED and no COMPLETE, because nobody
 *                        pressed them. Inventing a pair would put fiction into
 *                        the exact table the learning layer reads.
 *   no route position    the delivery was not planned, so it had no stop order
 *                        and pretending otherwise would corrupt route history.
 *   no travel            nothing was measured between anywhere.
 *   no duplicate money   if payment was already recorded against this order,
 *                        this MATCHES it instead of adding a second entry.
 *
 * It is one of a family of truthful actions, and it is not any of the others:
 * a text sent by phone is ALREADY HANDLED, money that turned up is MARK PAID, a
 * wrong receivable is CORRECT BALANCE, an off-app sale is ADD REVENUE. Each
 * says a different thing about the world and none of them is a generic DONE.
 *
 *   POST { order_id, delivered_on, driver_id?, amount?, payment_state?,
 *          payment_method?, reason, note? }
 */

import { handler, ok, badRequest, notFound, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit, dollarStringFromCents } from '../../_lib/db.mjs';
import { convergeLedger, economicKey } from '../../_lib/money-truth.mjs';
import { businessDayOf } from '../../_lib/business-date.mjs';
import { deliveredFeeSettleStatements, releaseSettledFeeObligations } from '../../_lib/delivered-fee-settle.mjs';

function centsFrom(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

export const onRequestPost = handler(async (context) => {
  const { denied, db, actorId } = await requireOperator(context);
  if (denied) return denied;

  const body = await readJson(context.request);
  const orderId = String(body.order_id || '').trim();
  const deliveredOn = String(body.delivered_on || '').trim();
  const reason = String(body.reason || '').trim();

  if (!orderId) return badRequest('Which order was delivered?');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deliveredOn)) {
    return badRequest('When was it actually delivered? A date is required.');
  }
  if (!reason) {
    return badRequest('Say in a few words why this is being recorded by hand. ' +
      'It is the only explanation anybody will have later.');
  }

  const order = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
  if (!order) return notFound('No such order.');

  /* RECORDED TWICE IS NOT RECORDED BETTER. */
  const already = await db.prepare(
    `SELECT id, delivered_on, recorded_at FROM past_deliveries WHERE order_id = ?`
  ).bind(orderId).first();
  if (already) {
    return ok({ recorded: false, already: true, id: already.id,
      delivered_on: already.delivered_on,
      note: 'This delivery was already recorded by hand on ' +
        businessDayOf(already.recorded_at) + '. Nothing was written twice.' });
  }

  const ts = nowIso();
  const amount = centsFrom(body.amount) ??
    (order.amount_override_cents ?? order.amount_due_cents ?? null);
  const paymentState = String(body.payment_state || 'UNKNOWN').toUpperCase();
  if (!['PAID', 'UNPAID', 'UNKNOWN'].includes(paymentState)) {
    return badRequest('Payment must be PAID, UNPAID or UNKNOWN. Guessing is not one of them.');
  }

  /* MONEY: MATCH BEFORE RECORDING.
   *
   * If a payment for this order is already in the ledger — because somebody
   * used ADD REVENUE when the cash arrived — then recording it again here
   * would double the day's revenue. So an existing entry is matched, said so,
   * and left alone. */
  const existingRevenue = await db.prepare(
    `SELECT id, amount_cents, received_cents FROM revenue_entries
      WHERE status <> 'VOID'
        AND (order_id = ? OR source_key = ?
             OR (covers_order_ids_json IS NOT NULL AND instr(covers_order_ids_json, ?) > 0))
      LIMIT 1`
  ).bind(orderId, economicKey(orderId), '"' + orderId + '"').first();

  let revenueEntryId = existingRevenue ? existingRevenue.id : null;
  let matched = !!existingRevenue;

  /* WHAT CAME IN IS NOT ALWAYS WHAT WAS CHARGED (Revenue Truth 2). `received` is the money
     actually handed over; `amount` stays the price. Over the price, the excess is recorded as an
     UNCLASSIFIED difference and waits for a person, exactly as ADD REVENUE does: a $40 payment
     for a $39 Freshman is $39 of revenue and $1 somebody has to name. A stated tip is the
     driver's and is never revenue. */
  const receivedCents = centsFrom(body.received);
  const received = receivedCents === null ? amount : receivedCents;
  const tipCents = centsFrom(body.tip);
  if (received !== null && received < 0) return badRequest('Money received cannot be negative.');
  const over = amount !== null && received > amount ? received - amount : 0;

  if (!existingRevenue && paymentState === 'PAID' && amount > 0) {
    revenueEntryId = newId('rev');
    await db.prepare(
      `INSERT INTO revenue_entries
         (id, occurred_date, amount_cents, received_cents, status, payment_method,
          source_type, order_id, customer_name, description, created_by, created_at, updated_at, note,
          source_key, charge_kind, payment_verification_source,
          difference_cents, difference_class, difference_note, tip_cents, paid_raw_cents, driver_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'CHARGED','MANUAL_STATEMENT',?,?,?,?,?,?)`
    ).bind(revenueEntryId, deliveredOn, amount, received, received >= amount ? 'RECEIVED' : 'PARTIAL',
      String(body.payment_method || '').toUpperCase() || null,
      'PAST_DELIVERY', orderId, order.customer_name || null,
      'Delivered off the app on ' + deliveredOn, actorId || 'OPERATOR', ts, ts,
      'Recorded by hand: ' + reason, economicKey(orderId),
      over || null, over ? 'UNCLASSIFIED' : null,
      over ? 'Paid ' + dollarStringFromCents(received) + ' against ' + dollarStringFromCents(amount) +
        '. The extra is not counted until someone says what it was.' : null,
      tipCents, received, String(body.driver_id || '').trim() || null).run();
  }

  const id = newId('pd');
  await db.prepare(
    `INSERT INTO past_deliveries
       (id, order_id, delivered_on, driver_id, amount_cents, payment_state, payment_method,
        reason, revenue_entry_id, matched_existing, recorded_by, recorded_at, note)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(id, orderId, deliveredOn,
    String(body.driver_id || '').trim() || null,
    amount, paymentState,
    String(body.payment_method || '').toUpperCase() || null,
    reason, revenueEntryId, matched ? 1 : 0,
    actorId || 'OPERATOR', ts, String(body.note || '').trim() || null).run();

  /* The order is finished, and the record says HOW it was finished. COMPLETED
     with an archive reason naming the hand entry, so nobody reading it later
     mistakes this for a delivery the app watched. */
  /* A delivery made is not "waiting on" a long-distance fee nobody asked for: settled in this same batch (5.0H.120.6). */
  await db.batch([
    db.prepare(`UPDATE orders SET order_status = 'COMPLETED', updated_at = ? WHERE id = ?`).bind(ts, orderId),
    ...deliveredFeeSettleStatements(db, orderId, { ts })
  ]);
  await releaseSettledFeeObligations(db, [orderId]);

  /* The delivery is charged exactly once, paid or not (5.0H.82). */
  try { await convergeLedger(db, { actor: 'SYSTEM:past-delivery' }); }
  catch (e) { /* TODAY and MONEY converge it on their next load */ }

  await audit(db, { actorType: 'OPERATOR', actorId, action: 'PAST_DELIVERY_RECORDED',
    entityType: 'order', entityId: orderId,
    before: { order_status: order.order_status },
    after: { delivered_on: deliveredOn, payment_state: paymentState,
             amount_cents: amount, matched_existing_revenue: matched, reason } });

  return ok({
    recorded: true, id, order_id: orderId, delivered_on: deliveredOn,
    amount_display: amount === null ? null : dollarStringFromCents(amount),
    received_display: received === null ? null : dollarStringFromCents(received),
    needs_decision_display: over ? dollarStringFromCents(over) : null,
    payment_state: paymentState,
    revenue: matched
      ? 'Money for this order was already on file, so it was matched rather than added again.'
      : (revenueEntryId ? 'Payment recorded against this delivery.'
                        : 'No money recorded — this order is still owed.'),
    /* Said out loud in the response, because the next person to read this row
       needs to know what it is NOT. */
    timing: 'No service, loading or travel time was recorded. Nobody measured this ' +
            'delivery, so it teaches the app nothing about how long the work takes.'
  });
});

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  const { results: rows = [] } = await db.prepare(
    `SELECT p.*, o.customer_name
       FROM past_deliveries p LEFT JOIN orders o ON o.id = p.order_id
      ORDER BY p.delivered_on DESC LIMIT 200`).all();
  return ok({
    past_deliveries: rows.map((r) => ({
      id: r.id, order_id: r.order_id, customer_name: r.customer_name,
      delivered_on: r.delivered_on, driver_id: r.driver_id || 'UNKNOWN',
      amount_display: r.amount_cents === null ? null : dollarStringFromCents(r.amount_cents),
      payment_state: r.payment_state, matched_existing: !!r.matched_existing,
      reason: r.reason, recorded_at: r.recorded_at, recorded_by: r.recorded_by
    })),
    basis: 'Deliveries that happened outside the app and were recorded by hand. ' +
           'They carry no timing evidence and never train the service standards.'
  });
});
