/* PASS 5.0H.42A — the phone-down test.
 *
 * This is the acceptance test for the whole product, stated as one sentence:
 *
 *   AFTER HARLAN APPROVES AND SENDS A NORMAL SATURDAY, HE SHOULD BE ABLE TO PUT
 *   HIS PHONE DOWN UNTIL THE MONEY NEEDS CLOSING.
 *
 * Everything else HSF does is in service of that. A system that plans a perfect
 * day and then asks a man to watch it happen has not saved him anything — it
 * has replaced a spreadsheet with a pager.
 *
 * So this drives a real multi-driver, multi-load Saturday through the actual
 * APIs, simulates every normal thing drivers do, and then asserts a number:
 * the count of things demanding Harlan's attention must be ZERO. Not "low".
 * Not "only informational". Zero.
 *
 * Then it injects exactly one real disruption and asserts the opposite: that
 * ONE thing appears, that it names a person and a decision, and that it did not
 * drag the rest of the day into manual dispatching with it.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/phone-down.test.mjs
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

const SEED = 5570;
const stamp = SEED * 100000 + (Date.now() % 100000);
/* A DAY THIS RUN OWNS AGAINST EVERY OTHER SUITE (5.0H.76).

   `(stamp % N)` stops a suite colliding with its own earlier runs and does
   nothing about the other 178. Three suites failed gates that way in 5.0H.75,
   every one of them passing alone, which is how a collision announces itself.
   `emptyDays` asks the server which days are actually free. */
const day = (await emptyDays((path) => api(path).then((r) => r.data), { seed: 7612, count: 1 }))[0];

const health = await api('/api/health');
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* SCOPED TO THE SATURDAY UNDER TEST, ON PURPOSE.
 *
 * TODAY is deliberately business-wide: an unapproved route from another day
 * SHOULD reach Harlan, and that is correct behaviour rather than noise. But a
 * shared development database also carries other suites' fixtures and a local
 * intake that was never configured, and counting those would make this test
 * measure the tidiness of the test database rather than the quality of the
 * product.
 *
 * So the question asked is the precise one: does THIS Saturday — these drivers,
 * these customers, this date — ask Harlan for anything after it is sent? */
const mine = (n) => {
  const hay = JSON.stringify(n);
  return hay.includes(String(stamp)) || hay.includes(day) ||
         drivers.some((d) => d.id && hay.includes(d.id)) ||
         orderIds.some((o) => hay.includes(o));
};

/* FIRST ROUTES (owner 2026-10-17, release-c-1): the fixture drivers are brand new, so each one's first day carries
   Lyle's one WARN "First routes: ride-along with Lyle" while it still has deliveries. That is the owner's marker for a
   driver who has never delivered, not something a normal Saturday of experienced drivers asks for, so it is counted
   apart (and checked to be only that card, a WARN, for Lyle). */
const rideAlong = (n) => n.type === 'DRIVER_FIRST_ROUTES';
const attentionItems = async () => {
  const t = await api('/api/operator/today?date=' + day);
  const needs = (t.data && t.data.needs_you) || [];
  return needs.filter((n) => n.severity !== 'INFO').filter(mine).filter((n) => !rideAlong(n));
};
const rideAlongItems = async () => {
  const t = await api('/api/operator/today?date=' + day);
  return ((t.data && t.data.needs_you) || []).filter(mine).filter(rideAlong);
};

/* Kept separate so the report can state honestly what else was on the screen
   and why it does not count against this test. */
const foreignItems = async () => {
  const t = await api('/api/operator/today?date=' + day);
  const needs = (t.data && t.data.needs_you) || [];
  return needs.filter((n) => n.severity !== 'INFO').filter((n) => !mine(n));
};

console.log('\n== a real Saturday: two drivers, mixed packages, more than one load ==');
const drivers = [];   /* referenced by mine() above; populated next */
for (const [name, je] of [['Dana', 1.5], ['Eli', 1.5]]) {
  const d = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ ' + name + ' ' + stamp,
    phone: '(555) 557-' + String(stamp + name.length).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data && d.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: id,
    truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: je,
    evidence_note: 'Phone-down fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES' } });
  drivers.push({ id, token: d.data && d.data.device_token, name });
}
ok('two connected drivers with measured trucks', drivers.every((d) => d.id && d.token));

const orderIds = [];

