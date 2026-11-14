/* ALREADY REVIEWED: A REFERRAL INSTEAD (review-ref-1, Operator 5.0H.180.0 / Driver 4.43.0 / v120).
 *
 * Owner (Bray) 2026-11-13: "Since we have the connection to the Google reviews, tell the guys 'just ask for a referral
 * instead of a review'. We could be asking so many people to leave a review, they say yes, but don't realize they
 * already left one."
 *
 *   1  the decision, pure: a record is HIGH; a Google name is HIGH only when it is the full name, dated before the day,
 *      not anonymous / deleted / matched to another household, and no other HSF customer has that name; the weak shapes
 *      are LOW; LOW is never shown and never sent to a phone
 *   2  the words on the Operator card
 *   3  the loader against the real schema: every record kind, the phone's identity, the ON_FILE echo is not evidence
 *   4  the driver's route carries prior_review (HIGH only), read live, and the phone seeds and refreshes it
 *   5  the Operator's order list carries it with its words
 *   6  a friend named at the door with a number becomes ONE lead on Lyle's list, tied to the customer and the driver
 *   7  the driver page and the owner's words (the app is a closed IIFE, so its source is read)
 *
 * No server: an in-memory D1 with every migration applied.   node tests/backend/prior-review.test.mjs */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { freshDb, ins } from './_memory-db.mjs';
import {
  decidePriorReview, priorReviewsFor, priorReviewWords, priorReviewForDriver, nameRelation, customerNameKeys, shortDay, HIGH, LOW
} from '../../functions/_lib/prior-review.mjs';
import { onRequestGet as routeCurrent } from '../../functions/api/driver/route/current.js';
import { onRequestPost as eventsPost } from '../../functions/api/driver/events.js';
import { onRequestGet as ordersGet } from '../../functions/api/operator/orders.js';
import { buildCommit } from '../../functions/_lib/day-commit.mjs';
import { openLeads, doorLeadStatement } from '../../functions/_lib/referral-followup.mjs';
import { stopSeedFromSnapshot, refreshStopLive, priorReviewSeed } from '../../driver-sync.mjs';
import { claimDoorReferrals, driverReferralCounts, DOOR_REFERRAL_NOTE, DOOR_REFERRALS_PAID } from '../../functions/_lib/door-referrals.mjs';
import { deliveredReferrals } from '../../functions/_lib/referral-bonus.mjs';
import { dayAfterStates } from '../../functions/_lib/customer-follow-up.mjs';
import { onRequestGet as driverReferralsGet } from '../../functions/api/driver/referrals.js';
import { onRequestGet as operatorReferralsGet } from '../../functions/api/operator/referrals.js';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const TODAY = businessToday();
const DAY = addDays(TODAY, 1);
const AGO = (n) => addDays(TODAY, -n);

