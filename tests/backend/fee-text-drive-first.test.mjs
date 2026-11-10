/* THE FEE TEXT IS ONE TEXT IN LYLE'S WORDS: THE ORDER CONFIRMATION WITH THE FEE IN IT (fee-text-1, OWNER/LYLE 2026-11-03).
 *
 * The owner saw customers measure the drive with our Google Business link, which shows a Cumming address; the wood is
 * stored in Ball Ground and the fee is measured from there. Lyle, who sends every customer text, then wrote the one text a
 * far order gets: First the thanks and the day, Second the fee ("your address is about a 46-minute drive from where we
 * store your firewood in Ball Ground. Delivery is free within 45 minutes, so ..."), the day-before line, cash, thanks.
 * Bray (11/3): the text still says the REAL drive, in plain words (driveWords). Paragraphs, a blank line between them. After their YES
 * nothing else is owed: no second confirmation.
 *
 * Against the real schema in memory, calling the real modules and handlers:
 *
 *   0. THE DRIVE IN WORDS 46 -> "about a 46-minute drive", 60 -> "about an hour's drive", 79 and 80 -> "about a 1 hour
 *                         and 20 minute drive", 92 -> "about a 1 hour and 30 minute drive" (past an hour: nearest 5)
 *   1. LYLE'S TEXT        Mr. Brown (Rafe Brown, a Junior, $20 fee, $315 total), word for word, from the confirmation
 *   2. EVERY SHAPE        no day = the day question instead of the day; a mixed cart names its packages; Bray signs as Bray;
 *                         the drive in words; never "barn"; plain ASCII; the copy check accepts it
 *   3. EVERY DOOR         the fee sheet, the different-fee draft and the decision sheet's message carry the same fee sentence
 *   4. AFTER THE YES      I SENT THIS TEXT records ONE ACK_SENT and the fee as texted; ACCEPTED or WAIVED leaves no card
 *                         asking for another confirmation (messages-due, TODAY, the shared queue)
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
const FEE_PARA = (fee, total, drive) => 'Second, your address is ' + drive + ' from where we store your firewood in Ball Ground. ' +
  'Delivery is free within 45 minutes, so delivery to you has a ' + fee + ' long-distance delivery fee' + (total ? ', and your total would be ' + total : '') +
  '. Does that work for you? Just reply YES and we will get you on the schedule.';
const TAIL = '\n\nWe\'ll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of.' +
  '\n\nWe prefer cash, paid to your driver once it\'s delivered.\n\nThanks again for choosing High School Firewood!';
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
    /^Hi Ms\. Larkspur, this is Bray with High School Firewood\. Your address is more than a 45-minute drive from where we store your firewood in Ball Ground\. Delivery is free within 45 minutes/
      .test(feeQuoteText({ feeCents: 7000, totalCents: 17900, customerName: 'Rebecca Larkspur', actor: 'OPERATOR' })));
}

/* ============================================================================ 1. LYLE'S TEXT */
console.log('\n== 1. Lyle’s text, word for word (Mr. Brown, a Junior, $20, $315) ==');
let brownText;
{
  /* The template itself, on Lyle's example day (Saturday, November 7): the builder, no database. */
  const t = acknowledgmentText({ customer_name: 'Rafe Brown', title: 'Mr.', planned_date: '2026-11-07', requested_date: '2026-11-07',
    ack_ctx: { kind: 'FEE', fee_cents: 2000, total_cents: 31500, minutes: 46, package_words: 'a Junior' } }, { actor: 'OPERATOR' });
  eq('the owner’s template, exactly', t,
    'Hi Mr. Brown, this is Bray with High School Firewood. First, I want to thank you so much for your order of a Junior! Your delivery is on Saturday, November 7.\n\n' +
    'Second, your address is about a 46-minute drive from where we store your firewood in Ball Ground. Delivery is free within 45 minutes, so delivery to you has a $20 long-distance delivery fee, and your total would be $315. Does that work for you? Just reply YES and we will get you on the schedule.\n\n' +
    'We\'ll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of.\n\n' +
    'We prefer cash, paid to your driver once it\'s delivered.\n\n' +
    'Thanks again for choosing High School Firewood!');

  /* The same through the real due list: a NEW order, measured at 46 minutes. */
  const w = world();
  const brown = w.order('Rafe Brown', { title: 'Mr.' });
  await w.measure(brown, 46, 33);
  const a = await w.ackFor(brown);
  brownText = a.suggested_text;
  eq('Mr. Brown: 46 minutes, $20, total $315, carried by the confirmation', [a.ack_fee.kind, a.ack_fee.minutes, a.ack_fee.fee_cents, a.ack_fee.total_cents], ['FEE', 46, 2000, 31500]);
  eq('  the due list’s text is Lyle’s shape on the order’s day', brownText,
    'Hi Mr. Brown, this is Bray with High School Firewood. First, I want to thank you so much for your order of a Junior! ' + DAY_LINE + '\n\n' + FEE_PARA('$20', '$315', 'about a 46-minute drive') + TAIL);
  /* No title recorded: "Rafe" (one L) is not on the obvious-name list ("russell" is), so the existing rule greets by first
     name. Recording Mr. on the order gives "Mr. Brown". */
  const brown2 = w.order('Rafe Brown');
  await w.measure(brown2, 46, 33);
  const t2 = (await w.ackFor(brown2)).suggested_text;
  ok('  with no title recorded the existing rule greets "Hi Rafe" (record Mr. for "Mr. Brown")', /^Hi Rafe, this is Bray with High School Firewood\. First, I want/.test(t2), t2);
}

