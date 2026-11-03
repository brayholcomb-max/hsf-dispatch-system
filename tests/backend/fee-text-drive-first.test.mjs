/* THE FIRST FEE TEXT SAYS THE DRIVE FROM BALL GROUND, ASKS ONE QUESTION, AND THE CONFIRMATION FOLLOWS THE YES
 * (fee-text-1, OWNER RULE 2026-11-03).
 *
 * The owner saw customers measure the drive with our Google Business link, which shows a Cumming address. The wood is
 * stored in Ball Ground and the fee is measured from there. So the FIRST text that raises a fee says where the storage is
 * and how long the drive is, states the fee and the total, asks ONLY "Does that work for you?" and ends "Thank you!".
 * The day-before line and the cash line come in the follow-up confirmation, once they agree.
 *
 * Against the real schema in memory, calling the real modules and handlers:
 *
 *   1. THE DRIVE IN WORDS   46 -> "about a 46-minute drive", 60 -> "about an hour's drive", 79 and 80 -> "about a 1 hour
 *                           and 20 minute drive", 92 -> "about a 1 hour and 30 minute drive" (past an hour: nearest 5)
 *   2. THE OWNER'S TEXTS    Ms. Larkspur (79 min, $70, Sophomore $109) and Mr. Thornbury (46 min, $20, Junior $295), word for
 *                           word, from the fee sheet and from the first confirmation
 *   3. EVERY DOOR           the fee sheet, the different-fee draft, the decision sheet's message and the confirmation all
 *                           say the drive from Ball Ground; none says "barn", the day-before line or cash
 *   4. THE FOLLOW-UP        after YES the normal confirmation is owed (TODAY card, messages-due, the shared queue), and
 *                           I SENT THIS TEXT records it ONCE as ACK_FOLLOW_UP_SENT; a fee confirmation in the old wording,
 *                           a day-before text already sent, or a declined fee owe none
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
import { waitingBox } from '../../functions/_lib/customer-waits.mjs';
import { acknowledgmentCopyProblems, ackDayWords, ACK_FOLLOW_UP_SENT, FEE_QUESTION_FIRST_SINCE } from '../../functions/_lib/acknowledgment.mjs';
import { driveWords, feeQuoteText, customerFeeText, FEE_SENTENCE_RE } from '../../functions/_lib/long-distance.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 900) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const realFetch = globalThis.fetch;
globalThis.fetch = async () => ({ status: 201 });
process.on('exit', () => { globalThis.fetch = realFetch; });

const today = businessToday();
const DAY = addDays(today, 5);
const DAY_LINE = 'Your delivery is on ' + ackDayWords(DAY) + '.';
const PROMISE = 'We\'ll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of.';
const CASH = '\n\nWe prefer cash, paid to your driver once it\'s delivered.\n\n';
const NOW = new Date().toISOString();
const LYLE = { identity: 'OPERATOR' };
const ENV = { HSF_TEST_CONTROLS: '1', HSF_OPERATOR_TOKEN: 't' };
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
  const order = (name, { pkg = 'JUNIOR', due = 29500, title = null, time = null } = {}) => {
    const id = 'ord_f' + (++seq);
    ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: name, title, phone: '(555) 010-' + (3000 + seq),
      address: seq + ' Fixture Rd, Ball Ground, GA 30107', package: pkg, service: 'STACKED', order_status: 'NEW',
      requested_date: DAY, planned_date: DAY, time_commitment: time, amount_due_cents: due, data_mode: 'PRODUCTION',
      created_at: NOW, updated_at: NOW });
    ins(raw, 'order_items', { id: id + '_i0', order_id: id, package: pkg, quantity: 1, seq: 1, created_at: NOW });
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

/* ============================================================================ 1. THE DRIVE IN WORDS */
console.log('\n== 1. the drive in plain words (under an hour: the minute; past an hour: the nearest 5 minutes) ==');
{
  const cases = [
    [46, 'about a 46-minute drive'], [46.4, 'about a 46-minute drive'], [51, 'about a 51-minute drive'], [59, 'about a 59-minute drive'],
    [59.6, 'about an hour\'s drive'], [60, 'about an hour\'s drive'], [62, 'about an hour\'s drive'],
    [63, 'about a 1 hour and 5 minute drive'], [79, 'about a 1 hour and 20 minute drive'], [80, 'about a 1 hour and 20 minute drive'],
    [82, 'about a 1 hour and 20 minute drive'], [83, 'about a 1 hour and 25 minute drive'],
    [92, 'about a 1 hour and 30 minute drive'], [118, 'about a 2-hour drive'], [125, 'about a 2 hour and 5 minute drive']
  ];
  for (const [m, words] of cases) eq(m + ' minutes', driveWords(m), words);
  eq('unknown minutes: no words (the text then says "more than a 45-minute drive")', [driveWords(null), driveWords(undefined), driveWords(''), driveWords(0)], [null, null, null, null]);
  ok('no fee text is built without saying where the storage is',
    /^Hi Ms\. Larkspur, this is Lyle with High School Firewood\. Our firewood storage is in Ball Ground, which is more than a 45-minute drive from your home\./
      .test(feeQuoteText({ feeCents: 7000, totalCents: 17900, customerName: 'Rebecca Larkspur', actor: 'OPERATOR' })));
}

