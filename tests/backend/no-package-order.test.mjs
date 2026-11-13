/* AN ORDER THAT CAME THROUGH WITH NO PACKAGE (intake-no-package-1, 2026-10-12)
 *
 * The real case: a website order (sheet row 182) arrived with a date, a time window, a stacking note,
 * a payment preference and NO Line Items, Subtotal, Discount, Total or Has Custom. The website writes
 * every submission twice (a complete row and a sparse "edge" row); here only the sparse one ever came.
 * HSF held an order with package, service and amount all null and said only "Acknowledge Raymond"
 * with a thank-you text for an order nobody could name.
 *
 * WHAT THIS HOLDS:
 *   - intake handles a blank Line Items row without crashing, and keeps everything else it said;
 *   - the order is NOT a normal order: ORDERS says NO PACKAGE CHOSEN, the planner does not treat it as
 *     a plan candidate;
 *   - TODAY carries ONE card, for Lyle only, "Raymond's order has no package. Ask what he wants.", with a
 *     ready text in the canonical salutation (no em dash, never "stacked"), signed as the person signed in;
 *   - NO plain thank-you for it: no acknowledgment card, no acknowledgment obligation, and the
 *     acknowledge endpoint refuses to record one (ALREADY HANDLED, a real call, still can);
 *   - a note that says fill / bins / rack / space may SUGGEST Fill My Space and never sets it;
 *   - the website's complete twin arriving later fills the lines in and no card ever shows;
 *   - fixing the order is the existing order edit (a package, or the custom line), and the card clears.
 *
 * Synthetic customers, 555-01xx phones, invented streets.
 *     node tests/backend/no-package-order.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { MAPPED_TYPES, isMapped } from '../../functions/_lib/task-ownership.mjs';
import { noPackageText, noPackageSummary, fillHint, hasNoPackage } from '../../functions/_lib/no-package.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : '')); }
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

/* ---------------------------------------------------------------- pure rules (no server needed) */
console.log('\n== the rules, on their own ==');
ok('a blank package is no package; a package or CUSTOM is not', hasNoPackage({ package: '' }) && hasNoPackage({ package: null }) &&
   !hasNoPackage({}) && !hasNoPackage({ customer_name: 'x' }) && !hasNoPackage({ package: 'JUNIOR' }) && !hasNoPackage({ package: 'CUSTOM' }) && !hasNoPackage({ package: 'MIXED' }));
ok('fill / bins / rack / space in the customer\'s note is a HINT', fillHint({ placement_access: 'fill up the fireplace storage bins' }) &&
   fillHint({ notes: 'just fill my rack please' }) && fillHint({ notes: 'the space under the deck' }) &&
   !fillHint({ notes: 'Gate code 4444, park by the barn' }) && !fillHint({}));
const WILLINGHAM = { customer_name: 'Raymond Willingham', title: null };
eq('the card line', noPackageSummary(WILLINGHAM), 'Raymond’s order has no package. Ask what he wants.');
eq('  she, when the title or first name says so', noPackageSummary({ customer_name: 'Nancy Rick' }), 'Nancy’s order has no package. Ask what she wants.');
eq('  they, when the name does not say', noPackageSummary({ customer_name: 'Pat Lee' }), 'Pat’s order has no package. Ask what they want.');
const LYLE_ACTOR = { identity: 'OPERATOR' };
eq('the ready text, word for word, signed as Lyle', noPackageText(WILLINGHAM, LYLE_ACTOR),
   'Hi Mr. Willingham, this is Bray with High School Firewood. Thank you so much for your order! It came through without a package selected. ' +
   'Would you like us to fill your space (we price it by what fits) or a specific size like a Junior? Thanks again!');
