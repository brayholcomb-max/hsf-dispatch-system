/* Pass 5.0H.20 Parts 11 and 12 — repairing the part of the day that broke.

   A driver saying no at eight in the morning is the most common thing that goes
   wrong on a Saturday. The system used to say "Lowell is no longer available"
   and stop there, leaving Harlan to work out who was carrying what, whose truck
   could take it, whether it caused a barn reload and whether anybody had been
   promised a time.

   WHAT THIS SUITE HOLDS THE REPAIR TO:

     1. it names who dropped out, how many deliveries, and what they are worth;
     2. it moves ONLY the orphaned work — everybody still driving keeps their
        customers AND their order, because a repair that reshuffles five drivers
        because one cancelled has turned a small problem into a morning's work;
     3. it respects capacity, availability, training, a connected phone and
        barn reloads, and never silently overfills anybody;
     4. work already DONE is never treated as orphaned;
     5. an approved day is not quietly repaired behind the driver's back;
     6. what it cannot place comes back with the money and the repair;
     7. it is a SUGGESTION until applied, applying writes a DRAFT, and applying
        twice moves nothing twice.

   FAKE DATA ONLY. Stamped drivers, stamped customers, a date this run owns.

     npx wrangler pages dev --port 8788
     node tests/backend/reassignment.test.mjs */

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
/* DAYS THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). `3400 + n + 16 * RUN_BLOCK` kept two runs
   of this suite apart and nothing else: on the gate's shared database it could land on a day
   another suite had already filled, and that suite's drivers and customers were then planned
   into this one. Each day is now asked of the server first (tests/fixture-day.mjs). */
const OWN_DAYS = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10507, count: 5 });
const dateFor = (n) => {
  if (!OWN_DAYS[n - 1]) throw new Error('dateFor(' + n + '): this suite only proved 5 days empty');
  return OWN_DAYS[n - 1];
};

let phoneSeq = 0;
const phone = () => '(555) 5' + String(10 + (++phoneSeq)).slice(-2) + '-' + tail;

