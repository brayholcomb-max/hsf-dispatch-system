/* A DRIVER CAN TAKE BACK A ONE-WAY TAP, AND HSF SEES BOTH (driver-undo-1, owner Bray, Sun 2026-11-22 12:25 PM).
 *
 * "Ansel is at the Sudbury's house... nobody is answering. He didn't get the chance to send a text to him because he
 * accidentally hit that he sent it, and he wasn't able to go back." Against every migration in memory, through the real
 * handlers (/api/driver/events, /api/driver/load):
 *
 *   1. ETA_SENT, then UNDO naming it: recorded, the ETA_SENT row is still there, and the told ETA the office reads skips
 *      it (notUndoneSql, as where-trucks reads it); the text sent for real afterwards is the told ETA
 *   2. PARKED, then UNDO: recorded with no side effects (the stop stays PENDING, nothing else written); a replay of the
 *      same UNDO is DUPLICATE_IGNORED; UNLOAD_STARTED can be taken back the same way
 *   3. what cannot be undone from the phone (DELIVERED, PAYMENT, COMPLETE, nothing named) is refused, retry:false, nothing
 *      written
 *   4. AFTER DELIVERED: an UNDO is refused UNDO_TOO_LATE, retry:false, in words, nothing written; the same on a COMPLETE stop
 *   5. the barn: LOAD READY taken back before GO (LOAD_REOPENED) is recorded beside the first LOAD_CONFIRMED, the second
 *      LOAD READY is a new row; after LEFT_BARN a take-back is refused ALREADY_LEFT and nothing is written
 *   6. a take-back does not make a stop "started" for the office's add / driver-out readers (UNDO is excluded beside
 *      ETA_SENT and STARTED_DRIVING), and app.js mirrors UNDO, a type the server accepts
 *
 *   node tests/backend/driver-undo.test.mjs */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import { businessToday } from '../../functions/_lib/business-date.mjs';
import { onRequestPost as eventsPost } from '../../functions/api/driver/events.js';
import { onRequestPost as loadPost } from '../../functions/api/driver/load.js';
import { notUndoneSql, UNDOABLE_TYPES } from '../../functions/_lib/step-undo.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 900) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const TODAY = businessToday();
const TS = '2026-09-01T16:00:00.000Z';
const ADMIN = 'test-admin';
const sha = (t) => createHash('sha256').update(t).digest('hex');
const { raw, db } = freshDb();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: ADMIN };

const token = 'tok_undo_' + Math.random().toString(36).slice(2);
ins(raw, 'drivers', { id: 'drv_ansel', display_name: 'Ansel Pike', phone: '(555) 010-0190', active: 1, role: 'DRIVER',
  created_at: TS, updated_at: TS });
ins(raw, 'driver_devices', { id: 'dev_ansel', driver_id: 'drv_ansel', device_token_hash: sha(token), active: 1, created_at: TS });
ins(raw, 'routes', { id: 'rte_ansel', route_date: TODAY, driver_id: 'drv_ansel', status: 'APPROVED', version: 1,
  data_mode: 'PRODUCTION', load_count: 2, approved_at: TS, created_at: TS, updated_at: TS });
const stops = {};
['a', 'b', 'c'].forEach((k, i) => {
  ins(raw, 'orders', { id: 'ord_' + k, canonical_key: 'ord_undo_' + k, customer_name: 'ZZ Sutherfield ' + k.toUpperCase(),
    phone: '(555) 011-01' + (20 + i), address: (10 + i) + ' Invented Hollow Rd, Cumming, GA 30040', package: 'JUNIOR',
    service: 'STACKED', amount_due_cents: 34500, requested_date: TODAY, planned_date: TODAY, order_status: 'ASSIGNED',
    data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: 'stp_' + k, route_id: 'rte_ansel', order_id: 'ord_' + k, stop_sequence: i + 1,
    status: 'PENDING', load_index: 1, load_je: 1, created_at: TS, updated_at: TS });
  stops[k] = 'stp_' + k;
});

