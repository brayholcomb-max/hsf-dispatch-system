/* Pass 5.0H.18 Part 3 — what the Saturday is worth, and what will not happen.

   The Operator had six screens about logistics and none about money on the day.
   "Two unassigned orders" is a state; "$590 will not arrive, because nobody is
   assigned, fixed by two taps" is a decision. This suite asserts the second kind
   of answer, and it asserts the refusals just as hard — a money screen that
   guesses is worse than no money screen.

   WHAT MUST HOLD:

     1. Scheduled, assigned, delivered and at-risk revenue are the frozen order
        amounts for that date, by the one effective-date rule.
     2. Every at-risk entry carries dollars, a cause, and ONE repair.
     3. An unmeasured truck is a RISK, not a zero — the orders on it cannot be
        approved, and the reason names the driver and what they must do.
     4. The word PROFIT never appears. Driver wages are the only cost, the
        figure is labelled "Revenue after estimated Driver wages", and the
        payload itself says what is not in it.
     5. A wage figure is withheld — not estimated — until every driver on the day
        has recorded their loads.
     6. The reload comparison says what size truck would remove the barn trip,
        and refuses to when the truck was never measured.
     7. Capacity counts drivers who are actually in play, and reports the
        un-asked separately rather than as capacity or as an alarm.

   FAKE DATA ONLY. Stamped drivers, stamped customers, a date this run owns.

     npx wrangler pages dev --port 8788
     node tests/backend/day-economics.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { giveTruck } from './_approve-helper.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN),
               'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const tail = String(stamp).slice(-4);
/* Seconds of entropy over a five-hour cycle. `stamp % 300` is milliseconds, so
   two runs a few minutes apart collided often on a shared database, another
   run's drivers appeared "in play" for this run's date, and four assertions
   failed on a correct server. */
/* A DATE THIS RUN OWNS.

   Two earlier schemes failed on a shared database. `stamp % 300` collided every
   few minutes. `n * STRIDE + (seconds % 18000)` put the scenario offset and the
   run offset on the same scale, so two runs STRIDE seconds apart aliased
   exactly. Truncating to seconds then failed for two runs inside one second —
   which happens, because these suites are run back to back.

   The run offset is now a MIXED value of the full millisecond stamp, in blocks
   of 16 days, with scenarios one day apart inside a block. Runs 717ms apart get
   offsets thousands of days apart; the scenario can never alias with the run;
   and a repeat needs two stamps congruent modulo the mixer. */
/* DAYS THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). `700 + n + 16 * RUN_BLOCK` kept two runs
   of this suite apart and nothing else: on the gate's shared database it could land on a day
   another suite had already filled, and that suite's drivers and customers were then planned
   into this one. Each day is now asked of the server first (tests/fixture-day.mjs). */
const OWN_DAYS = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10504, count: 3 });
const dateFor = (n) => {
  if (!OWN_DAYS[n - 1]) throw new Error('dateFor(' + n + '): this suite only proved 3 days empty');
  return OWN_DAYS[n - 1];
};

let phoneSeq = 0;
const phone = () => '(555) 6' + String(10 + (++phoneSeq)).slice(-2) + '-' + tail;

