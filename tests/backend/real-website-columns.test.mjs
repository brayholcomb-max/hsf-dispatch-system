/* PASS 5.0H.26, Part 10 — the columns the real website actually writes.

   Every row below is the shape of a genuine submission, taken from the live
   "Orders come through" sheet after putting a real order through
   highschoolfirewood.com. That order arrived in HSF as package CUSTOM, service
   empty, and AMOUNT DUE $0 — a $109 delivery worth nothing, because:

     * the package needle 'order' matched the header **Order Notes**, so the
       package was read from the customer's message; and
     * the CUSTOM test was a substring, so the word "customer" in that message
       made it a custom order; and
     * the service needles looked for 'stacked', which never matches the header
       **Stacking**; and
     * the notes needle matched **Access Notes** (column 11) before
       **Order Notes** (column 21), so the customer's actual message was
       replaced by their gate code.

   None of this is hypothetical and none of it was visible on a screen: the
   Operator card renders a price view even when the stored column is empty.
   These assertions are the real sheet's header list, pinned.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/real-website-columns.test.mjs */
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
const stamp = 751 * 100000 + (Date.now() % 100000);
let row = 800000 + (Date.now() % 150000);

/* The live sheet's real header list, in its real order. */
const dollars = (cents) => '$' + (cents / 100).toFixed(2).replace(/\.00$/, '');

/* The fixture's money is DERIVED from the live standards, never typed. Typing
   "$109" here made this suite pass alone and fail inside the regression, where
   an earlier suite had changed the price list: the fixture then disagreed with
   the canonical price and the mismatch check fired correctly on a fault the
   test itself had invented. */
function websiteRow(over) {
  return Object.assign({
    'Submitted At': '8/28/2026 21:08:34',
    'Status': 'New',
    'Customer Name': '', 'Phone': '', 'Email': '(not provided)',
    'Delivery Address': '', 'Preferred Date': '2026-11-14',
    'Time Window': '08:00 to 18:00',
    'Stacking': 'Stack neatly (included)', 'Stack Location': '(n/a)',
    'Access Notes': 'Gate code 1234',
    'Line Items': '1x Sophomore \u2014 ' + dollars(PRICE.SOPHOMORE),
    'Subtotal': dollars(PRICE.SOPHOMORE), 'Discount': '$0',
    'Total': dollars(PRICE.SOPHOMORE), 'Has Custom': 'No',
    'Payment Pref': 'cash', 'Photo Confirm': 'No',
    'Referral Source': '', 'Referred By': '(n/a)',
    'Order Notes': '', 'UTM Source': '', 'UTM Medium': '',
    'UTM Campaign': '', 'First Referrer': 'https://www.google.com/', 'First Landing': '/'
  }, over);
}
const send = (values) => call('/api/intake/bridge', {
  token: BRIDGE,
  body: { source_id: 'SOURCE_A', spreadsheet_id: SHEET_A, sheet_name: 'Orders',
          rows: [{ row_number: ++row, values }] }
});
/* PRICES COME FROM THE SERVER, NOT FROM THIS FILE.

   These assertions first hard-coded $109 and $295. They passed, then failed on
   the next run with $119 and $305 — because the regression reseeds the
   standards and a different revision was active. A test that encodes today's
   price list is testing the seed, not the mapping, and it fails for a reason
   that has nothing to do with what broke. What actually matters is that a
   Sophomore is priced as a SOPHOMORE at whatever HSF currently charges. */
const std = (await call('/api/operator/standards')).data.standards;
const PRICE = {
  FRESHMAN: std.inputs.FRESHMAN.price * 100,
  SOPHOMORE: std.inputs.SOPHOMORE.price * 100,
  JUNIOR: std.inputs.JUNIOR.price * 100
};
const DUMP_DISCOUNT = std.inputs.dump_discount_percent / 100;
/* The rule the business actually uses, and the reason this pass exists: the
   DISCOUNT is rounded half-up and subtracted. Rounding the discounted total
   instead gives a different cent on every one of HSF's package prices, and
   disagrees with both the website and the Revenue Track. */
