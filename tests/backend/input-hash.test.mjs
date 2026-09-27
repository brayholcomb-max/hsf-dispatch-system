/* ST1 — EVERYTHING THE PLANNER BINDS ON MOVES THE INPUT HASH (OS1 B1.6, audit finding 4).
 *
 * `computeInputHash` hashed availability as driver, response, start, end — with no `end_is_hard` and no
 * accepted offer — and pins as order + kind, with no target driver or rank. Ticking "must be done by",
 * accepting a work offer, or moving a pin from Lowell to Conrad left a committed plan and the staffing
 * answer reading "fresh". Each of those now changes the hash (and so the staffing fingerprint, which
 * embeds it), and undoing it restores the hash exactly.
 *
 * Memory tier: the real schema, the real function, no server.
 *
 *   node tests/backend/input-hash.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { computeInputHash } from '../../functions/_lib/day-commit.mjs';
import { staffingFingerprint } from '../../functions/_lib/staffing-refresh.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };

const DATE = '2031-05-17';
const ts = '2031-05-01T12:00:00.000Z';
const { raw, db } = freshDb();
ins(raw, 'standards_revisions', { id: 'std_ih', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
  packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
  dump_discount_bp: 250, driver_hourly_cents: 1600 });
for (const [id, name] of [['drv_ih_l', 'ZZ Lowell'], ['drv_ih_c', 'ZZ Conrad']]) {
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, preferred_group: 1,
    role: 'DRIVER', created_at: ts, updated_at: ts });
}
const orders = [];
for (let i = 1; i <= 2; i++) {
  const id = 'ord_ih' + i; orders.push(id);
  ins(raw, 'orders', { id, canonical_key: 'kih' + i, customer_name: 'ZZ Customer ' + i, phone: '(555) 010-01' + (10 + i),
    address: (100 + i) + ' Fixture Rd, Ball Ground, GA', package: 'JUNIOR', service: 'STACKED', order_status: 'ACKNOWLEDGED',
    requested_date: DATE, time_window: '8:00am-6:00pm', time_commitment: '8:00am-6:00pm', amount_due_cents: 29500,
    created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
}
ins(raw, 'driver_availability', { id: 'av_ih_l', driver_id: 'drv_ih_l', delivery_date: DATE, response: 'YES',
  requested_start: '06:00', estimated_end: '12:40', end_is_hard: 0, created_at: ts, updated_at: ts });
ins(raw, 'driver_availability', { id: 'av_ih_c', driver_id: 'drv_ih_c', delivery_date: DATE, response: 'YES',
  requested_start: '07:30', estimated_end: '12:15', end_is_hard: 0, created_at: ts, updated_at: ts });

const H = () => computeInputHash(db, DATE);
const F = () => staffingFingerprint(db, DATE);
const h0 = await H(), f0 = await F();
ok('the hash is stable when nothing changes', (await H()) === h0);

console.log('\n== "must be done by" ==');
raw.prepare(`UPDATE driver_availability SET end_is_hard = 1 WHERE id = 'av_ih_l'`).run();
const h1 = await H();
ok('ticking end_is_hard changes the input hash', h1 !== h0);
ok('  and the staffing fingerprint', (await F()) !== f0);
raw.prepare(`UPDATE driver_availability SET end_is_hard = 0 WHERE id = 'av_ih_l'`).run();
ok('unticking restores the hash exactly (a row with no tick hashes as it always did)', (await H()) === h0);

console.log('\n== an accepted work offer ==');
ins(raw, 'driver_outreach', { id: 'wo_ih_1', driver_id: 'drv_ih_c', delivery_date: DATE, kind: 'WORK_OFFER', state: 'ANSWERED',
  window_start: '07:30', window_end: '13:30', answer: 'YES', created_at: ts, answered_at: ts });
ok('an offer row alone is not input (nothing accepted it)', (await H()) === h0);
raw.prepare(`UPDATE driver_availability SET commit_offer_id = 'wo_ih_1' WHERE id = 'av_ih_c'`).run();
const h2 = await H();
ok('accepting it (commit_offer_id) changes the hash', h2 !== h0);
raw.prepare(`UPDATE driver_outreach SET window_end = '12:15' WHERE id = 'wo_ih_1'`).run();
ok('a different accepted window is a different hash', (await H()) !== h2);
raw.prepare(`UPDATE driver_availability SET commit_offer_id = NULL WHERE id = 'av_ih_c'`).run();
ok('withdrawing the acceptance restores it', (await H()) === h0);

console.log('\n== pins: who, and where in his day ==');
const pin = (id, order, kind, target, rank) => ins(raw, 'route_order_pins', { id, delivery_date: DATE, order_id: order, kind,
  target_driver_id: target, seq_rank: rank, created_by: 'test', created_at: ts });
pin('pin_ih_1', orders[0], 'ASSIGN', 'drv_ih_l', null);
const hp = await H(), fp = await F();
ok('a pin changes the hash', hp !== h0);
raw.prepare(`UPDATE route_order_pins SET target_driver_id = 'drv_ih_c' WHERE id = 'pin_ih_1'`).run();
const hq = await H();
ok('moving the pin from Lowell to Conrad changes the hash', hq !== hp);
ok('  and the staffing fingerprint', (await F()) !== fp);
raw.prepare(`UPDATE route_order_pins SET seq_rank = 2 WHERE id = 'pin_ih_1'`).run();
const hr = await H();
ok('giving it a place in his sequence changes the hash', hr !== hq);
raw.prepare(`UPDATE route_order_pins SET seq_rank = 1 WHERE id = 'pin_ih_1'`).run();
ok('a different place is a different hash', (await H()) !== hr);
raw.prepare(`UPDATE route_order_pins SET target_driver_id = 'drv_ih_l', seq_rank = NULL WHERE id = 'pin_ih_1'`).run();
ok('putting it back restores the pinned hash exactly', (await H()) === hp);

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
