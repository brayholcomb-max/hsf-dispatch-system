/* PASS 5.0H.48 — the screen must not contradict itself.
 *
 * This suite exists because a set of screenshots found things the whole test
 * suite was green through. That is the important fact about it: every
 * assertion below describes something that WAS true on a real rendered screen
 * and that no backend test noticed, because each half was individually correct.
 *
 * What the screenshots showed:
 *
 *   "2 DRIVERS USED" printed above three driver route cards. The summary came
 *   from the optimizer; the cards came from a SECOND, completely separate
 *   placer that PLAN SATURDAY also ran. Two planners, one screen, no way for a
 *   person to tell which one was about to be sent.
 *
 *   "$2.11" of driver labour for a 13.2-hour day. The evaluator returns
 *   `laborDollars`; a name-based lookup stored it in a field called
 *   `labor_cents`, and every screen divided by a hundred again.
 *
 *   Six separate warnings that the stop order had not been checked against a
 *   map — on a day where that was true, but said six times.
 *
 *   "time commitment" where the customer's actual promise belonged, so Harlan
 *   had to open the order to find out whether the driver had to be there by ten
 *   or by four.
 *
 * None of these is a crash. Every one of them is the product lying quietly.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/plan-coherence.test.mjs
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
        headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
      const text = await res.text();
      try { return { status: res.status, data: JSON.parse(text) }; } catch { /* restarting */ }
    } catch { /* restarting */ }
    await new Promise((r) => setTimeout(r, 1200));
  }
  return { status: 0, data: null };
};

const stamp = 9481 * 100000 + (Date.now() % 100000);

const health = await api('/api/health');
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* A DAY THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). The `3000 + 16 * block` Saturday kept two runs
   of this suite apart and nothing else: on the gate's shared database it could be a Saturday
   another suite had already filled. It is now asked of the server first (tests/fixture-day.mjs). */
const [day] = await emptyDays((path) => api(path).then((r) => r.data), { seed: 10513 });

let seq = 0;
async function makeDriver(name, je) {
  const d = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ ' + name + ' ' + stamp,
    phone: '(555) 948-' + String(stamp + (seq++)).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data && d.data.driver_id;
  if (id) {
    await api('/api/operator/trucks', { body: { driver_id: id,
      truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: je,
      evidence_note: 'Coherence fixture. Not a real measurement.' } });
    await api('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES' } });
  }
  return id;
}

async function makeOrder(i, pkg, extra = {}) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'coh-' + stamp + '-' + (seq++),
    customer_name: 'ZZ Coh ' + i + ' ' + stamp,
    phone: '(555) 94' + (i % 10) + '-' + String(stamp + i).slice(-4),
    address: (i * 13 + 5) + ' Coherence Way, Canton', service: 'STACKED',
    requested_date: day, source_timestamp: new Date().toISOString(),
    items: [{ package: pkg, quantity: 1 }], ...extra } });
  return r.data && r.data.order_id;
}

await makeDriver('Alpha', 2.1);
await makeDriver('Beta', 1.55);
await makeDriver('Gamma', 1.3);
const orders = [];
orders.push(await makeOrder(1, 'JUNIOR', { time_commitment: '8-10' }));
orders.push(await makeOrder(2, 'JUNIOR', { time_commitment: '10-12' }));
orders.push(await makeOrder(3, 'SOPHOMORE'));
orders.push(await makeOrder(4, 'SOPHOMORE', { time_commitment: '2-4' }));
orders.push(await makeOrder(5, 'JUNIOR'));
orders.push(await makeOrder(6, 'FRESHMAN'));
ok('a day of six customers and three drivers exists', orders.every(Boolean), orders);

const got = await api('/api/operator/plan?date=' + day);
const pl = got.data && got.data.plan;
ok('the planner produced a plan', !!pl, got.data && got.data.reason);
if (!pl) {
  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
}

/* ======================================================================
   1. ONE PLAN. THE NUMBERS ON THE SCREEN MUST AGREE WITH EACH OTHER.
   ====================================================================== */
console.log('\n== the summary and the detail are the same plan ==');
{
  const o = pl.objective;
  eq('DRIVERS USED equals the number of driver routes',
     o.drivers_used, pl.assignments.length);

  const cardDrivers = new Set(pl.assignments.map((a) => a.driver_id));
  eq('and every route belongs to a different driver',
     cardDrivers.size, pl.assignments.length);

  const stopCount = pl.assignments.reduce((n, a) => n + a.stops.length, 0);
  eq('every customer is either on a route or named as not fitting',
     stopCount + pl.unassigned.length, orders.length);

  const cardReloads = pl.assignments.reduce((n, a) => n + Number(a.reloads || 0), 0);
  eq('the reload count matches the routes', o.reloads, cardReloads);

  const segLoads = pl.assignments.reduce(
    (n, a) => n + (a.load_segments || []).length, 0);
  eq('and the load segments match the load count', o.loads, segLoads);
}

/* ======================================================================
   2. THE LABOUR FIGURE IS IN THE UNITS IT CLAIMS
   ====================================================================== */
console.log('\n== what the day costs ==');
{
  const o = pl.objective;
  const expected = Math.round((o.paid_minutes / 60) * 1600);
  eq('labour is cents, derived from paid minutes at the settled rate',
     o.labor_cents, expected);
  const dollars = o.labor_cents / 100;
  ok('  so a full day reads as a full day of wages, not pocket change',
     dollars > 20, { dollars, hours: o.paid_hours });
  ok('  and agrees with the hours printed beside it',
     Math.abs(dollars - o.paid_hours * 16) < 1.5,
     { dollars, hours: o.paid_hours });
}

