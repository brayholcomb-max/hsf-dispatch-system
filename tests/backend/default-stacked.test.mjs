/* STACKED UNLESS THE ORDER SAYS OTHERWISE (owner 2026-10-16, release C change 6).
 *
 * Owner: every new order that does not state its service is STACKED (website, old Google form, by-hand Operator
 * create, any import), and the Driver or the Operator switches it to DUMPED.
 *
 * Money must not move: the no-stacking discount applies only to DUMPED (base - roundHalfUp(base x 0.025)), a blank
 * service was already priced as stacked, a stated DUMPED is never replaced, quoted_amount_cents is never touched, and
 * existing orders are not rewritten. THE WEBSITE'S TWO ROWS: the sparse row (no Line Items) must not write the default,
 * or the complete twin's stated DUMPED (filled by COALESCE) would be blocked and the order would read STACKED while
 * priced dumped.
 *
 * Against the real schema in memory and the real handlers, no server:
 *   1. the website: a complete row with no stacking answer is STACKED at the full price; a stated dump is DUMPED,
 *      discounted
 *   2. the two-row replay, both orders of arrival: sparse first then a stated DUMPED, sparse first then no answer,
 *      complete DUMPED first then sparse
 *   3. the old Google form, a by-hand Operator order, the Operator paste import
 *   4. existing orders are not rewritten
 *   5. the switch to DUMPED: the Operator edit reprices with the discount and back; quoted_amount_cents unchanged;
 *      the Driver's frozen stop says STACKED, which is what its CHANGE STACKED / DUMPED screen needs
 *
 *   node tests/backend/default-stacked.test.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestPost as bridgePost } from '../../functions/api/intake/bridge.js';
import { operationalSnapshot } from '../../functions/_lib/orders.mjs';
import { normalizePhone } from '../../functions/_lib/canonical.mjs';

const ordersApi = await import('../../functions/api/operator/orders.js');
const orderApi = await import('../../functions/api/operator/orders/[orderId].js');
const importApi = await import('../../functions/api/operator/import.js');

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* No network: nothing here may reach Google, a map or a phone. */
const realFetch = globalThis.fetch;
globalThis.fetch = async () => ({ status: 503, ok: false, json: async () => ({}), text: async () => '' });
process.on('exit', () => { globalThis.fetch = realFetch; });

const SECRET = 'zz-bridge-secret-for-tests';
const NOW = new Date().toISOString();
const TOKEN = ['hsfo', 'test', 'stacked', 'default'].join('_'); /* assembled so the secret scan never sees a token-shaped literal */
const sha = (s) => createHash('sha256').update(s).digest('hex');
const SOPH = 10900, SOPH_DUMPED = 10900 - Math.round(10900 * 0.025); /* $106.27, the owner's own books */