async function makeDriver(name) {
  const made = await call('/api/operator/drivers', { body: {
    display_name: name + ' ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  return { id: made.data.driver_id, token: made.data.device_token };
}

async function makeOrder(date, label, items, extra = {}) {
  const res = await call('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'econ-' + stamp + '-' + label,
    customer_name: 'ZZ Econ ' + label + ' ' + stamp,
    phone: phone(), address: label + ' Econ Rd', service: 'STACKED',
    requested_date: date, source_timestamp: new Date().toISOString(),
    items, ...extra } });
  return res.data && res.data.order_id;
}

const econ = (date) => call('/api/operator/day-economics?date=' + date);

/* ==========================================================================
   1 — THE MONEY ON A DAY NOBODY HAS TOUCHED IS ALL AT RISK
   ========================================================================== */
console.log('\n== an unassigned day is money at risk, with a repair ==');
let junPrice = 0;
{
  const std = (await call('/api/operator/standards')).data.standards.inputs;
  junPrice = Math.round(Number(std.JUNIOR.price) * 100);
  ok('the live Junior price is readable', junPrice > 0, junPrice);

  const date = dateFor(1);
  const a = await makeOrder(date, 'RiskA', [{ package: 'JUNIOR', quantity: 1 }]);
  const b = await makeOrder(date, 'RiskB', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('two orders exist for a day with no drivers', !!a && !!b);

  const res = await econ(date);
  eq('the day economics answer', res.status, 200);
  const d = res.data;

  /* STATED AS AN INVARIANT, NOT AS A CONSTANT (5.0H.18).

     The first version asserted `scheduled_cents === junPrice * 2`. That is only
     true if this run's date is empty apart from these two orders, and the
     stamp-derived dates DO occasionally collide with an earlier run's — which
     is what happened, and the suite reported a defect where the server was
     right. The property that actually matters is that the money screen and the
     assignment board never disagree about what is on a day, so that is what is
     asserted, and this run's own orders are then checked by id. */
  const board = await call('/api/operator/assignment-board?date=' + date);
  const boardTotal = ((board.data && board.data.orders) || [])
    .reduce((n, o) => n + (Number(o.amount_due_cents) || 0), 0);
  eq('scheduled revenue matches the assignment board for the same date',
    d.revenue.scheduled_cents, boardTotal);
  eq('and the order counts agree too', d.revenue.order_count,
    ((board.data && board.data.orders) || []).length);

  const riskById = new Map(d.revenue_at_risk.map((r) => [r.order_id, r]));
  ok('this run\'s first order is at risk', riskById.has(a), [...riskById.keys()].length);
  ok('and so is the second', riskById.has(b));
  eq('  with the first order\'s own amount', riskById.get(a).amount_due_cents, junPrice);
  eq('  and the second\'s', riskById.get(b).amount_due_cents, junPrice);
  eq('  the reason is the missing driver', riskById.get(a).risk, 'NOT_ASSIGNED');
  ok('  neither is counted as assigned revenue',
    d.revenue.assigned_cents <= d.revenue.scheduled_cents - junPrice * 2,
    { assigned: d.revenue.assigned_cents, scheduled: d.revenue.scheduled_cents });

  ok('every risk carries a cause', d.revenue_at_risk.every((r) => !!r.cause && r.cause.length > 10),
    d.revenue_at_risk.map((r) => r.cause));
  ok('and ONE repair, not a diagnosis',
    d.revenue_at_risk.every((r) => !!r.repair && r.repair.length > 10),
    d.revenue_at_risk.map((r) => r.repair));
  ok('the at-risk dollars are the sum of the at-risk orders',
    d.revenue.at_risk_cents ===
      d.revenue_at_risk.reduce((n, r) => n + r.amount_due_cents, 0),
    { total: d.revenue.at_risk_cents });
  eq('  formatted so a person can read it', d.revenue.at_risk_display,
    '$' + (d.revenue.at_risk_cents / 100).toFixed(2));

  /* Ordered by money, because that is the order a person should work it in. */
  ok('the biggest amount at risk is listed first',
    d.revenue_at_risk.every((r, i, arr) =>
      i === 0 || arr[i - 1].amount_due_cents >= r.amount_due_cents),
    d.revenue_at_risk.map((r) => r.amount_due_cents));
}

/* ==========================================================================
   2 — AN UNMEASURED TRUCK IS A RISK THAT NAMES THE PERSON AND THE ACTION
   ========================================================================== */
console.log('\n== a driver with no measured truck is money at risk ==');
{
  const date = dateFor(2);
  const drv = await makeDriver('ZZ Econ NoTruck');
  await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });
  /* Described, honestly UNKNOWN — exactly the state a real new driver is in. */
  await call('/api/driver/truck', { token: drv.token, body: {
    year: '2013', make: 'Chevy', model: 'Silverado',
    capacity_evidence: 'UNKNOWN', write_key: 'econ-unk-' + stamp } });

  const id = await makeOrder(date, 'Unknown', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('an order exists', !!id);
  /* The preferred driver is set through the order PATCH, which is the only
     writer of that column — passing it to the create endpoint silently did
     nothing, and the first version of this test then asserted against a plain
     "no driver assigned" message and failed on a correct server. */
  const named = await call('/api/operator/orders/' + id, { method: 'PATCH', body: {
    preferred_driver_id: drv.id } });
  eq('and the Operator names that driver on it', named.status, 200);
  const board = await call('/api/operator/assignment-board?date=' + date);
  const card = ((board.data && board.data.orders) || []).find((o) => o.order_id === id);
  eq('  which the board reads back', card && card.preferred_driver_id, drv.id);

  const d = (await econ(date)).data;
  const mine = d.revenue_at_risk.filter((r) => r.order_id === id);
  eq('it is reported at risk', mine.length, 1);
  ok('  naming the driver', /ZZ Econ NoTruck/.test(mine[0].cause), mine[0].cause);
  ok('  saying the truck has never been measured',
    /never been measured/i.test(mine[0].cause), mine[0].cause);
  ok('  and the repair is to record what fits',
    /record what actually fits/i.test(mine[0].repair), mine[0].repair);

  /* NOT counted as capacity. UNKNOWN is unknown, everywhere. */
  const row = (d.capacity.drivers || []).find((c) => c.driver_id === drv.id);
  ok('the capacity list includes them, because they said yes', !!row, d.capacity.drivers);
  eq('  with no capacity number', row && row.capacity_je, null);
  ok('  and a note that says what to do', /CAPACITY UNKNOWN/.test(row && row.note), row);
  ok('the day headline says what it can carry is not known',
    /not known/i.test(d.capacity.headline), d.capacity.headline);
}

/* ==========================================================================
   3 — AN APPROVED DAY: ASSIGNED REVENUE, RELOAD COMPARISON, NO PROFIT CLAIM
   ========================================================================== */
console.log('\n== an approved two-load day reports its shape and its wages honestly ==');
let approvedDate = null, approvedDriver = null;
{
  const date = dateFor(3);
  approvedDate = date;
  const drv = await makeDriver('ZZ Econ Approved');
  approvedDriver = drv;
  const truck = await giveTruck(call, drv.id, { capacity_juniors: 2,
    evidence_note: 'Test fixture: two Juniors observed. Not a real measurement.' });
  eq('an evidenced two-Junior truck', truck.status, 200);
  await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });

  for (const label of ['AppA', 'AppB', 'AppC']) {
    const id = await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]);
    await call('/api/operator/assign', { body: { order_id: id, driver_id: drv.id, date } });
  }

  const offered = await call('/api/operator/plan?date=' + date);
  ok('the server offers a plan', !!(offered.data && offered.data.plan),
    offered.data && offered.data.reason);
  const app = await call('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'econ-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  eq('the day approves', app.status, 200);

  const d = (await econ(date)).data;
  ok('at least this run\'s three orders are scheduled', d.revenue.order_count >= 3,
    d.revenue.order_count);
  eq('every scheduled dollar on the day is assigned',
    d.revenue.assigned_cents, d.revenue.scheduled_cents);
  eq('nothing is at risk', d.revenue.at_risk_cents, 0);
  eq('  and the risk list is empty', d.revenue_at_risk.length, 0);

  const row = (d.drivers || []).find((x) => x.driver_id === drv.id);
  ok('the driver has a row', !!row, d.drivers);
  eq('  carrying three stops', row && row.stops, 3);
  eq('  in two loads', row && row.load_count, 2);
  eq('  which is one barn reload', row && row.reloads, 1);
  ok('  and the note says what truck would remove it',
    /would do it in one/.test(row && row.reload_note), row && row.reload_note);
  ok('  naming the capacity it was banded against',
    /holds 2 Junior-equivalents/.test(row && row.reload_note), row && row.reload_note);

  /* THE WORD THAT MUST NEVER APPEAR. */
  const blob = JSON.stringify(d);
  ok('the payload never claims profit anywhere',
    !/"[^"]*\bprofit\b[^"]*"/i.test(blob.replace(/NOT profit/gi, '')) ||
    /This is NOT profit/.test(blob),
    (blob.match(/[^"]*profit[^"]*/i) || [])[0]);
  ok('the figure is labelled revenue after estimated Driver wages',
    d.economics.after_wages_label === 'Revenue after estimated Driver wages',
    d.economics.after_wages_label);
  ok('and the payload itself says what is not in it',
    /Fuel, maintenance, insurance/.test(d.economics.not_profit), d.economics.not_profit);
  eq('the driver rate is the settled $16.00', d.economics.labor_rate_display, '$16.00/hour');

  /* NO WAGE FIGURE UNTIL IT IS MEASURED. A partial total shown as a whole one
     is the failure this refusal exists to prevent. */
  eq('no wage total is offered before the loads are recorded',
    d.economics.measured_wages_cents, null);
  eq('  and no after-wages figure either', d.economics.after_wages_cents, null);
  ok('  with a refusal that says why',
    /NOT MEASURED YET/.test(d.economics.wages_basis), d.economics.wages_basis);
  eq('the driver row refuses the same way', row && row.after_wages_cents, null);
  ok('  and says the driver has not recorded their loads',
    /NOT MEASURED YET/.test(row && row.wage_basis), row && row.wage_basis);

  /* Capacity is about the people in play, not the whole roster.

     Asserted about THIS run's driver rather than about the whole date being
     empty: a colliding date puts another run's drivers in play, and the suite
     then reported a defect where the server was right. */
  const capRow = (d.capacity.drivers || []).find((c) => c.driver_id === drv.id);
  ok('this run\'s driver is in play for the day', !!capRow, d.capacity.drivers_in_play);
  eq('  with the evidenced capacity of their truck', capRow && capRow.capacity_je, 2);
  eq('  and it is known', capRow && capRow.capacity_known, true);
  ok('  the day counts them among the drivers in play',
    d.capacity.drivers_in_play >= 1, d.capacity.drivers_in_play);
  ok('  and the day headline is about capacity, one way or the other',
    /reloads are required|can carry|not known/i.test(d.capacity.headline),
    d.capacity.headline);
  ok('  and the un-asked drivers are reported separately, not as capacity',
    d.capacity.drivers_not_asked > 0 && /not counted as capacity/.test(d.capacity.not_asked_note),
    { notAsked: d.capacity.drivers_not_asked, note: d.capacity.not_asked_note });
}

