/* PASS 5.0H.49B — the biggest Saturday HSF is likely to have.
 *
 * 20 orders, 8 drivers, mixed trucks, several promised windows, reloads, and a
 * reload moved off the barn. This is the case 5.0H.49 skipped, and the reason to
 * run it is not curiosity: the optimizer's restart budget scales with the size
 * of the day, the barn loading search is factorial in the number of drivers
 * loading at once, and the map now asks for road geometry per driver. Any of
 * those could turn a planning tap into a wait.
 *
 * What this measures is what a person would feel: how long PLAN SATURDAY takes,
 * how long the map takes to answer, how many provider requests that costs, and
 * how many of them the cache absorbs on a second look.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/peak-day.test.mjs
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
        headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json',
                   ...(opts.headers || {}) },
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
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = 4949 * 100000 + (Date.now() % 100000);
/* A DAY THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). The `5200 + 16 * block` Saturday kept two runs
   of this suite apart and nothing else: on the gate's shared database it could be a Saturday
   another suite had already filled. It is now asked of the server first (tests/fixture-day.mjs). */
const [day] = await emptyDays((path) => api(path).then((r) => r.data), { seed: 10512 });

/* Mixed trucks, the way a real fleet is mixed. */
const CAPACITIES = [2.6, 2.2, 1.8, 3.1, 1.4, 2.9, 2.0, 1.6];
const WINDOWS = { 0: '8-10', 4: '9-12', 7: '10-1', 11: '2-4', 15: '1-5', 18: '8-11' };

let seq = 0;
const drivers = [];
console.log('\n== building a twenty-order Saturday with eight drivers ==');
for (let i = 0; i < 8; i++) {
  const d = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ Peak D' + i + ' ' + stamp,
    phone: '(555) 494-' + String(stamp + (seq++)).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data && d.data.driver_id;
  drivers.push(id);
  await api('/api/operator/trucks', { body: { driver_id: id,
    truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: CAPACITIES[i],
    evidence_note: 'Peak fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES' } });
}
const orders = [];
for (let i = 0; i < 20; i++) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'pk-' + stamp + '-' + (seq++),
    customer_name: 'ZZ Peak C' + i + ' ' + stamp,
    phone: '(555) 49' + (i % 10) + '-' + String(stamp + i).slice(-4),
    address: (i * 41 + 17) + ' Peak Road, Canton', service: 'STACKED',
    requested_date: day, source_timestamp: new Date().toISOString(),
    items: [{ package: i % 4 === 0 ? 'JUNIOR' : (i % 4 === 1 ? 'SOPHOMORE' : 'FRESHMAN'),
              quantity: i % 5 === 0 ? 2 : 1 }],
    ...(WINDOWS[i] ? { time_commitment: WINDOWS[i] } : {}) } });
  orders.push(r.data && r.data.order_id);
}
ok('eight drivers and twenty customers exist',
   drivers.every(Boolean) && orders.every(Boolean));

console.log('\n== what PLAN SATURDAY costs at peak ==');
const t0 = Date.now();
const planRes = await api('/api/operator/plan?date=' + day);
const planMs = Date.now() - t0;
const view = planRes.data && planRes.data.plan && planRes.data.plan.route_view;
ok('the day plans', !!view, planRes.data && planRes.data.reason);
console.log('   plan runtime: ' + planMs + ' ms');
/* Not a benchmark to win — a number a person waits through. Four seconds is a
   long tap; ten is a broken one. */
ok('and it answers inside a tap a person will wait through', planMs < 10000, planMs);

if (!view) {
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(1);
}
console.log('   drivers used: ' + view.totals.drivers + ' of 8');
console.log('   deliveries:   ' + view.totals.deliveries);
console.log('   loads:        ' + view.totals.loads + ' · reloads ' + view.totals.reloads);
console.log('   paid:         ' + view.totals.paid_display + ' · ' + view.totals.labor_display);

