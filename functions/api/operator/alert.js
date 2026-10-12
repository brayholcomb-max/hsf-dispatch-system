/* GET /api/operator/alert?ev=<notification id> - WHAT HAPPENED TO THE ALERT I JUST TAPPED
 * (notify-deeplink-1).
 *
 * A notification is a doorway into work HSF already keeps (an obligation, a problem, a queue), not a
 * second copy of it. This answers one question about one doorway: is the work still waiting, and if
 * somebody already dealt with it, ONE plain line - "Already handled: ... by Lyle at 3:20 PM." - so
 * the screen the tap lands on can say so instead of a scary toast. It also returns the alert's own
 * target and address (the same ones its push and its feed row carry). It reads; it never writes. */
import { handler, ok, badRequest, notFound } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { alertStatus } from '../../_lib/notify-target.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  const key = new URL(context.request.url).searchParams.get('ev');
  if (!key || key.length > 160) return badRequest('ev is required');
  const status = await alertStatus(db, key);
  if (!status) return notFound('No such alert');
  return ok(status);
});
