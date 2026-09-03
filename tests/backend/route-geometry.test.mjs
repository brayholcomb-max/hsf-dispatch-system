/* PASS 5.0H.49B — the road route is HSF's route, drawn by Google.
 *
 * THE DANGER THIS SUITE EXISTS FOR. Asking a routing provider to draw a line
 * through a list of stops is one flag away from asking it to IMPROVE that list.
 * Turn `optimizeWaypointOrder` on — or accept a response without checking — and
 * the map shows a tidy, sensible, cheaper route that no driver is being sent on.
 * It would look right. It would look better than right. And every arrival time
 * on the screen beside it would belong to a different day.
 *
 * So the assertions here are mostly about the request rather than the picture:
 * optimisation off, HSF's order in, HSF's order out, reloads present as real
 * waypoints, and a refusal — not a fallback, a refusal — if the answer comes
 * back re-ordered.
 *
 * The provider is injected. These run without a Maps key and without spending
 * anything, which is what makes them runnable on every gate.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/route-geometry.test.mjs
 */

import { sectionsFor, orderPreserved, geometryFingerprint, routeGeometry,
         MAX_INTERMEDIATES, ROUTES_URL, FIELD_MASK }
  from '../../functions/_lib/route-geometry.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* A database that remembers, so caching can be tested without a server. */
function fakeDb() {
  const rows = new Map();
  const usage = [];
  const stmt = (sql) => ({
    bind: (...args) => ({
      first: async () => {
        if (/FROM route_geometry_cache/.test(sql)) {
          const r = rows.get(args[0]);
          return r && r.status === 'OK' ? r : null;
        }
        return null;
      },
      run: async () => {
        if (/INSERT OR REPLACE INTO route_geometry_cache/.test(sql)) {
          rows.set(args[1], { fingerprint: args[1], polylines_json: args[5],
                              section_count: args[6], status: /ORDER_MISMATCH/.test(sql) ? 'ORDER_MISMATCH' : 'OK' });
        }
        if (/INSERT INTO route_geometry_usage/.test(sql)) {
          usage.push({ outcome: args[3], sections: args[4], requests: args[5], note: args[7] });
        }
        return {};
      },
      all: async () => ({ results: [] })
    })
  });
  return { prepare: stmt, _rows: rows, _usage: usage };
}

const ENV = { HSF_MAPS_API_KEY: 'test-key-not-real', HSF_MAPS_ENABLED: 'true' };
const at = (kind, lat, lng) => ({ kind, lat, lng });

/* A day with a reload in the middle of it — the shape that matters. */
const DAY = [
  at('BARN', 40.8000, -81.4000),
  at('STOP', 40.8100, -81.4100),
  at('STOP', 40.8200, -81.4200),
  at('RELOAD_BARN', 40.8000, -81.4000),
  at('STOP', 40.8300, -81.3900),
  at('BARN', 40.8000, -81.4000)
];

/* ======================================================================
   1. HOW THE DAY IS CUT INTO REQUESTS
   ====================================================================== */
console.log('\n== one request when it fits, ordered sections when it does not ==');
{
  eq('Essentials allows ten intermediate stops', MAX_INTERMEDIATES, 10);

  const one = sectionsFor(DAY);
  eq('a six-point day is a single request', one.length, 1);
  eq('  carrying every point', one[0].length, 6);

  /* Twelve intermediates is more than one request may hold. */
  const big = [at('BARN', 40.8, -81.4)];
  for (let i = 0; i < 14; i++) big.push(at('STOP', 40.8 + i / 100, -81.4 - i / 100));
  big.push(at('BARN', 40.8, -81.4));
  const many = sectionsFor(big);
  ok('a long day is split', many.length > 1, many.length);
  ok('  and no section asks for more than the provider allows',
     many.every((s) => s.length - 2 <= MAX_INTERMEDIATES),
     many.map((s) => s.length - 2));

  /* THE TWO THINGS SPLITTING MUST NOT DO. */
  const stitched = many.reduce((acc, sec, i) =>
    acc.concat(i === 0 ? sec : sec.slice(1)), []);
  eq('NOTHING IS DROPPED TO FIT A LIMIT', stitched.length, big.length);
  ok('AND NOTHING IS RE-ORDERED',
     stitched.every((p, i) => p.lat === big[i].lat && p.lng === big[i].lng));
  ok('  consecutive sections share their boundary point',
     many.slice(1).every((s, i) => s[0] === many[i][many[i].length - 1]));
}

