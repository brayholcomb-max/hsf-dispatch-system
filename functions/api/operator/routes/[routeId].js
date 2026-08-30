/* GET /api/operator/routes/:routeId — the route as the operator sees it:
   driver, stops in driving order, timing constraints, and warning flags. */

import { handler, ok, unauthorized, notFound, fail, requireDb } from '../../../_lib/http.mjs';
import { requireOperator } from '../../../_lib/guard.mjs';
import { operatorGuard } from '../../../_lib/auth.mjs';
import { dollarStringFromCents } from '../../../_lib/db.mjs';
import { getStandardsByRev, priceStop } from '../../../_lib/standards.mjs';
import { routeDeliveryState } from '../../../_lib/delivery-state.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const routeId = context.params.routeId;

  const route = await db.prepare(
    `SELECT r.*, d.display_name AS driver_name, d.phone AS driver_phone, d.training_status
       FROM routes r JOIN drivers d ON d.id = r.driver_id
      WHERE r.id = ?`
  ).bind(routeId).first();
  if (!route) return notFound('No such route');

  const { results: stops = [] } = await db.prepare(
    `SELECT s.*,
            o.customer_name, o.phone, o.address, o.package, o.service,
            o.amount_due_cents, s.finalized_amount_cents,
            o.expected_home, o.review_status,
            o.time_window, o.time_commitment, o.placement_access, o.notes,
            p.method AS payment_method, p.verified_amount_cents, p.reconciliation_status,
            (SELECT COUNT(*) FROM exceptions e
              WHERE e.route_stop_id = s.id AND e.resolved = 0) AS open_exceptions
       FROM route_stops s
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN payment_status p ON p.route_stop_id = s.id
      WHERE s.route_id = ?
      ORDER BY s.stop_sequence`
  ).bind(routeId).all();

  /* What a stop is worth is the amount it was APPROVED at, which lives in the
     frozen snapshot, with the stop's own stamped standards revision as the
     fallback. Reading orders.amount_due_cents here — as this did — showed a
     blank amount for every normally-priced stop, because that column only
     holds an explicit override. Same defect the orders list had in 5.0C; the
     route board was missed. */
  const priced = [];
  for (const s of stops) {
    let snap = {};
    try { snap = s.operational_snapshot_json ? JSON.parse(s.operational_snapshot_json) : {}; } catch { snap = {}; }

    /* THE ONE AUTHORITY, READ (5.0H.21, Part 2). */
    let cents = (s.finalized_amount_cents !== null && s.finalized_amount_cents !== undefined)
      ? Number(s.finalized_amount_cents)
      : ((snap && typeof snap.amount_due_cents === 'number') ? snap.amount_due_cents : null);
    if (cents === null) {
      const std = await getStandardsByRev(db, s.standards_rev);
      const p = priceStop(std, {
        pkg: s.package, service: s.service,
        customPieces: snap.custom_pieces || null,
        amountOverrideCents: s.amount_due_cents,
        atDoorDump: false
      });
      cents = p.amount_due_cents;
    }
    priced.push({ ...s, __cents: cents });
  }

  /* Whether this exact version is on the driver's phone — evidence, not an
     inference from a paired device. */
  const delivery = await routeDeliveryState(db, route);

  return ok({
    route,
    delivery,
    stops: priced.map((s) => ({
      ...s,
      __cents: undefined,
      amount_due_cents: s.__cents,
      amount_due_display: s.__cents === null || s.__cents === undefined ? '' : dollarStringFromCents(s.__cents),
      /* Warning flags the operator actually needs on the board. */
      flags: [
        !s.address ? 'NO_ADDRESS' : null,
        s.expected_home === 'NO' && !s.placement_access ? 'ABSENT_NO_PLACEMENT' : null,
        s.time_commitment ? 'TIME_COMMITMENT' : null,
        s.open_exceptions ? 'OPEN_EXCEPTION' : null,
        s.package === 'CUSTOM' ? 'CUSTOM_ORDER' : null
      ].filter(Boolean)
    }))
  });
});
