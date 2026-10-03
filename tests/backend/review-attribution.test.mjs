/* P5B — A REVIEW, A DELIVERY, A DRIVER, AND ONE $5 (2026-09-20).
 *
 * HSF pays a driver $5 when a real review independently names them. This proves the chain
 * refuses at every link it should, and that the refusals are the ones the owner asked for:
 *
 *   - a name match alone NEVER pays;
 *   - ASSIGNED_ONLY never becomes "this person delivered it";
 *   - a review with no rating cannot qualify, because the rating IS the rule;
 *   - a second bonus for the same review is impossible, and the DATABASE is what makes it so.
 *
 * Context for the zeros: production on 2026-09-20 held 168 reviews with no ratings, no text,
 * and one shared import date. The audit here is what says so out loud.
 *
 *   node tests/backend/review-attribution.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { matchTier, bonusDecision, createBonus, attributionAudit, auditWords,
         TIER, BONUS_CENTS, QUALIFYING_RATING } from '../../functions/_lib/review-attribution.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const ts = '2026-09-19T12:00:00.000Z';
let seq = 0;
const newId = (p) => p + '_t' + (++seq);

function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_r', rev: 1, active: 1, created_at: ts, created_by: 't', note: 'f',
    packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 } }), dump_discount_bp: 250, driver_hourly_cents: 1600 });
  return { raw, db };
}
const driver = (raw, name) => {
  const id = 'drv_r' + (++seq);
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1,
    role: 'DRIVER', created_at: ts, updated_at: ts });
  return id;
};
const order = (raw, name) => {
  const id = 'ord_r' + (++seq);
  ins(raw, 'orders', { id, canonical_key: 'rk' + seq, customer_name: name,
    phone: '(555) 440-' + String(1000 + seq), address: (10 + seq) + ' Rev Rd, Ball Ground, GA',
    package: 'JUNIOR', service: 'STACKED', order_status: 'COMPLETED', requested_date: '2026-09-19',
    amount_due_cents: 29500, created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  return id;
};
/* confirmed=true means a driver's phone reported it; false means it only sat on their route. */
const stopFor = (raw, orderId, driverId, confirmed) => {
  /* One route per driver per day is a real constraint: a second delivery joins the route the
     driver already has rather than inventing a second one. */
  const existing = raw.prepare('SELECT id FROM routes WHERE route_date = ? AND driver_id = ?')
    .get('2026-09-19', driverId);
  let rid = existing && existing.id;
  if (!rid) {
    rid = 'rte_r' + (++seq);
    ins(raw, 'routes', { id: rid, route_date: '2026-09-19', driver_id: driverId, status: 'APPROVED',
      version: 1, created_at: ts, updated_at: ts });
  }
  const sid = 'stp_r' + (++seq);
  ins(raw, 'route_stops', { id: sid, route_id: rid, order_id: orderId, stop_sequence: seq,
    status: confirmed ? 'COMPLETE' : 'PENDING', created_at: ts, updated_at: ts });
  if (confirmed) {
    ins(raw, 'completion_events', { event_id: 'ev_r' + (++seq), route_stop_id: sid,
      event_type: 'COMPLETE', event_payload_json: '{}',
      client_created_at: '2026-09-19T17:30:00.000Z', server_received_at: '2026-09-19T17:30:00.000Z' });
  }
  return sid;
};
/* A review HSF can date. P5C: `review_date` now means the day somebody WROTE the review, and
   `review_date_basis` says whether HSF really has that or only a confirmation date. A review on
   or after the ledger cutover is one HSF's own bonus record covers. */
const review = (raw, { name = 'Gregory Jones', rating = 5, text = 'Great wood',
                       date = '2026-09-21', basis = 'REAL' } = {}) => {
  const id = 'rev_r' + (++seq);
  ins(raw, 'review_events', { id, source: 'GOOGLE', reviewer_name: name,
    normalized_name: name.toLowerCase().replace(/[^a-z]/g, ''), rating, review_text: text,
    review_date: basis === 'REAL' ? date : null,
    confirmed_date: basis === 'REAL' ? null : date,
    review_date_basis: basis, imported_at: ts });
  return id;
};
const match = (raw, reviewId, orderId, confidence, status = 'MATCHED') => {
  const id = 'mat_r' + (++seq);
  ins(raw, 'review_matches', { id, review_event_id: reviewId, order_id: orderId,
    status, confidence, created_at: ts });
  return id;
};
const rowOf = (raw, id) => raw.prepare(
  `SELECT m.*, e.rating, e.review_text, e.review_date, e.confirmed_date, e.review_date_basis
     FROM review_matches m
     LEFT JOIN review_events e ON e.id = m.review_event_id WHERE m.id = ?`).get(id);

