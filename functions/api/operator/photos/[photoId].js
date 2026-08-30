/* GET /api/operator/photos/:photoId — stream the bytes from R2.
   Operator-authenticated; the bucket itself is never public, and a driver token
   cannot reach this route at all. */

import { handler, notFound, fail, requireDb } from '../../../_lib/http.mjs';
import { requireOperator } from '../../../_lib/guard.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const row = await db.prepare(`SELECT * FROM photo_assets WHERE id = ?`).bind(context.params.photoId).first();
  if (!row) return notFound('No such photo');
  if (!context.env.HSF_PHOTOS) {
    return fail(503, 'NO_STORAGE', 'R2 bucket HSF_PHOTOS is not bound to this deployment', { object_key: row.object_key });
  }
  const obj = await context.env.HSF_PHOTOS.get(row.object_key);
  if (!obj) return notFound('The object is no longer in storage');
  return new Response(obj.body, {
    headers: {
      'Content-Type': row.content_type || 'image/jpeg',
      'Cache-Control': 'private, max-age=300'
    }
  });
});
