/* THE ORDER CONFIRMATION CARRIES THE LONG-DISTANCE FEE (operator-release-b-3, owner 2026-10-12).
 *
 * Owner: Lyle sends the confirmation texts. "For any person that has an extra fee to be discussed, we send that in our
 * confirmation text to them straight away... the fee has to be addressed first before any of that goes down." When the
 * drive cannot be measured: "It should confirm the address first and then get to the fee."
 *
 * Against the real schema in memory, calling the real modules and handlers:
 *
 *   1. OWNERSHIP    the confirmation (and the NEW_ORDER feed event that follows it) is Lyle's; every other customer
 *                   text stays Bray's
 *   2. THE WORDS    plain (unchanged), with the fee, with the fee and no total, ask-the-address (map off / address not
 *                   found), a time already promised, a fee and the package named
 *   3. THE FIGURE   the fee and the total in the confirmation are the fee sheet's, word for word (one calculation)
 *   4. ONE TASK     the separate fee card is folded into the confirmation while it is unsent; no second card; the
 *                   fee list does not offer it as a fee text; the day card's action is the confirmation
 *   5. THE PUSH     the fee alert opens the confirmation while it is unsent; once it is sent (or the order was
 *                   acknowledged first) it opens the fee sheet as before
 *   6. SENDING IT   I SENT THIS TEXT records the fee quote exactly as the fee sheet's send does (QUOTED, same row,
 *                   same obligation, same audit), once; a text whose fee sentence was rewritten away records no fee
 *                   and the fee card returns; an already-acknowledged order keeps the separate fee text
 *   7. THE GATE     the planner still refuses the order until the fee is accepted, and the "no answer" follow-up
 *                   behaves as if the fee text went out
 *
 *   node tests/backend/confirmation-with-fee.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { quoteOrder, raiseDistanceObligations } from '../../functions/api/operator/distance.js';
import { onRequestGet as distanceGet } from '../../functions/api/operator/distance.js';
import { onRequestPost as feePost } from '../../functions/api/operator/delivery-fee.js';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { onRequestPost as ordersPost } from '../../functions/api/operator/orders.js';
import { onRequestPost as trucksPost } from '../../functions/api/operator/trucks.js';
import { onRequestPost as availabilityPost } from '../../functions/api/operator/availability.js';
import { onRequestPost as ackPost } from '../../functions/api/operator/orders/[orderId]/acknowledge.js';
import { onRequestPost as messagesDuePost, onRequestGet as messagesDueGet } from '../../functions/api/operator/messages-due.js';
import { customerMessagesDue } from '../../functions/_lib/messages.mjs';
import { recordAckAndFee } from '../../functions/_lib/fee-quote-record.mjs';
import { acknowledgmentCopyProblems, ackDayWords } from '../../functions/_lib/acknowledgment.mjs';
import { ownerOf, areaOf, stageOwner } from '../../functions/_lib/task-ownership.mjs';
import { syncOperatorEvents, dispatchPending, latestPushFor } from '../../functions/_lib/operator-events.mjs';
import { writeRules } from '../../functions/_lib/notify-rules.mjs';
import { preflight } from '../../functions/_lib/day-commit.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { feeQuoteText } from '../../functions/_lib/long-distance.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
/* pay-wood-1 (owner 2026-10-25): a text that says what they pay says we prefer cash (cash-first-1, 2026-10-27), on its own line before the final
   thanks. The owner's wording checks below compare the words around it (noZ); zelle-check.test.mjs holds the line itself. */
/* cash-first-1 (owner 2026-10-27): the payment line every confirmation and day-before text carries is cash first. */
const ZELLE_LINE_T = 'We prefer cash, paid to your driver once it\'s delivered.';
const noZ = (t) => typeof t === 'string' ? t.split('\n\n' + ZELLE_LINE_T + '\n\n').join(' ').split('\n\n' + ZELLE_LINE_T).join('') : t;
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(noZ(a)) === JSON.stringify(noZ(b)), { expected: b });

/* Push goes to the test's wire, never the internet. */
const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ENVBASE = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))),
  HSF_TEST_CONTROLS: '1', HSF_OPERATOR_TOKEN: 't' };
const wire = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => { wire.push(String(url)); return { status: 201 }; };
process.on('exit', () => { globalThis.fetch = realFetch; });

const today = businessToday();
const DAY = addDays(today, 5);
/* The confirmation names the delivery day (operator-walkthrough-fixes-1, walkthrough finding 14). */
const DAY_LINE = 'Your delivery is on ' + ackDayWords(DAY) + '.';
const PROMISE = 'We\'ll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of.';
const NOW = new Date().toISOString();
const LYLE = { identity: 'OPERATOR' }, BRAY = { identity: 'BRAY' };
let seq = 0;

