/* /api/driver/day-close — the one door a Saturday closes through (5.0H.66).

   Everything about this endpoint is shaped by the barn having no signal.

   THE PHONE HAS ALREADY WRITTEN THIS DOWN before the request is made, and the
   driver has already been told the day is closed. This is not the moment of
   closing; it is the moment the server finds out. So:

     - it is idempotent by write_key, because a queued event replays;
     - it accepts a close whose timestamp is hours or a day old, because that
       is what "no signal at the barn" means;
     - it never invents a time of its own for a physical fact.

   IT STILL REFUSES A CLOSE THAT WOULD RECORD SOMETHING UNTRUE. The phone owns
   the button; the server owns whether the row may exist. A close over an open
   stop, a handoff with no place, an exception with no reason — those are
   refused by name, and the phone keeps the queued event and shows the driver
   what is missing.

     POST { route_id, closed_at, return_kind, return_at, return_label,
            money_handoff, money_note, property_handoff, property_note,
            stops_total, stops_settled, write_key } */

import { handler, ok, badRequest, notFound, unauthorized, forbidden, readJson, requireDb }
  from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { newId, nowIso } from '../../_lib/db.mjs';
import { closeRefusal, recordedLate, dayCloseFor } from '../../_lib/day-close.mjs';
import { deriveRoute } from '../operator/learning.js';

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const url = new URL(context.request.url);
  const routeId = String(url.searchParams.get('route_id') || '').trim();
  if (!routeId) return badRequest('route_id is required');

  const route = await db.prepare(
    `SELECT id, driver_id, route_date FROM routes WHERE id = ?`).bind(routeId).first();
  if (!route) return notFound('No such route');
  if (route.driver_id !== who.driverId) return forbidden('That is not your route');

  const close = await dayCloseFor(db, routeId);
  return ok({
    route_id: routeId,
    closed: !!close,
    close: close || null,
    /* So the phone can stop saying WAITING TO SYNC the moment this is true,
       without needing to have kept the response to its own POST. */
    says: close ? 'This day is closed.' : 'This day has not been closed yet.'
  });
});

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const routeId = String(body.route_id || '').trim();
  if (!routeId) return badRequest('route_id is required');

  const route = await db.prepare(
    `SELECT id, driver_id, route_date, status, data_mode, practice_session_id
       FROM routes WHERE id = ?`).bind(routeId).first();
  if (!route) return notFound('No such route');

  /* PRACTICE CLOSES NOTHING. A day that was never worked cannot be finished,
     and a practice route must never produce a fact the Operator or the
     learning layer will read as a real Saturday. */
  if (route.practice_session_id) {
    return badRequest('That is a practice route. Nothing in Practice closes a real day.',
      { recorded: false });
  }

  /* ALREADY CLOSED IS NOT AN ERROR — it is the second delivery of the same
     event. Answered with the row that exists so the phone can stop waiting. */
  const existing = await dayCloseFor(db, routeId);
  if (existing) {
    return ok({ recorded: true, duplicate: true, route_id: routeId, close: existing,
      says: 'This day was already closed.' });
  }

  const stops = await db.prepare(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN status IN ('COMPLETE', 'CANCELED') THEN 1 ELSE 0 END) AS settled
       FROM route_stops WHERE route_id = ?`).bind(routeId).first();

  const refusal = closeRefusal({ route, driverId: who.driverId, stops, body });
  if (refusal) {
    return badRequest(refusal.says, { recorded: false, reason: refusal.reason,
      open: refusal.open ?? null });
  }

  /* THE PHONE'S CLOCK IS THE CLOSE TIME. The server's clock is when it heard.
     Conflating them would turn a Sunday-morning sync into a Sunday-morning
     shift end. Both are stored; neither is derived from the other. */
  const closedAt = String(body.closed_at || '').trim() || nowIso();
  const receivedAt = nowIso();
  const kind = String(body.return_kind || '').toUpperCase();
  const late = recordedLate({ routeDate: route.route_date, closedAt });

  const norm = (v) => {
    const s = String(v || '').trim().toUpperCase();
    return s === 'DONE' || s === 'EXCEPTION' ? s : null;
  };

  await db.prepare(
    `INSERT INTO route_day_close
       (route_id, driver_id, delivery_date, return_kind, return_at, return_label,
        return_basis, closed_at, received_at, closed_by, recorded_late,
        money_handoff, money_note, property_handoff, property_note,
        stops_total, stops_settled, write_key, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(route_id) DO NOTHING`
  ).bind(
    routeId, route.driver_id, route.route_date,
    kind, String(body.return_at || '').trim() || null,
    String(body.return_label || '').trim() || null,
    'DRIVER_CONFIRMED',
    closedAt, receivedAt, 'DRIVER', late ? 1 : 0,
    norm(body.money_handoff), String(body.money_note || '').trim() || null,
    norm(body.property_handoff), String(body.property_note || '').trim() || null,
    Number((stops && stops.total) || 0), Number((stops && stops.settled) || 0),
    String(body.write_key || '').trim() || null, receivedAt
  ).run();

  const close = await dayCloseFor(db, routeId);

  /* THE DAY IS OVER, SO ITS EVIDENCE IS COMPLETE (5.0H.70).
   *
   * This is the natural moment to turn a finished Saturday into learning
   * observations: every event that day will ever have now exists, it happens
   * exactly once per route, and it costs the driver and the Operator nothing.
   *
   * Before this, observations were only created when somebody opened the
   * learning screen with a date — so a real Saturday taught the system nothing
   * until a human went looking, and production had one real route and zero
   * observations.
   *
   * BEST-EFFORT, AND DELIBERATELY LAST. A driver at a barn with no signal has
   * already been told their day is closed; a statistics failure must never
   * turn that into an error. Derivation is idempotent and re-runnable from the
   * raw events, so the worst case is that it happens later instead.
   *
   * IT LEARNS NOTHING BY ITSELF. Every observation is graded ELIGIBLE,
   * QUARANTINED or EXCLUDED by the same rules as before, and no standard is
   * auto-applied by any path. */
  try {
    /* THIS ROUTE, NOT THE WHOLE CALENDAR DATE (5.0H.71). Sweeping the date
       meant the first driver to finish derived evidence about every driver
       still out on the road — and a stop that had not finished was written as a
       permanent sentinel that immutability then made uncorrectable. */
    await deriveRoute(db, routeId);
  } catch (e) { /* the day is closed; evidence can be derived again later */ }

  return ok({
    recorded: true, duplicate: false, route_id: routeId, close,
    recorded_late: late,
    says: late
      ? 'Recorded. This closes ' + route.route_date + ', and it is marked as ' +
        'confirmed afterwards rather than on the day.'
      : 'Day closed.'
  });
});
