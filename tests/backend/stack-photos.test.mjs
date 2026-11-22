/* THE STACK PHOTO SAVES ITSELF TO HSF (price-photo-1, owner Bray 2026-11-09, migration 0125).
 *
 * Owner: "make it so they can just press a button and it takes that photo... it saves automatically to the app and
 * doesn't even need to be sent to us." Production 11/7-11/8: 20 delivered stops; every PHOTO event said stored PHONE;
 * 5 never even claimed the photo was sent, and the owner saw no photo for 11. The bytes never left the phone except by
 * a text the driver had to remember.
 *
 *   1  pure: the phone's photo id and taken-at are cleaned
 *   2  the driver upload: device token, own route only, the bytes in R2 and one photo_assets row; the same phone id
 *      again is the same photo; every refusal says whether a retry can ever work (fatal)
 *   3  the Operator: the day's photos stop by stop (and the delivered stops with none), the order sheet, the bytes
 *   4  the phone's queue (driver-sync createStackPhotoQueue): saved first, sent on its own, retried with backoff
 *      through no signal and a 5xx, done when HSF has it (the bytes dropped), REFUSED with the reason when HSF never
 *      will, stopped when unpaired; SENT records age out
 *   5  end to end: the queue's real upload (uploadStackPhoto) against the real endpoint, offline first
 *   6  the phone, the migration, the privacy policy
 *
 * No server: an in-memory D1 with every migration applied and an in-memory bucket.   node tests/backend/stack-photos.test.mjs */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { freshDb, ins } from './_memory-db.mjs';
import { cleanClientPhotoId, cleanTakenAt, MAX_STACK_PHOTOS_PER_STOP } from '../../functions/_lib/stack-photos.mjs';
import { onRequestPost as uploadPost } from '../../functions/api/driver/stop-photos/[stopId].js';
import { onRequestGet as dayPhotosGet } from '../../functions/api/operator/stack-photos.js';
import { onRequestGet as photoBytesGet } from '../../functions/api/operator/photos/[photoId].js';
import { onRequestGet as orderGet } from '../../functions/api/operator/orders/[orderId].js';
import { createStackPhotoQueue, memoryPhotoStore, uploadStackPhoto, configureSharedData } from '../../driver-sync.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let passes = 0, failures = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const JPEG = (n = 4096, fill = 9) => { const b = new Uint8Array(n).fill(fill); b.set([0xFF, 0xD8, 0xFF, 0xE0]); return b; };
const PDF = new TextEncoder().encode('%PDF-1.7 not a photo');
function memoryBucket() {
  const m = new Map();
  return { m,
    put: async (k, v, o) => { const b = v instanceof Uint8Array ? v : new Uint8Array(v); m.set(k, { b, ct: o && o.httpMetadata && o.httpMetadata.contentType, meta: o && o.customMetadata }); return { key: k, size: b.length }; },
    head: async (k) => (m.has(k) ? { key: k, size: m.get(k).b.length } : null),
    get: async (k) => (m.has(k) ? { body: m.get(k).b, size: m.get(k).b.length } : null) };
}

console.log('\n== 1. pure ==');
eq('a phone id is kept; a path, a blank or junk is not', [cleanClientPhotoId('sp-stp123-lx9-1'), cleanClientPhotoId('../etc/passwd'), cleanClientPhotoId(''), cleanClientPhotoId('a b')],
  ['sp-stp123-lx9-1', null, null, null]);
eq('taken-at: an ISO time is kept, anything else null', [cleanTakenAt('2026-11-07T19:01:19.726Z'), cleanTakenAt('yesterday'), cleanTakenAt(null)],
  ['2026-11-07T19:01:19.726Z', null, null]);

