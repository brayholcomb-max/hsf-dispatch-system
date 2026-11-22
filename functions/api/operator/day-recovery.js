/* /api/operator/day-recovery — THE THINGS WE DO EVERY WEEKEND WHEN A LIVE DAY CHANGES (day-recovery-1, owner 2026-11-08:
 * "the app needs to be better for the stuff we typically do, I cant emphasis this anymore!!!").
 *
 *   GET  ?date=YYYY-MM-DD   the day's drivers (who has a route, stops left, who said yes and is not driving, who is out),
 *                           the deliveries waiting for a driver (HELD, shown first on TODAY), and the customer texts
 *                           waiting to be sent.
 *   POST { action: 'DRIVER_OUT', date, driver_id, choices?: { order_id: driver_id | 'HOLD' }, reason? }
 *        the preview: his stops still to do, the best drivers for each, the effect of the choice on every changed route
 *        and every customer's told window, the texts. Writes nothing.
 *   POST { action: 'DRIVER_OUT', ..., send: true, choices (every stop), versions, override_reason? }
 *        moves them in one batch (functions/_lib/driver-out.mjs). Past a driver's stated end is refused (use
 *        /live-add EXTEND_END when he agrees); a broken promise needs a typed reason.
 *   POST { action: 'MOVE_STOPS', date, from_driver_id }                       (move-stop-1) his stops still to do, each
 *        movable or not (and why not, in words). Writes nothing.
 *   POST { action: 'MOVE_STOPS', date, from_driver_id, choices: { order_id: driver_id | 'HOLD' | null } }   ANY SUBSET of
 *        them: the preview, exactly as DRIVER IS OUT's (null = suggest a driver). He stays in the crew; his other stops
 *        stay as sent. Writes nothing.
 *   POST { action: 'MOVE_STOPS', ..., send: true, choices (a driver or HOLD for each), versions, override_reason? }
 *        moves them in one batch (functions/_lib/move-stops.mjs), with DRIVER IS OUT's refusals (ROUTE_CHANGED,
 *        PAST_DRIVER_END, NEEDS_REASON) and a stop with work at the door refused by name (STOP_WORKED).
 *   POST { action: 'TRUCK_SIZE', date, driver_id, juniors, said_by?: DRIVER | OWNER | LOADED, note?, truck_id? }
 *        "Truck holds about N Juniors (driver said)": the working capacity only (truck-quick-size.mjs).
 *   POST { action: 'END_MEASURE', date, driver_id, end_measure: LAST_DELIVERY | BACK_AT_BARN }
 *        where his stated end is measured (availability-state.mjs setEndMeasure).
 *   POST { action: 'RELEASE_HOLD', date, order_id, reason }   a held delivery no longer needs a driver today.
 *   POST { action: 'TEXT_DONE', text_id, outcome: SENT | SKIPPED }   a person sent the drafted text (or will not).
 * Nothing here sends a text. */