function world() {
  const { raw, db } = freshDb();
  ins(raw, 'push_subscriptions', { id: 'sub_lyle', identity: 'OPERATOR', endpoint: 'https://push.test/lyle', p256dh: 'x', auth: 'y', active: 1, created_at: NOW, categories_json: null });
  ins(raw, 'push_subscriptions', { id: 'sub_bray', identity: 'BRAY', endpoint: 'https://push.test/bray', p256dh: 'x', auth: 'y', active: 1, created_at: NOW, categories_json: null });
  const env = { ...ENVBASE, HSF_DB: db };
  const jobs = [];
  const context = { env, waitUntil: (p) => { jobs.push(p); } };
  const call = async (fn, method, path, body, params = {}) => {
    const res = await fn({ request: new Request('https://x' + path, { method, headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined }), env, params, waitUntil: (p) => { jobs.push(p); } });
    const data = await res.json().catch(() => null);
    await Promise.all(jobs.splice(0));
    return { status: res.status, data };
  };
  /* A NEW order (the thing a confirmation is for), with lines, a price and a number to text. */
  const order = (name, { items = [{ package: 'JUNIOR', quantity: 1 }], due = 29500, service = 'STACKED', status = 'NEW', time = null, title = null, phone = true, extra = {} } = {}) => {
    const id = 'ord_c' + (++seq);
    ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: name, title, phone: phone ? '(555) 010-' + (2000 + seq) : null,
      address: seq + ' Fixture Rd, Ball Ground, GA 30107', package: items[0].package, service, order_status: status,
      requested_date: DAY, planned_date: DAY, time_commitment: time, amount_due_cents: due, data_mode: 'PRODUCTION',
      created_at: NOW, updated_at: NOW, ...extra });
    items.forEach((it, i) => ins(raw, 'order_items', { id: id + '_i' + i, order_id: id, package: it.package, quantity: it.quantity || 1, seq: i + 1, created_at: NOW }));
    return id;
  };
  /* The drive, stated (minutes, miles) or none: the map is off. */
  const measure = async (id, minutes = null, miles = 30) => {
    const o = raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    await quoteOrder({}, db, o, minutes === null ? {} : { statedRoad: { minutes, miles } });
    await raiseDistanceObligations(db);
  };
  const due = async (actor = LYLE) => (await customerMessagesDue(db, actor)).filter((m) => m.kind === 'ACKNOWLEDGMENT');
  const ackFor = async (id, actor = LYLE) => (await due(actor)).find((m) => m.order_id === id) || null;
  const today_ = async () => (await call(todayGet, 'GET', '/api/operator/today')).data;
  return { raw, db, env, context, call, order, measure, due, ackFor, today_, jobs };
}

/* ============================================================================ 1. OWNERSHIP */
console.log('\n== 1. the confirmation is Lyle’s, and since lyle-texts-1 the rest of customer texting is too ==');
{
  eq('CUSTOMER_MESSAGE_ACK is Lyle’s', ownerOf({ type: 'CUSTOMER_MESSAGE_ACK' }).owner, 'OPERATOR');
  eq('the obligation behind it is Lyle’s', ownerOf({ type: 'OBLIGATION_ACKNOWLEDGE' }).owner, 'OPERATOR');
  eq('  and it is in the operations area, not asks-and-texts', [areaOf('CUSTOMER_MESSAGE_ACK'), areaOf('OBLIGATION_ACKNOWLEDGE')], ['OPERATIONS', 'OPERATIONS']);
  for (const t of ['CUSTOMER_MESSAGE_UPDATE', 'CUSTOMER_MESSAGE_DAY_BEFORE', 'CUSTOMER_TIMES_WAITING', 'OBLIGATION_DAY_BEFORE']) {
    eq(t + ' is Lyle’s (lyle-texts-1)', ownerOf({ type: t }).owner, 'OPERATOR');
  }
  eq('the ORDERS stage of the day card is Lyle’s', stageOwner('ORDERS'), 'OPERATOR');
  const w = world();
  const id = w.order('Shawn Fixture');
  await w.measure(id, 20);
  await w.today_();                                       // TODAY derives the ACKNOWLEDGE obligation for the new order
  await syncOperatorEvents(w.db, w.env, { throttle: false });
  const ev = w.raw.prepare(`SELECT event_type, owner FROM operator_events WHERE event_type = 'NEW_ORDER'`).get();
  eq('the NEW_ORDER feed event that follows the confirmation is Lyle’s', ev && ev.owner, 'OPERATOR');
}

