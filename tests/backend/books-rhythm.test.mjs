/* CLOSE THE BOOKS (books-rhythm-1, Operator 5.0H.132.0; owner 2026-10-22).
 *
 * The owner's every-few-days rhythm, on the real schema in memory with the real _lib and the real endpoints:
 *
 *   PART F (pure)   the three copy formats, exact: the pay text (Conrad's Tuesday, blank line between every line), the
 *                   revenue row (tab-separated, seven columns), the expense line; the Order column; quarter-hour rounding.
 *   PART M (db)     money in through /operator/books: a Venmo with a tip seen in the account (the tip passes to the driver,
 *                   never revenue), cash handed in, a note for the sheet; SETTLE AS AGREED on Raymond Willingham (refund) and
 *                   Shawn Bansworth (fee re-figured): ADJUSTED at the agreed amount, the original kept, the reason in the
 *                   Details, and "Still unpaid" stops being raised.
 *   PART H (db)     hours: the told start from the group text, the official end typed or confirmed, rounded to the
 *                   nearest quarter hour; a driver nobody can work out hours for is ASKED, has no pay text, cannot be
 *                   marked paid, and is never guessed.
 *   PART R (db)     a 5-star review added by name is $5 to that delivery's driver.
 *   PART P (db)     the pay table (full names; three Warricks), the texts, the revenue rows and the expense line, exact; the
 *                   distance fee stays with HSF; gas is its own line.
 *   PART S (db)     I SENT THE MONEY: a different amount is refused; the right one records the pay (Zelle), the tip passed
 *                   on, the send, closes the clean day, and EMPLOYEE_OWED, PAY_HOURS_NEEDED, PAYMENT_NEEDS_VERIFICATION
 *                   and the day's DAY_REVIEW are gone; the day with missing hours stays open and still says so.
 *   PART T (pure+db) TODAY: one "Books to close" card that folds the back-office cards; review matching hidden while the
 *                   feed is off and nothing is recent; a group-text card for a staffed day hidden; at most ten.
 *   PART C (db)     the crew text: the owner's words exactly, only recorded YES/routes, Colby (out) never listed.
 *
 *   node tests/backend/books-rhythm.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { payText, revenueRow, orderWords, booksRange, booksSummary, booksCardTitle, sheetMoney } from '../../functions/_lib/books.mjs';
import { roundQuarterHour, PAY_QUARTER_HOUR_FROM, expenseLine, dayCloseout } from '../../functions/_lib/day-closeout.mjs';
import { presentToday, TODAY_LIMIT } from '../../functions/_lib/today-present.mjs';
import { crewWeek, crewWeekWords } from '../../functions/_lib/crew-week.mjs';
import { backOfficeNeeds } from '../../functions/_lib/back-office.mjs';
import { deriveObligations } from '../../functions/_lib/obligations.mjs';
import { daySettlement } from '../../functions/_lib/day-review.mjs';
import { ownerOf } from '../../functions/_lib/task-ownership.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { onRequestGet as booksGet, onRequestPost as booksPost } from '../../functions/api/operator/books.js';
import { onRequestPost as closeoutPost } from '../../functions/api/operator/day-closeout.js';
import { onRequestGet as crewGet } from '../../functions/api/operator/crew-week.js';

/* THE FIXTURE'S OWN CLOCK (rev365-1, 2026-11-17). This week is Sat 10/17 - Wed 10/21 2026 and the suite's NOW is
   Thu 10/22 2026 14:00Z, but the product asks the REAL clock what today is (obligations.mjs: daysNeedingReview with
   businessToday(), a 30-day lookback). On 2026-11-17 Sat 10/17 aged out of that window and "the four days are open"
   failed on every branch, production included. So the suite runs on its own clock: the same instant it was written for,
   still advancing (so created_at order stays real). Test-only; no product behaviour changes. Every suite whose fixture
   names fixed October dates against a real-clock lookback needs the same fix. */
{
  const RealDate = Date, start = RealDate.now(), FROZEN = RealDate.parse('2026-10-22T14:00:00.000Z');
  const clock = () => FROZEN + (RealDate.now() - start);
  class FixtureDate extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(clock()); }
    static now() { return clock(); }
  }
  globalThis.Date = FixtureDate;
}

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + (got !== undefined ? '  got=' + JSON.stringify(got).slice(0, 900) : '')); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });
const DASH = /[—–]/;

/* ===================================================================================== PART F: THE FORMATS */
console.log('\n== PART F: the three copy formats, exactly as the owner writes them ==');
{
  const conrad = payText({ first_name: 'Conrad Halvard',
    days: [{ date: '2026-10-20', start_clock: '4:00 PM', end_clock: '7:15 PM', minutes: 195, labor_cents: 5200, hours_kind: 'TIMES' }],
    tips: [{ customer_name: 'Rick Bensworth', cents: 2100, method: 'VENMO' }], reviews: [{ salutation: 'Mr. Bensworth', cents: 500 }],
    note: 'He said he was blown away by how neat your stacking was and that you swept up after. Great job!' });
  eq('the pay text, exactly', conrad,
    'Hey Conrad, here\'s your pay for Tuesday: $78.\n\nTue 4:00-7:15 = $52\n\nRick Bensworth\'s tip = $21 (it came to our Venmo)\n\nReview from Mr. Bensworth = $5\n\n' +
    'He said he was blown away by how neat your stacking was and that you swept up after. Great job!');
  ok('  a blank line between every line, so it pastes cleanly into Messages', conrad.split('\n').every((l, i) => (i % 2 === 1 ? l === '' : l !== '')), conrad.split('\n'));
  const two = payText({ first_name: 'Warrick', days: [
    { date: '2026-10-24', start_clock: '8:00 AM', end_clock: '1:30 PM', minutes: 330, labor_cents: 8800, hours_kind: 'TIMES' },
    { date: '2026-10-25', minutes: 120, labor_cents: 3200, hours_kind: 'TYPED' }],
    reviews: [{ salutation: 'Ms. Hall', cents: 500 }, { salutation: 'Mr. Ortiz', cents: 500 }], referrals: [{ salutation: 'Mr. Pike', cents: 3000 }], gas_cents: 1000 });
  eq('two days, two reviews, a referral and gas: one line each, the total is the sum', two,
    'Hey Warrick, here\'s your pay for Saturday and Sunday: $170.\n\nSat 8:00-1:30 = $88\n\nSun 2 hours = $32\n\nReviews from Ms. Hall and Mr. Ortiz = $10\n\n' +
    'Referral bonus for Mr. Pike\'s order = $30\n\nGas = $10');
  eq('nothing to send is no text', payText({ first_name: 'X', days: [] }), null);
  eq('a revenue row, tab-separated, seven columns', revenueRow({ name: 'Richard Bollingham', date: '2026-10-20', details: 'Gunnar Minton; cash; $20 fee not charged (app error)', review: true, order: 'Junior', due_cents: 29500, paid_cents: 29500 }),
    'Richard Bollingham\t10/20\tGunnar Minton; cash; $20 fee not charged (app error)\tY\tJunior\t295\t295');
  eq('the Order column', [orderWords([{ package: 'JUNIOR', quantity: 1 }]), orderWords([{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }], { feeCents: 3500 }),
    orderWords([{ package: 'JUNIOR', quantity: 3 }]), orderWords([{ package: 'FRESHMAN', quantity: 2 }]), orderWords([], { fallbackPackage: 'SENIOR' })],
    ['Junior', 'Junior + Sophomore + fee', '3 Juniors', '2 Freshmen', 'Senior']);
  eq('the expense line: labor, review incentive, referral bonus, gas; zero parts left out; tips never',
    [expenseLine('2026-10-20', [{ category: 'DELIVERY_LABOR', cents: 14400 }, { category: 'REVIEW_INCENTIVE', cents: 1000 }]),
      expenseLine('2026-10-24', [{ category: 'DELIVERY_LABOR', cents: 8800 }, { category: 'REVIEW_INCENTIVE', cents: 0 }, { category: 'REFERRAL_BONUS', cents: 3000 }, { category: 'GAS', cents: 1000 }])],
    ['10/20 - $144.00 (delivery labor), $10.00 (review incentive)', '10/24 - $88.00 (delivery labor), $30.00 (referral bonus), $10.00 (gas)']);
  eq('quarter hours: 7 min rounds down, 8 up; 188 is 3h15, 352 is 5h45; null stays unknown',
    [roundQuarterHour(7), roundQuarterHour(8), roundQuarterHour(188), roundQuarterHour(352), roundQuarterHour(195), roundQuarterHour(null)], [0, 15, 195, 345, 195, null]);
  eq('  the rule applies from 10/12 (10/10 and 10/11 were paid to the minute before it)', PAY_QUARTER_HOUR_FROM, '2026-10-12');
  eq('sheet amounts carry no dollar sign', [sheetMoney(29500), sheetMoney(29550), sheetMoney(0)], ['295', '295.50', '0']);
}

