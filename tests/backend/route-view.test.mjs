/* PASS 5.0H.48B — ONE PLAN, ONE SET OF NUMBERS, ON EVERY SCREEN.
 *
 * The pass before this one fixed a screen that contradicted itself. This suite
 * is the part that makes the fix hold: it asserts that the summary, the driver
 * route cards and the send payload are all reading the SAME structure, so a
 * future component cannot quietly start computing its own version again.
 *
 * The defects it was written from, each of which shipped green:
 *
 *   "5 deliveries · about 3h 45m of work" for a day the planner had scheduled
 *   at six and a half hours. The browser was adding up customer service minutes
 *   and calling the total the day. It excluded loading, driving, waiting, the
 *   reload and the trip home — everything HSF actually pays for.
 *
 *   The literal word "Driver" where a name belongs, because the card looked the
 *   name up in the availability roster instead of reading it off the plan that
 *   assigned them.
 *
 *   "Marla Whitfield · $295.00" with no mention of what she ordered.
 *
 *   A customer promised "8 to 10" scheduled to arrive at 9:55 for a 55-minute
 *   delivery — finishing at 10:50, fifty minutes past the promise — with the
 *   plan reporting zero violations. The advisory checker on the board enforced
 *   "the whole visit has to fit"; the planner that builds the day did not.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/route-view.test.mjs
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { duration, shortClock, money, keepsPromise, routeView }
  from '../../functions/_lib/route-view.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const TOKEN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }
const near = (label, a, b, tol) => ok(label + '  got=' + a, Math.abs(a - b) <= tol, { expected: b });

/* ======================================================================
   1. THE WORDS, WITHOUT A SERVER
   ====================================================================== */
console.log('\n== numbers in the shape a person says them ==');
{
  eq('a full route reads as hours and minutes', duration(392), '6h 32m');
  eq('a round day drops the minutes', duration(360), '6h');
  eq('a short stop is just minutes', duration(55), '55m');
  eq('nothing measured says nothing', duration(null), null);

  eq('the clock is a clock', shortClock(595), '9:55');
  eq('noon is twelve, not zero', shortClock(720), '12:00');
  eq('midnight is twelve too', shortClock(0), '12:00');

  eq('a whole-dollar price stays whole', money(29500), '$295');
  eq('and cents survive when there are any', money(205763), '$2,057.63');
  eq('four figures are grouped', money(213700), '$2,137');
  eq('nothing owed is not nothing known', money(0), '$0');
}

console.log('\n== the whole visit has to fit, and the view model says so ==');
{
  const at = (a, f) => ({ committed: true, commitment_intervals: [{ start: 480, end: 600 }],
    planned_arrival_min: a, planned_departure_min: f });
  eq('arrive 8:05, finish 9:00 — kept', keepsPromise(at(485, 540)), true);
  eq('arrive 9:55, finish 10:50 — NOT kept, and this is the defect',
     keepsPromise(at(595, 650)), false);
  eq('arrive 7:30 — too early is also not kept', keepsPromise(at(450, 505)), false);
  eq('finish exactly on the hour is kept', keepsPromise(at(545, 600)), true);
  eq('a customer with no promise has none to keep',
     keepsPromise({ committed: false }), null);
  eq('and a stop the planner never timed says nothing rather than guessing',
     keepsPromise({ committed: true, commitment_intervals: [{ start: 480, end: 600 }],
       planned_arrival_min: null, planned_departure_min: null }), null);
}

console.log('\n== the view model invents nothing ==');
{
  eq('no plan, no view', routeView(null), null);
  const v = routeView({ objective: {}, assignments: [] });
  eq('an empty day is still a day', v.drivers.length, 0);
  eq('  and totals nothing', v.totals.deliveries, 0);
}

/* ======================================================================
   2. AGAINST A REAL DATABASE: EVERY SCREEN, ONE PLAN
   ====================================================================== */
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

const health = await api('/api/health');
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

const stamp = 4820 * 100000 + (Date.now() % 100000);
/* A DAY THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). The `3400 + 16 * block` Saturday kept two runs
   of this suite apart and nothing else: on the gate's shared database it could be a Saturday
   another suite had already filled. It is now asked of the server first (tests/fixture-day.mjs). */
