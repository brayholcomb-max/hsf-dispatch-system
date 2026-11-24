/* PHOTOS ON THE ORDER, FOR THE DRIVER, AND NOTES THAT CHANGED AFTER APPROVAL (order-photos-1, migration 0114,
 * Operator 5.0H.155.0 / Driver 4.29.0 / hsf-driver-v106).
 *
 * Owner (asked for a while): customers text photos of where to stack, the rack, the gate; they lived only in Quo and
 * the driver never saw them. And twice (Carbridge 10/31, Kenmore 11/1) a note Lyle added after the route was approved
 * never reached the driver, because the route endpoint read only the frozen snapshot.
 *
 *   1  pure: the type is read from the bytes, captions are cleaned, liveOrderUpdate says only what changed
 *   2  the Operator API: multipart and raw body, every refusal in words, no storage = 503 and nothing saved, the cap
 *   3  the order sheet carries the photos; the bytes come back through the Operator token
 *   4  the driver's route: photos read LIVE (added after approval), withheld stops carry none, never a bucket key;
 *      a note / placement changed after approval is sent as order_update and the snapshot is not rewritten
 *   5  the driver photo endpoint: own route only; another driver, a removed photo, a finished week, no token: refused
 *   6  REMOVE: off the sheet and the route, the row and the object kept, audited
 *   7  the phone: the seed, refreshStopLive on a started stop (said once), a foreign url refused
 *   8  the daily plan packet prints the live note; export, migration, wrangler binding, labels
 *
 * No server: an in-memory D1 with every migration applied and an in-memory bucket.   node tests/backend/order-photos.test.mjs */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { freshDb, ins } from './_memory-db.mjs';
import { sniffImageType, cleanCaption, liveOrderUpdate, MAX_PHOTO_BYTES, MAX_PHOTOS_PER_ORDER } from '../../functions/_lib/order-photos.mjs';
import { onRequestGet as listGet, onRequestPost as photoPost } from '../../functions/api/operator/orders/[orderId]/photos.js';
import { onRequestGet as bytesGet, onRequestDelete as photoDelete } from '../../functions/api/operator/orders/[orderId]/photos/[photoId].js';
import { onRequestGet as driverPhotoGet } from '../../functions/api/driver/order-photos/[photoId].js';
import { onRequestGet as orderGet, onRequestPatch as orderPatch } from '../../functions/api/operator/orders/[orderId].js';
import { onRequestGet as routeCurrent } from '../../functions/api/driver/route/current.js';
import { onRequestGet as packetGet } from '../../functions/api/operator/fallback-packet.js';
import { stopSeedFromSnapshot, refreshStopLive, orderPhotosSeed, liveUpdateSeed } from '../../driver-sync.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let passes = 0, failures = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* Bytes that start like each kind of photo (the server reads only the first bytes). */
const JPEG = (n = 2048, fill = 7) => { const b = new Uint8Array(n).fill(fill); b.set([0xFF, 0xD8, 0xFF, 0xE0]); return b; };
const PNG = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0]);
const HEIC = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
const PDF = new TextEncoder().encode('%PDF-1.7 not a photo');

function memoryBucket() {
  const m = new Map();
  return {
    m,
    put: async (k, v, o) => { const b = v instanceof Uint8Array ? v : new Uint8Array(v); m.set(k, { b, ct: o && o.httpMetadata && o.httpMetadata.contentType, meta: o && o.customMetadata }); return { key: k, size: b.length }; },
    head: async (k) => (m.has(k) ? { key: k, size: m.get(k).b.length } : null),
    get: async (k) => (m.has(k) ? { body: m.get(k).b, size: m.get(k).b.length } : null),
    delete: async (k) => { m.delete(k); }
  };
}

