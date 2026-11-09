/* THE 11/9 PRICE LIST, AND THE CUSTOMERS WHO ORDERED BEFORE IT (price-change-1, owner Bray 2026-11-09).
 *
 * Owner: Freshman $39 -> $49, Sophomore $109 -> $145, Junior $295 -> $345, Senior $1,199 -> $1,299. Policy: customers
 * who already ordered keep the price they were quoted; only new orders get the new prices.
 *
 * WHAT A NEW STANDARDS REVISION DOES TO AN OPEN ORDER (production f30bb18b and this branch alike), held here:
 *   - its stored price (orders.amount_due_cents) is not re-priced, and approval freezes the stop from it;
 *   - BUT the ORDERS list and the order sheet print a price derived from the ACTIVE revision (orders.standards_rev is
 *     never written by the intake INSERT), and an order-sheet SAVE (it always sends items[]) re-prices the order at the
 *     active revision. An order nobody pinned reads $345 and becomes $345 the first time Lyle fixes a phone number.
 * THE PIN (releases/price-change-1/honor-quotes.mjs): amount_override_cents = the quote, with a reason. Held here: the
 * list, the sheet, a sheet save, the approval, the driver's route and an accepted fee all keep the quote; a custom
 * count at the door honours it as the agreed price (price-photo-1) with only extra pieces on the new curve.
 * NEW ORDERS: priced on the new list ($345, dumped $336.37, Senior $1,299).
 *
 *   node tests/backend/price-change.test.mjs     (real schema in memory, no server)
 */
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import Pricing from '../../pricing.js';
import { onRequestPost as ordersPost, onRequestGet as ordersGet } from '../../functions/api/operator/orders.js';
import { onRequestGet as orderGet, onRequestPatch as orderPatch } from '../../functions/api/operator/orders/[orderId].js';
import { onRequestGet as stdGet, onRequestPost as stdPost } from '../../functions/api/operator/standards.js';
import { onRequestGet as routeCurrent } from '../../functions/api/driver/route/current.js';
import { buildCommit } from '../../functions/_lib/day-commit.mjs';
import { getStandardsByRev } from '../../functions/_lib/standards.mjs';
import { countedProductAtDoor } from '../../functions/_lib/agreed-price.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const { raw, db } = freshDb();
const DAY = addDays(businessToday(), 3);
const ts = new Date(Date.now() - 86400000).toISOString();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin' };
const auth = { Authorization: 'Bearer test-admin', 'Content-Type': 'application/json' };

/* Production's active revision on 11/9 (rev 8): the old list, normal 210 / 70 / 20, secondary 160 / 53 / 20. */
ins(raw, 'standards_revisions', { id: 'std_pc8', rev: 8, active: 1, created_at: ts, created_by: 'test', note: 'fixture: production rev 8',
  packages_json: JSON.stringify({ FRESHMAN: { label: 'Freshman', count: 20, price: 39, exact: true },
    SOPHOMORE: { label: 'Sophomore', count: 70, price: 109, exact: false }, JUNIOR: { label: 'Junior', count: 210, price: 295, exact: false } }),
  wood_counts_json: JSON.stringify({ MEXICAN: { FRESHMAN: { count: 20 }, SOPHOMORE: { count: 53 }, JUNIOR: { count: 160 } } }),
  dump_discount_bp: 250, better_value_bp: 8500, senior_sections: 3, recheck_tolerance_bp: 1500, driver_hourly_cents: 1600 });
ins(raw, 'drivers', { id: 'drv_pc', display_name: 'ZZ Price Driver', active: 1, training_status: 'READY', driver_tier: 1,
  role: 'DRIVER', created_at: ts, updated_at: ts });
ins(raw, 'trucks', { id: 'trk_pc', driver_id: 'drv_pc', capacity_evidence: 'ESTIMATED', capacity_juniors: 8,
  evidence_note: 'Test fixture capacity. Not a real measurement.', active: 1, created_at: ts, updated_at: ts });
const TOKEN = 'tok_pc_' + Math.random().toString(36).slice(2);
ins(raw, 'driver_devices', { id: 'dev_pc', driver_id: 'drv_pc',
  device_token_hash: createHash('sha256').update(TOKEN).digest('hex'), active: 1, created_at: ts });

