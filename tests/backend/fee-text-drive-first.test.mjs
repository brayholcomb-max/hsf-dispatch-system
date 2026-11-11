/* THE FIRST TEXT TO A FAR ORDER IS THE FEE, AND ONLY THE FEE (OWNER 11/10; replaced fee-text-1's one long text of 11/3).
 *
 * The wood is stored in Ball Ground and the fee is measured from there; the text says the REAL drive in plain words
 * (driveWords). Owner 11/10: the fee text is FEE ONLY, two paragraphs:
 *
 *   Hi Mr. Brown, this is Bray with High School Firewood. Thank you so much for your order of a Junior!
 *
 *   Your address is about a 46-minute drive from where we store your firewood in Ball Ground. Delivery is free within 45
 *   minutes, so there is a $20 long-distance delivery fee. Does that work for you?
 *
 * No day, no total, no "Just reply YES", no day-before line, no cash line, no second thanks. The plain confirmation goes
 * once they accept the fee.
 *
 * Against the real schema in memory, calling the real modules and handlers:
 *
 *   0. THE DRIVE IN WORDS 46 -> "about a 46-minute drive", 60 -> "about an hour's drive", 79 and 80 -> "about a 1 hour
 *                         and 20 minute drive", 92 -> "about a 1 hour and 30 minute drive" (past an hour: nearest 5)
 *   1. THE TEXT           Mr. Brown (Rafe Brown, a Junior, $20 fee), word for word, from the due list
 *   2. EVERY SHAPE        no day, a mixed cart, a promised time: the same two paragraphs; Bray signs as Bray; never
 *                         "barn"; plain ASCII; the copy check accepts it
 *   3. EVERY DOOR         the fee sheet, the different-fee draft and the decision sheet's message carry the same fee sentence
 *   4. AFTER THE TEXT     I SENT THIS TEXT records the fee as texted and NOT the confirmation; nothing is owed while they
 *                         decide; once ACCEPTED (or WAIVED) the plain confirmation is offered, sent once; DECLINED: nothing
 *
 *   node tests/backend/fee-text-drive-first.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { quoteOrder, raiseDistanceObligations } from '../../functions/api/operator/distance.js';
import { onRequestGet as distanceGet } from '../../functions/api/operator/distance.js';
import { onRequestPost as feePost } from '../../functions/api/operator/delivery-fee.js';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { onRequestPost as messagesDuePost, onRequestGet as messagesDueGet } from '../../functions/api/operator/messages-due.js';
import { customerMessagesDue } from '../../functions/_lib/messages.mjs';
import { messageQueue } from '../../functions/_lib/message-queue.mjs';
import { acknowledgmentCopyProblems, ackDayWords, acknowledgmentText } from '../../functions/_lib/acknowledgment.mjs';
import { driveWords, feeQuoteText, customerFeeText, FEE_SENTENCE_RE } from '../../functions/_lib/long-distance.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 1200) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const realFetch = globalThis.fetch;
globalThis.fetch = async () => ({ status: 201 });
process.on('exit', () => { globalThis.fetch = realFetch; });

const today = businessToday();
const DAY = addDays(today, 5);
const DAY_LINE = 'Your delivery is on ' + ackDayWords(DAY) + '.';
const NOW = new Date().toISOString();
const LYLE = { identity: 'OPERATOR' };
const ENV = { HSF_TEST_CONTROLS: '1', HSF_OPERATOR_TOKEN: 't' };
const FEE_PARA = (fee, drive) => 'Your address is ' + drive + ' from where we store your firewood in Ball Ground. ' +
  'Delivery is free within 45 minutes, so there is a ' + fee + ' long-distance delivery fee. Does that work for you?';
const OPEN = (hi, pkg) => hi + ', this is Bray with High School Firewood. Thank you so much for your order of ' + pkg + '!';
let seq = 0;

function world() {
  const { raw, db } = freshDb();
  const env = { ...ENV, HSF_DB: db };
  const jobs = [];
  const call = async (fn, method, path, body, params = {}) => {
    const res = await fn({ request: new Request('https://x' + path, { method, headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined }), env, params, waitUntil: (p) => { jobs.push(p); } });
    const data = await res.json().catch(() => null);
    await Promise.all(jobs.splice(0));
    return { status: res.status, data };
  };
  const order = (name, { pkg = 'JUNIOR', items = null, due = 29500, title = null, time = null, day = DAY } = {}) => {
    const id = 'ord_f' + (++seq);
    ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: name, title, phone: '(555) 010-' + (3000 + seq),
      address: seq + ' Fixture Rd, Ball Ground, GA 30107', package: pkg, service: 'STACKED', order_status: 'NEW',
      requested_date: day, planned_date: day, time_commitment: time, amount_due_cents: due, data_mode: 'PRODUCTION',
      created_at: NOW, updated_at: NOW });
    (items || [{ package: pkg, quantity: 1 }]).forEach((it, i) =>
      ins(raw, 'order_items', { id: id + '_i' + i, order_id: id, package: it.package, quantity: it.quantity, seq: i + 1, created_at: NOW }));
    return id;
  };
  const measure = async (id, minutes, miles = 30) => {
    const o = raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    await quoteOrder({}, db, o, { statedRoad: { minutes, miles } });
    await raiseDistanceObligations(db);
  };
  const acks = async () => (await customerMessagesDue(db, LYLE)).filter((m) => m.kind === 'ACKNOWLEDGMENT');
  const ackFor = async (id) => (await acks()).find((m) => m.order_id === id) || null;
  const send = (id, body_text, key = 'ack:' + id + ':ACK_SENT') =>
    call(messagesDuePost, 'POST', '/api/operator/messages-due', { order_id: id, type: 'ACK_SENT', body_text, idempotency_key: key });
  const events = (id) => raw.prepare(`SELECT type, status, body_text FROM communication_events WHERE order_id = ? ORDER BY occurred_at, rowid`).all(id);
  return { raw, db, env, call, order, measure, acks, ackFor, send, events };
}

/* ============================================================================ 0. THE DRIVE IN WORDS */
console.log('\n== 0. the drive in plain words (under an hour: the minute; past an hour: the nearest 5 minutes) ==');
{
  const cases = [
    [46, 'about a 46-minute drive'], [46.4, 'about a 46-minute drive'], [51, 'about a 51-minute drive'], [59, 'about a 59-minute drive'],
    [59.6, 'about an hour\'s drive'], [60, 'about an hour\'s drive'], [62, 'about an hour\'s drive'],
    [63, 'about a 1 hour and 5 minute drive'], [79, 'about a 1 hour and 20 minute drive'], [80, 'about a 1 hour and 20 minute drive'],
    [82, 'about a 1 hour and 20 minute drive'], [83, 'about a 1 hour and 25 minute drive'],
    [92, 'about a 1 hour and 30 minute drive'], [118, 'about a 2-hour drive'], [125, 'about a 2 hour and 5 minute drive']
  ];
  for (const [m, words] of cases) eq(m + ' minutes', driveWords(m), words);
  eq('unknown minutes: no words', [driveWords(null), driveWords(undefined), driveWords(''), driveWords(0)], [null, null, null, null]);
  ok('a caller with no minutes still says where the wood is: "more than a 45-minute drive"',
    /^Hi Ms\. Larkspur, this is Bray with High School Firewood\. Your address is more than a 45-minute drive from where we store your firewood in Ball Ground\. Delivery is free within 45 minutes, so there is a \$70 long-distance delivery fee\. Does that work for you\?$/
      .test(feeQuoteText({ feeCents: 7000, totalCents: 17900, customerName: 'Rebecca Larkspur', actor: 'OPERATOR' })));
}