console.log('\n== 1. pure: what a photo is, the caption, what changed ==');
{
  eq('JPEG, PNG, WebP and GIF are read from the bytes', [JPEG(), PNG, WEBP, GIF].map(sniffImageType), ['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
  eq('a HEIC, a PDF and nothing are not photos', [HEIC, PDF, new Uint8Array(0)].map(sniffImageType), [null, null, null]);
  eq('a caption is trimmed, one line, at most 200 characters', [cleanCaption('  Stack between\n these two trees  '), cleanCaption(''), cleanCaption('x'.repeat(250)).length],
    ['Stack between these two trees', null, 200]);
  eq('same notes and placement: no update', liveOrderUpdate({ notes: 'Gate code 4417', placement_access: 'Left side' }, { notes: ' Gate code  4417 ', placement_access: 'Left side' }), null);
  const u = liveOrderUpdate({ notes: '', placement_access: 'Left side' }, { notes: 'Dog in the yard, text first', placement_access: 'Left side' });
  eq('a note added after approval: notes only', [u.notes_changed, u.notes, u.placement_changed, u.placement_access], [true, 'Dog in the yard, text first', false, null]);
  const c = liveOrderUpdate({ notes: 'Old gate code 1111', placement_access: '' }, { notes: '', placement_access: 'Stack by the side door' });
  eq('a cleared note and a new placement: both, the cleared one empty', [c.notes_changed, c.notes, c.placement_changed, c.placement_access], [true, '', true, 'Stack by the side door']);
  eq('the label the phone shows', c.label, 'Updated by HSF after your route was sent');
}

/* ---------- a world: an order on an approved route, a driver with a paired phone ---------- */
const { raw, db } = freshDb();
const bucket = memoryBucket();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin', HSF_PHOTOS: bucket };
const ctx = (url, { method = 'GET', body, headers = {}, params = {}, auth = 'Bearer test-admin', e = env } = {}) => ({
  request: new Request('https://hsf.test' + url, { method, headers: { ...(auth ? { Authorization: auth } : {}), ...headers }, body }),
  env: e, params, waitUntil: () => {} });
const jsonOf = async (r) => ({ status: r.status, data: await r.json().catch(() => null) });
const ts = '2031-01-01T12:00:00.000Z';
const DAY = addDays(businessToday(), 1);
const OLD_DAY = addDays(businessToday(), -9);
const mkOrder = (id, name, extra = {}) => ins(raw, 'orders', { id, customer_name: name, phone: '(555) 010-01' + id.slice(-2), address: id.slice(-2) + ' Zzlaurel Bend Ct, Cumming, GA 30040',
  package: 'JUNIOR', service: 'STACKED', order_status: 'ASSIGNED', amount_due_cents: 29500, requested_date: DAY, planned_date: DAY,
  canonical_key: 'ck_' + id, created_at: ts, updated_at: ts, revision: 1, ...extra });
mkOrder('ord_ph_01', 'Martha Carbridge', { notes: '', placement_access: 'Left of the garage' });
mkOrder('ord_ph_02', 'Dale Kenmore', { notes: 'Gate code 1111', placement_access: '' });
mkOrder('ord_ph_03', 'Nora Whellingham', {});
mkOrder('ord_ph_04', 'Owen Pruitt', {});   /* on another driver's route */
mkOrder('ord_ph_05', 'Lena Archer', { requested_date: OLD_DAY, planned_date: OLD_DAY });   /* a finished week */
for (const [id, name] of [['drv_ph_a', 'Warrick Carter'], ['drv_ph_b', 'Milo Holden']]) {
  ins(raw, 'drivers', { id, display_name: name, active: 1, created_at: ts, updated_at: ts });
}
const tokA = 'tok_ph_a_' + Math.random().toString(36).slice(2), tokB = 'tok_ph_b_' + Math.random().toString(36).slice(2);
ins(raw, 'driver_devices', { id: 'dev_ph_a', driver_id: 'drv_ph_a', device_token_hash: createHash('sha256').update(tokA).digest('hex'), active: 1, created_at: ts });
ins(raw, 'driver_devices', { id: 'dev_ph_b', driver_id: 'drv_ph_b', device_token_hash: createHash('sha256').update(tokB).digest('hex'), active: 1, created_at: ts });
const route = (id, driver, day) => ins(raw, 'routes', { id, route_date: day, driver_id: driver, status: 'APPROVED', version: 1, approved_at: ts,
  created_at: ts, updated_at: ts, data_mode: 'PRODUCTION', load_count: 1 });
route('rte_ph_a', 'drv_ph_a', DAY); route('rte_ph_b', 'drv_ph_b', DAY); route('rte_ph_old', 'drv_ph_a', OLD_DAY);
const snapOf = (oid) => { const o = raw.prepare('SELECT * FROM orders WHERE id = ?').get(oid);
  return JSON.stringify({ order_id: oid, name: o.customer_name, address: o.address, pkg: 'JUNIOR', service: 'STACKED', items: [{ package: 'JUNIOR', quantity: 1 }],
    amount_due_cents: 29500, payment_obligation: 'PAYMENT_DUE', notes: o.notes || '', placement_access: o.placement_access || '' }); };
const stop = (id, rid, oid, seq, status = 'PENDING') => ins(raw, 'route_stops', { id, route_id: rid, order_id: oid, stop_sequence: seq, status,
  operational_snapshot_json: snapOf(oid), finalized_amount_cents: 29500, finalized_basis: 'APPROVAL:rev1', load_index: 1, load_je: 1,
  planned_arrival_min: 540 + seq * 40, planned_departure_min: 560 + seq * 40, created_at: ts, updated_at: ts });
stop('stp_ph_1', 'rte_ph_a', 'ord_ph_01', 1);
stop('stp_ph_2', 'rte_ph_a', 'ord_ph_02', 2);
stop('stp_ph_3', 'rte_ph_a', 'ord_ph_03', 3);
stop('stp_ph_4', 'rte_ph_b', 'ord_ph_04', 1);
stop('stp_ph_5', 'rte_ph_old', 'ord_ph_05', 1, 'COMPLETE');
const frozenBefore = raw.prepare(`SELECT id, operational_snapshot_json FROM route_stops ORDER BY id`).all();

const multipart = (bytes, fields = {}, type = 'image/jpeg') => {
  const fd = new FormData();
  fd.append('photo', new Blob([bytes], { type }), 'photo.jpg');
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return fd;
};
const post = async (oid, body, headers = {}, e = env) => jsonOf(await photoPost(ctx('/api/operator/orders/' + oid + '/photos', { method: 'POST', body, headers, params: { orderId: oid }, e })));

console.log('\n== 2. the Operator API: add a photo, every refusal in words ==');
let p1, p2, p3;
{
  const a = await post('ord_ph_01', multipart(JPEG(4096), { caption: '  Stack between these two trees ', width: '1600', height: '1200' }));
  eq('the order sheet\'s upload (multipart): saved', a.status, 200);
  p1 = a.data.photo;
  eq('  JPEG read from the bytes, the caption cleaned, the size and dimensions kept', [p1.content_type, p1.caption, p1.bytes, p1.width, p1.height, p1.source],
    ['image/jpeg', 'Stack between these two trees', 4096, 1600, 1200, 'OPERATOR_UPLOAD']);
  ok('  the url is the Operator\'s own photo endpoint, never a bucket key', p1.url === '/api/operator/orders/ord_ph_01/photos/' + p1.photo_id && !('object_key' in p1), p1);
  const row = raw.prepare('SELECT * FROM order_photos WHERE id = ?').get(p1.photo_id);
  ok('  the row: server-made key under order-photos/<order>/, by ADMIN', /^order-photos\/ord_ph_01\/[0-9a-f]{32}$/.test(row.object_key) && row.created_by === 'ADMIN' && !row.deleted_at, row);
  ok('  the bytes are in the bucket under that key, typed', bucket.m.has(row.object_key) && bucket.m.get(row.object_key).ct === 'image/jpeg' && bucket.m.get(row.object_key).b.length === 4096);
  ok('  audited', !!raw.prepare(`SELECT 1 FROM audit_log WHERE action = 'ORDER_PHOTO_ADD' AND entity_id = 'ord_ph_01'`).get());

  const r = await post('ord_ph_02', PNG, { 'Content-Type': 'image/png', 'X-HSF-Caption': encodeURIComponent('The rack — left side of the house') });
  eq('a script\'s raw body (a photo from Quo): saved, caption from X-HSF-Caption', [r.status, r.data.photo.content_type, r.data.photo.caption, r.data.photo.source],
    [200, 'image/png', 'The rack — left side of the house', 'API']);
  p2 = r.data.photo;
  const lie = await post('ord_ph_03', WEBP, { 'Content-Type': 'image/jpeg' });
  eq('a header that lies is not trusted: the bytes say WebP', [lie.status, lie.data.photo.content_type], [200, 'image/webp']);
  p3 = lie.data.photo;

  const heic = await post('ord_ph_03', multipart(HEIC, {}, 'image/heic'));
  eq('a HEIC: 415 NOT_A_PHOTO, in words', [heic.status, heic.data.error.code, /Save it as a JPEG/.test(heic.data.error.message)], [415, 'NOT_A_PHOTO', true]);
  const pdf = await post('ord_ph_03', PDF, { 'Content-Type': 'application/octet-stream' });
  eq('a PDF: 415', pdf.status, 415);
  const json = await post('ord_ph_03', JSON.stringify({ photo: 'x' }), { 'Content-Type': 'application/json' });
  eq('JSON is not an upload: 415 with how to send one', [json.status, /multipart\/form-data/.test(json.data.error.message)], [415, true]);
  const empty = await post('ord_ph_03', new Uint8Array(0), { 'Content-Type': 'image/jpeg' });
  eq('no bytes: 400 NO_PHOTO', [empty.status, empty.data.error.code], [400, 'NO_PHOTO']);
  const noField = new FormData(); noField.append('caption', 'no file');
  eq('a form with no photo field: 400 NO_PHOTO', (await post('ord_ph_03', noField)).data.error.code, 'NO_PHOTO');
  const big = await post('ord_ph_03', JPEG(MAX_PHOTO_BYTES + 1), { 'Content-Type': 'image/jpeg' });
  eq('over 8 MB: 413 TOO_LARGE', [big.status, big.data.error.code], [413, 'TOO_LARGE']);
  const none = await post('ord_nope', JPEG(), { 'Content-Type': 'image/jpeg' });
  eq('no such order: 404', none.status, 404);
  const before = raw.prepare('SELECT COUNT(*) AS n FROM order_photos').get().n;
  const nostore = await post('ord_ph_03', JPEG(), { 'Content-Type': 'image/jpeg' }, { ...env, HSF_PHOTOS: undefined });
  eq('no bucket bound: 503 NO_STORAGE, nothing saved', [nostore.status, nostore.data.error.code, raw.prepare('SELECT COUNT(*) AS n FROM order_photos').get().n], [503, 'NO_STORAGE', before]);
  const anon = await jsonOf(await photoPost(ctx('/api/operator/orders/ord_ph_03/photos', { method: 'POST', body: JPEG(), headers: { 'Content-Type': 'image/jpeg' }, params: { orderId: 'ord_ph_03' }, auth: '' })));
  eq('no Operator token: 401', anon.status, 401);
  const asDriver = await jsonOf(await photoPost(ctx('/api/operator/orders/ord_ph_03/photos', { method: 'POST', body: JPEG(), headers: { 'Content-Type': 'image/jpeg' }, params: { orderId: 'ord_ph_03' }, auth: 'Bearer ' + tokA })));
  eq('a driver token cannot add one: 401', asDriver.status, 401);

  /* The cap, on an order of its own. */
  mkOrder('ord_ph_99', 'Cap Fixture');
  let last = null;
  for (let i = 0; i < MAX_PHOTOS_PER_ORDER; i++) last = await post('ord_ph_99', JPEG(64, i), { 'Content-Type': 'image/jpeg' });
  eq('twelve photos on one order: all saved', last.data.photos.length, MAX_PHOTOS_PER_ORDER);
  const over = await post('ord_ph_99', JPEG(64), { 'Content-Type': 'image/jpeg' });
  eq('a thirteenth: 409 TOO_MANY, in words', [over.status, over.data.error.code, /Remove one/.test(over.data.error.message)], [409, 'TOO_MANY', true]);
}

console.log('\n== 3. the order sheet carries them; the bytes come back through the Operator token ==');
{
  const sheet = await jsonOf(await orderGet(ctx('/api/operator/orders/ord_ph_01', { params: { orderId: 'ord_ph_01' } })));
  eq('GET /orders/:id has the photos and says storage is connected', [sheet.status, sheet.data.photos.map((p) => p.photo_id), sheet.data.photo_storage_bound], [200, [p1.photo_id], true]);
  const list = await jsonOf(await listGet(ctx('/api/operator/orders/ord_ph_01/photos', { params: { orderId: 'ord_ph_01' } })));
  eq('GET /orders/:id/photos: the same list', list.data.photos.map((p) => p.caption), ['Stack between these two trees']);
  const b = await bytesGet(ctx(p1.url, { params: { orderId: 'ord_ph_01', photoId: p1.photo_id } }));
  const got = new Uint8Array(await b.arrayBuffer());
  eq('the bytes, typed, private', [b.status, b.headers.get('content-type'), got.length, got[0], b.headers.get('cache-control')], [200, 'image/jpeg', 4096, 0xFF, 'private, max-age=300']);
  const wrongOrder = await bytesGet(ctx('/x', { params: { orderId: 'ord_ph_02', photoId: p1.photo_id } }));
  eq('a photo asked for under another order: 404', wrongOrder.status, 404);
}

console.log('\n== 4. the driver\'s route: photos and notes read live, the snapshot untouched ==');
const routeFor = async (tok, qs = '') => jsonOf(await routeCurrent(ctx('/api/driver/route/current?date=' + DAY + qs, { auth: 'Bearer ' + tok })));
let full;
{
  full = await routeFor(tokA);
  eq('the route is served', full.status, 200);
  const by = Object.fromEntries(full.data.stops.map((s) => [s.order_id, s]));
  eq('Carbridge\'s photo is on her stop, with the caption, through the driver endpoint', by.ord_ph_01.photos.map((p) => [p.caption, p.url]),
    [['Stack between these two trees', '/api/driver/order-photos/' + p1.photo_id]]);
  ok('  no object key, no uploader, nothing about storage', JSON.stringify(full.data).indexOf('order-photos/ord_') === -1 && !('added_by' in by.ord_ph_01.photos[0]));
  eq('nothing changed on the orders yet: no order_update', [by.ord_ph_01.order_update, by.ord_ph_02.order_update], [null, null]);

  /* A photo added AFTER approval, through the same API: the next download has it. */
  const late = await post('ord_ph_02', multipart(JPEG(512, 3), { caption: 'Gate is on the left' }));
  const again = await routeFor(tokA);
  const k = again.data.stops.find((s) => s.order_id === 'ord_ph_02');
  eq('a photo added after the route was approved reaches the route (read live)', k.photos.map((p) => p.caption), ['The rack — left side of the house', 'Gate is on the left']);

  /* Lyle adds a note and changes the placement after approval, through the order sheet's own PATCH. */
  const o1 = raw.prepare('SELECT revision FROM orders WHERE id = ?').get('ord_ph_01');
  const patch = await jsonOf(await orderPatch(ctx('/api/operator/orders/ord_ph_01', { method: 'PATCH', params: { orderId: 'ord_ph_01' },
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expected_revision: o1.revision, notes: 'Dog in the back yard. Text before you open the gate.' }) })));
  ok('Lyle saves a note on Carbridge\'s order after approval (Carbridge 10/31)', patch.status === 200, patch.data);
  const o2 = raw.prepare('SELECT revision FROM orders WHERE id = ?').get('ord_ph_02');
  const patch2 = await jsonOf(await orderPatch(ctx('/api/operator/orders/ord_ph_02', { method: 'PATCH', params: { orderId: 'ord_ph_02' },
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expected_revision: o2.revision, placement_access: 'Stack by the side door, not the front' }) })));
  ok('and a placement on Kenmore\'s (Kenmore 11/1)', patch2.status === 200, patch2.data);
  const after = await routeFor(tokA);
  const byA = Object.fromEntries(after.data.stops.map((s) => [s.order_id, s]));
  eq('Carbridge: the new note, labelled as an update; placement unchanged', [byA.ord_ph_01.order_update.notes_changed, byA.ord_ph_01.order_update.notes,
    byA.ord_ph_01.order_update.placement_changed], [true, 'Dog in the back yard. Text before you open the gate.', false]);
  eq('  the snapshot still says what was approved', byA.ord_ph_01.snapshot.notes, '');
  eq('Kenmore: the new placement; the note unchanged', [byA.ord_ph_02.order_update.placement_access, byA.ord_ph_02.order_update.notes_changed],
    ['Stack by the side door, not the front', false]);
  eq('Whellingham: nothing changed, nothing sent', byA.ord_ph_03.order_update, null);
  const frozenAfter = raw.prepare(`SELECT id, operational_snapshot_json FROM route_stops ORDER BY id`).all();
  eq('no route_stops snapshot was rewritten by any of it', JSON.stringify(frozenAfter), JSON.stringify(frozenBefore));

  const list = await routeFor(tokA, '&view=list');
  const future = list.data.stops.filter((s) => s.detail_withheld);
  ok('the list view: a withheld future stop carries no photos and no note update', future.length > 0 &&
    future.every((s) => !('photos' in s) && !('order_update' in s)), future.map((s) => Object.keys(s)));
  const other = await routeFor(tokB);
  eq('the other driver\'s route carries only his customer, no photo of hers', other.data.stops.map((s) => [s.order_id, s.photos.length]), [['ord_ph_04', 0]]);
}

