/* POST /api/operator/orders/:orderId/archive

   Move an order out of active work WITHOUT claiming anything happened to it.

   This exists because of a specific accident: switching Google intake on read
   both order sheets from the top and filed 239 old orders — most from last
   winter — as NEW, each one asking Harlan to acknowledge a delivery from
   months ago.

   Every status already available would have been a lie. COMPLETED says HSF
   delivered the wood and collected the money. CANCELED says a customer changed
   their mind. Both would have put false facts into the record that MONEY and
   the season's revenue read from, and the second lie is worse than the first
   mess. Deleting would have destroyed real orders from real people.

   So archiving asserts exactly one thing, the only thing that is actually
   true: THIS IS PRESERVED HISTORY, NOT ACTIVE WORK. `order_status` is left
   exactly as it was, which is why an archived order still says NEW — because
   that is what it is. It just is not anybody's job today.

     { reason: "..." }   archive, reason required
     { restore: true }   put it back

   The database enforces the rest (migration 0035): no archiving an order that
   has been routed or has money against it, and no archiving without a reason. */

import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../../../_lib/http.mjs';
import { requireOperator } from '../../../../_lib/guard.mjs';
import { newId } from '../../../../_lib/db.mjs';

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const orderId = context.params.orderId;
  const body = (await readJson(context.request)) || {};

  const order = await db.prepare(
    `SELECT id, customer_name, order_status, archived_at, archive_reason
       FROM orders WHERE id = ?`).bind(orderId).first();
  if (!order) return notFound('No such order');

  const ts = new Date().toISOString();
  const restore = body.restore === true;

  if (!restore) {
    const reason = String(body.reason || '').trim();
    /* Checked here as well as in the trigger so the caller gets a sentence
       instead of a constraint failure. The trigger is what makes it true. */
    if (!reason) {
      return badRequest('Say why this is being archived — an archived order ' +
        'with no reason is indistinguishable from a mistake later.');
    }
    if (order.archived_at) {
      return ok({ order_id: orderId, archived: true, already: true,
                  archived_at: order.archived_at, reason: order.archive_reason });
    }
    try {
      await db.batch([
        db.prepare(`UPDATE orders SET archived_at = ?, archive_reason = ?, archived_by = ?,
                                      updated_at = ? WHERE id = ? AND archived_at IS NULL`)
          .bind(ts, reason, actor && actor.id ? String(actor.id) : 'operator', ts, orderId),
        db.prepare(`INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type,
                                           entity_id, before_json, after_json, created_at)
                    VALUES (?, ?, ?, 'ORDER_ARCHIVED', 'ORDER', ?, ?, ?, ?)`)
          .bind(newId('aud'), (actor && actor.type) || 'OPERATOR',
                (actor && actor.id) ? String(actor.id) : 'operator', orderId,
                JSON.stringify({ archived_at: null, order_status: order.order_status }),
                JSON.stringify({ archived_at: ts, reason, order_status: order.order_status }), ts)
      ]);
    } catch (e) {
      /* The guard trigger speaks in plain sentences; pass it through rather
         than turning a meaningful refusal into a 500. */
      return badRequest(String((e && e.message) || e).replace(/^.*?:\s*/, ''));
    }
    return ok({ order_id: orderId, archived: true, archived_at: ts, reason,
                order_status: order.order_status,
                note: 'Preserved as history. Not completed, not cancelled, not paid.' });
  }

  if (!order.archived_at) return ok({ order_id: orderId, archived: false, already: true });
  await db.batch([
    db.prepare(`UPDATE orders SET archived_at = NULL, archive_reason = NULL,
                                  archived_by = NULL, updated_at = ? WHERE id = ?`)
      .bind(ts, orderId),
    db.prepare(`INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type,
                                       entity_id, before_json, after_json, created_at)
                VALUES (?, ?, ?, 'ORDER_UNARCHIVED', 'ORDER', ?, ?, ?, ?)`)
      .bind(newId('aud'), (actor && actor.type) || 'OPERATOR',
            (actor && actor.id) ? String(actor.id) : 'operator', orderId,
            JSON.stringify({ archived_at: order.archived_at, reason: order.archive_reason }),
            JSON.stringify({ archived_at: null }), ts)
  ]);
  return ok({ order_id: orderId, archived: false, restored_at: ts });
});
