/* /api/operator/past-sale — RECORD PAST SALE (Revenue Truth 2).
 *
 * A delivery that already happened and never reached the app. Required: what was ordered and
 * how much money came in. Everything else is optional. See functions/_lib/past-sale.mjs.
 *
 *   POST { package | items, received, due?, tip?, customer_name?, occurred_date?,
 *          payment_method?, driver_id?, note?, source_ref?, idempotency_key?,
 *          confirm_not_duplicate? }
 *   GET  → the past sales, newest first */

import { handler, ok, badRequest, fail } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { readJson } from '../../_lib/http.mjs';
import { dollarStringFromCents } from '../../_lib/db.mjs';
import { recordPastSale } from '../../_lib/past-sale.mjs';

export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const r = await recordPastSale(db, body, actor && actor.identity);
  if (r.status === 200) return ok(r.body);
  if (r.status === 409) return fail(409, r.code, r.error, r.extra || {});
  return badRequest(r.error);
});

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  const { results = [] } = await db.prepare(
    `SELECT id, occurred_date, customer_name, description, amount_cents, received_cents, tip_cents,
            status, payment_method, driver_id, difference_cents, difference_class, source_ref
       FROM revenue_entries
      WHERE source_type = 'PAST_SALE' AND data_mode = 'PRODUCTION'
      ORDER BY occurred_date DESC, created_at DESC LIMIT 200`).all();
  return ok({
    past_sales: results.map((r) => ({
      ...r,
      amount_display: dollarStringFromCents(r.amount_cents),
      received_display: dollarStringFromCents(r.received_cents),
      tip_display: r.tip_cents ? dollarStringFromCents(r.tip_cents) : null
    })),
    basis: 'Sales recorded after the fact: what was ordered and the money that came in. ' +
      'They are not orders, so they never create route, staffing or message work.'
  });
});
