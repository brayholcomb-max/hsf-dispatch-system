/* /api/operator/drivers
     GET  — assignable drivers for the SATURDAY board.
     POST — create a driver (prototype convenience; a real roster screen comes
            later). Device tokens are minted by scripts/dev-seed.mjs or by
            POST /api/operator/drivers with { issue_device: true }, and the
            plaintext token is returned exactly once, here, and never stored. */

import { handler, ok, badRequest, unauthorized, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { operatorGuard, OPERATOR_ACTOR, generateDeviceToken, sha256Hex } from '../../_lib/auth.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';

/* 5.0C: operator auth accepts an enrolled device token or the admin secret. */

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const { results = [] } = await db.prepare(
    `SELECT d.*,
            (SELECT COUNT(*) FROM driver_devices dv
              WHERE dv.driver_id = d.id AND dv.active = 1) AS device_count,
            (SELECT MAX(dv.last_seen_at) FROM driver_devices dv
              WHERE dv.driver_id = d.id AND dv.active = 1) AS last_seen_at
       FROM drivers d
      WHERE d.active = 1
      ORDER BY d.driver_tier, d.display_name`
  ).all();
  return ok({ drivers: results });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const name = String(body.display_name || '').trim();
  if (!name) return badRequest('display_name is required');

  const id = newId('drv');
  const ts = nowIso();
  await db.prepare(
    `INSERT INTO drivers (id, display_name, phone, active, training_status, driver_tier, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?, ?, ?)`
  ).bind(
    id, name, body.phone ? String(body.phone).trim() : null,
    /* READY by default (owner 2026-10-17: "every driver should be marked ready"). Training is information,
       never a gate; a new driver's first routes are marked for Lyle by experience (first-routes.mjs). */
    String(body.training_status || 'READY').toUpperCase(),
    Number.isFinite(Number(body.driver_tier)) ? Number(body.driver_tier) : 3,
    ts, ts
  ).run();

  let deviceToken = null, deviceId = null;
  if (body.issue_device) {
    deviceToken = generateDeviceToken();
    deviceId = newId('dev');
    await db.prepare(
      `INSERT INTO driver_devices (id, driver_id, device_token_hash, label, active, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`
    ).bind(deviceId, id, await sha256Hex(deviceToken), body.device_label || 'phone', ts).run();
  }

  await audit(db, {
    actorType: OPERATOR_ACTOR, actorId: (actor && actor.identity) || 'operator', action: 'DRIVER_CREATE',
    entityType: 'driver', entityId: id, after: { display_name: name, device_issued: !!deviceToken }
  });

  /* The plaintext device token is shown ONCE. Only its hash is stored. */
  return ok({ driver_id: id, device_id: deviceId, device_token: deviceToken });
});
