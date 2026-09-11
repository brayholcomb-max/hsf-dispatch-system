/* /api/operator/route-pins — THE OPERATOR DECIDES THE ORDER (5.0H.79F).
 *
 * The optimizer suggests a route order. Lyle may know something it cannot —
 * this Saturday, that the make-good owed to a customer HSF let down should go
 * first, so that customer is looked after as early as possible. This endpoint is
 * how that decision is recorded.
 *
 * WHY NOT EARLIER/LATER. Those swap two rows on a DRAFT route, and approving the
 * day rewrites every route_stop from a fresh solve, so a Friday reorder would be
 * silently undone by the very approval that sends it. A pin lives against the
 * DAY and the ORDER, every planner reads it, and it survives until Lyle removes
 * it.
 *
 * CHECKED BEFORE IT IS STORED. A pin that would break a customer's promised time
 * or leave somebody undelivered is refused here, with the reason, and nothing is
 * written. So a stored pin is always one that fitted the day when Lyle set it —
 * and if the day later changes underneath it, the planner refuses it out loud
 * rather than quietly sending a broken route.
 *
 * NOTHING HERE SENDS ANYTHING. No route is approved, no driver is told, no
 * customer is texted. It changes the plan Lyle is looking at, and nothing else.
 *
 *   GET  ?date=YYYY-MM-DD                          -> the live pins for that day
 *   POST { date, order_id, action: 'FIRST', reason? } -> put this delivery first
 *   POST { date, order_id, action: 'UNPIN' }          -> remove one pin
 *   POST { date, action: 'RESET' }                    -> back to HSF's suggested order
 */

import { handler, ok, badRequest, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { dayWorld } from '../../_lib/day-inputs.mjs';
import { recommendPlan } from '../../_lib/optimizer/adapter.mjs';
import { loadRoutePins, planWithPins, PIN_FIRST, PIN_REASONS } from '../../_lib/route-pins.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const date = new URL(context.request.url).searchParams.get('date') || '';
  if (!DATE_RE.test(date)) return badRequest('date should look like 2026-09-12');
  return ok({ date, pins: await loadRoutePins(db, date) });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const date = String(body.date || '').trim();
  if (!DATE_RE.test(date)) return badRequest('date should look like 2026-09-12');
  const action = String(body.action || '').trim().toUpperCase();
  const who = (actor && actor.identity) || 'operator';
  const ts = nowIso();

  /* ---- back to the suggestion ---- */
  if (action === 'RESET') {
    const r = await db.prepare(
      `UPDATE route_order_pins SET removed_at = ?, removed_by = ?
        WHERE delivery_date = ? AND removed_at IS NULL`).bind(ts, who, date).run();
    const removed = (r && r.meta && r.meta.changes) || 0;
    await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'ROUTE_PINS_RESET',
      entityType: 'delivery_date', entityId: date, after: { removed } });
    return ok({ date, removed, says: removed
      ? 'Back to HSF’s suggested order.' : 'Nothing was pinned, so the order is already HSF’s suggestion.' });
  }

  const orderId = String(body.order_id || '').trim();
  if (!orderId) return badRequest('order_id is required');

  /* ---- remove one pin ---- */
  if (action === 'UNPIN') {
    const r = await db.prepare(
      `UPDATE route_order_pins SET removed_at = ?, removed_by = ?
        WHERE delivery_date = ? AND order_id = ? AND removed_at IS NULL`)
      .bind(ts, who, date, orderId).run();
    const removed = (r && r.meta && r.meta.changes) || 0;
    await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'ROUTE_PIN_REMOVED',
      entityType: 'order', entityId: orderId, after: { date, removed } });
    return ok({ date, order_id: orderId, removed });
  }

  if (action !== PIN_FIRST) return badRequest('action must be FIRST, UNPIN or RESET');

  const reason = PIN_REASONS.includes(String(body.reason || '').toUpperCase())
    ? String(body.reason).toUpperCase() : 'OWNER_DECISION';

  /* ---- is this delivery on this day at all? ---- */
  const world = await dayWorld(db, context.env, date, {});
  const onDay = (world.inputs.orders || []).some((o) => o.id === orderId);
  if (!onDay) {
    return badRequest('That delivery is not on this day, so it cannot go first on it.',
      { pinned: false });
  }
  if (world.pins.some((p) => p.order_id === orderId)) {
    return ok({ date, order_id: orderId, pinned: true, already: true,
                says: 'That delivery is already first.' });
  }

  /* ---- would it fit? Checked BEFORE anything is written ---- */
  const candidate = world.pins.concat([{ order_id: orderId, kind: PIN_FIRST, reason }]);
  const result = planWithPins({
    build: (extra) => world.buildFor(undefined, extra),
    recommend: (inp) => recommendPlan(inp, { judgements: world.judgements }),
    pins: candidate
  });

  const conflict = (result.conflicts || []).find((c) => c.order_id === orderId);
  if (conflict) {
    return fail(409, 'PIN_CONFLICT', conflict.why, { pinned: false });
  }
  if (result.refused) {
    return fail(409, 'PIN_REFUSED', result.refused.says,
      { pinned: false, reason: result.refused.reason });
  }
  if (!(result.applied || []).includes(orderId)) {
    return fail(409, 'PIN_REFUSED',
      'That delivery is not on anybody’s route yet, so it cannot be put first.', { pinned: false });
  }

  await db.prepare(
    `INSERT INTO route_order_pins (id, delivery_date, order_id, kind, reason, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(newId('pin'), date, orderId, PIN_FIRST, reason, who, ts).run();
  await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'ROUTE_PIN_FIRST',
    entityType: 'order', entityId: orderId, after: { date, reason, cost: result.cost } });

  return ok({ date, order_id: orderId, pinned: true, cost: result.cost,
              says: result.cost && result.cost.says });
});
