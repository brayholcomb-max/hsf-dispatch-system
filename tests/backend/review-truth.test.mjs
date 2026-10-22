/* P5C — REVIEW TRUTH: THE RIGHT DATE, A REAL RATING, AND A SECOND LOOK (2026-09-20).
 *
 * THE AUDIT THAT CAUSED THIS SUITE. HSF holds 168 reviews. Not one carries a star rating, not
 * one carries review text, and every one carries the same date — 2026-08-12 — which is the
 * single bulk value in the source sheet's "Review Confirmed Date" column, not the day anybody
 * wrote a review. The sheet has nine columns and NO rating column at all, so the rating is
 * missing at SOURCE; HSF looks for it and finds nothing.
 *
 * And all 168 matches were decided on 2026-08-29, when HSF had ZERO completed deliveries, and
 * have never been reconsidered — because the importer only re-decides a row whose SHEET
 * fingerprint changed, and the sheet is not the side that moves.
 *
 * Four things are proved here:
 *   1. a confirmation date NEVER becomes the review date;
 *   2. a review with no rating can never pay anybody;
 *   3. a review judged against nothing gets judged again when HSF learns of deliveries;
 *   4. a bonus from before HSF's ledger existed is ADVISORY, because "no record of payment" is
 *      not the same as "not paid".
 *
 *   node tests/backend/review-truth.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { reevaluateMatches, pendingReevaluation, completedDeliveries }
  from '../../functions/_lib/review-reevaluate.mjs';
import { bonusDecision, createBonus, bonusClassFor, priorPaymentEvidence,
         BONUS_CLASS, LEDGER_CUTOVER, TIER, matchTier }
  from '../../functions/_lib/review-attribution.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const ts = '2026-09-19T12:00:00.000Z';
const NOW = '2026-09-21T00:00:00.000Z';
let seq = 0;
const newId = (p) => p + '_c' + (++seq);

function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_c', rev: 1, active: 1, created_at: ts, created_by: 't', note: 'f',
    packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 } }), dump_discount_bp: 250, driver_hourly_cents: 1600 });
  return { raw, db };
}
const driver = (raw, name) => {
  const id = 'drv_c' + (++seq);
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1,
    role: 'DRIVER', created_at: ts, updated_at: ts });
  return id;
};
const order = (raw, name, phone) => {
  const id = 'ord_c' + (++seq);
  ins(raw, 'orders', { id, canonical_key: 'ck' + seq, customer_name: name,
    phone: phone || ('(555) 450-' + String(1000 + seq)),
    address: (10 + seq) + ' Truth Rd, Ball Ground, GA',
    package: 'JUNIOR', service: 'STACKED', order_status: 'COMPLETED', requested_date: '2026-09-19',
    amount_due_cents: 29500, created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  return id;
};
const deliver = (raw, orderId, driverId, { confirmed = true, date = '2026-09-19' } = {}) => {
  const ex = raw.prepare('SELECT id FROM routes WHERE route_date = ? AND driver_id = ?').get(date, driverId);
  let rid = ex && ex.id;
  if (!rid) { rid = 'rte_c' + (++seq);
    ins(raw, 'routes', { id: rid, route_date: date, driver_id: driverId, status: 'APPROVED',
      version: 1, created_at: ts, updated_at: ts }); }
  const sid = 'stp_c' + (++seq);
  ins(raw, 'route_stops', { id: sid, route_id: rid, order_id: orderId, stop_sequence: seq,
    status: confirmed ? 'COMPLETE' : 'PENDING', created_at: ts, updated_at: ts });
  if (confirmed) {
    ins(raw, 'completion_events', { event_id: 'ev_c' + (++seq), route_stop_id: sid,
      event_type: 'COMPLETE', event_payload_json: '{}',
      client_created_at: date + 'T17:30:00.000Z', server_received_at: date + 'T17:30:00.000Z' });
  }
  return sid;
};
const review = (raw, { name = 'Gregory Jones', rating = 5, reviewDate = null,
                       confirmedDate = null, phone = null, sourceRowId = null } = {}) => {
  const id = 'rev_c' + (++seq);
  ins(raw, 'review_events', { id, source: 'GOOGLE', reviewer_name: name,
    normalized_name: name.toLowerCase().replace(/[^a-z]/g, ''), rating,
    review_date: reviewDate, confirmed_date: confirmedDate,
    review_date_basis: reviewDate ? 'REAL' : (confirmedDate ? 'CONFIRMED_ONLY' : 'NONE'),
    phone, source_row_id: sourceRowId, imported_at: ts });
  return id;
};
const match = (raw, reviewId, { orderId = null, confidence = 'NO_CANDIDATE',
                                status = 'NEEDS_REVIEW', decided = 0, resolvedBy = null } = {}) => {
  const id = 'mat_c' + (++seq);
  ins(raw, 'review_matches', { id, review_event_id: reviewId, order_id: orderId,
    status, confidence, created_at: ts, decided_candidates: decided, resolved_by: resolvedBy });
  return id;
};
const rowOf = (raw, id) => raw.prepare(
  `SELECT m.*, e.rating, e.review_date, e.confirmed_date, e.review_date_basis
     FROM review_matches m JOIN review_events e ON e.id = m.review_event_id WHERE m.id = ?`).get(id);

console.log('\n== a confirmation date is not a review date ==');
{
  const { raw } = world();
  const r = review(raw, { confirmedDate: '2026-08-12', reviewDate: null });
  const row = raw.prepare('SELECT * FROM review_events WHERE id = ?').get(r);
  eq('the confirmation is kept, under its own name', row.confirmed_date, '2026-08-12');
  eq('  and the review date stays empty, because HSF does not have one', row.review_date, null);
  eq('  and it says which it has', row.review_date_basis, 'CONFIRMED_ONLY');
  /* THE WHOLE POINT. A wrong date is worse than a missing one: absence is visible, a wrong
     value silently participates in matching. */
  const r2 = review(raw, { reviewDate: '2026-09-21' });
  const row2 = raw.prepare('SELECT * FROM review_events WHERE id = ?').get(r2);
  eq('a real review date is stored as one', row2.review_date, '2026-09-21');
  eq('  and says so', row2.review_date_basis, 'REAL');
}

