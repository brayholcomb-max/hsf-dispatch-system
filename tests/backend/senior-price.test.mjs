/* LIVEFIX-2 — SENIOR IS $1,199, NEVER 3 x THE JUNIOR PRICE (owner rule 2026-10-02, restated 2026-10-11).
 *
 * The live conflict: pricing.js derived Senior as 3 x Junior ($885 at a $295 Junior) while the website and the owner
 * sell it at $1,199 ("three loads held in your name through March"). Every surface that priced a Senior
 * (the Operator quote, the order total, the frozen stop, the Driver's payment page, the Driver's settings line) read
 * that one function, so one constant fixes all of them. This is the same constant money-authority-3 carries
 * (pricing.js SENIOR_PRICE_CENTS = 119900); the larger Senior-loads ledger is NOT part of this branch.
 *
 * WHAT THIS HOLDS:
 *   the pricing function: $1,199 at today's Junior price and at any other Junior price; pieces stay 3 x Junior
 *   the Operator standards screen derives $1,199 and says it is fixed
 *   a quote for one Senior is $1,199; for a Freshman + Senior it is $39 + $1,199
 *   an order created as a Senior is $1,199 on the order, frozen at $1,199 on the stop, and the Driver's route
 *     downloads "1199.00" for it
 *   a SECOND Senior load (a Junior-size delivery entered with a $0 override, the only way this branch can say
 *     "paid on the Senior") adds $0 of package revenue: the stop is $0, NO_PAYMENT_DUE, and the day's total is
 *     $1,199, not $2,398
 *   the Driver app source holds no second Senior formula
 *
 * price-change-1 (owner Bray 2026-11-09): THE FIXED PRICE IS NOW $1,299. Every figure below that is the live Senior price
 * moved from $1,199 to $1,299; the rule (one constant, never 3 x the Junior) is unchanged. A Senior SOLD at $1,199 keeps it:
 * the last block holds an order priced $1,199 before the change, approved after it, frozen at $1,199.
 *
 *   node tests/backend/senior-price.test.mjs     (real schema in memory, no server)
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { freshDb, ins } from './_memory-db.mjs';
import Pricing from '../../pricing.js';
import { deriveStandards } from '../../functions/_lib/standards.mjs';
import { onRequestPost as ordersPost } from '../../functions/api/operator/orders.js';
import { onRequestPost as pricePost } from '../../functions/api/operator/price.js';
import { onRequestGet as routeCurrent } from '../../functions/api/driver/route/current.js';
import { buildCommit } from '../../functions/_lib/day-commit.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

console.log('\n== the pricing function: a fixed price ==');
const CURRENT = { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } };
const CHANGED = { FRESHMAN: { count: 24, price: 49 }, SOPHOMORE: { count: 80, price: 129 }, JUNIOR: { count: 200, price: 305 } };
eq('Senior at the $295 Junior is $1,299.00, not $885', Pricing.seniorPriceCents(CURRENT), 129900);
eq('Senior at a $305 Junior is still $1,299.00', Pricing.seniorPriceCents(CHANGED), 129900);
/* senior-3-1 (owner 2026-11-02): a Senior is a little more than three Juniors, 3.1 of them, in three deliveries. */
eq('Senior pieces across its three deliveries are 3.1 x Junior', Pricing.seniorTotalCount(CURRENT), 651);
eq('one Senior delivery is a little more than a Junior of wood (3.1 / 3)', Pricing.seniorLoadCount(CURRENT), 217);
eq('the constant is exported for the one that reads it', Pricing.SENIOR_PRICE_CENTS, 129900);

