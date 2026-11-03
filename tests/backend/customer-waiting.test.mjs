/* THE CONFIRMATION TEXT, MOVE TO A DAY, AND THE WAITING BOX (operator-release-b-3, Operator 5.0H.120.7; owner 2026-10-12).
 *
 *   A  ONE confirmation, thanks at both ends, the package named (never how it is loaded), no "a closer time"; with a fee, with no promised
 *      time, asking the address; no "stacked"/"unstacked"/"dumped" in ANY customer draft
 *   B  MOVE TO A DAY: the draft, the validations, I SENT IT (communication_events NEW_DAY_PROPOSED + the proposal), the answer
 *      (YES moves the order and may record a window; another day; NO), nothing moves before an answer
 *   C  THE WAITING BOX: who is in it (fee, new day, time window, address), when they leave, who sees it (both owners), and the follow-up
 *      rules (48 h by default, sooner when the day is near, never more than one per 48 h, two and then CALL THEM)
 *
 *   node tests/backend/customer-waiting.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { quoteOrder, raiseDistanceObligations } from '../../functions/api/operator/distance.js';
import { onRequestPost as feePost } from '../../functions/api/operator/delivery-fee.js';
import * as newDayApi from '../../functions/api/operator/new-day.js';
import * as waitingApi from '../../functions/api/operator/waiting.js';
import { onRequestPost as messagesDuePost } from '../../functions/api/operator/messages-due.js';
import { customerMessagesDue } from '../../functions/_lib/messages.mjs';
import { acknowledgmentText, acknowledgmentCopyProblems, ACK_THANKS_END, ackDayWords } from '../../functions/_lib/acknowledgment.mjs';
import { nudgeSchedule, nudgeText, newDayText, waitingBox, agoWords, WAIT_KINDS } from '../../functions/_lib/customer-waits.mjs';
import { feeQuoteText } from '../../functions/_lib/long-distance.mjs';
import { dayBeforeRouteText } from '../../functions/_lib/day-before.mjs';
import { followUpText } from '../../functions/_lib/customer-follow-up.mjs';
import { draftFor as reorderDraft } from '../../functions/_lib/repeat-revenue.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { businessToday, addDays, businessInstant } from '../../functions/_lib/business-date.mjs';
import * as orderApi from '../../functions/api/operator/orders/[orderId].js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
/* pay-wood-1 (owner 2026-10-25): a text that says what they pay says we prefer cash (cash-first-1, 2026-10-27), on its own line before the final
   thanks. The owner's wording checks below compare the words around it (noZ); zelle-check.test.mjs holds the line itself. */
/* cash-first-1 (owner 2026-10-27): the payment line every confirmation and day-before text carries is cash first. */
const ZELLE_LINE_T = 'We prefer cash, paid to your driver once it\'s delivered.';
const noZ = (t) => typeof t === 'string' ? t.split('\n\n' + ZELLE_LINE_T + '\n\n').join(' ').split('\n\n' + ZELLE_LINE_T).join('') : t;
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(noZ(a)) === JSON.stringify(noZ(b)), { expected: b });

const today = businessToday();
/* The confirmation names the order's day (operator-walkthrough-fixes-1); every order here is booked five days out. */
const DAY_LINE = () => 'Your delivery is on ' + ackDayWords(addDays(today, 5)) + '.';
const NOW = new Date().toISOString();
const HOUR = 3600000;
const LYLE_T = 'hsfo_wt_lyle', BRAY_T = 'hsfo_wt_bray';
let seq = 0;

