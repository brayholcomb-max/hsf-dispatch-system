/* GET /api/operator/stack-photos?date=YYYY-MM-DD — the day's stack photos, stop by stop (price-photo-1, owner 11/9).

   What the drivers' phones saved by themselves (POST /api/driver/stop-photos/:stopId): every production stop on the
   day's approved routes in route order, with its photos (oldest first; each url is /api/operator/photos/:id, Operator
   token), and the delivered stops that have no photo, counted out loud. Read-only: a GET writes nothing. */

import { handler, ok, badRequest } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { stackPhotosForDay } from '../../_lib/stack-photos.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  const date = new URL(context.request.url).searchParams.get('date') || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('date=YYYY-MM-DD is required');
  const day = await stackPhotosForDay(db, date);
  return ok({ ...day, storage_bound: !!context.env.HSF_PHOTOS });
});