console.log('\n== the Driver app holds no second formula ==');
{
  /* The phone loads pricing.js as a plain script (HSF.pricing). Run it exactly that way. */
  const sandbox = { self: {} };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(new URL('../../pricing.js', import.meta.url), 'utf8'), sandbox);
  const phone = sandbox.HSF && sandbox.HSF.pricing;
  ok('pricing.js loads on the phone as HSF.pricing', !!phone);
  eq('  and the phone prices a Senior at $1,299.00', phone && phone.seniorPriceCents(CURRENT), 129900);
  const app = readFileSync(new URL('../../app.js', import.meta.url), 'utf8');
  ok('app.js asks pricing.js for the Senior price', /seniorPriceCentsNow\(pkgs\)\s*\{\s*return Pricing\.seniorPriceCents\(/.test(app));
  ok('app.js never multiplies the Junior price by three', !/JUNIOR\.price\)\s*\*\s*3|3\s*\*\s*toCents\(/.test(app));
  ok('app.js no longer calls Senior "derived" or "3 x Junior" at the price', !/Senior is derived|Senior = 3 × Junior/.test(app));
}

console.log('\n== the Operator standards screen ==');
{
  const std = { rev: 1, packages: CURRENT, dumpDiscount: 0.025, seniorSections: 3, betterValueThreshold: 0.85, recheckTolerance: 0.05 };
  const d = deriveStandards(std).derived;
  eq('Senior derived price is $1,299.00', d.senior.price_display, '1299.00');
  eq('  it says it is fixed', d.senior.price_fixed, true);
  const row = d.packages.find((p) => p.key === 'SENIOR');
  eq('  the package row agrees', row.price_display, '1299.00');
  ok('  and does not call itself 3 x Junior', !/Junior sections/.test(row.derived_from), row.derived_from);
  const moved = deriveStandards({ ...std, packages: CHANGED }).derived.senior.price_display;
  eq('a new Junior price does not move it', moved, '1299.00');
}

const { raw, db } = freshDb();
const DAY = addDays(businessToday(), 3);
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
const ts = ago(24 * 60);
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin' };
const auth = { Authorization: 'Bearer test-admin', 'Content-Type': 'application/json' };

ins(raw, 'standards_revisions', { id: 'std_sp', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
  packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, JUNIOR: { count: 210, price: 295 }, SOPHOMORE: { count: 70, price: 109 } }),
  dump_discount_bp: 250, driver_hourly_cents: 1600 });
ins(raw, 'drivers', { id: 'drv_sp', display_name: 'ZZ Sen Driver', active: 1, training_status: 'READY', driver_tier: 1,
  role: 'DRIVER', created_at: ts, updated_at: ts });
ins(raw, 'trucks', { id: 'trk_sp', driver_id: 'drv_sp', capacity_evidence: 'ESTIMATED', capacity_juniors: 6,
  evidence_note: 'Test fixture capacity. Not a real measurement.', active: 1, created_at: ts, updated_at: ts });
const TOKEN = 'tok_sp_' + Math.random().toString(36).slice(2);
ins(raw, 'driver_devices', { id: 'dev_sp', driver_id: 'drv_sp',
  device_token_hash: createHash('sha256').update(TOKEN).digest('hex'), active: 1, created_at: ts });

const quote = async (items, extra = {}) => {
  const request = new Request('https://hsf.test/api/operator/price', { method: 'POST', headers: auth,
    body: JSON.stringify({ items, service: 'STACKED', ...extra }) });
  const res = await pricePost({ request, env, params: {}, waitUntil: () => {} });
  return { status: res.status, data: await res.json().catch(() => null) };
};
let seq = 0;
const create = async (items, extra = {}) => {
  const n = ++seq;
  const body = { source_key: 'sp-' + n, customer_name: 'ZZ Senior ' + n, phone: '(555) 020-' + String(1000 + n),
    address: n + ' Invented Way', service: 'STACKED', requested_date: DAY, source_timestamp: new Date().toISOString(),
    items, ...extra };
  const request = new Request('https://hsf.test/api/operator/orders', { method: 'POST', headers: auth, body: JSON.stringify(body) });
  const res = await ordersPost({ request, env, params: {}, waitUntil: () => {} });
  const data = await res.json().catch(() => null);
  return { status: res.status, data, id: data && (data.order_id || (data.order && data.order.id)) };
};
const approve = async (orderIds, date = DAY) => {
  const res = await buildCommit(db, { date, actorId: 'test',
    assignments: [{ driver_id: 'drv_sp', stops: orderIds.map((order_id) => ({ order_id })) }] });
  await db.batch(res.statements);
  raw.prepare(`UPDATE routes SET status = 'APPROVED', approved_at = ?, version = 1 WHERE route_date = ?`).run(ts, date);
};
const stopOf = (orderId) => raw.prepare(`SELECT * FROM route_stops WHERE order_id = ?`).get(orderId);
const orderOf = (id) => raw.prepare(`SELECT * FROM orders WHERE id = ?`).get(id);
const snap = (s) => JSON.parse(s.operational_snapshot_json);

