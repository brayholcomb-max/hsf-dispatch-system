/* PHOTOS ON THE ORDER, FOR THE DRIVER (order-photos-1, migration 0114).

   Customers text photos of where to stack, the rack, the gate. Those lived only in Quo, so the driver at the door
   never saw them. A photo is attached to the ORDER (the Operator's order sheet, or a script through the same
   Operator API) and the driver's route carries it, read live, next to the notes.

   One module for every reader and writer:
     storePhoto     validate (type sniffed from the bytes, size, count), put the bytes in R2, write the row
     listPhotos     the live photos of one order, oldest first (the order sheet)
     photosByOrder  the live photos of many orders in one query (the driver's route download)
     removePhoto    REMOVE: the row says deleted; the row and the object are kept
     driverMayRead  a photo of an order on THIS driver's own approved, current route, or nothing
     liveOrderUpdate  the notes / placement the driver should be shown when the order changed after approval

   Bytes live only in R2 (env.HSF_PHOTOS); no URL to the bucket is ever handed out. No bucket bound is an honest
   503 NO_STORAGE, never a pretend success. */

import { newId, nowIso } from './db.mjs';

export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;     /* a resized phone photo is ~0.3-0.6 MB; a Quo original a few MB */
export const MAX_PHOTOS_PER_ORDER = 12;
export const MAX_CAPTION = 200;

/* The four image kinds every phone browser draws. Read from the first bytes, never from a header a client set:
   a HEIC from an iPhone, a PDF or anything else is refused in words. */
export function sniffImageType(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (b.length >= 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47 &&
      b[4] === 0x0D && b[5] === 0x0A && b[6] === 0x1A && b[7] === 0x0A) return 'image/png';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
  return null;
}

export function cleanCaption(c) {
  const s = String(c === undefined || c === null ? '' : c).replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, MAX_CAPTION) : null;
}

const dim = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 && n < 100000 ? n : null;
};

/* What a photo looks like to a reader: no object key (that is storage, not information). */
function view(row, urlBase) {
  return {
    photo_id: row.id,
    order_id: row.order_id,
    caption: row.caption || null,
    content_type: row.content_type,
    bytes: Number(row.bytes) || 0,
    width: row.width == null ? null : Number(row.width),
    height: row.height == null ? null : Number(row.height),
    source: row.source || null,
    added_at: row.created_at,
    added_by: row.created_by || null,
    url: urlBase(row)
  };
}
export const operatorPhotoUrl = (row) => '/api/operator/orders/' + encodeURIComponent(row.order_id) + '/photos/' + encodeURIComponent(row.id);
export const driverPhotoUrl = (row) => '/api/driver/order-photos/' + encodeURIComponent(row.id);

export async function listPhotos(db, orderId) {
  const { results = [] } = await db.prepare(
    `SELECT * FROM order_photos WHERE order_id = ? AND deleted_at IS NULL ORDER BY created_at, id`
  ).bind(orderId).all();
  return results.map((r) => view(r, operatorPhotoUrl));
}

/* The live photos of every order on a route, keyed by order id, for the driver. A database without the table (the
   migration not applied yet) is an empty answer: the route still downloads. */
