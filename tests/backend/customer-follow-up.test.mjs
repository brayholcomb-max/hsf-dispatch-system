/* THE DAY AFTER A DELIVERY, ONE DELIVERY AT A TIME (P5A 2026-09-20; one system, day-after-1 2026-10-11).
 *
 * The owner asked that every completed delivery get a copy-ready text the next day, so a customer hears
 * from a person. Four things this suite holds down:
 *
 *   1. HSF NEVER SENDS. The words are prepared; a person sends them and says so afterwards.
 *   2. THE CHECK-IN IS NOT THE REVIEW REQUEST. They are two steps of one delivery, the check-in first, and
 *      a customer with an open issue gets neither (the case is the one thing to do about them).
 *   3. IT CLOSES. Whatever reason a step stops being due (sent, skipped, answered, expired, archived, an
 *      open case) it stops being offered, and the obligation closes with it.
 *   4. THE WORDS ARE THE OWNER'S, finished, with nothing invented.
 *
 * The full flow (timing, sender, driver, stacked/dumped, shared truth, ranking, the review request and the
 * thank-you) is day-after-flow.test.mjs; this suite is the per-delivery rules.
 *
 *   node tests/backend/customer-follow-up.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { followUpFor, followUpQueue, followUpsSettled, followUpText, outcomeWords, queueTitle,
         OUTCOMES, FOLLOW_UP_SENT, FOLLOW_UP_SKIPPED, WINDOW_DAYS, STEPS }
  from '../../functions/_lib/customer-follow-up.mjs';
import { REVIEW_LINK } from '../../functions/_lib/review-request.mjs';
import { addDays } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 350) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const ts = '2026-09-19T12:00:00.000Z';
const TODAY = '2026-09-20';          // a Sunday
const YESTERDAY = '2026-09-19';      // the Saturday it was delivered
let seq = 0;

function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_f', rev: 1, active: 1, created_at: ts, created_by: 't', note: 'f',
    packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 } }), dump_discount_bp: 250, driver_hourly_cents: 1600 });
  return { raw, db };
}
const driver = (raw, name) => {
  const id = 'drv_f' + (++seq);
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1,
    role: 'DRIVER', created_at: ts, updated_at: ts });
  return id;
};
const order = (raw, { status = 'COMPLETED', name = 'Gregory Jones', date = YESTERDAY, archived = null, service = 'STACKED', title = null } = {}) => {
  const id = 'ord_f' + (++seq);
  ins(raw, 'orders', { id, canonical_key: 'fk' + seq, customer_name: name, title,
    phone: '(555) 420-' + String(1000 + seq), address: (10 + seq) + ' Follow Rd, Ball Ground, GA',
    package: 'JUNIOR', service, order_status: status, requested_date: date,
    planned_date: date, archived_at: archived,
    amount_due_cents: 29500, created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  return id;
};
const rowOf = (raw, id) => raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
/* A delivery the app actually saw, on a given date (completed at 1:30 PM Eastern). */
const delivered = (raw, orderId, driverId, date = YESTERDAY, payload = '{}') => {
  const existing = raw.prepare('SELECT id FROM routes WHERE route_date = ? AND driver_id = ?').get(date, driverId);
  let rid = existing && existing.id;
  if (!rid) {
    rid = 'rte_f' + (++seq);
    ins(raw, 'routes', { id: rid, route_date: date, driver_id: driverId, status: 'APPROVED',
      version: 1, created_at: ts, updated_at: ts });
  }
  const sid = 'stp_f' + (++seq);
  ins(raw, 'route_stops', { id: sid, route_id: rid, order_id: orderId, stop_sequence: seq,
    status: 'COMPLETE', created_at: ts, updated_at: ts });
  ins(raw, 'completion_events', { event_id: 'ev_f' + (++seq), route_stop_id: sid,
    event_type: 'COMPLETE', event_payload_json: payload,
    client_created_at: date + 'T17:30:00.000Z', server_received_at: date + 'T17:30:00.000Z' });
  return sid;
};
const comm = (raw, orderId, type, at = TODAY + 'T09:00:00.000Z', status = 'SENT', body = null) =>
  ins(raw, 'communication_events', { id: 'ce_f' + (++seq), order_id: orderId, type,
    channel: 'SMS', status, body_text: body, actor_type: 'OPERATOR', actor_id: 'operator',
    occurred_at: at, created_at: at });
