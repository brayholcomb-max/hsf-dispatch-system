/* MONEY BACK OFFICE 1 — the day's money, answered once (MB1, 2026-09-22).
 *
 * The matrix the owner asked for: cash in and counted in, refreshes that must not resurrect it,
 * tips that are never HSF's, unknown collections that are never a driver's debt, pay from the
 * clock the driver actually kept, bonuses that cannot pay twice, and costs HSF can prove.
 *
 * Everything runs against the real schema in memory — every migration, every trigger. */
import { freshDb, ins } from './_memory-db.mjs';
import { dayMoney, dayMoneyOpen, openMoneyWords, hoursState } from '../../functions/_lib/day-money.mjs';
import { settleCashNotBanked } from '../../functions/_lib/money-evidence.mjs';
import { driverPaymentCustodyStatements, receivedCustodyStatements, depositStatement } from '../../functions/_lib/cash-custody.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what + (got === undefined ? '' : '  got=' + JSON.stringify(got))); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), a);

const DAY = '2031-05-17';
const TS = '2031-05-17T20:00:00.000Z';
let seq = 0;
const newId = (p) => p + '_' + (++seq).toString().padStart(4, '0');

/* One Saturday: a driver, a truck, a route, and the stops a test asks for. */
function world(stops) {
  const { raw, db } = freshDb();
  ins(raw, 'drivers', { id: 'drv_1', display_name: 'Bowman Hart', phone: '(555) 010-0001', active: 1,
    role: 'DRIVER', created_at: TS, updated_at: TS });
  ins(raw, 'routes', { id: 'rte_1', route_date: DAY, driver_id: 'drv_1', status: 'APPROVED',
    data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  stops.forEach((s, i) => {
    const oid = 'ord_' + i, sid = 'stp_' + i;
    ins(raw, 'orders', { id: oid, customer_name: 'Customer ' + i, canonical_key: oid, amount_due_cents: s.due,
      amount_override_cents: s.override === undefined ? null : s.override,
      distance_state: s.fee ? 'FEE_ACCEPTED' : null, distance_fee_cents: s.fee || null,
      order_status: 'COMPLETED', archived_at: null, pre_cutover: 0, data_mode: 'PRODUCTION',
      created_at: TS, updated_at: TS });
    ins(raw, 'route_stops', { id: sid, route_id: 'rte_1', order_id: oid, stop_sequence: i, status: 'COMPLETE',
      finalized_amount_cents: s.finalized === undefined ? null : s.finalized,
      data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    if (s.pay) {
      ins(raw, 'payment_status', { route_stop_id: sid, method: s.pay.method,
        verified_amount_cents: s.pay.amount === undefined ? null : s.pay.amount,
        tip_cents: s.pay.tip || 0, reconciliation_status: s.pay.recon || 'PENDING',
        custody_state: s.pay.custody || null, updated_at: TS });
    }
  });
  return { raw, db };
}
const stopId = (i) => 'stp_' + i;
const custody = (raw) => raw.prepare(`SELECT * FROM cash_custody ORDER BY created_at, id`).all();

console.log('\n== 1-3. cash at the door → custody → counted in → and it stays counted in ==');
{
  const { raw, db } = world([{ due: 29500, pay: { method: 'CASH', amount: 29500 } }]);
  await db.batch(driverPaymentCustodyStatements(db, { stopId: stopId(0), method: 'CASH', cents: 29500, newId, ts: TS }));
  let rows = custody(raw);
  eq('1. a cash delivery opens one custody row, held by the driver, at the counted figure',
    rows.map((r) => [r.status, r.held_by_kind, r.amount_cents, r.amount_source]),
    [['OPEN', 'DRIVER', 29500, 'VERIFIED']]);

  /* The business counts it in. */
  raw.prepare(`UPDATE payment_status SET custody_state = 'RECEIVED', reconciliation_status = 'RECONCILED' WHERE route_stop_id = ?`).run(stopId(0));
  await db.batch(receivedCustodyStatements(db, { stopId: stopId(0), ts: TS, who: 'BRAY', newId }));
  rows = custody(raw);
  eq('2. counting it in settles the driver row and carries the money on to HSF',
    rows.map((r) => [r.status, r.held_by_kind]), [['SETTLED', 'DRIVER'], ['OPEN', 'OWNER']]);

  const after = await dayMoneyOpen(db, DAY);
  eq('3. and the day reads as money accounted for', [after.open, after.open_deliveries], [false, 0]);

  /* 4. the same confirmation twice. */
  await db.batch(receivedCustodyStatements(db, { stopId: stopId(0), ts: TS, who: 'BRAY', newId }));
  eq('4. confirming the same cash twice does not double it',
    custody(raw).filter((r) => r.held_by_kind === 'OWNER').length, 1);

  const v = await dayMoney(db, DAY);
  eq('   and it is now cash in the house, waiting to be deposited', v.cash.to_deposit_cents, 29500);

  const dep = depositStatement(db, { ids: v.cash.to_deposit.map((d) => d.id), ts: TS, who: 'BRAY', reference: 'slip 12' });
  await dep.run();
  const v2 = await dayMoney(db, DAY);
  eq('   depositing it empties the queue', v2.cash.to_deposit_cents, 0);
  await dep.run();
  const v3 = await dayMoney(db, DAY);
  eq('   and depositing twice changes nothing', v3.cash.to_deposit_cents, 0);
  eq('   the deposit is recorded with its date and reference',
    custody(raw).filter((r) => r.held_by_kind === 'DEPOSITED').map((r) => [r.deposited_at, r.deposit_reference]),
    [[TS, 'slip 12']]);
}

console.log('\n== 5-6. tips are the driver’s money ==');
{
  const { raw, db } = world([{ due: 29500, pay: { method: 'CASH', amount: 29500, tip: 2000 } }]);
  await db.batch(driverPaymentCustodyStatements(db, { stopId: stopId(0), method: 'CASH', cents: 29500, newId, ts: TS }));
  eq('5. a cash tip is not part of the business cash the driver is holding',
    custody(raw)[0].amount_cents, 29500);
  const v = await dayMoney(db, DAY);
  ok('   and the settlement shows it as his', v.drivers[0].tips_kept_cents === 2000, v.drivers[0].tips_kept_cents);
}

console.log('\n== 7. an electronic payment is not physical cash ==');
{
  const { raw, db } = world([{ due: 29500, pay: { method: 'VENMO', amount: 29500 } }]);
  await db.batch(driverPaymentCustodyStatements(db, { stopId: stopId(0), method: 'VENMO', cents: 29500, newId, ts: TS }));
  eq('7. a Venmo payment opens no cash custody at all', custody(raw).length, 0);
  const open = await dayMoneyOpen(db, DAY);
  eq('   and it waits on verification, not on a driver',
    [open.awaiting_verification_deliveries, open.with_driver_deliveries], [1, 0]);
}

console.log('\n== 8. unknown stays unknown, and is never a debt ==');
{
  const { db } = world([{ due: 29500, pay: { method: 'CASH' } }]);
  const open = await dayMoneyOpen(db, DAY);
  eq('8. a delivery with no collected figure is counted, not priced',
    [open.unknown_collection_deliveries, open.with_driver_counted_cents], [1, 0]);
  const v = await dayMoney(db, DAY);
  eq('   and nothing is claimed to be in the driver’s pocket', v.cash.with_drivers_counted_cents, 0);
  ok('   the words say so plainly', /no collected figure/.test(openMoneyWords(open)), openMoneyWords(open));
}

console.log('\n== 9-11. the amount is the one the day agreed ==');
{
  const { db } = world([{ due: 20000, finalized: 29500, pay: { method: 'CASH' } }]);
  const open = await dayMoneyOpen(db, DAY);
  eq('9. a mixed/custom order uses the amount frozen at the door, not the order line',
    open.customer_owes_cents + open.awaiting_verification_cents, 0);
  const { db: db2 } = world([{ due: 29500, fee: 4000 }]);
  const o2 = await dayMoneyOpen(db2, DAY);
  eq('10. an accepted long-distance fee is part of what the customer owes', o2.customer_owes_cents, 33500);
  const { db: db3 } = world([{ due: 29500 }]);
  const o3 = await dayMoneyOpen(db3, DAY);
  eq('11. a fee that was never accepted is not', o3.customer_owes_cents, 29500);
}

console.log('\n== 12-13. pay comes from the clock, and a missing clock is not $0 ==');
{
  eq('12. recorded minutes pay at the hourly rate',
    hoursState({ minutes: 391, work_source: 'APP_DERIVED' }, 1600),
    { minutes: 391, basis: 'RECORDED', needs_review: false, why: null, labor_cents: 10427, hourly_cents: 1600 });
  const missing = hoursState({ minutes: null, closed_at: TS, departed_at: null, recorded_late: 0 }, 1600);
  eq('13. a day closed with no departure recorded needs review, and pays nothing automatically',
    [missing.labor_cents, missing.needs_review], [null, true]);
  ok('   and it says why', /no departure/i.test(missing.why), missing.why);
  const late = hoursState({ minutes: null, closed_at: TS, departed_at: TS, recorded_late: 1 }, 1600);
  ok('   a day closed the next morning says that instead', /later date/.test(late.why), late.why);
  const never = hoursState({ minutes: null, closed_at: null, departed_at: TS, recorded_late: 0 }, 1600);
  ok('   a day never finished says that', /never finished/.test(never.why), never.why);
}

console.log('\n== 14-16. review bonuses ==');
{
  const { raw, db } = world([{ due: 29500, pay: { method: 'CASH', amount: 29500, custody: 'RECEIVED', recon: 'RECONCILED' } }]);
  const bonus = (id, when) => {
    ins(raw, 'review_events', { id: 'rev_' + id, source: 'GOOGLE', rating: 5, confirmed_date: when,
      imported_at: TS });
    ins(raw, 'review_matches', { id: 'mat_' + id, review_event_id: 'rev_' + id, driver_id: 'drv_1',
      status: 'MATCHED', confidence: 'OPERATOR_CONFIRMED', created_at: TS });
    ins(raw, 'driver_bonuses', { id: 'bon_' + id, review_match_id: 'mat_' + id, driver_id: 'drv_1',
      amount_cents: 500, status: 'EARNED', created_at: TS });
  };
  bonus('new', '2031-05-01');
  let v = await dayMoney(db, DAY);
  eq('14. a qualifying review after the ledger cutover is one $5 bonus', v.drivers[0].bonus_cents, 500);
  bonus('old', '2026-09-01');
  v = await dayMoney(db, DAY);
  eq('15. a review from before HSF kept the ledger creates no payable', v.drivers[0].bonus_cents, 500);
  eq('   it is flagged to be checked before anybody is paid', v.drivers[0].bonus_advisory, 1);
  v = await dayMoney(db, DAY);
  eq('16. reading the day again does not add a second bonus', v.drivers[0].bonus_cents, 500);
}

console.log('\n== 17-18. paying a driver, and the day staying closed ==');
{
  const { raw, db } = world([{ due: 29500, pay: { method: 'CASH', amount: 29500, custody: 'RECEIVED', recon: 'RECONCILED' } }]);
  ins(raw, 'employee_work', { id: 'wrk_1', driver_id: 'drv_1', work_date: DAY, minutes: 390,
    source: 'APP_DERIVED', evidence: 'OBSERVED', status: 'RECORDED', data_mode: 'PRODUCTION',
    entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
  ins(raw, 'employee_compensation', { id: 'cmp_1', driver_id: 'drv_1', work_id: 'wrk_1', work_date: DAY,
    minutes: 390, hourly_cents: 1600, base_cents: 10400, bonus_cents: 0, adjustment_cents: 0,
    owed_cents: 10400, paid_cents: null, payment_status: 'OWED', status: 'RECORDED',
    source: 'SYSTEM_DERIVED', data_mode: 'PRODUCTION', entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
  let v = await dayMoney(db, DAY);
  eq('17a. the driver is ready to pay, at what the ledger says', [v.drivers[0].pay_state, v.drivers[0].owed_cents], ['READY_TO_PAY', 10400]);
  raw.prepare(`UPDATE employee_compensation SET paid_cents = 10400, payment_status = 'PAID', paid_method = 'VENMO', paid_at = ? WHERE id = 'cmp_1'`).run(TS);
  v = await dayMoney(db, DAY);
  eq('17b. once paid, it says paid, with the method', [v.drivers[0].pay_state, v.drivers[0].paid_method], ['PAID', 'VENMO']);

  /* 18. the day is closed out, and stays closed. */
  ins(raw, 'operator_obligations', { id: 'obl_1', type: 'DAY_REVIEW', entity_type: 'delivery_date',
    entity_id: DAY, summary: 'review', created_at: TS, completed_at: TS, completed_by: 'LYLE' });
  const open1 = await dayMoneyOpen(db, DAY);
  const open2 = await dayMoneyOpen(db, DAY);
  eq('18. a settled day does not reopen on the next read', [open1.open, open2.open, open2.settled], [false, false, true]);
}

{
  /* 18b. THE COMPLAINT ITSELF: a day with money genuinely still out, that a person closed out.
     It must stay closed however many times the screen is opened. */
  const { raw, db } = world([{ due: 29500, pay: { method: 'CASH' } }, { due: 10900 }]);
  const before = await dayMoneyOpen(db, DAY);
  eq('18b. before the review it says what is still out', [before.open, before.open_deliveries], [true, 2]);
  ins(raw, 'operator_obligations', { id: 'obl_2', type: 'DAY_REVIEW', entity_type: 'delivery_date',
    entity_id: DAY, summary: 'review', created_at: TS, completed_at: TS, completed_by: 'LYLE' });
  const a1 = await dayMoneyOpen(db, DAY), a2 = await dayMoneyOpen(db, DAY);
  eq('   once it is closed out it stays closed, on every read', [a1.open, a2.open], [false, false]);
  ok('   and the figures are still there to read', a2.open_deliveries === 2 && a2.settled === true, a2.open_deliveries);
}

{
  /* 18c. THE REAL WRITER, NOT A HAND-INSERTED ROW (OS1 finding 0.1). TODAY raises DAY_REVIEW and
     the day-review POST completes it; the money card must read what they wrote. The two rows
     above once said 'delivery_day', which is what the money read looked for and what nothing
     real ever writes, so the suite passed while every confirmed day reopened in production. */
  const { raw, db } = world([{ due: 29500, pay: { method: 'CASH' } }, { due: 10900 }]);
  ins(raw, 'operator_obligations', { id: 'obl_3', type: 'DAY_REVIEW', entity_type: 'delivery_date',
    entity_id: DAY, urgency: 'HIGH', summary: 'review', created_at: TS });
  const { confirmSettlement, daySettlement } = await import('../../functions/_lib/day-review.mjs');
  const before = await dayMoneyOpen(db, DAY);
  ok('18c. an unconfirmed day with money out is open', before.open === true && before.settled === false, before);
  await confirmSettlement(db, DAY, { by: 'LYLE' });
  const s1 = await daySettlement(db, DAY);
  const reads = [await dayMoneyOpen(db, DAY), await dayMoneyOpen(db, DAY), await dayMoneyOpen(db, DAY)];
  eq('   confirmed through confirmSettlement, the money card reads settled on every read',
    reads.map((r) => [r.open, r.settled]), [[false, true], [false, true], [false, true]]);
  ok('   and settled_at is the settlement the review wrote', reads[0].settled_at === (s1 && s1.completed_at), reads[0].settled_at);
}

console.log('\n== 19-20. costs HSF can prove ==');
{
  const { raw, db } = world([{ due: 29500, pay: { method: 'CASH', amount: 29500, custody: 'RECEIVED', recon: 'RECONCILED' } }]);
  ins(raw, 'employee_work', { id: 'wrk_1', driver_id: 'drv_1', work_date: DAY, minutes: 390,
    source: 'APP_DERIVED', evidence: 'OBSERVED', status: 'RECORDED', data_mode: 'PRODUCTION',
    entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
  ins(raw, 'employee_compensation', { id: 'cmp_1', driver_id: 'drv_1', work_id: 'wrk_1', work_date: DAY,
    minutes: 390, hourly_cents: 1600, base_cents: 10400, bonus_cents: 0, adjustment_cents: 0,
    owed_cents: 10400, paid_cents: 0, payment_status: 'OWED', status: 'RECORDED',
    source: 'SYSTEM_DERIVED', data_mode: 'PRODUCTION', entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
  ins(raw, 'expenses', { id: 'exp_1', amount_cents: 4200, description: 'Chainsaw chain',
    category: 'EQUIPMENT_TOOLS', business_date: DAY, occurred_at: TS, status: 'RECORDED',
    data_mode: 'PRODUCTION', created_by: 'BRAY', created_at: TS, updated_at: TS });
  const v1 = await dayMoney(db, DAY);
  eq('19. labour HSF worked out and an expense a person entered are both known costs, counted once',
    [v1.costs.labor_cents, v1.costs.recorded_expenses_cents, v1.costs.known_total_cents], [10400, 4200, 14600]);
  const v2 = await dayMoney(db, DAY);
  eq('20. reading it again does not duplicate either', v2.costs.known_total_cents, 14600);
  ok('   and what HSF cannot know stays unknown, never estimated',
    v2.costs.unknown.length === 0 || v2.costs.unknown.every((u) => typeof u === 'string'), v2.costs.unknown);
}

console.log('\n== 21. one concern, one figure ==');
{
  const { db } = world([
    { due: 29500, pay: { method: 'CASH', amount: 29500 } },
    { due: 10900, pay: { method: 'CASH' } },
    { due: 3900 }
  ]);
  const open = await dayMoneyOpen(db, DAY);
  eq('21. three different money problems are three counts of one day, not three definitions',
    [open.with_driver_deliveries, open.unknown_collection_deliveries, open.customer_owes_deliveries], [2, 1, 1]);
  ok('   and one sentence says all of it', /still with a driver/.test(openMoneyWords(open)), openMoneyWords(open));
}

console.log('\n== 22. the method was wrong, and the cash was never real ==');
{
  const { raw, db } = world([{ due: 29500, pay: { method: 'CASH', amount: 29500 } }]);
  await db.batch(driverPaymentCustodyStatements(db, { stopId: stopId(0), method: 'CASH', cents: 29500, newId, ts: TS }));
  await db.batch(driverPaymentCustodyStatements(db, { stopId: stopId(0), method: 'VENMO', cents: 29500, newId, ts: TS }));
  raw.prepare(`UPDATE payment_status SET method = 'VENMO' WHERE route_stop_id = ?`).run(stopId(0));
  eq('22. correcting cash to Venmo voids the cash nobody ever carried',
    custody(raw).map((r) => r.status), ['VOID']);
  const v = await dayMoney(db, DAY);
  eq('   and no driver is left holding it', v.cash.with_drivers_counted_cents, 0);
}

console.log('\n== the fixes this pass had to make ==');
{
  /* A bonus HSF decided reaches the pay packet, once. */
  const { raw, db } = world([{ due: 29500, pay: { method: 'CASH', amount: 29500, custody: 'RECEIVED', recon: 'RECONCILED' } }]);
  ins(raw, 'route_day_close', { route_id: 'rte_1', driver_id: 'drv_1', delivery_date: DAY,
    return_kind: 'BARN', return_at: TS, closed_at: TS, closed_by: 'drv_1', recorded_late: 0,
    stops_total: 1, stops_settled: 1, created_at: TS });
  ins(raw, 'employee_work', { id: 'wrk_9', driver_id: 'drv_1', work_date: DAY, minutes: 390,
    route_id: 'rte_1', day_close_id: 'rte_1',
    source: 'APP_DERIVED', evidence: 'OBSERVED', status: 'RECORDED', data_mode: 'PRODUCTION',
    entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
  const addBonus = (id, when) => {
    ins(raw, 'review_events', { id: 'rv_' + id, source: 'GOOGLE', rating: 5, confirmed_date: when, imported_at: TS });
    ins(raw, 'review_matches', { id: 'mt_' + id, review_event_id: 'rv_' + id, driver_id: 'drv_1',
      status: 'MATCHED', confidence: 'OPERATOR_CONFIRMED', created_at: TS });
    ins(raw, 'driver_bonuses', { id: 'bn_' + id, review_match_id: 'mt_' + id, driver_id: 'drv_1',
      amount_cents: 500, status: 'EARNED', created_at: TS });
  };
  addBonus('new', '2031-05-01');
  addBonus('old', '2026-09-01');
  const bo = await import('../../functions/_lib/back-office.mjs');
  const rel = await bo.releasePayForRoute(db, 'rte_1', { now: TS });
  const comp = raw.prepare(`SELECT * FROM employee_compensation`).all();
  eq('a released pay packet includes the bonus HSF’s own ledger decided',
    comp.map((c) => [c.bonus_cents, c.owed_cents]), [[500, 10400 + 500]]);
  eq('  and a review from before the ledger existed is not paid automatically',
    raw.prepare(`SELECT id FROM driver_bonuses WHERE compensation_id IS NULL`).all().map((b) => b.id),
    ['bn_old']);
  await bo.releasePayForRoute(db, 'rte_1', { now: TS });
  eq('  releasing twice pays the bonus once',
    raw.prepare(`SELECT COUNT(*) AS n FROM employee_compensation`).all()[0].n, 1);
  ok('  and the release said what it did', rel.created === true, rel.state);

  /* THE NEXT SATURDAY MUST NOT PAY IT AGAIN. A driver works most weeks; a bonus already in a pay
     packet is stamped with the packet it went into, so the following week's release cannot see
     it. Without that stamp the same $5 is paid every week for ever. */
  const DAY2 = '2031-05-24';
  ins(raw, 'routes', { id: 'rte_2', route_date: DAY2, driver_id: 'drv_1', status: 'APPROVED',
    data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_day_close', { route_id: 'rte_2', driver_id: 'drv_1', delivery_date: DAY2,
    return_kind: 'BARN', return_at: TS, closed_at: TS, closed_by: 'drv_1', recorded_late: 0,
    stops_total: 0, stops_settled: 0, created_at: TS });
  ins(raw, 'employee_work', { id: 'wrk_10', driver_id: 'drv_1', work_date: DAY2, minutes: 300,
    route_id: 'rte_2', day_close_id: 'rte_2', source: 'APP_DERIVED', evidence: 'OBSERVED',
    status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
  await bo.releasePayForRoute(db, 'rte_2', { now: TS });
  eq('  and next Saturday does not pay the same bonus again (G)',
    raw.prepare(`SELECT work_date, bonus_cents FROM employee_compensation ORDER BY work_date`).all()
      .map((c) => [c.work_date, c.bonus_cents]),
    [[DAY, 500], [DAY2, 0]]);
}

{
  /* Counting cash in through the back-office door: the tip survives and the ledger hears. */
  const { raw, db } = world([{ due: 29500, pay: { method: 'CASH', amount: 29500, tip: 2000 } }]);
  await db.batch(driverPaymentCustodyStatements(db, { stopId: stopId(0), method: 'CASH', cents: 29500, newId, ts: TS }));
  ins(raw, 'revenue_entries', { id: 'rev_1', occurred_date: DAY, amount_cents: 29500,
    received_cents: 0, status: 'AWAITING_CONFIRMATION', payment_method: 'CASH', order_id: 'ord_0',
    route_stop_id: stopId(0), driver_id: 'drv_1', source_type: 'DELIVERY', source_key: 'HSF-ORDER-ord_0',
    data_mode: 'PRODUCTION', created_by: 'SYSTEM', created_at: TS, updated_at: TS });
  const mt = await import('../../functions/_lib/money-truth.mjs');
  const res = await mt.recordPaymentTruth(db, { orderId: 'ord_0', paidCents: 29500,
    method: 'CASH', source: 'OPERATOR', actor: 'BRAY', reason: 'counted it in' });
  const pay = raw.prepare(`SELECT * FROM payment_status WHERE route_stop_id = ?`).all(stopId(0))[0];
  ok('verifying a payment never takes the driver’s tip', pay.tip_cents === 2000, { ok: res && res.ok, tip: pay.tip_cents });
  eq('  and the cash ledger hears about it: settled, and carried on to HSF',
    custody(raw).map((c) => c.status + '/' + c.held_by_kind).sort(), ['OPEN/OWNER', 'SETTLED/DRIVER']);
  const open = await dayMoneyOpen(db, DAY);
  eq('  so the day stops reporting cash the screen just counted in', open.with_driver_deliveries, 0);
}

console.log('\n== what HSF never does with money ==');
{
  const { db } = world([{ due: 29500, pay: { method: 'CASH', amount: 29500, tip: 30500 } }]);
  const v = await dayMoney(db, DAY);
  ok('a tip never enters any HSF figure, however large it is',
    v.cash.with_drivers_counted_cents === 0 && v.position.known_costs_cents === 0, v.position);
  ok('a day’s position is withheld while anything is missing', v.position.contribution_cents === null, v.position.contribution_cents);
  ok('and it says plainly that it is not profit', /not profit/i.test(v.position.basis), v.position.basis);
}

console.log('\n== CASH COUNTED, NOT BANKED: the summary and Needs attention read one figure (5.0H.119.1) ==');
{
  /* The exact state production has: the cash was counted in (payment RECEIVED, $295 verified) and no custody
     row says where it is. Needs attention asks about it; the day's summary used to say $0 to bank and
     "all the money is accounted for". */
  const { raw, db } = world([{ due: 29500, pay: { method: 'CASH', amount: 29500, custody: 'RECEIVED', recon: 'RECONCILED' } }]);
  eq('0. the fixture is the state: counted in, and no custody row at all', custody(raw).length, 0);
  const asked = await (await import('../../functions/_lib/money-evidence.mjs')).cashNotBanked(db);
  eq('   Needs attention asks about exactly this delivery', asked.map((x) => [x.route_stop_id, x.counted_cents]), [[stopId(0), 29500]]);
  let v = await dayMoney(db, DAY);
  eq('a. the summary’s Cash to bank is the counted amount', v.summary.cash_to_bank_cents, 29500);
  eq('   and it is the same figure Needs attention shows', v.summary.cash_to_bank_cents, asked.reduce((n, x) => n + x.counted_cents, 0));
  eq('b. the day is NOT accounted for', v.summary.accounted_for, false);
  ok('   and the sentence never says it is', !/accounted for/.test(v.summary.line), v.summary.line);
  ok('   it names the amount instead', /\$295\.00 of cash is counted and not banked/.test(v.summary.line), v.summary.line);
  eq('   the day itself is still closable (cash in the house never held a close open)', v.open.open_deliveries, 0);

  /* Saying "in the house" moves it onto the deposit list: the same dollars, now from the custody row. */
  await settleCashNotBanked(db, { stopId: stopId(0), where: 'HOUSE', who: 'BRAY', now: '2031-05-18T15:00:00.000Z' });
  v = await dayMoney(db, DAY);
  eq('c. in the house: still to bank, once (not counted twice)', [v.summary.cash_to_bank_cents, v.cash.to_deposit_cents, v.summary.cash_to_bank_unplaced_cents], [29500, 29500, 0]);
  eq('   and still not accounted for', v.summary.accounted_for, false);

  /* Depositing it ends the trail. */
  await depositStatement(db, { ids: v.cash.to_deposit.map((d) => d.id), ts: '2031-05-18T15:00:00.000Z', who: 'BRAY', reference: 'slip 7' }).run();
  v = await dayMoney(db, DAY);
  eq('d. banked: nothing to bank, and now the day is accounted for', [v.summary.cash_to_bank_cents, v.summary.accounted_for], [0, true]);
  ok('   with the plain sentence', /^All the money for this day is accounted for\.$/.test(v.summary.line), v.summary.line);
}
{
  /* Banked on a stated date straight from Needs attention. */
  const { db } = world([{ due: 29500, pay: { method: 'CASH', amount: 29500, custody: 'RECEIVED', recon: 'RECONCILED' } }]);
  const r = await settleCashNotBanked(db, { stopId: stopId(0), where: 'BANKED', depositedOn: DAY, who: 'BRAY', now: '2031-05-18T15:00:00.000Z' });
  const v = await dayMoney(db, DAY);
  eq('e. "banked" from Needs attention: the summary agrees', [r.ok, v.summary.cash_to_bank_cents, v.summary.accounted_for], [true, 0, true]);
}
{
  /* A different day’s unplaced cash is not this day’s. */
  const { db } = world([{ due: 29500, pay: { method: 'CASH', amount: 29500, custody: 'RECEIVED', recon: 'RECONCILED' } }]);
  const other = await dayMoney(db, '2031-05-24');
  eq('f. another day’s summary does not borrow it', other.summary.cash_to_bank_cents, 0);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
