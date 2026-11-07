/* THE SERVER-SIDE MAPS ADAPTER — complete, tested, and switched off.

   `geo-provider.mjs` holds the CONTRACT: cache keys, response interpretation,
   fail-closed rules. This file is the part that would actually talk to Google,
   and it is finished so that turning it on is a configuration change against
   tested code rather than a rewrite on the morning somebody needs it.

   IT IS OFF. Every entry point checks `HSF_MAPS_ENABLED` and a key, and returns
   NOT_CONFIGURED without touching the network when either is missing. No key
   has been created, no billing account exists, and no production Maps request
   has ever been made by this system.

   Endpoints it would use — read, but not called:
     Geocoding    https://developers.google.com/maps/documentation/geocoding/overview
     Route Matrix https://developers.google.com/maps/documentation/routes/compute-route-matrix-over
     Billing      https://developers.google.com/maps/documentation/routes/usage-and-billing

   Google Route Optimization is deliberately NOT here. The vendored hsf-dispatch
   solver stays authoritative; a second optimizer would mean two answers to
   "who carries what" and no way to tell which one the day was run on.

   ------------------------------------------------------------------------
   KEY RESTRICTIONS THE OWNER MUST APPLY BEFORE ENABLING (documented, not done)
   ------------------------------------------------------------------------
   1. Create the key in its own Google Cloud project, used for nothing else, so
      a mistake is bounded by that project's budget.
   2. APPLICATION RESTRICTION: **IP addresses**, not HTTP referrers. This key is
      used only from Cloudflare Workers. A referrer-restricted key is a key
      anybody can lift out of a browser — and this key is never in a browser.
   3. API RESTRICTION: Geocoding API and Routes API only. Nothing else.
   4. Store it as a Pages SECRET:
        npx wrangler pages secret put HSF_MAPS_API_KEY --project-name=sop
      Never in wrangler.toml, never in a deliverable, never in a screenshot.
   5. Set a billing budget with an alert well below what HSF could ever need —
      a few dollars a month is generous for a few hundred stops.
   6. Turn it on with HSF_MAPS_ENABLED=true, and only after a day of running the
      matrix in SHADOW mode where its answers are recorded and compared but the
      plan still uses estimates.

   Until every one of those is true, this file does nothing. */
/* KEY MODEL, AS IT ACTUALLY IS (updated 5.0H.49C — the checklist above is the
   original plan and parts of it were superseded):
   - HSF_MAPS_API_KEY  server key, restricted to the Routes API only. No
     application restriction: Cloudflare Pages Functions have no stable egress
     address to pin it to. Never sent to a browser.
   - HSF_MAPS_BROWSER_KEY  a separate key, restricted to the Maps JavaScript
     API and to https://sop-20i.pages.dev/* by referrer. Delivered to the
     browser by design; its protection is the referrer restriction.
   - The Geocoding API is NOT enabled and geocodeAddress() below is not on any
     production path: Compute Routes resolves addresses itself and returns each
     leg's coordinates (see _lib/route-geometry.mjs). The function is kept
     because tests/backend/geo-adapter.test.mjs pins its contract. */


import {
  interpretGeocodeResponse, interpretMatrixElement, addressKey, matrixKeyFor,
  departureBucket, cachedGeocode, storeGeocode, buildRealMatrix, cachedMatrixLeg, gpsPoint
} from './geo-provider.mjs';
import { newId, nowIso } from './db.mjs';

export const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';
export const MATRIX_URL =
  'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix';

/* The single gate. Two independent switches on purpose: a key present by
   accident is not enough, and the flag on its own cannot spend money. */
export function mapsMode(env) {
  const hasKey = !!(env && env.HSF_MAPS_API_KEY);
  const enabled = String((env && env.HSF_MAPS_ENABLED) || '').toLowerCase() === 'true';
  if (!hasKey && !enabled) return { mode: 'NOT_CONFIGURED', reason: 'No key and not enabled.' };
  if (!hasKey) return { mode: 'NOT_CONFIGURED', reason: 'Enabled, but no HSF_MAPS_API_KEY secret is set.' };
  if (!enabled) return { mode: 'NOT_CONFIGURED', reason: 'A key is present but HSF_MAPS_ENABLED is not true.' };
  return { mode: 'LIVE', reason: 'Key present and enabled.' };
}

export function mapsStatus(env) {
  const m = mapsMode(env);
  return {
    ...m,
    travel_basis: m.mode === 'LIVE' ? 'REAL_ROAD_DATA' : 'ESTIMATED',
    billing_enabled_by_hsf: false,
    key_present: !!(env && env.HSF_MAPS_API_KEY),
    flag_on: String((env && env.HSF_MAPS_ENABLED) || '').toLowerCase() === 'true',
    note: m.mode === 'LIVE'
      ? 'Real road data is in use. Every leg must be current or the plan falls back to estimates.'
      : 'No Maps request has ever been made. Stop order is not road-aware, and the ' +
        'Operator screen says CAPACITY DRAFT — MANUAL STOP ORDER REQUIRED.'
  };
}

/* ---------------------------------------------------------------------------
   GEOCODING
   ---------------------------------------------------------------------------
   `fetchImpl` is injectable so the whole path can be tested against fixtures
   with no network at all — which is how the tests for this run. */
