/* "YES, BUT I HAVE TO BE DONE BY FOUR" (5.0H.75, Phases 5-9).
 *
 * The owner asked whether Alton could work the whole route. The roster could
 * not answer: YES meant "I can work", full stop.
 *
 * The column has existed since migration 0038 and the optimizer has always
 * honoured it. NOTHING EVER WROTE IT — so the capability was present, correct,
 * and unreachable, which is the most expensive kind of missing feature because
 * it looks finished from every direction except use.
 *
 * TWO END TIMES THAT MUST NOT BE CONFUSED:
 *   the planner's expectation of when the day finishes, which may slip;
 *   the driver's constraint, which may not.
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

const runStamp = 7501 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
/* A DAY THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). The `3800 + 16 * block` Saturday kept two runs
   of this suite apart and nothing else: on the gate's shared database it could be a Saturday
   another suite had already filled. It is now asked of the server first (tests/fixture-day.mjs). */
const [DAY] = await emptyDays((path) => req(path).then((r) => r.data), { seed: 10516 });
const stamp = String(runStamp).slice(-6);

const drv = await req('/api/operator/drivers', { body: {
  display_name: 'ZZ Finish Driver ' + stamp,
  phone: '(555) 031-' + String(runStamp).slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data.driver_id;
ok('a driver exists', !!DRIVER, drv.data);
await req('/api/operator/trucks', { body: {
  driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 6,
  evidence_note: 'Test fixture capacity. Not a real measurement.' } });

const rowFor = async (driverId, date) => {
  const r = await req('/api/operator/export?entity=driver_availability&format=json');
  return (((r.data || {}).rows) || []).filter(
    (x) => x.driver_id === driverId && x.delivery_date === date)[0] || null;
};

console.log('\n== an ordinary YES stays ordinary ==');
{
  const r = await req('/api/operator/availability', { body: {
    date: DAY, driver_id: DRIVER, response: 'YES' } });
  eq('it is accepted', r.status, 200, r.data);
  const row = await rowFor(DRIVER, DAY);
  ok('  and nothing was invented about when he has to finish',
     !row.end_is_hard, row);
  ok('  nobody was made to fill in a form',
     r.data.must_be_done_by === undefined, r.data);
}

console.log('\n== a YES with a limit records the limit ==');
{
  const r = await req('/api/operator/availability', { body: {
    date: DAY, driver_id: DRIVER, response: 'YES', must_be_done_by: '16:00' } });
  eq('it is accepted', r.status, 200, r.data);
  eq('  and says so back', r.data.must_be_done_by, '16:00');
  ok('    in words a person can act on',
     /will not build a day that finishes after 16:00/.test(String(r.data.says)), r.data.says);
  const row = await rowFor(DRIVER, DAY);
  eq('  the end time is stored', row.estimated_end, '16:00', row);
  ok('  and it is marked as hard, not as an estimate',
     row.end_is_hard === 1 || row.end_is_hard === true, row);
}

console.log('\n== a hard end is never erased by a write that did not mention it ==');
{
  /* THE FAILURE THIS PREVENTS: silently forgetting that a driver has to be
     home by four is how a route gets sent that he cannot finish. Every
     availability writer is exercised. */
  await req('/api/operator/availability', { body: {
    date: DAY, driver_id: DRIVER, response: 'YES', note: 'Confirmed by text.' } });
  let row = await rowFor(DRIVER, DAY);
  ok('a plain re-confirmation keeps it', row.end_is_hard === 1, row);
  eq('  and keeps the time', row.estimated_end, '16:00', row);

  await req('/api/operator/availability', { body: {
    date: DAY, driver_id: DRIVER, alt_start: '09:00', alt_end: '15:00' } });
  row = await rowFor(DRIVER, DAY);
  ok('proposing a different window keeps it', row.end_is_hard === 1, row);

  await req('/api/operator/availability', { body: { confirm_unusual_day: true, /* LC1.1: a fixture Saturday is years out on purpose. */ 
    date: DAY, requested_start: '08:00', estimated_end: '17:00', scope: 'PREFERRED' } });
  row = await rowFor(DRIVER, DAY);
  ok('and re-opening the round for everybody keeps it', row.end_is_hard === 1, row);
}

console.log('\n== it can be taken off again, deliberately ==');
{
  const r = await req('/api/operator/availability', { body: {
    date: DAY, driver_id: DRIVER, response: 'YES', must_be_done_by: '' } });
  eq('an empty limit is accepted', r.status, 200, r.data);
  eq('  and reported as none', r.data.must_be_done_by, null);
  const row = await rowFor(DRIVER, DAY);
  ok('  and the flag is cleared', !row.end_is_hard, row);
}

console.log('\n== nonsense is refused rather than stored ==');
{
  const bad = await req('/api/operator/availability', { body: {
    date: DAY, driver_id: DRIVER, response: 'YES', must_be_done_by: 'lunchtime' } });
  eq('a time that is not a time is refused', bad.status, 400, bad.data);
  ok('  and it says what one looks like',
     /looks like 16:00/.test(String(bad.data.error && bad.data.error.message)), bad.data.error);

  const onNo = await req('/api/operator/availability', { body: {
    date: DAY, driver_id: DRIVER, response: 'NO', must_be_done_by: '16:00' } });
  eq('a finish time on a NO is refused', onNo.status, 400, onNo.data);
  ok('  because it means nothing',
     /only means something with a YES/i.test(String(onNo.data.error && onNo.data.error.message)),
     onNo.data.error);
}

console.log('\n== and the planner treats it as binding ==');
{
  /* Enough work that the day cannot finish by lunchtime, then a driver who
     says he must. The planner is given a genuinely impossible instruction and
     must not answer with a route that breaks it. */
  for (let i = 0; i < 4; i++) {
    const o = await req('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'fin-' + stamp + '-' + i,
      customer_name: 'ZZ Finish Customer ' + i + ' ' + stamp,
      phone: '(555) 032-' + String(runStamp + i * 9).slice(-4),
      address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
      requested_date: DAY, expected_home: 'YES',
      source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    if (o.status !== 200) throw new Error('order refused: ' + JSON.stringify(o.data));
    await req('/api/operator/assign', { body: {
      order_id: o.data.order_id, driver_id: DRIVER, date: DAY } });
  }

  await req('/api/operator/availability', { body: {
    date: DAY, driver_id: DRIVER, response: 'YES' } });
  const open = await req('/api/operator/plan?date=' + DAY);
  const openA = ((open.data.plan && open.data.plan.assignments) || [])[0];
  ok('with no limit there is a plan', !!openA, open.data.plan && open.data.plan.unassigned);
  const openEnd = openA && openA.finishes;

  await req('/api/operator/availability', { body: {
    date: DAY, driver_id: DRIVER, response: 'YES', must_be_done_by: '11:00' } });
  const tight = await req('/api/operator/plan?date=' + DAY);
  const tightA = ((tight.data.plan && tight.data.plan.assignments) || [])[0];

  /* EITHER the day is rebuilt to fit, OR the plan says it cannot be done.
     What must never happen is a route that quietly finishes after the time the
     driver said he had to leave. */
  const stopsPlanned = tightA ? (tightA.stops || []).length : 0;
  const unassigned = (tight.data.plan && tight.data.plan.unassigned || []).length;
  const violations = (tight.data.plan && tight.data.plan.violations) || [];
  ok('an impossible limit does not produce a silently over-running route',
     !tightA || stopsPlanned < 4 || unassigned > 0 || violations.length > 0,
     { openEnd, tightEnd: tightA && tightA.finishes, stopsPlanned, unassigned,
       violations: violations.slice(0, 3) });
  ok('  and the day is not simply the same one it built without the limit',
     !tightA || !openA || tightA.finishes !== openEnd || stopsPlanned < 4 ||
     unassigned > 0 || violations.length > 0,
     { openEnd, tightEnd: tightA && tightA.finishes });
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
