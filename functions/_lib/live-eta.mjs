/* WHEN WILL HE GET THERE — the live ETA (5.0H.50).
 *
 * The plan says a driver reaches Marla at 9:04. That was true when the day was
 * built. Once the truck is moving, the only honest answer comes from where the
 * truck actually is, and that is a paid question: one Google Routes request per
 * answer.
 *
 * SO THE TWO ARE SEPARATED, and this file is the seam. Location samples land in
 * the database continuously and cost nothing. The ETA is recomputed only when
 * the answer could have MEANINGFULLY changed:
 *
 *   - there is no answer yet
 *   - the driver is now heading somewhere else (a stop was completed, a reload
 *     was moved)
 *   - the answer is more than ten minutes old
 *   - the truck has moved more than a mile since the answer was computed, and
 *     the answer is at least three minutes old
 *
 * A driver crossing the county at forty miles an hour therefore costs about one
 * request every ninety seconds at worst, not one per GPS fix — the difference
 * between a few dozen requests on a Saturday and several thousand.
 *
 * WHEN GOOGLE CANNOT ANSWER, the plan's own travel time is used and the answer
 * says so. An ETA labelled ESTIMATE is worth having; an estimate labelled as
 * measured is not. */

import { newId, nowIso } from './db.mjs';
import { mapsMode } from './geo-adapter.mjs';
import { ROUTES_URL, hasLatLng } from './route-geometry.mjs';
import { haversineMetres } from './location.mjs';

/* Only what an ETA needs. No polyline: the shape of the road to the next stop
   is already drawn by the day's geometry, and asking for it again would be
   paying twice for a picture nobody looks at. */
export const ETA_FIELD_MASK = 'routes.duration,routes.distanceMeters';

export const RECOMPUTE = {
  MAX_AGE_SECONDS: 600,        /* ten minutes: answer again whatever happened */
  MOVED_METRES: 1500,          /* about a mile */
  MIN_AGE_SECONDS: 180,        /* never more often than every three minutes */
  /* Below this the driver is essentially there; the ETA stops being the
     interesting number and the arrival does. */
  ARRIVED_METRES: 150
};

export function shouldRecompute(cached, { lat, lng, targetKind, targetRef, now = Date.now() }) {
  if (!cached) return { yes: true, why: 'no answer yet' };
  if (String(cached.target_kind) !== String(targetKind) ||
      String(cached.target_ref || '') !== String(targetRef || '')) {
    return { yes: true, why: 'the driver is heading somewhere else now' };
  }
  const age = (now - Date.parse(cached.computed_at)) / 1000;
  if (!Number.isFinite(age)) return { yes: true, why: 'the last answer has no age' };
  if (age > RECOMPUTE.MAX_AGE_SECONDS) return { yes: true, why: 'the answer is old' };
  if (age < RECOMPUTE.MIN_AGE_SECONDS) return { yes: false, why: 'asked recently' };
  const moved = haversineMetres(cached.from_lat, cached.from_lng, lat, lng);
  if (moved > RECOMPUTE.MOVED_METRES) {
    return { yes: true, why: 'the truck has moved ' + Math.round(moved) + ' m' };
  }
  return { yes: false, why: 'nothing has changed enough to be worth asking' };
}

/** One origin, one destination, one request. Metered like every other Routes
 *  call so the month's spend is one number in one place. */