console.log('\n== a review judged against nothing gets judged again ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  /* The production shape exactly: matched when HSF had no completed deliveries at all. */
  const r = review(raw, { name: 'Gregory Jones', rating: 5, reviewDate: '2026-09-21',
                          phone: '(555) 450-7777' });
  const m = match(raw, r, { decided: 0 });
  eq('nothing is matched to begin with', rowOf(raw, m).order_id, null);

  const first = await pendingReevaluation(db);
  eq('with no deliveries, there is nothing new to see', first.owed_a_look, 0);

  /* HSF then records the delivery this review was always about. */
  const o = order(raw, 'Gregory Jones', '(555) 450-7777');
  deliver(raw, o, b);

  const owed = await pendingReevaluation(db);
  eq('now it is owed another look', owed.owed_a_look, 1);
  eq('  because a delivery exists', owed.candidates, 1);

  const run = await reevaluateMatches(db, { now: NOW });
  eq('it was looked at', run.looked_at, 1);
  eq('  and the answer changed', run.changed, 1);
  const after = rowOf(raw, m);
  eq('  it is now tied to that delivery', after.order_id, o);
  eq('  on the phone number, not the name', after.confidence, 'PHONE_EXACT');
  ok('  and it records what it could see, so the next pass knows', after.decided_candidates === 1,
     after.decided_candidates);
}

console.log('\n== the second pass does no work and no writes ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, 'Gregory Jones', '(555) 450-8888');
  deliver(raw, o, b);
  const m = match(raw, review(raw, { phone: '(555) 450-8888', reviewDate: '2026-09-21' }), { decided: 0 });
  const one = await reevaluateMatches(db, { now: NOW });
  eq('the first pass does the work', one.looked_at, 1);
  const two = await reevaluateMatches(db, { now: NOW });
  /* THE WRITE BUDGET IS THE REASON THE OLD CODE SKIPPED UNCHANGED ROWS, and it must survive
     this fix: 500 rows polled once a minute against a 100,000/day write limit. */
  eq('the second pass looks at nothing', two.looked_at, 0);
  eq('  and changes nothing', two.changed, 0);
}

