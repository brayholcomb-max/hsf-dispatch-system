/* THREE PAID ORDERS AND ONE FREE ONE IS FOUR DELIVERIES (5.0H.74, Phases 19, 21, 22).
 *
 * The owner said there were four orders this Saturday. The previous pass
 * reported three, because one of them is a make-good and a make-good is not a
 * sale. Both statements were true and only one of them was useful: somebody
 * has to load, drive and stack four times, and the driver is paid for four.
 *
 *   PRICE DOES NOT DECIDE WHETHER PHYSICAL WORK EXISTS.
 *
 * That is the misunderstanding this suite exists to make permanent, along with
 * the business rule he settled to go with it: a custom piece count is converted
 * to a planning load by dividing by the ACTIVE Junior piece standard, and HSF
 * does that arithmetic itself, at planning time, from whatever standard is live
 * then.
 *
 * Synthetic customers throughout.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });
const close = (l, a, b, tol, x) => ok(l + '  got=' + JSON.stringify(a),
  Math.abs(Number(a) - Number(b)) < tol, x !== undefined ? x : { expected: b });

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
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

const runStamp = 7401 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
/* A DAY THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). The `3800 + 16 * block` Saturday kept two runs
   of this suite apart and nothing else: on the gate's shared database it could be a Saturday
   another suite had already filled. It is now asked of the server first (tests/fixture-day.mjs). */
const [DAY] = await emptyDays((path) => req(path).then((r) => r.data), { seed: 10518 });
const stamp = String(runStamp).slice(-6);

/* ---- the canonical conversion, straight from the optimizer ---- */
const { juniorEquivalent } = await import('../../functions/_lib/optimizer/adapter.mjs');

console.log('\n== one formula, and it is the optimizer’s own ==');
{
  /* NOTHING BELOW HARD-CODES AN ANSWER. Each expectation is the formula the
     owner chose — pieces divided by the active Junior count — so a change to
     the standard changes both sides together and the assertion still means
     something. */
  const std = (n) => ({ packages: { JUNIOR: { count: n } }, seniorSections: 3 });

  close('220 sticks against a 210-piece Junior',
        juniorEquivalent('CUSTOM', std(210), 220), 220 / 210, 1e-9);
  close('  and against a 200-piece Junior it moves',
        juniorEquivalent('CUSTOM', std(200), 220), 220 / 200, 1e-9);
  ok('    which is a bigger load, because the Junior got smaller',
     juniorEquivalent('CUSTOM', std(200), 220) > juniorEquivalent('CUSTOM', std(210), 220));

  close('one piece is one piece',
        juniorEquivalent('CUSTOM', std(210), 1), 1 / 210, 1e-9);
  eq('exactly one Junior’s worth of pieces is exactly one Junior',
     juniorEquivalent('CUSTOM', std(210), 210), 1);
  close('several Juniors’ worth scales',
        juniorEquivalent('CUSTOM', std(210), 630), 3, 1e-9);
  /* A package whose size is physical must not move when the split changes. */
  eq('and a physical package ignores the piece standard entirely',
     juniorEquivalent('JUNIOR', std(210)), juniorEquivalent('JUNIOR', std(200)));
}

console.log('\n== three sales and one make-good ==');
/* Somebody has to be able to drive them, or the plan section below is
   measuring an empty day rather than a four-delivery one. */