console.log('\n== the tiers, and why paying is stricter than matching ==');
{
  const t = (c, orderId = 'ord_x') => matchTier({ order_id: orderId, confidence: c, status: 'MATCHED' });
  eq('a person said so', t('OPERATOR_CONFIRMED'), TIER.CONFIDENT);
  eq('the sheet named the customer', t('RELATED_CUSTOMER'), TIER.CONFIDENT);
  eq('the phone matched exactly', t('PHONE_EXACT'), TIER.CONFIDENT);
  /* THE LINE THE OWNER DREW. */
  eq('an exact NAME match alone is only possible', t('EXACT_UNIQUE'), TIER.POSSIBLE);
  eq('  as is a household plus a name', t('HOUSEHOLD_AND_NAME'), TIER.POSSIBLE);
  eq('two people share the name — nothing', t('AMBIGUOUS'), TIER.UNMATCHED);
  eq('nothing to go on — nothing', t('NO_CANDIDATE'), TIER.UNMATCHED);
  eq('no order at all', matchTier({ order_id: null, confidence: 'PHONE_EXACT' }), TIER.UNMATCHED);
  eq('a rejected match', matchTier({ order_id: 'o', confidence: 'PHONE_EXACT', status: 'REJECTED' }),
     TIER.UNMATCHED);
}

console.log('\n== the whole chain holding: five stars, phone-matched, confirmed driver ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, 'Gregory Jones');
  stopFor(raw, o, b, true);
  const m = match(raw, review(raw, {}), o, 'PHONE_EXACT');
  const d = await bonusDecision(db, rowOf(raw, m));
  ok('it pays', d.eligible === true, d);
  eq('  nothing blocking', d.blockers, []);
  eq('  five dollars', d.amount_cents, BONUS_CENTS);
  eq('  to the driver who confirmed the delivery', d.driver_name, 'Bowman Jolliffe');
  eq('  on the strength of the evidence', d.tier, TIER.CONFIDENT);
  ok('  and the policy is stated on the object',
     /never pays on a name match alone/i.test(d.policy), d.policy);
}

console.log('\n== a name match alone does not move money ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, 'Gregory Jones');
  stopFor(raw, o, b, true);
  const m = match(raw, review(raw, {}), o, 'EXACT_UNIQUE');
  const d = await bonusDecision(db, rowOf(raw, m));
  eq('it is held for a person', d.blockers, ['MATCH_NEEDS_A_PERSON']);
  eq('  and pays nothing by itself', d.eligible, false);
  ok('  while still naming who it WOULD be, for that person to judge',
     d.driver_name === 'Bowman Jolliffe', d);
}

console.log('\n== ASSIGNED_ONLY never becomes "this person delivered it" ==');
{
  const { raw, db } = world();
  const c = driver(raw, 'Conrad Smith');
  const o = order(raw, 'Gregory Jones');
  stopFor(raw, o, c, false);              // on his route; the app never saw a completion
  const m = match(raw, review(raw, {}), o, 'PHONE_EXACT');
  const d = await bonusDecision(db, rowOf(raw, m));
  eq('no bonus', d.eligible, false);
  eq('  and it names the reason exactly', d.blockers, ['DRIVER_ASSIGNED_ONLY_NOT_CONFIRMED']);
  eq('  no driver is claimed', d.driver_id, null);
  eq('  though HSF still knows what it knows', d.delivered_by.basis, 'ASSIGNED_ONLY');
}

console.log('\n== nobody on record: nothing to pay ==');
{
  const { raw, db } = world();
  const o = order(raw, 'Gregory Jones');
  const m = match(raw, review(raw, {}), o, 'PHONE_EXACT');
  const d = await bonusDecision(db, rowOf(raw, m));
  eq('no driver, no bonus', d.blockers, ['NO_DRIVER_ON_RECORD']);
}

console.log('\n== the rating IS the rule ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  for (const [rating, expected] of [[5, []], [4, ['RATING_DOES_NOT_QUALIFY']],
                                    [1, ['RATING_DOES_NOT_QUALIFY']], [null, ['NO_RATING_ON_RECORD']]]) {
    const o = order(raw, 'Cust ' + rating);
    stopFor(raw, o, b, true);
    const m = match(raw, review(raw, { rating }), o, 'PHONE_EXACT');
    const d = await bonusDecision(db, rowOf(raw, m));
    eq(String(rating) + ' stars', d.blockers, expected);
  }
  ok('and a missing rating is an UNKNOWN, not a failing grade — different words for a different thing',
     true);
}

