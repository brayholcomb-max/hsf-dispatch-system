/* /api/driver/readiness — the departure checklist, and the gate on leaving.

   The checklist is not a reminder. START ROUTE / LEAVE BARN fails closed until
   the required items are confirmed, and the refusal names the exact missing
   item rather than saying "please complete the checklist" — a driver at 7am
   should not have to go and count which box is empty.

   Route approval is deliberately NOT gated on this: the Operator approves the
   night before, when nobody has fuel in the truck yet. Leaving is the gate.

     GET  ?date=YYYY-MM-DD                     → this driver's checklist
     POST { item_key, state, note, write_key } → record one confirmation
     POST { action: 'DEPART', route_id }       → try to leave the barn */

import { handler, ok, badRequest, unauthorized, forbidden, readJson, requireDb }
  from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { newId, nowIso, auditStatement } from '../../_lib/db.mjs';
import { readinessState, returnState, confirmStatements, DEPARTURE_ITEMS, RETURN_ITEMS }
  from '../../_lib/readiness.mjs';

const today = () => new Date().toISOString().slice(0, 10);

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const url = new URL(context.request.url);
  const date = url.searchParams.get('date') || today();
  const state = await readinessState(db, who.driverId, date);

  const departure = await db.prepare(
    `SELECT route_id, released_by, released_at, departed_at, blocked_reason
       FROM route_departures WHERE driver_id = ? AND delivery_date = ?`
  ).bind(who.driverId, date).first();

  return ok({
    delivery_date: date,
    ...state,
    departed: !!(departure && departure.departed_at),
    departed_at: departure ? departure.departed_at : null,
    /* Carries its OWN state. Sending the bare definitions made the Driver app
       read the departure row for a shared key and draw the shirt as returned
       when the driver had only confirmed they were carrying it. */
    return_items: await returnState(db, who.driverId, date)
  });
});

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const date = String(body.date || today());

  /* ---- leaving the barn ---- */
  if (String(body.action || '').toUpperCase() === 'DEPART') {
    const routeId = String(body.route_id || '').trim();
    if (!routeId) return badRequest('route_id is required to leave');

    const route = await db.prepare(
      `SELECT id, driver_id, status, route_date FROM routes WHERE id = ?`).bind(routeId).first();
    if (!route) return badRequest('No such route');
    if (route.driver_id !== who.driverId) return forbidden('That is not your route');
    if (route.status !== 'APPROVED') {
      return badRequest('That route has not been approved yet. Nothing was changed.',
        { blocked: true, reason: 'ROUTE_NOT_APPROVED' });
    }

    const state = await readinessState(db, who.driverId, route.route_date || date);
    if (!state.ready) {
      /* Refusal is recorded, so "I said I was ready" and "the app said I was
         not" cannot both be true later. Nothing else is mutated. */
      await db.prepare(
        `INSERT INTO route_departures
           (id, route_id, driver_id, delivery_date, blocked_reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (route_id) DO UPDATE SET
           blocked_reason = excluded.blocked_reason, updated_at = excluded.updated_at`
      ).bind(newId('dep'), routeId, who.driverId, route.route_date || date,
        state.summary, nowIso(), nowIso()).run();

      return badRequest(state.summary, {
        blocked: true,
        reason: 'DEPARTURE_CHECKLIST_INCOMPLETE',
        missing: state.missing,
        problems: state.problems,
        departed: false
      });
    }

    const ts = nowIso();
    await db.batch([
      db.prepare(
        `INSERT INTO route_departures
           (id, route_id, driver_id, delivery_date, departed_at, blocked_reason,
            write_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)
         ON CONFLICT (route_id) DO UPDATE SET
           departed_at = COALESCE(route_departures.departed_at, excluded.departed_at),
           blocked_reason = NULL, updated_at = excluded.updated_at`
      ).bind(newId('dep'), routeId, who.driverId, route.route_date || date, ts,
        body.write_key || null, ts, ts),
      auditStatement(db, {
        actorType: 'DRIVER', actorId: who.driverId, action: 'ROUTE_DEPARTED',
        entityType: 'route', entityId: routeId, after: { departed_at: ts }
      })
    ]);

    const after = await db.prepare(
      `SELECT departed_at FROM route_departures WHERE route_id = ?`).bind(routeId).first();
    return ok({ departed: true, departed_at: after && after.departed_at,
      note: 'Have a good one. The Operator can see you have left.' });
  }

  /* ---- one checklist confirmation ---- */
  const itemKey = String(body.item_key || '').trim().toUpperCase();
  const phase = String(body.phase || 'DEPARTURE').toUpperCase();
  const known = (phase === 'RETURN' ? RETURN_ITEMS : DEPARTURE_ITEMS)
    .some((i) => i.key === itemKey);
  if (!known) return badRequest('Unknown checklist item');

  const state = String(body.state || 'CONFIRMED').toUpperCase();
  if (['CONFIRMED', 'PENDING', 'NOT_APPLICABLE', 'PROBLEM'].indexOf(state) === -1) {
    return badRequest('state must be CONFIRMED, PENDING, NOT_APPLICABLE or PROBLEM');
  }
  if (state === 'PROBLEM' && !String(body.note || '').trim()) {
    return badRequest('Say what the problem is, so the Operator can fix it');
  }

  await db.batch(confirmStatements(db, {
    driverId: who.driverId, date, routeId: body.route_id || null,
    itemKey, state, note: body.note, phase,
    actorType: 'DRIVER', actorId: who.driverId, writeKey: body.write_key
  }));

  /* The SAME shape the GET returns, including the return-phase state. The
     Driver app replaces its whole readiness object with this response, so a
     POST that answered with departure state only made the return checklist
     forget itself the moment a driver ticked one item on it. */
  const fresh = await readinessState(db, who.driverId, date);
  const departure = await db.prepare(
    `SELECT route_id, released_by, released_at, departed_at, blocked_reason
       FROM route_departures WHERE driver_id = ? AND delivery_date = ?`
  ).bind(who.driverId, date).first();
  return ok({
    delivery_date: date, ...fresh,
    departed: !!(departure && departure.departed_at),
    departed_at: departure ? departure.departed_at : null,
    return_items: await returnState(db, who.driverId, date)
  });
});
