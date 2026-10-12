/* LIVEFIX-2, BUG 1 — A $327 ORDER WAS APPROVED, SHOWN TO THE DRIVER AND BOOKED AS $3.27 (2026-10-11).
 *
 * The production sequence, replayed (ids and numbers only; order dca677, JUNIOR STACKED, Sunday):
 *   17:39  the owner types the order's override as "327" in the order form. The form displays and expects
 *          dollars ("327.00"), but the server read a bare "327" as CENTS: amount_override_cents = 327.
 *   17:45  APPROVE & SEND froze the stop at that: route_stops.finalized_amount_cents = 327, snapshot $3.27.
 *   18:00  the owner corrected the override. orders.amount_override_cents = 32700 ("amount due $327.00").
 *          Nothing refroze the stop (the amount is not a LOGISTICS field, so no re-approval was asked for
 *          either): the stop stayed at 327, and with it the Driver's payment page, the PAYMENT check
 *          (a correct $327.00 collection opens PAYMENT_MISMATCH "vs due 3.27") and the revenue line.
 *   The same slip happened on d387a8 on 10/3 (HSF_CHANGES_NEEDED #13).
 *
 * WHAT THIS HOLDS:
 *   a typed STRING is dollars, a JSON NUMBER is cents, and nothing above $10,000 is believed (the old
 *     workaround "type cents" now reads as $32,700 and is refused with a sentence)
 *   an override order approved -> the stop's final amount equals the override in cents
 *   an override EDITED after approval -> the pending stop follows it, in the same batch, with an audit row
 *   the Driver's route and the payment check read the new figure
 *   a driver's own count (CORRECTION:) and a COMPLETE stop are never rewritten by an order edit
 *   clearing the override restores the standard price on the order and on the stop
 *   the price preview reads the field the way the save does
 *
 *   node tests/backend/override-dollars-and-stop-follows.test.mjs     (real schema in memory, no server)
 */
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestPatch as orderPatch } from '../../functions/api/operator/orders/[orderId].js';
import { onRequestPost as pricePost } from '../../functions/api/operator/price.js';
import { onRequestGet as routeCurrent } from '../../functions/api/driver/route/current.js';
import { onRequestPost as eventsPost } from '../../functions/api/driver/events.js';
import { buildCommit } from '../../functions/_lib/day-commit.mjs';
import { overrideCentsFromInput, MAX_OVERRIDE_CENTS } from '../../functions/_lib/db.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

console.log('\n== the field is read the way a person types it ==');
eq('"327" is $327.00', overrideCentsFromInput('327'), { cents: 32700 });
eq('"327.00" is $327.00', overrideCentsFromInput('327.00'), { cents: 32700 });
eq('"$327" is $327.00', overrideCentsFromInput('$327'), { cents: 32700 });
eq('"3.27" is $3.27 (a real small price stays small)', overrideCentsFromInput('3.27'), { cents: 327 });
eq('the number 32700 is cents', overrideCentsFromInput(32700), { cents: 32700 });
eq('blank clears it', overrideCentsFromInput(''), { cents: null });
eq('null clears it', overrideCentsFromInput(null), { cents: null });
eq('zero is a real answer (a make-good)', overrideCentsFromInput('0'), { cents: 0 });
{
  const r = overrideCentsFromInput('32700');
  ok('"32700" (the old type-cents workaround) is refused, not read as $32,700', r.error === 'OVERRIDE_TOO_LARGE', r);
  ok('  and the sentence names the dollars it would have been and the way to type $327.00',
     /32700\.00/.test(r.message) && /327/.test(r.message), r.message);
  eq('exactly $10,000.00 is allowed', overrideCentsFromInput(MAX_OVERRIDE_CENTS), { cents: MAX_OVERRIDE_CENTS });
  ok('words are not an amount', overrideCentsFromInput('abc').error === 'NOT_AN_AMOUNT');
}

const { raw, db } = freshDb();
const DAY = addDays(businessToday(), 3);
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
const ts = ago(24 * 60);
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin' };
const auth = { Authorization: 'Bearer test-admin', 'Content-Type': 'application/json' };

ins(raw, 'standards_revisions', { id: 'std_lf', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
  packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 }, SOPHOMORE: { count: 105, price: 175 } }),
  dump_discount_bp: 250, driver_hourly_cents: 1600 });
