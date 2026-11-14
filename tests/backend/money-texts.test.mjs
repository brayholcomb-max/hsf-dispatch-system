/* THE TEXT QUEUE COVERS MONEY, STILL OWED, THE VERIFY PILE SPLIT, AND TWO WRONG CARDS (money-texts-1, owner 2026-10-25,
 * Operator 5.0H.149.0).
 *
 *   PART W (pure)  the five texts in the owner's words: blank lines, no em dash, no "barn", the sender from identity,
 *                  Zelle to the email; placement notes read as a place; the cadence (now, +2 days, then weekly).
 *   PART Q (db)    the queue: unpaid after delivery, a balance due, the thank-you once paid, the review link; nothing for
 *                  a payment reported in full; I SENT IT through messages-due, once; the reminder two days later.
 *   PART O (db)    Still owed: oldest first, amount, days, last text, next text; unknown amounts listed with no text.
 *   PART V (db)    the verify pile split: LOOK by method vs PROBLEMS, and the two TODAY cards.
 *   PART R (db)    a new order for a finished day is "pick a new day", never a plan; a live day still gets its plan.
 *   PART S (pure)  staffing counts hours, not heads: "Covered until 12:00 PM · afternoon needs 1 driver".
 *
 *   node tests/backend/money-texts.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { unpaidAfterDeliveryText, unpaidFollowUpText, balanceDueText, paymentThanksText, reviewLinkText, placementPhrase,
  nextChase, owedState, moneyMessages, packageWords, dollars, ZELLE_EMAIL, REVIEW_LINK_URL } from '../../functions/_lib/money-texts.mjs';
import { moneyNeeds, verifyBucket } from '../../functions/_lib/money-truth.mjs';
import { backOfficeNeeds } from '../../functions/_lib/back-office.mjs';
import { deriveObligations } from '../../functions/_lib/obligations.mjs';
import { crewCoverage, staffingWords, staffingObligations } from '../../functions/_lib/staffing-decision.mjs';
import { followUpQueue } from '../../functions/_lib/customer-follow-up.mjs';
import { ownerOf } from '../../functions/_lib/task-ownership.mjs';
import { onRequestGet as dueGet, onRequestPost as duePost } from '../../functions/api/operator/messages-due.js';
import { onRequestGet as owedGet } from '../../functions/api/operator/still-owed.js';
import { onRequestGet as queueGet, onRequestPost as queuePost } from '../../functions/api/operator/messages.js';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + (got !== undefined ? '  got=' + JSON.stringify(got).slice(0, 900) : '')); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });
const DASH = /[—–]/;
const LYLE_ACTOR = { identity: 'OPERATOR' }, BRAY_ACTOR = { identity: 'BRAY' };
const clean = (t) => !DASH.test(t) && !/\bbarn\b/i.test(t);
/* A blank line between every line (texts paste clean): no two text lines touch, never two blank lines in a row. */
const blankLines = (t) => !/[^\n]\n[^\n]/.test(t) && !/\n\n\n/.test(t);

