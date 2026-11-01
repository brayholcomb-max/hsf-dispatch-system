/* /api/operator/orders/:orderId/extra-work (extra-work-hourly-1, migration 0116)

     GET     the order's live extra-work line (or null), and the default rate ($32 an hour)
     PUT     add or change the line:
               { description, rate | rate_cents, estimate_minutes?, minutes?, reason? }
               description   what the work is ("Move old wood out of porch rack"), required
               rate          dollars an hour as typed ("32"), or rate_cents (3200); default $32
               estimate_minutes  optional planning words ("about 1 h"); never money. Minutes or "1:15".
               minutes       optional: the time worked, entered here (OPERATOR) for a stop finished without it
                             (an older phone, or a day already done). Usually the driver times it at the door.
     DELETE  remove the line. A charge already in the order's amount comes back out (stop, revenue line), audited.

   The driver sees the line on the stop at his next route check, also on a route already sent (read live, never from the
   approved snapshot), and cannot finish the stop until the time is recorded. A change of rate on a line already timed
   re-charges those minutes at the new rate. Every write is in ONE batch with its audit row (EXTRA_WORK_SET /
   EXTRA_WORK_TIME_RECORDED / EXTRA_WORK_REMOVED) and an order_changes row, like every other order edit. */

import { handler, ok, badRequest, notFound, fail, readJson, requireDb } from '../../../../_lib/http.mjs';
import { requireOperator } from '../../../../_lib/guard.mjs';
import { newId, nowIso, auditStatement } from '../../../../_lib/db.mjs';
import { liveExtraWork, extraWorkView, parseMinutes, parseRateCents, recordExtraWorkStatements,
         EXTRA_WORK_DEFAULT_RATE_CENTS } from '../../../../_lib/extra-work.mjs';

async function stopOf(db, orderId) {
  return db.prepare(
    `SELECT s.id FROM route_stops s JOIN routes r ON r.id = s.route_id
      WHERE s.order_id = ? AND UPPER(s.status) <> 'CANCELED' AND r.status <> 'CANCELED'
      ORDER BY s.updated_at DESC LIMIT 1`).bind(orderId).first().catch(() => null);
}
function changeRow(db, { orderId, stopId, before, after, actorId, ts }) {
  return db.prepare(
    `INSERT INTO order_changes (id, order_id, route_stop_id, field, before_value, after_value,
                                affects_route, needs_reapproval, actor_type, actor_id, created_at)
     VALUES (?, ?, ?, 'extra_work', ?, ?, 0, 0, 'OPERATOR', ?, ?)`
  ).bind(newId('chg'), orderId, stopId, before, after, actorId, ts);
}
async function answer(db, orderId, extra = {}) {
  const line = await liveExtraWork(db, orderId);
  const order = await db.prepare(`SELECT extra_work_cents FROM orders WHERE id = ?`).bind(orderId).first();
  return ok({ order_id: orderId, extra_work: extraWorkView(line), default_rate_cents: EXTRA_WORK_DEFAULT_RATE_CENTS,
    charged_cents: Number((order && order.extra_work_cents) || 0), ...extra });
}

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const orderId = context.params.orderId;
  const order = await db.prepare(`SELECT id FROM orders WHERE id = ?`).bind(orderId).first();
  if (!order) return notFound('No such order');
  return answer(db, orderId);
});

