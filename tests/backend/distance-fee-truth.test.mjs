/* DISTANCE FEE IN THE MONEY PATH (ported onto live in CR1 2026-09-21 from hotfix-distance-fee) — the price rule and charge convergence on the real production schema (every migration in memory,
 * no new migration). Synthetic only.   node tests/backend/distance-fee-hotfix.test.mjs */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { customerAmountFor, customerAmountSql, convergeChargeExpectation, acceptedSurchargeCents } from '../../functions/_lib/price-truth.mjs';
import { deliveryRevenueStatement, existingDeliveryRevenueId } from '../../functions/_lib/revenue.mjs';
import { getActiveStandards } from '../../functions/_lib/standards.mjs';
import { priceItems } from '../../functions/_lib/order-items.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } };
const eq = (n, a, b) => ok(n + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
function d1(s) {
  const stmt = (sql, params = []) => ({ sql, params, bind: (...p) => stmt(sql, p),
    run: async () => { const r = s.prepare(sql).run(...params); return { success: true, meta: { changes: Number(r.changes) } }; },
    first: async () => s.prepare(sql).get(...params) ?? null, all: async () => ({ results: s.prepare(sql).all(...params) }) });
  return { prepare: (sql) => stmt(sql), batch: async (list) => { s.exec('BEGIN');
    try { const o = list.map((x) => ({ meta: { changes: Number(s.prepare(x.sql).run(...x.params).changes) } })); s.exec('COMMIT'); return o; }
    catch (e) { s.exec('ROLLBACK'); throw e; } } };
}
const s = new DatabaseSync(':memory:');
const dir = new URL('../../migrations/', import.meta.url);
const migs = readdirSync(dir).filter((x) => x.endsWith('.sql')).sort();
for (const f of migs) s.exec(readFileSync(new URL(f, dir), 'utf8'));
const db = d1(s);
const one = (sql, ...p) => s.prepare(sql).get(...p);
const n = (sql) => Number(Object.values(s.prepare(sql).get())[0]);
let seq = 0;
function ins(table, values) {
  const cols = s.prepare(`PRAGMA table_info(${table})`).all();
  const row = { ...values };
  for (const c of cols) {
    if (row[c.name] !== undefined) continue;
    if (c.notnull && c.dflt_value === null && !c.pk) row[c.name] = /INT|REAL/i.test(c.type) ? 0 : (c.name.endsWith('_at') ? '2031-03-01T12:00:00.000Z' : 'zz');
    if (c.pk && row[c.name] === undefined && !/INT/i.test(c.type)) row[c.name] = table.slice(0, 3) + '_zz' + (++seq);
  }
  const keys = Object.keys(row);
  s.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => row[k]));
  return row;
}
/* The fee needs no migration of its own. Pinned first as "the schema ends at 0072" (CR1); later
   passes add tables, so the claim is kept as what it meant: nothing after 0072 touches the fee. */
{
  const after = migs.filter((m) => m > '0072_execution_truth.sql');
  /* 0093 (delivery-fee-economics-1) is the one deliberate exception: it records the quotes that are
     sent and what customers answered, and adds the policy snapshot to the quote store. It adds no
     column to orders and never touches amount_due_cents or the fee columns' meaning. */
  const touches = after.filter((m) => m !== '0093_delivery_fee_quotes.sql' && m !== '0101_fee_quote_delivered_before_answer.sql' && /distance_fee|distance_state|order_distance_quotes/.test(
    readFileSync(new URL(m, dir), 'utf8')));
  eq('NO NEW MIGRATION for the fee: nothing after 0072 touches it (except 0093, the quote record, and 0101, which only adds the delivered-before-answer outcome to it)', touches, []);
}

const DAY = '2031-03-08';
ins('drivers', { id: 'drv_h', display_name: 'ZZ Hotfix Driver', active: 1 });
ins('routes', { id: 'rte_h', route_date: DAY, driver_id: 'drv_h', status: 'APPROVED', version: 1 });
let k = 0;
const order = (tag, extra = {}) => ins('orders', { id: 'ord_' + tag, canonical_key: 'k_' + tag, customer_name: 'Zh ' + tag, phone: '(555) 011-' + String(1000 + (++k)),
  address: k + ' Zh Rd', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500, order_status: 'ASSIGNED', requested_date: DAY, planned_date: DAY,
  created_at: '2031-03-01T10:00:00.000Z', updated_at: '2031-03-01T10:00:00.000Z', ...extra });
const stop = (tag, orderId, extra = {}) => ins('route_stops', { id: 'stp_' + tag, route_id: 'rte_h', order_id: orderId, stop_sequence: 1, status: 'PENDING',
  finalized_amount_cents: 29500, operational_snapshot_json: JSON.stringify({ payment_obligation: 'PAYMENT_DUE' }), ...extra });
