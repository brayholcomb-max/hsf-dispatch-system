/* S11 — A NEW ORDER IS MEASURED FOR DISTANCE THE MOMENT IT EXISTS.
 *
 * The pricing arithmetic, the obligation dedup and the address-move re-measure are already proven
 * in long-distance-price.test.mjs — that suite always measures through an explicit
 * `POST /api/operator/distance`. This suite proves the part that was missing: that a brand new
 * order gets measured WITHOUT anyone opening it and pressing MEASURE, from every path a customer's
 * address can arrive by — a manual/website order, the Apps Script bridge, and the bulk-paste
 * import — and that a duplicate raw row for an order already measured does not re-measure it.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/distance-on-arrival.test.mjs
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';

const call = async (path, { method, body, token, headers = {} } = {}) => {
  const res = await fetch(API + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (token === undefined ? ADMIN : token), 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
/* The road, stated outright — same header long-distance-price.test.mjs uses, gated by
   HSF_TEST_CONTROLS. The planner's synthetic matrix cannot exceed ~41 minutes and every case here
   is past 45. */
const road = (minutes, miles) => ({ 'X-HSF-Test-Road-Minutes': String(minutes), 'X-HSF-Test-Road-Miles': String(miles) });

const health = await call('/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server — this suite needs one)');
  console.log('\nPASSED 0   FAILED 1   NOT RUN 0');
  process.exit(1);
}

const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 6120, count: 1 });
const stamp = String(Date.now()).slice(-6);

console.log('\n== a new order, created far from the barn, is measured with nobody opening it ==');
{
  const name = 'ZZ Arrival Far ' + stamp;
  const r = await call('/api/operator/orders', {
    body: { source_type: 'MANUAL', submission_id: 'da-far-' + stamp, customer_name: name,
      phone: '(555) 018-' + String(Math.floor(Math.random() * 9000) + 1000),
      address: stamp + ' Arrival Ridge Rd, Blairsville, GA 30512', service: 'STACKED', requested_date: DAY,
      items: [{ package: 'JUNIOR', quantity: 1 }] },
    headers: road(60, 45)
  });
  eq('the order is created', r.status, 200);
  const orderId = r.data.order_id;
  ok('  with an order id', !!orderId, r.data);

  const o = await call('/api/operator/orders/' + orderId);
  eq('  and it already knows it needs a distance decision — nobody pressed MEASURE',
     o.data.order.distance_state, 'AWAITING_DISTANCE_FEE_APPROVAL');

  const list = await call('/api/operator/distance');
  const row = (list.data.orders || []).find((x) => x.order_id === orderId);
  ok('  it is on the list of things waiting', !!row, null);
  eq('  the fee is $30.00 (the delivery fee policy)', row && row.proposed_fee_display, '$30.00');

  const today = await call('/api/operator/today');
  const obl = (today.data.obligations || []).filter(
    (x) => x.type === 'LONG_DISTANCE_PRICE_REQUIRED' && x.entity_id === orderId);
  eq('  and exactly one obligation exists — not zero, not two', obl.length, 1);
}

console.log('\n== a new order, created close to the barn, needs no decision ==');
{
  const name = 'ZZ Arrival Near ' + stamp;
  const r = await call('/api/operator/orders', {
    body: { source_type: 'MANUAL', submission_id: 'da-near-' + stamp, customer_name: name,
      phone: '(555) 018-' + String(Math.floor(Math.random() * 9000) + 2000),
      address: stamp + ' Arrival Close Rd, Ball Ground, GA 30107', service: 'STACKED', requested_date: DAY,
      items: [{ package: 'JUNIOR', quantity: 1 }] },
    headers: road(12, 6)
  });
  const orderId = r.data.order_id;
  const o = await call('/api/operator/orders/' + orderId);
  eq('the order reads LOCAL automatically', o.data.order.distance_state, 'LOCAL');

  const today = await call('/api/operator/today');
  const obl = (today.data.obligations || []).filter(
    (x) => x.type === 'LONG_DISTANCE_PRICE_REQUIRED' && x.entity_id === orderId);
  eq('  and nothing is waiting on it', obl.length, 0);
}

