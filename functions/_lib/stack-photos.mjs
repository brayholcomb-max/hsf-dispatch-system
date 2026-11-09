/* THE STACK PHOTO SAVES ITSELF TO HSF (price-photo-1, owner Bray 2026-11-09, migration 0125).
 *
 * "Make it so they can just press a button and it takes that photo... it saves automatically to the app and doesn't
 * even need to be sent to us." The after photo of the finished stack lived only on the driver's phone (the PHOTO event
 * said stored PHONE) until he texted it to the owner, or tapped "I texted it" (a claim, not a photo). On the weekend of
 * 11/7-11/8, 5 of 20 delivered stops never even claimed it was sent, and the owner saw no photo for 11.
 *
 * Now the phone uploads the photo by itself, from a queue that survives a reload and retries until HSF has it
 * (driver-sync.mjs createStackPhotoQueue on the phone, POST /api/driver/stop-photos/:stopId here). One module for every reader and writer:
 *
 *   driverMayUpload  the stop is on THIS driver's own route (approved or finished), dated within the last 14 days
 *   storeStackPhoto  validate (type sniffed from the bytes, size, a per-stop cap), bytes to R2, one photo_assets row;
 *                    the same phone id again is the same row (a retried upload never stores twice)
 *   stackPhotosForStops / stackPhotosForDay / stackPhotosForOrder   what the Operator shows, oldest first
 *
 * Bytes live only in R2 (env.HSF_PHOTOS, key stack-photos/<stop>/<32 hex>); the Operator reads them through
 * /api/operator/photos/:id (Operator token). No bucket bound is an honest 503 NO_STORAGE, never a pretend success. */

import { newId, nowIso } from './db.mjs';
import { sniffImageType, MAX_PHOTO_BYTES } from './order-photos.mjs';

export const MAX_STACK_PHOTOS_PER_STOP = 8;
export const UPLOAD_WINDOW_DAYS = 14;
export const STACK = 'STACK';

