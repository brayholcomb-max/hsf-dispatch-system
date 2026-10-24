/* POST /api/operator/routes/:routeId/approve

   Approving is what makes a route real to a driver. It:
     1. bumps routes.version — the driver app compares versions to decide
        whether to offer "UPDATED ROUTE AVAILABLE",
     2. freezes an operational snapshot per stop, so later edits to the order
        can never silently change a route a phone already downloaded,
     3. marks the orders ASSIGNED.

   Re-approving after an edit is normal and expected: version 2, 3, … */

import { handler, ok, badRequest, unauthorized, notFound, fail, requireDb }
  from '../../../../_lib/http.mjs';
import { requireOperator } from '../../../../_lib/guard.mjs';
import { operatorGuard, OPERATOR_ACTOR } from '../../../../_lib/auth.mjs';
import { nowIso, audit } from '../../../../_lib/db.mjs';
import { operationalSnapshot } from '../../../../_lib/orders.mjs';
import { getActiveStandards, priceStop } from '../../../../_lib/standards.mjs';
import { woodContext } from '../../../../_lib/wood-type.mjs';

/* ---------------------------------------------------------------------------
   5.0H.4 — THIS ENDPOINT IS CLOSED.
   ---------------------------------------------------------------------------

   Everything below still works, and that was the problem. It updates stops,
   orders and the route one statement at a time with:

     * no stale-input check — it would happily approve a route built before the
       driver withdrew;
     * no idempotency key — a retry after a lost response approved it twice;
     * no protected-work check — it could renumber a stop somebody had already
       delivered;
     * no transaction — a failure partway left the route half-approved;
     * no whole-day view — approving one driver while another's route is stale
       is not a coherent day.

   The whole-day commit service was built to fix exactly those five things, and
   then this endpoint sat next to it offering the unsafe path anyway, wired to a
   button on the ROUTES board.

   It could be rebuilt on the shared commit service. It has not been, because
   nobody has asked for single-route approval as a workflow — the manual path is
   for ARRANGING stops, and the day is approved as a day. Rebuilding it would
   mean a second commit path to keep at the same standard forever, for a
   convenience with no user.

   So it is disabled rather than deleted: the code stays readable, the reason
   stays attached to it, and nothing can call it by accident. `X-HSF-Allow-Legacy-Approve`
   exists only so the regression suites can prove it is closed, and it does not
   re-enable the endpoint. */
const LEGACY_APPROVE_CLOSED =
  'Approving one route on its own is closed. It skipped the stale-plan check, the ' +
  'idempotency key, the protected-work check and the transaction that whole-day approval ' +
  'uses — so it could approve a route for a driver who had withdrawn, or half-apply a ' +
  'change. Arrange the stops, then approve the day with POST /api/operator/plan. Nothing ' +
  'was changed.';

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;

  return badRequest(LEGACY_APPROVE_CLOSED, {
    closed: true,
    use_instead: 'POST /api/operator/plan  { date, action: APPROVE_ALL, plan_id, input_hash, idempotency_key, assignments }',
    routes_changed: 0
  });
});

/* Kept for reference and for the day somebody does need a supported
   single-route workflow — at which point it must be rebuilt on the shared
   commit service, not re-exported as it stands. */