/* ============================================================================ 2. THE OWNER'S TEXTS */
console.log('\n== 2. the owner’s texts, word for word ==');
let larkspurSheet, thornburyFirst, thornburyFirstNoTitle;
{
  const w = world();
  /* Rebecca Larkspur: a Sophomore ($109), 79 minutes: $2 x 34 = $68, to the nearest $5 = $70; total $179. She was already
     confirmed (the order is ACKNOWLEDGED), so the fee goes as the fee sheet's own text. */
  const larkspur = w.order('Rebecca Larkspur', { pkg: 'SOPHOMORE', due: 10900 });
  w.raw.prepare(`UPDATE orders SET order_status = 'ACKNOWLEDGED' WHERE id = ?`).run(larkspur);
  await w.measure(larkspur, 79, 55);
  const row = (await w.call(distanceGet, 'GET', '/api/operator/distance')).data.orders.find((o) => o.order_id === larkspur);
  larkspurSheet = row.fee_text;
  eq('Ms. Larkspur: 79 minutes, the policy fee $70, the total $179', [row.road_minutes, row.recommended_fee_cents, row.proposed_total_cents], [79, 7000, 17900]);
  eq('  the fee sheet’s text, as the owner approved and sent it (with the sender line the templates use)', larkspurSheet,
    'Hi Ms. Larkspur, this is High School Firewood. Our firewood storage is in Ball Ground, which is about a 1 hour and 20 minute drive from your home. Delivery is free within 45 minutes, so there is a $70 long-distance fee and your total would be $179. Does that work for you? Thank you!');
  eq('  signed by Lyle when Lyle is signed in',
    feeQuoteText({ feeCents: 7000, totalCents: 17900, minutes: 79, customerName: 'Rebecca Larkspur', actor: 'OPERATOR' }),
    'Hi Ms. Larkspur, this is Lyle with High School Firewood. Our firewood storage is in Ball Ground, which is about a 1 hour and 20 minute drive from your home. Delivery is free within 45 minutes, so there is a $70 long-distance fee and your total would be $179. Does that work for you? Thank you!');

  /* Rafe Thornbury: a Junior ($295), 46 minutes: max($20, $2) = $20; total $315. A NEW order: the confirmation is the fee question. */
  const thornbury = w.order('Rafe Thornbury', { title: 'Mr.' });
  await w.measure(thornbury, 46, 33);
  const a = await w.ackFor(thornbury);
  thornburyFirst = a.suggested_text;
  eq('Mr. Thornbury: 46 minutes, $20, total $315, carried by the confirmation', [a.ack_fee.kind, a.ack_fee.minutes, a.ack_fee.fee_cents, a.ack_fee.total_cents], ['FEE', 46, 2000, 31500]);
  eq('  the first contact, the owner’s planned shape word for word', thornburyFirst,
    'Hi Mr. Thornbury, this is Lyle with High School Firewood. Thank you so much for your order of a Junior! Our firewood storage is in Ball Ground, which is about a 46-minute drive from your home. Delivery is free within 45 minutes, so there is a $20 long-distance fee and your total would be $315. Does that work for you? Thank you!');
  /* No title recorded: "Rafe" (one L) is not on the obvious-name list ("russell" is), so the rule greets by first name. */
  const thornbury2 = w.order('Rafe Thornbury');
  await w.measure(thornbury2, 46, 33);
  thornburyFirstNoTitle = (await w.ackFor(thornbury2)).suggested_text;
  ok('  with no title recorded the existing rule greets "Hi Rafe" (record Mr. on the order for "Mr. Thornbury")', /^Hi Rafe, this is Lyle/.test(thornburyFirstNoTitle), thornburyFirstNoTitle);
  for (const [label, t] of [['the fee sheet text', larkspurSheet], ['the first confirmation', thornburyFirst]]) {
    ok(label + ': ONE question, then "Thank you!"', (t.match(/\?/g) || []).length === 1 && t.endsWith('Does that work for you? Thank you!'), t);
    ok(label + ': no day-before line, no cash line, no time or day question, no delivery day', !/day before|prefer cash|earliest and latest|What day|Your delivery is on/i.test(t), t);
    ok(label + ': never "barn", plain ASCII (no curly quotes, no em dash)', !/barn/i.test(t) && /^[\x20-\x7e]*$/.test(t), t);
    ok(label + ': the copy check accepts it', acknowledgmentCopyProblems(t).length === 0, acknowledgmentCopyProblems(t));
    ok(label + ': the fee sentence is the one sentence the checks know', FEE_SENTENCE_RE.test(t), t);
  }
}