console.log('\n== 1. the decision, pure ==');
{
  const me = { order_id: 'o1', customer_name: 'Kathryn Zzhiggins', phone: '(555) 010-0101' };
  const rv = (name, day, extra = {}) => ({ id: 'rv_' + name, reviewer_name: name, review_date: day, anonymous: false, deleted: false,
    matched_phone_keys: [], ...extra });
  eq('no evidence: not reviewed', decidePriorReview(me, { reviews: [], asOf: DAY }).reviewed, false);

  const rec = decidePriorReview(me, { records: [{ basis: 'MARKED', day: AGO(40) }], asOf: DAY });
  eq('a record (They left a review): HIGH, HSF said so', [rec.reviewed, rec.confidence, rec.basis, rec.source, rec.review_date],
    [true, HIGH, 'MARKED', 'HSF', AGO(40)]);
  const both = decidePriorReview(me, { records: [{ basis: 'MARKED', day: AGO(3) },
    { basis: 'MATCHED', review_date: AGO(41), reviewer_name: 'Kathy Z', review_event_id: 'rv9' }], asOf: DAY });
  eq('  a matched Google review wins, with its own date', [both.basis, both.source, both.review_date, both.review_event_id],
    ['MATCHED', 'GOOGLE', AGO(41), 'rv9']);
  eq('  the driver heard it at the door', decidePriorReview(me, { records: [{ basis: 'DOOR', day: AGO(9) }] }).source, 'DRIVER');

  const full = decidePriorReview(me, { reviews: [rv('Kathryn Zzhiggins', AGO(60))], asOf: DAY });
  eq('the full name on a Google review, nobody else has it: HIGH', [full.reviewed, full.confidence, full.basis, full.review_date],
    [true, HIGH, 'GOOGLE_NAME', AGO(60)]);
  const shared = decidePriorReview(me, { reviews: [rv('Kathryn Zzhiggins', AGO(60))], asOf: DAY,
    owners: new Map([['kathryn|zzhiggins', new Set(['5550100101', '5550109999'])]]) });
  eq('  another HSF customer (another phone) has that name: LOW, not reviewed', [shared.reviewed, shared.confidence, shared.basis],
    [false, LOW, 'GOOGLE_NAME_SHARED']);
  const ownsIt = decidePriorReview(me, { reviews: [rv('Kathryn Zzhiggins', AGO(60))], asOf: DAY,
    owners: new Map([['kathryn|zzhiggins', new Set(['5550100101'])]]) });
  eq('  only this phone holds the name: HIGH', ownsIt.confidence, HIGH);
  eq('  no phone on the order: LOW (cannot tell two people apart)',
    decidePriorReview({ ...me, phone: '' }, { reviews: [rv('Kathryn Zzhiggins', AGO(60))], asOf: DAY }).confidence, LOW);
  eq('a review dated AFTER the day asked about: nothing',
    decidePriorReview(me, { reviews: [rv('Kathryn Zzhiggins', addDays(DAY, 1))], asOf: DAY }).reviewed, false);
  eq('anonymous: nothing', decidePriorReview(me, { reviews: [rv('Kathryn Zzhiggins', AGO(5), { anonymous: true })], asOf: DAY }).reviewed, false);
  eq('deleted on Google: nothing', decidePriorReview(me, { reviews: [rv('Kathryn Zzhiggins', AGO(5), { deleted: true })], asOf: DAY }).reviewed, false);
  eq('already matched to ANOTHER household: somebody else\'s review',
    decidePriorReview(me, { reviews: [rv('Kathryn Zzhiggins', AGO(5), { matched_phone_keys: ['5550107777'] })], asOf: DAY }).reviewed, false);
  eq('  matched to this household: still theirs',
    decidePriorReview(me, { reviews: [rv('Kathryn Zzhiggins', AGO(5), { matched_phone_keys: ['5550100101'] })], asOf: DAY }).confidence, HIGH);

  const kathy = { ...me, customer_name: 'Kathryn Zzhiggins' };
  for (const [name, words] of [['Kathy Zzhiggins', 'a short form of the first name'], ['K. Zzhiggins', 'first initial'], ['Kathryn Z.', 'last initial']]) {
    const d = decidePriorReview(kathy, { reviews: [rv(name, AGO(20))], asOf: DAY });
    eq('"' + name + '" (' + words + '): LOW, never acted on', [d.reviewed, d.confidence, d.basis], [false, LOW, 'GOOGLE_NAME_PARTIAL']);
  }
  eq('a different first name (a spouse): nothing',
    decidePriorReview(kathy, { reviews: [rv('Robert Zzhiggins', AGO(20))], asOf: DAY }).confidence, null);
  eq('a first name alone: nothing', decidePriorReview(kathy, { reviews: [rv('Kathryn', AGO(20))], asOf: DAY }).confidence, null);
  const house = decidePriorReview({ ...me, customer_name: 'Bob & Jane Zzsmyth' }, { reviews: [rv('Jane Zzsmyth', AGO(30))], asOf: DAY });
  eq('a household "Bob & Jane": Jane\'s review counts', [house.confidence, house.basis], [HIGH, 'GOOGLE_NAME']);
  const ident = decidePriorReview({ ...me, customer_name: 'Mrs. Zzhiggins', identity_name: 'Kathryn Zzhiggins' },
    { reviews: [rv('Kathryn Zzhiggins', AGO(30))], asOf: DAY });
  eq('the phone\'s known identity is a name too', ident.confidence, HIGH);
  eq('nameRelation: FULL / PARTIAL / null', [nameRelation('Kathryn Zzhiggins', customerNameKeys('Kathryn Zzhiggins')),
    nameRelation('Kathryn Z', customerNameKeys('Kathryn Zzhiggins')), nameRelation('Sam Lee', customerNameKeys('Kathryn Zzhiggins'))],
  ['FULL', 'PARTIAL', null]);

  eq('the phone is sent HIGH only', [priorReviewForDriver(full), priorReviewForDriver(shared)],
    [{ reviewed: true, source: 'GOOGLE', basis: 'GOOGLE_NAME', review_date: AGO(60) }, null]);
}

console.log('\n== 2. the words on the order card ==');
{
  eq('Google with a date', priorReviewWords({ confidence: HIGH, source: 'GOOGLE', review_date: '2026-10-12' }, '2026-11-14'),
    'Already reviewed (Google, Oct 12)');
  eq('  last season says the year', priorReviewWords({ confidence: HIGH, source: 'GOOGLE', review_date: '2025-11-02' }, '2026-11-14'),
    'Already reviewed (Google, Nov 2, 2025)');
  eq('marked, no review date', priorReviewWords({ confidence: HIGH, source: 'HSF', basis: 'MARKED', review_date: '2026-10-20' }, '2026-11-14'),
    'Already reviewed (marked, Oct 20)');
  eq('told the driver', priorReviewWords({ confidence: HIGH, source: 'DRIVER', basis: 'DOOR', review_date: '2026-10-20' }, '2026-11-14'),
    'Already reviewed (told the driver, Oct 20)');
  eq('the order sheet said so', priorReviewWords({ confidence: HIGH, source: 'HSF', basis: 'ORDER' }), 'Already reviewed (marked on the order)');
  eq('LOW: no words', priorReviewWords({ confidence: LOW, source: 'GOOGLE', review_date: '2026-10-12' }), null);
  eq('shortDay of nothing', shortDay(null), '');
}

