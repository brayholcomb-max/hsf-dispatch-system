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
  departureBucket, cachedGeocode, storeGeocode, buildRealMatrix, cachedMatrixLeg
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

export function buildMatrixRequest(points, { departAt, mode = 'ROAD_NETWORK' } = {}) {
  const m = ROAD_MODES[mode] || ROAD_MODES.ROAD_NETWORK;
  const asWaypoint = (p) => {
    if (p.place_id) return { waypoint: { placeId: p.place_id } };
    if (typeof p.latitude === 'number' && typeof p.longitude === 'number') {
      return { waypoint: { location: { latLng: { latitude: p.latitude, longitude: p.longitude } } } };
    }
    /* Same precedence as matrixKeyFor, so what we send and what we cache under
       can never disagree about which stop this is. */
    return { waypoint: { address: String(p.address || '') } };
  };
  return {
    origins: points.map(asWaypoint),
    destinations: points.map(asWaypoint),
    travelMode: 'DRIVE',
    routingPreference: m.routingPreference,
    /* A departure time is only meaningful — and only worth being billed for —
       when the answer actually depends on it. */
    ...(m.timeDependent && departAt ? { departureTime: new Date(departAt).toISOString() } : {})
  };
}

/* Every leg already on file for this point set, unexpired. Returned so a plan
   that has not changed never spends a second call: the cheapest Google request
   is the one nobody makes. */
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

export async function cachedMatrixFor(db, points, bucket, provider = 'GOOGLE') {
  const keys = points.map(matrixKeyFor);
  if (keys.some((k) => !k)) return { ok: false, reason: 'A point has no routable identity' };
  const byPair = await cachedLegsAtOnce(db, keys, bucket, provider);
  const legs = [];
  for (let i = 0; i < points.length; i++) {
    for (let j = 0; j < points.length; j++) {
      if (i === j) continue;
      const row = byPair ? (byPair.get(keys[i] + '\u0000' + keys[j]) || null)
        : await cachedMatrixLeg(db, { origin: points[i], dest: points[j], bucket, provider });
      if (!row) return { ok: false, reason: 'Not every leg is cached' };
      legs.push({ from: i, to: j, status: row.status || 'OK',
                  duration_seconds: row.duration_seconds,
                  distance_meters: row.distance_meters });
    }
  }
  return buildRealMatrix(legs, { count: points.length });
}

/* IN-FLIGHT REQUESTS, PER ISOLATE.

   A retry loop or two screens asking for the same Saturday at once should not
   become two identical billable matrices. Keyed by the exact point set and
   mode, so genuinely different plans still go through. */
const inFlight = new Map();

export function matrixFingerprint(points, mode, bucket) {
  return mode + '|' + bucket + '|' + points.map(matrixKeyFor).join('>');
}