console.log('\n== every customer is still accounted for ==');
{
  const placed = view.totals.deliveries + (planRes.data.plan.unassigned || []).length;
  eq('twenty customers, every one placed or named', placed, 20);
  const promised = view.drivers.flatMap((d) => d.stops).filter((s) => s.committed);
  ok('the promised windows were all considered', promised.length >= 5, promised.length);
  ok('AND EVERY ONE OF THEM IS KEPT',
     promised.every((s) => s.keeps_promise === true),
     promised.filter((s) => !s.keeps_promise)
       .map((s) => ({ who: s.customer_name, promised: s.time_commitment, plan: s.expected_window })));
}

console.log('\n== what the map costs at peak ==');
await api('/api/operator/suggest-assignments', { body: { date: day, write_key: 'pk_' + stamp } });
await api('/api/operator/test-geocode', { body: { date: day, order_ids: orders } });

const m0 = Date.now();
const first = await api('/api/operator/route-map?date=' + day);
const firstMs = Date.now() - m0;
ok('the map answers', first.status === 200 && !!first.data.drivers, first.status);
console.log('   first map call:  ' + firstMs + ' ms');

const m1 = Date.now();
const second = await api('/api/operator/route-map?date=' + day);
const secondMs = Date.now() - m1;
console.log('   second map call: ' + secondMs + ' ms');
ok('and a second look is not slower', secondMs <= firstMs + 1500,
   { first: firstMs, second: secondMs });

{
  const d = first.data.drivers;
  eq('the map draws the same drivers the plan used', d.length, view.totals.drivers);
  const stops = d.reduce((n, x) => n + x.legs.reduce((m, l) => m + l.stops.length, 0), 0);
  eq('and the same customers', stops, view.totals.deliveries);
  /* WAYPOINTS ARE THE WHOLE DAY: barn out, every stop, every reload, barn home. */
  for (const x of d) {
    const reloads = x.legs.filter((l) => l.is_reload).length;
    ok(x.driver_name.slice(-6) + ': the road route asks for the whole day',
       x.waypoint_count === x.deliveries + reloads + 2 ||
       x.waypoint_count === x.deliveries + reloads,
       { waypoints: x.waypoint_count, stops: x.deliveries, reloads });
  }
  console.log('   geometry requests this day: ' +
    d.reduce((n, x) => n + (x.road.sections || 0), 0) +
    ' section(s) across ' + d.length + ' driver(s)');
}

console.log('\n== a reload moved off the barn, on the biggest day ==');
{
  const withReload = first.data.drivers.find((d) => d.legs.some((l) => l.is_reload));
  if (!withReload) {
    ok('no driver needed a reload on this fixture — nothing to move', true);
  } else {
    const leg = withReload.legs.find((l) => l.is_reload);
    const before = JSON.stringify(withReload.legs.flatMap((l) =>
      l.stops.map((s) => s.expected_arrival)));
    const r = await api('/api/operator/reload-point', {
      headers: { 'X-HSF-Test-Geocode': '1' },
      body: { date: day, driver_id: withReload.driver_id, load_index: leg.load_number,
              location: 'ELSEWHERE', address: '77 Peak Ridge Road, Canton',
              label: 'Peak Ridge', confirm: true } });
    eq('the move is accepted', r.status, 200);
    const after = await api('/api/operator/route-map?date=' + day);
    const moved = after.data.drivers.find((d) => d.driver_id === withReload.driver_id);
    const movedLeg = moved && moved.legs.find((l) => l.load_number === leg.load_number);
    ok('the reload now names the new place', movedLeg && /Peak Ridge/.test(movedLeg.place.name),
       movedLeg && movedLeg.place.name);
    eq('  and is not at the barn', movedLeg.at_home_base, false);
    const afterTimes = JSON.stringify(moved.legs.flatMap((l) =>
      l.stops.map((s) => s.expected_arrival)));
    ok('  and the day after it actually moved', before !== afterTimes,
       { before: before.slice(0, 90), after: afterTimes.slice(0, 90) });
  }
}

console.log('\nMEASURED AT PEAK — 20 orders, 8 drivers');
console.log('  plan runtime      ' + planMs + ' ms');
console.log('  map first call    ' + firstMs + ' ms');
console.log('  map second call   ' + secondMs + ' ms');

console.log('\n' + passes + ' passed, ' + failures + ' failed');
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
