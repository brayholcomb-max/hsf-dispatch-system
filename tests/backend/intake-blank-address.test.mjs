/* A BLANK DELIVERY ADDRESS IS "ADDRESS NEEDED", NEVER THE STACK LOCATION (LD-7, 2026-09-29)
 *
 * functions/api/intake/bridge.js maps website columns by needle. The address
 * needles were 'delivery address', 'street address', 'address', 'street',
 * 'location' — and 'location' is inside the website's "Stack Location" header.
 * A customer who left Delivery Address blank and answered Stack Location
 * ("Back porch, by the woodshed") arrived with that as the ADDRESS: an order
 * that looks routable, goes to the map as "Back porch", slips past every
 * no-address guard, and — because it no longer matches the customer's twin
 * row — can even become a second delivery.
 *
 * THE RULES THIS HOLDS:
 *   - the delivery address and the stack location are separate answers;
 *   - a stack location (or access note, or an email address) is never a route address;
 *   - a missing address arrives as NO address, which is what HSF's existing
 *     guards read: the day's eligibility says MISSING_ADDRESS ("No address")
 *     and the plan's missing inputs say INCOMPLETE_ADDRESS, so it is not
 *     silently routed;
 *   - the stack location still reaches placement (LD-2 behaviour);
 *   - the owner can type the address in, and the order becomes ready.
 * And a real "Delivery Address" / "Address" column still maps.
 *
 * Synthetic ZZ customers, invented streets, 555 numbers only.
 *     node tests/backend/intake-blank-address.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from './_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), a === b, { expected: b });
async function req(path, { method, body = null, token = OP } = {}) {
  const r = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, data: d };
}
const call = (p, o = {}) => req(p, { method: o.method || (o.body ? 'POST' : 'GET'), body: o.body || null });

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 9565, count: 1 });
const SHEET = 'zz-ld7-' + stamp;
/* A SHEET ROW NO OTHER SUITE USES (rc-opsint-2 gate). The bridge keys an order on source + row
   (`SOURCE_A:<row>`), not on the spreadsheet, so `8500 + stamp % 1000` alone could be another
   suite's row — fill-my-space-save sends SOURCE_A rows 8101.. — and the bridge then (correctly)
   answered with THAT order. The low four digits are unchanged, so the phones are too; the run's
   own band of ten-thousands sits above every other suite's fixed or stamp-derived rows. */
let row = (1500 + (Number(stamp) % 1000)) * 10000 + 8500 + Number(stamp.slice(-3));
const STACK = 'Back porch, by the zz woodshed';
const blankish = (v) => !String(v == null ? '' : v).trim();

/* The live website's columns (bridge.js), one row. */
async function postRow(name, values) {
  const r = await req('/api/intake/bridge', { token: BRIDGE, body: {
    source_id: 'SOURCE_A', spreadsheet_id: SHEET, sheet_name: 'Orders',
    rows: [{ row_number: ++row, values: {
      'Submitted At': '2026-09-28 11:05:00', 'Status': 'new', 'Customer Name': name,
      'Phone': '(555) 011-' + String(row).slice(-4), 'Email': '',
      'Preferred Date': DAY, 'Time Window': '', 'Stacking': 'Stack neatly',
      'Line Items': '1x Sophomore — $109', 'Subtotal': '$109.00', 'Discount': '$0.00', 'Total': '$109.00',
      'Payment Pref': 'Cash', 'Order Notes': 'ZZ fixture order, please ignore',
      ...values } }] } });
  eq(name + ': the bridge takes the row', r.status, 200);
  const res = ((r.data && r.data.results) || [])[0] || {};
  const order = res.order_id ? (await req('/api/operator/orders/' + res.order_id)).data.order : null;
  return { res, order };
}

console.log('\n== Delivery Address left blank, Stack Location answered ==');
const BLANK = 'ZZ Blankaddr ' + stamp + ' Porchonly';
const blank = await postRow(BLANK, { 'Delivery Address': '', 'Stack Location': STACK, 'Access Notes': '' });
ok('the order still arrives (nothing is lost)', !!blank.order, blank.res);
const addr = blank.order && blank.order.address;
/* THE ASSERTION THAT FAILS ON THE OLD CODE: the stack location became the address. */
ok('the STACK LOCATION is not the delivery address', String(addr || '') !== STACK, addr);
ok('  the order has NO address at all — nothing invented', blankish(addr), addr);
eq('the stack location is kept where the driver reads placement', blank.order && blank.order.placement_access, STACK);

