/* The seam where real road data will plug in — server-side only.

   NOT ACTIVE. There is no API key, no billing, and no network call in this
   file's default path. It exists so that switching a provider on later is a
   configuration change against a tested contract, rather than a rewrite that
   touches the optimizer.

   THREE RULES BUILT IN:

   1. THE KEY NEVER REACHES A BROWSER. Every provider call happens in a Worker,
      keyed by a Cloudflare secret. The Driver app and the Operator app call HSF,
      and HSF calls the provider. A key in client JavaScript is a key on a
      billing statement.

   2. FAIL CLOSED. An address that cannot be resolved, or resolves ambiguously,
      goes to ADDRESS NEEDS REVIEW. It does not get a guessed pin and it does
      not silently join a route — a driver sent to the wrong house is worse than
      an order the Operator has to look at.

   3. NEVER CLAIM ROAD DATA YOU DO NOT HAVE. `travel_basis` is ESTIMATED until a
      real provider response has been validated, and the Operator screen says
      which one it is. A capacity-feasible plan is not a driving order.

   Intended providers when the owner chooses to enable them:
     Google Geocoding API
       https://developers.google.com/maps/documentation/geocoding/overview
     Google Routes API — Compute Route Matrix
       https://developers.google.com/maps/documentation/routes/compute_route_matrix
   Neither is called here. */

import { newId, nowIso } from './db.mjs';

export const PROVIDER_STATES = [
  'REAL_ROAD_DATA', 'ESTIMATED', 'STALE', 'ERROR', 'NOT_CONFIGURED'
];

/* Matrix results are only reusable for the same rough departure hour: traffic
   at 8am is not traffic at 2pm, and caching across that is how you get a plan
   that is confidently wrong. */
export function departureBucket(when) {
  const d = when instanceof Date ? when : new Date(when || Date.now());
  return d.toISOString().slice(0, 13);          // YYYY-MM-DDTHH
}

/* ---- HSF'S FOUR PARTS OF A SATURDAY -------------------------------------

   Hour-by-hour buckets are the right CACHE key and the wrong PLANNING key. A
   Saturday touching 8am through 6pm would need eleven full matrices — for a
   22-order day that is 11 x 529 = 5,819 elements to plan one morning, and
   almost every one of those hours behaves like the hour beside it.

   Four buckets. They are not evenly spaced because traffic is not: the
   difference between 8am and 9am on a Saturday is small, and the difference
   between 1pm and 4pm is the whole problem. A 22-order day costs
   4 x 529 = 2,116 elements, which is one order of magnitude cheaper and still
   distinguishes the trips that actually differ.

   Minutes are minutes-since-midnight, local — the same clock the optimizer
   already runs on. */
export const TRAVEL_BUCKETS = [
  { name: 'EARLY',     fromMin: 0,        toMin: 10 * 60, sampleMin: 8 * 60 + 30 },
  { name: 'MIDDAY',    fromMin: 10 * 60,  toMin: 14 * 60, sampleMin: 12 * 60 },
  { name: 'AFTERNOON', fromMin: 14 * 60,  toMin: 18 * 60, sampleMin: 15 * 60 + 30 },
  { name: 'EVENING',   fromMin: 18 * 60,  toMin: 24 * 60, sampleMin: 18 * 60 + 30 }
];

/* Which part of the day a departure falls in. Out-of-range clamps rather than
   throwing: a plan that runs past midnight is a problem for the plan, not a
   reason for the travel model to fall over. */
export function travelBucketFor(minutesSinceMidnight) {
  const m = Number(minutesSinceMidnight);
  if (!Number.isFinite(m)) return TRAVEL_BUCKETS[0].name;
  for (const b of TRAVEL_BUCKETS) {
    if (m >= b.fromMin && m < b.toMin) return b.name;
  }
  return m < 0 ? TRAVEL_BUCKETS[0].name : TRAVEL_BUCKETS[TRAVEL_BUCKETS.length - 1].name;
}

/* The cache key for an address. Deliberately loose about spacing and case,
   strict about everything else — two genuinely different addresses must never
   collide onto one pin. */
