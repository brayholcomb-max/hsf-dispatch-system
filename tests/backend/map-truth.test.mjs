/* PASS 5.0H.49 — the map is a view of the plan, not a second opinion about it.
 *
 * The danger in adding a map is not that it will be ugly. It is that it becomes
 * the THIRD thing on the screen that has worked the day out for itself. HSF has
 * already had two planners on one screen once — "2 DRIVERS USED" printed above
 * three driver cards — and the fix was to give every component one structure to
 * read. A map that recomputed anything would undo that quietly and look fine
 * doing it.
 *
 * So these assertions are mostly equalities: the map's driver count, customer
 * count, reload count and every arrival must BE the plan's, not merely agree
 * with it today.
 *
 * And two refusals, which matter as much:
 *
 *   NO FAKE ROADS. HSF stores how long each leg takes, not the shape of the
 *   roads, so the map has no geometry to draw. It says so. It does not join two
 *   pins with a straight line across three townships and present that as a
 *   route.
 *
 *   NO LIVE LOCATION. There is no continuous GPS, so nothing on the map may
 *   read as where a truck is now. A stop is COMPLETED because somebody reported
 *   it, NEXT because it is the first nobody has, and UPCOMING otherwise.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/map-truth.test.mjs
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

const stamp = 4931 * 100000 + (Date.now() % 100000);
/* A DAY THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). The `4400 + 16 * block` Saturday kept two runs
   of this suite apart and nothing else: on the gate's shared database it could be a Saturday
   another suite had already filled. It is now asked of the server first (tests/fixture-day.mjs). */
const [day] = await emptyDays((path) => api(path).then((r) => r.data), { seed: 10511 });

let seq = 0;
async function makeDriver(name, je) {
  const d = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ ' + name + ' ' + stamp,
    phone: '(555) 493-' + String(stamp + (seq++)).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data && d.data.driver_id;
  if (id) {
    await api('/api/operator/trucks', { body: { driver_id: id,
      truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: je,
      evidence_note: 'Map fixture. Not a real measurement.' } });
    await api('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES' } });
  }
  return id;
}
async function makeOrder(i, pkg, extra = {}) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'mt-' + stamp + '-' + (seq++),
    customer_name: 'ZZ Map ' + i + ' ' + stamp,
    phone: '(555) 49' + (i % 10) + '-' + String(stamp + i).slice(-4),
    address: (i * 29 + 13) + ' Cartography Lane, Canton', service: 'STACKED',
    requested_date: day, source_timestamp: new Date().toISOString(),
    items: [{ package: pkg, quantity: 1 }], ...extra } });
  return r.data && r.data.order_id;
}

const drivers = [await makeDriver('Map Cole', 2.4), await makeDriver('Map Dana', 1.8)];
const orders = [];
for (let i = 1; i <= 8; i++) {
  orders.push(await makeOrder(i, i % 3 === 0 ? 'JUNIOR' : 'SOPHOMORE',
    i === 1 ? { time_commitment: '8-10' } : {}));
}
ok('a day with reloads exists', drivers.every(Boolean) && orders.every(Boolean));

await api('/api/operator/suggest-assignments', { body: { date: day, write_key: 'mt_' + stamp } });

const planRes = await api('/api/operator/plan?date=' + day);
const view = planRes.data && planRes.data.plan && planRes.data.plan.route_view;
const mapRes = await api('/api/operator/route-map?date=' + day,
  { headers: { 'X-HSF-Test-Geocode': '1' } });
const map = mapRes.data;
ok('the plan answers', !!view);
ok('and so does the map', mapRes.status === 200 && !!map, mapRes.status);
if (!view || !map) {
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(1);
}

console.log('\n== the map IS the plan ==');
{
  eq('MAP DRIVER COUNT equals the plan’s', map.totals.drivers, view.totals.drivers);
  eq('and the number of routes drawn equals it too', map.drivers.length, view.totals.drivers);
  eq('MAP CUSTOMER COUNT equals the plan’s', map.totals.deliveries, view.totals.deliveries);
  const drawn = map.drivers.reduce((n, d) =>
    n + d.legs.reduce((m, l) => m + l.stops.length, 0), 0);
  eq('and the number of pins equals it', drawn, view.totals.deliveries);
  eq('MAP RELOAD COUNT equals the plan’s', map.totals.reloads, view.totals.reloads);
  const legsDrawn = map.drivers.reduce((n, d) =>
    n + d.legs.filter((l) => l.is_reload).length, 0);
  eq('and the number of reloads drawn equals it', legsDrawn, view.totals.reloads);
  eq('MAP LOAD COUNT equals the plan’s', map.totals.loads, view.totals.loads);
}

console.log('\n== every driver, every stop, every time ==');
{
  for (const d of map.drivers) {
    const planned = view.drivers.find((x) => x.driver_id === d.driver_id);
    ok('the map names a driver the plan assigned', !!planned, d.driver_id);
    if (!planned) continue;
    /* THE DEFECT THAT MUST STAY IMPOSSIBLE (Part 30). */
    ok('  with their real name, never the word "Driver"',
       d.driver_name === planned.driver_name && d.driver_name !== 'Driver', d.driver_name);
    eq('  and the same number of deliveries', d.deliveries, planned.deliveries);

    const mapStops = d.legs.flatMap((l) => l.stops);
    const planStops = planned.stops;
    eq('  the same customers', mapStops.length, planStops.length);
    for (const s of mapStops) {
      const p = planStops.find((x) => x.order_id === s.order_id);
      ok('  ' + s.customer_name + ' is on both', !!p, s.order_id);
      if (!p) continue;
      eq('    in the same position', s.seq, p.stop_sequence);
      eq('    with the same expected arrival', s.expected_arrival, p.expected_arrival);
      eq('    and the same expected finish', s.expected_finish, p.expected_finish);
      eq('    the same package', s.package_label, p.package_label);
      eq('    the same money', s.amount_display, p.amount_display);
      eq('    and the same promise', s.time_commitment || null, p.time_commitment || null);
    }

    for (const l of d.legs.filter((x) => x.is_reload)) {
      const seg = planned.segments.find((x) => x.load_number === l.load_number);
      ok('  the reload on load ' + l.load_number + ' is the plan’s', !!seg);
      if (!seg) continue;
      eq('    at the same place', l.place.name, seg.location);
      eq('    with the same arrival', l.driver_expected, seg.loading_starts);
      eq('    and the same departure', l.leaves, seg.leaves);
    }
  }
}