const dumped = (cents) => cents - Math.floor(cents * DUMP_DISCOUNT + 0.5);

const findOrder = async (name) => {
  const r = await call('/api/operator/orders');
  return (r.data.orders || []).find((o) => o.customer_name === name);
};

console.log('== a real Sophomore order from the website ==');
const n1 = 'ZZ Web Soph ' + stamp;
await send(websiteRow({
  'Customer Name': n1, 'Phone': '(555) 700-' + String(stamp).slice(-4),
  'Delivery Address': stamp + ' Website Way, Cumming, 30040',
  /* The exact sentence that broke it: "customer" contains "custom". */
  'Order Notes': 'Please text before you come. Not a real customer note.'
}));
const o1 = await findOrder(n1);
ok('the order arrived', !!o1);
eq('package is SOPHOMORE, not CUSTOM', o1 && o1.package, 'SOPHOMORE');
eq('and it is priced from the standards', o1 && o1.amount_due_cents, PRICE.SOPHOMORE);
eq('service is STACKED', o1 && o1.service, 'STACKED');
eq('payment preference is carried across', o1 && o1.payment_preference, 'CASH');
eq('the requested date survives', o1 && o1.requested_date, '2026-11-14');
ok('the notes are the ORDER notes, not the gate code',
   o1 && String(o1.notes || '').includes('text before you come'), o1 && o1.notes);
ok('and the gate code is kept as access, where a driver reads it',
   o1 && String(o1.placement_access || '').includes('Gate code'), o1 && o1.placement_access);
ok('the "(not provided)" placeholder is not stored as an email',
   !o1 || !String(o1.email || '').includes('not provided'), o1 && o1.email);

console.log('\n== "Stacking: no" means dumped ==');
const n2 = 'ZZ Web Dump ' + stamp;
await send(websiteRow({
  'Customer Name': n2, 'Phone': '(555) 701-' + String(stamp).slice(-4),
  'Delivery Address': stamp + ' Dump Dr', 'Stacking': 'no',
  'Line Items': '1x Junior \u2014 one', 'Subtotal': dollars(PRICE.JUNIOR),
  'Discount': dollars(PRICE.JUNIOR - dumped(PRICE.JUNIOR)), 'Total': dollars(dumped(PRICE.JUNIOR))
}));
const o2 = await findOrder(n2);
eq('service is DUMPED', o2 && o2.service, 'DUMPED');
/* $295 less the 2.5% no-stacking discount HSF gives when it does not stack —
   the same discount the website itself shows on the order summary. Asserting
   the undiscounted $295 here was wrong about the business, not the code. */
eq('and a dumped Junior gets the no-stacking discount', o2 && o2.amount_due_cents, dumped(PRICE.JUNIOR));

console.log('\n== a real custom order keeps the piece count the customer gave ==');
const n3 = 'ZZ Web Custom ' + stamp;
await send(websiteRow({
  'Customer Name': n3, 'Phone': '(555) 702-' + String(stamp).slice(-4),
  'Delivery Address': stamp + ' Custom Ct',
  'Line Items': 'Custom — Fill the space shown on arrival — measured and priced on delivery',
  'Has Custom': 'Yes', 'Order Notes': 'CUSTOM ORDER - 120 pieces'
}));
const o3 = await findOrder(n3);
eq('package is CUSTOM', o3 && o3.package, 'CUSTOM');
eq('and the 120 pieces are kept', o3 && o3.custom_pieces, 120);

console.log('\n== a MIXED order arrives whole, priced on every line ==');
/* HSF sells mixed orders. Flattening one to its first line loses packages and
   the money with them; 5.0H.26 flagged them instead, which was honest but
   unfinished. */
