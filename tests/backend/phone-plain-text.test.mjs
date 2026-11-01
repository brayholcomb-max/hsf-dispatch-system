/* A PHONE TYPED "+1 (...)" ARRIVES AS TEN DIGITS, AND ONE THAT DID NOT COME THROUGH IS SAID (phone-plain-text-1, 2026-11-01).
 *
 * On 11/1 a website customer typed "+1 (678) 5550107". The website's order script appends rows as typed input, the
 * sheet read it as a formula, both twin rows (329/330) said "#ERROR! (Formula parse error.)", and the bridge stored
 * that as her phone. Nothing on any screen said so (ord_29fa421463704c0691d9, fixed by hand from the order email).
 *
 * This submits rows through the TEST path only: the real bridge handler against the real schema in memory. It never
 * touches the live form, /submit-order, a sheet or production. Rows are the real 26-column website shape, both the
 * webhook row and the edge /submit-order row of one submission, with invented customers.
 *
 *   node tests/backend/phone-plain-text.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestPost as bridgePost } from '../../functions/api/intake/bridge.js';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { readIntakePhone, isSheetError } from '../../functions/_lib/intake-phone.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { normalizePhone, normalizeRow, sameCustomer, canonicalKeyFor } from '../../functions/_lib/canonical.mjs';
import { phoneKey } from '../../functions/_lib/review-lineage.mjs';
import { phoneKeyOf } from '../../functions/_lib/legacy-linkage.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* No network: nothing here may reach Google, a map or a phone. */
const realFetch = globalThis.fetch;
globalThis.fetch = async () => ({ status: 503, ok: false, json: async () => ({}), text: async () => '' });
process.on('exit', () => { globalThis.fetch = realFetch; });

const SECRET = 'zz-bridge-secret-for-tests';
const SHEET_A = 'zz-website-orders';
const LYLE_T = 'hsfo_pp_lyle';
const NOW = new Date().toISOString();
const ERR = '#ERROR! (Formula parse error.)';

/* The live "Orders come through" header row and the two rows one submission writes (rows 329/330 on 11/1). */
const webhookRow = (v) => ({
  'Submitted At': '11/1/2026 9:01:40', 'Status': 'New', 'Customer Name': v.name, 'Phone': v.phone, 'Email': 'zz@example.com',
  'Delivery Address': v.address + ', ' + v.zip, 'Preferred Date': '2026-11-21', 'Time Window': '08:00 to 18:00',
  'Stacking': 'Stack neatly (included)', 'Stack Location': 'Back yard', 'Access Notes': '(none)',
  'Line Items': '1x Sophomore — $109', 'Subtotal': '109', 'Discount': '0', 'Total': '109', 'Has Custom': 'No',
  'Payment Pref': 'cash', 'Photo Confirm': 'No', 'Referral Source': 'google', 'Referred By': '(n/a)', 'Order Notes': '(none)',
  'UTM Source': '', 'UTM Medium': '', 'UTM Campaign': '', 'First Referrer': 'google.com', 'First Landing': '/'
});
const edgeRow = (v) => ({
  'Submitted At': '11/1/2026 9:01:40', 'Status': 'New', 'Customer Name': v.name, 'Phone': v.phone, 'Email': 'zz@example.com',
  'Delivery Address': v.address + ' ' + v.zip, 'Preferred Date': '2026-11-21', 'Time Window': '08:00–18:00',
  'Stacking': 'yes', 'Stack Location': 'Back yard', 'Access Notes': '', 'Line Items': '1x Sophomore — $109',
  'Subtotal': '109', 'Discount': '', 'Total': '', 'Has Custom': 'No', 'Payment Pref': 'cash', 'Photo Confirm': '',
  'Referral Source': 'google', 'Referred By': '', 'Order Notes': '', 'UTM Source': '', 'UTM Medium': '', 'UTM Campaign': '',
  'First Referrer': '', 'First Landing': ''
});