console.log('\n== the Apps Script bridge measures a new order the same way ==');
let bridgeOrderId = null;
{
  const name = 'ZZ Bridge Far ' + stamp;
  const rowNumber = Number(String(Date.now()).slice(-9));
  const r = await call('/api/intake/bridge', {
    token: BRIDGE, headers: road(52, 38),
    body: { source_id: 'SOURCE_A', spreadsheet_id: '1PLACEHOLDERgoogleId1xxxxxxxxxxxxxxxxxxxxxxx', sheet_name: 'Orders',
      rows: [{ row_number: rowNumber, values: {
        'Timestamp': '2026-09-18 12:00:00', 'Customer Name': name,
        'Phone Number': '(555) 019-' + String(stamp).slice(-4),
        'Delivery Address': stamp + ' Bridge Far Rd, Dahlonega, GA',
        'Line Items': '1x Freshman', 'Stacking': 'Stacked', 'Preferred Date': DAY.slice(5).replace('-', '/'),
        'Time Window': 'Morning', 'Access Notes': '' } }] }
  });
  eq('the bridge accepts it', r.status, 200);
  eq('one new order', r.data.new_orders, 1);
  bridgeOrderId = (r.data.results || []).find((x) => x.decision === 'NEW').order_id;
  ok('  with an order id', !!bridgeOrderId, r.data);

  const o = await call('/api/operator/orders/' + bridgeOrderId);
  eq('  measured automatically, no MEASURE press', o.data.order.distance_state, 'AWAITING_DISTANCE_FEE_APPROVAL');
}

console.log('\n== a duplicate row for that same order does not re-measure it ==');
{
  const before = await call('/api/operator/distance');
  const versionBefore = ((before.data.orders || []).find((x) => x.order_id === bridgeOrderId) || {}).quote_version;

  const rowNumber2 = Number(String(Date.now()).slice(-9)) + 1;
  const r = await call('/api/intake/bridge', {
    token: BRIDGE, headers: road(9, 3), /* a duplicate claiming a SHORT drive must not overwrite the real one */
    body: { source_id: 'SOURCE_A', spreadsheet_id: '1PLACEHOLDERgoogleId1xxxxxxxxxxxxxxxxxxxxxxx', sheet_name: 'Orders',
      rows: [{ row_number: rowNumber2, values: {
        'Timestamp': '2026-09-18 12:00:05', 'Customer Name': 'ZZ Bridge Far ' + stamp,
        'Phone Number': '(555) 019-' + String(stamp).slice(-4),
        'Delivery Address': stamp + ' Bridge Far Rd, Dahlonega, GA',
        'Line Items': '1x Freshman', 'Stacking': 'Stacked', 'Preferred Date': DAY.slice(5).replace('-', '/'),
        'Time Window': 'Morning', 'Access Notes': '' } }] }
  });
  ok('the row attaches to the same order, not a new one', (r.data.duplicates || 0) >= 1 || (r.data.results || []).some((x) => x.decision !== 'NEW'), r.data);

  const o = await call('/api/operator/orders/' + bridgeOrderId);
  eq('the distance decision is unchanged — still the real 52-minute drive', o.data.order.distance_state, 'AWAITING_DISTANCE_FEE_APPROVAL');
  const after = await call('/api/operator/distance');
  const row = (after.data.orders || []).find((x) => x.order_id === bridgeOrderId);
  eq('  the fee is still the 52-minute figure, not recomputed to 9 minutes', row && row.road_minutes, 52);
  eq('  and the quote was never re-versioned', row && row.quote_version, versionBefore);

  const today = await call('/api/operator/today');
  const obl = (today.data.obligations || []).filter(
    (x) => x.type === 'LONG_DISTANCE_PRICE_REQUIRED' && x.entity_id === bridgeOrderId);
  eq('  exactly one obligation, not two', obl.length, 1);
}

console.log('\n== the bulk-paste import measures a new order too ==');
{
  const name = 'ZZ Paste Far ' + stamp;
  const text = 'Name\tPhone\tAddress\tPackage\tStacking\tDate\n' +
    name + '\t(555) 020-' + String(stamp).slice(-4) + '\t' + stamp + ' Paste Far Rd, Cleveland, GA\tSophomore\tStacked\t' + DAY;
  const r = await call('/api/operator/import', { headers: road(70, 50), body: { source_type: 'WEBSITE', text } });
  eq('the import accepts it', r.status, 200);
  const rowResult = (r.data.results || []).find((x) => x.customer_name === name);
  ok('  a new order was created', rowResult && rowResult.order_id, rowResult);
  if (rowResult && rowResult.order_id) {
    const o = await call('/api/operator/orders/' + rowResult.order_id);
    eq('  measured automatically on paste-import too', o.data.order.distance_state, 'AWAITING_DISTANCE_FEE_APPROVAL');
  }
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
