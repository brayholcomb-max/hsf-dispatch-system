/* POST /api/quo/webhook — QUO TELLS HSF ABOUT TEXTS (quo-send-1).
 *
 * message.received   a reply to the HSF inbox: stored, matched by phone, shown on TODAY; STOP / wrong number recorded
 * message.delivered, message.undelivered, message.failed   what happened to a text HSF sent
 *
 * NOTHING IS BELIEVED UNSIGNED. The raw body is checked against QUO_WEBHOOK_SECRET (quo.mjs verifyWebhook) before it is
 * parsed. No secret set: 503, and Quo keeps retrying for about a day, so nothing is lost while the owner sets it up.
 * Every delivery id is answered once (quo_webhook_events): Quo retries anything that was not a 2xx. */

import { json, requireDb } from '../../_lib/http.mjs';
import { nowIso } from '../../_lib/db.mjs';
import { webhookSecret, verifyWebhook, readEvent } from '../../_lib/quo.mjs';
import { applyEvent } from '../../_lib/quo-inbox.mjs';

export const onRequestPost = async (context) => {
  const secret = webhookSecret(context.env);
  if (!secret) return json({ ok: false, error: 'Quo replies are not set up yet' }, 503);
  const raw = await context.request.text();
  const v = await verifyWebhook(secret, context.request.headers, raw);
  if (!v.ok) return json({ ok: false, error: 'signature ' + v.why }, 401);
  let payload;
  try { payload = JSON.parse(raw); } catch { return json({ ok: false, error: 'not JSON' }, 400); }
  const db = requireDb(context.env);
  const ev = readEvent(payload);
  const deliveryId = v.id || ('legacy:' + (payload.id || ev.type + ':' + ev.id));
  const seen = await db.prepare(`SELECT outcome FROM quo_webhook_events WHERE id = ?`).bind(deliveryId).first().catch(() => null);
  if (seen) return json({ ok: true, duplicate: true, outcome: seen.outcome });
  const outcome = await applyEvent(db, payload);
  await db.prepare(`INSERT OR IGNORE INTO quo_webhook_events (id, type, quo_id, outcome, received_at) VALUES (?, ?, ?, ?, ?)`)
    .bind(deliveryId, ev.type || 'unknown', ev.id || null, outcome, nowIso()).run();
  return json({ ok: true, outcome });
};

export const onRequestGet = async () => json({ ok: false, error: 'POST only' }, 405);
