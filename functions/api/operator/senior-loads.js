/* /api/operator/senior-loads — A SENIOR'S THREE DELIVERIES (senior-loads-1, owner 2026-11-02).
 *
 *   GET  ?order_id=<a Senior, or one of its later deliveries>
 *        Promised, delivered, scheduled and remaining deliveries, and the date they are held through.
 *        Read-only. Money is not answered here: delivery 1 carries the Senior's price ($1,299; $1,199 if sold before 11/9).
 *
 *   POST { order_id: <the Senior> }
 *        Sets up the Senior's later deliveries (2 and 3) as their own $0 orders with no day yet, and, for
 *        a Senior still carrying its SENIOR line, re-lines delivery 1 to one Junior-size load with the
 *        price it was sold at kept ($1,199 or $1,299, price-change-1). Idempotent: run it twice and nothing more is created. Sends no text.
 *
 * The rule is in functions/_lib/senior-loads.mjs. */
import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { seniorLoadsFor, ensureSeniorLoads } from '../../_lib/senior-loads.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const orderId = new URL(context.request.url).searchParams.get('order_id');
  if (!orderId) return badRequest('order_id is required');
  return ok(await seniorLoadsFor(db, orderId, { today: businessToday() }));
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (!body || !body.order_id) return badRequest('order_id (the Senior order) is required');
  const who = (actor && actor.identity) || 'operator';
  const r = await ensureSeniorLoads(db, String(body.order_id), { actorId: who, today: businessToday(),
    convert: body.convert !== false });
  if (!r.ok) return r.code === 'NOT_FOUND' ? notFound(r.says) : badRequest(r.says, { reason: r.code, senior_order_id: r.senior_order_id || null });
  return ok(r);
});