let rowNo = 900;
async function world() {
  const { raw, db } = freshDb();
  ins(raw, 'operator_devices', { id: 'opd_ppj', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE_T), active: 1, created_at: NOW });
  const env = { HSF_DB: db, HSF_BRIDGE_SECRET: SECRET, HSF_OPERATOR_TOKEN: 't', HSF_TEST_CONTROLS: '1' };
  const jobs = [];
  /* Several rows in ONE post, like a poll that picks up both twins in the same minute. */
  const post = async (valuesList) => {
    const rows = valuesList.map((values) => ({ row_number: ++rowNo, values }));
    const res = await bridgePost({ request: new Request('https://x/api/intake/bridge', { method: 'POST',
      headers: { Authorization: 'Bearer ' + SECRET, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_id: 'SOURCE_A', spreadsheet_id: SHEET_A, sheet_name: 'Orders', rows }) }),
      env, params: {}, waitUntil: (p) => { jobs.push(p); } });
    const data = await res.json().catch(() => null);
    await Promise.allSettled(jobs.splice(0));
    return { status: res.status, results: (data && data.results) || [] };
  };
  const order = (id) => raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  const ordersNamed = (name) => raw.prepare('SELECT * FROM orders WHERE customer_name = ?').all(name);
  const checks = (id) => raw.prepare(`SELECT * FROM operator_obligations WHERE type = 'ORDER_INTAKE_CHECK' AND entity_id = ? AND completed_at IS NULL`).all(id);
  const rawRows = (id) => raw.prepare('SELECT * FROM raw_order_sources WHERE canonical_order_id = ? ORDER BY row_number').all(id);
  const todayCard = async (id) => {
    const res = await todayGet({ request: new Request('https://x/api/operator/today', { headers: { Authorization: 'Bearer ' + LYLE_T } }),
      env, params: {}, waitUntil: (p) => { jobs.push(p); } });
    const t = (await res.json().catch(() => null)) || {};
    await Promise.allSettled(jobs.splice(0));
    return ((t.needs_you || []).concat(t.needs || [])).find((n) => n.obligation_type === 'ORDER_INTAKE_CHECK' && n.entity_id === id) || null;
  };
  return { raw, post, order, ordersNamed, checks, rawRows, todayCard };
}

console.log('\n== 1. reading a phone: every spelling of a US number is its ten digits ==');
for (const [typed, want] of [
  ['+1 (678) 5550107', '6785550107'], ['+1 (678) 555-0107', '6785550107'], ['+16785550107', '6785550107'],
  ['16785550106', '6785550106'], ['7705550108', '7705550108'], ['(404) 555-0103', '4045550103'],
  ['770 555-0109', '7705550109'], ['678.555.0107', '6785550107'], [' 678-555-0107 ', '6785550107']]) {
  const r = readIntakePhone(typed);
  eq('"' + typed + '" -> ' + want, [r.phone, r.problem], [want, null]);
}
eq('a sheet error is not a phone', [readIntakePhone(ERR).phone, readIntakePhone(ERR).problem], [null, 'SHEET_ERROR']);
for (const e of ['#ERROR!', '#NAME?', '#VALUE!', '#REF!', '#N/A', 'Formula parse error.']) ok('  "' + e + '" is a sheet error', isSheetError(e));
for (const [typed, why] of [['7879', 'too short'], ['+880 1783 481487', 'not US'], ['678-555-0107 ext 2', 'extension'], ['call my wife', 'words']]) {
  const r = readIntakePhone(typed);
  eq('"' + typed + '" (' + why + ') is kept as written and flagged', [r.phone, r.problem], [typed, 'NOT_TEN_DIGITS']);
}
eq('blank is blank, not a problem', [readIntakePhone('').phone, readIntakePhone(null).problem], [null, null]);