const stateOf = (db, raw, id, today = TODAY, actor = 'BRAY') => followUpFor(db, rowOf(raw, id), { today, actor });

console.log('\n== the day after a real delivery ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  delivered(raw, o, b);
  const f = await stateOf(db, raw, o);
  ok('it is owed, as the check-in', f.eligible === true && f.step === STEPS.FOLLOW_UP, f);
  ok('  and the words are ready', typeof f.text === 'string' && f.text.length > 40, f.text);
  ok('  addressed by the one helper (no title recorded, an obvious first name: Mr. + last name)', f.text.startsWith('Hi Mr. Jones, '), f.text);
  ok('  naming the driver the app actually saw deliver it', /your experience with Bowman\?/.test(f.text), f.text);
  ok('  asking about the firewood, the stacking and the driver, then what could be better',
     /How did everything go with the firewood, the stacking, and your experience with Bowman\? Is there anything we could have done better\?$/.test(f.text), f.text);
  ok('  and mentioning no review and no link', !/review|g\.page/i.test(f.text), f.text);
  ok('  and it is NOT the review request', !f.text.includes(REVIEW_LINK), f.text);
  ok('  HSF sending it is stated as something it does not do', /never sent by HSF/i.test(f.policy), f.policy);
}

console.log('\n== the same afternoon is not "the day after" ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, { date: TODAY });
  delivered(raw, o, b, TODAY);
  const f = await stateOf(db, raw, o);
  eq('too soon, and it says so', f.hold, 'TOO_SOON');
  eq('  so it is not offered', f.eligible, false);
}

console.log('\n== an old delivery stays due and says how late; past the window it is counted, not dropped ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const within = addDays(TODAY, -20);
  const oWithin = order(raw, { date: within, name: 'Wendy Within' }); delivered(raw, oWithin, b, within);
  const f = await stateOf(db, raw, oWithin);
  ok('three weeks old is still offered (production had real customers there)', f.eligible === true, f);
  eq('  and says exactly how late', f.overdue_words, '19 DAYS OVERDUE');
  ok('  with the real date in the text, never "yesterday"', /after your delivery on August 31\./.test(f.text) && !/yesterday/.test(f.text), f.text);
  const gone = addDays(TODAY, -(WINDOW_DAYS + 4));
  const oGone = order(raw, { date: gone, name: 'Gina Gone' }); delivered(raw, oGone, b, gone);
  const g = await stateOf(db, raw, oGone);
  eq('past the window it is not offered', g.eligible, false);
  eq('  and it says why', g.hold, 'EXPIRED');
  const q = await followUpQueue(db, { today: TODAY });
  eq('  the queue offers only the one still in the window', q.items.map((i) => i.order_id), [oWithin]);
  eq('  and COUNTS the one it no longer offers', q.expired_count, 1);
  ok('  without pretending it was handled', g.sent_at === null && g.skipped_at === null, g);
}

