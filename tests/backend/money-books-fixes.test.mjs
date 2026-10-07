/* MONEY BOOKS FIXES 1 (money-books-fixes-1, Operator 5.0H.106.2; books closeout 2026-10-07).
 *
 * The closeout of 9/19, 9/26 and 10/3 found five money bugs on live 468173c. Four are fixed here and
 * held closed, through the real modules and the real handlers, against the real schema in memory:
 *
 *   B1  cash VERIFIED on MONEY → Needs attention with the owner's counted figure reaches the cash
 *       trail (held by the owner, then the deposit queue) exactly as I HAVE IT does: the driver said
 *       "cash" with no amount, or reported Venmo / unpaid and the owner recorded CASH. One trail,
 *       idempotent, no double custody. Rows counted before the fix are surfaced, never moved:
 *       CASH COUNTED, NOT BANKED, answered IN THE HOUSE or BANKED on a date.
 *   B2  PAY_HOURS_NEEDED matches work by driver + day from any source, counts days not routes, and
 *       asks about delivered days that never closed; a second hand entry for the same day is refused
 *       unless it is marked ADDITIONAL with a reason, and two unexplained hand entries are flagged.
 *   B3  an owner correction (ADJUSTED) is the authority: the per-driver card shows no mismatch and no
 *       CONFIRM for it, and every confirm path refuses a figure that would undo it.
 *   B5  CORRECT BALANCE clears the old difference and stops saying "No payment was received" when
 *       money was received; lines corrected before the fix read the same way.
 *   and LABOR TIME NEEDS EVIDENCE: a day that ended at the customer with no return is a row with
 *   known / missing / consequence, answered later, never with an invented time.
 *
 * FAKE DATA ONLY.   node tests/backend/money-books-fixes.test.mjs */
import { freshDb, ins } from './_memory-db.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { driverPaymentCustodyStatements } from '../../functions/_lib/cash-custody.mjs';
import { dayMoney } from '../../functions/_lib/day-money.mjs';
import { backOfficeNeeds, duplicateWork } from '../../functions/_lib/back-office.mjs';
import { moneyByDriver } from '../../functions/_lib/money-by-driver.mjs';
import { cashNotBanked, laborEndUnknown, plannedDriveBackMinutes, CASH_TRAIL_FROM } from '../../functions/_lib/money-evidence.mjs';
import * as moneyApi from '../../functions/api/operator/money.js';
import * as truthApi from '../../functions/api/operator/money-truth.js';
import * as officeApi from '../../functions/api/operator/back-office.js';
import * as revenueApi from '../../functions/api/operator/revenue.js';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

const DAY = '2031-05-17';           // a Saturday long after the cash-ledger cutover
const NEXT = '2031-05-24';
const TS = '2031-05-17T20:00:00.000Z';
const NOW = Date.parse('2031-06-02T16:00:00.000Z');
let seq = 0;
const newId = (p) => p + '_' + (++seq).toString().padStart(4, '0');
const TOKEN = 'hsfo_booksfix'; // under 16 chars after hsfo_: the release gate's secret-scan refuses anything shaped like a real operator token