/* ============================================================================ 3. EVERY DOOR */
console.log('\n== 3. every door that builds a first fee text says the drive from Ball Ground ==');
{
  const w = world();
  const id = w.order('Shawn Fixture', { due: 29500 });
  w.raw.prepare(`UPDATE orders SET order_status = 'ACKNOWLEDGED' WHERE id = ?`).run(id);
  await w.measure(id, 60);
  const row = (await w.call(distanceGet, 'GET', '/api/operator/distance')).data.orders.find((o) => o.order_id === id);
  const draft = (await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'DRAFT', order_id: id, fee_cents: 4000, reason: 'Repeat' })).data;
  const texts = { 'fee sheet (fee_text)': row.fee_text, 'decision sheet (customer_message)': row.customer_message, 'different-fee draft': draft.fee_text,
    'customerFeeText': customerFeeText({ surchargeCents: 3000, totalCents: 32500, minutes: 60, customerName: 'Shawn Fixture', actor: 'OPERATOR' }) };
  for (const [k, t] of Object.entries(texts)) {
    ok(k + ': "Our firewood storage is in Ball Ground, which is about an hour\'s drive from your home."',
      typeof t === 'string' && t.includes('Our firewood storage is in Ball Ground, which is about an hour\'s drive from your home. Delivery is free within 45 minutes, so there is a $'), t);
    ok(k + ': ends "Does that work for you? Thank you!", nothing about the schedule or cash', typeof t === 'string' && t.endsWith('Does that work for you? Thank you!') && !/schedule|day before|cash|barn/i.test(t), t);
  }
  ok('  the different fee is the one in the draft', /\$40 long-distance fee and your total would be \$335\./.test(draft.fee_text), draft.fee_text);
}