console.log('\n== the driver is named only when the app SAW them deliver it ==');
{
  const { raw, db } = world();
  const c = driver(raw, 'Conrad Smith');
  const o = order(raw, { name: 'Xavier Quinn' });
  /* On his route, no completion event: an off-app day. */
  ins(raw, 'routes', { id: 'rte_fx', route_date: YESTERDAY, driver_id: c, status: 'APPROVED', version: 1, created_at: ts, updated_at: ts });
  ins(raw, 'route_stops', { id: 'stp_fx', route_id: 'rte_fx', order_id: o, stop_sequence: 1, status: 'PENDING', created_at: ts, updated_at: ts });
  const f = await stateOf(db, raw, o);
  ok('it is still owed', f.eligible === true, f);
  ok('  but the customer is never told a name HSF is not sure of', !/Conrad/.test(f.text), f.text);
  ok('  the text falls back to "your delivery"', /the stacking, and your delivery\? Is there anything/.test(f.text), f.text);
  eq('  while the app itself knows it was only an assignment', f.delivered_by.basis, 'ASSIGNED_ONLY');
}

console.log('\n== nobody is checked in with twice ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  delivered(raw, o, b);
  comm(raw, o, FOLLOW_UP_SENT);
  const f = await stateOf(db, raw, o);
  eq('the check-in is sent', f.check_in, 'SENT');
  ok('  it is not offered again: the next step for the same delivery is the review request', f.step === STEPS.REVIEW_REQUEST, f.step);
  ok('  with when it went out', !!f.sent_at, f);
}

console.log('\n== somebody being fixed for is not asked anything ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  delivered(raw, o, b);
  ins(raw, 'service_recovery', { id: 'sr_f1', original_order_id: o, status: 'SCHEDULED', reason: 'Short delivery', created_at: ts, updated_at: ts });
  const f = await stateOf(db, raw, o);
  eq('the open issue takes it over', f.hold, 'OPEN_SERVICE_ISSUE');
  eq('  and nothing is offered, not even the review request', f.step, null);
}

console.log('\n== what came back is recorded, and read back ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  delivered(raw, o, b);
  comm(raw, o, FOLLOW_UP_SENT);
  comm(raw, o, OUTCOMES.ALL_GOOD, TODAY + 'T11:00:00.000Z');
  const f = await stateOf(db, raw, o);
  eq('the outcome is on the order', f.outcome, OUTCOMES.ALL_GOOD);
  eq('  in words a person reads', outcomeWords(f.outcome), 'They said it was fine.');
  eq('  and no reply is not a failure, and ends it (no-reply-1)', outcomeWords(OUTCOMES.NO_REPLY), 'They did not respond. Nothing more is asked of them.');
  eq('  a problem is stated plainly', outcomeWords(OUTCOMES.PROBLEM), 'They reported a problem.');
}

console.log('\n== the queue: only what is really owed ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const older = addDays(TODAY, -5);
  const o1 = order(raw, { name: 'Alice Adams', date: older }); delivered(raw, o1, b, older);
  const o2 = order(raw, { name: 'Bob Brown', date: YESTERDAY }); delivered(raw, o2, b, YESTERDAY);
  const o3 = order(raw, { name: 'Carl Cleland', date: YESTERDAY }); delivered(raw, o3, b, YESTERDAY);
  comm(raw, o3, FOLLOW_UP_SENT); comm(raw, o3, 'REVIEW_REQUEST_SENT');   // both steps done
  const o4 = order(raw, { name: 'Dan Davis', status: 'CANCELED', date: YESTERDAY });
  const o5 = order(raw, { name: 'Eve Ellis', date: YESTERDAY, archived: ts }); delivered(raw, o5, b, YESTERDAY);
  const q = await followUpQueue(db, { today: TODAY });
  eq('only the two that are owed, the longest overdue first', q.items.map((f) => f.customer_name), ['Alice Adams', 'Bob Brown']);
  ok('  a cancelled order is never followed up on', !q.items.some((f) => f.customer_name === 'Dan Davis'));
  ok('  nor an archived one', !q.items.some((f) => f.customer_name === 'Eve Ellis'));
  ok('  and the phone is carried so somebody can actually text them', q.items.every((f) => !!f.phone), q.items.map((f) => f.phone));
}