/* ============================================================================ 1. THE TEXT */
console.log('\n== 1. the fee text, word for word (Mr. Brown, a Junior, $20) ==');
let brownText;
{
  const t = acknowledgmentText({ customer_name: 'Rafe Brown', title: 'Mr.', planned_date: '2026-11-07', requested_date: '2026-11-07',
    ack_ctx: { kind: 'FEE', fee_cents: 2000, total_cents: 31500, minutes: 46, package_words: 'a Junior' } }, { actor: 'OPERATOR' });
  eq('the owner’s 11/10 text, exactly', t,
    'Hi Mr. Brown, this is Bray with High School Firewood. Thank you so much for your order of a Junior!\n\n' +
    'Your address is about a 46-minute drive from where we store your firewood in Ball Ground. Delivery is free within 45 minutes, so there is a $20 long-distance delivery fee. Does that work for you?');

  const w = world();
  const brown = w.order('Rafe Brown', { title: 'Mr.' });
  await w.measure(brown, 46, 33);
  const a = await w.ackFor(brown);
  brownText = a.suggested_text;
  eq('Mr. Brown: 46 minutes, $20, carried by the first text', [a.ack_fee.kind, a.ack_fee.minutes, a.ack_fee.fee_cents], ['FEE', 46, 2000]);
  eq('  the due list’s text is the fee text', brownText, OPEN('Hi Mr. Brown', 'a Junior') + '\n\n' + FEE_PARA('$20', 'about a 46-minute drive'));
  const brown2 = w.order('Rafe Brown');
  await w.measure(brown2, 46, 33);
  const t2 = (await w.ackFor(brown2)).suggested_text;
  ok('  with no title recorded the existing rule greets "Hi Rafe" (record Mr. for "Mr. Brown")', /^Hi Rafe, this is Bray with High School Firewood\. Thank you so much/.test(t2), t2);
}