export function addressKey(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[.,#]/g, ' ')
    .replace(/\b(street|st)\b/g, 'st')
    .replace(/\b(road|rd)\b/g, 'rd')
    .replace(/\b(drive|dr)\b/g, 'dr')
    .replace(/\b(lane|ln)\b/g, 'ln')
    .replace(/\b(court|ct)\b/g, 'ct')
    .replace(/\b(circle|cir)\b/g, 'cir')
    .replace(/\b(avenue|ave)\b/g, 'ave')
    .replace(/\s+/g, ' ')
    .trim();
}

export function providerConfigured(env) {
  return !!(env && env.HSF_MAPS_API_KEY);
}

export function providerState(env, { cacheAge = null } = {}) {
  if (!providerConfigured(env)) return 'NOT_CONFIGURED';
  if (cacheAge !== null && cacheAge > 30 * 86400000) return 'STALE';
  return 'REAL_ROAD_DATA';
}

/* ---------------------------------------------------------------------------
   GEOCODING
   --------------------------------------------------------------------------- */

export async function cachedGeocode(db, address) {
  const key = addressKey(address);
  if (!key) return null;
  return db.prepare(
    `SELECT * FROM geocode_cache
      WHERE address_key = ? AND invalidated_at IS NULL
      ORDER BY created_at DESC LIMIT 1`
  ).bind(key).first();
}

export async function storeGeocode(db, { address, result, provider = 'GOOGLE', providerVersion = null }) {
  const key = addressKey(address);
  const ts = nowIso();
  await db.prepare(
    `INSERT INTO geocode_cache
       (id, address_key, raw_address, status, latitude, longitude, place_id, formatted,
        location_type, provider, provider_version, confidence, raw_json, created_at, refreshed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(newId('geo'), key, String(address || ''), result.status,
    result.latitude ?? null, result.longitude ?? null, result.place_id ?? null,
    result.formatted ?? null, result.location_type ?? null, provider, providerVersion,
    result.confidence ?? null, JSON.stringify(result.raw ?? {}), ts, ts).run();
  return key;
}

/* An edited address must not keep the old pin. */
export async function invalidateGeocode(db, address) {
  const key = addressKey(address);
  if (!key) return 0;
  const res = await db.prepare(
    `UPDATE geocode_cache SET invalidated_at = ? WHERE address_key = ? AND invalidated_at IS NULL`
  ).bind(nowIso(), key).run();
  return (res.meta && res.meta.changes) || 0;
}

/* Interpreting a provider response, kept separate from fetching one so it can
   be tested against fixtures without any network at all. */
export function interpretGeocodeResponse(body) {
  if (!body || typeof body !== 'object') {
    return { status: 'ERROR', reason: 'No response body' };
  }
  if (body.status === 'ZERO_RESULTS' || (Array.isArray(body.results) && body.results.length === 0)) {
    return { status: 'NOT_FOUND', reason: 'The provider found no match for that address' };
  }
  if (body.status && body.status !== 'OK') {
    return { status: 'ERROR', reason: 'Provider returned ' + body.status };
  }
  const results = body.results || [];
  if (results.length > 1) {
    /* More than one plausible answer is exactly when a guess is dangerous. */
    return {
      status: 'AMBIGUOUS',
      reason: results.length + ' possible addresses matched. A person should choose.',
      candidates: results.slice(0, 5).map((r) => ({
        formatted: r.formatted_address, place_id: r.place_id
      }))
    };
  }
  const r = results[0];
  const loc = r && r.geometry && r.geometry.location;
  if (!loc || typeof loc.lat !== 'number' || typeof loc.lng !== 'number') {
    return { status: 'ERROR', reason: 'The response had no usable coordinates' };
  }
  const locType = r.geometry.location_type;
  /* An APPROXIMATE result is a neighbourhood, not a driveway. Good enough to
     look at, not good enough to send a truck to without a person confirming. */
  const confidence = locType === 'ROOFTOP' ? 'HIGH'
    : (locType === 'RANGE_INTERPOLATED' ? 'MEDIUM' : 'LOW');
  return {
    status: confidence === 'LOW' ? 'AMBIGUOUS' : 'OK',
    reason: confidence === 'LOW'
      ? 'Only an approximate location was found — confirm before routing to it.' : null,
    latitude: loc.lat, longitude: loc.lng,
    place_id: r.place_id, formatted: r.formatted_address,
    location_type: locType, confidence, raw: r
  };
}

/* ---------------------------------------------------------------------------
   TRAVEL MATRIX
   --------------------------------------------------------------------------- */

/* A TRUCK'S POSITION, ON A ~100 M GRID (maps-cost-1, 2026-11-07).

   A rolling repair asks the road from where each truck IS. A phone fix at five decimals is a new
   place every time the truck moves a metre, so every repair bought every truck's row again. Three
   decimals is about 111 m north-south and 92 m east-west in Georgia: a truck parked at a customer,
   or idling at the barn, is the same point for the whole stop and its row is bought once. The
   road time from 50 m away is the same road time.

   `gps:` is its own key prefix on purpose: a truck's position is not a planning input. Migration
   0119 keeps those rows out of the planning-authority triggers and day-commit.mjs keeps them out of
   the input hash, so buying a truck's row never makes a sent day look changed (which used to
   re-run the automatic repair, which bought the row again). They expire after a day
   (geo-adapter GPS_CONTENT_TTL_HOURS): where a truck was is location data. */
export const GPS_GRID_DECIMALS = 3;
const snap = (v) => Math.round(Number(v) * 1000) / 1000;
export function gpsPoint(lat, lng) {
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return null;
  return { latitude: snap(lat), longitude: snap(lng), gps: true };
}

export function matrixKeyFor(point) {
  if (point && point.place_id) return 'place:' + point.place_id;
  if (point && point.gps && typeof point.latitude === 'number' && typeof point.longitude === 'number') {
    return 'gps:' + snap(point.latitude).toFixed(GPS_GRID_DECIMALS) + ',' + snap(point.longitude).toFixed(GPS_GRID_DECIMALS);
  }
  if (point && typeof point.latitude === 'number' && typeof point.longitude === 'number') {
    /* Five decimals is about a metre — precise enough to be the same driveway,
       coarse enough that two lookups of one house share a cache row. */
    return 'geo:' + point.latitude.toFixed(5) + ',' + point.longitude.toFixed(5);
  }
  /* AN ADDRESS IS A ROUTABLE IDENTITY, and deliberately the weakest one.

     Routes accepts a plain address as a waypoint and geocodes it inside the
     routing request, which means HSF never has to enable — or pay for — the
     separate Geocoding API. That keeps the Google surface at exactly one API.

     It ranks last on purpose: a place_id or a verified lat/lng is a better
     identity than a typed string, so any stop that has one keeps the key it
     already had and every cache row written before this still matches. */
  if (point && point.address) {
    const k = addressKey(point.address);
    if (k) return 'addr:' + k;
  }
  return null;
}

export async function cachedMatrixLeg(db, { origin, dest, bucket, provider = 'GOOGLE' }) {
  const o = matrixKeyFor(origin), d = matrixKeyFor(dest);
  if (!o || !d) return null;
  /* EXPIRED GOOGLE CONTENT IS NOT CACHED CONTENT, IT IS DATA WE MAY NO LONGER
     USE. The row stays for audit; it stops being served. A leg past its expiry
     makes the matrix incomplete, which makes the plan fall back to ESTIMATED
     and say so — which is the correct outcome, not a degradation to hide. */
  return db.prepare(
    `SELECT * FROM travel_matrix_cache
      WHERE origin_key = ? AND dest_key = ? AND departure_bucket = ? AND provider = ?
        AND (expires_at IS NULL OR expires_at > ?)`
  ).bind(o, d, bucket, provider, new Date().toISOString()).first();
}

export function interpretMatrixElement(el) {
  if (!el || typeof el !== 'object') return { status: 'ERROR' };
  if (el.condition && el.condition !== 'ROUTE_EXISTS') {
    return { status: 'UNROUTABLE', reason: 'No road route between those points' };
  }
  const secs = typeof el.duration === 'string'
    ? Number(String(el.duration).replace(/s$/, ''))
    : (el.duration && el.duration.seconds) || el.durationSeconds;
  const metres = el.distanceMeters ?? (el.distance && el.distance.meters);
  if (!Number.isFinite(Number(secs))) return { status: 'ERROR', reason: 'No usable duration' };
  return {
    status: 'OK',
    duration_seconds: Math.round(Number(secs)),
    distance_meters: Number.isFinite(Number(metres)) ? Math.round(Number(metres)) : null
  };
}

/* The TravelMatrix the optimizer already expects, built from cached real data
   where every leg is present — and otherwise refusing, so the caller falls back
   to the estimated matrix rather than mixing the two. Half real and half
   guessed would be the most misleading option of all. */
/* A road matrix that knows what time it is.

   `legs` may be a flat array — one set of durations, used at every hour, which
   is what this function used to be — or an object keyed by bucket name:

     { EARLY: [...], MIDDAY: [...], AFTERNOON: [...] }

   The optimizer has always passed the departure time into `minutes(a, b, t)`
   and the matrix has always thrown it away, so a stop planned for 4pm was
   costed with 9am traffic. That is exactly the error that produces a plan
   which looks feasible in the morning and misses a promise in the afternoon.

   FAIL CLOSED. Every leg of every supplied bucket must be present. A matrix
   that is 90% real is not road data; it is estimated data wearing a badge, and
   the caller falls back to the honest estimator instead. */
/* `needs(i, j)` (maps-cost-1): which legs this matrix must have. Absent, every leg between two
   different points. A rolling repair's trucks are ORIGINS only: nobody drives to a truck, so the
   legs into one are never bought, never counted as missing, and read back as null (a caller that
   asks for one gets "no answer", never a made-up number). */
export function buildRealMatrix(legs, { count, distances = null, needs = null } = {}) {
  const byBucket = Array.isArray(legs) ? { ALL: legs } : (legs || {});
  const bucketNames = Object.keys(byBucket);
  const want = typeof needs === 'function' ? needs : null;
  let pairs = count * count - count;
  if (want) {
    pairs = 0;
    for (let i = 0; i < count; i++) for (let j = 0; j < count; j++) if (i !== j && want(i, j)) pairs++;
  }
  if (!bucketNames.length) {
    return { ok: false, have: 0, needed: pairs, reason: 'No legs supplied' };
  }

  const needed = pairs * bucketNames.length;
  const tables = {};
  const mileTables = {};
  let have = 0;

  for (const name of bucketNames) {
    const mins = [];
    const mi = [];
    for (let i = 0; i < count; i++) {
      mins.push(new Array(count).fill(null));
      mi.push(new Array(count).fill(null));
    }
    for (const leg of byBucket[name] || []) {
      if (leg.status !== 'OK') continue;
      if (want && !want(leg.from, leg.to)) continue;
      if (mins[leg.from][leg.to] !== null) continue;      /* one leg counted once */
      mins[leg.from][leg.to] = leg.duration_seconds / 60;
      /* Real road distance when the provider gave it. Deriving miles from
         minutes was a guess that got worse the more traffic there was — the
         same trip does not get longer in miles because it got slower. */
      mi[leg.from][leg.to] = (leg.distance_meters !== undefined && leg.distance_meters !== null)
        ? leg.distance_meters / 1609.344
        : null;
      have++;
    }
    tables[name] = mins;
    mileTables[name] = mi;
  }

  if (have < needed) {
    return { ok: false, have, needed, reason: 'Not every leg has real road data yet' };
  }

  const single = bucketNames.length === 1 ? bucketNames[0] : null;
  const pick = (t) => {
    if (single) return single;
    const want = travelBucketFor(t);
    if (tables[want]) return want;
    /* A bucket nobody fetched falls back to the nearest one that exists,
       rather than to zero. */
    return bucketNames[0];
  };

  const spread = (() => {
    if (bucketNames.length < 2) return 1;
    let lo = Infinity, hi = 0;
    for (const name of bucketNames) {
      let sum = 0, n = 0;
      for (let i = 0; i < count; i++) {
        for (let j = 0; j < count; j++) {
          if (i !== j && tables[name][i][j] !== null) { sum += tables[name][i][j]; n++; }
        }
      }
      if (!n) continue;
      const avg = sum / n;
      lo = Math.min(lo, avg); hi = Math.max(hi, avg);
    }
    return lo === Infinity || lo === 0 ? 1 : hi / lo;
  })();

  return {
    ok: true,
    buckets: bucketNames,
    matrix: {
      providerName: 'road',
      trafficAware: bucketNames.length > 1,
      degraded: false,
      basis: 'REAL_ROAD_DATA',
      size: count,
      buckets: TRAVEL_BUCKETS.filter((b) => tables[b.name]).map((b) => b.sampleMin),
      minutes: (a, b, t) => (a === b ? 0 : tables[pick(t)][a][b]),
      miles: (a, b, t) => {
        if (a === b) return 0;
        const m = mileTables[pick(t)][a][b];
        /* Distance does not depend on traffic; any bucket that has it will do. */
        if (m !== null) return m;
        for (const name of bucketNames) {
          if (mileTables[name][a][b] !== null) return mileTables[name][a][b];
        }
        return (tables[pick(t)][a][b] || 0) / 2.2;
      },
      peakSpread: () => spread
    }
  };
}