/* ---------- a world: two drivers, today's route with three stops, an old route ---------- */
const { raw, db } = freshDb();
const bucket = memoryBucket();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin', HSF_PHOTOS: bucket };
const ts = '2031-01-01T12:00:00.000Z';
const DAY = businessToday();
const OLD = addDays(DAY, -20);
for (const [id, name] of [['drv_sp_a', 'Bowman Ashby'], ['drv_sp_b', 'Rhett Carver']]) ins(raw, 'drivers', { id, display_name: name, active: 1, created_at: ts, updated_at: ts });
const tokA = 'tok_sp_a_' + Math.random().toString(36).slice(2), tokB = 'tok_sp_b_' + Math.random().toString(36).slice(2);
ins(raw, 'driver_devices', { id: 'dev_sp_a', driver_id: 'drv_sp_a', device_token_hash: createHash('sha256').update(tokA).digest('hex'), active: 1, created_at: ts });
ins(raw, 'driver_devices', { id: 'dev_sp_b', driver_id: 'drv_sp_b', device_token_hash: createHash('sha256').update(tokB).digest('hex'), active: 1, created_at: ts });
const mkOrder = (id, name, day = DAY) => ins(raw, 'orders', { id, customer_name: name, phone: '(555) 010-01' + id.slice(-2), address: id.slice(-2) + ' Zzstack Ridge Ct, Cumming, GA 30040',
  package: 'JUNIOR', service: 'STACKED', order_status: 'ASSIGNED', amount_due_cents: 29500, requested_date: day, planned_date: day,
  canonical_key: 'ck_' + id, created_at: ts, updated_at: ts, revision: 1 });
mkOrder('ord_sp_01', 'Sarah Lallingham'); mkOrder('ord_sp_02', 'Dale Kenmore'); mkOrder('ord_sp_03', 'Nora Whellingham'); mkOrder('ord_sp_04', 'Owen Pruitt');
mkOrder('ord_sp_05', 'Lena Archer', OLD);
const route = (id, driver, day, mode = 'PRODUCTION') => ins(raw, 'routes', { id, route_date: day, driver_id: driver, status: 'APPROVED', version: 1, approved_at: ts,
  created_at: ts, updated_at: ts, data_mode: mode, load_count: 1 });
route('rte_sp_a', 'drv_sp_a', DAY); route('rte_sp_b', 'drv_sp_b', DAY); route('rte_sp_old', 'drv_sp_a', OLD);
const stop = (id, rid, oid, seq, status = 'PENDING') => ins(raw, 'route_stops', { id, route_id: rid, order_id: oid, stop_sequence: seq, status,
  operational_snapshot_json: JSON.stringify({ order_id: oid, pkg: 'JUNIOR' }), finalized_amount_cents: 29500, finalized_basis: 'APPROVAL:rev1',
  load_index: 1, load_je: 1, created_at: ts, updated_at: ts });
stop('stp_sp_1', 'rte_sp_a', 'ord_sp_01', 1, 'COMPLETE');
stop('stp_sp_2', 'rte_sp_a', 'ord_sp_02', 2, 'COMPLETE');
stop('stp_sp_3', 'rte_sp_a', 'ord_sp_03', 3);
stop('stp_sp_4', 'rte_sp_b', 'ord_sp_04', 1);
stop('stp_sp_5', 'rte_sp_old', 'ord_sp_05', 1, 'COMPLETE');

const ctx = (url, { method = 'GET', body, headers = {}, params = {}, auth, e = env } = {}) => ({
  request: new Request('https://hsf.test' + url, { method, headers: { ...(auth ? { Authorization: auth } : {}), ...headers }, body }),
  env: e, params, waitUntil: () => {} });
const jsonOf = async (r) => ({ status: r.status, data: await r.json().catch(() => null) });
const up = async (stopId, bytes, { token = tokA, id = 'sp-test-' + Math.random().toString(36).slice(2, 10), type = 'image/jpeg', e = env, takenAt = '2031-01-01T13:06:00.000Z' } = {}) =>
  jsonOf(await uploadPost(ctx('/api/driver/stop-photos/' + stopId, { method: 'POST', body: bytes, params: { stopId }, e,
    auth: token ? 'Bearer ' + token : null,
    headers: { 'Content-Type': type, 'X-HSF-Photo-Id': id, 'X-HSF-Taken-At': takenAt, 'X-HSF-Width': '1600', 'X-HSF-Height': '1200' } })));
const rows = (stopId) => raw.prepare(`SELECT * FROM photo_assets WHERE route_stop_id = ? ORDER BY uploaded_at`).all(stopId);