ins(raw, 'drivers', { id: 'drv_warrick', display_name: 'ZZ Warrick Fenwick', active: 1, training_status: 'READY', driver_tier: 1,
  role: 'DRIVER', created_at: ts, updated_at: ts });
ins(raw, 'trucks', { id: 'trk_lf', driver_id: 'drv_warrick', capacity_evidence: 'ESTIMATED', capacity_juniors: 6,
  evidence_note: 'Test fixture capacity. Not a real measurement.', active: 1, created_at: ts, updated_at: ts });
const TOKEN = 'tok_warrick_' + Math.random().toString(36).slice(2);
ins(raw, 'driver_devices', { id: 'dev_warrick', driver_id: 'drv_warrick',
  device_token_hash: createHash('sha256').update(TOKEN).digest('hex'), active: 1, created_at: ts });

let seq = 0;
const order = (extra = {}) => {
  const n = ++seq;
  const id = 'ord_lf_' + n;
  ins(raw, 'orders', { id, customer_name: 'ZZ Override ' + n, phone: '(555) 010-1' + String(n).padStart(3, '0'),
    address: n + ' Invented Way', canonical_key: 'ck_lf_' + n, package: 'JUNIOR', service: 'STACKED',
    order_status: 'NEW', amount_due_cents: 29500, planned_date: DAY, requested_date: DAY, created_at: ts, updated_at: ts,
    ...extra });
  ins(raw, 'order_items', { id: 'oi_lf_' + n, order_id: id, package: 'JUNIOR', quantity: 1, seq: 1, created_at: ts, updated_at: ts });
  return id;
};
const approve = async (orderIds, date = DAY) => {
  const res = await buildCommit(db, { date, actorId: 'test',
    assignments: [{ driver_id: 'drv_warrick', stops: orderIds.map((order_id) => ({ order_id })) }] });
  await db.batch(res.statements);
  raw.prepare(`UPDATE routes SET status = 'APPROVED', approved_at = ?, version = 1 WHERE route_date = ?`).run(ts, date);
};
const stopOf = (orderId) => raw.prepare(`SELECT * FROM route_stops WHERE order_id = ?`).get(orderId);
const orderOf = (id) => raw.prepare(`SELECT * FROM orders WHERE id = ?`).get(id);
const patch = async (orderId, body) => {
  const request = new Request('https://hsf.test/api/operator/orders/' + orderId, { method: 'PATCH', headers: auth, body: JSON.stringify(body) });
  const res = await orderPatch({ request, env, params: { orderId }, waitUntil: () => {} });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const snap = (s) => JSON.parse(s.operational_snapshot_json);

console.log('\n== the 10/11 sequence: typed 327 -> approved -> corrected ==');
const A = order();
{
  const r1 = await patch(A, { amount_override_cents: '327', amount_override_reason: 'Special day of delivery',
    items: [{ package: 'JUNIOR', quantity: 1 }], planned_date: DAY });
  eq('the owner types 327 in the dollars box: saved', r1.status, 200);
  eq('  the order carries $327.00, not 327 cents', orderOf(A).amount_override_cents, 32700);
  eq('  and the order total follows it', orderOf(A).amount_due_cents, 32700);
}
await approve([A]);
{
  const s = stopOf(A);
  eq('APPROVED: the stop is frozen at the override in cents', s.finalized_amount_cents, 32700);
  eq('  its snapshot agrees', snap(s).amount_due_cents, 32700);
  eq('  and says a person set the total, so payment is due', snap(s).payment_obligation, 'PAYMENT_DUE');
}

console.log('\n== the production state: a stop frozen at $3.27, then the owner corrects the order ==');
const B = order({ amount_override_cents: 327, amount_override_reason: 'Special day of delivery', amount_due_cents: 327, planned_date: DAY });
await approve([A, B]);
{
  const s = stopOf(B);
  eq('(setup) approval froze what the order said then: 327', s.finalized_amount_cents, 327);
  eq('(setup) a stop that was already $327.00 is unchanged by re-approving', stopOf(A).finalized_amount_cents, 32700);
}
{
  const r = await patch(B, { amount_override_cents: 32700, amount_override_reason: 'Special day of delivery',
    items: [{ package: 'JUNIOR', quantity: 1 }] });
  eq('the owner corrects the override to 32700 cents: saved', r.status, 200);
  eq('  the order says 32700', orderOf(B).amount_override_cents, 32700);
  const s = stopOf(B);
  eq('  THE STOP FOLLOWS: finalized amount is 32700, not 327', s.finalized_amount_cents, 32700);
  eq('  basis says an order edit set it', s.finalized_basis, 'ORDER_EDIT:ORDER_OVERRIDE_EDIT');
  eq('  the snapshot the phone downloads agrees', snap(s).amount_due_cents, 32700);
  eq('  and the wood figure beside it', snap(s).product_amount_cents, 32700);
  eq('  the response names the stop that followed', (r.data.stops_amount_updated || []).map((x) => x.amount_cents), [32700]);
  const au = raw.prepare(`SELECT before_json, after_json FROM audit_log WHERE action = 'DRIVER_AMOUNT_FOLLOWS_PRICE' AND entity_id = ?`).all(s.id);
  eq('  one audit row carries both numbers', au.length === 1 && JSON.parse(au[0].before_json).amount_cents === 327 && JSON.parse(au[0].after_json).amount_cents === 32700, true);
}

console.log('\n== saving the order again repairs a stop that disagrees, and writes nothing when they agree ==');
{
  const H = order({ amount_override_cents: 32700, amount_override_reason: 'Special day of delivery', amount_due_cents: 32700 });
  await approve([H], addDays(DAY, 6));
  raw.prepare(`UPDATE route_stops SET finalized_amount_cents = 327, operational_snapshot_json = json_set(operational_snapshot_json, '$.amount_due_cents', 327) WHERE order_id = ?`).run(H);
  eq('(setup) the stop is frozen at the wrong figure while the order says $327.00', [stopOf(H).finalized_amount_cents, orderOf(H).amount_override_cents], [327, 32700]);
  const r = await patch(H, { amount_override_cents: '327.00', amount_override_reason: 'Special day of delivery', items: [{ package: 'JUNIOR', quantity: 1 }] });
  eq('the override sent again, unchanged: saved', r.status, 200);
  eq('  the stop is repaired', stopOf(H).finalized_amount_cents, 32700);
  const audits = () => raw.prepare(`SELECT COUNT(*) AS c FROM audit_log WHERE action = 'DRIVER_AMOUNT_FOLLOWS_PRICE' AND entity_id = ?`).get(stopOf(H).id).c;
  eq('  with one audit row', audits(), 1);
  await patch(H, { amount_override_cents: '327.00', amount_override_reason: 'Special day of delivery', items: [{ package: 'JUNIOR', quantity: 1 }] });
  eq('saving it a third time, when they already agree, writes nothing more', audits(), 1);
  const J = order();
  await approve([J], addDays(DAY, 7));
  raw.prepare(`UPDATE route_stops SET finalized_amount_cents = 28000 WHERE order_id = ?`).run(J);
  await patch(J, { notes: 'gate code 1234', items: [{ package: 'JUNIOR', quantity: 1 }] });
  eq('an edit that has no override in it never reprices an approved stop', stopOf(J).finalized_amount_cents, 28000);
}

console.log('\n== what the driver and the money checks read ==');
{
  const request = new Request('https://hsf.test/api/driver/route/current', { headers: { Authorization: 'Bearer ' + TOKEN } });
  const res = await routeCurrent({ request, env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
  const data = await res.json();
  const row = (data.stops || []).find((x) => x.order_id === B);
  ok('the Driver route lists the stop', !!row, Object.keys(data));
  eq('the Driver payment page shows $327.00 due', row && row.amount_due_display, '327.00');
}
{
  const post = async (event_type, payload) => {
    const request = new Request('https://hsf.test/api/driver/events', { method: 'POST',
      headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_id: 'ev_' + event_type + '_' + Math.random().toString(36).slice(2), route_stop_id: stopOf(B).id,
        event_type, payload, client_created_at: new Date().toISOString() }) });
    const res = await eventsPost({ request, env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
    return res.json();
  };
  const r = await post('PAYMENT', { method: 'ZELLE', verified_amount_cents: 32700, tip_cents: 0 });
  ok('collecting exactly $327.00 is accepted', r.ok !== false, r);
  const mism = raw.prepare(`SELECT message FROM exceptions WHERE route_stop_id = ? AND type = 'PAYMENT_MISMATCH'`).all(stopOf(B).id);
  eq('  and raises no PAYMENT_MISMATCH', mism.length, 0);
}

console.log('\n== what an order edit must NOT rewrite ==');
{
  const C = order();
  await approve([C], addDays(DAY, 1));
  raw.prepare(`UPDATE route_stops SET finalized_amount_cents = 41000, finalized_basis = 'CORRECTION:driver-custom-count' WHERE order_id = ?`).run(C);
  const r = await patch(C, { amount_override_cents: '250', amount_override_reason: 'Owner discount', items: [{ package: 'JUNIOR', quantity: 1 }] });
  eq('an override edit on a driver-counted stop: saved', r.status, 200);
  eq('  the driver\'s count stands', stopOf(C).finalized_amount_cents, 41000);

  const D = order();
  await approve([D], addDays(DAY, 2));
  raw.prepare(`UPDATE route_stops SET status = 'COMPLETE' WHERE order_id = ?`).run(D);
  const before = stopOf(D).finalized_amount_cents;
  const r2 = await patch(D, { amount_override_cents: '100', amount_override_reason: 'x', correction_reason: 'test', items: [{ package: 'JUNIOR', quantity: 1 }] });
  eq('an override correction on a COMPLETE stop: saved', r2.status, 200);
  eq('  the delivered stop keeps what it was', stopOf(D).finalized_amount_cents, before);
}

console.log('\n== refusals write nothing ==');
{
  const E = order();
  await approve([E], addDays(DAY, 3));
  const was = stopOf(E).finalized_amount_cents;
  const r = await patch(E, { amount_override_cents: '32700', amount_override_reason: 'old cents workaround' });
  eq('"32700" typed into the dollars box is refused', r.status, 400);
  ok('  with the dollars it would have meant', /32700\.00/.test(JSON.stringify(r.data)), r.data);
  eq('  the order is untouched', orderOf(E).amount_override_cents, null);
  eq('  the stop is untouched', stopOf(E).finalized_amount_cents, was);
}

console.log('\n== clearing the override restores the standard price everywhere ==');
{
  const F = order({ amount_override_cents: 500, amount_override_reason: 'x', amount_due_cents: 500 });
  await approve([F], addDays(DAY, 4));
  eq('(setup) frozen at the override', stopOf(F).finalized_amount_cents, 500);
  const r = await patch(F, { amount_override_cents: null });
  eq('clearing without resending the lines: saved', r.status, 200);
  eq('  the order is back to the standard Junior', orderOf(F).amount_due_cents, 29500);
  eq('  and so is the stop', stopOf(F).finalized_amount_cents, 29500);
}

console.log('\n== a free delivery is still free, and says so ==');
{
  const G = order();
  await approve([G], addDays(DAY, 5));
  const r = await patch(G, { amount_override_cents: '0', amount_override_reason: 'Make-good', items: [{ package: 'JUNIOR', quantity: 1 }] });
  eq('an override of $0: saved', r.status, 200);
  eq('  the stop is $0', stopOf(G).finalized_amount_cents, 0);
  eq('  and no payment is due', snap(stopOf(G)).payment_obligation, 'NO_PAYMENT_DUE');
}

console.log('\n== the price preview reads the field the way the save does ==');
{
  const post = async (amount_override_cents) => {
    const request = new Request('https://hsf.test/api/operator/price', { method: 'POST', headers: auth,
      body: JSON.stringify({ items: [{ package: 'JUNIOR', quantity: 1 }], service: 'STACKED', amount_override_cents }) });
    const res = await pricePost({ request, env, params: {}, waitUntil: () => {} });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const a = await post('327');
  eq('the preview of "327" is $327.00', a.data && a.data.amount_due_cents, 32700);
  const b = await post(32700);
  eq('the preview of the number 32700 is $327.00', b.data && b.data.amount_due_cents, 32700);
  const c = await post('32700');
  eq('the preview refuses "32700" exactly as the save does', c.status, 400);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
