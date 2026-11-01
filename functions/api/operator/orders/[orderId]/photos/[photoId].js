/* /api/operator/orders/:orderId/photos/:photoId (order-photos-1)

     GET     the photo's bytes, streamed from the private R2 bucket (Operator token only; no public URL exists)
     DELETE  REMOVE: the photo leaves the order sheet and the driver's stop on the next sync. The row and the object
             are kept (nothing in HSF is hard-deleted); the audit log says who removed it. */

import { handler, ok, fail, notFound, requireDb } from '../../../../../_lib/http.mjs';
import { requireOperator } from '../../../../../_lib/guard.mjs';
import { audit } from '../../../../../_lib/db.mjs';
import { listPhotos, removePhoto } from '../../../../../_lib/order-photos.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const row = await db.prepare(`SELECT * FROM order_photos WHERE id = ? AND order_id = ?`)
    .bind(context.params.photoId, context.params.orderId).first();
  if (!row) return notFound('No such photo on this order');
  if (!context.env.HSF_PHOTOS) return fail(503, 'NO_STORAGE', 'Photo storage is not connected to this deployment');
  const obj = await context.env.HSF_PHOTOS.get(row.object_key);
  if (!obj) return notFound('The photo is no longer in storage');
  return new Response(obj.body, { headers: {
    'Content-Type': row.content_type || 'image/jpeg', 'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff' } });
});

export const onRequestDelete = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const actorId = (actor && actor.identity) || 'operator';
  const { orderId, photoId } = context.params;
  const res = await removePhoto(db, { orderId, photoId, actorId });
  if (!res.ok) return fail(res.status, res.code, res.message);
  if (!res.already) {
    await audit(db, { actorType: 'OPERATOR', actorId, action: 'ORDER_PHOTO_REMOVE', entityType: 'order', entityId: orderId,
      after: { photo_id: photoId } });
  }
  return ok({ removed: photoId, already: !!res.already, photos: await listPhotos(db, orderId) });
});
