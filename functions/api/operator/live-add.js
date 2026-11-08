/* /api/operator/live-add — ADD TO DRIVER NOW (live-dispatch-1, owner 2026-11-07). See functions/_lib/live-add.mjs.
 *
 *   GET  ?date=YYYY-MM-DD        what can be added (the day's orders on no phone) and to whom (drivers on the day)
 *   POST { date, driver_id, order_id, position?, new_load? }                    the preview: new ETAs vs promises
 *   POST { ..., send: true, route_version, reason? }                            send it to his phone
 *
 * A preview writes nothing. A send changes ONE driver's route (a new version, his phone told) and nobody else's. A
 * promise it breaks, a stated end it passes or a barn trip after the barn closes is a warning that needs a typed
 * reason, never a dead end. */

import { handler, ok, badRequest, fail, readJson, requireDb, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { liveAddPreview, liveAddCommit, liveAddChoices, publicPreview, extendDriverEnd } from '../../_lib/live-add.mjs';
import { testNowMs } from '../../_lib/send-check.mjs';
import { noteRouteApprovals, deliverDriverAlerts } from '../../_lib/driver-notify.mjs';
import { businessDate } from '../../_lib/business-date.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const nowMs = testNowMs(context);
  const date = url.searchParams.get('date') || businessDate(new Date(nowMs));
  if (!DATE_RE.test(date)) return badRequest('date should look like 2026-11-07');
  return ok(await liveAddChoices(db, { date, nowMs }));
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const date = String(body.date || '').trim();
  if (!DATE_RE.test(date)) return badRequest('date should look like 2026-11-07');
  const driverId = String(body.driver_id || '').trim();
  const orderId = String(body.order_id || '').trim();
  if (!driverId) return badRequest('Pick the driver (driver_id).');
  /* HE AGREED TO A LATER END: one tap after PAST_DRIVER_END, then the preview again. */
  if (String(body.action || '').toUpperCase() === 'EXTEND_END') {
    const r = await extendDriverEnd(db, { date, driverId, newEnd: String(body.new_end || '').trim(), actor: (actor && actor.identity) || 'operator' });
    return r.ok ? ok(r) : fail(r.status || 409, r.code, r.says, {});
  }
  if (!orderId) return badRequest('Pick the order (order_id).');
  const position = body.position === undefined || body.position === null || body.position === '' ? null : Number(body.position);
  if (position !== null && (!Number.isFinite(position) || position < 0)) return badRequest('position is the place among his stops still to come, 0 = next.');
  const newLoad = body.new_load === undefined || body.new_load === null ? null : !!body.new_load;
  const nowMs = testNowMs(context);
  /* The synthetic road is a test control, the same gate plan.js uses; production never sets it. */
  const roadHeader = testControlsEnabled(context.env)
    ? context.request.headers.get('X-HSF-Test-Road') : null;
  const syntheticRoad = roadHeader === '1';

  if (body.send !== true) {
    const p = await liveAddPreview(db, context.env, { date, driverId, orderId, position, newLoad, nowMs, syntheticRoad });
    if (!p.ok) return fail(409, p.code, p.says, { sent: false });
    return ok({ ...publicPreview(p), sent: false });
  }
  const r = await liveAddCommit(db, context.env, { date, driverId, orderId, position, newLoad,
    routeVersion: body.route_version === undefined ? null : body.route_version, reason: body.reason,
    nowMs, syntheticRoad, actorId: (actor && actor.identity) || 'operator' });
  if (!r.ok) return fail(r.status || 409, r.code, r.says, { sent: false, preview: r.preview || null });
  /* His phone is told exactly as an approval tells it: only him, only because his route changed. */
  const alerts = noteRouteApprovals(db, date, { now: Date.now() })
    .then(() => deliverDriverAlerts(db, context.env, { now: Date.now() })).catch(() => null);
  if (typeof context.waitUntil === 'function') context.waitUntil(alerts); else await alerts;
  return ok({ ...r, sent: true });
});
