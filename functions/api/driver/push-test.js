/* POST /api/driver/push-test — SEND ME A TEST ALERT (driver-push-1).
 *
 * The Driver's Settings has one button for it. It goes through the real path (the same signing, the same ledger,
 * the same "what was that push?" answer) to this phone, so an alert that arrives proves a real one will. HSF knows
 * whether a push service ACCEPTED it, not whether the phone showed it, and says so. */
import { handler, ok, badRequest, unauthorized, forbidden, requireDb } from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { sendDriverTest } from '../../_lib/driver-notify.mjs';

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const g = await driverGuard(context, db);
  if (g.error === 'UNAUTHORIZED') return unauthorized(g.message);
  if (g.error) return forbidden(g.message);
  const r = await sendDriverTest(db, context.env, { driverId: g.driverId, deviceId: g.deviceId || null });
  if (r.reason === 'NOT_CONFIGURED') {
    return badRequest('HSF cannot send alerts from here yet (the signing key is not set). Tell Bray.',
      { reason: 'NO_SIGNING_KEY_ON_PAGES' });
  }
  if (r.reason === 'NO_PHONE') {
    return badRequest('Alerts are not on for this phone yet. Tap TURN ON ALERTS first.', { reason: 'NO_SUBSCRIPTION' });
  }
  return ok({ accepted: r.accepted, phones: r.phones,
    says: r.accepted ? 'Sent. It should show on this phone in a few seconds.' : 'It did not go through. Try TURN ON ALERTS again.',
    delivered_proof: false });
});
