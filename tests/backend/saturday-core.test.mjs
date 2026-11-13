/* Pass 5.0H.13 — the connected Saturday core (Gates 1, 3 and 4).

   Three claims, each of which was previously either local-only or absent:

     1. the Driver's truck screen writes the SAME row the planner reads;
     2. leaving the barn fails closed on a same-day checklist that is not
        training status, and HSF property comes back with a name on it;
     3. per-driver money reconciles from the FROZEN mixed amount, with tips
        kept out of every HSF figure.

     npx wrangler pages dev --port 8788
     node tests/backend/saturday-core.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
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
/* A DATE THIS RUN OWNS. A fixed offset meant every run of this suite against
   the same database landed on the same day, so the second run met the first
   run's COMPLETED stop and was correctly refused as PROTECTED_WORK. The suite
   was right and the fixture was wrong.

   AND A HAND-PICKED BAND WAS NOT ENOUGH EITHER (5.0H.75). `400 + (stamp % 900)`
   owns a day against ITSELF and not against the other suites, and with the gate
   now running 177 of them a collision stopped being unlikely: another suite's
   orders landed on this suite's Saturday, the plan was not the one it expected,
   and nine assertions failed on a day it never built. It passed alone every
   time, which is the signature.

   `emptyDays` asks the server which days are actually free, which is the only
   answer that stays true as suites are added. */
const date = (await emptyDays((path) => call(path).then((r) => r.data),
  { seed: 7502, count: 1 }))[0];

/* A driver with a real device token, so the DRIVER side is exercised as a
   driver and not through the Operator's key. */