export async function geocodeAddress(env, db, address, { fetchImpl } = {}) {
  const gate = mapsMode(env);
  if (gate.mode !== 'LIVE') {
    return { status: 'NOT_CONFIGURED', reason: gate.reason, called_provider: false };
  }
  if (!String(address || '').trim()) {
    return { status: 'NOT_FOUND', reason: 'No address to look up', called_provider: false };
  }

  const cached = await cachedGeocode(db, address);
  if (cached && cached.status === 'OK') {
    return {
      status: 'OK', from_cache: true, called_provider: false,
      latitude: cached.latitude, longitude: cached.longitude,
      place_id: cached.place_id, formatted: cached.formatted,
      confidence: cached.confidence
    };
  }

  const doFetch = fetchImpl || fetch;
  const url = GEOCODE_URL + '?address=' + encodeURIComponent(address) +
    '&key=' + encodeURIComponent(env.HSF_MAPS_API_KEY);

  let body = null;
  try {
    const res = await doFetch(url, { method: 'GET' });
    body = await res.json();
  } catch (err) {
    /* A provider that is down must never turn into a guessed pin. */
    return { status: 'ERROR', called_provider: true,
      reason: 'The address service could not be reached: ' + String((err && err.message) || err) };
  }

  const result = interpretGeocodeResponse(body);
  if (result.status === 'OK') {
    await storeGeocode(db, { address, result, provider: 'GOOGLE' });
  }
  return { ...result, called_provider: true, from_cache: false };
}

/* ---------------------------------------------------------------------------
   TRAVEL MATRIX
   --------------------------------------------------------------------------- */
/* TWO LEVELS OF ROAD DATA, AND THEY COST DIFFERENT MONEY.

   ROAD_NETWORK — `TRAFFIC_UNAWARE`, billed as Compute Route Matrix
   **Essentials**: 10,000 free elements a month, then $5/1,000. Real roads, real
   distances, real durations. This is what removes Harlan's manual sorting, and
   for HSF's size it is expected to cost nothing at all.

   TRAFFIC — `TRAFFIC_AWARE`, billed as **Pro**: half the free tier at double
   the price. Google's own documentation is explicit that TRAFFIC_AWARE and
   TRAFFIC_AWARE_OPTIMAL are what move a request into Pro.

   The default is ROAD_NETWORK on purpose. Geography is the problem HSF actually
   has; traffic is a refinement, and paying Pro rates to answer "which customer
   is closer" would be buying the expensive half of the wrong thing.

   AND: TRAFFIC_UNAWARE IS TIME-INDEPENDENT. Asking for it at four departure
   times returns four identical matrices and bills four times. So the road
   matrix is fetched ONCE and reused at every hour — see `bucketForMode`. */
export const ROAD_MODES = {
  ROAD_NETWORK: { routingPreference: 'TRAFFIC_UNAWARE', sku: 'ESSENTIALS', timeDependent: false },
  TRAFFIC: { routingPreference: 'TRAFFIC_AWARE', sku: 'PRO', timeDependent: true }
};

/* Google refuses more than this, and so should we — before spending a call. */
export const MAX_MATRIX_ELEMENTS = 625;

export function bucketForMode(mode, departAt) {
  const m = ROAD_MODES[mode] || ROAD_MODES.ROAD_NETWORK;
  /* One shared bucket for time-independent data: the same answer at 8am and
     4pm should be stored, and paid for, once. */
  return m.timeDependent ? departureBucket(departAt || Date.now()) : 'ROAD';
}

function asWaypoint(p) {
  if (p.place_id) return { waypoint: { placeId: p.place_id } };
  if (typeof p.latitude === 'number' && typeof p.longitude === 'number') {
    return { waypoint: { location: { latLng: { latitude: p.latitude, longitude: p.longitude } } } };
  }
  /* Same precedence as matrixKeyFor, so what we send and what we cache under
     can never disagree about which stop this is. */
  return { waypoint: { address: String(p.address || '') } };
}

/* ONE RECTANGLE: these origins to these destinations (maps-cost-1). Google bills origins x
   destinations, so a request is shaped to exactly the legs that are missing. */
export function buildRectRequest(origins, destinations, { departAt, mode = 'ROAD_NETWORK' } = {}) {
  const m = ROAD_MODES[mode] || ROAD_MODES.ROAD_NETWORK;
  return {
    origins: origins.map(asWaypoint),
    destinations: destinations.map(asWaypoint),
    travelMode: 'DRIVE',
    routingPreference: m.routingPreference,
    /* A departure time is only meaningful — and only worth being billed for —
       when the answer actually depends on it. */
    ...(m.timeDependent && departAt ? { departureTime: new Date(departAt).toISOString() } : {})
  };
}

export function buildMatrixRequest(points, opts = {}) {
  return buildRectRequest(points, points, opts);
}

/* ONE PLACE, ONE KEY (maps-cost-1). The plan asked for a customer by the TYPED ADDRESS and the
   rolling repair asked for the same house by its map pin, so the two never shared a cached leg and
   every mid-day repair bought again what the morning plan had bought. Every caller now names a
   customer the same way: the typed address (what the cache already holds from every plan since
   September), and the pin only when there is no address at all. A truck is gpsPoint (a ~100 m
   cell, origin only). The barn is homeBasePoint() itself, never rebuilt field by field. */
export { gpsPoint };
export function orderMatrixPoint(o) {
  const address = String((o && o.address) || '').trim();
  if (address) return { address };
  const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const lat = num(o && o.geocode_lat), lng = num(o && o.geocode_lng);
  /* (0, 0) is a NULL read as a number, not a house (rolling-reload-time-1). */
  if (lat !== null && lng !== null && !(lat === 0 && lng === 0)) return { latitude: lat, longitude: lng };
  return { address: '' };
}