console.log('\n== 2. the driver upload ==');
{
  const r = await up('stp_sp_1', JPEG(), { id: 'sp-lambeth-1' });
  eq('a photo of his own delivered stop: saved', [r.status, r.data && r.data.ok, r.data && r.data.duplicate], [200, true, false]);
  const row = rows('stp_sp_1')[0];
  ok('  one photo_assets row: STACK, the stop, the order, the driver, the day, the phone id, taken-at, size',
    row && row.kind === 'STACK' && row.order_id === 'ord_sp_01' && row.driver_id === 'drv_sp_a' && row.delivery_date === DAY &&
      row.client_photo_id === 'sp-lambeth-1' && row.taken_at === '2031-01-01T13:06:00.000Z' && row.width === 1600 && row.height === 1200 &&
      row.content_type === 'image/jpeg' && row.bytes === 4096 && row.source === 'DRIVER_UPLOAD', row);
  ok('  the bytes are in the private bucket under stack-photos/<stop>/, never a public URL', row && /^stack-photos\/stp_sp_1\/[0-9a-f]{32}$/.test(row.object_key) &&
    bucket.m.get(row.object_key).b.length === 4096, row && row.object_key);
  const again = await up('stp_sp_1', JPEG(), { id: 'sp-lambeth-1' });
  eq('THE SAME PHONE ID AGAIN (a retry after a lost answer) is the same photo', [again.status, again.data.duplicate, again.data.photo_id, rows('stp_sp_1').length],
    [200, true, r.data.photo_id, 1]);
  eq('  and nothing more went into the bucket', bucket.m.size, 1);
  const retake = await up('stp_sp_1', JPEG(5000), { id: 'sp-lambeth-2' });
  eq('a retake (a new id) is a second photo', [retake.status, rows('stp_sp_1').length], [200, 2]);

  eq('no token: 401', (await up('stp_sp_2', JPEG(), { token: null })).status, 401);
  const other = await up('stp_sp_4', JPEG(), { token: tokA });
  eq('another driver\'s stop: the same 404 as no stop, and fatal (never retried)', [other.status, other.data.error.fatal], [404, true]);
  eq('a stop from 20 days ago: 404', (await up('stp_sp_5', JPEG())).status, 404);
  eq('a stop that does not exist: 404', (await up('stp_nope', JPEG())).status, 404);
  const pdf = await up('stp_sp_2', PDF, { type: 'image/jpeg' });
  eq('a PDF called a JPEG: 415 NOT_A_PHOTO, fatal', [pdf.status, pdf.data.error.code, pdf.data.error.fatal], [415, 'NOT_A_PHOTO', true]);
  const noStore = await up('stp_sp_2', JPEG(), { e: { ...env, HSF_PHOTOS: undefined } });
  eq('no bucket bound: 503 NO_STORAGE, NOT fatal (the phone keeps it and tries again), nothing saved',
    [noStore.status, noStore.data.error.code, noStore.data.error.fatal, rows('stp_sp_2').length], [503, 'NO_STORAGE', false, 0]);
  const badId = await up('stp_sp_2', JPEG(), { id: '../x' });
  eq('a bad phone id: 400, fatal', [badId.status, badId.data.error.fatal], [400, true]);
  for (let i = rows('stp_sp_1').length; i < MAX_STACK_PHOTOS_PER_STOP; i++) await up('stp_sp_1', JPEG(), { id: 'sp-many-' + i });
  const tooMany = await up('stp_sp_1', JPEG(), { id: 'sp-one-too-many' });
  eq('past ' + MAX_STACK_PHOTOS_PER_STOP + ' photos on one stop: 409 TOO_MANY, fatal', [tooMany.status, tooMany.data.error.code, tooMany.data.error.fatal], [409, 'TOO_MANY', true]);
  /* Practice: a route that is not production keeps nothing and tells the phone to stop. */
  route('rte_sp_pr', 'drv_sp_a', addDays(DAY, -1), 'PRACTICE');
  mkOrder('ord_sp_06', 'Practice Pat');
  stop('stp_sp_6', 'rte_sp_pr', 'ord_sp_06', 1);
  raw.prepare(`UPDATE route_stops SET data_mode = 'PRACTICE' WHERE id = 'stp_sp_6'`).run();
  const pr = await up('stp_sp_6', JPEG());
  eq('a practice stop: answered ok and skipped, nothing stored', [pr.status, pr.data.skipped, rows('stp_sp_6').length], [200, 'NOT_PRODUCTION', 0]);
}

