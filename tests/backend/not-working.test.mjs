/* NOBODY IS WORKING UNTIL THEY LEAVE THE BARN (5.0H.58, Phase 3).
 *
 * THE REPORT THIS COMES FROM. The owner's own Driver account showed as
 * working when he was not working. The cause was two lines in app.js:
 * the handler that OPENS the departure checklist stamped
 * `shift.startedAt = Date.now()` before navigating. He tapped in to look at
 * the checklist. From then on the app described him as on shift — no route,
 * no truck, no barn, no customer.
 *
 * Two mistakes, and the second is the one that made it unfalsifiable:
 * navigation was treated as work, and the PHONE was the authority. A number
 * in localStorage that nothing validates and nobody else can see.
 *
 * So the state is now derived on the server, in functions/_lib/work-state.mjs,
 * from facts the server holds: an active phone, an approved production route
 * for that driver on that day, and a departure record. This suite walks every
 * action the requirement lists as NOT a start and proves each one leaves the
 * driver NOT WORKING — then proves the one real start works, is idempotent
 * under every way a phone repeats itself, and refuses the wrong day, the wrong
 * route, a stale version and anything from Practice.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { WORK_STATES, WORK_STATE_WORDS, NOT_A_START, isWorking, deliveriesDone, startRefusal }
  from '../../functions/_lib/work-state.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

async function req(path, { method = 'GET', body = null, token = OP } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* ==========================================================================
   1. THE LINE THAT CAUSED IT IS GONE
   ========================================================================== */

console.log('\n== opening a screen no longer starts a shift ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const handler = (app.match(/'goto-start':[\s\S]{0,300}?\},/) || [''])[0];
  ok('the checklist handler exists', handler.length > 0, null);
  ok('  and it only navigates', !/startedAt\s*=/.test(handler), handler.slice(0, 200));

  /* The two places that DO set it are deliberate driver statements — "I am
     starting the route" — and they stay. This asserts the count so a third
     one cannot appear quietly. */
  /* Practice keeps its own shift object and its own clock — practiceState.shift
     is never the real one, so it is excluded by name rather than by counting. */
  const writers = (app.match(/(?<!practiceState\.)shift\.startedAt = Date\.now\(\)/g) || []).length;
  /* DP1 (2026-09-30): the first GO of the day is the departure itself, so it is the third route
     start. It is a statement that the truck is leaving, and it records the server departure. */
  /* livefix-3-store-4 (Driver 4.20.14): the one write lives in markShiftStarted(), which also stamps the
     business day of the start and first takes back a start from before the held route's day. The three
     route-start actions are still the only callers. */
  eq('exactly one local start write remains outside Practice (markShiftStarted)', writers, 1);
  ok('  inside markShiftStarted, with the business day stamped',
     /function markShiftStarted\(\) \{[\s\S]{0,200}shift\.startedAt = Date\.now\(\); shift\.startedDay = bizToday\(\)/.test(app), null);
  eq('  and only the three route-start actions call it', (app.match(/markShiftStarted\(\);/g) || []).length, 3);
  ok('  each is behind a route-start action',
     /'mark-startroute-sent'[\s\S]{0,700}markShiftStarted\(\)/.test(app) &&
     /'start-route-now'[\s\S]{0,500}markShiftStarted\(\)/.test(app) &&
     /'load-left-barn'[\s\S]{0,1000}markShiftStarted\(\)[\s\S]{0,400}departNow\(/.test(app), null);
}

console.log('\n== the state machine says what the words mean ==');
{
  /* SIX SINCE 5.0H.66. The new one sits between delivering and finished:
     every stop is settled and nobody has closed the day. It used to be folded
     into CLOSED, which said a driver was done while HSF's cash was still in
     their truck and the close time was null. */
  eq('there are six states', WORK_STATES.length, 6);
  eq('only one of them is working', WORK_STATES.filter(isWorking).length, 1);
  eq('  and it is the one that means it', isWorking('ACTIVE_PRODUCTION'), true);
  eq('a driver with a route who has not left is NOT working',
     isWorking('TODAY_ASSIGNED_NOT_STARTED'), false);
  /* NOR IS A DRIVER DRIVING BACK. They have no customer left and HSF is not
     waiting on them to deliver anything; calling that "working" would put every
     finished driver back on the Operator's screen as live work. */
  eq('a driver in closeout is NOT working',
     isWorking('DELIVERIES_DONE_CLOSEOUT_OPEN'), false);
  eq('  but their deliveries ARE done',
     deliveriesDone('DELIVERIES_DONE_CLOSEOUT_OPEN'), true);
  eq('  as are a closed day\'s', deliveriesDone('CLOSED'), true);
  eq('  and an active driver\'s are not', deliveriesDone('ACTIVE_PRODUCTION'), false);
  eq('  and reads as such', WORK_STATE_WORDS.PAIRED_IDLE, 'Not working');
  ok('  the new state reads as a place, not a status code',
     /back/i.test(WORK_STATE_WORDS.DELIVERIES_DONE_CLOSEOUT_OPEN),
     WORK_STATE_WORDS.DELIVERIES_DONE_CLOSEOUT_OPEN);
  ok('every listed non-start is named', NOT_A_START.length >= 15, NOT_A_START.length);
}

console.log('\n== the refusals, as pure decisions ==');
{
  const base = { id: 'rte_x', driver_id: 'drv_me', status: 'APPROVED', version: 3,
    route_date: '2026-09-05', data_mode: 'PRODUCTION', practice_session_id: null };
  const call = (route, extra) => startRefusal({ route, driverId: 'drv_me',
    date: '2026-09-05', prior: null, ...extra });

  eq('a good route starts', call(base), null);
  eq('somebody else\'s route', call({ ...base, driver_id: 'drv_other' }).reason, 'NOT_YOUR_ROUTE');
  eq('a draft route', call({ ...base, status: 'DRAFT' }).reason, 'ROUTE_NOT_APPROVED');
  eq('a canceled route', call({ ...base, status: 'CANCELED' }).reason, 'ROUTE_NOT_APPROVED');
  eq('a practice route', call({ ...base, practice_session_id: 'prc_1' }).reason, 'PRACTICE_ROUTE');
  eq('a non-production route', call({ ...base, data_mode: 'PRACTICE' }).reason, 'NOT_PRODUCTION');
  eq('next Saturday\'s route', call({ ...base, route_date: '2026-09-12' }).reason, 'WRONG_DAY');
  eq('last Saturday\'s route', call({ ...base, route_date: '2026-08-29' }).reason, 'WRONG_DAY');
  ok('  and says which way it is wrong',
     /cannot be started today/.test(call({ ...base, route_date: '2026-09-12' }).says) &&
     /cannot be started again/.test(call({ ...base, route_date: '2026-08-29' }).says), null);
  eq('a superseded version on the phone',
     call(base, { requestedVersion: 2 }).reason, 'STALE_VERSION');
  eq('  the current version is fine', call(base, { requestedVersion: 3 }), null);

  /* THE ONE THAT IS NOT AN ERROR. */
  const twice = call(base, { prior: { departed_at: '2026-09-05T13:00:00.000Z' } });
  eq('starting twice is already-started, not a failure', twice.reason, 'ALREADY_STARTED');
  eq('  and is flagged as such for the caller', twice.already, true);
}

/* ==========================================================================
   2. AGAINST THE REAL SERVER
   ========================================================================== */

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server — the API half of this suite needs one)');
  failures++;
  console.log('FAIL the API half of this suite could not run');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(1);
}