console.log('\n== 5. the driver photo endpoint: his own route only ==');
const dget = async (pid, tok) => driverPhotoGet(ctx('/api/driver/order-photos/' + pid, { params: { photoId: pid }, auth: tok ? 'Bearer ' + tok : '' }));
{
  const r = await dget(p1.photo_id, tokA);
  const b = new Uint8Array(await r.arrayBuffer());
  eq('Warrick Carter gets Carbridge\'s photo: the bytes, typed, not cached by the network', [r.status, r.headers.get('content-type'), b.length, r.headers.get('cache-control')],
    [200, 'image/jpeg', 4096, 'private, no-store']);
  eq('Milo Holden (another driver) asking for it: 404', (await dget(p1.photo_id, tokB)).status, 404);
  eq('no token: 401', (await dget(p1.photo_id, null)).status, 401);
  eq('the admin secret is not a device: 401', (await dget(p1.photo_id, 'test-admin')).status, 401);
  eq('a photo that does not exist: the same 404', (await dget('oph_nope', tokA)).status, 404);
  const old = await post('ord_ph_05', JPEG(), { 'Content-Type': 'image/jpeg' });
  eq('a photo of a customer from a finished week (his own route, nine days ago): 404', (await dget(old.data.photo.photo_id, tokA)).status, 404);
  eq('Whellingham\'s WebP: 200 while she is on his route', (await dget(p3.photo_id, tokA)).status, 200);
  mkOrder('ord_ph_06', 'Ruth Calloway');
  stop('stp_ph_6', 'rte_ph_a', 'ord_ph_06', 4);
  const gone = await post('ord_ph_06', JPEG(), { 'Content-Type': 'image/jpeg' });
  eq('  a customer on his route: 200', (await dget(gone.data.photo.photo_id, tokA)).status, 200);
  raw.prepare(`UPDATE route_stops SET status = 'CANCELED' WHERE id = 'stp_ph_6'`).run();
  eq('  the same customer cancelled off his route: 404', (await dget(gone.data.photo.photo_id, tokA)).status, 404);
  const noStore = await driverPhotoGet(ctx('/x', { params: { photoId: p1.photo_id }, auth: 'Bearer ' + tokA, e: { ...env, HSF_PHOTOS: undefined } }));
  eq('no bucket bound: 503', noStore.status, 503);
}