async function makeDriver(name, opts = {}) {
  const made = await call('/api/operator/drivers', { body: {
    display_name: name + ' ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = made.data.driver_id;
  if (opts.capacity !== null && opts.capacity !== undefined) {
    await giveTruck(call, id, { capacity_juniors: opts.capacity,
      evidence_note: 'Reassignment fixture. Not a real measurement.' });
  }
  if (opts.date) {
    await call('/api/operator/availability', { body: {
      date: opts.date, driver_id: id, response: opts.response || 'YES' } });
  }
  return { id, name, token: made.data.device_token };
}

async function makeOrder(date, label, items, extra = {}) {
  const r = await call('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'reas-' + stamp + '-' + label,
    customer_name: 'ZZ Reas ' + label + ' ' + stamp,
    phone: phone(), address: label + ' Reas Rd', service: 'STACKED',
    requested_date: date, source_timestamp: new Date().toISOString(),
    items, ...extra } });
  return r.data && r.data.order_id;
}

const repair = (date) => call('/api/operator/suggest-reassignment?date=' + date);

/* ==========================================================================
   1 — A DRIVER DROPS OUT: NAMED, PRICED, AND REPAIRED MINIMALLY
   ========================================================================== */
console.log('\n== somebody drops out, and only their work moves ==');
{
  const date = dateFor(1);
  const dropout = await makeDriver('ZZ Reas Dropout', { capacity: 6, date });
  const keepA = await makeDriver('ZZ Reas KeepA', { capacity: 6, date });
  const keepB = await makeDriver('ZZ Reas KeepB', { capacity: 6, date });

  /* Two customers each, so "everybody else unchanged" is a real claim. */
  const mine = [];
  for (const [label, drv] of [['D1', dropout], ['D2', dropout],
                              ['A1', keepA], ['A2', keepA],
                              ['B1', keepB], ['B2', keepB]]) {
    const id = await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]);
    await call('/api/operator/assign', { body: { order_id: id, driver_id: drv.id, date } });
    mine.push({ label, id, driver: drv.id });
  }

  const before = await call('/api/operator/assignment-board?date=' + date);
  const beforeByOrder = new Map((before.data.orders || [])
    .map((o) => [o.order_id, { driver: o.assigned_driver_id, seq: o.stop_sequence }]));
  eq('six customers are drafted', mine.length, 6);

  /* Nothing is wrong yet. */
  const quiet = await repair(date);
  eq('with nobody dropped out there is nothing to repair', quiet.data.needs_repair, false);

  /* The driver says no. */
  await call('/api/operator/availability', { body: {
    date, driver_id: dropout.id, response: 'NO' } });

  const res = await repair(date);
  eq('the repair view answers', res.status, 200);
  eq('  and says the day needs repairing', res.data.needs_repair, true);
  eq('  naming exactly one driver who dropped out', res.data.broken_drivers.length, 1);
  ok('  by name', /Dropout/.test(res.data.broken_drivers[0].driver_name),
    res.data.broken_drivers[0]);
  ok('  saying why', /said no/i.test(res.data.broken_drivers[0].why),
    res.data.broken_drivers[0].why);
  eq('  with the number of deliveries affected', res.data.affected_stops, 2);
  ok('  and what they are worth', res.data.affected_cents > 0, res.data.affected_display);
  ok('  the headline is readable in one line',
    /can no longer drive/.test(res.data.headline), res.data.headline);

  /* THE PROPOSAL: minimal. */
  eq('both orphans are given a new driver', res.data.proposal.moves.length, 2);
  eq('  and nothing is left unplaced', res.data.proposal.unplaced.length, 0);
  ok('  every move names who it came from and who it goes to',
    res.data.proposal.moves.every((m) => m.from_driver_name && m.to_driver_name),
    res.data.proposal.moves);
  ok('  no move goes back to the driver who dropped out',
    res.data.proposal.moves.every((m) => m.to_driver_id !== dropout.id),
    res.data.proposal.moves.map((m) => m.to_driver_name));
  ok('  the summary says everyone else is unchanged',
    /Everyone else is unchanged/.test(res.data.proposal.summary),
    res.data.proposal.summary);
  eq('  nothing has been applied yet', res.data.note.indexOf('Nothing has been changed') !== -1, true);

  /* APPLY IT. */
  const applied = await call('/api/operator/suggest-reassignment', { body: {
    date, apply: true, write_key: 'reas-' + stamp } });
  eq('applying the repair answers', applied.status, 200);
  eq('  and moved both', applied.data.moved, 2);
  eq('  without approving anything', applied.data.approved, false);
  ok('  saying nobody was told', /nobody has\s+been told/i.test(applied.data.note),
    applied.data.note);

  /* MINIMUM NECESSARY CHANGE — the whole point of Part 12. */
  const after = await call('/api/operator/assignment-board?date=' + date);
  const afterByOrder = new Map((after.data.orders || [])
    .map((o) => [o.order_id, { driver: o.assigned_driver_id, seq: o.stop_sequence }]));

  const untouched = mine.filter((m) => m.driver !== dropout.id);
  ok('every unaffected customer kept their driver',
    untouched.every((m) => afterByOrder.get(m.id).driver === beforeByOrder.get(m.id).driver),
    untouched.map((m) => [m.label, beforeByOrder.get(m.id).driver, afterByOrder.get(m.id).driver]));
  ok('  and kept their position on the route',
    untouched.every((m) => afterByOrder.get(m.id).seq === beforeByOrder.get(m.id).seq),
    untouched.map((m) => [m.label, beforeByOrder.get(m.id).seq, afterByOrder.get(m.id).seq]));

  const moved = mine.filter((m) => m.driver === dropout.id);
  ok('and both orphans really moved',
    moved.every((m) => afterByOrder.get(m.id).driver &&
      afterByOrder.get(m.id).driver !== dropout.id),
    moved.map((m) => afterByOrder.get(m.id)));
  eq('nothing on the day is unassigned', after.data.day.unassigned, 0);

  /* IDEMPOTENT. */
  const again = await call('/api/operator/suggest-reassignment', { body: {
    date, apply: true, write_key: 'reas-' + stamp } });
  eq('applying the same repair again is accepted', again.status, 200);
  ok('  and moves nothing twice',
    again.data.already_applied === true || again.data.moved === 0, again.data);
}

/* ==========================================================================
   2 — WORK ALREADY DONE IS NOT ORPHANED
   ========================================================================== */
console.log('\n== a finished delivery is not reassigned ==');
{
  const date = dateFor(2);
  const drv = await makeDriver('ZZ Reas Done', { capacity: 6, date });
  const other = await makeDriver('ZZ Reas Other', { capacity: 6, date });

  const ids = [];
  for (const label of ['E1', 'E2']) {
    const id = await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]);
    ids.push(id);
    await call('/api/operator/assign', { body: { order_id: id, driver_id: drv.id, date } });
  }

  const offered = await call('/api/operator/plan?date=' + date);
  ok('the day can be planned', !!(offered.data && offered.data.plan),
    offered.data && offered.data.reason);
  await call('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'reas-done-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });

  const rt = await call('/api/driver/route/current?date=' + date, { token: drv.token });
  const stops = rt.data.stops || [];
  ok('the driver has the day', stops.length === 2, stops.length);
  await call('/api/driver/events', { token: drv.token, body: { events: [{
    event_id: 'reas_done_' + stamp, route_stop_id: stops[0].stop_id,
    event_type: 'COMPLETE', client_created_at: new Date().toISOString(), payload: {} }] } });

  await call('/api/operator/availability', { body: {
    date, driver_id: drv.id, response: 'NO' } });

  const res = await repair(date);
  eq('the repair view answers', res.status, 200);
  /* The route is APPROVED, so the repair refuses to touch it at all — and says
     so rather than silently doing nothing. */
  ok('an approved day is not quietly repaired',
    res.data.approved_and_affected.length >= 1 || res.data.proposal.moves.length === 0,
    { approved: res.data.approved_and_affected.length,
      moves: res.data.proposal.moves.length });
  ok('  and the completed delivery is never listed as needing reassignment',
    !JSON.stringify(res.data.proposal.moves).includes(stops[0].order_id),
    res.data.proposal.moves);
  if (res.data.approved_and_affected.length) {
    ok('  the reason is that the day was already sent',
      /already been approved and sent/i.test(res.data.approved_and_affected[0].what),
      res.data.approved_and_affected[0]);
    ok('  and the action is a whole-day replan',
      /Re-plan/i.test(res.data.approved_and_affected[0].action),
      res.data.approved_and_affected[0]);
  }
}

