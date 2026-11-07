/* Pass 5.0H.3 — the Maps adapter is finished, and it is off.

   Every request in this file is served from a fixture. No key is used, no
   billing account exists, and `fetch` is never called with a real URL — the
   adapter takes an injectable fetch precisely so this can be true.

   The point of testing an off feature is that "turn it on" should be a
   configuration change against tested code, not a rewrite on the morning
   somebody needs it.

     node tests/backend/geo-adapter.test.mjs        (no server required) */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const geo = await import('../../functions/_lib/geo-adapter.mjs');

/* A fetch that fails the test if it is ever reached with the gate closed. */
let networkCalls = 0;
const forbiddenFetch = async () => { networkCalls++; throw new Error('NETWORK CALLED'); };

/* A database that records statements instead of running them. */
const fakeDb = {
  batched: [],
  prepare(sql) {
    /* `bind()` has to return the full statement interface — first/all/run —
       because that is what the real D1 binding does. A stub that only offered
       run() crashed inside the cache lookup and looked like an adapter bug. */
    const stmt = {
      sql,
      bind: () => stmt,
      first: async () => null,
      all: async () => ({ results: [] }),
      run: async () => ({ meta: { changes: 1 } })
    };
    return stmt;
  },
  async batch(sts) { this.batched.push(sts); return sts.map(() => ({ meta: { changes: 1 } })); }
};

/* ==========================================================================
   1. OFF IS OFF
   ========================================================================== */
console.log('\n== nothing happens without both switches ==');

eq('no key and no flag is NOT_CONFIGURED', geo.mapsMode({}).mode, 'NOT_CONFIGURED');
eq('a flag with no key is still NOT_CONFIGURED',
  geo.mapsMode({ HSF_MAPS_ENABLED: 'true' }).mode, 'NOT_CONFIGURED');
eq('a key with no flag is still NOT_CONFIGURED',
  geo.mapsMode({ HSF_MAPS_API_KEY: 'fake' }).mode, 'NOT_CONFIGURED');
eq('both together is LIVE',
  geo.mapsMode({ HSF_MAPS_API_KEY: 'fake', HSF_MAPS_ENABLED: 'true' }).mode, 'LIVE');

const offGeocode = await geo.geocodeAddress({}, fakeDb, '1 Elm St', { fetchImpl: forbiddenFetch });
eq('geocoding while off returns NOT_CONFIGURED', offGeocode.status, 'NOT_CONFIGURED');
eq('and did not call the provider', offGeocode.called_provider, false);

const offMatrix = await geo.computeTravelMatrix({}, fakeDb,
  [{ place_id: 'a' }, { place_id: 'b' }], { fetchImpl: forbiddenFetch });
eq('the matrix while off returns NOT_CONFIGURED', offMatrix.status, 'NOT_CONFIGURED');
eq('and did not call the provider', offMatrix.called_provider, false);
eq('no network call was made at all', networkCalls, 0);

const status = geo.mapsStatus({});
eq('the reported travel basis is ESTIMATED', status.travel_basis, 'ESTIMATED');
eq('HSF has enabled no billing', status.billing_enabled_by_hsf, false);
ok('and it says no request has ever been made',
  /No Maps request has ever been made/.test(status.note));

/* ==========================================================================
   2. THE LIVE PATH, AGAINST FIXTURES
   ========================================================================== */
console.log('\n== with both switches on, against a fixture provider ==');

const LIVE = { HSF_MAPS_API_KEY: 'fixture-key-not-real', HSF_MAPS_ENABLED: 'true' };

let lastUrl = null;
const fixtureGeocode = async (url) => {
  lastUrl = url;
  return { json: async () => ({
    status: 'OK',
    results: [{
      formatted_address: '1 Elm St, Springfield',
      place_id: 'place_elm',
      geometry: { location: { lat: 40.1, lng: -75.2 }, location_type: 'ROOFTOP' }
    }]
  }) };
};

const hit = await geo.geocodeAddress(LIVE, fakeDb, '1 Elm St', { fetchImpl: fixtureGeocode });
eq('a rooftop match is usable', hit.status, 'OK');
eq('with high confidence', hit.confidence, 'HIGH');
eq('and it did call the provider', hit.called_provider, true);
ok('the request went to the documented geocoding endpoint',
  String(lastUrl).indexOf(geo.GEOCODE_URL) === 0);