async function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { rev: 1, active: 1, driver_hourly_cents: 1600, packages_json: '{}', created_at: TS });
  ins(raw, 'operator_devices', { id: 'opd_bray', identity: 'BRAY', device_token_hash: await sha256Hex(TOKEN), active: 1, created_at: TS });
  for (const [id, name] of [['drv_a', 'Ana Driver'], ['drv_b', 'Ben Driver'], ['drv_c', 'Cal Driver']]) {
    ins(raw, 'drivers', { id, display_name: name, phone: '(555) 010-01' + (10 + seq++), active: 1, role: 'DRIVER',
      created_at: TS, updated_at: TS });
  }
  const call = async (fn, path, body) => {
    const res = await fn({ request: new Request('https://x' + path, body
      ? { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { headers: { Authorization: 'Bearer ' + TOKEN } }), env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
    const j = await res.json();
    return { status: res.status, data: j.data || j, error: j.error || null };
  };
  return { raw, db, call };
}

/* One route with the stops a test asks for; every stop COMPLETE, each with a ledger line keyed to
   its order (the shape convergence leaves). */
function route(raw, { id, driver, date = DAY, stops = [], status = 'APPROVED' }) {
  ins(raw, 'routes', { id, route_date: date, driver_id: driver, status, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  return stops.map((s, i) => {
    const oid = 'ord_' + id + '_' + i, sid = 'stp_' + id + '_' + i;
    ins(raw, 'orders', { id: oid, customer_name: 'ZZ Customer ' + id + ' ' + i, canonical_key: oid, amount_due_cents: s.due,
      order_status: 'COMPLETED', archived_at: null, pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    ins(raw, 'route_stops', { id: sid, route_id: id, order_id: oid, stop_sequence: i, status: s.stopStatus || 'COMPLETE',
      finalized_amount_cents: s.due, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    if (s.pay) {
      ins(raw, 'payment_status', { route_stop_id: sid, method: s.pay.method,
        verified_amount_cents: s.pay.amount === undefined ? null : s.pay.amount, tip_cents: s.pay.tip || 0,
        reconciliation_status: s.pay.recon || 'PENDING', custody_state: s.pay.custody || null,
        verified_by: s.pay.by || null, verified_at: s.pay.at || null, updated_at: TS });
    }
    if (s.ledger !== false) {
      const l = s.ledger || {};
      ins(raw, 'revenue_entries', { id: 'rev_' + sid, occurred_date: date, amount_cents: l.amount === undefined ? s.due : l.amount,
        received_cents: l.received || 0, status: l.status || 'AWAITING_CONFIRMATION', payment_method: s.pay ? s.pay.method : null,
        source_type: 'APP_DELIVERY', source_ref: 'stop:' + sid, source_key: 'HSF-ORDER-' + oid, charge_kind: 'CHARGED',
        order_id: oid, route_stop_id: sid, driver_id: driver, customer_name: 'ZZ Customer ' + id + ' ' + i,
        paid_raw_cents: l.paidRaw === undefined ? null : l.paidRaw, tip_cents: l.tip || 0,
        difference_cents: l.diff === undefined ? null : l.diff, note: l.note || null,
        data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    }
    return { oid, sid };
  });
}
const custody = (raw, sid) => raw.prepare(
  `SELECT held_by_kind, status, amount_cents, amount_source FROM cash_custody WHERE route_stop_id = ?
    ORDER BY CASE held_by_kind WHEN 'DRIVER' THEN 0 WHEN 'OWNER' THEN 1 ELSE 2 END, created_at, id`).all(sid)
  .map((r) => [r.held_by_kind, r.status, r.amount_cents, r.amount_source]);
const line = (raw, oid) => raw.prepare(
  `SELECT status, amount_cents, received_cents, paid_raw_cents, difference_cents, difference_class FROM revenue_entries WHERE source_key = ?`)
  .get('HSF-ORDER-' + oid);
const verify = (call, orderId, cents, method = 'CASH', source = 'CASH_COUNTED', tip = 0) =>
  call(truthApi.onRequestPost, '/api/operator/money-truth', { action: 'VERIFY_PAYMENT', order_id: orderId,
    paid_cents: cents, method, source, tip_cents: tip, reason: 'Verified on MONEY → Needs attention' });

/* ================================================================= B1 */
console.log('\n== B1. the owner’s counted figure joins the cash trail, once ==');
{
  const { raw, db, call } = await world();
  const [a, b, c, d, e] = route(raw, { id: 'r1', driver: 'drv_a', stops: [
    { due: 39500, pay: { method: 'CASH' } },                    // a: cash, no amount (EXPECTED_ONLY)
    { due: 29500, pay: { method: 'VENMO', amount: 29500 } },    // b: reported Venmo, owner records CASH
    { due: 29500, pay: { method: 'UNPAID' } },                  // c: reported unpaid, owner records CASH
    { due: 29500, pay: { method: 'CASH' } },                    // d: I HAVE IT first, then VERIFY
    { due: 29500, pay: { method: 'CASH' } }                     // e: CASH_RECEIVED on the day screen with an amount
  ] });
  for (const [s, m] of [[a, 'CASH'], [b, 'VENMO'], [c, 'UNPAID'], [d, 'CASH'], [e, 'CASH']]) {
    await db.batch(driverPaymentCustodyStatements(db, { stopId: s.sid, method: m, cents: null, newId, ts: TS }));
  }
  eq('setup: the cash-no-amount stops opened EXPECTED_ONLY driver rows; Venmo/unpaid opened none',
    [custody(raw, a.sid), custody(raw, b.sid), custody(raw, c.sid)],
    [[['DRIVER', 'OPEN', 39500, 'EXPECTED_ONLY']], [], []]);

  let r = await verify(call, a.oid, 35500);
  ok('1. VERIFY with the owner’s count ($355) on a cash-no-amount delivery is recorded', r.status === 200 && r.data.changed, r);
  eq('   the driver row settles and an OWNER row opens at the COUNTED $355, not the $395 invoice',
    custody(raw, a.sid), [['DRIVER', 'SETTLED', 39500, 'EXPECTED_ONLY'], ['OWNER', 'OPEN', 35500, 'VERIFIED']]);
  r = await verify(call, b.oid, 29500);
  eq('2. reported Venmo, owner records CASH: one OWNER row for the counted $295', custody(raw, b.sid), [['OWNER', 'OPEN', 29500, 'VERIFIED']]);
  r = await verify(call, c.oid, 29500);
  eq('3. reported unpaid, owner records CASH: one OWNER row', custody(raw, c.sid), [['OWNER', 'OPEN', 29500, 'VERIFIED']]);
  await verify(call, a.oid, 35500); await verify(call, b.oid, 29500);
  eq('4. verifying the same cash again does not add custody',
    [custody(raw, a.sid).length, custody(raw, b.sid).length], [2, 1]);

  const dm = await dayMoney(db, DAY);
  eq('5. all three are on the day’s deposit list, at the counted figures', dm.cash.to_deposit_cents, 35500 + 29500 + 29500);

  /* I HAVE IT with an amount, then VERIFY: one trail. */
  const drow = raw.prepare(`SELECT id FROM cash_custody WHERE route_stop_id = ? AND status = 'OPEN'`).get(d.sid);
  r = await call(officeApi.onRequestPost, '/api/operator/back-office', { custody: { settle: drow.id, to: 'OWNER', amount: '295' } });
  ok('6. I HAVE IT at $295 moves the cash to the owner and counts the payment in', r.status === 200 && r.data.payment_verified, r.data);
  await verify(call, d.oid, 29500);
  eq('   a later VERIFY of the same payment adds no second owner row',
    custody(raw, d.sid).filter((x) => x[0] === 'OWNER').length, 1);

  r = await call(moneyApi.onRequestPost, '/api/operator/money', { route_stop_id: e.sid, action: 'CASH_RECEIVED', amount_cents: 29000 });
  eq('7. CASH RECEIVED with an amount on the day screen carries that amount into the house',
    custody(raw, e.sid), [['DRIVER', 'SETTLED', 29500, 'EXPECTED_ONLY'], ['OWNER', 'OPEN', 29000, 'VERIFIED']]);

  /* A tip is the driver's money and is not HSF cash in the house. */
  const [t] = route(raw, { id: 'r1t', driver: 'drv_b', stops: [{ due: 29500, pay: { method: 'CASH' } }] });
  await db.batch(driverPaymentCustodyStatements(db, { stopId: t.sid, method: 'CASH', cents: null, newId, ts: TS }));
  await verify(call, t.oid, 31500, 'CASH', 'CASH_COUNTED', 2000);
  eq('8. $315 handed over with a $20 tip: $295 goes into the house', custody(raw, t.sid).filter((x) => x[0] === 'OWNER'), [['OWNER', 'OPEN', 29500, 'VERIFIED']]);

  /* Unknown stays unknown: nothing counted, nothing carried. */
  const [u] = route(raw, { id: 'r1u', driver: 'drv_c', stops: [{ due: 29500, pay: { method: 'CASH' } }] });
  await db.batch(driverPaymentCustodyStatements(db, { stopId: u.sid, method: 'CASH', cents: null, newId, ts: TS }));
  raw.prepare(`UPDATE payment_status SET custody_state = 'RECEIVED', reconciliation_status = 'RECONCILED' WHERE route_stop_id = ?`).run(u.sid);
  r = await call(moneyApi.onRequestPost, '/api/operator/money', { route_stop_id: u.sid, action: 'CASH_RECEIVED' });
  eq('9. control: CASH RECEIVED with no figure anywhere settles the driver row and carries nothing',
    custody(raw, u.sid), [['DRIVER', 'SETTLED', 29500, 'EXPECTED_ONLY']]);
}

console.log('\n== B1. cash counted before the fix: surfaced, never moved ==');
{
  const { raw, db, call } = await world();
  /* The shape live 468173c left: payment RECEIVED, a counted figure, no OWNER / DEPOSITED row. */
  const OLD = '2026-09-26';   // the bank day has to be in the past, so this part uses a real past Saturday
  const old = route(raw, { id: 'r2', driver: 'drv_a', date: OLD, stops: [
    { due: 39500, pay: { method: 'CASH', amount: 35500, recon: 'RECONCILED', custody: 'RECEIVED', by: 'BRAY', at: '2026-09-27T18:00:00.000Z' },
      ledger: { amount: 35500, received: 35500, status: 'ADJUSTED', paidRaw: 35500 } },
    { due: 29500, pay: { method: 'CASH', amount: 29500, recon: 'RECONCILED', custody: 'RECEIVED', by: 'BRAY', at: '2026-09-27T18:00:00.000Z' },
      ledger: { received: 29500, status: 'RECEIVED', paidRaw: 29500 } },
    { due: 10900, pay: { method: 'CASH', amount: 10900, recon: 'RECONCILED', custody: 'RECEIVED' },
      ledger: { received: 10900, status: 'RECEIVED', paidRaw: 10900 } },
    { due: 29500, pay: { method: 'VENMO', amount: 29500, recon: 'RECONCILED', custody: 'N/A' },
      ledger: { received: 29500, status: 'RECEIVED', paidRaw: 29500 } }
  ] });
  ins(raw, 'cash_custody', { id: 'csh_drv_old', amount_cents: 39500, expected_cents: 39500, amount_source: 'EXPECTED_ONLY',
    instrument: 'CASH', route_stop_id: old[0].sid, order_id: old[0].oid, held_by_kind: 'DRIVER', held_by_driver_id: 'drv_a',
    source: 'APP_DERIVED', status: 'SETTLED', data_mode: 'PRODUCTION', entered_by: 'DRIVER_PAYMENT', created_at: TS, updated_at: TS });
  /* Already in the trail: deposited. */
  ins(raw, 'cash_custody', { id: 'csh_dep', amount_cents: 10900, amount_source: 'VERIFIED', instrument: 'CASH',
    route_stop_id: old[2].sid, order_id: old[2].oid, held_by_kind: 'DEPOSITED', source: 'MANUAL_CONFIRMED', status: 'SETTLED',
    data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: TS, updated_at: TS });
  /* Before the cutover: not asked again. */
  const pre = route(raw, { id: 'r2p', driver: 'drv_b', date: '2026-09-05', stops: [
    { due: 29500, pay: { method: 'CASH', amount: 29500, recon: 'RECONCILED', custody: 'RECEIVED' }, ledger: { received: 29500, status: 'RECEIVED' } }] });

  let rows = await cashNotBanked(db);
  eq('10. two counted-not-banked rows: the corrected $355 (not the $395 invoice) and $295; not the deposited one, not Venmo, not before ' + CASH_TRAIL_FROM,
    rows.map((x) => [x.order_id, x.counted_cents]), [[old[0].oid, 35500], [old[1].oid, 29500]]);
  ok('    each says what is known, what is missing and why it matters',
    /Counted \$355\.00 by BRAY on 2026-09-27/.test(rows[0].known) && /Where it is now/.test(rows[0].missing) && /not in the deposit list/.test(rows[0].why), rows[0]);
  ok('    the pre-cutover delivery is not listed', !rows.some((x) => x.order_id === pre[0].oid));

  const g = await call(truthApi.onRequestGet, '/api/operator/money-truth');
  eq('11. Needs attention carries them, with a count', [g.data.counts.cash_not_banked, (g.data.cash_not_banked || []).length], [2, 2]);

  let r = await call(truthApi.onRequestPost, '/api/operator/money-truth', { action: 'CASH_NOT_BANKED', route_stop_id: old[0].sid, where: 'HOUSE' });
  ok('12. IN THE HOUSE opens one OWNER row at the counted figure', r.status === 200 && r.data.changed && r.data.amount_cents === 35500, r.data);
  eq('    and it is on that day’s deposit list', (await dayMoney(db, OLD)).cash.to_deposit_cents, 35500);
  r = await call(truthApi.onRequestPost, '/api/operator/money-truth', { action: 'CASH_NOT_BANKED', route_stop_id: old[0].sid, where: 'BANKED', deposited_on: '2026-09-28' });
  ok('    answering again moves nothing', r.data.already === true && custody(raw, old[0].sid).filter((x) => x[0] !== 'DRIVER').length === 1, r.data);

  r = await call(truthApi.onRequestPost, '/api/operator/money-truth', { action: 'CASH_NOT_BANKED', route_stop_id: old[1].sid, where: 'BANKED' });
  ok('13. BANKED without a day is refused', r.status === 400 && r.error.reason === 'DEPOSIT_DATE_REQUIRED', r.error);
  r = await call(truthApi.onRequestPost, '/api/operator/money-truth', { action: 'CASH_NOT_BANKED', route_stop_id: old[1].sid, where: 'BANKED', deposited_on: '2026-09-20' });
  ok('    and a bank day before the delivery is refused', r.status === 400 && r.error.reason === 'DEPOSIT_DATE_OUT_OF_RANGE', r.error);
  r = await call(truthApi.onRequestPost, '/api/operator/money-truth', { action: 'CASH_NOT_BANKED', route_stop_id: old[1].sid, where: 'BANKED', deposited_on: '2026-09-28' });
  eq('    BANKED on 9/28: held by the owner, then deposited that day',
    raw.prepare(`SELECT held_by_kind, status, amount_cents, deposited_at FROM cash_custody WHERE route_stop_id = ? AND held_by_kind <> 'DRIVER'`).all(old[1].sid)
      .map((x) => [x.held_by_kind, x.status, x.amount_cents, x.deposited_at]), [['DEPOSITED', 'SETTLED', 29500, '2026-09-28']]);
  eq('    and it is not on the deposit list (it was banked)', (await dayMoney(db, OLD)).cash.to_deposit_cents, 35500);
  rows = await cashNotBanked(db);
  eq('14. nothing is left to answer', rows.length, 0);
  eq('    the money itself did not move: the ledger lines are unchanged',
    [line(raw, old[0].oid).received_cents, line(raw, old[1].oid).received_cents], [35500, 29500]);
}

/* ================================================================= B2 */
console.log('\n== B2. hours are a person’s day, whichever door they came through ==');
{
  const { raw, db, call } = await world();
  const PAST = '2031-05-03', PAST2 = '2031-05-10';
  route(raw, { id: 'h1', driver: 'drv_a', date: PAST, stops: [{ due: 29500 }] });         // closed, no departure, hand hours entered
  route(raw, { id: 'h2', driver: 'drv_b', date: PAST, stops: [{ due: 29500 }] });         // closed, no departure, nothing entered
  route(raw, { id: 'h3', driver: 'drv_c', date: PAST2, stops: [{ due: 29500 }] });        // never closed, delivered, in the past
  route(raw, { id: 'h5', driver: 'drv_a', date: '2031-07-05', stops: [{ due: 29500 }] });   // delivered but not over yet (future)
  route(raw, { id: 'h6', driver: 'drv_b', date: PAST2, stops: [{ due: 29500, stopStatus: 'PENDING' }] }); // nothing delivered, never closed
  for (const [rid, drv, d] of [['h1', 'drv_a', PAST], ['h2', 'drv_b', PAST]]) {
    ins(raw, 'route_day_close', { route_id: rid, driver_id: drv, delivery_date: d, return_kind: 'BARN', return_at: d + 'T20:00:00.000Z',
      closed_at: d + 'T20:01:00.000Z', received_at: d + 'T20:01:00.000Z', closed_by: 'DRIVER', recorded_late: 0, created_at: TS });
  }
  let r = await call(officeApi.onRequestPost, '/api/operator/back-office', { work: { driver_id: 'drv_a', work_date: PAST, hours: '6.25' } });
  ok('setup: ENTER HOURS for Ana on ' + PAST + ' (no route on the record, as the screen sends it)', r.status === 200, r.data);
  r = await call(officeApi.onRequestPost, '/api/operator/back-office', { calculate: r.data.work_id });
  const comp = r.data.compensation_id;
  await call(officeApi.onRequestPost, '/api/operator/back-office', { pay: { compensation_id: comp, method: 'VENMO' } });

  let card = (await backOfficeNeeds(db, { now: NOW })).find((n) => n.type === 'PAY_HOURS_NEEDED');
  eq('15. the card lists Ben (closed, no hours) and Cal (delivered, never closed), one row per driver-day',
    card && card.driver_days.map((x) => [x.driver_id, x.work_date, x.closed]), [['drv_b', PAST, true], ['drv_c', PAST2, false]]);
  ok('    Ana’s day, entered by hand and paid, is not on it (it matched by route before)', card && !card.driver_days.some((x) => x.driver_id === 'drv_a'));
  ok('    a day that is not over yet, and a day with nothing delivered, are not on it',
    card && !card.driver_days.some((x) => x.work_date === '2031-07-05') && !card.driver_days.some((x) => x.driver_id === 'drv_b' && x.work_date === PAST2));
  eq('    the title counts days', card && card.title, '2 DAYS OF PAY NEED HOURS');

  r = await call(officeApi.onRequestPost, '/api/operator/back-office', { work: { driver_id: 'drv_a', work_date: PAST, hours: '6.25' } });
  ok('16. a second hand entry for the same driver and day is refused (it would pay twice)',
    r.status === 409 && r.error.code === 'WORK_ALREADY_RECORDED' && /already has a work record/.test(r.error.message) && r.error.existing[0].paid === true, r.error);
  eq('    nothing was saved', raw.prepare(`SELECT COUNT(*) AS n FROM employee_work WHERE driver_id = 'drv_a' AND work_date = ?`).get(PAST).n, 1);
  r = await call(officeApi.onRequestPost, '/api/operator/back-office', { work: { driver_id: 'drv_a', work_date: PAST, hours: '0.5', additional: true } });
  ok('    ADDITIONAL with no reason is still refused', r.status === 409, r.status);
  r = await call(officeApi.onRequestPost, '/api/operator/back-office', { work: { driver_id: 'drv_a', work_date: PAST, hours: '0.5',
    additional: true, additional_reason: 'Drive back to the barn the app never saw' } });
  ok('17. ADDITIONAL with a reason is saved, and says so', r.status === 200 && r.data.additional === true, r.data);
  ok('    the reason is kept on the record', /^ADDITIONAL: Drive back to the barn/.test(raw.prepare(`SELECT notes FROM employee_work WHERE id = ?`).get(r.data.work_id).notes));
  let dupes = await duplicateWork(db);
  ok('    and it is not called a duplicate', !dupes.some((x) => x.likely_duplicate), dupes);

  ins(raw, 'employee_work', { id: 'wrk_typed_twice', driver_id: 'drv_b', work_date: PAST, minutes: 300, source: 'MANUAL_CONFIRMED',
    evidence: 'STATED', status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: TS, updated_at: TS });
  ins(raw, 'employee_work', { id: 'wrk_typed_twice_2', driver_id: 'drv_b', work_date: PAST, minutes: 300, source: 'MANUAL_CONFIRMED',
    evidence: 'STATED', status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: TS, updated_at: TS });
  const needs = await backOfficeNeeds(db, { now: NOW });
  const dup = needs.find((n) => n.type === 'POSSIBLE_DUPLICATE_WORK');
  ok('18. two unexplained hand records for one day ARE flagged (they were silent before)',
    dup && dup.driver_id === 'drv_b' && /typed in more than once/.test(dup.detail), dup);
  card = needs.find((n) => n.type === 'PAY_HOURS_NEEDED');
  eq('    and Ben’s day leaves the hours card (it has hours; the duplicate card asks the question)',
    card && card.driver_days.map((x) => x.driver_id), ['drv_c']);
  eq('    one driver-day left, and the card opens the hours sheet for it', card && [card.hours_driver_id, card.work_date], ['drv_c', PAST2]);
}

/* ================================================================= B3 */
console.log('\n== B3. an owner correction is the authority on every money screen ==');
{
  const { raw, db, call } = await world();
  const [s1, s2, s3] = route(raw, { id: 'c1', driver: 'drv_a', stops: [
    { due: 39500, pay: { method: 'CASH', amount: 35500, recon: 'RECONCILED', custody: 'RECEIVED' },
      ledger: { amount: 35500, received: 35500, status: 'ADJUSTED', paidRaw: 35500, diff: -4000 } },
    { due: 34500, pay: { method: 'VENMO', amount: 29500, recon: 'RECONCILED', custody: 'N/A' },
      ledger: { amount: 29500, received: 29500, status: 'ADJUSTED', paidRaw: 29500, diff: -5000 } },
    { due: 29500, pay: { method: 'ZELLE', amount: 25000, recon: 'RECONCILED', custody: 'N/A' },
      ledger: { received: 25000, status: 'PARTIAL', paidRaw: 25000 } }
  ] });
  const before1 = line(raw, s1.oid), before2 = line(raw, s2.oid);
  const m = await moneyByDriver(db, DAY);
  const card = m.drivers[0];
  eq('19. Per driver: no mismatch for the two corrected deliveries; the real short payment is still one',
    card.mismatches.map((x) => x.order_id), [s3.oid]);
  eq('    the corrections are listed as information, frozen → corrected',
    card.owner_corrected.map((x) => [x.order_id, x.frozen_cents, x.corrected_cents]), [[s1.oid, 39500, 35500], [s2.oid, 34500, 29500]]);
  eq('    expected for the day is the corrected total', card.expected_cents, 35500 + 29500 + 29500);

  const g = await call(moneyApi.onRequestGet, '/api/operator/money?date=' + DAY);
  eq('20. MONEY (global) lists no AMOUNT MISMATCH for the corrected two',
    (g.data.needs_action_now || []).filter((x) => /MISMATCH/.test(x.reason)).map((x) => x.order_id), [s3.oid]);

  let r = await call(moneyApi.onRequestPost, '/api/operator/money', { route_stop_id: s1.sid, action: 'CASH_RECEIVED', amount_cents: 39500 });
  ok('21. the stale CONFIRM WHAT WAS TAKEN ($395) is refused', r.status === 409 && r.error.code === 'OWNER_ADJUSTED' &&
    r.error.authoritative_amount_cents === 35500, r.error);
  r = await call(moneyApi.onRequestPost, '/api/operator/money', { route_stop_id: s2.sid, action: 'ELECTRONIC_VERIFIED', amount_cents: 34500 });
  ok('    the stale CONFIRM THE CORRECT AMOUNT ($345) is refused', r.status === 409 && r.error.code === 'OWNER_ADJUSTED', r.error);
  r = await call(moneyApi.onRequestPost, '/api/operator/money', { route_stop_id: s1.sid, action: 'UNPAID_RESOLVED', resolution: 'WRITTEN_OFF' });
  ok('    a write-off over the correction is refused', r.status === 409, r.status);
  eq('    the ledger lines are exactly as the owner left them', [line(raw, s1.oid), line(raw, s2.oid)], [before1, before2]);
  eq('    and the payments too', raw.prepare(`SELECT verified_amount_cents FROM payment_status WHERE route_stop_id IN (?, ?) ORDER BY route_stop_id`).all(s1.sid, s2.sid).map((x) => x.verified_amount_cents), [35500, 29500]);
  r = await verify(call, s1.oid, 39500);
  ok('22. VERIFY at the stale $395 on Needs attention is refused by name (it would book +$40 UNCLASSIFIED)',
    r.status === 400 && r.error.reason === 'OWNER_ADJUSTED', r.error);
  eq('    nothing changed, and no cash was counted into the house at $395',
    [line(raw, s1.oid), custody(raw, s1.sid)], [before1, []]);
  r = await call(moneyApi.onRequestPost, '/api/operator/money', { route_stop_id: s2.sid, action: 'ELECTRONIC_VERIFIED', amount_cents: 29500 });
  ok('23. a confirm at the authoritative $295 is accepted', r.status === 200, r);
  eq('    and the line stays ADJUSTED at 295/295 (price-truth never moves it)', [line(raw, s2.oid).status, line(raw, s2.oid).amount_cents, line(raw, s2.oid).received_cents], ['ADJUSTED', 29500, 29500]);
  r = await verify(call, s1.oid, 35500);
  ok('24. VERIFY at the corrected $355 is accepted and keeps ADJUSTED', r.status === 200 && line(raw, s1.oid).status === 'ADJUSTED', [r.status, line(raw, s1.oid)]);
}

/* ================================================================= B5 */
console.log('\n== B5. a corrected balance says what happened to the money ==');
{
  const { raw, call } = await world();
  const [p, z] = route(raw, { id: 'b5', driver: 'drv_a', stops: [
    { due: 39500, ledger: { received: 35500, status: 'PARTIAL', paidRaw: 35500, diff: -4000 } },
    { due: 29500, ledger: { received: 0, status: 'UNPAID' } }
  ] });
  let r = await call(revenueApi.onRequestPost, '/api/operator/revenue', { id: 'rev_' + p.sid, correct_balance: { reason: 'INCORRECT_AMOUNT' } });
  ok('25. CORRECT BALANCE with $355 received', r.status === 200 && r.data.corrected, r.data);
  const l = raw.prepare(`SELECT status, amount_cents, received_cents, difference_cents, note FROM revenue_entries WHERE id = ?`).get('rev_' + p.sid);
  eq('    the old -$40 difference is gone', [l.status, l.amount_cents, l.received_cents, l.difference_cents], ['ADJUSTED', 35500, 35500, 0]);
  ok('    the note says $355 had been received, not "No payment was received"',
    /\$355\.00 had already been received; no new payment was recorded\./.test(l.note) && !/No payment was received/.test(l.note), l.note);
  ok('    and the answer says so too', /355\.00 had already been received/.test(r.data.note), r.data.note);
  r = await call(revenueApi.onRequestPost, '/api/operator/revenue', { id: 'rev_' + z.sid, correct_balance: { reason: 'DUPLICATE' } });
  ok('26. control: with nothing received it still says "No payment was received."',
    /No payment was received\./.test(raw.prepare(`SELECT note FROM revenue_entries WHERE id = ?`).get('rev_' + z.sid).note));

  /* A line corrected before the fix: stored as it was, shown as it is. */
  ins(raw, 'revenue_entries', { id: 'rev_legacy_corrected', occurred_date: DAY, amount_cents: 29500, received_cents: 29500, status: 'ADJUSTED',
    source_type: 'APP_DELIVERY', difference_cents: -5000, customer_name: 'ZZ Legacy',
    note: 'Delivery\nBalance corrected (INCORRECT_AMOUNT: fee was not charged; $295.00 paid.): was 345.00, now 295.00. No payment was received.',
    data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  const v = revenueApi.correctedView(raw.prepare(`SELECT * FROM revenue_entries WHERE id = 'rev_legacy_corrected'`).get());
  ok('27. a line corrected before the fix shows no old difference and an honest note',
    v.difference_cents === 0 && /now 295\.00\. \$295\.00 had already been received/.test(v.note) && !/No payment was received/.test(v.note), v);
  eq('    nothing stored was rewritten', raw.prepare(`SELECT difference_cents FROM revenue_entries WHERE id = 'rev_legacy_corrected'`).get().difference_cents, -5000);
}

/* ================================================================= LABOR */
console.log('\n== LABOR TIME NEEDS EVIDENCE: known, missing, what it costs; never invented ==');
{
  const { raw, db, call } = await world();
  const D = '2031-05-03';
  const at = (hhmm) => D + 'T' + hhmm + ':00.000Z';      // UTC fixtures; the rows read them back in Georgia time
  const mk = (rid, drv, { returnKind, returnAt, returnEvent = null, paid = false }) => {
    const [s] = route(raw, { id: rid, driver: drv, date: D, stops: [{ due: 29500 }] });
    raw.prepare(`UPDATE routes SET planned_schedule_json = ? WHERE id = ?`).run(JSON.stringify({ load_segments: [
      { segment: 1, last_finish: '12:58 PM', back_at_barn: '1:35 PM' }] }), rid);
    ins(raw, 'route_departures', { id: 'dep_' + rid, route_id: rid, driver_id: drv, delivery_date: D, departed_at: at('13:22'), created_at: TS, updated_at: TS });
    ins(raw, 'route_load_events', { id: 'le_' + rid, route_id: rid, driver_id: drv, delivery_date: D, load_index: 1, event: 'LEFT_BARN',
      client_created_at: at('13:22'), created_at: at('13:22') });
    if (returnEvent) ins(raw, 'route_load_events', { id: 'ler_' + rid, route_id: rid, driver_id: drv, delivery_date: D, load_index: 1,
      event: 'RETURNED_TO_BARN', client_created_at: returnEvent, created_at: returnEvent });
    ins(raw, 'completion_events', { event_id: 'ce_' + rid, route_stop_id: s.sid, event_type: 'COMPLETE', client_created_at: at('18:39'), server_received_at: at('18:39') });
    ins(raw, 'route_day_close', { route_id: rid, driver_id: drv, delivery_date: D, return_kind: returnKind, return_at: returnAt,
      closed_at: at('18:40'), received_at: at('18:40'), closed_by: 'DRIVER', recorded_late: 0, created_at: TS });
    ins(raw, 'employee_work', { id: 'wrk_' + rid, driver_id: drv, work_date: D, start_at: at('13:22'), end_at: at('18:40'), minutes: 318,
      source: 'APP_DERIVED', evidence: 'OBSERVED', route_id: rid, status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
    ins(raw, 'employee_compensation', { id: 'cmp_' + rid, driver_id: drv, work_id: 'wrk_' + rid, work_date: D, minutes: 318, hourly_cents: 1600,
      base_cents: 8480, owed_cents: 8480, paid_cents: paid ? 8480 : null, payment_status: paid ? 'PAID' : 'OWED', source: 'SYSTEM_DERIVED',
      status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
    return rid;
  };
  const stale = mk('l1', 'drv_a', { returnKind: 'BARN', returnAt: '2031-05-01T14:55:00.000Z' });          // carried over from an earlier day
  mk('l2', 'drv_b', { returnKind: 'BARN', returnAt: at('19:10'), returnEvent: at('19:10') });              // returned: known
  const paid = mk('l3', 'drv_c', { returnKind: null, returnAt: null, paid: true });                        // no return at all, already paid

  let rows = await laborEndUnknown(db);
  eq('28. two rows: the stale carried-over return and the day with none; not the day that came back', rows.map((x) => x.route_id).sort(), [stale, paid].sort());
  const r1 = rows.find((x) => x.route_id === stale);
  ok('    known: left, last delivery, finished at the customer, no return', /Left the barn 9:22 AM\. Last delivery 2:39 PM\. Finished the day 2:40 PM \(1 min after the last delivery/.test(r1.known), r1.known);
  ok('    missing: whether he drove back, and when', /drove back to the barn/.test(r1.missing), r1.missing);
  ok('    consequence: the $84.80 is a floor; the plan’s drive back was 37 min (about $9.87); nothing if he went home',
    /\$84\.80 pay/.test(r1.consequence) && /37 min \(about \$9\.87\)/.test(r1.consequence) && /nothing more is owed if he went home/.test(r1.consequence), r1.consequence);
  eq('    the planned drive back is read from the frozen plan, never guessed', [plannedDriveBackMinutes(null), plannedDriveBackMinutes('{"load_segments":[{"last_finish":"x"}]}')], [null, null]);
  const g = await call(truthApi.onRequestGet, '/api/operator/money-truth');
  eq('29. Needs attention counts them', g.data.counts.labor_time_needs_evidence, 2);

  let r = await call(truthApi.onRequestPost, '/api/operator/money-truth', { action: 'LABOR_END', route_id: stale, answer: 'RETURNED' });
  ok('30. DROVE BACK with no time is refused (no time is ever invented)', r.status === 400 && r.error.reason === 'RETURN_TIME_REQUIRED', r.error);
  r = await call(truthApi.onRequestPost, '/api/operator/money-truth', { action: 'LABOR_END', route_id: stale, answer: 'RETURNED', return_time: '14:00' });
  ok('    a time before he finished is refused', r.status === 400 && r.error.reason === 'RETURN_TIME_OUT_OF_RANGE', r.error);
  r = await call(truthApi.onRequestPost, '/api/operator/money-truth', { action: 'LABOR_END', route_id: stale, answer: 'RETURNED', return_time: '15:17' });
  ok('31. DROVE BACK at 15:17: 37 min, $9.87, added to the unpaid pay', r.status === 200 && r.data.extra_minutes === 37 &&
    r.data.extra_cents === 987 && r.data.added_to_pay === true, r.data);
  const c1 = raw.prepare(`SELECT owed_cents, adjustment_cents, adjustment_reason FROM employee_compensation WHERE id = 'cmp_l1'`).get();
  ok('    owed is $94.67 with the reason on the pay record', c1.owed_cents === 9467 && c1.adjustment_cents === 987 && /Drive back to the barn/.test(c1.adjustment_reason), c1);
  r = await call(truthApi.onRequestPost, '/api/operator/money-truth', { action: 'LABOR_END', route_id: stale, answer: 'NO_RETURN' });
  ok('    answering again changes nothing', r.data.already === true &&
    raw.prepare(`SELECT owed_cents FROM employee_compensation WHERE id = 'cmp_l1'`).get().owed_cents === 9467, r.data);
  ok('    the statement is kept against the route', raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = 'route' AND entity_id = ? AND action = 'LABOR_END_STATED'`).get(stale).n === 1);

  r = await call(truthApi.onRequestPost, '/api/operator/money-truth', { action: 'LABOR_END', route_id: paid, answer: 'RETURNED', return_time: '15:17' });
  ok('32. on a day already paid, the drive back is recorded and NOT added to the paid record; it says to enter it as ADDITIONAL hours',
    r.status === 200 && r.data.added_to_pay === false && /ADDITIONAL hours/.test(r.data.says) &&
    raw.prepare(`SELECT owed_cents, paid_cents FROM employee_compensation WHERE id = 'cmp_l3'`).get().owed_cents === 8480, r.data);
  rows = await laborEndUnknown(db);
  eq('33. both answered: no rows left', rows.length, 0);

  const { raw: raw2, db: db2, call: call2 } = await world();
  void raw2;
  const r2 = await call2(truthApi.onRequestPost, '/api/operator/money-truth', { action: 'LABOR_END', route_id: 'rte_nope', answer: 'NO_RETURN' });
  ok('34. a route that is not waiting on anyone is refused, by name', r2.status === 400 && r2.error.reason === 'NOT_OPEN', r2.error);
  void db2;
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