/* ==========================================================================
   3 — WHEN NOBODY CAN TAKE IT, SAY SO WITH THE MONEY
   ========================================================================== */
console.log('\n== work nobody can take comes back priced, not hidden ==');
{
  const date = dateFor(3);
  const only = await makeDriver('ZZ Reas Only', { capacity: 6, date });
  const id = await makeOrder(date, 'F1', [{ package: 'JUNIOR', quantity: 1 }]);
  await call('/api/operator/assign', { body: { order_id: id, driver_id: only.id, date } });
  await call('/api/operator/availability', { body: {
    date, driver_id: only.id, response: 'NO' } });

  const res = await repair(date);
  eq('the day needs repairing', res.data.needs_repair, true);
  eq('  and nothing can be moved', res.data.proposal.moves.length, 0);
  eq('  the order comes back unplaced', res.data.proposal.unplaced.length, 1);
  ok('  with the money on it', res.data.proposal.unplaced[0].amount_due_cents > 0,
    res.data.proposal.unplaced[0].amount_due_display);
  ok('  a reason', /Nobody else has said yes|No remaining driver/i.test(
    res.data.proposal.unplaced[0].why), res.data.proposal.unplaced[0].why);
  ok('  and one repair', ['ASK DRIVERS', 'UPDATE TRUCK'].includes(
    res.data.proposal.unplaced[0].fix), res.data.proposal.unplaced[0].fix);
  ok('  the summary says nobody can take it',
    /No remaining driver can take this work/.test(res.data.proposal.summary),
    res.data.proposal.summary);
}

/* ==========================================================================
   4 — THE REPAIR RESPECTS CAPACITY AND REPORTS A RELOAD IT CAUSES
   ========================================================================== */
console.log('\n== a repair that needs a barn reload says so ==');
{
  const date = dateFor(4);
  const dropout = await makeDriver('ZZ Reas TightDrop', { capacity: 4, date });
  const tight = await makeDriver('ZZ Reas TightKeep', { capacity: 2, date });

  /* Two on the driver who stays, filling their truck; two on the one who goes. */
  for (const label of ['G1', 'G2']) {
    const id = await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]);
    await call('/api/operator/assign', { body: { order_id: id, driver_id: tight.id, date } });
  }
  for (const label of ['G3', 'G4']) {
    const id = await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]);
    await call('/api/operator/assign', { body: { order_id: id, driver_id: dropout.id, date } });
  }

  await call('/api/operator/availability', { body: {
    date, driver_id: dropout.id, response: 'NO' } });

  const res = await repair(date);
  eq('the day needs repairing', res.data.needs_repair, true);
  eq('  both orphans are placed', res.data.proposal.moves.length, 2);
  ok('  and the barn reload it causes is reported',
    res.data.proposal.extra_reloads >= 1 ||
    res.data.proposal.moves.some((m) => m.adds_reload),
    { reloads: res.data.proposal.extra_reloads,
      moves: res.data.proposal.moves.map((m) => m.adds_reload) });
  ok('  the summary mentions it',
    /barn reload/i.test(res.data.proposal.summary), res.data.proposal.summary);

  /* Applying it must not overfill anybody inside a single load. */
  await call('/api/operator/suggest-reassignment', { body: {
    date, apply: true, write_key: 'reas-tight-' + stamp } });
  const after = await call('/api/operator/assignment-board?date=' + date);
  const row = (after.data.drivers || []).find((d) => d.driver_id === tight.id);
  ok('the receiving driver now shows more than one load', row && row.loads_needed >= 2,
    row && { je: row.assigned_je, cap: row.capacity_juniors, loads: row.loads_needed });
  eq('and nothing on the day is unassigned', after.data.day.unassigned, 0);
}

/* ==========================================================================
   5 — OPERATOR ONLY
   ========================================================================== */
console.log('\n== a driver phone cannot repair the day ==');
{
  const date = dateFor(5);
  const drv = await makeDriver('ZZ Reas Auth', { capacity: 4, date });
  const asDriver = await call('/api/operator/suggest-reassignment?date=' + date,
    { token: drv.token });
  ok('a driver device token is refused',
    asDriver.status === 401 || asDriver.status === 403, asDriver.status);
  const badDate = await call('/api/operator/suggest-reassignment?date=nope');
  eq('a malformed date is refused', badDate.status, 400);
  const noApply = await call('/api/operator/suggest-reassignment', { body: { date } });
  eq('applying without saying so is refused', noApply.status, 400);
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