/* ---------- a world: one driver with a paired phone, returning customers, the review feed's rows ---------- */
const { raw, db } = freshDb();
const ts = new Date(Date.now() - 86400000).toISOString();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin' };
ins(raw, 'drivers', { id: 'drv_rr', display_name: 'ZZ Warrick Cheekfix', active: 1, training_status: 'READY', driver_tier: 1,
  role: 'DRIVER', created_at: ts, updated_at: ts });
ins(raw, 'trucks', { id: 'trk_rr', driver_id: 'drv_rr', capacity_evidence: 'ESTIMATED', capacity_juniors: 6,
  evidence_note: 'Test fixture capacity. Not a real measurement.', active: 1, created_at: ts, updated_at: ts });
const TOKEN = 'tok_rr_' + Math.random().toString(36).slice(2);
ins(raw, 'driver_devices', { id: 'dev_rr', driver_id: 'drv_rr', device_token_hash: createHash('sha256').update(TOKEN).digest('hex'),
  active: 1, created_at: ts });

let seq = 0;
const order = (name, phone, extra = {}) => {
  const id = 'ord_rr_' + (++seq);
  ins(raw, 'orders', { id, customer_name: name, phone, address: seq + ' Zzpine Ln, Cumming, GA 30040', canonical_key: 'ck_rr_' + seq,
    package: 'JUNIOR', service: 'STACKED', order_status: 'NEW', amount_due_cents: 34500, planned_date: DAY, requested_date: DAY,
    created_at: ts, updated_at: ts, ...extra });
  ins(raw, 'order_items', { id: 'oi_rr_' + seq, order_id: id, package: 'JUNIOR', quantity: 1, seq: 1, created_at: ts, updated_at: ts });
  return id;
};
const review = (name, day, extra = {}) => {
  const id = 'rvw_rr_' + (++seq);
  ins(raw, 'review_events', { id, source: 'GOOGLE_API', external_id: 'g' + seq, reviewer_name: name, normalized_name: name.toLowerCase(),
    rating: 5, review_date: day, review_date_basis: 'REAL', imported_at: ts,
    raw_json: JSON.stringify({ google: { anonymous: false }, feed: { decision: { kind: 'HISTORY' } } }), ...extra });
  return id;
};
/* Last season's delivery for the Ashford household (the old order), matched to their review. */
const oldAshford = order('Dana Zzashford', '(555) 010-0121', { order_status: 'COMPLETED', planned_date: AGO(300), requested_date: AGO(300) });
const ashReview = review('Dana Zzashford', AGO(298));
ins(raw, 'review_matches', { id: 'rvm_rr_1', review_event_id: ashReview, order_id: oldAshford, status: 'MATCHED', confidence: 'OPERATOR_CONFIRMED',
  created_at: ts });

const orders = {
  /* a returning customer whose last order was matched to a review: MATCHED, by phone */
  ashford: order('Dana Zzashford', '555-010-0121'),
  /* only a Google review under her full name (the feed stored it as HISTORY, never matched): GOOGLE_NAME */
  higgins: order('Kathryn Zzhiggins', '(555) 010-0122'),
  /* "Lyle S." on Google: LOW, the phone asks for a review as today */
  partial: order('Lyle Zzsmith', '(555) 010-0123'),
  /* marked "They left a review" on an older order at the same phone: MARKED */
  marked: order('Pat Zzquill', '(555) 010-0124'),
  /* never reviewed */
  fresh: order('Lee Zznewcomb', '(555) 010-0125'),
  /* a driver heard "already reviewed" at the door last time: DOOR */
  door: order('Ray Zzdoorly', '(555) 010-0126'),
  /* the order sheet's Review context says ALREADY: ORDER */
  sheetFlag: order('Tess Zzflagg', '(555) 010-0127', { review_status: 'ALREADY' }),
  /* a common name two HSF customers share: LOW */
  twinA: order('Sam Zztwinly', '(555) 010-0128')
};
order('Sam Zztwinly', '(555) 010-0199', { order_status: 'COMPLETED', planned_date: AGO(200), requested_date: AGO(200) });
review('Sam Zztwinly', AGO(150));
review('Kathryn Zzhiggins', AGO(70));
review('Lyle Z.', AGO(40));
/* A deleted review under the fresh customer's name, and an anonymous one: never evidence. */
review('Lee Zznewcomb', AGO(10), { raw_json: JSON.stringify({ google: {}, feed: { deleted_at: ts } }) });
review('A Google user', AGO(10));
const oldQuill = order('Pat Zzquill', '5550100124', { order_status: 'COMPLETED', planned_date: AGO(30), requested_date: AGO(30) });
ins(raw, 'communication_events', { id: 'cev_rr_mark', order_id: oldQuill, type: 'REVIEW_ALREADY_REVIEWED', channel: 'NONE', status: 'RECORDED',
  actor_type: 'OPERATOR', actor_id: 'lyle', occurred_at: AGO(25) + 'T15:00:00.000Z', created_at: ts });
