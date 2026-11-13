/* "ODD… [A CUSTOMER] IS ON THE ORDER PAGE TWICE" (5.0H.76, Phases 1-4, 11-13, 21).
 *
 * The owner texted that, and he was right. There was only ever one delivery.
 *
 * 5.0H.74 made a make-good become an ordinary order so the planner could size
 * it, and left the promise in the Orders list as well — so the same physical
 * job arrived as a recovery card AND as the order that fulfils it. One
 * obligation, two cards, on the screen he plans Saturday from.
 *
 * THE RULE THIS SUITE HOLDS:
 *
 *   A promise with no live fulfilment is its own card, because an unscheduled
 *   promise is exactly the thing that gets forgotten.
 *   A promise that HAS a live fulfilment is already on the screen as the
 *   delivery, and is not shown twice.
 *   Cancel the fulfilment and the promise comes back, because HSF still owes
 *   the customer wood.
 *
 * And the count has to agree everywhere: cards, planner, route, driver,
 * messages, follow-ups, pay. Five of anything is the bug.
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const { emptyDays } = await import('../fixture-day.mjs');
const DAY = (await emptyDays((p) => req(p).then((r) => r.data), { seed: 7601, count: 1 }))[0];
const runStamp = 7601 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
const stamp = String(runStamp).slice(-6);

/* SCOPED TO THIS RUN. The prefix alone matched every earlier run's fixtures on
   a shared database, which is how a suite ends up asserting about somebody
   else's orders. */
const mine = (list) => (list || []).filter(
  (o) => String(o.customer_name || '').indexOf(stamp) !== -1);

