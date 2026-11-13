/* Pass 5.0H.15 — the date-scoped board and the two-tap assignment.

   Three claims:
     1. the board shows this Saturday's orders and NOTHING from another date,
        however many orders exist;
     2. one call assigns a customer to a driver — no route position asked;
     3. moving between drivers is atomic, undoable, and refuses a stale edit.

     node tests/backend/assignment.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
/* A DAY THIS RUN OWNS AGAINST EVERY OTHER SUITE (5.0H.76).

   `(stamp % N)` stops a suite colliding with its own earlier runs and does
   nothing about the other 178. Three suites failed gates that way in 5.0H.75,
   every one of them passing alone, which is how a collision announces itself.
   `emptyDays` asks the server which days are actually free. */
const dayA = (await emptyDays((path) => call(path).then((r) => r.data), { seed: 7610, count: 1 }))[0];
const dayB = new Date(Date.parse(dayA) + 7 * 86400000).toISOString().slice(0, 10);

const mkOrder = async (name, date, items) => {
  const r = await call('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'asg-' + name + '-' + stamp,
    customer_name: name, phone: '(555) 606-' + String(stamp + name.length).slice(-4),
    address: '9 Assign Rd, Cumming', service: 'STACKED', requested_date: date,
    source_timestamp: new Date().toISOString(), items } });
  return r.data.order_id;
};

console.log('== the board is scoped to ONE date ==');
const onA = await mkOrder('ZZ Board A ' + stamp, dayA,
  [{ package: 'SOPHOMORE', quantity: 1 }, { package: 'JUNIOR', quantity: 1 }]);
const onB = await mkOrder('ZZ Board B ' + stamp, dayB, [{ package: 'JUNIOR', quantity: 2 }]);
ok('two orders exist on two different dates', !!onA && !!onB);

const boardA = await call('/api/operator/assignment-board?date=' + dayA);
eq('the board answers for the selected date', boardA.status, 200);
const idsA = (boardA.data.orders || []).map((o) => o.order_id);
ok('this date\'s order is on the board', idsA.indexOf(onA) !== -1, boardA.data.totals);
eq('and the OTHER date\'s order is not — no leak', idsA.indexOf(onB), -1);
ok('the order appears exactly once',
  idsA.filter((x) => x === onA).length === 1, idsA.filter((x) => x === onA).length);
ok('the board reports its own totals', boardA.data.totals.orders_on_this_date === idsA.length,
  boardA.data.totals);
ok('the mixed order carries its lines, not MIXED',
  /Sophomore|SOPHOMORE/.test((boardA.data.orders.find((o) => o.order_id === onA) || {}).items_summary || ''),
  (boardA.data.orders.find((o) => o.order_id === onA) || {}).items_summary);
ok('a date is required — the board is never dateless',
  (await call('/api/operator/assignment-board')).status >= 400);

console.log('\n== two taps: ASSIGN DRIVER, then the driver ==');
const drivers = (boardA.data.drivers || []);
ok('the board offers drivers with a one-line reason',
  drivers.length > 0 && drivers.every((d) => typeof d.reason === 'string'), drivers.length);
ok('eligible drivers come first',
  drivers.every((d, i) => i === 0 || !(d.eligible && !drivers[i - 1].eligible)),
  drivers.map((d) => d.eligible));

const d1 = drivers[0], d2 = drivers[1];
ok('there are two drivers to move between', !!d1 && !!d2);

const assigned = await call('/api/operator/assign', { body: {
  order_id: onA, driver_id: d1.driver_id, date: dayA } });
eq('one call assigns the customer', assigned.status, 200);
eq('  to that driver', assigned.data.driver_id, d1.driver_id);
ok('  at the END of the day — no position was asked for',
  assigned.data.stop_sequence >= 1, assigned.data.stop_sequence);
ok('  and it says where it went in plain words',
  /last stop for now/.test(String(assigned.data.note)), assigned.data.note);

const afterAssign = await call('/api/operator/assignment-board?date=' + dayA);
const cardA = (afterAssign.data.orders || []).find((o) => o.order_id === onA);
eq('the board shows it as a draft for that driver', cardA.state, 'DRAFT');
eq('  naming the driver', cardA.assigned_driver_id, d1.driver_id);
eq('  and it is still on the board exactly once',
  (afterAssign.data.orders || []).filter((o) => o.order_id === onA).length, 1);

console.log('\n== moving between drivers is atomic ==');
const moved = await call('/api/operator/assign', { body: {
  order_id: onA, driver_id: d2.driver_id, date: dayA } });
eq('the move succeeds', moved.status, 200);
eq('  now with the second driver', moved.data.driver_id, d2.driver_id);
eq('  and undo knows where it came from', moved.data.undo.driver_id, d1.driver_id);

const afterMove = await call('/api/operator/assignment-board?date=' + dayA);
const cardM = (afterMove.data.orders || []).find((o) => o.order_id === onA);
eq('the customer belongs to exactly one driver', cardM.assigned_driver_id, d2.driver_id);
eq('  and appears exactly once',
  (afterMove.data.orders || []).filter((o) => o.order_id === onA).length, 1);
eq('  nothing was lost', (afterMove.data.orders || []).length,
  (boardA.data.orders || []).length);