const n4 = 'ZZ Web Mixed ' + stamp;
const mixedTotal = PRICE.JUNIOR + 2 * PRICE.FRESHMAN;
await send(websiteRow({
  'Customer Name': n4, 'Phone': '(555) 703-' + String(stamp).slice(-4),
  'Delivery Address': stamp + ' Mixed Ln',
  'Line Items': '1x Junior \u2014 x, 2x Freshman \u2014 y',
  'Subtotal': dollars(mixedTotal), 'Discount': '$0', 'Total': dollars(mixedTotal)
}));
const o4 = await findOrder(n4);
ok('the order arrives', !!o4);
const detail4 = o4 ? await call('/api/operator/orders/' + o4.id) : { data: {} };
const items4 = (detail4.data && detail4.data.items) || [];
eq('with BOTH package lines', items4.length, 2);
eq('a Junior', items4.filter((i) => i.package === 'JUNIOR').length, 1);
eq('and two Freshmen', (items4.find((i) => i.package === 'FRESHMAN') || {}).quantity, 2);
eq('priced as the sum of every line, not the first', o4 && o4.amount_due_cents, mixedTotal);

console.log('\n== the quote the customer saw is kept, and checked ==');
eq('the website total is recorded as the quote', o4 && o4.quoted_amount_cents, mixedTotal);
eq('and its source is named', o4 && o4.quoted_amount_source, 'WEBSITE_TOTAL');
const agree = ((detail4.data && detail4.data.sources) || []).some((r) => r.review_flag === 1);
ok('a matching quote raises nothing', !agree,
   ((detail4.data && detail4.data.sources) || []).map((r) => r.review_reason));

console.log('\n== a quote that disagrees with the standards is surfaced ==');
/* Never resolved automatically: taking the website's number would let a pricing
   bug on the site become HSF revenue, and taking HSF's would re-quote a
   customer who already agreed to something else. */
const n9 = 'ZZ Web Price Row ' + stamp;
await send(websiteRow({
  'Customer Name': n9, 'Phone': '(555) 708-' + String(stamp).slice(-4),
  'Delivery Address': stamp + ' Mismatch Way',
  'Line Items': '1x Junior \u2014 whatever', 'Subtotal': dollars(PRICE.JUNIOR),
  'Discount': '$0', 'Total': '$250'
}));
const o9 = await findOrder(n9);
eq('HSF still prices it from its own standards', o9 && o9.amount_due_cents, PRICE.JUNIOR);
eq('the customer\u2019s number is preserved as the quote', o9 && o9.quoted_amount_cents, 25000);
const d9 = o9 ? await call('/api/operator/orders/' + o9.id) : { data: {} };
const flagged9 = ((d9.data && d9.data.sources) || []).filter((r) => r.review_flag === 1);
ok('and the disagreement is raised for a person', flagged9.length >= 1);
const money9 = (c) => '$' + Math.floor(c / 100) + '.' + String(c % 100).padStart(2, '0');
ok('naming both numbers, so a person can see the gap without digging',
   flagged9.some((r) => String(r.review_reason || '').includes(money9(25000)) &&
                        String(r.review_reason || '').includes(money9(PRICE.JUNIOR))),
   flagged9.map((r) => r.review_reason));

console.log('\n== the same submission written twice is still one delivery ==');
/* The website writes a full row and a sparser second row for one submission.
   Both must land on one order — verified live on 2026-08-29. */
const n5 = 'ZZ Web Twice ' + stamp;
const addr5 = stamp + ' Twice Rd';
await send(websiteRow({ 'Customer Name': n5, 'Phone': '(555) 704-' + String(stamp).slice(-4),
  'Delivery Address': addr5 }));
await send(websiteRow({ 'Customer Name': n5, 'Phone': '(555) 704-' + String(stamp).slice(-4),
  'Delivery Address': addr5, 'Line Items': '', 'Subtotal': '', 'Total': '',
  'Stacking': 'no', 'Email': '', 'Stack Location': '' }));
const all5 = (await call('/api/operator/orders')).data.orders.filter((o) => o.customer_name === n5);
eq('one delivery, not two', all5.length, 1);
eq('and the complete row is the one that priced it', all5[0] && all5[0].amount_due_cents, PRICE.SOPHOMORE);

