/* WHERE THIS TRUCK IS — the Driver app's location endpoint (5.0H.50).
 *
 *   GET  /api/driver/location            → is sharing on, and what should the
 *                                          phone do about it
 *   POST /api/driver/location
 *        { action: 'START', route_id, date, provider }   → open a session
 *        { samples: [...] }                              → record fixes
 *        { action: 'STOP' }                              → close the session
 *
 * THE ENDPOINT IS THE POLICY BOUNDARY. A phone can be wrong, malicious, or
 * simply left running by a driver who forgot; none of that is allowed to result
 * in HSF holding location for someone who is not working. So:
 *
 *   - a sample outside an open session is REFUSED, not stored;
 *   - a session can only be opened against that driver's own approved route
 *     for a date that is not in the past;
 *   - every response tells the phone whether to keep sampling, so a device that
 *     has lost track of the day stops within one round trip;
 *   - a driver token can only ever address its own driver. There is no
 *     parameter on this endpoint that names another driver, so there is nothing
 *     to forge.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: mark anything delivered. A truck sitting in
 * a driveway is not a completed job (Part 14). Location is evidence about
 * travel, and the business facts still come from the driver's own actions. */

import { handler, requireDb, ok, badRequest, unauthorized, forbidden, notFound }
  from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { openSessionFor, startSession, stopTracking, recordSamples, lastGoodSample }
  from '../../_lib/tracking.mjs';
import { CADENCE, cadenceFor, freshness, PROVIDER_WORDS, haversineMetres }
  from '../../_lib/location.mjs';
import { businessToday } from '../../_lib/business-date.mjs';

const today = () => businessToday();
const PROVIDERS = ['NATIVE_BACKGROUND', 'WEB_FOREGROUND', 'MANUAL_TEST'];
/* Enough for a phone that has been in a dead zone for an hour at the driving
   cadence, and small enough that one request stays one request. */
const MAX_SAMPLES_PER_POST = 200;

async function readJson(request) {
  try { return await request.json(); } catch { return null; }
}

/* WHAT THE PHONE SHOULD DO NEXT, in the words the phone acts on. Sent with
   every answer so the device never has to infer it. */
function instruction(session) {
  if (!session) {
    return {
      tracking: false,
      say: 'Location sharing is off. It turns on by itself when you start your ' +
           'HSF route and turns off when the route is closed.',
      cadence: null
    };
  }
  return {
    tracking: true,
    session_id: session.id,
    provider: session.provider,
    say: 'Location sharing is on while your HSF route is active.',
    provider_says: PROVIDER_WORDS[session.provider] || PROVIDER_WORDS.NONE,
    cadence: CADENCE
  };
}

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const session = await openSessionFor(db, who.driverId);
  const current = session ? await lastGoodSample(db, session.id) : null;

  return ok({
    ...instruction(session),
    delivery_date: session ? session.delivery_date : null,
    started_at: session ? session.started_at : null,
    samples: session ? Number(session.sample_count || 0) : 0,
    last_sample_at: current ? current.recorded_at : null,
    freshness: freshness(current ? current.recorded_at : null)
  });
});

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const action = String(body.action || (body.samples ? 'SAMPLES' : '')).toUpperCase();

  /* ---- STOP: the driver, or the app, closing the day ---- */
  if (action === 'STOP') {
    const endedBy = ['DRIVER_STOPPED', 'ROUTE_COMPLETE'].includes(
      String(body.reason || '').toUpperCase())
      ? String(body.reason).toUpperCase() : 'DRIVER_STOPPED';
    const res = await stopTracking(db, who.driverId, endedBy);
    return ok({
      ...instruction(null),
      ...res,
      say: 'Location sharing is off. Nothing more is collected until your next ' +
           'HSF route.'
    });
  }

  /* ---- START: opening a session against real work ---- */
  if (action === 'START' || (!body.samples && body.route_id)) {
    const routeId = String(body.route_id || '').trim();
    if (!routeId) return badRequest('route_id is required to start location sharing');

    const route = await db.prepare(
      `SELECT id, driver_id, route_date, status, version FROM routes WHERE id = ?`
    ).bind(routeId).first();
    if (!route) return notFound('No such route');
    if (route.driver_id !== who.driverId) return forbidden('That is not your route');
    if (route.status !== 'APPROVED') {
      return badRequest('Location sharing starts when the route is sent, not before.');
    }
    /* A DAY THAT IS OVER IS OVER. Without this, a phone replaying an old route
       could open a session today for last Saturday and be tracked all afternoon. */
    if (String(route.route_date) < today()) {
      return badRequest('That route is in the past. Location sharing is for the ' +
                        'day you are working.');
    }

    const provider = PROVIDERS.includes(String(body.provider || '').toUpperCase())
      ? String(body.provider).toUpperCase() : 'WEB_FOREGROUND';
    const startedBy = ['DEPARTED', 'LOAD_LEFT_BARN', 'DRIVER_STARTED']
      .includes(String(body.started_by || '').toUpperCase())
      ? String(body.started_by).toUpperCase() : 'DRIVER_STARTED';

    const { session, created } = await startSession(db, {
      driverId: who.driverId, routeId: route.id, date: route.route_date,
      deviceId: who.deviceId, startedBy, provider,
      isPractice: body.practice === true
    });
    return ok({ ...instruction(session), created, delivery_date: session.delivery_date });
  }

  /* ---- SAMPLES ---- */
  const samples = Array.isArray(body.samples) ? body.samples : null;
  if (!samples) {
    return badRequest('Expected { samples: [...] }, { action: "START", route_id } ' +
                      'or { action: "STOP" }');
  }
  if (samples.length > MAX_SAMPLES_PER_POST) {
    return badRequest('Too many samples in one request. Send at most ' +
                      MAX_SAMPLES_PER_POST + '.');
  }

  const session = await openSessionFor(db, who.driverId);
  if (!session) {
    /* NOT AN ERROR THE PHONE SHOULD RETRY. The day is closed; anything still
       queued is history and the device must stop. Told plainly so a client with
       a full queue drops it rather than hammering. */
    return ok({
      ...instruction(null),
      accepted: 0,
      discarded: samples.length,
      why: 'No location sharing session is open for this driver, so these were ' +
           'not recorded.'
    });
  }

  const result = await recordSamples(db, session, samples);

  /* HOW OFTEN TO SAMPLE NEXT, answered from where the driver actually is. The
     phone applies it; sending it back means the policy lives in one place and a
     change reaches every device without an app update. */
  let metresToTarget = null;
  if (result.current && body.target &&
      Number.isFinite(Number(body.target.lat)) && Number.isFinite(Number(body.target.lng))) {
    metresToTarget = haversineMetres(result.current.lat, result.current.lng,
                                     Number(body.target.lat), Number(body.target.lng));
  }
  const next = cadenceFor({
    speed_mps: result.current ? result.current.speed_mps : null,
    metres_to_target: metresToTarget
  });

  return ok({
    ...instruction(session),
    accepted: result.accepted,
    quarantined: result.quarantined,
    current: result.current
      ? { lat: result.current.lat, lng: result.current.lng, at: result.current.recorded_at }
      : null,
    next_sample: next,
    freshness: freshness(result.current ? result.current.recorded_at : null)
  });
});