export const onRequestPut = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const orderId = context.params.orderId;
  const actorId = (actor && actor.identity) || 'operator';
  const body = await readJson(context.request);
  if (!body || typeof body !== 'object') return badRequest('Body is not valid JSON');
  const order = await db.prepare(`SELECT id, order_status, archived_at FROM orders WHERE id = ?`).bind(orderId).first();
  if (!order) return notFound('No such order');
  if (String(order.order_status || '').toUpperCase() === 'CANCELED') {
    return fail(409, 'ORDER_CANCELED', 'This order is cancelled. Extra work cannot be added to it.');
  }
  const before = await liveExtraWork(db, orderId);

  const description = body.description === undefined ? (before && before.description) : String(body.description || '').trim();
  if (!description) return fail(400, 'DESCRIPTION_REQUIRED', 'Say what the extra work is, like "Move old wood out of porch rack".');
  if (description.length > 200) return fail(400, 'DESCRIPTION_TOO_LONG', 'Keep the description under 200 characters.');
  const parsedRate = parseRateCents(body);
  if (parsedRate === null) return fail(400, 'NOT_A_RATE', 'The rate is not an amount. Type dollars an hour, like 32.');
  const rate = parsedRate === undefined ? (before ? Number(before.rate_cents_per_hour) : EXTRA_WORK_DEFAULT_RATE_CENTS) : parsedRate;
  let estimate = before ? before.estimate_minutes : null;
  if (body.estimate_minutes !== undefined) {
    if (body.estimate_minutes === null || body.estimate_minutes === '') estimate = null;
    else {
      estimate = parseMinutes(body.estimate_minutes);
      if (estimate === null) return fail(400, 'NOT_A_TIME', 'The estimate is not a time. Type minutes, like 60, or 1:15.');
    }
  }
  let minutes;
  if (body.minutes !== undefined && body.minutes !== null && body.minutes !== '') {
    minutes = parseMinutes(body.minutes);
    if (minutes === null) return fail(400, 'NOT_A_TIME', 'The time worked is not a time. Type minutes, like 73, or 1:13.');
  }

  const ts = nowIso();
  const stop = await stopOf(db, orderId);
  const statements = [];
  let lineId = before ? before.id : newId('xw');
  if (!before) {
    statements.push(db.prepare(
      `INSERT INTO order_extra_work (id, order_id, description, rate_cents_per_hour, estimate_minutes,
                                     created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(lineId, orderId, description, rate, estimate, ts, actorId, ts, actorId));
  } else {
    statements.push(db.prepare(
      `UPDATE order_extra_work SET description = ?, rate_cents_per_hour = ?, estimate_minutes = ?, updated_at = ?, updated_by = ?
        WHERE id = ? AND removed_at IS NULL`
    ).bind(description, rate, estimate, ts, actorId, lineId));
  }
  const view = extraWorkView({ ...(before || {}), id: lineId, order_id: orderId, description,
    rate_cents_per_hour: rate, estimate_minutes: estimate });
  statements.push(auditStatement(db, { actorType: 'OPERATOR', actorId, action: 'EXTRA_WORK_SET', entityType: 'order',
    entityId: orderId,
    before: before ? { description: before.description, rate_cents_per_hour: Number(before.rate_cents_per_hour),
      estimate_minutes: before.estimate_minutes } : null,
    after: { line_id: lineId, description, rate_cents_per_hour: rate, estimate_minutes: estimate } }));
  statements.push(changeRow(db, { orderId, stopId: stop ? stop.id : null,
    before: before ? extraWorkView(before).words : null, after: view.words, actorId, ts }));
  await db.batch(statements);

  /* THE TIME, AND A RATE CHANGE ON TIME ALREADY RECORDED: through the one writer, in its own batch, now that the line
     exists. The line write above already committed, so a refusal here leaves a correct line with no time. */
  let recorded = null;
  const recordedBefore = before && before.minutes !== null && before.minutes !== undefined ? Number(before.minutes) : null;
  if (minutes !== undefined || (recordedBefore !== null && before && Number(before.rate_cents_per_hour) !== rate)) {
    const r = await recordExtraWorkStatements(db, { orderId, minutes: minutes !== undefined ? minutes : recordedBefore,
      source: minutes !== undefined ? 'OPERATOR' : (before.minutes_source || 'OPERATOR'),
      actorType: 'OPERATOR', actorId, stopId: stop ? stop.id : null, ts: nowIso(),
      reason: body.reason ? String(body.reason).slice(0, 300) : null });
    if (r.statements && r.statements.length) await db.batch(r.statements);
    recorded = { delta_cents: r.delta_cents || 0, charge_cents: r.charge_cents ?? null, stops: r.stops || [],
      ledger: r.ledger || null };
  }
  return answer(db, orderId, { recorded,
    reaches_driver: 'On the driver’s next route check, also on a route that is already sent.' });
});

export const onRequestDelete = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const orderId = context.params.orderId;
  const actorId = (actor && actor.identity) || 'operator';
  const line = await liveExtraWork(db, orderId);
  if (!line) return notFound('This order has no extra work.');
  const ts = nowIso();
  const stop = await stopOf(db, orderId);
  const r = await recordExtraWorkStatements(db, { orderId, actorType: 'OPERATOR', actorId, remove: true, ts,
    stopId: stop ? stop.id : null });
  const statements = [...(r.statements || []),
    db.prepare(`UPDATE order_extra_work SET removed_at = ?, removed_by = ?, updated_at = ?, updated_by = ? WHERE id = ?`)
      .bind(ts, actorId, ts, actorId, line.id),
    auditStatement(db, { actorType: 'OPERATOR', actorId, action: 'EXTRA_WORK_REMOVED', entityType: 'order', entityId: orderId,
      before: { line_id: line.id, description: line.description, rate_cents_per_hour: Number(line.rate_cents_per_hour),
        minutes: line.minutes, charge_cents: line.charge_cents }, after: null }),
    changeRow(db, { orderId, stopId: stop ? stop.id : null, before: extraWorkView(line).words, after: null, actorId, ts })];
  await db.batch(statements);
  return answer(db, orderId, { removed: { line_id: line.id, delta_cents: r.delta_cents || 0, ledger: r.ledger || null } });
});
