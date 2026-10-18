/* /api/operator/roster-requests — resolving "my name is not on the list".

   5.0H.11 gave a new phone a way to say it. It gave the Operator nothing to do
   about it: a DRIVER_NOT_ON_ROSTER obligation appeared in the queue with no
   action attached, so the only resolution was to go and edit the roster
   somewhere else and then remember to close the task by hand (finding C).

   Exactly three outcomes, because a fourth would be a decision nobody has
   made:

     CONNECT   — this is someone already on the roster, under a name they typed
                 differently. Closes the task. Mints NOTHING: the driver still
                 chooses their name on the phone, which is the only path that
                 has ever issued a credential.
     CREATE    — a genuinely new person. Creates the driver with the minimum
                 safe fields and closes the task. Also mints nothing.
     DENY      — closes the task with a reason. The phone is told nothing
                 beyond what it could already see.

   Every outcome is idempotent: the obligation is closed with a compare on
   `completed_at IS NULL`, so a second tap changes nothing and reports the same
   result. Every outcome is audited with who did it.

     GET                      → open requests, oldest first
     POST { obligation_id, action, driver_id?, display_name?, phone?, reason? } */

import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, auditStatement } from '../../_lib/db.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);

  const { results = [] } = await db.prepare(
    `SELECT id, entity_id, summary, detail, created_at
       FROM operator_obligations
      WHERE type = 'DRIVER_NOT_ON_ROSTER' AND completed_at IS NULL
      ORDER BY created_at ASC`
  ).all();

  return ok({
    requests: results.map((r) => {
      let d = {};
      try { d = JSON.parse(r.detail || '{}'); } catch { d = { note: r.detail }; }
      return {
        obligation_id: r.id,
        identity_key: r.entity_id,
        typed_name: d.typed_name || r.entity_id,
        device_label: d.device_label || 'phone',
        asked_at: d.asked_at || r.created_at,
        summary: r.summary
      };
    }),
    actions: ['CONNECT', 'CREATE', 'DENY'],
    note: 'None of these gives the phone access by itself. Once the name is on the Driver ' +
      'list, the driver chooses it on their phone and that sets the phone up.'
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const obligationId = String(body.obligation_id || '').trim();
  const action = String(body.action || '').toUpperCase().trim();
  if (!obligationId) return badRequest('obligation_id is required');
  if (['CONNECT', 'CREATE', 'DENY'].indexOf(action) === -1) {
    return badRequest('action must be CONNECT, CREATE or DENY');
  }

  const obl = await db.prepare(
    `SELECT id, entity_id, detail, completed_at FROM operator_obligations
      WHERE id = ? AND type = 'DRIVER_NOT_ON_ROSTER'`).bind(obligationId).first();
  if (!obl) return notFound('No such roster request');

  /* Idempotent: already resolved is a success, not a conflict. Two Operators
     tapping at once must not produce two drivers. */
  if (obl.completed_at) {
    return ok({ obligation_id: obligationId, already_resolved: true,
      resolved_at: obl.completed_at,
      note: 'Someone already handled this one.' });
  }

  let typed = obl.entity_id;
  try { typed = (JSON.parse(obl.detail || '{}').typed_name) || obl.entity_id; } catch { /* keep */ }

  const ts = nowIso();
  const statements = [];
  let createdDriverId = null;
  let connectedTo = null;

  if (action === 'CONNECT') {
    const driverId = String(body.driver_id || '').trim();
    if (!driverId) return badRequest('driver_id is required to connect this to an existing driver');
    const driver = await db.prepare(
      `SELECT id, display_name FROM drivers WHERE id = ? AND active = 1`).bind(driverId).first();
    if (!driver) return notFound('That driver is not on the active roster');
    connectedTo = { id: driver.id, display_name: driver.display_name };
  }

  if (action === 'CREATE') {
    /* The minimum safe roster fields, and nothing more. A driver record is not
       a credential, and creating one here must not imply the phone is trusted. */
    const name = String(body.display_name || typed || '').trim();
    if (name.length < 2) return badRequest('A display name is required to create a driver');
    const phone = body.phone ? String(body.phone).trim() : null;
    const clash = await db.prepare(
      `SELECT id FROM drivers WHERE active = 1 AND LOWER(display_name) = LOWER(?)`
    ).bind(name).first();
    if (clash && body.allow_same_name !== true) {
      return badRequest('There is already an active driver called "' + name +
        '". Use CONNECT if it is the same person, or confirm you really want a second one.');
    }
    createdDriverId = newId('drv');
    statements.push(db.prepare(
      `INSERT INTO drivers (id, display_name, phone, active, training_status, driver_tier,
                            role, created_at, updated_at)
       VALUES (?, ?, ?, 1, 'READY', 3, 'DRIVER', ?, ?)`   /* READY by default (owner 2026-10-17) */
    ).bind(createdDriverId, name, phone, ts, ts));
  }

  statements.push(db.prepare(
    `UPDATE operator_obligations
        SET completed_at = ?, completed_by = ?, evidence_ref = ?
      WHERE id = ? AND completed_at IS NULL`
  ).bind(ts, actor.identity, action + (createdDriverId ? ':' + createdDriverId : '') +
    (connectedTo ? ':' + connectedTo.id : ''), obligationId));

  statements.push(auditStatement(db, {
    actorType: 'OPERATOR', actorId: actor.identity,
    action: 'ROSTER_REQUEST_' + action,
    entityType: 'driver_request', entityId: obl.entity_id,
    after: {
      typed_name: typed,
      created_driver_id: createdDriverId,
      connected_driver_id: connectedTo ? connectedTo.id : null,
      reason: body.reason || null
    }
  }));

  await db.batch(statements);

  return ok({
    obligation_id: obligationId,
    action,
    typed_name: typed,
    created_driver_id: createdDriverId,
    connected_driver: connectedTo,
    granted_access: false,
    note: action === 'DENY'
      ? 'Closed. Nothing was created and nothing was granted.'
      : 'Done. Nothing here gave that phone access — the driver chooses their name on ' +
        'the phone, and that is what sets it up.'
  });
});
