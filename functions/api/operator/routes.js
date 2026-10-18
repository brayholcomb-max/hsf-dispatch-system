/* /api/operator/routes
     POST — create (or reuse) a DRAFT route for one driver on one date.
     GET  — list routes, optionally ?date=YYYY-MM-DD. */

import { handler, ok, badRequest, unauthorized, notFound, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { operatorGuard, OPERATOR_ACTOR } from '../../_lib/auth.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';

/* 5.0C: operator auth accepts an enrolled device token or the admin secret. */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const routeDate = String(body.route_date || '').trim();
  const driverId = String(body.driver_id || '').trim();
  if (!DATE_RE.test(routeDate)) return badRequest('route_date must be YYYY-MM-DD');
  if (!driverId) return badRequest('driver_id is required');

  const driver = await db.prepare(`SELECT id, active FROM drivers WHERE id = ?`).bind(driverId).first();
  if (!driver) return notFound('No such driver');
  if (!driver.active) return badRequest('That driver is not active');

  /* One route per driver per day (enforced by a unique index too). Creating
     the same route twice returns the existing one instead of erroring, so the
     operator UI can be careless about double taps. */
  const existing = await db.prepare(
    `SELECT * FROM routes WHERE route_date = ? AND driver_id = ?`
  ).bind(routeDate, driverId).first();
  /* A route an approval canceled because it emptied it (replan-after-drop-1) is this driver's row
     for the day; asking for a route again makes it a DRAFT, or the stops endpoint would refuse it. */
  if (existing && existing.status === 'CANCELED') {
    await db.prepare(`UPDATE routes SET status = 'DRAFT', updated_at = ? WHERE id = ? AND status = 'CANCELED'`)
      .bind(nowIso(), existing.id).run();
    return ok({ route: await db.prepare(`SELECT * FROM routes WHERE id = ?`).bind(existing.id).first(), created: false });
  }
  if (existing) return ok({ route: existing, created: false });

  const id = newId('rte');
  const ts = nowIso();
  await db.prepare(
    `INSERT INTO routes (id, route_date, driver_id, status, version, created_at, updated_at)
     VALUES (?, ?, ?, 'DRAFT', 0, ?, ?)`
  ).bind(id, routeDate, driverId, ts, ts).run();

  await audit(db, {
    actorType: OPERATOR_ACTOR, actorId: (actor && actor.identity) || 'operator', action: 'ROUTE_CREATE',
    entityType: 'route', entityId: id, after: { route_date: routeDate, driver_id: driverId }
  });

  const route = await db.prepare(`SELECT * FROM routes WHERE id = ?`).bind(id).first();
  return ok({ route, created: true });
});

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date');

  let sql =
    `SELECT r.*, d.display_name AS driver_name,
            (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id) AS stop_count
       FROM routes r JOIN drivers d ON d.id = r.driver_id`;
  const binds = [];
  if (date) { sql += ` WHERE r.route_date = ?`; binds.push(date); }
  sql += ` ORDER BY r.route_date DESC, d.display_name`;

  const { results = [] } = await db.prepare(sql).bind(...binds).all();
  return ok({ routes: results });
});