const made = await call('/api/operator/drivers', { body: {
  display_name: 'ZZ Core Driver ' + stamp, phone: '(555) 313-' + String(stamp).slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const driverId = made.data.driver_id;
const driverToken = made.data.device_token;
ok('a driver with a paired phone exists', !!driverId && !!driverToken);

/* ==========================================================================
   GATE 1 — the Driver's truck IS the planner's truck (finding A)
   ========================================================================== */
console.log('\n== the Driver writes the row the planner reads ==');
{
  const before = await call('/api/driver/truck', { token: driverToken });
  eq('the driver can read their own truck', before.status, 200);
  eq('and there is nothing on file yet', before.data.profile, null);
  ok('with an answer in the driver\'s words',
    /do not know|not loaded a full day|UNKNOWN/i.test(JSON.stringify(before.data.needs)),
    before.data.needs);

  /* Exactly what the phone's form sends: description AND an honest UNKNOWN. */
  const described = await call('/api/driver/truck', { token: driverToken, body: {
    year: '2015', make: 'Ford', model: 'F-150', trim: 'XLT',
    cab_style: 'SuperCrew', bed_description: "6.5'",
    truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'UNKNOWN',
    write_key: 'wk-desc-' + stamp } });
  eq('the driver saves a described truck', described.status, 200);
  eq('and it is NOT plannable on description alone', described.data.ready, false);

  /* THE POINT OF THE WHOLE GATE: the Operator's board sees the same row. */
  const board = await call('/api/operator/trucks');
  const row = (board.data.drivers || []).find((r) => r.driver_id === driverId);
  ok('the Operator sees that same truck', !!row, board.data.drivers && board.data.drivers.length);
  eq('  with the description the driver typed', row && row.profile && row.profile.model, 'F-150');
  eq('  and the same verdict — no second truth', row && row.ready, false);
  eq('  reported as CAPACITY UNKNOWN, not PROFILE MISSING', row && row.evidence, 'UNKNOWN');

  /* An offline replay of the same write must not create a second truck. */
  const replay = await call('/api/driver/truck', { token: driverToken, body: {
    year: '2015', make: 'Ford', model: 'F-150', capacity_evidence: 'UNKNOWN',
    write_key: 'wk-desc-' + stamp } });
  eq('an offline replay is accepted', replay.status, 200);
  const board2 = await call('/api/operator/trucks');
  eq('and does not create a second truck',
    (board2.data.drivers || []).filter((r) => r.driver_id === driverId).length, 1);

  /* The driver records what actually fit. */
  const observed = await call('/api/driver/truck', { token: driverToken, body: {
    year: '2015', make: 'Ford', model: 'F-150',
    capacity_evidence: 'OBSERVED', capacity_juniors: 4,
    evidence_note: 'Loaded four Juniors on 9 Aug and closed the tailgate',
    write_key: 'wk-obs-' + stamp } });
  eq('the driver records what actually fit', observed.status, 200);
  eq('and it becomes plannable', observed.data.ready, true);

  const board3 = await call('/api/operator/trucks');
  const row3 = (board3.data.drivers || []).find((r) => r.driver_id === driverId);
  eq('the Operator board moves with it — one truth', row3 && row3.ready, true);
  eq('  with the driver\'s number', row3 && row3.capacity_juniors, 4);
  ok('  and the driver\'s own words as the evidence',
    /closed the tailgate/.test(String(row3 && row3.profile && row3.profile.evidence_note)),
    row3 && row3.profile && row3.profile.evidence_note);

  /* A phone may not describe someone else's truck. */
  /* SCOPING, PROVED PROPERLY (5.0H.13, Codex finding).

     The first version sent a capacity of 99 — which the >20 sanity rule
     rejects on its own — and then accepted ANY status code. It proved nothing:
     it would have passed on a server that happily wrote other people's trucks,
     because the write was invalid for an unrelated reason.

     This sends a payload that is VALID in every respect except whose truck it
     names, so the only thing that can stop it landing on the other driver is
     the scoping rule itself. */
  const victimRow = (board3.data.drivers || []).find((r) => r.driver_id !== driverId);
  ok('there is another driver to attempt to write', !!victimRow);
  if (victimRow) {
    const victimBefore = victimRow.capacity_juniors;
    const hijack = await call('/api/driver/truck', { token: driverToken, body: {
      driver_id: victimRow.driver_id,
      capacity_evidence: 'OBSERVED', capacity_juniors: 7,
      evidence_note: 'Written by the wrong phone — this must land on the caller',
      write_key: 'wk-scope-' + stamp } });
    eq('a perfectly valid payload naming another driver is ACCEPTED', hijack.status, 200);

    const after = await call('/api/operator/trucks');
    const victimAfter = (after.data.drivers || []).find((r) => r.driver_id === victimRow.driver_id);
    eq('  but the other driver\'s capacity is untouched',
      victimAfter && victimAfter.capacity_juniors, victimBefore);
    const mineAfter = (after.data.drivers || []).find((r) => r.driver_id === driverId);
    eq('  and the write landed on the CALLER\'s own truck instead',
      mineAfter && mineAfter.capacity_juniors, 7);
    ok('  carrying the caller\'s own note',
      /wrong phone/.test(String(mineAfter && mineAfter.profile && mineAfter.profile.evidence_note)),
      mineAfter && mineAfter.profile && mineAfter.profile.evidence_note);

    /* Put it back, so the rest of the suite plans with the observed figure. */
    await call('/api/driver/truck', { token: driverToken, body: {
      capacity_evidence: 'OBSERVED', capacity_juniors: 4,
      evidence_note: 'Loaded four Juniors on 9 Aug and closed the tailgate',
      write_key: 'wk-restore-' + stamp } });
  }
}

/* ==========================================================================
   GATE 3 — same-day readiness, and HSF property with a name on it
   ========================================================================== */
console.log('\n== leaving the barn fails closed on a same-day checklist ==');
{
  /* This driver, and only this driver, is working that day — otherwise the
     optimizer may hand the order to another available driver and the route
     being checked below would belong to someone else's phone. */
  const allDrivers = (await call('/api/operator/drivers')).data.drivers || [];
  for (const d of allDrivers) {
    if (d.id === driverId || !d.active) continue;
    await call('/api/operator/availability', { body: { date, driver_id: d.id, response: 'NO' } });
  }
  await call('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });

  const start = await call('/api/driver/readiness?date=' + date, { token: driverToken });
  eq('the driver can read the checklist', start.status, 200);
  eq('and starts NOT ready', start.data.ready, false);
  ok('with the required items listed by name', start.data.missing.length > 0,
    start.data.missing && start.data.missing.length);
  ok('and each one says why it matters',
    start.data.items.every((i) => !i.optional ? !!i.why : true));

  /* Readiness is NOT training status — the whole point of finding F. */
  const roster = await call('/api/operator/drivers');
  const me = (roster.data.drivers || []).find((d) => d.id === driverId);
  eq('this driver is trained', me && me.training_status, 'READY');
  eq('and still not ready to leave today', start.data.ready, false);

  const order = await call('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'core-' + stamp,
    customer_name: 'ZZ Core Customer ' + stamp,
    phone: '(555) 314-' + String(stamp).slice(-4),
    address: '1 Core Rd', service: 'STACKED', requested_date: date,
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'SOPHOMORE', quantity: 1 }, { package: 'JUNIOR', quantity: 1 }] } });
  eq('a MIXED order exists for the day', order.status, 200);

  const offered = await call('/api/operator/plan?date=' + date);
  /* NOT OPTIONAL (5.0H.13, Codex finding).

     This block used to be wrapped in `if (offered.data.plan)` and
     `if (routeId)`. Deleting the departure gate, the custody records or the
     approval path entirely would then produce no plan, skip every assertion,
     and report a clean pass. A gate that can be skipped is not a gate — so a
     missing plan or route is now a FAILURE, stated as one. */
  ok('the server produced a plan for the day — this suite cannot pass without one',
    !!offered.data.plan, offered.data.reason);
  let routeId = null;
  {
    const approved = await call('/api/operator/plan', { method: 'POST', body: {
      date, action: 'APPROVE_ALL',
      plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token,
      input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
      idempotency_key: 'core-' + stamp,
      assignments: offered.data.plan.assignments.map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
    ok('the day approves with evidenced capacity', approved.status === 200, approved.data);
    const routes = await call('/api/operator/routes?date=' + date);
    const mine = (routes.data.routes || []).find((r) => r.driver_id === driverId);
    routeId = mine ? mine.id : null;
    ok('and a route exists for this driver', !!routeId);
  }

  ok('a route exists to depart from — this suite cannot pass without one', !!routeId);
  {
    /* APPROVAL DOES NOT MEAN DEPARTURE. */
    const tooEarly = await call('/api/driver/readiness', { token: driverToken, body: {
      action: 'DEPART', route_id: routeId, date } });
    ok('leaving is refused before the checklist', tooEarly.status >= 400, tooEarly.status);
    const err = tooEarly.data.error || tooEarly.data;
    eq('with the exact reason', err.reason, 'DEPARTURE_CHECKLIST_INCOMPLETE');
    ok('naming what is missing rather than saying "incomplete"',
      Array.isArray(err.missing) && err.missing.length > 0 && !!err.missing[0].label,
      err.missing);

    /* Confirm everything required. */
    for (const item of start.data.items.filter((i) => !i.optional)) {
      await call('/api/driver/readiness', { token: driverToken, body: {
        item_key: item.key, state: 'CONFIRMED', date, route_id: routeId,
        write_key: 'wk-' + item.key + '-' + stamp } });
    }
    /* THE SHIRT IS OPTIONAL SINCE driver-redesign-1 (START TODAY is the wheelbarrow, strap and meter), so it is
       only out when he says he took it. He does here. This check used to pass only because an earlier suite in
       gate order had left somebody else's shirt out; run alone, or in a gate where that row was returned
       (4104c1fd shard 1), it failed. The still-out checks below are about THIS driver. */
    await call('/api/driver/readiness', { token: driverToken, body: {
      item_key: 'HSF_SHIRT', state: 'CONFIRMED', date, route_id: routeId, write_key: 'wk-HSF_SHIRT-' + stamp } });
    const now = await call('/api/driver/readiness?date=' + date, { token: driverToken });
    eq('with every required item confirmed, the driver is ready', now.data.ready, true);

    const departed = await call('/api/driver/readiness', { token: driverToken, body: {
      action: 'DEPART', route_id: routeId, date } });
    eq('and leaving is allowed', departed.status, 200);
    eq('  recorded as departed', departed.data.departed, true);

    /* HSF property left the barn with a name attached. */
    const board = await call('/api/operator/readiness?date=' + date);
    const card = (board.data.drivers || []).find((d) => d.driver_id === driverId);
    eq('the Operator sees ONE word, not a checklist', card && card.status, 'READY');
    ok('  with the detail available underneath', Array.isArray(card && card.checklist) &&
      card.checklist.length > 5, card && card.checklist && card.checklist.length);
    ok('  and the shirt and meter are recorded as out',
      board.data.still_out.some((c) => c.item_key === 'HSF_SHIRT' && c.driver_id === driverId) &&
      board.data.still_out.some((c) => c.item_key === 'MOISTURE_METER' && c.driver_id === driverId),
      board.data.still_out.filter((c) => c.driver_id === driverId).map((c) => c.item_key));
    ok('  each naming who has it',
      board.data.still_out.every((c) => !!c.driver_name), board.data.still_out);

    /* A problem blocks departure again, and says what the problem is. */
    const problem = await call('/api/driver/readiness', { token: driverToken, body: {
      item_key: 'WHEELBARROW', state: 'PROBLEM', note: 'Flat tyre on the barrow', date } });
    eq('a reported problem is accepted', problem.status, 200);
    eq('and the driver is no longer ready', problem.data.ready, false);
    ok('with the driver\'s own words carried to the Operator',
      /Flat tyre/.test(JSON.stringify(problem.data.problems)), problem.data.problems);
    const noNote = await call('/api/driver/readiness', { token: driverToken, body: {
      item_key: 'STRAPS', state: 'PROBLEM', date } });
    ok('a problem with no explanation is refused', noNote.status >= 400, noNote.status);

    /* Return check-in closes custody. */
    await call('/api/driver/readiness', { token: driverToken, body: {
      item_key: 'WHEELBARROW', state: 'CONFIRMED', date } });
    for (const key of ['HSF_SHIRT', 'MOISTURE_METER']) {
      await call('/api/operator/readiness', { body: {
        driver_id: driverId, date, item_key: key, state: 'CONFIRMED', phase: 'RETURN',
        write_key: 'wk-ret-' + key + '-' + stamp } });
    }
    const eod = await call('/api/operator/readiness?date=' + date);
    ok('returned property leaves the still-out list',
      !eod.data.still_out.some((c) => c.driver_id === driverId &&
        ['HSF_SHIRT', 'MOISTURE_METER'].indexOf(c.item_key) !== -1),
      eod.data.still_out);

    /* An event trail that cannot be quietly edited. */
    const replayed = await call('/api/operator/readiness', { body: {
      driver_id: driverId, date, item_key: 'HSF_SHIRT', state: 'CONFIRMED', phase: 'RETURN',
      write_key: 'wk-ret-HSF_SHIRT-' + stamp } });
    eq('replaying a return is idempotent', replayed.status, 200);
  }

  /* ========================================================================
     GATE 4 — per-driver money, from the frozen mixed amount
     ======================================================================== */
  console.log('\n== per-driver money, no arithmetic required ==');
  {
    /* THE 5.0H.13 FIRST DRAFT OF THIS BLOCK WAS A TAUTOLOGY (Codex finding).

       It permitted the driver to have no card at all and ended on
       `deliveries >= 0`, which is true of every possible response. So it
       asserted nothing about money.

       This completes a REAL mixed delivery, records a REAL payment, and checks
       the arithmetic the Operator is being asked to trust. */
    const stops = await call('/api/operator/routes/' + routeId);
    const stop = (stops.data.stops || [])[0];
    ok('the route has a stop to complete', !!stop, stops.data.stops);

    /* What the day is actually worth, from the frozen snapshot — read BEFORE
       completing, so the expected figure is not taken from the same code path
       that is being tested. */
    let snapItems = null, snapTotal = null;
    try {
      const snap = JSON.parse(stop.operational_snapshot_json || '{}');
      snapItems = snap.items || null;
      snapTotal = snap.amount_due_cents != null ? snap.amount_due_cents : null;
    } catch { /* asserted below */ }
    ok('the frozen snapshot carries the MIXED item lines',
      Array.isArray(snapItems) && snapItems.length === 2, snapItems);

    await call('/api/driver/events', { token: driverToken, body: { events: [{
      event_id: 'ev-complete-' + stamp, event_type: 'COMPLETE',
      route_stop_id: stop.id, client_created_at: new Date().toISOString(),
      payload: {} }] } });

    const done = await call('/api/operator/routes/' + routeId);
    const doneStop = (done.data.stops || []).find((x) => x.id === stop.id);
    eq('the stop is completed', doneStop && doneStop.status, 'COMPLETE');

    const cards = await call('/api/operator/money-by-driver?date=' + date);
    eq('the per-driver board answers', cards.status, 200);
    const mine = (cards.data.drivers || []).find((d) => d.driver_id === driverId);
    ok('the driver now HAS a card — a completed delivery is money', !!mine,
      (cards.data.drivers || []).map((d) => d.driver_name));

    if (mine) {
      eq('  counting exactly one delivery', mine.deliveries, 1);
      /* THE MIXED AMOUNT, NOT A SINGLE PACKAGE. A Sophomore + Junior must be
         worth more than either one alone; the exact figure comes from live
         standards, so it is never hardcoded here. */
      const std = await call('/api/operator/standards');
      /* Live standards, never a hardcoded price — the owner changes these and
         a test that pins $109 would go green on a wrong number. */
      const inputs = (std.data && std.data.standards && std.data.standards.inputs) || {};
      const soph = Math.round(Number((inputs.SOPHOMORE || {}).price || 0) * 100);
      const jun = Math.round(Number((inputs.JUNIOR || {}).price || 0) * 100);
      ok('  live standards are available to check against', soph > 0 && jun > 0,
        { soph, jun });
      if (soph > 0 && jun > 0) {
        eq('  expected is the ADDITIVE sum of both lines, from live standards',
          mine.expected_cents, soph + jun);
        ok('  which is strictly more than either package alone',
          mine.expected_cents > soph && mine.expected_cents > jun, mine.expected_cents);
      }
      if (snapTotal != null) {
        eq('  and it equals the amount frozen into the stop', mine.expected_cents, snapTotal);
      }
      eq('  with nothing reconciled yet', mine.reconciled_cents, 0);
      eq('  so the whole amount is outstanding', mine.outstanding_cents, mine.expected_cents);
      eq('  and it is listed as unpaid, naming the customer', mine.unpaid.length, 1);
      ok('  with the responsible driver named',
        /responsible/.test(String(mine.unpaid[0].who)), mine.unpaid[0]);
      eq('  the card is not settled', mine.settled, false);
    }

    /* Now pay it — in cash, with a tip — and check the tip stays the driver's. */
    const TIP = 500;
    await call('/api/operator/money', { method: 'POST', body: {
      route_stop_id: stop.id, action: 'CASH_RECEIVED', method: 'CASH',
      amount_cents: mine ? mine.expected_cents : 0, tip_cents: TIP } });

    const after = await call('/api/operator/money-by-driver?date=' + date);
    const paid = (after.data.drivers || []).find((d) => d.driver_id === driverId);
    if (paid && mine) {
      eq('  once verified, nothing is outstanding', paid.outstanding_cents, 0);
      eq('  reconciled equals expected', paid.reconciled_cents, paid.expected_cents);
      eq('  and the cash bucket holds it', paid.by_method.CASH, mine.expected_cents);
      /* THE TIP RULE. */
      eq('  the tip is shown', paid.tips_cents, TIP);
      eq('  and is NOT in expected', paid.expected_cents, mine.expected_cents);
      eq('  nor in reconciled', paid.reconciled_cents, mine.expected_cents);
      eq('  nor in outstanding', paid.outstanding_cents, 0);
      eq('  the card now reads as settled', paid.settled, true);
      ok('  and says so in one sentence', /All square/.test(String(paid.summary)),
        paid.summary);
    }

    /* Reloading must not double-count. */
    const reload = await call('/api/operator/money-by-driver?date=' + date);
    const again = (reload.data.drivers || []).find((d) => d.driver_id === driverId);
    if (again && paid) {
      eq('a reload does not duplicate revenue', again.expected_cents, paid.expected_cents);
      eq('  nor duplicate the reconciliation', again.reconciled_cents, paid.reconciled_cents);
      eq('  nor the delivery count', again.deliveries, paid.deliveries);
    }
  }
}

console.log('\n' + passes + ' passed / ' + failures + ' failed');
process.exit(failures ? 1 : 0);