/* ============================================================================ 2. EVERY SHAPE */
console.log('\n== 2. the shapes: no day, a mixed cart, the sender, nothing printed that Lyle did not write ==');
{
  const w = world();
  const noDay = w.order('Nadia Noday', { title: 'Ms.', day: null });
  await w.measure(noDay, 52);
  const nd = (await w.ackFor(noDay)).suggested_text;
  eq('no day yet: the day sentence is dropped and the day is asked, as in the plain confirmation', nd.split('\n\n')[0],
    'Hi Ms. Noday, this is Bray with High School Firewood. First, I want to thank you so much for your order of a Junior! What day works best for your delivery?');
  ok('  the rest is Lyle’s shape', nd.split('\n\n').slice(1).join('\n\n') === FEE_PARA('$20', '$315', 'about a 52-minute drive') + TAIL, nd);

  const mixed = w.order('Shawn Fixture', { items: [{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }], due: 40400 });
  await w.measure(mixed, 51);
  const mx = await w.ackFor(mixed);
  eq('a mixed cart names its packages the way every confirmation does, with the cart’s fee and total', mx.suggested_text.split('\n\n').slice(0, 2),
    ['Hi Mr. Fixture, this is Bray with High School Firewood. First, I want to thank you so much for your order of a Junior and a Sophomore! ' + DAY_LINE,
      FEE_PARA('$35', '$439', 'about a 51-minute drive')]);

  const asBray = (await customerMessagesDue(w.db, { identity: 'BRAY' })).find((m) => m.order_id === mixed);
  ok('signed by whoever is signed in (Bray reads "this is Bray")', /^Hi Mr\. Fixture, this is Bray with High School Firewood\. First, I want/.test(asBray.suggested_text), asBray.suggested_text);

  const timed = w.order('Tina Timed', { time: '9:00 AM-11:00 AM' });
  await w.measure(timed, 79, 55);
  const tm = (await w.ackFor(timed)).suggested_text;
  ok('a promised time changes nothing in it (Lyle’s text asks only about the fee)', tm.split('\n\n').length === 5 && !/earliest and latest/.test(tm), tm);

  ok('79 minutes reads "about a 1 hour and 20 minute drive"', tm.includes('your address is about a 1 hour and 20 minute drive from where we store'), tm);
  for (const [label, t] of [['Mr. Brown', brownText], ['no day', nd], ['mixed', mx.suggested_text], ['79 minutes', tm]]) {
    ok(label + ': five paragraphs, a blank line between each', t.split('\n\n').length === 5 && !/\n{3,}/.test(t) && !/[^\n]\n[^\n]/.test(t), t);
    ok(label + ': the real drive in plain words, from where the wood is stored, then the free 45 minutes', /your address is about a (\d+-minute|1 hour and \d+ minute) drive from where we store your firewood in Ball Ground\. Delivery is free within 45 minutes, so delivery to you has a \$/.test(t), t);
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
  eq('the fee sheet (an order already confirmed without a fee): the greeting and Lyle’s fee sentence', row.fee_text,
    'Hi Mr. Fixture, this is High School Firewood. Your address is about an hour\'s drive from where we store your firewood in Ball Ground. Delivery is free within 45 minutes, so delivery to you has a $30 long-distance delivery fee, and your total would be $325. Does that work for you? Just reply YES and we will get you on the schedule.');
  eq('  signed by Lyle when Lyle is signed in', feeQuoteText({ feeCents: 7000, totalCents: 17900, minutes: 79, customerName: 'Rebecca Larkspur', actor: 'OPERATOR' }),
    'Hi Ms. Larkspur, this is Bray with High School Firewood. Your address is about a 1 hour and 20 minute drive from where we store your firewood in Ball Ground. Delivery is free within 45 minutes, so delivery to you has a $70 long-distance delivery fee, and your total would be $179. Does that work for you? Just reply YES and we will get you on the schedule.');
  const texts = { 'fee sheet (fee_text)': row.fee_text, 'decision sheet (customer_message)': row.customer_message, 'different-fee draft': draft.fee_text,
    'customerFeeText': customerFeeText({ surchargeCents: 3000, totalCents: 32500, minutes: 60, customerName: 'Shawn Fixture', actor: 'OPERATOR' }) };
  for (const [k, t] of Object.entries(texts)) {
    ok(k + ': "Your address is about an hour\'s drive from where we store your firewood in Ball Ground."',
      typeof t === 'string' && t.includes('Your address is about an hour\'s drive from where we store your firewood in Ball Ground. Delivery is free within 45 minutes, so delivery to you has a $'), t);
    ok(k + ': ends "Just reply YES ...", never "barn"', typeof t === 'string' && t.endsWith('Just reply YES and we will get you on the schedule.') && !/barn/i.test(t), t);
  }
  ok('  the different fee is the one in the draft', /\$40 long-distance delivery fee, and your total would be \$335\./.test(draft.fee_text), draft.fee_text);
}

/* ============================================================================ 4. AFTER THE YES */
console.log('\n== 4. after their YES nothing else is owed ==');
{
  const w = world();
  const id = w.order('Rafe Brown', { title: 'Mr.' });
  await w.measure(id, 46, 33);
  const first = await w.ackFor(id);
  const r1 = await w.send(id, first.suggested_text);
  eq('the text is recorded as the confirmation, and the fee as texted', [r1.status, r1.data.recorded, r1.data.fee_quote && r1.data.fee_quote.recorded], [200, true, true]);
  eq('  ONE ACK_SENT carrying the words that were sent', w.events(id).filter((e) => e.type === 'ACK_SENT').map((e) => e.body_text), [first.suggested_text]);
  eq('  nothing more is owed while they decide', await w.ackFor(id), null);

  const yes = await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'OUTCOME', order_id: id, outcome: 'ACCEPTED' });
  eq('their YES is recorded the way it always was', [yes.status, yes.data.outcome], [200, 'ACCEPTED']);
  eq('  no second confirmation is owed (messages-due)', await w.ackFor(id), null);
  const md = (await w.call(messagesDueGet, 'GET', '/api/operator/messages-due')).data;
  eq('  the messages-due list has nothing for the order', (md.due || []).filter((d) => d.order_id === id).length, 0);
  const t = (await w.call(todayGet, 'GET', '/api/operator/today')).data;
  const cards = (t.needs_you || []).filter((n) => n.order_id === id && /^CUSTOMER_MESSAGE/.test(n.type));
  eq('  TODAY has no customer-text card for the order (no CONFIRM ORDER, no ACKNOWLEDGE ORDER)', cards.map((c) => c.title), []);
  const q = await messageQueue(w.db, LYLE, { quietHours: false });
  eq('  the shared queue (SEND WITH QUO) has no confirmation for it', (q.items || []).filter((i) => i.order_id === id && i.type === 'ACK').length, 0);
  ok('  no follow-up type exists any more', !w.events(id).some((e) => /FOLLOW_UP/.test(e.type)), w.events(id));
  const r2 = await w.send(id, first.suggested_text);
  eq('a second tap of I SENT THIS TEXT changes nothing', [r2.status, r2.data.already, w.events(id).filter((e) => e.type === 'ACK_SENT').length], [200, true, 1]);
}
{
  const w = world();
  /* WAIVED: they pushed back, Bray waived it. Nothing more is owed either. */
  const waived = w.order('Dana Waived');
  await w.measure(waived, 52);
  await w.send(waived, (await w.ackFor(waived)).suggested_text);
  w.raw.prepare(`UPDATE orders SET distance_state = 'FEE_WAIVED' WHERE id = ?`).run(waived);
  eq('a waived fee: no second confirmation', await w.ackFor(waived), null);
  /* DECLINED: nothing either. */
  const no = w.order('Nora Declined');
  await w.measure(no, 52);
  await w.send(no, (await w.ackFor(no)).suggested_text);
  await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'OUTCOME', order_id: no, outcome: 'DECLINED_FEE' });
  eq('a declined fee: no confirmation card', await w.ackFor(no), null);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