console.log('\n== the SPARSE row arriving first must not lose the package ==');
/* The order the two rows arrive in is a race, and HSF lost it in production on
   2026-08-29: the sparse row won, created the order with no package, and the
   complete row was filed as a duplicate and ignored. The customer's $287.63
   Junior sat in the queue worth nothing. */
const n6 = 'ZZ Web Sparse First ' + stamp;
const addr6 = stamp + ' Sparse St';
const ph6 = '(555) 705-' + String(stamp).slice(-4);
await send(websiteRow({ 'Customer Name': n6, 'Phone': ph6, 'Delivery Address': addr6,
  'Line Items': '', 'Subtotal': '', 'Total': '', 'Stacking': 'no',
  'Email': '', 'Stack Location': '', 'Payment Pref': '' }));
const sparseOnly = await findOrder(n6);
ok('the sparse row creates the order', !!sparseOnly);
eq('with no package yet, honestly', sparseOnly && sparseOnly.package, null);

await send(websiteRow({ 'Customer Name': n6, 'Phone': ph6, 'Delivery Address': addr6,
  'Line Items': '1x Junior \u2014 one', 'Stacking': 'no',
  'Subtotal': dollars(PRICE.JUNIOR), 'Discount': dollars(PRICE.JUNIOR - dumped(PRICE.JUNIOR)),
  'Total': dollars(dumped(PRICE.JUNIOR)) }));
const filled = await findOrder(n6);
eq('still exactly one delivery',
   (await call('/api/operator/orders')).data.orders.filter((o) => o.customer_name === n6).length, 1);
eq('the complete row fills the package in', filled && filled.package, 'JUNIOR');
eq('and the price arrives with it', filled && filled.amount_due_cents, dumped(PRICE.JUNIOR));

console.log('\n== but a second row can never overwrite what is already there ==');
const n7 = 'ZZ Web No Clobber ' + stamp;
const addr7 = stamp + ' Keep Rd';
const ph7 = '(555) 706-' + String(stamp).slice(-4);
await send(websiteRow({ 'Customer Name': n7, 'Phone': ph7, 'Delivery Address': addr7,
  'Line Items': '1x Junior \u2014 one', 'Stacking': 'Stack neatly (included)',
  'Subtotal': dollars(PRICE.JUNIOR), 'Discount': '$0', 'Total': dollars(PRICE.JUNIOR),
  'Order Notes': 'The first note, which is the real one.' }));
const first7 = await findOrder(n7);
eq('the first row sets the package', first7 && first7.package, 'JUNIOR');
await send(websiteRow({ 'Customer Name': n7, 'Phone': ph7, 'Delivery Address': addr7,
  'Line Items': '1x Freshman \u2014 one', 'Stacking': 'no',
  'Subtotal': dollars(PRICE.FRESHMAN), 'Discount': '$0', 'Total': dollars(PRICE.FRESHMAN),
  'Order Notes': 'A different note that must not replace the first.' }));
const after7 = await findOrder(n7);
eq('a later row does NOT change the package', after7 && after7.package, 'JUNIOR');
eq('nor the service', after7 && after7.service, 'STACKED');
ok('nor the notes the customer already gave',
   after7 && String(after7.notes || '').includes('the real one'), after7 && after7.notes);
eq('and the price is still the first order\u2019s', after7 && after7.amount_due_cents, PRICE.JUNIOR);

console.log('\n== a mixed order still gets both lines when the sparse row wins ==');
/* Live on 2026-08-29: a real Junior + Sophomore arrived priced correctly at
   $404 and with NO item lines, because the sparse row created the order and the
   row that knew there were two packages was a duplicate by the time it landed.
   The Operator would have shown one package beside a total for two. */
const n10 = 'ZZ Web Mixed Sparse ' + stamp;
const addr10 = stamp + ' Mixed Sparse Ct';
const ph10 = '(555) 709-' + String(stamp).slice(-4);
const mixed10 = PRICE.JUNIOR + PRICE.SOPHOMORE;
await send(websiteRow({ 'Customer Name': n10, 'Phone': ph10, 'Delivery Address': addr10,
  'Line Items': '', 'Subtotal': '', 'Total': '', 'Stacking': 'no', 'Email': '',
  'Stack Location': '', 'Payment Pref': '' }));
