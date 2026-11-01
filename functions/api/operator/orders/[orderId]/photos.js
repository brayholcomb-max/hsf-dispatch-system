/* /api/operator/orders/:orderId/photos (order-photos-1, migration 0114)

     GET   the order's live photos, oldest first (metadata; bytes at .../photos/:photoId)
     POST  add one photo. Either
             multipart/form-data: photo=<file>, caption=<text, optional>, width/height=<optional>
               (the order sheet; also `curl -F photo=@spot.jpg -F caption="Stack between these two trees"`)
           or
             the raw image as the body, Content-Type image/jpeg|png|webp|gif, the caption URI-encoded in
             X-HSF-Caption (never in the URL), optional X-HSF-Width / X-HSF-Height
               (a script attaching a photo it downloaded from Quo).
           The type is read from the bytes. At most 8 MB and 12 live photos per order.

   The photo is the driver's: it reaches the stop on the next route sync, read live (the approved snapshot is never
   rewritten). Bytes go to the private R2 bucket HSF_PHOTOS; with no bucket bound this answers 503 NO_STORAGE and
   saves nothing. */

import { handler, ok, fail, notFound, requireDb } from '../../../../_lib/http.mjs';
import { requireOperator } from '../../../../_lib/guard.mjs';
import { audit } from '../../../../_lib/db.mjs';
import { listPhotos, storePhoto, readPhotoRequest } from '../../../../_lib/order-photos.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const orderId = context.params.orderId;
  const order = await db.prepare(`SELECT id FROM orders WHERE id = ?`).bind(orderId).first();
  if (!order) return notFound('No such order');
  return ok({ order_id: orderId, storage_bound: !!context.env.HSF_PHOTOS, photos: await listPhotos(db, orderId) });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const orderId = context.params.orderId;
  const body = await readPhotoRequest(context.request);
  if (body.error) return fail(body.error.status, body.error.code, body.error.message);
  const source = String(context.request.headers.get('content-type') || '').toLowerCase().startsWith('multipart/') ? 'OPERATOR_UPLOAD' : 'API';
  const actorId = (actor && actor.identity) || 'operator';
  const res = await storePhoto(db, context.env.HSF_PHOTOS || null, {
    orderId, bytes: body.bytes, caption: body.caption, width: body.width, height: body.height, source, actorId });
  if (!res.ok) return fail(res.status, res.code, res.message);
  await audit(db, { actorType: 'OPERATOR', actorId, action: 'ORDER_PHOTO_ADD', entityType: 'order', entityId: orderId,
    after: { photo_id: res.photo.photo_id, caption: res.photo.caption, bytes: res.photo.bytes, content_type: res.photo.content_type, source } });
  return ok({ photo: res.photo, photos: await listPhotos(db, orderId),
    reaches_driver: 'On the driver’s next route check, also on a route that is already sent.' });
});