const call = async (fn, method, path, body, params = {}) => {
  const request = new Request('https://hsf.test' + path, { method, headers: auth, body: body ? JSON.stringify(body) : undefined });
  const res = await fn({ request, env, params, waitUntil: () => {} });
  return { status: res.status, data: await res.json().catch(() => null) };
};
let seq = 0;
const create = async (items, extra = {}) => {
  const n = ++seq;
  const r = await call(ordersPost, 'POST', '/api/operator/orders', { source_key: 'pc-' + n, customer_name: 'ZZ Sample Buyer ' + n,
    phone: '(555) 010-' + String(1100 + n), address: n + ' Invented Lane', service: 'STACKED', requested_date: DAY,
    source_timestamp: new Date().toISOString(), items, ...extra });
  return { ...r, id: r.data && (r.data.order_id || (r.data.order && r.data.order.id)) };
};
const orderOf = (id) => raw.prepare(`SELECT * FROM orders WHERE id = ?`).get(id);
const sheet = async (id) => (await call(orderGet, 'GET', '/api/operator/orders/' + id, null, { orderId: id })).data;
const listRow = async (id) => ((await call(ordersGet, 'GET', '/api/operator/orders?limit=200')).data.orders || []).find((o) => o.id === id);
const patch = (id, body) => call(orderPatch, 'PATCH', '/api/operator/orders/' + id, body, { orderId: id });
/* What the order sheet sends on SAVE (operator.js): the lines as they are, plus the other fields. */
const sheetSave = async (id, extra) => {
  const o = orderOf(id);
  const items = raw.prepare(`SELECT package, quantity, custom_pieces FROM order_items WHERE order_id = ? ORDER BY seq`).all(id)
    .map((i) => ({ package: i.package, quantity: i.quantity, custom_pieces: i.custom_pieces }));
  return patch(id, { expected_revision: o.revision, items, service: o.service, phone: o.phone,
    amount_override_cents: o.amount_override_cents === null ? null : (o.amount_override_cents / 100).toFixed(2),
    amount_override_reason: o.amount_override_reason, ...extra });
};

console.log('\n== before the change: orders at $39 / $109 / $295 ==');
const JR = await create([{ package: 'JUNIOR', quantity: 1 }], { quoted_amount_cents: 29500, quoted_amount_source: 'WEBSITE_TOTAL' });
const SO = await create([{ package: 'SOPHOMORE', quantity: 1 }]);
const UNPINNED = await create([{ package: 'JUNIOR', quantity: 1 }]);
const UNTOUCHED = await create([{ package: 'SOPHOMORE', quantity: 1 }]);
const FEE = await create([{ package: 'JUNIOR', quantity: 1 }]);
const CU = await create([{ package: 'CUSTOM', quantity: 1, custom_pieces: 140 }]);
eq('a Junior is $295, a Sophomore $109, 140 custom pieces $202', [orderOf(JR.id).amount_due_cents, orderOf(SO.id).amount_due_cents,
  orderOf(CU.id).amount_due_cents], [29500, 10900, Pricing.customTotalCents(140, { FRESHMAN: { count: 20, price: 39 },
    SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } })]);
eq('  and the intake leaves orders.standards_rev empty (so screens price from the ACTIVE revision)', orderOf(JR.id).standards_rev, null);
raw.prepare(`UPDATE orders SET distance_state = 'FEE_ACCEPTED', distance_fee_cents = 2000 WHERE id = ?`).run(FEE.id);

console.log('\n== honor-quotes: the quote pinned as the owner-set price ==');
const reason = 'Price honored: ordered before the 11/9/2026 price change.';
for (const o of [JR, SO, FEE, CU]) {
  const r = await patch(o.id, { amount_override_cents: orderOf(o.id).amount_due_cents, amount_override_reason: reason,
    expected_revision: orderOf(o.id).revision });
  ok('pinned ' + o.id.slice(-6), r.status === 200 && orderOf(o.id).amount_override_cents === orderOf(o.id).amount_due_cents, r.data);
}
eq('  the treatment is untouched (the pin is the wood; a fee still goes on top)', orderOf(FEE.id).pricing_treatment, null);

console.log('\n== the new list is saved (set-standards) ==');
const saved = await call(stdPost, 'POST', '/api/operator/standards', { FRESHMAN: { price: 49 }, SOPHOMORE: { price: 145 },
  JUNIOR: { price: 345 }, note: 'OWNER 11/9/2026 (price-change-1)' });