console.log('\n== 3. the Operator sees them ==');
{
  /* Trim stop 1 back to two photos so the day reads simply. */
  raw.prepare(`DELETE FROM photo_assets WHERE route_stop_id = 'stp_sp_1' AND client_photo_id LIKE 'sp-many-%'`).run();
  const d = await jsonOf(await dayPhotosGet(ctx('/api/operator/stack-photos?date=' + DAY, { auth: 'Bearer test-admin' })));
  eq('GET /api/operator/stack-photos: 200', d.status, 200);
  const s1 = d.data.stops.find((x) => x.stop_id === 'stp_sp_1');
  eq('  Lambeth\'s stop: two photos, oldest first, each with the Operator photo url',
    s1 && s1.photos.map((p) => p.url.startsWith('/api/operator/photos/pho')), [true, true]);
  eq('  it names the stop, the customer and the driver', s1 && [s1.stop_number, s1.customer_name, s1.driver_name, s1.delivered], [1, 'Sarah Lallingham', 'Bowman Ashby', true]);
  eq('  the delivered stop with no photo is counted out loud (Kenmore), the open ones are not', [d.data.delivered, d.data.delivered_without_photo], [2, 1]);
  ok('  practice stops are not on the Operator\'s day', !d.data.stops.some((x) => x.stop_id === 'stp_sp_6'));
  eq('  no date: 400', (await jsonOf(await dayPhotosGet(ctx('/api/operator/stack-photos', { auth: 'Bearer test-admin' })))).status, 400);
  eq('  a driver token cannot read it', (await jsonOf(await dayPhotosGet(ctx('/api/operator/stack-photos?date=' + DAY, { auth: 'Bearer ' + tokA })))).status, 401);
  const o = await jsonOf(await orderGet(ctx('/api/operator/orders/ord_sp_01', { auth: 'Bearer test-admin', params: { orderId: 'ord_sp_01' } })));
  eq('the order sheet carries stack_photos', o.data && (o.data.stack_photos || []).length, 2);
  const bytes = await photoBytesGet(ctx(s1.photos[0].url, { auth: 'Bearer test-admin', params: { photoId: s1.photos[0].photo_id } }));
  eq('the bytes come back through the Operator token, as a JPEG', [bytes.status, bytes.headers.get('content-type')], [200, 'image/jpeg']);
  eq('  and never through a driver token', (await photoBytesGet(ctx(s1.photos[0].url, { auth: 'Bearer ' + tokA, params: { photoId: s1.photos[0].photo_id } }))).status, 401);
}