const [day] = await emptyDays((path) => api(path).then((r) => r.data), { seed: 10514 });

let seq = 0;
async function makeDriver(name, je) {
  const d = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ ' + name + ' ' + stamp,
    phone: '(555) 482-' + String(stamp + (seq++)).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data && d.data.driver_id;
  if (id) {
    await api('/api/operator/trucks', { body: { driver_id: id,
      truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: je,
      evidence_note: 'Route-view fixture. Not a real measurement.' } });
    await api('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES' } });
  }
  return id;
}
async function makeOrder(i, items, extra = {}) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'rv-' + stamp + '-' + (seq++),
    customer_name: 'ZZ RV ' + i + ' ' + stamp,
    phone: '(555) 48' + (i % 10) + '-' + String(stamp + i).slice(-4),
    address: (i * 17 + 9) + ' Viewmodel Way, Canton', service: 'STACKED',
    requested_date: day, source_timestamp: new Date().toISOString(),
    items, ...extra } });
  return r.data && r.data.order_id;
}

await makeDriver('Cole Ramsey', 2.6);
await makeDriver('Dana Whitlock', 2.2);
const orders = [];
orders.push(await makeOrder(1, [{ package: 'JUNIOR', quantity: 1 }], { time_commitment: '8-10' }));
orders.push(await makeOrder(2, [{ package: 'JUNIOR', quantity: 1 }], { time_commitment: '10-12' }));
orders.push(await makeOrder(3, [{ package: 'SOPHOMORE', quantity: 1 }]));
orders.push(await makeOrder(4, [{ package: 'SOPHOMORE', quantity: 1 }], { time_commitment: '2-4' }));
orders.push(await makeOrder(5, [{ package: 'JUNIOR', quantity: 1 }]));
orders.push(await makeOrder(6, [{ package: 'SOPHOMORE', quantity: 2 }, { package: 'FRESHMAN', quantity: 1 }]));
orders.push(await makeOrder(7, [{ package: 'FRESHMAN', quantity: 2 }]));
orders.push(await makeOrder(8, [{ package: 'JUNIOR', quantity: 1 }]));
ok('a day of eight customers and two drivers exists', orders.every(Boolean), orders);

const got = await api('/api/operator/plan?date=' + day);
const pl = got.data && got.data.plan;
ok('the planner produced a plan', !!pl, got.data && got.data.reason);
if (!pl) {
  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
}
const view = pl.route_view;
ok('and the plan carries the ONE view model every screen reads', !!view);
if (!view) {
  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(1);
}

console.log('\n== the summary and the route cards are the same day ==');
{
  eq('DRIVERS USED equals the number of route cards',
     view.totals.drivers_used, view.drivers.length);
  eq('and equals what the objective says', view.totals.drivers, pl.objective.drivers_used);

  const carded = view.drivers.reduce((n, d) => n + d.deliveries, 0);
  eq('every customer on a card is a customer on the plan',
     carded, pl.assignments.reduce((n, a) => n + a.stops.length, 0));
  eq('and every customer is on a card or named as not fitting',
     carded + pl.unassigned.length, orders.length);

  const cardReloads = view.drivers.reduce((n, d) => n + Number(d.reloads || 0), 0);
  eq('the reload count on the cards matches the summary', view.totals.reloads, cardReloads);

  const segLoads = view.drivers.reduce((n, d) => n + d.segments.length, 0);
  eq('and the legs drawn match the loads counted', view.totals.loads, segLoads);

  const seq2 = view.drivers.reduce((n, d) => n +
    d.segments.reduce((m, s) => m + s.stops.length, 0), 0);
  eq('every customer appears on exactly one leg of one route', seq2, carded);
}

console.log('\n== the money reconciles across the screens ==');
{
  const sum = view.drivers.reduce((n, d) => n + d.revenue_cents, 0);
  eq('the day total is the sum of the route totals', view.totals.revenue_cents, sum);

  const stops = view.drivers.flatMap((d) => d.stops);
  const stopSum = stops.reduce((n, s) => n + (s.amount_due_cents || 0), 0);
  eq('and the route totals are the sum of the customers', sum, stopSum);
  ok('every customer carries the price the customer was quoted',
     stops.every((s) => s.amount_due_cents !== null && s.amount_due_cents > 0),
     stops.map((s) => s.amount_due_cents));
  ok('and a readable version of it, grouped',
     stops.every((s) => /^\$[\d,]+(\.\d\d)?$/.test(s.amount_display || '')),
     stops.map((s) => s.amount_display).slice(0, 4));
}