/* ===================================================================================== THE FIXTURE */
const SAT = '2026-10-17', SUN = '2026-10-18', TUE = '2026-10-20', WED = '2026-10-21';
const NOW = Date.parse('2026-10-22T14:00:00.000Z');
const TS = '2026-10-16T22:00:00.000Z';
const { raw, db } = freshDb();
const z = (date, hhmm) => date + 'T' + hhmm + ':00.000Z';           // EDT: 4:00 PM Georgia = 20:00Z
ins(raw, 'standards_revisions', { id: 'std_b', rev: 1, active: 1, created_at: TS, created_by: 't', note: 'fixture',
  packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
  dump_discount_bp: 250, driver_hourly_cents: 1600 });
const DRIVERS = [['drv_conrad', 'Conrad Halvard'], ['drv_gunnar', 'Gunnar Minton'], ['drv_tobin', 'Tobin Grover'], ['drv_alton', 'Alton Hixon'],
  ['drv_warrickc', 'Warrick Chalmers'], ['drv_warrickf', 'Warrick Frobisher'], ['drv_warrickk', 'Warrick Cleland'], ['drv_reed', 'Reed Thomson'], ['drv_colby', 'Colby Bodkin'],
  ['drv_lowell', 'Lowell Hargrove']];
for (const [id, name] of DRIVERS) ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
const BRAY = 'hsfo_bk_bray', LYLE = 'hsfo_bk_lyle';
ins(raw, 'operator_devices', { id: 'opd_bb', identity: 'BRAY', device_token_hash: await sha256Hex(BRAY), active: 1, created_at: TS });
ins(raw, 'operator_devices', { id: 'opd_bj', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE), active: 1, created_at: TS });