console.log('\n== one review, one bonus, and the database is what guarantees it ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, 'Gregory Jones');
  stopFor(raw, o, b, true);
  const m = match(raw, review(raw, {}), o, 'PHONE_EXACT');

  const first = await createBonus(db, rowOf(raw, m), { newId, now: ts });
  ok('the first one is created', first.created === true, first);
  eq('  as EARNED, never paid', raw.prepare('SELECT status FROM driver_bonuses WHERE id = ?').get(first.bonus_id).status, 'EARNED');
  eq('  for five dollars', raw.prepare('SELECT amount_cents FROM driver_bonuses WHERE id = ?').get(first.bonus_id).amount_cents, 500);

  const second = await createBonus(db, rowOf(raw, m), { newId, now: ts });
  eq('a second attempt creates nothing', second.created, false);
  ok('  and it answers rather than throwing — two taps a moment apart must not 500',
     second.bonus_id === first.bonus_id, second);
  ok('  and says why', second.decision.blockers.includes('ALREADY_PAID_OR_EARNED'), second.decision.blockers);
  eq('  there is exactly one bonus', raw.prepare('SELECT COUNT(*) AS n FROM driver_bonuses').get().n, 1);

  /* THE GUARANTEE ITSELF, not the politeness. */
  let refused = false;
  try {
    ins(raw, 'driver_bonuses', { id: 'bon_dupe', driver_id: b, review_match_id: m,
      amount_cents: 500, status: 'EARNED', created_at: ts });
  } catch (e) { refused = /UNIQUE/i.test(String(e.message)); }
  ok('  and the database refuses a duplicate even if code forgets to ask', refused);
  eq('  still exactly one', raw.prepare('SELECT COUNT(*) AS n FROM driver_bonuses').get().n, 1);
}

console.log('\n== several links broken at once are ALL reported ==');
{
  const { raw, db } = world();
  const o = order(raw, 'Gregory Jones');
  const m = match(raw, review(raw, { rating: null }), o, 'AMBIGUOUS');
  const d = await bonusDecision(db, rowOf(raw, m));
  ok('not matched is said', d.blockers.includes('NOT_MATCHED_TO_A_DELIVERY'), d.blockers);
  ok('  and no rating is said', d.blockers.includes('NO_RATING_ON_RECORD'), d.blockers);
  ok('  and no driver is said', d.blockers.includes('NO_DRIVER_ON_RECORD'), d.blockers);
  ok('  because "not matched" alone would hide two more conversations', d.blockers.length === 3,
     d.blockers);
}

console.log('\n== the audit, and what it says when the answer is zero ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  /* The shape of production: reviews with no rating and nothing linking them to a delivery. */
  for (let i = 0; i < 5; i++) {
    match(raw, review(raw, { name: 'Stranger ' + i, rating: null, text: '' }), null, 'NO_CANDIDATE',
          'NEEDS_REVIEW');
  }
  const good = order(raw, 'Gregory Jones');
  stopFor(raw, good, b, true);
  match(raw, review(raw, {}), good, 'PHONE_EXACT');

  const a = await attributionAudit(db);
  eq('every review is counted', a.reviews, 6);
  eq('  one is confidently matched', a.confident, 1);
  eq('  five are not matched at all', a.unmatched, 5);
  eq('  one carries a rating', a.with_rating, 1);
  eq('  one would pay', a.bonus_eligible, 1);
  ok('  and the commonest blocker is named', a.blockers.NO_RATING_ON_RECORD === 5, a.blockers);

  /* A SCREEN THAT SAYS "0" AND NOTHING ELSE IS INDISTINGUISHABLE FROM A BROKEN SCREEN. */
  const { db: db2 } = (() => { const w = world();
    for (let i = 0; i < 4; i++) {
      match(w.raw, review(w.raw, { name: 'N ' + i, rating: null, text: '' }), null, 'NO_CANDIDATE', 'NEEDS_REVIEW');
    }
    return w; })();
  const a2 = await attributionAudit(db2);
  eq('with no ratings anywhere, nothing can pay', a2.bonus_eligible, 0);
  ok('  and the words say exactly why', /no review carries a star rating/i.test(auditWords(a2)),
     auditWords(a2));
  ok('  naming the rule rather than shrugging', /business rule/i.test(auditWords(a2)), auditWords(a2));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