import { handler, ok, badRequest, fail, readJson, requireDb, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { testNowMs } from '../../_lib/send-check.mjs';
import { businessDate } from '../../_lib/business-date.mjs';
import { driverOutPreview, driverOutCommit, publicOutPreview, recoveryDay, OUT_REASONS } from '../../_lib/driver-out.mjs';
import { moveStopsPreview, moveStopsCommit, publicMovePreview } from '../../_lib/move-stops.mjs';
import { quickTruckSize } from '../../_lib/truck-quick-size.mjs';
import { setEndMeasure, AvailabilityError } from '../../_lib/availability-state.mjs';
import { releaseHold } from '../../_lib/held-stops.mjs';
import { openTexts, markText } from '../../_lib/recovery-texts.mjs';
import { noteRouteApprovals, deliverDriverAlerts } from '../../_lib/driver-notify.mjs';
import { repairInBackground } from '../../_lib/route-repair-auto.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const nowMs = testNowMs(context);
  const date = url.searchParams.get('date') || businessDate(new Date(nowMs));
  if (!DATE_RE.test(date)) return badRequest('date should look like 2026-11-08');
  const day = await recoveryDay(db, date);
  const sent = day.drivers.some((d) => d.has_route);
  return ok({ delivery_date: date, today: businessDate(new Date(nowMs)) === date, sent, ...day,
    texts: await openTexts(db, date), reasons: OUT_REASONS });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const who = (actor && actor.identity) || 'operator';
  const action = String(body.action || '').toUpperCase();
  const nowMs = testNowMs(context);
  const date = String(body.date || businessDate(new Date(nowMs))).trim();
  if (action !== 'TEXT_DONE' && !DATE_RE.test(date)) return badRequest('date should look like 2026-11-08');
  const driverId = String(body.driver_id || body.from_driver_id || '').trim();

  if (action === 'TEXT_DONE') {
    const r = await markText(db, { id: String(body.text_id || ''), outcome: body.outcome, by: who });
    return r.ok ? ok(r) : fail(r.status || 409, r.code, r.says, {});
  }
  if (action === 'RELEASE_HOLD') {
    const r = await releaseHold(db, { date, orderId: String(body.order_id || ''), reason: body.reason, by: who });
    return r.ok ? ok(r) : fail(r.status || 409, r.code, r.says, {});
  }
  if (!driverId) return badRequest('Pick the driver (driver_id).');
  if (action === 'END_MEASURE') {
    try {
      const r = await setEndMeasure(db, { date, driverId, measure: body.end_measure, actor: who });
      if (r.changed) await repairInBackground(context, date, 'DRIVER_HOURS_CHANGED', driverId);
      return ok({ ...r, says: r.end_measure === 'BACK_AT_BARN' ? 'Saved: he has to be back at the barn by his end.'
        : 'Saved: his end is his last delivery done, then he goes home.' });
    } catch (e) {
      if (e instanceof AvailabilityError) return fail(400, e.code, e.message, {});
      throw e;
    }
  }
  if (action === 'TRUCK_SIZE') {
    const r = await quickTruckSize(db, { date, driverId, truckId: body.truck_id || null, juniors: body.juniors,
      saidBy: body.said_by || 'DRIVER', note: body.note || null, actor: who });
    if (!r.ok) return fail(r.status || 409, r.code, r.says, {});
    /* A truck's size is what sent loads were built on: the day is checked for a repair, which waits for review. */
    await repairInBackground(context, date, 'TRUCK_CHANGED', driverId);
    return ok(r);
  }
  if (action !== 'DRIVER_OUT' && action !== 'MOVE_STOPS') {
    return badRequest('action is DRIVER_OUT, MOVE_STOPS, TRUCK_SIZE, END_MEASURE, RELEASE_HOLD or TEXT_DONE');
  }

  const choices = body.choices && typeof body.choices === 'object' ? body.choices : {};
  const reason = String(body.reason || 'BREAKDOWN').toUpperCase();
  const syntheticRoad = testControlsEnabled(context.env) && context.request.headers.get('X-HSF-Test-Road') === '1';
  /* Every changed phone is told exactly as an approval tells it: the receivers and the driver the stops left. */
  const tellPhones = async () => {
    const alerts = noteRouteApprovals(db, date, { now: Date.now() })
      .then(() => deliverDriverAlerts(db, context.env, { now: Date.now() })).catch(() => null);
    if (typeof context.waitUntil === 'function') context.waitUntil(alerts); else await alerts;
  };
  if (action === 'MOVE_STOPS') {
    if (body.send !== true) {
      const p = await moveStopsPreview(db, context.env, { date, fromDriverId: driverId, choices, nowMs, syntheticRoad });
      if (!p.ok) return fail(409, p.code, p.says, { sent: false });
      return ok({ ...publicMovePreview(p), sent: false });
    }
    const r = await moveStopsCommit(db, context.env, { date, fromDriverId: driverId, choices, overrideReason: body.override_reason,
      versions: body.versions || null, nowMs, syntheticRoad, actorId: who });
    if (!r.ok) return fail(r.status || 409, r.code, r.says, { sent: false, preview: r.preview || null });
    await tellPhones();
    return ok({ ...r, sent: true });
  }
  if (body.send !== true) {
    const p = await driverOutPreview(db, context.env, { date, driverId, choices, reason, nowMs, syntheticRoad });
    if (!p.ok) return fail(409, p.code, p.says, { sent: false });
    return ok({ ...publicOutPreview(p), sent: false });
  }
  const r = await driverOutCommit(db, context.env, { date, driverId, choices, reason, overrideReason: body.override_reason,
    versions: body.versions || null, nowMs, syntheticRoad, actorId: who });
  if (!r.ok) return fail(r.status || 409, r.code, r.says, { sent: false, preview: r.preview || null });
  await tellPhones();
  return ok({ ...r, sent: true });
});