function route(id, date, driver, { depart = null, close = null } = {}) {
  ins(raw, 'routes', { id, route_date: date, driver_id: driver, status: 'APPROVED', version: 1, load_count: 1, approved_at: TS, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  if (depart) ins(raw, 'route_departures', { id: 'dep_' + id, route_id: id, driver_id: driver, delivery_date: date, departed_at: depart, created_at: depart, updated_at: depart });
  if (close) ins(raw, 'route_day_close', { route_id: id, driver_id: driver, delivery_date: date, return_kind: 'BARN', return_at: close, closed_at: close, received_at: close,
    closed_by: driver, recorded_late: 0, stops_total: 1, stops_settled: 1, money_handoff: 'DONE', created_at: close });
}
let seq = 0;
function delivery(d) {
  seq += 1;
  const oid = 'ord_' + d.key, sid = 'stp_' + d.key;
  ins(raw, 'orders', { id: oid, customer_name: d.name, canonical_key: oid, package: d.items[0][0], service: 'STACKED', order_status: 'COMPLETED', amount_due_cents: d.product || d.due,
    distance_state: d.fee ? 'FEE_ACCEPTED' : null, distance_fee_cents: d.fee || null, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', pre_cutover: 0, title: d.title || null });
  d.items.forEach(([pkg, qty], i) => ins(raw, 'order_items', { id: 'oi_' + d.key + i, order_id: oid, package: pkg, quantity: qty, seq: i + 1, created_at: TS, updated_at: TS }));
  ins(raw, 'route_stops', { id: sid, route_id: d.route, order_id: oid, stop_sequence: seq, status: 'COMPLETE', finalized_amount_cents: d.due, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  ins(raw, 'completion_events', { event_id: 'ce_' + d.key, route_stop_id: sid, event_type: 'COMPLETE', client_created_at: z(d.date, d.done), server_received_at: z(d.date, d.done) });
  ins(raw, 'payment_status', { route_stop_id: sid, method: d.method, verified_amount_cents: d.reported, tip_cents: d.tip || 0,
    reconciliation_status: d.recon || 'PENDING', custody_state: d.method === 'CASH' ? 'WITH_DRIVER' : null, updated_at: TS });
  ins(raw, 'revenue_entries', { id: 'rev_' + d.key, occurred_date: d.date, amount_cents: d.due, received_cents: d.received || 0, status: d.status,
    payment_method: d.method, order_id: oid, route_stop_id: sid, driver_id: d.driver, source_type: 'APP_DELIVERY', source_ref: 'stop:' + sid, source_key: 'HSF-ORDER-' + oid,
    data_mode: 'PRODUCTION', created_by: 'SYSTEM', created_at: TS, updated_at: TS });
  if (d.method === 'CASH') {
    ins(raw, 'cash_custody', { id: 'csh_' + d.key, amount_cents: d.reported, expected_cents: d.due, amount_source: 'VERIFIED', instrument: 'CASH', route_stop_id: sid, order_id: oid,
      held_by_kind: 'DRIVER', held_by_driver_id: d.driver, source: 'APP_DERIVED', status: 'OPEN', data_mode: 'PRODUCTION', entered_by: 'DRIVER_PAYMENT', created_at: TS, updated_at: TS });
  }
}
const packet = (date, text) => ins(raw, 'day_packets', { id: 'pk_' + date, delivery_date: date, kind: 'DRIVER_GROUP', plan_version: 1, fingerprint: 'fp' + date, text: 'x', generated_at: TS,
  status: 'SENT', sent_at: TS, sent_by: 'bray', sent_text: text, data_mode: 'PRODUCTION' });

/* ops-fixes-1: each day's last door is within 45 minutes of the finish tap, so the tap is the proposal (a later tap needs a
   pick; tests/backend/ops-fixes-1.test.mjs). */
/* Sat 10/17: Tobin, Raymond Willingham, 3 Juniors at $885; two were delivered, HSF refunded $100 by Zelle: $785 is recorded. */
route('rte_tobin', SAT, 'drv_tobin', { depart: z(SAT, '13:30'), close: z(SAT, '18:00') });
packet(SAT, 'Drivers, Sat Oct 17.\nTobin: at the barn 9:00 AM, out 9:45 AM.');
delivery({ key: 'raymond', date: SAT, route: 'rte_tobin', driver: 'drv_tobin', name: 'Raymond Willingham', items: [['JUNIOR', 3]], due: 88500, method: 'ZELLE', reported: 78500, received: 78500,
  status: 'PARTIAL', recon: 'RECONCILED', done: '17:30' });
/* Sun 10/18: Alton, Shawn Bansworth, Junior + Sophomore + a two-trip $35 fee = $439; one trip was driven ($20 fee, $424); he paid $429. */
route('rte_alton', SUN, 'drv_alton', { depart: z(SUN, '14:00'), close: z(SUN, '18:30') });
packet(SUN, 'Drivers, Sun Oct 18.\nAlton: at the barn 10:00 AM, out 10:30 AM.');
delivery({ key: 'shawn', date: SUN, route: 'rte_alton', driver: 'drv_alton', name: 'Shawn Bansworth', items: [['JUNIOR', 1], ['SOPHOMORE', 1]], product: 40400, fee: 3500, due: 43900,
  method: 'ZELLE', reported: 42900, received: 42900, status: 'PARTIAL', recon: 'RECONCILED', done: '18:00' });
/* Tue 10/20: Conrad (told 4:00 PM, finished 7:12 PM by his tap) and Gunnar (told 9:00 AM, finish tap 2:52 PM). */
route('rte_conrad', TUE, 'drv_conrad', { depart: z(TUE, '20:20'), close: z(TUE, '23:12') });
route('rte_gunnar', TUE, 'drv_gunnar', { depart: z(TUE, '13:20'), close: z(TUE, '18:52') });
packet(TUE, 'Drivers, Tue Oct 20.\nGunnar: at the barn 9:00 AM, out 9:20 AM.\nConrad: at the barn 4:00 PM, out 4:20 PM.');
delivery({ key: 'bensworth', date: TUE, route: 'rte_conrad', driver: 'drv_conrad', name: 'Rick Bensworth', items: [['JUNIOR', 1]], due: 29500, method: 'VENMO', reported: 31600, tip: 2100,
  status: 'AWAITING_CONFIRMATION', done: '22:40' });
delivery({ key: 'bollingham', date: TUE, route: 'rte_gunnar', driver: 'drv_gunnar', name: 'Richard Bollingham', items: [['JUNIOR', 1]], due: 29500, method: 'CASH', reported: 29500, received: 0,
  status: 'AWAITING_CONFIRMATION', done: '18:20' });
/* Wed 10/21: Warrick Frobisher delivered, and nothing says when he started or finished. */
route('rte_warrickf', WED, 'drv_warrickf');
delivery({ key: 'pruitt', date: WED, route: 'rte_warrickf', driver: 'drv_warrickf', name: 'Gale Pruitt', items: [['SOPHOMORE', 1]], due: 10900, method: 'ZELLE', reported: 10900, received: 10900,
  status: 'RECEIVED', recon: 'RECONCILED', done: '18:00' });

const call = async (fn, token, url, body) => {
  const res = await fn({ request: new Request('https://x' + url, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined }), env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
  const j = await res.json();
  return { status: res.status, body: j.data || j };
};
const RANGE = { from: SAT, to: WED };
const say = (body) => call(booksPost, BRAY, '/api/operator/books', { ...RANGE, ...body });
const payOf = (b, id) => b.pay.find((p) => p.driver_id === id);

/* ===================================================================================== BEFORE */
console.log('\n== the cards before the books are closed ==');
await deriveObligations(db, { date: '2026-10-22' });
const openTypes = () => raw.prepare(`SELECT type, entity_id FROM operator_obligations WHERE completed_at IS NULL ORDER BY type, entity_id`).all().map((r) => r.type + ':' + r.entity_id);
{
  const before = openTypes();
  ok('setup: Raymond and Shawn read "Still unpaid" (FOLLOW_UP_UNPAID) while PARTIAL', before.includes('FOLLOW_UP_UNPAID:rev_raymond') && before.includes('FOLLOW_UP_UNPAID:rev_shawn'), before);
  ok('setup: the four days are open (DAY_REVIEW)', [SAT, SUN, TUE, WED].every((d) => before.includes('DAY_REVIEW:' + d)), before);
  const needs = await backOfficeNeeds(db, { now: NOW });
  ok('setup: PAY_HOURS_NEEDED and PAYMENT_NEEDS_VERIFICATION are raised', needs.some((n) => n.type === 'PAY_HOURS_NEEDED') && needs.some((n) => n.type === 'PAYMENT_NEEDS_VERIFICATION'), needs.map((n) => n.type));
  const g = await call(booksGet, BRAY, '/api/operator/books?from=' + SAT + '&to=' + WED);
  if (!g.body.books) console.log(JSON.stringify(g).slice(0, 1500));
  eq('GET: four delivery days in the range', g.body.books.dates, [SAT, SUN, TUE, WED]);
  const noauth = await booksGet({ request: new Request('https://x/api/operator/books'), env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
  eq('  the endpoint needs an Operator token', noauth.status, 401);
}

/* ===================================================================================== PART M: MONEY IN */
console.log('\n== PART M: money in ==');
{
  const bad = await say({ action: 'money_in', route_stop_id: 'stp_bensworth', seen_cents: 31600, tip_cents: 2500 });
  eq('a tip that does not add up to the delivery is refused with the numbers', [bad.status, bad.body.error && bad.body.error.code], [409, 'TIP_DOES_NOT_ADD_UP']);
  const r = await say({ action: 'money_in', route_stop_id: 'stp_bensworth', seen_cents: 31600, tip_cents: 2100 });
  eq('Venmo $316 seen, $21 of it a tip: recorded', r.status, 200);
  const e = raw.prepare(`SELECT amount_cents, received_cents, status, difference_cents, difference_class FROM revenue_entries WHERE id = 'rev_bensworth'`).get();
  eq('  through money.js and the DRIVER_TIP classification: the delivery is $295, the $21 is the driver’s', e,
    { amount_cents: 29500, received_cents: 31600, status: 'RECEIVED', difference_cents: 2100, difference_class: 'DRIVER_TIP' });
  const row = r.body.books.money.find((m) => m.date === TUE).rows.find((x) => x.route_stop_id === 'stp_bensworth');
  eq('  the books show it paid, the tip held for Conrad', [row.state, row.tip_held_cents], ['PAID', 2100]);
  const h = await call(closeoutPost, BRAY, '/api/operator/day-closeout', { action: 'handover', date: TUE, driver_id: 'drv_gunnar', write_key: 'books-test-hov-0001' });
  eq('Gunnar’s $295 cash handed in (the close-out’s own endpoint)', h.status, 200);
  const n = await say({ action: 'order_note', order_id: 'ord_bollingham', note: '$20 fee not charged (app error)' });
  eq('a note for the sheet on Bollingham’s order', n.body.order_note.note, '$20 fee not charged (app error)');
}

console.log('\n== PART M: SETTLE AS AGREED (Raymond Willingham, Shawn Bansworth) ==');
{
  const noReason = await say({ action: 'settle', route_stop_id: 'stp_raymond', agreed_cents: 78500, kind: 'REFUND_GIVEN', refund_cents: 10000, reason: '' });
  eq('a reason is required', [noReason.status, noReason.body.error.code], [400, 'REASON_REQUIRED']);
  const wrong = await say({ action: 'settle', route_stop_id: 'stp_raymond', agreed_cents: 70000, kind: 'REFUND_GIVEN', refund_cents: 10000, reason: '2 of 3 Juniors delivered' });
  eq('an agreed amount HSF did not keep is refused, with the numbers', [wrong.status, wrong.body.error.code], [409, 'AMOUNTS_DO_NOT_AGREE']);
  const r1 = await say({ action: 'settle', route_stop_id: 'stp_raymond', agreed_cents: 78500, kind: 'REFUND_GIVEN', refund_cents: 10000, refund_method: 'ZELLE', reason: '2 of 3 Juniors delivered' });
  eq('Raymond: settled at $785 (refund $100)', [r1.status, r1.body.settled && r1.body.settled.status, r1.body.settled && r1.body.settled.due_cents], [200, 'ADJUSTED', 78500]);
  const r2 = await say({ action: 'settle', route_stop_id: 'stp_shawn', agreed_cents: 42900, kind: 'FEE_REFIGURED', reason: 'one trip, so the fee is $20; he paid $429 and that is fine' });
  eq('Shawn: settled at $429 (fee re-figured)', [r2.status, r2.body.settled && r2.body.settled.due_cents], [200, 42900]);
  const rows = raw.prepare(`SELECT id, amount_cents, received_cents, status, note FROM revenue_entries WHERE id IN ('rev_raymond', 'rev_shawn') ORDER BY id`).all();
  eq('both are ADJUSTED (the status CORRECT BALANCE writes) at the agreed amount, what was kept unchanged',
    rows.map((x) => [x.id, x.amount_cents, x.received_cents, x.status]), [['rev_raymond', 78500, 78500, 'ADJUSTED'], ['rev_shawn', 42900, 42900, 'ADJUSTED']]);
  ok('  the note says what was agreed and the original charge', /Settled as agreed \(refund given: 2 of 3 Juniors delivered\): was \$885, now \$785\. \$100 refunded by Zelle\./.test(rows[0].note), rows[0].note);
  const kept = raw.prepare(`SELECT kind, reason, original_amount_cents, received_before_cents, refund_cents, agreed_cents, status_before FROM revenue_settlements ORDER BY created_at, rowid`).all();
  eq('  the original charge, what had been received, the refund and the reason are kept', kept, [
    { kind: 'REFUND_GIVEN', reason: '2 of 3 Juniors delivered', original_amount_cents: 88500, received_before_cents: 78500, refund_cents: 10000, agreed_cents: 78500, status_before: 'PARTIAL' },
    { kind: 'FEE_REFIGURED', reason: 'one trip, so the fee is $20; he paid $429 and that is fine', original_amount_cents: 43900, received_before_cents: 42900, refund_cents: 0, agreed_cents: 42900, status_before: 'PARTIAL' }]);
  ok('  and the audit log', raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'REVENUE_SETTLED_AS_AGREED'`).get().n === 2);
  await deriveObligations(db, { date: '2026-10-22' });
  const after = openTypes();
  ok('"Still unpaid" is gone for both, and stays gone after TODAY derives again', !after.includes('FOLLOW_UP_UNPAID:rev_raymond') && !after.includes('FOLLOW_UP_UNPAID:rev_shawn'), after);
  const again = await say({ action: 'settle', route_stop_id: 'stp_raymond', agreed_cents: 78500, kind: 'OTHER', reason: 'again' });
  eq('  settling twice is refused (the first decision stands)', [again.status, again.body.error.code], [409, 'ALREADY_SETTLED']);
  ok('  a settled delivery is not offered again in the books', !r2.body.books.money.find((m) => m.date === SAT).rows[0].can_settle, r2.body.books.money.find((m) => m.date === SAT).rows[0]);
}

/* ===================================================================================== PART H: HOURS */
console.log('\n== PART H: hours, prefilled, rounded, and asked when unknown ==');
{
  let b = (await call(booksGet, BRAY, '/api/operator/books?from=' + SAT + '&to=' + WED)).body.books;
  const hc = b.hours.find((h) => h.driver_id === 'drv_conrad'), hg = b.hours.find((h) => h.driver_id === 'drv_gunnar'), hw = b.hours.find((h) => h.driver_id === 'drv_warrickf');
  eq('Conrad: told 4:00 PM (the group text), end proposed from his finish tap, needs your OK', [hc.start_clock, hc.start_source, hc.end_clock, hc.end_confirmed, hc.needs_ok],
    ['4:00 PM', 'DRIVER_GROUP_TEXT', '7:12 PM', false, true]);
  eq('Warrick Frobisher: nothing says when he started or finished, so both are asked', [hw.missing, hw.minutes], [['start', 'end'], null]);
  const pw = payOf(b, 'drv_warrickf');
  eq('  he has no pay text and the books say what to ask', [pw.text, pw.state, pw.blocked.map((x) => x.why)], [null, 'NEEDS_HOURS', ['NO_START']]);
  const early = await say({ action: 'sent', driver_id: 'drv_warrickf', method: 'VENMO', amount_cents: 0 });
  eq('  and he cannot be marked paid (nothing is guessed)', [early.status, early.body.error.code], [409, 'HOURS_NEEDED']);
  const s = await say({ action: 'hours', rows: [
    { date: TUE, driver_id: 'drv_conrad', end: '7:15 PM' },
    { date: TUE, driver_id: 'drv_gunnar', confirm_end: true, gas_cents: 1000 },
    { date: SAT, driver_id: 'drv_tobin', confirm_end: true }, { date: SUN, driver_id: 'drv_alton', confirm_end: true }] });
  eq('SAVE THESE HOURS: Conrad’s end typed; Gunnar’s, Tobin’s and Alton’s confirmed as their taps said; Gunnar gets $10 gas', s.status, 200);
  b = s.body.books;
  const c2 = b.hours.find((h) => h.driver_id === 'drv_conrad'), g2 = b.hours.find((h) => h.driver_id === 'drv_gunnar');
  eq('  Conrad 4:00 PM to 7:15 PM = 3h15 = $52', [c2.end_clock, c2.end_confirmed, c2.minutes, c2.labor_cents], ['7:15 PM', true, 195, 5200]);
  eq('  Gunnar 9:00 AM to 2:52 PM is 352 minutes, paid as 5h45 = $92 (nearest quarter hour)', [g2.end_clock, g2.minutes, g2.labor_cents, g2.gas_cents], ['2:52 PM', 345, 9200, 1000]);
  const co = await dayCloseout(db, TUE, { now: NOW, include: [] });
  eq('  the day close-out reads the same rounded hours (one answer)', co.drivers.filter((d) => d.driver_id === 'drv_gunnar').map((d) => [d.minutes, d.labor_cents]), [[345, 9200]]);
  const badTime = await say({ action: 'hours', rows: [{ date: TUE, driver_id: 'drv_conrad', start: 'four-ish' }] });
  eq('  a time that is not a time is refused, nothing saved', [badTime.status, badTime.body.error.code], [400, 'HOURS_NOT_SAVED']);
}

/* ===================================================================================== PART R: REVIEWS */
console.log('\n== PART R: a 5-star review added by name ==');
{
  const r = await say({ action: 'add_review', route_stop_id: 'stp_bensworth', reviewer_name: 'Rick Bensworth' });
  eq('Rick Bensworth’s review: matched to his delivery, $5 to Conrad', [r.status, r.body.review && r.body.review.bonus_created, r.body.review && r.body.review.driver_id], [200, true, 'drv_conrad']);
  const r2 = await say({ action: 'add_review', route_stop_id: 'stp_bollingham', reviewer_name: 'Richard Bollingham' });
  eq('Richard Bollingham’s: $5 to Gunnar', [r2.body.review && r2.body.review.bonus_created, r2.body.review && r2.body.review.driver_id], [true, 'drv_gunnar']);
  const twice = await say({ action: 'add_review', route_stop_id: 'stp_bensworth', reviewer_name: 'Rick Bensworth' });
  ok('  adding the same one again changes nothing', twice.body.review && twice.body.review.already === true, twice.body.review);
  eq('  the reviews step lists them by driver (full names)', twice.body.books.reviews.rows.map((x) => [x.customer_name, x.driver_name, x.cents]).sort(),
    [['Richard Bollingham', 'Gunnar Minton', 500], ['Rick Bensworth', 'Conrad Halvard', 500]]);
  const note = await say({ action: 'pay_note', driver_id: 'drv_conrad', note: 'He said he was blown away by how neat your stacking was and that you swept up after. Great job!' });
  eq('the last line of Conrad’s text is saved for this range', note.body.pay_note.note.slice(0, 12), 'He said he w');
}

/* ===================================================================================== PART P: THE RESULT */
console.log('\n== PART P: the pay table, the texts, the sheet rows, the expense lines ==');
let books = (await call(booksGet, BRAY, '/api/operator/books?from=' + SAT + '&to=' + WED)).body.books;
{
  eq('the pay table: full names, sorted, the state of each', books.pay.map((p) => [p.full_name, p.state]),
    [['Alton Hixon', 'TO_SEND'], ['Conrad Halvard', 'TO_SEND'], ['Gunnar Minton', 'TO_SEND'], ['Tobin Grover', 'TO_SEND'], ['Warrick Frobisher', 'NEEDS_HOURS']]);
  const c = payOf(books, 'drv_conrad');
  eq('Conrad’s text, exactly the owner’s', c.text,
    'Hey Conrad, here\'s your pay for Tuesday: $78.\n\nTue 4:00-7:15 = $52\n\nRick Bensworth\'s tip = $21 (it came to our Venmo)\n\nReview from Mr. Bensworth = $5\n\n' +
    'He said he was blown away by how neat your stacking was and that you swept up after. Great job!');
  eq('  his breakdown: $52 hours, $21 tip passed through, $5 review = $78', [c.labor_cents, c.tips_cents, c.review_cents, c.total_cents], [5200, 2100, 500, 7800]);
  const g = payOf(books, 'drv_gunnar');
  eq('Gunnar’s text: hours rounded, his review, gas on its own line', g.text,
    'Hey Gunnar, here\'s your pay for Tuesday: $107.\n\nTue 9:00-2:52 = $92\n\nReview from Mr. Bollingham = $5\n\nGas = $10');
  const a = payOf(books, 'drv_alton');
  eq('Alton: the $35 distance fee on Shawn’s order stays with HSF (10:00 AM to 2:30 PM = $72, nothing else)', [a.total_cents, a.text],
    [7200, 'Hey Alton, here\'s your pay for Sunday: $72.\n\nSun 10:00-2:30 = $72']);
  const rows = books.revenue_rows.map((r) => r.text);
  eq('the revenue rows for the 2026 tab, exactly', rows, [
    'Raymond Willingham\t10/17\tTobin Grover; Zelle $885, $100 refunded (2 of 3 Juniors delivered)\tN\t3 Juniors\t785\t785',
    'Shawn Bansworth\t10/18\tAlton Hixon; Zelle, settled at $429, was $439 (one trip, so the fee is $20; he paid $429 and that is fine)\tN\tJunior + Sophomore + fee\t429\t429',
    'Richard Bollingham\t10/20\tGunnar Minton; cash; $20 fee not charged (app error)\tY\tJunior\t295\t295',
    'Rick Bensworth\t10/20\tConrad Halvard; Venmo; $21 tip (came to our Venmo)\tY\tJunior\t295\t295',
    'Gale Pruitt\t10/21\tWarrick Frobisher; Zelle\tN\tSophomore\t109\t109']);
  eq('  COPY ALL is those rows, one per line', books.copy.revenue, rows.join('\n'));
  eq('the expense lines, one per day; tips are never in them; a day without hours is marked incomplete', books.expense_lines.map((e) => [e.text, e.complete]), [
    ['10/17 - $80.00 (delivery labor)', true],
    ['10/18 - $72.00 (delivery labor)', true],
    ['10/20 - $144.00 (delivery labor), $10.00 (review incentive), $10.00 (gas)', true]]);
  ok('nothing anyone copies has an em dash', !DASH.test(books.copy.revenue + books.copy.expenses + books.pay.map((p) => p.text || '').join('')));
  eq('the three Warricks are told apart by full name', books.pay.filter((p) => /^Warrick /.test(p.full_name)).map((p) => p.full_name), ['Warrick Frobisher']);
}

/* ===================================================================================== PART S: I SENT THE MONEY */
console.log('\n== PART S: I sent the money ==');
{
  const wrong = await say({ action: 'sent', driver_id: 'drv_conrad', method: 'VENMO', amount_cents: 7500 });
  eq('a different amount than the books is refused, with the right one', [wrong.status, wrong.body.error.code, wrong.body.error.expected_cents], [409, 'AMOUNT_DIFFERS', 7800]);
  const c = await say({ action: 'sent', driver_id: 'drv_conrad', method: 'ZELLE', amount_cents: 7800, write_key: 'books-test-conrad-1' });
  eq('Conrad: $78 by Zelle recorded', [c.status, c.body.sent && c.body.sent.paid_dates], [200, [TUE]]);
  const comp = raw.prepare(`SELECT minutes, base_cents, bonus_cents, owed_cents, paid_cents, payment_status, paid_method FROM employee_compensation WHERE driver_id = 'drv_conrad' AND status = 'RECORDED'`).get();
  eq('  the pay ledger: 195 minutes, $52 + $5 review = $57 owed and paid, by Zelle', comp, { minutes: 195, base_cents: 5200, bonus_cents: 500, owed_cents: 5700, paid_cents: 5700, payment_status: 'PAID', paid_method: 'ZELLE' });
  eq('  the $21 tip is recorded as passed on, apart from pay', raw.prepare(`SELECT tip_paid_cents, tip_paid_method FROM day_closeout_drivers WHERE driver_id = 'drv_conrad'`).get(), { tip_paid_cents: 2100, tip_paid_method: 'ZELLE' });
  eq('  the send itself is kept', raw.prepare(`SELECT method, amount_cents, wages_cents, tips_cents, gas_cents FROM books_payouts WHERE driver_id = 'drv_conrad'`).get(),
    { method: 'ZELLE', amount_cents: 7800, wages_cents: 5700, tips_cents: 2100, gas_cents: 0 });
  ok('  10/20 is not closed yet: Gunnar is still owed', c.body.sent.still_open.some((x) => x.date === TUE), c.body.sent);
  const g = await say({ action: 'sent', driver_id: 'drv_gunnar', method: 'VENMO', amount_cents: 10700 });
  eq('Gunnar: $107 by Venmo; the day is now clean and closes', [g.status, g.body.sent && g.body.sent.closed], [200, [TUE]]);
  ok('  10/20 is settled (the record DAY_REVIEW reads)', !!(await daySettlement(db, TUE)));
  eq('  HSF’s own expense rows for 10/20: labor, review incentive, gas; no tip',
    raw.prepare(`SELECT category, amount_cents FROM expenses WHERE business_date = ? AND source = 'DAY_CLOSEOUT' ORDER BY category`).all(TUE),
    [{ category: 'DELIVERY_LABOR', amount_cents: 14400 }, { category: 'GAS', amount_cents: 1000 }, { category: 'REVIEW_INCENTIVE', amount_cents: 1000 }]);
  eq('  and its closed line is the owner’s line', raw.prepare(`SELECT expense_line FROM day_closeouts WHERE delivery_date = ?`).get(TUE).expense_line,
    '10/20 - $144.00 (delivery labor), $10.00 (review incentive), $10.00 (gas)');
  for (const [id, amt] of [['drv_tobin', 8000], ['drv_alton', 7200]]) {
    const x = await say({ action: 'sent', driver_id: id, method: 'VENMO', amount_cents: amt });
    eq('  ' + id + ' paid', x.status, 200);
  }
  await deriveObligations(db, { date: '2026-10-22' });
  const open = openTypes();
  eq('DAY_REVIEW is gone for every paid day; 10/21 (hours unknown) is still open', [SAT, SUN, TUE, WED].filter((d) => open.includes('DAY_REVIEW:' + d)), [WED]);
  const needs = await backOfficeNeeds(db, { now: NOW });
  eq('EMPLOYEE_OWED and PAYMENT_NEEDS_VERIFICATION are gone; PAY_HOURS_NEEDED is only Warrick Frobisher’s 10/21',
    [needs.some((n) => n.type === 'EMPLOYEE_OWED'), needs.some((n) => n.type === 'PAYMENT_NEEDS_VERIFICATION'),
      needs.filter((n) => n.type === 'PAY_HOURS_NEEDED').flatMap((n) => n.driver_days.map((x) => x.driver_id + '|' + x.work_date))],
    [false, false, ['drv_warrickf|' + WED]]);
  books = (await call(booksGet, BRAY, '/api/operator/books?from=' + SAT + '&to=' + WED)).body.books;
  eq('the books now: four paid, Warrick Frobisher still needs hours; 3 days closed', [books.pay.map((p) => p.state), books.days.filter((d) => d.closed).length],
    [['PAID', 'PAID', 'PAID', 'PAID', 'NEEDS_HOURS'], 3]);
  const fix = await say({ action: 'hours', rows: [{ date: WED, driver_id: 'drv_warrickf', start: '3:00 PM', end: '6:30 PM' }] });
  const pw = payOf(fix.body.books, 'drv_warrickf');
  eq('once Bray says the times, Warrick gets his text ($56 for 3h30)', [pw.total_cents, pw.text], [5600, 'Hey Warrick, here\'s your pay for Wednesday: $56.\n\nWed 3:00-6:30 = $56']);
}

/* ===================================================================================== PART B: A BONUS IS PAID ONCE */
console.log('\n== PART B: a Google feed bonus for a day whose pay was already sent is paid exactly once ==');
{
  let fseq = 0;
  const feedBonus = (stop, order, driver, reviewer) => {
    fseq += 1;
    ins(raw, 'review_events', { id: 'rvf_' + fseq, source: 'GOOGLE_API', external_id: 'g_' + fseq, reviewer_name: reviewer, normalized_name: reviewer.toLowerCase(), rating: 5,
      review_date: '2026-10-22', review_date_basis: 'REAL', imported_at: '2026-10-22T15:31:00.000Z' });
    ins(raw, 'review_matches', { id: 'rmf_' + fseq, review_event_id: 'rvf_' + fseq, order_id: order, route_stop_id: stop, driver_id: driver, status: 'MATCHED', confidence: 'GOOGLE_SURE',
      created_at: '2026-10-22T15:31:00.000Z', resolved_at: '2026-10-22T15:31:00.000Z' });
    ins(raw, 'driver_bonuses', { id: 'bnf_' + fseq, driver_id: driver, review_match_id: 'rmf_' + fseq, amount_cents: 500, status: 'EARNED', created_at: '2026-10-22T15:31:00.000Z' });
    return 'bnf_' + fseq;
  };
  const tobin = feedBonus('stp_raymond', 'ord_raymond', 'drv_tobin', 'Raymond Willingham');
  const alton = feedBonus('stp_shawn', 'ord_shawn', 'drv_alton', 'Shawn Bansworth');
  const willf = feedBonus('stp_pruitt', 'ord_pruitt', 'drv_warrickf', 'Gale Pruitt');
  let b = (await call(booksGet, BRAY, '/api/operator/books?from=' + SAT + '&to=' + WED)).body.books;
  const t = payOf(b, 'drv_tobin');
  eq('Tobin’s 10/17 was paid; the feed’s later bonus is owed once, on its own line', [t.state, t.total_cents, t.text],
    ['TO_SEND', 500, 'Hey Tobin, here\'s your pay for Saturday: $5.\n\nReview from Mr. Willingham = $5']);
  const owedBefore = (await backOfficeNeeds(db, { now: NOW })).find((n) => n.type === 'EMPLOYEE_OWED');
  eq('  the wage ledger does not carry it, so EMPLOYEE_OWED is not raised for it', owedBefore || null, null);
  const byHand = await say({ action: 'paid_by_hand', driver_id: 'drv_tobin', paid_on: '2026-10-22', method: 'VENMO', scope: 'REVIEWS' });
  eq('"already paid by hand on 10/22" (the review bonus only)', [byHand.status, byHand.body.by_hand && byHand.body.by_hand.bonuses], [200, [tobin]]);
  eq('  the bonus is PAID on 10/22, outside the wage ledger', raw.prepare(`SELECT status, paid_at, compensation_id FROM driver_bonuses WHERE id = ?`).get(tobin),
    { status: 'PAID', paid_at: '2026-10-22', compensation_id: null });
  eq('  and the books stop asking for it', [payOf(byHand.body.books, 'drv_tobin').state, payOf(byHand.body.books, 'drv_tobin').total_cents], ['PAID', 0]);
  eq('  the backfill is kept as BY_HAND', raw.prepare(`SELECT kind, amount_cents, paid_on FROM books_payouts WHERE driver_id = 'drv_tobin' AND kind = 'BY_HAND'`).get(),
    { kind: 'BY_HAND', amount_cents: 500, paid_on: '2026-10-22' });
  /* Tobin drives again: a bonus paid by hand never rides late on his next day. */
  ins(raw, 'routes', { id: 'rte_tobin2', route_date: '2026-11-20', driver_id: 'drv_tobin', status: 'APPROVED', version: 1, load_count: 1, approved_at: TS, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  ins(raw, 'orders', { id: 'ord_t2', customer_name: 'Lee Tolan', canonical_key: 'ord_t2', package: 'JUNIOR', order_status: 'COMPLETED', amount_due_cents: 29500, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', pre_cutover: 0 });
  ins(raw, 'route_stops', { id: 'stp_t2', route_id: 'rte_tobin2', order_id: 'ord_t2', stop_sequence: 1, status: 'COMPLETE', created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  const next = (await dayCloseout(db, '2026-11-20', { now: NOW, include: [] })).drivers.find((d) => d.driver_id === 'drv_tobin');
  eq('  his next day does not count it again', next.review_cents, 0);

  const sent = await say({ action: 'sent', driver_id: 'drv_alton', method: 'ZELLE', amount_cents: 500 });
  eq('Alton’s feed bonus for his paid Sunday: I sent $5', [sent.status, payOf(sent.body.books, 'drv_alton').state], [200, 'PAID']);
  eq('  the bonus is PAID, and HSF’s expense record has it on its delivery day', [raw.prepare(`SELECT status FROM driver_bonuses WHERE id = ?`).get(alton).status,
    raw.prepare(`SELECT amount_cents, category, business_date FROM expenses WHERE source = 'BOOKS'`).all()], ['PAID', [{ amount_cents: 500, category: 'REVIEW_INCENTIVE', business_date: SUN }]]);
  const again = await say({ action: 'sent', driver_id: 'drv_alton', method: 'ZELLE', amount_cents: 500 });
  ok('  sending again pays nothing more', again.status === 200 && again.body.sent && again.body.sent.already === true, again.body);

  b = (await call(booksGet, BRAY, '/api/operator/books?from=' + SAT + '&to=' + WED)).body.books;
  const w = payOf(b, 'drv_warrickf');
  eq('Warrick Frobisher’s unpaid 10/21 carries his feed bonus in the day’s pay', [w.total_cents, w.review_cents], [6100, 500]);
  const ws = await say({ action: 'sent', driver_id: 'drv_warrickf', method: 'VENMO', amount_cents: 6100 });
  eq('  sent: it went into his pay record (stamped) and is PAID', [ws.status, raw.prepare(`SELECT status, compensation_id IS NOT NULL AS stamped FROM driver_bonuses WHERE id = ?`).get(willf)],
    [200, { status: 'PAID', stamped: 1 }]);
  b = ws.body.books;
  eq('  nobody is owed anything in these days now', b.pay.map((p) => [p.full_name, p.state, p.total_cents]),
    [['Alton Hixon', 'PAID', 0], ['Conrad Halvard', 'PAID', 0], ['Gunnar Minton', 'PAID', 0], ['Tobin Grover', 'PAID', 0], ['Warrick Frobisher', 'PAID', 0]]);
  eq('  EMPLOYEE_OWED never counted any of the three twice', (await backOfficeNeeds(db, { now: NOW })).filter((n) => n.type === 'EMPLOYEE_OWED').length, 0);
}

/* ===================================================================================== PART T: TODAY */
console.log('\n== PART T: TODAY shows what needs someone, the books as one card ==');
{
  const s = await booksSummary(db, { today: '2026-10-22' });
  eq('the books summary once everything is paid and closed: nothing open', [s.days, s.owed_cents, s.drivers], [0, 0, 0]);
  eq('  the card title', booksCardTitle({ days: 1, owed_cents: 5600, drivers: 1, hours_missing: 0 }), 'Books to close: 1 day, $56 owed to 1 driver');
  eq('  several days read in the plural', booksCardTitle({ days: 4, owed_cents: 41200, drivers: 3, hours_missing: 1 }), 'Books to close: 4 days, $412+ owed to 3 drivers');
  eq('  with nothing added up yet because hours are missing, it says so (never "$0 owed")', booksCardTitle({ days: 2, owed_cents: 0, drivers: 2, hours_missing: 2 }), 'Books to close: 2 days, hours needed for 2 drivers');
  eq('  and before the amounts are worked out, only what is known', booksCardTitle({ days: 3, owed_cents: null, drivers: null }), 'Books to close: 3 days');
  eq('  it is Bray’s card', ownerOf({ type: 'BOOKS_TO_CLOSE' }).owner, 'BRAY');

  const mk = (n) => n.map(([type, extra]) => ({ severity: 'WARN', type, title: type, ...(extra || {}) }));
  const needs = mk([
    ['OBLIGATION_DAY_REVIEW', { obligation_type: 'DAY_REVIEW', entity_id: '2026-10-11' }],
    ['OBLIGATION_DAY_REVIEW', { obligation_type: 'DAY_REVIEW', entity_id: WED }],
    ['EMPLOYEE_OWED'], ['PAY_HOURS_NEEDED', { days: [WED] }], ['PAYMENT_NEEDS_VERIFICATION'],
    ['TIP_LOOKS_WRONG', { work_date: '2026-10-13' }],
    ['OBLIGATION_MATCH_REVIEWER', { obligation_type: 'MATCH_REVIEWER', queue_count: 164, severity: 'INFO' }],
    ['OBLIGATION_DRIVER_OUTREACH', { obligation_type: 'DRIVER_OUTREACH', entity_id: '2026-10-24', severity: 'HARD' }],
    ['OBLIGATION_DRIVER_OUTREACH', { obligation_type: 'DRIVER_OUTREACH', entity_id: '2026-10-25', severity: 'HARD' }],
    ...Array.from({ length: 14 }, (_, i) => ['OBLIGATION_ORDER_INTAKE_CHECK', { obligation_type: 'ORDER_INTAKE_CHECK', entity_id: 'ord_' + i }]),
    ['ROUTE_NOT_STARTED', { urgent: true }]
  ]);
  const summary = { days: 2, dates: ['2026-10-11', WED], from: '2026-10-11', to: WED, owed_cents: 41200, drivers: 3, hours_missing: 1 };
  const out = presentToday(needs, { today: '2026-10-22', summary, reviewsVisible: false, shortDays: new Set(['2026-10-25']) });
  eq('the six back-office cards about the open days fold into the books card', needs.filter((n) => n.folded_under === 'BOOKS').map((n) => n.type),
    ['OBLIGATION_DAY_REVIEW', 'OBLIGATION_DAY_REVIEW', 'EMPLOYEE_OWED', 'PAY_HOURS_NEEDED', 'PAYMENT_NEEDS_VERIFICATION', 'TIP_LOOKS_WRONG']);
  eq('  one card says it all, and opens CLOSE THE BOOKS', [out.booksCard.type, out.booksCard.title, out.booksCard.card_action, out.booksCard.folded_count],
    ['BOOKS_TO_CLOSE', 'Books to close: 2 days, $412+ owed to 3 drivers', 'books-open', 6]);
  eq('  and carries them inside it, so a forty-card cap can never leave one unreachable', out.booksCard.inside.map((n) => n.type),
    ['OBLIGATION_DAY_REVIEW', 'OBLIGATION_DAY_REVIEW', 'EMPLOYEE_OWED', 'PAY_HOURS_NEEDED', 'PAYMENT_NEEDS_VERIFICATION', 'TIP_LOOKS_WRONG']);
  eq('review matching is on its own screen while the feed is off and nothing is recent; the staffed Saturday’s group text too',
    needs.filter((n) => n.folded_under === 'ELSEWHERE').map((n) => n.type + ':' + (n.entity_id || n.lives_on)), ['OBLIGATION_MATCH_REVIEWER:reviews', 'OBLIGATION_DRIVER_OUTREACH:2026-10-24']);
  ok('  the short Sunday keeps its group-text card', !needs.find((n) => n.entity_id === '2026-10-25').folded_under);
  const visible = needs.filter((n) => !n.folded_under && !n.urgent && n.severity !== 'INFO');
  eq('at most ' + TODAY_LIMIT + ' on TODAY (the books card counts as one); the rest wait, in order, not lost',
    [visible.length + 1, needs.filter((n) => n.folded_under === 'LATER').length, out.folded], [TODAY_LIMIT, 6, { BOOKS: 6, ELSEWHERE: 2, LATER: 6 }]);
  ok('  an urgent card is never folded', !needs.find((n) => n.type === 'ROUTE_NOT_STARTED').folded_under);
  eq('  a books card standing for WARN cards only is a WARN', out.booksCard.severity, 'WARN');
  /* release-k-1 gate: TODAY puts the card where its first folded card was, and the list is worst-first. */
  const hardDay = mk([['OBLIGATION_DAY_REVIEW', { obligation_type: 'DAY_REVIEW', entity_id: WED, severity: 'HARD' }], ['EMPLOYEE_OWED']]);
  eq('  and one that folds a HARD day review is HARD, so it never sorts a routine card above an urgent one',
    presentToday(hardDay, { today: '2026-10-22', summary }).booksCard.severity, 'HARD');
  const shown = presentToday(mk([['OBLIGATION_MATCH_REVIEWER', { obligation_type: 'MATCH_REVIEWER' }]]), { today: '2026-10-22', reviewsVisible: true });
  eq('  with the feed connected (or a recent review to match) review matching stays', shown.folded.ELSEWHERE, 0);
}

/* ===================================================================================== PART C: THE CREW TEXT */
console.log('\n== PART C: the rough plan for the crew ==');
{
  const TODAY = '2026-10-21', THU = '2026-10-22', FRI = '2026-10-23', SAT2 = '2026-10-24', SUN2 = '2026-10-25', SAT3 = '2026-10-31', SUN3 = '2026-11-01';
  /* Warrick Chalmers and Lowell have delivered before; Reed never has (he rides with Lyle). */
  for (const [drv, k] of [['drv_warrickc', 'p1'], ['drv_lowell', 'p2']]) {
    ins(raw, 'routes', { id: 'cr_prev_' + k, route_date: '2026-10-10', driver_id: drv, status: 'APPROVED', version: 1, load_count: 1, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
    ins(raw, 'orders', { id: 'cr_po_' + k, customer_name: 'Prev ' + k, canonical_key: 'cr_po_' + k, package: 'JUNIOR', order_status: 'COMPLETED', amount_due_cents: 29500, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', pre_cutover: 0 });
    ins(raw, 'route_stops', { id: 'cr_ps_' + k, route_id: 'cr_prev_' + k, order_id: 'cr_po_' + k, stop_sequence: 1, status: 'COMPLETE', created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  }
  const r = (id, date, driver, status) => ins(raw, 'routes', { id, route_date: date, driver_id: driver, status, version: 1, load_count: 1, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  r('cr_1', THU, 'drv_warrickc', 'APPROVED'); r('cr_2', FRI, 'drv_conrad', 'APPROVED'); r('cr_3', SAT2, 'drv_lowell', 'APPROVED');
  r('cr_4', SUN2, 'drv_warrickc', 'APPROVED');
  let aseq = 0;
  const ans = (driver, date, response) => ins(raw, 'driver_availability', { id: 'av_' + (++aseq), driver_id: driver, delivery_date: date, response, created_at: TS, updated_at: TS });
  ans('drv_reed', SUN2, 'YES'); ans('drv_warrickk', SUN2, 'NO');
  /* Colby: out until January, NO on every weekend day. */
  for (let d = Date.parse(THU + 'T12:00:00Z'); d <= Date.parse('2026-11-15T12:00:00Z'); d += 86400000) {
    const iso = new Date(d).toISOString().slice(0, 10), w = new Date(d).getUTCDay();
    if (w === 0 || w === 6) ans('drv_colby', iso, 'NO');
  }
  const o = (id, date) => ins(raw, 'orders', { id, customer_name: 'Crew ' + id, canonical_key: id, package: 'JUNIOR', order_status: 'SCHEDULED', requested_date: date,
    amount_due_cents: 29500, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', pre_cutover: 0 });
  for (let i = 0; i < 7; i++) o('cro_s' + i, SAT3);
  for (let i = 0; i < 2; i++) o('cro_u' + i, SUN3);
  const c = await crewWeek(db, { today: TODAY });
  eq('the owner’s words, from routes and recorded YES answers only', c.text,
    'Hey guys, here\'s the rough plan for the next week or so. All of this is subject to change, so if anything doesn\'t work for you or you need something, let me know now.\n\n' +
    'Thursday: Warrick Chalmers\n\nFriday: Conrad Halvard\n\nSaturday: Lowell Hargrove\n\nSunday: Warrick Chalmers and Reed Thomson (riding with the operator)\n\n' +
    'Next weekend (Oct 31 and Nov 1): we\'ll have deliveries, mostly Saturday. Everyone, let me know which days and times you\'re free.\n\n' +
    'Exact times and stops will be in the app the night before. Thanks guys!');
  ok('  Reed rides with Lyle: he has never completed a delivery before that day', /Reed Thomson \(riding with the operator\)/.test(c.text));
  ok('  Warrick Cleland said no for Sunday and is not listed for it', !/Sunday:.*Warrick Cleland/.test(c.text));
  ok('  Colby (out) is never listed and never a recipient', !/Colby/.test(c.text) && !c.recipients.includes('Colby Bodkin'), c.recipients);
  eq('  he is named as left out, with why', c.left_out.map((x) => x.name), ['Colby Bodkin']);
  ok('  the recipients are full names: everyone listed first, then everyone else (the text asks everyone)',
    c.recipients.slice(0, 4).join() === 'Warrick Chalmers,Conrad Halvard,Lowell Hargrove,Reed Thomson' && c.recipients.includes('Warrick Cleland') && c.recipients.includes('Warrick Frobisher'), c.recipients);
  eq('  a day with only a draft route reads (planned)', crewWeekWords({ today: TODAY, days: [{ date: THU, crew: [{ name: 'Warrick Chalmers' }], approved: false, deliveries: 1 }] }).split('\n\n')[1],
    'Thursday (planned): Warrick Chalmers');
  const api = await call(crewGet, BRAY, '/api/operator/crew-week?today=' + TODAY);
  eq('  GET /operator/crew-week answers the same', [api.status, api.body.crew.text === c.text], [200, true]);
  ok('  no em dash', !DASH.test(c.text));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