const dim = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 && n < 100000 ? n : null;
};
/* The phone's own id for one photo: short, plain, never a path. */
export function cleanClientPhotoId(v) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  return /^[A-Za-z0-9_-]{6,80}$/.test(s) ? s : null;
}
/* An ISO time the phone said; anything else is null (uploaded_at always says when HSF got it). */
export function cleanTakenAt(v) {
  const s = String(v || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

export const operatorStackPhotoUrl = (id) => '/api/operator/photos/' + encodeURIComponent(id);

/* The one question the upload asks: is this stop on THIS driver's own route? A stop on an approved or finished route of
   his, dated no earlier than 14 days ago (a phone that was offline over a weekend still gets its photos in). Another
   driver's stop, a draft, a canceled route, an old one: null, and the endpoint says the same 404 for all of them. */
export async function driverMayUpload(db, { stopId, driverId, floorDate }) {
  return db.prepare(
    `SELECT s.id, s.order_id, s.status, s.data_mode, r.id AS route_id, r.route_date, r.driver_id,
            o.package, o.service
       FROM route_stops s JOIN routes r ON r.id = s.route_id
       LEFT JOIN orders o ON o.id = s.order_id
      WHERE s.id = ? AND r.driver_id = ? AND r.status IN ('APPROVED', 'COMPLETED', 'COMPLETE')
        AND r.route_date >= ?`
  ).bind(stopId, driverId, floorDate).first();
}

function view(row) {
  return {
    photo_id: row.id,
    route_stop_id: row.route_stop_id || null,
    order_id: row.order_id || null,
    kind: row.kind || null,
    content_type: row.content_type || null,
    bytes: Number(row.bytes) || 0,
    width: row.width == null ? null : Number(row.width),
    height: row.height == null ? null : Number(row.height),
    taken_at: row.taken_at || null,
    uploaded_at: row.uploaded_at,
    url: operatorStackPhotoUrl(row.id)
  };
}

/* Store one stack photo. Returns { ok, photo, duplicate } or { ok:false, status, code, message, fatal }. `fatal` means a
   retry can never succeed (not a photo, too large, too many): the phone stops retrying and says so. */
export async function storeStackPhoto(db, bucket, { stop, driverId, bytes, clientPhotoId, takenAt, width, height }) {
  const clientId = cleanClientPhotoId(clientPhotoId);
  if (!clientId) return { ok: false, status: 400, code: 'BAD_PHOTO_ID', fatal: true, message: 'The photo needs the id the phone gave it.' };
  const existing = await db.prepare(
    `SELECT * FROM photo_assets WHERE route_stop_id = ? AND client_photo_id = ?`).bind(stop.id, clientId).first();
  if (existing) return { ok: true, duplicate: true, photo: view(existing) };
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || new ArrayBuffer(0));
  if (!buf.length) return { ok: false, status: 400, code: 'NO_PHOTO', fatal: false, message: 'No photo arrived. The phone tries again.' };
  if (buf.length > MAX_PHOTO_BYTES) {
    return { ok: false, status: 413, code: 'TOO_LARGE', fatal: true,
      message: 'That photo is ' + (buf.length / 1048576).toFixed(1) + ' MB. The most HSF keeps is ' + (MAX_PHOTO_BYTES / 1048576) + ' MB.' };
  }
  const type = sniffImageType(buf);
  if (!type) return { ok: false, status: 415, code: 'NOT_A_PHOTO', fatal: true, message: 'That file is not a JPEG, PNG, WebP or GIF photo.' };
  const live = await db.prepare(`SELECT COUNT(*) AS n FROM photo_assets WHERE route_stop_id = ? AND kind = ?`).bind(stop.id, STACK).first();
  if (live && Number(live.n) >= MAX_STACK_PHOTOS_PER_STOP) {
    return { ok: false, status: 409, code: 'TOO_MANY', fatal: true,
      message: 'This stop already has ' + MAX_STACK_PHOTOS_PER_STOP + ' stack photos. HSF has enough.' };
  }
  if (!bucket) return { ok: false, status: 503, code: 'NO_STORAGE', fatal: false, message: 'Photo storage is not connected, so nothing was saved. The phone keeps it and tries again.' };
  const id = newId('pho');
  const rand = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const key = 'stack-photos/' + stop.id + '/' + rand;
  await bucket.put(key, buf, { httpMetadata: { contentType: type },
    customMetadata: { route_stop_id: stop.id, order_id: stop.order_id || '', photo_id: id, kind: STACK } });
  /* The row only after R2 accepted the bytes: a row is a promise the photo can be read. */
  const head = bucket.head ? await bucket.head(key).catch(() => null) : { size: buf.length };
  if (!head || Number(head.size) !== buf.length) {
    return { ok: false, status: 502, code: 'STORE_FAILED', fatal: false, message: 'The photo did not save. The phone tries again.' };
  }
  const ts = nowIso();
  /* INSERT OR IGNORE: two retries racing each other land one row (the partial unique index), and the loser reads it. */
  await db.prepare(
    `INSERT OR IGNORE INTO photo_assets
       (id, object_key, route_stop_id, order_id, driver_id, delivery_date, package, service, content_type, bytes,
        source, uploaded_at, client_photo_id, kind, taken_at, width, height)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRIVER_UPLOAD', ?, ?, ?, ?, ?, ?)`
  ).bind(id, key, stop.id, stop.order_id || null, driverId || null, stop.route_date || null,
    stop.package ? String(stop.package).toUpperCase() : null, stop.service ? String(stop.service).toUpperCase() : null,
    type, buf.length, ts, clientId, STACK, cleanTakenAt(takenAt), dim(width), dim(height)).run();
  const row = await db.prepare(`SELECT * FROM photo_assets WHERE route_stop_id = ? AND client_photo_id = ?`).bind(stop.id, clientId).first();
  return { ok: true, duplicate: !!row && row.id !== id, photo: view(row) };
}

/* Stack photos of many stops, keyed by stop id, oldest first. A database without 0125 is an empty answer. */
export async function stackPhotosForStops(db, stopIds) {
  const ids = [...new Set((stopIds || []).filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const { results = [] } = await db.prepare(
      `SELECT * FROM photo_assets WHERE kind = ? AND route_stop_id IN (${chunk.map(() => '?').join(',')})
        ORDER BY COALESCE(taken_at, uploaded_at), id`
    ).bind(STACK, ...chunk).all().catch(() => ({ results: [] }));
    for (const r of results) {
      if (!out.has(r.route_stop_id)) out.set(r.route_stop_id, []);
      out.get(r.route_stop_id).push(view(r));
    }
  }
  return out;
}

export async function stackPhotosForOrder(db, orderId) {
  const { results = [] } = await db.prepare(
    `SELECT * FROM photo_assets WHERE kind = ? AND order_id = ? ORDER BY COALESCE(taken_at, uploaded_at), id`
  ).bind(STACK, orderId).all().catch(() => ({ results: [] }));
  return results.map(view);
}

/* THE DAY'S STACK PHOTOS, BY STOP (the Operator's day screen): every production stop on the day's approved or finished
   routes, in route order, with its photos, and the delivered stops that have none (said, never hidden). */
export async function stackPhotosForDay(db, date) {
  const { results: stops = [] } = await db.prepare(
    `SELECT s.id, s.order_id, s.stop_sequence, s.status, r.id AS route_id, r.driver_id, d.display_name AS driver_name,
            o.customer_name
       FROM route_stops s JOIN routes r ON r.id = s.route_id
       LEFT JOIN drivers d ON d.id = r.driver_id
       LEFT JOIN orders o ON o.id = s.order_id
      WHERE r.route_date = ? AND r.status IN ('APPROVED', 'COMPLETED', 'COMPLETE')
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION' AND COALESCE(s.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND UPPER(s.status) <> 'CANCELED'
      ORDER BY d.display_name, r.id, s.stop_sequence`
  ).bind(date).all().catch(() => ({ results: [] }));
  const photos = await stackPhotosForStops(db, stops.map((s) => s.id));
  const rows = stops.map((s) => ({
    stop_id: s.id, order_id: s.order_id, stop_number: s.stop_sequence == null ? null : Number(s.stop_sequence),
    status: s.status, driver_id: s.driver_id, driver_name: s.driver_name || null, customer_name: s.customer_name || null,
    delivered: String(s.status || '').toUpperCase() === 'COMPLETE',
    photos: photos.get(s.id) || []
  }));
  return {
    date,
    stops: rows,
    photo_count: rows.reduce((n, r) => n + r.photos.length, 0),
    delivered: rows.filter((r) => r.delivered).length,
    delivered_without_photo: rows.filter((r) => r.delivered && !r.photos.length).length
  };
}