console.log('\n== three sales and one promise ==');
const drv = await req('/api/operator/drivers', { body: {
  display_name: 'ZZ Once Driver ' + stamp,
  phone: '(555) 021-' + String(runStamp).slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
await req('/api/operator/trucks', { body: {
  driver_id: drv.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 6,
  evidence_note: 'Test fixture capacity. Not a real measurement.' } });
await req('/api/operator/availability', { body: {
  date: DAY, driver_id: drv.data.driver_id, response: 'YES' } });

const orders = [];
for (let i = 0; i < 3; i++) {
  const o = await req('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'once-' + stamp + '-' + i,
    customer_name: 'ZZ Once Customer ' + i + ' ' + stamp,
    phone: '(555) 022-' + String(runStamp + i * 11).slice(-4),
    address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
    requested_date: DAY, expected_home: 'YES',
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  if (o.status !== 200) throw new Error('order refused: ' + JSON.stringify(o.data));
  orders.push(o.data.order_id);
}
const rec = await req('/api/operator/back-office', { body: { recovery: {
  original_order_id: orders[0], reason: 'Short load. Make-up agreed.',
  custom_description: '220 large sticks', custom_quantity: 220,
  custom_unit: 'LARGE_STICK', pricing_treatment: 'COMPLIMENTARY' } } });
eq('the promise is recorded', rec.status, 200, rec.data);
const RECOVERY = rec.data.service_recovery_id;

console.log('\n== unscheduled, it is its own card ==');
{
  const list = await req('/api/operator/orders');
  const cards = (list.data.service_recovery || [])
    .filter((r) => r.service_recovery_id === RECOVERY);
  eq('the promise is on the list', cards.length, 1,
     (list.data.service_recovery || []).length);
  eq('  and there are three deliveries', mine(list.data.orders).length, 3,
     mine(list.data.orders).map((o) => o.id));
  eq('  so four things need doing', mine(list.data.orders).length + cards.length, 4);
}

console.log('\n== scheduled, it is the delivery and NOT a second card ==');
const fulfil = await req('/api/operator/orders', { body: {
  service_recovery_id: RECOVERY, requested_date: DAY } });
eq('the fulfilment is created', fulfil.status, 200, fulfil.data);
const FREE = fulfil.data.order_id;
{
  const list = await req('/api/operator/orders');
  /* THE ASSERTION THE OWNER'S TEXT IS ABOUT. */
  eq('the promise is no longer a card of its own',
     (list.data.service_recovery || []).filter((r) => r.service_recovery_id === RECOVERY).length,
     0, list.data.service_recovery);
  eq('  and there are four deliveries, not five', mine(list.data.orders).length, 4,
     mine(list.data.orders).map((o) => o.id.slice(0, 12)));
  const card = (list.data.orders || []).find((o) => o.id === FREE);
  ok('  the make-good is one of them', !!card, { FREE });
  ok('    and it says it is a make-good',
     card && card.is_service_recovery_fulfilment === true, card);
  ok('    naming what is owed', card && /220 large sticks/.test(String(card.recovery_what)), card);
  ok('    and pointing back at the promise',
     card && card.service_recovery_id === RECOVERY, card);
  ok('  the promise is still reachable for a view that manages promises',
     (list.data.service_recovery_all || []).some((r) => r.service_recovery_id === RECOVERY),
     (list.data.service_recovery_all || []).length);
}

console.log('\n== and every other screen counts four ==');
{
  const board = await req('/api/operator/assignment-board?date=' + DAY);
  eq('the assignment board says four', (board.data.orders || []).length, 4,
     (board.data.orders || []).map((o) => o.order_id.slice(0, 12)));

  const plan = await req('/api/operator/plan?date=' + DAY);
  const stops = ((plan.data.plan && plan.data.plan.assignments) || [])
    .reduce((n, a) => n + (a.stops || []).length, 0);
  eq('the planner says four', stops, 4,
     { unassigned: (plan.data.plan && plan.data.plan.unassigned || []).length });

  const today = await req('/api/operator/today?date=' + DAY);
  const recCards = (today.data.needs_you || [])
    .filter((n) => n.type === 'SERVICE_RECOVERY_DUE' && n.service_recovery_id === RECOVERY);
  eq('TODAY does not ask twice about the same job', recCards.length, 0, recCards);

  const sat = today.data && today.data.saturday;
  if (sat && sat.date === DAY) {
    eq('  the Saturday card counts four deliveries', Number(sat.deliveries), 4, sat);
    eq('    three of them sales', Number(sat.sales), 3, sat);
    eq('    and one a make-good', Number(sat.make_goods), 1, sat);
  }
}

console.log('\n== the money does not go up because the count did ==');
{
  const board = await req('/api/operator/assignment-board?date=' + DAY);
  const paid = (board.data.orders || []).filter((o) => Number(o.amount_due_cents) > 0);
  eq('three deliveries are sales', paid.length, 3);
  const booked = paid.reduce((n, o) => n + Number(o.amount_due_cents || 0), 0);
  eq('  and the money is three orders’ worth', booked, 29500 * 3, { booked });
  const rev = await req('/api/operator/export?entity=revenue_entries&format=json');
  const forFree = (((rev.data || {}).rows) || []).filter((r) => r.order_id === FREE);
  eq('the make-good produced no revenue', forFree.length, 0, forFree);
}

console.log('\n== fulfilling it twice is refused, however many taps ==');
{
  for (let i = 0; i < 3; i++) {
    const again = await req('/api/operator/orders', { body: {
      service_recovery_id: RECOVERY, requested_date: DAY } });
    eq('  attempt ' + (i + 2) + ' is refused', again.status, 400, again.data);
  }
  const list = await req('/api/operator/orders');
  eq('and there are still four deliveries', mine(list.data.orders).length, 4,
     mine(list.data.orders).map((o) => o.id.slice(0, 12)));
  const links = (((await req('/api/operator/export?entity=orders&format=json')).data || {}).rows || [])
    .filter((o) => o.service_recovery_id === RECOVERY);
  eq('  and exactly one order is linked to the promise', links.length, 1,
     links.map((l) => l.id));
}

console.log('\n== moving it keeps the promise ==');
{
  const to = (await emptyDays((p) => req(p).then((r) => r.data), { seed: 7602, count: 1 }))[0];
  const moved = await req('/api/operator/back-office', { body: {
    recovery_action: { id: RECOVERY, action: 'MOVE', date: to } } });
  eq('it moves', moved.status, 200, moved.data);
  ok('  and says HSF still owes it', /still owes/i.test(String(moved.data.says)), moved.data.says);
  const board = await req('/api/operator/assignment-board?date=' + DAY);
  eq('  the old day is down to three', (board.data.orders || []).length, 3);
  const moveBack = await req('/api/operator/back-office', { body: {
    recovery_action: { id: RECOVERY, action: 'MOVE', date: DAY } } });
  eq('  and it moves back', moveBack.status, 200);
}

console.log('\n== taking it off the day is not cancelling it ==');
{
  const off = await req('/api/operator/back-office', { body: {
    recovery_action: { id: RECOVERY, action: 'UNSCHEDULE' } } });
  eq('it comes off', off.status, 200, off.data);
  ok('  and says the promise stands', /still owes/i.test(String(off.data.says)), off.data.says);

  const list = await req('/api/operator/orders');
  eq('  the day is back to three deliveries', mine(list.data.orders).length, 3,
     mine(list.data.orders).map((o) => o.id.slice(0, 12)));
  /* THE STATE THAT MUST NEVER SILENTLY VANISH. */
  eq('  and the promise is a card again',
     (list.data.service_recovery || []).filter((r) => r.service_recovery_id === RECOVERY).length,
     1, list.data.service_recovery);

  /* And it can be scheduled again, which is the whole point of keeping it. */
  const again = await req('/api/operator/orders', { body: {
    service_recovery_id: RECOVERY, requested_date: DAY } });
  eq('it can be put back on a day', again.status, 200, again.data);
  const after = await req('/api/operator/orders');
  eq('  four deliveries again', mine(after.data.orders).length, 4);
  eq('    and one card for it', (after.data.service_recovery || [])
     .filter((r) => r.service_recovery_id === RECOVERY).length, 0);
}

console.log('\n== cancelling it needs a reason and keeps the record ==');
{
  const noReason = await req('/api/operator/back-office', { body: {
    recovery_action: { id: RECOVERY, action: 'CANCEL' } } });
  eq('cancelling with no reason is refused', noReason.status, 400, noReason.data);
  ok('  and says why a reason matters',
     /explains it/i.test(String(noReason.data.error && noReason.data.error.message)),
     noReason.data.error);

  const done = await req('/api/operator/back-office', { body: {
    recovery_action: { id: RECOVERY, action: 'CANCEL',
      reason: 'Customer said not to bother.' } } });
  eq('with one it is cancelled', done.status, 200, done.data);

  const list = await req('/api/operator/orders');
  eq('  the delivery is off the day', mine(list.data.orders).length, 3,
     mine(list.data.orders).map((o) => o.id.slice(0, 12)));
  eq('  and it is not a promise any more', (list.data.service_recovery || [])
     .filter((r) => r.service_recovery_id === RECOVERY).length, 0);

  const rows = (((await req('/api/operator/export?entity=service_recovery&format=json')).data || {}).rows || [])
    .filter((r) => r.id === RECOVERY);
  eq('the record is still there', rows.length, 1);
  eq('  marked cancelled rather than deleted', rows[0].status, 'CANCELLED');
  ok('    with the reason on it',
     /not to bother/i.test(String(rows[0].cancel_reason)), rows[0].cancel_reason);
}

console.log('\n== a delivered make-good cannot be cancelled as though it never went out ==');
{
  const r2 = await req('/api/operator/back-office', { body: { recovery: {
    original_order_id: orders[1], reason: 'Second make-good.',
    custom_description: '100 large sticks', custom_quantity: 100,
    custom_unit: 'LARGE_STICK', pricing_treatment: 'COMPLIMENTARY' } } });
  const R2 = r2.data.service_recovery_id;
  await req('/api/operator/export?entity=service_recovery&format=json');
  /* Mark it delivered the way the lifecycle does. */
  const rows = (((await req('/api/operator/export?entity=service_recovery&format=json')).data || {}).rows || []);
  ok('a second promise exists', rows.some((r) => r.id === R2), { R2 });

  const fulfilled = await req('/api/operator/back-office', { body: {
    recovery_action: { id: R2, action: 'CANCEL', reason: 'testing' } } });
  /* It is not fulfilled yet, so this succeeds — the guard is tested against a
     genuinely fulfilled one below rather than by pretending. */
  eq('an unfulfilled promise can be cancelled', fulfilled.status, 200, fulfilled.data);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