console.log('\n== an open obligation closes for EVERY reason it stops being due ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const stillDue = order(raw, { name: 'Alice Adams' }); delivered(raw, stillDue, b);
  const nowDone = order(raw, { name: 'Bob Brown' });    delivered(raw, nowDone, b);
  const tooOld = order(raw, { name: 'Carl Cleland', date: addDays(TODAY, -(WINDOW_DAYS + 5)) });
  delivered(raw, tooOld, b, addDays(TODAY, -(WINDOW_DAYS + 5)));
  const archived = order(raw, { name: 'Eve Ellis', archived: ts });
  comm(raw, nowDone, FOLLOW_UP_SENT); comm(raw, nowDone, 'REVIEW_REQUEST_SENT');
  for (const id of [stillDue, nowDone, tooOld, archived]) {
    ins(raw, 'operator_obligations', { id: 'obl_f_' + id, type: 'CUSTOMER_FOLLOW_UP', entity_type: 'order', entity_id: id,
      urgency: 'NORMAL', summary: 'x', created_at: ts, data_mode: 'PRODUCTION' });
  }
  const q = await followUpQueue(db, { today: TODAY });
  const settled = await followUpsSettled(db, { dueOrderIds: q.items.map((f) => f.order_id) });
  ok('the one still worth doing stays open', !settled.includes(stillDue), settled);
  ok('  the one with nothing left to do closes', settled.includes(nowDone), settled);
  ok('  the one past the window closes', settled.includes(tooOld), settled);
  ok('  and the archived one closes', settled.includes(archived), settled);
  const dueIds = new Set(q.items.map((f) => f.order_id));
  eq('nothing open is both due and closing', settled.filter((id) => dueIds.has(id)), []);
}

console.log('\n== the card says a count a person can act on ==');
{
  eq('named', queueTitle(5), 'DAY-AFTER TEXTS: 5');
  eq('  and none reads as none', queueTitle(0), 'DAY-AFTER TEXTS: 0');
  ok('  never the machine name', !/CUSTOMER_FOLLOW_UP/.test(queueTitle(3)));
}

console.log('\n== the words, with nothing to go on ==');
{
  const base = { deliveredDate: YESTERDAY, today: TODAY };
  eq('no name: no draft', followUpText({ order: {}, ...base }), null);
  const firstOnly = followUpText({ order: { customer_name: 'Jeffrey' }, ...base });
  ok('  a first name alone: greeted by the first name, no title, no invented surname', /^Hi Jeffrey, this is High School Firewood\. /.test(String(firstOnly)), firstOnly);
  ok('  and no "Mr."/"Ms." when no title is stored', !/\b(Mr|Ms|Mrs)\.|\bMiss\b/.test(String(firstOnly)), firstOnly);
  eq('  an empty name: no draft', followUpText({ order: { customer_name: '' }, ...base }), null);
  const t = followUpText({ order: { customer_name: 'Gregory Jones' }, actor: 'OPERATOR', ...base });
  ok('  with a last name and no title, an obvious first name is Mr. + last name (owner 2026-10-12)', /^Hi Mr\. Jones, /.test(t), t);
  ok('  an ambiguous first name stays the first name', /^Hi Jordan, /.test(followUpText({ order: { customer_name: 'Jordan Jones' }, ...base })), null);
  ok('  with a recorded Mr. it is Mr. + last name',
     /^Hi Mr\. Jones, /.test(followUpText({ order: { customer_name: 'Gregory Jones', title: 'Mr.' }, ...base })));
  /* owner 2026-11-10 (today-truth-1): every customer text the Operator app drafts signs as Bray, whoever is signed in. */
  ok('  signed in as a person, the introduction names Bray (owner 11/10) and no one else',
     /this is Bray with High School Firewood\./.test(t) && !/Lyle/.test(t), t);
  ok('  with no em dash anywhere in it', !/—/.test(t), t);
  const b = followUpText({ order: { customer_name: 'Gregory Jones' }, ...base });
  ok('  with nobody signed in as a person it is the company, never a guessed person',
     /this is High School Firewood\./.test(b) && !/Bray|Lyle/.test(b), b);
}

