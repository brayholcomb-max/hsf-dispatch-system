/* THE TWO ENDPOINTS THAT PLAN THE DAY WITHOUT BEING THE PLAN (5.0H.78)
 *
 * `/api/operator/plan-input` exists because 5.0H.76 reported a route as
 * "provably optimal" on the strength of a synthetic coordinate grid. The
 * correction needed the REAL input, and the exact oracle is test code that is
 * never shipped — so the production half of the check is an endpoint that
 * returns the day as the solver saw it, with nobody's name on it.
 *
 * `/api/operator/contingency` is new, and asks a more expensive question: what
 * would each phone call be worth?
 *
 * WHY THIS FILE. Both are read-only diagnostics that a person opens rarely, and
 * that is exactly the shape of thing that rots. Three properties have to hold
 * for `plan-input` to be allowed to stay in production at all, and none of them
 * is enforced by anything except this suite:
 *
 *   1. IT CARRIES NO CUSTOMER. Not "filtered" — never read. A future pass that
 *      helpfully adds `customer_name` to make the diagnostic readable would put
 *      real people's names and addresses into an artifact that gets pasted into
 *      chat windows and bug reports.
 *   2. IT IS OPERATOR-ONLY. An unauthenticated planner is a free map bill.
 *   3. IT IS READ-ONLY. Nothing it does changes what Saturday is.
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

async function req(path, { method = 'GET', body = null, token = OP } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 7811, count: 1 });
const stamp = String(Date.now()).slice(-6);

/* A DAY WITH A DISTINCTIVE CUSTOMER ON IT. The name and the street are
   nonsense strings on purpose: a substring search for them across the whole
   response is the only assertion that actually proves nothing leaked, and a
   name like "Smith" would collide with an ordinary word. */
const MARK_NAME = 'Zqx' + stamp + 'Vellumby';
const MARK_STREET = stamp + ' Grimsbrook Hollow Trace';
const MARK_PHONE = '(555) 041-' + stamp.slice(-4);

let DRIVER = null;
{
  const d = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Diag ' + stamp, phone: '(555) 042-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  DRIVER = d.data && d.data.driver_id;
  /* CAPACITY EVIDENCE IS NOT OPTIONAL FIXTURE DRESSING. A truck whose size
     nobody has claimed has `planning_je: null`, and the optimizer removes that
     driver from the input rather than planning on a number that does not
     exist. A fixture that omits it produces an empty plan and a confusing
     failure three assertions later. */
  await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    name: 'ZZ Diag Truck ' + stamp, described_as: 'ZZ Diag Truck ' + stamp, add: false,
    evidence_note: 'Diagnostic fixture. Not a measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: DRIVER, response: 'YES',
    requested_start: '08:00', estimated_end: '17:00' } });
}

let ORDER = null;
{
  const o = await req('/api/operator/orders', { method: 'POST', body: {
    customer_name: MARK_NAME, phone: MARK_PHONE, address: MARK_STREET,
    requested_date: DAY, planned_date: DAY,
    items: [{ package: 'SOPHOMORE', quantity: 1 }], service: 'STACKED' } });
  ORDER = o.data && (o.data.order_id || o.data.id);
  ok('a day with one customer on it was set up', !!ORDER && !!DRIVER,
     { order: ORDER, driver: DRIVER, day: DAY });
}

console.log('\n== the planner diagnostic carries no customer ==');
{
  const r = await req('/api/operator/plan-input?date=' + DAY);
  eq('it answers', r.status, 200);

  const text = JSON.stringify(r.data || {});

  /* THE ASSERTION THE ENDPOINT EXISTS UNDER. If any of these three appears
     anywhere in the response — at any depth, under any key — a diagnostic that
     gets pasted into bug reports is now carrying a real person. */
  ok('the customer’s name appears nowhere in it', text.indexOf(MARK_NAME) === -1);
  ok('nor their address', text.indexOf(MARK_STREET) === -1);
  ok('nor their phone number', text.indexOf(MARK_PHONE) === -1);

  /* AND IT IS STILL USEFUL. A response that leaks nothing because it contains
     nothing would pass the three assertions above and be worthless. */
  ok('and it still describes the day it was asked about',
     !!(r.data && r.data.travel && Array.isArray(r.data.stops)),
     { travel: !!(r.data && r.data.travel) });
  ok('  with the stop as a position and a size, not a person',
     (r.data.stops || []).length >= 1 &&
     typeof r.data.stops[0].junior_equivalent === 'number' &&
     typeof r.data.stops[0].service_minutes === 'number',
     r.data.stops && r.data.stops[0]);
  ok('  and the driver as a capacity and a window',
     (r.data.drivers || []).length >= 1 &&
     typeof r.data.drivers[0].capacity_juniors === 'number',
     r.data.drivers && r.data.drivers[0]);

  /* WITHOUT THE DEFER PENALTY the oracle scores "deliver nothing" as the best
     possible day. It reported a 425-minute gap against an empty plan once. */
  ok('  and what it costs to leave the stop out',
     r.data.stops[0].defer_penalty !== undefined, r.data.stops[0]);

  /* WITHOUT THE LOADING MODEL loading is free, and a day where loading is free
     is not a day anybody planned. */
  const barn = (r.data.load_points || [])[0];
  ok('  and the barn’s loading model whole',
     !!barn && typeof barn.loadMinutesPerJE === 'number', barn);
}

