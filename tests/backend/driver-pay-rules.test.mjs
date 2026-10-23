/* DRIVER PAY RULES (operator-release-b-1, owner rules 2026-10-11).
 *
 *   PAY START     $16 an hour from the barn time Bray TOLD the driver (the sent driver group text, else the approved plan)
 *                 to the day's close. No told time: the barn arrival tap, said so on the row. No "owner has not chosen" card.
 *   REVIEW BONUS  $5 once for a five-star review linked to a delivered order, paid to the driver who delivered it. The review
 *                 does not have to name the driver or carry any text. A POSSIBLE (name-only) match needs a person first.
 *   REFERRAL      Junior $30, Sophomore $10, Freshman $4, Senior $100 (times quantity, summed over lines; custom earns none),
 *                 once per referred order, when delivered, as its own line "Referral bonus" in what HSF owes the driver.
 *   TIPS          the driver's money, never revenue or expense; a recorded tip bigger than what reached HSF is cash the driver
 *                 kept, and HSF owes only what it received.
 *
 * Everything runs against the real schema in memory (every migration, every trigger). No server.
 *
 *   node tests/backend/driver-pay-rules.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { deriveWorkFromDayClose, recordDerivedWork, releasePayForRoute, backOfficeNeeds } from '../../functions/_lib/back-office.mjs';
import { payStartBasis, basisOfRecord, payStartNote, PAY_START_BASES } from '../../functions/_lib/shift-evidence.mjs';
import { toldFromPacketText, toldFromPlanJson, hhmmOfClock } from '../../functions/_lib/told-barn-time.mjs';
import { bonusDecision, createBonus, TIER, matchTier } from '../../functions/_lib/review-attribution.mjs';
import { referralBonusFor, recordReferralBonuses, REFERRAL_BONUS_CENTS, REFERRAL_BONUS_FROM } from '../../functions/_lib/referral-bonus.mjs';
import { dayMoney } from '../../functions/_lib/day-money.mjs';
import { tipSplit } from '../../functions/_lib/tip-truth.mjs';
import { revenueTotals } from '../../functions/_lib/revenue.mjs';
import { moneyByDriver } from '../../functions/_lib/money-by-driver.mjs';
import { dayReview } from '../../functions/_lib/day-review.mjs';
import { onRequestPost as reviewsPost } from '../../functions/api/operator/reviews.js';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const ts = '2031-05-01T12:00:00.000Z';
let seq = 0;
const newId = (p) => p + '_t' + (++seq);

/* A fresh world: the rate, and the drivers. May 2031 is EDT, so 7:00 AM Georgia is 11:00Z. */
function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_p', rev: 1, active: 1, created_at: ts, created_by: 't', note: 'f',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  for (const [id, name] of [['drv_silas', 'Silas Maddox'], ['drv_warrick', 'Warrick Chalmers'], ['drv_milo', 'Milo McBurney']]) {
    ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  }
  return { raw, db };
}
const z = (date, hhmm) => date + 'T' + hhmm + ':00.000Z';        // a UTC instant on that date