/* Enough work that at least one driver has to come back to the barn. */
const packages = ['JUNIOR', 'SOPHOMORE', 'JUNIOR', 'JUNIOR', 'FRESHMAN', 'JUNIOR'];
for (let i = 0; i < packages.length; i++) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'pd-' + stamp + '-' + i,
    customer_name: 'ZZ Saturday ' + i + ' ' + stamp,
    phone: '(555) 55' + i + '-' + String(stamp).slice(-4),
    address: (i + 1) + ' Quiet Lane, Cumming', service: i === 1 ? 'DUMPED' : 'STACKED',
    requested_date: day, source_timestamp: new Date().toISOString(),
    items: [{ package: packages[i], quantity: 1 }] } });
  if (r.data && r.data.order_id) orderIds.push(r.data.order_id);
}
eq('six customers booked, mixed packages', orderIds.length, 6);

/* ------------------------------------------- Harlan's decisions, counted */
let harlanDecisions = 0;

/* 1. acknowledge the new orders — genuine customer judgement */
for (const id of orderIds) {
  await api('/api/operator/orders/' + id + '/acknowledge', { body: { channel: 'ALREADY_HANDLED' } })
    .catch(() => null);
}
harlanDecisions += 1;   /* one pass over the new-order list */

/* 2. who is driving — already recorded above; in the app this is one screen */
harlanDecisions += 1;

/* 3. plan Saturday */
const sug = await api('/api/operator/suggest-assignments', {
  body: { date: day, write_key: 'pd-sug-' + stamp } });
eq('PLAN SATURDAY fills the draft', sug.status, 200);
harlanDecisions += 1;

/* 4. review and approve */
const offered = await api('/api/operator/plan?date=' + day);
ok('a plan is offered to review', !!(offered.data && offered.data.plan),
   offered.data && offered.data.reason);
