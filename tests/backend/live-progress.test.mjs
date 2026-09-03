/* PASS 5.0H.44 — the whole chain, against a real database.
 *
 * reprediction.test.mjs proves the projection maths. This proves the parts
 * around it actually connect, which is where this kind of feature usually dies:
 *
 *   the planner computes a time for each customer
 *     -> the server keeps it in its own copy of the plan
 *       -> approval freezes it on the stop
 *         -> a driver reports a delivery
 *           -> TODAY says the day is late and names who to call
 *             -> and NOTHING was re-planned
 *
 * The link most likely to break silently is the third one. The Operator app
 * posts order ids and nothing else, so a baseline read from the request body
 * would be null on every route and every screen would cheerfully report a
 * perfect day forever. It is read from the server's own plan artifact instead,
 * and that is what the first assertions here check.
 *
 * Nothing touches production. Every fixture is synthetic and disposable.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/live-progress.test.mjs
 */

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

const SEED = 4471;
const stamp = SEED * 100000 + (Date.now() % 100000);
/* Enough entropy that two runs do not land on the same fixture day. They did,
   and the symptom was confusing rather than obvious: the second run's planner
   quite correctly picked up the FIRST run's still-open orders for that date,
   produced a six-stop route, gave it to whichever driver it preferred, and the
   assertions then examined a route belonging to a driver from a previous run. */
/* THE SAME FIXTURE-DAY SCHEME EVERY OTHER SUITE USES.
   
   Fixture Saturdays sit far in the future so they cannot touch anything real,
   which means every suite is drawing from one pool — and two suites landing on
   the same Saturday do not fail cleanly. The second suite's planner quite
   correctly picks up the first suite's still-open orders, builds a day nobody
   wrote, and the assertions then examine somebody else's fixture.
   
   A fixed band of my own looked safer and was not: the established suites
   scatter themselves by 16 * RUN_BLOCK, which reaches tens of thousands of days
   out, straight through any band picked by hand. Matching the convention is
   what actually separates them. */
const RUN_BLOCK = (((stamp % 100000) * 7919) % 4000);
const spread = 16 * RUN_BLOCK;
/* A SATURDAY, deliberately. TODAY's Saturday card is about the delivery day,
   and it derives that day from the date it is asked about — so a fixture on a
   Tuesday would have TODAY reporting on the following Saturday, which has no
   orders on it, and every live assertion below would be checking an empty day.
   Far enough out that it cannot collide with anything real. */
const rough = new Date(Date.now() + 86400000 * (2600 + spread));
const day = new Date(rough.getTime() +
  ((6 - rough.getUTCDay() + 7) % 7) * 86400000).toISOString().slice(0, 10);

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
    phone: '(555) 447-' + String(stamp + name.length).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data && d.data.driver_id;
  if (id) {
    await api('/api/operator/trucks', { body: { driver_id: id,
      truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: je,
      evidence_note: 'Live-progress fixture. Not a real measurement.' } });
    await api('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES' } });
  }
  return { id, token: d.data && d.data.device_token, name };
}

async function makeOrder(i, pkg = 'JUNIOR', extra = {}) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'live-' + stamp + '-' + i,
    customer_name: 'ZZ Live ' + i + ' ' + stamp,
    phone: '(555) 44' + (i % 10) + '-' + String(stamp).slice(-4),
    address: (i + 3) + ' Progress Road, Cumming', service: 'STACKED',
    requested_date: day, source_timestamp: new Date().toISOString(),
    items: [{ package: pkg, quantity: 1 }], ...extra } });
  return r.data && r.data.order_id;
}

const driver = await makeDriver('Lowell', 3);
ok('a driver with an evidenced truck exists', !!driver.id, driver.id);

const orderIds = [];
for (let i = 1; i <= 3; i++) orderIds.push(await makeOrder(i));
ok('three orders are on the day', orderIds.every(Boolean), orderIds);

/* ---------------------------------------------------------------- approve */
const offered = await api('/api/operator/plan?date=' + day);
ok('the planner produced a plan', !!(offered.data && offered.data.plan),
   offered.data && offered.data.reason);

