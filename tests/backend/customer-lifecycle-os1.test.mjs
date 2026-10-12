/* OS1 FIELD LANE — ONE CUSTOMER, ONE CONCERN; AND A CONCERN THAT ENDS STAYS ENDED.
 *
 * WHAT THIS HOLDS (plan E CL-1 / CL-3, owner corrections 2026-09-27):
 *
 *   on the delivery day, a replan's "tell them their delivery changed" card and the live
 *     promise-risk card for the same customer are ONE card (the promise owns day D), even when the
 *     promise card is urgent; on D-1 the update card still stands on its own
 *   a make-good owed to a customer and that customer's other cards are one concern (the make-good)
 *   service recovery has terminal states and they never resurrect across later days:
 *     a completed make-good closes its case; a person's alternative settlement closes it;
 *     a cancelled make-good order makes the case owed again (visible, never silently closed)
 *   the review request never opens while HSF owes the customer something, and is eligible afterwards
 *   (it is never sent by itself)
 *
 *   node tests/backend/customer-lifecycle-os1.test.mjs     (real schema in memory, no server)
 */
import { freshDb, ins } from './_memory-db.mjs';
import { oneCardPerCustomer } from '../../functions/_lib/customer-concern.mjs';
import { closeDeliveredRecoveries, resolveRecovery, RESOLUTIONS, isStillOwed }
  from '../../functions/_lib/service-recovery-close.mjs';
import { openServiceRecovery, backOfficeNeeds } from '../../functions/_lib/back-office.mjs';
import { STAGES } from '../../functions/_lib/review-consent.mjs';
import { followUpFor, OUTCOMES } from '../../functions/_lib/customer-follow-up.mjs';
import { recordCommunication } from '../../functions/_lib/comms.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

console.log('\n== one delivery-day concern is one card ==');
{
  const cards = [
    { type: 'PROMISE_AT_RISK', order_id: 'o1', route_stop_id: 's1', urgent: true, severity: 'CRITICAL' },
    { type: 'CUSTOMER_MESSAGE_UPDATE', order_id: 'o1', route_stop_id: 's1', severity: 'HARD' },
    { type: 'CUSTOMER_MESSAGE_UPDATE', order_id: 'o2', route_stop_id: 's2', severity: 'HARD' },
    { type: 'MONEY_UNPAID', order_id: 'o1' }
  ];
  const g = oneCardPerCustomer(cards);
  const about = (id) => g.kept.filter((c) => c.order_id === id && c.type !== 'MONEY_UNPAID').map((c) => c.type);
  eq('an urgent promise and a replan update for one customer: one card, the promise', about('o1'), ['PROMISE_AT_RISK']);
  ok('  the update is kept in the record, behind it',
     g.hidden.some((c) => c.type === 'CUSTOMER_MESSAGE_UPDATE' && c.order_id === 'o1' && c.hidden_behind === 'CUSTOMER_UPDATE'), g.hidden);
  eq('a customer with only a replan update (D-1) still gets that card', about('o2'), ['CUSTOMER_MESSAGE_UPDATE']);
  ok('money is never folded into the customer card', g.kept.some((c) => c.type === 'MONEY_UNPAID'));

  const calm = oneCardPerCustomer([
    { type: 'PROMISE_AT_RISK', order_id: 'o1', severity: 'WARN' },
    { type: 'CUSTOMER_MESSAGE_UPDATE', order_id: 'o1', severity: 'HARD' }]);
  eq('a non-urgent promise and an update: still one card', calm.kept.map((c) => c.type), ['PROMISE_AT_RISK']);
}