console.log('\n== paid time, service time, and the wage bill ==');
{
  const o = pl.objective;
  const expected = Math.round((o.paid_minutes / 60) * 1600);
  eq('labour is cents derived from paid minutes at the settled rate',
     o.labor_cents, expected);
  eq('and the view model reports the same figure', view.totals.labor_cents, o.labor_cents);
  ok('  so a full day reads as wages, not pocket change',
     view.totals.labor_cents / 100 > 20, view.totals.labor_display);

  /* THE MISLABEL, ASSERTED AWAY. */
  const svc = view.totals.service_minutes;
  const paid = view.totals.paid_minutes;
  ok('service time is strictly less than paid time — loading, driving, ' +
     'waiting and the trip home are all real', svc < paid, { svc, paid });
  ok('and both are named, so neither can be printed as the other',
     !!view.totals.paid_display && !!view.totals.service_display,
     { paid: view.totals.paid_display, service: view.totals.service_display });

  for (const d of view.drivers) {
    ok(d.driver_name + ': the route card carries the paid figure the wage ' +
       'bill uses', typeof d.paid_minutes === 'number' && d.paid_minutes > 0, d.paid_minutes);
    ok('  and its own service time, which is smaller',
       d.service_minutes < d.paid_minutes, { s: d.service_minutes, p: d.paid_minutes });
  }
  near('the drivers’ paid minutes add up to the day’s',
       view.drivers.reduce((n, d) => n + d.paid_minutes, 0), paid, 1.5);
}

console.log('\n== who is driving, in words ==');
{
  for (const d of view.drivers) {
    ok('a route card names a real driver',
       !!d.driver_name && d.driver_name !== 'Driver' && /\S/.test(d.driver_name), d.driver_name);
    const onPlan = pl.assignments.find((a) => a.driver_id === d.driver_id);
    eq('  and it is the driver the plan assigned',
       d.driver_name, onPlan && onPlan.driver_name);
    ok('  the day has a start and an end a person can read',
       !!d.route_start && !!d.route_end, { s: d.route_start, e: d.route_end });
  }
}

console.log('\n== what they ordered, and when the plan expects to be there ==');
{
  const stops = view.drivers.flatMap((d) => d.stops);
  ok('every stop says what the customer ordered',
     stops.every((s) => s.package_label && /\d/.test(s.package_label)),
     stops.map((s) => s.package_label).slice(0, 4));
  ok('  in words, not the enum', stops.every((s) => !/^(JUNIOR|SOPHOMORE|FRESHMAN|SENIOR|MIXED)$/
     .test(s.package_label)), stops.map((s) => s.package_label).slice(0, 4));
  const mixed = stops.find((s) => /\+/.test(s.package_label || ''));
  ok('  and a mixed order reads as the several things it is',
     !!mixed, stops.map((s) => s.package_label));

  ok('every stop carries the arrival the plan expects',
     stops.every((s) => /^\d{1,2}:\d\d$/.test(s.expected_arrival || '')),
     stops.map((s) => s.expected_arrival).slice(0, 4));
  ok('and the finish, which is the half that was missing',
     stops.every((s) => /^\d{1,2}:\d\d$/.test(s.expected_finish || '')),
     stops.map((s) => s.expected_finish).slice(0, 4));
  ok('  presented as one span a person reads in a glance',
     stops.every((s) => /^\d{1,2}:\d\d–\d{1,2}:\d\d$/.test(s.expected_window || '')),
     stops.map((s) => s.expected_window).slice(0, 2));
}