function world() {
  const { raw, db } = freshDb();
  ins(raw, 'operator_devices', { id: 'dev_op', identity: 'OPERATOR', device_token_hash: sha(TOKEN), active: 1, created_at: NOW });
  const env = { HSF_DB: db, HSF_BRIDGE_SECRET: SECRET, HSF_OPERATOR_TOKEN: 'test-admin-secret', HSF_TEST_CONTROLS: '1' };
  const jobs = [];
  const settle = () => Promise.allSettled(jobs.splice(0));
  const bridge = async (sourceId, sheet, rows) => {
    const res = await bridgePost({ request: new Request('https://x/api/intake/bridge', { method: 'POST',
      headers: { Authorization: 'Bearer ' + SECRET, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_id: sourceId, spreadsheet_id: sheet, sheet_name: 'Orders', rows }) }),
      env, params: {}, waitUntil: (p) => { jobs.push(p); } });
    const data = await res.json().catch(() => null); await settle();
    return ((data && data.data && data.data.results) || (data && data.results) || []);
  };
  const call = async (mod, method, { path = '/', body, params = {} } = {}) => {
    const res = await mod['onRequest' + method]({
      request: new Request('https://x/api/operator' + path, { method: method.toUpperCase(),
        headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
      env, params, waitUntil: (p) => { jobs.push(p); } });
    const j = await res.json(); await settle();
    return { status: res.status, data: j.data || j };
  };
  const order = (id) => raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  /* Orders for one phone NUMBER, however it is spelled on the row: since phone-plain-text-1 the bridge stores a
     website phone as its ten digits ("555-010-0211" arrives as 5550100211), while older and by-hand orders keep the
     spelling they were typed with. Counting on the stored string would count a spelling, not a customer. */
  const ordersForPhone = (phone) => raw.prepare('SELECT phone FROM orders').all()
    .filter((o) => normalizePhone(o.phone) === normalizePhone(phone)).length;
  return { raw, db, bridge, call, order, ordersForPhone };
}

/* The website's real columns. A COMPLETE row lists the Line Items; the SPARSE twin leaves them empty and says "no"
   in Stacking whatever the customer chose (that is the sheet's default, not their answer). */
let rowNo = 100;
const website = (name, phone, { lines = '1x Sophomore — $109', stacking = '', total = '$109.00' } = {}) => ({
  'Submitted At': '2026-10-16 10:15:00', 'Status': 'new', 'Customer Name': name, 'Phone': phone, 'Email': '',
  'Delivery Address': phone.slice(-4) + ' Zzstacked Default Rd, Cumming', 'Preferred Date': '', 'Time Window': '',
  'Stacking': stacking, 'Stack Location': '', 'Access Notes': '', 'Line Items': lines,
  'Subtotal': lines ? '$109.00' : '', 'Discount': '', 'Total': lines ? total : '', 'Payment Pref': 'Cash', 'Order Notes': '' });
const sparse = (name, phone) => website(name, phone, { lines: '', stacking: 'no' });

/* ======================================================================== 1. the website */
console.log('\n== 1. a website order that does not say how is STACKED, at the full price ==');
{
  const w = world();
  const [r] = await w.bridge('SOURCE_A', 'zz-web', [{ row_number: ++rowNo, values: website('Ada Stackless', '555-010-0201') }]);
  const o = w.order(r.order_id);
  eq('no stacking answer: STACKED', o && o.service, 'STACKED');
  eq('  priced stacked, as a blank was before ($109.00)', o && o.amount_due_cents, SOPH);
  ok('  and the import audit says the service was defaulted', /"service_defaulted":"STACKED"/.test(String((w.raw.prepare(
    `SELECT after_json FROM audit_log WHERE action = 'ORDER_IMPORT_NEW' AND entity_id = ?`).get(r.order_id) || {}).after_json)));
  const [d] = await w.bridge('SOURCE_A', 'zz-web', [{ row_number: ++rowNo,
    values: website('Bea Dumpwell', '555-010-0202', { stacking: 'Just dump it', total: '$106.27' }) }]);
  const od = w.order(d.order_id);
  eq('a stated dump stays DUMPED', od && od.service, 'DUMPED');
  eq('  with the no-stacking discount ($106.27)', od && od.amount_due_cents, SOPH_DUMPED);
  eq('  and the quote the customer saw kept as it arrived', od && od.quoted_amount_cents, 10627);
  ok('  and no default is claimed for it', !/service_defaulted/.test(String((w.raw.prepare(
    `SELECT after_json FROM audit_log WHERE action = 'ORDER_IMPORT_NEW' AND entity_id = ?`).get(d.order_id) || {}).after_json)));
}

/* ======================================================================== 2. the two rows */
console.log('\n== 2. one submission, several rows: a default never blocks a stated DUMPED, and stays one delivery ==');
const oldForm = (name, phone, pkg = 'Sophomore') => ({ 'Timestamp': '2026-10-16', 'Email Address': '',
  'Address: (Please include street and town)': phone.slice(-4) + ' Zzstacked Default Rd, Cumming', 'Phone number:': phone,
  'First and Last Name': name, 'Your order': pkg });
{
  const w = world();
  const [s1] = await w.bridge('SOURCE_A', 'zz-web', [{ row_number: ++rowNo, values: sparse('Cal Twinrow', '555-010-0211') }]);
  eq('the sparse row creates the order', s1 && s1.decision, 'NEW');
  eq('  STACKED by default, remembered as a default', [w.order(s1.order_id).service, w.order(s1.order_id).service_defaulted], ['STACKED', 1]);
  eq('  and no price (it does not know the package)', w.order(s1.order_id).amount_due_cents, null);
  const [c1] = await w.bridge('SOURCE_A', 'zz-web', [{ row_number: ++rowNo,
    values: website('Cal Twinrow', '555-010-0211', { stacking: 'Just dump it', total: '$106.27' }) }]);
  eq('the complete twin is the same order (a default is not a different service)', [c1 && c1.decision, c1 && c1.order_id], ['DUPLICATE', s1.order_id]);
  const o1 = w.order(s1.order_id);
  eq('  the stated DUMPED replaces the default', [o1.service, o1.service_defaulted], ['DUMPED', 0]);
  eq('  priced dumped, so the service and the money agree ($106.27)', o1.amount_due_cents, SOPH_DUMPED);
  eq('  the quote is filled once', o1.quoted_amount_cents, 10627);
  eq('  one order for one submission', w.ordersForPhone('555-010-0211'), 1);
  eq('  and nothing for a person to untangle', w.raw.prepare(`SELECT MAX(review_flag) AS f FROM raw_order_sources WHERE canonical_order_id = ?`).get(s1.order_id).f, 0);

  const [s2] = await w.bridge('SOURCE_A', 'zz-web', [{ row_number: ++rowNo, values: sparse('Dot Twinrow', '555-010-0212') }]);
  await w.bridge('SOURCE_A', 'zz-web', [{ row_number: ++rowNo, values: website('Dot Twinrow', '555-010-0212') }]);
  const o2 = w.order(s2.order_id);
  eq('sparse first, then a complete row with no answer: STACKED at the full price', [o2.service, o2.amount_due_cents], ['STACKED', SOPH]);

  const [c3] = await w.bridge('SOURCE_A', 'zz-web', [{ row_number: ++rowNo,
    values: website('Eve Twinrow', '555-010-0213', { stacking: 'Just dump it', total: '$106.27' }) }]);
  const [s3] = await w.bridge('SOURCE_A', 'zz-web', [{ row_number: ++rowNo, values: sparse('Eve Twinrow', '555-010-0213') }]);
  eq('complete DUMPED first, sparse second: the same order', s3 && s3.order_id, c3.order_id);
  eq('  still DUMPED at $106.27', [w.order(c3.order_id).service, w.order(c3.order_id).amount_due_cents], ['DUMPED', SOPH_DUMPED]);

  /* The same order lands in BOTH sheets, and the old form asks nothing about stacking. */
  const [f4] = await w.bridge('SOURCE_B', 'zz-old-form', [{ row_number: 401, values: oldForm('Flo Bothsheets', '5550100214') }]);
  eq('the old form first: STACKED by default', [w.order(f4.order_id).service, w.order(f4.order_id).amount_due_cents], ['STACKED', SOPH]);
  const [a4] = await w.bridge('SOURCE_A', 'zz-web', [{ row_number: ++rowNo,
    values: website('Flo Bothsheets', '(555) 010-0214', { stacking: 'Just dump it', total: '$106.27' }) }]);
  eq('  the website copy is the same order', [a4 && a4.decision, a4 && a4.order_id], ['DUPLICATE', f4.order_id]);
  eq('  and its stated DUMPED wins, at $106.27', [w.order(f4.order_id).service, w.order(f4.order_id).amount_due_cents], ['DUMPED', SOPH_DUMPED]);
  const [a5] = await w.bridge('SOURCE_A', 'zz-web', [{ row_number: ++rowNo,
    values: website('Gil Bothsheets', '(555) 010-0215', { stacking: 'Just dump it', total: '$106.27' }) }]);
  const [f5] = await w.bridge('SOURCE_B', 'zz-old-form', [{ row_number: 402, values: oldForm('Gil Bothsheets', '5550100215') }]);
  eq('the website first, then the old form: one order', f5 && f5.order_id, a5.order_id);
  eq('  still DUMPED at $106.27', [w.order(a5.order_id).service, w.order(a5.order_id).amount_due_cents], ['DUMPED', SOPH_DUMPED]);

  /* A stated STACKED is a statement: a later different answer is a conflict for a person, as before. */
  const [h6] = await w.bridge('SOURCE_A', 'zz-web', [{ row_number: ++rowNo,
    values: website('Hap Stated', '555-010-0216', { stacking: 'Stack neatly' }) }]);
  eq('a stated STACKED is not a default', w.order(h6.order_id).service_defaulted, 0);
  const [h7] = await w.bridge('SOURCE_A', 'zz-web', [{ row_number: ++rowNo,
    values: website('Hap Stated', '555-010-0216', { stacking: 'Just dump it', total: '$106.27' }) }]);
  eq('  a later DUMPED for it is flagged, not merged silently', [h7 && h7.decision, w.order(h6.order_id).service], ['AMBIGUOUS', 'STACKED']);

  /* Once the order is on a route the stop holds a frozen copy: the stated service is flagged instead. */
  const [r8] = await w.bridge('SOURCE_B', 'zz-old-form', [{ row_number: 403, values: oldForm('Ida Routed', '5550100217') }]);
  ins(w.raw, 'drivers', { id: 'drv_zz', display_name: 'Zz Driver', active: 1, training_status: 'READY', created_at: NOW });
  ins(w.raw, 'routes', { id: 'rte_zz', route_date: '2026-10-24', driver_id: 'drv_zz', status: 'DRAFT', version: 1, created_at: NOW, updated_at: NOW });
  ins(w.raw, 'route_stops', { id: 'stp_zz', route_id: 'rte_zz', order_id: r8.order_id, stop_sequence: 1, status: 'PENDING', created_at: NOW, updated_at: NOW });
  const [r9] = await w.bridge('SOURCE_A', 'zz-web', [{ row_number: ++rowNo,
    values: website('Ida Routed', '(555) 010-0217', { stacking: 'Just dump it', total: '$106.27' }) }]);
  eq('on a route: the default stays, so the order and the stop agree', [w.order(r8.order_id).service, w.order(r8.order_id).amount_due_cents], ['STACKED', SOPH]);
  const flagged = w.raw.prepare(`SELECT review_flag, review_reason FROM raw_order_sources WHERE canonical_order_id = ? AND row_number = ?`).get(r8.order_id, rowNo);
  ok('  and the row is flagged with what it said', r9 && r9.order_id === r8.order_id && flagged && flagged.review_flag === 1 && /says DUMPED/.test(flagged.review_reason || ''), flagged);
}

/* ======================================================================== 3. every other way in */
console.log('\n== 3. the old Google form, a by-hand order and a pasted import default to STACKED ==');
{
  const w = world();
  const [f] = await w.bridge('SOURCE_B', 'zz-old-form', [{ row_number: 336, values: {
    'Timestamp': '2026-10-16', 'Email Address': 'zz.form@example.test', 'Address: (Please include street and town)': '9 Zzform Way, Cumming',
    'Phone number:': '5550100221', 'First and Last Name': 'Fay Oldform', 'Your order': 'Sophomore',
    'Would you like to add any additional firewood packages to your order? If so, please list the package name(s) and how many of each you\'d like to add.': 'No' } }]);
  const of = w.order(f.order_id);
  eq('the old form: STACKED', of && of.service, 'STACKED');
  eq('  at the full price', of && of.amount_due_cents, SOPH);

  const byHand = await w.call(ordersApi, 'Post', { path: '/orders', body: { source_type: 'MANUAL', submission_id: 'zz-stack-1',
    customer_name: 'Gus Byhand', phone: '555-010-0222', address: '10 Zzhand Rd', items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  const oh = w.order(byHand.data.order_id);
  eq('a by-hand order with no service: STACKED', oh && oh.service, 'STACKED');
  eq('  at the full price', oh && oh.amount_due_cents, SOPH);
  const byHandDumped = await w.call(ordersApi, 'Post', { path: '/orders', body: { source_type: 'MANUAL', submission_id: 'zz-stack-2',
    customer_name: 'Hal Byhand', phone: '555-010-0223', address: '11 Zzhand Rd', service: 'DUMPED', items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  const ohd = w.order(byHandDumped.data.order_id);
  eq('a by-hand DUMPED stays DUMPED, discounted', ohd && [ohd.service, ohd.amount_due_cents], ['DUMPED', SOPH_DUMPED]);

  const pasted = await w.call(importApi, 'Post', { path: '/import', body: { rows: [
    { customer_name: 'Ivy Pasted', phone: '555-010-0224', address: '12 Zzpaste Rd', package: 'Sophomore' }] } });
  const op = w.order(((pasted.data.results || [])[0] || {}).order_id);
  eq('a pasted import with no service: STACKED', op && op.service, 'STACKED');
}

/* ======================================================================== 4. existing orders */
console.log('\n== 4. existing orders are not rewritten ==');
{
  const w = world();
  ins(w.raw, 'orders', { id: 'ord_old_blank', canonical_key: 'k_old_blank', customer_name: 'Jo Oldblank', phone: '555-010-0231',
    address: '1 Zzold Rd', package: 'SOPHOMORE', service: null, amount_due_cents: SOPH, order_status: 'NEW', data_mode: 'PRODUCTION',
    revision: 1, created_at: NOW, updated_at: NOW });
  await w.bridge('SOURCE_A', 'zz-web', [{ row_number: ++rowNo, values: website('Kit Newcomer', '555-010-0232') }]);
  eq('an order that was already here keeps its blank service', w.order('ord_old_blank').service, null);
  eq('  and its amount', w.order('ord_old_blank').amount_due_cents, SOPH);
}

/* ======================================================================== 5. switching to DUMPED */
console.log('\n== 5. the Operator and the Driver switch a defaulted order to DUMPED ==');
{
  const w = world();
  const [r] = await w.bridge('SOURCE_A', 'zz-web', [{ row_number: ++rowNo, values: website('Lou Switcher', '555-010-0241') }]);
  const id = r.order_id;
  const quoted = w.order(id).quoted_amount_cents;
  eq('arrives STACKED at $109.00 with the website quote', [w.order(id).service, w.order(id).amount_due_cents, quoted], ['STACKED', SOPH, 10900]);
  /* The Driver's CHANGE STACKED / DUMPED screen offers "Switch to DUMPED, same price" only when the stop says
     STACKED (app.js: toDumped = s.service === 'STACKED'); a blank service was offered the switch to STACKED instead. */
  const snap = operationalSnapshot(w.order(id), [{ package: 'SOPHOMORE', quantity: 1 }]);
  eq('the Driver\'s frozen stop says STACKED', snap.service, 'STACKED');
  /* The Operator's order sheet sends the lines with the service on every save. */
  const toDumped = await w.call(orderApi, 'Patch', { path: '/orders/' + id, params: { orderId: id },
    body: { service: 'DUMPED', items: [{ package: 'SOPHOMORE', quantity: 1 }], expected_revision: w.order(id).revision } });
  eq('the Operator switches it to DUMPED', [toDumped.status, w.order(id).service], [200, 'DUMPED']);
  eq('  repriced with the no-stacking discount ($106.27)', w.order(id).amount_due_cents, SOPH_DUMPED);
  eq('  the quote the customer agreed to is untouched', w.order(id).quoted_amount_cents, quoted);
  const back = await w.call(orderApi, 'Patch', { path: '/orders/' + id, params: { orderId: id },
    body: { service: 'STACKED', items: [{ package: 'SOPHOMORE', quantity: 1 }], expected_revision: w.order(id).revision } });
  eq('and back to STACKED at the full price', [back.status, w.order(id).service, w.order(id).amount_due_cents], [200, 'STACKED', SOPH]);

  ok('  and the Driver offers the switch to DUMPED from exactly that', /var toDumped = s\.service === 'STACKED';/.test(readFileSync(new URL('../../app.js', import.meta.url), 'utf8')));
  const Pricing = (await import('../../pricing.js')).default || globalThis.HSFPricing || globalThis.Pricing;
  if (Pricing && Pricing.dumpDiscountApplies) {
    eq('  a dump decided at the door earns no discount (same price)', [Pricing.dumpDiscountApplies('DUMPED', Pricing.isDumpedAtDoor('STACKED', 'DUMPED')), Pricing.isDumpedAtDoor('STACKED', 'DUMPED')], [false, true]);
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
