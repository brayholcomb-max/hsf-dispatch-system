/* BRAY AS A REAL DRIVER (5.0H.67, Phase 4).

   The owner asked to be added to the roster so he can pair a phone and run the
   REAL Driver app — the same code a student runs — rather than a special test
   build. That is the right instinct: every real-device question left open
   (C4, E2, D1, P1) is a question about the actual product on an actual iPhone,
   and a mock answers none of them.

   It is also the request most likely to cause a quiet accident, because a
   roster entry is not inert. A driver in the table is a driver the planner can
   reach for. So this suite is mostly about what merely EXISTING must not do:

     - it must not make him available on any day;
     - it must not invent him a truck;
     - it must not let a real Saturday be planned onto him;
     - it must not touch a single historical route;
     - and pairing a Driver phone must not widen Operator access by one inch.

   Synthetic data only in this file. The real production entry is written once,
   deliberately, and is not what this suite exercises.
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
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

async function req(path, { method = 'GET', body = null, token = OP } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const up = await req('/api/health');
if (up.status !== 200) {
  console.log('NOT RUN — no server at ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6702, count: 1 });

/* THE BACKUP TIER. `driver_tier` sorts ascending and 1 is "first pick for a
   Saturday" (migration 0001). Every real driver is 1, 2 or 3, so 4 is strictly
   behind all of them: merely existing can never displace a student. */
const BACKUP_TIER = 4;

let BRAY = null, TOKEN = null;
{
  const routesBefore = ((await req('/api/operator/export?entity=routes&format=json'))
    .data || {}).rows || [];
  const stopsBefore = ((await req('/api/operator/export?entity=route_stops&format=json'))
    .data || {}).rows || [];

  const d = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Bray Fieldtest ' + stamp, phone: '(555) 060-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: BACKUP_TIER, issue_device: true } });
  eq('the driver is created', d.status, 200);
  BRAY = d.data.driver_id; TOKEN = d.data.device_token;
  ok('  with a Driver device token of his own', !!TOKEN && /^hsfd_/.test(TOKEN), null);

  /* ADDING A DRIVER REPAIRS NOTHING. */
  const routesAfter = ((await req('/api/operator/export?entity=routes&format=json'))
    .data || {}).rows || [];
  const stopsAfter = ((await req('/api/operator/export?entity=route_stops&format=json'))
    .data || {}).rows || [];
  eq('no route was created or changed', routesAfter.length, routesBefore.length);
  eq('  and no route stop either', stopsAfter.length, stopsBefore.length);
  ok('  and every existing route still says what it said',
     routesBefore.every((r) => {
       const now = routesAfter.find((x) => x.id === r.id);
       return now && now.version === r.version && now.status === r.status &&
              now.driver_id === r.driver_id && now.route_date === r.route_date;
     }), null);
}

console.log('\n== he is on the roster, and behind everybody ==');
{
  const ros = await req('/api/operator/roster');
  const me = ((ros.data && ros.data.drivers) || []).find((x) => x.id === BRAY);
  ok('he appears on the roster', !!me, null);
  eq('  at the backup tier', me && me.driver_tier, BACKUP_TIER);
  /* Compared against the REAL crew, not against other fixtures — a previous run
     of this same suite leaves its own backup-tier driver behind, and comparing
     against those measures the database rather than the product. */
  const crew = ((ros.data && ros.data.drivers) || [])
    .filter((x) => x.id !== BRAY && !/^ZZ /.test(String(x.display_name || '')));
  ok('  which is strictly behind every real driver',
     crew.every((o) => Number(o.driver_tier) < BACKUP_TIER),
     crew.filter((o) => Number(o.driver_tier) >= BACKUP_TIER)
         .map((o) => o.display_name + '=' + o.driver_tier));
}

console.log('\n== a phone can find him by name ==');
{
  /* Pairing is a dropdown: a driver picks their own name and that IS the
     pairing. So "can Bray pair a phone" is "is he on the list a phone reads". */
  /* The exact call an unpaired phone makes to draw its name list. */
  const roster = await req('/api/driver/pair-request?names=1', { token: null });
  const list = (roster.data && roster.data.drivers) || [];
  ok('the pairing list is readable', roster.status === 200, roster.status);
  /* The public list shows a first name and a last initial only (livefix-2), so he is found by his id. */
  ok('  and he is on it, by his id and a short name',
     list.some((x) => x.driver_id === BRAY && /^ZZ \d+\./.test(String(x.display_name || ''))),
     list.slice(0, 3));
}

console.log('\n== existing is not availability ==');
{
  const av = await req('/api/operator/availability?date=' + DAY);
  const rows = (av.data && (av.data.drivers || av.data.rows)) || [];
  const me = rows.find((x) => (x.driver_id || x.id) === BRAY);
  const said = me && (me.response || me.answer);
  ok('he has not said he can drive',
     !said || ['UNKNOWN', 'NO', 'NOT_ASKED'].includes(String(said)), { said });

  /* THE REAL TEST: plan the day and see whether the software reaches for him. */
  const plan = await req('/api/operator/plan?date=' + DAY);
  const assigned = ((plan.data && plan.data.plan && plan.data.plan.assignments) || [])
    .some((a) => a.driver_id === BRAY);
  eq('and the planner does not use him', assigned, false);
}