console.log('\n== the sequence (followup-seq-2, Lyle 2026-10-21): check in, wait for the answer, review ask on Happy, share ask a week later ==');
{
  const { raw, db } = world();
  const { reviewRequestText } = await import('../../functions/_lib/review-request.mjs');
  const { shareAskText } = await import('../../functions/_lib/referral-followup.mjs');
  const b = driver(raw, 'Bowman Jolliffe');
  const note = (sid, payload) => ins(raw, 'completion_events', { event_id: 'ev_note' + (++seq), route_stop_id: sid, event_type: 'NOTE',
    event_payload_json: JSON.stringify({ kind: 'REFERRAL_ASK', ...payload }), client_created_at: YESTERDAY + 'T17:35:00.000Z', server_received_at: YESTERDAY + 'T17:35:00.000Z' });
  const CHECK_IN_AT = TODAY + 'T14:00:00.000Z';                       // Sunday 10 AM Eastern, the day after
  const DAY7 = addDays(TODAY, 7), DAY6 = addDays(TODAY, 6);           // a week after the check-in = 8 days after delivery

  /* 1. The check-in goes out: the customer stays on, waiting for their answer, with nothing to send. */
  const o = order(raw, { name: 'Lena Lark' });
  delivered(raw, o, b);
  comm(raw, o, FOLLOW_UP_SENT, CHECK_IN_AT);
  let f = await stateOf(db, raw, o);
  eq('after the check-in: still owed as step 2, WAITING FOR THEIR ANSWER, no words', [f.step, f.awaiting_answer, f.text], [STEPS.REVIEW_REQUEST, true, null]);
  f = await stateOf(db, raw, o, addDays(TODAY, 3));
  eq('  three days later they are still there, waiting (the answer may come late)', [f.step, f.awaiting_answer], [STEPS.REVIEW_REQUEST, true]);
  let q = await followUpQueue(db, { today: addDays(TODAY, 3), actor: 'BRAY' });
  ok('  and on the queue', q.items.some((i) => i.order_id === o && i.awaiting_answer), q.items.map((i) => [i.order_id, i.step]));

  /* 2. Happy: the review ask, Lyle's words. */
  comm(raw, o, OUTCOMES.ALL_GOOD, addDays(TODAY, 2) + 'T15:00:00.000Z', 'SENT');
  f = await stateOf(db, raw, o, addDays(TODAY, 2));
  eq('Happy (two days later): the review ask is the step', [f.step, f.awaiting_answer, f.text], [STEPS.REVIEW_REQUEST, false, reviewRequestText()]);
  eq('  the words', f.text, "Thank you so much! Our goal this year is to be the top-rated firewood company in Georgia, and reviews make a huge difference for our high school crew.\n\nIf you have a minute, would you leave us a quick review? Thank you!\n\nhttps://g.page/r/CfjM3MezTkQxEBM/review");
  comm(raw, o, 'REVIEW_REQUEST_SENT', addDays(TODAY, 2) + 'T15:05:00.000Z');

  /* 3. One week after the check-in: the share ask. */
  f = await stateOf(db, raw, o, DAY6);
  eq('six days after the check-in: nothing owed yet, the share ask is next', [f.step, f.hold, f.referral.share_due], [null, 'SHARE_LATER', DAY7]);
  f = await stateOf(db, raw, o, DAY7);
  eq('exactly seven days after the check-in (eight after the delivery): step 3', [f.step, f.referral.stage, f.referral.ask_in_text], [STEPS.REFERRAL_ASK, 'DUE', true]);
  eq('  in Lyle\'s words, signed with the sender\'s first name', f.text, "Hi Ms. Lark, it's Bray with High School Firewood. Hope you've been enjoying your firewood this past week!\n\nIf you have a friend or neighbor who could use some, we'd be grateful if you passed along our info. A quick post in your neighborhood Nextdoor or Facebook group helps a lot too.\n\nThanks for supporting our students!\n\n(404) 698-1463\n\nhighschoolfirewood.com");
  eq('  Lyle signs as Lyle', (await stateOf(db, raw, o, DAY7, 'OPERATOR')).text, shareAskText({ customer_name: 'Lena Lark' }, 'OPERATOR'));
  ok('  "it\'s Lyle"', /^Hi Ms\. Lark, it's Bray with High School Firewood\./.test((await stateOf(db, raw, o, DAY7, 'OPERATOR')).text));
  q = await followUpQueue(db, { today: DAY7, actor: 'BRAY' });
  ok('  on the queue as a referral ask', q.by_step.REFERRAL_ASK >= 1 && q.items.some((i) => i.order_id === o && i.step === STEPS.REFERRAL_ASK), q.by_step);
  comm(raw, o, 'REFERRAL_ASK_SENT', DAY7 + 'T15:00:00.000Z');
  f = await stateOf(db, raw, o, DAY7);
  eq('sent: nothing more, and Who did you share it with? is open', [f.step, f.hold, f.referral.names_open], [null, 'ASKED_TO_SHARE', true]);

  /* A check-in that went out late: the week counts from the check-in. */
  const late = order(raw, { name: 'Mara Late' });
  delivered(raw, late, b);
  comm(raw, late, FOLLOW_UP_SENT, addDays(TODAY, 2) + 'T14:00:00.000Z');
  comm(raw, late, OUTCOMES.ALL_GOOD, addDays(TODAY, 2) + 'T16:00:00.000Z', 'SENT');
  comm(raw, late, 'REVIEW_REQUEST_SENT', addDays(TODAY, 2) + 'T16:05:00.000Z');
  eq('a check-in sent two days late: step 3 seven days after IT', [(await stateOf(db, raw, late, addDays(TODAY, 8))).step, (await stateOf(db, raw, late, addDays(TODAY, 9))).step],
    [null, STEPS.REFERRAL_ASK]);

  /* ALREADY LEFT A REVIEW: no text, then day 8. */
  const rev = order(raw, { name: 'Kara Kline' });
  delivered(raw, rev, b);
  comm(raw, rev, FOLLOW_UP_SENT, CHECK_IN_AT);
  comm(raw, rev, 'REVIEW_ALREADY_REVIEWED', TODAY + 'T16:00:00.000Z', 'RECORDED');
  f = await stateOf(db, raw, rev);
  eq('Already left a review: no text at all (no thank-you), waiting a week', [f.step, f.text, f.hold], [null, null, 'SHARE_LATER']);
  eq('  then the share ask on day 8', (await stateOf(db, raw, rev, DAY7)).step, STEPS.REFERRAL_ASK);
  /* ... a review matched with no check-in at all: eight days after the delivery. */
  const matched = order(raw, { name: 'Molly Match' });
  delivered(raw, matched, b);
  ins(raw, 'review_events', { id: 'rev_mm', source: 'GOOGLE', rating: 5, review_date: TODAY, imported_at: ts });
  ins(raw, 'review_matches', { id: 'rm_mm', review_event_id: 'rev_mm', order_id: matched, status: 'MATCHED', confidence: 'OPERATOR_CONFIRMED', created_at: ts });
  eq('a matched review and no check-in: no thank-you, step 3 on the eighth day after the delivery',
    [(await stateOf(db, raw, matched)).step, (await stateOf(db, raw, matched, addDays(YESTERDAY, 7))).step, (await stateOf(db, raw, matched, addDays(YESTERDAY, 8))).step],
    [null, null, STEPS.REFERRAL_ASK]);

  /* A PROBLEM never gets day 8, even if they are happy later. */
  const prob = order(raw, { name: 'Pete Problem' });
  delivered(raw, prob, b);
  comm(raw, prob, FOLLOW_UP_SENT, CHECK_IN_AT);
  comm(raw, prob, OUTCOMES.PROBLEM, TODAY + 'T16:00:00.000Z', 'SENT');
  ins(raw, 'service_recovery', { id: 'sr_prob', original_order_id: prob, original_date: YESTERDAY, reason: 'Short load', status: 'OPEN',
    pricing_treatment: 'UNRESOLVED', data_mode: 'PRODUCTION', entered_by: 't', created_at: ts, updated_at: ts });
  eq('Problem: held while the issue is open', (await stateOf(db, raw, prob)).hold, 'OPEN_SERVICE_ISSUE');
  raw.prepare("UPDATE service_recovery SET status = 'FULFILLED' WHERE id = 'sr_prob'").run();
  f = await stateOf(db, raw, prob, addDays(TODAY, 1));
  eq('  fixed: back to How did they answer?', [f.step, f.awaiting_answer], [STEPS.REVIEW_REQUEST, true]);
  comm(raw, prob, OUTCOMES.ALL_GOOD, addDays(TODAY, 1) + 'T16:00:00.000Z', 'SENT');
  comm(raw, prob, 'REVIEW_REQUEST_SENT', addDays(TODAY, 1) + 'T16:05:00.000Z');
  for (const d of [DAY7, addDays(TODAY, 10), addDays(TODAY, 20)]) {
    const g = await stateOf(db, raw, prob, d);
    ok('  a problem case never gets the share ask (' + d + ')', g.step !== STEPS.REFERRAL_ASK && !g.referral.share_due, [g.step, g.hold]);
  }

  /* ONCE A SEASON: the same phone on another delivery after it was asked. */
  const again = order(raw, { name: 'Lena Lark' });
  raw.prepare('UPDATE orders SET phone = ? WHERE id = ?').run(rowOf(raw, o).phone.replace(/[^0-9]/g, ''), again);
  delivered(raw, again, b, addDays(TODAY, 7));
  comm(raw, again, 'REVIEW_ALREADY_REVIEWED', addDays(TODAY, 8) + 'T16:00:00.000Z', 'RECORDED');
  f = await stateOf(db, raw, again, addDays(TODAY, 20));
  eq('the same phone again this season: never asked twice', [f.step, f.referral.stage], [null, 'ASKED_THIS_SEASON']);
  eq('  next season (from July) it is offered again', (await stateOf(db, raw, again, '2027-09-20')).referral.stage === 'ASKED_THIS_SEASON', false);

  /* The driver at the door. */
  const yes = order(raw, { name: 'Yolanda Yes' });
  note(delivered(raw, yes, b), { answer: 'YES', sent: true, asked: true });
  f = await stateOf(db, raw, yes);
  eq('door yes: said once, the names question open now, and the check-in is still step 1',
    [f.step, f.referral.door_words, f.referral.names_open], [STEPS.FOLLOW_UP, 'Asked at the door: said yes.', true]);
  comm(raw, yes, FOLLOW_UP_SENT, CHECK_IN_AT);
  comm(raw, yes, OUTCOMES.ALL_GOOD, TODAY + 'T18:00:00.000Z', 'SENT');
  comm(raw, yes, 'REVIEW_REQUEST_SENT', TODAY + 'T18:05:00.000Z');
  eq('  and the day-8 card still comes', (await stateOf(db, raw, yes, DAY7)).step, STEPS.REFERRAL_ASK);
  const no = order(raw, { name: 'Nina No' });
  note(delivered(raw, no, b), { answer: 'NO', sent: false, asked: true });
  comm(raw, no, 'REVIEW_ALREADY_REVIEWED', TODAY + 'T08:00:00.000Z', 'RECORDED');
  f = await stateOf(db, raw, no, DAY7);
  eq('door no: said once, no names question, no day-8 text', [f.step, f.referral.door_words, f.referral.names_open], [null, 'Asked at the door: said no.', false]);

  /* Skip passes it over. */
  const skipped = order(raw, { name: 'Sara Skip' });
  delivered(raw, skipped, b);
  comm(raw, skipped, 'REVIEW_ALREADY_REVIEWED', TODAY + 'T08:00:00.000Z', 'RECORDED');
  comm(raw, skipped, FOLLOW_UP_SKIPPED, TODAY + 'T08:10:00.000Z', 'SKIPPED_ALL', 'Skipped from Follow-up texts by Bray');
  eq('Skip (the whole delivery) passes step 3 over too', (await stateOf(db, raw, skipped, DAY7)).step, null);
}

console.log('\n== Did not respond (no-reply-1, Lyle 2026-10-27): its own answer, never Happy, and the end of the day-after ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const CHECK_IN_AT = TODAY + 'T14:00:00.000Z';
  const quiet = order(raw, { name: 'Nora Quiet' });
  delivered(raw, quiet, b);
  comm(raw, quiet, FOLLOW_UP_SENT, CHECK_IN_AT);
  let f = await stateOf(db, raw, quiet, addDays(TODAY, 2));
  eq('waiting for their answer first (step 2, no words)', [f.step, f.awaiting_answer, f.text], [STEPS.REVIEW_REQUEST, true, null]);
  comm(raw, quiet, OUTCOMES.NO_REPLY, addDays(TODAY, 2) + 'T15:00:00.000Z', 'SENT');
  f = await stateOf(db, raw, quiet, addDays(TODAY, 2));
  eq('Did not respond: recorded as no reply, not Happy', [f.outcome, f.happy], [OUTCOMES.NO_REPLY, false]);
  eq('  nothing is owed: no step, no words, held as NO_REPLY', [f.step, f.text, f.hold, f.awaiting_answer], [null, null, 'NO_REPLY', false]);
  for (const d of [addDays(TODAY, 3), addDays(TODAY, 7), addDays(TODAY, 8), addDays(TODAY, 20)]) {
    const g = await stateOf(db, raw, quiet, d);
    ok('  never asked again, not the review and not the share ask (' + d + ')', g.step === null && g.hold === 'NO_REPLY' && !g.referral.share_due && g.referral.stage === null, [g.step, g.hold, g.referral.stage]);
  }
  const q = await followUpQueue(db, { today: addDays(TODAY, 3), actor: 'BRAY' });
  ok('  off the queue (TODAY and Follow-up texts read it)', !q.items.some((i) => i.order_id === quiet), q.items.map((i) => i.order_id));
  ok('  and not on the waiting-for-an-answer list either', !(q.awaiting_reply || []).some((a) => a.order_id === quiet), q.awaiting_reply);
  /* A review that shows up later does not bring the card back by itself. */
  ins(raw, 'review_events', { id: 'rev_nq', source: 'GOOGLE', rating: 5, review_date: addDays(TODAY, 4), imported_at: ts });
  ins(raw, 'review_matches', { id: 'rm_nq', review_event_id: 'rev_nq', order_id: quiet, status: 'MATCHED', confidence: 'OPERATOR_CONFIRMED', created_at: ts });
  eq('  a review matched later does not bring the card back', [(await stateOf(db, raw, quiet, addDays(TODAY, 9))).step, (await stateOf(db, raw, quiet, addDays(TODAY, 9))).hold], [null, 'NO_REPLY']);
  /* Happy is still Happy: the review ask is unchanged for a customer who answered. */
  const glad = order(raw, { name: 'Gina Glad' });
  delivered(raw, glad, b);
  comm(raw, glad, FOLLOW_UP_SENT, CHECK_IN_AT);
  comm(raw, glad, OUTCOMES.ALL_GOOD, addDays(TODAY, 1) + 'T15:00:00.000Z', 'SENT');
  eq('Happy still brings the review ask', (await stateOf(db, raw, glad, addDays(TODAY, 1))).step, STEPS.REVIEW_REQUEST);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
