/* THE OLD ORDER FORM, READ BY ITS REAL QUESTIONS (old-sheet-intake-1, owner 2026-10-16).
 *
 * Owner: "new orders have come through this (our old sheet for our old website which doesn't exist) instead of our
 * normal sheet. Fix this so it comes through and we get the notification from it. I know the questions on the sheet
 * are different."
 *
 * The old Google Form still takes orders and still writes "Old Order to Check" / "Form Responses 1", which the bridge
 * already polls as SOURCE_B. Its rows reached the app, but empty-handed: the form asks "Your order", and no intake
 * needle matched it, while the needle 'package' matched the ADD-ON question ("Would you like to add any additional
 * firewood packages to your order?"), so a customer who answered "No" there arrived with "No" as the package. With no
 * package the order gets the NO PACKAGE CHOSEN card instead of the New order card and feed event, and the referral
 * and the customer's question were dropped on the floor. On 10/14 and 10/16 two real orders arrived this way and
 * Lyle filled them in by hand.
 *
 * The fixture uses the old sheet's REAL header row, character for character (curly apostrophe, trailing spaces, the
 * four blank-header columns the bridge sends as colN), with invented customers. The earlier SOURCE_B fixtures invented
 * their own headers ("What is your name?", "Which package?"), which is how this went unseen.
 *
 * Against the real schema in memory, calling the real bridge handler, TODAY and the event sync:
 *   1. a current-form row: package, price and lines from "Your order"; the add-on "No" is not a package
 *   2. what does not map lands in the notes: referral, the customer's question, an add-on request (never priced)
 *   3. the dates: a first-preference "Month D" becomes the ISO requested date; a question that mentions a "delivery
 *      date" is not a date; the second choice goes to the notes; no date column is read as a time window
 *   4. THE NOTIFICATION: the order raises the same ACKNOWLEDGE obligation and NEW_ORDER feed event a website order
 *      does, and no NO_PACKAGE card
 *   5. dedup and row keys unchanged: the same row again is ALREADY_HAVE_IT; the same customer on the website sheet is
 *      one order; the website sheet's notes are untouched by the SOURCE_B-only note rule
 *
 *   node tests/backend/old-sheet-intake.test.mjs
 */
import { freshDb } from './_memory-db.mjs';
import { onRequestPost as bridgePost } from '../../functions/api/intake/bridge.js';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { deriveObligations } from '../../functions/_lib/obligations.mjs';
import { syncOperatorEvents } from '../../functions/_lib/operator-events.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* No network: nothing here may reach Google, a map or a phone. */
const realFetch = globalThis.fetch;
globalThis.fetch = async () => ({ status: 503, ok: false, json: async () => ({}), text: async () => '' });
process.on('exit', () => { globalThis.fetch = realFetch; });

const SECRET = 'zz-bridge-secret-for-tests';
const SHEET_B = 'zz-old-order-to-check';
const SHEET_A = 'zz-website-orders';

/* The real header row of "Old Order to Check" / "Form Responses 1", in sheet order. Blank headers are sent by the
   Apps Script as 'col' + (column number). */
const H = {
  ts: 'Timestamp',
  email: 'Email Address',
  c3: 'col3',
  address: 'Address: (Please include street and town)',
  phone: 'Phone number:',
  howMuch: 'Please select how much firewood and if you want it stacked.',
  first2024: 'Please select your 1st choice for delivery.',
  second2024: 'Please select your 2nd choice for delivery.',
  name: 'First and Last Name',
  order: 'Your order',
  whyNot: 'If you didn’t place an order today, would you be willing to share why?',
  questions: 'Do you have any questions or concerns we can help with or would you prefer a delivery date that is not listed above?',
  addOn: 'Would you like to add any additional firewood packages to your order? If so, please list the package name(s) and how many of each you\'d like to add.',
  c14: 'col14',
  firstPref: 'Please choose your first preference for delivery date. If one of the below dates does not work and you need delivery on a different date, please let us know in the comment section at the bottom of this page. ',
  secondPrefA: 'Please choose your preference for delivery (Second Choice)',
  secondPref: 'Please choose your second preference for delivery (Second Choice)  If one of the below dates does not work and you need delivery on a different date, please let us know in the comment section at the bottom of this page. ',
  referred: 'Who were you referred by?',
  c19: 'col19',
  c20: 'col20',
  option1: 'Option 1',
  senior: 'Senior Package'
};
/* A whole row as the bridge sends it: every header present, unanswered ones blank. */
const oldRow = (answers) => Object.fromEntries(Object.entries(H).map(([k, header]) => [header, answers[k] === undefined ? '' : answers[k]]));

