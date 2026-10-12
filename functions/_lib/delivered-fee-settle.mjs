/* A DELIVERED ORDER IS NOT WAITING ON A FEE (operator-release-b-3, Operator 5.0H.120.6; owner 2026-10-12).

   "We never asked David for that extra fee, so take out that we're waiting on him, since we already did the
   delivery. That needs to be made sure that automatically happens."

   THE CASE THAT HAPPENED. An order was delivered on 9/19 while its long-distance state stayed
   AWAITING_DISTANCE_FEE_APPROVAL with a fee text recorded and never answered. Every fee surface kept
   saying "waiting on David" for a delivery that was long over. It was fixed by hand with
   POST /api/operator/distance {answer: 'WAIVED', note}. This makes that hand fix happen by itself.

   THE RULE. The moment an order is DELIVERED (a driver's COMPLETE event, the reconcile that closes an order
   whose stop is complete, a past-delivery record, a manual-day confirmation, a driver's late "yes, they got the
   wood"), a long-distance decision that is not settled is settled in the SAME batch as the completion:

     the order's distance_state      FEE_WAIVED          (the state the hand fix wrote)
     the latest unanswered quote     answered WAIVED, fee 0, by SYSTEM, with the reason below
     the audit row                   DISTANCE_FEE_WAIVED, actor SYSTEM, "at_delivery": true

   and every surface lets go of it on its own, because they all read distance_state / the quote's answer:
   the fee obligation (and with it the TODAY card, the "waiting on <name>" line and the pushes it feeds), the
   24 h no-answer follow-up, the fee-needed alerts, the confirmation-with-fee fold, the day's fee line.

   WHAT THIS NEVER TOUCHES.
     MONEY. orders.distance_fee_cents, the amount due and anything collected are not written. Waiving by hand
            also converged the charge expectation; here nothing was asked of the customer, so there is nothing to
            converge, and the amount due stays exactly what it was.
     AN ACCEPTED OR WAIVED FEE (settled already), a local order, UNCHECKED (nobody quoted it).
     delivery_fee_quotes.outcome. No existing outcome says "delivered before a fee was agreed" (NO_RESPONSE is a
            customer who was asked and stayed silent; DECLINED_* are decisions about the fee). So the outcome is
            left empty and the quote's own answer (WAIVED by SYSTEM) is the marker the economics view reads:
            it is counted as "delivered before an answer", never as a customer decline or a lost sale.

   THE SWEEP. settleDeliveredFees() finds any already-delivered order still unsettled and settles it the same way.
   It runs wherever the long-distance obligations are derived (every TODAY load and fee sheet), so a path that
   completes an order some other way, and the orders already stuck in production, are caught too. */

import { newId, nowIso } from './db.mjs';
import { dischargeMany } from './obligations.mjs';

export const DELIVERED_FEE_REASON = 'Delivered before a fee was agreed; no fee charged';
export const DELIVERED_FEE_ACTOR = 'SYSTEM';
/* The outcome that closes a fee text on an order that was delivered before the customer answered (migration 0101). NOT a decision about the
   fee: the economics view reports it on its own line and never as a decline, a no-response or a lost sale. */
export const DELIVERED_BEFORE_ANSWER = 'DELIVERED_BEFORE_ANSWER';

/* Every phase of the decision that is not settled. isSettled() (long-distance.mjs) is the same set, except that
   UNCHECKED counts as settled there (the map was off, nobody quoted it) and is left alone here too. */
export const UNSETTLED_FEE_STATES = ['AWAITING_DISTANCE_FEE_APPROVAL', 'MANUAL_QUOTE_REQUIRED', 'NEEDS_REVIEW'];
const IN = UNSETTLED_FEE_STATES.map((s) => "'" + s + "'").join(', ');
/* A cancelled order was never delivered, whatever its stops say. */
const LIVE = "order_status NOT IN ('CANCELED', 'VOID')";

/* THE STATEMENTS, for a caller's own db.batch() so they commit with the completion or not at all. Each is
   guarded by the order's own state at execution time, so an order that is local or already settled gets
   three statements that change nothing, and a replay changes nothing the second time. Order matters: the
   audit row reads the state before the order statement changes it. */