/* ============================================================================ 2. THE WORDS */
console.log('\n== 2. the words: plain, with the fee, asking the address ==');
let feeText, plainText, addressText;
{
  const w = world();
  const day = 'Saturday, ' + new Date(DAY + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });

  /* PLAIN: a local order, unchanged. */
  const near = w.order('Nina Nearby');
  await w.measure(near, 20);
  const a0 = await w.ackFor(near);
  plainText = a0.suggested_text;
  eq('no fee needed: the confirmation is the plain one, unchanged', a0.ack_fee, null);
  eq('  word for word (owner 2026-10-12: thanks at both ends, the package, THE DAY, the promise, the ask for a time)', plainText,
    'Hi Ms. Nearby, this is Lyle with High School Firewood. Thank you so much for your order of a Junior! ' + DAY_LINE + ' We\'ll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of. What\'s the earliest and latest time that works for you? Thanks again for choosing High School Firewood!');
  ok('  and it promises nothing it should not', acknowledgmentCopyProblems(plainText).length === 0, acknowledgmentCopyProblems(plainText));

  /* WITH THE FEE: 51 minutes, a Junior and a Sophomore. */
  const far = w.order('Shawn Fixture', { items: [{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }], due: 40400 });
  await w.measure(far, 51);
  const a1 = await w.ackFor(far);
  feeText = a1.suggested_text;
  eq('a far order (a Junior and a Sophomore is two loads: $20 x 1.75 = $35): the confirmation carries the fee, and says so', a1.ack_fee && [a1.ack_fee.kind, a1.ack_fee.fee_cents, a1.ack_fee.total_cents, a1.ack_fee.minutes, a1.ack_fee.trips], ['FEE', 3500, 43900, 51, 2]);
  /* fee-text-1 (OWNER/LYLE 2026-11-03): ONE text in Lyle's own shape, in paragraphs; no earliest/latest question in it. */
  eq('  the exact text (Lyle\'s shape: First the thanks and the day, Second the fee, the day-before line, cash, thanks)', feeText, 'Hi Mr. Fixture, this is Lyle with High School Firewood. First, I want to thank you so much for your order of a Junior and a Sophomore! ' + DAY_LINE + '\n\nSecond, your address is about a 51-minute drive from where we store your firewood in Ball Ground. Delivery is free within 45 minutes, so delivery to you has a $35 long-distance delivery fee, and your total would be $439. Does that work for you? Just reply YES and we will get you on the schedule.\n\n' + PROMISE + '\n\nWe prefer cash, paid to your driver once it\'s delivered.\n\nThanks again for choosing High School Firewood!');
  ok('  no em dash, and the copy check accepts the owner’s own fee sentence', !/—/.test(feeText) && acknowledgmentCopyProblems(feeText).length === 0, acknowledgmentCopyProblems(feeText));
  eq('  one variant, as before', (a1.variants || []).map((v) => v.id), ['RECOMMENDED']);

  /* WITH THE FEE, A TIME ALREADY PROMISED: no ask for a time; a customer with a recorded title; no price yet = no total. */
  const promised = w.order('Pat Titled', { title: 'Mr.', time: 'between 9 and 11', due: 0 });
  await w.measure(promised, 60);
  const a2 = await w.ackFor(promised);
  eq('a time already promised: it is not asked again; a recorded title is used; the wood has no price yet, so no total is said',
    a2.suggested_text, 'Hi Mr. Titled, this is Lyle with High School Firewood. First, I want to thank you so much for your order of a Junior! ' + DAY_LINE + '\n\nSecond, your address is about an hour\'s drive from where we store your firewood in Ball Ground. Delivery is free within 45 minutes, so delivery to you has a $30 long-distance delivery fee. Does that work for you? Just reply YES and we will get you on the schedule.\n\n' + PROMISE + '\n\nWe prefer cash, paid to your driver once it\'s delivered.\n\nThanks again for choosing High School Firewood!');
  eq('  (the fee sheet’s own sentence for a priced-later order has no total either)', feeQuoteText({ feeCents: 3000, totalCents: null, minutes: 60, customerName: 'Pat Titled', title: 'Mr.', actor: 'OPERATOR' }).replace(/^Hi Mr\. Titled, this is Lyle with High School Firewood\. /, ''),
    a2.suggested_text.split('\n\n')[1].replace(/^Second, your/, 'Your'));

  /* A DUMPED order and a quantity. */
  const dumped = w.order('Dee Dumped', { items: [{ package: 'SOPHOMORE', quantity: 2 }], service: 'DUMPED', due: 50000 });
  await w.measure(dumped, 52);
  { const t = (await w.ackFor(dumped)).suggested_text;
    ok('the package is said as a customer says it: "2 Sophomores", never how it is loaded', /thank you so much for your order of 2 Sophomores!/.test(t) && !/dump|stack/i.test(t), t); }

  /* ADDRESS: the map is off. */
  const off = w.order('Ada Unmapped', { items: [{ package: 'JUNIOR', quantity: 1 }] });
  await w.measure(off, null);
  const a3 = await w.ackFor(off);
  addressText = a3.suggested_text;
  eq('the map is off: the confirmation asks for the address, not the fee', a3.ack_fee && a3.ack_fee.kind, 'ADDRESS');
  eq('  the exact text (it does not show the address back; it keeps the day and the day-before line)', addressText, 'Hi Ms. Unmapped, this is Lyle with High School Firewood. Thank you so much for your order of a Junior! ' + DAY_LINE + ' Can you confirm the full delivery address, including the city? ' + PROMISE + ' What\'s the earliest and latest time that works for you? Thanks again for choosing High School Firewood!');
  ok('  and it carries no money at all', !/\$/.test(addressText), addressText);

  /* ADDRESS: the map is on and cannot find it. */
  const lost = w.order('Gina Lost');
  w.raw.prepare(`UPDATE orders SET distance_state = 'NEEDS_REVIEW' WHERE id = ?`).run(lost);
  const a4 = await w.ackFor(lost);
  eq('an address the map cannot find: the same address question (it used to be held back entirely)', a4 && a4.ack_fee && a4.ack_fee.kind, 'ADDRESS');

  /* STILL HELD, as before: the fee text already went to the customer, and a hand quote. */
  const held = w.order('Hank Held');
  await w.measure(held, 53);
  await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'SENT', order_id: held });
  eq('a fee text already put to the customer: no confirmation until they answer (as before)', await w.ackFor(held), null);
  const manual = w.order('Mona Manual');
  w.raw.prepare(`UPDATE orders SET distance_state = 'MANUAL_QUOTE_REQUIRED' WHERE id = ?`).run(manual);
  eq('a hand quote: no confirmation (as before)', await w.ackFor(manual), null);

  /* The three doors read the same draft. */
  /* The test's token is the break-glass admin, so the doors sign "this is High School Firewood"; Lyle's and Bray's names
     are asserted above and below. What must hold here is that the three doors say the SAME thing. */
  const adminText = (await w.due({ identity: 'ADMIN' })).find((m) => m.order_id === far).suggested_text;
  const card = (await w.call(ackPost, 'POST', '/api/operator/orders/' + far + '/acknowledge', { preview: true }, { orderId: far })).data;
  eq('the orders door previews the same fee confirmation', [card.card.variants[0].text, card.suggested_text, card.card.ack_fee.kind], [adminText, adminText, 'FEE']);
  const md = (await w.call(messagesDueGet, 'GET', '/api/operator/messages-due')).data.due.find((d) => d.order_id === far);
  eq('the messages door lists the same text', [md.suggested_text, md.ack_fee.fee_cents], [adminText, 3500]);
  /* Signed by whoever is signed in; Bray's reads Bray. */
  const asBray = (await w.due(BRAY)).find((m) => m.order_id === far);
  ok('signed by the person opening it (Bray reads "this is Bray")', /^Hi Mr\. Fixture, this is Bray with High School Firewood\. First, I want to thank you so much for your order of/.test(asBray.suggested_text), asBray.suggested_text);
}