/* ============================================================================ 2. EVERY SHAPE */
console.log('\n== 2. the shapes: no day, a mixed cart, a promised time, the sender: the same two paragraphs ==');
{
  const w = world();
  const noDay = w.order('Nadia Noday', { title: 'Ms.', day: null });
  await w.measure(noDay, 52);
  const nd = (await w.ackFor(noDay)).suggested_text;
  eq('no day yet: no day question either (fee only)', nd, OPEN('Hi Ms. Noday', 'a Junior') + '\n\n' + FEE_PARA('$20', 'about a 52-minute drive'));

  const mixed = w.order('Shawn Fixture', { items: [{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }], due: 40400 });
  await w.measure(mixed, 51);
  const mx = await w.ackFor(mixed);
  eq('a mixed cart names its packages, with the cart’s fee and no total', mx.suggested_text,
    OPEN('Hi Mr. Fixture', 'a Junior and a Sophomore') + '\n\n' + FEE_PARA('$35', 'about a 51-minute drive'));

  const asBray = (await customerMessagesDue(w.db, { identity: 'BRAY' })).find((m) => m.order_id === mixed);
  ok('signed "this is Bray"', /^Hi Mr\. Fixture, this is Bray with High School Firewood\. Thank you so much/.test(asBray.suggested_text), asBray.suggested_text);

  const timed = w.order('Tina Timed', { time: '9:00 AM-11:00 AM' });
  await w.measure(timed, 79, 55);
  const tm = (await w.ackFor(timed)).suggested_text;
  ok('a promised time changes nothing in it', tm === OPEN('Hi Ms. Timed', 'a Junior') + '\n\n' + FEE_PARA('$45', 'about a 1 hour and 20 minute drive') ||
    (tm.split('\n\n').length === 2 && !/earliest and latest/.test(tm)), tm);
  ok('79 minutes reads "about a 1 hour and 20 minute drive"', tm.includes('Your address is about a 1 hour and 20 minute drive from where we store'), tm);
  for (const [label, t] of [['Mr. Brown', brownText], ['no day', nd], ['mixed', mx.suggested_text], ['79 minutes', tm]]) {
    ok(label + ': two paragraphs, a blank line between', t.split('\n\n').length === 2 && !/\n{3,}/.test(t) && !/[^\n]\n[^\n]/.test(t), t);
    ok(label + ': fee only: no day, no total, no reply-YES, no day-before line, no cash line, no second thanks',
      !/Your delivery is on|total|Just reply YES|day before|cash|Thanks again|What day works/i.test(t), t);
    ok(label + ': never "barn", plain ASCII (no curly quotes, no em dash)', !/barn/i.test(t) && /^[\x20-\x7e\n]*$/.test(t), t);
    ok(label + ': the copy check accepts it', acknowledgmentCopyProblems(t).length === 0, acknowledgmentCopyProblems(t));
    ok(label + ': the fee sentence is the one sentence the checks know', FEE_SENTENCE_RE.test(t), t);
  }
}

/* ============================================================================ 3. EVERY DOOR */
console.log('\n== 3. every door that raises a fee says the same fee sentence ==');
{
  const w = world();
  const id = w.order('Shawn Fixture', { due: 29500 });
  w.raw.prepare(`UPDATE orders SET order_status = 'ACKNOWLEDGED' WHERE id = ?`).run(id);
  await w.measure(id, 60);
  const row = (await w.call(distanceGet, 'GET', '/api/operator/distance')).data.orders.find((o) => o.order_id === id);
  const draft = (await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'DRAFT', order_id: id, fee_cents: 4000, reason: 'Repeat' })).data;
  /* The test's token is the break-glass admin, so the sheet signs "this is High School Firewood". */
  eq('the fee sheet (an order already confirmed without a fee): the greeting and the fee sentence', row.fee_text,
    'Hi Mr. Fixture, this is High School Firewood. ' + FEE_PARA('$30', 'about an hour\'s drive'));
  eq('  signed by Bray when the Operator is signed in', feeQuoteText({ feeCents: 7000, totalCents: 17900, minutes: 79, customerName: 'Rebecca Larkspur', actor: 'OPERATOR' }),
    'Hi Ms. Larkspur, this is Bray with High School Firewood. ' + FEE_PARA('$70', 'about a 1 hour and 20 minute drive'));
  const texts = { 'fee sheet (fee_text)': row.fee_text, 'decision sheet (customer_message)': row.customer_message, 'different-fee draft': draft.fee_text,
    'customerFeeText': customerFeeText({ surchargeCents: 3000, totalCents: 32500, minutes: 60, customerName: 'Shawn Fixture', actor: 'OPERATOR' }) };
  for (const [k, t] of Object.entries(texts)) {
    ok(k + ': the same fee sentence', typeof t === 'string' && t.includes('Your address is about an hour\'s drive from where we store your firewood in Ball Ground. Delivery is free within 45 minutes, so there is a $'), t);
    ok(k + ': ends "Does that work for you?", no total, never "barn"', typeof t === 'string' && t.endsWith('Does that work for you?') && !/total|reply YES|barn/i.test(t), t);
  }
  ok('  the different fee is the one in the draft', /\$40 long-distance delivery fee\. Does that work for you\?$/.test(draft.fee_text), draft.fee_text);
}

