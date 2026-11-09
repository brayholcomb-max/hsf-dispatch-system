/* POST /api/driver/stop-photos/:stopId — the stack photo, saved to HSF by itself (price-photo-1, owner 2026-11-09).

   The driver taps "Take stack photo"; the phone keeps the picture in a queue that survives a reload and sends it here
   on its own, again and again, until HSF has it (driver-sync.mjs createStackPhotoQueue). Device token only, and only for a stop
   on THIS driver's own approved route dated within the last 14 days; anything else is the same 404.

   Body: the image itself (Content-Type image/*). Headers: X-HSF-Photo-Id (the phone's id for this photo: the same id
   again is the same photo, answered { duplicate: true }), X-HSF-Taken-At (ISO), X-HSF-Width / X-HSF-Height.
   Answer: { ok, photo_id, duplicate } or { ok:false, error: { code, message, fatal } }. `fatal` tells the phone a retry
   can never succeed (not a photo, too large, too many) so it stops and says so; anything else it retries. */

import { handler, ok, unauthorized, forbidden, notFound, fail, requireDb } from '../../../_lib/http.mjs';
import { driverGuard } from '../../../_lib/auth.mjs';
import { businessToday, addDays } from '../../../_lib/business-date.mjs';
import { MAX_PHOTO_BYTES } from '../../../_lib/order-photos.mjs';
import { driverMayUpload, storeStackPhoto, UPLOAD_WINDOW_DAYS } from '../../../_lib/stack-photos.mjs';

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);
  const stop = await driverMayUpload(db, { stopId: context.params.stopId, driverId: who.driverId,
    floorDate: addDays(businessToday(), -UPLOAD_WINDOW_DAYS) }).catch(() => null);
  if (!stop) return fail(404, 'NOT_FOUND', 'No such stop on your route', { fatal: true });
  /* A practice stop's photo is the phone's own: nothing is stored, and the phone stops trying. */
  if (stop.data_mode && stop.data_mode !== 'PRODUCTION') return ok({ skipped: 'NOT_PRODUCTION', photo_id: null, duplicate: false });
  const req = context.request;
  const ct = String(req.headers.get('content-type') || '').toLowerCase();
  const len = Number(req.headers.get('content-length') || 0);
  if (len > MAX_PHOTO_BYTES + 64 * 1024) return fail(413, 'TOO_LARGE', 'That photo is larger than ' + (MAX_PHOTO_BYTES / 1048576) + ' MB.', { fatal: true });
  if (!(ct.startsWith('image/') || ct.startsWith('application/octet-stream'))) {
    return fail(415, 'NOT_A_PHOTO', 'Send the photo as the raw image body.', { fatal: true });
  }
  const bytes = new Uint8Array(await req.arrayBuffer());
  const r = await storeStackPhoto(db, context.env.HSF_PHOTOS, { stop, driverId: who.driverId, bytes,
    clientPhotoId: req.headers.get('x-hsf-photo-id'), takenAt: req.headers.get('x-hsf-taken-at'),
    width: req.headers.get('x-hsf-width'), height: req.headers.get('x-hsf-height') });
  if (!r.ok) return fail(r.status, r.code, r.message, { fatal: !!r.fatal });
  return ok({ photo_id: r.photo.photo_id, duplicate: !!r.duplicate, uploaded_at: r.photo.uploaded_at });
});