/* ============================================================================ 4. THE FOLLOW-UP */
console.log('\n== 4. after their YES the normal confirmation is owed, once ==');
{
  const w = world();
  const id = w.order('Rafe Thornbury', { title: 'Mr.' });
  await w.measure(id, 46, 33);
  const first = await w.ackFor(id);
  const r1 = await w.send(id, first.suggested_text);
  eq('the fee question is recorded as the confirmation, and the fee as texted', [r1.status, r1.data.recorded, r1.data.fee_quote && r1.data.fee_quote.recorded], [200, true, true]);
  eq('  nothing more is owed while they decide', await w.ackFor(id), null);

  /* They say yes. */
  const yes = await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'OUTCOME', order_id: id, outcome: 'ACCEPTED' });
  eq('their YES is recorded the way it always was', [yes.status, yes.data.outcome], [200, 'ACCEPTED']);
  const fu = await w.ackFor(id);
  ok('the follow-up confirmation is now owed, on the same kind and type', !!fu && fu.ack_follow_up === true && fu.type === 'ACK_SENT' && fu.due_status === 'DUE NOW', fu);
  eq('  the normal confirmation, word for word: the day, the day-before line, the time question, cash, the thanks', fu && fu.suggested_text,
    'Hi Mr. Thornbury, this is Lyle with High School Firewood. Thank you so much for your order of a Junior! ' + DAY_LINE + ' ' + PROMISE +
    ' What\'s the earliest and latest time that works for you?' + CASH + 'Thanks again for choosing High School Firewood!');
  ok('  and it carries no fee figure (the fee was the first text)', fu && fu.ack_fee === null && !/\$/.test(fu.suggested_text), fu && fu.suggested_text);

  const t = (await w.call(todayGet, 'GET', '/api/operator/today')).data;
  const card = (t.needs_you || []).find((n) => n.type === 'CUSTOMER_MESSAGE_ACK' && n.order_id === id);
  ok('TODAY: one Lyle card "CONFIRM ORDER", saying the fee is agreed', !!card && /^CONFIRM ORDER/.test(card.title) && /FEE AGREED/.test(card.detail) && card.ack_follow_up === true && card.owner === 'OPERATOR', card);
  const md = (await w.call(messagesDueGet, 'GET', '/api/operator/messages-due')).data.due.find((d) => d.order_id === id);
  /* The test's token is the break-glass admin, so that door signs "this is High School Firewood". */
  eq('messages-due lists the same text', md && md.suggested_text, fu.suggested_text.replace('this is Lyle with High School Firewood', 'this is High School Firewood'));
  const q = await messageQueue(w.db, LYLE, { quietHours: false });
  const qi = (q.items || []).find((i) => i.order_id === id && i.type === 'ACK');
  eq('the shared queue (SEND WITH QUO) has it under its own key, so an edit of the fee question is never its draft', qi && [qi.key, qi.auto_draft === fu.suggested_text, /fee/.test(qi.why_due)], ['ACK:' + id + ':AGREED', true, true]);

  /* I SENT THIS TEXT, with the sheet's own key (the same key the first confirmation used). */
  const r2 = await w.send(id, fu.suggested_text);
  eq('I SENT THIS TEXT records the follow-up', [r2.status, r2.data.recorded, r2.data.fee_quote], [200, true, null]);
  const ev = w.events(id);
  eq('  as ONE ACK_FOLLOW_UP_SENT after the one ACK_SENT (never a second ACK_SENT)', ev.map((e) => e.type), ['ACK_SENT', ACK_FOLLOW_UP_SENT]);
  eq('  carrying the words that were sent', ev[1].body_text, fu.suggested_text);
  const r3 = await w.send(id, fu.suggested_text);
  eq('a second tap changes nothing', [r3.status, r3.data.already, w.events(id).length], [200, true, 2]);
  eq('the card is gone', await w.ackFor(id), null);
  const t2 = (await w.call(todayGet, 'GET', '/api/operator/today')).data;
  eq('  and off TODAY', (t2.needs_you || []).filter((n) => n.type === 'CUSTOMER_MESSAGE_ACK' && n.order_id === id).length, 0);
  const box = await waitingBox(w.db, LYLE);
  const wr = (box.rows || []).find((r) => r.order_id === id);
  ok('the waiting box now waits on the time window the follow-up asked for', !!wr && (wr.kinds || []).includes('TIME_WINDOW'), wr);
}
{
  const w = world();
  /* WAIVED: they pushed back, Bray waived it. They still need the confirmation. */
  const waived = w.order('Dana Waived');
  await w.measure(waived, 52);
  await w.send(waived, (await w.ackFor(waived)).suggested_text);
  w.raw.prepare(`UPDATE orders SET distance_state = 'FEE_WAIVED' WHERE id = ?`).run(waived);
  ok('a waived fee: the follow-up is owed too', !!(await w.ackFor(waived)) && (await w.ackFor(waived)).ack_follow_up === true);

  /* DECLINED: no follow-up. */
  const no = w.order('Nora Declined');
  await w.measure(no, 52);
  await w.send(no, (await w.ackFor(no)).suggested_text);
  await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'OUTCOME', order_id: no, outcome: 'DECLINED_FEE' });
  eq('a declined fee: no follow-up confirmation', await w.ackFor(no), null);

  /* THE OLD WORDING already told them the day-before line: nothing more is owed. */
  const old = w.order('Olga Oldwords');
  await w.measure(old, 52);
  await w.send(old, 'Hi Ms. Oldwords, this is Lyle with High School Firewood. Thank you so much for your order of a Junior! ' + DAY_LINE +
    ' Because your address is more than a 45-minute drive from us, delivery to you has a $20 long-distance delivery fee, so your total would be $315. Does that work for you? Just reply YES and we will get you on the schedule. ' + PROMISE + ' Thanks again for choosing High School Firewood!');
  await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'OUTCOME', order_id: old, outcome: 'ACCEPTED' });
  eq('a fee confirmation in the old wording (it carried the day-before line): no follow-up', await w.ackFor(old), null);

  /* BEFORE 11/3: a fee-only confirmation from mid-October is not raised again. */
  const oct = w.order('Ollie October');
  await w.measure(oct, 52);
  await w.send(oct, (await w.ackFor(oct)).suggested_text);
  w.raw.prepare(`UPDATE communication_events SET occurred_at = ? WHERE order_id = ? AND type = 'ACK_SENT'`).run('2026-10-15T15:00:00.000Z', oct);
  await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'OUTCOME', order_id: oct, outcome: 'ACCEPTED' });
  eq('a fee-only confirmation sent before ' + FEE_QUESTION_FIRST_SINCE + ': not raised again', await w.ackFor(oct), null);

  /* THE DAY-BEFORE TEXT ALREADY WENT: it told them the day, the driver, the window and cash. */
  const late = w.order('Lena Late');
  await w.measure(late, 52);
  await w.send(late, (await w.ackFor(late)).suggested_text);
  await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'OUTCOME', order_id: late, outcome: 'ACCEPTED' });
  ok('  (before the day-before text it was owed)', !!(await w.ackFor(late)));
  ins(w.raw, 'communication_events', { id: 'com_db_' + late, order_id: late, type: 'DAY_BEFORE_SENT', channel: 'SMS', body_text: 'x',
    actor_type: 'OPERATOR', actor_id: 'OPERATOR', status: 'SENT', occurred_at: NOW, created_at: NOW });
  eq('the day-before text already went: no follow-up', await w.ackFor(late), null);

  /* ALREADY HANDLED (a phone call) closes it too. */
  const call = w.order('Cal Called');
  await w.measure(call, 52);
  await w.send(call, (await w.ackFor(call)).suggested_text);
  await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'OUTCOME', order_id: call, outcome: 'ACCEPTED' });
  const h = await w.call(messagesDuePost, 'POST', '/api/operator/messages-due', { order_id: call, type: 'ACK_SENT', action: 'ALREADY_HANDLED', channel: 'CALL', note: 'told him on the phone', idempotency_key: 'h-' + call });
  eq('ALREADY HANDLED records the follow-up as handled', [h.status, h.data.recorded, w.events(call).map((e) => e.type)], [200, true, ['ACK_SENT', ACK_FOLLOW_UP_SENT]]);
  eq('  and it is no longer owed', await w.ackFor(call), null);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
