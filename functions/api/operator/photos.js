/* /api/operator/photos — completion photo gallery.

   Architecture: bytes in R2, searchable metadata in D1. The gallery reads D1
   only; image bytes are streamed from R2 through /api/operator/photos/:id so no
   public bucket URL is ever exposed.

     GET  ?date=&driver_id=&package=   → searchable metadata list
     POST { object_key, route_stop_id, ... }  → register metadata for an upload

   If the R2 binding (HSF_PHOTOS) is absent, metadata still works and the
   gallery reports storage_bound: false rather than pretending. */

import { handler, ok, badRequest, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);

  const clauses = [], binds = [];
  const date = url.searchParams.get('date');
  const driverId = url.searchParams.get('driver_id');
  const pkg = url.searchParams.get('package');
  if (date) { clauses.push('p.delivery_date = ?'); binds.push(date); }
  if (driverId) { clauses.push('p.driver_id = ?'); binds.push(driverId); }
  if (pkg) { clauses.push('p.package = ?'); binds.push(String(pkg).toUpperCase()); }
  const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';

  const { results = [] } = await db.prepare(
    `SELECT p.*, o.customer_name, d.display_name AS driver_name
       FROM photo_assets p
       LEFT JOIN orders o ON o.id = p.order_id
       LEFT JOIN drivers d ON d.id = p.driver_id
       ${where}
      ORDER BY p.uploaded_at DESC LIMIT 200`
  ).bind(...binds).all();

  return ok({
    storage_bound: !!context.env.HSF_PHOTOS,
    storage_note: context.env.HSF_PHOTOS
      ? 'Bytes are in R2; this list is D1 metadata.'
      : 'R2 bucket not bound yet — metadata only. Bind HSF_PHOTOS to serve bytes.',
    count: results.length,
    photos: results.map((p) => ({ ...p, url: '/api/operator/photos/' + p.id }))
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJsonSafe(context.request);
  if (!body) return badRequest('Body is not valid JSON');
  if (!body.object_key) return badRequest('object_key is required');

  /* Metadata is joined to the delivery so the gallery is searchable rather than
     being an endless photo stream. */
  let stopContext = null;
  if (body.route_stop_id) {
    stopContext = await db.prepare(
      `SELECT s.id, s.order_id, r.driver_id, r.route_date, o.package, o.service
         FROM route_stops s JOIN routes r ON r.id = s.route_id JOIN orders o ON o.id = s.order_id
        WHERE s.id = ?`
    ).bind(body.route_stop_id).first();
  }

  const id = newId('pho');
  const ts = nowIso();
  await db.prepare(
    `INSERT INTO photo_assets
       (id, object_key, route_stop_id, order_id, driver_id, delivery_date, package, service,
        content_type, bytes, source, qc_flag, uploaded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, String(body.object_key),
    body.route_stop_id || null,
    body.order_id || (stopContext && stopContext.order_id) || null,
    body.driver_id || (stopContext && stopContext.driver_id) || null,
    body.delivery_date || (stopContext && stopContext.route_date) || null,
    (body.package || (stopContext && stopContext.package) || null),
    (body.service || (stopContext && stopContext.service) || null),
    body.content_type || 'image/jpeg',
    body.bytes === undefined || body.bytes === null ? null : Math.round(Number(body.bytes)),
    body.source || 'DRIVER_UPLOAD', body.qc_flag || null, ts).run();

  await audit(db, { actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator', action: 'PHOTO_REGISTER',
    entityType: 'photo', entityId: id, after: { object_key: body.object_key, stop: body.route_stop_id || null } });

  return ok({ photo_id: id, url: '/api/operator/photos/' + id });
});

async function readJsonSafe(request) {
  try { const t = await request.text(); return t ? JSON.parse(t) : {}; } catch { return null; }
}