/* ONE READ FOR THE WHOLE MATRIX (plan-cpu-1). This read every leg with its own awaited query: 182 D1 round
   trips for production's 10/25 (13 customers and the barn) on every open of the plan. The same rows, with the
   same unexpired rule cachedMatrixLeg applies, come back in one query; a day with more distinct points than one
   statement may bind keeps the leg-by-leg read. */
const MATRIX_READ_MAX_KEYS = 45;

async function cachedLegsAtOnce(db, keys, bucket, provider) {
  const distinct = [...new Set(keys)];
  if (distinct.length > MATRIX_READ_MAX_KEYS) return null;
  const marks = distinct.map(() => '?').join(',');
  const stmt = db.prepare(
    `SELECT origin_key, dest_key, status, duration_seconds, distance_meters FROM travel_matrix_cache
      WHERE departure_bucket = ? AND provider = ? AND (expires_at IS NULL OR expires_at > ?)
        AND origin_key IN (${marks}) AND dest_key IN (${marks})`
  ).bind(bucket, provider, new Date().toISOString(), ...distinct, ...distinct);
  /* A test double that only answers .first() keeps the leg-by-leg read. */
  if (!stmt || typeof stmt.all !== 'function') return null;
  const { results = [] } = await stmt.all();
  const byPair = new Map();
  for (const r of results) byPair.set(r.origin_key + '\u0000' + r.dest_key, r);
  return byPair;
}

const pairKey = (o, d) => o + '\u0000' + d;

/* Every leg on file between these distinct keys, unexpired, whatever its status: an UNROUTABLE
   answer is an answer HSF already paid for, and asking again within its expiry buys it again.
   `wanted` is the key pairs to look up when the one-query read cannot be used. */
async function knownLegs(db, keyPoints, keys, wanted, bucket, provider) {
  const byPair = await cachedLegsAtOnce(db, keys, bucket, provider);
  if (byPair) return byPair;
  const out = new Map();
  for (const [a, b] of wanted) {
    const row = await cachedMatrixLeg(db, { origin: keyPoints[a], dest: keyPoints[b], bucket, provider });
    if (row) out.set(pairKey(keys[a], keys[b]), row);
  }
  return out;
}

/* Every leg already on file for this point set, unexpired. Returned so a plan
   that has not changed never spends a second call: the cheapest Google request
   is the one nobody makes. */
export async function cachedMatrixFor(db, points, bucket, provider = 'GOOGLE') {
  const keys = points.map(matrixKeyFor);
  if (keys.some((k) => !k)) return { ok: false, reason: 'A point has no routable identity' };
  const wanted = [];
  for (let i = 0; i < points.length; i++) for (let j = 0; j < points.length; j++) if (i !== j) wanted.push([i, j]);
  const known = await knownLegs(db, points, keys, wanted, bucket, provider);
  const legs = [];
  for (const [i, j] of wanted) {
    const row = keys[i] === keys[j] ? { status: 'OK', duration_seconds: 0, distance_meters: 0 }
      : known.get(pairKey(keys[i], keys[j]));
    if (!row) return { ok: false, reason: 'Not every leg is cached' };
    legs.push({ from: i, to: j, status: row.status || 'OK',
                duration_seconds: row.duration_seconds, distance_meters: row.distance_meters });
  }
  return buildRealMatrix(legs, { count: points.length });
}

/* IN-FLIGHT REQUESTS, PER ISOLATE.

   A retry loop or two screens asking for the same Saturday at once should not
   become two identical billable matrices. Keyed by the exact point set and
   mode, so genuinely different plans still go through. */
const inFlight = new Map();

export function matrixFingerprint(points, mode, bucket, originsOnly = null) {
  return mode + '|' + bucket + '|' + points.map(matrixKeyFor).join('>') +
    (originsOnly && originsOnly.size ? '|o:' + [...originsOnly].sort((a, b) => a - b).join(',') : '');
}

/* ---------------------------------------------------------------------------
   WHAT THE MATRIX COSTS, MEASURED (maps-cost-1, 2026-11-07)
   ---------------------------------------------------------------------------
   Google's $25 budget alert hit 100% on 11/6. Almost all of it was Compute Route Matrix
   Essentials: 10,000 free elements a month, then $5 per 1,000. Every request is written to
   travel_matrix_usage with the screen that asked, how many legs it needed, how many came from the
   cache and how many elements Google billed. NO ADDRESSES: a usage log is not a list of where
   customers live.

   THE CEILING. Like route-geometry's: past this many billed elements in a calendar month (UTC),
   HSF stops buying and plans from what it already has (roads on file first, then the estimate),
   says so on the plan, and never breaks the plan. 40,000 (maps analysis 11/7): with 8-9 weekend
   delivery days a month, November and December use about 13,000-25,000 elements even after this
   fix, and a cap near the $25 budget would trip mid-December and plan arrival windows from flat
   12-15 minute guesses. 40,000 is about $150 in the worst month; it exists to stop a loop, not to
   ration ordinary planning. HSF_MATRIX_MONTHLY_ELEMENTS overrides it (a number, no code deploy).
   The meter only knows what it has recorded: the month it ships, Google's own count is higher
   than this table's. */
export const MATRIX_MONTHLY_ELEMENT_CEILING = 40000;

export function matrixCeiling(env) {
  const v = Number(env && env.HSF_MATRIX_MONTHLY_ELEMENTS);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : MATRIX_MONTHLY_ELEMENT_CEILING;
}