/* ============================================================================ 4. AFTER THE TEXT */
console.log('\n== 4. the fee first; the plain confirmation once they accept ==');
{
  const w = world();
  const id = w.order('Rafe Brown', { title: 'Mr.' });
  await w.measure(id, 46, 33);
  const first = await w.ackFor(id);
  const r1 = await w.send(id, first.suggested_text);
  eq('I SENT THIS TEXT on the fee text records the fee as texted', [r1.status, r1.data.fee_quote && r1.data.fee_quote.recorded,
    r1.data.fee_quote && r1.data.fee_quote.confirmation_follows], [200, true, true]);
  eq('  and NOT the confirmation (no ACK_SENT)', w.events(id).filter((e) => e.type === 'ACK_SENT').length, 0);
  eq('  one fee quote, QUOTED', w.raw.prepare(`SELECT COUNT(*) AS n FROM delivery_fee_quotes WHERE order_id = ? AND outcome IS NULL`).get(id).n, 1);
  eq('  nothing more is owed while they decide', await w.ackFor(id), null);
  const r2 = await w.send(id, first.suggested_text);
  eq('  a second tap changes nothing (no second quote, no confirmation)', [r2.status, r2.data.already, w.raw.prepare(`SELECT COUNT(*) AS n FROM delivery_fee_quotes WHERE order_id = ?`).get(id).n,
    w.events(id).filter((e) => e.type === 'ACK_SENT').length], [200, true, 1, 0]);

  const yes = await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'OUTCOME', order_id: id, outcome: 'ACCEPTED' });
  eq('their YES is recorded the way it always was', [yes.status, yes.data.outcome], [200, 'ACCEPTED']);
  const plain = await w.ackFor(id);
  ok('  now the plain confirmation is offered (thanks, the day, the day-before line, cash, thanks again)', !!plain && !plain.ack_fee &&
    plain.suggested_text.startsWith(OPEN('Hi Mr. Brown', 'a Junior') + ' ' + DAY_LINE) && /Thanks again for choosing High School Firewood!$/.test(plain.suggested_text) &&
    !FEE_SENTENCE_RE.test(plain.suggested_text), plain);
  const q = await messageQueue(w.db, LYLE, { quietHours: false });
  eq('  on the shared queue too (SEND WITH QUO)', (q.items || []).filter((i) => i.order_id === id && i.type === 'ACK').length, 1);
  const r3 = await w.send(id, plain.suggested_text);
  eq('  sent: ONE ACK_SENT carrying the plain words', [r3.status, w.events(id).filter((e) => e.type === 'ACK_SENT').map((e) => e.body_text)], [200, [plain.suggested_text]]);
  eq('  and nothing more is owed', await w.ackFor(id), null);
  const t = (await w.call(todayGet, 'GET', '/api/operator/today')).data;
  eq('  TODAY has no customer-text card for the order', (t.needs_you || []).filter((n) => n.order_id === id && /^CUSTOMER_MESSAGE/.test(n.type)).map((c) => c.title), []);
}
{
  const w = world();
  const waived = w.order('Dana Waived', { title: 'Ms.' });
  await w.measure(waived, 52);
  await w.send(waived, (await w.ackFor(waived)).suggested_text);
  w.raw.prepare(`UPDATE orders SET distance_state = 'FEE_WAIVED' WHERE id = ?`).run(waived);
  const pw = await w.ackFor(waived);
  ok('a waived fee: the plain confirmation is offered', !!pw && !pw.ack_fee && !FEE_SENTENCE_RE.test(pw.suggested_text), pw);
  const no = w.order('Nora Declined', { title: 'Ms.' });
  await w.measure(no, 52);
  await w.send(no, (await w.ackFor(no)).suggested_text);
  await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'OUTCOME', order_id: no, outcome: 'DECLINED_FEE' });
  eq('a declined fee: no confirmation card', await w.ackFor(no), null);
  const edited = w.order('Ed Edited', { title: 'Mr.' });
  await w.measure(edited, 52);
  const re = await w.send(edited, 'Hi Mr. Edited, this is Bray with High School Firewood. Thanks for your order! We will call you about delivery.');
  eq('a text rewritten without the fee is recorded as the confirmation, as before (the fee still to be texted)',
    [re.status, w.events(edited).filter((e) => e.type === 'ACK_SENT').length, re.data.fee_quote && re.data.fee_quote.recorded], [200, 1, false]);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
