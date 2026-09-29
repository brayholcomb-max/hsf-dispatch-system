/* CAN THIS DELIVERY ACTUALLY BE SENT? (Saturday hotfix, 2026-09-16)
 *
 * Two facts about one delivery that the plan could not see, found on a real Saturday:
 *
 *   NOT PRICED. A website order for a CUSTOM quantity arrived without a piece count. Intake
 *   flagged it for review ("nobody has priced it yet") and stored $0 due. The planner put it on
 *   the route anyway at a made-up size, the preflight said READY_TO_SEND, and approval had no
 *   check for it — so the driver would have been sent a $0 stop, which the Driver app shows as
 *   NO PAYMENT DUE, for a customer paying cash. A delivery nobody has sized or priced is not
 *   ready, whatever the rest of the day looks like.
 *
 *   CUSTOMER TIME NOT KEPT. The website's "Time Window" answer lands in `time_window`, which
 *   the planner treats as a preference; only `time_commitment` is a promise. The Operator's
 *   own order form copies one into the other the moment anybody saves the order, so orders
 *   Lyle has opened were planned correctly and orders he had not were planned at any time.
 *   A customer who asked for 1:00–6:00 was on the route at 12:13 with nothing on any screen
 *   saying so.
 *
 * ONE DEFINITION, TWO CALLERS: the Saturday preflight (so the day never reads READY while
 * either is true) and the approval preflight (so the last gate agrees with the screen, and a
 * send is never refused as a surprise). Nothing here writes.
 */
import { commitmentInterval } from './commitments.mjs';

const clock = (m) => {
  const h = Math.floor(m / 60), mm = Math.round(m % 60);
  return (h % 12 === 0 ? 12 : h % 12) + ':' + String(mm).padStart(2, '0') + (h >= 12 ? ' PM' : ' AM');
};

/* Deliveries on this date that nobody has sized or priced. A make-good (service recovery) is
   neither; a deliberate override is priced but can still be unsized (see below). */
export async function unpricedOrders(db, date, { orderIds = null } = {}) {
  const idFilter = orderIds && orderIds.length
    ? ` AND o.id IN (${orderIds.map(() => '?').join(',')})` : '';
  const { results = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.package, o.custom_pieces, o.amount_due_cents,
            o.amount_override_cents, o.service_recovery_id,
            (SELECT COUNT(*) FROM raw_order_sources r
              WHERE r.canonical_order_id = o.id AND r.review_flag = 1) AS review_flags,
            (SELECT COUNT(*) FROM order_items i
              WHERE i.order_id = o.id AND UPPER(i.package) = 'CUSTOM'
                AND (i.custom_pieces IS NULL OR i.custom_pieces <= 0)) AS unsized_custom_lines,
            (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id) AS item_lines
       FROM orders o
      WHERE COALESCE(o.planned_date, o.requested_date) = ?
        AND o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0
        AND o.practice_session_id IS NULL
        AND o.order_status NOT IN ('CANCELED', 'VOID', 'COMPLETED')` + idFilter
  ).bind(date, ...(orderIds || [])).all();

  const out = [];
  for (const o of results) {
    if (o.service_recovery_id) continue;
    const customNoPieces = Number(o.unsized_custom_lines) > 0 ||
      (Number(o.item_lines) === 0 && String(o.package || '').toUpperCase() === 'CUSTOM' &&
        !(Number(o.custom_pieces) > 0));
    /* A deliberate override is priced by definition — $0 there is a decision, not a gap. It is
       not SIZED by definition, though: an agreed dollar amount on a fill-my-space line still
       leaves nobody knowing how much wood to load, and the planner would lay it out at a made-up
       size. So an override is never NO_PRICE, but can still be PLANNING QUANTITY NEEDED (sat-casey). */
    const overridden = o.amount_override_cents !== null;
    const noPrice = !overridden && !(Number(o.amount_due_cents) > 0);
    if (!customNoPieces && !noPrice) continue;
    out.push({
      order_id: o.id,
      customer_name: o.customer_name,
      reason: customNoPieces ? 'CUSTOM_NEEDS_PIECES' : 'NO_PRICE',
      flagged_for_review: Number(o.review_flags) > 0,
      /* PLANNING QUANTITY, NOT FINAL QUANTITY (sat-casey). A fill-my-space order is saved and
         dated with its count TBD. Planning needs an estimate; the final count and price still
         come from the driver at CUSTOMER SAID STOP. */
      says: customNoPieces
        ? 'PLANNING QUANTITY NEEDED: a fill-my-space order has no estimated piece count, so HSF ' +
          'cannot plan how much wood to load. The final count and price still come from the ' +
          'driver at CUSTOMER SAID STOP.'
        : 'This delivery has no price, so the driver would be told there is nothing to collect.',
      do_this: customNoPieces
        ? 'Open the order, enter an estimated number of pieces for planning, and save.'
        : 'Open the order and set the price, or mark it as a make-good if it is free.'
    });
  }
  return out;
}

/* Stops whose planned arrival falls outside the time the customer asked for, where nobody has
   yet recorded that time as a promise. A recorded promise is already enforced by the optimizer
   and would appear as a plan violation instead. Only real clock windows count: MORNING and the
   like parse to nothing and are never turned into a constraint here. */
export function statedWindowConflicts(assignments, ordersById) {
  const out = [];
  for (const a of (assignments || [])) {
    for (const s of (a.stops || [])) {
      const o = ordersById.get(s.order_id);
      if (!o) continue;
      if (String(o.time_commitment || '').trim()) continue;
      const iv = commitmentInterval(o.time_window);
      const at = Number(s.planned_arrival_min);
      if (!iv || !Number.isFinite(at)) continue;
      const intervals = iv.intervals && iv.intervals.length ? iv.intervals : [iv];
      /* ARRIVE NO EARLIER THAN IT OPENS AND BE FINISHED BY THE CLOSE (owner rule; ported onto live in
         CR1 from integration-live-r2 d933ec4). This compared only the arrival, so a 55-minute visit
         starting at 5:55 for "1–6 PM" read as kept. */
      const service = Number(s.service_minutes) || 0;
      const inside = intervals.some((x) => at >= x.start && at + service <= x.end);
      if (inside) continue;
      out.push({
        order_id: o.id,
        customer_name: o.customer_name,
        driver_id: a.driver_id,
        asked_for: o.time_window,
        planned_at: clock(at),
        says: 'A customer asked for ' + o.time_window + ' and this plan arrives at ' + clock(at) + '.',
        do_this: 'Open the order, check the time with the customer if needed, and save it. ' +
          'Saving makes it a promise the route keeps.'
      });
    }
  }
  return out;
}
