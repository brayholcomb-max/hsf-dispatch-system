/* POST /api/operator/orders/:id/office-contact — "Office handles customer contact" (live-dispatch-1, owner 11/7).
 *
 *   POST { on: true, reason: 'TEXTING_WITH_LYLE' | 'NO_WORKING_PHONE' | 'OUT_OF_COUNTRY' | 'OTHER', note? }
 *   POST { on: false }
 *
 * Barrett was stuck on "Call the customer" while Lyle was already texting Mr. Mullingham. With this on, the driver's phone
 * skips the arrival text and every call prompt for that stop and says "Office is in touch with this customer, just
 * deliver" (read live by /api/driver/route/current, so it reaches a route already sent). Audited; writes nothing else. */

import { handler, ok, badRequest, notFound, fail, readJson, requireDb } from '../../../../_lib/http.mjs';
import { requireOperator } from '../../../../_lib/guard.mjs';
import { nowIso, auditStatement } from '../../../../_lib/db.mjs';
import { OPERATOR_ACTOR } from '../../../../_lib/auth.mjs';

const OFFICE_CONTACT_REASONS = Object.freeze({
  TEXTING_WITH_LYLE: 'Texting with the office',
  NO_WORKING_PHONE: 'No working phone',
  OUT_OF_COUNTRY: 'Out of the country',
  OTHER: 'Other'
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const orderId = context.params.orderId;
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const o = await db.prepare(`SELECT id, customer_name, office_contact_reason FROM orders WHERE id = ?`).bind(orderId).first();
  if (!o) return notFound('No such order');
  const on = body.on !== false;
  let words = null;
  if (on) {
    const code = String(body.reason || 'TEXTING_WITH_LYLE').toUpperCase();
    if (!OFFICE_CONTACT_REASONS[code]) return badRequest('Pick why the office handles this customer.');
    const note = String(body.note || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (code === 'OTHER' && !note) return badRequest('Say why, in a few words.');
    words = code === 'OTHER' ? note : OFFICE_CONTACT_REASONS[code] + (note ? ': ' + note : '');
  }
  const ts = nowIso();
  try {
    await db.batch([
      db.prepare(`UPDATE orders SET office_contact_reason = ?, office_contact_at = ?, office_contact_by = ?, updated_at = ? WHERE id = ?`)
        .bind(words, on ? ts : null, on ? ((actor && actor.identity) || 'operator') : null, ts, orderId),
      auditStatement(db, { actorType: OPERATOR_ACTOR, actorId: (actor && actor.identity) || 'operator', action: 'OFFICE_CONTACT',
        entityType: 'order', entityId: orderId, before: { office_contact: o.office_contact_reason || null }, after: { office_contact: words } })
    ]);
  } catch (err) {
    return fail(500, 'NOT_SAVED', 'Nothing was changed. ' + String((err && err.message) || err), { changed: false });
  }
  return ok({ order_id: orderId, office_contact: words,
    says: on ? 'The driver will not be asked to text or call ' + (o.customer_name || 'this customer') + '. His phone says the office is in touch.'
      : 'The driver texts and calls ' + (o.customer_name || 'this customer') + ' as usual again.' });
});