/* The Doorly household: a completed stop last month where the driver recorded ALREADY REVIEWED (the customer said). */
const oldDoor = order('Ray Zzdoorly', '5550100126', { order_status: 'COMPLETED', planned_date: AGO(20), requested_date: AGO(20) });
ins(raw, 'routes', { id: 'rte_rr_old', route_date: AGO(20), driver_id: 'drv_rr', status: 'COMPLETED', version: 1, created_at: ts, updated_at: ts });
ins(raw, 'route_stops', { id: 'stp_rr_old', route_id: 'rte_rr_old', order_id: oldDoor, stop_sequence: 1, status: 'COMPLETE', created_at: ts, updated_at: ts });
ins(raw, 'completion_events', { event_id: 'cev_rr_door', route_stop_id: 'stp_rr_old', event_type: 'REVIEW_STATUS',
  event_payload_json: JSON.stringify({ outcome: 'ALREADY REVIEWED', detail: 'CUSTOMER_SAID' }), client_created_at: ts, server_received_at: ts });
/* The fresh customer's OLD order carried an ON_FILE echo (the phone repeating a guess): not evidence. */
const oldFresh = order('Lee Zznewcomb', '5550100125', { order_status: 'COMPLETED', planned_date: AGO(15), requested_date: AGO(15) });
ins(raw, 'route_stops', { id: 'stp_rr_old2', route_id: 'rte_rr_old', order_id: oldFresh, stop_sequence: 2, status: 'COMPLETE', created_at: ts, updated_at: ts });
ins(raw, 'completion_events', { event_id: 'cev_rr_echo', route_stop_id: 'stp_rr_old2', event_type: 'REVIEW_STATUS',
  event_payload_json: JSON.stringify({ outcome: 'ALREADY REVIEWED', detail: 'ON_FILE' }), client_created_at: ts, server_received_at: ts });

console.log('\n== 3. the loader, against the real schema ==');
const all = await priorReviewsFor(db, Object.values(orders).map((id) => raw.prepare('SELECT * FROM orders WHERE id = ?').get(id)), { asOf: DAY });
const got = (k) => all.get(orders[k]);
{
  eq('Ashford: the review matched to last season\'s order, by phone', [got('ashford').confidence, got('ashford').basis, got('ashford').review_date],
    [HIGH, 'MATCHED', AGO(298)]);
  eq('Higgins: her full name on a Google review nobody matched', [got('higgins').confidence, got('higgins').basis], [HIGH, 'GOOGLE_NAME']);
  eq('Smithfix: "Lyle Z." is LOW', [got('partial').reviewed, got('partial').confidence], [false, LOW]);
  eq('Quill: marked on the older order at the same phone', [got('marked').confidence, got('marked').basis], [HIGH, 'MARKED']);
  eq('Newcomb: nothing (a deleted review and an ON_FILE echo are not evidence)', got('fresh').reviewed, false);
  eq('Doorly: told the driver last time', [got('door').confidence, got('door').basis, got('door').source], [HIGH, 'DOOR', 'DRIVER']);
  eq('Flagg: the order sheet says ALREADY', [got('sheetFlag').confidence, got('sheetFlag').basis], [HIGH, 'ORDER']);
  eq('Twinly: two HSF customers share the name', [got('twinA').reviewed, got('twinA').basis], [false, 'GOOGLE_NAME_SHARED']);
  eq('a failed read is nothing known, never a throw',
    (await priorReviewsFor({ prepare: () => { throw new Error('down'); } }, [{ id: 'x', customer_name: 'A B', phone: '5550100100' }])).size, 1);
}

