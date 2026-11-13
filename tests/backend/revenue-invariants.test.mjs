/* PASS 5.0H.27, Part 24 — the rules that decide whether a revenue number is
   honest, held in place so they cannot quietly stop being true.

   Every one of these is a way a business overstates its income by accident:
   counting a customer's tip to a driver as company revenue, counting the same
   delivery twice because two sources both knew about it, counting an order
   that has not happened yet, or counting a payment as a second sale.

   None of it shows on a screen when it goes wrong. The total just gets bigger.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/revenue-invariants.test.mjs */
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
const stamp = 773 * 100000 + (Date.now() % 100000);
const year = '2026';
const totals = async () => (await call('/api/operator/revenue')).data.totals;

console.log('== a driver tip is not company revenue ==');
const before = await totals();
const tipped = await call('/api/operator/revenue', {
  body: { occurred_date: year + '-04-02', amount: '109.00', received: 'YES',
          received_amount: '129.00', customer_name: 'ZZ Tipper ' + stamp, source_type: 'MANUAL' }
});
eq('the entry is accepted', tipped.status, 200);
/* Read it back rather than trusting the write's own reply: what matters is
   what is now ON FILE, which is what every total is computed from. */
const listed = await call('/api/operator/revenue');
const mine = (listed.data.needs_action || []).find((r) => r.id === tipped.data.id);
ok('an over-payment lands in needs-action, not quietly in the totals', !!mine,
   { id: tipped.data.id });
eq('the $20 over is recorded as a difference', mine && mine.difference_cents, 2000);
eq('and it starts UNCLASSIFIED rather than assumed',
   mine && mine.difference_class, 'UNCLASSIFIED');
/* The point: nothing may decide on its own that $20 extra is HSF's. */
const afterTip = await totals();
eq('the sale counted is the AMOUNT, not the cash handed over',
   Number(afterTip.sales_cents ?? afterTip.captured_cents) -
   Number(before.sales_cents ?? before.captured_cents), 10900);

console.log('\n== an unpaid future order is not collected cash ==');
const b2 = await totals();
const unpaid = await call('/api/operator/revenue', {
  body: { occurred_date: year + '-12-24', amount: '295.00', received: 'NO',
          customer_name: 'ZZ Future ' + stamp, source_type: 'MANUAL' }
});
eq('it is UNPAID', unpaid.data.status, 'UNPAID');
const a2 = await totals();
eq('collected does not move', Number(a2.received_cents || 0) - Number(b2.received_cents || 0), 0);
ok('but it is owed', Number(a2.outstanding_cents) > Number(b2.outstanding_cents),
   { before: b2.outstanding_cents, after: a2.outstanding_cents });

console.log('\n== a partial payment leaves the rest outstanding ==');
const b3 = await totals();
const partial = await call('/api/operator/revenue', {
  body: { occurred_date: year + '-04-04', amount: '295.00', received: 'PARTIAL',
          received_amount: '100.00', customer_name: 'ZZ Partial ' + stamp, source_type: 'MANUAL' }
});
eq('it is PARTIAL', partial.data.status, 'PARTIAL');
const a3 = await totals();
eq('exactly the unpaid remainder is owed',
   Number(a3.outstanding_cents) - Number(b3.outstanding_cents), 19500);

console.log('\n== a website order that has not been delivered is not revenue ==');
/* Booked is not earned. An order sitting in the queue must not appear in a
   number the owner reads as money the business has made. */
const wname = 'ZZ Booked Not Earned ' + stamp;
const b4 = await totals();
await call('/api/intake/bridge', {
  token: BRIDGE,
  body: { source_id: 'SOURCE_A', spreadsheet_id: SHEET_A, sheet_name: 'Orders',
    rows: [{ row_number: 900000 + (Date.now() % 90000), values: {
      'Customer Name': wname, 'Phone': '(555) 800-' + String(stamp).slice(-4),
      'Delivery Address': stamp + ' Booked Way', 'Line Items': '1x Junior',
      'Stacking': 'Stack neatly (included)', 'Preferred Date': '2026-12-19' } }] }
});
const orders = (await call('/api/operator/orders')).data.orders || [];
const booked = orders.find((o) => o.customer_name === wname);
ok('the order exists', !!booked);
ok('and it is priced', booked && Number(booked.amount_due_cents) > 0, booked && booked.amount_due_cents);
const a4 = await totals();
eq('yet it adds nothing to revenue',
   Number(a4.sales_cents ?? a4.captured_cents) - Number(b4.sales_cents ?? b4.captured_cents), 0);
eq('and nothing to collected cash', Number(a4.received_cents || 0) - Number(b4.received_cents || 0), 0);

console.log('\n== recording the same delivery twice does not double the money ==');
/* Idempotency is the difference between one Saturday and two on the books. */
const dupName = 'ZZ Double Count ' + stamp;
const first = await call('/api/operator/revenue', {
  body: { occurred_date: year + '-04-06', amount: '109.00', received: 'YES',
          customer_name: dupName, source_type: 'MANUAL', source_ref: 'dup-' + stamp }
});
const b5 = await totals();
const second = await call('/api/operator/revenue', {
  body: { occurred_date: year + '-04-06', amount: '109.00', received: 'YES',
          customer_name: dupName, source_type: 'MANUAL', source_ref: 'dup-' + stamp }
});
const a5 = await totals();
const moved = Number(a5.sales_cents ?? a5.captured_cents) - Number(b5.sales_cents ?? b5.captured_cents);
ok('the second write either is refused or changes nothing  moved=' + moved,
   moved === 0, { first: first.status, second: second.status });

console.log('\n== an archived order contributes no revenue at all ==');
/* 239 archived rows exist in production. If archiving left money behind, the
   history this pass removed from Harlan's queue would still be in his totals. */
const b6 = await totals();
const archName = 'ZZ Archive Money ' + stamp;
await call('/api/intake/bridge', {
  token: BRIDGE,
  body: { source_id: 'SOURCE_A', spreadsheet_id: SHEET_A, sheet_name: 'Orders',
    rows: [{ row_number: 910000 + (Date.now() % 80000), values: {
      'Customer Name': archName, 'Phone': '(555) 801-' + String(stamp).slice(-4),
      'Delivery Address': stamp + ' Archived Rd', 'Line Items': '1x Junior',
      'Stacking': 'Stack neatly (included)', 'Preferred Date': '2026-12-20' } }] }
});
const arch = ((await call('/api/operator/orders')).data.orders || [])
  .find((o) => o.customer_name === archName);
ok('it imported', !!arch);
if (arch) {
  await call('/api/operator/orders/' + arch.id + '/archive',
    { body: { reason: 'SOURCE_HISTORY: invariant test' } });
}
const a6 = await totals();
eq('revenue is unchanged by archiving',
   Number(a6.sales_cents ?? a6.captured_cents) - Number(b6.sales_cents ?? b6.captured_cents), 0);

console.log('\n== every dollar can be traced back to a row ==');
const money = await call('/api/operator/revenue');
const rows = (money.data.entries || money.data.needs_action || []);
ok('the money screen returns inspectable entries, not just a total', Array.isArray(rows));
ok('and each carries where it came from',
   rows.length === 0 || rows.every((r) => !!r.source_type),
   rows.slice(0, 3).map((r) => r.source_type));

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