console.log('\n== 6. REMOVE: off the sheet and the route; the row and the object kept ==');
{
  const del = async () => jsonOf(await photoDelete(ctx(p2.url, { method: 'DELETE', params: { orderId: 'ord_ph_02', photoId: p2.photo_id } })));
  const d1 = await del();
  eq('removed, and the list no longer has it', [d1.status, d1.data.photos.map((p) => p.caption)], [200, ['Gate is on the left']]);
  const d2 = await del();
  eq('removing twice is fine (already)', [d2.status, d2.data.already], [200, true]);
  const row = raw.prepare('SELECT * FROM order_photos WHERE id = ?').get(p2.photo_id);
  ok('the row is kept, marked deleted by ADMIN; the object stays in the bucket', !!row.deleted_at && row.deleted_by === 'ADMIN' && bucket.m.has(row.object_key), row);
  eq('  audited once', raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'ORDER_PHOTO_REMOVE'`).get().n, 1);
  const r = await routeFor(tokA);
  eq('the driver\'s next download no longer has it', r.data.stops.find((s) => s.order_id === 'ord_ph_02').photos.map((p) => p.caption), ['Gate is on the left']);
  eq('and the driver endpoint refuses it', (await dget(p2.photo_id, tokA)).status, 404);
  eq('a photo id under the wrong order cannot be removed: 404',
    (await jsonOf(await photoDelete(ctx('/x', { method: 'DELETE', params: { orderId: 'ord_ph_03', photoId: p1.photo_id } })))).status, 404);
  full = r;
}

console.log('\n== 7. the phone: the seed, the refresh on a started stop, a foreign url refused ==');
{
  const rs = full.data.stops.find((s) => s.order_id === 'ord_ph_01');
  const seed = stopSeedFromSnapshot(rs);
  eq('the seed keeps the photos (id, caption, the driver url) and the update', [seed.orderPhotos.map((p) => [p.id, p.caption, p.url]), seed.liveUpdate.notesChanged, seed.liveUpdate.notes],
    [[[p1.photo_id, 'Stack between these two trees', '/api/driver/order-photos/' + p1.photo_id]], true, 'Dog in the back yard. Text before you open the gate.']);
  eq('  and the approved note stays the stop\'s own note', seed.notes, '');
  eq('an older server (no fields): no update, no photos', [liveUpdateSeed({}), orderPhotosSeed({})], [null, []]);
  eq('a url that is not the driver photo endpoint is dropped', orderPhotosSeed({ photos: [{ photo_id: 'x', url: 'https://bucket.example/x.jpg' }, { photo_id: 'y', url: '/api/operator/orders/o/photos/y' }] }), []);

  /* A phone that downloaded before the note and the photos: Carbridge's stop already STARTED (parked). */
  const held = [
    { sharedOrderId: 'ord_ph_01', sharedStopId: 'stp_ph_1', status: 'PENDING', name: 'Martha Carbridge', flow: { parked: true }, notes: '', liveUpdate: null, orderPhotos: [] },
    { sharedOrderId: 'ord_ph_02', sharedStopId: 'stp_ph_2', status: 'COMPLETE', name: 'Dale Kenmore', flow: {}, liveUpdate: null, orderPhotos: [] }
  ];
  const r1 = refreshStopLive(held, full.data);
  ok('a started stop takes the note and the photo, no prompt', !!held[0].liveUpdate && held[0].liveUpdate.notesChanged && held[0].orderPhotos.length === 1, held[0]);
  ok('  a finished stop takes them too (information, not his work)', held[1].orderPhotos.length === 1 && held[1].liveUpdate && held[1].liveUpdate.placementChanged, held[1]);
  eq('  the new note is reported once, by stop', r1.notesNew.map((s) => s.name), ['Martha Carbridge', 'Dale Kenmore']);
  eq('  the driver\'s own work and the approved note are untouched', [held[0].flow.parked, held[0].notes], [true, '']);
  const r2 = refreshStopLive(held, full.data);
  eq('and once is once', [r2.changed, r2.notesNew.length], [0, 0]);
  /* The day is approved again with Lyle's note folded into the snapshot: the server sends no update, and the started
     stop (which keeps the notes it was seeded with) still shows the newer words. */
  const reapproved = { stops: full.data.stops.map((s) => s.order_id === 'ord_ph_01'
    ? { ...s, order_update: null, snapshot: { ...s.snapshot, notes: 'Dog in the back yard. Text before you open the gate.' } } : s) };
  refreshStopLive(held, reapproved);
  eq('re-approved with the note in the snapshot: the started stop still shows the newer note', [held[0].liveUpdate && held[0].liveUpdate.notes, held[0].notes],
    ['Dog in the back yard. Text before you open the gate.', '']);
  const fresh = [{ sharedOrderId: 'ord_ph_01', sharedStopId: 'stp_ph_1', status: 'PENDING', notes: 'Dog in the back yard. Text before you open the gate.', placement: 'Left of the garage', orderPhotos: [] }];
  refreshStopLive(fresh, reapproved);
  eq('  a stop seeded from that snapshot: nothing to label', fresh[0].liveUpdate || null, null);
  const withheld = { stops: full.data.stops.map((s) => ({ ...s, detail_withheld: true, photos: undefined, order_update: undefined })) };
  refreshStopLive(held, withheld);
  ok('a withheld answer never clears what the phone holds', held[0].orderPhotos.length === 1 && !!held[0].liveUpdate);
}

console.log('\n== 8. the daily plan packet, export, migration, binding, labels ==');
{
  const pk = await jsonOf(await packetGet(ctx('/api/operator/fallback-packet?date=' + DAY)));
  const st = (pk.data.drivers || []).flatMap((d) => d.stops || []).find((s) => s.customer_name === 'Martha Carbridge');
  eq('the plan PDF packet prints the note as it is now (it reads the order, not the snapshot)', st && st.notes, 'Dog in the back yard. Text before you open the gate.');
  const kst = (pk.data.drivers || []).flatMap((d) => d.stops || []).find((s) => s.customer_name === 'Dale Kenmore');
  eq('  and the placement', kst && kst.access, 'Stack by the side door, not the front');

  const exp = readFileSync(join(ROOT, 'functions/api/operator/export.js'), 'utf8');
  ok('the export registers order_photos', /order_photos: 'SELECT \* FROM order_photos/.test(exp));
  const files = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  eq('0114 follows quo-send-1\'s 0113; route-change-notice-1\'s 0115, extra-work-hourly-1\'s 0116, split-order-1\'s 0117, on-time-1\'s 0118, maps-cost-1\'s 0119, no-idle-1\'s 0120, live-dispatch-1\'s 0121, day-recovery-1\'s 0124, price-photo-1\'s 0125, rev365-1\'s 0127, barn-checkin-1\'s 0128, move-stop-1\'s 0129 and split-pay-1\'s 0130 come after it', files.slice(-15), ['0113_quo_messaging.sql', '0114_order_photos.sql', '0115_route_change_stops.sql', '0116_order_extra_work.sql', '0117_order_split_parts.sql', '0118_driver_time_reports.sql', '0119_maps_cost.sql', '0120_order_time_windows.sql', '0121_live_dispatch.sql', '0124_day_recovery.sql', '0125_stack_photos.sql', '0127_revenue_history.sql', '0128_barn_checkin.sql', '0129_stop_moves.sql', '0130_payment_parts.sql']);
  const mig = readFileSync(join(ROOT, 'migrations/0114_order_photos.sql'), 'utf8').replace(/--.*$/gm, '');
  ok('  additive only (no DROP, no UPDATE, no ALTER)', !/\bDROP\s|\bUPDATE\s|\bALTER\s/i.test(mig));
  const toml = readFileSync(join(ROOT, 'wrangler.toml'), 'utf8').replace(/#.*$/gm, '');
  const top = toml.split(/\[env\./)[0];
  ok('wrangler.toml: production binds HSF_PHOTOS to hsf-photos (top level)', /\[\[r2_buckets\]\]\s*binding = "HSF_PHOTOS"\s*bucket_name = "hsf-photos"\s/.test(top), top);
  ok('  preview keeps its review bucket, never the real one', /\[\[env\.preview\.r2_buckets\]\]\s*binding = "HSF_PHOTOS"\s*bucket_name = "hsf-photos-review"/.test(toml));
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('app.js: the photos beside the note on Drive there and on Placement', /rdNotesBoxHtml\(s\),\s*\/\*[^*]*\*\/\s*rdPhotosHtml\(s, 'arrive'\)/.test(app) && /rdPhotosHtml\(s, 'placement'\)/.test(app));
  ok('app.js: the night-before order and the customer card show live notes and photos', (app.match(/notesNotesHtml\(s\) \+ rdPhotosHtml\(s, 'card'\)/g) || []).length === 2);
  ok('app.js: no <img> address carries a token (object URLs from the saved bytes)', !/order-photos\/[^'"]*\?/.test(app) && /HSF\.shared\.orderPhotoSrc/.test(app));
  const sw = readFileSync(join(ROOT, 'service-worker.js'), 'utf8');
  ok('the service worker keeps the photo cache across app updates', /k === CACHE \|\| k === ORDER_PHOTO_CACHE/.test(sw) && /ORDER_PHOTO_CACHE = 'hsf-order-photos'/.test(sw));
  const shared = readFileSync(join(ROOT, 'driver-shared.mjs'), 'utf8');
  ok('driver-shared: a customer off the route takes his photos with him; unpair deletes them all', /takes his photos with him/.test(shared) && /caches\.delete\(PHOTO_CACHE\)/.test(shared));
  ok('Operator 5.0H.186.0 (rc-1103 follows), driver-scorecard-1, lyle-texts-1, new-order-push-1, senior-3-1', /OPERATOR_BUILD = 'Operator 5\.0H\.186\.0'/.test(readFileSync(join(ROOT, 'operator/operator.js'), 'utf8')));
  ok('Driver 4.51.0 / hsf-driver-v128 (wood-160-1 follows)', /Driver build 4\.51\.0 \/ hsf-driver-v128/.test(sw) && /HSF_CACHE = 'hsf-driver-v128'/.test(readFileSync(join(ROOT, 'precache-manifest.js'), 'utf8')) &&
    /APP_BUILD = 'Driver build 4\.51\.0'/.test(app));
  const css = readFileSync(join(ROOT, 'operator/operator.css'), 'utf8');
  const block = css.slice(css.indexOf('/* order-photos-1'));
  ok('operator.css: the photo block is rem only (no px font size)', block.length > 100 && !/font-size:\s*[\d.]+px/.test(block));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
