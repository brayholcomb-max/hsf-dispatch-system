/* GET /api/driver/order-photos/:photoId (order-photos-1)

   A photo the customer sent of where the wood goes, for the driver delivering that order. Device token only, and
   only a live photo of an order with a stop on THIS driver's own APPROVED route dated yesterday (Georgia) or later.
   Anything else (another driver's customer, a finished week, a removed photo, a photo that never existed) is the same
   404, so the endpoint never says whether somebody else's photo exists. The bucket is private; there is no public URL.

   The phone keeps the bytes in its own photo cache for no-signal driveways (driver-shared.mjs, cacheOrderPhotos). */

import { handler, unauthorized, forbidden, notFound, fail, requireDb } from '../../../_lib/http.mjs';
import { driverGuard } from '../../../_lib/auth.mjs';
import { businessToday, yesterdayOf } from '../../../_lib/business-date.mjs';
import { driverMayRead } from '../../../_lib/order-photos.mjs';

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);
  const row = await driverMayRead(db, { photoId: context.params.photoId, driverId: who.driverId,
    floorDate: yesterdayOf(businessToday()) }).catch(() => null);
  if (!row) return notFound('No such photo on your route');
  if (!context.env.HSF_PHOTOS) return fail(503, 'NO_STORAGE', 'Photo storage is not connected to this deployment');
  const obj = await context.env.HSF_PHOTOS.get(row.object_key);
  if (!obj) return notFound('No such photo on your route');
  return new Response(obj.body, { headers: {
    'Content-Type': row.content_type || 'image/jpeg', 'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff' } });
});