await send(websiteRow({ 'Customer Name': n10, 'Phone': ph10, 'Delivery Address': addr10,
  'Line Items': '1x Junior \u2014 a, 1x Sophomore \u2014 b',
  'Subtotal': dollars(mixed10), 'Discount': '$0', 'Total': dollars(mixed10),
  'Stacking': 'Stack neatly (included)' }));
const o10 = await findOrder(n10);
eq('one delivery',
   (await call('/api/operator/orders')).data.orders.filter((o) => o.customer_name === n10).length, 1);
const d10 = o10 ? await call('/api/operator/orders/' + o10.id) : { data: {} };
const items10 = (d10.data && d10.data.items) || [];
eq('BOTH lines are on the order', items10.length, 2);
eq('and the total matches them', o10 && o10.amount_due_cents, mixed10);

console.log('\n== but corrected lines are never overwritten by a replay ==');
const beforeItems = items10.map((i) => i.package + 'x' + i.quantity).sort().join(',');
await send(websiteRow({ 'Customer Name': n10, 'Phone': ph10, 'Delivery Address': addr10,
  'Line Items': '3x Freshman \u2014 z', 'Subtotal': dollars(3 * PRICE.FRESHMAN),
  'Discount': '$0', 'Total': dollars(3 * PRICE.FRESHMAN) }));
const d10b = o10 ? await call('/api/operator/orders/' + o10.id) : { data: {} };
const after10 = ((d10b.data && d10b.data.items) || []).map((i) => i.package + 'x' + i.quantity).sort().join(',');
eq('the lines on file are unchanged', after10, beforeItems);

console.log('\n== a partial row cannot set the service, and cannot skew the price ==');
/* Live on 2026-08-29: a Sophomore ordered STACKED arrived marked DUMPED,
   because the sparse companion row carries "Stacking: no" regardless of what
   the customer chose, and it won the race. The order then showed a dumped
   service next to a stacked price — one submission disagreeing with itself. */
const n8 = 'ZZ Web Partial Service ' + stamp;
const addr8 = stamp + ' Partial Pl';
const ph8 = '(555) 707-' + String(stamp).slice(-4);
await send(websiteRow({ 'Customer Name': n8, 'Phone': ph8, 'Delivery Address': addr8,
  'Line Items': '', 'Subtotal': '', 'Total': '', 'Stacking': 'no',
  'Email': '', 'Stack Location': '', 'Payment Pref': '' }));
const partial8 = await findOrder(n8);
ok('the partial row still creates the order', !!partial8);
/* Owner 2026-10-16: every order with no stated service is STACKED by default. The sparse row's "no" is
   still not the customer's answer (not DUMPED); its STACKED is the default, remembered as one (0104). */
eq('but it does NOT get to say how to deliver: its "no" is ignored, STACKED by default', partial8 && partial8.service, 'STACKED');
eq('  remembered as a default, not an answer', partial8 && partial8.service_defaulted, 1);
ok('while the customer and address it does know are kept',
   partial8 && String(partial8.address || '').includes('Partial Pl'), partial8 && partial8.address);

await send(websiteRow({ 'Customer Name': n8, 'Phone': ph8, 'Delivery Address': addr8,
  'Line Items': '1x Sophomore \u2014 one', 'Stacking': 'Stack neatly (included)',
  'Subtotal': dollars(PRICE.SOPHOMORE), 'Discount': '$0',
  'Total': dollars(PRICE.SOPHOMORE) }));
const done8 = await findOrder(n8);
eq('the complete row supplies the service', done8 && done8.service, 'STACKED');
eq('the package', done8 && done8.package, 'SOPHOMORE');
eq('and a price that agrees with that service', done8 && done8.amount_due_cents, PRICE.SOPHOMORE);

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