const disabledLegacyApprove = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const routeId = context.params.routeId;

  const route = await db.prepare(`SELECT * FROM routes WHERE id = ?`).bind(routeId).first();
  if (!route) return notFound('No such route');
  if (route.status === 'CANCELED') return badRequest('That route is canceled');

  /* Every column is aliased explicitly. `o.*` after `s.id` would silently
     overwrite the stop id with the order id — the snapshot UPDATE would then
     match zero rows and drivers would receive empty stops. */
  const { results: stops = [] } = await db.prepare(
    `SELECT s.id            AS stop_id,
            s.order_id      AS order_id,
            s.stop_sequence AS stop_sequence,
            s.version       AS stop_version,
            o.customer_name, o.title, o.phone, o.address, o.package, o.service,
            o.amount_due_cents, o.amount_override_cents, o.amount_override_reason,
            o.custom_pieces, o.expected_home, o.review_status,
            o.placement_access, o.time_window, o.time_commitment, o.notes, o.fill_mode,
            o.wood_type, o.planned_date, o.requested_date
       FROM route_stops s JOIN orders o ON o.id = s.order_id
      WHERE s.route_id = ? ORDER BY s.stop_sequence`
  ).bind(routeId).all();

  if (!stops.length) return badRequest('A route needs at least one stop before it can be approved');

  const ts = nowIso();
  const nextVersion = Number(route.version || 0) + 1;

  /* Stops are stamped with the standards revision in force AT APPROVAL. A later
     standards change never rewrites an approved route's prices or targets. */
  const std = await getActiveStandards(db);
  /* Each stop's wood, stamped beside the revision (wood-type-1): the order's, else the day's. */
  const wood = await woodContext(db);

  /* Renumber to a clean 1..N in the operator's chosen order, then freeze. */
  /* The canonical package lines for every stop on this route, so the frozen
     snapshot carries them instead of the MIXED projection (5.0H.11). */
  const stopOrderIds = stops.map((s) => s.order_id);
  const { results: itemRows = [] } = stopOrderIds.length
    ? await db.prepare(
        `SELECT order_id, package, quantity, custom_pieces, seq FROM order_items
          WHERE order_id IN (${stopOrderIds.map(() => '?').join(',')})
          ORDER BY order_id, seq`
      ).bind(...stopOrderIds).all()
    : { results: [] };
  const itemsByOrder = new Map();
  for (const r of itemRows) {
    if (!itemsByOrder.has(r.order_id)) itemsByOrder.set(r.order_id, []);
    itemsByOrder.get(r.order_id).push({
      package: r.package, quantity: Number(r.quantity) || 1, custom_pieces: r.custom_pieces });
  }

  let seq = 0;
  const frozen = [];
  for (const s of stops) {
    seq += 1;
    const snapshot = operationalSnapshot({
      id: s.order_id,
      customer_name: s.customer_name, phone: s.phone, address: s.address,
      package: s.package, service: s.service, amount_due_cents: s.amount_due_cents,
      expected_home: s.expected_home, review_status: s.review_status,
      placement_access: s.placement_access, time_window: s.time_window,
      time_commitment: s.time_commitment, notes: s.notes, fill_mode: s.fill_mode
    }, itemsByOrder.get(s.order_id) || null);
    snapshot.route_version = nextVersion;
    snapshot.stop_sequence = seq;

    /* Freeze the derived money and target for this stop, from this revision.
       An explicit ORDER TOTAL OVERRIDE wins: a customer who already agreed a
       total must never be re-quoted because a formula moved underneath them.

       5.0H.27 removed the reason this fired most often — the discount is now
       rounded the same way the website rounds it, so a submitted $106.27 and
       the formula agree. The guard stays: it is about honouring a quote the
       customer accepted, not about that one rounding bug. */
    const overrideCents = (s.amount_override_cents !== null && s.amount_override_cents !== undefined)
      ? s.amount_override_cents : s.amount_due_cents;
    const stopWood = wood.of({ wood_type: s.wood_type, planned_date: route.route_date || s.planned_date,
      requested_date: s.requested_date });
    const priced = priceStop(std, {
      pkg: s.package, service: s.service,
      customPieces: s.custom_pieces,
      amountOverrideCents: overrideCents,
      atDoorDump: false,
      woodType: stopWood
    });
    snapshot.standards_rev = std.rev;
    snapshot.wood_type = stopWood;
    snapshot.custom_pieces = s.custom_pieces;
    snapshot.amount_override_reason = s.amount_override_reason || null;
    snapshot.amount_due_cents = priced.amount_due_cents;
    snapshot.amount_due_basis = priced.basis;
    snapshot.target_count = priced.target_count;

    const updated = await db.prepare(
      `UPDATE route_stops
          SET stop_sequence = ?, operational_snapshot_json = ?, version = ?,
              standards_rev = ?, wood_type = ?, updated_at = ?
        WHERE id = ?`
    ).bind(seq, JSON.stringify(snapshot), Number(s.stop_version || 0) + 1, std.rev, stopWood, ts, s.stop_id).run();

    /* A frozen snapshot that did not actually land would hand a driver an empty
       stop. Fail loudly instead. */
    if (!updated || !updated.meta || !updated.meta.changes) {
      throw new Error('Failed to freeze the snapshot for stop ' + s.stop_id);
    }

    await db.prepare(
      `UPDATE orders SET order_status = 'ASSIGNED', updated_at = ?
        WHERE id = ? AND order_status IN ('NEW','ACKNOWLEDGED')`
    ).bind(ts, s.order_id).run();

    frozen.push({ stop_id: s.stop_id, order_id: s.order_id, stop_sequence: seq });
  }

  await db.prepare(
    `UPDATE routes SET status = 'APPROVED', approved_at = ?, version = ?, updated_at = ? WHERE id = ?`
  ).bind(ts, nextVersion, ts, routeId).run();

  await audit(db, {
    actorType: OPERATOR_ACTOR, actorId: (actor && actor.identity) || 'operator', action: 'ROUTE_APPROVE',
    entityType: 'route', entityId: routeId,
    before: { version: route.version, status: route.status },
    after: { version: nextVersion, status: 'APPROVED', standards_rev: std.rev, stops: frozen }
  });

  return ok({ route_id: routeId, version: nextVersion, approved_at: ts, standards_rev: std.rev, stops: frozen });
});