/* ======================================================================
   3. THE CUSTOMER'S PROMISE, NOT THE FACT THAT ONE EXISTS
   ====================================================================== */
console.log('\n== the route says what the customer actually asked for ==');
{
  const stops = pl.assignments.flatMap((a) => a.stops);
  const promised = stops.filter((s) => s.committed);
  ok('some customers were promised a time', promised.length >= 3, promised.length);
  ok('AND THE PROMISE ITSELF TRAVELS, not just a boolean',
     promised.every((s) => typeof s.time_commitment === 'string' && s.time_commitment.length),
     promised.map((s) => s.time_commitment));
  ok('  in the words the customer used',
     promised.some((s) => /^\d/.test(s.time_commitment)),
     promised.map((s) => s.time_commitment));
  ok('the price travels too, so a route card needs no second lookup',
     stops.every((s) => s.amount_due_cents === null || s.amount_due_cents > 0),
     stops.map((s) => s.amount_due_cents));
  ok('and every stop has a planned arrival a person can read',
     stops.every((s) => typeof s.planned_arrival === 'string' && s.planned_arrival.length),
     stops.map((s) => s.planned_arrival));
}

/* ======================================================================
   4. A ROAD-AWARE DAY SAYS NOTHING ABOUT MISSING ROAD DATA

   Only meaningful when the run actually has road data — locally that means the
   synthetic test fixture, in production the real provider. When it does not,
   the degraded assertions below apply instead, and the suite says which it
   checked rather than quietly skipping.
   ====================================================================== */
const roadAware = String(pl.travel_basis || '').toUpperCase() === 'REAL_ROAD_DATA';
console.log('\n== ' + (roadAware ? 'a road-aware day is quiet about maps'
                                 : 'a degraded day warns exactly once') + ' ==');
{
  const shown = JSON.stringify({
    kind: pl.plan_kind, label: pl.plan_kind_label, notes: pl.notes || []
  }).toLowerCase();

  if (roadAware) {
    eq('the plan calls itself a route', pl.plan_kind, 'ROUTE');
    for (const banned of ['capacity draft', 'manual stop order required',
                          'not been checked against a map', 'no road data',
                          'not road order']) {
      ok('  never says "' + banned + '"', !shown.includes(banned), shown.slice(0, 200));
    }
  } else {
    eq('a degraded plan is honestly labelled', pl.plan_kind, 'CAPACITY_DRAFT');
    ok('  and says so', /manual stop order/i.test(pl.plan_kind_label || ''),
       pl.plan_kind_label);
  }
}

/* ======================================================================
   5. INTERNAL VOCABULARY STAYS INTERNAL
   ====================================================================== */
console.log('\n== nothing a person reads is optimizer language ==');
{
  /* The fields a screen actually renders. Internal ids and bases live in the
     payload for the app's own use; what is checked here is the human copy. */
  const humanText = JSON.stringify({
    label: pl.plan_kind_label,
    notes: pl.notes || [],
    basis: pl.objective.labor_basis,
    segments: pl.assignments.flatMap((a) =>
      (a.load_segments || []).map((s) => s.label + ' ' + s.starts_at))
  });
  for (const banned of ['junior-equivalent', 'optimizer_delta', ' JE',
                        'objective coefficient', 'penalty']) {
    ok('  no "' + banned.trim() + '" in what a person reads',
       !new RegExp(banned, 'i').test(humanText), humanText.slice(0, 200));
  }
}

/* ======================================================================
   6. THE DRAFT HARLAN REVIEWS IS THE PLAN HE WAS SHOWN

   The assertion this suite exists for. PLAN SATURDAY shows a plan and writes a
   draft; those used to come from two different algorithms, so the summary said
   two drivers and the cards under it showed three. One planner now, proved
   against a real database rather than by reading the code.
   ====================================================================== */
console.log('\n== the draft is the plan ==');
{
  const wrote = await api('/api/operator/suggest-assignments', { method: 'POST', body: {
    date: day, write_key: 'coh-' + stamp, replace_draft: true } });
  ok('the draft was written', wrote.status === 200,
     { status: wrote.status, body: wrote.data });

  const board = await api('/api/operator/assignment-board?date=' + day);
  const b = (board.data && board.data.day) || {};
  const cards = (board.data && board.data.orders) || [];

  const planStops = pl.assignments.flatMap((a) =>
    a.stops.map((st) => ({ order_id: st.order_id, driver_id: a.driver_id })));
  const assigned = cards.filter((c) => c.assigned_driver_id);

  eq('EVERY CUSTOMER THE PLAN PLACED IS ON THE BOARD', assigned.length, planStops.length);

  const boardBy = new Map(assigned.map((c) => [c.order_id, c.assigned_driver_id]));
  ok('AND ON THE SAME DRIVER THE PLAN CHOSE',
     planStops.every((x) => boardBy.get(x.order_id) === x.driver_id),
     planStops.filter((x) => boardBy.get(x.order_id) !== x.driver_id));

  const boardDrivers = new Set(assigned.map((c) => c.assigned_driver_id));
  eq('so the board uses exactly the drivers the summary counted',
     boardDrivers.size, pl.objective.drivers_used);

  const planned = pl.assignments.flatMap((a) => a.stops)
    .reduce((n, st) => n + Number(st.amount_due_cents || 0), 0);
  const unfitted = (pl.unassigned || [])
    .reduce((n, u) => n + Number(u.revenue_cents || 0), 0);
  ok('and the money on the routes plus what did not fit is the day\u2019s money',
     Math.abs((planned + unfitted) - Number(b.scheduled_revenue_cents || 0)) < 100,
     { routes: planned, unfitted, day: b.scheduled_revenue_cents });
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
