/* /api/operator/push-subscription — register a phone for Operator alerts.

   FOUNDATION ONLY. This stores and removes subscriptions; nothing sends yet.
   See docs/PUSH_NOTIFICATIONS.md for exactly what is still required, and note
   that the Operator app intentionally offers no "enable notifications" control
   until sending actually works.

     POST   { endpoint, keys: { p256dh, auth }, categories? }
     GET    → what is registered for this identity (never the keys)
     DELETE ?endpoint=…  */

import { handler, ok, badRequest, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';

const CATEGORIES = [
  'NEW_ORDER_NEEDS_ACK', 'ROUTE_NEEDS_APPROVAL', 'RELOAD_OR_LOGISTICS',
  'UNPAID_OR_MISMATCH', 'SERIOUS_CUSTOMER_OR_SAFETY',
  /* 5.0H.64 — the first category HSF actually delivers. A day-after check-in
     is the one obligation that is invisible from inside the app: it becomes due
     while nobody is looking at a screen. */
  'CUSTOMER_FOLLOW_UP_DUE',
  /* OCP1 — the alerts HSF now sends: rare, and only for what cannot wait for TODAY. The phrasing
     of each is in operator-events.mjs (PUSH). The follow-up above stays a known category so an
     old phone's subscription still parses, but it is no longer pushed (owner decision, OCP1). */
  'DRIVER_REQUIRED', 'PROMISE_TIGHT', 'PROMISE_URGENT', 'PROMISE_MISS',
  'REPAIR_APPROVAL', 'DRIVER_DROPPED', 'SYSTEM_FAILURE',
  /* DO1: a driver who confirmed work this week changed plans. */
  'COMMITTED_DRIVER_CHANGED'
];

export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const endpoint = String(body.endpoint || '').trim();
  const keys = body.keys || {};
  const p256dh = String(keys.p256dh || '').trim();
  const auth = String(keys.auth || '').trim();
  if (!endpoint || !p256dh || !auth) {
    return badRequest('endpoint and keys.p256dh and keys.auth are all required');
  }

  /* Unknown categories are dropped rather than stored — a typo must not become
     a category that silently never fires. */
  const wanted = Array.isArray(body.categories)
    ? body.categories.filter((c) => CATEGORIES.includes(String(c).toUpperCase()))
    : CATEGORIES;


/* A NEW LISTENER DESERVES THE ALERTS NOBODY EVER HEARD (5.0H.66).
 *
 * The notifier gives up on an undelivered notification after a bounded number
 * of cron rounds, so a broken endpoint is not poked for ever. That limit is
 * about a BROKEN PHONE, not about the obligation — and when a real phone
 * subscribes for the first time, the reason those rounds failed has just
 * changed.
 *
 * So subscribing clears the round count on everything still undelivered. It
 * cannot cause a double buzz: `delivered` is untouched, and anything a push
 * service already accepted stays settled for ever.
 *
 * This is the whole reason Harlan can turn notifications on for the first time
 * on a Sunday and still be told about Saturday's check-ins. */
async function wakeUndelivered(db) {
  await db.prepare(
    `UPDATE notification_sends SET rounds = 0 WHERE delivered = 0`
  ).run().catch(() => null);
}

  const ts = nowIso();
  const existing = await db.prepare(
    `SELECT id FROM push_subscriptions WHERE endpoint = ?`
  ).bind(endpoint).first();

  if (existing) {
    await db.prepare(
      `UPDATE push_subscriptions
          SET p256dh = ?, auth = ?, categories_json = ?, identity = ?,
              operator_device_id = ?, active = 1, last_error = NULL
        WHERE id = ?`
    ).bind(p256dh, auth, JSON.stringify(wanted), actor.identity,
      actor.deviceId || null, existing.id).run();
    await wakeUndelivered(db);
    return ok({ subscription_id: existing.id, updated: true, categories: wanted, delivery: 'CUSTOMER_FOLLOW_UP_DUE' });
  }

  const id = newId('push');
  await db.prepare(
    `INSERT INTO push_subscriptions
       (id, operator_device_id, identity, endpoint, p256dh, auth, categories_json, active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
  ).bind(id, actor.deviceId || null, actor.identity, endpoint, p256dh,
    auth, JSON.stringify(wanted), ts).run();

  await wakeUndelivered(db);

  await audit(db, {
    actorType: 'OPERATOR', actorId: actor.identity, action: 'PUSH_SUBSCRIBE',
    entityType: 'push_subscription', entityId: id, after: { categories: wanted }
  });

  return ok({
    subscription_id: id, created: true, categories: wanted,
    delivery: 'CUSTOMER_FOLLOW_UP_DUE',
    note: 'Stored. Day-after customer check-ins are delivered by the notifier ' +
      'Worker; every other category is still storage only.'
  });
});

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  /* Keys are never returned: they are credentials for talking to that phone. */
  const { results = [] } = await db.prepare(
    `SELECT id, identity, operator_device_id, categories_json, active, created_at, last_used_at, last_error
       FROM push_subscriptions ORDER BY created_at DESC`
  ).all();
  return ok({
    subscriptions: results.map((r) => ({
      ...r,
      categories: (() => { try { return JSON.parse(r.categories_json || '[]'); } catch { return []; } })(),
      categories_json: undefined
    })),
    delivery: 'CUSTOMER_FOLLOW_UP_DUE',
    available_categories: CATEGORIES
  });
});

export const onRequestDelete = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;
  const url = new URL(context.request.url);
  const endpoint = url.searchParams.get('endpoint');
  if (!endpoint) return badRequest('endpoint is required');
  await db.prepare(`UPDATE push_subscriptions SET active = 0 WHERE endpoint = ?`).bind(endpoint).run();
  await audit(db, {
    actorType: 'OPERATOR', actorId: actor.identity, action: 'PUSH_UNSUBSCRIBE',
    entityType: 'push_subscription', entityId: null, after: { active: 0 }
  });
  return ok({ unsubscribed: true });
});