const [DAY, LATER] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5811, count: 2 });
const stamp = String(Date.now()).slice(-6);

const drv = await req('/api/operator/drivers', { method: 'POST', body: {
  display_name: 'ZZ NotWorking ' + stamp, phone: '(555) 011-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data.driver_id;
const DTOKEN = drv.data.device_token;
ok('a driver with a paired phone exists', !!DTOKEN, drv.status);

async function stateNow(date = DAY) {
  const r = await req('/api/operator/roster?date=' + date);
  const row = ((r.data && r.data.drivers) || []).find((d) => d.id === DRIVER) || {};
  return { state: row.work_state, working: row.working, words: row.work_words };
}

console.log('\n== a paired phone with no route is NOT working ==');
{
  const s = await stateNow();
  eq('the state is idle', s.state, 'PAIRED_IDLE');
  eq('  and the word for it is plain', s.words, 'Not working');
  eq('  and it is not working', s.working, false);
}

console.log('\n== being given a route does not make anybody working ==');
let routeId = null, routeVersion = null;
{
  await req('/api/operator/trucks', { method: 'POST', body: { driver_id: DRIVER,
    truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    evidence_note: 'Work-state fixture. Not a real measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: DRIVER, response: 'YES' } });

  const o = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', submission_id: 'nw-' + stamp,
    customer_name: 'ZZ NotWorking Cust ' + stamp, phone: '(555) 011-9' + stamp.slice(-3),
    address: '9 Notworking Way, Cumming', service: 'STACKED', requested_date: DAY,
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await req('/api/operator/assign', { method: 'POST', body: {
    order_id: o.data.order_id, driver_id: DRIVER, date: DAY } });

  const assigned = await stateNow();
  eq('an assignment alone leaves them not working', assigned.working, false);

  const plan = await req('/api/operator/plan?date=' + DAY);
  const ap = await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'nw-' + stamp,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  eq('the day approves', ap.status, 200);

  const s = await stateNow();
  eq('an APPROVED route on their phone is still not working', s.state, 'TODAY_ASSIGNED_NOT_STARTED');
  eq('  and says so in words', s.words, 'Not started');
  eq('  and is not working', s.working, false);

  const routes = await req('/api/operator/routes?date=' + DAY);
  const mine = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === DRIVER);
  routeId = mine && mine.id; routeVersion = mine && mine.version;
  ok('the route exists', !!routeId, null);
}

console.log('\n== reading the route, the map and a customer are not work ==');
{
  await req('/api/driver/route/current', { token: DTOKEN });
  await req('/api/driver/readiness?date=' + DAY, { token: DTOKEN });
  await req('/api/operator/route-map?date=' + DAY);
  const s = await stateNow();
  eq('after the phone reads everything it can, still not working', s.working, false);
  eq('  the state has not moved', s.state, 'TODAY_ASSIGNED_NOT_STARTED');
}

console.log('\n== completing the checklist is not starting ==');
{
  const rd = await req('/api/driver/readiness?date=' + DAY, { token: DTOKEN });
  const items = ((rd.data && rd.data.items) || []).map((i) => i.key);
  ok('there is a checklist', items.length > 0, items.length);
  for (const key of items) {
    await req('/api/driver/readiness', { method: 'POST', token: DTOKEN,
      body: { date: DAY, route_id: routeId, item_key: key, state: 'CONFIRMED',
              write_key: 'nw-' + stamp + '-' + key } });
  }
  const s = await stateNow();
  eq('every box ticked, and still not working', s.working, false);
  eq('  because nobody has left the barn', s.state, 'TODAY_ASSIGNED_NOT_STARTED');
}

console.log('\n== the wrong day, the wrong route and a stale version are refused ==');
{
  /* The driver is standing in a different day from the one the route is for.
     The phone's own date is what says so, and the route's date is fixed. */
  const wrongDay = await req('/api/driver/readiness', { method: 'POST', token: DTOKEN,
    body: { date: LATER, route_id: routeId, action: 'DEPART' } });
  eq('a route for a different day cannot be started', wrongDay.status, 400);
  eq('  by name', wrongDay.data.error.reason, 'WRONG_DAY');
  ok('  naming the day it is for', wrongDay.data.error.message.indexOf(DAY) !== -1,
     wrongDay.data.error.message);

  const stale = await req('/api/driver/readiness', { method: 'POST', token: DTOKEN,
    body: { date: DAY, route_id: routeId, action: 'DEPART', route_version: routeVersion - 1 } });
  eq('a phone holding an old plan version is refused', stale.status, 400);
  eq('  by name', stale.data.error.reason, 'STALE_VERSION');
  ok('  and told what to do', /let it update/i.test(stale.data.error.message), stale.data.error.message);

  const other = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ NotWorking Other ' + stamp, phone: '(555) 012-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const theirs = await req('/api/driver/readiness', { method: 'POST', token: other.data.device_token,
    body: { date: DAY, route_id: routeId, action: 'DEPART' } });
  eq('another driver cannot start this route', theirs.status, 403);

  const s = await stateNow();
  eq('and after all of that, still nobody is working', s.working, false);
}

console.log('\n== leaving the barn is the one thing that starts a day ==');
let departedAt = null;
{
  const go = await req('/api/driver/readiness', { method: 'POST', token: DTOKEN,
    body: { date: DAY, route_id: routeId, action: 'DEPART', route_version: routeVersion } });
  eq('the departure is accepted', go.status, 200);
  departedAt = go.data.departed_at;
  ok('  and stamped', !!departedAt, go.data);
  eq('  the server hands back the new state', go.data.work_state.state, 'ACTIVE_PRODUCTION');

  const s = await stateNow();
  eq('NOW they are working', s.state, 'ACTIVE_PRODUCTION');
  eq('  in the owner\'s words', s.words, 'Working now');
  eq('  and it is true', s.working, true);
}

console.log('\n== repeating the start does not create a second day ==');
{
  for (const label of ['a double tap', 'a retry after a tunnel', 'a second tab',
                       'a replayed offline queue']) {
    const again = await req('/api/driver/readiness', { method: 'POST', token: DTOKEN,
      body: { date: DAY, route_id: routeId, action: 'DEPART', route_version: routeVersion } });
    eq('  ' + label + ' is accepted', again.status, 200);
    eq('    and returns the ORIGINAL start time', again.data.departed_at, departedAt);
    eq('    and says it already happened', again.data.already, true);
  }
  const s = await stateNow();
  eq('still exactly one day, still working', s.state, 'ACTIVE_PRODUCTION');
}

console.log('\n== a day that has rolled over is finished, not still running ==');
{
  /* The same driver, read as of the following day. A departure record from a
     past date must never read as somebody working through the night. */
  const s = await stateNow(LATER);
  ok('tomorrow, this driver is not working', s.working === false, s);
}

console.log('\n== the Operator screen carries the same answer ==');
{
  const t = await req('/api/operator/today?date=' + DAY);
  const row = ((t.data && t.data.routes) || []).find((r) => r.driver_id === DRIVER);
  ok('TODAY names this driver', !!row, null);
  eq('  with the server\'s work state', row.work_state, 'ACTIVE_PRODUCTION');
  eq('  and the words a person reads', row.work_words, 'Working now');
  ok('  and when it started', !!row.started_at, row);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
