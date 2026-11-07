/* EXTRA WORK BY THE HOUR (extra-work-hourly-1, migration 0116; Operator 5.0H.157.0 / Driver 4.31.0).
 *
 * Sun 2026-11-01, the real case: a customer agreed to "$315 ($295 Junior + $20 long-distance fee) plus $32 an hour for
 * moving the old wood out of his porch rack". Conrad timed it at 1 h 13 min; the driver's payment screen said $315, the
 * customer paid $315, and the $39 was never collected. The app had nowhere to carry an hourly charge.
 *
 * Against the real schema in memory (every migration, triggers included), through the real endpoints:
 *   1  pricing: rate x minutes to the nearest dollar, integer cents; minutes as typed; the customer amount rule
 *   2  the Operator's line: PUT / GET on the order, validation, the audit row and the order_changes row
 *   3  the driver's download: the line on the collecting stop, read live; the amount handed to the phone is the
 *      package + accepted fee (the phone adds the work itself, offline)
 *   4  a NEW phone: PAYMENT with 73 timed minutes and $354 cash is no mismatch; the order, the line, the stop, the audit
 *      and (at COMPLETE) the revenue line all say $354; a replay changes nothing; a re-download keeps the minutes and
 *      still hands $315 to the phone
 *   5  The 11/1 Sunday (an OLD phone): $315 cash, finished with no minutes -> an EXTRA_WORK_NOT_TIMED problem; Lyle enters
 *      73 minutes on the order -> the finished stop (an audited CORRECTION), the revenue line and its correction row
 *      move to $354, and $39 shows as STILL OWED, in money by driver and in the day close-out
 *   6  a rate change re-charges recorded minutes; REMOVE takes the charge back out of everything
 *   7  the paper plan (fallback packet) says it
 *
 *   node tests/backend/extra-work-hourly.test.mjs
 *
 * Synthetic ZZ customers, 555-01xx numbers, invented streets only. */
import { freshDb, ins } from './_memory-db.mjs';
import * as driverEvents from '../../functions/api/driver/events.js';
import * as routeCurrent from '../../functions/api/driver/route/current.js';
import * as extraWorkApi from '../../functions/api/operator/orders/[orderId]/extra-work.js';
import * as orderApi from '../../functions/api/operator/orders/[orderId].js';
import * as stillOwed from '../../functions/api/operator/still-owed.js';
import * as packet from '../../functions/api/operator/fallback-packet.js';
import { moneyByDriver } from '../../functions/_lib/money-by-driver.mjs';
import { dayCloseout } from '../../functions/_lib/day-closeout.mjs';
import { customerAmountFor, customerAmountSql, customerTotalView } from '../../functions/_lib/price-truth.mjs';
import { parseMinutes, parseRateCents, extraWorkCents } from '../../functions/_lib/extra-work.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { businessToday } from '../../functions/_lib/business-date.mjs';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const today = businessToday();
const NOW = new Date().toISOString();
const ADMIN = 'xw-admin';
const DRIVER_TOKEN = 'xw_fixture_phone_token_for_tests';

