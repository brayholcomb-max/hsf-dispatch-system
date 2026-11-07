/* POST /api/operator/door-outcome — "Customer canceled / refused at the door", said by the Operator (live-dispatch-1).
 *
 *   POST { stop_id }                         or { order_id, date }
 *        + { outcome: CANCELED_AT_DOOR | REFUSED_AT_DOOR, reason_code: CHANGED_MIND | ... | OTHER, reason: "words" }
 *
 * The same close the driver's phone makes (door-outcome.mjs): the stop CANCELED with $0 and the reason, kept on the
 * route for good, the order canceled, one card. For the call where the driver phones HSF instead of tapping, and for
 * a stop HSF already canceled from the order (production's Dan, 11/7), where it only adds the outcome and the reason.
 * A delivered stop is refused: a delivery that happened is corrected, not canceled. */

import { handler, ok, badRequest, notFound, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { auditStatement, nowIso } from '../../_lib/db.mjs';
import { OPERATOR_ACTOR } from '../../_lib/auth.mjs';
import { readDoorOutcome, closeAtDoorStatements, doorOutcomeWords, DOOR_REASONS } from '../../_lib/door-outcome.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  return ok({ reasons: Object.entries(DOOR_REASONS).map(([code, words]) => ({ code, words })) });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const said = readDoorOutcome(body);
  if (said.error) return badRequest(said.error, { field: 'reason' });

  const stopId = String(body.stop_id || '').trim();
  const orderId = String(body.order_id || '').trim();
  const date = String(body.date || '').trim();
  let stop = null;
  const cols = `s.id, s.order_id, s.status, s.door_outcome, r.route_date, r.driver_id, d.display_name AS driver_name,
                o.customer_name`;
  const from = `FROM route_stops s JOIN routes r ON r.id = s.route_id LEFT JOIN drivers d ON d.id = r.driver_id
                JOIN orders o ON o.id = s.order_id`;
  if (stopId) {
    stop = await db.prepare(`SELECT ${cols} ${from} WHERE s.id = ?`).bind(stopId).first();
  } else if (orderId && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    stop = await db.prepare(`SELECT ${cols} ${from} WHERE s.order_id = ? AND r.route_date = ? AND r.status != 'CANCELED'
      ORDER BY CASE s.status WHEN 'PENDING' THEN 0 WHEN 'CANCELED' THEN 1 ELSE 2 END LIMIT 1`).bind(orderId, date).first();
  } else {
    return badRequest('Say which stop (stop_id), or the order and its day.');
  }
  if (!stop) return notFound('That stop is not on a route.');
  const st = String(stop.status || '').toUpperCase();
  if (st === 'COMPLETE') {
    return fail(409, 'ALREADY_DELIVERED', (stop.customer_name || 'That customer') + ' was delivered. A delivery that ' +
      'happened is corrected on the order, not canceled. Nothing was changed.', { changed: false });
  }
  if (st !== 'PENDING' && st !== 'CANCELED') {
    return fail(409, 'STOP_NOT_OPEN', 'That stop is ' + st.toLowerCase() + '. Nothing was changed.', { changed: false });
  }
  const ts = nowIso();
  const statements = closeAtDoorStatements(db, { stop, outcome: said.outcome, reason: said.reason, by: 'OPERATOR', ts,
    name: stop.customer_name, driverName: stop.driver_name });
  statements.push(auditStatement(db, { actorType: OPERATOR_ACTOR, actorId: (actor && actor.identity) || 'operator',
    action: 'DOOR_OUTCOME', entityType: 'route_stop', entityId: stop.id,
    before: { status: stop.status, door_outcome: stop.door_outcome || null },
    after: { status: 'CANCELED', door_outcome: said.outcome, reason: said.reason } }));
  try {
    await db.batch(statements);
  } catch (err) {
    return fail(500, 'NOT_APPLIED', 'Nothing was changed. ' + String((err && err.message) || err), { changed: false });
  }
  const first = String(stop.driver_name || '').split(' ')[0] || 'the driver';
  return ok({ changed: true, stop_id: stop.id, order_id: stop.order_id, outcome: said.outcome, reason: said.reason,
    says: (stop.customer_name || 'The customer') + ' ' + doorOutcomeWords(said.outcome) + '. $0 for this stop; it stays ' +
      'on ' + first + '’s route as closed. Any wood for it is still on his truck.' });
});
