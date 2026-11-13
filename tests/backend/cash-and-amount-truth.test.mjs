/* CR1 — WHAT A CUSTOMER OWED, AND WHERE HSF'S CASH IS (2026-09-21).
 *
 * Two live defects, proven through the real endpoints:
 *
 *   1. TODAY priced a completed MIXED order with `priceItems(...).totalCents` —
 *      a field that does not exist — so the amount was blank and any payment
 *      raised a false "Payment does not match what is due".
 *   2. Cash custody: the driver's PAYMENT event wrote nothing to the custody
 *      ledger (a day nobody finished showed $0 cash out), and FINISH DAY filtered
 *      on a value payment_status never holds, so cash already recorded RECEIVED
 *      was reported as still with the driver.
 *
 * The questions the owner asks, answered for one driver's day:
 *   how much HSF cash should this driver return? how much has come back? how
 *   much is still out, or unknown? — tips never counted, unknown never zero.
 *
 *   node tests/backend/cash-and-amount-truth.test.mjs
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from './_approve-helper.mjs';
import { expectedStopCents } from '../../functions/_lib/money-by-driver.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

console.log('\n== the one amount rule, as a pure function ==');
{
  const std = { rev: 1 };
  /* A finalized amount is the answer, whatever else is on the row. */
  eq('finalized wins', expectedStopCents({ finalized_amount_cents: 12345, amount_override_cents: 999 }, {}, std).expected, 12345);
  eq('a legacy stop with no lines uses its own stamped amount',
     expectedStopCents({ amount_due_cents: 29500 }, {}, std).expected, 29500);
  eq('an override applies only when nothing was finalized',
     expectedStopCents({ amount_due_cents: 29500, amount_override_cents: 25000 }, {}, std).expected, 25000);
  eq('an accepted long-distance fee is added once to a price worked out here',
     expectedStopCents({ amount_due_cents: 29500, distance_state: 'FEE_ACCEPTED', distance_fee_cents: 2500 }, {}, std).expected, 32000);
  eq('  and never on top of a finalized amount (which already carries it)',
     expectedStopCents({ finalized_amount_cents: 32000, distance_state: 'FEE_ACCEPTED', distance_fee_cents: 2500 }, {}, std).expected, 32000);
  eq('a waived fee adds nothing',
     expectedStopCents({ amount_due_cents: 29500, distance_state: 'FEE_WAIVED', distance_fee_cents: 2500 }, {}, std).expected, 29500);
}

