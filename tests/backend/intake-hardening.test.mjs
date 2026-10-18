/* INTAKE HARDENING FOR VOLUME (intake-hardening-1, 2026-10-17).
 *
 * An audit of intake found orders that arrive and then quietly lose what the customer said:
 *   2. a second order from the same customer inside the merge window was folded into the first, even a COMPLETED one, and
 *      its new date, quantity and notes were dropped with nothing on any screen (real case 10/17: a re-order's
 *      fill-my-space notes were lost);
 *   3. package text that names no package ("Two juniors please") was stored AS the package: no price, no card, sized by the
 *      planner as half a Junior; and the old form's add-on request lived only in the notes;
 *   5. an order with no day was visible only in the plan screen's "No date yet" list; the confirmation never asked;
 *   4. an address with no town or ZIP was measured to whatever street the map picked, and nobody asked;
 *   8. PATCH {package} on an order with no lines left amount_due_cents NULL.
 *
 * Against the real schema in memory, calling the real bridge, order PATCH, TODAY derivation, messages and waiting box. The
 * old-form rows use the REAL header row of "Old Order to Check" (see old-sheet-intake.test.mjs), with invented customers.
 *
 *   node tests/backend/intake-hardening.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestPost as bridgePost } from '../../functions/api/intake/bridge.js';
import * as orderApi from '../../functions/api/operator/orders/[orderId].js';
import { deriveObligations } from '../../functions/_lib/obligations.mjs';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { importRawOrder } from '../../functions/_lib/orders.mjs';
import { classifyIncoming, addressNeedsTown } from '../../functions/_lib/canonical.mjs';
import { customerMessagesDue } from '../../functions/_lib/messages.mjs';
import { acknowledgmentText, acknowledgmentCopyProblems, ACK_ASK_DAY, ACK_ASK_ADDRESS, ACK_ASK_TIME } from '../../functions/_lib/acknowledgment.mjs';
import { ackContext } from '../../functions/_lib/ack-context.mjs';
import { waitingBox, nudgeText, WAIT_KINDS } from '../../functions/_lib/customer-waits.mjs';
import { noPackageDetail } from '../../functions/_lib/no-package.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* No network: nothing here may reach Google, a map or a phone. */
const realFetch = globalThis.fetch;
globalThis.fetch = async () => ({ status: 503, ok: false, json: async () => ({}), text: async () => '' });
process.on('exit', () => { globalThis.fetch = realFetch; });

const SECRET = 'zz-bridge-secret-for-tests';
const SHEET_A = 'zz-website-orders';
const SHEET_B = 'zz-old-order-to-check';
const LYLE_T = 'hsfo_ih_lyle';
const NOW = new Date().toISOString();
const DAY_MS = 86400000;

/* The real header row of "Old Order to Check" / "Form Responses 1", in sheet order (old-sheet-intake.test.mjs). */
const H = {
  ts: 'Timestamp', email: 'Email Address', c3: 'col3',
  address: 'Address: (Please include street and town)', phone: 'Phone number:',
  howMuch: 'Please select how much firewood and if you want it stacked.',
  first2024: 'Please select your 1st choice for delivery.', second2024: 'Please select your 2nd choice for delivery.',
  name: 'First and Last Name', order: 'Your order',
  whyNot: 'If you didn’t place an order today, would you be willing to share why?',
  questions: 'Do you have any questions or concerns we can help with or would you prefer a delivery date that is not listed above?',
  addOn: 'Would you like to add any additional firewood packages to your order? If so, please list the package name(s) and how many of each you\'d like to add.',
  c14: 'col14',
  firstPref: 'Please choose your first preference for delivery date. If one of the below dates does not work and you need delivery on a different date, please let us know in the comment section at the bottom of this page. ',
  secondPrefA: 'Please choose your preference for delivery (Second Choice)',
  secondPref: 'Please choose your second preference for delivery (Second Choice)  If one of the below dates does not work and you need delivery on a different date, please let us know in the comment section at the bottom of this page. ',
  referred: 'Who were you referred by?', c19: 'col19', c20: 'col20', option1: 'Option 1', senior: 'Senior Package'
};
const oldRow = (answers) => Object.fromEntries(Object.entries(H).map(([k, header]) => [header, answers[k] === undefined ? '' : answers[k]]));
const webRow = (v) => ({
  'Submitted At': '2026-10-17', 'Status': 'new', 'Customer Name': v.name, 'Phone': v.phone, 'Email': '',
  'Delivery Address': v.address, 'Stacking': 'Stack neatly', 'Line Items': v.items, 'Subtotal': '', 'Discount': '', 'Total': '',
  'Preferred Delivery Date': v.date || '', 'Order Notes': v.notes || ''
});

