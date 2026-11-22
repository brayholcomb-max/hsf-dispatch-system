/* WHERE THIS TRUCK IS — the Driver app's location endpoint (5.0H.50).
 *
 *   GET  /api/driver/location            → is sharing on, and what should the
 *                                          phone do about it
 *   POST /api/driver/location
 *        { action: 'START', route_id, date, provider }   → open a session
 *        { samples: [...] }                              → record fixes
 *        { action: 'STOP' }                              → close the session
 *        { action: 'APP_STATE', state: 'HIDDEN'|'VISIBLE', at } → the app left / came back to
 *                                                          the screen (driver-location-1)
 *        { action: 'PERMISSION', provider, permission, precision, services, low_power, error }
 *                                                        → what the phone says it is allowed to
 *                                                          do (release-c location). Any time, with
 *                                                          or without a route: it is a fact about the
 *                                                          phone, never a position.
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
import { openSessionFor, startSession, stopTracking, recordSamples, lastGoodSample,
         recordAppState } from '../../_lib/tracking.mjs';
import { loadActivityModel, driverDayLocation } from '../../_lib/where-trucks.mjs';
import { activityAt } from '../../_lib/location-activity.mjs';
import { CADENCE, cadenceFor, freshness, PROVIDER_WORDS, haversineMetres }
  from '../../_lib/location.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { recordLocationPermission, recordLocationHealth } from '../../_lib/location-permission.mjs';
import { eventsInBackground } from '../../_lib/operator-events.mjs';
import { geofenceArrival } from '../../_lib/barn-checkin.mjs';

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

  /* ---- APP_STATE: the app left the screen, or came back (driver-location-1) ----
     Sent with keepalive as the page is hidden, so it usually arrives even as the phone locks.
     Recorded only against an open session: it is a fact about a route in progress. */
  if (action === 'APP_STATE') {
    const session = await openSessionFor(db, who.driverId);
    if (!session) return ok({ ...instruction(null), recorded: false });
    const res = await recordAppState(db, session, body.state, String(body.at || '') || undefined);
    return ok({ ...instruction(session), ...res });
  }

  /* ---- PERMISSION: Always / While Using / off, as the phone knows it (release-c location) ----
     Stored only when it changed. A change can raise or clear the Operator's card and push at once. */
  if (action === 'PERMISSION') {
    const res = await recordLocationPermission(db, { driverId: who.driverId, deviceId: who.deviceId || null,
      report: body });
    if (res.changed) eventsInBackground(context, db);
    return ok({ recorded: !!res.recorded, state: res.state || null });
  }

  /* ---- HEALTH: what the iPhone app's location engine says when the app comes back to the screen (live-track-1) ----
     Stored only when it changed, like PERMISSION. Never a position. REARM means the app found its engine stopped
     during an open session and started it again. */
  if (action === 'HEALTH') {
    const res = await recordLocationHealth(db, { driverId: who.driverId, deviceId: who.deviceId || null, report: body });
    return ok({ recorded: !!res.recorded, state: res.state || null });
  }

  /* ---- STOP: the driver, or the app, closing the day ---- */
  if (action === 'STOP') {
    /* DAY_CLOSED is FINISH DAY. It used to arrive here and be filed as DRIVER_STOPPED, which
       made a normal end of day read as a driver turning location off. */
    const endedBy = ['DRIVER_STOPPED', 'ROUTE_COMPLETE', 'DAY_CLOSED'].includes(
      String(body.reason || '').toUpperCase())
      ? String(body.reason).toUpperCase() : 'DRIVER_STOPPED';
    const res = await stopTracking(db, who.driverId, endedBy);
    if (res.ended && endedBy === 'DRIVER_STOPPED') eventsInBackground(context, db);
    if (res.ended) {
      const row = await db.prepare(
        `SELECT delivery_date FROM driver_tracking_sessions WHERE id = ?`).bind(res.session_id).first();
      if (row) await driverDayLocation(db, who.driverId, row.delivery_date, { persist: 'ALWAYS' }).catch(() => {});
    }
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
    /* A FINISHED DAY IS FINISHED (driver-location-1). A phone replaying a queued START after
       FINISH DAY must not reopen tracking for the rest of the evening. */
    const closed = await db.prepare(
      `SELECT closed_at FROM route_day_close WHERE route_id = ?`).bind(route.id).first()
      .catch(() => null);
    if (closed) {
      return ok({ ...instruction(null), created: false, refused: 'DAY_CLOSED',
        say: 'This day is finished. Location sharing stays off.' });
    }

    const provider = PROVIDERS.includes(String(body.provider || '').toUpperCase())
      ? String(body.provider).toUpperCase() : 'WEB_FOREGROUND';
    /* AUTO_LEFT_BARN (live-track-1): the phone saw itself leave the barn with no GO tapped. It opens sharing only; the
       departure (pay, the day) is still his own GO. */
    /* BARN_CHECKIN (barn-checkin-1): "I'm at the barn" turns sharing on, so the barn taps that follow can be judged
       against where the phone was and the truck's arrival can be seen by the server (barn-checkin.mjs). */
    const startedBy = ['DEPARTED', 'LOAD_LEFT_BARN', 'DRIVER_STARTED', 'AUTO_LEFT_BARN', 'BARN_CHECKIN']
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

  /* WHAT THE DRIVER WAS DOING when each fix was taken, from his own events (driver-location-1).
     One read of the day per batch, not per fix. */
  let activityFor = null;
  try {
    const model = await loadActivityModel(db, who.driverId, session.delivery_date);
    if (model.route) activityFor = (iso) => activityAt(model.timeline, Date.parse(iso));
  } catch { activityFor = null; }

  const result = await recordSamples(db, session, samples, { activityFor });
  /* AT THE BARN, SEEN BY THE PHONE (barn-checkin-1): the first good fix on the barn property before the truck first left,
     from sharing that did not start because he left, is his barn arrival from the server. One per route, cheap when it
     already has one, never a reason to fail the samples. */
  if (result.accepted > 0) await geofenceArrival(db, { session }).catch(() => null);
  /* THE DAY'S SUMMARY IS KEPT HERE, WHERE THE POSITIONS ARRIVE (ops-fixes-1). It used to be written by the Operator's
     NOW screen reading it, so a read changed data. driverDayLocation's own throttle (status changed, or new samples
     and five minutes passed) keeps this to one write in a few minutes. Off the response, and never a reason to fail. */
  if (result.accepted > 0) {
    const keep = db.prepare(
      `SELECT status, computed_at FROM driver_location_day_summary WHERE driver_id = ? AND delivery_date = ?`)
      .bind(who.driverId, session.delivery_date).first()
      .then((row) => (row && row.status === 'OPEN' && Date.now() - Date.parse(row.computed_at) < 5 * 60000
        ? null : driverDayLocation(db, who.driverId, session.delivery_date, { persist: true })))
      .catch(() => {});
    if (context.waitUntil) context.waitUntil(keep); else await keep;
  }
  /* The app said it is on screen (it is: it is sending). */
  if (body.app_state) {
    await recordAppState(db, session, body.app_state, String(body.app_state_at || '') || undefined)
      .catch(() => {});
  }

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
    speed_mps: result.cadence_speed_mps !== null && result.cadence_speed_mps !== undefined
      ? result.cadence_speed_mps : (result.current ? result.current.speed_mps : null),
    metres_to_target: metresToTarget
  });

  return ok({
    ...instruction(session),
    accepted: result.accepted,
    quarantined: result.quarantined,
    current: result.current
      ? { lat: result.current.lat, lng: result.current.lng, at: result.current.recorded_at,
          speed_mps: result.current.speed_mps ?? null,
          speed_basis: result.current.speed_basis || null }
      : null,
    next_sample: next,
    freshness: freshness(result.current ? result.current.recorded_at : null)
  });
});