const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const up = (await call('/api/health').catch(() => ({ status: 0 }))).status === 200;
const DB_FILE = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
  { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
if (!up || !DB_FILE) {
  console.log('\n(integration half NOT RUN — no dev server)');
  console.log(`\nPASSED ${passes}   FAILED ${failures}`);
  process.exit(failures ? 1 : 0);
}
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9106, count: 1 });
const drv = await call('/api/operator/drivers', { body: { display_name: 'ZZ Cash Driver ' + stamp,
  phone: '(555) 096-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data.driver_id, TOKEN = drv.data.device_token;
await giveTruck(call, DRIVER, { capacity_juniors: 8, evidence_note: 'Cash fixture. Not a real measurement.' });
await call('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
const mk = async (tag, items) => {
  const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'cash-' + tag + stamp,
    customer_name: 'ZZ Cash ' + tag + ' ' + stamp, phone: '(555) 097-' + String(1000 + tag.charCodeAt(0)),
    address: tag + ' Cash Rd, Cumming', service: 'STACKED', requested_date: DAY,
    source_timestamp: new Date().toISOString(), items } });
  await call('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: DRIVER, date: DAY } });
  return o.data.order_id;
};
const J = [{ package: 'JUNIOR', quantity: 1 }];
const A = await mk('A', J), B = await mk('B', J), C = await mk('C', J), D = await mk('D', J);
const E = await mk('E', [{ package: 'JUNIOR', quantity: 1 }, { package: 'FRESHMAN', quantity: 1 }]);
const approved = await approveDay(call, DAY);
ok('the day is sent', approved.ok, approved);
const cur = await call('/api/driver/route/current?date=' + DAY, { token: TOKEN });
const stops = (cur.data && cur.data.stops) || [];
const stopOf = (o) => (stops.find((s) => s.order_id === o) || {}).stop_id;
const finalized = (o) => Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(stopOf(o))}`));
const event = (o, type, payload) => call('/api/driver/events', { token: TOKEN, body: { event_id: randomUUID(),
  route_stop_id: stopOf(o), event_type: type, payload, client_created_at: new Date().toISOString() } });
/* WHAT THE DRIVER IS HOLDING. Since MB1 the ledger keeps going after the business counts the
   money in — a settled driver row is followed by an owner row for the same cash, waiting to be
   deposited — so these assertions say which link they mean rather than reading the whole chain. */
const custody = (o) => sql(`SELECT status || ':' || amount_source || ':' || amount_cents FROM cash_custody
  WHERE route_stop_id = ${lit(stopOf(o))} AND held_by_kind = 'DRIVER' ORDER BY created_at`).split('\n').filter(Boolean);
const inTheHouse = (o) => sql(`SELECT status || ':' || amount_cents FROM cash_custody
  WHERE route_stop_id = ${lit(stopOf(o))} AND held_by_kind = 'OWNER' ORDER BY created_at`).split('\n').filter(Boolean);

const dueA = finalized(A), dueE = finalized(E);
ok('the mixed order has a real frozen amount', dueE > dueA, { dueA, dueE });
/* THE PATH THE DEFECT LIVED ON: a stop with no finalized amount (production had
   4 of 13 completed stops like that on 2026-09-21, frozen before 0030), whose
   amount comes from its snapshot's item lines. Approval now always finalizes, so
   the old stop shape is made here — before delivery, as it would have been. */
sql(`UPDATE route_stops SET finalized_amount_cents = NULL WHERE id = ${lit(stopOf(E))}`);

console.log('\n== the driver reports what he collected ==');
await event(A, 'PAYMENT', { method: 'CASH', verified_amount_cents: dueA, tip_cents: 2000 });
eq('A: cash counted at the door is HSF cash the driver holds — without his tip', custody(A), ['OPEN:VERIFIED:' + dueA]);
await event(B, 'PAYMENT', { method: 'CASH' });
eq('B: cash with no figure is recorded as what was owed, marked unreported (unknown, not counted)',
   custody(B), ['OPEN:EXPECTED_ONLY:' + finalized(B)]);
await event(C, 'PAYMENT', { method: 'VENMO', verified_amount_cents: finalized(C) });
eq('C: Venmo is not cash anybody carries', custody(C), []);
await event(D, 'PAYMENT', { method: 'CASH', verified_amount_cents: finalized(D) });
await event(D, 'PAYMENT', { method: 'ZELLE', verified_amount_cents: finalized(D) });
eq('D: cash corrected to Zelle leaves no cash with the driver', custody(D), ['VOID:VERIFIED:' + finalized(D)]);
await event(E, 'PAYMENT', { method: 'CASH', verified_amount_cents: dueE });
const again = await event(A, 'PAYMENT', { method: 'CASH', verified_amount_cents: dueA, tip_cents: 2000 });
eq('a replayed report is one custody row', [again.status, custody(A).length], [200, 1]);
for (const o of [A, B, C, D, E]) await event(o, 'COMPLETE', {});

console.log('\n== TODAY judges the mixed order against its real amount ==');
{
  const t = await call('/api/operator/today?date=' + DAY);
  const all = (t.data && t.data.needs_you) || [];
  const eStop = stopOf(E);
  ok('no false "does not match" on the mixed order paid exactly',
     !all.some((n) => n.route_stop_id === eStop && n.type === 'MONEY_MISMATCH'),
     all.filter((n) => n.route_stop_id === eStop));
  ok('and no blank amount anywhere in the money alerts',
     !all.some((n) => /MONEY_/.test(n.type || '') && /undefined|NaN/.test(String(n.detail))), all.filter((n) => /MONEY_/.test(n.type || '')));
}

console.log('\n== the business records A received ==');
const rec = await call('/api/operator/money', { body: { route_stop_id: stopOf(A), action: 'CASH_RECEIVED' } });
eq('recorded', rec.status, 200);
eq('A: no longer with the driver', custody(A), ['SETTLED:VERIFIED:' + dueA]);
eq('A: and the cash is now in the house, waiting to be deposited (MB1)', inTheHouse(A), ['OPEN:' + dueA]);

console.log('\n== FINISH DAY ==');
const closedAt = new Date().toISOString();
const route = cur.data.route.route_id;
const close = await call('/api/driver/day-close', { token: TOKEN, body: { route_id: route, closed_at: closedAt,
  return_kind: 'BARN', return_at: closedAt, money_handoff: 'DONE', property_handoff: 'DONE',
  stops_total: 5, stops_settled: 5, write_key: 'cashclose:' + stamp } });
eq('the day closes', close.status, 200);
eq('A: cash already received is NOT reopened as "with the driver"', custody(A), ['SETTLED:VERIFIED:' + dueA]);
eq('B, E: still exactly one open row each', [custody(B).length, custody(E)], [1, ['OPEN:VERIFIED:' + dueE]]);

console.log('\n== the day-after review answers the owner ==');
{
  const r = await call('/api/operator/day-review?date=' + DAY);
  /* The fixture day holds only this driver's route, so the day's figures are his. */
  const m = (r.data && r.data.review && r.data.review.money) || {};
  eq('cash counted and not back = the mixed order only (A came back; tips excluded)', m.cash_counted_not_back_cents, dueE);
  eq('cash nobody counted is kept apart as unreported, never added in', m.cash_unreported_cents, finalized(B));
  eq('tips are shown as the driver\u2019s own, apart from HSF money', m.driver_tips_cents, 2000);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