const bray = noPackageText(WILLINGHAM, { identity: 'BRAY' });
ok('  signed as Bray when Bray sends it', /this is Bray with High School Firewood\./.test(bray), bray);
const hinted = noPackageText({ ...WILLINGHAM, placement_access: 'fill up the fireplace storage bins' }, LYLE_ACTOR);
ok('  a fill hint puts Fill My Space first and still offers a size', /may want us to fill your space/.test(hinted) && /specific size like a Junior/.test(hinted), hinted);
for (const t of [noPackageText(WILLINGHAM, LYLE_ACTOR), bray, hinted, noPackageText({ customer_name: 'Nancy Rick' }, null)]) {
  ok('  no em dash, never "stacked" or "stack"', !/—/.test(t) && !/stack/i.test(t), t);
}
eq('  no usable name, no text', noPackageText({ customer_name: '' }, LYLE_ACTOR), null);
ok('the card type is mapped to an owner (a test walks the vocabulary)', isMapped('OBLIGATION_NO_PACKAGE') && MAPPED_TYPES.includes('OBLIGATION_NO_PACKAGE'));

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN (server part) - no dev server on ' + API);
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

/* ---------------------------------------------------------------- the server part */
const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 9577, count: 1 });
const SHEET = 'zz-nopkg-' + stamp;
let row = (1700 + (Number(stamp) % 1000)) * 10000 + 7700 + Number(stamp.slice(-3));
const LYLE = (await req('/api/operator/enroll', { body: { identity: 'OPERATOR', label: 'ZZ NoPkg Lyle ' + stamp, admin_secret: OP } })).data.device_token;
const BRAYT = (await req('/api/operator/enroll', { body: { identity: 'BRAY', label: 'ZZ NoPkg Bray ' + stamp, admin_secret: OP } })).data.device_token;
ok('Lyle and Bray each have their own phone', !!LYLE && !!BRAYT);

/* The live sparse ("edge") row, field for field as sheet row 182 reads: no Line Items, no totals. */
const SPARSE = (name, i, extra = {}) => ({
  'Submitted At': '2026-10-12 08:05:10', 'Status': 'New', 'Customer Name': name,
  'Phone': '(555) 013-' + String(2000 + i), 'Email': '',
  'Delivery Address': (800 + i) + ' Zznopkg Hollow Rd, Cumming 30040',
  'Preferred Date': DAY, 'Time Window': '08:00–18:00', 'Stacking': 'no',
  'Stack Location': 'Gate Code #4444. Park by the barn. Please fill up the fireplace storage bins and anything left over goes under the deck.',
  'Access Notes': '', 'Line Items': '', 'Subtotal': '', 'Discount': '', 'Total': '', 'Has Custom': '',
  'Payment Pref': 'cash', 'Photo Confirm': '', 'Referral Source': '', 'Referred By': '', 'Order Notes': '',
  'UTM Source': '', 'UTM Medium': '', 'UTM Campaign': '', 'First Referrer': '', 'First Landing': '', ...extra });
async function post(values) {
  const r = await req('/api/intake/bridge', { token: BRIDGE, body: { source_id: 'SOURCE_A', spreadsheet_id: SHEET,
    sheet_name: 'Orders', rows: [{ row_number: ++row, values }] } });
  const res = ((r.data && r.data.results) || [])[0] || {};
  return { status: r.status, res, id: res.order_id };
}
const getOrder = async (id) => (await req('/api/operator/orders/' + id)).data;
const listed = async (id) => ((await req('/api/operator/orders?status=ALL')).data.orders || []).find((o) => o.id === id)
  || ((await req('/api/operator/orders')).data.orders || []).find((o) => o.id === id);
/* TODAY with the test-controls override so a fixture order is "old enough"; the default is tested below. */
const today = async (token, settle = 0) => (await req('/api/operator/today?no_package_settle_minutes=' + settle, { token })).data || {};
const cardsFor = (t, id) => (t.needs_you || []).filter((n) => n.obligation_type === 'NO_PACKAGE' && n.entity_id === id);
const ackCardsFor = (t, id) => (t.needs_you || []).filter((n) => /CUSTOMER_MESSAGE_ACK/.test(n.type) && n.order_id === id);