console.log('\n== a person’s decision is never overwritten ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, 'Gregory Jones', '(555) 450-9999');
  deliver(raw, o, b);
  const m = match(raw, review(raw, { phone: '(555) 450-9999' }),
                  { decided: 0, resolvedBy: 'bray', status: 'REJECTED' });
  const run = await reevaluateMatches(db, { now: NOW });
  eq('it is not even looked at', run.looked_at, 0);
  eq('  and it stays rejected', rowOf(raw, m).status, 'REJECTED');
}
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, 'Gregory Jones', '(555) 451-0000');
  deliver(raw, o, b);
  const m = match(raw, review(raw, { phone: '(555) 451-0000' }), { decided: 0, resolvedBy: 'lyle' });
  const run = await reevaluateMatches(db, { now: NOW });
  eq('a human-settled match is left alone', run.looked_at, 0);
}

console.log('\n== surname alone still never matches automatically ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, 'Gregory Jones');
  deliver(raw, o, b);
  /* A different first name, same surname, and no phone to corroborate. */
  const m = match(raw, review(raw, { name: 'Marjorie Jones', rating: 5, reviewDate: '2026-09-21' }),
                  { decided: 0 });
  await reevaluateMatches(db, { now: NOW });
  const after = rowOf(raw, m);
  eq('no order is claimed', after.order_id, null);
  eq('  and the tier refuses it', matchTier(after), TIER.UNMATCHED);
}

console.log('\n== two people with the same name is a question, not a guess ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o1 = order(raw, 'Gregory Jones'); deliver(raw, o1, b);
  const o2 = order(raw, 'Gregory Jones'); deliver(raw, o2, b, { date: '2026-09-12' });
  const m = match(raw, review(raw, { name: 'Gregory Jones', rating: 5, reviewDate: '2026-09-21' }),
                  { decided: 0 });
  await reevaluateMatches(db, { now: NOW });
  const after = rowOf(raw, m);
  eq('HSF does not pick one', after.confidence, 'AMBIGUOUS');
  eq('  and pays nobody', matchTier(after), TIER.UNMATCHED);
}

console.log('\n== an exact unique name is POSSIBLE, and possible does not pay ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, 'Gregory Jones');
  deliver(raw, o, b);
  const m = match(raw, review(raw, { name: 'Gregory Jones', rating: 5, reviewDate: '2026-09-21' }),
                  { decided: 0 });
  await reevaluateMatches(db, { now: NOW });
  const after = rowOf(raw, m);
  eq('the name alone reaches EXACT_UNIQUE', after.confidence, 'EXACT_UNIQUE');
  eq('  which is POSSIBLE, not confident', matchTier(after), TIER.POSSIBLE);
  const d = await bonusDecision(db, after);
  ok('  so it does not pay', d.eligible === false && d.blockers.includes('MATCH_NEEDS_A_PERSON'),
     d.blockers);
}

console.log('\n== no rating, no bonus, however good the match ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, 'Gregory Jones', '(555) 451-2222');
  deliver(raw, o, b);
  const m = match(raw, review(raw, { rating: null, phone: '(555) 451-2222', reviewDate: '2026-09-21' }),
                  { decided: 0 });
  await reevaluateMatches(db, { now: NOW });
  const after = rowOf(raw, m);
  eq('the match itself is confident', matchTier(after), TIER.CONFIDENT);
  const d = await bonusDecision(db, after);
  eq('  and it still cannot pay', d.blockers, ['NO_RATING_ON_RECORD']);
}

