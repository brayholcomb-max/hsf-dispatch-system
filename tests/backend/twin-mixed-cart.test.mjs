/* intake-dup-1 (2026-10-29) — the website's twin row of a MIXED cart is a duplicate.

   THE REAL CASE: Hope (Canton) ordered "1x Sophomore — $109 | Custom — Fill the space shown on arrival". The
   website wrote it as two sheet rows (SOURCE_A:310 and 311) two seconds apart, the same cart, differing only in
   formatting: "Canton, 30114" against "Canton 30114", "08:00 to 18:00" against "08:00–18:00", and the second
   row's Stacking cell said "yes" where the first said "Stack neatly (included)".

   Row 310 created the order with both lines, so the stored package became the projection MIXED. Row 311 carried
   its FIRST line, SOPHOMORE, as its package, and the classifier compared SOPHOMORE with MIXED: "different
   package/service on the same day", AMBIGUOUS, review flag. Two rows with the same raw fingerprint, one of them
   flagged as a possible second delivery.

   What this pins:
     A. the mixed-cart twin attaches as DUPLICATE, unflagged, and the order's lines are exactly what the first
        row wrote (Sophomore + the unmeasured fill-my-space Custom), still one order;
     B. a single-package twin with the same formatting differences is a DUPLICATE and changes no line;
     C. a genuinely different cart on the same day is still AMBIGUOUS, and its lines are never written (the same
        packages in another quantity still merge, with a card, exactly as a single package does);
     D. an AMBIGUOUS row attached to an order that has NO lines does not write its own lines onto it (the bridge
        used to fill an empty set for any non-NEW decision, not only a duplicate).

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/twin-mixed-cart.test.mjs */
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
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  return { status: res.status, data };
};

/* The suite's own digits at the top, time at the bottom (see twice-submitted.test.mjs for why). */
const stamp = 417 * 100000 + (Date.now() % 100000);
let row = 400000 + (Date.now() % 300000);
const nextRow = () => ++row;
const phoneFor = (n) => '(555) 4' + n + String(stamp).slice(-1) + '-' + String(stamp).slice(-5, -1);

/* One sheet row as the live website writes it (real headers, 2026-10-29). */
const websiteRow = (rowNumber, v) => call('/api/intake/bridge', {
  token: BRIDGE,
  body: { source_id: 'SOURCE_A', spreadsheet_id: SHEET_A, sheet_name: 'Orders',
          rows: [{ row_number: rowNumber, values: {
            'Submitted At': '10/29/2026 13:55:44', 'Status': 'New',
            'Customer Name': v.name, 'Phone': v.phone, 'Email': '',
            'Delivery Address': v.address, 'Preferred Date': '', 'Time Window': v.window,
            'Stacking': v.stacking, 'Stack Location': 'lower back yard', 'Access Notes': '',
            'Line Items': v.lines, 'Subtotal': '', 'Discount': '', 'Total': '',
            'Has Custom': v.hasCustom || '', 'Payment Pref': 'cash', 'Order Notes': ''
          } }] }
});
const decisionOf = (r) => (r.data && r.data.results && r.data.results[0] && r.data.results[0].decision) || null;
const orderIdOf = (r) => (r.data && r.data.results && r.data.results[0] && r.data.results[0].order_id) || null;
const detail = async (id) => (await call('/api/operator/orders/' + id)).data || {};
const linesOf = (d) => (d.items || []).map((i) => i.package + 'x' + i.quantity + (i.custom_pieces ? '@' + i.custom_pieces : ''))
  .join('+');
/* The stored order_items. `items` on the detail is the order sheet's view, which shows a line for a package that has none. */
const storedLines = (d) => ((d.pricing && d.pricing.items) || []).length;
const ordersNamed = async (name) =>
  ((await call('/api/operator/orders')).data.orders || []).filter((o) => o.customer_name === name);

const MIXED_CART = '1x Sophomore — $109 | Custom — Fill the space shown on arrival — measured and priced on delivery';
const FILL_ANSWER = 'Yes — Fill the space shown on arrival — measured and priced on delivery';

console.log('\n== A. the mixed cart, written twice by the website ==');
{
  const name = 'Hope Valley ' + stamp;
  const phone = phoneFor(1);
  const first = await websiteRow(nextRow(), { name, phone,
    address: stamp + ' Misty Valley Drive, Canton, 30114', window: '08:00 to 18:00',
    stacking: 'Stack neatly (included)', lines: MIXED_CART, hasCustom: FILL_ANSWER });
  eq('the first row creates the order', decisionOf(first), 'NEW');
  const id = orderIdOf(first);
  const before = await detail(id);
  eq('it carries both lines, the custom one unmeasured', linesOf(before), 'SOPHOMOREx1+CUSTOMx1');
  eq('the stored package is the MIXED projection', before.order && before.order.package, 'MIXED');

  const second = await websiteRow(nextRow(), { name, phone,
    address: stamp + ' Misty Valley Drive, Canton 30114', window: '08:00–18:00',
    stacking: 'yes', lines: MIXED_CART, hasCustom: FILL_ANSWER });
  eq('the twin row is a DUPLICATE, not AMBIGUOUS', decisionOf(second), 'DUPLICATE');
  eq('it attaches to the same order', orderIdOf(second), id);

  const after = await detail(id);
  eq('the lines are unchanged', linesOf(after), linesOf(before));
  eq('the amount is unchanged', after.order && after.order.amount_due_cents, before.order && before.order.amount_due_cents);
  eq('fill my space is still marked', after.order && after.order.fill_mode, before.order && before.order.fill_mode);
  const flagged = (after.sources || []).filter((s) => Number(s.review_flag) === 1);
  eq('no source row is flagged for review', flagged.length, 0);
  eq('both sheet rows are kept on the order', (after.sources || []).length, 2);
  eq('still one order for this customer', (await ordersNamed(name)).length, 1);
}