console.log('\n== the live row: blank Line Items, intake does not crash ==');
const NAME = 'Raymond Zznopkg';
const a = await post(SPARSE(NAME, 1));
eq('the bridge takes the row', a.status, 200);
ok('  and makes ONE new order', a.res.decision === 'NEW' && !!a.id, a.res);
const A = await getOrder(a.id);
ok('  with no package and no price (nothing invented)', !A.order.package &&
   (A.order.amount_due_cents === null || A.order.amount_due_cents === undefined), { package: A.order.package, amt: A.order.amount_due_cents });
ok('  and everything else the row said is kept', A.order.requested_date === DAY && /Zznopkg Hollow/.test(A.order.address || '') &&
   /fireplace storage bins/.test(A.order.placement_access || ''), { d: A.order.requested_date, a: A.order.address, p: A.order.placement_access });
/* Owner 2026-10-16 ("Default service STACKED always; driver/Lyle can switch to dumped"), release C 220e1bd0:
   every new order with no stated service is written STACKED and remembered as a default (0104). The sparse
   row's bare "Stacking: no" is still not the customer's answer: not DUMPED, only the default. */
ok('  the bare "Stacking: no" of a sparse row did not decide a service: STACKED by default, remembered as one',
   A.order.service === 'STACKED' && Number(A.order.service_defaulted) === 1,
   { service: A.order.service, service_defaulted: A.order.service_defaulted });
const noKey = await post(SPARSE('Raymond Zznopkgb', 2, {}));
const missingCol = { ...SPARSE('Pat Zznopkgc', 3) }; delete missingCol['Line Items']; delete missingCol['Subtotal']; delete missingCol['Total'];
const c = await post(missingCol);
eq('a row with the Line Items column missing altogether also imports', c.status, 200);
ok('  as a new order', c.res.decision === 'NEW', c.res);

console.log('\n== ORDERS: not a normal order ==');
eq('the order sheet says so', A.no_package, true);
eq('  in these words', A.no_package_words, 'NO PACKAGE CHOSEN');
eq('  and carries the fill hint (a suggestion for a person)', A.no_package_fill_hint, true);
const L = await listed(a.id);
eq('the ORDERS list says so too', L && L.no_package, true);
ok('  nothing set from the hint: no package, no fill mode', !A.order.package && !A.order.fill_mode, { p: A.order.package, f: A.order.fill_mode });
const plan = await req('/api/operator/plan?date=' + DAY);
const cats = (plan.data && plan.data.eligibility && plan.data.eligibility.categories) || {};
const inBucket = (b, id) => (cats[b] || []).some((e) => e.order_id === id);
ok('the planner does not treat it as a plan candidate: NEEDS_SOURCE_REVIEW, not READY_FOR_THIS_DATE',
   inBucket('NEEDS_SOURCE_REVIEW', a.id) && !inBucket('READY_FOR_THIS_DATE', a.id),
   Object.fromEntries(Object.entries(cats).map(([k, v]) => [k, v.map((e) => e.customer_name)])));
ok('  and the action says NO PACKAGE CHOSEN', ((cats.NEEDS_SOURCE_REVIEW || []).find((e) => e.order_id === a.id) || {}).action
   && /NO PACKAGE CHOSEN/.test(cats.NEEDS_SOURCE_REVIEW.find((e) => e.order_id === a.id).action));

console.log('\n== TODAY: one card, for Lyle ==');
const fresh = await req('/api/operator/today', { token: LYLE });
eq('a brand-new order raises no card yet (the website\'s complete twin has minutes to land)', cardsFor(fresh.data || {}, a.id).length, 0);
const tj = await today(LYLE);
const cards = cardsFor(tj, a.id);
eq('after the settle window: exactly one card', cards.length, 1);
const card = cards[0] || {};
eq('  its line', card.title, 'Raymond’s order has no package. Ask what he wants.');
ok('  it is a decision, not a toast: HARD severity', card.severity === 'HARD', card.severity);
ok('  Lyle owns it', (card.owner || card.owned_by || card.ownership && card.ownership.owner) !== 'BRAY', { owner: card.owner, o2: card.ownership });
ok('  it carries the ready text, signed as Lyle, in the canonical salutation',
   card.body_text === 'Hi Mr. Zznopkg, this is Bray with High School Firewood. Thank you so much for your order! It came through without a package selected. ' +
   'It sounds like you may want us to fill your space (we price it by what fits). Is that right, or would you rather have a specific size like a Junior? Thanks again!', card.body_text);