console.log('\n== 4. the driver\'s route, and the phone ==');
{
  const res = await buildCommit(db, { date: DAY, actorId: 'test',
    assignments: [{ driver_id: 'drv_rr', stops: Object.values(orders).map((order_id) => ({ order_id })) }] });
  await db.batch(res.statements);
  raw.prepare(`UPDATE routes SET status = 'APPROVED', approved_at = ?, version = 1 WHERE route_date = ?`).run(ts, DAY);
  const get = async (qs = '') => {
    const r = await routeCurrent({ request: new Request('https://hsf.test/api/driver/route/current?date=' + DAY + qs,
      { headers: { Authorization: 'Bearer ' + TOKEN } }), env, params: {}, waitUntil: () => {} });
    return { status: r.status, data: await r.json() };
  };
  const full = await get();
  eq('the route is served', full.status, 200);
  const by = Object.fromEntries(full.data.stops.map((s) => [s.order_id, s]));
  eq('Higgins: prior_review, HIGH only, nothing about the reviewer\'s words', by[orders.higgins].prior_review,
    { reviewed: true, source: 'GOOGLE', basis: 'GOOGLE_NAME', review_date: AGO(70) });
  eq('Ashford: matched last season', by[orders.ashford].prior_review && by[orders.ashford].prior_review.basis, 'MATCHED');
  eq('Smithfix (LOW), Newcomb, Twinly: null, today\'s review ask',
    [by[orders.partial].prior_review, by[orders.fresh].prior_review, by[orders.twinA].prior_review], [null, null, null]);
  const list = await get('&view=list');
  const withheld = list.data.stops.filter((s) => s.detail_withheld);
  ok('a withheld future stop carries no prior_review', withheld.length > 0 && withheld.every((s) => s.prior_review === undefined), withheld.map((s) => s.prior_review));

  const seed = stopSeedFromSnapshot(by[orders.higgins]);
  eq('the phone keeps it as priorReview', seed.priorReview, { source: 'GOOGLE', basis: 'GOOGLE_NAME', reviewDate: AGO(70) });
  eq('  and reviewStatus stays the frozen order value', seed.reviewStatus, 'ASK');
  eq('  an older server (no field): null', priorReviewSeed({ snapshot: {} }), null);
  eq('  reviewed false is null', priorReviewSeed({ prior_review: { reviewed: false } }), null);

  /* A review arrives AFTER the route was sent (the feed runs every 15 minutes): the next sync picks it up, no prompt. */
  const held = [{ sharedOrderId: orders.fresh, sharedStopId: by[orders.fresh].stop_id, priorReview: null }];
  eq('before: nothing to change', refreshStopLive(held, full.data).changed, 0);
  review('Lee Zznewcomb', TODAY);
  const again = await get();
  const r1 = refreshStopLive(held, again.data);
  eq('a review that reached HSF after the route was sent: the held stop takes it', [r1.changed >= 1, held[0].priorReview && held[0].priorReview.basis],
    [true, 'GOOGLE_NAME']);
  eq('  and once is once', refreshStopLive(held, again.data).changed, 0);
}

console.log('\n== 5. the Operator\'s order list ==');
{
  const r = await ordersGet({ request: new Request('https://hsf.test/api/operator/orders', { headers: { Authorization: 'Bearer test-admin' } }),
    env, params: {}, waitUntil: () => {} });
  const d = await r.json();
  eq('the list is served', r.status, 200);
  const row = (id) => (d.orders || d.results || []).find((o) => o.id === id);
  const h = row(orders.higgins);
  ok('Higgins: "Already reviewed (Google, <date>)"', h && h.prior_review && h.prior_review.words === priorReviewWords({ confidence: HIGH, source: 'GOOGLE',
    review_date: AGO(70) }, TODAY) && /^Already reviewed \(Google, [A-Z][a-z]{2} \d{1,2}(, \d{4})?\)$/.test(h.prior_review.words), h && h.prior_review);
  eq('Quill: marked', row(orders.marked).prior_review.words, priorReviewWords({ confidence: HIGH, source: 'HSF', basis: 'MARKED', review_date: AGO(25) }, TODAY));
  eq('Smithfix: LOW travels, with no words', [row(orders.partial).prior_review.confidence, row(orders.partial).prior_review.words], [LOW, null]);
  eq('Newcomb: reviewed today (the review added in section 4)', !!row(orders.fresh).prior_review, true);
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  ok('operator.js: both order cards print the line, HIGH only', /function priorReviewLine\(o, cls\)/.test(op) &&
    /p\.confidence !== 'HIGH'/.test(op) && (op.match(/priorReviewLine\(o, '(sub|rowcard-meta)'\)/g) || []).length === 2);
  ok('operator.js: the lead card names the driver who asked at the door', /it\.heard_by \? '\. ' \+ it\.heard_by \+ ' asked at the door\.'/.test(op));
}