console.log('\n== an answer in the wrong order is not an answer ==');
{
  const section = DAY.slice(0, 4);
  eq('three hops between four points', orderPreserved(section, 3), true);
  eq('fewer legs means stops were merged or skipped', orderPreserved(section, 2), false);
  eq('and so does none at all', orderPreserved(section, 0), false);
}

console.log('\n== the fingerprint covers shape, and only shape ==');
{
  const base = { planId: 'plan_x', routeVersion: 3, driverId: 'd1', waypoints: DAY };
  const a = await geometryFingerprint(base);
  const b = await geometryFingerprint({ ...base });
  eq('the same route fingerprints the same', a, b);

  const moved = DAY.slice();
  moved[3] = at('RELOAD', 40.8500, -81.3500);   // the reload moves across town
  const c = await geometryFingerprint({ ...base, waypoints: moved });
  ok('MOVING A RELOAD CHANGES IT', a !== c);

  const reordered = DAY.slice();
  [reordered[1], reordered[2]] = [reordered[2], reordered[1]];
  const d = await geometryFingerprint({ ...base, waypoints: reordered });
  ok('so does changing the stop order', a !== d);

  const otherDriver = await geometryFingerprint({ ...base, driverId: 'd2' });
  ok('and so does a different driver', a !== otherDriver);

  const newVersion = await geometryFingerprint({ ...base, routeVersion: 4 });
  ok('and a new route version', a !== newVersion);
}

/* ======================================================================
   2. THE REQUEST HSF ACTUALLY SENDS
   ====================================================================== */
console.log('\n== Google draws HSF’s plan, and never chooses it ==');
{
  const sent = [];
  const fetchImpl = async (url, opts) => {
    sent.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
    const n = JSON.parse(opts.body).intermediates.length + 1;
    return { ok: true, status: 200, json: async () => ({ routes: [{
      polyline: { encodedPolyline: 'a~l~Fjk~uOwHJy@P' },
      legs: Array.from({ length: n }, () => ({ distanceMeters: 1000 })) }] }) };
  };

  const db = fakeDb();
  const r = await routeGeometry(ENV, db, {
    planId: 'plan_a', routeVersion: 1, driverId: 'd1', date: '2026-09-05',
    waypoints: DAY, fetchImpl });

  eq('the geometry comes back', r.ok, true);
  eq('  as one request', r.requests, 1);
  eq('  and one polyline', r.polylines.length, 1);

  const req = sent[0];
  eq('it asks the Routes API', req.url, ROUTES_URL);
  ok('  with the server key, in a header', !!req.headers['X-Goog-Api-Key']);
  ok('  and asks only for what it needs', req.headers['X-Goog-FieldMask'].startsWith(FIELD_MASK));

  /* THE LINE THAT KEEPS HSF THE PLANNER. */
  eq('WAYPOINT OPTIMISATION IS OFF', req.body.optimizeWaypointOrder, false);
  eq('  and it is present, not merely absent',
     Object.prototype.hasOwnProperty.call(req.body, 'optimizeWaypointOrder'), true);

  /* THE ORDER THAT GOES IN IS HSF'S. */
  eq('the route starts at the barn', req.body.origin.location.latLng.latitude, DAY[0].lat);
  eq('and ends at the barn', req.body.destination.location.latLng.latitude,
     DAY[DAY.length - 1].lat);
  eq('with every point between them as an intermediate',
     req.body.intermediates.length, DAY.length - 2);
  for (let i = 0; i < req.body.intermediates.length; i++) {
    eq('  intermediate ' + (i + 1) + ' is HSF’s point ' + (i + 1),
       req.body.intermediates[i].location.latLng.latitude, DAY[i + 1].lat);
  }

  /* THE RELOAD IS ON THE ROAD ROUTE. */
  const reloadIdx = DAY.findIndex((w) => /RELOAD/.test(w.kind));
  eq('AND THE RELOAD IS ONE OF THEM',
     req.body.intermediates[reloadIdx - 1].location.latLng.latitude, DAY[reloadIdx].lat);

  eq('it asks for driving', req.body.travelMode, 'DRIVE');
  eq('  on the Essentials tier, not traffic-aware', req.body.routingPreference, 'TRAFFIC_UNAWARE');
}