ok('POST /standards makes rev 9', saved.status === 200 && saved.data.standards.rev === 9, saved.data);
const st = (await call(stdGet, 'GET', '/api/operator/standards')).data.standards;
eq('  prices $49 / $145 / $345', ['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].map((k) => st.inputs[k].price), [49, 145, 345]);
eq('  counts carried forward, both woods', [['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].map((k) => st.inputs[k].count),
  ['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].map((k) => st.inputs.MEXICAN[k].count)], [[20, 70, 210], [20, 53, 160]]);
eq('  the Senior derives $1,299', st.derived.senior.price_cents, 129900);
eq('  dumped: $47.77 / $141.37 / $336.37', ['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].map((k) => st.derived.packages.find((p) => p.key === k).dumped_cents),
  [4777, 14137, 33637]);
eq('  the wage is carried forward', raw.prepare(`SELECT driver_hourly_cents FROM standards_revisions WHERE rev = 9`).get().driver_hourly_cents, 1600);
eq('  rev 8 is still readable with the old prices', (await getStandardsByRev(db, 8)).packages.JUNIOR.price, 295);

console.log('\n== an order nobody pinned (why the pin is needed) ==');
eq('its stored price is not moved by the new revision', orderOf(UNPINNED.id).amount_due_cents, 29500);
eq('  BUT the ORDERS list prints the active revision\'s $345', (await listRow(UNPINNED.id)).amount_due_cents, 34500);
eq('  and so does the order sheet', (await sheet(UNPINNED.id)).customer_amount_cents, 34500);
const unpSave = await sheetSave(UNPINNED.id, { phone: '(555) 010-1999' });
ok('  a sheet SAVE that only fixes the phone ...', unpSave.status === 200, unpSave.data);
eq('  ... re-prices the order to $345', orderOf(UNPINNED.id).amount_due_cents, 34500);

console.log('\n== the pinned orders keep their quote everywhere ==');
eq('ORDERS list: $295 / $109', [(await listRow(JR.id)).customer_amount_cents, (await listRow(SO.id)).customer_amount_cents], [29500, 10900]);
eq('order sheet: $295', (await sheet(JR.id)).customer_amount_cents, 29500);
eq('  with an accepted $20 fee: $315 (the fee still on top)', (await sheet(FEE.id)).customer_amount_cents, 31500);
const save = await sheetSave(JR.id, { phone: '(555) 010-1888' });
ok('a sheet SAVE (items[] sent as always) is accepted', save.status === 200, save.data);
eq('  and the order is still $295', [orderOf(JR.id).amount_due_cents, orderOf(JR.id).amount_override_cents], [29500, 29500]);

const commit = await buildCommit(db, { date: DAY, actorId: 'test',
  assignments: [{ driver_id: 'drv_pc', stops: [JR.id, SO.id, FEE.id, CU.id, UNTOUCHED.id].map((order_id) => ({ order_id })) }] });
await db.batch(commit.statements);
raw.prepare(`UPDATE routes SET status = 'APPROVED', approved_at = ?, version = 1 WHERE route_date = ?`).run(ts, DAY);
const stopOf = (id) => raw.prepare(`SELECT * FROM route_stops WHERE order_id = ?`).get(id);
eq('approved after the change: the stops carry rev 9 ...', stopOf(JR.id).standards_rev, 9);
eq('  ... and are frozen at the quotes: $295, $109, $315 with the fee', [stopOf(JR.id).finalized_amount_cents,
  stopOf(SO.id).finalized_amount_cents, stopOf(FEE.id).finalized_amount_cents], [29500, 10900, 31500]);
eq('an un-pinned order nobody saved is still frozen at its stored $109 (approval reads the stored price)',
  stopOf(UNTOUCHED.id).finalized_amount_cents, 10900);
const rc = await routeCurrent({ request: new Request('https://hsf.test/api/driver/route/current?date=' + DAY,
  { headers: { Authorization: 'Bearer ' + TOKEN } }), env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
const stops = ((await rc.json()) || {}).stops || [];
eq('the driver\'s phone is told $295.00 and $109.00', [JR.id, SO.id].map((id) => (stops.find((s) => s.order_id === id) || {}).amount_due_display),
  ['295.00', '109.00']);

console.log('\n== a pinned custom order counted at the door (price-photo-1\'s agreed price) ==');
{
  const std9 = await getStandardsByRev(db, 9);
  const row = { ...orderOf(CU.id), agreed_custom_pieces: 140, agreed_fill_mode: null, wood_type: 'NORMAL' };
  const quote = orderOf(CU.id).amount_override_cents;
  eq('140 pieces counted: the quote, not the new curve', countedProductAtDoor(std9, row, { custom_pieces: 140, service: 'STACKED' }).product_cents, quote);
  const more = countedProductAtDoor(std9, row, { custom_pieces: 150, service: 'STACKED' });
  const newCurve = (n) => Pricing.customTotalCents(n, std9.packages);
  eq('150 pieces: the quote + 10 extra pieces on the new curve', more.product_cents, quote + newCurve(150) - newCurve(140));
}

console.log('\n== new orders get the new list ==');
{
  const n1 = await create([{ package: 'JUNIOR', quantity: 1 }]);
  const n2 = await create([{ package: 'JUNIOR', quantity: 1 }], { service: 'DUMPED' });
  const n3 = await create([{ package: 'FRESHMAN', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }]);
  const n4 = await create([{ package: 'SENIOR', quantity: 1 }], { package: 'SENIOR' });
  eq('Junior $345, dumped $336.37, Freshman + Sophomore $194, Senior $1,299', [n1, n2, n3, n4].map((o) => orderOf(o.id).amount_due_cents),
    [34500, 33637, 19400, 129900]);
  eq('  and the sheet agrees for the Junior', (await sheet(n1.id)).customer_amount_cents, 34500);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
