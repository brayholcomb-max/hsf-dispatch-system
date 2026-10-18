/* /api/operator/assign — one customer, one driver, one tap (5.0H.15, Gate 2).

   The old flow was: select an order in one list, scroll to a driver card in
   another, tap ASSIGN SELECTED ORDER, then answer "Where on the route?" with a
   number. Three regions and two different kinds of decision to place one
   customer.

   This is one call. WHO does this customer belong to — that is the whole
   question. The stop goes to the END of that driver's draft, and the order of
   the day is a separate decision made afterwards with EARLIER/LATER, because
   deciding a route position before you have finished deciding who is driving
   is answering the second question first.

   ATOMIC ACROSS DRIVERS. Moving a customer from one driver to another is a
   delete and an insert; done as two calls it can leave a customer belonging to
   nobody if the second one fails. Both statements are in one `db.batch`, so
   the customer is always somewhere.

   NEVER ON AN APPROVED ROUTE. Draft is draft. A route that has been approved
   and downloaded is a commitment to a driver and a customer; changing it goes
   through the whole-day replan, not through here.

     POST { order_id, driver_id, date, expected_revision? }  → assign or move
     POST { order_id, driver_id: null, date }                → back to unassigned */

import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, auditStatement } from '../../_lib/db.mjs';
import { draftRouteRow } from '../../_lib/route-row.mjs';

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const orderId = String(body.order_id || '').trim();
  const driverId = body.driver_id === null || body.driver_id === ''
    ? null : String(body.driver_id || '').trim();
  const date = String(body.date || '').trim();
  if (!orderId) return badRequest('order_id is required');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('date=YYYY-MM-DD is required');

  const order = await db.prepare(
    `SELECT id, customer_name, order_status, revision,
            COALESCE(planned_date, requested_date) AS effective_date
       FROM orders WHERE id = ?`).bind(orderId).first();
  if (!order) return notFound('No such order');

  /* The date on the screen must be the date of the order. A mismatch means the
     board the Operator is looking at has moved on. */
  if (order.effective_date !== date) {
    return badRequest('RELOAD CURRENT DRAFT — that order is on ' +
      (order.effective_date || 'no date') + ', not ' + date + '. Nothing was changed.',
      { reload_required: true, changed: false });
  }
  if (order.order_status === 'CANCELED' || order.order_status === 'COMPLETED') {
    return badRequest('That order is ' + order.order_status.toLowerCase() +
      ' and cannot be assigned. Nothing was changed.', { changed: false });
  }

  /* COMPARE-AND-SWAP ON THE ORDER'S OWN REVISION.

     Two Operator phones on the same Saturday is normal — one in the barn, one
     in the kitchen. Without this the second tap silently overwrites the first
     person's decision, and neither of them ever finds out. */
  if (body.expected_revision !== undefined && body.expected_revision !== null &&
      Number(body.expected_revision) !== Number(order.revision)) {
    return badRequest('RELOAD CURRENT DRAFT — someone else changed this order while ' +
      'this screen was open. Nothing was changed.',
      { reload_required: true, changed: false,
        expected_revision: Number(body.expected_revision),
        current_revision: Number(order.revision) });
  }

  /* Where is this customer now? */
  const current = await db.prepare(
    `SELECT s.id AS stop_id, s.route_id, s.stop_sequence, s.status AS stop_status,
            r.status AS route_status, r.driver_id, r.route_date
       FROM route_stops s JOIN routes r ON r.id = s.route_id
      WHERE s.order_id = ? AND r.status != 'CANCELED'`
  ).bind(orderId).first();

  if (current && current.route_status === 'APPROVED') {
    return badRequest('That day is already approved and on the driver’s phone. ' +
      'Change it through the whole-day replan, not here. Nothing was changed.',
      { changed: false, approved: true });
  }
  if (current && current.stop_status && current.stop_status !== 'PENDING') {
    return badRequest('That stop has already been worked on. Nothing was changed.',
      { changed: false });
  }

  const ts = nowIso();
  const statements = [];
  const previousDriverId = current ? current.driver_id : null;

  /* Leaving the current draft, if there is one. */
  if (current) {
    /* GUARDED IN THE BATCH (5.0H.19).

       The approved-route checks above are READS. Between them and these writes
       another device can approve the day, and this delete would remove a stop
       from a route already downloaded to a driver's phone. Conditioned on the
       source route still being un-approved, so the losing writer changes
       nothing rather than half of something. */
    statements.push(db.prepare(
      `DELETE FROM route_stops WHERE id = ?
         AND EXISTS (SELECT 1 FROM routes g WHERE g.id = route_stops.route_id
                       AND g.status != 'APPROVED')`
    ).bind(current.stop_id));
  }

  let targetRouteId = null;
  let sequence = null;

  if (driverId) {
    const driver = await db.prepare(
      `SELECT id, display_name FROM drivers WHERE id = ? AND active = 1`).bind(driverId).first();
    if (!driver) return notFound('That driver is not on the active roster');

    /* One DRAFT route per driver per day. Reused rather than recreated, so a
       driver's draft keeps its identity across a morning of changes. */
    let route = await db.prepare(
      `SELECT id, status FROM routes
        WHERE driver_id = ? AND route_date = ? AND status != 'CANCELED'`
    ).bind(driverId, date).first();

    if (route && route.status === 'APPROVED') {
      return badRequest(driver.display_name + '’s route for that day is already ' +
        'approved. Nothing was changed.', { changed: false, approved: true });
    }

    if (!route) {
      /* A route canceled by an approval that emptied it is this driver's row back (route-row.mjs). */
      const row = await draftRouteRow(db, { date, driverId, ts });
      targetRouteId = row.routeId;
      statements.push(row.statement);
      sequence = 1;
    } else {
      targetRouteId = route.id;
      /* TO THE END. No numeric position question — the Operator is deciding
         who, and ordering is a separate decision with its own controls.

         UNLESS THIS IS AN UNDO. `restore_sequence` is only ever sent by the
         UNDO the previous response handed back. Without it, undoing a move put
         the customer at the END of their original driver's route rather than
         back where they were — silently changing the running order, and with it
         the load boundaries and any promised time. "Undo" has to mean undo. */
      const restore = Number(body.restore_sequence);
      if (restore >= 1) {
        sequence = restore;
        /* Make room at that position without ever giving two stops the same
           number, in the same batch as everything else. */
        statements.push(db.prepare(
          `UPDATE route_stops SET stop_sequence = stop_sequence + 1, updated_at = ?
            WHERE route_id = ? AND stop_sequence >= ?
              AND (? IS NULL OR id != ?)`
        ).bind(ts, targetRouteId, sequence,
          current ? current.stop_id : null, current ? current.stop_id : null));
      } else {
        const last = await db.prepare(
          `SELECT COALESCE(MAX(stop_sequence), 0) AS n FROM route_stops
            WHERE route_id = ? AND (? IS NULL OR id != ?)`
        ).bind(targetRouteId, current ? current.stop_id : null,
               current ? current.stop_id : null).first();
        sequence = Number((last && last.n) || 0) + 1;
      }
    }

    /* And the insert only lands on a route that is still a DRAFT when the batch
       runs — a stop added to a day approved a moment ago is a customer the
       driver's phone will never show. A brand-new route created in this same
       batch has no row yet, so the guard admits that case explicitly. */
    statements.push(db.prepare(
      `INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status,
                                version, created_at, updated_at)
       SELECT ?, ?, ?, ?, 'PENDING', 0, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM routes g
                           WHERE g.id = ? AND g.status = 'APPROVED')`
    ).bind(newId('stp'), targetRouteId, orderId, sequence, ts, ts, targetRouteId));
  }

  /* THE REVISION HAS TO MOVE (5.0H.15, Codex finding 1).

     `expected_revision` was compared and then nothing advanced it, so two
     Operators holding the same revision could both write — the check read like
     a compare-and-swap and was only a compare. The 0020 trigger advances the
     revision on any material order change; an assignment is not a change to
     the ORDER row, so it has to say so explicitly here. Now the second of two
     phones holding the same revision is told to reload. */
  statements.push(db.prepare(
    `UPDATE orders SET revision = revision + 1, updated_at = ? WHERE id = ?`
  ).bind(ts, orderId));

  /* Finding 3: the empty-draft cleanup ran AFTER the batch. A move that
     succeeded and a cleanup that failed left an empty DRAFT route behind, and
     because (route_date, driver_id) is unique that stale route then owned the
     slot for every later assignment to that driver. It belongs in the same
     transaction as the move that emptied it. */
  if (previousDriverId && previousDriverId !== driverId && current) {
    statements.push(db.prepare(
      `DELETE FROM routes WHERE id = ? AND status = 'DRAFT'
         AND NOT EXISTS (SELECT 1 FROM route_stops
                          WHERE route_id = ? AND id != ?)`
    ).bind(current.route_id, current.route_id, current.stop_id));
  }

  statements.push(auditStatement(db, {
    actorType: 'OPERATOR', actorId: actor.identity,
    action: driverId ? (previousDriverId ? 'DRAFT_STOP_MOVED' : 'DRAFT_STOP_ASSIGNED')
                     : 'DRAFT_STOP_UNASSIGNED',
    entityType: 'order', entityId: orderId,
    before: { driver_id: previousDriverId, route_id: current ? current.route_id : null },
    after: { driver_id: driverId, route_id: targetRouteId, stop_sequence: sequence,
             delivery_date: date }
  }));

  /* One batch: leaving the old driver, joining the new one, advancing the
     revision and tidying the empty draft are all the same event. A customer is
     never briefly nowhere, and never briefly with two drivers. */
  try {
    await db.batch(statements);
  } catch (err) {
    /* The 0023 partial unique index refuses a second live stop for the same
       order. That is the concurrent-assign race losing, and it must read as a
       reload rather than a crash. */
    if (/UNIQUE|constraint/i.test(String((err && err.message) || err))) {
      return badRequest('RELOAD CURRENT DRAFT — that customer was just assigned on ' +
        'another phone. Nothing was changed.',
        { reload_required: true, changed: false });
    }
    throw err;
  }

  /* WHAT ACTUALLY LANDED (5.0H.19).

     The guards added to this batch can legitimately affect zero rows — that is
     the point of them. Reporting `changed: true` regardless meant a customer
     the guard refused to move was shown as moved, which is worse than the race
     the guard was added to prevent. The state is read back, and the answer is
     whatever the database now says. */
  const after = await db.prepare(
    `SELECT r.driver_id, d.display_name, s.stop_sequence
       FROM route_stops s JOIN routes r ON r.id = s.route_id
       LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE s.order_id = ? AND r.status != 'CANCELED'`).bind(orderId).first();

  /* Did the request actually take effect? */
  const landedWith = after ? String(after.driver_id) : null;
  const wanted = driverId || null;
  if (landedWith !== wanted) {
    return badRequest(
      wanted
        ? 'That customer could not be moved — the day may have been approved and ' +
          'sent while you were looking at it. Nothing was changed. Pull the ' +
          'latest and look before trying again.'
        : 'That customer could not be taken off the day. Nothing was changed.',
      { changed: false, reload_required: true,
        currently_with: landedWith });
  }

  return ok({
    changed: true,
    order_id: orderId,
    customer_name: order.customer_name,
    driver_id: after ? after.driver_id : null,
    driver_name: after ? after.display_name : null,
    stop_sequence: after ? after.stop_sequence : null,
    /* What UNDO needs to put this back EXACTLY where it was — including the
       position. Without the sequence, undo appended, so undoing a move could
       reorder somebody's day and move a promised time. */
    undo: { order_id: orderId, driver_id: previousDriverId, date,
      restore_sequence: current && current.stop_sequence !== null
        ? Number(current.stop_sequence) : null },
    note: driverId
      ? order.customer_name + ' → ' + (after ? after.display_name : '') +
        ', last stop for now. Change the order with EARLIER and LATER.'
      : order.customer_name + ' is unassigned again.'
  });
});
