/* PASS 5.0H.28, Part 4 — the duplicate that actually happened.

   One customer got two orders in production for one delivery. Not a race, not a
   replay: he was typed in by hand on 28 August as "8835 Copper Ridge, Ball
   Ground GA, 30107" and arrived from the website the next morning as "8835
   Copper Ridge, Ball Ground 30107". One token of difference — the state.

   `sameCustomer` treats ANY address difference as proof of a second
   destination, and it checks that BEFORE it looks at the phone number, which
   was character-for-character identical in both. So the strongest identity
   signal HSF has was never consulted, and the same man was booked for two
   Saturdays.

   `identityKey` in the same file already says "Phone first". The two functions
   disagreed. This suite is the disagreement, written down.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/duplicate-identity.test.mjs */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';
const SHEET_A = '1PLACEHOLDERgoogleId1xxxxxxxxxxxxxxxxxxxxxxx';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  const token = opts.token === undefined ? ADMIN : opts.token;
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers, body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
};
/* Unique to THIS suite, with the suite's own digits at the TOP.

   `Date.now() % 100000` alone collided between suites running in the same
   window of the release gate, which failed as a duplicate-order bug and was
   nothing of the kind. Putting the suite's digits at the BOTTOM fixed that
   and broke something quieter: these tests build phone numbers with
   `String(stamp).slice(-3)`, so the low digits became a constant and every
   run of the suite reused the same customer. Time varies the bottom; the
   suite varies the top. */
const stamp = 509 * 100000 + (Date.now() % 100000);
let row = 950000 + (Date.now() % 40000);
const countFor = async (name) =>
  ((await call('/api/operator/orders')).data.orders || []).filter((o) => o.customer_name === name).length;

const fromWebsite = (name, phone, address, over) => call('/api/intake/bridge', {
  token: BRIDGE,
  body: { source_id: 'SOURCE_A', spreadsheet_id: SHEET_A, sheet_name: 'Orders',
    rows: [{ row_number: ++row, values: Object.assign({
      'Customer Name': name, 'Phone': phone, 'Delivery Address': address,
      'Line Items': '1x Sophomore', 'Stacking': 'Stack neatly (included)',
      'Preferred Date': '2026-12-12' }, over) }] }
});

console.log('== the duplicate, exactly as it happened ==');
const gary = 'ZZ Duplicate Case ' + stamp;
const garyPhone = '4255550104';
const typedByHand = '8835 Copper Ridge, Ball Ground GA, ' + (30000 + (stamp % 900));
const fromTheSite = '8835 Copper Ridge, Ball Ground ' + (30000 + (stamp % 900));

const manual = await call('/api/operator/orders', {
  body: { customer_name: gary, phone: garyPhone, address: typedByHand,
          package: 'SOPHOMORE', service: 'STACKED', requested_date: '2026-12-12',
          source_type: 'PHONE', source_key: 'hand-' + stamp }
});
eq('the hand-typed order is created', manual.status, 200);
eq('one order so far', await countFor(gary), 1);

await fromWebsite(gary, garyPhone, fromTheSite);
eq('the website copy does NOT create a second delivery', await countFor(gary), 1);

console.log('\n== and with the country spelled out, too ==');
await fromWebsite(gary, garyPhone, '8835 Copper Ridge, Ball Ground, GA ' +
  (30000 + (stamp % 900)) + ' United States');
eq('still one delivery', await countFor(gary), 1);

console.log('\n== but a genuinely different address is still a second delivery ==');
/* The rule this protects: a customer who orders to their house AND their
   cabin on the same day has bought two deliveries, and merging them would
   leave a real customer without wood. */
const two = 'ZZ Two Places ' + stamp;
const twoPhone = '5551230' + String(stamp).slice(-3);
await call('/api/operator/orders', {
  body: { customer_name: two, phone: twoPhone, address: stamp + ' First St, Cumming GA 30040',
          package: 'JUNIOR', service: 'STACKED', requested_date: '2026-12-12',
          source_type: 'PHONE', source_key: 'two-a-' + stamp }
});
await fromWebsite(two, twoPhone, stamp + ' Second Ave, Cumming GA 30040',
  { 'Line Items': '1x Junior' });
eq('two real addresses stay two deliveries', await countFor(two), 2);

console.log('\n== a different household at one address stays separate ==');
/* Two different phones at the same street address are two households — a
   duplex, a rental, an in-law suite. Address alone must not merge them. */
const shared = stamp + ' Shared Dr, Cumming GA 30040';
const hh1 = 'ZZ Household One ' + stamp;
const hh2 = 'ZZ Household Two ' + stamp;
await call('/api/operator/orders', {
  body: { customer_name: hh1, phone: '5559990' + String(stamp).slice(-3), address: shared,
          package: 'JUNIOR', service: 'STACKED', requested_date: '2026-12-13',
          source_type: 'PHONE', source_key: 'hh1-' + stamp }
});
await call('/api/operator/orders', {
  body: { customer_name: hh2, phone: '5558880' + String(stamp).slice(-3), address: shared,
          package: 'JUNIOR', service: 'STACKED', requested_date: '2026-12-13',
          source_type: 'PHONE', source_key: 'hh2-' + stamp }
});
eq('household one is its own delivery', await countFor(hh1), 1);
eq('household two is its own delivery', await countFor(hh2), 1);

console.log('\n== the website’s own two rows are still one order ==');
const twice = 'ZZ Twice Rows ' + stamp;
const twicePhone = '5557770' + String(stamp).slice(-3);
const twiceAddr = stamp + ' Repeat Rd, Cumming GA 30040';
await fromWebsite(twice, twicePhone, twiceAddr);
await fromWebsite(twice, twicePhone, twiceAddr, { 'Line Items': '', 'Stacking': 'no' });
eq('one delivery', await countFor(twice), 1);

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
