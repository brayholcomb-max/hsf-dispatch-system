/* POST /api/operator/orders/:orderId/acknowledge

   Kept for compatibility, and deliberately now a thin delegate.

   5.0H.3: there were two acknowledgment implementations — this one and the one
   inside /api/operator/messages-due — with different idempotency rules. One was
   per order per UTC day, the other was not, so which screen the owner happened
   to tap decided whether a customer could be acknowledged twice. That is not a
   bug you find by reading either file; you find it when somebody gets the same
   text on two consecutive evenings.

   Both now call the same domain service. This endpoint keeps its own request
   shape so nothing that already uses it breaks, but it implements no rules of
   its own.

     { preview: true }                → the three suggested drafts, sends nothing
     { confirm_sent: true, ... }      → records that a human really sent it */

import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../../../_lib/http.mjs';
import { requireOperator } from '../../../../_lib/guard.mjs';
import {
  acknowledgmentCard, acknowledgmentText, businessLocalTime
} from '../../../../_lib/acknowledgment.mjs';
import { withAckContext } from '../../../../_lib/ack-context.mjs';
import { recordAckAndFee } from '../../../../_lib/fee-quote-record.mjs';

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const orderId = context.params.orderId;

  const order = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
  if (!order) return notFound('No such order');

  const body = (await readJson(context.request)) || {};

  /* The order with what its confirmation has to say about the drive (the long-distance fee, or the address). */
  const drafted = await withAckContext(db, order).then((o) => (o.ack_ctx && o.ack_ctx.kind === 'HOLD' ? order : o)).catch(() => order);

  if (!body.confirm_sent) {
    const card = await acknowledgmentCard(db, order, actor);
    return ok({
      preview: true,
      order_id: orderId,
      already_acknowledged: card.sent,
      card,
      /* The old field name, kept so existing callers keep working. */
      suggested_text: card.variants.length
        ? acknowledgmentText(drafted, { actor })
        : null,
      phone: order.phone
    });
  }

  const { rec, fee } = await recordAckAndFee(context, db, actor, {
    orderId,
    actorId: (actor && actor.identity) || 'operator',
    bodyText: body.body_text || acknowledgmentText(drafted, { actor }),
    alreadyHandled: !!body.already_handled,
    channel: body.channel,
    note: body.note,
    idempotencyKey: body.idempotency_key || null
  });

  /* THE SAME REFUSALS AS /api/operator/messages-due, WITH THE SAME STATUS.

     5.0H.5 returned 200 here for a reused-key conflict and for a no-phone SMS,
     with the refusal buried inside the body — so one caller of the shared
     service saw HTTP failure semantics and the other saw HTTP success wrapping
     a failure, and any client checking res.ok recorded a text as sent that the
     service had just refused. One service, one refusal shape, both doors. */
  if (rec.conflict) return badRequest(rec.error, { conflict: true });
  if (rec.no_phone) return badRequest(rec.error, { no_phone: true });
  if (rec.no_package) return badRequest(rec.error, { no_package: true });

  const updated = await db.prepare(`SELECT order_status FROM orders WHERE id = ?`)
    .bind(orderId).first();

  return ok({
    recorded: rec,
    /* The long-distance fee recorded as texted by this confirmation (null for a plain one). */
    fee_quote: fee,
    order_status: updated.order_status,
    sent_display: rec.sent_at
      ? 'SENT ' + businessLocalTime(rec.sent_at) + ' BY ' + (rec.sent_by || 'operator')
      : null
  });
});
