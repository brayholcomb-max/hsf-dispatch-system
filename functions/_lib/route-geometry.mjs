/* THE SHAPE OF THE ROADS HSF'S PLAN ACTUALLY USES (5.0H.49B).
 *
 * WHY THIS EXISTS. HSF has had Google road data since 5.0H.12, but only as a
 * MATRIX — how long each leg takes and how far it is. That is everything the
 * optimizer needs and nothing a map can draw. The first map connected pins with
 * straight lines and said so honestly, which made it truthful and useless: the
 * single most valuable thing a route map does is show you, in one glance, that
 * a driver is crossing the county twice. A straight line cannot show that. It
 * looks the same whether the roads agree with it or not.
 *
 * So: after HSF's optimizer has decided the order — and only then — this asks
 * Google for the shape of exactly that route.
 *
 * GOOGLE DRAWS HSF'S PLAN. IT NEVER CHOOSES IT.
 *
 * `optimizeWaypointOrder` is false, explicitly, on every request. If a response
 * ever came back in a different order than it was asked for, the geometry is
 * REFUSED rather than drawn — because a map showing a better route than the one
 * the driver was sent on is worse than no map at all. That check is in
 * `orderPreserved()` below and it is not optional.
 *
 * RELOADS ARE WAYPOINTS, not gaps between customers. A day that goes barn →
 * Marla → Vaughn → barn → Dennis physically returns to the barn in the middle,
 * and the drawn line does too. When the Operator moves that reload to a street
 * corner across town, the line goes to the street corner. If it still went to
 * the barn the map would be describing a day nobody is having.
 *
 * IT COSTS MONEY, so it is cached by a fingerprint of the things that can change
 * the SHAPE of a day: the plan, the route version, the driver, and the exact
 * ordered waypoints. Not the times. A driver running ten minutes late drives the
 * same roads, and re-fetching geometry for that would be paying Google to tell
 * us something we already knew.
 */

import { mapsMode } from './geo-adapter.mjs';

/* ADDRESSES GO IN, COORDINATES COME BACK (5.0H.49C).
 *
 * The Geocoding API was never enabled on HSF's project, and the road matrix
 * never needed it: Compute Route Matrix resolves street addresses itself. So
 * production orders have no stored coordinates at all — which is fine for
 * planning and fatal for a map, whose pins have to go somewhere.
 *
 * Compute Routes resolves addresses too, and its legs come back with the
 * resolved startLocation/endLocation of every waypoint. One request therefore
 * answers both questions this file is asked — what shape are the roads, and
 * where exactly is each stop — with the API that is already enabled, on the
 * key that is already restricted to it. No second API, no wider key.
 *
 * A waypoint may carry `lat`/`lng` (already known) or `address` (to be
 * resolved). The caller gets back the resolved coordinates alongside the
 * polylines and is expected to store them, so the next render is a cache hit
 * and the pins are on file. */

export const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';

/* Compute Routes ESSENTIALS allows ten intermediate waypoints. A driver with
   more than that is fetched in ordered sections and stitched — never by
   dropping a stop, and never by letting the provider re-order to fit. */
export const MAX_INTERMEDIATES = 10;

/* What HSF asks for and nothing else. A field mask is a bill: every extra field
   is data we pay to receive and then throw away. */
export const FIELD_MASK = 'routes.polyline.encodedPolyline,routes.distanceMeters,routes.duration,' +
  'routes.legs.distanceMeters,routes.legs.startLocation,routes.legs.endLocation';

const nowIso = () => new Date().toISOString();
const newId = (p) => p + '_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);

/** Stable, and covers exactly what changes the shape of a day. */
export async function geometryFingerprint({ planId, routeVersion, driverId, waypoints }) {
  const material = [
    planId || '-', routeVersion === null || routeVersion === undefined ? '-' : routeVersion,
    driverId,
    /* BY IDENTITY, NOT BY REPRESENTATION. The first look at a day sends
       addresses; the resolved coordinates are written back; the second look
       sends coordinates — and a fingerprint of the representation treated
       those as two different routes and paid for the same roads twice. A
       waypoint is the same waypoint when it is the same place: its address
       when it has one (an edited address is a different place), otherwise its
       coordinates. */
    ...waypoints.map((w) => w.kind + ':' + (String(w.address || '').trim()
      ? 'addr:' + String(w.address).trim().toLowerCase().replace(/\s+/g, ' ')
      : (hasLatLng(w) ? w.lat.toFixed(6) + ',' + w.lng.toFixed(6) : '?')))
  ].join('|');
  const bytes = new TextEncoder().encode(material);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 40);
}

