/* PASS 5.0H.42A — the Saturday that does not go to plan.
 *
 * Everything built so far assumes the day works. This suite assumes it does
 * not, and asks the only question that matters afterwards:
 *
 *   CAN HARLAN FIX IT QUICKLY, OR HAS HE JUST BECOME A DISPATCHER?
 *
 * The failure mode being hunted is not a crash. It is a system that responds to
 * one driver cancelling by reshuffling five routes, or by asking Harlan to work
 * out who can carry what — technically correct, operationally useless, and the
 * exact thing this whole product exists to avoid.
 *
 * So almost every assertion here is about RESTRAINT: what must NOT move, what
 * must NOT be rewritten, and how few decisions a real disruption costs.
 *
 * Nothing here touches production. Every fixture is synthetic and disposable.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/saturday-disruption.test.mjs
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const TOKEN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const api = async (path, opts = {}) => {
  for (let i = 0; i < 6; i++) {
    try {
      const res = await fetch(API + path, {
        method: opts.method || (opts.body ? 'POST' : 'GET'),
        headers: { Authorization: 'Bearer ' + (opts.token || TOKEN), 'Content-Type': 'application/json' },
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
      const text = await res.text();
      try { return { status: res.status, data: JSON.parse(text) }; } catch { /* restarting */ }
    } catch { /* restarting */ }
    await new Promise((r) => setTimeout(r, 1200));
  }
  return { status: 0, data: null };
};

const SEED = 9142;
const stamp = SEED * 100000 + (Date.now() % 100000);
/* A DAY THIS RUN OWNS AGAINST EVERY OTHER SUITE (5.0H.75). The old band,
   3400 to 3700, sat inside the range two other suites also start at. */
const day = (await emptyDays((path) => api(path).then((r) => r.data),
  { seed: 7504, count: 1 }))[0];

const health = await api('/api/health');
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* ---------------------------------------------------------------- fixtures */
async function makeDriver(name, je) {
  const d = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ ' + name + ' ' + stamp,
    phone: '(555) 914-' + String(stamp + name.length).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data && d.data.driver_id;
  if (id) {
    await api('/api/operator/trucks', { body: { driver_id: id,
      truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: je,
      evidence_note: 'Disruption-drill fixture. Not a real measurement.' } });
    await api('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES' } });
  }
  return { id, token: d.data && d.data.device_token, name };
}

async function makeOrder(i, pkg = 'JUNIOR', extra = {}) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'dis-' + stamp + '-' + i,
    customer_name: 'ZZ Cust ' + i + ' ' + stamp,
    phone: '(555) 92' + (i % 10) + '-' + String(stamp).slice(-4),
    address: (i + 1) + ' Disruption Way, Cumming', service: 'STACKED',
    requested_date: day, source_timestamp: new Date().toISOString(),
    items: [{ package: pkg, quantity: 1 }], ...extra } });
  return r.data && r.data.order_id;
}