console.log('\n== 2. the regression: "+1 (678) ..." through the bridge, both twin rows, one order ==');
{
  const w = await world();
  const v = { name: 'Zz Plusone', phone: '+1 (678) 5550142', address: '142 Zzfixture Ct, Cumming', zip: '30041' };
  const res = await w.post([edgeRow(v), webhookRow(v)]);
  eq('bridge answered 200', res.status, 200);
  eq('first row NEW, its twin DUPLICATE', res.results.map((r) => r.decision), ['NEW', 'DUPLICATE']);
  const orders = w.ordersNamed('Zz Plusone');
  eq('ONE order for one submission', orders.length, 1);
  eq('the phone is ten digits', orders[0].phone, '6785550142');
  ok('  never "#ERROR!"', !/#/.test(String(orders[0].phone)));
  eq('no card: nothing for Lyle to fix', w.checks(orders[0].id).length, 0);
  eq('raw rows are not flagged', w.rawRows(orders[0].id).map((r) => r.review_flag), [0, 0]);
  eq('the order is priced as usual', orders[0].amount_due_cents > 0, true);
}

console.log('\n== 3. a phone the sheet already broke ("#ERROR!") is never stored, and is said loudly ==');
{
  const w = await world();
  const v = { name: 'Zz Brokenphone', phone: ERR, address: '143 Zzfixture Ct, Cumming', zip: '30041' };
  const res = await w.post([edgeRow(v), webhookRow(v)]);
  eq('both rows are taken in (the order is not lost)', res.results.map((r) => r.decision), ['NEW', 'DUPLICATE']);
  const orders = w.ordersNamed('Zz Brokenphone');
  eq('ONE order', orders.length, 1);
  const o = orders[0];
  eq('no phone stored (not "#ERROR!")', o.phone, null);
  eq('address, package and price still arrive', [o.address, o.package, o.amount_due_cents > 0], ['143 Zzfixture Ct, Cumming 30041', 'SOPHOMORE', true]);
  const cards = w.checks(o.id);
  eq('one intake card on the order', cards.length, 1);
  ok('  its title says the phone did not come through', /phone: it did not come through/.test(cards[0].summary || ''), cards[0].summary);
  ok('  it quotes what the sheet showed and says where the real number is', /#ERROR! \(Formula parse error\.\)/.test(cards[0].detail) &&
    /order email/.test(cards[0].detail), cards[0].detail);
  eq('  said once, though both twin rows carried it', (cards[0].detail.match(/did not come through/g) || []).length, 1);
  eq('  HIGH urgency', cards[0].urgency, 'HIGH');
  const rr = w.rawRows(o.id);
  eq('both raw rows flagged in the Sources log', rr.map((r) => r.review_flag), [1, 1]);
  ok('  with the reason', rr.every((r) => /phone did not come through/.test(r.review_reason || '')), rr.map((r) => r.review_reason));
  const card = await w.todayCard(o.id);
  ok('TODAY shows the card to Lyle', !!card, card);
}

console.log('\n== 4. a phone that is not ten US digits is kept as written and flagged ==');
{
  const w = await world();
  const v = { name: 'Zz Shortphone', phone: '7879', address: '144 Zzfixture Ct, Cumming', zip: '30041' };
  await w.post([webhookRow(v)]);
  const o = w.ordersNamed('Zz Shortphone')[0];
  eq('kept exactly as typed', o.phone, '7879');
  const cards = w.checks(o.id);
  ok('card raised: not a 10-digit US number', cards.length === 1 && /not a 10-digit US number/.test(cards[0].detail), cards);
}

console.log('\n== 5. every phone the live sheet holds today still imports the same customer ==');
{
  /* The shapes column D of "Orders come through" really holds (number cells arrive as their digits). */
  const w = await world();
  const seen = [];
  for (const [i, phone] of ['7705550108', '16785550106', '404-555-0102', '(440) 555-0105', '770 555-0109', '14045550101'].entries()) {
    const v = { name: 'Zz Shape' + 'abcdef'[i], phone, address: (150 + i) + ' Zzfixture Rd, Cumming', zip: '30040' };
    await w.post([webhookRow(v)]);
    const o = w.ordersNamed(v.name)[0];
    seen.push(o && o.phone);
    eq('  ' + phone + ' -> no card', o && w.checks(o.id).length, 0);
  }
  eq('all stored as ten digits', seen, ['7705550108', '6785550106', '4045550102', '4405550105', '7705550109', '4045550101']);
}

console.log('\n== 6. a later twin with a good phone fills the blank left by a broken one ==');
{
  const w = await world();
  const v = { name: 'Zz Latefix', address: '160 Zzfixture Ct, Cumming', zip: '30041' };
  await w.post([edgeRow({ ...v, phone: ERR })]);
  await w.post([webhookRow({ ...v, phone: '+1 (678) 5550160' })]);
  const orders = w.ordersNamed('Zz Latefix');
  eq('one order', orders.length, 1);
  eq('the phone is filled from the good row', orders[0].phone, '6785550160');
}

console.log('\n== 7. a stored phone in the OLD spelling and a new ten-digit phone are one number, both directions ==');
{
  /* Before phone-plain-text-1 the bridge stored a phone as typed, so production holds "+1 (678) 555-0107" and
     "678-555-0107" beside the ten digits it stores now. Every matcher HSF has must read them as one number. */
  const SPELLINGS = ['+1 (678) 555-0107', '6785550107', '678-555-0107'];
  for (const f of [['readIntakePhone', (p) => readIntakePhone(p).phone], ['canonical normalizePhone', normalizePhone],
                   ['review-lineage phoneKey', phoneKey], ['legacy-linkage phoneKeyOf', phoneKeyOf]]) {
    eq('  ' + f[0] + ' reads all three as 6785550107', SPELLINGS.map(f[1]), ['6785550107', '6785550107', '6785550107']);
  }
  const addr = '1758 Zzspelling Way, Cumming 30041';
  for (const a of SPELLINGS) for (const b of SPELLINGS) {
    ok('  sameCustomer: stored "' + a + '" and arriving "' + b + '"',
      sameCustomer(normalizeRow({ phone: b, address: addr, customer_name: 'Zz Spelling' }),
                   normalizeRow({ phone: a, address: addr, customer_name: 'Zz Spelling' })));
  }

  /* Through the real bridge, against an order already stored in each spelling. */
  const w = await world();
  const cases = [
    ['old "+1 (...)" stored, ten digits arrive', '+1 (678) 555-0170', '6785550170', 170],
    ['old dashed stored, "+1 (...)" arrives', '678-555-0171', '+1 (678) 555-0171', 171],
    ['ten digits stored, dashed arrives', '6785550172', '678-555-0172', 172],
    ['ten digits stored, "+1 (...)" arrives', '6785550173', '+1 (678) 555-0173', 173]];
  for (const [label, stored, arriving, n] of cases) {
    const name = 'Zz Spelling' + 'abcd'[n - 170];
    const address = n + ' Zzfixture Ct, Cumming 30041';
    const id = 'ord_zz_spell_' + n;
    ins(w.raw, 'orders', { id, canonical_key: canonicalKeyFor({ phone: stored, address, customer_name: name, package: 'SOPHOMORE',
      created_at: NOW }), customer_name: name, phone: stored, address, package: 'SOPHOMORE', service: 'STACKED',
      amount_due_cents: 10900, order_status: 'NEW', data_mode: 'PRODUCTION', revision: 1, created_at: NOW, updated_at: NOW });
    const res = await w.post([webhookRow({ name, phone: arriving, address: n + ' Zzfixture Ct, Cumming', zip: '30041' })]);
    eq(label + ': the same order', res.results.map((r) => [r.decision, r.order_id]), [['DUPLICATE', id]]);
    eq('  still ONE order for that number', w.raw.prepare('SELECT phone FROM orders').all()
      .filter((o) => normalizePhone(o.phone) === normalizePhone(stored)).length, 1);
    eq('  the stored spelling is not rewritten', w.order(id).phone, stored);
  }

  /* And the other half of the rule: a different number at a different address is a different delivery. */
  const res = await w.post([webhookRow({ name: 'Zz Spellinga', phone: '+1 (678) 555-0179', address: '179 Zzfixture Ct, Cumming', zip: '30041' })]);
  eq('a different number, different address: a new order, never merged', res.results.map((r) => r.decision), ['NEW']);
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