/* ==========================================================================
   4 — ONCE THE LOADS ARE RECORDED, THE WAGES ARE REAL
   ========================================================================== */
console.log('\n== recorded load timings produce a measured wage, labelled as one ==');
{
  const route = await call('/api/operator/routes?date=' + approvedDate);
  const mine = (route.data.routes || []).find((r) => r.driver_id === approvedDriver.id);
  ok('the approved route is findable', !!mine, route.data.routes && route.data.routes.length);

  const first = await call('/api/driver/load', { token: approvedDriver.token, body: {
    route_id: mine.id, load_index: 1, event: 'LOAD_STARTED',
    write_key: 'econ-ls-' + stamp } });
  eq('the driver records starting load 1', first.status, 200);
  const second = await call('/api/driver/load', { token: approvedDriver.token, body: {
    route_id: mine.id, load_index: 2, event: 'LOAD_CONFIRMED',
    write_key: 'econ-lc-' + stamp } });
  eq('and confirming load 2', second.status, 200);

  /* Idempotent, because the phone replays these from a barn with no signal. */
  const replay = await call('/api/driver/load', { token: approvedDriver.token, body: {
    route_id: mine.id, load_index: 1, event: 'LOAD_STARTED',
    write_key: 'econ-ls-' + stamp } });
  eq('a replayed load event is accepted', replay.status, 200);
  eq('  and recorded nothing a second time', replay.data.already_recorded, true);

  /* A band the phone invents is refused by name. */
  const bogus = await call('/api/driver/load', { token: approvedDriver.token, body: {
    route_id: mine.id, load_index: 9, event: 'LOAD_CONFIRMED',
    write_key: 'econ-bogus-' + stamp } });
  ok('a load number this day does not have is refused', bogus.status >= 400, bogus.data);
  ok('  and says how many loads there actually are',
    /2 load/.test(JSON.stringify(bogus.data)), bogus.data);

  const d = (await econ(approvedDate)).data;
  const row = (d.drivers || []).find((x) => x.driver_id === approvedDriver.id);
  /* A SPAN TOO SHORT TO BE A DAY IS NOT A DAY (MB1).
   *
   * These load events are posted by the test milliseconds apart, so the measured span rounds to
   * zero minutes. This block used to assert `measured_wage_cents === 0` and `after_wages ===
   * revenue` — it was encoding the defect: a $0 wage stated as a measurement, which made the
   * after-wages figure report the whole day's revenue as though the labour were free. The pay
   * ledger has refused sub-15-minute days since 5.0H.75; the economics screen does now too, and
   * says it has not measured anything rather than saying zero. */
  ok('a span too short to be a day is not reported as a measured wage',
    row && row.measured_minutes === null && row.measured_wage_cents === null,
    row && [row.measured_minutes, row.measured_wage_cents]);
  ok('  and it says so plainly instead of showing $0.00',
    /NOT MEASURED YET/.test(row && row.wage_basis), row && row.wage_basis);
  ok('  so no after-wages figure is invented for that driver',
    row && row.after_wages_cents === null, row && row.after_wages_cents);

  /* And the day withholds its own figure rather than publishing a partial one. */
  ok('the day reports no measured wage while a driver has no credible span',
    d.economics.measured_wages_cents === null, d.economics.measured_wages_cents);
  ok('  and no after-wages total', d.economics.after_wages_cents === null,
    d.economics.after_wages_cents);
  ok('  still saying it is not profit',
    /NOT profit/.test(d.economics.not_profit), d.economics.not_profit);
  ok('  and saying which question it cannot answer yet',
    /NOT MEASURED YET/.test(d.economics.wages_basis), d.economics.wages_basis);
}

/* ==========================================================================
   5 — THE ENDPOINT IS OPERATOR-ONLY
   ========================================================================== */
console.log('\n== a driver phone cannot read the day\'s money ==');
{
  const asDriver = await call('/api/operator/day-economics?date=' + approvedDate,
    { token: approvedDriver.token });
  ok('a driver device token is refused', asDriver.status === 401 || asDriver.status === 403,
    { status: asDriver.status });
  const noAuth = await fetch(API + '/api/operator/day-economics?date=' + approvedDate);
  ok('and so is no token at all', noAuth.status === 401 || noAuth.status === 403,
    noAuth.status);
  const badDate = await call('/api/operator/day-economics?date=not-a-date');
  eq('a malformed date is refused rather than guessed', badDate.status, 400);
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