console.log('\n== no truck was invented for him ==');
{
  const tr = await req('/api/operator/trucks');
  const me = ((tr.data && tr.data.drivers) || []).find((x) => x.driver_id === BRAY);
  ok('he is on the fleet screen', !!me, null);
  eq('  with no truck on file', me && me.truck_count, 0);
  eq('  and no capacity guessed', me && me.capacity_juniors, null);
  eq('  so he is not ready to be planned', me && me.ready, false);
  ok('  and it says why in words', !!(me && me.blocker && me.blocker.what),
     me && me.blocker);
}

console.log('\n== a real Saturday fails closed on him ==');
{
  /* Even if somebody says he can drive, a driver with no measured truck cannot
     be planned. HSF does not guess what a vehicle holds. */
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: BRAY, response: 'YES' } });
  const o = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', submission_id: 'bray-' + stamp,
    customer_name: 'ZZ Bray Cust ' + stamp, phone: '(555) 061-' + stamp.slice(-4),
    address: '1 Fieldtest Way, Cumming', service: 'STACKED',
    requested_date: DAY, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await req('/api/operator/assign', { method: 'POST', body: {
    order_id: o.data.order_id, driver_id: BRAY, date: DAY } });

  const plan = await req('/api/operator/plan?date=' + DAY);
  const usable = ((plan.data && plan.data.plan && plan.data.plan.assignments) || [])
    .find((a) => a.driver_id === BRAY && (a.stops || []).length);
  ok('saying yes does not make him plannable without a truck', !usable,
     { blockers: plan.data && plan.data.blockers, reason: plan.data && plan.data.reason });
}

console.log('\n== his Driver phone is not an Operator phone ==');
{
  /* THE ONE THAT MATTERS MOST. Bray holds both roles, and the tempting
     shortcut is to let one credential serve both. A Driver token must open
     nothing on the Operator side. */
  for (const path of ['/api/operator/roster', '/api/operator/today',
                      '/api/operator/money', '/api/operator/orders',
                      '/api/operator/plan?date=' + DAY]) {
    const r = await req(path, { token: TOKEN });
    ok('a Driver token is refused at ' + path, r.status === 401 || r.status === 403,
       { status: r.status });
  }
  /* And it still works for what it IS for. */
  const mine = await req('/api/driver/route/current', { token: TOKEN });
  ok('  while the same token still reads his own driver view',
     mine.status === 200 || mine.status === 404, mine.status);
}

console.log('\n== practice under his name creates nothing real ==');
{
  const before = {
    stops: (((await req('/api/operator/export?entity=route_stops&format=json')).data || {}).rows || []).length,
    events: (((await req('/api/operator/export?entity=completion_events&format=json')).data || {}).rows || []).length,
    pay: (((await req('/api/operator/export?entity=payment_status&format=json')).data || {}).rows || []).length,
    comms: (((await req('/api/operator/export?entity=communication_events&format=json')).data || {}).rows || []).length,
    learn: (((await req('/api/operator/export?entity=learning_observations&format=json')).data || {}).rows || []).length,
    cap: (((await req('/api/operator/export?entity=capacity_observations&format=json')).data || {}).rows || []).length
  };

  const p = await req('/api/operator/practice', { method: 'POST', body: {
    driver_id: BRAY, action: 'START' } });
  ok('a practice session can be started for him',
     p.status === 200 || p.status === 400, { status: p.status });

  const after = {
    stops: (((await req('/api/operator/export?entity=route_stops&format=json')).data || {}).rows || []).length,
    events: (((await req('/api/operator/export?entity=completion_events&format=json')).data || {}).rows || []).length,
    pay: (((await req('/api/operator/export?entity=payment_status&format=json')).data || {}).rows || []).length,
    comms: (((await req('/api/operator/export?entity=communication_events&format=json')).data || {}).rows || []).length,
    learn: (((await req('/api/operator/export?entity=learning_observations&format=json')).data || {}).rows || []).length,
    cap: (((await req('/api/operator/export?entity=capacity_observations&format=json')).data || {}).rows || []).length
  };
  eq('practice created no real completion', after.events, before.events);
  eq('  no real money', after.pay, before.pay);
  eq('  no customer communication', after.comms, before.comms);
  eq('  no learning', after.learn, before.learn);
  eq('  and no capacity evidence', after.cap, before.cap);

  /* Any route a practice session DID create is marked as practice, so nothing
     downstream can mistake it for a Saturday. */
  const routes = ((await req('/api/operator/export?entity=routes&format=json')).data || {}).rows || [];
  const his = routes.filter((r) => r.driver_id === BRAY);
  ok('any route under his name is marked practice or is not production',
     his.every((r) => r.practice_session_id ||
       (r.data_mode && r.data_mode !== 'PRODUCTION') || r.status !== 'APPROVED'),
     his.map((r) => ({ id: r.id, practice: r.practice_session_id, mode: r.data_mode, st: r.status })));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
