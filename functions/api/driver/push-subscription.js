/* /api/driver/push-subscription — THIS PHONE WANTS HSF ALERTS (driver-push-1, owner 2026-10-17).
 *
 * The Driver app's one TURN ON ALERTS button ends here: the phone has asked iOS or Android for permission, the
 * browser has made a push subscription, and this stores it against the paired driver and this paired phone. What
 * is sent, and when, is driver-notify.mjs and the owner's rules; a driver is only ever told about his own route.
 *
 *   POST   { endpoint, keys: { p256dh, auth } }   store (or move to the driver paired on this phone now)
 *   GET    ?endpoint=…                            is THIS subscription on file and active? (never the keys)
 *   DELETE ?endpoint=…                            this phone turned alerts off
 *
 * Kept apart from the Operator's push_subscriptions (migration 0105), so no Operator alert can reach a driver. */
import { handler, ok, badRequest, unauthorized, forbidden, readJson, requireDb } from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';

/* A push service is always https. The one exception is a push service on this machine (a local suite), which can
   only ever match a subscription a local test stored. */
const PUSH_URL = /^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/)/;

async function who(context) {
  const db = requireDb(context.env);
  const g = await driverGuard(context, db);
  if (g.error === 'UNAUTHORIZED') return { denied: unauthorized(g.message) };
  if (g.error) return { denied: forbidden(g.message) };
  return { db, driverId: g.driverId, deviceId: g.deviceId || null };
}

export const onRequestPost = handler(async (context) => {
  const { denied, db, driverId, deviceId } = await who(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const endpoint = String(body.endpoint || '').trim();
  const keys = body.keys || {};
  const p256dh = String(keys.p256dh || '').trim();
  const auth = String(keys.auth || '').trim();
  if (!endpoint || !p256dh || !auth) return badRequest('endpoint and keys.p256dh and keys.auth are all required');
  if (!PUSH_URL.test(endpoint) || endpoint.length > 1000) return badRequest('endpoint is not a push service URL');

  const ts = nowIso();
  const existing = await db.prepare(`SELECT id FROM driver_push_subscriptions WHERE endpoint = ?`).bind(endpoint).first();
  let id;
  if (existing) {
    /* THE SAME PHONE, POSSIBLY A DIFFERENT DRIVER. A phone that was re-paired (SWITCH DRIVER) and turns alerts on
       again belongs to whoever is paired on it NOW: the old driver must stop hearing about a route on this phone. */
    id = existing.id;
    await db.prepare(
      `UPDATE driver_push_subscriptions SET driver_id = ?, driver_device_id = ?, p256dh = ?, auth = ?, active = 1,
              last_error = NULL, updated_at = ? WHERE id = ?`).bind(driverId, deviceId, p256dh, auth, ts, id).run();
  } else {
    id = newId('dps');
    await db.prepare(
      `INSERT INTO driver_push_subscriptions (id, driver_id, driver_device_id, endpoint, p256dh, auth, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`).bind(id, driverId, deviceId, endpoint, p256dh, auth, ts, ts).run();
  }
  /* ONE LIVE SUBSCRIPTION PER PAIRED PHONE. A browser holds one subscription per app; a different endpoint from the
     same paired phone means the old one was replaced, so it is retired rather than buzzed twice. */
  if (deviceId) {
    await db.prepare(
      `UPDATE driver_push_subscriptions SET active = 0, last_error = 'Replaced by a newer subscription on this phone',
              updated_at = ? WHERE driver_device_id = ? AND id <> ? AND active = 1`).bind(ts, deviceId, id).run();
  }
  /* A phone that turns alerts on while a notice for his day is still waiting gets it on the next pass: the waiting
     rows are PENDING (NO_PHONE) and driver-notify.mjs sends them while they are still true. */
  await audit(db, { actorType: 'DRIVER', actorId: driverId, action: existing ? 'DRIVER_PUSH_RESUBSCRIBE' : 'DRIVER_PUSH_SUBSCRIBE',
    entityType: 'driver_push_subscription', entityId: id, after: { device: deviceId } });
  return ok({ subscription_id: id, on: true });
});

export const onRequestGet = handler(async (context) => {
  const { denied, db, driverId } = await who(context);
  if (denied) return denied;
  const endpoint = new URL(context.request.url).searchParams.get('endpoint');
  const row = endpoint
    ? await db.prepare(`SELECT id, active, last_error FROM driver_push_subscriptions WHERE endpoint = ? AND driver_id = ?`)
        .bind(endpoint, driverId).first()
    : null;
  const phones = await db.prepare(`SELECT COUNT(*) AS n FROM driver_push_subscriptions WHERE driver_id = ? AND active = 1`)
    .bind(driverId).first();
  /* Keys and endpoints are never returned: they are credentials for talking to a phone. */
  return ok({ this_phone: row ? { on: Number(row.active) === 1, last_error: row.last_error || null } : { on: false },
    phones_on: Number((phones && phones.n) || 0) });
});

export const onRequestDelete = handler(async (context) => {
  const { denied, db, driverId } = await who(context);
  if (denied) return denied;
  const endpoint = new URL(context.request.url).searchParams.get('endpoint');
  if (!endpoint) return badRequest('endpoint is required');
  await db.prepare(`UPDATE driver_push_subscriptions SET active = 0, updated_at = ? WHERE endpoint = ? AND driver_id = ?`)
    .bind(nowIso(), endpoint, driverId).run();
  return ok({ on: false });
});
