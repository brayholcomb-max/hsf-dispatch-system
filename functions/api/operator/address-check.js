/* /api/operator/address-check (address-truth-1)

   GET    where every open order's address stands, read from the orders (no map request): how many are VERIFIED,
          NEEDS_LOOK (each with its card words and the suggested correction), NOT_CHECKED, KEPT, never checked.
   POST   the one-time backfill: checks every open order (today or later, or undated) that was never checked, whose
          address changed since, or that was NOT_CHECKED more than six hours ago. One cached map lookup per distinct
          address. Answers with the same list, so the button shows the NEEDS_LOOK orders at once.
          { limit } (default 80) caps one press; `remaining` says whether to press again.

   Writes only the orders' address-check columns (and their map point when verified). Never changes an address. */
import { handler, ok, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { audit } from '../../_lib/db.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { checkOpenOrders, addressTruthOf, geocoderFor, OPEN_ORDER_SQL } from '../../_lib/address-truth.mjs';

async function standing(db, today) {
  const { results = [] } = await db.prepare(
    `SELECT o.* FROM orders o
      WHERE ${OPEN_ORDER_SQL}
        AND (COALESCE(o.planned_date, o.requested_date) IS NULL OR COALESCE(o.planned_date, o.requested_date) >= ?)
      ORDER BY COALESCE(o.planned_date, o.requested_date, '9999'), o.customer_name`).bind(today).all();
  const counts = { VERIFIED: 0, NEEDS_LOOK: 0, NOT_CHECKED: 0, KEPT: 0, NEVER_CHECKED: 0 };
  const needsLook = [];
  for (const o of results) {
    const t = addressTruthOf(o);
    if (!t) continue;
    counts[t.status] = (counts[t.status] || 0) + 1;
    if (t.status === 'NEEDS_LOOK') {
      needsLook.push({ order_id: o.id, customer_name: o.customer_name || null, day: o.planned_date || o.requested_date || null,
        typed: t.typed, says: t.says, suggested: t.suggested, reasons: (t.reasons || []).map((r) => r.code) });
    }
  }
  return { open_orders: results.length, counts, needs_look: needsLook };
}

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  const g = geocoderFor(context.env, context.request);
  return ok({ map: g ? g.name : 'OFF', ...(await standing(db, businessToday())) });
});

export const onRequestPost = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const body = (await readJson(context.request)) || {};
  const limit = Math.max(1, Math.min(200, Math.round(Number(body.limit) || 80)));
  const today = businessToday();
  const g = geocoderFor(context.env, context.request);
  const run = await checkOpenOrders(context.env, db, { request: context.request, limit, retry: true, fromDate: today });
  const now = await standing(db, today);
  await audit(db, { actorType: 'OPERATOR', actorId: (actor && actor.identity) || null, action: 'ADDRESS_BACKFILL',
    entityType: 'orders', entityId: null, after: { checked: run.checked, map: g ? g.name : 'OFF', counts: now.counts } }).catch(() => {});
  return ok({ map: g ? g.name : 'OFF', checked: run.checked, remaining: run.considered >= limit, ...now,
    says: now.counts.NEEDS_LOOK
      ? now.counts.NEEDS_LOOK + (now.counts.NEEDS_LOOK === 1 ? ' address needs a look.' : ' addresses need a look.')
      : (g ? 'Every open address was checked.' : 'The map is off, so only the town and ZIP were checked.') });
});
