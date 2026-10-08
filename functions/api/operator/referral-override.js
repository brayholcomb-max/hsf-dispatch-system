/* /api/operator/referral-override — "DELIVER WITHOUT <DRIVER> THIS TIME" (owner, 10/8).

   A referred order goes with the driver who referred it, and APPROVE & SEND for the day stays blocked
   while it would go with anybody else. This is the owner's one explicit way past that, for ONE order on
   ONE day, with a reason. Nothing is silent: the reason is recorded, audited and shown on the plan.

     GET  ?date=YYYY-MM-DD                         -> the overrides recorded for that day
     POST { date, order_id, action: 'SET', reason } -> deliver without the referrer on that day
     POST { date, order_id, action: 'CLEAR' }       -> back to "goes with the referrer" */

import { handler, ok, badRequest, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { audit, nowIso } from '../../_lib/db.mjs';
import { loadReferralOverrides, saveReferralOverrides } from '../../_lib/referral-pins.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const date = new URL(context.request.url).searchParams.get('date') || '';
  if (!DATE_RE.test(date)) return badRequest('date should look like 2026-09-12');
  return ok({ date, overrides: await loadReferralOverrides(db, date) });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const date = String(body.date || '').trim();
  if (!DATE_RE.test(date)) return badRequest('date should look like 2026-09-12');
  const orderId = String(body.order_id || '').trim();
  if (!orderId) return badRequest('order_id is required');
  const action = String(body.action || 'SET').trim().toUpperCase();
  if (!['SET', 'CLEAR'].includes(action)) return badRequest('action must be SET or CLEAR');
  const who = (actor && actor.identity) || 'operator';

  const order = await db.prepare(
    `SELECT o.id, o.customer_name, o.preferred_driver_id, d.display_name AS driver_name
       FROM orders o LEFT JOIN drivers d ON d.id = o.preferred_driver_id WHERE o.id = ?`).bind(orderId).first();
  if (!order) return fail(404, 'NOT_FOUND', 'No such order');
  if (!order.preferred_driver_id) return badRequest('That order was not referred by a driver, so there is nothing to override.');

  const overrides = await loadReferralOverrides(db, date);
  if (action === 'CLEAR') {
    if (!overrides[orderId]) return ok({ date, order_id: orderId, applied: true, already: true });
    delete overrides[orderId];
    await saveReferralOverrides(db, date, overrides, who);
    await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'REFERRAL_OVERRIDE_CLEARED',
      entityType: 'order', entityId: orderId, after: { date } });
    return ok({ date, order_id: orderId, applied: true, cleared: true });
  }

  const reason = String(body.reason || '').trim().slice(0, 300);
  if (reason.length < 3) return badRequest('Say why: a reason is required to deliver without ' + (order.driver_name || 'the referrer') + '.');
  overrides[orderId] = { reason, by: who, at: nowIso(), driver_id: order.preferred_driver_id };
  await saveReferralOverrides(db, date, overrides, who);
  /* A pin made for the referral would keep the order with him: the override takes it off. */
  const r = await db.prepare(
    `UPDATE route_order_pins SET removed_at = ?, removed_by = ?
      WHERE delivery_date = ? AND order_id = ? AND removed_at IS NULL AND created_by = 'REFERRAL'`)
    .bind(nowIso(), who, date, orderId).run();
  await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'REFERRAL_OVERRIDE_SET',
    entityType: 'order', entityId: orderId,
    after: { date, reason, referrer: order.preferred_driver_id, pin_removed: (r && r.meta && r.meta.changes) || 0 } });
  return ok({ date, order_id: orderId, applied: true, overrides });
});
