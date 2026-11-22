/* /api/driver/barn-checkin — "I'm at the barn" (barn-checkin-1, owner Bray, Sun 2026-11-22).
 *
 * "These guys need to login when they get to the barn." The first thing the phone asks on the route's morning, before the
 * gear and before loading. One tap, with the phone's fix when it has one.
 *
 *   GET  ?date=YYYY-MM-DD   → his check-in for that day, if any: { checked_in, at, clock, verdict, distance_m }
 *   POST { date, route_id?, client_at, write_key, position: { lat, lng, accuracy_m, at } | null }
 *        → recorded as a BARN_ARRIVAL in shift_events (evidence CHECKIN:TAP) with where the phone was judged beside it:
 *          ON_SITE, OFF_SITE, NO_LOCATION or BARN_NOT_MAPPED (barn-checkin.mjs). A replay with the same write key is the
 *          same row.
 *
 * NEVER A REFUSAL FOR WHERE HE IS. An OFF_SITE or NO_LOCATION check-in is recorded and said back to him plainly; the
 * office sees it flagged, and an OFF_SITE one is never his barn arrival. Only his own approved, real route (never
 * Practice); a tap on another day than the route's is not stored (200, recorded: false). */
import { handler, ok, badRequest, notFound, unauthorized, forbidden, readJson, requireDb } from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { nowIso } from '../../_lib/db.mjs';
import { recordCheckin, checkinFor } from '../../_lib/barn-checkin.mjs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function routeFor(db, driverId, date, routeId = null) {
  const { results = [] } = await db.prepare(
    `SELECT id, driver_id, route_date, status, data_mode, practice_session_id, load_count FROM routes
      WHERE driver_id = ? AND route_date = ? AND status = 'APPROVED' AND practice_session_id IS NULL
      ORDER BY version DESC, rowid DESC`).bind(driverId, date).all();
  if (routeId) return results.find((r) => r.id === routeId) || results[0] || null;
  return results[0] || null;
}

const SAYS = {
  ON_SITE: 'Checked in at the barn.',
  OFF_SITE: 'Checked in, but your phone is not at the barn. HSF sees where your phone was. If you are at the barn, ' +
    'tap again when you have a good signal.',
  NO_LOCATION: 'Checked in. Your phone could not say where it is, so HSF will see your location when it can.',
  BARN_NOT_MAPPED: 'Checked in.'
};

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);
  const date = String(new URL(context.request.url).searchParams.get('date') || '');
  if (!DATE.test(date)) return badRequest('date must be YYYY-MM-DD');
  const route = await routeFor(db, who.driverId, date);
  if (!route) return ok({ checked_in: false, route_id: null, date });
  const c = await checkinFor(db, route.id);
  return ok({ checked_in: !!c, route_id: route.id, date, ...(c ? { at: c.at, clock: c.clock, verdict: c.verdict,
    distance_m: c.distance_m } : {}) });
});

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const date = String(body.date || '');
  if (!DATE.test(date)) return badRequest('date must be YYYY-MM-DD');
  const route = await routeFor(db, who.driverId, date, String(body.route_id || '').trim() || null);
  if (!route) return notFound('You have no route on ' + date + '.');
  const r = await recordCheckin(db, { route, driverId: who.driverId, deviceId: who.deviceId || null,
    clientAt: body.client_at || null, receivedAt: nowIso(), writeKey: String(body.write_key || '').trim() || null,
    position: body.position || null });
  if (!r.recorded && !r.already_recorded) {
    return ok({ recorded: false, reason: r.reason || null, route_id: route.id,
      says: r.reason === 'NOT_THAT_DAY' ? 'That check-in was for a different day, so it was not added.' : 'Not recorded.' });
  }
  const c = await checkinFor(db, route.id);
  return ok({ recorded: r.recorded, already_recorded: !!r.already_recorded, route_id: route.id, at: r.at,
    verdict: r.verdict, distance_m: r.distance_m, flags: r.flags,
    first_check_in: c ? { at: c.at, clock: c.clock, verdict: c.verdict } : null,
    says: SAYS[r.verdict] || 'Checked in.' });
});
