/* /api/driver/referrals — HIS OWN REFERRALS (review-ref-1, owner Bray 2026-11-14: "shows on the driver's own progress ...
   so it's a clear way for the guys to level up").

   GET -> { named, ordered, delivered, recent: [{ friend, day, ordered }] } for the paired driver only: the friends he named
   at the door, how many ordered, how many were delivered. First names only. Nothing about pay (Bray decides a bonus
   later). The claim runs first, so a friend who just ordered counts at once (door-referrals.mjs). */
import { handler, ok, unauthorized, forbidden, requireDb } from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { claimDoorReferrals, driverReferralCounts } from '../../_lib/door-referrals.mjs';

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);
  await claimDoorReferrals(db).catch(() => []);
  return ok(await driverReferralCounts(db, who.driverId));
});