const drv = await req('/api/operator/drivers', { body: {
  display_name: 'ZZ Four Driver ' + stamp,
  phone: '(555) 040-' + String(runStamp).slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
if (drv.status !== 200) throw new Error('driver refused: ' + JSON.stringify(drv.data));
await req('/api/operator/trucks', { body: {
  driver_id: drv.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 6,
  evidence_note: 'Test fixture capacity. Not a real measurement.' } });
await req('/api/operator/availability', { body: {
  date: DAY, driver_id: drv.data.driver_id, response: 'YES' } });

const orders = [];
for (let i = 0; i < 3; i++) {
  const o = await req('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'four-' + stamp + '-' + i,
    customer_name: 'ZZ Four Customer ' + i + ' ' + stamp,
    phone: '(555) 041-' + String(runStamp + i * 13).slice(-4),
    address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
    requested_date: DAY, expected_home: 'YES',
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  if (o.status !== 200) throw new Error('order refused: ' + JSON.stringify(o.data));
  orders.push(o.data.order_id);
}
eq('three paid orders exist', orders.length, 3);

const rec = await req('/api/operator/back-office', { body: { recovery: {
  original_order_id: orders[0],
  reason: 'Short load. Make-up agreed.',
  custom_description: '220 large sticks', custom_quantity: 220,
  custom_unit: 'LARGE_STICK', pricing_treatment: 'COMPLIMENTARY',
  requested_date: DAY } } });
eq('and one make-good', rec.status, 200, rec.data);
const RECOVERY = rec.data.service_recovery_id;
ok('  which is plannable without anybody doing arithmetic',
   rec.data.plannable === true, rec.data);
eq('    because the piece count is the input',
   rec.data.load_basis, 'PIECES_OVER_ACTIVE_JUNIOR_STANDARD');

console.log('\n== the make-good becomes an ordinary order on the ordinary path ==');
const fulfil = await req('/api/operator/orders', { body: {
  service_recovery_id: RECOVERY, requested_date: DAY } });
eq('it is created', fulfil.status, 200, fulfil.data);
const FREE_ORDER = fulfil.data.order_id;
ok('  linked back to the promise', fulfil.data.service_recovery_id === RECOVERY, fulfil.data);
eq('  and the customer is charged nothing', fulfil.data.customer_charge_display, '0.00');

{
  /* It took the customer from the original delivery rather than being retyped:
     a make-good delivered to a different address than the delivery it makes
     good would be a new bug. */
  const list = await req('/api/operator/orders');
  const made = (list.data.orders || []).find((o) => o.id === FREE_ORDER);
  const orig = (list.data.orders || []).find((o) => o.id === orders[0]);
  ok('it went to the customer who was short-changed',
     made && orig && made.customer_name === orig.customer_name,
     { made: !!made, orig: !!orig });
}

console.log('\n== one promise, at most one live fulfilment ==');
{
  const again = await req('/api/operator/orders', { body: {
    service_recovery_id: RECOVERY, requested_date: DAY } });
  eq('a second fulfilment is refused', again.status, 400, again.data);
  ok('  and it says which order already covers it',
     /already scheduled/i.test(String(again.data.error && again.data.error.message)),
     again.data.error);
}

console.log('\n== THE DAY IS FOUR DELIVERIES ==');
{
  const board = await req('/api/operator/assignment-board?date=' + DAY);
  const mine = (board.data.orders || []).filter(
    (o) => orders.indexOf(o.order_id) !== -1 || o.order_id === FREE_ORDER);
  eq('four deliveries are on the board', mine.length, 4, mine.map((m) => m.order_id));

  /* AND ONLY THREE OF THEM ARE SALES. Both halves matter: the driver works
     four times, and the books count three. */
  const paid = mine.filter((o) => Number(o.amount_due_cents) > 0);
  eq('  three of them are paid work', paid.length, 3, paid.map((p) => p.amount_due_cents));
  const free = mine.filter((o) => Number(o.amount_due_cents) === 0);
  eq('  and one is a make-good at no charge', free.length, 1, free.map((f) => f.order_id));

  const booked = paid.reduce((n, o) => n + Number(o.amount_due_cents || 0), 0);
  const oneJunior = 29500;
  eq('booked revenue is the three sales only', booked, oneJunior * 3,
     { booked, expected: oneJunior * 3 });
}

console.log('\n== and the Saturday card says four deliveries, three paid ==');
{
  const t = await req('/api/operator/today?date=' + DAY);
  const sat = t.data && t.data.saturday;
  ok('the Saturday card exists', !!sat, Object.keys(t.data || {}));
  if (sat) {
    eq('it counts four deliveries', Number(sat.deliveries), 4, sat);
    eq('  three of which are sales', Number(sat.sales), 3, sat);
    eq('  and one is a make-good', Number(sat.make_goods), 1, sat);
    /* THE MONEY DOES NOT GO UP BECAUSE THE DELIVERY COUNT DID. */
    eq('booked revenue is three orders’ worth', Number(sat.booked_cents), 29500 * 3,
       { booked: sat.booked_cents });
    ok('  which is less than four orders’ worth',
       Number(sat.booked_cents) < 29500 * 4, sat.booked_cents);
  }
}

console.log('\n== the planner sizes the make-good itself ==');
{
  const plan = await req('/api/operator/plan?date=' + DAY);
  eq('a plan is produced', plan.status, 200, plan.data && plan.data.error);
  const a = ((plan.data.plan && plan.data.plan.assignments) || [])[0];
  ok('  with a driver on it', !!a, plan.data.plan && plan.data.plan.unassigned);
  if (a) {
    const stops = (a.stops || []).length +
      ((plan.data.plan.assignments || []).slice(1)
        .reduce((n, x) => n + (x.stops || []).length, 0));
    eq('  carrying four stops', stops, 4, stops);

    /* THE NUMBER NOBODY TYPED IN. Three Juniors plus 220 sticks against the
       live standard. Computed here the same way, so the assertion follows the
       standard rather than freezing an answer. */
    const std = await req('/api/operator/export?entity=standards_revisions&format=json');
    const active = (((std.data || {}).rows) || []).filter((r) => r.active)
      .sort((x, y) => Number(y.rev) - Number(x.rev))[0];
    /* price-calc-1: the make-good has no wood, so it is SECONDARY (owner 11/8): its sticks divide by the secondary
       Junior count when the revision knows two woods. */
    const woodCounts = active.wood_counts_json ? JSON.parse(active.wood_counts_json) : null;
    const juniorCount = (woodCounts && woodCounts.MEXICAN && woodCounts.MEXICAN.JUNIOR && Number(woodCounts.MEXICAN.JUNIOR.count)) ||
      JSON.parse(active.packages_json).JUNIOR.count;
    const expectedJE = 3 + (220 / juniorCount);
    const totalJE = (plan.data.plan.assignments || [])
      .reduce((n, x) => n + Number(x.total_junior_equivalents || 0), 0);
    close('  and a load of three Juniors plus the sticks', totalJE, expectedJE, 0.02,
       { totalJE, expectedJE, juniorCount });
    ok('    which nobody typed in', juniorCount > 0, { juniorCount });
  }
}

console.log('\n== a promise nobody quantified is the one that cannot be planned ==');
{
  const vague = await req('/api/operator/back-office', { body: { recovery: {
    reason: 'We owe them something for the trouble.' } } });
  eq('a make-good with no quantity is refused outright', vague.status, 400, vague.data);
  ok('  because there is nothing to deliver',
     /What is owed/i.test(String(vague.data.error && vague.data.error.message)),
     vague.data.error);
}

console.log('\n== zero and nonsense piece counts are refused ==');
{
  for (const bad of [0, -5]) {
    const r = await req('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'bad-' + stamp + '-' + bad,
      customer_name: 'ZZ Bad Pieces ' + stamp,
      phone: '(555) 042-' + String(runStamp).slice(-4),
      address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
      requested_date: DAY, expected_home: 'YES',
      source_timestamp: new Date().toISOString(),
      items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: bad }] } });
    eq('  ' + bad + ' pieces is refused', r.status, 400, r.data);
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
