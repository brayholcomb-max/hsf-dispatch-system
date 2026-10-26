/* THE DAY CLOSE-OUT, ON THE OWNER'S REAL 10/10 (operator-release-b-3, Operator 5.0H.120.4; owner 2026-10-12).
 *
 * "Notice how I needed that specific information from you to pay the guys. That's how I want the payment feature to be on the
 * app. Here's how much cash we got, here's when they started, here's when they ended... Here are the reviews that we got."
 *
 * The acceptance fixture is the owner's own Saturday 10/10 and Sunday 10/11 with made-up names:
 *
 *   Silas   told 7:00 AM, ended 2:44 PM  -> 7h44m x $16 = $123.73 labor, one $5 review (Mansworth), $5 tip HSF held
 *                                          (he kept $40 of the $45 Mansworth tip)                          -> $133.73
 *   Warrick   told 8:00 AM, ended 5:42 PM  -> 9h42m x $16 = $155.20 labor, three $5 reviews (one found by Bray from a name Google
 *          shows differently), a $10 Sophomore referral delivered BEFORE the rule (Bray grants it), $5 tip HSF held, and Sunday
 *          10/11 two hours = $32                                                                         -> $217.20
 *   expense lines  "10/10 - $278.93 (delivery labor), $20.00 (review incentive), $10.00 (referral bonus)" and "10/11 - $32.00 (delivery labor)"
 *
 * Everything runs against the real schema in memory (every migration, trigger and unique index). No server.
 *
 *   node tests/backend/day-closeout-1010.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { useTimes, dayCloseout, setToldStart, setOfficialEnd, payDriver, closeOutDay, expenseLine, driverText, textMoney } from '../../functions/_lib/day-closeout.mjs';
import { recordHandover, pendingHandovers } from '../../functions/_lib/cash-handover.mjs';
import { pasteReviews, parseGoogleReviews, parseReviewDate, resolveReviewMatch, unresolvedReviews, purgeReviewText, deferReviewMatch, rejectReviewMatch } from '../../functions/_lib/review-paste.mjs';
import { grantReferral, revokeReferral } from '../../functions/_lib/referral-bonus.mjs';
import { dayMoney } from '../../functions/_lib/day-money.mjs';
import { daySettlement } from '../../functions/_lib/day-review.mjs';
import { revenueTotals } from '../../functions/_lib/revenue.mjs';
import { deriveWorkFromDayClose, recordDerivedWork, releasePayForRoute, backOfficeNeeds } from '../../functions/_lib/back-office.mjs';
import { ownerOf, mine } from '../../functions/_lib/task-ownership.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { onRequestGet as closeoutGet, onRequestPost as closeoutPost } from '../../functions/api/operator/day-closeout.js';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + (got !== undefined ? '  got=' + JSON.stringify(got).slice(0, 700) : '')); }
};
const eq = (what, a, b) => ok(what + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

const SAT = '2026-10-10', SUN = '2026-10-11';
const NOW = Date.parse('2026-10-12T14:00:00.000Z');            // Monday 10 AM in Georgia
const TS = SAT + 'T22:00:00.000Z';
const { raw, db } = freshDb();
let seq = 0;
const newId = (p) => p + '_c' + (++seq);
const z = (date, hhmm) => date + 'T' + hhmm + ':00.000Z';        // 10/10 is EDT: 7:00 AM Georgia = 11:00Z

ins(raw, 'standards_revisions', { id: 'std_c', rev: 1, active: 1, created_at: TS, created_by: 't', note: 'fixture',
  packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
  dump_discount_bp: 250, driver_hourly_cents: 1600 });
for (const [id, name] of [['drv_silas', 'Silas Maddox'], ['drv_warrick', 'Warrick Chalmers']]) {
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
}

/* A delivery: order, items, stop, payment, completion event, and (for cash) the custody row the phone writes. */
const STOPS = [
  /* Mansworth paid $300 by Zelle for a $295 load: the extra $5 reached HSF as a tip; the driver also took $40 in cash (a $45 tip in all) */
  { key: 'mansworth', driver: 'drv_silas', name: 'Pat Mansworth', pkg: 'JUNIOR', due: 29500, method: 'ZELLE', paid: 30000, tip: 4500, held: 500, recon: 'RECONCILED', done: '12:30' },
  { key: 'pellham', driver: 'drv_silas', name: 'Dana Pellham', pkg: 'SOPHOMORE', due: 10900, method: 'CASH', paid: 10900, done: '14:10' },
  { key: 'quigley', driver: 'drv_silas', name: 'Ro Quigley', pkg: 'JUNIOR', due: 29500, method: 'CASH', paid: 29500, done: '16:00' },
  { key: 'hendricks', driver: 'drv_warrick', name: 'Mo Hendricks', pkg: 'SOPHOMORE', due: 10900, method: 'ZELLE', paid: 11400, tip: 500, held: 500, recon: 'RECONCILED', done: '13:15', referredBy: 'drv_warrick' },
  { key: 'lee', driver: 'drv_warrick', name: 'Amy Lee', pkg: 'JUNIOR', due: 29500, method: 'VENMO', paid: 29500, recon: 'RECONCILED', done: '15:00' },
  { key: 'hillingham', driver: 'drv_warrick', name: 'Kathryn Hillingham', pkg: 'FRESHMAN', due: 3900, method: 'CASH', paid: 3900, done: '18:30' },
  { key: 'ostrander', driver: 'drv_warrick', name: 'Jo Ostrander', pkg: 'SOPHOMORE', due: 10900, method: 'CASH', paid: 10900, done: '20:15' }
];
const ROUTE = { drv_silas: { id: 'rte_silas', depart: z(SAT, '12:00'), close: z(SAT, '18:44') }, drv_warrick: { id: 'rte_warrick', depart: z(SAT, '13:00'), close: z(SAT, '21:51') } };
for (const [driver, r] of Object.entries(ROUTE)) {
  ins(raw, 'routes', { id: r.id, route_date: SAT, driver_id: driver, status: 'APPROVED', version: 1, load_count: 1, approved_at: TS, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  ins(raw, 'route_departures', { id: 'dep_' + driver, route_id: r.id, driver_id: driver, delivery_date: SAT, departed_at: r.depart, created_at: r.depart, updated_at: r.depart });
  ins(raw, 'route_day_close', { route_id: r.id, driver_id: driver, delivery_date: SAT, return_kind: 'BARN', return_at: r.close, closed_at: r.close, received_at: r.close,
    closed_by: driver, recorded_late: 0, stops_total: 4, stops_settled: 4, money_handoff: 'DONE', created_at: r.close });
}
for (const [i, s] of STOPS.entries()) {
  const oid = 'ord_' + s.key, sid = 'stp_' + s.key;
  ins(raw, 'orders', { id: oid, customer_name: s.name, canonical_key: oid, package: s.pkg, service: 'STACKED', order_status: 'COMPLETED', amount_due_cents: s.due,
    created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', pre_cutover: 0, preferred_driver_id: s.referredBy || null });
  ins(raw, 'order_items', { id: 'oi_' + s.key, order_id: oid, package: s.pkg, quantity: 1, seq: 1, created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: sid, route_id: ROUTE[s.driver].id, order_id: oid, stop_sequence: i + 1, status: 'COMPLETE', created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  ins(raw, 'completion_events', { event_id: 'ce_' + s.key, route_stop_id: sid, event_type: 'COMPLETE', client_created_at: z(SAT, s.done), server_received_at: z(SAT, s.done) });
  ins(raw, 'payment_status', { route_stop_id: sid, method: s.method, verified_amount_cents: s.paid, tip_cents: s.tip || 0,
    reconciliation_status: s.recon || 'PENDING', custody_state: s.method === 'CASH' ? 'WITH_DRIVER' : null, updated_at: TS });
  ins(raw, 'revenue_entries', { id: 'rev_' + s.key, occurred_date: SAT, amount_cents: s.due, received_cents: s.recon ? Math.min(s.paid, s.due) : 0, status: s.recon ? 'RECEIVED' : 'AWAITING_CONFIRMATION',
    payment_method: s.method, order_id: oid, route_stop_id: sid, driver_id: s.driver, source_type: 'APP_DELIVERY', source_key: 'HSF-ORDER-' + oid,
    tip_cents: s.held || null, data_mode: 'PRODUCTION', created_by: 'SYSTEM', created_at: TS, updated_at: TS });
  if (s.method === 'CASH') {
    ins(raw, 'cash_custody', { id: 'csh_' + s.key, amount_cents: s.paid, expected_cents: s.due, amount_source: 'VERIFIED', instrument: 'CASH', route_stop_id: sid, order_id: oid,
      held_by_kind: 'DRIVER', held_by_driver_id: s.driver, source: 'APP_DERIVED', status: 'OPEN', data_mode: 'PRODUCTION', entered_by: 'DRIVER_PAYMENT', created_at: TS, updated_at: TS });
  }
}
/* the group text Bray sent: where "told start" comes from */
ins(raw, 'day_packets', { id: 'pk1', delivery_date: SAT, kind: 'DRIVER_GROUP', plan_version: 1, fingerprint: 'fp1', text: 'x', generated_at: TS, status: 'SENT', sent_at: TS, sent_by: 'bray',
  sent_text: 'Drivers, Sat Oct 10.\nSilas: at the barn 7:00 AM, out 8:00 AM.\nWarrick: at the barn 8:00 AM, out 9:00 AM.', data_mode: 'PRODUCTION' });
/* Sunday: Warrick worked two hours (Bray typed them), pay record worked out */
ins(raw, 'employee_work', { id: 'wrk_sun', driver_id: 'drv_warrick', work_date: SUN, minutes: 120, source: 'MANUAL_CONFIRMED', evidence: 'STATED', status: 'RECORDED', data_mode: 'PRODUCTION',
  entered_by: 'BRAY', created_at: z(SUN, '23:00'), updated_at: z(SUN, '23:00') });
ins(raw, 'employee_compensation', { id: 'cmp_sun', driver_id: 'drv_warrick', work_id: 'wrk_sun', work_date: SUN, minutes: 120, hourly_cents: 1600, base_cents: 3200, bonus_cents: 0,
  adjustment_cents: 0, owed_cents: 3200, payment_status: 'OWED', source: 'MANUAL_CONFIRMED', status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'BRAY',
  created_at: z(SUN, '23:00'), updated_at: z(SUN, '23:00') });

const silas = (c) => c.drivers.find((d) => d.driver_id === 'drv_silas');
const will = (c) => c.drivers.find((d) => d.driver_id === 'drv_warrick');

/* ===================================================================================== CUSTOMERS */
console.log('\n== CUSTOMERS: in delivery order, what they ordered, owed, paid, how, tip, who holds the cash ==');
let co = await dayCloseout(db, SAT, { now: NOW });
{
  eq('seven customers, in the order they were delivered', co.customers.rows.map((c) => c.name),
    ['Pat Mansworth', 'Mo Hendricks', 'Dana Pellham', 'Amy Lee', 'Ro Quigley', 'Kathryn Hillingham', 'Jo Ostrander']);
  const m = co.customers.rows[0];
  eq('Mansworth: order, due, received (the price, not the tip), how, tip, no cash to hold', [m.order, m.due_cents, m.received_cents, m.how.map((h) => h.words), m.tip_cents, m.cash_holder],
    ['Junior, stacked', 29500, 29500, ['Zelle'], 4500, null]);
  eq('Venmo and Zelle read by name', co.customers.rows.filter((c) => c.method === 'VENMO' || c.method === 'ZELLE').map((c) => c.how[0].words), ['Zelle', 'Zelle', 'Venmo']);
  eq('cash customers show who holds the cash: the driver, until Lyle has it',
    co.customers.rows.filter((c) => c.method === 'CASH').map((c) => [c.name, c.cash_holder]), [['Dana Pellham', 'Silas'], ['Ro Quigley', 'Silas'], ['Kathryn Hillingham', 'Warrick'], ['Jo Ostrander', 'Warrick']]);
  eq('revenue is what customers paid for the wood, tips are not in it',
    [co.customers.revenue_cents, co.customers.tips_cents], [29500 + 10900 + 29500 + 10900 + 29500 + 3900 + 10900, 5000]);
  eq('cash with Lyle is nothing yet', co.customers.cash_with_lyle_cents, 0);
}

/* ===================================================================================== CASH */
console.log('\n== CASH: collected at the door, tips kept, handed to Lyle; mismatches plain ==');
{
  const cs = co.cash.drivers.find((c) => c.driver_id === 'drv_silas');
  eq('Silas collected $404 in cash, kept $40 of the $45 tip in cash, nothing confirmed yet', [cs.collected_cents, cs.tips_cash_kept_cents, cs.handed_cents, cs.state], [10900 + 29500, 4000, null, 'WAITING']);
  const cards = await pendingHandovers(db, { today: '2026-10-12' });
  eq('Lyle gets one card per driver who is back with cash unconfirmed', cards.map((c) => [c.driver_name.split(' ')[0], c.expected_cents]).sort(), [['Silas', 40400], ['Warrick', 14800]]);
  ok('  and the close is held for it', co.checks.some((c) => c.kind === 'CASH_NOT_CONFIRMED' && c.driver_id === 'drv_silas'), co.checks);

  const jt = await recordHandover(db, { date: SAT, driverId: 'drv_silas', by: 'OPERATOR', source: 'LYLE_TAP', writeKey: 'lyle-tap-silas-1' });
  ok('Lyle taps CONFIRM: it takes the expected amount and the ledger follows', jt.ok && jt.matches && jt.amount_cents === 40400 && jt.counted.every((c) => c.verified), jt);
  eq('  the custody rows left Silas for the house', raw.prepare(`SELECT route_stop_id, held_by_kind, status FROM cash_custody WHERE held_by_kind = 'OWNER' ORDER BY route_stop_id`).all(),
    [{ route_stop_id: 'stp_pellham', held_by_kind: 'OWNER', status: 'OPEN' }, { route_stop_id: 'stp_quigley', held_by_kind: 'OWNER', status: 'OPEN' }]);
  const again = await recordHandover(db, { date: SAT, driverId: 'drv_silas', by: 'OPERATOR', source: 'LYLE_TAP', writeKey: 'lyle-tap-silas-1' });
  ok('  tapping twice is one handover', again.already && raw.prepare(`SELECT COUNT(*) AS n FROM driver_cash_handovers WHERE driver_id = 'drv_silas'`).get().n === 1, again);
  eq('  and his card is gone', (await pendingHandovers(db, { today: '2026-10-12' })).map((c) => c.driver_name.split(' ')[0]), ['Warrick']);

  const short = await recordHandover(db, { date: SAT, driverId: 'drv_warrick', amountCents: 14000, by: 'BRAY', source: 'BRAY_ENTRY' });
  ok('Bray enters $140 for Warrick, who collected $148: recorded, ledger untouched, short $8', short.ok && !short.matches && short.short_cents === 800 && short.counted.length === 0, short);
  co = await dayCloseout(db, SAT, { now: NOW });
  const cw = co.cash.drivers.find((c) => c.driver_id === 'drv_warrick');
  eq('  the mismatch is shown plainly', [cw.state, cw.short_cents, cw.over_cents], ['MISMATCH', 800, 0]);
  ok('  and it holds the close', co.checks.some((c) => c.kind === 'CASH_MISMATCH' && /\$8\.00 short/.test(c.text)), co.checks.map((c) => c.text));
  const fix = await recordHandover(db, { date: SAT, driverId: 'drv_warrick', amountCents: 14800, by: 'BRAY', source: 'BRAY_ENTRY' });
  ok('DIFFERENT AMOUNT corrects it ($148): the old row is kept, superseded', fix.ok && fix.matches &&
    raw.prepare(`SELECT status, COUNT(*) AS n FROM driver_cash_handovers WHERE driver_id = 'drv_warrick' GROUP BY status ORDER BY status`).all().map((r) => r.status + r.n).join() === 'RECORDED1,SUPERSEDED1', fix);
  co = await dayCloseout(db, SAT, { now: NOW });
  eq('cash with Lyle: $404 + $148', co.cash.with_lyle_cents, 40400 + 14800);
  eq('  and the customers screen says so', [co.customers.cash_with_lyle_cents, co.customers.rows.filter((c) => c.method === 'CASH').map((c) => c.cash_holder)], [40400 + 14800, ['Lyle', 'Lyle', 'Lyle', 'Lyle']]);
  eq('  both drivers confirmed', co.cash.drivers.map((c) => c.state), ['CONFIRMED', 'CONFIRMED']);
  const mon = await dayMoney(db, SAT);
  eq('  MONEY agrees: no cash still with a driver', mon.closeout.cash_with_driver.deliveries, 0);
}

/* ===================================================================================== DRIVERS: HOURS */
console.log('\n== DRIVERS: told start, the end the app proposes and Bray confirms or changes, hours x $16 ==');
{
  const s = silas(co), w = will(co);
  eq('Silas was told 7:00 AM (the group text Bray sent)', [s.start_clock, s.start_source], ['7:00 AM', 'DRIVER_GROUP_TEXT']);
  eq('  and the app proposes the end he finished: 2:44 PM, not yet confirmed', [s.proposed_end_clock, s.end_confirmed], ['2:44 PM', false]);
  ok('  an unconfirmed end holds the close', co.checks.some((c) => c.kind === 'END_NOT_CONFIRMED' && c.driver_id === 'drv_silas'), co.checks.map((c) => c.text));
  eq('  the labor already reads as proposed: 7h44m x $16', [s.minutes, s.labor_cents], [464, 12373]);
  /* ops-fixes-1: his finish tap came 2 h 44 min after his last door (12:00 PM here), so it is never confirmed blind; Bray picks
     the tap, as he really paid it. */
  const blind = await setOfficialEnd(db, { date: SAT, driverId: 'drv_silas', mode: 'CONFIRM', by: 'BRAY' });
  ok('a finish tap long after his last door is not confirmed blind', !blind.ok && blind.code === 'END_PICK_REQUIRED', blind);
  const e1 = await setOfficialEnd(db, { date: SAT, driverId: 'drv_silas', mode: 'PICK', pick: 'TAP', by: 'BRAY' });
  ok('Bray picks Silas’s finish tap', e1.ok && e1.basis === 'CONFIRMED_PROPOSED', e1);
  eq('Warrick was told 8:00 AM; his finish tap said 5:51 PM', [w.start_clock, w.proposed_end_clock], ['8:00 AM', '5:51 PM']);
  const bad = await setOfficialEnd(db, { date: SAT, driverId: 'drv_warrick', mode: 'CHANGE', clock: 'soon', by: 'BRAY' });
  ok('a time that is not a time is refused', !bad.ok && bad.code === 'BAD_TIME', bad);
  const e2 = await setOfficialEnd(db, { date: SAT, driverId: 'drv_warrick', mode: 'CHANGE', clock: '5:42 PM', by: 'BRAY' });
  ok('Bray CHANGES Warrick’s end to 5:42 PM', e2.ok && e2.basis === 'CHANGED', e2);
  co = await dayCloseout(db, SAT, { now: NOW });
  eq('Silas: 7:00 AM to 2:44 PM = 7h44m = $123.73', [silas(co).start_clock, silas(co).end_clock, silas(co).minutes, silas(co).labor_cents], ['7:00 AM', '2:44 PM', 464, 12373]);
  eq('Warrick: 8:00 AM to 5:42 PM = 9h42m = $155.20', [will(co).start_clock, will(co).end_clock, will(co).minutes, will(co).labor_cents], ['8:00 AM', '5:42 PM', 582, 15520]);
  eq('the official end is stored with what the app proposed', raw.prepare(`SELECT end_basis, end_proposed_at FROM day_closeout_drivers WHERE driver_id = 'drv_warrick'`).get(), { end_basis: 'CHANGED', end_proposed_at: z(SAT, '21:51') });
  const ed = await setToldStart(db, { date: SAT, driverId: 'drv_warrick', clock: '8:30 AM', by: 'BRAY' });
  co = await dayCloseout(db, SAT, { now: NOW });
  eq('Bray edits the told start: 8:30 AM, 9h12m = $147.20', [will(co).start_clock, will(co).start_source, will(co).minutes, will(co).labor_cents], ['8:30 AM', 'EDITED', 552, 14720]);
  const money = await dayMoney(db, SAT);
  eq('  the money screen reads the same start and end (one answer)', money.drivers.find((d) => d.driver_id === 'drv_warrick').paid_minutes, 552);
  await setToldStart(db, { date: SAT, driverId: 'drv_warrick', clock: null, by: 'BRAY' });
  co = await dayCloseout(db, SAT, { now: NOW });
  eq('  clearing the edit goes back to the text he was sent', [will(co).start_clock, will(co).minutes], ['8:00 AM', 582]);
}

/* ===================================================================================== REVIEWS */
console.log('\n== REVIEWS: paste Google’s list, match, one tap, unmatched stay open, never twice ==');
const PASTE = `Pat Mansworth
5 stars
Yesterday
Great guys, stacked it perfectly.
Response from the owner
1 day ago
Thank you Pat!
Mo Hendricks
star
star
star
star
star
21 hours ago
Fast and friendly.
Amy Lee
Local Guide · 3 reviews
★★★★★ 2 days ago
Great wood.
Kathryn Morland
5 stars
Yesterday
Wonderful service
Dana Pellham
4 stars
2 days ago
Good, a little late.`;
{
  const p = parseGoogleReviews(PASTE, { now: NOW });
  eq('five reviews parsed, the owner’s reply ignored', p.reviews.map((r) => [r.reviewer_name, r.rating]),
    [['Pat Mansworth', 5], ['Mo Hendricks', 5], ['Amy Lee', 5], ['Kathryn Morland', 5], ['Dana Pellham', 4]]);
  eq('  "Yesterday" and "21 hours ago" become dates against the paste time', p.reviews.slice(0, 2).map((r) => r.date), [SUN, SUN]);
  ok('  the owner’s reply text is nowhere', !p.reviews.some((r) => /Thank you Pat/.test(r.text)), p.reviews);
  eq('  dates in words', [parseReviewDate('a week ago', NOW).date, parseReviewDate('3 days ago', NOW).date, parseReviewDate('Oct 3, 2026', NOW).date], ['2026-10-05', '2026-10-09', '2026-10-03']);

  const r1 = await pasteReviews(db, PASTE, { by: 'BRAY', now: NOW });
  eq('pasted: 5 found, 3 confident, 1 possible (the 4-star Pellham is confident but pays nothing), 1 unmatched',
    [r1.found, r1.added, r1.confident, r1.possible, r1.unmatched], [5, 5, 4, 0, 1]);
  eq('  $5 bonuses were made for the three five-star confident matches only', r1.bonuses, 3);
  const open = await unresolvedReviews(db, { now: NOW });
  eq('Kathryn Morland goes to "Couldn’t match, review later"', open.map((o) => [o.reviewer_name, o.kind]), [['Kathryn Morland', 'UNMATCHED']]);
  ok('  with the delivered customers to pick from, same first name first', open[0].choices[0].customer_name === 'Kathryn Hillingham', open[0].choices.map((c) => c.customer_name));
  co = await dayCloseout(db, SAT, { now: NOW });
  ok('  the open review holds the close', co.checks.some((c) => c.kind === 'UNMATCHED_REVIEW'), co.checks.map((c) => c.text));
  eq('Silas’s review incentive: Mansworth $5; Warrick’s: Hendricks + Lee = $10 so far', [silas(co).review_cents, will(co).review_cents], [500, 1000]);

  const again = await pasteReviews(db, PASTE.replace('Yesterday', '2 days ago'), { by: 'BRAY', now: NOW + 86400000 });
  ok('pasting the same list again (the dates have moved) adds nothing and pays nothing twice', again.added === 0 && again.known === 5 && raw.prepare(`SELECT COUNT(*) AS n FROM driver_bonuses`).get().n === 3, again);

  const pick = await resolveReviewMatch(db, open[0].match_id, { routeStopId: open[0].choices[0].route_stop_id, by: 'BRAY', now: new Date(NOW).toISOString() });
  ok('Bray picks Kathryn Hillingham for Kathryn Morland: matched, and her driver earns the $5', pick.ok && pick.bonus_created && pick.driver_id === 'drv_warrick', pick);
  const pick2 = await resolveReviewMatch(db, open[0].match_id, { routeStopId: open[0].choices[0].route_stop_id, by: 'BRAY', now: new Date(NOW).toISOString() });
  ok('  doing it twice is still one bonus', !pick2.bonus_created && raw.prepare(`SELECT COUNT(*) AS n FROM driver_bonuses`).get().n === 4, pick2);
  eq('  the open list is empty', (await unresolvedReviews(db, { now: NOW })).length, 0);
  co = await dayCloseout(db, SAT, { now: NOW });
  eq('Warrick’s review incentive: three reviews, $15, named', [will(co).review_cents, will(co).review_names.sort()], [1500, ['Hendricks', 'Hillingham', 'Lee']]);
  eq('Silas’s: Mansworth', [silas(co).review_cents, silas(co).review_names], [500, ['Mansworth']]);
  eq('the stored review keeps the match and the rating; the words are kept for 30 days', raw.prepare(`SELECT rating, review_text IS NOT NULL AS has_text FROM review_events WHERE reviewer_name = 'Pat Mansworth'`).get(), { rating: 5, has_text: 1 });
  const purged = await purgeReviewText(db, { now: NOW + 31 * 86400000 });
  eq('thirty-one days later the words are erased and the name, rating and match stay', [purged, raw.prepare(`SELECT COUNT(*) AS n FROM review_events WHERE review_text IS NOT NULL`).get().n,
    raw.prepare(`SELECT COUNT(*) AS n FROM review_matches WHERE status = 'MATCHED'`).get().n], [5, 0, 5]);
}

/* ===================================================================================== REFERRAL */
console.log('\n== REFERRALS: Junior $30 / Sophomore $10 / Freshman $4 / Senior $100; before 10/11 only if Bray says pay it ==');
{
  const w0 = will(co);
  const item = w0.referral_items.find((r) => r.customer_name === 'Mo Hendricks');
  ok('Warrick’s Sophomore referral (delivered 10/10, before the rule) is listed, worth $10, not paid yet, with a toggle', item && item.cents === 1000 && item.pre_rule && !item.counts && item.can_toggle, w0.referral_items);
  eq('  so it adds nothing', w0.referral_cents, 0);
  const g = await grantReferral(db, 'ord_hendricks', { by: 'BRAY' });
  ok('Bray turns on "pay this referral"', g.ok && g.granted && g.cents === 1000, g);
  const g2 = await grantReferral(db, 'ord_hendricks', { by: 'BRAY' });
  ok('  turning it on twice is one bonus', g2.already && raw.prepare(`SELECT COUNT(*) AS n FROM driver_referral_bonuses`).get().n === 1, g2);
  co = await dayCloseout(db, SAT, { now: NOW });
  eq('  Warrick’s referral bonus: $10, named', [will(co).referral_cents, will(co).referral_names], [1000, ['Hendricks']]);
  const rv = await revokeReferral(db, 'ord_hendricks');
  co = await dayCloseout(db, SAT, { now: NOW });
  ok('  turning it off takes it back (nothing was deleted)', rv.revoked && will(co).referral_cents === 0 && raw.prepare(`SELECT status FROM driver_referral_bonuses`).get().status === 'VOID', rv);
  await grantReferral(db, 'ord_hendricks', { by: 'BRAY' });
  co = await dayCloseout(db, SAT, { now: NOW });
  eq('  and on again', will(co).referral_cents, 1000);
}

/* ===================================================================================== TIPS + TEXT */
console.log('\n== TIPS and the finished text ==');
{
  const s = silas(co), w = will(co);
  eq('Silas: tip $45 recorded, HSF holds $5 (owed), he kept $40 (shown, not owed)', [s.tips_recorded_cents, s.tip_owed_cents, s.tips_kept_cents], [4500, 500, 4000]);
  eq('Warrick: tip $5, all of it HSF’s to pass on', [w.tips_recorded_cents, w.tip_owed_cents, w.tips_kept_cents], [500, 500, 0]);
  eq('Silas’s total to send: $123.73 + $5 + $5 tip = $133.73', s.to_send_cents, 13373);
  eq('  the text, in the owner’s words', s.text,
    'Hey Silas, sending you $133.73 for Saturday: $123.73 (delivery labor, 7:00 AM to 2:44 PM at $16/hr) + $5 (review incentive, Mansworth) + $5 tip (rest of the Mansworth tip, you kept $40 of the $45). Thanks!');
  ok('  no em dash, first name', !/[—–]/.test(s.text) && /^Hey Silas,/.test(s.text));
  eq('Warrick’s Sunday two hours are offered to ride in the same text', w.also_owed.map((a) => [a.short_date, a.hours_words, a.labor_cents, a.included]), [['10/11', '2 hours', 3200, true]]);
  eq('Warrick’s total, both days: $217.20', w.to_send_cents, 21720);
  eq('  his text covers Saturday and Sunday', w.text,
    'Hey Warrick, sending you $217.20 for Saturday and Sunday. Saturday 10/10 ($185.20): $155.20 (delivery labor, 8:00 AM to 5:42 PM at $16/hr) + $15 (review incentive, Hendricks, Hillingham, Lee) + $10 (referral bonus, Hendricks) + $5 tip (Hendricks). Sunday 10/11 ($32): $32 (delivery labor, 2 hours at $16/hr). Thanks!');
  const solo = await dayCloseout(db, SAT, { now: NOW, include: [] });
  eq('  without Sunday: $185.20, one day', will(solo).to_send_cents, 18520);
  ok('  the text never leaves a driver out of his own number', !/\$0\b/.test(w.text));
  eq('tips are not revenue and not an expense', [co.customers.revenue_cents, co.expense_lines[0].text],
    [29500 + 10900 + 29500 + 10900 + 29500 + 3900 + 10900, '10/10 - $278.93 (delivery labor), $20.00 (review incentive), $10.00 (referral bonus)']);
  eq('the second line is Sunday’s', co.expense_lines[1].text, '10/11 - $32.00 (delivery labor)');
  eq('format helpers: zero parts are left out, whole dollars have no cents in a text', [expenseLine(SAT, [{ category: 'DELIVERY_LABOR', cents: 100 }, { category: 'REVIEW_INCENTIVE', cents: 0 }]), textMoney(500), textMoney(12373)],
    ['10/10 - $1.00 (delivery labor)', '$5', '$123.73']);
}

/* ===================================================================================== PAID */
console.log('\n== PAID: recorded in the existing pay ledger, with the amount and the date; one payment per day ==');
let silasComp, willSatComp;
{
  const before = raw.prepare(`SELECT COUNT(*) AS n FROM employee_compensation WHERE work_date = ?`).get(SAT).n;
  eq('no pay records exist for Saturday yet (Bray never typed them)', before, 0);
  const p1 = await payDriver(db, SAT, 'drv_silas', { method: 'VENMO', by: 'BRAY', writeKey: 'paid-silas-0001', now: NOW });
  ok('Silas PAID', p1.ok && p1.days.length === 1 && p1.tip_sent_cents === 500, p1);
  silasComp = raw.prepare(`SELECT * FROM employee_compensation WHERE driver_id = 'drv_silas' AND status = 'RECORDED'`).get();
  eq('  his pay record: 464 minutes at $16, $123.73 labor + $5 review = $128.73 owed and paid, by Venmo on the day of payment',
    [silasComp.minutes, silasComp.hourly_cents, silasComp.base_cents, silasComp.bonus_cents, silasComp.owed_cents, silasComp.paid_cents, silasComp.payment_status, silasComp.paid_method, silasComp.paid_at],
    [464, 1600, 12373, 500, 12873, 12873, 'PAID', 'VENMO', '2026-10-12']);
  eq('  the tip HSF passed on is recorded on his day, apart from pay', raw.prepare(`SELECT tip_paid_cents, tip_paid_at FROM day_closeout_drivers WHERE driver_id = 'drv_silas'`).get(), { tip_paid_cents: 500, tip_paid_at: '2026-10-12' });
  const p1b = await payDriver(db, SAT, 'drv_silas', { method: 'VENMO', by: 'BRAY', writeKey: 'paid-silas-0001', now: NOW });
  ok('  PAID twice is one payment', p1b.ok && raw.prepare(`SELECT COUNT(*) AS n FROM employee_compensation_payments WHERE driver_id = 'drv_silas'`).get().n === 1, p1b);
  ok('  his review bonus is stamped to the pay record, so no other pay takes it', raw.prepare(`SELECT compensation_id FROM driver_bonuses WHERE driver_id = 'drv_silas'`).get().compensation_id === silasComp.id);

  const p2 = await payDriver(db, SAT, 'drv_warrick', { method: 'VENMO', by: 'BRAY', writeKey: 'paid-warrick-0001', now: NOW });
  ok('Warrick PAID for Saturday and Sunday together', p2.ok && p2.days.length === 2 && p2.tip_sent_cents === 500, p2);
  const wc = raw.prepare(`SELECT * FROM employee_compensation WHERE driver_id = 'drv_warrick' AND status = 'RECORDED' ORDER BY work_date`).all();
  eq('  two pay records, one per day: Saturday 582 min $155.20 + $25 bonuses (reviews $15, referral $10); Sunday $32',
    wc.map((c) => [c.work_date, c.minutes, c.base_cents, c.bonus_cents, c.owed_cents, c.payment_status]),
    [[SAT, 582, 15520, 2500, 18020, 'PAID'], [SUN, 120, 3200, 0, 3200, 'PAID']]);
  willSatComp = wc[0];
  eq('  two payments, one each', raw.prepare(`SELECT COUNT(*) AS n FROM employee_compensation_payments WHERE driver_id = 'drv_warrick'`).get().n, 2);
  eq('  the labor already recorded was superseded, not edited (it never existed here, so the chain is empty)', raw.prepare(`SELECT COUNT(*) AS n FROM employee_compensation WHERE status = 'SUPERSEDED'`).get().n, 0);
  co = await dayCloseout(db, SAT, { now: NOW });
  eq('both read PAID', co.drivers.map((d) => d.paid_word), ['PAID', 'PAID']);
  ok('  and the screen still tells the same story (the ledger agrees with the computation)', !co.checks.some((c) => c.kind === 'PAID_DIFFERS'), co.checks.map((c) => c.text));
}

/* ===================================================================================== CLOSE */
console.log('\n== CLOSE OUT DAY: the expense lines, HSF’s own expense rows (idempotent), the day settled ==');
{
  co = await dayCloseout(db, SAT, { now: NOW });
  ok('nothing is wrong: the day can close', co.can_close && co.checks.filter((c) => c.blocking).length === 0, co.checks);
  const r = await closeOutDay(db, SAT, { by: 'BRAY', now: NOW });
  eq('the expense line, as the owner writes it', r.expense_line, '10/10 - $278.93 (delivery labor), $20.00 (review incentive), $10.00 (referral bonus)');
  const rows = raw.prepare(`SELECT business_date, category, amount_cents, source FROM expenses ORDER BY business_date, category`).all();
  eq('HSF keeps its own record: one row per category, source DAY_CLOSEOUT',
    rows, [{ business_date: SAT, category: 'DELIVERY_LABOR', amount_cents: 27893, source: 'DAY_CLOSEOUT' },
      { business_date: SAT, category: 'REFERRAL_BONUS', amount_cents: 1000, source: 'DAY_CLOSEOUT' },
      { business_date: SAT, category: 'REVIEW_INCENTIVE', amount_cents: 2000, source: 'DAY_CLOSEOUT' },
      { business_date: SUN, category: 'DELIVERY_LABOR', amount_cents: 3200, source: 'DAY_CLOSEOUT' }]);
  ok('  Sunday’s line was written when its hours were paid in the same text', rows.some((x) => x.business_date === SUN));
  ok('  tips are in no row', rows.every((x) => !/tip/i.test(x.category)) && rows.reduce((n, x) => n + x.amount_cents, 0) === 27893 + 1000 + 2000 + 3200);
  const again = await closeOutDay(db, SAT, { by: 'BRAY', now: NOW });
  ok('closing twice changes nothing', again.already && raw.prepare(`SELECT COUNT(*) AS n FROM expenses`).get().n === 4, again);
  ok('the day is settled (the same record the day review used)', !!(await daySettlement(db, SAT)));
  co = await dayCloseout(db, SAT, { now: NOW });
  ok('and reads closed, with its line', co.closed && co.closed_expense_line === r.expense_line, co.closed);
  const mon = await dayMoney(db, SAT);
  eq('MONEY does not count the close-out rows as spending twice',
    [mon.costs.recorded_expenses_cents, mon.costs.known_total_cents], [0, mon.costs.labor_cents + mon.costs.bonus_cents + mon.costs.referral_bonus_cents + mon.costs.adjustment_cents]);
  const sun = await closeOutDay(db, SUN, { by: 'BRAY', now: NOW });
  ok('Sunday (hours, no deliveries) is already closed by being paid', sun.already && sun.expense_line === '10/11 - $32.00 (delivery labor)', sun);
  const totals = await revenueTotals(db, {}).catch(() => null);
  ok('revenue totals never saw a tip or an expense row', totals === null || JSON.stringify(totals).indexOf('DAY_CLOSEOUT') === -1);
}

/* ===================================================================================== A PAY RECORD THAT ALREADY EXISTS */
console.log('\n== a pay record FINISH DAY already made is superseded, not edited; hours Bray typed are not overwritten ==');
{
  const D2 = '2026-10-17';
  ins(raw, 'drivers', { id: 'drv_kit', display_name: 'Kit Arlow', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
  ins(raw, 'routes', { id: 'rte_kit', route_date: D2, driver_id: 'drv_kit', status: 'APPROVED', version: 1, load_count: 1, approved_at: TS, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  ins(raw, 'orders', { id: 'ord_kit', customer_name: 'Bea Corwin', canonical_key: 'ord_kit', package: 'JUNIOR', service: 'STACKED', order_status: 'COMPLETED', amount_due_cents: 29500, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', pre_cutover: 0 });
  ins(raw, 'route_stops', { id: 'stp_kit', route_id: 'rte_kit', order_id: 'ord_kit', stop_sequence: 1, status: 'COMPLETE', created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  ins(raw, 'payment_status', { route_stop_id: 'stp_kit', method: 'ZELLE', verified_amount_cents: 29500, tip_cents: 0, reconciliation_status: 'RECONCILED', updated_at: TS });
  ins(raw, 'revenue_entries', { id: 'rev_kit', occurred_date: D2, amount_cents: 29500, received_cents: 29500, status: 'RECEIVED', payment_method: 'ZELLE', order_id: 'ord_kit', route_stop_id: 'stp_kit',
    driver_id: 'drv_kit', source_type: 'APP_DELIVERY', source_key: 'HSF-ORDER-ord_kit', data_mode: 'PRODUCTION', created_by: 'SYSTEM', created_at: TS, updated_at: TS });
  ins(raw, 'route_departures', { id: 'dep_kit', route_id: 'rte_kit', driver_id: 'drv_kit', delivery_date: D2, departed_at: z(D2, '13:00'), created_at: TS, updated_at: TS });
  ins(raw, 'route_day_close', { route_id: 'rte_kit', driver_id: 'drv_kit', delivery_date: D2, return_kind: 'BARN', return_at: z(D2, '19:00'), closed_at: z(D2, '19:00'), received_at: z(D2, '19:00'),
    closed_by: 'drv_kit', recorded_late: 0, stops_total: 1, stops_settled: 1, money_handoff: 'DONE', created_at: z(D2, '19:00') });
  const d = await deriveWorkFromDayClose(db, { routeId: 'rte_kit', now: TS });
  await recordDerivedWork(db, d.record, { enteredBy: 'FINISH_DAY', ts: TS });
  await releasePayForRoute(db, 'rte_kit', { now: TS });
  const old = raw.prepare(`SELECT c.id, c.minutes, c.owed_cents FROM employee_compensation c WHERE c.driver_id = 'drv_kit'`).get();
  ok('setup: FINISH DAY made a pay record from the departure (no told time, no barn tap): 6h at $16', old && old.minutes === 360 && old.owed_cents === 9600, old);
  const NOW2 = Date.parse('2026-10-18T14:00:00.000Z');
  await setToldStart(db, { date: D2, driverId: 'drv_kit', clock: '8:30 AM', by: 'BRAY' });
  await setOfficialEnd(db, { date: D2, driverId: 'drv_kit', mode: 'CHANGE', clock: '3:00 PM', by: 'BRAY' });
  const c2 = await dayCloseout(db, D2, { now: NOW2 });
  eq('the screen computes 8:30 AM to 3:00 PM = 6h30m = $104.00', [c2.drivers[0].minutes, c2.drivers[0].labor_cents], [390, 10400]);
  const p = await payDriver(db, D2, 'drv_kit', { method: 'ZELLE', by: 'BRAY', writeKey: 'paid-kit-00001', now: NOW2 });
  ok('PAID', p.ok, p);
  const rows = raw.prepare(`SELECT status, source, minutes, owed_cents, payment_status, supersedes_id IS NOT NULL AS chained FROM employee_compensation WHERE driver_id = 'drv_kit' ORDER BY created_at, rowid`).all();
  eq('the old pay record is kept as SUPERSEDED, the new one is a CORRECTION and is paid', rows,
    [{ status: 'SUPERSEDED', source: 'SYSTEM_DERIVED', minutes: 360, owed_cents: 9600, payment_status: 'OWED', chained: 0 },
      { status: 'RECORDED', source: 'CORRECTION', minutes: 390, owed_cents: 10400, payment_status: 'PAID', chained: 1 }]);
  eq('  and so is the work record', raw.prepare(`SELECT status, source, minutes FROM employee_work WHERE driver_id = 'drv_kit' ORDER BY created_at, rowid`).all().map((w) => w.status + ':' + w.minutes).join(), 'SUPERSEDED:360,RECORDED:390');

  /* typed hours are Bray's statement: never overwritten */
  const D3 = '2026-10-24';
  ins(raw, 'routes', { id: 'rte_kit3', route_date: D3, driver_id: 'drv_kit', status: 'APPROVED', version: 1, load_count: 1, approved_at: TS, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  ins(raw, 'orders', { id: 'ord_kit3', customer_name: 'Cy Dunmore', canonical_key: 'ord_kit3', package: 'JUNIOR', service: 'STACKED', order_status: 'COMPLETED', amount_due_cents: 29500, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', pre_cutover: 0 });
  ins(raw, 'route_stops', { id: 'stp_kit3', route_id: 'rte_kit3', order_id: 'ord_kit3', stop_sequence: 1, status: 'COMPLETE', created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  ins(raw, 'route_departures', { id: 'dep_kit3', route_id: 'rte_kit3', driver_id: 'drv_kit', delivery_date: D3, departed_at: z(D3, '13:00'), created_at: TS, updated_at: TS });
  ins(raw, 'route_day_close', { route_id: 'rte_kit3', driver_id: 'drv_kit', delivery_date: D3, return_kind: 'BARN', return_at: z(D3, '19:00'), closed_at: z(D3, '19:00'), received_at: z(D3, '19:00'),
    closed_by: 'drv_kit', recorded_late: 0, stops_total: 1, stops_settled: 1, money_handoff: 'DONE', created_at: z(D3, '19:00') });
  ins(raw, 'employee_work', { id: 'wrk_typed', driver_id: 'drv_kit', work_date: D3, minutes: 300, source: 'MANUAL_CONFIRMED', evidence: 'STATED', status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: TS, updated_at: TS });
  const c3 = await dayCloseout(db, D3, { now: Date.parse('2026-10-25T14:00:00.000Z') });
  eq('hours Bray typed (5h) are used even though the times say 6h', [c3.drivers[0].minutes, c3.drivers[0].hours_kind, c3.drivers[0].typed_differs, c3.drivers[0].times_minutes], [300, 'TYPED', true, 360]);
  const u = await useTimes(db, { date: D3, driverId: 'drv_kit', by: 'BRAY' });
  const c3b = await dayCloseout(db, D3, { now: Date.parse('2026-10-25T14:00:00.000Z') });
  ok('USE THE TIMES supersedes the typed record (kept) and the screen reads the times', u.ok && c3b.drivers[0].hours_kind !== 'TYPED' && raw.prepare(`SELECT status FROM employee_work WHERE id = 'wrk_typed'`).get().status === 'SUPERSEDED', u);
}

/* ===================================================================================== LYLE'S CARD, THE ENDPOINT, WHO OWNS WHAT */
console.log('\n== Lyle’s one card, the endpoint, and ownership ==');
{
  const D4 = '2026-10-31';
  ins(raw, 'drivers', { id: 'drv_lou', display_name: 'Lou Penn', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
  ins(raw, 'routes', { id: 'rte_lou', route_date: D4, driver_id: 'drv_lou', status: 'APPROVED', version: 1, load_count: 1, approved_at: TS, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  ins(raw, 'orders', { id: 'ord_lou', customer_name: 'Ed Fairley', canonical_key: 'ord_lou', package: 'JUNIOR', service: 'STACKED', order_status: 'COMPLETED', amount_due_cents: 29500, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', pre_cutover: 0 });
  ins(raw, 'route_stops', { id: 'stp_lou', route_id: 'rte_lou', order_id: 'ord_lou', stop_sequence: 1, status: 'COMPLETE', created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  ins(raw, 'payment_status', { route_stop_id: 'stp_lou', method: 'CASH', verified_amount_cents: 29500, tip_cents: 0, reconciliation_status: 'PENDING', custody_state: 'WITH_DRIVER', updated_at: TS });
  ins(raw, 'revenue_entries', { id: 'rev_lou', occurred_date: D4, amount_cents: 29500, received_cents: 0, status: 'AWAITING_CONFIRMATION', payment_method: 'CASH', order_id: 'ord_lou', route_stop_id: 'stp_lou',
    driver_id: 'drv_lou', source_type: 'APP_DELIVERY', source_key: 'HSF-ORDER-ord_lou', data_mode: 'PRODUCTION', created_by: 'SYSTEM', created_at: TS, updated_at: TS });
  ins(raw, 'cash_custody', { id: 'csh_lou', amount_cents: 29500, expected_cents: 29500, amount_source: 'VERIFIED', instrument: 'CASH', route_stop_id: 'stp_lou', order_id: 'ord_lou', held_by_kind: 'DRIVER',
    held_by_driver_id: 'drv_lou', source: 'APP_DERIVED', status: 'OPEN', data_mode: 'PRODUCTION', entered_by: 'DRIVER_PAYMENT', created_at: TS, updated_at: TS });
  ins(raw, 'route_day_close', { route_id: 'rte_lou', driver_id: 'drv_lou', delivery_date: D4, return_kind: 'BARN', return_at: z(D4, '19:00'), closed_at: z(D4, '19:00'), received_at: z(D4, '19:00'),
    closed_by: 'drv_lou', recorded_late: 0, stops_total: 1, stops_settled: 1, money_handoff: 'DONE', created_at: z(D4, '19:00') });
  const needs = await backOfficeNeeds(db, { now: Date.parse('2026-11-01T14:00:00Z') });
  const card = needs.find((n) => n.type === 'CASH_HANDOVER' && n.driver_id === 'drv_lou');
  ok('a driver is back with cash nobody confirmed: one card, in the owner’s words', card && card.title === 'Lou is back: cash he handed you? $295' && card.amount_cents === 29500 && card.work_date === D4, card);
  eq('  it is Lyle’s and only Lyle’s (Bray does not carry it)', [ownerOf(card).owner, mine(needs, 'OPERATOR').some((n) => n.type === 'CASH_HANDOVER'), mine(needs, 'BRAY').some((n) => n.type === 'CASH_HANDOVER')], ['OPERATOR', true, false]);
  eq('  the day review card is Bray’s now', ownerOf({ type: 'OBLIGATION_DAY_REVIEW' }).owner, 'BRAY');

  const LYLE = 'hsfo_co_lyle', BRAY = 'hsfo_co_bray';
  ins(raw, 'operator_devices', { id: 'opd_cj', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE), active: 1, created_at: TS });
  ins(raw, 'operator_devices', { id: 'opd_cb', identity: 'BRAY', device_token_hash: await sha256Hex(BRAY), active: 1, created_at: TS });
  const call = async (fn, token, url, body) => {
    const res = await fn({ request: new Request('https://x' + url, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
      env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
    const j = await res.json();
    return { status: res.status, body: j.data || j };
  };
  const noauth = await closeoutGet({ request: new Request('https://x/api/operator/day-closeout?date=' + D4), env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
  eq('the endpoint needs an Operator token', noauth.status, 401);
  const r = await call(closeoutPost, LYLE, '/api/operator/day-closeout', { action: 'handover', date: D4, driver_id: 'drv_lou', write_key: 'lyle-tap-lou-0001' });
  ok('Lyle’s CONFIRM tap records the expected amount, as his', r.status === 200 && r.body.handover.matches && r.body.handover.expected_cents === 29500, r.body.error || r.body.handover);
  eq('  recorded as a LYLE_TAP', raw.prepare(`SELECT source, entered_by, amount_cents FROM driver_cash_handovers WHERE driver_id = 'drv_lou'`).get(), { source: 'LYLE_TAP', entered_by: 'OPERATOR', amount_cents: 29500 });
  const after = await backOfficeNeeds(db, { now: Date.parse('2026-11-01T14:00:00Z') });
  ok('  and the card is gone', !after.some((n) => n.type === 'CASH_HANDOVER' && n.driver_id === 'drv_lou'));
  const bad = await call(closeoutPost, BRAY, '/api/operator/day-closeout', { action: 'handover', date: D4, driver_id: 'drv_lou', amount: 'lots' });
  eq('a number that is not a number is refused', bad.status, 400);
  const g = await call(closeoutGet, BRAY, '/api/operator/day-closeout?date=' + D4);
  ok('GET returns the whole screen, with the cash confirmed', g.status === 200 && g.body.closeout.cash.drivers[0].state === 'CONFIRMED' && g.body.closeout.customers.rows.length === 1, g.body.closeout && g.body.closeout.cash);
  const closeEarly = await call(closeoutPost, BRAY, '/api/operator/day-closeout', { action: 'close', date: D4 });
  ok('CLOSE OUT DAY is refused while something is wrong (the end is not confirmed, the driver is not paid)', closeEarly.status === 409 && closeEarly.body.error.code === 'CHECKS_OPEN', closeEarly.body);
  const paste = await call(closeoutPost, BRAY, '/api/operator/day-closeout', { action: 'paste_reviews', date: D4, text: 'Ed Fairley\n5 stars\nOct 31, 2026\nGreat.' });
  ok('a review pasted through the endpoint is matched and the day answers with it', paste.status === 200 && paste.body.pasted.confident === 1 && paste.body.closeout.reviews.for_day.length === 0, paste.body.pasted);
  const owed = await call(closeoutGet, BRAY, '/api/operator/day-closeout');
  ok('with no date it lists the days still owed a close-out', owed.status === 200 && Array.isArray(owed.body.days_needing_closeout), owed.body);
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
