/* /api/operator/orders/:id/move — MOVE TO THIS DATE.

   The eligibility board can now say "Wayne wants Saturday but this order is
   dated for next week". Saying it is not enough: the fix has to be one tap
   from where the Operator is standing, and it has to be safe to tap twice.

   `planned_date` has always been editable through the order PATCH, so this
   endpoint exists for what PATCH cannot promise on its own:

     * IDEMPOTENT — an order already on the target date returns success and
       changes nothing, so a double tap, a retry on a bad connection, and two
       Operators tapping at once all produce one move.
     * ATOMIC — the date change, the change-history row and the audit are one
       batch, behind the same order revision compare-and-swap as every other
       edit (0019). A losing writer mutates nothing.
     * HISTORY-SAFE — a completed or canceled order is refused. Its delivery
       already happened on a real day, and moving it would rewrite that.
     * AUTHORITY-CORRECT — the 0018 per-date triggers see planned_date change
       and advance BOTH the old date's authority and the new one's, so a plan
       approved for either day is correctly invalidated. That is a property of
       the schema, not of this file, and the tests assert it.

     POST { date: 'YYYY-MM-DD', expected_revision?: n } */

import { handler, ok, badRequest, notFound, fail, readJson, requireDb } from '../../../../_lib/http.mjs';
import { requireOperator } from '../../../../_lib/guard.mjs';
import { newId, nowIso, auditStatement } from '../../../../_lib/db.mjs';
import { closeStopsLeftBehind } from '../../../../_lib/moved-stop.mjs';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);

  const orderId = context.params.orderId;
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const date = String(body.date || '').trim();
  if (!ISO_DATE.test(date)) return badRequest('date must be YYYY-MM-DD');

  const before = await db.prepare(
    `SELECT id, customer_name, order_status, requested_date, planned_date, revision
       FROM orders WHERE id = ?`).bind(orderId).first();
  if (!before) return notFound('No such order');

  const status = String(before.order_status || '').toUpperCase();
  if (status === 'COMPLETED' || status === 'CANCELED') {
    return badRequest('That job is ' + status.toLowerCase() +
      '. Moving it would rewrite the day it actually happened — use CORRECT RECORD instead.');
  }

  const effectiveBefore = before.planned_date || before.requested_date || null;
  if (effectiveBefore === date) {
    /* Already there. Not an error, and deliberately writes nothing: a repeated
       tap must not produce a second change-history row saying the date changed
       from Saturday to Saturday. */
    return ok({
      order_id: orderId, moved: false, already_on_date: true,
      delivery_date: date, revision: before.revision,
      note: 'This order is already on ' + date + '.'
    });
  }

  const ts = nowIso();
  const expectedRevision = (body.expected_revision !== undefined && body.expected_revision !== null &&
                            body.expected_revision !== '')
    ? Math.round(Number(body.expected_revision))
    : Number(before.revision);

  /* The live stop, if any, so the change history points at the route this
     actually disturbs — and only ever a live one (finding 11). */
  const stop = await db.prepare(
    `SELECT s.id FROM route_stops s JOIN routes r ON r.id = s.route_id
      WHERE s.order_id = ? AND s.status = 'PENDING' AND r.status != 'CANCELED'
      ORDER BY r.route_date DESC LIMIT 1`).bind(orderId).first();

  const statements = [
    db.prepare(`INSERT INTO order_cas (id, order_id, expected_revision, actor, intent, created_at)
                VALUES (?, ?, ?, ?, 'MOVE_TO_DATE', ?)`)
      .bind(newId('ocas'), orderId, expectedRevision, actor.identity, ts),
    db.prepare(`UPDATE orders SET planned_date = ?, revision = revision + 1, updated_at = ?
                 WHERE id = ?`).bind(date, ts, orderId),
    db.prepare(
      `INSERT INTO order_changes (id, order_id, route_stop_id, field, before_value, after_value,
                                  affects_route, needs_reapproval, actor_type, actor_id, created_at)
       VALUES (?, ?, ?, 'planned_date', ?, ?, 1, 0, 'OPERATOR', ?, ?)`
    ).bind(newId('chg'), orderId, stop ? stop.id : null,
      effectiveBefore, date, actor.identity, ts),
    auditStatement(db, {
      actorType: 'OPERATOR', actorId: actor.identity, action: 'ORDER_MOVED_TO_DATE',
      entityType: 'order', entityId: orderId,
      before: { effective_date: effectiveBefore },
      after: { planned_date: date, from: effectiveBefore }
    })
  ];

  /* THE STOP IT LEAVES BEHIND IS CLOSED IN THE SAME BATCH (live-dispatch-1, Aubrey 11/7): removed when nobody worked
     on it, kept as a closed MOVED stop when somebody did. Without this the order stayed off its new day. */
  const leftBehind = await closeStopsLeftBehind(db, { orderId, newDate: date, ts });
  statements.push(...leftBehind.statements);

  try {
    await db.batch(statements);
  } catch (err) {
    const msg = String((err && err.message) || err);
    if (/RELOAD REQUIRED/i.test(msg)) {
      const now = await db.prepare(
        `SELECT revision, planned_date, requested_date FROM orders WHERE id = ?`).bind(orderId).first();
      /* Two Operators moved the same order at once. If they both aimed at the
         same day the work is done — say so instead of raising a conflict over
         an outcome they both wanted. */
      if (now && (now.planned_date || now.requested_date) === date) {
        return ok({ order_id: orderId, moved: false, already_on_date: true,
          delivery_date: date, revision: now.revision,
          note: 'Someone else moved it to ' + date + ' at the same moment.' });
      }
      return fail(409, 'ORDER_REVISION_CONFLICT',
        'RELOAD REQUIRED — someone else changed this order while you had it open. ' +
        'Nothing was moved.', { changed: false, current_revision: now ? now.revision : null });
    }
    return fail(500, 'MOVE_NOT_APPLIED',
      'Nothing was moved — the date, the history and the audit are written together ' +
      'or not at all. ' + msg, { changed: false });
  }

  const after = await db.prepare(
    `SELECT revision FROM orders WHERE id = ?`).bind(orderId).first();

  return ok({
    order_id: orderId, moved: true, delivery_date: date, moved_from: effectiveBefore,
    revision: after ? after.revision : null,
    customer_name: before.customer_name,
    affects_route: !!stop,
    old_stops_closed: leftBehind.closed.length, old_stops_removed: leftBehind.removed.length,
    note: stop
      ? 'Moved. It was on a route for ' + (effectiveBefore || 'no date') +
        '. That stop is off the old day' + (leftBehind.closed.length ? ' (kept there as moved, for the record)' : '') +
        ', and the order can be planned on ' + date + ' now.'
      : 'Moved to ' + date + '.'
  });
});