console.log('\n== the same route is not paid for twice ==');
{
  let calls = 0;
  const fetchImpl = async (url, opts) => {
    calls += 1;
    const n = JSON.parse(opts.body).intermediates.length + 1;
    return { ok: true, status: 200, json: async () => ({ routes: [{
      polyline: { encodedPolyline: 'cached~poly' },
      legs: Array.from({ length: n }, () => ({})) }] }) };
  };
  const db = fakeDb();
  const args = { planId: 'plan_c', routeVersion: 2, driverId: 'd9', date: '2026-09-05',
                 waypoints: DAY, fetchImpl };

  const first = await routeGeometry(ENV, db, args);
  eq('the first look costs one request', calls, 1);
  eq('  and is not from cache', first.from_cache, false);

  const second = await routeGeometry(ENV, db, args);
  eq('SCROLLING BACK COSTS NOTHING', calls, 1);
  eq('  because it came from cache', second.from_cache, true);
  eq('  with the same geometry', second.polylines[0], first.polylines[0]);

  /* Moving the reload is a different day and must be fetched. */
  const moved = DAY.slice();
  moved[3] = at('RELOAD', 40.8600, -81.3300);
  await routeGeometry(ENV, db, { ...args, waypoints: moved });
  eq('MOVING THE RELOAD FETCHES A NEW ROUTE', calls, 2);

  const hits = db._usage.filter((u) => u.outcome === 'CACHE_HIT').length;
  const fetched = db._usage.filter((u) => u.outcome === 'FETCHED').length;
  eq('and the meter counted the hit', hits, 1);
  eq('and both fetches', fetched, 2);
  ok('the meter records no addresses',
     db._usage.every((u) => !u.note || !/\d+ [A-Z]/.test(String(u.note))), db._usage);
}

console.log('\n== a re-ordered answer is refused, not drawn ==');
{
  /* The provider returns fewer legs than hops — it merged or skipped stops. */
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({
    routes: [{ polyline: { encodedPolyline: 'tidier~but~wrong' },
               legs: [{}, {}] }] }) });
  const db = fakeDb();
  const r = await routeGeometry(ENV, db, {
    planId: 'plan_m', routeVersion: 1, driverId: 'd3', date: '2026-09-05',
    waypoints: DAY, fetchImpl });

  eq('THE GEOMETRY IS REFUSED', r.ok, false);
  eq('  and named', r.status, 'ORDER_MISMATCH');
  ok('  in words that say why it matters',
     /not the route the driver was given/.test(r.why), r.why);
  eq('  and nothing is handed back to draw', r.polylines.length, 0);
}

console.log('\n== every other failure is named, and none of them invents a line ==');
{
  const cases = [
    ['a provider error', async () => ({ ok: false, status: 429, text: async () => 'quota' }),
     'PROVIDER_ERROR'],
    ['an unreachable service', async () => { throw new Error('socket hang up'); }, 'UNREACHABLE'],
    ['no driveable route', async () => ({ ok: true, status: 200,
      json: async () => ({ routes: [] }) }), 'NO_GEOMETRY']
  ];
  for (const [label, fetchImpl, expected] of cases) {
    const r = await routeGeometry(ENV, fakeDb(), {
      planId: 'p', routeVersion: 1, driverId: 'd', date: '2026-09-05',
      waypoints: DAY, fetchImpl });
    eq(label + ' is named', r.status, expected);
    eq('  and draws nothing', r.polylines.length, 0);
    ok('  and says so in a sentence', typeof r.why === 'string' && r.why.length > 20, r.why);
  }

  const noKey = await routeGeometry({}, fakeDb(), {
    planId: 'p', routeVersion: 1, driverId: 'd', date: '2026-09-05', waypoints: DAY });
  eq('a machine with no road data says so', noKey.status, 'NOT_CONFIGURED');
  eq('  and draws nothing', noKey.polylines.length, 0);

  const noPin = await routeGeometry(ENV, fakeDb(), {
    planId: 'p', routeVersion: 1, driverId: 'd', date: '2026-09-05',
    waypoints: [at('BARN', 40.8, -81.4), { kind: 'STOP', lat: null, lng: null }] });
  eq('a stop nobody has found on a map stops the line', noPin.status, 'MISSING_LOCATION');
  ok('  and says which kind of problem it is',
     /never been found on a map/.test(noPin.why), noPin.why);
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
