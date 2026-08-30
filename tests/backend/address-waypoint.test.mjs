/* PASS 5.0H.35 — an address is a routable identity.

   This is the change that let HSF go road-aware on the Routes API ALONE. Routes
   resolves a plain address inside the routing request, so the separate — and
   separately billed — Geocoding API is never enabled and never called. One
   Google API, one SKU.

   What these tests protect is the agreement between two things that must never
   disagree: the waypoint we SEND to Google, and the key we CACHE the answer
   under. If they ever diverge, HSF pays twice for the same leg and can serve
   one customer's drive time for another's.

   No network.
     node tests/backend/address-waypoint.test.mjs */

import { matrixKeyFor, addressKey } from '../../functions/_lib/geo-provider.mjs';
import { buildMatrixRequest } from '../../functions/_lib/geo-adapter.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const PLACE = { place_id: 'ChIJ_barn', address: '4081 Timber Ridge Road, Ball Ground, GA' };
const GEO   = { latitude: 34.3387, longitude: -84.3776, address: '4081 Timber Ridge Road' };
const ADDR  = { address: '4081 Timber Ridge Road, Ball Ground, GA' };

/* --- precedence: an address is the WEAKEST identity, deliberately --------- */
eq('a place_id still outranks an address, so rows cached before this still match',
   matrixKeyFor(PLACE), 'place:ChIJ_barn');
eq('a verified lat/lng still outranks a typed string',
   matrixKeyFor(GEO), 'geo:34.33870,-84.37760');
eq('an address-only stop is routable instead of rejected',
   matrixKeyFor(ADDR), 'addr:' + addressKey(ADDR.address));
eq('a point with no identity at all is still refused', matrixKeyFor({}), null);
eq('whitespace is not an identity', matrixKeyFor({ address: '   ' }), null);
eq('an empty string is not an identity', matrixKeyFor({ address: '' }), null);

/* --- what we send matches what we cache under ---------------------------- */
const req = buildMatrixRequest([PLACE, GEO, ADDR], { mode: 'ROAD_NETWORK' });
eq('a place_id point is sent as a placeId', req.origins[0].waypoint.placeId, 'ChIJ_barn');
ok('a lat/lng point is sent as a latLng', !!req.origins[1].waypoint.location.latLng);
eq('an address point is sent as an address', req.origins[2].waypoint.address, ADDR.address);
eq('every point becomes exactly one origin', req.origins.length, 3);
eq('and exactly one destination', req.destinations.length, 3);

/* --- the cheap configuration is still what we ask for -------------------- */
eq('the default road mode stays on the Essentials SKU; Pro is opt-in only',
   req.routingPreference, 'TRAFFIC_UNAWARE');
eq('no departureTime on a time-independent request — sending one bills Pro for nothing',
   req.departureTime, undefined);

/* --- one house is one cache row ------------------------------------------ */
eq('two spellings of one house share a cache row rather than paying twice',
   matrixKeyFor({ address: '100 Main Street, Ball Ground, GA' }),
   matrixKeyFor({ address: '100 main st,  ball ground, ga' }));

/* --- billing is per ELEMENT: origins x destinations ---------------------- */
const four = buildMatrixRequest([ADDR, ADDR, ADDR, ADDR], {});
eq('a 4-point matrix is 16 billable elements, not 4 and not 12',
   four.origins.length * four.destinations.length, 16);
const nine = buildMatrixRequest(Array.from({ length: 9 }, () => ADDR), {});
eq('a 9-point day is 81 elements — the number that actually costs money',
   nine.origins.length * nine.destinations.length, 81);

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