let rowNo = 500;
async function world() {
  const { raw, db } = freshDb();
  ins(raw, 'operator_devices', { id: 'opd_ihj', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE_T), active: 1, created_at: NOW });
  const env = { HSF_DB: db, HSF_BRIDGE_SECRET: SECRET, HSF_OPERATOR_TOKEN: 't', HSF_TEST_CONTROLS: '1' };
  const jobs = [];
  const post = async (sourceId, spreadsheetId, sheetName, values) => {
    const res = await bridgePost({ request: new Request('https://x/api/intake/bridge', { method: 'POST',
      headers: { Authorization: 'Bearer ' + SECRET, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_id: sourceId, spreadsheet_id: spreadsheetId, sheet_name: sheetName, rows: [{ row_number: ++rowNo, values }] }) }),
      env, params: {}, waitUntil: (p) => { jobs.push(p); } });
    const data = await res.json().catch(() => null);
    await Promise.allSettled(jobs.splice(0));
    return ((data && data.results) || [])[0] || {};
  };
  const web = (v) => post('SOURCE_A', SHEET_A, 'Orders', webRow(v));
  const oldForm = (a) => post('SOURCE_B', SHEET_B, 'Form Responses 1', oldRow(a));
  const patch = async (id, body) => {
    const res = await orderApi.onRequestPatch({ request: new Request('https://x/api/operator/orders/' + id, { method: 'PATCH',
      headers: { Authorization: 'Bearer ' + LYLE_T, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      env, params: { orderId: id }, waitUntil: (p) => { jobs.push(p); } });
    const data = await res.json().catch(() => null);
    await Promise.allSettled(jobs.splice(0));
    return { status: res.status, data };
  };
  const order = (id) => raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  const items = (id) => raw.prepare('SELECT package, quantity, custom_pieces FROM order_items WHERE order_id = ? ORDER BY seq').all(id)
    .map((r) => r.package + 'x' + r.quantity + (r.custom_pieces ? '@' + r.custom_pieces : ''));
  const checks = (id) => raw.prepare(`SELECT * FROM operator_obligations WHERE type = 'ORDER_INTAKE_CHECK' AND entity_id = ? AND completed_at IS NULL`).all(id);
  const count = (name) => raw.prepare('SELECT COUNT(*) AS n FROM orders WHERE customer_name = ?').get(name).n;
  /* Stand an order (and its source rows) two days in the past, as a first order placed earlier in the week. */
  const age = (id, days) => {
    const then = new Date(Date.now() - days * DAY_MS).toISOString();
    raw.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run(then, id);
    raw.prepare('UPDATE raw_order_sources SET source_timestamp = ? WHERE canonical_order_id = ?').run(then, id);
  };
  const todayCard = async (id) => {
    const res = await todayGet({ request: new Request('https://x/api/operator/today', { headers: { Authorization: 'Bearer ' + LYLE_T } }),
      env, params: {}, waitUntil: (p) => { jobs.push(p); } });
    const t = (await res.json().catch(() => null)) || {};
    await Promise.allSettled(jobs.splice(0));
    return ((t.needs_you || []).concat(t.needs || [])).find((n) => n.obligation_type === 'ORDER_INTAKE_CHECK' && n.entity_id === id) || null;
  };
  return { raw, db, env, web, oldForm, patch, order, items, checks, count, age, todayCard };
}

/* ======================================================================== 2. a second order is never silently swallowed */
console.log('\n== 2a. a COMPLETED or CANCELED order is never a merge target ==');
{
  const w = await world();
  const first = await w.web({ name: 'Zed Doneberg', phone: '(555) 010-0151', address: '151 Zzfixture Way, Cumming, GA 30040', items: '1x Junior — $295' });
  eq('first order is NEW', first.decision, 'NEW');
  w.raw.prepare(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ?`).run(first.order_id);
  const again = await w.web({ name: 'Zed Doneberg', phone: '(555) 010-0151', address: '151 Zzfixture Way, Cumming, GA 30040', items: '1x Junior — $295',
    notes: 'One more load please' });
  eq('the same customer and package after the first was delivered is a NEW order', again.decision, 'NEW');
  ok('  a different order', again.order_id && again.order_id !== first.order_id);
  eq('  two orders for the customer', w.count('Zed Doneberg'), 2);
  eq('  the delivered order is untouched (no new note folded into history)', w.order(first.order_id).notes, null);
  eq('  the new order keeps its own note', w.order(again.order_id).notes, 'One more load please');

  const c1 = await w.web({ name: 'Cy Cancelton', phone: '(555) 010-0152', address: '152 Zzfixture Way, Cumming, GA 30040', items: '1x Junior — $295' });
  w.raw.prepare(`UPDATE orders SET order_status = 'CANCELED' WHERE id = ?`).run(c1.order_id);
  const c2 = await w.web({ name: 'Cy Cancelton', phone: '(555) 010-0152', address: '152 Zzfixture Way, Cumming, GA 30040', items: 'Custom — Fill the space shown on arrival',
    notes: 'Fill my bins this time' });
  eq('a re-order after a cancel is a NEW order', c2.decision, 'NEW');
  ok('  and keeps the fill-my-space note', /Fill my bins/.test(String(w.order(c2.order_id).notes || '')), w.order(c2.order_id).notes);

  /* The same rule for any caller of the one comparison. */
  const stored = { id: 'o1', phone: '5550100153', customer_name: 'Ann Unit', package: 'JUNIOR', created_at: NOW, order_status: 'COMPLETED' };
  eq('classifyIncoming skips a COMPLETED candidate', classifyIncoming({ phone: '5550100153', customer_name: 'Ann Unit', package: 'JUNIOR', source_timestamp: NOW }, [stored]).decision, 'NEW');
  eq('  and still merges an open one', classifyIncoming({ phone: '5550100153', customer_name: 'Ann Unit', package: 'JUNIOR', source_timestamp: NOW },
    [{ ...stored, order_status: 'NEW' }]).decision, 'DUPLICATE');
  eq('  a row with no status is open, as before', classifyIncoming({ phone: '5550100153', customer_name: 'Ann Unit', package: 'JUNIOR', source_timestamp: NOW },
    [{ ...stored, order_status: undefined }]).decision, 'DUPLICATE');
}

console.log('\n== 2b. a later order folded into an open one keeps what it said and puts a card in front of Lyle ==');
{
  const w = await world();
  const first = await w.web({ name: 'Hal Horvathy', phone: '(555) 010-0161', address: '161 Zzfixture Ct, Cumming, GA 30041', items: '1x Junior — $295',
    date: '2026-10-24', notes: 'Gate code 1234' });
  eq('first order NEW', first.decision, 'NEW');
  w.age(first.order_id, 2);
  const later = await w.web({ name: 'Hal Horvathy', phone: '(555) 010-0161', address: '161 Zzfixture Ct, Cumming, GA 30041', items: '2x Junior — $590',
    date: '2026-10-31', notes: 'Please fill my space on the side porch' });
  eq('two days later, same customer and package: still one order (merge window unchanged)', later.decision, 'DUPLICATE');
  eq('  attached to the first', later.order_id, first.order_id);
  const o = w.order(first.order_id);
  ok('  the old note is kept', /Gate code 1234/.test(String(o.notes)), o.notes);
  ok('  the NEW note is appended, not dropped', /Please fill my space on the side porch/.test(String(o.notes)), o.notes);
  eq('  the date the order was set for is not changed by intake', o.requested_date, '2026-10-24');
  eq('  the lines on file are not changed by intake', w.items(first.order_id), ['JUNIORx1']);
  const card = w.checks(first.order_id);
  eq('  ONE intake check card for the order', card.length, 1);
  const d = String((card[0] && card[0].detail) || '');
  ok('  it says a second order was folded in', /ordered again within 3 days/.test(d), d);
  ok('  it names the new day and the day on file', /Sat 10\/31/.test(d) && /Sat 10\/24/.test(d), d);
  ok('  it names the quantity difference', /2× Junior/.test(d) && /1× Junior/.test(d), d);
  ok('  it quotes the new note', /side porch/.test(d), d);
  eq('  it is HIGH (shown at once)', card[0] && card[0].urgency, 'HIGH');
  w.age(first.order_id, 1);
  const third = await w.web({ name: 'Hal Horvathy', phone: '(555) 010-0161', address: '161 Zzfixture Ct, Cumming, GA 30041', items: '1x Junior — $295',
    notes: 'Actually come after 2pm' });
  eq('a third order a day later attaches too', third.order_id, first.order_id);
  eq('  still one card', w.checks(first.order_id).length, 1);
  ok('  the card gained the third row\'s note', /after 2pm/.test(String(w.checks(first.order_id)[0].detail)), w.checks(first.order_id)[0].detail);
  const tc = await w.todayCard(first.order_id);
  ok('Lyle\'s TODAY shows the card', !!tc);
  eq('  its button opens that order', tc && tc.order_id, first.order_id);
  await deriveObligations(w.db, { noPackageSettleMinutes: 0 });
  eq('TODAY derivation leaves the card open while the order is open', w.checks(first.order_id).length, 1);
  w.raw.prepare(`UPDATE orders SET order_status = 'CANCELED' WHERE id = ?`).run(first.order_id);
  await deriveObligations(w.db, { noPackageSettleMinutes: 0 });
  eq('  and closes it once the order is canceled', w.checks(first.order_id).length, 0);
}

console.log('\n== 2c. the website\'s twin rows (same submission) stay quiet ==');
{
  const w = await world();
  const a = await w.web({ name: 'Tia Twinley', phone: '(555) 010-0171', address: '171 Zzfixture Ln, Cumming, GA 30028', items: '1x Sophomore — $109',
    notes: 'Back of the driveway' });
  const b = await w.web({ name: 'Tia Twinley', phone: '(555) 010-0171', address: '171 Zzfixture Ln, Cumming, GA 30028', items: '',
    notes: 'Back of the driveway' });
  eq('the sparse twin is a DUPLICATE', b.decision, 'DUPLICATE');
  eq('  of the same order', b.order_id, a.order_id);
  eq('  the note is not doubled', w.order(a.order_id).notes, 'Back of the driveway');
  eq('  no intake card for a twin', w.checks(a.order_id).length, 0);
  const c = await w.oldForm({ ts: '2026-10-17', address: '171 Zzfixture Ln, Cumming, GA 30028', phone: '5550100171', name: 'Tia Twinley',
    order: 'Sophomore', questions: 'Is cash ok?' });
  eq('the backup-form twin attaches to the same order', c.order_id, a.order_id);
  ok('  its question is kept on the order (appended)', /Customer asked: Is cash ok\?/.test(String(w.order(a.order_id).notes)), w.order(a.order_id).notes);
  eq('  still no card: same submission, nothing conflicts', w.checks(a.order_id).length, 0);
  const d = await w.web({ name: 'Tia Twinley', phone: '(555) 010-0171', address: '171 Zzfixture Ln, Cumming, GA 30028', items: '2x Sophomore — $218' });
  eq('a same-pass row that DISAGREES on the lines attaches', d.order_id, a.order_id);
  ok('  and does raise the card, because it conflicts', w.checks(a.order_id).length === 1 &&
    /does not match/.test(String(w.checks(a.order_id)[0].detail)), w.checks(a.order_id));
}

/* ======================================================================== 3. package words that name no package */
console.log('\n== 3a. "Two juniors please" is not a package ==');
{
  const w = await world();
  const r = await w.web({ name: 'Wes Wordsworth', phone: '(555) 010-0181', address: '181 Zzfixture Dr, Cumming, GA 30040', items: 'Two juniors please' });
  eq('the order arrives', r.decision, 'NEW');
  const o = w.order(r.order_id);
  eq('  the package is blank, not the sentence', o.package, null);
  eq('  no lines', w.items(r.order_id), []);
  eq('  no invented price', o.amount_due_cents, null);
  ok('  the words are in the notes exactly as typed', /Package as written: "Two juniors please"/.test(String(o.notes)), o.notes);
  await deriveObligations(w.db, { noPackageSettleMinutes: 0 });
  const np = w.raw.prepare(`SELECT * FROM operator_obligations WHERE type = 'NO_PACKAGE' AND entity_id = ? AND completed_at IS NULL`).get(r.order_id);
  ok('  the NO PACKAGE CHOSEN card fires', !!np);
  ok('  and its detail quotes what they wrote', np && /They wrote "Two juniors please"/.test(String(np.detail)), np && np.detail);
  ok('noPackageDetail without the words is unchanged', /came through with no package/.test(noPackageDetail({ notes: 'Gate on left' })));

  const f = await w.oldForm({ ts: '2026-10-17', address: '182 Zzfixture Dr, Cumming, GA 30040', phone: '5550100182', name: 'Opal Oldwords',
    order: 'a couple of the big ones' });
  const of = w.order(f.order_id);
  eq('old form: words in "Your order" that name no package leave it blank', of && of.package, null);
  ok('  and are kept in the notes', /Package as written: "a couple of the big ones"/.test(String(of && of.notes)), of && of.notes);

  /* Every other door: an import that names a package nobody sells. */
  const m = await importRawOrder(w.db, { customer_name: 'Mo Manual', phone: '5550100183', address: '183 Zzfixture Dr, Cumming, GA 30040',
    package: 'two juniors', source_type: 'MANUAL' }, { type: 'OPERATOR', id: 'test' });
  const om = w.order(m.order_id);
  eq('importRawOrder: an unknown package is not stored', om.package, null);
  ok('  its words go to the notes', /Package as written: "two juniors"/.test(String(om.notes)), om.notes);
  const k = await importRawOrder(w.db, { customer_name: 'Kay Known', phone: '5550100184', address: '184 Zzfixture Dr, Cumming, GA 30040',
    package: 'Junior', source_type: 'MANUAL' }, { type: 'OPERATOR', id: 'test' });
  eq('  a real package is untouched and priced', [w.order(k.order_id).package, w.order(k.order_id).amount_due_cents], ['JUNIOR', 29500]);
}

console.log('\n== 3b. the old form\'s add-on request is a card for Lyle ==');
{
  const w = await world();
  const r = await w.oldForm({ ts: '2026-10-17', email: 'zz.add@example.test', address: '191 Zzfixture Pl, Cumming, GA 30041', phone: '5550100191',
    name: 'Ada Addington', order: 'Junior', addOn: '2 Freshman bundles please' });
  const o = w.order(r.order_id);
  eq('the order is a priced Junior, the add-on is NOT priced in', [o.package, o.amount_due_cents, w.items(r.order_id)], ['JUNIOR', 29500, ['JUNIORx1']]);
  ok('  the add-on is still in the notes', /Add-on packages \(not priced\): 2 Freshman bundles please/.test(String(o.notes)), o.notes);
  const card = w.checks(r.order_id);
  eq('  ONE intake card', card.length, 1);
  ok('  it quotes the request and says nothing was added', card[0] && /2 Freshman bundles please/.test(card[0].detail) && /Nothing was priced or added/.test(card[0].detail), card[0]);
  const none = await w.oldForm({ ts: '2026-10-17', address: '192 Zzfixture Pl, Cumming, GA 30041', phone: '5550100192', name: 'Ned Noaddon',
    order: 'Senior', addOn: 'No' });
  eq('an add-on answer of "No" raises nothing', w.checks(none.order_id).length, 0);
}

/* ======================================================================== 5. an order with no day */
console.log('\n== 5. no day: the confirmation asks, and the waiting box holds it ==');
{
  const w = await world();
  const r = await w.web({ name: 'Ray McNodate', phone: '(555) 010-0201', address: '201 Zzfixture Way, Cumming, GA 30040', items: '1x Junior — $295' });
  eq('a website order with no date', w.order(r.order_id).requested_date, null);
  const due = (await customerMessagesDue(w.db, { identity: 'OPERATOR' })).find((m) => m.order_id === r.order_id && m.kind === 'ACKNOWLEDGMENT');
  ok('the confirmation is due for Lyle', !!due);
  eq('  it says the order has no day', due && due.no_day, true);
  const text = String((due && due.suggested_text) || '');
  ok('  the draft asks which day works', text.indexOf(ACK_ASK_DAY) !== -1, text);
  ok('  before the time question, and thanks at both ends', text.indexOf(ACK_ASK_DAY) < text.indexOf(ACK_ASK_TIME) &&
    /^Hi /.test(text) && /Thank you so much for your order/.test(text) && /Thanks again for choosing High School Firewood!$/.test(text), text);
  eq('  the wording passes the confirmation checker', acknowledgmentCopyProblems(text), []);
  const dated = acknowledgmentText({ customer_name: 'Ray McNodate', package: 'JUNIOR', requested_date: '2026-10-24', planned_date: null,
    address: '1 A St, Cumming, GA 30040' });
  ok('an order WITH a day is not asked', dated && dated.indexOf(ACK_ASK_DAY) === -1, dated);
  const partial = acknowledgmentText({ customer_name: 'Ray McNodate', package: 'JUNIOR' });
  ok('a partial row that was never asked for its dates is not asked either', partial && partial.indexOf(ACK_ASK_DAY) === -1, partial);

  /* Lyle sends it (I SENT THIS TEXT records the words). */
  ins(w.raw, 'communication_events', { id: 'com_day1', order_id: r.order_id, type: 'ACK_SENT', channel: 'SMS', body_text: text,
    actor_type: 'OPERATOR', actor_id: 'OPERATOR', status: 'SENT', occurred_at: NOW, created_at: NOW });
  const box = await waitingBox(w.db, { identity: 'OPERATOR' });
  const row = box.rows.find((x) => x.order_id === r.order_id);
  ok('the waiting box holds the order', !!row, box.rows);
  ok('  waiting on which day', row && row.kinds.indexOf('DAY') !== -1, row && row.kinds);
  ok('  DAY is a waiting kind the RESOLVE/NUDGED endpoint accepts', WAIT_KINDS.indexOf('DAY') !== -1);
  const nudge = nudgeText({ kind: 'DAY', order: w.order(r.order_id), actor: { identity: 'OPERATOR' } });
  ok('  its follow-up asks the day again', /what day works best for your delivery\?/.test(String(nudge)), nudge);
  w.raw.prepare(`UPDATE orders SET requested_date = '2026-10-31' WHERE id = ?`).run(r.order_id);
  const after = (await waitingBox(w.db, { identity: 'OPERATOR' })).rows.find((x) => x.order_id === r.order_id);
  ok('setting a day clears it (no DAY wait left)', !after || after.kinds.indexOf('DAY') === -1, after);
}

/* ======================================================================== 4. an address with no town or ZIP */
console.log('\n== 4. an address with no town or ZIP is asked about ==');
{
  for (const [a, want] of [['412 Oak Hill Rd', true], ['412 Oak Hill Rd, Cumming', false], ['412 Oak Hill Rd Cumming GA', false],
    ['412 Oak Hill Rd 30040', false], ['4410 Bethelview', true], ['412 Oak Hill Rd, Apt 4', true], ['100 Main Street N', true],
    ['101 Zzfixture Way, Cumming, GA 30040', false], ['', false]]) {
    eq('addressNeedsTown(' + JSON.stringify(a) + ')', addressNeedsTown(a), want);
  }
  const w = await world();
  const r = await w.web({ name: 'Al McNotown', phone: '(555) 010-0211', address: '211 Zzfixture Rd', items: '1x Junior — $295', date: '2026-10-24' });
  /* The map "measured" it: LOCAL, as a guessed street would be. */
  w.raw.prepare(`UPDATE orders SET distance_state = 'LOCAL' WHERE id = ?`).run(r.order_id);
  const ctx = await ackContext(w.db, w.order(r.order_id));
  eq('a LOCAL order whose address has no town gets the address confirmation', ctx && [ctx.kind, ctx.state], ['ADDRESS', 'INCOMPLETE']);
  const due = (await customerMessagesDue(w.db, { identity: 'OPERATOR' })).find((m) => m.order_id === r.order_id && m.kind === 'ACKNOWLEDGMENT');
  const text = String((due && due.suggested_text) || '');
  ok('  the confirmation asks for the full address', text.indexOf(ACK_ASK_ADDRESS) !== -1, text);
  eq('  the card says why (state INCOMPLETE)', due && due.ack_fee, { kind: 'ADDRESS', state: 'INCOMPLETE' });
  eq('  the wording passes the checker', acknowledgmentCopyProblems(text), []);
  ins(w.raw, 'communication_events', { id: 'com_addr1', order_id: r.order_id, type: 'ACK_SENT', channel: 'SMS', body_text: text,
    actor_type: 'OPERATOR', actor_id: 'OPERATOR', status: 'SENT', occurred_at: NOW, created_at: NOW });
  const row = (await waitingBox(w.db, { identity: 'OPERATOR' })).rows.find((x) => x.order_id === r.order_id);
  ok('the waiting box holds it for the address even though the map said LOCAL', row && row.kinds.indexOf('ADDRESS') !== -1, row);
  w.raw.prepare(`UPDATE orders SET address = '211 Zzfixture Rd, Cumming, GA 30040' WHERE id = ?`).run(r.order_id);
  const after = (await waitingBox(w.db, { identity: 'OPERATOR' })).rows.find((x) => x.order_id === r.order_id);
  ok('  fixing the address on the order clears it', !after || after.kinds.indexOf('ADDRESS') === -1, after);
  const full = await w.web({ name: 'Bo McTown', phone: '(555) 010-0212', address: '212 Zzfixture Rd, Cumming, GA 30040', items: '1x Junior — $295', date: '2026-10-24' });
  w.raw.prepare(`UPDATE orders SET distance_state = 'LOCAL' WHERE id = ?`).run(full.order_id);
  eq('a complete LOCAL address gets the plain confirmation', await ackContext(w.db, w.order(full.order_id)), null);
}

/* ======================================================================== 8. PATCH {package} reprices */
console.log('\n== 8. choosing a package on an order with no lines prices it ==');
{
  const w = await world();
  const r = await w.web({ name: 'Pat McPatchless', phone: '(555) 010-0221', address: '221 Zzfixture Ter, Cumming, GA 30040', items: '' , date: '2026-10-24' });
  const before = w.order(r.order_id);
  eq('an order with no package and no price', [before.package, before.amount_due_cents, w.items(r.order_id).length], [null, null, 0]);
  const p = await w.patch(r.order_id, { package: 'JUNIOR', expected_revision: before.revision });
  eq('PATCH {package: JUNIOR} succeeds', p.status, 200);
  const o = w.order(r.order_id);
  eq('  one Junior line, exactly as an items edit', w.items(r.order_id), ['JUNIORx1']);
  eq('  priced: amount_due_cents is set', o.amount_due_cents, 29500);
  eq('  the projection says JUNIOR', o.package, 'JUNIOR');
  const again = await w.patch(r.order_id, { package: 'SENIOR' });
  eq('a second package-only PATCH on that one-line order still works (single-package edits keep working)', again.status, 200);
  eq('  the one line is replaced and repriced', [w.items(r.order_id), w.order(r.order_id).amount_due_cents > 29500], [['SENIORx1'], true]);
  eq('  the response carries the old price field', again.data && again.data.pricing && typeof again.data.pricing.amount_due_display, 'string');
  const two = await w.web({ name: 'Tom McTwojr', phone: '(555) 010-0224', address: '224 Zzfixture Ter, Cumming, GA 30040', items: '2x Junior — $590', date: '2026-10-24' });
  const pt = await w.patch(two.order_id, { package: 'SENIOR' });
  eq('a package-only PATCH on a 2x Junior order is refused (which line? how many?)', [pt.status, w.items(two.order_id)], [400, ['JUNIORx2']]);

  const c = await w.web({ name: 'Cass McCustom', phone: '(555) 010-0222', address: '222 Zzfixture Ter, Cumming, GA 30040', items: '', date: '2026-10-24' });
  const pc = await w.patch(c.order_id, { package: 'CUSTOM', custom_pieces: 120 });
  eq('PATCH {package: CUSTOM, custom_pieces: 120} succeeds', pc.status, 200);
  eq('  one CUSTOM line with its count', w.items(c.order_id), ['CUSTOMx1@120']);
  ok('  and a price', Number(w.order(c.order_id).amount_due_cents) > 0, w.order(c.order_id).amount_due_cents);

  const u = await w.web({ name: 'Una McUnknown', phone: '(555) 010-0223', address: '223 Zzfixture Ter, Cumming, GA 30040', items: '', date: '2026-10-24' });
  const pu = await w.patch(u.order_id, { package: 'TWO JUNIORS' });
  eq('an unknown package is refused, not stored', [pu.status, w.order(u.order_id).package], [400, null]);
  const pn = await w.patch(u.order_id, { notes: 'Call first' });
  eq('an edit that does not name a package is unaffected', [pn.status, w.items(u.order_id).length], [200, 0]);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