ok('  the text: no em dash, never "stacked"', !/—/.test(card.body_text) && !/stack/i.test(card.body_text));
ok('  it suggests Fill My Space (the note says bins) but SETS nothing', /Fill My Space may be what they want/.test(card.detail || '') &&
   card.fill_hint === true, card.detail);
ok('  the number is on the card for Messages', /555/.test(card.phone || '') && card.phone_ok === true, card.phone);
const tb = await today(BRAYT);
eq('Bray does not carry it (it is Lyle\'s)', cardsFor(tb, a.id).length, 0);
eq('one card per order, however often TODAY is read', cardsFor(await today(LYLE), a.id).length, 1);
const refetched = await getOrder(a.id);
ok('reading TODAY set nothing on the order', !refetched.order.package && !refetched.order.fill_mode);

console.log('\n== no plain thank-you ==');
eq('TODAY has no acknowledgment card for it', ackCardsFor(tj, a.id).length, 0);
const due = (await req('/api/operator/messages-due')).data || {};
const dueFor = ((due.messages || due.due || []).filter((m) => m.order_id === a.id));
eq('messages-due owes no acknowledgment for it', dueFor.length, 0);
const prev = await req('/api/operator/orders/' + a.id + '/acknowledge', { body: { preview: true } });
ok('the acknowledgment preview offers no text and no send action', prev.status === 200 && (prev.data.card.variants || []).length === 0 &&
   !prev.data.card.action && prev.data.card.blocked_reason === 'NO PACKAGE CHOSEN' && !prev.data.suggested_text, prev.data);
const sent = await req('/api/operator/orders/' + a.id + '/acknowledge', { body: { confirm_sent: true, body_text: 'Thanks for your order!' } });
ok('recording a plain "thanks" as sent is refused', sent.status === 400 && sent.data && sent.data.error && sent.data.error.no_package === true, sent);
const sent2 = await req('/api/operator/messages-due', { body: { order_id: a.id, type: 'ACK_SENT', body_text: 'Thanks for your order!' } });
ok('  by the other door too', sent2.status === 400 || sent2.status === 404 || sent2.status === 422, sent2.status);
ok('  and the order is still NEW, nothing recorded', (await getOrder(a.id)).order.order_status === 'NEW');
const openObl = (await req('/api/operator/obligations')).data;
const ackObl = ((openObl && (openObl.obligations || openObl.open)) || []).filter((o) => o.type === 'ACKNOWLEDGE' && o.entity_id === a.id);
eq('no ACKNOWLEDGE obligation was raised for it', ackObl.length, 0);

console.log('\n== fixing it: the ordinary order edit, and the card clears ==');
async function sheetSave(id, items, change = {}) {
  const got = await getOrder(id);
  const o = got.order;
  return req('/api/operator/orders/' + id, { method: 'PATCH', body: {
    expected_revision: o.revision, items,
    customer_name: o.customer_name, phone: o.phone, email: o.email || null, address: o.address,
    requested_date: o.requested_date, planned_date: o.planned_date || null, service: o.service || 'STACKED',
    time_window: o.time_commitment || o.time_window || null, time_commitment: o.time_commitment || o.time_window || null,
    expected_home: o.expected_home || null, placement_access: o.placement_access || null,
    review_status: o.review_status || null, payment_preference: o.payment_preference || null,
    preferred_driver_id: null, amount_override_cents: null, amount_override_reason: null,
    notes: o.notes || null, order_status: o.order_status || null, ...change } });
}
const fix = await sheetSave(a.id, [{ package: 'JUNIOR', quantity: 1 }]);
eq('the edit is accepted', fix.status, 200);
const after = await getOrder(a.id);
eq('the order now has a package', after.order.package, 'JUNIOR');
eq('  and is no longer NO PACKAGE CHOSEN', after.no_package, false);
eq('the Lyle card is gone', cardsFor(await today(LYLE), a.id).length, 0);
const cats2 = ((await req('/api/operator/plan?date=' + DAY)).data.eligibility || {}).categories || {};
ok('the order is a plan candidate now', (cats2.READY_FOR_THIS_DATE || []).some((e) => e.order_id === a.id) &&
   !(cats2.NEEDS_SOURCE_REVIEW || []).some((e) => e.order_id === a.id));