const BLANK2 = 'ZZ Blankaddr ' + stamp + ' Placeholder';
const blank2 = await postRow(BLANK2, { 'Delivery Address': '(none)', 'Stack Location': 'Woodshed', 'Access Notes': 'Gate code 0147' });
ok('a "(none)" placeholder address is also no address (not "Woodshed")', blankish(blank2.order && blank2.order.address), blank2.order && blank2.order.address);
ok('  and both placement answers are still kept', /Woodshed/.test(String(blank2.order && blank2.order.placement_access)) &&
   /0147/.test(String(blank2.order && blank2.order.placement_access)), blank2.order && blank2.order.placement_access);

const BLANK3 = 'ZZ Blankaddr ' + stamp + ' Emailcol';
const blank3 = await postRow(BLANK3, { 'Delivery Address': '', 'Email': undefined,
  'Email Address': 'zz.blankaddr@example.invalid', 'Stack Location': '' });
ok('an "Email Address" column is never read as the delivery address', blankish(blank3.order && blank3.order.address),
   blank3.order && blank3.order.address);

console.log('\n== a real address column still maps ==');
const REAL = 'ZZ Blankaddr ' + stamp + ' Realaddr';
const real = await postRow(REAL, { 'Delivery Address': '415 Zzblank Ridge Rd, Cumming', 'Stack Location': STACK });
eq('"Delivery Address" is the delivery address, beside a Stack Location', real.order && real.order.address, '415 Zzblank Ridge Rd, Cumming');
eq('  and the stack location is still placement', real.order && real.order.placement_access, STACK);
const plain = await postRow('ZZ Blankaddr ' + stamp + ' Plainaddr', { 'Address': '416 Zzblank Ridge Rd, Cumming',
  'Preferred Date': '' });
eq('a plain "Address" column (the backup form shape) maps', plain.order && plain.order.address, '416 Zzblank Ridge Rd, Cumming');

console.log('\n== the missing address is flagged, not routed ==');
const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ Blankaddr Driver ' + stamp,
  phone: '(555) 010-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
await giveTruck(call, drv.data && drv.data.driver_id, { capacity_juniors: 6 });
await req('/api/operator/availability', { body: { date: DAY, driver_id: drv.data && drv.data.driver_id, response: 'YES' } });
const plan = await req('/api/operator/plan?date=' + DAY);
const cats = (plan.data && plan.data.eligibility && plan.data.eligibility.categories) || {};
const inBucket = (bucket, orderId) => (cats[bucket] || []).some((e) => e.order_id === orderId);
ok('ELIGIBILITY: the blank-address order is MISSING_ADDRESS ("No address")', inBucket('MISSING_ADDRESS', blank.order && blank.order.id),
   Object.fromEntries(Object.entries(cats).map(([k, v]) => [k, v.map((e) => e.customer_name)])));
ok('  and is not READY_FOR_THIS_DATE', !inBucket('READY_FOR_THIS_DATE', blank.order && blank.order.id));
ok('  while the real-address order is READY_FOR_THIS_DATE', inBucket('READY_FOR_THIS_DATE', real.order && real.order.id));
const missing = ((plan.data && plan.data.missing_inputs) || []).find((m) => m.kind === 'INCOMPLETE_ADDRESS');
ok('PLAN: "order has no address" (INCOMPLETE_ADDRESS, HIGH) names the customer',
   !!missing && missing.severity === 'HIGH' && (missing.who || []).includes(BLANK), plan.data && plan.data.missing_inputs);
const planned = ((plan.data && plan.data.plan && plan.data.plan.assignments) || []).flatMap((a) => a.stops || []);
ok('nothing in the plan is headed for the stack location',
   !planned.some((s) => String(s.address || '').includes(STACK)), planned.map((s) => s.address));

console.log('\n== the owner types the address in ==');
const fixed = await req('/api/operator/orders/' + (blank.order && blank.order.id), { method: 'PATCH',
  body: { address: '417 Zzblank Ridge Rd, Cumming' } });
eq('the owner\'s address edit is accepted', fixed.status, 200);
const after = (await req('/api/operator/orders/' + (blank.order && blank.order.id))).data.order;
eq('the order now has the address the owner typed', after && after.address, '417 Zzblank Ridge Rd, Cumming');
eq('  and placement is untouched', after && after.placement_access, STACK);
const plan2 = await req('/api/operator/plan?date=' + DAY);
const cats2 = (plan2.data && plan2.data.eligibility && plan2.data.eligibility.categories) || {};
ok('it has left MISSING_ADDRESS and is ready for the day',
   !(cats2.MISSING_ADDRESS || []).some((e) => e.order_id === after.id) &&
   (cats2.READY_FOR_THIS_DATE || []).some((e) => e.order_id === after.id),
   Object.fromEntries(Object.entries(cats2).map(([k, v]) => [k, v.map((e) => e.customer_name)])));

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