function monthStartIso(now = new Date()) {
  const m = new Date(now); m.setUTCDate(1); m.setUTCHours(0, 0, 0, 0);
  return m.toISOString();
}

export async function matrixElementsThisMonth(db, now = new Date()) {
  try {
    const row = await db.prepare(
      `SELECT COALESCE(SUM(elements_billed), 0) AS n FROM travel_matrix_usage WHERE created_at >= ?`
    ).bind(monthStartIso(now)).first();
    return row ? Number(row.n) || 0 : 0;
  } catch { return 0; }
}

async function recordMatrixUsage(db, u) {
  try {
    await db.prepare(
      `INSERT INTO travel_matrix_usage
         (id, screen, delivery_date, outcome, points, elements_needed, elements_cached,
          elements_billed, requests_made, http_status, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(newId('mxu'), String(u.screen || 'unknown').slice(0, 40), u.date || null, u.outcome,
           u.points || 0, u.needed || 0, u.cached || 0, u.billed || 0, u.requests || 0,
           u.http || null, u.note ? String(u.note).slice(0, 200) : null, nowIso()).run();
  } catch { /* the meter must never break a plan */ }
}

/** What the travel matrix has cost since `sinceIso`, by screen and outcome. */
export async function matrixUsage(db, sinceIso = monthStartIso(), env = null) {
  const { results = [] } = await db.prepare(
    `SELECT screen, outcome, COUNT(*) AS calls, SUM(elements_billed) AS billed,
            SUM(elements_needed) AS needed, SUM(elements_cached) AS cached, SUM(requests_made) AS requests
       FROM travel_matrix_usage WHERE created_at >= ? GROUP BY screen, outcome`
  ).bind(sinceIso).all().catch(() => ({ results: [] }));
  const by_screen = {};
  let billed = 0, needed = 0, cached = 0, calls = 0;
  for (const r of results) {
    const s = by_screen[r.screen] || (by_screen[r.screen] = { calls: 0, elements_billed: 0, outcomes: {} });
    s.calls += Number(r.calls || 0);
    s.elements_billed += Number(r.billed || 0);
    s.outcomes[r.outcome] = Number(r.calls || 0);
    billed += Number(r.billed || 0); needed += Number(r.needed || 0);
    cached += Number(r.cached || 0); calls += Number(r.calls || 0);
  }
  const ceiling = matrixCeiling(env);
  return {
    since: sinceIso, calls, elements_billed: billed, elements_needed: needed, elements_cached: cached,
    cache_share: needed ? Math.round((cached / needed) * 100) : null,
    ceiling, over_ceiling: billed >= ceiling,
    /* Google's own price, so the figure is dollars and not a unit nobody reads. */
    estimated_dollars: Math.round(Math.max(0, billed - 10000) * 5) / 1000,
    by_screen
  };
}

/* ---------------------------------------------------------------------------
   WHICH LEGS TO BUY
   ---------------------------------------------------------------------------
   Before maps-cost-1 one missing leg bought the whole N x N grid again: a new order on a
   seventeen-stop Saturday was 324 elements to learn 34 legs. Now the missing legs are grouped by
   origin (every origin whose missing destinations are the same set shares one request), so a new
   point is two rectangles, the new point to everybody and everybody to the new point, and a
   refreshed leg is one element. A few groups are merged when there would be more than
   MAX_MATRIX_REQUESTS, choosing the merge that adds the fewest elements. Each request then fits
   Google's own limits: 625 elements, and 50 origins plus destinations given as addresses. */
const MAX_MATRIX_REQUESTS = 8;
export const MAX_REQUEST_WAYPOINTS = 50;

export function planMatrixPurchase(missing) {
  const want = new Set(missing.map(([o, d]) => o + ',' + d));
  const rows = new Map();                      /* origin -> Set(dest) */
  for (const [o, d] of missing) {
    if (!rows.has(o)) rows.set(o, new Set());
    rows.get(o).add(d);
  }
  const byDests = new Map();
  for (const [o, ds] of rows) {
    const dests = [...ds].sort((a, b) => a - b);
    const k = dests.join(',');
    if (!byDests.has(k)) byDests.set(k, { origins: [], dests });
    byDests.get(k).origins.push(o);
  }
  let groups = [...byDests.values()];
  const cost = (g) => g.origins.length * g.dests.length;
  /* What a rectangle would buy that nobody needs. A point to itself is billed and worthless, but
     one request for a fresh day (every leg missing) beats one request per stop, so a merge that
     wastes only the diagonal is always taken; that is the old N x N for a day with nothing on file. */
  const waste = (origins, dests) => {
    let w = 0;
    for (const o of origins) for (const d of dests) if (o !== d && !want.has(o + ',' + d)) w++;
    return w;
  };
  const union = (a, b) => ({
    origins: [...new Set([...a.origins, ...b.origins])].sort((x, y) => x - y),
    dests: [...new Set([...a.dests, ...b.dests])].sort((x, y) => x - y)
  });
  for (let merged = true; merged && groups.length > 1;) {
    merged = false;
    for (let a = 0; a < groups.length && !merged; a++) {
      for (let b = a + 1; b < groups.length && !merged; b++) {
        const u = union(groups[a], groups[b]);
        if (waste(u.origins, u.dests) === 0) {
          groups = groups.filter((_, i) => i !== a && i !== b).concat([u]);
          merged = true;
        }
      }
    }
  }
  while (groups.length > MAX_MATRIX_REQUESTS) {
    let best = null;
    for (let a = 0; a < groups.length; a++) {
      for (let b = a + 1; b < groups.length; b++) {
        const u = union(groups[a], groups[b]);
        const extra = cost(u) - cost(groups[a]) - cost(groups[b]);
        if (!best || extra < best.extra) best = { a, b, extra, merged: u };
      }
    }
    groups = groups.filter((_, i) => i !== best.a && i !== best.b).concat([best.merged]);
  }
  /* Google's limits per request. */
  const out = [];
  for (const g of groups) {
    const destChunk = Math.min(g.dests.length, Math.floor(MAX_REQUEST_WAYPOINTS / 2));
    for (let di = 0; di < g.dests.length; di += destChunk) {
      const dests = g.dests.slice(di, di + destChunk);
      const originChunk = Math.max(1, Math.min(Math.floor(MAX_MATRIX_ELEMENTS / dests.length),
        MAX_REQUEST_WAYPOINTS - dests.length));
      for (let oi = 0; oi < g.origins.length; oi += originChunk) {
        out.push({ origins: g.origins.slice(oi, oi + originChunk), dests });
      }
    }
  }
  return out;
}

/* A MATRIX FROM WHAT HSF ALREADY HAS, labelled ESTIMATED (maps-cost-1). Used only past the monthly
   ceiling: a leg on file is real road time, a leg whose reverse is on file uses that, and anything
   else is the estimator's own flat guess (15 minutes to or from the barn at index 0, 12 between
   stops; adapter.mjs estimateMatrix). It never claims to be road data, so the plan says CAPACITY
   DRAFT and asks for the stop order to be read, as it does when Google is down. */
function cachedOrEstimatedMatrix(count, legAt) {
  let real = 0, estimated = 0;
  const mins = [], miles = [];
  for (let i = 0; i < count; i++) {
    mins.push(new Array(count).fill(0)); miles.push(new Array(count).fill(0));
    for (let j = 0; j < count; j++) {
      if (i === j) continue;
      const row = legAt(i, j) || legAt(j, i);
      if (row) {
        real++;
        mins[i][j] = row.duration_seconds / 60;
        miles[i][j] = row.distance_meters !== null && row.distance_meters !== undefined
          ? row.distance_meters / 1609.344 : mins[i][j] / 2.2;
      } else {
        estimated++;
        mins[i][j] = (i === 0 || j === 0) ? 15 : 12;
        miles[i][j] = mins[i][j] * (34 / 60);
      }
    }
  }
  return {
    size: count, providerName: 'cached road data and estimates', trafficAware: false,
    buckets: [8 * 60], degraded: true, basis: 'ESTIMATED',
    legs_from_cache: real, legs_estimated: estimated,
    minutes: (a, b) => (a === b ? 0 : mins[a][b]),
    miles: (a, b) => (a === b ? 0 : miles[a][b]),
    peakSpread: () => 1.0
  };
}

function nextMonthWords(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return d.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' }) + ' 1';
}

/**
 * The road matrix for `points`, buying only what is not already on file.
 *
 * opts:
 *   mode, departAt, force, fetchImpl, syntheticRoad   as before
 *   originsOnly  indices of points that are only ever STARTS (a truck's position): no leg into one
 *                is needed or bought, and the matrix answers null for it
 *   screen       who asked, for the meter ('plan', 'rolling', 'rolling-auto', 'distance', ...)
 *   date         the delivery date, for the meter
 */
export async function computeTravelMatrix(env, db, points, opts = {}) {
  const { departAt, fetchImpl, mode = 'ROAD_NETWORK', force = false } = opts;
  const screen = opts.screen || 'unknown';
  const date = opts.date || null;
  /* A ROAD-AWARE DAY, WITHOUT GOOGLE, FOR TESTS ONLY (5.0H.48).
   *
   * Visual review was silently only ever exercising the DEGRADED path. A local
   * machine has no Maps secret, so every screenshot came back covered in
   * "no road data" and "MANUAL STOP ORDER REQUIRED" warnings — and a human
   * reviewing those screenshots would reasonably conclude production routing
   * was broken. It is not: production has the key, the flag and cached Google
   * legs. The screenshots were showing a fallback nobody had asked to see.
   *
   * So tests can ask for a deterministic synthetic road matrix instead. It is
   * gated on HSF_TEST_CONTROLS, which production reports as false and which the
   * deployed-config check asserts — the same gate every other test affordance
   * sits behind. It never calls a provider and never spends a cent.
   *
   * It is NOT a substitute for the real thing: the durations are made up from
   * coordinates. Its only job is to let visual QA see the normal Saturday
   * rather than the broken one.
   *
   * ASKED FOR PER REQUEST, never per environment. The first version was an env
   * flag, which quietly switched EVERY local suite to road-aware timings and
   * broke twenty-three assertions in four files that had every right to expect
   * the estimated path. A fixture that changes what other tests measure is not
   * a fixture, it is a global. The visual suite passes a header; nothing else
   * is affected. */
  if (String((env && env.HSF_TEST_CONTROLS) || '') === '1' && opts.syntheticRoad) {
    return syntheticRoadMatrix(points);
  }

  const gate = mapsMode(env);
  if (gate.mode !== 'LIVE') {
    return { ok: false, status: 'NOT_CONFIGURED', reason: gate.reason, called_provider: false };
  }
  if (!Array.isArray(points) || points.length < 2) {
    return { ok: false, status: 'ERROR', reason: 'A matrix needs at least two points', called_provider: false };
  }
  for (const p of points) {
    if (!matrixKeyFor(p)) {
      return { ok: false, status: 'INCOMPLETE', called_provider: false,
        reason: 'At least one stop has no verified location yet, so no real matrix can be built.' };
    }
  }
  const n = points.length;
  const originsOnly = new Set((Array.isArray(opts.originsOnly) ? opts.originsOnly : [])
    .map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < n));
  const needs = (i, j) => i !== j && !originsOnly.has(j);

  /* A CEILING BEFORE A BILL. Google refuses more than 625 elements anyway; the
     point of checking first is that HSF finds out from its own code, for free,
     instead of from a rejected paid request. 625 elements is a 24-point day —
     comfortably past anything HSF has ever run. (A truck is only an origin, so its
     column does not count.) */
  const elementCount = n * (n - originsOnly.size);
  if (elementCount > MAX_MATRIX_ELEMENTS) {
    return { ok: false, status: 'TOO_LARGE', called_provider: false, elements: elementCount,
      reason: 'That day has ' + n + ' stops (' + elementCount + ' elements), past the ' +
        MAX_MATRIX_ELEMENTS + ' Google allows in one request. Split the day.' };
  }

  const bucket = bucketForMode(mode, departAt);
  const fingerprint = matrixFingerprint(points, mode, bucket, originsOnly);

  /* ONE KEY, ONE PLACE. Two stops at one address (a Senior's three deliveries) are one place:
     their legs are bought once and the leg between them is zero. */
  const keys = points.map(matrixKeyFor);
  const keyIds = [], keyPoints = [], idOfKey = new Map();
  points.forEach((p, i) => {
    if (!idOfKey.has(keys[i])) { idOfKey.set(keys[i], keyPoints.length); keyPoints.push(p); }
    keyIds.push(idOfKey.get(keys[i]));
  });
  const distinctKeys = keyPoints.map(matrixKeyFor);
  /* The distinct key pairs these points need. */
  const wantedPairs = new Map();
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (!needs(i, j) || keyIds[i] === keyIds[j]) continue;
    wantedPairs.set(keyIds[i] + ',' + keyIds[j], [keyIds[i], keyIds[j]]);
  }
  const wanted = [...wantedPairs.values()];

  /* THE CHEAPEST REQUEST IS THE ONE NOBODY MAKES.

     Identical inputs must not produce a second call. Re-planning a Saturday
     because a customer's phone number changed is normal and must be free; the
     roads between the same houses have not moved. */
  const known = force ? new Map() : await knownLegs(db, keyPoints, distinctKeys, wanted, bucket, 'GOOGLE');
  const rowFor = (a, b) => known.get(pairKey(distinctKeys[a], distinctKeys[b])) || null;
  const missing = wanted.filter(([a, b]) => !rowFor(a, b));
  const cachedCount = wanted.length - missing.length;

  const assemble = () => {
    const legs = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      if (!needs(i, j)) continue;
      if (keyIds[i] === keyIds[j]) { legs.push({ from: i, to: j, status: 'OK', duration_seconds: 0, distance_meters: 0 }); continue; }
      const row = rowFor(keyIds[i], keyIds[j]);
      if (row) legs.push({ from: i, to: j, status: row.status || 'OK',
        duration_seconds: row.duration_seconds, distance_meters: row.distance_meters });
    }
    return buildRealMatrix(legs, { count: n, needs: originsOnly.size ? needs : null });
  };
  const unroutable = () => wanted.filter(([a, b]) => { const r = rowFor(a, b); return r && r.status && r.status !== 'OK'; })
    .length;

  if (!missing.length) {
    const built = assemble();
    await recordMatrixUsage(db, { screen, date, outcome: built.ok ? 'CACHE_HIT' : 'CACHE_UNROUTABLE',
      points: n, needed: wanted.length, cached: cachedCount });
    if (built.ok) {
      return { ok: true, status: 'OK', called_provider: false, from_cache: true,
               basis: 'REAL_ROAD_DATA', matrix: built.matrix, bucket, mode,
               elements: elementCount, elements_needed: wanted.length, elements_billed: 0, fingerprint };
    }
    /* Every leg is on file and some of them are Google saying "no road". Asking again within
       that answer's expiry buys the same answer. */
    return { ok: false, status: 'INCOMPLETE', called_provider: false, have: built.have, needed: built.needed,
      unroutable_legs: unroutable(), reason: 'Google found no road for ' + unroutable() + ' of the legs this day needs.',
      falls_back_to: 'ESTIMATED' };
  }
  if (!force && inFlight.has(fingerprint)) return inFlight.get(fingerprint);

  const run = (async () => {
    const requests = planMatrixPurchase(missing);
    const toBuy = requests.reduce((s, r) => s + r.origins.length * r.dests.length, 0);

    /* PAST THE MONTH'S CEILING: plan from what HSF already has, and say so. */
    const ceiling = matrixCeiling(env);
    const spent = await matrixElementsThisMonth(db);
    if (spent + toBuy > ceiling) {
      const note = 'HSF has used this month’s road-data budget (' + spent.toLocaleString('en-US') + ' of ' +
        ceiling.toLocaleString('en-US') + ' road lookups), so drive times to anything new are estimates; ' +
        'roads already looked up are still used. Read the stop order before sending. The budget starts again ' +
        nextMonthWords() + '.';
      await recordMatrixUsage(db, { screen, date, outcome: 'CEILING', points: n, needed: wanted.length,
        cached: cachedCount, note: 'would have bought ' + toBuy });
      const fallback = cachedOrEstimatedMatrix(n, (i, j) => {
        if (keyIds[i] === keyIds[j]) return { status: 'OK', duration_seconds: 0, distance_meters: 0 };
        const r = rowFor(keyIds[i], keyIds[j]);
        return r && (r.status || 'OK') === 'OK' ? r : null;
      });
      return { ok: false, status: 'BUDGET_CEILING', called_provider: false, reason: note, note,
               spent, ceiling, would_buy: toBuy, elements_needed: wanted.length,
               fallback_matrix: fallback, falls_back_to: 'ESTIMATED' };
    }

    const doFetch = fetchImpl || fetch;
    let billed = 0, httpStatus = null, failedRequests = 0, lastReason = '';
    const fresh = [];                            /* { a, b, status, duration_seconds, distance_meters } */
    await Promise.all(requests.map(async (rq) => {
      let elements = null;
      try {
        const res = await doFetch(MATRIX_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': env.HSF_MAPS_API_KEY,
            'X-Goog-FieldMask': 'originIndex,destinationIndex,duration,distanceMeters,condition'
          },
          body: JSON.stringify(buildRectRequest(rq.origins.map((k) => keyPoints[k]),
            rq.dests.map((k) => keyPoints[k]), { departAt, mode }))
        });
        /* Only an explicit failure is a failure: a stubbed fetch in a test has no
           `ok`, and treating "absent" as "failed" would make every injected
           provider look like an outage. */
        if (res && res.ok === false) {
          /* A 4xx/5xx is not road data. Say which, and fall back honestly. */
          let detail = '';
          try { detail = (await res.text()).slice(0, 200); } catch { detail = ''; }
          failedRequests++; httpStatus = res.status;
          lastReason = 'Google answered ' + res.status + '. ' + detail;
          return;
        }
        elements = await res.json();
      } catch (err) {
        failedRequests++;
        lastReason = 'The travel-time service could not be reached: ' + String((err && err.message) || err);
        return;
      }
      /* Google bills a request it answered, element by element. */
      billed += rq.origins.length * rq.dests.length;
      for (const el of (Array.isArray(elements) ? elements : [])) {
        const oi = Number(el.originIndex), di = Number(el.destinationIndex);
        if (!Number.isInteger(oi) || !Number.isInteger(di)) continue;
        const a = rq.origins[oi], b = rq.dests[di];
        if (a === undefined || b === undefined || a === b) continue;
        fresh.push({ a, b, ...interpretMatrixElement(el) });
      }
    }));

    /* PARTIAL ANSWERS ARE KEPT (maps-cost-1). Every good leg Google sold is cached and every
       "no road" is recorded, whatever else in the answer failed: discarding a paid answer because
       one house was unroutable bought the whole grid again on the next plan, and the next. The
       plan itself still fails closed below. */
    await persistLegs(db, fresh, keyPoints, bucket);
    for (const f of fresh) {
      if (f.status === 'OK' || f.status === 'UNROUTABLE') {
        known.set(pairKey(distinctKeys[f.a], distinctKeys[f.b]), { status: f.status,
          duration_seconds: f.duration_seconds, distance_meters: f.distance_meters ?? null });
      }
    }

    /* HALF REAL IS WORSE THAN ESTIMATED. A matrix with some real legs and some
       guessed ones produces a plan that looks road-aware and is not — which is
       precisely the failure the CAPACITY DRAFT labelling exists to prevent. */
    const built = assemble();
    const outcome = built.ok ? 'FETCHED' : (fresh.length ? 'PARTIAL' : 'FAILED');
    await recordMatrixUsage(db, { screen, date, outcome, points: n, needed: wanted.length, cached: cachedCount,
      billed, requests: requests.length, http: httpStatus,
      note: failedRequests ? failedRequests + ' of ' + requests.length + ' requests failed' : null });
    if (built.ok) {
      return { ok: true, status: 'OK', called_provider: true, from_cache: false, basis: 'REAL_ROAD_DATA',
               matrix: built.matrix, bucket, mode, elements: elementCount, elements_needed: wanted.length,
               elements_cached: cachedCount, elements_billed: billed, requests: requests.length, fingerprint,
               sku: (ROAD_MODES[mode] || ROAD_MODES.ROAD_NETWORK).sku };
    }
    if (!fresh.length && failedRequests) {
      return { ok: false, status: 'ERROR', called_provider: true, http_status: httpStatus,
        reason: lastReason, falls_back_to: 'ESTIMATED', elements_billed: billed };
    }
    return { ok: false, status: 'INCOMPLETE', called_provider: true,
      have: built.have, needed: built.needed, reason: built.reason, unroutable_legs: unroutable(),
      kept_legs: fresh.filter((f) => f.status === 'OK').length, elements_billed: billed,
      falls_back_to: 'ESTIMATED' };
  })();

  inFlight.set(fingerprint, run);
  try { return await run; } finally { inFlight.delete(fingerprint); }
}

/* HOW LONG GOOGLE CONTENT MAY BE KEPT.

   Google's Routes policies restrict caching of Maps content and defer the
   specifics to the Service Specific Terms; the one explicit exemption is the
   PLACE ID, which the policy says may be stored indefinitely. Durations and
   distances are not exempt, so they get an expiry and are refetched after it.

   Thirty days is the conservative reading of the temporary-caching allowance.
   It is also operationally right: a road that has not changed in a month has
   not changed, and HSF replans weekly, so almost every Saturday is served from
   cache and almost none of them are billable. */
export const GOOGLE_CONTENT_TTL_DAYS = 30;
/* A truck's position (gps: keys) is kept a day: it is where a person was, and nothing after the
   day it was driven needs it. "No road" is kept a day too, so a fixed address or a Google hiccup
   is asked again tomorrow, not in a month. */
export const GPS_CONTENT_TTL_HOURS = 24;
export const UNROUTABLE_TTL_HOURS = 24;

/* REFRESHED, NOT IGNORED (maps-cost-1). This was ON CONFLICT DO NOTHING: a leg past its thirty
   days stopped being served (correctly) and the new answer bought for it was thrown away at the
   unique index, so the leg stayed expired and every plan of every day that used it bought the
   grid again. Saturday 11/7 cost about $50-80 this way. The conflict now writes the new answer
   and its new expiry. */
async function persistLegs(db, legs, keyPoints, bucket) {
  const ts = nowIso();
  const now = Date.now();
  const statements = [];
  let gps = false;
  for (const leg of legs) {
    if (leg.status !== 'OK' && leg.status !== 'UNROUTABLE') continue;
    const o = matrixKeyFor(keyPoints[leg.a]), d = matrixKeyFor(keyPoints[leg.b]);
    if (!o || !d) continue;
    const isGps = o.startsWith('gps:') || d.startsWith('gps:');
    gps = gps || isGps;
    const ttlMs = leg.status !== 'OK' ? UNROUTABLE_TTL_HOURS * 3600000
      : isGps ? GPS_CONTENT_TTL_HOURS * 3600000 : GOOGLE_CONTENT_TTL_DAYS * 86400000;
    const ok = leg.status === 'OK';
    statements.push(db.prepare(
      `INSERT INTO travel_matrix_cache
         (id, origin_key, dest_key, departure_bucket, provider, duration_seconds,
          distance_meters, created_at, expires_at, status)
       VALUES (?, ?, ?, ?, 'GOOGLE', ?, ?, ?, ?, ?)
       ON CONFLICT (origin_key, dest_key, departure_bucket, provider) DO UPDATE SET
         duration_seconds = excluded.duration_seconds, distance_meters = excluded.distance_meters,
         status = excluded.status, created_at = excluded.created_at, expires_at = excluded.expires_at`
    ).bind(newId('mtx'), o, d, bucket, ok ? leg.duration_seconds : null,
           ok ? (leg.distance_meters ?? null) : null, ts, new Date(now + ttlMs).toISOString(), leg.status));
  }
  /* Where trucks were, past its day, is not kept. */
  if (gps) {
    statements.push(db.prepare(
      `DELETE FROM travel_matrix_cache WHERE origin_key LIKE 'gps:%' AND expires_at IS NOT NULL AND expires_at < ?`
    ).bind(new Date(now).toISOString()));
  }
  if (statements.length) {
    try { await db.batch(statements); } catch { /* a cache write never fails the answer it came with */ }
  }
}

/* What the Operator sees about all of this — deliberately blunt. */
export function readinessSummary(env) {
  const s = mapsStatus(env);
  return {
    road_aware_routing: s.mode === 'LIVE' ? 'ON' : 'OFF',
    why: s.reason,
    what_the_operator_sees: s.mode === 'LIVE'
      ? 'ROUTE — road-aware'
      : 'CAPACITY DRAFT — MANUAL STOP ORDER REQUIRED',
    owner_actions_still_required: s.mode === 'LIVE' ? [] : [
      'Give HSF the exact barn / load-point street address, and say whether drivers return to it between loads.',
      'Confirm which drivers and which trucks are production-eligible.',
      'Record OBSERVED truck capacities — the current ones are estimates.',
      'Make the legal and insurance decisions about routing minors on a schedule.',
      'Approve a Maps budget and create a restricted, IP-locked key.'
    ]
  };
}


/* ---------------------------------------------------------------------------
   THE SYNTHETIC MATRIX. Test controls only — see the gate in
   computeTravelMatrix. Deterministic, so a screenshot taken twice is the same
   screenshot, and shaped like a real road answer: minutes that grow with
   distance, a road factor over straight-line, and a per-stop access cost.
   --------------------------------------------------------------------------- */
function syntheticRoadMatrix(points) {
  /* A stable pseudo-coordinate per point, so two runs agree and two different
     addresses do not collide. */
  const coord = (p, i) => {
    const key = String((p && (p.address || p.place_id)) || i);
    let h = 0;
    for (let c = 0; c < key.length; c++) h = (h * 31 + key.charCodeAt(c)) | 0;
    return [((h >>> 8) % 200) / 10, ((h >>> 20) % 200) / 10];
  };
  const pts = points.map(coord);

  const minutes = (i, j) => {
    if (i === j) return 0;
    const dx = pts[i][0] - pts[j][0], dy = pts[i][1] - pts[j][1];
    /* Straight line, a road factor, and a couple of minutes of getting in and
       out of the truck. */
    return Math.max(3, Math.round(Math.sqrt(dx * dx + dy * dy) * 2.4 + 4));
  };

  return {
    ok: true,
    status: 'OK',
    called_provider: false,
    synthetic: true,
    matrix: {
      size: points.length,
      providerName: 'SYNTHETIC (test controls)',
      trafficAware: false,
      buckets: [8 * 60],
      degraded: false,
      basis: 'REAL_ROAD_DATA',
      minutes,
      miles: (i, j) => Math.round(minutes(i, j) * (34 / 60) * 10) / 10,
      peakSpread: () => 1.0
    }
  };
}