console.log('\n== a make-good and the same customer\'s other cards are one concern ==');
{
  const g = oneCardPerCustomer([
    { type: 'SERVICE_RECOVERY_DUE', service_recovery_id: 'rec_1', concern_order_id: 'ord_1', severity: 'WARN' },
    { type: 'PROBLEM_COMPLAINT', order_id: 'ord_1', severity: 'WARN' },
    { type: 'REVIEW_REQUEST_AVAILABLE', order_id: 'ord_1', severity: 'INFO' }]);
  eq('the make-good is the one card', g.kept.map((c) => c.type), ['SERVICE_RECOVERY_DUE']);
  eq('  and says two more things wait behind it', g.kept[0].also_about_this_customer, 2);
}

/* ---------------------------------------------------------------- the real schema */
const DAY = '2031-05-17', TS = '2031-05-17T20:00:00.000Z';
const dayMs = 86400000;
const NOW0 = Date.parse('2031-05-19T15:00:00.000Z');
function world() {
  const { raw, db } = freshDb();
  ins(raw, 'drivers', { id: 'drv_1', display_name: 'ZZ Arlo', phone: '(555) 010-0111', active: 1,
    role: 'DRIVER', created_at: TS, updated_at: TS });
  ins(raw, 'routes', { id: 'rte_1', route_date: DAY, driver_id: 'drv_1', status: 'APPROVED',
    data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'orders', { id: 'ord_1', customer_name: 'Orrin Cedarby', canonical_key: 'ord_1',
    phone: '(555) 010-0112', amount_due_cents: 29500, order_status: 'COMPLETED', planned_date: DAY,
    requested_date: DAY, pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: 'stp_1', route_id: 'rte_1', order_id: 'ord_1', stop_sequence: 0,
    status: 'COMPLETE', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'service_recovery', { id: 'rec_1', original_order_id: 'ord_1', original_date: DAY,
    reason: 'Stacking was not finished.', status: 'OPEN', pricing_treatment: 'COMPLIMENTARY',
    package: 'FRESHMAN', quantity: 1, data_mode: 'PRODUCTION', entered_by: 'BRAY',
    created_at: TS, updated_at: TS });
  return { raw, db };
}
/* The review request's stage for the delivery, from the one module the queue reads (day-after-1). */
const reviewStage = async (db, order, now) =>
  (await followUpFor(db, order, { today: new Date(now).toISOString().slice(0, 10), actor: 'BRAY' })).review_state;
const orderRow = (db) => db.prepare(`SELECT * FROM orders WHERE id = 'ord_1'`).first();
const recRow = (db) => db.prepare(`SELECT * FROM service_recovery WHERE id = 'rec_1'`).first();
const checkedIn = async (db) => {
  await recordCommunication(db, { orderId: 'ord_1', type: 'FOLLOW_UP_SENT', actorId: 'BRAY', occurredAt: '2031-05-18T15:00:00.000Z' });
  await recordCommunication(db, { orderId: 'ord_1', type: OUTCOMES.PROBLEM, actorId: 'BRAY', occurredAt: '2031-05-18T16:00:00.000Z' });
};
/* The later days a resurrected case would show up on. */
const LATER = [1, 8, 30].map((d) => NOW0 + d * dayMs);

console.log('\n== the back-office card names its customer for the grouping ==');
{
  const { db } = world();
  const needs = await backOfficeNeeds(db, { now: NOW0 });
  const card = needs.find((n) => n.type === 'SERVICE_RECOVERY_DUE');
  eq('the make-good card carries the customer\'s order', card && card.concern_order_id, 'ord_1');
}

console.log('\n== a completed make-good closes its case, and it stays closed ==');
{
  const { raw, db } = world();
  await checkedIn(db);
  eq('while HSF owes them, nobody asks about a review',
     await reviewStage(db, await orderRow(db), NOW0), STAGES.ISSUE_OPEN);
  ins(raw, 'orders', { id: 'ord_mg', customer_name: 'Orrin Cedarby', canonical_key: 'ord_mg',
    amount_due_cents: 0, amount_override_cents: 0, order_status: 'COMPLETED', planned_date: '2031-05-24',
    requested_date: '2031-05-24', pricing_treatment: 'COMPLIMENTARY', service_recovery_id: 'rec_1',
    pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  raw.prepare(`UPDATE service_recovery SET fulfilled_order_id = 'ord_mg', status = 'SCHEDULED' WHERE id = 'rec_1'`).run();
  const closed = await closeDeliveredRecoveries(db, { now: '2031-05-24T18:00:00.000Z' });
  eq('the delivered make-good closes the case', closed.ids, ['rec_1']);
  const r = await recRow(db);
  eq('  as FULFILLED, MAKE_GOOD_DELIVERED', [r.status, r.resolution], ['FULFILLED', 'MAKE_GOOD_DELIVERED']);
  for (const t of LATER) {
    const again = await closeDeliveredRecoveries(db, { now: new Date(t).toISOString() });
    ok('  ' + new Date(t).toISOString().slice(0, 10) + ': nothing reopens or re-closes', again.closed === 0, again);
    ok('    not owed', !isStillOwed(await recRow(db)));
    ok('    no make-good card', !(await openServiceRecovery(db)).some((x) => x.id === 'rec_1'));
    const v = await reviewStage(db, await orderRow(db), t);
    ok('    the review request is eligible again (the issue is settled, whatever they said)',
       v === STAGES.REQUEST_DUE, v);
  }
}

console.log('\n== a person\'s alternative settlement is terminal, and stays so ==');
{
  const { db } = world();
  await checkedIn(db);
  const res = await resolveRecovery(db, { id: 'rec_1', resolution: RESOLUTIONS.REFUND_OR_CREDIT,
    note: 'Test fixture: credited on the next order.', actor: 'BRAY', now: '2031-05-19T15:00:00.000Z' });
  ok('settled as a refund or credit', res.ok && res.status === 'FULFILLED', res);
  const second = await resolveRecovery(db, { id: 'rec_1', resolution: RESOLUTIONS.NO_ACTION_NEEDED, actor: 'OPERATOR' });
  ok('  a second answer does not overwrite the first', second.already === true &&
     (await recRow(db)).resolution === 'REFUND_OR_CREDIT', second);
  for (const t of LATER) {
    await closeDeliveredRecoveries(db, { now: new Date(t).toISOString() });
    ok('  ' + new Date(t).toISOString().slice(0, 10) + ': still settled', !isStillOwed(await recRow(db)));
    const f = await followUpFor(db, await orderRow(db), { today: new Date(t).toISOString().slice(0, 10) });
    ok('    the check-in is not blocked by an open issue', f.issue_open === false && f.hold !== 'OPEN_SERVICE_ISSUE', f.hold);
  }
}

console.log('\n== a cancelled make-good is owed again, never silently closed ==');
{
  const { raw, db } = world();
  ins(raw, 'orders', { id: 'ord_mg2', customer_name: 'Orrin Cedarby', canonical_key: 'ord_mg2',
    amount_due_cents: 0, amount_override_cents: 0, order_status: 'CANCELED', planned_date: '2031-05-24',
    requested_date: '2031-05-24', pricing_treatment: 'COMPLIMENTARY', service_recovery_id: 'rec_1',
    pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  raw.prepare(`UPDATE service_recovery SET fulfilled_order_id = 'ord_mg2', status = 'SCHEDULED' WHERE id = 'rec_1'`).run();
  await closeDeliveredRecoveries(db, { now: '2031-05-25T18:00:00.000Z' });
  ok('the case is still owed (a cancelled delivery made nothing)', isStillOwed(await recRow(db)));
  const owed = (await openServiceRecovery(db, { includeScheduled: false })).find((x) => x.id === 'rec_1');
  ok('  and it is back on the list as owed, not hidden as "scheduled"', owed && owed.live_fulfilment === false, owed);
  const needs = await backOfficeNeeds(db, { now: NOW0 });
  ok('  so Lyle has the one card for it', needs.some((n) => n.type === 'SERVICE_RECOVERY_DUE' && n.service_recovery_id === 'rec_1'));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