const ambiguous = await geo.geocodeAddress(LIVE, fakeDb, '1 Elm St', {
  fetchImpl: async () => ({ json: async () => ({
    status: 'OK',
    results: [
      { formatted_address: '1 Elm St, Springfield', place_id: 'a', geometry: { location: { lat: 1, lng: 2 }, location_type: 'ROOFTOP' } },
      { formatted_address: '1 Elm St, Shelbyville', place_id: 'b', geometry: { location: { lat: 3, lng: 4 }, location_type: 'ROOFTOP' } }
    ]
  }) })
});
eq('two plausible answers stay AMBIGUOUS', ambiguous.status, 'AMBIGUOUS');

const down = await geo.geocodeAddress(LIVE, fakeDb, '1 Elm St', {
  fetchImpl: async () => { throw new Error('connection reset'); }
});
eq('a provider that is down is an ERROR', down.status, 'ERROR');
ok('never a guessed pin', down.latitude === undefined);
ok('and it says what happened', /could not be reached/.test(down.reason));

/* ==========================================================================
   3. THE MATRIX REQUEST SHAPE
   ========================================================================== */
console.log('\n== the matrix request is the documented one ==');

const points = [
  { place_id: 'barn' },
  { latitude: 40.10001, longitude: -75.20001 },
  { place_id: 'house2' }
];
const req = geo.buildMatrixRequest(points, { departAt: '2026-08-15T13:00:00Z' });
eq('origins and destinations are the same set', req.origins.length, req.destinations.length);
eq('three points', req.origins.length, 3);
eq('driving', req.travelMode, 'DRIVE');
/* ESSENTIALS BY DEFAULT (5.0H.29/30).

   Google's own documentation puts TRAFFIC_AWARE and TRAFFIC_AWARE_OPTIMAL into
   the Pro SKU: half the free tier at double the price. The problem HSF actually
   has is geography — which customer is closer, and in what order — and real
   roads answer that. Paying Pro rates to answer it would be buying the
   expensive half of the wrong thing. */
eq('road network by default, which bills as Essentials',
   req.routingPreference, 'TRAFFIC_UNAWARE');
ok('a place id is sent as a place id', !!req.origins[0].waypoint.placeId);
ok('and coordinates as coordinates', !!req.origins[1].waypoint.location.latLng);
/* TRAFFIC_UNAWARE is time-independent. Sending a departure time would ask
   Google for four identical matrices across a Saturday and be billed for all
   four. */
ok('and NO departure time, because the answer does not depend on one',
   !req.departureTime);

const proReq = geo.buildMatrixRequest(points, { departAt: '2026-08-15T13:00:00Z', mode: 'TRAFFIC' });
eq('traffic mode is still available when asked for', proReq.routingPreference, 'TRAFFIC_AWARE');
ok('and it does carry a departure time, because traffic depends on one',
   !!proReq.departureTime);
eq('the road-network mode is billed as ESSENTIALS', geo.ROAD_MODES.ROAD_NETWORK.sku, 'ESSENTIALS');
eq('and traffic as PRO', geo.ROAD_MODES.TRAFFIC.sku, 'PRO');
eq('road-network data is cached once, not per hour',
   geo.bucketForMode('ROAD_NETWORK', '2026-08-15T13:00:00Z'),
   geo.bucketForMode('ROAD_NETWORK', '2026-08-15T20:00:00Z'));
ok('traffic data is cached per hour',
   geo.bucketForMode('TRAFFIC', '2026-08-15T13:00:00Z') !==
   geo.bucketForMode('TRAFFIC', '2026-08-15T20:00:00Z'));

/* ==========================================================================
   4. A PARTLY-REAL MATRIX FAILS CLOSED
   ========================================================================== */
console.log('\n== half real and half guessed is refused ==');

const partialFetch = async () => ({ json: async () => ([
  { originIndex: 0, destinationIndex: 1, condition: 'ROUTE_EXISTS', duration: '300s', distanceMeters: 4000 },
  { originIndex: 1, destinationIndex: 0, condition: 'ROUTE_EXISTS', duration: '320s', distanceMeters: 4100 },
  { originIndex: 0, destinationIndex: 2, condition: 'ROUTE_NOT_FOUND' }
]) });

