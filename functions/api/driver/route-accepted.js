/* THE PHONE SAYS IT IS WORKING FROM THE NEW ROUTE (5.0H.57, Part 39).
 *
 * `route_downloads` already records that a device FETCHED a version. When Harlan
 * sends a time-sensitive change — a customer added at 11:30 who has been
 * promised an afternoon — that is not the fact he needs. A fetch says the bytes
 * arrived. It does not say the driver has taken the update, and the difference
 * is whether he picks up the telephone.
 *
 * TWO STATES, because there are genuinely two:
 *
 *   WAITING   the phone has the newer route and is holding it, because the
 *             driver is parked at a customer or driving to one. This is the
 *             app behaving correctly, and Harlan should see it as "he has it,
 *             he will take it at the next stop" rather than as silence.
 *   APPLIED   he has taken it and is working from it.
 *
 * NO LOCATION, NO GPS, NOTHING ABOUT THE PERSON. A route id, a version, and a
 * word.
 */

import { handler, ok, badRequest, unauthorized, forbidden, readJson, requireDb }
  from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { newId, nowIso } from '../../_lib/db.mjs';

const STATES = ['APPLIED', 'WAITING'];

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const routeId = String(body.route_id || '').trim();
  const version = Number(body.route_version);
  const state = String(body.state || 'APPLIED').toUpperCase();

  if (!routeId) return badRequest('route_id is required');
  if (!Number.isFinite(version) || version < 1) return badRequest('route_version is required');
  if (!STATES.includes(state)) return badRequest('state must be APPLIED or WAITING');

  /* A DRIVER MAY ONLY SPEAK FOR HIS OWN ROUTE. */
  const route = await db.prepare(
    `SELECT id, driver_id, route_date, version FROM routes WHERE id = ?`
  ).bind(routeId).first();
  if (!route) return badRequest('No such route');
  if (route.driver_id !== who.driverId) {
    return badRequest('That is not your route');
  }

  /* IDEMPOTENT BY CONSTRUCTION. A phone that reloads, or replays a queue,
     is stating the same fact again — not accepting the route twice. The
     unique index is the arbiter rather than a read-then-write. */
  await db.prepare(
    `INSERT OR IGNORE INTO route_version_accepted
       (id, route_id, route_version, driver_id, device_id, delivery_date,
        state, accepted_at, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(newId('rva'), routeId, version, who.driverId, who.deviceId || null,
    route.route_date, state, nowIso(),
    String(body.recorded_at || '').trim() || null).run();

  return ok({ recorded: true, route_version: version, state });
});