export async function computeTravelMatrix(env, db, points, opts = {}) {
  const { departAt, fetchImpl, mode = 'ROAD_NETWORK', force = false } = opts;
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

  /* A CEILING BEFORE A BILL. Google refuses more than 625 elements anyway; the
     point of checking first is that HSF finds out from its own code, for free,
     instead of from a rejected paid request. 625 elements is a 24-point day —
     comfortably past anything HSF has ever run. */
  const elementCount = points.length * points.length;
  if (elementCount > MAX_MATRIX_ELEMENTS) {
    return { ok: false, status: 'TOO_LARGE', called_provider: false, elements: elementCount,
      reason: 'That day has ' + points.length + ' stops (' + elementCount + ' elements), past the ' +
        MAX_MATRIX_ELEMENTS + ' Google allows in one request. Split the day.' };
  }

  const bucket = bucketForMode(mode, departAt);
  const fingerprint = matrixFingerprint(points, mode, bucket);

  /* THE CHEAPEST REQUEST IS THE ONE NOBODY MAKES.

     Identical inputs must not produce a second call. Re-planning a Saturday
     because a customer's phone number changed is normal and must be free; the
     roads between the same houses have not moved. */
  if (!force) {
    const cached = await cachedMatrixFor(db, points, bucket, 'GOOGLE');
    if (cached && cached.ok) {
      return { ok: true, status: 'OK', called_provider: false, from_cache: true,
               basis: 'REAL_ROAD_DATA', matrix: cached.matrix, bucket, mode,
               elements: elementCount, fingerprint };
    }
    if (inFlight.has(fingerprint)) return inFlight.get(fingerprint);
  }

  const run = (async () => {
  const doFetch = fetchImpl || fetch;

  let elements = null;
  try {
    const res = await doFetch(MATRIX_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': env.HSF_MAPS_API_KEY,
        'X-Goog-FieldMask': 'originIndex,destinationIndex,duration,distanceMeters,condition'
      },
      body: JSON.stringify(buildMatrixRequest(points, { departAt, mode }))
    });
    /* Only an explicit failure is a failure: a stubbed fetch in a test has no
       `ok`, and treating "absent" as "failed" would make every injected
       provider look like an outage. */
    if (res && res.ok === false) {
      /* A 4xx/5xx is not road data. Say which, and fall back honestly. */
      let detail = '';
      try { detail = (await res.text()).slice(0, 200); } catch { detail = ''; }
      return { ok: false, status: 'ERROR', called_provider: true, http_status: res.status,
        reason: 'Google answered ' + res.status + '. ' + detail, falls_back_to: 'ESTIMATED' };
    }
    elements = await res.json();
  } catch (err) {
    return { ok: false, status: 'ERROR', called_provider: true,
      reason: 'The travel-time service could not be reached: ' + String((err && err.message) || err),
      falls_back_to: 'ESTIMATED' };
  }

  const legs = [];
  for (const el of (Array.isArray(elements) ? elements : [])) {
    const from = Number(el.originIndex), to = Number(el.destinationIndex);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) continue;
    const parsed = interpretMatrixElement(el);
    legs.push({ from, to, ...parsed });
  }

  /* HALF REAL IS WORSE THAN ESTIMATED. A matrix with some real legs and some
     guessed ones produces a plan that looks road-aware and is not — which is
     precisely the failure the CAPACITY DRAFT labelling exists to prevent. */
  const built = buildRealMatrix(legs, { count: points.length });
  if (!built.ok) {
    return { ok: false, status: 'INCOMPLETE', called_provider: true,
      have: built.have, needed: built.needed, reason: built.reason,
      falls_back_to: 'ESTIMATED' };
  }

  await persistLegs(db, legs, points, bucket);
  return { ok: true, status: 'OK', called_provider: true, basis: 'REAL_ROAD_DATA',
           matrix: built.matrix, bucket, mode, elements: elementCount, fingerprint,
           sku: (ROAD_MODES[mode] || ROAD_MODES.ROAD_NETWORK).sku };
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

async function persistLegs(db, legs, points, bucket) {
  const ts = nowIso();
  const expires = new Date(Date.now() + GOOGLE_CONTENT_TTL_DAYS * 86400000).toISOString();
  const statements = [];
  for (const leg of legs) {
    if (leg.status !== 'OK') continue;
    const o = matrixKeyFor(points[leg.from]), d = matrixKeyFor(points[leg.to]);
    if (!o || !d) continue;
    statements.push(db.prepare(
      `INSERT INTO travel_matrix_cache
         (id, origin_key, dest_key, departure_bucket, provider, duration_seconds,
          distance_meters, status, created_at,
          expires_at)
       VALUES (?, ?, ?, ?, 'GOOGLE', ?, ?, 'OK', ?, ?)
       ON CONFLICT DO NOTHING`
    ).bind(newId('mtx'), o, d, bucket, leg.duration_seconds, leg.distance_meters ?? null, ts, expires));
  }
  if (statements.length) await db.batch(statements);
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
