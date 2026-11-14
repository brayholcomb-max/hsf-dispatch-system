/* POST /api/operator/office-complete — "Driver says delivered" (driver-close-1, owner 11/14).
 *
 *   POST { stop_id, note? }
 *
 * Saturday 11/14: two of Bowman's and Sawyer's stops had the delivery, the stack photo and the cash (with the
 * tip) on HSF, and no COMPLETE, because the one FINISH STOP tap that sends it never arrived. Their days could not
 * close and the office had no button to finish a stop. The office chased the drivers by text five times.
 *
 * WHEN IT IS OFFERED. Only for a stop HSF already holds DELIVERED, PAYMENT and the after photo for (a PHOTO event, a
 * photo skipped with its reason, or a stack photo on HSF): the driver's word finishes what the record already shows. A
 * stop missing any of them is refused by name, because then the question is for the driver and the customer
 * (unfinished-stops.mjs: the app never decides a delivery happened).
 *
 * WHAT IT WRITES, in one batch (stop-settle.mjs):
 *   the COMPLETE event `office-COMPLETE-<stop>`, payload office_recorded + who + when, and NO client time: nobody
 *     watched the stop finish, so nothing invents a PARKED-to-COMPLETE duration and every speed reader skips it;
 *   the stop COMPLETE, the order COMPLETED when nothing else of it is still to do, an unsettled fee waived;
 *   an audit row OFFICE_DRIVER_SAYS_DELIVERED with the operator who tapped it and the stop before and after.
 * Then the revenue line is booked from that COMPLETE (convergeLedger), as TODAY would on its next load.
 * A stop already COMPLETE answers changed:false; a CANCELED one is refused. */

import { handler, ok, badRequest, notFound, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { auditStatement, nowIso } from '../../_lib/db.mjs';
import { OPERATOR_ACTOR } from '../../_lib/auth.mjs';
import { settleDeliveredStatements, officeCompleteCheck, missingWords } from '../../_lib/stop-settle.mjs';
import { releaseSettledFeeObligations } from '../../_lib/delivered-fee-settle.mjs';

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const stopId = String(body.stop_id || '').trim();
  if (!stopId) return badRequest('Say which stop (stop_id).');

  const stop = await db.prepare(
    `SELECT s.id, s.order_id, s.status, r.route_date, r.driver_id, d.display_name AS driver_name, o.customer_name
       FROM route_stops s JOIN routes r ON r.id = s.route_id JOIN orders o ON o.id = s.order_id
       LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE s.id = ?`).bind(stopId).first();
  if (!stop) return notFound('That stop is not on a route.');
  const name = stop.customer_name || 'That customer';
  const first = String(stop.driver_name || '').trim().split(/\s+/)[0] || 'the driver';
  const st = String(stop.status || '').toUpperCase();
  if (st === 'COMPLETE') {
    return ok({ changed: false, already: true, stop_id: stop.id,
      says: name + ' is already finished. Nothing was changed.' });
  }
  if (st === 'CANCELED') {
    return fail(409, 'STOP_CLOSED', name + '’s stop was closed without a delivery. Nothing was changed.',
      { changed: false });
  }
  const check = await officeCompleteCheck(db, stop.id);
  if (!check.ok) {
    return fail(409, 'NOT_RECORDED_YET', 'HSF does not have ' + missingWords(check.missing) + ' for ' + name +
      ' yet. Ask ' + first + ' to finish it on his phone, or record the delivery on the order.',
      { changed: false, missing: check.missing });
  }

  const ts = nowIso();
  const who = (actor && actor.identity) || 'operator';
  const note = String(body.note || '').replace(/\s+/g, ' ').trim().slice(0, 300) || null;
  const statements = settleDeliveredStatements(db, {
    stopId: stop.id, orderId: stop.order_id, eventId: 'office-COMPLETE-' + stop.id,
    payload: { office_recorded: true, source: 'OFFICE_DRIVER_SAYS_DELIVERED', recorded_by: who, recorded_at: ts,
      timing: 'NOT_OBSERVED', note },
    clientAt: null, ts });
  statements.push(auditStatement(db, { actorType: OPERATOR_ACTOR, actorId: who,
    action: 'OFFICE_DRIVER_SAYS_DELIVERED', entityType: 'route_stop', entityId: stop.id,
    before: { status: stop.status },
    after: { status: 'COMPLETE', office_recorded: true, event_id: 'office-COMPLETE-' + stop.id,
      driver_id: stop.driver_id, route_date: stop.route_date, note } }));
  try {
    await db.batch(statements);
  } catch (err) {
    return fail(500, 'NOT_APPLIED', 'Nothing was changed. ' + String((err && err.message) || err), { changed: false });
  }
  try { await releaseSettledFeeObligations(db, [stop.order_id]); } catch (e) { /* TODAY settles it on the next load */ }
  try {
    const { convergeLedger } = await import('../../_lib/money-truth.mjs');
    await convergeLedger(db, { actor: 'SYSTEM:office-complete' });
  } catch (e) { /* TODAY books the line on its next load */ }

  return ok({ changed: true, stop_id: stop.id, order_id: stop.order_id, office_recorded: true,
    says: name + ' is finished, recorded by the office because ' + first + ' says he delivered. ' +
      'No time was recorded for it. ' + first + ' can finish his day now.' });
});