/* ---------------------------------------------------------------- 1. pricing */
console.log('\n== 1. pricing: rate x minutes to the nearest dollar ==');
eq('The 11/1 case: $32 an hour x 73 min = $39', extraWorkCents(3200, 73), 3900);
eq('$32 x 45 min = $24', extraWorkCents(3200, 45), 2400);
eq('$30 x 1 min = $0.50 rounds UP to $1', extraWorkCents(3000, 1), 100);
eq('no minutes = $0', extraWorkCents(3200, 0), 0);
eq('minutes typed: 73', parseMinutes('73'), 73);
eq('minutes typed: 1:13', parseMinutes('1:13'), 73);
eq('minutes typed: 1h 13m', parseMinutes('1h 13m'), 73);
eq('minutes typed: 2 h', parseMinutes('2 h'), 120);
eq('minutes typed: nonsense is not a time', parseMinutes('soon'), null);
eq('minutes typed: more than a day is not a time', parseMinutes('1500'), null);
eq('rate typed: "32" = 3200', parseRateCents({ rate: '32' }), 3200);
eq('rate typed: "$32.50" = 3250', parseRateCents({ rate: '$32.50' }), 3250);
eq('rate as cents: 3200', parseRateCents({ rate_cents: 3200 }), 3200);
eq('rate: zero is not a rate', parseRateCents({ rate: '0' }), null);
eq('rate: nothing sent = keep / default', parseRateCents({}), undefined);
{
  const tom = { amount_due_cents: 29500, distance_state: 'FEE_ACCEPTED', distance_fee_cents: 2000, extra_work_cents: 3900 };
  eq('customer amount = $295 + $20 fee + $39 extra work', customerAmountFor(tom).customer_amount_cents, 35400);
  eq('  the parts', [customerAmountFor(tom).product_cents, customerAmountFor(tom).surcharge_cents, customerAmountFor(tom).extra_work_cents], [29500, 2000, 3900]);
  eq('untimed (no charge yet) = $315', customerAmountFor({ ...tom, extra_work_cents: null }).customer_amount_cents, 31500);
  eq('a make-good stays $0', customerAmountFor({ ...tom, pricing_treatment: 'COMPLIMENTARY' }).customer_amount_cents, 0);
  const v = customerTotalView(tom, { label: 'Junior' });
  eq('the sheet header line says all three', v.fee_line, '$295 Junior + $20 long-distance fee + $39 extra work');
  eq('  a frozen $354 splits the same way', customerTotalView(tom, { frozenCents: 35400, label: 'Junior' }).fee_line, '$295 Junior + $20 long-distance fee + $39 extra work');
  ok('the SQL rule adds extra_work_cents', /extra_work_cents/.test(customerAmountSql('o')));
}

/* ---------------------------------------------------------------- the world */
const { raw, db } = freshDb();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: ADMIN, HSF_TEST_CONTROLS: '1' };
ins(raw, 'standards_revisions', { id: 'std_xw', rev: 1, active: 1, created_at: NOW, created_by: 'test', note: 'fixture',
  packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
  dump_discount_bp: 250, driver_hourly_cents: 1600 });