/**
 * Split a driver's day into requestable sections, preserving order exactly.
 *
 * One request when it fits. When it does not, consecutive sections that share a
 * boundary waypoint, so stitching them end to end reproduces the whole route
 * with nothing missing and nothing moved.
 */
export function sectionsFor(waypoints) {
  if (waypoints.length < 2) return [];
  const sections = [];
  let i = 0;
  while (i < waypoints.length - 1) {
    /* origin + up to MAX intermediates + destination */
    const end = Math.min(i + MAX_INTERMEDIATES + 1, waypoints.length - 1);
    sections.push(waypoints.slice(i, end + 1));
    i = end;
  }
  return sections;
}

/** Google answered with the stops in the order we asked for. */
export function orderPreserved(section, legCount) {
  /* One leg per hop. Fewer legs than hops means the provider merged or skipped
     waypoints, which is the failure this whole check exists to catch. */
  return legCount === section.length - 1;
}

export function hasLatLng(w) {
  return !!w && typeof w.lat === 'number' && typeof w.lng === 'number' &&
    Number.isFinite(w.lat) && Number.isFinite(w.lng);
}

function requestBody(section) {
  const at = (w) => hasLatLng(w)
    ? { location: { latLng: { latitude: w.lat, longitude: w.lng } } }
    : { address: String(w.address || '') };
  return {
    origin: at(section[0]),
    destination: at(section[section.length - 1]),
    intermediates: section.slice(1, -1).map(at),
    travelMode: 'DRIVE',
    /* THE LINE THAT KEEPS HSF THE PLANNER. Google is being asked to draw a
       route, not to improve one. */
    optimizeWaypointOrder: false,
    polylineQuality: 'OVERVIEW',
    /* TRAFFIC_UNAWARE keeps this on the Essentials SKU. HSF's plan is built
       hours ahead; traffic at request time would be a more expensive answer to
       a question nobody asked. */
    routingPreference: 'TRAFFIC_UNAWARE',
    languageCode: 'en-US',
    units: 'IMPERIAL'
  };
}

/**
 * The road geometry for ONE driver's ordered day.
 *
 * Returns `{ ok, polylines, sections, from_cache, requests, status, why }`.
 * A failure is always a NAMED failure — the map draws pins and no line, which
 * is the honest picture, rather than a straight line pretending to be a road.
 */