export async function photosByOrder(db, orderIds) {
  const ids = [...new Set((orderIds || []).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const { results = [] } = await db.prepare(
      `SELECT id, order_id, caption, content_type, bytes, width, height, source, created_at
         FROM order_photos WHERE deleted_at IS NULL AND order_id IN (${chunk.map(() => '?').join(',')})
        ORDER BY created_at, id`
    ).bind(...chunk).all().catch(() => ({ results: [] }));
    for (const r of results) {
      if (!out.has(r.order_id)) out.set(r.order_id, []);
      const v = view(r, driverPhotoUrl);
      /* The phone needs what to draw and where to ask; who added it is the office's business. */
      out.get(r.order_id).push({ photo_id: v.photo_id, caption: v.caption, content_type: v.content_type, bytes: v.bytes,
        width: v.width, height: v.height, added_at: v.added_at, url: v.url });
    }
  }
  return out;
}

/* Store one photo. `bytes` is an ArrayBuffer or Uint8Array. Returns { ok, photo } or { ok:false, status, code, message }. */
export async function storePhoto(db, bucket, { orderId, bytes, caption, width, height, source, actorId }) {
  const order = await db.prepare(`SELECT id FROM orders WHERE id = ?`).bind(orderId).first();
  if (!order) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such order' };
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || new ArrayBuffer(0));
  if (!buf.length) return { ok: false, status: 400, code: 'NO_PHOTO', message: 'No photo was sent.' };
  if (buf.length > MAX_PHOTO_BYTES) {
    return { ok: false, status: 413, code: 'TOO_LARGE',
      message: 'That photo is ' + (buf.length / 1048576).toFixed(1) + ' MB. The most HSF keeps is ' + (MAX_PHOTO_BYTES / 1048576) + ' MB.' };
  }
  const type = sniffImageType(buf);
  if (!type) {
    return { ok: false, status: 415, code: 'NOT_A_PHOTO',
      message: 'That file is not a JPEG, PNG, WebP or GIF photo. Save it as a JPEG and try again.' };
  }
  const live = await db.prepare(`SELECT COUNT(*) AS n FROM order_photos WHERE order_id = ? AND deleted_at IS NULL`)
    .bind(orderId).first();
  if (live && Number(live.n) >= MAX_PHOTOS_PER_ORDER) {
    return { ok: false, status: 409, code: 'TOO_MANY',
      message: 'This order already has ' + MAX_PHOTOS_PER_ORDER + ' photos. Remove one before adding another.' };
  }
  if (!bucket) {
    return { ok: false, status: 503, code: 'NO_STORAGE', message: 'Photo storage is not connected to this deployment, so nothing was saved.' };
  }
  const id = newId('oph');
  const rand = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const key = 'order-photos/' + orderId + '/' + rand;
  const ts = nowIso();
  await bucket.put(key, buf, { httpMetadata: { contentType: type }, customMetadata: { order_id: orderId, photo_id: id } });
  /* The row only after R2 accepted the bytes: a row is a promise the photo can be read. */
  const head = bucket.head ? await bucket.head(key).catch(() => null) : { size: buf.length };
  if (!head || Number(head.size) !== buf.length) {
    return { ok: false, status: 502, code: 'STORE_FAILED', message: 'The photo did not save. Nothing was added; try again.' };
  }
  await db.prepare(
    `INSERT INTO order_photos (id, order_id, object_key, caption, content_type, bytes, width, height, source, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, orderId, key, cleanCaption(caption), type, buf.length, dim(width), dim(height),
    source === 'API' ? 'API' : 'OPERATOR_UPLOAD', ts, actorId || null).run();
  const row = await db.prepare(`SELECT * FROM order_photos WHERE id = ?`).bind(id).first();
  return { ok: true, photo: view(row, operatorPhotoUrl) };
}

export async function removePhoto(db, { orderId, photoId, actorId }) {
  const row = await db.prepare(`SELECT * FROM order_photos WHERE id = ? AND order_id = ?`).bind(photoId, orderId).first();
  if (!row) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such photo on this order' };
  if (row.deleted_at) return { ok: true, already: true, photo_id: row.id };
  await db.prepare(`UPDATE order_photos SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL`)
    .bind(nowIso(), actorId || null, row.id).run();
  return { ok: true, photo_id: row.id };
}

/* THE ONE QUESTION THE DRIVER ENDPOINT ASKS: is this photo on an order this driver is delivering? Only a live photo,
   of an order with a stop that is not cancelled, on an APPROVED route of THIS driver dated yesterday (Georgia) or
   later, and only once that stop was frozen (sent). Another driver's customer, a finished week or a removed photo is
   the same 404 as a photo that never existed. */
export async function driverMayRead(db, { photoId, driverId, floorDate }) {
  return db.prepare(
    `SELECT p.id, p.object_key, p.content_type, p.bytes
       FROM order_photos p
      WHERE p.id = ? AND p.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id
                     WHERE s.order_id = p.order_id AND r.driver_id = ? AND r.status = 'APPROVED'
                       AND r.route_date >= ? AND s.status != 'CANCELED'
                       AND s.operational_snapshot_json IS NOT NULL AND TRIM(s.operational_snapshot_json) != '')`
  ).bind(photoId, driverId, floorDate).first();
}

/* NOTES AND PLACEMENT CHANGED AFTER THE ROUTE WAS SENT (Carbridge 10/31, Kenmore 11/1).

   The snapshot is the order as approved and is never rewritten. A note Lyle added afterwards ("Gate code 4417",
   "stack by the side door") sat in orders.notes and never reached the phone. The route now sends the order's own
   words beside the frozen ones, ONLY when they differ, so the phone can show them labelled as an update. Whitespace
   alone is not a change. Null when nothing changed. */
const same = (a, b) => String(a || '').replace(/\s+/g, ' ').trim() === String(b || '').replace(/\s+/g, ' ').trim();
export function liveOrderUpdate(snapshot, live) {
  const snap = snapshot || {};
  const o = live || {};
  const notesChanged = !same(snap.notes, o.notes);
  const placementChanged = !same(snap.placement_access, o.placement_access);
  if (!notesChanged && !placementChanged) return null;
  return {
    notes: notesChanged ? String(o.notes || '').trim() : null,
    notes_changed: notesChanged,
    placement_access: placementChanged ? String(o.placement_access || '').trim() : null,
    placement_changed: placementChanged,
    updated_at: o.updated_at || null,
    label: 'Updated by HSF after your route was sent'
  };
}

/* The request body, either way a photo arrives: multipart/form-data (the order sheet: "photo" + "caption" + "width" +
   "height"), or the raw image as the body (a script: Content-Type image/*, caption in X-HSF-Caption, URI-encoded so a
   caption is never in a URL). Returns { bytes, caption, width, height } or { error }. */
export async function readPhotoRequest(request) {
  const ct = String(request.headers.get('content-type') || '').toLowerCase();
  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_PHOTO_BYTES + 64 * 1024) return { error: { status: 413, code: 'TOO_LARGE', message: 'That photo is larger than ' + (MAX_PHOTO_BYTES / 1048576) + ' MB.' } };
  const decode = (v) => { try { return v ? decodeURIComponent(String(v)) : null; } catch { return String(v); } };
  if (ct.startsWith('multipart/form-data')) {
    let form;
    try { form = await request.formData(); } catch { return { error: { status: 400, code: 'BAD_REQUEST', message: 'The upload was cut off. Try again.' } }; }
    const file = form.get('photo') || form.get('file');
    if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') {
      return { error: { status: 400, code: 'NO_PHOTO', message: 'No photo was sent (the form field is "photo").' } };
    }
    return { bytes: new Uint8Array(await file.arrayBuffer()), caption: form.get('caption'),
      width: form.get('width'), height: form.get('height') };
  }
  if (ct.startsWith('image/') || ct.startsWith('application/octet-stream')) {
    return { bytes: new Uint8Array(await request.arrayBuffer()), caption: decode(request.headers.get('x-hsf-caption')),
      width: request.headers.get('x-hsf-width'), height: request.headers.get('x-hsf-height') };
  }
  return { error: { status: 415, code: 'NOT_A_PHOTO', message: 'Send the photo as multipart/form-data (field "photo") or as the raw image body.' } };
}