ins(raw, 'drivers', { id: 'drv_xw', display_name: 'ZZ Conrad Extrawork', active: 1, created_at: NOW, updated_at: NOW });
ins(raw, 'driver_devices', { id: 'dev_xw', driver_id: 'drv_xw', device_token_hash: await sha256Hex(DRIVER_TOKEN), active: 1, created_at: NOW });
ins(raw, 'routes', { id: 'rt_xw', route_date: today, driver_id: 'drv_xw', status: 'APPROVED', version: 1, data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
let seq = 0;
function fixtureOrder(name, { pkg = 'JUNIOR', pieces = null } = {}) {
  const id = 'ord_xw' + (++seq);
  ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: name, phone: '(555) 010-' + (3100 + seq),
    address: (40 + seq) + ' Invented Rack Ln, Ball Ground, GA 30107', package: pkg, custom_pieces: pieces, service: 'STACKED', order_status: 'ASSIGNED',
    requested_date: today, planned_date: today, amount_due_cents: 29500, distance_state: 'FEE_ACCEPTED', distance_fee_cents: 2000,
    payment_preference: 'CASH', data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
  ins(raw, 'order_items', { id: id + '_i', order_id: id, package: pkg, custom_pieces: pieces, quantity: 1, seq: 1, created_at: NOW });
  const sid = 'stp_' + id;
  ins(raw, 'route_stops', { id: sid, route_id: 'rt_xw', order_id: id, stop_sequence: seq, status: 'PENDING', standards_rev: 1,
    finalized_amount_cents: 31500, finalized_basis: 'APPROVAL', data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW,
    operational_snapshot_json: JSON.stringify({ name, address: (40 + seq) + ' Invented Rack Ln, Ball Ground, GA 30107', pkg,
      service: 'STACKED', items: [{ package: pkg, quantity: 1, custom_pieces: pieces }], amount_due_cents: 31500, product_amount_cents: 29500,
      surcharge_cents: 2000, payment_obligation: 'PAYMENT_DUE', work_kind: 'DELIVERY', standards_rev: 1 }) });
  return { id, sid };
}
const call = async (mod, method, path, { body, token = ADMIN, params = {} } = {}) => {
  const fn = mod['onRequest' + method.charAt(0) + method.slice(1).toLowerCase()];
  const res = await fn({ request: new Request('https://x' + path, { method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
    env, params, waitUntil: () => {} });
  let j = null; try { j = await res.json(); } catch { j = null; }
  return { status: res.status, data: j && j.data !== undefined ? j.data : j };
};
let evn = 0;
const event = (sid, type, payload, id) => call(driverEvents, 'POST', '/api/driver/events', { token: DRIVER_TOKEN,
  body: { events: [{ event_id: id || ('ev_xw_' + (++evn)), route_stop_id: sid, event_type: type, client_created_at: new Date().toISOString(), payload }] } });
const row = (sql, ...a) => raw.prepare(sql).get(...a);
const rows = (sql, ...a) => raw.prepare(sql).all(...a);
const line = (orderId) => row(`SELECT * FROM order_extra_work WHERE order_id = ? AND removed_at IS NULL`, orderId);
const ledger = (orderId) => row(`SELECT amount_cents, received_cents, status FROM revenue_entries WHERE source_key = ?`, 'HSF-ORDER-' + orderId);
const stopOf = (sid) => row(`SELECT status, finalized_amount_cents, finalized_basis FROM route_stops WHERE id = ?`, sid);
const download = async () => (await call(routeCurrent, 'GET', '/api/driver/route/current?date=' + today + '&view=full', { token: DRIVER_TOKEN })).data;

/* ---------------------------------------------------------------- 2. the Operator's line */
console.log('\n== 2. the Operator puts the extra work on the order ==');
const A = fixtureOrder('ZZ Tim Porchrackfix');
{
  const p = (id, body) => call(extraWorkApi, 'PUT', '/api/operator/orders/' + id + '/extra-work', { body, params: { orderId: id } });
  const code = (r) => [r.status, r.data && r.data.error && r.data.error.code];
  eq('no description is refused', code(await p(A.id, { rate: '32' })), [400, 'DESCRIPTION_REQUIRED']);
  eq('a rate that is not an amount is refused', code(await p(A.id, { description: 'x', rate: 'lots' })), [400, 'NOT_A_RATE']);
  eq('an estimate that is not a time is refused', code(await p(A.id, { description: 'x', estimate_minutes: 'later' })), [400, 'NOT_A_TIME']);
  ok('  nothing was stored by a refusal', !line(A.id));
  const r = await p(A.id, { description: 'Move old wood out of porch rack', estimate_minutes: '60' });
  eq('PUT answers 200', r.status, 200);
  const l = line(A.id);
  eq('stored: what, $32 default rate, estimate 60, no time yet', [l.description, l.rate_cents_per_hour, l.estimate_minutes, l.minutes, l.charge_cents],
    ['Move old wood out of porch rack', 3200, 60, null, null]);
  eq('the answer says it the way the sheet shows it', r.data.extra_work.words, 'Move old wood out of porch rack: $32 an hour, not timed yet');
  eq('  default rate offered', r.data.default_rate_cents, 3200);
  eq('the order is not charged yet', row(`SELECT extra_work_cents FROM orders WHERE id = ?`, A.id).extra_work_cents, null);
  const aud = rows(`SELECT actor_type, action, after_json FROM audit_log WHERE entity_id = ? AND action = 'EXTRA_WORK_SET'`, A.id);
  eq('one EXTRA_WORK_SET audit row, by the Operator', aud.map((x) => [x.actor_type, JSON.parse(x.after_json).rate_cents_per_hour]), [['OPERATOR', 3200]]);
  const ch = rows(`SELECT field, after_value, needs_reapproval FROM order_changes WHERE order_id = ?`, A.id);
  eq('an order_changes row like every order edit (no re-approval needed)', ch.map((c) => [c.field, c.needs_reapproval]), [['extra_work', 0]]);
  const g = await call(orderApi, 'GET', '/api/operator/orders/' + A.id, { params: { orderId: A.id } });
  eq('the order sheet GET carries the line', g.data.extra_work && g.data.extra_work.description, 'Move old wood out of porch rack');
  eq('  and the default rate', g.data.extra_work_default_rate_cents, 3200);
  const g2 = await call(extraWorkApi, 'GET', '/api/operator/orders/' + A.id + '/extra-work', { params: { orderId: A.id } });
  eq('GET extra-work', g2.data.extra_work.rate_words, '$32 an hour');
  const again = await p(A.id, { description: 'Move old wood out of porch rack', rate: '32', estimate_minutes: '1:00' });
  eq('a second PUT changes the same line (one live line per order)', [again.status, rows(`SELECT id FROM order_extra_work WHERE order_id = ?`, A.id).length], [200, 1]);
}

/* ---------------------------------------------------------------- 3. the driver's download */
console.log('\n== 3. the driver gets it on the stop, read live ==');
{
  const d = await download();
  const st = (d.stops || []).find((s) => s.order_id === A.id);
  ok('the stop is in the download', !!st, d);
  eq('extra_work on the stop', st && st.extra_work && [st.extra_work.description, st.extra_work.rate_cents, st.extra_work.estimate_minutes, st.extra_work.minutes],
    ['Move old wood out of porch rack', 3200, 60, null]);
  eq('the amount handed to the phone is the package + fee ($315)', st && st.amount_due_display, '315.00');
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('the phone adds rate x its own minutes (stopDueCents = base + Pricing.extraWorkCents)',
    /return stopBaseDueCents\(s\) \+ stopExtraCents\(s\)/.test(app) && /Pricing\.extraWorkCents\(x\.rateCents, m\)/.test(app));
  const sync = readFileSync(join(ROOT, 'driver-sync.mjs'), 'utf8');
  ok('driver-sync seeds extraWork and refreshes it on a held route', /extraWork: extraWorkSeed\(remoteStop\)/.test(sync) && /ls\.extraWork = xw/.test(sync));
}

/* ---------------------------------------------------------------- 4. a new phone */
console.log('\n== 4. a new phone times it: $354 at the door, $354 in the books ==');
{
  const r = await event(A.sid, 'PAYMENT', { method: 'CASH', verified_amount_cents: 35400, tip_cents: 0, due_cents: 35400,
    extra_work_minutes: 73, extra_work_source: 'TIMER', extra_work_cents: 3900 }, 'ev_xw_pay_A');
  eq('PAYMENT recorded', r.data.results && r.data.results[0].status, 'RECORDED');
  eq('no PAYMENT_MISMATCH for $354 collected', rows(`SELECT type FROM exceptions WHERE route_stop_id = ? AND resolved = 0`, A.sid).map((x) => x.type), []);
  const l = line(A.id);
  eq('the line: 73 min, TIMER, by the driver, on this stop, $39', [l.minutes, l.minutes_source, l.minutes_by, l.minutes_stop_id, l.charge_cents],
    [73, 'TIMER', 'drv_xw', A.sid, 3900]);
  eq('the order is charged $39', row(`SELECT extra_work_cents FROM orders WHERE id = ?`, A.id).extra_work_cents, 3900);
  eq('the stop now collects $354', [stopOf(A.sid).finalized_amount_cents, stopOf(A.sid).finalized_basis], [35400, 'EXTRA_WORK:TIMER']);
  const aud = rows(`SELECT actor_type, actor_id, after_json FROM audit_log WHERE entity_id = ? AND action = 'EXTRA_WORK_TIME_RECORDED'`, A.id);
  eq('EXTRA_WORK_TIME_RECORDED audit, by the driver', aud.map((x) => [x.actor_type, x.actor_id, JSON.parse(x.after_json).charge_cents]), [['DRIVER', 'drv_xw', 3900]]);
  const replay = await event(A.sid, 'PAYMENT', { method: 'CASH', verified_amount_cents: 35400, extra_work_minutes: 73 }, 'ev_xw_pay_A');
  eq('a replayed PAYMENT is a duplicate', replay.data.results[0].status, 'DUPLICATE_IGNORED');
  const d = await download();
  const st = d.stops.find((s) => s.order_id === A.id);
  eq('a re-download: still $315 to the phone, and the 73 minutes HSF holds', [st.amount_due_display, st.extra_work.minutes, st.extra_work.charge_cents], ['315.00', 73, 3900]);
  const c = await event(A.sid, 'COMPLETE', { pkg: 'Junior', service: 'STACKED', extra_work_minutes: 73, extra_work_source: 'TIMER' });
  eq('COMPLETE recorded', c.data.results[0].status, 'RECORDED');
  eq('the revenue line is $354', ledger(A.id) && ledger(A.id).amount_cents, 35400);
  eq('the same minutes again changed nothing (one audit row)', rows(`SELECT 1 FROM audit_log WHERE entity_id = ? AND action = 'EXTRA_WORK_TIME_RECORDED'`, A.id).length, 1);
  eq('no EXTRA_WORK_NOT_TIMED problem', rows(`SELECT type FROM exceptions WHERE route_stop_id = ? AND type = 'EXTRA_WORK_NOT_TIMED'`, A.sid).length, 0);
}

/* ---------------------------------------------------------------- 4b. a custom count in the same completion */
console.log('\n== 4b. a custom count and the timed work in ONE completion: both reach the books ==');
{
  const K = fixtureOrder('ZZ Kay Countandwork', { pkg: 'CUSTOM', pieces: 100 });
  await call(extraWorkApi, 'PUT', '/api/operator/orders/' + K.id + '/extra-work', { params: { orderId: K.id },
    body: { description: 'Carry it to the back porch', rate: '32' } });
  const c = await event(K.sid, 'COMPLETE', { pkg: 'Custom', service: 'STACKED', custom_pieces: 120,
    extra_work_minutes: 30, extra_work_source: 'TYPED' });
  eq('COMPLETE recorded', c.data.results[0].status, 'RECORDED');
  const wood = row(`SELECT amount_due_cents FROM orders WHERE id = ?`, K.id).amount_due_cents;
  ok('the count repriced the wood', wood > 0 && wood !== 29500, wood);
  eq('the stop = counted wood + $20 fee + $16 work (30 min at $32)', stopOf(K.sid).finalized_amount_cents, wood + 2000 + 1600);
  eq('the revenue line is the same figure', ledger(K.id).amount_cents, wood + 2000 + 1600);
  eq('  the line says TYPED, 30 min, $16', [line(K.id).minutes_source, line(K.id).minutes, line(K.id).charge_cents], ['TYPED', 30, 1600]);
}

/* ---------------------------------------------------------------- 5. The 11/1 Sunday */
console.log('\n== 5. The 11/1 Sunday: an old phone finishes at $315; Lyle enters the time; $39 is still owed ==');
const B = fixtureOrder('ZZ Tim Porchracksunday');
{
  await call(extraWorkApi, 'PUT', '/api/operator/orders/' + B.id + '/extra-work', { params: { orderId: B.id },
    body: { description: 'Move old wood out of porch rack', rate: '32' } });
  await event(B.sid, 'PAYMENT', { method: 'CASH', verified_amount_cents: 31500, tip_cents: 0 });
  const c = await event(B.sid, 'COMPLETE', { pkg: 'Junior', service: 'STACKED' });
  eq('the old phone’s COMPLETE is recorded (the delivery stands)', c.data.results[0].status, 'RECORDED');
  eq('booked at $315', ledger(B.id).amount_cents, 31500);
  const ex = rows(`SELECT type, severity, message FROM exceptions WHERE route_stop_id = ? AND resolved = 0`, B.sid);
  const nt = ex.find((x) => x.type === 'EXTRA_WORK_NOT_TIMED');
  ok('an EXTRA_WORK_NOT_TIMED problem tells Lyle in words', !!nt && /was not timed/.test(nt.message) && /\$32 an hour/.test(nt.message), ex);

  const r = await call(extraWorkApi, 'PUT', '/api/operator/orders/' + B.id + '/extra-work', { params: { orderId: B.id },
    body: { minutes: '1:13', reason: 'Conrad timed 1 h 13 min; the payment screen only asked $315.' } });
  eq('Lyle enters 1:13 on the order', [r.status, r.data.extra_work.minutes, r.data.extra_work.minutes_source], [200, 73, 'OPERATOR']);
  eq('  the answer says what moved', [r.data.recorded.delta_cents, r.data.recorded.ledger && r.data.recorded.ledger.still_owed_cents !== undefined], [3900, true]);
  eq('  the "not timed" problem is closed, with the time as its note', rows(`SELECT resolved, resolution_note FROM exceptions WHERE route_stop_id = ? AND type = 'EXTRA_WORK_NOT_TIMED'`, B.sid)
    .map((x) => [x.resolved, x.resolution_note]), [[1, 'Extra work timed: 1 h 13 min ($39).']]);
  eq('the finished stop is $354, as an audited correction', [stopOf(B.sid).status, stopOf(B.sid).finalized_amount_cents, stopOf(B.sid).finalized_basis],
    ['COMPLETE', 35400, 'CORRECTION:extra-work']);
  const L = ledger(B.id);
  eq('the revenue line is $354', L.amount_cents, 35400);
  const ec = rows(`SELECT old_value, new_value, source FROM economic_corrections WHERE source_key = ?`, 'HSF-ORDER-' + B.id);
  eq('  with an economic_corrections row', ec.map((x) => [x.old_value, x.new_value, x.source]), [['31500', '35400', 'EXTRA_WORK']]);

  /* The $315 reached Lyle (the barn handover). */
  raw.prepare(`UPDATE revenue_entries SET received_cents = 31500, status = 'PARTIAL' WHERE source_key = ?`).run('HSF-ORDER-' + B.id);
  const so = await call(stillOwed, 'GET', '/api/operator/still-owed?as_of=' + today);
  const mine = (so.data.owed || []).find((o) => o.order_id === B.id);
  ok('STILL OWED lists the customer', !!mine, so.data.owed);
  eq('  for $39', mine && mine.owed_cents, 3900);
  const notA = (so.data.owed || []).find((o) => o.order_id === A.id);
  ok('  and not the customer who paid $354', !notA);

  const mbd = await moneyByDriver(db, today);
  const all = (mbd.drivers || []).flatMap((d) => d.stops || d.rows || []);
  const bRow = all.find((x) => x.route_stop_id === B.sid || x.order_id === B.id);
  ok('money by driver expects $354 from the customer', bRow && (bRow.expected_cents === 35400 || bRow.due_cents === 35400), bRow || mbd);

  const co = await dayCloseout(db, today, { purge: false });
  const cust = ((co.customers && co.customers.rows) || co.customers || []).find((x) => x.order_id === B.id);
  eq('the day close-out: due $354', cust && cust.due_cents, 35400);
  ok('  and the order words say the extra work', cust && /\$39 extra work/.test(cust.order), cust);
  eq('  not paid in full', cust && cust.state, 'PART_PAID');
}

/* ---------------------------------------------------------------- 6. rate change, remove */
console.log('\n== 6. a rate change re-charges the minutes; REMOVE takes the charge back out ==');
{
  const r = await call(extraWorkApi, 'PUT', '/api/operator/orders/' + B.id + '/extra-work', { params: { orderId: B.id },
    body: { rate: '30' } });
  eq('$30 x 73 min = $37 (nearest dollar)', [r.data.extra_work.charge_cents, row(`SELECT extra_work_cents FROM orders WHERE id = ?`, B.id).extra_work_cents], [3700, 3700]);
  eq('  the stop and the revenue line follow ($352)', [stopOf(B.sid).finalized_amount_cents, ledger(B.id).amount_cents], [35200, 35200]);
  const del = await call(extraWorkApi, 'DELETE', '/api/operator/orders/' + B.id + '/extra-work', { params: { orderId: B.id } });
  eq('REMOVE answers 200 with no line left', [del.status, del.data.extra_work], [200, null]);
  eq('  the charge is out of the order, the stop and the books ($315)', [row(`SELECT extra_work_cents FROM orders WHERE id = ?`, B.id).extra_work_cents,
    stopOf(B.sid).finalized_amount_cents, ledger(B.id).amount_cents], [null, 31500, 31500]);
  const kept = rows(`SELECT removed_at, removed_by FROM order_extra_work WHERE order_id = ?`, B.id);
  ok('  the row is kept, marked removed and by whom (nothing is hard-deleted)', kept.length === 1 && !!kept[0].removed_at && !!kept[0].removed_by, kept);
  ok('  EXTRA_WORK_REMOVED audited', rows(`SELECT 1 FROM audit_log WHERE entity_id = ? AND action = 'EXTRA_WORK_REMOVED'`, B.id).length === 1);
  const d = await download();
  const st = d.stops.find((s) => s.order_id === B.id);
  eq('the driver stops getting it', st ? st.extra_work : 'missing', null);
}

/* ---------------------------------------------------------------- 7. the paper plan */
console.log('\n== 7. the daily plan (fallback packet) says it ==');
{
  const C = fixtureOrder('ZZ Tim Porchrackpaper');
  await call(extraWorkApi, 'PUT', '/api/operator/orders/' + C.id + '/extra-work', { params: { orderId: C.id },
    body: { description: 'Move old wood out of porch rack', rate: '32' } });
  const pk = await call(packet, 'GET', '/api/operator/fallback-packet?date=' + today);
  const stops = ((pk.data && pk.data.drivers) || []).flatMap((d) => d.stops || []);
  const cs = stops.find((s) => /Porchrackpaper/.test(s.customer_name || ''));
  ok('untimed: "+ $32 an hour for Move old wood out of porch rack (time it)"', cs && /\+ \$32 an hour for Move old wood out of porch rack \(time it\)/.test(cs.collect_words), cs);
  const as = stops.find((s) => /Porchrackfix/.test(s.customer_name || ''));
  ok('timed: the amount includes it and says so', as && /Collect \$354\.00/.test(as.collect_words) && /includes \$39\.00 extra work, 1 h 13 min/.test(as.collect_words), as);
}

/* ---------------------------------------------------------------- 8. the files */
console.log('\n== 8. migration, export, labels, CSS ==');
{
  const mig = readFileSync(join(ROOT, 'migrations/0116_order_extra_work.sql'), 'utf8').replace(/--.*$/gm, '');
  ok('0116 is additive (no DROP, no UPDATE)', !/\bDROP\s|\bUPDATE\s/i.test(mig) && /CREATE TABLE IF NOT EXISTS order_extra_work/.test(mig) && /ALTER TABLE orders ADD COLUMN extra_work_cents INTEGER/.test(mig));
  ok('the export registers order_extra_work', /order_extra_work: 'SELECT \* FROM order_extra_work/.test(readFileSync(join(ROOT, 'functions/api/operator/export.js'), 'utf8')));
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  ok('Operator 5.0H.167.0, driver-scorecard-1, lyle-texts-1, new-order-push-1, senior-3-1, split-order-1, on-time-1, maps-cost-1', /OPERATOR_BUILD = 'Operator 5\.0H\.167\.0'/.test(op));
  ok('Driver 4.34.0 / hsf-driver-v111', /Driver build 4\.34\.0 \/ hsf-driver-v111/.test(readFileSync(join(ROOT, 'service-worker.js'), 'utf8')) &&
    /HSF_CACHE = 'hsf-driver-v111'/.test(readFileSync(join(ROOT, 'precache-manifest.js'), 'utf8')) &&
    /APP_BUILD = 'Driver build 4\.34\.0'/.test(readFileSync(join(ROOT, 'app.js'), 'utf8')));
  const css = readFileSync(join(ROOT, 'operator/operator.css'), 'utf8');
  const block = css.slice(css.indexOf('/* extra-work-hourly-1'));
  ok('operator.css: the extra-work block is rem only (no px font size)', block.length > 100 && !/font-size:\s*[\d.]+px/.test(block));
  ok('the sheet’s extra-work buttons are never the primary style', !/btn--primary[^']*' data-act="oxw-/.test(op) && /data-act="oxw-save"/.test(op));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