/* ===================================================================================== PART W */
console.log('\n== PART W: the words ==');
{
  const t = unpaidAfterDeliveryText({ greeting: 'Mr. Jones', actor: LYLE_ACTOR, driverFirst: 'Warrick', packageText: 'Junior',
    where: placementPhrase('On the wood rack in the backyard. Gate is unlocked.'), when: 'today', missed: true, owedCents: 29500 });
  eq('a. unpaid after delivery, the owner’s shape', t,
    'Hi Mr. Jones, this is Bray with High School Firewood. Warrick stacked your Junior on your wood rack in your backyard today. Sorry we missed you!\n\n' +
    'Your total is $295. We prefer cash. If cash won\'t work, you can Zelle highschool.firewood@gmail.com.\n\nThank you!');
  ok('  a blank line between every line, no em dash, no "barn"', blankLines(t) && clean(t), t.split('\n'));
  ok('  Bray reads it signed by Bray', unpaidAfterDeliveryText({ greeting: 'Mr. Jones', actor: BRAY_ACTOR, owedCents: 100 }).includes('this is Bray with High School Firewood.'));
  ok('  nobody signed in (ADMIN) is the company, never a guessed person',
    unpaidAfterDeliveryText({ greeting: 'Mr. Jones', actor: { identity: 'ADMIN' }, owedCents: 100 }).includes('this is High School Firewood.'));
  const f = unpaidFollowUpText({ greeting: 'Ms. Rimm', actor: BRAY_ACTOR, owedCents: 43900, deliveryDate: '2026-10-24' });
  ok('b. the reminder: friendly, names the day and the amount, Zelle to the email', /friendly reminder that \$439 is still open from your firewood delivery on Saturday, October 24\./.test(f) &&
    f.includes(ZELLE_EMAIL) && blankLines(f) && clean(f), f);
  const b = balanceDueText({ greeting: 'Ms. Rimm', actor: LYLE_ACTOR, receivedCents: 42900, dueCents: 43900, deliveryDate: '2026-10-24' });
  ok('c. a balance due names the delivery day and the remaining amount', /delivery on Saturday, October 24! We received \$429 of the \$439 total, so \$10 is still open\./.test(b) &&
    blankLines(b) && clean(b), b);
  eq('d. the thank-you, one line (owner wording)', paymentThanksText({ greeting: 'Mr. Hall' }), 'Got it, thank you Mr. Hall! You\'re all set.');
  eq('e. the review link (owner wording)', reviewLinkText(), 'Here\'s our Google review link, if that helps:\n\nhttps://g.page/r/CfjM3MezTkQxEBM/review');
  eq('  the link is the owner’s', REVIEW_LINK_URL, 'https://g.page/r/CfjM3MezTkQxEBM/review');
  eq('placement notes read as a place, or say nothing',
    ['Backyard, along the fence left of the deck stairs.', 'Right side of the driveway next to the mailbox post.', 'Gate code 4411', 'Along the barn wall', 'Call first', ''].map(placementPhrase),
    ['in your backyard', 'on the right side of your driveway next to your mailbox post', null, null, null, null]);
  eq('package words after "your"', [packageWords([{ package: 'JUNIOR', quantity: 1 }]), packageWords([{ package: 'JUNIOR', quantity: 2 }]),
    packageWords([{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }]), packageWords([{ package: 'CUSTOM', quantity: 1 }])],
    ['Junior', '2 Juniors', 'Junior and Sophomore', 'firewood']);
  eq('dollars', [dollars(29500), dollars(29550), dollars(118000)], ['$295', '$295.50', '$1,180']);
  const D = '2026-10-24';
  eq('the cadence: first text due the delivery day; reminder 2 days after it was sent; then weekly',
    [nextChase({ state: 'UNPAID', deliveryDate: D, sends: [], today: '2026-10-24' }).kind,
      nextChase({ state: 'UNPAID', deliveryDate: D, sends: [{ type: 'UNPAID_AFTER_DELIVERY_SENT', occurred_at: '2026-10-24T22:00:00.000Z' }], today: '2026-10-25' }).due_date,
      nextChase({ state: 'UNPAID', deliveryDate: D, sends: [{ type: 'UNPAID_AFTER_DELIVERY_SENT', occurred_at: '2026-10-24T22:00:00.000Z' },
        { type: 'UNPAID_FOLLOW_UP_SENT', occurred_at: '2026-10-26T15:00:00.000Z' }], today: '2026-10-27' }).due_date,
      nextChase({ state: 'SHORT', deliveryDate: D, sends: [], today: D }).kind,
      nextChase({ state: 'UNPAID', deliveryDate: '2026-10-03', sends: [], today: '2026-10-25' }).kind,
      nextChase({ state: 'AMOUNT_UNKNOWN', deliveryDate: D, sends: [], today: D })],
    ['UNPAID_AFTER_DELIVERY', '2026-10-26', '2026-11-02', 'BALANCE_DUE', 'UNPAID_FOLLOW_UP', null]);
  eq('owed states', [owedState({ amount_cents: 29500, status: 'UNPAID', door_method: 'UNPAID' }).state,
    owedState({ amount_cents: 43900, received_cents: 42900, status: 'PARTIAL' }).state,
    owedState({ amount_cents: 29500, status: 'AWAITING_CONFIRMATION', door_method: 'CASH', door_cents: null }).state,
    owedState({ amount_cents: 29500, status: 'AWAITING_CONFIRMATION', door_method: 'VENMO', door_cents: 29500 }).owed,
    owedState({ amount_cents: 29500, status: 'AWAITING_CONFIRMATION', door_method: 'CASH', door_cents: 20000 }).owed_cents,
    owedState({ amount_cents: 29500, status: 'UNPAID' }).state],
    ['UNPAID', 'SHORT', 'AMOUNT_UNKNOWN', false, 9500, 'UNKNOWN']);
  ok('  a line UNPAID only because nothing was recorded gets no money text', nextChase({ state: 'UNKNOWN', deliveryDate: '2026-10-24', sends: [], today: '2026-10-25' }) === null);
}

/* ===================================================================================== THE FIXTURE */
const TODAY = businessToday();
const SAT = addDays(TODAY, -1), OLD = addDays(TODAY, -15), NEXT = addDays(TODAY, 6);
const TS = addDays(TODAY, -20) + 'T12:00:00.000Z';
const { raw, db } = freshDb();
ins(raw, 'standards_revisions', { id: 'std_m', rev: 1, active: 1, created_at: TS, created_by: 't', note: 'fixture',
  packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
  dump_discount_bp: 250, driver_hourly_cents: 1600 });