/* Read per order, not from TODAY: TODAY cuts its list at 40, and in a long run earlier suites' cards can
   push this one past the cut (state-dependent, not a product fault). The preview is the same domain answer. */
const prev2 = await req('/api/operator/orders/' + a.id + '/acknowledge', { body: { preview: true } });
const vs2 = (prev2.data && prev2.data.card && prev2.data.card.variants) || [];
ok('the normal acknowledgment is owed now (it has something to acknowledge)', prev2.status === 200 && vs2.length > 0, [prev2.status, vs2.length]);
ok('  with the normal text (the one confirmation: thanks at both ends, the package named; owner 2026-10-12)', vs2.some((v) => /Thank you so much for your order of a Junior!/.test(v.text || '') && /Thanks again for choosing High School Firewood!$/.test(v.text || '')), vs2.map((v) => v.text));

console.log('\n== the custom line (fill my space) is a package too ==');
const b = await post(SPARSE('Nancy Zznopkgd', 4));
ok('another bare order', b.res.decision === 'NEW', b.res);
eq('  it has a card', cardsFor(await today(LYLE), b.id).length, 1);
const fixB = await sheetSave(b.id, [{ package: 'CUSTOM', quantity: 1, custom_pieces: null }]);
eq('adding the custom line (fill my space, not counted yet) is accepted', fixB.status, 200);
eq('  the card clears', cardsFor(await today(LYLE), b.id).length, 0);
eq('  and the order is no longer NO PACKAGE CHOSEN', (await getOrder(b.id)).no_package, false);

console.log('\n== the website\'s complete twin ==');
const sparseT = await post(SPARSE('Kris Zznopkge', 5, { 'Stack Location': 'In the backyard in the rack' }));
const full = await post(SPARSE('Kris Zznopkge', 5, { 'Stacking': 'Stack neatly (included)', 'Time Window': '08:00 to 18:00',
  'Stack Location': '(n/a)', 'Line Items': '1x Junior — $295', 'Subtotal': '$295', 'Discount': '$0', 'Total': '$295', 'Has Custom': 'No' }));
ok('the sparse row, then its complete twin: ONE order', sparseT.id && sparseT.id === full.id, [sparseT.res, full.res]);
const T = await getOrder(sparseT.id);
ok('  the lines were filled in by the twin', T.order.package === 'JUNIOR' && T.no_package === false, { p: T.order.package, np: T.no_package });
eq('  and no card was ever needed', cardsFor(await today(LYLE), sparseT.id).length, 0);

console.log('\n== an order that is finished or archived raises nothing ==');
const d = await post(SPARSE('Mark Zznopkgf', 6));
eq('another bare order has a card', cardsFor(await today(LYLE), d.id).length, 1);
const arch = await req('/api/operator/orders/' + d.id + '/archive', { body: { reason: 'ZZ test: no package order archived' } });
ok('archiving it is accepted', arch.status === 200, arch);
eq('  its card is closed', cardsFor(await today(LYLE), d.id).length, 0);

console.log('\n== no usable phone: the card says so instead of a text ==');
const e = await post(SPARSE('Pat Zznopkgg', 7, { 'Phone': '' }));
const ce = cardsFor(await today(LYLE), e.id)[0] || {};
ok('the card is there, with no text and an honest next step', !!ce.title && !ce.body_text && /phone/i.test(ce.recommended_action || ''), ce);

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