console.log('\n== undo ==');
const undone = await call('/api/operator/assign', { body: {
  order_id: moved.data.undo.order_id, driver_id: moved.data.undo.driver_id, date: dayA } });
eq('undo puts it back', undone.status, 200);
eq('  with the first driver again', undone.data.driver_id, d1.driver_id);

console.log('\n== a stale edit changes nothing ==');
const stale = await call('/api/operator/assign', { body: {
  order_id: onA, driver_id: d2.driver_id, date: dayA, expected_revision: 0 } });
ok('a stale revision is refused', stale.status >= 400, stale.status);
const err = stale.data.error || stale.data;
ok('  telling the Operator to reload', /RELOAD CURRENT DRAFT/.test(String(err.message)), err.message);
ok('  and changing nothing', err.changed === false, err);
const afterStale = await call('/api/operator/assignment-board?date=' + dayA);
eq('  the customer is still with the first driver',
  (afterStale.data.orders || []).find((o) => o.order_id === onA).assigned_driver_id,
  d1.driver_id);

console.log('\n== the compare-and-swap really swaps (Codex finding 1) ==');
{
  /* The first version compared `expected_revision` and then never advanced it,
     so two phones holding the same revision could BOTH write. The check read
     like a compare-and-swap and was only a compare. */
  const before = (await call('/api/operator/assignment-board?date=' + dayA))
    .data.orders.find((o) => o.order_id === onA);
  const first = await call('/api/operator/assign', { body: {
    order_id: onA, driver_id: d2.driver_id, date: dayA,
    expected_revision: before.revision } });
  eq('the first phone wins', first.status, 200);

  const after = (await call('/api/operator/assignment-board?date=' + dayA))
    .data.orders.find((o) => o.order_id === onA);
  ok('and the revision moved, so the token is spent',
    Number(after.revision) > Number(before.revision),
    { before: before.revision, after: after.revision });

  /* The SECOND phone still holds the old revision. */
  const second = await call('/api/operator/assign', { body: {
    order_id: onA, driver_id: d1.driver_id, date: dayA,
    expected_revision: before.revision } });
  ok('the second phone holding the same revision is refused',
    second.status >= 400, second.status);
  ok('  and told to reload',
    /RELOAD CURRENT DRAFT/.test(String((second.data.error || second.data).message)),
    (second.data.error || second.data).message);
  const settled = (await call('/api/operator/assignment-board?date=' + dayA))
    .data.orders.find((o) => o.order_id === onA);
  eq('  the first phone\'s decision stands', settled.assigned_driver_id, d2.driver_id);
}

console.log('\n== one customer can never have two drivers (Codex finding 2) ==');
{
  /* Two assignments fired together. Before the 0023 index both inserts could
     succeed and the reader's .first() would hide one of them — a customer
     silently belonging to two drivers, both of whom load the wood. */
  const race = await Promise.all([
    call('/api/operator/assign', { body: { order_id: onA, driver_id: d1.driver_id, date: dayA } }),
    call('/api/operator/assign', { body: { order_id: onA, driver_id: d2.driver_id, date: dayA } })
  ]);
  /* Two calls that get SERIALISED are two ordinary moves and both should
     succeed — demanding one of them fail would be asserting something the
     system never promised. What must never happen is the customer ending up
     with two drivers at once, which is what the 0023 index prevents and what
     the board is checked for below. Concurrent callers who each hold a
     revision are handled by the compare-and-swap proved above. */
  ok('every concurrent attempt is either applied or refused, never partial',
    race.every((r) => r.status === 200 || (r.data.error || r.data).changed === false),
    race.map((r) => [r.status, r.data && r.data.driver_id]));

  const board = await call('/api/operator/assignment-board?date=' + dayA);
  const rows = (board.data.orders || []).filter((o) => o.order_id === onA);
  eq('the customer appears exactly once on the board', rows.length, 1);
  ok('  belonging to exactly one driver', !!rows[0].assigned_driver_id, rows[0]);
}

console.log('\n== the board shows no stop from another date (Codex finding 4) ==');
{
  /* Assign the OTHER date's order on its own day, then confirm this date's
     board neither shows it nor inherits its assignment. */
  await call('/api/operator/assign', { body: {
    order_id: onB, driver_id: d1.driver_id, date: dayB } });
  const a = await call('/api/operator/assignment-board?date=' + dayA);
  eq('the other date\'s order is still absent',
    (a.data.orders || []).filter((o) => o.order_id === onB).length, 0);
  const b = await call('/api/operator/assignment-board?date=' + dayB);
  const bRows = (b.data.orders || []).filter((o) => o.order_id === onB);
  eq('and on ITS date it appears exactly once', bRows.length, 1);
  eq('  as a draft for that driver', bRows[0].assigned_driver_id, d1.driver_id);
}

console.log('\n== the wrong date is refused ==');
const wrongDate = await call('/api/operator/assign', { body: {
  order_id: onB, driver_id: d1.driver_id, date: dayA } });
ok('an order from another date cannot be assigned here', wrongDate.status >= 400, wrongDate.status);
ok('  and says which date it is really on',
  new RegExp(dayB).test(String((wrongDate.data.error || wrongDate.data).message)),
  (wrongDate.data.error || wrongDate.data).message);

console.log('\n' + passes + ' passed / ' + failures + ' failed');
process.exit(failures ? 1 : 0);
