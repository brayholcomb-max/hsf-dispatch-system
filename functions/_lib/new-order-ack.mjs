/* NEW ORDERS AND THEIR CONFIRMATIONS, for the new-order alert (new-order-push-1).
 *
 * Kept out of operator-events.mjs on purpose: that engine reads message history only to know a customer
 * was already told about a time change (promise-risk.test.mjs), and these two reads are about the order
 * confirmation instead. */

const rows = (db, sql) => db.prepare(sql).all().then((r) => r.results || []).catch(() => []);

/* A new order still owed its confirmation, straight from the order, by the rule the ACKNOWLEDGE obligation
   uses (obligations.mjs `unacked`), so it is known on the notifier's fifteen-minute pass even when nobody has
   opened TODAY to raise the obligation. A twin from the other sheet is merged into the same order at intake,
   so it is never a second row here. */
export const unackedNewOrders = (db) => rows(db,
  `SELECT o.id, o.customer_name, o.created_at FROM orders o
    WHERE o.order_status = 'NEW' AND o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0
      AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION' AND o.practice_session_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM communication_events c
                       WHERE c.order_id = o.id AND c.type = 'ACK_SENT' AND c.status = 'SENT')`);

/* A confirmation already sent whose ACKNOWLEDGE card TODAY has not closed yet: the new order is not news any more. */
export const acksSentOpenCards = (db) => rows(db,
  `SELECT DISTINCT c.order_id FROM communication_events c JOIN operator_obligations b
     ON b.type = 'ACKNOWLEDGE' AND b.entity_type = 'order' AND b.entity_id = c.order_id AND b.completed_at IS NULL
    WHERE c.type = 'ACK_SENT' AND c.status = 'SENT'`);