console.log('\n== B. a single-package twin with the same formatting differences ==');
{
  const name = 'Hope Single ' + stamp;
  const phone = phoneFor(2);
  const first = await websiteRow(nextRow(), { name, phone,
    address: stamp + ' Misty Valley Drive, Canton, 30114', window: '08:00 to 18:00',
    stacking: 'Stack neatly (included)', lines: '1x Sophomore — $109' });
  eq('the first row creates the order', decisionOf(first), 'NEW');
  const id = orderIdOf(first);
  const before = await detail(id);
  const second = await websiteRow(nextRow(), { name, phone,
    address: stamp + ' Misty Valley Drive, Canton 30114', window: '08:00–18:00',
    stacking: 'yes', lines: '1x Sophomore — $109' });
  eq('the twin is a DUPLICATE', decisionOf(second), 'DUPLICATE');
  const after = await detail(id);
  eq('one Sophomore line, unchanged', linesOf(after), 'SOPHOMOREx1');
  eq('the amount is unchanged', after.order && after.order.amount_due_cents, before.order && before.order.amount_due_cents);
  eq('no source row is flagged', (after.sources || []).filter((s) => Number(s.review_flag) === 1).length, 0);
}

console.log('\n== C. a different cart the same day is still a question for a person ==');
{
  const name = 'Hope Other ' + stamp;
  const phone = phoneFor(3);
  const first = await websiteRow(nextRow(), { name, phone,
    address: stamp + ' Misty Valley Drive, Canton, 30114', window: '08:00 to 18:00',
    stacking: 'Stack neatly (included)', lines: MIXED_CART, hasCustom: FILL_ANSWER });
  const id = orderIdOf(first);
  const before = await detail(id);
  const second = await websiteRow(nextRow(), { name, phone,
    address: stamp + ' Misty Valley Drive, Canton, 30114', window: '08:00 to 18:00',
    stacking: 'Stack neatly (included)', lines: '1x Junior — $305' });
  eq('a Junior against Sophomore + Custom is AMBIGUOUS', decisionOf(second), 'AMBIGUOUS');
  const after = await detail(id);
  eq('the order keeps its own lines', linesOf(after), linesOf(before));
  eq('the ambiguous row is flagged', (after.sources || []).filter((s) => Number(s.review_flag) === 1).length, 1);

  const sameMixButTwo = await websiteRow(nextRow(), { name, phone,
    address: stamp + ' Misty Valley Drive, Canton, 30114', window: '08:00 to 18:00',
    stacking: 'Stack neatly (included)',
    lines: '2x Sophomore — $218 | Custom — Fill the space shown on arrival', hasCustom: FILL_ANSWER });
  /* The same packages in another quantity merge, as a single package always has (intake-hardening 2b): the
     difference is said to Lyle on a card, and the lines on file are not changed. */
  eq('the same packages in a different quantity attach as a DUPLICATE', decisionOf(sameMixButTwo), 'DUPLICATE');
  eq('  and the lines on file are still not changed', linesOf(await detail(id)), linesOf(before));
}

console.log('\n== D. an ambiguous row never fills an order that has no lines ==');
{
  const name = 'Hope Pasted ' + stamp;
  const phone = phoneFor(4);
  /* Pasted into the manual import as a single package: that door writes the package and no order_items. */
  const pasted = await call('/api/operator/import', { body: { rows: [{
    customer_name: name, phone, address: stamp + ' Misty Valley Drive, Canton, 30114',
    package: 'Junior', service: 'Stacked', source_key: 'zz-twin-paste-' + stamp }] } });
  const res = pasted.data && pasted.data.results && pasted.data.results[0];
  eq('the pasted order is created', res && res.decision, 'NEW');
  const id = res && res.order_id;
  const before = await detail(id);
  eq('it has no item lines', storedLines(before), 0);
  const web = await websiteRow(nextRow(), { name, phone,
    address: stamp + ' Misty Valley Drive, Canton, 30114', window: '08:00 to 18:00',
    stacking: 'Stack neatly (included)', lines: '1x Sophomore — $109' });
  eq('a website Sophomore against a pasted Junior is AMBIGUOUS', decisionOf(web), 'AMBIGUOUS');
  const after = await detail(id);
  eq('no lines were written by the ambiguous row', storedLines(after), 0);
  eq('the package is still the typed one', after.order && after.order.package, 'JUNIOR');
  eq('the amount is unchanged', after.order && after.order.amount_due_cents, before.order && before.order.amount_due_cents);
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
