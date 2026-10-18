/* POST /api/driver/push-latest { endpoint } — WHAT THE DRIVER'S LOCK SCREEN SAYS (driver-push-1).
 *
 * HSF's pushes carry no body (web-push.mjs), so the Driver app's service worker asks, on receipt, what the push was.
 * It proves which phone it is with its own push endpoint (a capability URL only the push service and HSF hold),
 * not with the device token, which a service worker cannot read. The answer is that driver's own oldest unshown
 * alert (driver-notify.mjs latestDriverPushFor): his day, his barn time, what to bring. Never a customer, and never
 * another driver's alert: a lookup that matches nothing gets the plain fallback. */
import { handler, ok, readJson, badRequest, requireDb } from '../../_lib/http.mjs';
import { latestDriverPushFor, FALLBACK } from '../../_lib/driver-notify.mjs';

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (!body || typeof body.endpoint !== 'string' ||
      !/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/)/.test(body.endpoint)) {
    return badRequest('endpoint required');
  }
  const note = await latestDriverPushFor(db, body.endpoint);
  return ok(note || { ...FALLBACK });
});
