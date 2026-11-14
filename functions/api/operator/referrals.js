/* /api/operator/referrals — WHO REFERRED WHAT (owner, 10/8: "there needs to be some sticker").

   Every open order a driver referred, in one small read, so any screen that shows an order can show
   the REFERRED BY badge without each list endpoint learning about it.

     GET -> { referrals: [{ order_id, driver_id, driver_name, first_name, date }] } */

import { handler, ok, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { claimDoorReferrals } from '../../_lib/door-referrals.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  /* review-ref-1: a friend named at the door who has now ordered is that driver's referral (door-referrals.mjs). */
  await claimDoorReferrals(db).catch(() => []);
  const { results = [] } = await db.prepare(
    `SELECT o.id AS order_id, o.preferred_driver_id AS driver_id, d.display_name AS driver_name,
            COALESCE(o.planned_date, o.requested_date) AS date
       FROM orders o JOIN drivers d ON d.id = o.preferred_driver_id
      WHERE o.archived_at IS NULL AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND o.order_status NOT IN ('CANCELED')
      ORDER BY o.created_at DESC LIMIT 2000`).all().catch(() => ({ results: [] }));
  return ok({ referrals: results.map((r) => ({ ...r,
    /* A fixture "ZZ" prefix (review worlds, tests) is not a name: Referred by Alpha, never Referred by ZZ. */
    first_name: String(r.driver_name || '').trim().replace(/^zz\s+/i, '').split(/\s+/)[0] || r.driver_name })) });
});
