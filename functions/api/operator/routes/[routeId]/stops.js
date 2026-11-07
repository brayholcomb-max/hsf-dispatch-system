/* POST /api/operator/routes/:routeId/stops — assign orders to positions.

   Two shapes:
     { order_id, stop_sequence }         → add or move one order
     { stops: [{ order_id, stop_sequence }, …] } → set the whole route

   Safety rules that matter more than convenience:
     * An order already on ANOTHER route for the same date is refused. One
       real delivery can never be handed to two drivers.
     * A stop that a driver has already worked (status changed, or any
       completion event recorded) is never removed by a "set the whole route"
       call — removing it would cascade-delete reported facts. The call fails
       with the list of stops it refused to drop. */

import { handler, ok, badRequest, unauthorized, notFound, conflict, fail, readJson, requireDb }
  from '../../../../_lib/http.mjs';
import { isWorked, isClosedAtDoor } from '../../../../_lib/worked.mjs';
import { requireOperator } from '../../../../_lib/guard.mjs';
import { operatorGuard, OPERATOR_ACTOR } from '../../../../_lib/auth.mjs';
import { newId, nowIso, auditStatement } from '../../../../_lib/db.mjs';

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const routeId = context.params.routeId;

  const route = await db.prepare(`SELECT * FROM routes WHERE id = ?`).bind(routeId).first();
  if (!route) return notFound('No such route');
  if (route.status === 'CANCELED') return badRequest('That route is canceled');

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const incoming = Array.isArray(body.stops)
    ? body.stops
    : (body.order_id ? [{ order_id: body.order_id, stop_sequence: body.stop_sequence }] : null);
  if (!incoming || !incoming.length) return badRequest('Provide order_id or a non-empty stops array');

  const replaceWholeRoute = Array.isArray(body.stops);

  /* Validate every order first: no partial application. */
  const normalized = [];
  for (let i = 0; i < incoming.length; i++) {
    const orderId = String(incoming[i].order_id || '').trim();
    if (!orderId) return badRequest('Every stop needs an order_id');
    const seqRaw = incoming[i].stop_sequence;
    const seq = Number.isFinite(Number(seqRaw)) ? Number(seqRaw) : (i + 1);

    const order = await db.prepare(`SELECT id, order_status FROM orders WHERE id = ?`).bind(orderId).first();
    if (!order) return notFound('No such order: ' + orderId);
    if (order.order_status === 'CANCELED') return badRequest('Order is canceled: ' + orderId);
    /* A DELIVERED ORDER IS NOT A NEW JOB — BUT KEEPING ONE IS NOT REDELIVERY.

       CANCELED was refused here and COMPLETED was not, so a customer who had
       already had their firewood could be added back to a route and delivered a
       second time.

       The first version of this check refused EVERY completed order, and that
       was worse than the hole it closed: the Operator's reorder submits the
       WHOLE route, so after the first delivery of the day nothing could be
       rearranged at all — including moving a later customer earlier to rescue a
       promised time. The refusal is scoped to what is actually wrong: a
       completed order that has no completed stop on this route's date, which
       means it is being added rather than kept. */
    if (order.order_status === 'COMPLETED') {
      const already = await db.prepare(
        `SELECT s.id FROM route_stops s
           JOIN routes r ON r.id = s.route_id
          WHERE s.order_id = ? AND r.route_date = ? AND s.status = 'COMPLETE'`
      ).bind(orderId, route.route_date).first();
      if (!already) {
        return badRequest('That order has already been delivered. Adding it to a ' +
          'route would send a driver to deliver it twice. If they ordered again, ' +
          'that is a new order.', { changed: false, order_id: orderId });
      }
    }

    /* Already assigned elsewhere on the same date? */
    const elsewhere = await db.prepare(
      `SELECT s.id, s.route_id, r.driver_id
         FROM route_stops s JOIN routes r ON r.id = s.route_id
        WHERE s.order_id = ? AND s.route_id != ? AND r.route_date = ? AND r.status != 'CANCELED'`
    ).bind(orderId, routeId, route.route_date).first();
    if (elsewhere) {
      return conflict('That order is already on another route for ' + route.route_date, {
        order_id: orderId, other_route_id: elsewhere.route_id, other_driver_id: elsewhere.driver_id
      });
    }
    normalized.push({ orderId, seq });
  }

  const ts = nowIso();
  /* Every write this request makes, collected and committed as one. */
  const statements = [];

  if (replaceWholeRoute) {
    const keep = new Set(normalized.map((s) => s.orderId));
    const { results: current = [] } = await db.prepare(
      `SELECT s.id, s.order_id, s.status, s.door_outcome,
              (SELECT COUNT(*) FROM completion_events e
                WHERE e.route_stop_id = s.id
                  AND e.event_type NOT IN ('CANCELLATION', 'ORDER_CHANGE')) AS event_count
         FROM route_stops s WHERE s.route_id = ?`
    ).bind(routeId).all();

    /* One shared predicate — see _lib/worked.mjs. A CANCELED stop is not work,
       and treating it as work made it impossible to re-arrange the route around
       a customer who had called off. */
    const worked = current.filter((s) =>
      !keep.has(s.order_id) && isWorked(s.status, s.event_count));
    if (worked.length) {
      return conflict('Some stops have already been worked and were not removed', {
        protected_stop_ids: worked.map((s) => s.id),
        protected_order_ids: worked.map((s) => s.order_id)
      });
    }
    for (const s of current) {
      /* A stop closed at the door stays on the route as it is (live-dispatch-1): never deleted, never refused. */
      if (isClosedAtDoor(s.status, s.event_count, s.door_outcome)) continue;
      if (!keep.has(s.order_id)) {
        statements.push(db.prepare(`DELETE FROM route_stops WHERE id = ?`).bind(s.id));
      }
    }
  }

  /* Upsert each assignment. The unique index on (route_id, order_id) is what
     makes a double tap a move instead of a duplicate stop. */
  const applied = [];
  for (const s of normalized) {
    const existing = await db.prepare(
      `SELECT id FROM route_stops WHERE route_id = ? AND order_id = ?`
    ).bind(routeId, s.orderId).first();

    if (existing) {
      /* A FINISHED DELIVERY KEEPS ITS PLACE IN THE DAY (5.0H.20).

         `day-commit` stopped rewriting COMPLETE stops at re-approval, and this
         endpoint could still resequence them — so the history of when a
         delivery happened could be renumbered afterwards to fit a plan made
         later. The route order is part of what happened. */
      statements.push(db.prepare(
        `UPDATE route_stops SET stop_sequence = ?, updated_at = ?
          WHERE id = ? AND status != 'COMPLETE'`
      ).bind(s.seq, ts, existing.id));
      applied.push({ stop_id: existing.id, order_id: s.orderId, stop_sequence: s.seq, created: false });
    } else {
      const id = newId('stp');
      statements.push(db.prepare(
        `INSERT INTO route_stops
           (id, route_id, order_id, stop_sequence, status, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'PENDING', 0, ?, ?)`
      ).bind(id, routeId, s.orderId, s.seq, ts, ts));
      applied.push({ stop_id: id, order_id: s.orderId, stop_sequence: s.seq, created: true });
    }
    statements.push(db.prepare(
      `UPDATE orders SET order_status = 'ASSIGNED', updated_at = ?
        WHERE id = ? AND order_status IN ('NEW','ACKNOWLEDGED')`
    ).bind(ts, s.orderId));
  }

  /* THE VERSION IS DELIBERATELY HELD UNTIL RE-APPROVAL.

     Bumping it here looked like the fix for "the driver is never told", and it
     is not: `tests/backend/api.test.mjs` asserts that a driver keeps seeing the
     APPROVED version until the Operator approves again, and since 5.0H.19 the
     Driver app detects an edited route by comparing an ordered fingerprint of
     the stops rather than the version alone. Holding the version is what makes
     "this is the day I was sent" a stable thing on the phone. */
  statements.push(db.prepare(
    `UPDATE routes SET updated_at = ? WHERE id = ?`).bind(ts, routeId));

  /* ARRANGING STOPS INVALIDATES EVERY OPEN PLAN.

     The stop and route writes fire the 0016 planning-authority triggers,
     advancing the global revision inside the same transaction — so a plan
     sitting on another phone is REPLAN REQUIRED the moment this lands, without
     this endpoint having to remember anything. */

  statements.push(auditStatement(db, {
    actorType: OPERATOR_ACTOR, actorId: (actor && actor.identity) || 'operator',
    action: 'ROUTE_STOPS_SET', entityType: 'route', entityId: routeId,
    after: { applied, replaced: replaceWholeRoute }
  }));

  /* ONE TRANSACTION, OR NOTHING (5.0H.20, Part 1A).

     Every statement above used to run on its own. A whole-route replacement is
     a delete of the stops that left, an upsert of the ones that stayed, a
     status change on each order, a touch on the route and an audit row — and a
     failure anywhere in the middle left a route half-rewritten: customers
     deleted and not re-added, orders marked ASSIGNED with no stop, an audit row
     describing a change that only partly happened. On a Saturday that is a
     customer nobody visits.

     `db.batch` is transactional in D1: a failing statement aborts the whole
     sequence. So the route is either exactly what was asked for, or exactly
     what it was before. */
  try {
    await db.batch(statements);
  } catch (err) {
    return badRequest('That change could not be saved. Nothing was changed — the ' +
      'route is exactly as it was.',
      { changed: false, detail: String((err && err.message) || err) });
  }

  return ok({ route_id: routeId, applied, needs_approval: true });
});
