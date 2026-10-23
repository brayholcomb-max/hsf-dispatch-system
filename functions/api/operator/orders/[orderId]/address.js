/* POST /api/operator/orders/:orderId/address (address-truth-1)

   The two answers to a "Check this address" card:

     { decision: 'USE_SUGGESTED', typed }   the order's address becomes the suggested one ("795 Maple Hollow Rd,
                                            Roswell, GA 30076"). It is the ordinary order edit (PATCH), so the
                                            change is recorded, priced, re-measured, re-checked on the map and,
                                            on a sent day, flagged for re-approval exactly like a typed edit.
     { decision: 'KEEP_AS_TYPED', typed }   a person looked and the address stays as the customer wrote it. The card
                                            closes; the driver navigates by the text, as before.

   `typed` is the address the card was showing. If the order's address is no longer that text (someone edited it
   since), nothing is changed and the answer says so: a decision is about one address. */
import { handler, ok, badRequest, notFound, conflict, readJson } from '../../../../_lib/http.mjs';
import { requireOperator } from '../../../../_lib/guard.mjs';
import { audit, nowIso } from '../../../../_lib/db.mjs';
import { addressTruthOf } from '../../../../_lib/address-truth.mjs';
import { onRequestPatch as patchOrder } from '../[orderId].js';

/* The edit goes through as this same Operator: the credential and any test-control headers, a fresh body. */
function patchHeaders(request) {
  const h = new Headers({ 'Content-Type': 'application/json' });
  for (const [k, v] of request.headers) {
    if (/^authorization$|^x-hsf-test-/i.test(k)) h.set(k, v);
  }
  return h;
}

export const onRequestPost = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const orderId = context.params.orderId;
  const body = (await readJson(context.request)) || {};
  const decision = String(body.decision || '').toUpperCase();
  if (decision !== 'USE_SUGGESTED' && decision !== 'KEEP_AS_TYPED') {
    return badRequest('decision must be USE_SUGGESTED or KEEP_AS_TYPED');
  }
  const o = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
  if (!o) return notFound('No such order');
  const typed = String(o.address || '').trim();
  if (body.typed !== undefined && String(body.typed || '').trim() !== typed) {
    return conflict('This address was changed since the card was shown. Nothing was changed: open the order to see it.',
      { address: typed });
  }
  const truth = addressTruthOf(o);
  const who = (actor && actor.identity) || 'operator';

  if (decision === 'KEEP_AS_TYPED') {
    await db.prepare(
      `UPDATE orders SET address_status = 'KEPT', address_checked_for = ?, address_decided_by = ?, address_decided_at = ?
        WHERE id = ? AND TRIM(COALESCE(address, '')) = ?`).bind(typed, who, nowIso(), orderId, typed).run();
    await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'ADDRESS_KEPT_AS_TYPED', entityType: 'order',
      entityId: orderId, before: truth, after: { status: 'KEPT', address: typed } });
    return ok({ decision, address_check: addressTruthOf(await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first()) });
  }

  /* USE THIS */
  const suggested = String((truth && truth.suggested) || '').trim();
  if (!suggested) return badRequest('There is no suggested address for this order. Open the order and type the address.');
  const sugLat = o.address_suggested_lat, sugLng = o.address_suggested_lng;
  const req = new Request(new URL(context.request.url).origin + '/api/operator/orders/' + encodeURIComponent(orderId), {
    method: 'PATCH', headers: patchHeaders(context.request),
    body: JSON.stringify({ address: suggested, expected_revision: o.revision })
  });
  const res = await patchOrder({ ...context, request: req, params: { orderId } });
  const edit = await res.json().catch(() => null);
  if (!res.ok) return new Response(JSON.stringify(edit || { ok: false }), { status: res.status, headers: { 'Content-Type': 'application/json' } });

  /* The suggestion's own map point, found when the card was made, stands when the map cannot be asked right now. */
  const after = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
  if (after && after.address_status !== 'VERIFIED' && after.address_status !== 'NEEDS_LOOK' &&
      typeof sugLat === 'number' && typeof sugLng === 'number' && String(after.address || '').trim() === suggested) {
    const ts = nowIso();
    await db.prepare(
      `UPDATE orders SET address_status = 'VERIFIED', address_checked_for = ?, address_formatted = ?, address_checked_at = ?,
              geocode_lat = ?, geocode_lng = ?, geocode_status = 'OK', geocode_checked_at = ?
        WHERE id = ?`).bind(suggested, suggested, ts, sugLat, sugLng, ts, orderId).run();
  }
  await db.prepare(`UPDATE orders SET address_decided_by = ?, address_decided_at = ? WHERE id = ?`)
    .bind(who, nowIso(), orderId).run();
  await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'ADDRESS_USED_SUGGESTION', entityType: 'order',
    entityId: orderId, before: truth, after: { address: suggested } });
  const final = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
  return ok({ decision, address: suggested, address_check: addressTruthOf(final),
    needs_reapproval: !!(edit && edit.needs_reapproval), distance: edit ? edit.distance : null });
});