for (const [id, name] of [['drv_warrick', 'Warrick Cleland'], ['drv_conrad', 'Conrad Halvard']]) {
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
}
const BRAY = 'hsfo_mt_bray_0', LYLE = 'hsfo_mt_lyle_0';
ins(raw, 'operator_devices', { id: 'opd_mb', identity: 'BRAY', device_token_hash: await sha256Hex(BRAY), active: 1, created_at: TS });
ins(raw, 'operator_devices', { id: 'opd_mj', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE), active: 1, created_at: TS });
const route = (id, date, driver, { close = false, status = 'APPROVED' } = {}) => {
  ins(raw, 'routes', { id, route_date: date, driver_id: driver, status, version: 1, load_count: 1, approved_at: TS, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  if (close) ins(raw, 'route_day_close', { route_id: id, driver_id: driver, delivery_date: date, return_kind: 'BARN', return_at: date + 'T22:00:00.000Z',
    closed_at: date + 'T22:00:00.000Z', received_at: date + 'T22:00:00.000Z', closed_by: driver, recorded_late: 0, stops_total: 1, stops_settled: 1, money_handoff: 'DONE', created_at: TS });
};
route('rte_sat', SAT, 'drv_warrick', { close: true });
route('rte_old', OLD, 'drv_conrad', { close: true });
let seq = 0;
function delivery(d) {
  seq += 1;
  const oid = 'ord_' + d.key, sid = 'stp_' + d.key;
  ins(raw, 'orders', { id: oid, customer_name: d.name, canonical_key: oid, package: d.items[0][0], service: 'STACKED', order_status: 'COMPLETED',
    amount_due_cents: d.due, phone: d.phone === undefined ? '404555010' + (seq % 10) : d.phone, placement_access: d.placement || null,
    created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', pre_cutover: 0, title: d.title || null, planned_date: d.date });
  d.items.forEach(([pkg, qty], i) => ins(raw, 'order_items', { id: 'oi_' + d.key + i, order_id: oid, package: pkg, quantity: qty, seq: i + 1, created_at: TS, updated_at: TS }));
  ins(raw, 'route_stops', { id: sid, route_id: d.route, order_id: oid, stop_sequence: seq, status: 'COMPLETE', finalized_amount_cents: d.due, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  ins(raw, 'completion_events', { event_id: 'ce_' + d.key, route_stop_id: sid, event_type: 'COMPLETE', event_payload_json: JSON.stringify({ service: 'STACKED' }),
    client_created_at: d.date + 'T18:00:00.000Z', server_received_at: d.date + 'T18:00:00.000Z' });
  if (d.review) ins(raw, 'completion_events', { event_id: 'cr_' + d.key, route_stop_id: sid, event_type: 'REVIEW_STATUS', event_payload_json: JSON.stringify(d.review),
    client_created_at: d.date + 'T18:01:00.000Z', server_received_at: d.date + 'T18:01:00.000Z' });
  ins(raw, 'payment_status', { route_stop_id: sid, method: d.method, verified_amount_cents: d.reported === undefined ? null : d.reported, tip_cents: 0,
    reconciliation_status: 'PENDING', custody_state: d.method === 'CASH' ? 'WITH_DRIVER' : null, updated_at: TS, verified_at: d.verified_at || null });
  ins(raw, 'revenue_entries', { id: 'rev_' + d.key, occurred_date: d.date, amount_cents: d.due, received_cents: d.received || 0, status: d.status,
    payment_method: d.method, order_id: oid, route_stop_id: sid, driver_id: d.driver, source_type: 'APP_DELIVERY', source_ref: 'stop:' + sid,
    source_key: 'HSF-ORDER-' + oid, data_mode: 'PRODUCTION', created_by: 'SYSTEM', created_at: TS, updated_at: d.updated_at || TS });
}
/* Believable made-up customers. */
delivery({ key: 'jones', date: SAT, route: 'rte_sat', driver: 'drv_warrick', name: 'David Jones', items: [['JUNIOR', 1]], due: 29500, method: 'UNPAID', status: 'UNPAID',
  placement: 'On the wood rack in the backyard. Gate is unlocked.' });
delivery({ key: 'rick', date: SAT, route: 'rte_sat', driver: 'drv_warrick', name: 'Karen Rick', items: [['JUNIOR', 1], ['SOPHOMORE', 1]], due: 43900, method: 'ZELLE',
  reported: 42900, received: 42900, status: 'PARTIAL' });
delivery({ key: 'bollingham', date: SAT, route: 'rte_sat', driver: 'drv_warrick', name: 'Richard Bollingham', items: [['JUNIOR', 1]], due: 29500, method: 'VENMO', reported: 29500, status: 'AWAITING_CONFIRMATION' });
delivery({ key: 'ortiz', date: SAT, route: 'rte_sat', driver: 'drv_warrick', name: 'Luis Ortiz', items: [['JUNIOR', 1]], due: 29500, method: 'CASH', status: 'AWAITING_CONFIRMATION' });
delivery({ key: 'hall', date: SAT, route: 'rte_sat', driver: 'drv_warrick', name: 'Thomas Hall', items: [['JUNIOR', 1]], due: 29500, method: 'UNPAID', received: 29500, status: 'RECEIVED',
  updated_at: TODAY + 'T15:00:00.000Z', verified_at: TODAY + 'T15:00:00.000Z' });
delivery({ key: 'pike', date: SAT, route: 'rte_sat', driver: 'drv_warrick', name: 'Gordon Pike', items: [['JUNIOR', 1]], due: 29500, method: 'VENMO', reported: 29500, received: 29500,
  status: 'RECEIVED', review: { outcome: 'ASKED', detail: 'NEEDS_LINK' } });
/* NEEDS_LINK, and the driver's phone recorded that it texted the link: never queued again (coordinator 2026-10-25). */
delivery({ key: 'fields', date: SAT, route: 'rte_sat', driver: 'drv_warrick', name: 'Rachel Fields', items: [['JUNIOR', 1]], due: 29500, method: 'CASH', reported: 29500,
  received: 29500, status: 'RECEIVED', review: { outcome: 'ASKED', detail: 'NEEDS_LINK' } });
ins(raw, 'completion_events', { event_id: 'cn_fields', route_stop_id: 'stp_fields', event_type: 'NOTE',
  event_payload_json: JSON.stringify({ kind: 'REFERRAL_ASK', answer: 'YES', sent: true, via: 'THANK_YOU' }),
  client_created_at: SAT + 'T18:05:00.000Z', server_received_at: SAT + 'T18:05:00.000Z' });
delivery({ key: 'nash', date: SAT, route: 'rte_sat', driver: 'drv_warrick', name: 'Owen Nash', items: [['JUNIOR', 1]], due: 29500, method: 'CASH', reported: 29500,
  received: 29500, status: 'RECEIVED', review: { outcome: 'ASKED', detail: 'NEEDS_LINK', link_sent_at: SAT + 'T18:02:00.000Z' } });
/* today-truth-1 (owner 2026-11-10): the driver said "text them the link", but a Google review under their name arrived on
   or after the delivery that nobody linked. Production 11/10: Doug Lillingham (11/8) reviewed as "Douglas Lillingham" on
   11/9; "Anna" (11/6) as "Anna Fraley" on 11/9. No link is texted to somebody who already reviewed. Carl Moss's review is
   from before this delivery: since review-ref-1 (owner 11/14) that means he already reviewed, so no link either. */
delivery({ key: 'lane', date: SAT, route: 'rte_sat', driver: 'drv_warrick', name: 'Doug Lane', items: [['JUNIOR', 1]], due: 29500, method: 'CASH', reported: 29500,
  received: 29500, status: 'RECEIVED', review: { outcome: 'ASKED', detail: 'NEEDS_LINK' } });
delivery({ key: 'tess', date: SAT, route: 'rte_sat', driver: 'drv_warrick', name: 'Tess', items: [['JUNIOR', 1]], due: 29500, method: 'CASH', reported: 29500,
  received: 29500, status: 'RECEIVED', review: { outcome: 'ASKED', detail: 'NEEDS_LINK' } });
delivery({ key: 'moss', date: SAT, route: 'rte_sat', driver: 'drv_warrick', name: 'Carl Moss', items: [['JUNIOR', 1]], due: 29500, method: 'CASH', reported: 29500,
  received: 29500, status: 'RECEIVED', review: { outcome: 'ASKED', detail: 'NEEDS_LINK' } });
for (const [id, who, day] of [['rvw_mt_lane', 'Douglas Lane', TODAY], ['rvw_mt_tess', 'Tess Whitford', SAT], ['rvw_mt_moss', 'Carl Moss', OLD]]) {
  ins(raw, 'review_events', { id, source: 'GOOGLE_API', external_id: id, reviewer_name: who, normalized_name: who.toLowerCase(), rating: 5,
    review_date: day, imported_at: TS });
}
delivery({ key: 'nopho', date: SAT, route: 'rte_sat', driver: 'drv_warrick', name: 'Sandra Bell', items: [['FRESHMAN', 1]], due: 3900, method: 'UNPAID', status: 'UNPAID', phone: null });
delivery({ key: 'old', date: OLD, route: 'rte_old', driver: 'drv_conrad', name: 'Mark Ellis', items: [['SOPHOMORE', 1]], due: 10900, method: 'UNPAID', status: 'UNPAID' });

const call = async (fn, token, url, body) => {
  const res = await fn({ request: new Request('https://x' + url, { method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
  env: { HSF_DB: db, HSF_TEST_CONTROLS: '1' }, params: {}, waitUntil: () => {} });
  const j = await res.json();
  return { status: res.status, body: j.data || j };
};

/* ===================================================================================== PART Q */
console.log('\n== PART Q: the queue ==');
{
  const m = await moneyMessages(db, LYLE_ACTOR, { today: TODAY });
  const byKey = new Map(m.texts.map((t) => [t.kind + ':' + t.customer_name, t]));
  const j = byKey.get('UNPAID_AFTER_DELIVERY:David Jones');
  ok('a. David Jones (UNPAID at the door) owes the after-delivery text, due at once', j && j.due_date === SAT, m.texts.map((t) => t.kind + ':' + t.customer_name));
  eq('  in the owner’s words: Warrick, the Junior, where it was put, yesterday, sorry we missed you, the total', j && j.draft,
    'Hi Mr. Jones, this is Bray with High School Firewood. Warrick stacked your Junior on your wood rack in your backyard yesterday. Sorry we missed you!\n\n' +
    'Your total is $295. We prefer cash. If cash won\'t work, you can Zelle highschool.firewood@gmail.com.\n\nThank you!');
  const r = byKey.get('BALANCE_DUE:Karen Rick');
  ok('c. Karen Rick ($429 of $439) owes the balance-due text, naming the day and $10', r && /We received \$429 of the \$439 total, so \$10 is still open/.test(r.draft), r);
  ok('d. Thomas Hall (unpaid at the door, now paid in full) owes the thank-you', byKey.get('PAYMENT_THANKS:Thomas Hall') &&
    byKey.get('PAYMENT_THANKS:Thomas Hall').draft === 'Got it, thank you Mr. Hall! You\'re all set.');
  ok('e. Gordon Pike (driver: they want the link texted) owes the review link', byKey.get('REVIEW_LINK:Gordon Pike') &&
    byKey.get('REVIEW_LINK:Gordon Pike').draft.includes(REVIEW_LINK_URL));
  ok('  no review link where the driver\u2019s phone recorded texting it (the thank-you note, or link_sent_at)',
    !byKey.get('REVIEW_LINK:Rachel Fields') && !byKey.get('REVIEW_LINK:Owen Nash'), [...byKey.keys()]);
  ok('  no review link to a customer who already reviewed, linked or not (today-truth-1): Doug Lane as "Douglas Lane", "Tess" as "Tess Whitford"',
    !byKey.get('REVIEW_LINK:Doug Lane') && !byKey.get('REVIEW_LINK:Tess'), [...byKey.keys()]);
  /* review-ref-1 (owner Bray 2026-11-14: the review-request texts use the driver's "already reviewed" check): Carl Moss's
     review is from before this delivery, under his full name, and nobody else has that name, so HSF is sure he already
     reviewed (prior-review.mjs, HIGH). Google allows one review per person: no link. Was "he still owes the link". */
  ok('  a review from BEFORE the delivery under his full name: he already reviewed, so no link (review-ref-1)', !byKey.get('REVIEW_LINK:Carl Moss'), [...byKey.keys()]);
  ok('  Gordon Pike paid at the door: no thank-you for him (nothing was chased)', !byKey.get('PAYMENT_THANKS:Gordon Pike'));
  ok('nothing for Richard Bollingham: a Venmo reported in full is the verify pile, not a debt', ![...byKey.keys()].some((k) => k.endsWith('Richard Bollingham')));
  ok('nothing for Luis Ortiz: a cash amount nobody recorded is looked at before anybody is asked', ![...byKey.keys()].some((k) => k.endsWith('Luis Ortiz')));
  const old = byKey.get('UNPAID_FOLLOW_UP:Mark Ellis');
  ok('a delivery 15 days old with no text yet gets the reminder wording, not "today, sorry we missed you"', old && !/Sorry we missed you/.test(old.draft), old);
  const bell = m.texts.find((t) => t.customer_name === 'Sandra Bell');
  ok('no phone: the row says PHONE NEEDED', bell && bell.blocked_reason === 'PHONE NEEDED', bell);
  ok('every money draft: blank lines, no em dash, no "barn"', m.texts.filter((t) => t.draft).every((t) => clean(t.draft) && blankLines(t.draft)), m.texts.map((t) => t.draft));

  /* messages-due: its own money list, the old `due` list unchanged */
  const g = await call(dueGet, LYLE, '/api/operator/messages-due?as_of=' + TODAY);
  ok('messages-due GET lists the money texts apart (money_due), with suggested words and a key', g.status === 200 &&
    (g.body.money_due || []).some((i) => i.type === 'UNPAID_AFTER_DELIVERY' && i.draft && i.key === 'UNPAID_AFTER_DELIVERY:rev_jones'), g.body.money_due);
  ok('  and its `due` list (the day-before run, orders to answer) carries none of them', !(g.body.due || []).some((d) => /UNPAID|BALANCE|THANKS|REVIEW_LINK/.test(String(d.kind || d.type))));

  /* Customer messages (the shared queue) shows them, one primary action each */
  const q = await call(queueGet, BRAY, '/api/operator/messages?as_of=' + TODAY);
  const qi = (q.body.items || []).find((i) => i.key === 'UNPAID_AFTER_DELIVERY:rev_jones');
  ok('Customer messages shows the payment text with TEXT as its one action, signed by Bray for Bray', qi && qi.primary && qi.primary.act === 'msgq-text' &&
    /this is Bray with High School Firewood/.test(qi.draft), qi);
  ok('  counted as money', q.body.counts && q.body.counts.money >= 5, q.body.counts);
  const ed = await call(queuePost, BRAY, '/api/operator/messages', { key: 'BALANCE_DUE:rev_rick', action: 'EDIT', text: 'Hi Ms. Rimm, this is Bray. $10 is still open, whenever is easy!\n\nThank you!' });
  ok('the owner can save his own words for a money text', ed.status === 200 && ed.body.saved, ed.body);

  /* I SENT IT */
  const s1 = await call(duePost, LYLE, '/api/operator/messages-due', { order_id: 'ord_jones', type: 'UNPAID_AFTER_DELIVERY_SENT', revenue_id: 'rev_jones', body_text: j.draft });
  ok('I SENT IT records UNPAID_AFTER_DELIVERY_SENT', s1.status === 200 && s1.body.recorded === true, s1.body);
  const s2 = await call(duePost, BRAY, '/api/operator/messages-due', { order_id: 'ord_jones', type: 'UNPAID_AFTER_DELIVERY_SENT', revenue_id: 'rev_jones', body_text: j.draft });
  ok('  a second tap (the other owner) is already recorded, by Lyle', s2.status === 200 && s2.body.already === true && s2.body.by === 'OPERATOR', s2.body);
  const rows = raw.prepare(`SELECT COUNT(*) AS n FROM communication_events WHERE order_id = 'ord_jones' AND type = 'UNPAID_AFTER_DELIVERY_SENT'`).get();
  eq('  one row', rows.n, 1);
  const after = await moneyMessages(db, LYLE_ACTOR, { today: TODAY });
  ok('  gone from the queue for both', !after.texts.some((t) => t.customer_name === 'David Jones'));
  const later = await moneyMessages(db, LYLE_ACTOR, { today: addDays(TODAY, 2) });
  const rem = later.texts.find((t) => t.customer_name === 'David Jones');
  ok('b. two days after the text: the reminder is due', rem && rem.kind === 'UNPAID_FOLLOW_UP' && /friendly reminder that \$295 is still open/.test(rem.draft), rem);
  await call(duePost, LYLE, '/api/operator/messages-due', { order_id: 'ord_hall', type: 'PAYMENT_THANKS_SENT', revenue_id: 'rev_hall', body_text: 'x' });
  await call(duePost, LYLE, '/api/operator/messages-due', { order_id: 'ord_pike', type: 'REVIEW_LINK_TEXT_SENT', body_text: reviewLinkText() });
  await call(duePost, LYLE, '/api/operator/messages-due', { order_id: 'ord_moss', type: 'REVIEW_LINK_TEXT_SENT', body_text: reviewLinkText() });
  const done = await moneyMessages(db, LYLE_ACTOR, { today: TODAY });
  ok('the thank-you and the review link, once sent, are gone', !done.texts.some((t) => t.kind === 'PAYMENT_THANKS' || t.kind === 'REVIEW_LINK'), done.texts.map((t) => t.kind));
  const bad = await call(duePost, LYLE, '/api/operator/messages-due', { order_id: 'ord_jones', type: 'NOT_A_TYPE' });
  ok('an unknown type is still refused', bad.status === 400);
}

/* ===================================================================================== PART O */
console.log('\n== PART O: Still owed ==');
{
  const o = await call(owedGet, LYLE, '/api/operator/still-owed?as_of=' + TODAY);
  const names = (o.body.owed || []).map((r) => r.customer_name);
  ok('every delivery received < due: not paid, short, amount unknown; never one reported in full or paid', o.status === 200 &&
    ['Mark Ellis', 'David Jones', 'Karen Rick', 'Luis Ortiz', 'Sandra Bell'].every((n) => names.includes(n)) &&
    !names.includes('Richard Bollingham') && !names.includes('Thomas Hall') && !names.includes('Gordon Pike'), names);
  eq('  oldest first', names[0], 'Mark Ellis');
  const jones = o.body.owed.find((r) => r.customer_name === 'David Jones');
  ok('  with the amount, days since delivery, the last text and the next one', jones && jones.owed_cents === 29500 && jones.days_since === 1 &&
    jones.last_text && jones.last_text.kind === 'UNPAID_AFTER_DELIVERY' && jones.last_text.by === 'OPERATOR' &&
    jones.next && jones.next.kind === 'UNPAID_FOLLOW_UP' && jones.next.due_date === addDays(TODAY, 2) && !jones.next.due_now, jones);
  const rick = o.body.owed.find((r) => r.customer_name === 'Karen Rick');
  ok('  Karen Rick: $10, short, the balance text ready to send (with the owner’s saved edit)', rick && rick.owed_cents === 1000 && rick.state === 'SHORT' &&
    rick.next_item && rick.next_item.draft.startsWith('Hi Ms. Rimm, this is Bray. $10'), rick);
  const ortiz = o.body.owed.find((r) => r.customer_name === 'Luis Ortiz');
  ok('  Luis Ortiz: amount unknown, no text, says to check first', ortiz && ortiz.state === 'AMOUNT_UNKNOWN' && !ortiz.next && /Check what arrived/.test(ortiz.next_words), ortiz);
  eq('  the total', o.body.totals.owed_cents, 10900 + 29500 + 1000 + 29500 + 3900);
}

/* ===================================================================================== PART V */
console.log('\n== PART V: the verify pile, split ==');
{
  eq('verifyBucket', [verifyBucket({ status: 'AWAITING_CONFIRMATION', reported_method: 'CASH', reported_cents: 29500, amount_cents: 29500 }).look_words,
    verifyBucket({ status: 'AWAITING_CONFIRMATION', reported_method: 'ZELLE', reported_cents: 29500, amount_cents: 29500 }).look_words,
    verifyBucket({ status: 'AWAITING_CONFIRMATION', reported_method: 'CASH', reported_cents: null, amount_cents: 29500 }).problem_words,
    verifyBucket({ status: 'UNPAID', reported_method: 'UNPAID', amount_cents: 29500 }).problem_words,
    verifyBucket({ status: 'UNPAID', amount_cents: 29500 }).problem_words, verifyBucket({ status: 'PARTIAL', amount_cents: 43900, received_cents: 42900 }).problem_words],
    ['Cash not handed in yet', 'Zelle not confirmed', 'Cash reported, amount unknown', 'Not paid', 'Nobody said if they paid', 'Short']);
  const n = await moneyNeeds(db, {});
  ok('moneyNeeds counts what only needs a look apart from the problems', n.counts.payments_to_look === 1 && n.counts.payment_problems === 5 &&
    n.counts.payments_to_verify === 6, n.counts);
  eq('  the look pile by method', n.look_groups.map((g) => [g.method, g.count, g.cents]), [['VENMO', 1, 29500]]);
  const needs = await backOfficeNeeds(db, {});
  const look = needs.find((x) => x.type === 'PAYMENT_NEEDS_VERIFICATION');
  const probs = needs.find((x) => x.type === 'PAYMENT_PROBLEMS');
  ok('TODAY: "1 PAYMENT TO CONFIRM" with the method line', look && look.title === '1 PAYMENT TO CONFIRM' && /^Venmo 1 \(\$295\.00\)/.test(look.detail), look);
  ok('TODAY: "5 PAYMENT PROBLEMS" that sends him to Still owed', probs && probs.title === '5 PAYMENT PROBLEMS' && probs.card_action === 'owed-open' &&
    /not paid/.test(probs.detail) && /short/.test(probs.detail), probs);
  eq('  both are Bray’s', [ownerOf({ type: 'PAYMENT_NEEDS_VERIFICATION' }).owner, ownerOf({ type: 'PAYMENT_PROBLEMS' }).owner], ['BRAY', 'BRAY']);
}

/* ===================================================================================== PART R */
console.log('\n== PART R: a new order for a finished day ==');
{
  /* Today: both routes delivered and closed by the drivers. A new website order lands for today. */
  route('rte_tw', TODAY, 'drv_warrick', { close: true });
  route('rte_tc', TODAY, 'drv_conrad', { close: true });
  ins(raw, 'orders', { id: 'ord_late', customer_name: 'Janet Moore', canonical_key: 'ord_late', package: 'JUNIOR', service: 'STACKED', order_status: 'NEW',
    created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', pre_cutover: 0, planned_date: TODAY });
  ins(raw, 'orders', { id: 'ord_done1', customer_name: 'Ann Lee', canonical_key: 'ord_done1', package: 'JUNIOR', service: 'STACKED', order_status: 'COMPLETED',
    created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', pre_cutover: 0, planned_date: TODAY });
  ins(raw, 'route_stops', { id: 'stp_done1', route_id: 'rte_tw', order_id: 'ord_done1', stop_sequence: 1, status: 'PENDING', created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  ins(raw, 'repair_attempts', { id: 'rpa_late', delivery_date: TODAY, trigger_kind: 'ORDER_ADDED', trigger_ref: 'ord_late', verdict: 'NEEDS_APPROVAL',
    reasons_json: JSON.stringify([{ kind: 'NEW_COMMITMENT', order_id: 'ord_late', to_driver_id: 'drv_warrick' }]), started_at: TODAY + 'T21:00:00.000Z', finished_at: TODAY + 'T21:00:05.000Z' });
  /* Next Saturday: a live day, a new order: still a plan to approve. */
  route('rte_next', NEXT, 'drv_warrick');
  ins(raw, 'orders', { id: 'ord_next', customer_name: 'Paul Grant', canonical_key: 'ord_next', package: 'JUNIOR', service: 'STACKED', order_status: 'NEW',
    created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', pre_cutover: 0, planned_date: NEXT });
  ins(raw, 'orders', { id: 'ord_next0', customer_name: 'Rita Sims', canonical_key: 'ord_next0', package: 'JUNIOR', service: 'STACKED', order_status: 'ACKNOWLEDGED',
    created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', pre_cutover: 0, planned_date: NEXT });
  ins(raw, 'route_stops', { id: 'stp_next0', route_id: 'rte_next', order_id: 'ord_next0', stop_sequence: 1, status: 'PENDING', created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  ins(raw, 'repair_attempts', { id: 'rpa_next', delivery_date: NEXT, trigger_kind: 'ORDER_ADDED', trigger_ref: 'ord_next', verdict: 'NEEDS_APPROVAL',
    reasons_json: JSON.stringify([{ kind: 'NEW_COMMITMENT', order_id: 'ord_next', to_driver_id: 'drv_warrick' }]), started_at: TODAY + 'T21:00:00.000Z', finished_at: TODAY + 'T21:00:05.000Z' });
  await deriveObligations(db, { date: TODAY });
  const open = raw.prepare(`SELECT entity_id, summary, detail FROM operator_obligations WHERE type = 'ROUTE_REPAIR_NEEDS_APPROVAL' AND completed_at IS NULL`).all();
  const fin = open.find((o) => o.entity_id === TODAY);
  ok('today, every driver closed: "New order for a finished day: pick a new day"', fin && fin.summary === 'New order for a finished day: pick a new day', open);
  ok('  naming Janet Moore and why; nothing added to the finished routes', fin && /^Janet Moore ordered for /.test(fin.detail) &&
    /every driver has finished for the day/.test(fin.detail) && /Nothing was added to the finished routes/.test(fin.detail), fin);
  const live = open.find((o) => o.entity_id === NEXT);
  ok('a live day still gets "A new plan ... needs you"', live && /^A new plan for /.test(live.summary), open);
  /* Janet's order moved to another day: the card closes. */
  raw.prepare(`UPDATE orders SET planned_date = ? WHERE id = 'ord_late'`).run(NEXT);
  await deriveObligations(db, { date: TODAY });
  const still = raw.prepare(`SELECT entity_id FROM operator_obligations WHERE type = 'ROUTE_REPAIR_NEEDS_APPROVAL' AND completed_at IS NULL AND entity_id = ?`).all(TODAY);
  eq('  once the order has a new day, the card is gone', still.length, 0);
}

/* ===================================================================================== PART S */
console.log('\n== PART S: staffing counts hours, not heads ==');
{
  const crew = [{ driver_id: 'a', name: 'Conrad Halvard', end_min: 720 }, { driver_id: 'b', name: 'Warrick Cleland', end_min: 720 }];
  const c = crewCoverage({ crew, work: { a: { ends_at: '14:10' }, b: { ends_at: '13:40' } }, deferred: 0 });
  ok('two drivers who both stop at noon on an all-day plan: covered until noon, the afternoon needs a driver', c.gap && c.words === 'Covered until 12:00 PM · afternoon needs 1 driver', c);
  ok('  and it says why', /Conrad and Warrick both stop by 12:00 PM; the day’s work runs to about 2:10 PM\./.test(c.why), c.why);
  ok('a crew whose plan ends inside their hours has no gap', !crewCoverage({ crew, work: { a: { ends_at: '11:50' }, b: { ends_at: '12:10' } } }).gap);
  ok('a driver with no end (as long as needed) covers the day', !crewCoverage({ crew: [crew[0], { driver_id: 'b', name: 'Warrick Cleland', end_min: null }],
    work: { a: { ends_at: '14:10' }, b: { ends_at: '16:00' } } }).gap);
  ok('deliveries left over with hard ends is a gap too, using the planner’s count', crewCoverage({ crew, work: { a: { ends_at: '12:00' } }, deferred: 3, requiredMore: 2 }).needs === 2);
  const decision = { date: NEXT, state: 'REQUIRED', confirmed: 2, required_more: 1, coverage: c, feasibility: null };
  decision.words = staffingWords(decision);
  eq('the words lead with the hours, never "2 confirmed"', [decision.words.headline, /confirmed/.test(decision.words.detail)],
    ['COVERED UNTIL 12:00 PM · AFTERNOON NEEDS 1 DRIVER', false]);
  const ob = staffingObligations(decision).raise.find((r) => r.type === 'DAY_STAFFING');
  ok('  and the DAY_STAFFING card says it, HIGH', ob && ob.urgency === 'HIGH' && ob.summary.startsWith('COVERED UNTIL 12:00 PM'), ob);
  const enough = staffingWords({ state: 'ENOUGH', confirmed: 2 });
  eq('  a covered day still reads STAFFING READY', enough.headline, 'STAFFING READY');
}

/* ===================================================================================== PART H */
console.log('\n== PART H: one text a day to a customer who owes ==');
{
  const q = await followUpQueue(db, { today: TODAY });
  const checkIns = q.items.filter((i) => i.step === 'FOLLOW_UP').map((i) => i.customer_name);
  ok('the check-in waits for David Jones (not paid, a money text sent today) and Karen Rick (short)',
    !checkIns.includes('David Jones') && !checkIns.includes('Karen Rick') && q.money_held.includes('ord_jones') && q.money_held.includes('ord_rick'),
    { checkIns, held: q.money_held });
  ok('  a paid customer still gets the check-in (Thomas Hall, Richard Bollingham)', checkIns.includes('Thomas Hall') && checkIns.includes('Richard Bollingham'), checkIns);
  /* David pays today. A money text went to him today, so still nothing more today; tomorrow the check-in comes back. */
  raw.prepare(`UPDATE revenue_entries SET status = 'RECEIVED', received_cents = amount_cents WHERE id = 'rev_jones'`).run();
  const q2 = await followUpQueue(db, { today: TODAY });
  ok('  paid today, but texted today: still one text today', !q2.items.some((i) => i.step === 'FOLLOW_UP' && i.order_id === 'ord_jones'), q2.money_held);
  const q3 = await followUpQueue(db, { today: addDays(TODAY, 1) });
  ok('  the next day, with the money in, the check-in comes back', q3.items.some((i) => i.step === 'FOLLOW_UP' && i.order_id === 'ord_jones'),
    q3.items.map((i) => i.order_id + ':' + i.step));
  const mq = await call(queueGet, LYLE, '/api/operator/messages?as_of=' + TODAY);
  ok('Customer messages never shows a check-in and a money text for the same customer the same day',
    !(mq.body.items || []).some((i) => i.type === 'FOLLOW_UP' && (mq.body.items || []).some((m) => m.money && m.order_id === i.order_id &&
      ['UNPAID_AFTER_DELIVERY', 'UNPAID_FOLLOW_UP', 'BALANCE_DUE'].includes(m.type))), (mq.body.items || []).map((i) => i.type + ':' + i.customer_name));
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