async function world() {
  const { raw, db } = freshDb();
  ins(raw, 'operator_devices', { id: 'opd_j', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE_T), active: 1, created_at: NOW });
  ins(raw, 'operator_devices', { id: 'opd_b', identity: 'BRAY', device_token_hash: await sha256Hex(BRAY_T), active: 1, created_at: NOW });
  const env = { HSF_DB: db, HSF_TEST_CONTROLS: '1', HSF_OPERATOR_TOKEN: 't' };
  const jobs = [];
  const call = async (mod, method, path, body, token = LYLE_T, params = {}) => {
    const fn = mod['onRequest' + method.charAt(0) + method.slice(1).toLowerCase()];
    const res = await fn({ request: new Request('https://x' + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined }), env, params, waitUntil: (p) => { jobs.push(p); } });
    const data = await res.json().catch(() => null);
    await Promise.allSettled(jobs.splice(0));
    return { status: res.status, data };
  };
  const order = (name, { title = null, status = 'NEW', day = addDays(today, 5), phone = true, items = [{ package: 'JUNIOR', quantity: 1 }], service = 'STACKED', extra = {} } = {}) => {
    const id = 'ord_w' + (++seq);
    ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: name, title, phone: phone ? '(555) 010-' + (3000 + seq) : null,
      address: seq + ' Wait Rd, Ball Ground, GA 30107', package: items[0].package, service, order_status: status, requested_date: day, planned_date: day,
      amount_due_cents: 29500, data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW, ...extra });
    items.forEach((it, i) => ins(raw, 'order_items', { id: id + '_i' + i, order_id: id, package: it.package, quantity: it.quantity || 1, seq: i + 1, created_at: NOW }));
    return id;
  };
  const measure = async (id, minutes = null) => {
    const o = raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    await quoteOrder({}, db, o, minutes === null ? {} : { statedRoad: { minutes, miles: 30 } });
    await raiseDistanceObligations(db);
  };
  const ack = async (id, actor = { identity: 'OPERATOR' }) => (await customerMessagesDue(db, actor)).find((m) => m.order_id === id && m.kind === 'ACKNOWLEDGMENT') || null;
  /* I SENT THIS TEXT on a confirmation, through the real door. */
  const sendAck = async (id, token = LYLE_T) => {
    const m = await ack(id, { identity: token === LYLE_T ? 'OPERATOR' : 'BRAY' });
    const r = await call({ onRequestPost: messagesDuePost }, 'POST', '/api/operator/messages-due', { order_id: id, type: 'ACK_SENT', body_text: m.suggested_text, idempotency_key: 'ack-' + id }, token);
    return { m, r };
  };
  const box = async (nowMs = Date.now(), who = 'OPERATOR') => waitingBox(db, { identity: who }, { now: nowMs });
  const rowOf = async (id, nowMs, who) => (await box(nowMs, who)).rows.find((r) => r.order_id === id) || null;
  return { raw, db, env, call, order, measure, ack, sendAck, box, rowOf };
}