async function deliver(tag, orderId, cents, { received = 0, method = null, complimentary = false } = {}) {
  s.prepare(`UPDATE route_stops SET status = 'COMPLETE' WHERE id = ?`).run('stp_' + tag);
  s.prepare(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ?`).run(orderId);
  await db.batch([deliveryRevenueStatement(db, { existingId: await existingDeliveryRevenueId(db, 'stp_' + tag, orderId), routeStopId: 'stp_' + tag, orderId,
    driverId: 'drv_h', customerName: 'Zh', amountCents: cents, receivedCents: received, paymentMethod: method, occurredDate: DAY, dataMode: 'PRODUCTION', complimentary })]);
}
const ledger = (o) => one(`SELECT amount_cents, received_cents, status, difference_class FROM revenue_entries WHERE source_key = ?`, 'HSF-ORDER-' + o);
const row = (o) => one(`SELECT * FROM orders WHERE id = ?`, o);

console.log('\n== base price, accepted, different and waived fees ==');
order('BASE');
eq('base price: the customer owes the wood', customerAmountFor(row('ord_BASE')).customer_amount_cents, 29500);
order('ACC', { distance_state: 'FEE_ACCEPTED', distance_fee_cents: 3500 });
eq('accepted fee: wood + fee', [customerAmountFor(row('ord_ACC')).customer_amount_cents, customerAmountFor(row('ord_ACC')).product_cents], [33000, 29500]);
order('EDIT', { distance_state: 'FEE_ACCEPTED', distance_fee_cents: 2000 });
eq('a different accepted figure (EDITED is stored as FEE_ACCEPTED): wood + that figure', customerAmountFor(row('ord_EDIT')).customer_amount_cents, 31500);
order('WAIVE', { distance_state: 'FEE_WAIVED', distance_fee_cents: 0 });
eq('waived: the wood only', customerAmountFor(row('ord_WAIVE')).customer_amount_cents, 29500);
order('REMEASURE', { distance_state: 'AWAITING_DISTANCE_FEE_APPROVAL', distance_fee_cents: 3500 });
eq('a re-measured order keeps an old figure in the column; it is not charged', acceptedSurchargeCents(row('ord_REMEASURE')), 0);

console.log('\n== existing prices keep their meaning ==');
{
  const std = await getActiveStandards(db);
  const dumped = priceItems(std, [{ package: 'JUNIOR', quantity: 1, custom_pieces: null }], { service: 'DUMPED' });
  order('DUMP', { service: 'DUMPED', amount_due_cents: dumped.amount_due_cents });
  eq('a discount (dumped) is untouched', customerAmountFor(row('ord_DUMP')).customer_amount_cents, dumped.amount_due_cents);
  const mixed = priceItems(std, [{ package: 'JUNIOR', quantity: 1, custom_pieces: null }, { package: 'FRESHMAN', quantity: 2, custom_pieces: null }], { service: 'STACKED' });
  order('MIX', { package: 'MIXED', amount_due_cents: mixed.amount_due_cents });
  eq('existing mixed packages are untouched', customerAmountFor(row('ord_MIX')).customer_amount_cents, mixed.amount_due_cents);
  order('CUSTOMPRICE', { amount_override_cents: 25000, amount_override_reason: 'custom agreed price' });
  eq('a custom price set by hand is untouched', customerAmountFor(row('ord_CUSTOMPRICE')).customer_amount_cents, 25000);
  order('CUSTOMFEE', { amount_override_cents: 25000, amount_override_reason: 'custom agreed price', distance_state: 'FEE_ACCEPTED', distance_fee_cents: 3500 });
  eq('a custom price with an accepted fee adds the fee', customerAmountFor(row('ord_CUSTOMFEE')).customer_amount_cents, 28500);
}

console.log('\n== make-good ==');
ins('service_recovery', { id: 'sr_h', reason: 'zz', pricing_treatment: 'COMPLIMENTARY', charge_cents: 0, status: 'SCHEDULED', entered_by: 'TEST', created_at: 'x', updated_at: 'x' });
order('MG', { service_recovery_id: 'sr_h', pricing_treatment: 'COMPLIMENTARY', amount_override_cents: 0, amount_override_reason: 'Complimentary', distance_state: 'FEE_ACCEPTED', distance_fee_cents: 3500 });
eq('a make-good owes $0 even with a fee recorded', [customerAmountFor(row('ord_MG')).customer_amount_cents, customerAmountFor(row('ord_MG')).ignored_surcharge_cents], [0, 3500]);

console.log('\n== the Driver amount follows the fee answer, once ==');
stop('ACC', 'ord_ACC', { finalized_amount_cents: 29500 });
const c1 = await convergeChargeExpectation(db, { orderId: 'ord_ACC', actor: 'OPERATOR', reason: 'DISTANCE_FEE_ACCEPTED', includePendingStops: true });
eq('the approved, undelivered stop moves to wood + fee', [one(`SELECT finalized_amount_cents FROM route_stops WHERE id = 'stp_ACC'`).finalized_amount_cents, c1.stops_updated], [33000, 1]);
const c2 = await convergeChargeExpectation(db, { orderId: 'ord_ACC', actor: 'OPERATOR', reason: 'DISTANCE_FEE_ACCEPTED', includePendingStops: true });
eq('retry: nothing changes a second time', [c2.stops_updated, c2.ledger], [0, null]);
stop('MGS', 'ord_MG', { finalized_amount_cents: 0, operational_snapshot_json: JSON.stringify({ payment_obligation: 'NO_PAYMENT_DUE' }) });
await convergeChargeExpectation(db, { orderId: 'ord_MG', actor: 'OPERATOR', reason: 'x', includePendingStops: true });
eq('a make-good stop stays $0 and no payment due', [one(`SELECT finalized_amount_cents FROM route_stops WHERE id = 'stp_MGS'`).finalized_amount_cents,
  JSON.parse(one(`SELECT operational_snapshot_json AS j FROM route_stops WHERE id = 'stp_MGS'`).j).payment_obligation], [0, 'NO_PAYMENT_DUE']);
order('FREE', { amount_override_cents: 0, amount_override_reason: 'full discount', distance_state: 'FEE_ACCEPTED', distance_fee_cents: 3500 });
stop('FREE', 'ord_FREE', { finalized_amount_cents: 0, operational_snapshot_json: JSON.stringify({ payment_obligation: 'NO_PAYMENT_DUE' }) });
await convergeChargeExpectation(db, { orderId: 'ord_FREE', actor: 'OPERATOR', reason: 'DISTANCE_FEE_ACCEPTED', includePendingStops: true });
eq('a $0 order that now owes a fee can no longer say no payment due', JSON.parse(one(`SELECT operational_snapshot_json AS j FROM route_stops WHERE id = 'stp_FREE'`).j).payment_obligation, 'PAYMENT_DUE');

console.log('\n== the charge, once, and payments never rewritten ==');
await deliver('ACC', 'ord_ACC', 33000, { received: 33000, method: 'CASH' });
await deliver('ACC', 'ord_ACC', 33000, { received: 33000, method: 'CASH' });
eq('a replayed completion leaves one $330 charge', [n(`SELECT COUNT(*) FROM revenue_entries WHERE source_key = 'HSF-ORDER-ord_ACC'`), ledger('ord_ACC').amount_cents], [1, 33000]);
order('LATE'); stop('LATE', 'ord_LATE'); await deliver('LATE', 'ord_LATE', 29500, { received: 20000, method: 'CASH' });
s.prepare(`UPDATE orders SET distance_state = 'FEE_ACCEPTED', distance_fee_cents = 3500 WHERE id = 'ord_LATE'`).run();
const late = await convergeChargeExpectation(db, { orderId: 'ord_LATE', actor: 'OPERATOR', reason: 'Fee agreed after delivery' });
eq('fee agreed after a partial payment: charge $330, $200 received kept, $130 still owed', [ledger('ord_LATE').amount_cents, ledger('ord_LATE').received_cents, ledger('ord_LATE').status, late.ledger.balance_cents], [33000, 20000, 'PARTIAL', 13000]);
eq('  with a correction trail', n(`SELECT COUNT(*) FROM economic_corrections WHERE source_key = 'HSF-ORDER-ord_LATE' AND old_value = '29500' AND new_value = '33000'`), 1);
order('OVER'); stop('OVER', 'ord_OVER'); await deliver('OVER', 'ord_OVER', 29500, { received: 29500, method: 'CASH' });
s.prepare(`UPDATE orders SET amount_override_cents = 25000, amount_override_reason = 'corrected' WHERE id = 'ord_OVER'`).run();
const over = await convergeChargeExpectation(db, { orderId: 'ord_OVER', actor: 'BRAY', reason: 'correction' });
eq('overpaid after a lower price: received kept, excess named for Bray', [ledger('ord_OVER').received_cents, ledger('ord_OVER').status, over.ledger.overpaid_cents, ledger('ord_OVER').difference_class], [29500, 'RECEIVED', 4500, 'UNCLASSIFIED']);
await deliver('MGS', 'ord_MG', 0, { complimentary: true });
eq('a make-good books $0 with nothing to chase, and convergence never invents money', [ledger('ord_MG').amount_cents, ledger('ord_MG').status, (await convergeChargeExpectation(db, { orderId: 'ord_MG', actor: 'BRAY', reason: 'x' })).ledger], [0, 'NO_PAYMENT_DUE', null]);

console.log('\n== reconciliation readers use the same rule ==');
const rows = s.prepare(`SELECT o.*, ${customerAmountSql('o')} AS sql_amount FROM orders o`).all();
ok('the SQL twin agrees with the rule on every fixture order', rows.every((r) => r.sql_amount === customerAmountFor(r).customer_amount_cents),
  rows.filter((r) => r.sql_amount !== customerAmountFor(r).customer_amount_cents).map((r) => r.id));
order('PRACTICE', { data_mode: 'PRACTICE', distance_state: 'FEE_ACCEPTED', distance_fee_cents: 3500 });
eq('practice is left alone', (await convergeChargeExpectation(db, { orderId: 'ord_PRACTICE', actor: 'BRAY', reason: 'x' })).skipped, 'NOT_PRODUCTION');

console.log('\nPASSED ' + pass + '   FAILED ' + fail);
process.exit(fail ? 1 : 0);
