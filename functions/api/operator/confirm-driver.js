/* POST /api/operator/confirm-driver — "I know for certain they are working."

   The narrow, deliberate override for the one real case: the Operator has
   spoken to the driver, in person or by phone, and knows they are working, but
   nothing was recorded in the app.

   Why it is a separate endpoint rather than a checkbox on the approval:
   5.0H.4 treated *placing a stop on a driver* as evidence they had agreed, and
   that inference is how a route goes out to a teenager who never said yes. This
   makes the claim explicit, attributed, and reversible — an Operator has to say
   who confirmed it and why, and that record is the thing preflight reads.

   It records a HUMAN CLAIM, not an answer from the driver. The driver's own
   YES is still the better evidence and is still what the availability round
   collects; this is what you use when the round did not catch them.

     POST { driver_id, date, reason }   → record the confirmation
     DELETE { driver_id, date }         → withdraw it
     GET  ?date=                        → what has been confirmed for that day */

import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return badRequest('date=YYYY-MM-DD is required');

  const { results = [] } = await db.prepare(
    `SELECT c.*, d.display_name
       FROM driver_working_confirmations c
       LEFT JOIN drivers d ON d.id = c.driver_id
      WHERE c.delivery_date = ? AND c.data_mode = 'PRODUCTION'
      ORDER BY c.confirmed_at`
  ).bind(date).all();

  return ok({
    delivery_date: date,
    confirmations: results,
    note: 'These are the Operator saying they know a driver is working. They are NOT the ' +
      'driver answering — the availability round is still the better record.'
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const driverId = String(body.driver_id || '').trim();
  const date = String(body.date || '').trim();
  const reason = String(body.reason || '').trim();

  if (!driverId) return badRequest('driver_id is required');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('date=YYYY-MM-DD is required');
  if (reason.length < 4) {
    /* A reason is not paperwork. It is the thing somebody reads in three weeks
       when they are working out how a driver ended up on a route they had not
       agreed to. */
    return badRequest('Say how you know they are working — "spoke to him at practice", ' +
      '"texted me directly". A confirmation with no reason is not evidence.');
  }

  const driver = await db.prepare(`SELECT id, display_name, active FROM drivers WHERE id = ?`)
    .bind(driverId).first();
  if (!driver) return notFound('No such driver');
  if (!driver.active) return badRequest(driver.display_name + ' is not an active driver.');

  const ts = nowIso();
  await db.prepare(
    `INSERT INTO driver_working_confirmations
       (id, driver_id, delivery_date, data_mode, confirmed_by, reason, confirmed_at)
     VALUES (?, ?, ?, 'PRODUCTION', ?, ?, ?)
     ON CONFLICT(driver_id, delivery_date, data_mode) DO UPDATE SET
       confirmed_by = excluded.confirmed_by, reason = excluded.reason,
       confirmed_at = excluded.confirmed_at`
  ).bind(newId('dwc'), driverId, date, (actor && actor.identity) || 'operator', reason, ts).run();

  /* No revision bump here since 0016: the confirmation write above fires a
     database trigger that advances the global planning authority inside its own
     transaction — which is what turns "they withdrew" into REPLAN REQUIRED for
     any plan already on a screen. Endpoint code advancing the counter in a
     second call was the model that left eight writer classes uncovered. */

  await audit(db, {
    actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator',
    action: 'DRIVER_CONFIRMED_WORKING', entityType: 'driver', entityId: driverId,
    after: { delivery_date: date, reason, confirmed_at: ts }
  });

  return ok({
    confirmed: true, driver_id: driverId, driver_name: driver.display_name,
    delivery_date: date, confirmed_by: (actor && actor.identity) || 'operator',
    reason, confirmed_at: ts,
    note: 'Recorded as YOUR confirmation that ' + driver.display_name + ' is working. ' +
      'It is not their answer — if you can, still get them to reply so the record is theirs.'
  });
});

export const onRequestDelete = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = (await readJson(context.request)) || {};
  const driverId = String(body.driver_id || '').trim();
  const date = String(body.date || '').trim();
  if (!driverId || !date) return badRequest('driver_id and date are required');

  const res = await db.prepare(
    `DELETE FROM driver_working_confirmations
      WHERE driver_id = ? AND delivery_date = ? AND data_mode = 'PRODUCTION'`
  ).bind(driverId, date).run();

  if ((res.meta && res.meta.changes) || 0) {
    await audit(db, {
      actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator',
      action: 'DRIVER_CONFIRMATION_WITHDRAWN', entityType: 'driver', entityId: driverId,
      after: { delivery_date: date }
    });
  }

  return ok({ withdrawn: (res.meta && res.meta.changes) || 0 });
});
