/* A DRIVER'S PHONES, AND THE ONE CONTROL THE OWNER HAS OVER THEM (2026-09-05).
 *
 * Until this file, there was no way to revoke a driver's phone. The only
 * revoke in the product — MORE → Devices → YES, REVOKE IT — updates
 * `operator_devices`: the Operator's own handsets. A driver's phone, once
 * paired, stayed paired until somebody edited the database.
 *
 * That was tolerable while an Operator approved every pairing by hand. It is
 * not tolerable now that a phone pairs itself the moment a name is tapped:
 * the approval tap is gone, so REVOKE is the whole of the owner's control
 * against somebody borrowing a name. `driverGuard` already refuses a device
 * with active = 0, so this is a real lock, not a label.
 *
 *   GET                       every driver device, active or not, newest first
 *   DELETE ?id=<device_id>    revoke one — the token stops working on its next
 *                             request
 *
 * `driver_devices` has no revoked_at column; `active = 0` is the record. */

import { handler, ok, badRequest, unauthorized, fail, readJson, requireDb, notFound } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { generateOperatorToken, sha256Hex, operatorAuth } from '../../_lib/auth.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  const { results = [] } = await db.prepare(
    `SELECT v.id, v.driver_id, d.display_name AS driver_name, v.label, v.active,
            v.created_at, v.last_seen_at
       FROM driver_devices v JOIN drivers d ON d.id = v.driver_id
      ORDER BY v.created_at DESC`
  ).all();
  /* HAS THIS PHONE TURNED ALERTS ON (driver-push-1)? A yes/no per phone, so Lyle can see who will be buzzed about his
     route and who still needs to tap TURN ON ALERTS. Never the endpoint or keys. Its own read, so a database without
     0105 still lists the phones. */
  const { results: on = [] } = await db.prepare(
    `SELECT DISTINCT driver_device_id AS id FROM driver_push_subscriptions WHERE active = 1 AND driver_device_id IS NOT NULL`
  ).all().catch(() => ({ results: null }));
  const alertsKnown = Array.isArray(on);
  const onSet = new Set((on || []).map((r) => r.id));
  return ok({ devices: results.map((v) => ({ ...v, alerts_on: alertsKnown ? onSet.has(v.id) : null })) });
});

export const onRequestDelete = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;
  const url = new URL(context.request.url);
  const id = String(url.searchParams.get('id') || '').trim();
  if (!id) return badRequest('id is required');

  const row = await db.prepare(
    `SELECT v.id, v.driver_id, v.active, d.display_name
       FROM driver_devices v JOIN drivers d ON d.id = v.driver_id WHERE v.id = ?`
  ).bind(id).first();
  if (!row) return notFound('No such phone');

  /* Idempotent: revoking a revoked phone is the same fact stated twice. */
  if (Number(row.active) === 1) {
    await db.prepare(`UPDATE driver_devices SET active = 0 WHERE id = ?`).bind(id).run();
  }
  /* security-1: its alerts stop with it (push-latest also checks the phone is still paired). */
  await db.prepare(`UPDATE driver_push_subscriptions SET active = 0, updated_at = ? WHERE driver_device_id = ? AND active = 1`)
    .bind(nowIso(), id).run().catch(() => null);
  await audit(db, {
    actorType: 'OPERATOR', actorId: actor.identity, action: 'DRIVER_DEVICE_REVOKE',
    entityType: 'driver_device', entityId: id,
    after: { driver_id: row.driver_id, driver_name: row.display_name, revoked_at: nowIso() }
  });
  return ok({ device_id: id, driver_id: row.driver_id, revoked: true,
              already: Number(row.active) !== 1 });
});