const call = async (fn, path, body) => {
  const res = await fn({ request: new Request('https://hsf.test' + path, { method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    env, params: {}, waitUntil: () => {} });
  const j = await res.json().catch(() => null);
  return { status: res.status, body: j, data: (j && (j.data || j)) || null };
};
let n = 0;
const tap = async (stop, type, payload = {}, id = null) => {
  const event_id = id || ('ev-undo-' + (++n));
  const r = await call(eventsPost, '/api/driver/events', { event_id, route_stop_id: stop, event_type: type, payload,
    client_created_at: new Date().toISOString() });
  return { id: event_id, res: (r.data && r.data.results && r.data.results[0]) || r.data, status: r.status };
};
const rows = (stop, type) => raw.prepare(`SELECT * FROM completion_events WHERE route_stop_id = ? AND event_type = ? ORDER BY rowid`).all(stop, type);
const countAll = () => raw.prepare(`SELECT COUNT(*) AS n FROM completion_events`).get().n;
/* The told ETA, read exactly the way where-trucks.mjs reads it. */
const toldEta = (stop) => {
  const r = raw.prepare(`SELECT e.event_payload_json AS p FROM completion_events e WHERE e.route_stop_id = ? AND e.event_type = 'ETA_SENT'
      AND ${notUndoneSql('e')} ORDER BY COALESCE(e.client_created_at, e.server_received_at) DESC LIMIT 1`).get(stop);
  return r ? JSON.parse(r.p).told_eta : null;
};

console.log('\n== 1. "I sent it" when it did not go: undo, then send ==');
{
  const eta = await tap(stops.a, 'ETA_SENT', { told_eta: '12:25', maps_arrival: '12:20' });
  eq('ETA_SENT recorded', eta.res.status, 'RECORDED');
  eq('  the office reads the told ETA 12:25', toldEta(stops.a), '12:25');
  const u = await tap(stops.a, 'UNDO', { undoes: 'ETA_SENT', undoes_event_id: eta.id, reason: 'NOT_SENT' });
  eq('UNDO naming it: recorded', [u.res.ok, u.res.status], [true, 'RECORDED']);
  eq('  the ETA_SENT row is still there (history is never rewritten)', rows(stops.a, 'ETA_SENT').map((r) => r.event_id), [eta.id]);
  eq('  the UNDO says what it takes back', JSON.parse(rows(stops.a, 'UNDO')[0].event_payload_json).undoes_event_id, eta.id);
  eq('  the office no longer reads a told ETA for this customer', toldEta(stops.a), null);
  eq('  the stop is still PENDING', raw.prepare(`SELECT status FROM route_stops WHERE id = ?`).get(stops.a).status, 'PENDING');
  const again = await tap(stops.a, 'ETA_SENT', { told_eta: '12:40', maps_arrival: '12:35' });
  eq('the text sent for real afterwards is recorded', again.res.status, 'RECORDED');
  eq('  and it is the told ETA the office sees', toldEta(stops.a), '12:40');
}

console.log('\n== 2. "I’m parked" too soon: undo, no side effects ==');
{
  const before = { status: raw.prepare(`SELECT status, updated_at FROM route_stops WHERE id = ?`).get(stops.b),
    order: raw.prepare(`SELECT order_status, updated_at FROM orders WHERE id = 'ord_b'`).get(),
    exc: raw.prepare(`SELECT COUNT(*) AS n FROM exceptions`).get().n };
  const p = await tap(stops.b, 'PARKED', { at: '12:20' });
  const u = await tap(stops.b, 'UNDO', { undoes: 'PARKED', undoes_event_id: p.id, reason: 'NOT_PARKED' }, 'ev-undo-parked-b');
  eq('PARKED then UNDO: both recorded', [p.res.status, u.res.status], ['RECORDED', 'RECORDED']);
  eq('  the PARKED row stands beside it', rows(stops.b, 'PARKED').length, 1);
  eq('  nothing else moved: the stop, the order, no problem card', {
    status: raw.prepare(`SELECT status, updated_at FROM route_stops WHERE id = ?`).get(stops.b),
    order: raw.prepare(`SELECT order_status, updated_at FROM orders WHERE id = 'ord_b'`).get(),
    exc: raw.prepare(`SELECT COUNT(*) AS n FROM exceptions`).get().n }, before);
  const replay = await tap(stops.b, 'UNDO', { undoes: 'PARKED', undoes_event_id: p.id }, 'ev-undo-parked-b');
  eq('  the same UNDO replayed by the queue is DUPLICATE_IGNORED', [replay.res.ok, replay.res.status, rows(stops.b, 'UNDO').length],
    [true, 'DUPLICATE_IGNORED', 1]);
  const p2 = await tap(stops.b, 'PARKED', { at: '12:31' });
  eq('  the real "I’m parked" later is a second PARKED', [p2.res.status, rows(stops.b, 'PARKED').length], ['RECORDED', 2]);
  const un = await tap(stops.b, 'UNLOAD_STARTED', { at: '12:33' }, 'ms-UNLOAD_STARTED-stp_b');
  const uu = await tap(stops.b, 'UNDO', { undoes: 'UNLOAD_STARTED', undoes_event_id: un.id });
  const un2 = await tap(stops.b, 'UNLOAD_STARTED', { at: '12:36' }, 'ms-UNLOAD_STARTED_R1-stp_b');
  eq('  Start unloading, taken back, said again: three rows, the second tap a new fact', [un.res.status, uu.res.status, un2.res.status,
    rows(stops.b, 'UNLOAD_STARTED').length], ['RECORDED', 'RECORDED', 'RECORDED', 2]);
}

console.log('\n== 3. what the phone cannot undo ==');
{
  const before = countAll();
  const results = [];
  for (const what of ['DELIVERED', 'PAYMENT', 'COMPLETE', '', 'STACKED']) {
    const r = await tap(stops.c, 'UNDO', { undoes: what });
    results.push([what, r.res.ok, r.res.code, r.res.retry]);
  }
  eq('DELIVERED / PAYMENT / COMPLETE / nothing named / STACKED: refused, retry:false', results, [
    ['DELIVERED', false, 'UNDO_NOT_ALLOWED', false], ['PAYMENT', false, 'UNDO_NOT_ALLOWED', false],
    ['COMPLETE', false, 'UNDO_NOT_ALLOWED', false], ['', false, 'UNDO_NOT_ALLOWED', false], ['STACKED', false, 'UNDO_NOT_ALLOWED', false]]);
  eq('  nothing written', countAll(), before);
  eq('  the taps that can be taken back', UNDOABLE_TYPES, ['ETA_SENT', 'STARTED_DRIVING', 'PARKED', 'ARRIVED', 'UNLOAD_STARTED']);
}

console.log('\n== 4. after DELIVERED, an undo is refused ==');
{
  const p = await tap(stops.c, 'PARKED', { at: '13:00' });
  /* The delivery fact, as the server holds it (its own pricing side effects are another suite's). */
  ins(raw, 'completion_events', { event_id: 'ms-DELIVERED-stp_c', route_stop_id: stops.c, event_type: 'DELIVERED',
    event_payload_json: JSON.stringify({ pieces: 213 }), client_created_at: new Date().toISOString(), server_received_at: new Date().toISOString() });
  const before = countAll();
  const u = await tap(stops.c, 'UNDO', { undoes: 'PARKED', undoes_event_id: p.id });
  eq('UNDO of PARKED after DELIVERED: refused UNDO_TOO_LATE, retry:false', [u.res.ok, u.res.code, u.res.retry], [false, 'UNDO_TOO_LATE', false]);
  ok('  said in words the driver can act on', /already recorded as delivered/.test(u.res.message || '') && /Nothing was changed/.test(u.res.message || ''), u.res.message);
  eq('  nothing written', countAll(), before);
  raw.prepare(`UPDATE route_stops SET status = 'COMPLETE' WHERE id = ?`).run(stops.a);
  const u2 = await tap(stops.a, 'UNDO', { undoes: 'ETA_SENT' });
  eq('UNDO on a COMPLETE stop: refused UNDO_TOO_LATE', [u2.res.ok, u2.res.code], [false, 'UNDO_TOO_LATE']);
}

console.log('\n== 5. the barn: LOAD READY taken back before GO, never after ==');
{
  const lt = (event, key) => call(loadPost, '/api/driver/load', { route_id: 'rte_ansel', load_index: 1, event,
    client_created_at: new Date().toISOString(), write_key: key });
  const c1 = await lt('LOAD_CONFIRMED', 'rle_rte_ansel_1_LOAD_CONFIRMED');
  const re = await lt('LOAD_REOPENED', 'rle_rte_ansel_1_LOAD_REOPENED:r1');
  const c2 = await lt('LOAD_CONFIRMED', 'rle_rte_ansel_1_LOAD_CONFIRMED:r1');
  eq('LOAD READY, taken back, LOAD READY again: three rows recorded', [c1.data.recorded, re.data.recorded, c2.data.recorded], [true, true, true]);
  eq('  both confirmations stand, the take-back between them', raw.prepare(`SELECT event FROM route_load_events WHERE route_id = 'rte_ansel'
    AND load_index = 1 ORDER BY rowid`).all().map((r) => r.event), ['LOAD_CONFIRMED', 'LOAD_REOPENED', 'LOAD_CONFIRMED']);
  const go = await lt('LEFT_BARN', 'rle_rte_ansel_1_LEFT_BARN');
  eq('GO recorded', go.data.recorded, true);
  const late = await lt('LOAD_REOPENED', 'rle_rte_ansel_1_LOAD_REOPENED:r2');
  eq('  a take-back after GO: 400, ALREADY_LEFT, nothing written', [late.status, late.body && late.body.reason || (late.body && late.body.error && late.body.error.reason) || null,
    raw.prepare(`SELECT COUNT(*) AS n FROM route_load_events WHERE route_id = 'rte_ansel' AND event = 'LOAD_REOPENED'`).get().n],
    [400, 'ALREADY_LEFT', 1]);
}

console.log('\n== 6. readers and the phone ==');
{
  /* move-stop-1: DRIVER IS OUT's stop reader moved to stop-moves.mjs (shared with MOVE A STOP). */
  const out = readFileSync(join(ROOT, 'functions/_lib/stop-moves.mjs'), 'utf8');
  const add = readFileSync(join(ROOT, 'functions/_lib/live-add.mjs'), 'utf8');
  ok('a take-back alone never makes a stop "started" (driver-out / stop-moves, live-add)', /'ETA_SENT', 'STARTED_DRIVING', 'UNDO'\)\) AS started_n/.test(out) &&
    /'ETA_SENT', 'STARTED_DRIVING', 'UNDO'\)\) AS started_n/.test(add));
  const wt = readFileSync(join(ROOT, 'functions/_lib/where-trucks.mjs'), 'utf8');
  ok('where-trucks reads the told ETA with notUndoneSql', /event_type = 'ETA_SENT'\s*\n\s*AND \$\{notUndoneSql\('e'\)\}/.test(wt));
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const ev = readFileSync(join(ROOT, 'functions/api/driver/events.js'), 'utf8');
  ok('app.js mirrors UNDO and the server accepts the type', /sharedMirror\('UNDO'/.test(app) && /'UNDO'\n\]\);/.test(ev));
  ok('the phone offers each way back', ['rd-undo-eta', 'rd-undo-parked', 'rd-undo-unload', 'load-reopen'].every((a) => app.indexOf("'" + a + "': function") !== -1));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