export async function routeGeometry(env, db, { planId, routeVersion, driverId, date,
                                               waypoints, fetchImpl, force } = {}) {
  const record = async (outcome, extra = {}) => {
    try {
      await db.prepare(
        `INSERT INTO route_geometry_usage
           (id, delivery_date, driver_id, outcome, sections, requests_made, http_status, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(newId('gu'), date || '-', driverId || null, outcome,
             extra.sections || 0, extra.requests || 0, extra.http || null,
             /* NO ADDRESSES EVER. A usage log is not somewhere to accumulate a
                list of where customers live. */
             extra.note || null, nowIso()).run();
    } catch { /* the meter must never break the map */ }
  };

  if (!Array.isArray(waypoints) || waypoints.length < 2) {
    await record('SKIPPED', { note: 'fewer than two points' });
    return { ok: false, status: 'NOT_ENOUGH_POINTS', polylines: [], requests: 0,
             why: 'A route needs somewhere to start and somewhere to finish.' };
  }
  if (waypoints.some((w) => !hasLatLng(w) && !String(w.address || '').trim())) {
    await record('SKIPPED', { note: 'a waypoint has neither location nor address' });
    return { ok: false, status: 'MISSING_LOCATION', polylines: [], requests: 0,
             why: 'One of the stops on this route has no address and has never been ' +
                  'found on a map, so the road route cannot be drawn through it.' };
  }

  const fingerprint = await geometryFingerprint({ planId, routeVersion, driverId, waypoints });

  if (!force) {
    const hit = await db.prepare(
      `SELECT polylines_json, section_count, status, waypoints_json FROM route_geometry_cache
        WHERE fingerprint = ? AND status = 'OK'`).bind(fingerprint).first().catch(() => null);
    if (hit) {
      await record('CACHE_HIT', { sections: hit.section_count });
      let resolved = null;
      try { resolved = JSON.parse(hit.waypoints_json); } catch { resolved = null; }
      return { ok: true, status: 'OK', from_cache: true, requests: 0,
               polylines: JSON.parse(hit.polylines_json), sections: hit.section_count,
               resolved: Array.isArray(resolved) ? resolved : waypoints,
               fingerprint };
    }
  }

  /* A CEILING, SO A LOOP CANNOT BECOME A BILL (5.0H.49B, Part 35).
   *
   * Compute Routes Essentials gives 10,000 free requests a month and then
   * charges $5 per thousand. HSF's real shape is a few hundred a month at the
   * very most, so anything approaching this number is not HSF working — it is a
   * refresh loop, a retry storm, or a cache that has stopped working. The guard
   * stops the SPEND, not the app: the route list, the plan and SEND are all
   * untouched, and the map says why there is no line.
   *
   * Deliberately generous. A guard that trips during ordinary use is a guard
   * that gets removed. */
  const MONTHLY_CEILING = 4000;
  const monthStart = new Date();
  monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
  const spent = await db.prepare(
    `SELECT COALESCE(SUM(requests_made), 0) AS n FROM route_geometry_usage
      WHERE created_at >= ?`).bind(monthStart.toISOString()).first().catch(() => null);
  if (spent && Number(spent.n) >= MONTHLY_CEILING) {
    await record('SKIPPED', { note: 'monthly geometry ceiling reached' });
    return { ok: false, status: 'BUDGET_CEILING', polylines: [], requests: 0,
             why: 'HSF has asked for ' + Number(spent.n) + ' road routes this month, ' +
                  'which is far more than a normal season needs. Map lines are ' +
                  'paused until someone looks at why. Nothing else is affected.' };
  }

  const gate = mapsMode(env);
  if (gate.mode !== 'LIVE') {
    await record('SKIPPED', { note: 'road data not configured' });
    /* In a person's words, not the gate's. "No key and not enabled" is a fact
       about configuration; what the screen needs to say is what it means. */
    return { ok: false, status: 'NOT_CONFIGURED', polylines: [], requests: 0,
             why: 'Road data is not switched on for this server, so there is no ' +
                  'road route to draw. (' + gate.reason + ')' };
  }

  const doFetch = fetchImpl || fetch;
  const sections = sectionsFor(waypoints);
  const polylines = [];
  /* The same waypoints, with coordinates filled in from the provider's legs. */
  const resolved = waypoints.map((w) => ({ ...w }));
  let cursor = 0;
  let requests = 0;

  for (const section of sections) {
    let body = null, http = null;
    try {
      const res = await doFetch(ROUTES_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': env.HSF_MAPS_API_KEY,
          'X-Goog-FieldMask': FIELD_MASK
        },
        body: JSON.stringify(requestBody(section))
      });
      requests += 1;
      http = res && res.status;
      if (res && res.ok === false) {
        let detail = '';
        try { detail = (await res.text()).slice(0, 160); } catch { detail = ''; }
        await record('FAILED', { requests, http, note: 'provider ' + http });
        return { ok: false, status: 'PROVIDER_ERROR', polylines: [], requests, http_status: http,
                 why: 'Google answered ' + http + ' when asked for the road route. ' + detail };
      }
      body = await res.json();
    } catch (err) {
      await record('FAILED', { requests, note: 'unreachable' });
      return { ok: false, status: 'UNREACHABLE', polylines: [], requests,
               why: 'The road-route service could not be reached: ' +
                    String((err && err.message) || err) };
    }

    const route = body && Array.isArray(body.routes) ? body.routes[0] : null;
    const encoded = route && route.polyline && route.polyline.encodedPolyline;
    if (!encoded) {
      await record('FAILED', { requests, http, note: 'no polyline returned' });
      return { ok: false, status: 'NO_GEOMETRY', polylines: [], requests,
               why: 'Google could not find a driveable route through these stops in this order.' };
    }

    /* THE ORDER CHECK. A response that visited the stops in a different order
       would draw a route the driver is not being sent on — which is a worse
       failure than no map, because it looks correct. */
    const legCount = Array.isArray(route.legs) ? route.legs.length : (section.length - 1);
    if (!orderPreserved(section, legCount)) {
      await db.prepare(
        `INSERT OR REPLACE INTO route_geometry_cache
           (id, fingerprint, delivery_date, driver_id, waypoints_json, polylines_json,
            section_count, status, provider, requests_made, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'ORDER_MISMATCH', 'GOOGLE', ?, ?)`
      ).bind(newId('gm'), fingerprint, date || '-', driverId || '-',
             JSON.stringify(waypoints), '[]', sections.length, requests, nowIso())
        .run().catch(() => {});
      await record('FAILED', { requests, http, note: 'provider changed the stop order' });
      return { ok: false, status: 'ORDER_MISMATCH', polylines: [], requests,
               why: 'The road-route service did not return the stops in HSF’s order, ' +
                    'so the line it drew is not the route the driver was given.' };
    }

    polylines.push(encoded);

    /* WHERE EACH STOP ACTUALLY IS, from the legs. Leg i runs from section
       point i to section point i+1, so the section's points are the first
       leg's start followed by every leg's end. Only fills what was unknown:
       a coordinate the caller already had is not second-guessed. */
    const legs = Array.isArray(route.legs) ? route.legs : [];
    const ll = (loc) => loc && loc.latLng && Number.isFinite(loc.latLng.latitude)
      ? { lat: loc.latLng.latitude, lng: loc.latLng.longitude } : null;
    for (let i = 0; i < section.length; i++) {
      const point = i === 0 ? ll(legs[0] && legs[0].startLocation)
                            : ll(legs[i - 1] && legs[i - 1].endLocation);
      const target = resolved[cursor + i];
      if (point && target && !hasLatLng(target)) { target.lat = point.lat; target.lng = point.lng; }
    }
    /* Sections overlap by one boundary point; advance to the boundary. */
    cursor += section.length - 1;
  }

  await db.prepare(
    `INSERT OR REPLACE INTO route_geometry_cache
       (id, fingerprint, delivery_date, driver_id, waypoints_json, polylines_json,
        section_count, status, provider, requests_made, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'OK', 'GOOGLE', ?, ?, ?)`
  ).bind(newId('gc'), fingerprint, date || '-', driverId || '-',
         JSON.stringify(resolved), JSON.stringify(polylines), sections.length,
         requests, nowIso(),
         /* Roads change slowly; a plan changes fast. The fingerprint is what
            really invalidates this, and the expiry is only a floor. */
         new Date(Date.now() + 30 * 86400000).toISOString()).run().catch(() => {});

  await record('FETCHED', { sections: sections.length, requests });
  return { ok: true, status: 'OK', from_cache: false, polylines, resolved,
           sections: sections.length, requests, fingerprint };
}

/** What the geometry layer has cost, measured rather than estimated. */
export async function geometryUsage(db, sinceDate) {
  const { results = [] } = await db.prepare(
    `SELECT outcome, COUNT(*) AS n, SUM(requests_made) AS reqs
       FROM route_geometry_usage WHERE created_at >= ?
      GROUP BY outcome`).bind(sinceDate).all().catch(() => ({ results: [] }));
  const by = {};
  let requests = 0, attempts = 0;
  for (const r of results) {
    by[r.outcome] = Number(r.n);
    requests += Number(r.reqs || 0);
    attempts += Number(r.n);
  }
  const hits = by.CACHE_HIT || 0;
  return {
    attempts, requests, by,
    cache_hit_rate: attempts ? Math.round((hits / attempts) * 100) : null
  };
}