/* One driver-day: a route, its completed delivery, a departure, an optional barn arrival tap, and the FINISH DAY close. */
function driverDay(raw, { id, driver, date, depart, arrive = null, close }) {
  ins(raw, 'routes', { id, route_date: date, driver_id: driver, status: 'APPROVED', version: 1, load_count: 1,
    approved_at: ts, created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  const oid = 'ord_' + id, sid = 'stp_' + id;
  ins(raw, 'orders', { id: oid, customer_name: 'Customer ' + id, canonical_key: oid, package: 'JUNIOR', service: 'STACKED',
    order_status: 'COMPLETED', amount_due_cents: 29500, created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  ins(raw, 'route_stops', { id: sid, route_id: id, order_id: oid, stop_sequence: 1, status: 'COMPLETE', created_at: ts, updated_at: ts });
  if (arrive) ins(raw, 'route_load_events', { id: 'rle_' + id, route_id: id, driver_id: driver, delivery_date: date, load_index: 1,
    event: 'LOAD_STARTED', write_key: 'rle_' + id + '_1_LOAD_STARTED', client_created_at: arrive, created_at: arrive });
  if (depart) ins(raw, 'route_departures', { id: 'dep_' + id, route_id: id, driver_id: driver, delivery_date: date,
    departed_at: depart, created_at: depart, updated_at: depart });
  ins(raw, 'route_day_close', { route_id: id, driver_id: driver, delivery_date: date, return_kind: 'BARN', return_at: close,
    closed_at: close, received_at: close, closed_by: driver, recorded_late: 0, stops_total: 1, stops_settled: 1,
    money_handoff: 'DONE', created_at: close });
  return { route: id, order: oid, stop: sid };
}
/* Derive the work record the way FINISH DAY does, then release the pay record. */
async function pay(db, routeId) {
  const d = await deriveWorkFromDayClose(db, { routeId, now: ts });
  if (d.created) await recordDerivedWork(db, d.record, { enteredBy: 'FINISH_DAY', ts });
  const rel = await releasePayForRoute(db, routeId, { now: ts });
  return { derived: d, released: rel };
}
const workOf = (raw, routeId) => raw.prepare(`SELECT * FROM employee_work WHERE route_id = ?`).get(routeId);
const compOf = (raw, workId) => raw.prepare(`SELECT * FROM employee_compensation WHERE work_id = ?`).get(workId);
const packet = (raw, date, text, status = 'SENT') => ins(raw, 'day_packets', { id: newId('pk'), delivery_date: date, kind: 'DRIVER_GROUP',
  plan_version: 1, fingerprint: 'fp' + seq, text, generated_at: ts, status, sent_at: status === 'SENT' ? ts : null,
  sent_by: status === 'SENT' ? 'bray' : null, sent_text: status === 'SENT' ? text : null });
const plan = (raw, date, assignments) => ins(raw, 'plan_versions', { id: newId('pv'), delivery_date: date, version: 1, status: 'APPROVED',
  plan_json: JSON.stringify(assignments), created_at: ts });

/* ======================================================================================== PAY START */
console.log('\n== pure: reading a told time ==');
{
  const text = 'Drivers, Sat May 17.\nSilas: at the barn 7:00 AM, out 8:00 AM. Loads 1st.\nWarrick: at the barn 7:30 AM, out 8:30 AM. Loads 2nd.\nBack at the barn: Silas 2:00 PM.';
  eq('Silas’s line', toldFromPacketText(text, 'Silas Maddox'), '7:00 AM');
  eq('  Warrick’s line', toldFromPacketText(text, 'ZZ Warrick Chalmers'), '7:30 AM');
  eq('  a driver the text does not name has no told time', toldFromPacketText(text, 'Milo McBurney'), null);
  eq('  two drivers with one first name are ambiguous: nothing is read',
    toldFromPacketText('Silas: at the barn 7:00 AM, out 8.\nSilas: at the barn 8:00 AM, out 9.', 'Silas Maddox'), null);
  eq('  a time the plan holds', toldFromPlanJson(JSON.stringify([{ driver_id: 'd1', starts_at_barn: '6:45 AM' }]), 'd1'), '6:45 AM');
  eq('  unparseable or missing plans give nothing', [toldFromPlanJson('not json', 'd1'), toldFromPlanJson('[]', 'd1')], [null, null]);
  eq('  clock words to 24-hour', [hhmmOfClock('7:00 AM'), hhmmOfClock('12:15 PM'), hhmmOfClock('12:05 AM'), hhmmOfClock('late')], ['07:00', '12:15', '00:05', null]);
}

console.log('\n== the owner chose: pay starts at the barn time he told the driver ==');
{
  const { raw, db } = world();
  const policy = await payStartBasis(db);
  eq('the rule is TOLD_BARN_TIME and it is chosen (nothing is "not chosen")', [policy.basis, policy.chosen, policy.explicit], ['TOLD_BARN_TIME', true, false]);
  ok('  TOLD_BARN_TIME is an allowed basis', PAY_START_BASES.includes('TOLD_BARN_TIME'));

  const D = '2031-05-17';
  /* SILAS: told 7:00 AM in the sent group text; tapped the barn at 6:50, left at 8:00, FINISH DAY at 2:30 PM. */
  driverDay(raw, { id: 'rte_silas', driver: 'drv_silas', date: D, arrive: z(D, '10:50'), depart: z(D, '12:00'), close: z(D, '18:30') });
  packet(raw, D, 'Drivers, Sat May 17.\nSilas: at the barn 7:00 AM, out 8:00 AM. Loads 1st.\nWarrick: at the barn 7:30 AM, out 8:30 AM. Loads 2nd.');
  const r = await pay(db, 'rte_silas');
  const w = workOf(raw, 'rte_silas');
  eq('pay starts at the TOLD time (7:00 AM = 11:00Z), not the 6:50 tap and not the 8:00 departure', w.start_at, z(D, '11:00'));
  eq('  and runs to the day’s close: 7h30m', [w.end_at, w.minutes], [z(D, '18:30'), 450]);
  eq('  $16/hr = $120.00 owed', compOf(raw, w.id).owed_cents, 12000);
  eq('  the row says which source it used',
    w.notes, 'PAY START: TOLD BARN TIME 7:00 AM (the driver group text you sent)');
  eq('  and the record reads back as a told-time record', basisOfRecord(w.notes), 'TOLD_BARN_TIME');

  /* WARRICK: no group text recorded as sent for his day, but the approved plan has his barn time. */
  const D2 = '2031-05-24';
  driverDay(raw, { id: 'rte_warrick', driver: 'drv_warrick', date: D2, arrive: z(D2, '11:40'), depart: z(D2, '12:30'), close: z(D2, '17:30') });
  plan(raw, D2, [{ driver_id: 'drv_warrick', starts_at_barn: '7:30 AM', finishes: '1:00 PM' }]);
  await pay(db, 'rte_warrick');
  const ww = workOf(raw, 'rte_warrick');
  eq('with no sent group text, the approved plan’s barn time starts pay (7:30 AM = 11:30Z)', ww.start_at, z(D2, '11:30'));
  eq('  and says it came from the plan', ww.notes, 'PAY START: TOLD BARN TIME 7:30 AM (the approved plan; the group text was not recorded as sent)');
  eq('  6h 0m = $96.00', [ww.minutes, compOf(raw, ww.id).owed_cents], [360, 9600]);

  /* A driver who got there LATE is still paid from the told time (the owner's rule: the time Bray told him). */
  const D3 = '2031-05-31';
  driverDay(raw, { id: 'rte_late', driver: 'drv_milo', date: D3, arrive: z(D3, '11:20'), depart: z(D3, '12:00'), close: z(D3, '17:00') });
  plan(raw, D3, [{ driver_id: 'drv_milo', starts_at_barn: '7:00 AM' }]);
  await pay(db, 'rte_late');
  eq('arriving after the told time does not move the start', workOf(raw, 'rte_late').start_at, z(D3, '11:00'));
}

console.log('\n== no told time: the barn arrival tap, with provenance ==');
{
  const { raw, db } = world();
  const D = '2031-06-07';
  driverDay(raw, { id: 'rte_a', driver: 'drv_silas', date: D, arrive: z(D, '10:45'), depart: z(D, '12:00'), close: z(D, '18:00') });
  await pay(db, 'rte_a');
  const w = workOf(raw, 'rte_a');
  eq('with no told time, pay starts at the barn tap (6:45 AM)', w.start_at, z(D, '10:45'));
  eq('  and the row is marked', w.notes, 'PAY START: BARN ARRIVAL (no told time)');
  eq('  7h15m = $116.00', [w.minutes, compOf(raw, w.id).owed_cents], [435, 11600]);

  const D2 = '2031-06-14';
  driverDay(raw, { id: 'rte_b', driver: 'drv_warrick', date: D2, depart: z(D2, '12:00'), close: z(D2, '18:00') });
  await pay(db, 'rte_b');
  const wb = workOf(raw, 'rte_b');
  eq('with neither a told time nor a tap, it starts at the departure and says so (a floor, not a guess)',
    [wb.start_at, wb.notes], [z(D2, '12:00'), 'PAY START: ROUTE DEPARTURE (no told time, no barn arrival)']);

  /* A told time after the truck left cannot start pay after the work began. */
  const D3 = '2031-06-21';
  driverDay(raw, { id: 'rte_c', driver: 'drv_milo', date: D3, depart: z(D3, '11:00'), close: z(D3, '17:00') });
  plan(raw, D3, [{ driver_id: 'drv_milo', starts_at_barn: '9:00 AM' }]);
  await pay(db, 'rte_c');
  const wc = workOf(raw, 'rte_c');
  eq('a told time after the truck left starts at the departure instead, and says why',
    [wc.start_at, wc.notes], [z(D3, '11:00'), 'PAY START: ROUTE DEPARTURE (the told time, 9:00 AM, was after the truck left)']);

  eq('no end, no pay: a day with no close derives nothing (unknown is not zero)',
    (await deriveWorkFromDayClose(db, { routeId: 'rte_missing' })).reason, 'DAY_NOT_CLOSED');
}

console.log('\n== the "owner has not chosen" question is gone; past pay rows are left alone ==');
{
  const { raw, db } = world();
  const D = '2031-07-05';
  /* An unpaid day recorded under the old rule, with the old words, before this release. */
  driverDay(raw, { id: 'rte_old', driver: 'drv_silas', date: D, arrive: z(D, '10:00'), depart: z(D, '12:00'), close: z(D, '18:00') });
  ins(raw, 'employee_work', { id: 'wrk_old', driver_id: 'drv_silas', work_date: D, work_type: 'DELIVERY_DRIVER', start_at: z(D, '12:00'),
    end_at: z(D, '18:00'), minutes: 360, source: 'APP_DERIVED', evidence: 'OBSERVED', route_id: 'rte_old', day_close_id: 'rte_old',
    status: 'RECORDED', notes: 'PAY START: ROUTE_DEPARTURE (owner has not chosen)', data_mode: 'PRODUCTION', entered_by: 'SYSTEM', created_at: ts, updated_at: ts });
  ins(raw, 'employee_compensation', { id: 'cmp_old', driver_id: 'drv_silas', work_id: 'wrk_old', work_date: D, minutes: 360, hourly_cents: 1600,
    base_cents: 9600, bonus_cents: 0, adjustment_cents: 0, owed_cents: 9600, payment_status: 'OWED', source: 'SYSTEM_DERIVED', status: 'RECORDED',
    data_mode: 'PRODUCTION', entered_by: 'SYSTEM', created_at: ts, updated_at: ts });
  const needs = await backOfficeNeeds(db, {});
  eq('no PAY_START_NOT_CHOSEN card, even with an unpaid day whose two rules differ', needs.filter((n) => n.type === 'PAY_START_NOT_CHOSEN').length, 0);
  eq('the old row is untouched (recorded hours, amount and words)',
    [raw.prepare(`SELECT minutes, notes FROM employee_work WHERE id = 'wrk_old'`).get(), raw.prepare(`SELECT owed_cents FROM employee_compensation WHERE id = 'cmp_old'`).get().owed_cents],
    [{ minutes: 360, notes: 'PAY START: ROUTE_DEPARTURE (owner has not chosen)' }, 9600]);
  eq('  and the old words still read as a departure-based record', basisOfRecord('PAY START: ROUTE_DEPARTURE (owner has not chosen)'), 'ROUTE_DEPARTURE');
  eq('payStartNote keeps the explicit-override words as they were', payStartNote({ used: 'BARN_ARRIVAL', fallback: false }, 'BARN_ARRIVAL'), 'PAY START: BARN_ARRIVAL');
}

/* ======================================================================================== REVIEW BONUS */
const ts2 = '2026-09-19T12:00:00.000Z';
function reviewWorld() {
  const { raw, db } = world();
  ins(raw, 'orders', { id: 'ord_rv', customer_name: 'Kathryn Hillingham', canonical_key: 'ck_rv', phone: '(555) 440-1001',
    package: 'JUNIOR', service: 'STACKED', order_status: 'COMPLETED', amount_due_cents: 29500, created_at: ts2, updated_at: ts2, data_mode: 'PRODUCTION' });
  ins(raw, 'routes', { id: 'rte_rv', route_date: '2026-10-10', driver_id: 'drv_warrick', status: 'APPROVED', version: 1, created_at: ts2, updated_at: ts2 });
  ins(raw, 'route_stops', { id: 'stp_rv', route_id: 'rte_rv', order_id: 'ord_rv', stop_sequence: 1, status: 'COMPLETE', created_at: ts2, updated_at: ts2 });
  ins(raw, 'completion_events', { event_id: 'ev_rv', route_stop_id: 'stp_rv', event_type: 'COMPLETE', event_payload_json: '{}',
    client_created_at: '2026-10-10T17:30:00.000Z', server_received_at: '2026-10-10T17:30:00.000Z' });
  return { raw, db };
}
const review = (raw, { rating = 5, text = null, name = 'Kathryn Morland', date = '2026-10-11' } = {}) => {
  const id = newId('rev');
  ins(raw, 'review_events', { id, source: 'GOOGLE', reviewer_name: name, normalized_name: name.toLowerCase().replace(/[^a-z]/g, ''),
    rating, review_text: text, review_date: date, review_date_basis: 'REAL', imported_at: ts2 });
  return id;
};
const match = (raw, reviewId, orderId, confidence, status = 'MATCHED') => {
  const id = newId('mat');
  ins(raw, 'review_matches', { id, review_event_id: reviewId, order_id: orderId, status, confidence, created_at: ts2 });
  return id;
};
const rowOf = (raw, id) => raw.prepare(`SELECT m.*, e.rating, e.review_text, e.review_date, e.confirmed_date, e.review_date_basis
  FROM review_matches m LEFT JOIN review_events e ON e.id = m.review_event_id WHERE m.id = ?`).get(id);

console.log('\n== review bonus: five stars, linked to a delivery, the driver who delivered it ==');
{
  const { raw, db } = reviewWorld();
  const m = match(raw, review(raw, { text: null }), 'ord_rv', 'PHONE_EXACT');
  const d = await bonusDecision(db, rowOf(raw, m));
  ok('a 5-star review with NO text (so it names nobody) and a different reviewer name is eligible', d.eligible === true && d.blockers.length === 0, d);
  eq('  and it pays the driver who delivered it, $5', [d.driver_id, d.amount_cents], ['drv_warrick', 500]);
  ok('  the policy says the review does not have to name the driver', /does not have to name the driver/.test(d.policy), d.policy);
  const made = await createBonus(db, rowOf(raw, m), { newId, now: ts2 });
  ok('  the bonus is created', made.created === true && !!made.bonus_id, made);

  const again = await createBonus(db, rowOf(raw, m), { newId, now: ts2 });
  eq('ONE bonus per review: a second try creates nothing', [again.created, again.decision.blockers.includes('ALREADY_PAID_OR_EARNED')], [false, true]);
  eq('  and the database holds exactly one', raw.prepare(`SELECT COUNT(*) AS n FROM driver_bonuses WHERE review_match_id = ?`).get(m).n, 1);
  let indexRefused = false;
  try { raw.prepare(`INSERT INTO driver_bonuses (id, driver_id, review_match_id, amount_cents, status, created_at) VALUES ('dup', 'drv_warrick', ?, 500, 'EARNED', ?)`).run(m, ts2); }
  catch { indexRefused = true; }
  ok('  (the UNIQUE index is what makes it true)', indexRefused);
}
{
  const { raw, db } = reviewWorld();
  for (const [stars, blocker] of [[4, 'RATING_DOES_NOT_QUALIFY'], [3, 'RATING_DOES_NOT_QUALIFY'], [null, 'NO_RATING_ON_RECORD']]) {
    const m = match(raw, review(raw, { rating: stars }), 'ord_rv', 'OPERATOR_CONFIRMED');
    const d = await bonusDecision(db, rowOf(raw, m));
    eq('no bonus for ' + (stars === null ? 'a review with no star rating' : 'a ' + stars + '-star review'), [d.eligible, d.blockers.includes(blocker)], [false, true]);
  }
}
{
  const { raw, db } = reviewWorld();
  const m = match(raw, review(raw, {}), 'ord_rv', 'EXACT_UNIQUE');
  eq('a name-only match is POSSIBLE', matchTier(rowOf(raw, m)), TIER.POSSIBLE);
  const d = await bonusDecision(db, rowOf(raw, m));
  eq('  and needs a person to confirm it first', [d.eligible, d.blockers.includes('MATCH_NEEDS_A_PERSON')], [false, true]);
  const refused = await createBonus(db, rowOf(raw, m), { newId, now: ts2 });
  eq('  createBonus refuses and writes nothing', [refused.created, raw.prepare(`SELECT COUNT(*) AS n FROM driver_bonuses`).get().n], [false, 0]);
  raw.prepare(`UPDATE review_matches SET confidence = 'OPERATOR_CONFIRMED' WHERE id = ?`).run(m);
  const paid = await createBonus(db, rowOf(raw, m), { newId, now: ts2 });
  ok('  once a person confirms the match, the $5 is created', paid.created === true, paid);
}
{
  /* ASSIGNED_ONLY is who was MEANT to deliver it, not who did. */
  const { raw, db } = reviewWorld();
  raw.prepare(`DELETE FROM completion_events`).run();
  raw.prepare(`UPDATE route_stops SET status = 'PENDING'`).run();
  const m = match(raw, review(raw, {}), 'ord_rv', 'OPERATOR_CONFIRMED');
  const d = await bonusDecision(db, rowOf(raw, m));
  eq('a driver who was only assigned (the app never saw the delivery) is not paid', [d.eligible, d.blockers.includes('DRIVER_ASSIGNED_ONLY_NOT_CONFIRMED')], [false, true]);
}
{
  /* The older import path used to credit a name-only match outright. A name match whose delivery is MORE than 30 days
     before the review still waits for a person. */
  const { raw, db } = reviewWorld();
  const post = (body) => reviewsPost({ request: new Request('https://hsf.test/api/operator/reviews', { method: 'POST',
    headers: { Authorization: 'Bearer test-admin', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin' }, params: {}, waitUntil: () => {} }).then((r) => r.json());
  const j = await post({ reviews: [{ reviewer_name: 'Kathryn Hillingham', rating: 5, external_id: 'x1', source: 'MANUAL', review_date: '2026-12-20' }] });
  const r0 = ((j.data || j).results || [])[0] || {};
  eq('an imported 5-star review matching only by name, 71 days after the delivery, is matched and pays nobody yet', [r0.status, r0.confidence, r0.bonus_id], ['MATCHED', 'EXACT_UNIQUE', null]);
  eq('  no bonus row exists', raw.prepare(`SELECT COUNT(*) AS n FROM driver_bonuses`).get().n, 0);
  eq('  and it is only "possibly" this customer', matchTier(raw.prepare(`SELECT * FROM review_matches WHERE id = ?`).get(r0.match_id)), TIER.POSSIBLE);
}
{
  /* OWNER (walkthrough 2026-10-22): an EXACT full name within 30 days of that customer's delivery confirms on its own. */
  const { raw, db } = reviewWorld();
  const post = (body) => reviewsPost({ request: new Request('https://hsf.test/api/operator/reviews', { method: 'POST',
    headers: { Authorization: 'Bearer test-admin', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin' }, params: {}, waitUntil: () => {} }).then((r) => r.json());
  const j = await post({ reviews: [{ reviewer_name: 'Kathryn Hillingham', rating: 5, external_id: 'x2', source: 'MANUAL', review_date: '2026-10-17' }] });
  const r0 = ((j.data || j).results || [])[0] || {};
  eq('an exact full name 7 days after her delivery is CONFIDENT on its own', [r0.status, r0.confidence], ['MATCHED', 'NAME_AND_DELIVERY_WINDOW']);
  eq('  "Confidently this customer"', matchTier(raw.prepare(`SELECT * FROM review_matches WHERE id = ?`).get(r0.match_id)), TIER.CONFIDENT);
  eq('  and the driver who delivered it (confirmed in the app) earns his $5, once', raw.prepare(`SELECT COUNT(*) AS n FROM driver_bonuses`).get().n, 1);
  const one = await post({ reviews: [{ reviewer_name: 'Kathryn', rating: 5, external_id: 'x3', source: 'MANUAL', review_date: '2026-10-17' }] });
  const r1 = ((one.data || one).results || [])[0] || {};
  eq('  a one-word name never confirms itself', r1.status, 'NEEDS_REVIEW');
  const dup = await post({ reviews: [{ reviewer_name: 'Kathryn Hillingham', rating: 5, external_id: 'x4', source: 'MANUAL', review_date: '2026-10-18' }] });
  const r2 = ((dup.data || dup).results || [])[0] || {};
  eq('  a second review under the same name for the same delivery is matched, never paid a second $5',
    [r2.status, r2.bonus_id, raw.prepare(`SELECT COUNT(*) AS n FROM driver_bonuses`).get().n], ['MATCHED', null, 1]);
}
{
  /* ... and the bonus reaches the pay record. */
  const { raw, db } = world();
  const D = '2031-08-02';
  driverDay(raw, { id: 'rte_rb', driver: 'drv_warrick', date: D, depart: z(D, '12:00'), close: z(D, '18:00') });
  ins(raw, 'review_events', { id: 'rv_rb', source: 'GOOGLE', rating: 5, review_date: '2031-08-03', review_date_basis: 'REAL', imported_at: ts });
  ins(raw, 'review_matches', { id: 'mt_rb', review_event_id: 'rv_rb', driver_id: 'drv_warrick', order_id: 'ord_rte_rb', status: 'MATCHED', confidence: 'OPERATOR_CONFIRMED', created_at: ts });
  ins(raw, 'driver_bonuses', { id: 'bn_rb', review_match_id: 'mt_rb', driver_id: 'drv_warrick', amount_cents: 500, status: 'EARNED', created_at: ts });
  await pay(db, 'rte_rb');
  const c = compOf(raw, workOf(raw, 'rte_rb').id);
  eq('the $5 review bonus rides in the pay record: 6h x $16 + $5', [c.base_cents, c.bonus_cents, c.owed_cents], [9600, 500, 10100]);
}

/* ======================================================================================== REFERRAL BONUS */
console.log('\n== referral bonus: by package, summed over lines, custom earns none ==');
{
  eq('the owner’s amounts', REFERRAL_BONUS_CENTS, { JUNIOR: 3000, SOPHOMORE: 1000, FRESHMAN: 400, SENIOR: 10000 });
  for (const [pkg, cents] of [['JUNIOR', 3000], ['SOPHOMORE', 1000], ['FRESHMAN', 400], ['SENIOR', 10000]]) {
    eq(pkg + ' order', referralBonusFor([{ package: pkg, quantity: 1 }]).cents, cents);
  }
  eq('a mixed order earns the sum (Junior + Freshman)', referralBonusFor([{ package: 'JUNIOR', quantity: 1 }, { package: 'FRESHMAN', quantity: 1 }]).cents, 3400);
  eq('  Senior + Sophomore + Freshman', referralBonusFor([{ package: 'SENIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }, { package: 'FRESHMAN', quantity: 1 }]).cents, 11400);
  eq('  two Juniors on one line', referralBonusFor([{ package: 'JUNIOR', quantity: 2 }]).cents, 6000);
  eq('custom / fill-my-space alone earns no bonus', referralBonusFor([{ package: 'CUSTOM', quantity: 1 }]).cents, 0);
  eq('  but a package line beside it still counts', referralBonusFor([{ package: 'CUSTOM', quantity: 1 }, { package: 'FRESHMAN', quantity: 1 }]).cents, 400);
  eq('  nothing, or nonsense, earns nothing', [referralBonusFor([]).cents, referralBonusFor(null).cents, referralBonusFor([{ package: 'MYSTERY', quantity: 3 }]).cents], [0, 0, 0]);
}

console.log('\n== referral bonus: once per referred order, when delivered, in what HSF owes the driver ==');
{
  const { raw, db } = world();
  const D = '2031-09-06';
  /* Silas referred three orders; WARRICK delivers them (the referrer earns it whoever drives). */
  ins(raw, 'routes', { id: 'rte_wd', route_date: D, driver_id: 'drv_warrick', status: 'APPROVED', version: 1, created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  let n = 0;
  const referred = (items, { delivered = true, referrer = 'drv_silas', status = null } = {}) => {
    n += 1;
    const oid = 'ord_ref' + n, sid = 'stp_ref' + n;
    ins(raw, 'orders', { id: oid, customer_name: 'Referred ' + n, canonical_key: oid, package: items[0].package, service: 'STACKED',
      order_status: status || (delivered ? 'COMPLETED' : 'ACKNOWLEDGED'), amount_due_cents: 29500, preferred_driver_id: referrer,
      preferred_driver_note: 'Referred by Silas', created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
    items.forEach((it, i) => ins(raw, 'order_items', { id: oid + '_i' + i, order_id: oid, package: it.package, quantity: it.quantity, seq: i + 1,
      custom_pieces: it.package === 'CUSTOM' ? 40 : null, created_at: ts, updated_at: ts }));
    ins(raw, 'route_stops', { id: sid, route_id: 'rte_wd', order_id: oid, stop_sequence: n, status: delivered ? 'COMPLETE' : 'PENDING', created_at: ts, updated_at: ts });
    return oid;
  };
  referred([{ package: 'JUNIOR', quantity: 1 }]);                                         // $30
  referred([{ package: 'JUNIOR', quantity: 1 }, { package: 'FRESHMAN', quantity: 1 }]);    // $34, a mixed order
  referred([{ package: 'CUSTOM', quantity: 1 }]);                                          // none
  referred([{ package: 'SENIOR', quantity: 1 }], { delivered: false });                    // not delivered yet
  /* Silas drives too, and closes his own day: his pay record is where the referral bonus lands. */
  driverDay(raw, { id: 'rte_sd', driver: 'drv_silas', date: D, depart: z(D, '12:00'), close: z(D, '18:00') });
  const before = await dayMoney(db, D, {});
  const bl = before.drivers.find((d) => d.driver_id === 'drv_silas');
  eq('before his pay is released the day line already shows it: $30 + $34 = $64, 2 orders', [bl.referral_bonus_cents, bl.referral_bonus_count], [6400, 2]);

  await pay(db, 'rte_sd');
  const c = compOf(raw, workOf(raw, 'rte_sd').id);
  eq('released into his pay record: 6h x $16 = $96.00 base + $64.00 referral = $160.00', [c.base_cents, c.bonus_cents, c.owed_cents], [9600, 6400, 16000]);
  eq('  the record says what the bonus is', c.bonus_reason, 'Referral bonus $64 (2 orders)');
  const ledger = raw.prepare(`SELECT order_id, amount_cents, compensation_id FROM driver_referral_bonuses ORDER BY amount_cents`).all();
  eq('  the ledger holds one row per paid order, stamped with that record', ledger.map((r) => [r.amount_cents, r.compensation_id === c.id]), [[3000, true], [3400, true]]);
  eq('  nothing for the custom order, and nothing for the one not yet delivered', raw.prepare(`SELECT COUNT(*) AS n FROM driver_referral_bonuses`).get().n, 2);

  const after = await dayMoney(db, D, {});
  const al = after.drivers.find((d) => d.driver_id === 'drv_silas');
  eq('the day line shows it as its own line, "Referral bonus", and what HSF owes includes it',
    [al.referral_bonus_label, al.referral_bonus_cents, al.bonus_cents, al.owed_cents, al.base_cents], ['Referral bonus', 6400, 0, 16000, 9600]);
  eq('  and the day’s costs carry it beside the hours (known costs = hours + referral)', [after.costs.referral_bonus_cents, after.costs.labor_cents, after.costs.known_total_cents], [6400, 9600, 16000]);

  /* ONCE: a replayed release, a second day, a sweep: nothing is paid twice. */
  eq('re-recording the ledger adds nothing', await recordReferralBonuses(db, { driverId: 'drv_silas', now: ts }), 0);
  const D2 = '2031-09-13';
  driverDay(raw, { id: 'rte_sd2', driver: 'drv_silas', date: D2, depart: z(D2, '12:00'), close: z(D2, '17:00') });
  await pay(db, 'rte_sd2');
  const c2 = compOf(raw, workOf(raw, 'rte_sd2').id);
  eq('his next pay record carries none of it again', [c2.bonus_cents, c2.owed_cents], [0, 8000]);
  let dup = false;
  try { raw.prepare(`INSERT INTO driver_referral_bonuses (id, order_id, driver_id, amount_cents, breakdown_json, created_at) VALUES ('x', 'ord_ref1', 'drv_silas', 3000, '[]', ?)`).run(ts); }
  catch { dup = true; }
  ok('  the UNIQUE index refuses a second bonus for one order', dup);

  /* The order that was not delivered pays when it is. */
  raw.prepare(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = 'ord_ref4'`).run();
  raw.prepare(`UPDATE route_stops SET status = 'COMPLETE' WHERE id = 'stp_ref4'`).run();
  const D3 = '2031-09-20';
  driverDay(raw, { id: 'rte_sd3', driver: 'drv_silas', date: D3, depart: z(D3, '12:00'), close: z(D3, '18:00') });
  await pay(db, 'rte_sd3');
  const c3 = compOf(raw, workOf(raw, 'rte_sd3').id);
  eq('delivered later, the Senior referral pays once on his next record: $100', [c3.bonus_cents, c3.bonus_reason], [10000, 'Referral bonus $100']);
}
{
  /* Before the rule existed, machinery pays nothing. */
  const { raw, db } = world();
  const OLD = '2026-10-03';
  ins(raw, 'routes', { id: 'rte_old2', route_date: OLD, driver_id: 'drv_warrick', status: 'APPROVED', version: 1, created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  ins(raw, 'orders', { id: 'ord_oldref', customer_name: 'Old Referral', canonical_key: 'ck_oldref', package: 'JUNIOR', service: 'STACKED', order_status: 'COMPLETED',
    amount_due_cents: 29500, preferred_driver_id: 'drv_silas', created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  ins(raw, 'order_items', { id: 'oi_old', order_id: 'ord_oldref', package: 'JUNIOR', quantity: 1, seq: 1, created_at: ts, updated_at: ts });
  ins(raw, 'route_stops', { id: 'stp_oldref', route_id: 'rte_old2', order_id: 'ord_oldref', stop_sequence: 1, status: 'COMPLETE', created_at: ts, updated_at: ts });
  ok('a delivery from before ' + REFERRAL_BONUS_FROM + ' is not paid by machinery', OLD < REFERRAL_BONUS_FROM &&
    (await recordReferralBonuses(db, { now: ts })) === 0 && raw.prepare(`SELECT COUNT(*) AS n FROM driver_referral_bonuses`).get().n === 0);
}

/* ======================================================================================== TIPS */
console.log('\n== tips: the driver’s money, never revenue or expense ==');
{
  eq('pure: a $25 tip with $5 received by HSF is $5 owed and $20 kept in cash', tipSplit({ recordedCents: 2500, hsfHoldsCents: 500 }),
    { recorded_cents: 2500, hsf_holds_cents: 500, kept_by_driver_cents: 2000 });
  eq('  tip money HSF holds beyond what he recorded is still his', tipSplit({ recordedCents: 0, hsfHoldsCents: 1000 }),
    { recorded_cents: 0, hsf_holds_cents: 1000, kept_by_driver_cents: 0 });
  eq('  nothing received means all of it is cash he kept', tipSplit({ recordedCents: 1500, hsfHoldsCents: 0 }).kept_by_driver_cents, 1500);

  /* MARTHA: $295 delivery, the customer Zelles $300 (the $5 is a tip HSF received) and the driver recorded a $25 tip because
     the rest was cash in his hand. */
  const D = '2031-10-04';
  const scenario = async (tip, zelle) => {
    const { raw, db } = world();
    const r = driverDay(raw, { id: 'rte_t', driver: 'drv_warrick', date: D, depart: z(D, '12:00'), close: z(D, '18:00') });
    ins(raw, 'payment_status', { route_stop_id: r.stop, method: 'ZELLE', verified_amount_cents: zelle, tip_cents: tip, reconciliation_status: 'VERIFIED', updated_at: ts });
    ins(raw, 'revenue_entries', { id: 'rev_t', occurred_date: D, amount_cents: 29500, received_cents: Math.min(zelle, 29500), status: 'RECEIVED',
      payment_method: 'ZELLE', source_type: 'APP_DELIVERY', source_ref: 'stop:' + r.stop, order_id: r.order, route_stop_id: r.stop, driver_id: 'drv_warrick',
      data_mode: 'PRODUCTION', tip_cents: zelle > 29500 ? zelle - 29500 : null, difference_cents: 0, difference_class: null,
      created_at: ts, updated_at: ts });
    await pay(db, 'rte_t');
    return { raw, db, m: await dayMoney(db, D, {}), rev: await revenueTotals(db, {}), byDriver: await moneyByDriver(db, D) };
  };
  const none = await scenario(0, 29500);
  const martha = await scenario(2500, 30000);
  const line = martha.m.drivers.find((d) => d.driver_id === 'drv_warrick');
  eq('the recorded tip is $25.00 (his), $5.00 reached HSF, $20.00 was cash he kept',
    [line.tips_kept_cents, line.tips_hsf_holds_cents, line.tips_cash_kept_cents], [2500, 500, 2000]);
  eq('  shown as "kept by driver (cash)"', line.tips_words, '$20.00 kept by driver (cash)');
  eq('  what HSF owes him is his pay only: 6h x $16 = $96.00 (no tip in it)', [line.owed_cents, line.base_cents], [9600, 9600]);
  const noTipLine = none.m.drivers.find((d) => d.driver_id === 'drv_warrick');
  eq('a driver with no tip recorded and none received owes nothing on tips', [noTipLine.tips_hsf_holds_cents, noTipLine.tips_cash_kept_cents, noTipLine.tips_words], [0, 0, null]);
  eq('NOT AN EXPENSE: the day’s known costs are pay only, and identical with or without the tip', [martha.m.costs.known_total_cents, none.m.costs.known_total_cents], [9600, 9600]);
  eq('  no expense row was written', martha.raw.prepare(`SELECT COUNT(*) AS n FROM expenses`).get().n, 0);
  eq('NOT REVENUE: HSF collected $295.00 either way, not $300.00; the $5 is tips beside it', [martha.rev.collected_cents, none.rev.collected_cents, martha.rev.tips_cents], [29500, 29500, 500]);
  eq('  the per-driver money counts the delivery at its price: tips are outside every expected figure',
    [martha.byDriver.totals.expected_cents, none.byDriver.totals.expected_cents, martha.byDriver.drivers[0].tips_cents], [29500, 29500, 2500]);
  eq('  and the position (money in less known costs) is the same with the tip as without it',
    [martha.m.position.contribution_cents], [none.m.position.contribution_cents]);
}

/* ======================================================================================== ONE DAY, EVERY CATEGORY (operator-release-b-2)
 * Regression proof that no category contaminates another. One driver, one closed day:
 *   LABOR     told 7:00 AM at the barn, the official end 2:30 PM: 7.5 h x $16 = $120.00
 *   REVIEW    a 5-star review from that driver's customer: its OWN $5.00 line
 *   REFERRAL  a Junior this driver referred, delivered: its OWN $30.00 line
 *   TIP A     a $20 cash tip he kept: not owed, not revenue, not expense
 *   TIP B     a $5 tip HSF received by Zelle: owed to him, not revenue, not expense
 * and each total must be exact: labor $120.00, review bonus $5.00, referral $30.00, tips owed $5.00, cash kept $20.00,
 * HSF collected two deliveries at $295.00 = $590.00 and nothing else counts as revenue. */
console.log('\n== one day with every category: each total exact, nothing bleeds into another ==');
{
  const { raw, db } = world();
  const D = '2031-06-28';   // June is EDT: 7:00 AM Georgia = 11:00Z, 2:30 PM = 18:30Z
  /* Delivery A: Kathryn's order, paid in cash, the driver kept a $20 cash tip. */
  const a = driverDay(raw, { id: 'rte_all', driver: 'drv_warrick', date: D, depart: z(D, '12:00'), close: z(D, '18:30') });
  packet(raw, D, 'Drivers, Sat Jun 28.\nWarrick: at the barn 7:00 AM, out 8:00 AM. Loads 1st.');
  raw.prepare(`UPDATE orders SET customer_name = 'Kathryn Hillingham', phone = '(555) 440-1001' WHERE id = ?`).run(a.order);
  ins(raw, 'completion_events', { event_id: 'ev_all', route_stop_id: a.stop, event_type: 'COMPLETE', event_payload_json: '{}',
    client_created_at: z(D, '15:00'), server_received_at: z(D, '15:00') });
  ins(raw, 'payment_status', { route_stop_id: a.stop, method: 'CASH', verified_amount_cents: 29500, tip_cents: 2000,
    reconciliation_status: 'VERIFIED', updated_at: ts });
  ins(raw, 'revenue_entries', { id: 'rev_all_a', occurred_date: D, amount_cents: 29500, received_cents: 29500, status: 'RECEIVED',
    payment_method: 'CASH', source_type: 'APP_DELIVERY', source_ref: 'stop:' + a.stop, order_id: a.order, route_stop_id: a.stop,
    driver_id: 'drv_warrick', data_mode: 'PRODUCTION', tip_cents: null, difference_cents: 0, difference_class: null, created_at: ts, updated_at: ts });
  /* Delivery B: a Junior THIS driver referred, paid by Zelle with $5 over the price (a tip HSF received). */
  ins(raw, 'orders', { id: 'ord_all_b', customer_name: 'Referred Customer', canonical_key: 'ck_all_b', package: 'JUNIOR', service: 'STACKED',
    order_status: 'COMPLETED', amount_due_cents: 29500, preferred_driver_id: 'drv_warrick', preferred_driver_note: 'Referred by Warrick',
    created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  ins(raw, 'order_items', { id: 'oi_all_b', order_id: 'ord_all_b', package: 'JUNIOR', quantity: 1, seq: 1, created_at: ts, updated_at: ts });
  ins(raw, 'route_stops', { id: 'stp_all_b', route_id: 'rte_all', order_id: 'ord_all_b', stop_sequence: 2, status: 'COMPLETE', created_at: ts, updated_at: ts });
  ins(raw, 'payment_status', { route_stop_id: 'stp_all_b', method: 'ZELLE', verified_amount_cents: 30000, tip_cents: 500,
    reconciliation_status: 'VERIFIED', updated_at: ts });
  ins(raw, 'revenue_entries', { id: 'rev_all_b', occurred_date: D, amount_cents: 29500, received_cents: 29500, status: 'RECEIVED',
    payment_method: 'ZELLE', source_type: 'APP_DELIVERY', source_ref: 'stop:stp_all_b', order_id: 'ord_all_b', route_stop_id: 'stp_all_b',
    driver_id: 'drv_warrick', data_mode: 'PRODUCTION', tip_cents: 500, difference_cents: 0, difference_class: null, created_at: ts, updated_at: ts });
  /* The 5-star review from Kathryn (delivery A's customer), confirmed by a person, through the real bonus path. */
  const rv = newId('rev'), mt = newId('mat');
  ins(raw, 'review_events', { id: rv, source: 'GOOGLE', reviewer_name: 'Kathryn Morland', normalized_name: 'kathrynmoseley', rating: 5,
    review_text: null, review_date: '2031-06-29', review_date_basis: 'REAL', imported_at: ts });
  ins(raw, 'review_matches', { id: mt, review_event_id: rv, order_id: a.order, status: 'MATCHED', confidence: 'OPERATOR_CONFIRMED', created_at: ts });
  const bonus = await createBonus(db, rowOf(raw, mt), { newId, now: ts });
  eq('the 5-star review pays the driver who delivered it, $5.00', [bonus.created, bonus.decision.driver_id, bonus.decision.amount_cents], [true, 'drv_warrick', 500]);

  await pay(db, 'rte_all');
  const w = workOf(raw, 'rte_all');
  const c = compOf(raw, w.id);
  eq('LABOR: told 7:00 AM to the official 2:30 PM end is 7.5 h x $16 = $120.00', [w.minutes, c.base_cents], [450, 12000]);
  eq('  the pay record holds labor, then $35 of bonus (review $5 + referral $30), and owes exactly $155.00 (no tip anywhere in it)',
    [c.base_cents, c.bonus_cents, c.adjustment_cents, c.owed_cents], [12000, 3500, 0, 15500]);
  eq('  the ledger holds the one referral, $30.00', raw.prepare(`SELECT order_id, amount_cents FROM driver_referral_bonuses`).all().map((r) => [r.order_id, r.amount_cents]), [['ord_all_b', 3000]]);

  const m = await dayMoney(db, D, {});
  const line = m.drivers.find((d) => d.driver_id === 'drv_warrick');
  eq('the day line keeps them apart: labor $120.00, review bonus $5.00, referral $30.00',
    [line.base_cents, line.bonus_cents, line.referral_bonus_cents, line.referral_bonus_label], [12000, 500, 3000, 'Referral bonus']);
  eq('  HSF owes him $155.00 in pay; the day’s totals carry labor, review and referral each once',
    [line.owed_cents, m.costs.labor_cents, m.costs.bonus_cents, m.costs.referral_bonus_cents, m.costs.known_total_cents], [15500, 12000, 500, 3000, 15500]);
  eq('TIPS: $25.00 recorded, $5.00 reached HSF (owed to him, outside his pay), $20.00 is cash he kept (owed to nobody)',
    [line.tips_kept_cents, line.tips_hsf_holds_cents, line.tips_cash_kept_cents], [2500, 500, 2000]);
  eq('  shown as "kept by driver (cash)"', line.tips_words, '$20.00 kept by driver (cash)');
  eq('  no expense row exists for any tip', raw.prepare(`SELECT COUNT(*) AS n FROM expenses`).get().n, 0);
  eq('  and no tip is inside a cost: known costs are pay only', m.costs.known_total_cents, 12000 + 500 + 3000);
  const rev = await revenueTotals(db, {});
  eq('REVENUE: two $295.00 deliveries = $590.00 collected; the $5.00 tip is beside it, the cash tip is not here at all',
    [rev.collected_cents, rev.tips_cents], [59000, 500]);
  const byDrv = await moneyByDriver(db, D);
  eq('  the per-driver expected figure is the two prices, not a cent of tip', byDrv.totals.expected_cents, 59000);
  eq('  the day review says which tip is which: $5.00 HSF holds for him, $20.00 he kept in cash',
    [byDrv.drivers[0].tips_hsf_holds_cents, byDrv.drivers[0].tips_cash_kept_cents, byDrv.drivers[0].display.tips_hsf_holds, byDrv.drivers[0].display.tips_cash_kept],
    [500, 2000, '$5.00', '$20.00']);
  const review = await dayReview(db, D);
  const rl = review.drivers.find((d) => d.driver_id === 'drv_warrick');
  eq('  the DAY REVIEW sheet gets the same split: labor, review, referral, and $5.00 HSF holds vs $20.00 kept in cash',
    [rl.display.hourly_pay, rl.display.review_bonus, rl.display.referral_bonus, rl.display.tips_hsf_holds, rl.display.tips_cash_kept, rl.tips_hsf_holds_cents, rl.tips_cash_kept_cents],
    ['$120.00', '$5.00', '$30.00', '$5.00', '$20.00', 500, 2000]);
}

/* KATHRYN RULE: referral bonuses start with deliveries on 2026-10-11. The owner decides whether they reach back. */
console.log('\n== referral start date: the first paid delivery day is 2026-10-11 ==');
{
  eq('the constant is the owner’s date', REFERRAL_BONUS_FROM, '2026-10-11');
  for (const [day, expected] of [['2026-10-10', 0], ['2026-10-11', 1]]) {
    const { raw, db } = world();
    ins(raw, 'routes', { id: 'rte_b', route_date: day, driver_id: 'drv_warrick', status: 'APPROVED', version: 1, created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
    ins(raw, 'orders', { id: 'ord_b', customer_name: 'Boundary', canonical_key: 'ck_b', package: 'JUNIOR', service: 'STACKED', order_status: 'COMPLETED',
      amount_due_cents: 29500, preferred_driver_id: 'drv_silas', created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
    ins(raw, 'order_items', { id: 'oi_b', order_id: 'ord_b', package: 'JUNIOR', quantity: 1, seq: 1, created_at: ts, updated_at: ts });
    ins(raw, 'route_stops', { id: 'stp_b', route_id: 'rte_b', order_id: 'ord_b', stop_sequence: 1, status: 'COMPLETE', created_at: ts, updated_at: ts });
    eq('a Junior delivered ' + day + (expected ? ' is paid $30.00' : ' is not paid by machinery'),
      [await recordReferralBonuses(db, { now: ts }), raw.prepare(`SELECT COUNT(*) AS n FROM driver_referral_bonuses`).get().n], [expected, expected]);
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