/* ============================================================================ 2b. PRODUCTION PRICES */
console.log('\n== 2b. at the standards the server prices with, the total is the order\u2019s amount due plus the fee ==');
{
  /* Not a hand-set fixture price: the order goes through the real order endpoint, which prices it from the active standards
     (a Junior $295 and a Sophomore $109 = $404; with the $35 fee for two loads, $439). */
  const w = world();
  const res = await ordersPost({ request: new Request('https://x/api/operator/orders', { method: 'POST',
    headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json', 'X-HSF-Test-Road-Minutes': '51', 'X-HSF-Test-Road-Miles': '30' },
    body: JSON.stringify({ source_type: 'MANUAL', source_key: 'cwf-prod', customer_name: 'Shawn Fixture', phone: '(555) 010-4411',
      address: '1 Fixture Rd, Ball Ground, GA', service: 'STACKED', requested_date: DAY, source_timestamp: NOW,
      items: [{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }] }) }), env: w.env, params: {}, waitUntil: () => {} });
  const id = (await res.json()).order_id;
  const o = w.raw.prepare('SELECT amount_due_cents, amount_override_cents, distance_state FROM orders WHERE id = ?').get(id);
  eq('the server priced a Junior and a Sophomore, stacked, at $404', [o.amount_due_cents, o.distance_state], [40400, 'AWAITING_DISTANCE_FEE_APPROVAL']);
  const a = await w.ackFor(id);
  eq('the confirmation\u2019s total is the amount due plus the fee ($404 + $35 = $439)', [a.ack_fee.fee_cents, a.ack_fee.total_cents, a.ack_fee.total_cents - o.amount_due_cents], [3500, 43900, 3500]);
  ok('  and the words say $439', /and your total would be \$439\. Does that/.test(a.suggested_text), a.suggested_text);
}