console.log('\n== historical is advisory, because "no record" is not "not paid" ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, 'Gregory Jones', '(555) 451-3333');
  deliver(raw, o, b);
  /* A five-star review from before HSF's ledger existed — the shape of the whole backlog. */
  const m = match(raw, review(raw, { rating: 5, phone: '(555) 451-3333', reviewDate: '2026-07-04' }),
                  { decided: 0 });
  await reevaluateMatches(db, { now: NOW });
  const after = rowOf(raw, m);
  const d = await bonusDecision(db, after);
  eq('the evidence supports it', d.blockers, []);
  eq('  but it is advisory', d.bonus_class, BONUS_CLASS.ADVISORY);
  eq('  and says a person must look first', d.needs_human_before_paying, true);

  const auto = await createBonus(db, after, { newId, now: NOW });
  eq('machinery will not create it', auto.created, false);
  ok('  naming the outstanding question',
     auto.decision.blockers.includes('NEEDS_HUMAN_VERIFY_BEFORE_PAYING'), auto.decision.blockers);
  eq('  and no money row exists', raw.prepare('SELECT COUNT(*) n FROM driver_bonuses').get().n, 0);

  /* A person, having looked, says to. */
  const byHand = await createBonus(db, after, { newId, now: NOW, confirmedByPerson: true });
  eq('a person can still create it', byHand.created, true);
  eq('  exactly once', raw.prepare('SELECT COUNT(*) n FROM driver_bonuses').get().n, 1);
  const again = await createBonus(db, after, { newId, now: NOW, confirmedByPerson: true });
  eq('  and not twice', again.created, false);
}

console.log('\n== after the cutover, HSF’s own ledger is the record ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, 'Gregory Jones', '(555) 451-4444');
  deliver(raw, o, b);
  const m = match(raw, review(raw, { rating: 5, phone: '(555) 451-4444', reviewDate: '2026-09-25' }),
                  { decided: 0 });
  await reevaluateMatches(db, { now: NOW });
  const after = rowOf(raw, m);
  const d = await bonusDecision(db, after);
  eq('it is automatic', d.bonus_class, BONUS_CLASS.AUTOMATIC);
  eq('  and needs nobody to verify a payment HSF never made', d.needs_human_before_paying, false);
  const made = await createBonus(db, after, { newId, now: NOW });
  eq('  so it is created', made.created, true);
  eq('  as EARNED, never paid',
     raw.prepare('SELECT status FROM driver_bonuses WHERE id = ?').get(made.bonus_id).status, 'EARNED');
}

console.log('\n== a review with no real date is treated as historical ==');
{
  /* The safe direction: HSF cannot show it is recent, so it does not act as though it is. */
  eq('confirmation only', bonusClassFor({ review_date_basis: 'CONFIRMED_ONLY', confirmed_date: '2026-09-25' }),
     BONUS_CLASS.ADVISORY);
  eq('nothing at all', bonusClassFor({ review_date_basis: 'NONE' }), BONUS_CLASS.ADVISORY);
  eq('a real date before the cutover', bonusClassFor({ review_date_basis: 'REAL', review_date: '2026-01-01' }),
     BONUS_CLASS.ADVISORY);
  eq('a real date on the cutover', bonusClassFor({ review_date_basis: 'REAL', review_date: LEDGER_CUTOVER }),
     BONUS_CLASS.AUTOMATIC);
}