console.log('\n== what the map refuses to draw ==');
{
  /* ROAD GEOMETRY IS FETCHED, NOT FAKED. On a machine with no Maps key it is
     genuinely unavailable and says which kind of unavailable — never a straight
     line standing in for a road. */
  ok('the road route is either real or named as missing',
     map.road_geometry.available === true ||
     (map.road_geometry.available === false && typeof map.road_geometry.why === 'string'),
     map.road_geometry);
  for (const d of map.drivers) {
    ok('  ' + d.driver_name + ': the road line is real or absent, never invented',
       d.road.available === true ? d.road.polylines.length > 0
                                 : d.road.polylines.length === 0,
       d.road);
    ok('  and every waypoint of the day is in the route asked for — barn, ' +
       'customers and every reload',
       d.waypoint_count >= d.deliveries + d.legs.filter((l) => l.is_reload).length,
       { waypoints: d.waypoint_count, stops: d.deliveries });
  }
  /* IT NEVER CLAIMS TO KNOW WHERE SOMEBODY IS (rewritten 5.0H.50).
   *
   * Until this pass the assertion was simply that the map holds no positions at
   * all, which was true because none existed. Live location now exists, and the
   * invariant that actually matters is stronger and survives the feature: a
   * position may only appear for a driver who is sharing RIGHT NOW, it must
   * carry its own age, and the kind of sharing must be named — because "the dot
   * has not moved" means something completely different on a phone that reports
   * with the screen locked and one that reports only while the app is open. */
  eq('nobody is sharing on this planned day', map.live_location.available, false);
  ok('  and the map says progress is what the drivers reported',
     /reported/.test(map.live_location.why || ''), map.live_location.why);
  for (const d of map.drivers) {
    ok('  ' + d.driver_name + ': no session, so no position',
       d.live && d.live.tracking === false && d.live.position === null, d.live);
    ok('  and the map says so in a person’s words',
       typeof d.live.says === 'string' && d.live.says.length > 0, d.live.says);
  }

  /* A POSITION WITHOUT AN AGE IS A LIE, wherever it appears. */
  for (const d of map.drivers) {
    if (!d.live || !d.live.position) continue;
    ok('  ' + d.driver_name + ': a drawn position carries its own age',
       !!(d.live.freshness && d.live.freshness.state && d.live.says), d.live);
    ok('  and names how the phone is reporting',
       ['NATIVE_BACKGROUND', 'WEB_FOREGROUND', 'MANUAL_TEST'].includes(d.live.provider),
       d.live.provider);
    ok('  and a web-only phone is never described as continuous',
       d.live.provider !== 'WEB_FOREGROUND' ||
       /only while the Driver app is open/i.test(d.live.provider_says || ''),
       d.live.provider_says);
  }
  /* Progress is event-derived and its vocabulary is bounded. */
  const states = new Set(map.drivers.flatMap((d) =>
    d.legs.flatMap((l) => l.stops.map((s) => s.status))));
  ok('every stop is in a truthful state',
     [...states].every((x) => ['COMPLETED', 'NEXT', 'UPCOMING', 'CANCELED'].includes(x)),
     [...states]);
}

console.log('\n== no internal vocabulary reaches the map ==');
{
  const text = JSON.stringify(map);
  for (const word of ['junior_equivalent', 'deferPenalty', 'objective', 'travel_matrix',
                      'solver', 'optimizer', 'CAS', 'JE ']) {
    ok('the map never carries "' + word + '"', !text.includes(word));
  }
}

console.log('\n== the map has somewhere to put everything, or says it does not ==');
{
  eq('every stop was placed', map.unplaced_stops, 0);
  ok('the barn is on the map', !!map.barn, map.barn);
  ok('and a basemap decision was made explicitly',
     ['GOOGLE', 'NONE'].includes(map.basemap.mode), map.basemap);
  /* THE SCHEMATIC IS GONE (5.0H.49B, Part 1). There is no substitute drawing
     and no mode that produces one — either a street map with the real road
     route, or no map and the route list stands. */
  ok('there is no schematic mode left to fall into',
     map.basemap.mode !== 'SCHEMATIC', map.basemap.mode);
  /* THE LICENSING FACT, asserted so nobody can casually switch renderer.
     Routes API policy: results displayed on a map must be shown on a Google
     Map. A Google-derived pin on a third-party basemap would breach that. */
  if (map.basemap.mode === 'GOOGLE') {
    eq('a Google basemap requires attribution', map.basemap.attribution_required, true);
    ok('and uses a browser key, never the server secret',
       !!map.basemap.browser_key, 'no browser key on a GOOGLE basemap');
  } else {
    eq('without a browser key nothing claims to be a street map',
       map.basemap.browser_key, null);
  }
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