function world() {
  const { raw, db } = freshDb();
  const env = { HSF_DB: db, HSF_BRIDGE_SECRET: SECRET, HSF_OPERATOR_TOKEN: 't', HSF_TEST_CONTROLS: '1' };
  const jobs = [];
  const post = async (sourceId, spreadsheetId, sheetName, rows) => {
    const res = await bridgePost({ request: new Request('https://x/api/intake/bridge', { method: 'POST',
      headers: { Authorization: 'Bearer ' + SECRET, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_id: sourceId, spreadsheet_id: spreadsheetId, sheet_name: sheetName, rows }) }),
      env, params: {}, waitUntil: (p) => { jobs.push(p); } });
    const data = await res.json().catch(() => null);
    await Promise.allSettled(jobs.splice(0));
    return { status: res.status, data };
  };
  const fromOldForm = (row_number, answers) => post('SOURCE_B', SHEET_B, 'Form Responses 1', [{ row_number, values: oldRow(answers) }]);
  const fromWebsite = (row_number, values) => post('SOURCE_A', SHEET_A, 'Orders', [{ row_number, values }]);
  const order = (id) => raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  const items = (id) => raw.prepare('SELECT package, quantity FROM order_items WHERE order_id = ? ORDER BY seq').all(id)
    .map((r) => ({ package: r.package, quantity: r.quantity }));
  const today = async () => {
    const res = await todayGet({ request: new Request('https://x/api/operator/today', { headers: { Authorization: 'Bearer t' } }),
      env, params: {}, waitUntil: (p) => { jobs.push(p); } });
    await Promise.allSettled(jobs.splice(0));
    return res.status;
  };
  return { raw, db, env, post, fromOldForm, fromWebsite, order, items, today };
}

/* ======================================================================== 1. the current form's row */
console.log('\n== 1. a row from the old form as it is filled in today ==');
const w = world();
const r1 = await w.fromOldForm(336, {
  ts: '2026-10-14', email: 'zz.parkfield@example.test', address: '101 Zzfixture Way, Cumming, GA 30040',
  phone: '5550100336', name: 'Zed Parkfield', order: 'Sophomore', addOn: 'No', referred: 'NA'
});
eq('the bridge takes the row', r1.status, 200);
const res1 = ((r1.data && r1.data.results) || [])[0] || {};
eq('and makes one new order', res1.decision, 'NEW');
const o1 = res1.order_id ? w.order(res1.order_id) : null;
ok('the order exists', !!o1);
eq('the package is what "Your order" says', o1 && o1.package, 'SOPHOMORE');
eq('one Sophomore line', o1 ? w.items(o1.id) : null, [{ package: 'SOPHOMORE', quantity: 1 }]);
eq('priced by HSF ($109)', o1 && o1.amount_due_cents, 10900);
ok('the add-on answer "No" is nowhere in the order', o1 && !/\bNo\b/.test(String(o1.notes || '')) && o1.package !== 'NO', o1 && o1.notes);
ok('a referral of "NA" is not a referral', o1 && !/referred/i.test(String(o1.notes || '')), o1 && o1.notes);
eq('name, phone, address, email all arrived', o1 && [!!o1.customer_name, !!o1.phone, !!o1.address, !!o1.email], [true, true, true, true]);
eq('no date asked, none invented', o1 && o1.requested_date, null);
eq('no time window invented', o1 && o1.time_window, null);
const raw1 = w.raw.prepare(`SELECT source_label, review_flag FROM raw_order_sources WHERE sheet_name = 'Form Responses 1' AND row_number = 336`).get();
eq('the raw row is labelled the backup form and not flagged', raw1 && [raw1.source_label, raw1.review_flag], ['BACKUP FORM', 0]);