export function deliveredFeeSettleStatements(db, orderId, { ts = nowIso() } = {}) {
  if (!orderId) return [];
  const unsettled = `EXISTS (SELECT 1 FROM orders WHERE id = ? AND distance_state IN (${IN}) AND ${LIVE})`;
  return [
    db.prepare(
      `INSERT INTO audit_log
         (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
       SELECT ?, 'SYSTEM', ?, 'DISTANCE_FEE_WAIVED', 'order', o.id,
              json_object('state', o.distance_state, 'fee_cents', o.distance_fee_cents),
              json_object('state', 'FEE_WAIVED', 'fee_cents', o.distance_fee_cents, 'note', ?,
                          'at_delivery', json('true'), 'order_status', o.order_status,
                          'quote_version', (SELECT MAX(q.quote_version) FROM order_distance_quotes q WHERE q.order_id = o.id)),
              ?
         FROM orders o WHERE o.id = ? AND o.distance_state IN (${IN}) AND o.${LIVE}`
    ).bind(newId('aud'), DELIVERED_FEE_ACTOR, DELIVERED_FEE_REASON, ts, orderId),
    db.prepare(
      `UPDATE order_distance_quotes
          SET answered_as = 'WAIVED', answered_fee_cents = 0, answered_by = ?, answered_at = ?,
              answered_note = ?, state = 'FEE_WAIVED'
        WHERE order_id = ? AND answered_at IS NULL
          AND quote_version = (SELECT MAX(q2.quote_version) FROM order_distance_quotes q2 WHERE q2.order_id = ?)
          AND ${unsettled}`
    ).bind(DELIVERED_FEE_ACTOR, ts, DELIVERED_FEE_REASON, orderId, orderId, orderId),
    db.prepare(
      `UPDATE orders SET distance_state = 'FEE_WAIVED', updated_at = ?
        WHERE id = ? AND distance_state IN (${IN}) AND ${LIVE}`
    ).bind(ts, orderId),
    /* THE FEE TEXT IS CLOSED TOO. A fee text with no outcome on a delivered order would read as "unanswered" to every view and check. Runs
       after the order update, so it covers both an order settled just now and one a person waived by hand earlier. It never touches an
       order that is not waived (an accepted fee already has its outcome) and never a cancelled one. */
    db.prepare(
      `UPDATE delivery_fee_quotes SET outcome = '${DELIVERED_BEFORE_ANSWER}', outcome_at = ?, outcome_by = ?
        WHERE order_id = ? AND outcome IS NULL
          AND EXISTS (SELECT 1 FROM orders WHERE id = ? AND distance_state = 'FEE_WAIVED' AND ${LIVE})`
    ).bind(ts, DELIVERED_FEE_ACTOR, orderId, orderId)
  ];
}

/* After a completion batch: let go of the fee obligation of an order that is now settled. The obligation is what
   the TODAY card, the "waiting on <name>" line and the long-distance pushes are drawn from. Cheap when there is
   nothing to release (one read). Never throws: the sweep and the next TODAY load would release it anyway. */
export async function releaseSettledFeeObligations(db, orderIds) {
  try {
    const ids = [...new Set((orderIds || []).filter(Boolean))];
    if (!ids.length) return 0;
    const qs = ids.map(() => '?').join(', ');
    const { results: open = [] } = await db.prepare(
      `SELECT b.entity_id AS id FROM operator_obligations b JOIN orders o ON o.id = b.entity_id
        WHERE b.type = 'LONG_DISTANCE_PRICE_REQUIRED' AND b.entity_type = 'order' AND b.completed_at IS NULL
          AND b.entity_id IN (${qs}) AND o.distance_state NOT IN (${IN})`
    ).bind(...ids).all();
    if (!open.length) return 0;
    return await dischargeMany(db, open.map((r) => ({
      type: 'LONG_DISTANCE_PRICE_REQUIRED', entityType: 'order', entityId: r.id,
      by: 'SYSTEM', evidence: 'delivered'
    })));
  } catch { return 0; }
}

/* THE SWEEP. Any order that has been delivered (completed, a complete stop, or a hand-recorded past delivery) and
   is still unsettled. `orderIds` narrows it to the orders a caller just touched. Returns the ids it settled. */
export async function settleDeliveredFees(db, { orderIds = null, limit = 200 } = {}) {
  const narrow = Array.isArray(orderIds) && orderIds.length;
  if (Array.isArray(orderIds) && !orderIds.length) return { settled: [] };
  const { results: rows = [] } = await db.prepare(
    `SELECT o.id, o.order_status FROM orders o
      WHERE (o.distance_state IN (${IN})
             OR (o.distance_state = 'FEE_WAIVED'
                 AND EXISTS (SELECT 1 FROM delivery_fee_quotes f WHERE f.order_id = o.id AND f.outcome IS NULL)))
        AND o.order_status NOT IN ('CANCELED', 'VOID')
        AND (o.order_status = 'COMPLETED'
             OR EXISTS (SELECT 1 FROM route_stops s WHERE s.order_id = o.id AND UPPER(s.status) = 'COMPLETE')
             OR EXISTS (SELECT 1 FROM past_deliveries p WHERE p.order_id = o.id))
        ${narrow ? `AND o.id IN (${orderIds.map(() => '?').join(', ')})` : ''}
      LIMIT ${Math.max(1, Math.floor(limit))}`
  ).bind(...(narrow ? orderIds : [])).all().catch(() => ({ results: [] }));
  const settled = [];
  for (const r of rows) {
    const res = await db.batch(deliveredFeeSettleStatements(db, r.id));
    /* the order update (3rd) settles a decision; the fee text close (4th) closes a row for an order a person waived earlier */
    const changed = (i) => !!(res && res[i] && res[i].meta && res[i].meta.changes);
    if (changed(2) || changed(3)) settled.push(r.id);
  }
  if (settled.length) await releaseSettledFeeObligations(db, settled);
  return { settled };
}