console.log('\n== and it is not open to the world ==');
{
  const anon = await req('/api/operator/plan-input?date=' + DAY, { token: null });
  ok('an unauthenticated planner request is refused', anon.status === 401 || anon.status === 403,
     { status: anon.status });
  const bad = await req('/api/operator/plan-input?date=not-a-date');
  eq('a malformed date is refused rather than guessed at', bad.status, 400);
}

console.log('\n== asking what a phone call would be worth ==');
{
  const r = await req('/api/operator/contingency?date=' + DAY);
  eq('it answers', r.status, 200);
  const c = r.data && r.data.contingency;
  ok('and describes the day as it stands', !!(c && c.base), c && Object.keys(c));

  if (c) {
    ok('  with the deliveries it currently serves', typeof c.base.served === 'number', c.base);

    /* A FEASIBLE PLAN HAS A FINISH TIME (5.0H.79).

       This assertion exists because it did not. The engine read a field the
       optimizer does not emit, so every plan reported `finish_at: null` in
       production while the unit tests — built on the same wrong assumption —
       passed. Anything that renames the adapter's output now fails here. */
    if (c.base.feasible && c.base.served > 0) {
      ok('  and a real finish time, not null',
         typeof c.base.finish_at === 'string' && /\d/.test(c.base.finish_at),
         { finish_at: c.base.finish_at, finish_minutes: c.base.finish_minutes });
      ok('  carried as minutes too, for comparing',
         typeof c.base.finish_minutes === 'number', c.base.finish_minutes);
    }
    ok('  and a bounded list of scenarios',
       Array.isArray(c.scenarios) && c.scenarios.length <= 6, (c.scenarios || []).length);

    /* THE ONE DRIVER WHO SAID YES IS THE RISK THE DAY IS CARRYING, and a
       one-driver day must say so rather than reporting a clean bill. */
    const removals = (c.scenarios || []).filter((s) => s.kind === 'REMOVE_DRIVER');
    ok('  including what happens if the driver who said yes drops out',
       removals.length >= 1, (c.scenarios || []).map((s) => s.kind));
    if (removals.length) {
      ok('    said as a sentence about a person, not a code',
         typeof removals[0].says === 'string' && removals[0].says.length > 10,
         removals[0].says);
      ok('    naming the driver', removals[0].says.indexOf('ZZ Diag') !== -1,
         removals[0].says);
    }

    /* IT NEVER TEXTS ANYBODY AND IT NEVER RECORDS AN ANSWER. A what-if that
       quietly marked a driver available would be the worst bug in HSF. */
    const after = await req('/api/operator/availability?date=' + DAY);
    eq('  and asking the question changed nobody’s availability',
       (after.data && after.data.accepted), 1);
  }

  /* THE BOUND IS BEFORE THE SOLVING, NOT AFTER IT (5.0H.78).

     HSF's roster is not a handful of teenagers; it is every driver ever added.
     The first version of this engine trimmed the scenario list at the end,
     which is right for the display and useless for the cost: it would have
     solved the same Saturday once per person on the roster and never come
     back. The seed database has hundreds of drivers, so this assertion is a
     real timing guard, not a formality. */
  if (c) {
    const adds = (c.scenarios || []).filter((s) => s.kind === 'ADD_DRIVER');
    ok('  it asks about a handful of people, not the whole roster',
       adds.length <= 4, adds.length);
    ok('  and says how many it did not work out',
       typeof c.drivers_not_considered === 'number', c.drivers_not_considered);
    ok('  separately from how many it could not work out at all',
       typeof c.no_truck_on_file === 'number', c.no_truck_on_file);
  }

  /* AND IT COMES BACK IN A TIME A PERSON WILL WAIT. */
  {
    const t0 = Date.now();
    const again = await req('/api/operator/contingency?date=' + DAY);
    const took = Date.now() - t0;
    ok('the whole answer arrives inside twenty seconds', again.status === 200 && took < 20000,
       { status: again.status, ms: took });
  }

  const anon = await req('/api/operator/contingency?date=' + DAY, { token: null });
  ok('it is operator-only too', anon.status === 401 || anon.status === 403, { status: anon.status });
  const bad = await req('/api/operator/contingency?date=nope');
  eq('and refuses a malformed date', bad.status, 400);
}

console.log('\n== neither of them changes the day ==');
{
  const before = await req('/api/operator/plan?date=' + DAY);
  await req('/api/operator/plan-input?date=' + DAY);
  await req('/api/operator/contingency?date=' + DAY);
  const after = await req('/api/operator/plan?date=' + DAY);
  eq('the plan is the same before and after both diagnostics',
     JSON.stringify((after.data && after.data.plan && after.data.plan.assignments) || []),
     JSON.stringify((before.data && before.data.plan && before.data.plan.assignments) || []));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
