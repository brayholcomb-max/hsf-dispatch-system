/* THE BUSINESS MONEY CLOSEOUT, AND A CLOSED DAY STAYING CLOSED (OS1-C, 2026-09-27).
 *
 * The end of a delivery day in the owner's order: the money back (cash with a driver, electronic
 * payments nobody checked, deliveries where nobody reported what was paid), drivers paid, then
 * DAY CLOSED. Tips and driver pay are carried beside business money and never in it. Owner
 * decisions pinned here: banking the cash does not hold MONEY BACK open, and a day may close with
 * a named customer balance still owed (named on the confirm). Then the resurrection barrage (F R1):
 * late money, a later day, TODAY re-derived many times, and the day stays closed.
 *
 * M-tier: the real schema in memory, the real `_lib`, the real day-review handler and TODAY.
 *
 *   node tests/backend/day-closeout.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { dayMoney, dayMoneyOpen } from '../../functions/_lib/day-money.mjs';
import { daySettlement, daysNeedingReview } from '../../functions/_lib/day-review.mjs';
import { driverPaymentCustodyStatements } from '../../functions/_lib/cash-custody.mjs';
import { recordPaymentTruth } from '../../functions/_lib/money-truth.mjs';
import { deriveObligations } from '../../functions/_lib/obligations.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { onRequestPost as dayReviewPost } from '../../functions/api/operator/day-review.js';
import { onRequestPost as backOfficePost } from '../../functions/api/operator/back-office.js';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

/* A day in the recent past, so the real catch-up (30 days back from the real today) sees it.
   The database is private to this process, so nothing else can be on it. */
const TODAY = businessToday();
const D = addDays(TODAY, -2);
const TS = D + 'T21:00:00.000Z';
const { raw, db } = freshDb();
let seq = 0;
const newId = (p) => p + '_' + (++seq).toString().padStart(4, '0');

const LYLE = 'hsfo_test_lyle_closeout', BRAY = 'hsfo_test_bray_closeout';
ins(raw, 'operator_devices', { id: 'opd_j', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE), active: 1, created_at: TS });
ins(raw, 'operator_devices', { id: 'opd_b', identity: 'BRAY', device_token_hash: await sha256Hex(BRAY), active: 1, created_at: TS });