/* ======================================================================== 2. what does not map goes to the notes */
console.log('\n== 2. referral, question and add-on request reach the notes ==');
const r2 = await w.fromOldForm(337, {
  ts: '2026-10-16', email: 'zz.quill@example.test', address: '202 Zzfixture Ct, Cumming, GA 30041',
  phone: '5550100337', name: 'Ada Quillfeather', order: 'Junior', referred: 'Bray',
  questions: 'Can you put it by the side gate? Also is a Sunday possible?',
  addOn: '2 Freshman bundles please'
});
const o2 = w.order(((r2.data.results || [])[0] || {}).order_id);
ok('the order exists', !!o2);
eq('Junior', o2 && o2.package, 'JUNIOR');
eq('one Junior line, the add-on is NOT priced in', o2 ? w.items(o2.id) : null, [{ package: 'JUNIOR', quantity: 1 }]);
eq('$295', o2 && o2.amount_due_cents, 29500);
const n2 = String((o2 && o2.notes) || '');
ok('the referral is in the notes', /Referred by: Bray/.test(n2), n2);
ok('the customer’s question is in the notes', /Can you put it by the side gate\? Also is a Sunday possible\?/.test(n2), n2);
ok('the add-on request is in the notes, marked not priced', /Add-on packages \(not priced\): 2 Freshman bundles please/.test(n2), n2);
eq('the question was NOT read as a requested date', o2 && o2.requested_date, null);

/* ======================================================================== 3. dates */
console.log('\n== 3. the delivery-date questions ==');
const r3 = await w.fromOldForm(338, {
  ts: '2026-10-16', email: '', address: '303 Zzfixture Ln, Cumming, GA 30028', phone: '5550100338', name: 'Bo Datesworth',
  order: 'Senior', firstPref: 'October 25', secondPref: 'November 1',
  questions: 'Would prefer a delivery date in the morning'
});
const o3 = w.order(((r3.data.results || [])[0] || {}).order_id);
eq('the first preference becomes the ISO requested date', o3 && o3.requested_date, '2026-10-25');
eq('no date column is read as a time window', o3 && o3.time_window, null);
const n3 = String((o3 && o3.notes) || '');
ok('the second choice is in the notes', /Second choice: November 1/.test(n3), n3);
ok('the question is in the notes', /Would prefer a delivery date in the morning/.test(n3), n3);
eq('Senior', o3 && o3.package, 'SENIOR');

const r4 = await w.fromOldForm(339, {
  ts: '2026-12-20', address: '404 Zzfixture Rd, Cumming, GA 30028', phone: '5550100339', name: 'Cy Newyear',
  order: 'Freshman', firstPref: 'January 9'
});
const o4 = w.order(((r4.data.results || [])[0] || {}).order_id);
eq('a January date asked in December is next year', o4 && o4.requested_date, '2027-01-09');

const r5 = await w.fromOldForm(340, {
  ts: '2026-10-16', address: '505 Zzfixture Pl, Cumming, GA 30028', phone: '5550100340', name: 'Di Twodates',
  order: 'Junior', firstPref: 'September 25, October 18'
});
const o5 = w.order(((r5.data.results || [])[0] || {}).order_id);
eq('two dates in one answer are not a date', o5 && o5.requested_date, null);
ok('  they are kept in the notes', /First choice: September 25, October 18/.test(String((o5 && o5.notes) || '')), o5 && o5.notes);

/* ======================================================================== 4. the notification */
console.log('\n== 4. the same new-order notification a website order gets ==');
/* Shaped like the real 10/16 row: the add-on question left blank, so before this fix nothing at all was read as the
   package and the order got NO PACKAGE CHOSEN instead of New order. */