console.log('\n== 6. a friend named at the door becomes one lead ==');
{
  const stop = raw.prepare(`SELECT id FROM route_stops WHERE order_id = ?`).get(orders.higgins);
  let evn = 0;
  const post = async (payload, eventId = 'ev_rr_' + (++evn)) => {
    const request = new Request('https://hsf.test/api/driver/events', { method: 'POST',
      headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_id: eventId, route_stop_id: stop.id, event_type: 'NOTE', payload, client_created_at: new Date().toISOString() }) });
    return (await eventsPost({ request, env, params: {}, waitUntil: () => {} })).json();
  };
  const leads = () => raw.prepare(`SELECT * FROM communication_events WHERE type = 'REFERRAL_LEAD' AND order_id = ?`).all(orders.higgins);
  const no = await post({ kind: 'REFERRAL_ASK', answer: 'NO', who: 'Mia Zzfriend', friend_phone: '555-010-0150' });
  eq('a NO is recorded, and is not a lead', [no.results && no.results[0].ok, leads().length], [true, 0]);
  await post({ kind: 'REFERRAL_ASK', answer: 'YES', who: 'Mia Zzfriend', friend_phone: null });
  eq('a name with no number: no lead (Lyle asks for the number on the card, as today)', leads().length, 0);
  const yes = await post({ kind: 'REFERRAL_ASK', answer: 'YES', who: 'Mia Zzfriend', friend_phone: '(555) 010-0150', prior_review: 'ON_FILE' });
  ok('a YES with a name and a 10-digit number is recorded', yes.results && yes.results[0].ok, yes);
  const l = leads();
  eq('ONE open lead on the referring customer\'s order', [l.length, l[0] && l[0].status, l[0] && l[0].actor_type, l[0] && l[0].actor_id],
    [1, 'OPEN', 'DRIVER', 'drv_rr']);
  eq('  the friend, the number, and the driver who heard it', JSON.parse(l[0].body_text),
    { name: 'Mia Zzfriend', phone: '(555) 010-0150', phone_key: '5550100150', via: 'DOOR', via_driver_id: 'drv_rr' });
  await post({ kind: 'REFERRAL_ASK', answer: 'YES', who: 'Mia Zzfriend', friend_phone: '5550100150', via: 'THANK_YOU_PAGE' });
  eq('  the same friend again (another note, the thank-you): still one', leads().length, 1);
  const open = (await openLeads(db)).find((x) => x.phone_key === '5550100150');
  eq('Lyle\'s list: referred by the customer, heard by the driver (first name, no ZZ)', [open && open.referred_by, open && open.heard_by],
    ['Kathryn Zzhiggins', 'Warrick']);
  eq('doorLeadStatement: not a referral note is nothing', [doorLeadStatement(db, { orderId: 'x', payload: { kind: 'PAY_ASK_SENT' } }),
    doorLeadStatement(db, { orderId: null, payload: { kind: 'REFERRAL_ASK', answer: 'YES', who: 'A', friend_phone: '5550100150' } })], [null, null]);
  const denied = await post({ kind: 'PRIOR_REVIEW_DENIED', source: 'GOOGLE', basis: 'GOOGLE_NAME', review_date: AGO(70) });
  ok('"They say they never left a review" is accepted as a NOTE (the office can see it)', denied.results && denied.results[0].ok, denied);
}

