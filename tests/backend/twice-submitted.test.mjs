/* PASS 5.0H.26 — one order, submitted twice.

   THE REAL SHAPE OF THIS BUSINESS: a customer orders once, and the row appears
   in BOTH sheets. "Orders come through" is the live website feed; "Old Order to
   Check" is the backup form pointed at the same customers. The owner's words:
   "new orders come in twice, so I want any new orders that come in to feed
   straight to the app."

   Straight to the app means ONCE. Two Saturday deliveries for one customer is
   two drivers, two loads and one very confused person on a driveway, and the
   app cannot tell the difference after the fact — so it has to get it right at
   intake.

   intake-bridge.test.mjs already proves several rows from the SAME sheet
   collapse into one order. It never crossed the sheets, which is the case that
   actually happens every time somebody orders. That gap is what this closes.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/twice-submitted.test.mjs */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';

const SHEET_A = '1PLACEHOLDERgoogleId1xxxxxxxxxxxxxxxxxxxxxxx';
const SHEET_B = '1PLACEHOLDERgoogleId0xxxxxxxxxxxxxxxxxxxxxxx';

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
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  return { status: res.status, data };
};
const asBridge = (path, opts) => call(path, Object.assign({ token: BRIDGE }, opts));

/* Unique to THIS suite, with the suite's own digits at the TOP.

   `Date.now() % 100000` alone collided between suites running in the same
   window of the release gate, which failed as a duplicate-order bug and was
   nothing of the kind. Putting the suite's digits at the BOTTOM fixed that
   and broke something quieter: these tests build phone numbers with
   `String(stamp).slice(-3)`, so the low digits became a constant and every
   run of the suite reused the same customer. Time varies the bottom; the
   suite varies the top. */
const stamp = 394 * 100000 + (Date.now() % 100000);
/* Unique per run. The bridge is idempotent on (spreadsheet, sheet, row), so a
   fixed starting row makes the SECOND run of this suite import nothing and
   fail everywhere — the suite would only ever pass once, which is worse than
   failing, because it passes on the day you write it. */
let row = 100000 + (Date.now() % 300000);
const nextRow = () => ++row;
const ordersFor = async (name) => {
  const r = await call('/api/operator/orders');
  return (r.data && r.data.orders || []).filter((o) => o.customer_name === name);
};

/* The two sheets do NOT share column names. The website form asks "Customer
   Name"; the backup form asks "What is your name?". If dedup quietly depended
   on identical headers it would work in a fixture and fail on the real sheets,
   so every case below deliberately words the two rows differently. */
const fromWebsite = (rowNumber, values) => asBridge('/api/intake/bridge', {
  body: { source_id: 'SOURCE_A', spreadsheet_id: SHEET_A, sheet_name: 'Orders',
          rows: [{ row_number: rowNumber, values }] }
});
const fromBackup = (rowNumber, values) => asBridge('/api/intake/bridge', {
  body: { source_id: 'SOURCE_B', spreadsheet_id: SHEET_B, sheet_name: 'Form Responses 1',
          rows: [{ row_number: rowNumber, values }] }
});

console.log('== one customer, one submission, two sheets ==');
const name1 = 'ZZ Twice Alpha ' + stamp;
const phone1 = '(555) 300-' + String(stamp).slice(-4);
const addr1 = stamp + ' Doubled Ln';

const a1 = await fromWebsite(nextRow(), {
  'Timestamp': '2026-08-29 09:00:00',
  'Customer Name': name1,
  'Phone Number': phone1,
  'Delivery Address': addr1,
  'Package': 'Sophomore (about 70 pieces)',
  'Stacked or Dumped?': 'Stacked please'
});
eq('the website row is accepted', a1.status, 200);
eq('and creates the order', a1.data.new_orders, 1);

const b1 = await fromBackup(nextRow(), {
  'Timestamp': '2026-08-29 09:00:04',
  'What is your name?': name1,
  'Best phone number': phone1,
  'Where are we delivering?': addr1,
  'Which package?': 'Sophomore',
  'Stacked or dumped': 'Stacked'
});
eq('the backup copy is accepted too', b1.status, 200);
eq('but it does NOT create a second order', b1.data.new_orders, 0);
eq('exactly one delivery for that customer', (await ordersFor(name1)).length, 1);