const partial = await geo.computeTravelMatrix(LIVE, fakeDb, points, { fetchImpl: partialFetch });
eq('an incomplete matrix is refused', partial.ok, false);
eq('and named INCOMPLETE', partial.status, 'INCOMPLETE');
eq('it falls back to estimates rather than mixing', partial.falls_back_to, 'ESTIMATED');
ok('and says how much was missing', partial.needed > partial.have,
  { have: partial.have, needed: partial.needed });
/* maps-cost-1: a refused matrix still KEEPS what Google sold. The two good legs and the "no road"
   answer are cached, so the next plan does not buy them again; the plan itself still falls back. */
eq('what Google did answer is kept, in one write', fakeDb.batched.length, 1);
ok('two good legs and the unroutable one', (fakeDb.batched[0] || []).length === 3, (fakeDb.batched[0] || []).length);
eq('and the answer says how many legs were kept', partial.kept_legs, 2);
eq('and how many have no road', partial.unroutable_legs, 1);

/* A complete one is accepted. */
const two = [{ place_id: 'a' }, { place_id: 'b' }];
const completeFetch = async () => ({ json: async () => ([
  { originIndex: 0, destinationIndex: 1, condition: 'ROUTE_EXISTS', duration: '300s', distanceMeters: 4000 },
  { originIndex: 1, destinationIndex: 0, condition: 'ROUTE_EXISTS', duration: '360s', distanceMeters: 4200 }
]) });
const complete = await geo.computeTravelMatrix(LIVE, fakeDb, two, { fetchImpl: completeFetch });
eq('a complete matrix is accepted', complete.ok, true);
eq('and reports real road data', complete.basis, 'REAL_ROAD_DATA');
eq('reading back in minutes', complete.matrix.minutes(0, 1), 5);
eq('zero to itself', complete.matrix.minutes(1, 1), 0);
ok('and the legs were cached', fakeDb.batched.length === 2);

/* A stop with no verified location cannot be in a real matrix at all. */
const unlocated = await geo.computeTravelMatrix(LIVE, fakeDb,
  [{ place_id: 'a' }, { customer: 'nobody' }], { fetchImpl: completeFetch });
eq('an unverified stop stops the matrix before any call', unlocated.status, 'INCOMPLETE');
eq('without calling the provider', unlocated.called_provider, false);

/* ==========================================================================
   5. NO SECOND OPTIMIZER, AND NO SECRET IN THE SOURCE
   ========================================================================== */
console.log('\n== the vendored solver stays authoritative ==');

const src = read('functions/_lib/geo-adapter.mjs');
ok('Route Optimization is not used', !/routeoptimization\.googleapis\.com/i.test(src));
ok('and the file says why', /Route Optimization is deliberately NOT here/.test(src));
ok('no API key is embedded', !/AIza[0-9A-Za-z_-]{20,}/.test(src));
ok('the key restrictions are written down', /APPLICATION RESTRICTION: \*\*IP addresses\*\*/.test(src));
ok('including that a referrer restriction would be wrong here',
  /referrer-restricted key is a key/.test(src));
ok('and that it is stored as a Pages secret', /wrangler pages secret put HSF_MAPS_API_KEY/.test(src));

/* ==========================================================================
   6. WHAT THE OWNER STILL HAS TO DO
   ========================================================================== */
console.log('\n== the blockers are named, not hinted at ==');

const readiness = geo.readinessSummary({});
eq('road-aware routing is OFF', readiness.road_aware_routing, 'OFF');
eq('and the Operator sees the honest label', readiness.what_the_operator_sees,
  'CAPACITY DRAFT — MANUAL STOP ORDER REQUIRED');
ok('five owner actions are listed', readiness.owner_actions_still_required.length === 5,
  readiness.owner_actions_still_required);
for (const needle of ['barn', 'truck', 'capacit', 'insurance', 'budget']) {
  ok('the list mentions ' + needle,
    readiness.owner_actions_still_required.some((a) => a.toLowerCase().indexOf(needle) !== -1));
}
eq('and with it on, nothing is left to ask for',
  geo.readinessSummary({ HSF_MAPS_API_KEY: 'k', HSF_MAPS_ENABLED: 'true' })
    .owner_actions_still_required.length, 0);

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