console.log('\n== 7. the driver page and the owner\'s words ==');
{
  const sop = readFileSync(join(ROOT, 'sop-data.js'), 'utf8');
  ok('the lead line, word for word', sop.includes("priorReviewLead: 'They already left us a review. Thank them for it and ask for a referral instead:'"));
  ok('the owner\'s words, word for word (no comma before a name, none here)', sop.includes(
    "referralAskReviewed: 'Thank you so much for the review you left us! Do you know anyone else who could use firewood this winter?'"));
  ok('today\'s review ask is unchanged', sop.includes("reviewRequest: 'Would you be willing to leave a review today?'"));
  ok('  the old 10/25 words are gone: "they said they already left one" uses the same words (owner 11/14)',
    !sop.includes('Do you know anyone who might want firewood?') && !/referralAskKnownReviewed/.test(sop));
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('app.js: the review page asks rdKnownReviewed (order, on file, or prior_review)', /var already = rdKnownReviewed\(s\);/.test(app) &&
    /function rdKnownReviewed\(s\)[\s\S]{0,260}!!s\.priorReview;/.test(app));
  ok('app.js: the customer saying they never did wins', /if \(!s \|\| \(s\.flow && s\.flow\.priorReviewWrong\)\) return false;/.test(app));
  ok('app.js: the referral-instead page says the lead line and the words', /esc\(SOP\.MESSAGES\.priorReviewLead\)/.test(app) &&
    /data-say="referral-reviewed">“' \+ esc\(SOP\.MESSAGES\.referralAskReviewed\)/.test(app));
  ok('app.js: one tap records the review as ALREADY REVIEWED / ON_FILE and the referral answer',
    /'rd-reviewed-referral': function \(d\)[\s\S]{0,300}reviewOutcome = 'ALREADY REVIEWED';\s*s\.result\.reviewDetail = 'ON_FILE';[\s\S]{0,200}Actions\['rd-referral'\]/.test(app));
  ok('app.js: the way out sends PRIOR_REVIEW_DENIED and brings the ask back', /'rd-prior-review-wrong': function[\s\S]{0,400}kind: 'PRIOR_REVIEW_DENIED'/.test(app));
  ok('app.js: who they named, and their number, on every referral page', (app.match(/rdReferralCaptureHtml\(s\),/g) || []).length === 3 &&
    /flow\.referralPhone/.test(app));
  ok('app.js: the referral note carries the friend\'s number only with a yes and a name',
    /friend_phone: answer !== 'NO' && who \? rdReferralPhone\(s\) : null/.test(app));
  ok('app.js: a known reviewer is a reviewer for the referral rules', /r\.reviewOutcome === 'ALREADY REVIEWED' \|\| rdKnownReviewed\(s\);/.test(app));
}

console.log('\n== 8. the friend orders: the driver\'s referral, pinned, counted, not paid (owner 11/14) ==');
{
  eq('door referrals are not paid (Bray decides a bonus later)', DOOR_REFERRALS_PAID, false);
  /* Mia was named at the Higgins door in section 6 (lead at ~now). Mia orders after. */
  const later = new Date(Date.now() + 60000).toISOString();
  const mia = order('Mia Zzfriend', '555.010.0150', { created_at: later, updated_at: later });
  /* An order at the same number from BEFORE the lead (an old customer) is not this referral. */
  const before = new Date(Date.now() - 10 * 86400000).toISOString();
  const old = order('Mia Zzfriend', '5550100150', { created_at: before, updated_at: before, planned_date: AGO(9), requested_date: AGO(9) });
  /* A friend whose order already names a driver: the owner's word wins. */
  const named = order('Mia Zzfriend', '(555) 010-0150', { created_at: later, updated_at: later, preferred_driver_id: 'drv_rr',
    preferred_driver_note: 'Referred by the owner' });
  const claimed = await claimDoorReferrals(db);
  eq('one claim: the order placed after the lead', claimed.map((c) => c.order_id), [mia]);
  const m = raw.prepare('SELECT * FROM orders WHERE id = ?').get(mia);
  eq('  pinned to the driver who asked, with the door note', [m.preferred_driver_id, m.preferred_driver_note],
    ['drv_rr', DOOR_REFERRAL_NOTE + ': Warrick asked Kathryn Zzhiggins at the door']);
  eq('  the older order is untouched', raw.prepare('SELECT preferred_driver_id FROM orders WHERE id = ?').get(old).preferred_driver_id, null);
  eq('  the owner-named order keeps its note', raw.prepare('SELECT preferred_driver_note FROM orders WHERE id = ?').get(named).preferred_driver_note,
    'Referred by the owner');
  const lead = raw.prepare(`SELECT status, body_text FROM communication_events WHERE type = 'REFERRAL_LEAD' AND order_id = ?`).get(orders.higgins);
  eq('  the lead is closed as ORDERED (Lyle does not text a friend who already ordered)', [lead.status, JSON.parse(lead.body_text).ordered_order_id],
    ['ORDERED', mia]);
  eq('  and it is off Lyle\'s list', (await openLeads(db)).some((x) => x.phone_key === '5550100150'), false);
  eq('a second look claims nothing', (await claimDoorReferrals(db)).length, 0);
  ok('an audit row says why', !!raw.prepare(`SELECT 1 FROM audit_log WHERE action = 'DOOR_REFERRAL_CLAIMED' AND entity_id = ?`).get(mia));

  /* Delivered: it counts for him, and no bonus is computed for it. An ordinary referral still is. */
  raw.prepare(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ?`).run(mia);
  const plain = order('Zoe Zzplain', '(555) 010-0160', { order_status: 'COMPLETED', preferred_driver_id: 'drv_rr', preferred_driver_note: 'Referred by Warrick' });
  const refs = await deliveredReferrals(db, { driverId: 'drv_rr' });
  eq('the bonus ledger leaves the door referral out, keeps the ordinary one', refs.map((r) => r.order_id).sort(), [plain]);

  const counts = await driverReferralCounts(db, 'drv_rr');
  eq('his numbers: friends named (with a name, one per stop), ordered, delivered', [counts.named, counts.ordered, counts.delivered], [1, 1, 1]);
  eq('  the latest, first names only', counts.recent.map((x) => [x.friend, x.ordered]), [['Mia', true]]);
  const get = async () => {
    const r = await driverReferralsGet({ request: new Request('https://hsf.test/api/driver/referrals', { headers: { Authorization: 'Bearer ' + TOKEN } }),
      env, params: {}, waitUntil: () => {} });
    return { status: r.status, data: await r.json() };
  };
  const mine = await get();
  eq('GET /api/driver/referrals: his own numbers', [mine.status, mine.data.named, mine.data.ordered, mine.data.delivered], [200, 1, 1, 1]);
  ok('  nothing about money in it', !/cents|bonus|\$/.test(JSON.stringify(mine.data)), mine.data);
  const anon = await driverReferralsGet({ request: new Request('https://hsf.test/api/driver/referrals'), env, params: {}, waitUntil: () => {} });
  eq('  no phone token: 401', anon.status, 401);

  /* The Operator's REFERRED BY read claims too, so the sticker shows as soon as the friend orders. */
  const t = new Date(Date.now() + 120000).toISOString();
  ins(raw, 'communication_events', { id: 'lead_rr_2', order_id: orders.marked, type: 'REFERRAL_LEAD', channel: 'NONE', status: 'OPEN',
    actor_type: 'DRIVER', actor_id: 'drv_rr', occurred_at: ts, created_at: ts, idempotency_key: 'rl:' + orders.marked + ':5550100170',
    body_text: JSON.stringify({ name: 'Ann Zzpal', phone: '555-010-0170', phone_key: '5550100170', via: 'DOOR', via_driver_id: 'drv_rr' }) });
  const ann = order('Ann Zzpal', '555-010-0170', { created_at: t, updated_at: t });
  const op = await operatorReferralsGet({ request: new Request('https://hsf.test/api/operator/referrals', { headers: { Authorization: 'Bearer test-admin' } }),
    env, params: {}, waitUntil: () => {} });
  const od = await op.json();
  ok('the REFERRED BY read names him on the new order', (od.referrals || []).some((r) => r.order_id === ann && r.first_name === 'Warrick'), od.referrals);
}

console.log('\n== 9. the day-after review request uses the same check (owner 11/14) ==');
{
  /* Ashford (reviewed last season, MATCHED) delivered yesterday; Newcomb-2 never reviewed. */
  const y = AGO(1);
  ins(raw, 'routes', { id: 'rte_rr_y', route_date: y, driver_id: 'drv_rr', status: 'APPROVED', version: 1, created_at: ts, updated_at: ts });
  let n0 = 0;
  const del = (name, phone) => {
    const id = order(name, phone, { order_status: 'COMPLETED', planned_date: y, requested_date: y });
    ins(raw, 'route_stops', { id: 'stp_' + id, route_id: 'rte_rr_y', stop_sequence: ++n0, order_id: id, status: 'COMPLETE', created_at: ts, updated_at: ts });
    ins(raw, 'completion_events', { event_id: 'cev_' + id, route_stop_id: 'stp_' + id, event_type: 'COMPLETE', event_payload_json: '{}',
      client_created_at: y + 'T18:00:00.000Z', server_received_at: y + 'T18:00:00.000Z' });
    return raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  };
  const ash = del('Dana Zzashford', '(555) 010-0121');
  const nov = del('Nova Zznever', '(555) 010-0180');
  const [a0] = await dayAfterStates(db, [ash], { today: TODAY });
  eq('reviewed last season: the check-in still goes (it is not a review ask), and the review knows',
    [a0.step, a0.review.prior_review && a0.review.prior_review.basis], ['FOLLOW_UP', 'MATCHED']);
  /* Both checked in; both answered happily. */
  for (const o of [ash, nov]) {
    for (const [type, st] of [['FOLLOW_UP_SENT', 'SENT'], ['FOLLOW_UP_ALL_GOOD', 'RECORDED']]) {
      ins(raw, 'communication_events', { id: 'cev_' + type + o.id, order_id: o.id, type, channel: 'SMS', status: st, actor_type: 'OPERATOR',
        actor_id: 'lyle', occurred_at: TODAY + 'T15:00:00.000Z', created_at: ts });
    }
  }
  const [a, n] = await dayAfterStates(db, [ash, nov], { today: TODAY });
  ok('happy and reviewed before: no review request, on to the week-later share ask', a.step !== 'REVIEW_REQUEST' && a.text === null &&
    (a.hold === 'SHARE_LATER' || a.step === 'REFERRAL_ASK'), { step: a.step, hold: a.hold });
  eq('  and no thank-you is made due for an old review', a.thank_you ? a.thank_you.state : 'NONE', 'NONE');
  eq('never reviewed and happy: the review request, as today', [n.step, n.review.prior_review], ['REVIEW_REQUEST', null]);
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  ok('operator.js: Lyle\'s card says why there is no review request', /REVIEWED_BEFORE: 'Already reviewed us before, so no review request\.'/.test(op));
  const mt = readFileSync(join(ROOT, 'functions/_lib/money-texts.mjs'), 'utf8');
  ok('money-texts: the review-link text skips a HIGH prior review too', /p\.confidence === PRIOR_HIGH\) done\.add\(oid\)/.test(mt));
}

console.log('\n== 10. the Driver app: his referrals, and the said path\'s words ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const sh = readFileSync(join(ROOT, 'driver-shared.mjs'), 'utf8');
  ok('Help has "My referrals" with his numbers', /rdRow\('My referrals', 'goto-referrals'/.test(app) && /'goto-referrals': function \(\) \{ myRefsSheet\(\); \}/.test(app));
  ok('Home says it only on a calm screen (night before, no route, route done)', (app.match(/rdMyRefsLine\(v\);/g) || []).length === 3);
  ok('never in Practice', /if \(!sh \|\| !sh\.myReferrals \|\| practiceState\.active \|\| previewMode\(\)\) return null;/.test(app));
  ok('the phone keeps the last numbers per driver (no signal)', /MY_REFERRALS_KEY = 'hsfMyReferrals_v1'/.test(sh) && /loadMyReferrals, myReferrals,/.test(sh));
  ok('"They said they already left a review" asks with the same new words', /r\.reviewOutcome === 'ALREADY REVIEWED' && SOP\.MESSAGES\.referralAskReviewed/.test(app));
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