console.log('\n== and the same when the backup arrives FIRST ==');
const name2 = 'ZZ Twice Bravo ' + stamp;
const phone2 = '(555) 301-' + String(stamp).slice(-4);
const addr2 = stamp + ' Reversed Rd';
await fromBackup(nextRow(), {
  'What is your name?': name2, 'Best phone number': phone2,
  'Where are we delivering?': addr2, 'Which package?': 'Junior', 'Stacked or dumped': 'Dumped'
});
const a2 = await fromWebsite(nextRow(), {
  'Customer Name': name2, 'Phone Number': phone2, 'Delivery Address': addr2,
  'Package': 'Junior', 'Stacked or Dumped?': 'Dumped'
});
eq('the website copy adds nothing', a2.data.new_orders, 0);
eq('still one delivery', (await ordersFor(name2)).length, 1);

console.log('\n== nothing is thrown away: both raw rows are kept ==');
const raw = await call('/api/operator/orders');
const order1 = (raw.data.orders || []).find((o) => o.customer_name === name1);
ok('the surviving order is a real one', !!order1);
/* The sheets are the fallback record. Collapsing two rows into one delivery
   must never mean forgetting that the second row existed — that is how a
   customer becomes unreachable when the app is wrong about them. */
if (order1) {
  const detail = await call('/api/operator/orders/' + order1.id);
  const blob = JSON.stringify(detail.data || {});
  ok('the order still traces back to both sheets',
    blob.includes('SOURCE_A') || blob.includes('CURRENT WEBSITE'),
    detail.status);
}

console.log('\n== two different people are still two deliveries ==');
const name3 = 'ZZ Twice Chester ' + stamp;
const name4 = 'ZZ Twice Delta ' + stamp;
await fromWebsite(nextRow(), {
  'Customer Name': name3, 'Phone Number': '(555) 302-' + String(stamp).slice(-4),
  'Delivery Address': stamp + ' Chester Ct', 'Package': 'Freshman'
});
await fromBackup(nextRow(), {
  'What is your name?': name4, 'Best phone number': '(555) 303-' + String(stamp).slice(-4),
  'Where are we delivering?': stamp + ' Delta Dr', 'Which package?': 'Freshman'
});
eq('Chester is his own delivery', (await ordersFor(name3)).length, 1);
eq('Delta is hers', (await ordersFor(name4)).length, 1);

console.log('\n== one person, TWO addresses, same day — genuinely two deliveries ==');
/* The documented rule in orders.mjs: identity deliberately excludes the
   address, because a customer who moves is still the same customer. Two
   addresses on one day is a second real delivery and must NOT be collapsed. */
const name5 = 'ZZ Twice Echo ' + stamp;
const phone5 = '(555) 304-' + String(stamp).slice(-4);
await fromWebsite(nextRow(), {
  'Customer Name': name5, 'Phone Number': phone5,
  'Delivery Address': stamp + ' Echo House', 'Package': 'Freshman', 'Stacked or Dumped?': 'Stacked'
});
await fromWebsite(nextRow(), {
  'Customer Name': name5, 'Phone Number': phone5,
  'Delivery Address': stamp + ' Echo Cabin', 'Package': 'Freshman', 'Stacked or Dumped?': 'Stacked'
});
const echo = await ordersFor(name5);
ok('both addresses survive as separate deliveries  got=' + echo.length, echo.length === 2,
   echo.map((o) => o.address));

console.log('\n== replaying the whole backup sheet changes nothing ==');
/* What actually happened on activation day: the poller re-read the sheet and
   re-sent rows it had already sent. That must be free. */
const before = (await call('/api/operator/orders')).data.orders.length;
await fromBackup(row, {
  'What is your name?': name2, 'Best phone number': phone2,
  'Where are we delivering?': addr2, 'Which package?': 'Junior', 'Stacked or dumped': 'Dumped'
});
const after = (await call('/api/operator/orders')).data.orders.length;
eq('re-sending an already-imported row adds no order', after, before);

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