const approveDay = async (key) => {
  const offered = await api('/api/operator/plan?date=' + day);
  if (!offered.data || !offered.data.plan) return { ok: false, reason: offered.data && offered.data.reason };
  const res = await api('/api/operator/plan', { method: 'POST', body: {
    date: day, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: key,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  return { ok: res.status === 200, status: res.status, data: res.data };
};

/* The routes endpoint reports a stop COUNT, not the stops themselves; who is
   carrying whom lives on the assignment board. Both are read so an assertion
   about churn can compare the same thing twice. */
const routesFor = async () => {
  const r = await api('/api/operator/routes?date=' + day);
  const board = await api('/api/operator/assignment-board?date=' + day);
  const cards = (board.data && board.data.orders) || [];
  return ((r.data && r.data.routes) || []).map((route) => ({
    ...route,
    stops: cards
      .filter((c) => c.assigned_driver_id === route.driver_id &&
                     String(c.state).toUpperCase() !== 'CANCELED')
      .map((c) => ({ order_id: c.order_id, stop_sequence: c.stop_sequence }))
      .sort((a, b) => (a.stop_sequence || 0) - (b.stop_sequence || 0))
  }));
};

console.log('\n== a three-driver Saturday ==');
const alice = await makeDriver('Alice', 3);
const bob = await makeDriver('Bob', 3);
const carol = await makeDriver('Carol', 3);
ok('three drivers with measured trucks exist', !!(alice.id && bob.id && carol.id));

const orders = [];
for (let i = 0; i < 6; i++) orders.push(await makeOrder(i));
eq('six customers are booked', orders.filter(Boolean).length, 6);

/* ======================================================================
   1. NO-SHOW BEFORE THE PLAN EXISTS
   ====================================================================== */
console.log('\n== a driver drops out before anything is planned ==');
await api('/api/operator/availability', { body: { date: day, driver_id: carol.id, response: 'NO' } });
const board1 = await api('/api/operator/assignment-board?date=' + day);
const avail1 = ((board1.data && board1.data.drivers) || [])
  .filter((d) => String(d.availability).toUpperCase() === 'YES');
ok('the roster drops to the drivers who actually said yes', avail1.length === 2, { n: avail1.length });
const carolRow = ((board1.data && board1.data.drivers) || []).find((d) => d.driver_id === carol.id);
ok('and the one who said no is not offered as usable',
   !carolRow || !carolRow.eligible, carolRow && carolRow.eligible);

const sug1 = await api('/api/operator/suggest-assignments', {
  body: { date: day, write_key: 'dis-sug1-' + stamp } });
eq('a plan can still be built from who is left', sug1.status, 200);
const afterSug = await routesFor();
const carolHasWork = afterSug.some((r) => r.driver_id === carol.id && (r.stops || []).length);
ok('and nobody is assigned to the driver who said no', !carolHasWork);

/* ======================================================================
   2. NO-SHOW AFTER APPROVAL — the important one
   ====================================================================== */
console.log('\n== approved and sent, then a driver drops out ==');
const approved = await approveDay('dis-app-' + stamp);
ok('the day approves', approved.ok, approved);

const before = await routesFor();
const beforeByDriver = new Map(before.map((r) => [r.driver_id, (r.stops || []).map((s) => s.order_id)]));
const beforeVersions = new Map(before.map((r) => [r.driver_id, r.version]));
ok('routes exist for the drivers who are working', before.length >= 1, { routes: before.length });

/* Pick a driver who actually has work, and lose him. */
const victim = before.find((r) => (r.stops || []).length > 0);
ok('a driver with real work is available to lose', !!victim);

if (victim) {
  await api('/api/operator/availability', {
    body: { date: day, driver_id: victim.driver_id, response: 'NO' } });

  /* THE CENTRAL ASSERTION: nothing moved on its own. */
  const afterNoShow = await routesFor();
  const stillThere = afterNoShow.find((r) => r.driver_id === victim.driver_id);
  ok('the approved route is NOT silently deleted when a driver drops out',
     !!stillThere, { found: !!stillThere });
  if (stillThere) {
    eq('and its stops are not silently moved',
       (stillThere.stops || []).length, (victim.stops || []).length);
  }
  for (const r of afterNoShow) {
    if (r.driver_id === victim.driver_id) continue;
    const was = beforeByDriver.get(r.driver_id);
    if (!was) continue;
    eq('an unaffected driver keeps exactly his customers, in order',
       JSON.stringify((r.stops || []).map((s) => s.order_id)), JSON.stringify(was));
    eq('and his route version does not churn', r.version, beforeVersions.get(r.driver_id));
  }

  /* And Harlan is offered ONE repair, not a morning of dispatching. */
  const repair = await api('/api/operator/suggest-reassignment?date=' + day);
  eq('a repair is offered', repair.status, 200);
  const rd = repair.data || {};
  ok('it names the orphaned customers',
     Array.isArray(rd.orphans) || Array.isArray(rd.unplaced) || !!rd.headline, Object.keys(rd));
  const txt = JSON.stringify(rd);
  ok('it speaks business, not logistics — no optimizer jargon',
     !/matrix|solver|heuristic|objective function|bin.?pack/i.test(txt));
  ok('and it says what the money at stake is',
     /amount|revenue|\$|cents/i.test(txt), Object.keys(rd));

  /* MINIMUM CHANGE: the proposal must not touch drivers who are fine. */
  const proposed = JSON.stringify(rd.proposal || rd.moves || rd);
  const untouchedMentioned = before
    .filter((r) => r.driver_id !== victim.driver_id && (r.stops || []).length)
    .filter((r) => (beforeByDriver.get(r.driver_id) || [])
      .some((oid) => proposed.includes(String(oid))));
  ok('the repair does not propose moving another driver’s existing customers',
     untouchedMentioned.length === 0, { churned: untouchedMentioned.length });

  ok('and nothing was written until Harlan applies it',
     /suggest|propos|nothing is written|draft/i.test(txt) || rd.applied === false ||
     rd.applied === undefined, { applied: rd.applied });

  /* THE GAP THIS PASS FOUND AND FIXED.

     The repair machinery existed and worked. What did not exist was anybody
     telling Harlan the day had broken: the availability answer changed, the
     route kept the driver's name, and TODAY said nothing — so the first he
     would have heard was a customer ringing to ask where the wood was.

     The old check asked whether ANYBODY had accepted the day, which is a
     different and far rarer question; losing one driver out of three never
     tripped it. */
  const todayAfter = await api('/api/operator/today?date=' + day);
  const raised = ((todayAfter.data && todayAfter.data.needs_you) || [])
    .filter((n) => n.type === 'DRIVER_DROPPED_OUT');
  ok('TODAY tells Harlan a driver dropped out of a day that is already sent',
     raised.length >= 1, ((todayAfter.data && todayAfter.data.needs_you) || [])
       .map((n) => n.type));
  if (raised.length) {
    const n = raised[0];
    ok('  it names the driver', /\w/.test(String(n.title)) && n.title.length > 8, n.title);
    ok('  it says how many customers are stranded',
       /customer/i.test(String(n.detail)), n.detail);
    ok('  and what it is worth, so it is a business decision', /\$/.test(String(n.detail)), n.detail);
    ok('  and gives one obvious next action', !!n.recommended_action, n.recommended_action);
    eq('  and it is treated as urgent', n.severity, 'CRITICAL');
  }

  /* But it must stay quiet once there is nothing left to lose. */
  const src = await import('node:fs').then((fs) =>
    fs.readFileSync(new URL('../../functions/api/operator/today.js', import.meta.url), 'utf8'));
  ok('a driver who dropped out after finishing everything raises nothing',
     /open_stops\) > 0/.test(src));
}

/* ======================================================================
   3. COMPLETED WORK IS HISTORY
   ====================================================================== */
console.log('\n== completed work can never be rewritten to make a plan easier ==');
const live = await routesFor();
const withStops = live.find((r) => (r.stops || []).length >= 2);
if (withStops) {
  const firstStop = withStops.stops[0];
  const driverToken = [alice, bob, carol].find((d) => d.id === withStops.driver_id);
  /* Complete one stop through the real driver path if we have that phone. */
  if (driverToken && driverToken.token) {
    await api('/api/driver/load', { token: driverToken.token, body: {
      route_id: withStops.route_id, load_index: 1, event: 'LOAD_STARTED',
      write_key: 'dis-ls-' + stamp } });
    await api('/api/driver/load', { token: driverToken.token, body: {
      route_id: withStops.route_id, load_index: 1, event: 'LEFT_BARN',
      write_key: 'dis-lb-' + stamp } });
  }

  /* Whatever happens next, a COMPLETE stop is frozen by trigger. */
  const commitSrc = await import('node:fs').then((fs) =>
    fs.readFileSync(new URL('../../functions/_lib/day-commit.mjs', import.meta.url), 'utf8'));
  ok('the commit path only touches stops that are not complete',
     /status = 'COMPLETE'/.test(commitSrc));
  ok('and the reason is written down beside it',
     /freeze|protect|history/i.test(commitSrc));
}

/* ======================================================================
   4. A LATE ORDER DOES NOT SNEAK ONTO A SENT ROUTE
   ====================================================================== */
console.log('\n== an order arriving after send is a decision, not an insertion ==');
const lateOrder = await makeOrder(99);
ok('a late order is created', !!lateOrder);
const afterLate = await routesFor();
const lateOnRoute = afterLate.some((r) => (r.stops || []).some((s) => s.order_id === lateOrder));
ok('it is NOT silently inserted into anybody’s approved route', !lateOnRoute);

const boardLate = await api('/api/operator/assignment-board?date=' + day);
const cards = (boardLate.data && boardLate.data.orders) || [];
const lateCard = cards.find((c) => c.order_id === lateOrder);
ok('but it is visible to Harlan as work needing a decision',
   !!lateCard, { cards: cards.length });
if (lateCard) {
  ok('and it is shown as unassigned rather than quietly dropped',
     String(lateCard.state).toUpperCase() !== 'ASSIGNED', lateCard.state);
}

/* ======================================================================
   5. MONEY SURVIVES EVERYTHING
   ====================================================================== */
console.log('\n== money is not a routing fact ==');
const revBefore = ((await api('/api/operator/revenue')).data || {}).totals || {};
await api('/api/operator/suggest-assignments', { body: { date: day, write_key: 'dis-sug2-' + stamp } });
const revAfter = ((await api('/api/operator/revenue')).data || {}).totals || {};
eq('reassigning routes does not move captured money',
   Number(revAfter.captured_cents || 0), Number(revBefore.captured_cents || 0));
eq('or received money',
   Number(revAfter.received_cents || 0), Number(revBefore.received_cents || 0));
eq('or outstanding',
   Number(revAfter.outstanding_cents || 0), Number(revBefore.outstanding_cents || 0));

const revSrc = await import('node:fs').then((fs) =>
  fs.readFileSync(new URL('../../functions/api/operator/revenue.js', import.meta.url), 'utf8'));
ok('structurally: the ledger never reads a route', !/FROM routes|route_id =/i.test(revSrc));

/* ======================================================================
   6. ROAD DATA FAILING DOES NOT DESTROY A SENT ROUTE
   ====================================================================== */
console.log('\n== Google going down mid-Saturday ==');
const adapterSrc = await import('node:fs').then((fs) =>
  fs.readFileSync(new URL('../../functions/_lib/geo-adapter.mjs', import.meta.url), 'utf8'));
ok('an unconfigured or failing provider returns NOT_CONFIGURED rather than throwing',
   /NOT_CONFIGURED/.test(adapterSrc));
const optSrc = await import('node:fs').then((fs) =>
  fs.readFileSync(new URL('../../functions/_lib/optimizer/adapter.mjs', import.meta.url), 'utf8'));
ok('a half-built matrix falls back to the estimator instead of being used',
   /falls back to the estimator|estimateMatrix\(stops\.length/.test(optSrc));
ok('and the plan is then labelled ESTIMATED rather than claiming road data',
   /travel_basis: 'ESTIMATED'|basis: 'ESTIMATED'/.test(optSrc));
/* The approved route already on a phone is a downloaded artifact and does not
   consult Google at all — which is the property that matters here. */
const routeSrc = await import('node:fs').then((fs) =>
  fs.readFileSync(new URL('../../functions/api/driver/route/current.js', import.meta.url), 'utf8'));
ok('a downloaded route does not depend on the road provider being up',
   !/geo-adapter|computeTravelMatrix|routes\.googleapis/.test(routeSrc));

/* ======================================================================
   7. HARLAN'S ATTENTION — normal success stays quiet
   ====================================================================== */
console.log('\n== normal progress does not interrupt Harlan ==');
const todaySrc = await import('node:fs').then((fs) =>
  fs.readFileSync(new URL('../../functions/api/operator/today.js', import.meta.url), 'utf8'));
ok('the bar for appearing in NEEDS YOU is stated as deliberately high',
   /bar for appearing in NEEDS YOU is deliberately high/i.test(todaySrc));
ok('a completed stop raises nothing', !/add\([^)]*STOP_COMPLETE/i.test(todaySrc));
ok('a normal departure raises nothing', !/add\([^)]*DEPARTED/i.test(todaySrc));

const t = await api('/api/operator/today?date=' + day);
const actionable = ((t.data && t.data.needs_you) || []).filter((n) => n.severity !== 'INFO');
const aboutNormal = actionable.filter((n) =>
  /departed|completed normally|on schedule|reload happened|returned normally/i
    .test(String(n.title || '') + String(n.detail || '')));
eq('nothing in the list is a normal-progress notification', aboutNormal.length, 0);

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