/* =================================================================================================== A. THE CONFIRMATION */
console.log('\n== A. the confirmation: one version, thanks at both ends, the package only ==');
{
  const w = await world();
  const plain = w.order('Silas McFarrow', { items: [{ package: 'JUNIOR', quantity: 1 }], service: 'STACKED', extra: { time_commitment: '9:00 AM-11:00 AM' } });
  await w.measure(plain, 20);
  const a = await w.ack(plain, { identity: 'BRAY' });
  eq('a time already promised: exactly the owner’s shape (the owner’s example: Mr. McFarrow)', a.suggested_text,
    'Hi Mr. McFarrow, this is Bray with High School Firewood. Thank you so much for your order of a Junior! ' + DAY_LINE() + ' ' +
    'We\'ll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of. ' +
    'Thanks again for choosing High School Firewood!');
  eq('  ONE draft, no variants to choose between', a.variants.length, 1);
  ok('  its copy check is clean', acknowledgmentCopyProblems(a.suggested_text).length === 0, acknowledgmentCopyProblems(a.suggested_text));
  ok('  thanks at the start AND the end; no "stacked", "dumped" or "a closer time"; no em dash',
    /Thank you so much for your order/.test(a.suggested_text) && a.suggested_text.endsWith(ACK_THANKS_END) && !/stack|dump|closer time|—/i.test(a.suggested_text));

  const noTime = w.order('Martha Rimm', { items: [{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }], service: 'DUMPED' });
  await w.measure(noTime, 20);
  const b = await w.ack(noTime);
  eq('no promised time: it asks the earliest and latest before the final thanks, two packages, a DUMPED order says nothing of dumping', b.suggested_text,
    'Hi Ms. Rimm, this is Lyle with High School Firewood. Thank you so much for your order of a Junior and a Sophomore! ' + DAY_LINE() + ' ' +
    'We\'ll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of. ' +
    'What\'s the earliest and latest time that works for you? Thanks again for choosing High School Firewood!');
  ok('  clean', acknowledgmentCopyProblems(b.suggested_text).length === 0);

  const far = w.order('Silas McFarrow', { items: [{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }] });
  await w.measure(far, 51);
  const c = await w.ack(far);
  /* fee-text-1 (OWNER RULE 2026-11-03): the first text to a far order is ONLY the fee question. The day, the day-before line,
     the time question and cash come in the confirmation after their yes (fee-text-drive-first.test.mjs). This supersedes
     walkthrough finding 14 (10/22) for far orders only: the customer still hears the day-before line, one text later. */
  eq('a far order: thanks, where the wood is stored and the drive, the fee and the total, ONE question, thanks', c.suggested_text,
    'Hi Mr. McFarrow, this is Lyle with High School Firewood. Thank you so much for your order of a Junior and a Sophomore! ' +
    'Our firewood storage is in Ball Ground, which is about a 51-minute drive from your home. ' +
    'Delivery is free within 45 minutes, so there is a $35 long-distance fee and your total would be $330. ' +
    'Does that work for you? Thank you!');
  ok('  no day-before line, no time question, no day, no cash line in the first fee text', !/day before|earliest and latest|Your delivery is on|prefer cash/.test(c.suggested_text), c.suggested_text);
  const farTimed = w.order('Silas McFarrow', { extra: { time_commitment: '9:00 AM-11:00 AM' } });
  await w.measure(farTimed, 51);
  const d = await w.ack(farTimed);
  ok('  a far order with a promised time: the same one question, thanks at the end', !/earliest and latest/.test(d.suggested_text) && d.suggested_text.endsWith('Does that work for you? Thank you!'), d.suggested_text);

  const unmapped = w.order('Ada Lovelace', {});
  await w.measure(unmapped, null);
  const e = await w.ack(unmapped);
  eq('the address variant likewise', e.suggested_text,
    'Hi Ms. Lovelace, this is Lyle with High School Firewood. Thank you so much for your order of a Junior! ' + DAY_LINE() + ' Can you confirm the full delivery address, including the city? ' +
    'We\'ll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of. ' +
    'What\'s the earliest and latest time that works for you? Thanks again for choosing High School Firewood!');
  ok('  and the checker refuses the words the owner ruled out',
    ['stacked', 'unstacked', 'dumped', 'a closer time'].every((x) => acknowledgmentCopyProblems('Thank you for your order of a Junior, ' + x + '.').length > 0));
  ok('  and the server takes no "variant" choice any more',
    !/body\.variant|variant:/.test(readFileSync(join(ROOT, 'functions/api/operator/orders/[orderId]/acknowledge.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')));
  const js = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  ok('  and the Operator text sheet has no variant buttons', !/data-variant|variantbtn/.test(js));
}

console.log('\n== A2. no customer draft says stacked, unstacked or dumped ==');
{
  const w = await world();
  const bad = /\b(stacked|unstacked|dumped)\b/i;
  for (const service of ['STACKED', 'DUMPED']) {
    const id = w.order('Silas McFarrow', { service });
    await w.measure(id, 20);
    const far = w.order('Silas McFarrow', { service });
    await w.measure(far, 51);
    const texts = {
      'confirmation': (await w.ack(id)).suggested_text,
      'fee confirmation': (await w.ack(far)).suggested_text,
      'fee text': feeQuoteText({ feeCents: 3500, totalCents: 33000, customerName: 'Silas McFarrow', actor: 'BRAY' }),
      'new-day text': newDayText({ order: { customer_name: 'Silas McFarrow' }, date: addDays(today, 6), actor: 'BRAY' }),
      'follow-up (fee)': nudgeText({ kind: 'FEE', order: { customer_name: 'Silas McFarrow' }, actor: 'BRAY', feeCents: 3500 }),
      'follow-up (new day)': nudgeText({ kind: 'NEW_DAY', order: { customer_name: 'Silas McFarrow' }, actor: 'BRAY', proposedDate: addDays(today, 6) }),
      'follow-up (time)': nudgeText({ kind: 'TIME_WINDOW', order: { customer_name: 'Silas McFarrow' }, actor: 'BRAY', targetDate: addDays(today, 6) }),
      'follow-up (address)': nudgeText({ kind: 'ADDRESS', order: { customer_name: 'Silas McFarrow' }, actor: 'BRAY' }),
      'day-before': dayBeforeRouteText({ customerName: 'Silas McFarrow', driverFirstName: 'Sam', rangeStart: 540, rangeEnd: 630, actor: 'BRAY', when: 'tomorrow' }),
      'day-after check-in': followUpText({ order: { customer_name: 'Silas McFarrow', service }, actor: 'BRAY', driverFirstName: 'Sam', stacked: service === 'STACKED', deliveredDate: addDays(today, -1), today }),
      'reorder ask': reorderDraft({ customer_name: 'Silas McFarrow', trigger_model: 'ELAPSED', package: 'JUNIOR', service }, 'BRAY').text
    };
    for (const [k, t] of Object.entries(texts)) ok(service + ' order: the ' + k + ' says no stacked/unstacked/dumped', typeof t === 'string' && !bad.test(t), t);
  }
}

/* =================================================================================================== B. MOVE TO A DAY */
console.log('\n== B. move to a day: the draft, the record, the answer ==');
const SUN = addDays(today, 6);
{
  const w = await world();
  const id = w.order('Silas McFarrow', { status: 'ACKNOWLEDGED', day: addDays(today, 4) });
  const g = await w.call(newDayApi, 'GET', '/api/operator/new-day?order_id=' + id + '&date=' + SUN, null, BRAY_T);
  const dayWords = new Date(SUN + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
  eq('the draft, as the owner worded it (signed as Bray)', g.data.text,
    'Hi Mr. McFarrow, this is Bray with High School Firewood. Thank you for your order! Would ' + dayWords + ' work for your delivery? ' +
    'If so, what\'s the earliest and latest time that works for you? Thanks so much!');
  ok('  never "this weekend we\'re delivering", never "if that day doesn\'t work", no stacked/dumped, no em dash',
    !/this weekend|doesn.t work|tell us|stack|dump|—/i.test(g.data.text), g.data.text);
  eq('  Lyle’s draft is signed as Lyle, the rest is the same', (await w.call(newDayApi, 'GET', '/api/operator/new-day?order_id=' + id + '&date=' + SUN, null, LYLE_T)).data.text,
    g.data.text.replace('this is Bray', 'this is Lyle'));
  eq('  nothing is written by looking', w.raw.prepare(`SELECT COUNT(*) AS n FROM new_day_proposals`).get().n, 0);
  eq('a date in the past is refused', (await w.call(newDayApi, 'GET', '/api/operator/new-day?order_id=' + id + '&date=' + addDays(today, -1))).data.blocked_reason, 'That day has already passed.');
  eq('  and so is a date that is not a date', (await w.call(newDayApi, 'GET', '/api/operator/new-day?order_id=' + id + '&date=2026-02-31')).data.blocked_reason, 'Pick a real date.');
  const noPhone = w.order('Pat Nophone', { status: 'ACKNOWLEDGED', phone: false });
  eq('  no phone: it says so', (await w.call(newDayApi, 'GET', '/api/operator/new-day?order_id=' + noPhone + '&date=' + SUN)).data.blocked_reason, 'PHONE NEEDED');
  eq('  I SENT IT is refused without a number', (await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'SENT', order_id: noPhone, date: SUN })).status, 400);
  const done = w.order('Cal Done', { status: 'COMPLETED' });
  eq('  a finished order cannot be moved', (await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'SENT', order_id: done, date: SUN })).status, 400);

  /* I SENT IT */
  const before = w.raw.prepare('SELECT planned_date, requested_date, revision FROM orders WHERE id = ?').get(id);
  const s = await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'SENT', order_id: id, date: SUN, body_text: g.data.text, idempotency_key: 'nd-1' }, BRAY_T);
  eq('I SENT IT records the proposal', [s.data.recorded, s.data.proposed_date], [true, SUN]);
  const ce = w.raw.prepare(`SELECT type, channel, body_text, actor_id, status FROM communication_events WHERE order_id = ? AND type = 'NEW_DAY_PROPOSED'`).all(id);
  eq('  one NEW_DAY_PROPOSED communication, the exact words, by Bray', ce.map((c) => [c.type, c.channel, c.body_text === g.data.text, c.actor_id, c.status]), [['NEW_DAY_PROPOSED', 'SMS', true, 'BRAY', 'SENT']]);
  eq('  and the order did NOT move (a proposal moves nothing)', w.raw.prepare('SELECT planned_date, requested_date, revision FROM orders WHERE id = ?').get(id), before);
  const again = await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'SENT', order_id: id, date: SUN, body_text: g.data.text, idempotency_key: 'nd-1' }, LYLE_T);
  eq('  pressing it again (even from the other phone) is one proposal', [again.data.already, w.raw.prepare(`SELECT COUNT(*) AS n FROM new_day_proposals WHERE order_id = ?`).get(id).n], [true, 1]);
  eq('  an audit row says it', w.raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE entity_id = ? AND action = 'NEW_DAY_PROPOSED'`).get(id).n, 1);

  /* THE WAITING BOX */
  const rowB = await w.rowOf(id, Date.now(), 'BRAY'), rowJ = await w.rowOf(id, Date.now(), 'OPERATOR');
  ok('it is in the waiting box as a new-day answer, for Bray AND Lyle', rowB && rowJ && rowB.kind === 'NEW_DAY' && rowJ.kind === 'NEW_DAY' && /New day answer \(/.test(rowB.what), rowB);
  eq('  the same row for both owners (apart from nothing: no draft is due yet)', [rowB.key, rowB.what, rowB.asked_at, rowB.proposed_date], [rowJ.key, rowJ.what, rowJ.asked_at, rowJ.proposed_date]);
  eq('  it says when it was sent', rowB.asked_ago, 'just now');

  /* A SECOND, DIFFERENT PROPOSAL SUPERSEDES THE FIRST */
  const other = addDays(today, 7);
  await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'SENT', order_id: id, date: other }, BRAY_T);
  eq('proposing another day closes the first (SUPERSEDED) and leaves one open', w.raw.prepare(`SELECT answer, proposed_date FROM new_day_proposals WHERE order_id = ? ORDER BY proposed_at, rowid`).all(id).map((p) => [p.answer, p.proposed_date]),
    [['SUPERSEDED', SUN], [null, other]]);

  /* THE ANSWER: YES, with a window */
  const yes = await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'ANSWER', order_id: id, answer: 'YES', window: '9:00 AM-11:00 AM' }, LYLE_T);
  eq('YES moves the order to the proposed day and records their window', [yes.data.answered, yes.data.moved, yes.data.moved_to, yes.data.window_saved], [true, true, other, true]);
  const after = w.raw.prepare('SELECT planned_date, time_window, time_commitment FROM orders WHERE id = ?').get(id);
  eq('  planned_date is the proposed day and the window is on the order', [after.planned_date, after.time_window, after.time_commitment], [other, '9:00am-11:00am', '9:00am-11:00am']);
  eq('  the order change history says the day moved', w.raw.prepare(`SELECT COUNT(*) AS n FROM order_changes WHERE order_id = ? AND field = 'planned_date'`).get(id).n, 1);
  eq('  the row is gone for BOTH owners (Lyle answered it)', [await w.rowOf(id, Date.now(), 'BRAY'), await w.rowOf(id, Date.now(), 'OPERATOR')], [null, null]);
  eq('  answering twice finds nobody waiting', (await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'ANSWER', order_id: id, answer: 'YES' })).status, 400);

  /* YES WITH NO WINDOW: the order moves, and now it is waiting on a time window */
  const id2 = w.order('Martha Rimm', { status: 'ACKNOWLEDGED', day: addDays(today, 4) });
  await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'SENT', order_id: id2, date: SUN });
  const y2 = await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'ANSWER', order_id: id2, answer: 'YES' });
  eq('YES with no window moves the order and says no window yet', [y2.data.moved_to, y2.data.window], [SUN, null]);
  const r2 = await w.rowOf(id2, Date.now());
  eq('  it stays in the box, now as a time-window wait', [r2 && r2.kind, r2 && r2.what], ['TIME_WINDOW', 'Time window']);
  await w.call(waitingApi, 'POST', '/api/operator/waiting', { action: 'RESOLVE', order_id: id2, kind: 'TIME_WINDOW', note: 'They said any time works' }, BRAY_T);
  eq('  recorded as "any time works" it leaves the box for both', [await w.rowOf(id2, Date.now(), 'BRAY'), await w.rowOf(id2, Date.now(), 'OPERATOR')], [null, null]);

  /* A WINDOW THAT CONTRADICTS ITSELF IS REFUSED, and nothing moves */
  const id3 = w.order('Silas McFarrow', { status: 'ACKNOWLEDGED', day: addDays(today, 4) });
  await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'SENT', order_id: id3, date: SUN });
  const bad = await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'ANSWER', order_id: id3, answer: 'YES', window: '11:00 AM-9:00 AM' });
  eq('a window that closes before it opens: refused, the order did not move, the proposal is still open', [bad.status, w.raw.prepare('SELECT planned_date FROM orders WHERE id = ?').get(id3).planned_date,
    w.raw.prepare(`SELECT COUNT(*) AS n FROM new_day_proposals WHERE order_id = ? AND answer IS NULL`).get(id3).n], [400, addDays(today, 4), 1]);

  /* ANOTHER DAY: Bray types the day they gave */
  const gave = addDays(today, 9);
  const od = await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'ANSWER', order_id: id3, answer: 'OTHER_DAY', date: gave });
  eq('another day: the order moves to the day they gave', [od.data.moved_to, w.raw.prepare('SELECT planned_date FROM orders WHERE id = ?').get(id3).planned_date,
    w.raw.prepare(`SELECT answer, answer_date FROM new_day_proposals WHERE order_id = ?`).get(id3)], [gave, gave, { answer: 'OTHER_DAY', answer_date: gave }]);
  eq('  OTHER_DAY needs the day typed', (await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'ANSWER', order_id: id3, answer: 'OTHER_DAY' })).status, 400);

  /* NO: nothing about the order changes */
  const id4 = w.order('Silas McFarrow', { status: 'ACKNOWLEDGED', day: addDays(today, 4) });
  await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'SENT', order_id: id4, date: SUN });
  const no = await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'ANSWER', order_id: id4, answer: 'NO' });
  eq('NO: the order is exactly where it was, and the row leaves the box', [no.data.moved_to, w.raw.prepare('SELECT planned_date FROM orders WHERE id = ?').get(id4).planned_date, await w.rowOf(id4, Date.now())], [null, addDays(today, 4), null]);
}

/* =================================================================================================== C. THE WAITING BOX */
console.log('\n== C. the waiting box: who is in it, when they leave, who sees it ==');
{
  const w = await world();
  /* FEE: the confirmation carries the fee; I SENT THIS TEXT records the fee text */
  const far = w.order('Silas McFarrow', { items: [{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }] });
  await w.measure(far, 51);
  eq('before anything is sent, nobody is in the box', (await w.box()).rows.length, 0);
  await w.sendAck(far);
  const r = await w.rowOf(far, Date.now());
  /* fee-text-1: the first text to a far order asks only the fee, so only the fee is waited on. */
  eq('the fee confirmation put them in: ONE row, waiting on the fee answer only (it asked nothing else)', [r.kind, r.kinds, r.what], ['FEE', ['FEE'], 'Fee answer ($35)']);
  eq('  name, what, when', [r.display_name, r.asked_ago], ['Mr. McFarrow', 'just now']);
  eq('  both owners see the same box', JSON.stringify((await w.box(Date.now(), 'BRAY')).rows.map((x) => [x.key, x.what])), JSON.stringify((await w.box(Date.now(), 'OPERATOR')).rows.map((x) => [x.key, x.what])));
  eq('  no follow-up yet (it is brand new)', r.follow_up.state, 'NOT_YET');
  /* the fee flow's own answer clears it; their YES makes the confirmation owed, and that one asks the time */
  const outcome = await w.call({ onRequestPost: feePost }, 'POST', '/api/operator/delivery-fee', { action: 'OUTCOME', order_id: far, outcome: 'ACCEPTED' });
  eq('the fee flow records their yes: the fee wait is over', [outcome.status, await w.rowOf(far, Date.now())], [200, null]);
  const fu = await w.sendAck(far);
  ok('  the confirmation that follows the yes asks the earliest and latest time', fu.r.status === 200 && fu.m.ack_follow_up === true && /earliest and latest/.test(fu.m.suggested_text), fu);
  const r1 = await w.rowOf(far, Date.now());
  eq('  only the time window is left to wait on', r1 && r1.kinds, ['TIME_WINDOW']);
  w.raw.prepare(`UPDATE orders SET time_window = '9:00 AM-11:00 AM', time_commitment = '9:00 AM-11:00 AM' WHERE id = ?`).run(far);
  eq('  entering the window on the order clears it for both owners', [await w.rowOf(far, Date.now(), 'BRAY'), await w.rowOf(far, Date.now(), 'OPERATOR')], [null, null]);

  /* TIME WINDOW from a plain confirmation that asked */
  const plain = w.order('Martha Rimm');
  await w.measure(plain, 20);
  await w.sendAck(plain);
  eq('a plain confirmation that asked for a time puts them in the box as a time-window wait', (await w.rowOf(plain, Date.now())).kind, 'TIME_WINDOW');
  const timed = w.order('Pat Timed', { extra: { time_commitment: '9:00 AM-11:00 AM' } });
  await w.measure(timed, 20);
  await w.sendAck(timed);
  eq('  one that promised a time asked nothing: not in the box', await w.rowOf(timed, Date.now()), null);

  /* ADDRESS */
  const lost = w.order('Ada Lovelace');
  await w.measure(lost, null);
  await w.sendAck(lost);
  const ra = await w.rowOf(lost, Date.now());
  eq('an address confirmation puts them in the box as an address check', [ra.kind, ra.what.startsWith('Address check')], ['ADDRESS', true]);
  w.raw.prepare(`UPDATE orders SET distance_state = 'LOCAL' WHERE id = ?`).run(lost);
  eq('  measured at last: the address wait is over', (await w.rowOf(lost, Date.now())).kinds.includes('ADDRESS'), false);

  /* finished and cancelled orders are never waited on */
  w.raw.prepare(`UPDATE orders SET order_status = 'CANCELED' WHERE id = ?`).run(plain);
  eq('a cancelled order leaves the box', await w.rowOf(plain, Date.now()), null);
  /* DAY (intake-hardening-1): the confirmation asked which day works for an order that had none. */
  eq('the box only knows these kinds', WAIT_KINDS, ['PACKAGE', 'FEE', 'NEW_DAY', 'DAY', 'ADDRESS', 'TIME_WINDOW']);
  eq('GET /api/operator/waiting answers both owners alike', [(await w.call(waitingApi, 'GET', '/api/operator/waiting', null, LYLE_T)).data.rows.length, (await w.call(waitingApi, 'GET', '/api/operator/waiting', null, BRAY_T)).data.rows.length],
    [(await w.call(waitingApi, 'GET', '/api/operator/waiting', null, BRAY_T)).data.rows.length, (await w.call(waitingApi, 'GET', '/api/operator/waiting', null, LYLE_T)).data.rows.length]);
}

console.log('\n== C2. the follow-up rules (the numbers) ==');
{
  const asked = '2026-10-12T14:00:00.000Z';                       // Monday 10:00 AM Georgia
  const at = (h) => Date.parse(asked) + h * HOUR;
  const far = '2026-10-24';
  eq('not after one day: 24 hours in, no follow-up', nudgeSchedule({ askedAt: asked, targetDate: far, now: at(24) }).state, 'NOT_YET');
  eq('  47 hours: still not', nudgeSchedule({ askedAt: asked, targetDate: far, now: at(47) }).state, 'NOT_YET');
  eq('  48 hours: due', nudgeSchedule({ askedAt: asked, targetDate: far, now: at(48) }).state, 'DUE');
  const near = nudgeSchedule({ askedAt: asked, targetDate: '2026-10-15', now: at(10) });
  eq('the day is within 3 days (Thursday): due the evening two days before (Tuesday 6 PM Georgia), sooner than 48 hours', [near.state, near.near, near.due_at], ['NOT_YET', true, businessInstant('2026-10-13', '18:00')]);
  eq('  and it is due once that evening comes', nudgeSchedule({ askedAt: asked, targetDate: '2026-10-15', now: Date.parse(businessInstant('2026-10-13', '18:00')) + 1 }).state, 'DUE');
  eq('  asked the day before: never sooner than 6 hours after the text', [nudgeSchedule({ askedAt: asked, targetDate: '2026-10-13', now: at(5) }).state, nudgeSchedule({ askedAt: asked, targetDate: '2026-10-13', now: at(6) }).state], ['NOT_YET', 'DUE']);
  eq('  a day more than 3 days away uses the 48-hour default', nudgeSchedule({ askedAt: asked, targetDate: '2026-10-16', now: at(30) }).state, 'NOT_YET');
  const n1 = new Date(at(48)).toISOString();
  eq('never more than one nudge per 48 hours: right after the first, nothing, even with the day near', [nudgeSchedule({ askedAt: asked, targetDate: '2026-10-13', nudges: [n1], now: at(60) }).state,
    nudgeSchedule({ askedAt: asked, targetDate: '2026-10-13', nudges: [n1], now: at(95) }).state, nudgeSchedule({ askedAt: asked, targetDate: '2026-10-13', nudges: [n1], now: at(96) }).state], ['NOT_YET', 'NOT_YET', 'DUE']);
  const n2 = new Date(at(97)).toISOString();
  eq('two nudges and then stop: CALL THEM, never due again', [nudgeSchedule({ askedAt: asked, targetDate: far, nudges: [n1, n2], now: at(98) }).state, nudgeSchedule({ askedAt: asked, targetDate: far, nudges: [n1, n2], now: at(900) }).state], ['CALL_THEM', 'CALL_THEM']);
  eq('words for "how long ago"', [agoWords(asked, at(0.2)), agoWords(asked, at(5)), agoWords(asked, at(30)), agoWords(asked, at(75))], ['just now', '5 hours ago', 'yesterday', '3 days ago']);

  /* THROUGH THE BOX, WITH REAL RECORDS */
  const w = await world();
  const far1 = w.order('Silas McFarrow', { items: [{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }], day: addDays(today, 20) });
  await w.measure(far1, 51);
  await w.sendAck(far1);
  w.raw.prepare(`UPDATE orders SET time_window = '9:00 AM-11:00 AM', time_commitment = '9:00 AM-11:00 AM' WHERE id = ?`).run(far1);   // only the fee is waited on
  const base = Date.now();
  let row = await w.rowOf(far1, base + 25 * HOUR);
  eq('24+ hours after the fee confirmation: still no follow-up (a day is too soon)', [row.follow_up.state, row.follow_up.draft, row.follow_up.label], ['NOT_YET', null, null]);
  row = await w.rowOf(far1, base + 49 * HOUR);
  eq('49 hours: a follow-up is due, with its words', [row.follow_up.state, row.follow_up.label], ['DUE', 'FOLLOW UP']);
  eq('  short, thanks at the start, the one question again', row.follow_up.draft,
    'Hi Mr. McFarrow, this is Lyle with High School Firewood. Thanks again for your order! Just following up: does the $35 long-distance delivery fee work for you? Just reply YES and we will get you on the schedule.');
  ok('  (signed as Bray when Bray looks)', /this is Bray/.test((await w.rowOf(far1, base + 49 * HOUR, 'BRAY')).follow_up.draft));
  /* a nudge too early is refused */
  const early = await w.call(waitingApi, 'POST', '/api/operator/waiting', { action: 'NUDGED', order_id: far1, kind: 'FEE', body_text: 'x' });
  eq('recording a follow-up that is not due yet is refused', early.status, 400);
  /* the clock moves: write the nudge records at real times in the past */
  const t0 = Date.parse(w.raw.prepare(`SELECT quoted_at FROM delivery_fee_quotes WHERE order_id = ?`).get(far1).quoted_at);
  const shift = (hrs) => { w.raw.prepare(`UPDATE delivery_fee_quotes SET quoted_at = ? WHERE order_id = ?`).run(new Date(Date.now() - hrs * HOUR).toISOString(), far1); };
  shift(49);
  const n = await w.call(waitingApi, 'POST', '/api/operator/waiting', { action: 'NUDGED', order_id: far1, kind: 'FEE', body_text: row.follow_up.draft }, BRAY_T);
  eq('49 hours on, I SENT IT records the first follow-up', [n.status, n.data.nudges_sent, n.data.follow_up.state], [200, 1, 'NOT_YET']);
  eq('  a communication_events row says it, by Bray', w.raw.prepare(`SELECT type, actor_id FROM communication_events WHERE order_id = ? AND type = 'WAIT_NUDGE_FEE_SENT'`).all(far1).map((c) => [c.type, c.actor_id]), [['WAIT_NUDGE_FEE_SENT', 'BRAY']]);
  eq('  Lyle cannot nudge again within 48 hours (shared: both owners see it was nudged)', (await w.call(waitingApi, 'POST', '/api/operator/waiting', { action: 'NUDGED', order_id: far1, kind: 'FEE' }, LYLE_T)).status, 400);
  eq('  47 hours later: not due; 49 hours later: due', [(await w.rowOf(far1, Date.now() + 47 * HOUR)).follow_up.state, (await w.rowOf(far1, Date.now() + 49 * HOUR)).follow_up.state], ['NOT_YET', 'DUE']);
  w.raw.prepare(`UPDATE communication_events SET occurred_at = ? WHERE type = 'WAIT_NUDGE_FEE_SENT'`).run(new Date(Date.now() - 49 * HOUR).toISOString());
  shift(100);
  const n2r = await w.call(waitingApi, 'POST', '/api/operator/waiting', { action: 'NUDGED', order_id: far1, kind: 'FEE', body_text: 'Second nudge' }, LYLE_T);
  eq('the second follow-up is recorded (the last one allowed)', [n2r.status, n2r.data.nudges_sent], [200, 2]);
  const cr = await w.rowOf(far1, Date.now() + 500 * HOUR);
  eq('after two: CALL THEM, no follow-up words, no third', [cr.follow_up.state, cr.follow_up.label, cr.follow_up.draft, cr.follow_up.words], ['CALL_THEM', 'CALL THEM', null, 'Nudged 2 times. Call them.']);
  eq('  a third nudge is refused', (await w.call(waitingApi, 'POST', '/api/operator/waiting', { action: 'NUDGED', order_id: far1, kind: 'FEE' })).status, 400);
  ok('  (the row stays in the box until they answer)', !!(await w.rowOf(far1, Date.now())));
  /* THE ORDER SHEET KEEPS THE HISTORY; LISTS NEVER PRINT IT (orders-condensed-1, owner 2026-10-12) */
  {
    const gotOrder = await w.call({ onRequestGet: orderApi.onRequestGet }, 'GET', '/api/operator/orders/' + far1, null, LYLE_T, { orderId: far1 });
    const kinds = ((gotOrder.data || {}).sent_texts || []).map((t) => t.type);
    eq('the order sheet\u2019s "Texts already sent" has the fee confirmation and both follow-ups', kinds.slice().sort(), ['ACK_SENT', 'WAIT_NUDGE_FEE_SENT', 'WAIT_NUDGE_FEE_SENT']);
    const rowNow = await w.rowOf(far1, Date.now() + 500 * HOUR);
    ok('the waiting box row carries no sent words at all: it is a status, never the text (what, when, follow-up state)',
      !/Thank|Hi Mr|Because your address|Just reply/.test(JSON.stringify({ ...rowNow, follow_up: { ...rowNow.follow_up, draft: null } })), rowNow);
    await w.call(waitingApi, 'POST', '/api/operator/waiting', { action: 'RESOLVE', order_id: far1, kind: 'FEE', note: 'phoned' });
    const again = await w.call({ onRequestGet: orderApi.onRequestGet }, 'GET', '/api/operator/orders/' + far1, null, LYLE_T, { orderId: far1 });
    ok('a "they answered another way" note is not listed as a sent text', !((again.data || {}).sent_texts || []).some((t) => t.type === 'WAIT_RESOLVED'));
  }
  /* NEW DAY: the near rule uses the PROPOSED day */
  const nd = w.order('Martha Rimm', { status: 'ACKNOWLEDGED', day: addDays(today, 3) });
  await w.call(newDayApi, 'POST', '/api/operator/new-day', { action: 'SENT', order_id: nd, date: addDays(today, 2) });
  const ndRow = await w.rowOf(nd, Date.now() + 8 * HOUR);
  eq('a new-day text about a day 2 days out: due the same evening-or-6-hours rule, never in the first hours', [(await w.rowOf(nd, Date.now() + 1 * HOUR)).follow_up.state, ndRow.follow_up.state === 'DUE' || ndRow.follow_up.near], ['NOT_YET', true]);
  eq('  its follow-up restates the day and the time question', nudgeText({ kind: 'NEW_DAY', order: { customer_name: 'Martha Rimm' }, actor: 'BRAY', proposedDate: SUN }).replace(/ \S+, \S+ \d+ work/, ' X work'),
    'Hi Ms. Rimm, this is Bray with High School Firewood. Thanks again for your order! Just following up: would X work for your delivery? If so, what\'s the earliest and latest time that works for you?');
  ok('(t0 read)', Number.isFinite(t0));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