/* Two drivers, four doorsteps, one of each shape of open money. */
const STOPS = [
  { key: 'cedarby', driver: 'drv_arlo', name: 'ZZ Orrin Cedarby', due: 29500, pay: { method: 'CASH', amount: 29500, tip: 1500 }, custody: true },
  { key: 'pellham', driver: 'drv_arlo', name: 'ZZ Dana Pellham', due: 19900, pay: { method: 'VENMO', amount: 19900, recon: 'PENDING' } },
  { key: 'ashgrove', driver: 'drv_quill', name: 'ZZ Lee Ashgrove', due: 24500, pay: { method: 'CASH', amount: null }, custody: true },
  { key: 'thornwell', driver: 'drv_quill', name: 'ZZ Hazel Thornwell', due: 10900, pay: { method: 'UNPAID' } },
  { key: 'wrenfield', driver: 'drv_quill', name: 'ZZ Ada Wrenfield', due: 19900, pay: null }
];
for (const [id, name] of [['drv_arlo', 'ZZ Arlo Pemberton'], ['drv_quill', 'ZZ Quill Ashby']]) {
  ins(raw, 'drivers', { id, display_name: name, phone: '(555) 010-01' + (id === 'drv_arlo' ? '31' : '32'), active: 1,
    role: 'DRIVER', created_at: TS, updated_at: TS });
  ins(raw, 'routes', { id: 'rte_' + id, route_date: D, driver_id: id, status: 'APPROVED', data_mode: 'PRODUCTION',
    created_at: TS, updated_at: TS });
  const dep = D + 'T12:00:00.000Z', close = D + 'T17:30:00.000Z';
  ins(raw, 'route_departures', { id: 'dep_' + id, route_id: 'rte_' + id, driver_id: id, delivery_date: D,
    departed_at: dep, created_at: TS, updated_at: TS });
  ins(raw, 'route_day_close', { route_id: 'rte_' + id, driver_id: id, delivery_date: D, return_kind: 'BARN',
    return_at: close, closed_at: close, closed_by: id, recorded_late: 0, stops_total: 2, stops_settled: 2,
    money_handoff: 'DONE', created_at: TS });
  ins(raw, 'employee_work', { id: 'wrk_' + id, driver_id: id, work_date: D, minutes: 330, route_id: 'rte_' + id,
    day_close_id: 'rte_' + id, source: 'APP_DERIVED', evidence: 'OBSERVED', status: 'RECORDED',
    data_mode: 'PRODUCTION', entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
}
for (const [i, s] of STOPS.entries()) {
  const oid = 'ord_' + s.key, sid = 'stp_' + s.key;
  ins(raw, 'orders', { id: oid, customer_name: s.name, canonical_key: oid, amount_due_cents: s.due,
    order_status: 'COMPLETED', archived_at: null, pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: sid, route_id: 'rte_' + s.driver, order_id: oid, stop_sequence: i + 1, status: 'COMPLETE',
    data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'revenue_entries', { id: 'rev_' + s.key, occurred_date: D, amount_cents: s.due, received_cents: 0,
    status: 'AWAITING_CONFIRMATION', payment_method: s.pay ? s.pay.method : null, order_id: oid, route_stop_id: sid,
    driver_id: s.driver, source_type: 'DELIVERY', source_key: 'HSF-ORDER-' + oid, data_mode: 'PRODUCTION',
    created_by: 'SYSTEM', created_at: TS, updated_at: TS });
  if (s.pay) {
    ins(raw, 'payment_status', { route_stop_id: sid, method: s.pay.method,
      verified_amount_cents: s.pay.amount === undefined ? null : s.pay.amount, tip_cents: s.pay.tip || 0,
      reconciliation_status: s.pay.recon || 'PENDING', custody_state: null, updated_at: TS });
  }
  if (s.custody) {
    await db.batch(driverPaymentCustodyStatements(db, { stopId: sid, method: 'CASH',
      cents: s.pay.amount === null ? null : s.pay.amount, newId, ts: TS }));
  }
}
const due = (key) => raw.prepare(`SELECT amount_due_cents AS c FROM orders WHERE id = ?`).get('ord_' + key).c;

const handler = async (fn, token, body) => {
  const res = await fn({ request: new Request('https://x/api', { method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
  const j = await res.json();
  return { status: res.status, body: j.data || j };
};

console.log('\n== the day as the drivers left it ==');
{
  const m = await dayMoney(db, D);
  const c = m.closeout;
  eq('three kinds of money are not back: cash with a driver, an unchecked Venmo, unreported amounts',
    [c.cash_with_driver.deliveries, c.electronic_unverified.deliveries, c.amount_unreported.deliveries, c.money_back_kinds],
    [2, 1, 2, 3]);
  ok('  a delivery with no payment recorded at all is unreported, never a named debt',
    !c.customer_unpaid.customers.some((x) => /Wrenfield/.test(x.name)), c.customer_unpaid);
  eq('  the cash a driver counted is a figure; the uncounted one is only a count',
    c.cash_with_driver.counted_cents, due('cedarby'));
  eq('  the unchecked Venmo is its figure', c.electronic_unverified.cents, due('pellham'));
  eq('the customer who paid nothing is named, with the balance', c.customer_unpaid.customers.map((x) => [x.name, x.cents]),
    [['ZZ Hazel Thornwell', due('thornwell')]]);
  eq('tips are the driver’s, carried beside the money', c.tips_cents, 1500);
  ok('  and never counted in business money', !Object.values(m.open).includes(due('cedarby') + 1500), m.open);
  ok('driver pay is its own figure', c.driver_pay.owed_cents === m.drivers.reduce((t, d) => t + d.owed_cents, 0) && c.driver_pay.owed_cents > 0, c.driver_pay);
  eq('nothing can close yet', [c.money_back, c.drivers_paid, c.can_close, c.closed], [false, false, false, false]);
}

console.log('\n== money back ==');
{
  const a = await recordPaymentTruth(db, { orderId: 'ord_cedarby', paidCents: due('cedarby'), method: 'CASH', source: 'OPERATOR', actor: 'BRAY', reason: 'counted in' });
  const b = await recordPaymentTruth(db, { orderId: 'ord_pellham', paidCents: due('pellham'), method: 'VENMO', source: 'OPERATOR', actor: 'BRAY', reason: 'in the account' });
  const c1 = await recordPaymentTruth(db, { orderId: 'ord_ashgrove', paidCents: due('ashgrove'), method: 'CASH', source: 'OPERATOR', actor: 'BRAY', reason: 'Quill says he took the full amount' });
  const d1 = await recordPaymentTruth(db, { orderId: 'ord_wrenfield', paidCents: due('wrenfield'), method: 'ZELLE', source: 'OPERATOR', actor: 'BRAY', reason: 'in the account' });
  ok('setup: all four recorded through money truth', a.ok && b.ok && c1.ok && d1.ok, [a, b, c1, d1]);
  const m = await dayMoney(db, D);
  const c = m.closeout;
  eq('the money is back', [c.money_back, c.money_back_kinds], [true, 0]);
  ok('  with cash in the house not banked yet, which does not hold it open', c.cash_to_deposit_cents > 0 && /does not hold the day open/.test(c.words.deposit), c);
  ok('  and a customer still owing, which does not hold it open either', c.customer_unpaid.cents === due('thornwell'), c.customer_unpaid);
  eq('  the tip survived every count', c.tips_cents, 1500);
  eq('drivers are not paid, so the day cannot close', [c.drivers_paid, c.can_close], [false, false]);
}

console.log('\n== drivers paid ==');
{
  const rel = await handler(backOfficePost, BRAY, { sweep_unpaid: true });
  ok('setup: pay released for both closed days', rel.status === 200 && rel.body.released.length === 2, rel.body);
  const comps = raw.prepare(`SELECT id FROM employee_compensation ORDER BY driver_id`).all();
  const m0 = await dayMoney(db, D);
  eq('pay released, nobody paid yet: DRIVERS PAID is not done', [m0.closeout.drivers_paid, m0.closeout.driver_pay.unpaid_drivers.length], [false, 2]);
  for (const c of comps) {
    const p = await handler(backOfficePost, BRAY, { pay: { compensation_id: c.id, method: 'VENMO' } });
    ok('setup: paid ' + c.id, p.status === 200 && p.body.paid === true, p.body);
  }
  const m = await dayMoney(db, D);
  eq('every driver PAID, and the day may close', [m.closeout.drivers_paid, m.closeout.driver_pay.unpaid_cents, m.closeout.can_close], [true, 0, true]);
  ok('  the close names what it closes with', /Closing with: ZZ Hazel Thornwell still owes \$109\.00/.test(m.closeout.words.close), m.closeout.words.close);
}

console.log('\n== DAY CLOSED, even when TODAY never derived the review first ==');
{
  const open = raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations WHERE type = 'DAY_REVIEW'`).get().n;
  eq('no DAY_REVIEW row exists yet (nobody loaded TODAY)', open, 0);
  const r = await handler(dayReviewPost, LYLE, { date: D });
  ok('Lyle confirms the day', r.status === 200 && r.body.settled === true, r.body);
  eq('  the confirm names the balance it closed with', (r.body.closing_with || []).map((x) => x.name), ['ZZ Hazel Thornwell']);
  const s = await daySettlement(db, D);
  ok('  and the settlement is really stored (it used to answer "settled" and store nothing)', !!(s && s.completed_at), s);
  const audit = raw.prepare(`SELECT after_json FROM audit_log WHERE action = 'DAY_SETTLEMENT_CONFIRMED'`).all();
  ok('  the audit carries the named balance', audit.length === 1 && /Thornwell/.test(audit[0].after_json), audit);
  const m = await dayMoney(db, D);
  eq('the closeout reads closed', [m.closeout.closed, m.closeout.can_close], [true, false]);
}

console.log('\n== and it never comes back ==');
{
  const s0 = await daySettlement(db, D);
  /* Late money on the closed day: the balance is paid a week later. */
  const late = await recordPaymentTruth(db, { orderId: 'ord_thornwell', paidCents: due('thornwell'), method: 'CASH', source: 'OPERATOR', actor: 'BRAY', reason: 'paid late' });
  ok('setup: the late payment is recorded', late.ok, late);
  /* A later delivery day happens and finishes. */
  const D2 = addDays(TODAY, -1);
  ins(raw, 'routes', { id: 'rte_later', route_date: D2, driver_id: 'drv_arlo', status: 'APPROVED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'orders', { id: 'ord_later', customer_name: 'ZZ Wren Hollister', canonical_key: 'ord_later', amount_due_cents: 29500,
    order_status: 'COMPLETED', archived_at: null, pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: 'stp_later', route_id: 'rte_later', order_id: 'ord_later', stop_sequence: 1, status: 'COMPLETE', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  /* TODAY's derivation, run again and again, and the catch-up asked from later clocks. */
  for (let i = 0; i < 3; i++) await deriveObligations(db, {});
  const views = [];
  for (const asOf of [TODAY, addDays(TODAY, 1), addDays(TODAY, 8)]) views.push((await daysNeedingReview(db, { today: asOf })).map((x) => x.date));
  ok('the closed day is never owed a review again, from any later clock', views.every((v) => !v.includes(D)), views);
  ok('  the later day is (it is a different day)', views[0].includes(D2), views[0]);
  const s1 = await daySettlement(db, D);
  eq('the settlement is the same one, untouched', s1 && s1.completed_at, s0 && s0.completed_at);
  eq('no open DAY_REVIEW for the closed day', raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations WHERE type = 'DAY_REVIEW' AND entity_id = ? AND completed_at IS NULL`).get(D).n, 0);
  const o = await dayMoneyOpen(db, D);
  eq('its money reads settled on every read', [o.settled, (await dayMoneyOpen(db, D)).settled, o.open], [true, true, false]);
  const again = await handler(dayReviewPost, LYLE, { date: D });
  eq('confirming again changes nothing', [again.body.already, again.body.settled_at], [true, s0.completed_at]);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
