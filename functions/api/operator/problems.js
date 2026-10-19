/* /api/operator/problems — the exception queue.

   The rule that makes this useful: a NORMAL SUCCESSFUL DELIVERY CREATES
   NOTHING HERE. Routine completions update state quietly (see
   functions/api/driver/events.js). Only things that may need the operator to
   act become problems:
     UNPAID · payment mismatch / unclear electronic payment · reload / not
     enough wood · cancellation · customer complaint · damage/safety · unusual
     price · a material order change that moves logistics · a correction that
     changes money or logistics · route/timing issue affecting another customer
     · explicit HELP/RELOAD driver events.

     GET  ?status=OPEN|RESOLVED|ALL
     POST { exception_id, action: RESOLVE, note }  → resolve one
     POST { route_stop_id, type, severity, message } → open one by hand */

import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const status = (url.searchParams.get('status') || 'OPEN').toUpperCase();

  let where = '';
  if (status === 'OPEN') where = 'WHERE e.resolved = 0';
  else if (status === 'RESOLVED') where = 'WHERE e.resolved = 1';

  const { results = [] } = await db.prepare(
    `SELECT e.*,
            s.stop_sequence, s.status AS stop_status,
            o.customer_name, o.phone, o.address, o.package, o.service,
            r.route_date, d.display_name AS driver_name,
            /* NOW's road-problem banner calls the driver (operator-redesign-1, O8). Operator-only endpoint. */
            d.id AS driver_id, d.phone AS driver_phone
       FROM exceptions e
       LEFT JOIN route_stops s ON s.id = e.route_stop_id
       LEFT JOIN routes r ON r.id = s.route_id
       LEFT JOIN orders o ON o.id = COALESCE(s.order_id, e.order_id)
       LEFT JOIN drivers d ON d.id = r.driver_id
       ${where}
      ORDER BY e.resolved,
               CASE e.severity WHEN 'CRITICAL' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END,
               e.created_at DESC
      LIMIT 200`
  ).all();

  const counts = await db.prepare(
    `SELECT
       SUM(CASE WHEN resolved = 0 THEN 1 ELSE 0 END) AS open_count,
       SUM(CASE WHEN resolved = 0 AND severity = 'CRITICAL' THEN 1 ELSE 0 END) AS critical_count
     FROM exceptions`
  ).first();

  /* A CAP THAT DOES NOT SAY SO READS AS A COMPLETE LIST.

     This is the screen the Operator works the day from. It returns the 200 most
     urgent problems and has always returned only that; `open_count` above is the
     real total, so on a bad week the two silently disagree and the list looks
     finished while problems sit below the cut. Say it. */
  const shown = results.length;
  const openTotal = Number((counts && counts.open_count) || 0);
  const truncated = shown >= 200 && openTotal > shown;

  return ok({
    status,
    open_count: openTotal,
    critical_count: (counts && counts.critical_count) || 0,
    problems: results,
    showing: shown,
    truncated,
    truncated_note: truncated
      ? 'Showing the ' + shown + ' most urgent of ' + openTotal + ' open problems. ' +
        'Clear some of these and the rest appear.'
      : null
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const ts = nowIso();

  if (body.exception_id) {
    const exc = await db.prepare(`SELECT * FROM exceptions WHERE id = ?`).bind(body.exception_id).first();
    if (!exc) return notFound('No such problem');
    const resolve = String(body.action || 'RESOLVE').toUpperCase() === 'RESOLVE';
    await db.prepare(
      `UPDATE exceptions SET resolved = ?, resolved_at = ?, resolved_by = ?, resolution_note = ? WHERE id = ?`
    ).bind(resolve ? 1 : 0, resolve ? ts : null, 'operator', body.note || null, body.exception_id).run();
    await audit(db, {
      actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator', action: resolve ? 'PROBLEM_RESOLVE' : 'PROBLEM_REOPEN',
      entityType: 'exception', entityId: body.exception_id,
      before: { resolved: exc.resolved }, after: { resolved: resolve ? 1 : 0, note: body.note || null }
    });
    return ok({ exception_id: body.exception_id, resolved: resolve });
  }

  if (!body.type) return badRequest('type is required to open a problem');
  const id = newId('exc');
  await db.prepare(
    `INSERT INTO exceptions (id, route_stop_id, order_id, severity, type, message, resolved, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
  ).bind(id, body.route_stop_id || null, body.order_id || null,
    String(body.severity || 'WARN').toUpperCase(), String(body.type), body.message || null, ts).run();

  await audit(db, {
    actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator', action: 'PROBLEM_OPEN',
    entityType: 'exception', entityId: id, after: { type: body.type, severity: body.severity }
  });
  return ok({ exception_id: id });
});
