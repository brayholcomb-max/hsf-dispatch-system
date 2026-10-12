/* POST /api/push/latest { endpoint } — WHAT THE LOCK SCREEN SAYS (OCP1, 2026-09-22).
 *
 * HSF's pushes carry no body (web-push.mjs), so the phone's service worker asks, on receipt, what
 * the newest alert for THIS phone was. The phone proves which subscription it is with its own push
 * endpoint — a capability URL only the push service and HSF hold — rather than an Operator token a
 * service worker cannot reach. The answer is THAT push's own alert (each one is handed out once,
 * oldest first): a title that says what happened and who (a first name), the one thing to do, and
 * the place a tap opens (notify-target.mjs). No phone number, address or amount. */
import { handler, ok, readJson, badRequest, requireDb } from '../../_lib/http.mjs';
import { latestPushFor } from '../../_lib/operator-events.mjs';

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  /* A push service is always https. The one exception is a push service on this machine (the
     notify-lyle-1 browser suite runs one), which can only ever match a subscription stored by a
     local test; a lookup that matches nothing answers nothing. */
  if (!body || typeof body.endpoint !== 'string' ||
      !/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/)/.test(body.endpoint)) {
    return badRequest('endpoint required');
  }
  const note = await latestPushFor(db, body.endpoint);
  return ok(note || { title: 'High School Firewood', body: 'Something needs you. Tap to see what.',
    tag: 'hsf-alert', url: '/operator/#today' });
});
