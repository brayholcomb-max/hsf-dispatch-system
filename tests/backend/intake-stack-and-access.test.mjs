/* STACK LOCATION AND ACCESS NOTES, BOTH, ALL THE WAY TO THE DRIVER (LD-2, 2026-09-29)
 *
 * The website's order sheet has two separate answers: "Stack Location" (where
 * the customer wants the wood) and "Access Notes" (how to get to it — a gate
 * code, a dog, a narrow drive). Intake mapped both onto the one
 * `placement_access` field with a needle list that tried "access notes" first,
 * so when a customer filled in both, the stack location was thrown away. The
 * driver arrived knowing the gate code and not where the wood goes.
 *
 * This posts a website row with both answers and follows it to every place the
 * crew reads it: the order, the Driver's stop (as the server sends it and as
 * the phone maps it), and the fallback paper packet. A row with only one answer
 * must arrive exactly as it did before.
 *
 * Synthetic ZZ customers, invented streets, 555 numbers only.
 *     node tests/backend/intake-stack-and-access.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from './_approve-helper.mjs';
import { stopSeedFromSnapshot } from '../../driver-sync.mjs';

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
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 9547, count: 1 });
const SHEET = 'zz-ld2-' + stamp;
/* A SHEET ROW NO OTHER SUITE USES (rc-opsint-2 gate). The bridge keys an order on source + row
   (`SOURCE_A:<row>`), not on the spreadsheet, so `8000 + stamp % 1000` alone could be another
   suite's row — fill-my-space-save sends SOURCE_A rows 8101.. — and the bridge then (correctly)
   answered with THAT order. The low four digits are unchanged, so the phones are too; the run's
   own band of ten-thousands sits above every other suite's fixed or stamp-derived rows. */
let row = (420 + (Number(stamp) % 1000)) * 10000 + 8000 + Number(stamp.slice(-3));

const STACK = 'Behind the zz potting shed, against the fence';
const ACCESS = 'Gate code 0147, the dog is friendly';

async function postRow(name, extra) {
  const r = await req('/api/intake/bridge', { token: BRIDGE, body: {
    source_id: 'SOURCE_A', spreadsheet_id: SHEET, sheet_name: 'Orders',
    rows: [{ row_number: ++row, values: {
      'Submitted At': '2026-09-28 10:15:00', 'Status': 'new', 'Customer Name': name,
      'Phone': '(555) 016-' + String(row).slice(-4), 'Email': '',
      'Delivery Address': (row % 900) + ' Zzstack Hollow Rd, Cumming',
      'Preferred Date': DAY, 'Time Window': '10:00 to 14:00', 'Stacking': 'Stack neatly',
      'Line Items': '1x Sophomore — $109', 'Subtotal': '$109.00', 'Discount': '$0.00', 'Total': '$109.00',
      'Payment Pref': 'Cash', 'Order Notes': 'ZZ fixture order, please ignore',
      ...extra } }] } });
  eq(name + ': the bridge takes the row', r.status, 200);
  const res = ((r.data && r.data.results) || [])[0] || {};
  return res.order_id ? (await req('/api/operator/orders/' + res.order_id)).data.order : null;
}

console.log('\n== a website row with BOTH a stack location and access notes ==');
const BOTH = 'ZZ Stackaccess ' + stamp + ' Bothfield';
const both = await postRow(BOTH, { 'Stack Location': STACK, 'Access Notes': ACCESS });
ok('the order arrived', !!both, both);
const pa = String((both && both.placement_access) || '');
/* THE ASSERTIONS THAT FAIL ON THE OLD CODE: only the access notes survived. */
ok('the order keeps the STACK LOCATION', pa.includes(STACK), pa);
ok('the order keeps the ACCESS NOTES', pa.includes(ACCESS), pa);
ok('  each one labelled, so neither reads as the other',
   /stack location/i.test(pa) && /access/i.test(pa.replace(STACK, '')), pa);
ok('  and the customer\'s own message is still the order notes, not either of them',
   /ZZ fixture order/.test(String(both && both.notes || '')) && !String(both && both.notes || '').includes(STACK), both && both.notes);

console.log('\n== a row with only one of them arrives exactly as before ==');
const onlyStack = await postRow('ZZ Stackaccess ' + stamp + ' Stackonly', { 'Stack Location': STACK, 'Access Notes': '(none)', 'Preferred Date': '' });
eq('stack location alone is stored as typed', onlyStack && onlyStack.placement_access, STACK);
const onlyAccess = await postRow('ZZ Stackaccess ' + stamp + ' Accessonly', { 'Stack Location': '', 'Access Notes': ACCESS, 'Preferred Date': '' });
eq('access notes alone are stored as typed', onlyAccess && onlyAccess.placement_access, ACCESS);
const same = await postRow('ZZ Stackaccess ' + stamp + ' Samewords', { 'Stack Location': STACK, 'Access Notes': STACK, 'Preferred Date': '' });
eq('the same words in both are not printed twice', same && same.placement_access, STACK);

console.log('\n== both reach the driver\'s stop and the paper packet ==');
/* Only the BOTH order is on the day: the single-answer rows were sent with no date. */
const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ Stackaccess Driver ' + stamp,
  phone: '(555) 017-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRV = drv.data && drv.data.driver_id, DTOK = drv.data && drv.data.device_token;
await giveTruck(call, DRV, { capacity_juniors: 3 });
await req('/api/operator/availability', { body: { date: DAY, driver_id: DRV, response: 'YES' } });
const ap = await approveDay(call, DAY);
ok('the day approves', ap.ok, { status: ap.status, reason: ap.reason, data: ap.data });

const cur = await req('/api/driver/route/current?date=' + DAY, { token: DTOK });
const dstop = ((cur.data && cur.data.stops) || []).find((s) => both && s.order_id === both.id);
ok('the order is on the driver\'s route', !!dstop, cur.data);
const snapPa = String((dstop && dstop.snapshot && dstop.snapshot.placement_access) || '');
ok('the Driver stop carries the STACK LOCATION', snapPa.includes(STACK), snapPa);
ok('the Driver stop carries the ACCESS NOTES', snapPa.includes(ACCESS), snapPa);
const seed = dstop ? stopSeedFromSnapshot(dstop) : {};
ok('the phone\'s stop card shows both (driver-sync mapping)',
   String(seed.placement || '').includes(STACK) && String(seed.placement || '').includes(ACCESS), seed.placement);

const pk = await req('/api/operator/fallback-packet?date=' + DAY);
const pstop = ((pk.data && pk.data.drivers) || []).flatMap((d) => d.stops || [])
  .find((s) => s.customer_name === BOTH);
ok('the order is on the fallback packet', !!pstop, pk.data);
const pAccess = String((pstop && pstop.access) || '');
ok('the packet prints the STACK LOCATION', pAccess.includes(STACK), pAccess);
ok('the packet prints the ACCESS NOTES', pAccess.includes(ACCESS), pAccess);

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