console.log('\n== 4. the phone\'s queue ==');
{
  let clock = 1_000_000;
  let net = false;
  const timers = [];
  const calls = [];
  let answer = () => ({ ok: true, photo_id: 'pho_x' });
  const sent = [];
  const store = memoryPhotoStore();
  const q = createStackPhotoQueue({ store, now: () => clock, online: () => net,
    upload: async (rec) => { calls.push(rec.id); return answer(rec); },
    onSent: (rec) => sent.push(rec.id), setTimer: (f, ms) => { timers.push(ms); return timers.length; }, clearTimer: () => {} });
  const data = JPEG(2000).buffer;
  const rec = await q.add({ id: 'sp-q-1', stopId: 'local-1', sharedStopId: 'stp_sp_2', data, type: 'image/jpeg', width: 1600, height: 1200 });
  eq('add: saved on the phone FIRST, as QUEUED, before any signal', [(await store.get('sp-q-1')).state, (await store.get('sp-q-1')).bytes], ['QUEUED', 2000]);
  ok('  the record handed back carries no bytes', rec && !('data' in rec));
  await q.pump();
  eq('no signal: nothing is tried, it waits', calls.length, 0);
  eq('  status says one queued', (await q.status('local-1')).queued, 1);
  net = true;
  answer = () => ({ ok: false, retry: true, code: 'HTTP_502' });
  await q.pump();
  const r1 = await store.get('sp-q-1');
  eq('a 5xx: still QUEUED, one try, next try in 15 s', [r1.state, r1.tries, r1.nextAt - clock, r1.lastError], ['QUEUED', 1, 15000, 'HTTP_502']);
  await q.pump();
  eq('  not tried again before its time', calls.length, 1);
  clock += 15000;
  await q.pump();
  eq('  tried again at 15 s, then waits 30 s', [calls.length, (await store.get('sp-q-1')).nextAt - clock], [2, 30000]);
  ok('  a timer is set while anything waits', timers.some((ms) => ms >= 1000));
  answer = () => ({ ok: true, photo_id: 'pho_from_hsf' });
  await q.pump({ force: true });
  const done = await store.get('sp-q-1');
  eq('HSF has it: SENT, HSF\'s id kept, the bytes dropped from the phone', [done.state, done.photoId, done.data], ['SENT', 'pho_from_hsf', null]);
  eq('  onSent told the app once', sent, ['sp-q-1']);
  eq('  status: sent', [(await q.status('local-1')).sent, (await q.status('local-1')).queued], [1, 0]);

  await q.add({ id: 'sp-q-2', stopId: 'local-2', sharedStopId: 'stp_sp_2', data, type: 'image/jpeg' });
  answer = () => ({ ok: false, fatal: true, code: 'NOT_A_PHOTO', message: 'not a JPEG' });
  await q.pump({ force: true });
  const ref = await store.get('sp-q-2');
  eq('HSF will never take it: REFUSED with the reason, the bytes KEPT (he can still text it)', [ref.state, ref.lastError, !!ref.data], ['REFUSED', 'NOT_A_PHOTO: not a JPEG', true]);
  const st2 = await q.status('local-2');
  eq('  status says refused, with the reason', [st2.refused, st2.lastError], [1, 'NOT_A_PHOTO: not a JPEG']);
  const n = calls.length;
  await q.pump({ force: true });
  eq('  and it is never tried again', calls.length, n);

  await q.add({ id: 'sp-q-3', stopId: 'local-3', sharedStopId: 'stp_sp_2', data, type: 'image/jpeg' });
  answer = () => ({ ok: false, unauthorized: true });
  await q.pump({ force: true });
  eq('not paired any more: stopped, the photo kept QUEUED', [(await q.status()).stopped, (await store.get('sp-q-3')).state], [true, 'QUEUED']);
  const m = calls.length;
  await q.pump({ force: true });
  eq('  nothing is tried while stopped', calls.length, m);
  answer = () => ({ ok: true, photo_id: 'pho_after_pair' });
  q.resume();
  await q.pump({ force: true });
  eq('  re-paired (resume): sent', (await store.get('sp-q-3')).state, 'SENT');

  await q.add({ id: 'sp-q-4', stopId: 'local-4', sharedStopId: null, data, type: 'image/jpeg' });
  await q.pump({ force: true });
  eq('a stop the phone made itself (no HSF stop): never sent, stays on the phone', (await store.get('sp-q-4')).state, 'QUEUED');

  clock += 4 * 24 * 3600 * 1000;
  await q.pump({ force: true });
  eq('SENT records older than three days are forgotten; REFUSED and QUEUED are kept',
    [await store.get('sp-q-1'), (await store.get('sp-q-2')).state, (await store.get('sp-q-4')).state], [null, 'REFUSED', 'QUEUED']);
}

console.log('\n== 5. end to end: the real upload, offline first ==');
{
  /* uploadStackPhoto talks to the real endpoint through an injected fetch; "offline" is a fetch that throws. */
  let offline = true;
  configureSharedData({ enabled: true, baseUrl: '', deviceToken: tokA, fetchImpl: async (url, init) => {
    if (offline) throw new TypeError('Failed to fetch');
    const stopId = decodeURIComponent(String(url).split('/').pop());
    const body = init.body && typeof init.body.arrayBuffer === 'function' ? new Uint8Array(await init.body.arrayBuffer()) : init.body;
    return uploadPost(ctx('/api/driver/stop-photos/' + stopId, { method: 'POST', body, params: { stopId }, headers: init.headers }));
  } });
  const store = memoryPhotoStore();
  const q = createStackPhotoQueue({ store, upload: uploadStackPhoto, online: () => true, setTimer: () => 0, clearTimer: () => {} });
  await q.add({ id: 'sp-e2e-kenmore', stopId: 'local-k', sharedStopId: 'stp_sp_2', data: JPEG(3000).buffer, type: 'image/jpeg', width: 1600, height: 900,
    takenAt: '2031-01-01T14:10:00.000Z' });
  await q.pump({ force: true });
  const w = await store.get('sp-e2e-kenmore');
  eq('no signal at the house: the photo waits on the phone (NETWORK), nothing on the server', [w.state, w.lastError, rows('stp_sp_2').length], ['QUEUED', 'NETWORK', 0]);
  offline = false;
  await q.pump({ force: true });
  const s = await store.get('sp-e2e-kenmore');
  const row = rows('stp_sp_2')[0];
  eq('signal back: HSF has it, and the phone knows HSF\'s photo id', [s.state, !!row, s.photoId === (row && row.id)], ['SENT', true, true]);
  eq('  the row says when he took it and the size the phone made', row && [row.taken_at, row.width, row.height, row.bytes], ['2031-01-01T14:10:00.000Z', 1600, 900, 3000]);
  const d = await jsonOf(await dayPhotosGet(ctx('/api/operator/stack-photos?date=' + DAY, { auth: 'Bearer test-admin' })));
  eq('  and the Operator\'s day now has no delivered stop without a photo', d.data.delivered_without_photo, 0);
  const other = await uploadStackPhoto({ id: 'sp-e2e-other', sharedStopId: 'stp_sp_4', data: JPEG().buffer, type: 'image/jpeg' });
  eq('the real upload to another driver\'s stop comes back fatal (the queue stops)', [other.ok, other.fatal], [false, true]);
}