/* ============================================================================ 3. THE FIGURE */
console.log('\n== 3. the figure is the fee sheet’s, never a second calculation ==');
{
  const w = world();
  const id = w.order('Shawn Fixture');
  await w.measure(id, 71);
  const row = (await w.call(distanceGet, 'GET', '/api/operator/distance')).data.orders.find((o) => o.order_id === id);
  const ack = await w.ackFor(id);
  const sentence = (t) => { const m = /[Yy](our address is [^\n]*?on the schedule\.)/.exec(t || ''); return m ? m[1] : ''; };
  eq('71 minutes: the fee sheet says $50 (2 x 26 = $52, to the nearest $5)', row.recommended_fee_cents, 5000);
  eq('the confirmation’s fee and total are the sheet’s', [ack.ack_fee.fee_cents, ack.ack_fee.total_cents], [row.recommended_fee_cents, row.subtotal_cents + row.recommended_fee_cents]);
  eq('the sentence in the confirmation is the sentence in the fee text, word for word', sentence(ack.suggested_text), sentence(row.fee_text));
  ok('  (and there is a fee sentence to compare)', sentence(ack.suggested_text).length > 100, ack.suggested_text);
  const src = readFileSync(join(ROOT, 'functions/_lib/ack-context.mjs'), 'utf8') + readFileSync(join(ROOT, 'functions/_lib/acknowledgment.mjs'), 'utf8');
  ok('the confirmation code has no fee arithmetic of its own (no rate, no recommendation call)', !/per_minute|round_to|recommendDeliveryFee/.test(src.replace(/\/\*[\s\S]*?\*\//g, '')), null);
}

/* ============================================================================ 3b. A PRICE SET BY HAND */
console.log('\n== 3b. a price set by hand: a FINAL TOTAL already has the fee in it, a base price does not ==');
{
  const w = world();
  const items2 = [{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }];   // two loads: the fee is $35
  const sheet = async (id) => (await w.call(distanceGet, 'GET', '/api/operator/distance')).data.orders.find((o) => o.order_id === id);
  const totalOf = (t) => { const m = /and your total would be \$([\d,.]+)\. Does that/.exec(t || ''); return m ? Math.round(Number(m[1].replace(/,/g, '')) * 100) : null; };

  /* NORMAL: the amount due is the wood; the fee goes on top ($404 + $35). */
  const normal = w.order('Norma Normal', { items: items2, due: 40400 });
  await w.measure(normal, 51);
  const an = await w.ackFor(normal); const sn = await sheet(normal);
  eq('a normal order: the total is the amount due plus the fee', [an.ack_fee.fee_cents, an.ack_fee.total_cents, totalOf(an.suggested_text)], [3500, 43900, 43900]);
  eq('  the fee sheet says the same figure and the same words', [sn.proposed_total_cents, totalOf(sn.fee_text)], [43900, 43900]);

  /* HAND-SET FINAL TOTAL that already includes the fee: the total IS that figure, nothing is added. Set before the drive
     was measured, and set after it (the measurement's snapshot of the wood is then stale). */
  const fin = w.order('Fiona Final', { items: items2, due: 40400, extra: { amount_override_cents: 42000, pricing_treatment: 'FINAL_TOTAL' } });
  await w.measure(fin, 51);
  const af = await w.ackFor(fin); const sf = await sheet(fin);
  eq('a hand-set FINAL TOTAL of $420 (fee inside): the confirmation says $420, not $455', [af.ack_fee.fee_cents, af.ack_fee.total_cents, totalOf(af.suggested_text)], [3500, 42000, 42000]);
  eq('  the fee sheet agrees: the total, the text and the line under it', [sf.proposed_total_cents, totalOf(sf.fee_text), /set by hand with the fee included: \$420\.00/.test(sf.total_line || '')], [42000, 42000, true]);
  eq('  and the fee itself is unchanged by it', [sf.recommended_fee_cents], [3500]);

  const later = w.order('Lena Later', { items: items2, due: 40400 });
  await w.measure(later, 51);                                       // measured at $404 ...
  w.raw.prepare(`UPDATE orders SET amount_override_cents = 41000, pricing_treatment = 'FINAL_TOTAL' WHERE id = ?`).run(later);   // ... then a final total is set by hand
  const al = await w.ackFor(later);
  eq('a FINAL TOTAL set after the drive was measured: the confirmation says that figure ($410), not the old snapshot plus the fee', [al.ack_fee.total_cents, totalOf(al.suggested_text)], [41000, 41000]);

  /* HAND-SET PRICE THAT EXCLUDES THE FEE (a base price, or an override nobody classified): the price plus the fee. */
  const base = w.order('Bea Base', { items: items2, due: 40400, extra: { amount_override_cents: 38000, pricing_treatment: 'BASE_PRICE' } });
  await w.measure(base, 51);
  const ab = await w.ackFor(base); const sb = await sheet(base);
  eq('a hand-set BASE price of $380: the confirmation says $380 + $35 = $415', [ab.ack_fee.total_cents, totalOf(ab.suggested_text)], [41500, 41500]);
  eq('  the fee sheet agrees', [sb.proposed_total_cents, totalOf(sb.fee_text)], [41500, 41500]);
  const legacy = w.order('Lee Legacy', { items: items2, due: 40400, extra: { amount_override_cents: 38000 } });
  await w.measure(legacy, 51);
  eq('an override nobody classified is the wood, as before: $380 + $35 = $415', (await w.ackFor(legacy)).ack_fee.total_cents, 41500);

  /* A FINAL TOTAL with no price known cannot happen (an override is a price); a $0 final total is still a price. */
  const comp = w.order('Cy Comped', { items: items2, due: 40400, extra: { amount_override_cents: 0, pricing_treatment: 'FINAL_TOTAL' } });
  await w.measure(comp, 51);
  eq('a final total of $0 says $0, not the fee', (await w.ackFor(comp)).ack_fee.total_cents, 0);

  /* ONE CALCULATION: the confirmation and the sheet draw the total from the same helper. */
  const src = readFileSync(join(ROOT, 'functions/_lib/ack-context.mjs'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  ok('the confirmation code does not add the fee itself', !/\+\s*(fee|figures\.fee_cents)|total\s*=.*\+/.test(src), null);
}

/* ============================================================================ 4. ONE TASK */
console.log('\n== 4. one task: the separate fee card is folded into the unsent confirmation ==');
let folded;
{
  const w = world();
  const id = w.order('Shawn Fixture');
  await w.measure(id, 51);
  const t = await w.today_();
  const feeCards = (t.needs_you || []).filter((n) => n.obligation_type === 'LONG_DISTANCE_PRICE_REQUIRED' && n.entity_id === id);
  const ackCards = (t.needs_you || []).filter((n) => n.type === 'CUSTOMER_MESSAGE_ACK' && n.order_id === id);
  eq('TODAY has ONE card for the order: the confirmation, and no separate fee card', [ackCards.length, feeCards.length], [1, 0]);
  ok('  the confirmation card says it carries the fee', /WITH THE \$20 LONG-DISTANCE FEE/.test(ackCards[0].detail), ackCards[0].detail);
  eq('  the obligation underneath is still open (it feeds the alert and the gate), exactly one', (t.obligations || []).filter((o) => o.type === 'LONG_DISTANCE_PRICE_REQUIRED' && o.entity_id === id).length, 1);
  eq('  and it is Lyle’s card', [ackCards[0].owner, ackCards[0].area], ['OPERATOR', 'OPERATIONS']);

  const list = (await w.call(distanceGet, 'GET', '/api/operator/distance')).data;
  const row = list.orders.find((o) => o.order_id === id);
  eq('the fee list marks it as folded and does not count it as a fee text to send', [row.confirmation_unsent, row.phase, list.to_text], [true, 'TEXT', 0]);

  /* Once the confirmation is sent without the fee, the fee card returns by itself. */
  w.raw.prepare(`INSERT INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
                 VALUES ('com_x', ?, 'ACK_SENT', 'SMS', 'Hi, we got it', 'OPERATOR', 'OPERATOR', 'SENT', ?, ?)`).run(id, NOW, NOW);
  const t2 = await w.today_();
  eq('if the confirmation went without the fee, the fee card is back (one card, the fee text)',
    [(t2.needs_you || []).filter((n) => n.type === 'CUSTOMER_MESSAGE_ACK' && n.order_id === id).length,
     (t2.needs_you || []).filter((n) => n.obligation_type === 'LONG_DISTANCE_PRICE_REQUIRED' && n.entity_id === id).length], [0, 1]);
  const row2 = (await w.call(distanceGet, 'GET', '/api/operator/distance')).data.orders.find((o) => o.order_id === id);
  eq('  and the fee list offers it as a fee text again', [row2.confirmation_unsent, row2.phase], [false, 'TEXT']);
  folded = id;
}
{
  /* A far order whose confirmation CANNOT be sent from here (no number to text) is not folded: the fee card stays, so the fee is
     never left with nobody able to act on it. */
  const w = world();
  const id = w.order('Nora Nophone', { phone: false });
  await w.measure(id, 51);
  const t = await w.today_();
  eq('no number to text: no folding, the fee card is still there and the confirmation carries no fee',
    [(t.needs_you || []).filter((n) => n.obligation_type === 'LONG_DISTANCE_PRICE_REQUIRED' && n.entity_id === id).length,
     ((await w.ackFor(id)) || {}).ack_fee], [1, null]);
}
{
  /* The day card. */
  const w = world();
  const id = w.order('Shawn Fixture');
  await w.measure(id, 51);
  const { loadDayFacts, dayCycle } = await import('../../functions/_lib/day-cycle.mjs');
  const messages = await w.due(LYLE);
  const facts = await loadDayFacts(w.db, DAY, { today, have: { messagesDue: messages } });
  const cyc = dayCycle(facts, { viewer: 'OPERATOR', today });
  eq('the day card\u2019s ORDERS stage is one thing: text the confirmation, with the fee',
    [cyc.stage, cyc.concern.code, cyc.action.act, cyc.action.mtype, cyc.action.id, cyc.owner], ['ORDERS', 'FEE_IN_CONFIRMATION', 'msg-open', 'ACK_SENT', id, 'OPERATOR']);
  eq('  counted once, not as a fee text plus a thank-you', cyc.concern.count, 1);
  /* The same day for an order whose confirmation went before the fee was known: the fee text is its own action again. */
  const w2 = world();
  const id2 = w2.order('Early Acked', { status: 'ACKNOWLEDGED' });
  await w2.measure(id2, 51);
  const cyc2 = dayCycle(await loadDayFacts(w2.db, DAY, { today, have: { messagesDue: await w2.due(LYLE) } }), { viewer: 'OPERATOR', today });
  eq('an order acknowledged before it was measured keeps the separate fee text on the day card', [cyc2.concern.code, cyc2.action.act], ['FEE_TEXT_TO_SEND', 'fee-text-open']);
}

/* ============================================================================ 5. THE PUSH */
console.log('\n== 5. the fee alert opens the confirmation while it is unsent ==');
{
  const w = world();
  await writeRules(w.db, { quiet: { on: false } }, { actor: 'TEST' });
  const id = w.order('Colin Fixture');
  await w.measure(id, 51);
  await syncOperatorEvents(w.db, w.env, { throttle: false });
  await dispatchPending(w.db, w.env, {});
  /* new-order-push-1 (Lyle, 2026-11-02): Lyle's phone hears the new order, and only that; the fee push is Bray's. Both
     open the same confirmation, which carries the fee. */
  const lockJ = await latestPushFor(w.db, 'https://push.test/lyle');
  eq('Lyle\u2019s phone: the new order, opening its confirmation', [lockJ.title, lockJ.target.open, lockJ.target.order_id],
     ['New order: Mr. Fixture', 'ack', id]);
  ok('  and nothing else is handed to Lyle\u2019s phone', (await latestPushFor(w.db, 'https://push.test/lyle')) === null);
  const lock = await latestPushFor(w.db, 'https://push.test/bray');
  eq('the fee push to Bray, urgent, with the fee in it', [lock.title, lock.body], ['Fee needed: Mr. Fixture’s order', '51 minutes away. Text them the $20 fee before we plan the day. Tap to open it.']);
  eq('  its target is the CONFIRMATION (an unsent one carries the fee)', [lock.target.screen, lock.target.open, lock.target.order_id, lock.target.target_type], ['today', 'ack', id, 'order']);
  ok('  and the address says so', lock.url.indexOf('#to=today&open=ack&order=' + id) !== -1, lock.url);

  /* After the confirmation is sent WITH the fee: the alert goes quiet (waiting on the answer). The next alert for the
     same order, if any, opens the fee sheet. */
  const acked = w.order('Ann Acked', { status: 'ACKNOWLEDGED' });
  await w.measure(acked, 55);
  await syncOperatorEvents(w.db, w.env, { throttle: false });
  await dispatchPending(w.db, w.env, {});
  const lock2 = await latestPushFor(w.db, 'https://push.test/bray');
  eq('an order acknowledged before the fee was known keeps the separate fee text: the alert opens the fee sheet',
    [lock2.target.open, lock2.target.order_id], ['fee', acked]);
}

/* ============================================================================ 6. SENDING IT */
console.log('\n== 6. I SENT THIS TEXT records the fee as texted, exactly as the fee sheet does ==');
{
  const w = world();
  const viaSheet = w.order('Sheet Path');
  const viaAck = w.order('Ack Path');
  /* Same drive, same package: the two paths must leave the same trace. Acknowledge the first before measuring so the
     fee sheet is its path. */
  w.raw.prepare(`UPDATE orders SET order_status = 'ACKNOWLEDGED' WHERE id = ?`).run(viaSheet);
  await w.measure(viaSheet, 51);
  await w.measure(viaAck, 51);
  const s = await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'SENT', order_id: viaSheet });
  eq('the fee sheet’s I SENT IT records a QUOTED row', [s.status, s.data.state], [200, 'QUOTED']);

  const card = await w.ackFor(viaAck);
  const r = await w.call(messagesDuePost, 'POST', '/api/operator/messages-due', { order_id: viaAck, type: 'ACK_SENT', body_text: card.suggested_text, idempotency_key: 'ack-' + viaAck });
  eq('the confirmation is recorded', [r.status, r.data.recorded], [200, true]);
  eq('  and says the fee was recorded as texted', r.data.fee_quote && [r.data.fee_quote.recorded, r.data.fee_quote.state, r.data.fee_quote.quoted_fee_cents], [true, 'QUOTED', 2000]);

  const cols = 'one_way_minutes, road_miles, package, order_je, computed_trips, expected_trips, subtotal_cents, estimated_cost_cents, policy_version, recommended_fee_cents, quoted_fee_cents, approved_by, overridden, override_reason, service_mode, outcome, outcome_at, quoted_by';
  const q1 = w.raw.prepare(`SELECT ${cols} FROM delivery_fee_quotes WHERE order_id = ?`).get(viaSheet);
  const q2 = w.raw.prepare(`SELECT ${cols} FROM delivery_fee_quotes WHERE order_id = ?`).get(viaAck);
  eq('the quote the confirmation wrote is the quote the fee sheet writes (every column that is not an id or a time)', q2, q1);
  eq('  exactly one quote for the order', w.raw.prepare(`SELECT COUNT(*) AS n FROM delivery_fee_quotes WHERE order_id = ?`).get(viaAck).n, 1);
  const a1 = w.raw.prepare(`SELECT action, after_json FROM audit_log WHERE entity_id = ? AND action = 'DELIVERY_FEE_TEXT_SENT'`).get(viaAck);
  ok('  audited as the fee text sent, saying it went in the confirmation', a1 && /"via":"CONFIRMATION"/.test(a1.after_json), a1);
  const c1 = w.raw.prepare(`SELECT type, status, body_text FROM communication_events WHERE order_id = ?`).all(viaAck);
  eq('  the confirmation is a SENT ACK_SENT event carrying the fee in its words', [c1.length, c1[0].type, c1[0].status, /\$20 long-distance delivery fee/.test(c1[0].body_text)], [1, 'ACK_SENT', 'SENT', true]);
  eq('  the order is acknowledged', w.raw.prepare('SELECT order_status FROM orders WHERE id = ?').get(viaAck).order_status, 'ACKNOWLEDGED');
  const o1 = w.raw.prepare(`SELECT summary, urgency FROM operator_obligations WHERE type = 'LONG_DISTANCE_PRICE_REQUIRED' AND entity_id = ? AND completed_at IS NULL`);
  eq('  the card is now "waiting on <name> about the fee", the same words the fee sheet path gives', [o1.get(viaAck).summary, o1.get(viaSheet).summary], ['Waiting on Ack about the $20 fee', 'Waiting on Sheet about the $20 fee']);

  /* Again: one quote, not two. */
  const again = await w.call(messagesDuePost, 'POST', '/api/operator/messages-due', { order_id: viaAck, type: 'ACK_SENT', body_text: card.suggested_text, idempotency_key: 'ack-' + viaAck });
  eq('a second tap changes nothing (one confirmation, one quote)', [again.data.already, w.raw.prepare(`SELECT COUNT(*) AS n FROM delivery_fee_quotes WHERE order_id = ?`).get(viaAck).n], [true, 1]);

  /* The other door (the orders door) does the same. */
  const viaOrders = w.order('Orders Door');
  await w.measure(viaOrders, 60);
  const prev = (await w.call(ackPost, 'POST', '/api/operator/orders/' + viaOrders + '/acknowledge', { preview: true }, { orderId: viaOrders })).data;
  const sent = await w.call(ackPost, 'POST', '/api/operator/orders/' + viaOrders + '/acknowledge', { confirm_sent: true, body_text: prev.suggested_text, idempotency_key: 'o-' + viaOrders }, { orderId: viaOrders });
  eq('the orders door records the fee too', [sent.status, sent.data.fee_quote && sent.data.fee_quote.recorded, w.raw.prepare(`SELECT quoted_fee_cents AS f FROM delivery_fee_quotes WHERE order_id = ?`).get(viaOrders).f], [200, true, 3000]);

  /* The TODAY card and the alert: nothing left to text. */
  const t = await w.today_();
  eq('TODAY: no confirmation card and no "text the fee" card for it; the card waits on the answer',
    [(t.needs_you || []).filter((n) => n.type === 'CUSTOMER_MESSAGE_ACK' && n.order_id === viaAck).length,
     (t.needs_you || []).filter((n) => n.obligation_type === 'LONG_DISTANCE_PRICE_REQUIRED' && n.entity_id === viaAck && /^Text /.test(n.title)).length], [0, 0]);
  const list = (await w.call(distanceGet, 'GET', '/api/operator/distance')).data;
  const rowA = list.orders.find((o) => o.order_id === viaAck);
  eq('the fee list shows it WAITING for an answer, as after the fee sheet', [rowA.phase, rowA.confirmation_unsent, rowA.fee_quote && rowA.fee_quote.quoted_fee_cents], ['WAITING', false, 2000]);
}
{
  /* A TEXT WHOSE FEE WAS REWRITTEN AWAY records no fee. */
  const w = world();
  const id = w.order('Edit Path');
  await w.measure(id, 51);
  const r = await w.call(messagesDuePost, 'POST', '/api/operator/messages-due', { order_id: id, type: 'ACK_SENT', body_text: 'Hi Edit, this is Lyle with High School Firewood. Thanks, we got your order.', idempotency_key: 'e-' + id });
  eq('a confirmation sent without the fee in it is recorded as a confirmation', [r.status, r.data.recorded], [200, true]);
  eq('  but no fee is recorded as texted, and it says why', [r.data.fee_quote.recorded, /does not state the fee/.test(r.data.fee_quote.reason)], [false, true]);
  eq('  no quote exists; the fee text is still owed', w.raw.prepare(`SELECT COUNT(*) AS n FROM delivery_fee_quotes`).get().n, 0);
  const t = await w.today_();
  eq('  and the fee card is back on TODAY', (t.needs_you || []).filter((n) => n.obligation_type === 'LONG_DISTANCE_PRICE_REQUIRED' && n.entity_id === id).length, 1);
  /* $20 inside $200 is not the fee. */
  const id2 = w.order('Near Miss');
  await w.measure(id2, 51);
  const r2 = await w.call(messagesDuePost, 'POST', '/api/operator/messages-due', { order_id: id2, type: 'ACK_SENT', body_text: 'Hi Near, this is Lyle. Your total is $200 and we got your order.', idempotency_key: 'n-' + id2 });
  eq('a figure that merely contains the fee ("$200" for a "$20" fee) is not the fee', r2.data.fee_quote.recorded, false);
}
{
  /* ALREADY HANDLED (a phone call) and an ADDRESS confirmation record no fee. */
  const w = world();
  const a = w.order('Call Path');
  await w.measure(a, 51);
  const r = await w.call(messagesDuePost, 'POST', '/api/operator/messages-due', { order_id: a, type: 'ACK_SENT', action: 'ALREADY_HANDLED', channel: 'CALL', note: 'spoke to him', idempotency_key: 'c-' + a });
  eq('ALREADY HANDLED (a call) records the confirmation as handled and no fee text', [r.data.recorded, r.data.fee_quote, w.raw.prepare(`SELECT COUNT(*) AS n FROM delivery_fee_quotes`).get().n], [true, null, 0]);
  const b = w.order('Address Path');
  await w.measure(b, null);
  const card = await w.ackFor(b);
  const r2 = await w.call(messagesDuePost, 'POST', '/api/operator/messages-due', { order_id: b, type: 'ACK_SENT', body_text: card.suggested_text, idempotency_key: 'a-' + b });
  eq('an address confirmation is recorded and writes no fee quote', [r2.data.recorded, r2.data.fee_quote, w.raw.prepare(`SELECT COUNT(*) AS n FROM delivery_fee_quotes`).get().n], [true, null, 0]);
  /* Measured later: the separate fee text is the path, exactly as before. */
  await w.measure(b, 58);
  const t = await w.today_();
  eq('the address was confirmed first, the drive measured later: the separate fee card appears (the confirmation is already sent)',
    [(t.needs_you || []).filter((n) => n.obligation_type === 'LONG_DISTANCE_PRICE_REQUIRED' && n.entity_id === b && /^Text /.test(n.title)).length], [1]);
}

/* ============================================================================ 7. THE GATE AND THE FOLLOW-UP */
console.log('\n== 7. the planner still refuses it until the fee is accepted; the follow-up behaves as if the fee text went out ==');
{
  const w = world();
  const id = w.order('Gate Fixture');
  await w.measure(id, 51);
  ins(w.raw, 'drivers', { id: 'drv_g', display_name: 'ZZ Gate Driver', phone: '(555) 019-0001', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', preferred_group: 0, created_at: NOW, updated_at: NOW });
  await w.call(trucksPost, 'POST', '/api/operator/trucks', { driver_id: 'drv_g', truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'Gate fixture. Not a real measurement.' });
  await w.call(availabilityPost, 'POST', '/api/operator/availability', { date: DAY, driver_id: 'drv_g', response: 'YES' });
  const refused = async () => {
    const pf = await preflight(w.db, { date: DAY, assignments: [{ driver_id: 'drv_g', stops: [{ order_id: id }] }] });
    return (pf.problems || []).filter((p) => p.kind === 'LONG_DISTANCE_PRICE_REQUIRED' && p.order_id === id).length;
  };
  eq('before anything is sent: refused by name', await refused(), 1);
  const card = await w.ackFor(id);
  await w.call(messagesDuePost, 'POST', '/api/operator/messages-due', { order_id: id, type: 'ACK_SENT', body_text: card.suggested_text, idempotency_key: 'g-' + id });
  eq('the confirmation with the fee is sent: STILL refused (a told fee is not an accepted fee)', await refused(), 1);
  eq('  the order still waits on the fee', w.raw.prepare('SELECT distance_state, distance_fee_cents FROM orders WHERE id = ?').get(id), { distance_state: 'AWAITING_DISTANCE_FEE_APPROVAL', distance_fee_cents: null });

  /* NO ANSWER after 24 h: the follow-up an ordinary fee text gets. */
  w.raw.prepare(`UPDATE delivery_fee_quotes SET quoted_at = ? WHERE order_id = ?`).run(new Date(Date.now() - 25 * 3600000).toISOString(), id);
  await syncOperatorEvents(w.db, w.env, { throttle: false });
  const na = w.raw.prepare(`SELECT event_type, owner FROM operator_events WHERE event_type = 'LONG_DISTANCE_NO_ANSWER'`).get();
  eq('a day with no answer raises the "has not answered the fee" follow-up for Lyle, as after a fee text', na && [na.event_type, na.owner], ['LONG_DISTANCE_NO_ANSWER', 'OPERATOR']);

  /* The customer says yes: the same accept path, then it is allowed. */
  const yes = await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'OUTCOME', order_id: id, outcome: 'ACCEPTED' });
  eq('their YES is recorded the way it always was', [yes.status, yes.data.outcome], [200, 'ACCEPTED']);
  eq('and only now is the order allowed to be planned', await refused(), 0);
  eq('  the fee is on the order', w.raw.prepare('SELECT distance_state, distance_fee_cents FROM orders WHERE id = ?').get(id), { distance_state: 'FEE_ACCEPTED', distance_fee_cents: 2000 });
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