const planStops = ((offered.data && offered.data.plan && offered.data.plan.assignments) || [])
  .flatMap((a) => a.stops || []);
ok('THE PLAN STATES A TIME FOR EACH CUSTOMER',
   planStops.length > 0 && planStops.every((s) => Number.isFinite(s.planned_arrival_min)),
   planStops.map((s) => s.planned_arrival_min));
ok('and those times are inside the working day, not midnight',
   planStops.every((s) => s.planned_arrival_min > 6 * 60 && s.planned_arrival_min < 20 * 60),
   planStops.map((s) => s.planned_arrival_min));
ok('and they run forwards',
   planStops.every((s, i) => i === 0 || s.planned_arrival_min >= planStops[i - 1].planned_arrival_min),
   planStops.map((s) => s.planned_arrival_min));

/* Approved the way the real Operator app approves: order ids only. If the
   baseline were read from this body it would be null on every stop. */
const approve = await api('/api/operator/plan', { method: 'POST', body: {
  date: day, action: 'APPROVE_ALL',
  plan_id: offered.data.plan_id,
  server_plan_token: offered.data.server_plan_token,
  input_hash: offered.data.input_hash,
  plan_fingerprint: offered.data.plan_fingerprint,
  idempotency_key: 'live-' + stamp,
  assignments: offered.data.plan.assignments.map((a) => ({
    driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the day is approved', approve.status, 200);

/* ------------------------------------------------- the baseline was frozen */
const route = await api('/api/operator/routes?date=' + day);
const routeId = ((route.data && route.data.routes) || [])[0];
ok('there is an approved route', !!routeId, route.data);

const today0 = await api('/api/operator/today?date=' + day);
const sat0 = today0.data && today0.data.saturday;
ok('TODAY sees the Saturday', !!sat0, today0.status);

const live0 = sat0 && sat0.live_progress;
ok('and a live view exists once the routes are on the phones', !!live0,
   sat0 && sat0.stage);

const mine = (live) => (live && (live.drivers || []).find((d) => d.driver_id === driver.id)) || null;

if (live0) {
  ok('the live view covers exactly this day, and nobody else', live0.drivers.length === 1,
     live0.drivers.map((d) => d.driver_name));
  const stops0 = (mine(live0) || {}).stops || [];
  ok('THE BASELINE SURVIVED AN APPROVAL THAT SENT ONLY ORDER IDS',
     stops0.length > 0 && stops0.every((s) => Number.isFinite(s.planned_arrival_min)),
     stops0.map((s) => s.planned_arrival_min));
  ok('nothing has happened yet, so every stop reads as planned',
     stops0.every((s) => s.basis === 'APPROVED_PLAN'),
     stops0.map((s) => s.basis));
  eq('and the day is not claimed to be behind',
     (mine(live0) || {}).running_behind_minutes, 0);
  eq('a projection is not an approval', live0.creates_route_version, false);
}

/* --------------------------------------------- a driver reports a delivery */
const routeNow = await api('/api/driver/route/current', { token: driver.token });
const driverStops = (routeNow.data && routeNow.data.stops) || [];
ok('the driver can see the route on the phone', driverStops.length === 3, driverStops.length);

const firstStop = driverStops[0];
const versionBefore = (routeNow.data && routeNow.data.route_version) !== undefined
  ? routeNow.data.route_version : (routeNow.data && routeNow.data.version);

/* Reported LATE: the first delivery finishes well after it was due. Times are
   stamped in UTC exactly as the Driver app stamps them. */
if (firstStop) {
  const planned = ((live0 && live0.drivers[0] && live0.drivers[0].stops) || [])
    .find((s) => s.order_id === firstStop.order_id);
  const plannedMin = planned ? planned.planned_arrival_min : 9 * 60;
  /* Two hours late. Converted to a UTC instant on the delivery date the way a
     phone would produce it. */
  const lateLocal = plannedMin + 120;
  const isoAt = (localMin) => {
    const h = Math.floor(localMin / 60), mi = localMin % 60;
    /* Build the local wall-clock time on `day`, then let Date resolve the
       offset by formatting back — the same conversion the server does. */
    const guess = new Date(day + 'T' + String(h).padStart(2, '0') + ':' +
      String(mi).padStart(2, '0') + ':00.000Z');
    const shown = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York',
      hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(guess);
    const sh = Number(shown.find((p) => p.type === 'hour').value);
    const sm = Number(shown.find((p) => p.type === 'minute').value);
    const offset = localMin - ((sh % 24) * 60 + sm);
    return new Date(guess.getTime() + offset * 60000).toISOString();
  };

  const evRes = await api('/api/driver/events', { token: driver.token, body: { events: [
    { event_id: 'ev-arr-' + stamp, route_stop_id: firstStop.stop_id,
      event_type: 'ARRIVED', client_created_at: isoAt(lateLocal) },
    { event_id: 'ev-cmp-' + stamp, route_stop_id: firstStop.stop_id,
      event_type: 'COMPLETE', client_created_at: isoAt(lateLocal + 55),
      payload: { delivered: true } }
  ] } });
  /* Checked on the ACCEPTED COUNT, not on the HTTP status. This endpoint
     answers 200 with a per-event verdict, so a batch where every event was
     rejected still returns 200 — and an earlier version of this test passed
     while nothing whatsoever was being stored. */
  ok('the driver events were actually stored, not merely answered',
     evRes.status === 200 && evRes.data && evRes.data.accepted === 2,
     evRes.data);
}

/* ------------------------------------------------- the day notices, and only notices */
const today1 = await api('/api/operator/today?date=' + day);
const live1 = today1.data && today1.data.saturday && today1.data.saturday.live_progress;
ok('the live view is still there after the report', !!live1, today1.status);

if (live1 && mine(live1)) {
  const d1 = mine(live1);
  const reported = (d1.stops || []).filter((s) => s.basis === 'ACTUAL');
  ok('THE REPORTED DELIVERY IS RECORDED AS FACT, NOT A GUESS',
     reported.length >= 1, d1.stops.map((s) => s.basis));
  ok('and it is recognised as late against the approved time',
     reported.length >= 1 && reported[0].delta_minutes >= 90,
     reported.map((s) => s.delta_minutes));

  const projected = (d1.stops || []).filter(
    (s) => s.basis === 'PROJECTED_FROM_REPORTED_PROGRESS');
  ok('THE REST OF THE DAY MOVED WITH IT',
     projected.length >= 1 &&
     projected.every((s) => s.projected_arrival_min > s.planned_arrival_min),
     projected.map((s) => ({ planned: s.planned_arrival, projected: s.projected_arrival })));

  ok('and the day says out loud that it is behind',
     d1.running_behind_minutes >= 60 || d1.running_state === 'NO_RECENT_REPORT',
     { behind: d1.running_behind_minutes, state: d1.running_state });

  ok('no projected time is dressed up as a traffic ETA',
     !JSON.stringify(d1.stops).toLowerCase().includes('traffic'), null);
  ok('and the disclosure names what it really is',
     /reported driver progress/i.test(String(live1.disclosure || '')), live1.disclosure);
}

/* ---------------------------------------------- RE-PREDICT IS NOT RE-PLAN */
const routeAfter = await api('/api/operator/routes?date=' + day);
const rBefore = ((route.data && route.data.routes) || [])[0] || {};
const rAfter = ((routeAfter.data && routeAfter.data.routes) || [])[0] || {};

eq('THE ROUTE VERSION DID NOT MOVE', rAfter.version, rBefore.version);
eq('and the route is still the approved one', rAfter.status, rBefore.status);
eq('with the same number of stops', rAfter.stop_count, rBefore.stop_count);

const routeAfterPhone = await api('/api/driver/route/current', { token: driver.token });
const stopsAfter = (routeAfterPhone.data && routeAfterPhone.data.stops) || [];
eq('the driver was not handed a different route', stopsAfter.length, driverStops.length);
eq('in the same order',
   stopsAfter.map((s) => s.order_id).join(','),
   driverStops.map((s) => s.order_id).join(','));

const versionAfter = (routeAfterPhone.data && routeAfterPhone.data.route_version) !== undefined
  ? routeAfterPhone.data.route_version : (routeAfterPhone.data && routeAfterPhone.data.version);
eq('and nothing told his phone to re-download anything', versionAfter, versionBefore);

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