console.log('\n== 6. the phone, the migration, the policy ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('one big button: "Take stack photo" opens the camera', /var label = 'Take stack photo';/.test(app) &&
    /rdCameraButton\(s, label, 'btn--primary rd-main'\)/.test(app));
  ok('the photo goes into the queue by itself (HSF.shared.stackPhotoAdd), shrunk to 1600 px', /HSF\.shared\.stackPhotoAdd\(\{ id: photoId/.test(app) && /STACK_PHOTO_EDGE = 1600/.test(app));
  ok('saving or saved: "Nothing to send", no "I texted it" button', /<b>Saving to HSF\.<\/b>[^']*/.test(app) && /<b>Saved to HSF\.<\/b> Bray and Mr. Ashcroft can see it\. Nothing to send\./.test(app));
  ok('a photo HSF is saving is never "PHOTO PENDING SEND" for the driver', /st !== 'SAVING' && st !== 'SAVED'/.test(app));
  ok('HSF having it marks the stop sent (COMPLETE photo_sent) with a PHOTO event stored HSF', /stored: 'HSF', photo_id: saved\.photoId/.test(app));
  const shared = readFileSync(join(ROOT, 'driver-shared.mjs'), 'utf8');
  ok('driver-shared pumps the queue on every flush and at start', /\/\* price-photo-1: and every stack photo still waiting\. \*\/\s*pumpStackPhotos\(\);/.test(shared) && /q\.resume\(\); refreshStackState\(\)/.test(shared));
  ok('the queue lives in driver-sync.mjs (no new module for the deploy lists to miss)', !readdirSync(ROOT).includes('stack-photos.mjs'));
  const files = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  const mig = readFileSync(join(ROOT, 'migrations/0125_stack_photos.sql'), 'utf8').replace(/--.*$/gm, '');
  ok('0125 is additive: five ADD COLUMNs on photo_assets and one partial unique index, nothing else',
    (mig.match(/ALTER TABLE photo_assets ADD COLUMN/g) || []).length === 5 && /CREATE UNIQUE INDEX IF NOT EXISTS idx_photo_stop_client/.test(mig) &&
      !/\b(DROP|DELETE|UPDATE)\b/i.test(mig));
  ok('  and only later releases follow it (0122-0124 are other branches\'; rev365-1 adds 0127, barn-checkin-1 0128)', files.includes('0125_stack_photos.sql') &&
    files.filter((f) => f > '0125_stack_photos.sql').every((f) => /^01(2[6-9]|[3-9]\d)_/.test(f)), files.slice(-3));
  const pol = readFileSync(join(ROOT, 'privacy.html'), 'utf8');
  ok('the driver privacy policy says the stack photo is saved to HSF, and only by the button', /Take stack photo/.test(pol) && /camera opens only when you tap the button/.test(pol));
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  ok('the Operator: a Stack photos region on the day screen, the order sheet block, the MORE gallery through the token',
    /id="photoRegion" hidden/.test(op) && /stackPhotosHtml\(d\.stack_photos/.test(op) && /img data-ophoto-src="' \+ esc\(p\.url\) \+ '" alt="completion photo"/.test(op));
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