console.log('\n== the quote ==');
{
  const q = await quote([{ package: 'SENIOR', quantity: 1 }]);
  eq('a quote for one Senior is $1,299.00', q.data && q.data.amount_due_cents, 129900);
  const m = await quote([{ package: 'FRESHMAN', quantity: 1 }, { package: 'SENIOR', quantity: 1 }]);
  eq('Freshman + Senior is $39.00 + $1,299.00', m.data && m.data.amount_due_cents, 3900 + 129900);
}

console.log('\n== load one: the Senior order, its stop, the Driver ==');
const S1 = await create([{ package: 'SENIOR', quantity: 1 }], { package: 'SENIOR' });
ok('the Senior order is created', S1.status === 200 || S1.status === 201, S1.data);
{
  eq('the order total is $1,299.00', orderOf(S1.id).amount_due_cents, 129900);
  await approve([S1.id]);
  const s = stopOf(S1.id);
  eq('APPROVED: the stop is frozen at $1,299.00', s.finalized_amount_cents, 129900);
  eq('  the snapshot the phone downloads agrees', snap(s).amount_due_cents, 129900);
  eq('  and says a payment is due', snap(s).payment_obligation, 'PAYMENT_DUE');
  const request = new Request('https://hsf.test/api/driver/route/current', { headers: { Authorization: 'Bearer ' + TOKEN } });
  const res = await routeCurrent({ request, env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
  const data = await res.json();
  const row = (data.stops || []).find((x) => x.order_id === S1.id);
  ok('the Driver route lists the Senior stop', !!row, Object.keys(data));
  eq('  the Driver payment page shows $1,299.00 due', row && row.amount_due_display, '1299.00');
}

console.log('\n== load two: the same customer, a Junior-size delivery paid on the Senior ==');
const DAY2 = addDays(DAY, 14);
const S2 = await create([{ package: 'JUNIOR', quantity: 1 }], { package: 'JUNIOR', requested_date: DAY2,
  customer_name: orderOf(S1.id).customer_name + ' load 2', phone: '(555) 020-2002',
  amount_override_cents: 0, amount_override_reason: 'Senior load 2 of 3, paid on the Senior package. No package charge.' });
ok('the second load is created', S2.status === 200 || S2.status === 201, S2.data);
{
  eq('the second load carries $0 of package revenue', orderOf(S2.id).amount_due_cents, 0);
  await approve([S2.id], DAY2);
  const s = stopOf(S2.id);
  eq('  its stop is frozen at $0.00', s.finalized_amount_cents, 0);
  eq('  and no payment is due', snap(s).payment_obligation, 'NO_PAYMENT_DUE');
  const total = raw.prepare(`SELECT COALESCE(SUM(finalized_amount_cents),0) AS t FROM route_stops WHERE order_id IN (?, ?)`).get(S1.id, S2.id).t;
  eq('the two loads together book $1,299.00 of package revenue, not $2,598.00', total, 129900);
}

console.log('\n== a Senior sold at $1,199 before 11/9 keeps $1,199 (price-change-1) ==');
{
  const LEGACY = 'ord_sp_legacy';
  ins(raw, 'orders', { id: LEGACY, canonical_key: 'ck_sp_legacy', customer_name: 'ZZ Senior Legacy', phone: '(555) 020-3003',
    address: '3 Invented Way', package: 'SENIOR', service: 'STACKED', amount_due_cents: 119900, order_status: 'ACKNOWLEDGED',
    requested_date: DAY, distance_state: 'LOCAL', created_at: ts, updated_at: ts });
  ins(raw, 'order_items', { id: 'itm_sp_legacy', order_id: LEGACY, package: 'SENIOR', quantity: 1, seq: 1, created_at: ts, updated_at: ts });
  await approve([S1.id, LEGACY]);
  const s = stopOf(LEGACY);
  eq('approved after the change, the old Senior is frozen at its own $1,199.00', s.finalized_amount_cents, 119900);
  eq('  the phone is told $1,199.00', snap(s).amount_due_cents, 119900);
  eq('  and the Senior sold today is still $1,299.00', stopOf(S1.id).finalized_amount_cents, 129900);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