async function askGoogle(env, db, { from, to, date, driverId, fetchImpl }) {
  const record = async (outcome, extra = {}) => {
    try {
      await db.prepare(
        `INSERT INTO route_geometry_usage
           (id, delivery_date, driver_id, outcome, sections, requests_made, http_status, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(newId('gu'), date || '-', driverId || null, outcome, 1,
             extra.requests || 0, extra.http || null,
             'live-eta' + (extra.note ? ' ' + extra.note : ''), nowIso()).run();
    } catch { /* the meter must never break the map */ }
  };

  const gate = mapsMode(env);
  if (gate.mode !== 'LIVE') {
    await record('SKIPPED', { note: 'road data not configured' });
    return { ok: false, why: 'Road data is not switched on for this server.' };
  }
  const at = (w) => hasLatLng(w)
    ? { location: { latLng: { latitude: w.lat, longitude: w.lng } } }
    : { address: String(w.address || '') };

  const doFetch = fetchImpl || fetch;
  try {
    const res = await doFetch(ROUTES_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': env.HSF_MAPS_API_KEY,
        'X-Goog-FieldMask': ETA_FIELD_MASK
      },
      body: JSON.stringify({
        origin: at(from), destination: at(to),
        travelMode: 'DRIVE', optimizeWaypointOrder: false,
        routingPreference: 'TRAFFIC_UNAWARE', languageCode: 'en-US', units: 'IMPERIAL'
      })
    });
    if (res && res.ok === false) {
      await record('FAILED', { requests: 1, http: res.status });
      return { ok: false, requests: 1, why: 'Google answered ' + res.status + '.' };
    }
    const body = await res.json();
    const route = body && Array.isArray(body.routes) ? body.routes[0] : null;
    if (!route || !route.duration) {
      await record('FAILED', { requests: 1, note: 'no duration' });
      return { ok: false, requests: 1, why: 'Google returned no travel time.' };
    }
    await record('OK', { requests: 1 });
    return {
      ok: true, requests: 1,
      seconds: Math.round(parseFloat(String(route.duration).replace('s', '')) || 0),
      metres: Number(route.distanceMeters || 0)
    };
  } catch (err) {
    await record('FAILED', { requests: 1, note: 'unreachable' });
    return { ok: false, requests: 1,
             why: 'The road service could not be reached: ' + String((err && err.message) || err) };
  }
}

/**
 * The live ETA for one driver, from cache when the cache is still true.
 *
 * `fallbackSeconds` is the plan's own travel time to the same target — used
 * when the road service cannot answer, and labelled ESTIMATE so the screen
 * never presents a guess as a measurement.
 */
export async function liveEta(env, db, {
  driverId, date, routeId, routeVersion, from, target, fallbackSeconds = null,
  fetchImpl, now = Date.now()
} = {}) {
  if (!from || !hasLatLng(from) || !target) return null;

  const cached = await db.prepare(
    `SELECT * FROM driver_live_eta WHERE driver_id = ? AND delivery_date = ?`
  ).bind(driverId, date).first().catch(() => null);

  const targetRef = String(target.ref || '');
  const straight = hasLatLng(target)
    ? haversineMetres(from.lat, from.lng, target.lat, target.lng) : null;

  /* ESSENTIALLY THERE. Spending a request to be told the truck is two hundred
     metres away is spending money to learn what the map already shows. */
  if (straight !== null && straight <= RECOMPUTE.ARRIVED_METRES) {
    return {
      target_kind: target.kind, target_ref: targetRef, target_name: target.name || null,
      drive_seconds: 0, distance_m: Math.round(straight), basis: 'ARRIVED',
      eta_iso: new Date(now).toISOString(), requests: 0,
      says: 'Arriving now', from_cache: false
    };
  }

  const decision = shouldRecompute(cached, {
    lat: from.lat, lng: from.lng, targetKind: target.kind, targetRef, now
  });

  if (!decision.yes && cached) {
    return {
      target_kind: cached.target_kind, target_ref: cached.target_ref,
      target_name: cached.target_name,
      drive_seconds: cached.drive_seconds, distance_m: cached.distance_m,
      basis: cached.basis,
      eta_iso: new Date(Date.parse(cached.computed_at) + (cached.drive_seconds || 0) * 1000)
        .toISOString(),
      requests: 0, from_cache: true, why_not_recomputed: decision.why,
      says: etaWords(cached.drive_seconds, cached.basis)
    };
  }

  const answer = await askGoogle(env, db, { from, to: target, date, driverId, fetchImpl });
  const seconds = answer.ok ? answer.seconds : (fallbackSeconds === null ? null : Math.round(fallbackSeconds));
  const basis = answer.ok ? 'ROAD' : (seconds === null ? 'NONE' : 'ESTIMATE');
  if (seconds === null) return null;

  const at = new Date(now).toISOString();
  const id = (cached && cached.id) || newId('eta');
  await db.prepare(
    `INSERT INTO driver_live_eta
       (id, driver_id, delivery_date, route_id, route_version, computed_at,
        from_lat, from_lng, from_sample_at, target_kind, target_ref, target_name,
        target_lat, target_lng, drive_seconds, distance_m, basis, requests,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (driver_id, delivery_date) DO UPDATE SET
       route_id = excluded.route_id, route_version = excluded.route_version,
       computed_at = excluded.computed_at, from_lat = excluded.from_lat,
       from_lng = excluded.from_lng, from_sample_at = excluded.from_sample_at,
       target_kind = excluded.target_kind, target_ref = excluded.target_ref,
       target_name = excluded.target_name, target_lat = excluded.target_lat,
       target_lng = excluded.target_lng, drive_seconds = excluded.drive_seconds,
       distance_m = excluded.distance_m, basis = excluded.basis,
       requests = excluded.requests, updated_at = excluded.updated_at`
  ).bind(id, driverId, date, routeId || null,
         routeVersion === null || routeVersion === undefined ? null : Number(routeVersion),
         at, from.lat, from.lng, from.at || at,
         target.kind, targetRef, target.name || null,
         hasLatLng(target) ? target.lat : null, hasLatLng(target) ? target.lng : null,
         seconds, answer.ok ? answer.metres : (straight === null ? null : Math.round(straight)),
         basis, answer.requests || 0, at, at).run();

  return {
    target_kind: target.kind, target_ref: targetRef, target_name: target.name || null,
    drive_seconds: seconds,
    distance_m: answer.ok ? answer.metres : (straight === null ? null : Math.round(straight)),
    basis, eta_iso: new Date(now + seconds * 1000).toISOString(),
    requests: answer.requests || 0, from_cache: false, why_recomputed: decision.why,
    says: etaWords(seconds, basis)
  };
}

export function etaWords(seconds, basis) {
  if (seconds === null || seconds === undefined) return null;
  const m = Math.round(seconds / 60);
  const when = m < 1 ? 'less than a minute' : m === 1 ? 'about a minute' : 'about ' + m + ' min';
  return basis === 'ESTIMATE' ? when + ' away (estimated)' : when + ' away';
}

/** The clock time an ETA lands on, in the words the Operator prints. */
export function etaClock(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  try {
    return new Date(t).toLocaleTimeString('en-US',
      { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
  } catch { return new Date(t).toISOString().slice(11, 16); }
}