const r6 = await w.fromOldForm(341, {
  ts: '2026-10-16', email: 'zz.blank@example.test', address: '606 Zzfixture Ter, Cumming, GA 30040',
  phone: '5550100341', name: 'Flo Blankaddon', order: 'Junior', referred: 'Bray'
});
const o6 = w.order(((r6.data.results || [])[0] || {}).order_id);
eq('row 341 (add-on blank): Junior', o6 && o6.package, 'JUNIOR');
eq('TODAY loads', await w.today(), 200);
const derived = await deriveObligations(w.db, { noPackageSettleMinutes: 0 });
const pend = (derived && (derived.pending || derived.obligations || derived)) || [];
const list = Array.isArray(pend) ? pend : [];
const ackFor = (id) => list.some((p) => p.type === 'ACKNOWLEDGE' && p.entityId === id) ||
  !!w.raw.prepare(`SELECT 1 FROM operator_obligations WHERE type = 'ACKNOWLEDGE' AND entity_id = ?`).get(id);
const noPkgFor = (id) => list.some((p) => p.type === 'NO_PACKAGE' && p.entityId === id) ||
  !!w.raw.prepare(`SELECT 1 FROM operator_obligations WHERE type = 'NO_PACKAGE' AND entity_id = ? AND completed_at IS NULL`).get(id);
for (const [label, o] of [['row 336', o1], ['row 337', o2], ['row 341', o6]]) {
  ok(label + ': an ACKNOWLEDGE (New order) obligation', o && ackFor(o.id));
  ok(label + ': no NO PACKAGE card', o && !noPkgFor(o.id));
}
await syncOperatorEvents(w.db, w.env, { throttle: false });
const ev = (id) => w.raw.prepare(`SELECT event_type FROM operator_events WHERE subject_id = ? AND event_type = 'NEW_ORDER'`).get(id);
ok('row 336: a NEW_ORDER feed event', o1 && !!ev(o1.id));
ok('row 337: a NEW_ORDER feed event', o2 && !!ev(o2.id));
ok('row 341: a NEW_ORDER feed event', o6 && !!ev(o6.id));

/* ======================================================================== 5. dedup and row keys */
console.log('\n== 5. dedup and the row key are unchanged ==');
const again = await w.fromOldForm(337, {
  ts: '2026-10-16', email: 'zz.quill@example.test', address: '202 Zzfixture Ct, Cumming, GA 30041',
  phone: '5550100337', name: 'Ada Quillfeather', order: 'Junior', referred: 'Bray'
});
eq('the same sheet row again is ALREADY_HAVE_IT', ((again.data.results || [])[0] || {}).decision, 'ALREADY_HAVE_IT');
const twin = await w.fromWebsite(9001, {
  'Submitted At': '2026-10-16', 'Status': 'new', 'Customer Name': 'Ada Quillfeather', 'Phone': '(555) 010-0337',
  'Email': 'zz.quill@example.test', 'Delivery Address': '202 Zzfixture Ct, Cumming, GA 30041',
  'Line Items': '1x Junior — $295', 'Subtotal': '$295.00', 'Discount': '$0.00', 'Total': '$295.00',
  'Referred By': 'Somebody', 'Order Notes': ''
});
const tw = (twin.data.results || [])[0] || {};
eq('the same customer on the website sheet is the same order', tw.order_id, o2 && o2.id);
eq('still one order for that customer',
  w.raw.prepare(`SELECT COUNT(*) AS n FROM orders WHERE customer_name = 'Ada Quillfeather'`).get().n, 1);
const web = await w.fromWebsite(9002, {
  'Submitted At': '2026-10-16', 'Status': 'new', 'Customer Name': 'Eve Websiteonly', 'Phone': '(555) 010-0901',
  'Email': '', 'Delivery Address': '901 Zzfixture Dr, Cumming, GA 30040', 'Stacking': 'Stack neatly',
  'Line Items': '1x Junior — $295', 'Subtotal': '$295.00', 'Discount': '$0.00', 'Total': '$295.00',
  'Referral Source': 'Google', 'Referred By': '', 'utm_source': 'google', 'Order Notes': 'Gate is on the left'
});
const ow = w.order(((web.data.results || [])[0] || {}).order_id);
eq('a website row’s notes are exactly its Order Notes (the leftover rule is the old form’s only)', ow && ow.notes, 'Gate is on the left');

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