console.log('\n== the promises, and whether the plan keeps them ==');
{
  const stops = view.drivers.flatMap((d) => d.stops);
  const promised = stops.filter((s) => s.committed);
  ok('the customers who were promised a time are marked', promised.length >= 3, promised.length);
  ok('  and the promise travels in the customer’s own words',
     promised.every((s) => typeof s.time_commitment === 'string' && s.time_commitment.length),
     promised.map((s) => s.time_commitment));

  /* THE HEADLINE ASSERTION OF THIS PASS. */
  ok('AND THE PLAN KEEPS EVERY ONE OF THEM — arrival inside the window AND ' +
     'finished before it closes',
     promised.every((s) => s.keeps_promise === true),
     promised.map((s) => ({ who: s.customer_name.slice(-6), promised: s.time_commitment,
       plan: s.expected_window, keeps: s.keeps_promise })));
  eq('  which is what the planner reports too', pl.objective.violations, 0);
}

console.log('\n== a reload is a step on the route, not an exception ==');
{
  for (const d of view.drivers) {
    for (const seg of d.segments) {
      ok(d.driver_name.slice(-6) + ' leg ' + seg.load_number + ': it knows where it loads',
         !!seg.location, seg);
      if (seg.is_reload) {
        ok('  a reload says when the truck is back and when it leaves again',
           !!seg.reload_line, seg);
        ok('  and nothing in it reads as a failure',
           !/problem|error|blocked|cannot|warning/i.test(JSON.stringify(seg)), seg.reload_line);
      } else {
        eq('  the first load of the day is not a reload', seg.is_reload, false);
      }
    }
    eq('the legs are numbered against the number of legs',
       d.segments.length, d.segments.length ? d.segments[0].load_of : 0);
  }
}

console.log('\n== one statement about where the times came from ==');
{
  ok('the day says its travel basis once', typeof view.travel_basis === 'string',
     view.travel_basis);
  eq('  and it is the plan’s own basis', view.travel_basis, pl.travel_basis);
  /* Six identical road warnings on one screen is the defect this prevents. */
  const perDriver = JSON.stringify(view.drivers);
  ok('  and it is not repeated on every driver',
     !/travel_basis/.test(perDriver), 'travel_basis leaked onto the driver cards');
}

console.log('\n== no internal vocabulary reaches a route card ==');
{
  const text = JSON.stringify(view);
  for (const word of ['junior_equivalents_of', 'OPTIMIZER_DELTA', 'objective_score',
                      'travel_matrix', 'resource_contention', 'plan_artifact',
                      'deferPenalty', 'defer_penalty', 'JE ', 'unassignedPenalty']) {
    ok('the view model never says "' + word + '"', !text.includes(word));
  }
  ok('and no route card prints a raw enum where a package belongs',
     !/"package_label":"(JUNIOR|SOPHOMORE|FRESHMAN|SENIOR|MIXED)"/.test(text));
}

console.log('\n== the board the Operator edits is the plan he is shown ==');
{
  const wrote = await api('/api/operator/suggest-assignments', { body: {
    date: day, write_key: 'rv_' + stamp } });
  eq('the draft is written from the same planner', wrote.status, 200);

  const board = (await api('/api/operator/assignment-board?date=' + day)).data;
  const after = (await api('/api/operator/plan?date=' + day)).data.plan;
  const rv = after.route_view;

  const assigned = (board.orders || []).filter(
    (o) => o.assigned_driver_id && o.state !== 'CANCELED');
  eq('the board carries exactly the customers the plan does',
     assigned.length, rv.drivers.reduce((n, d) => n + d.deliveries, 0));

  const boardDrivers = new Set(assigned.map((o) => o.assigned_driver_id));
  eq('and exactly the drivers the plan uses', boardDrivers.size, rv.drivers.length);

  for (const d of rv.drivers) {
    ok('the board agrees ' + d.driver_name.slice(-6) + ' is driving',
       boardDrivers.has(d.driver_id), d.driver_id);
    const mine = assigned.filter((o) => o.assigned_driver_id === d.driver_id);
    eq('  and carries the same number of customers', mine.length, d.deliveries);
    /* Every route card needs a stop id to offer EARLIER / LATER / MOVE. */
    ok('  and every one of them can still be moved',
       mine.every((o) => !!o.stop_id), mine.map((o) => o.stop_id));
  }

  eq('the board’s reload count is the plan’s',
     board.day.reloads, rv.totals.reloads);
  eq('and the money on the board is the money on the routes',
     board.day.scheduled_revenue_cents, rv.totals.revenue_cents);
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