console.log('\n== what HSF knows about a bonus already being paid ==');
{
  const { raw, db } = world();
  ins(raw, 'review_source_rows', { id: 'src_c1', spreadsheet_id: 'sheet', sheet_name: 'Reviewed',
    row_number: 2, row_fingerprint: 'f', raw_json: '{}', bonus_paid: 'Yes',
    driver_credited: 'Bowman', first_imported_at: ts, last_seen_at: ts });
  const r = review(raw, { rating: 5, sourceRowId: 'src_c1', reviewDate: '2026-07-04' });
  const oPaid = order(raw, 'Gregory Jones');
  const m = match(raw, r, { orderId: oPaid, confidence: 'PHONE_EXACT', status: 'MATCHED' });
  const prior = await priorPaymentEvidence(db, rowOf(raw, m));
  ok('the sheet saying it was paid is found', prior.known === true, prior);
  eq('  and read as already paid', prior.already_paid, true);
  ok('  naming where that came from', prior.evidence.some((e) => e.source === 'SOURCE_SHEET'), prior.evidence);

  /* The production case: the column EXISTS and is empty on all 168 rows. */
  ins(raw, 'review_source_rows', { id: 'src_c2', spreadsheet_id: 'sheet', sheet_name: 'Reviewed',
    row_number: 3, row_fingerprint: 'g', raw_json: '{}', bonus_paid: null,
    driver_credited: null, first_imported_at: ts, last_seen_at: ts });
  const r2 = review(raw, { rating: 5, sourceRowId: 'src_c2', reviewDate: '2026-07-04' });
  const oNone = order(raw, 'Marjorie Jones');
  const m2 = match(raw, r2, { orderId: oNone, confidence: 'PHONE_EXACT', status: 'MATCHED' });
  const none = await priorPaymentEvidence(db, rowOf(raw, m2));
  eq('an empty column tells HSF nothing', none.known, false);
  eq('  which is NOT the same as "not paid"', none.already_paid, false);
  ok('  so it stays advisory rather than becoming automatic',
     bonusClassFor({ review_date_basis: 'REAL', review_date: '2026-07-04' }) === BONUS_CLASS.ADVISORY);
}

console.log('\n== where review content actually comes from ==');
{
  /* PROVIDER CONTENT-STORAGE POLICY, answered by fact rather than by assumption.
   *
   * HSF's review data comes from the OWNER'S OWN Google Sheet, read by his own Apps Script
   * through the bridge. There is no Google Business Profile API client, no OAuth token and no
   * provider-retrieved review content anywhere in this codebase — so no provider's
   * content-storage policy governs what HSF keeps, and nothing here is warehoused against one.
   *
   * This guard exists so that stops being true DELIBERATELY. The day somebody adds a Business
   * Profile client, this test fails and the policy question has to be answered before the code
   * ships, rather than discovered afterwards. */
  const { readFileSync, readdirSync, statSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const { dirname, join } = await import('node:path');
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const walk = (d) => readdirSync(d).flatMap((f) => {
    const full = join(d, f);
    if (f === 'node_modules' || f.startsWith('.')) return [];
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
  const code = walk(join(root, 'functions')).concat(walk(join(root, 'apps-script')))
    .filter((f) => /\.(mjs|js|gs)$/.test(f));
  const hits = [];
  for (const f of code) {
    const src = readFileSync(f, 'utf8');
    /* The real API surface, not the words "google" or "review". */
    if (/mybusiness[a-z]*\.googleapis|businessprofileperformance|accounts\/\d+\/locations\/\d+\/reviews/i.test(src)) {
      hits.push(f.slice(root.length + 1));
    }
  }
  /* ANSWERED ON PURPOSE (review-feed-1, owner 2026-10-21). The owner asked for the automatic feed, so there is now exactly
     ONE Business Profile client, google-reviews-feed.mjs, and the storage question is answered in it: the review's WORDS are
     erased after TEXT_KEEP_DAYS (30, the same rule as the pasted list), and only the rating, the reviewer's name, the date
     and the match are kept, because the $5 and the follow-up need them. A second client, or this one keeping words longer,
     fails here. */
  ok('the only Google Business Profile API client is the review feed',
     hits.length === 1 && hits[0].replace(/\\/g, '/') === 'functions/_lib/google-reviews-feed.mjs', hits);
  const feedSrc = readFileSync(join(root, 'functions/_lib/google-reviews-feed.mjs'), 'utf8');
  ok('  and it erases the review words after 30 days on every pass',
     /export const TEXT_KEEP_DAYS = 30;/.test(feedSrc) && /await purgeFeedText\(db/.test(feedSrc) &&
     /UPDATE review_events SET review_text = NULL WHERE source = \? AND review_text IS NOT NULL AND imported_at < \?/.test(feedSrc));
  ok('  and the review source is the owner\u2019s own sheet, read through his own script',
     /spreadsheet_id/.test(readFileSync(join(root, 'functions/api/reviews/bridge.js'), 'utf8')));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