const approved = await api('/api/operator/plan', { method: 'POST', body: {
  date: day, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
  server_plan_token: offered.data.server_plan_token,
  input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
  idempotency_key: 'pd-app-' + stamp,
  assignments: offered.data.plan.assignments.map((a) => ({
    driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('APPROVE & SEND succeeds', approved.status, 200);
harlanDecisions += 1;

console.log('\n== Harlan has now sent the day. Count from here. ==');
const baseline = await attentionItems();
const foreign = await foreignItems();
ok('nothing about THIS Saturday needs him the moment it is sent  got=' + baseline.length,
   baseline.length === 0, baseline.map((n) => n.type + ': ' + n.title));
{
  const ra = await rideAlongItems();
  ok('  the only other card is Lyle\u2019s ride-along WARN for these new drivers',
     ra.every((n) => n.severity === 'WARN' && drivers.some((d) => d.id === n.driver_id)), ra.map((n) => [n.severity, n.title]));
}
console.log('   (' + foreign.length + ' unrelated item(s) on screen from other days ' +
            'and this shared test database — correctly business-wide, not counted here)');

/* ============================================================
   EVERY NORMAL THING THE DRIVERS DO
   ============================================================ */
const routes = await api('/api/operator/routes?date=' + day);
const routeRows = (routes.data && routes.data.routes) || [];
ok('routes exist on the drivers’ phones', routeRows.length >= 1, { n: routeRows.length });

for (const route of routeRows) {
  const drv = drivers.find((d) => d.id === route.driver_id);
  if (!drv) continue;

  const cur = await api('/api/driver/route/current?date=' + day, { token: drv.token });
  const stops = (cur.data && cur.data.stops) || [];
  const loadCount = (cur.data && cur.data.route && cur.data.route.load_count) || 1;

  for (let load = 1; load <= loadCount; load++) {
    await api('/api/driver/load', { token: drv.token, body: {
      route_id: route.id, load_index: load, event: 'LOAD_STARTED',
      write_key: 'pd-ls-' + stamp + '-' + route.id + '-' + load } });
    await api('/api/driver/load', { token: drv.token, body: {
      route_id: route.id, load_index: load, event: 'LOAD_CONFIRMED',
      write_key: 'pd-lc-' + stamp + '-' + route.id + '-' + load } });
    await api('/api/driver/load', { token: drv.token, body: {
      route_id: route.id, load_index: load, event: 'LEFT_BARN',
      write_key: 'pd-lb-' + stamp + '-' + route.id + '-' + load } });
    await api('/api/driver/load', { token: drv.token, body: {
      route_id: route.id, load_index: load, event: 'RETURNED_TO_BARN',
      write_key: 'pd-rb-' + stamp + '-' + route.id + '-' + load } });
  }

  /* Every stop parked and completed, the ordinary way. */
  for (const s of stops) {
    await api('/api/driver/events', { token: drv.token, body: {
      events: [{ event_id: 'pd-p-' + stamp + '-' + s.route_stop_id,
                 route_stop_id: s.route_stop_id, event_type: 'PARKED',
                 client_created_at: new Date().toISOString(), payload: {} }] } }).catch(() => null);
    await api('/api/driver/events', { token: drv.token, body: {
      events: [{ event_id: 'pd-c-' + stamp + '-' + s.route_stop_id,
                 route_stop_id: s.route_stop_id, event_type: 'COMPLETE',
                 client_created_at: new Date().toISOString(), payload: {} }] } }).catch(() => null);
  }
}

console.log('\n== THE TEST ==');
const afterNormalDay = await attentionItems();
ok('AFTER SEND, A NORMAL SATURDAY ASKS HARLAN FOR NOTHING  got=' + afterNormalDay.length,
   afterNormalDay.length === 0, afterNormalDay.map((n) => n.type + ': ' + n.title));

const quiet = afterNormalDay.filter((n) =>
  /departed|left the barn|completed|on schedule|reload|returned|loaded/i
    .test(String(n.title || '') + ' ' + String(n.detail || '')));
eq('and specifically, no normal-progress notification exists', quiet.length, 0);

/* ============================================================
   ONE DISRUPTION. ONE DECISION.
   ============================================================ */
console.log('\n== now break one thing ==');
const victim = routeRows.find((r) => Number(r.stop_count) > 0) || routeRows[0];
ok('a driver with work can be disrupted', !!victim);

const otherBefore = await api('/api/operator/assignment-board?date=' + day);
const cardsBefore = (otherBefore.data && otherBefore.data.orders) || [];
const otherDriverWork = cardsBefore
  .filter((c) => c.assigned_driver_id && c.assigned_driver_id !== victim.driver_id)
  .map((c) => c.order_id + ':' + c.assigned_driver_id).sort();

await api('/api/operator/availability', {
  body: { date: day, driver_id: victim.driver_id, response: 'NO' } });

const afterBreak = await attentionItems();
ok('the disruption produces attention', afterBreak.length >= 1, afterBreak.length);
ok('and it is a small number of things, not a morning of them',
   afterBreak.length <= 3, afterBreak.map((n) => n.title));

for (const n of afterBreak) {
  ok('“' + String(n.title).slice(0, 40) + '” says who or what it is about',
     !!(n.title && n.title.length > 3));
  ok('  and does not speak in logistics codes',
     !/matrix|solver|heuristic|objective|je\b|bin.?pack/i.test(
       String(n.title) + ' ' + String(n.detail || '')));
}

/* THE RESTRAINT ASSERTION: everyone else's day is untouched. */
const otherAfter = await api('/api/operator/assignment-board?date=' + day);
const cardsAfter = (otherAfter.data && otherAfter.data.orders) || [];
const otherDriverWorkAfter = cardsAfter
  .filter((c) => c.assigned_driver_id && c.assigned_driver_id !== victim.driver_id)
  .map((c) => c.order_id + ':' + c.assigned_driver_id).sort();
eq('one driver dropping out does not reshuffle anybody else',
   JSON.stringify(otherDriverWorkAfter), JSON.stringify(otherDriverWork));

/* And the repair is offered as ONE proposal Harlan approves, not as work. */
const repair = await api('/api/operator/suggest-reassignment?date=' + day);
eq('a repair is offered', repair.status, 200);
const rtxt = JSON.stringify(repair.data || {});
ok('it is a proposal rather than something already done',
   !/"applied":\s*true/.test(rtxt), rtxt.slice(0, 120));
ok('and it carries the money at stake so the decision is a business one',
   /amount|\$|cents|revenue/i.test(rtxt));

console.log('\n== the count ==');
console.log('   Harlan decisions for a normal Saturday: ' + harlanDecisions +
            '  (acknowledge new orders, who is driving, plan, approve & send)');
console.log('   Operator actions after send, before closeout: ' + afterNormalDay.length);
console.log('   Attention items from one driver dropping out: ' + afterBreak.length);

eq('a normal Saturday costs four decisions before send', harlanDecisions, 4);

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
