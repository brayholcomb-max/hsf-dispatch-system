/* REPLIES AND DELIVERY FROM QUO (quo-send-1). What the webhook writes and what TODAY reads back.
 *
 *   an inbound text      communication_events type TEXT_RECEIVED, status RECEIVED, matched by phone to a driver or to
 *                        the customer's newest order. Unread until somebody taps READ on TODAY.
 *   STOP / wrong number  contact_consent_events (method QUO_REPLY), the same log the queue already suppresses from.
 *   delivered / not      quo_sends.delivery_status by the Quo message id. Undelivered ones are listed on TODAY to try
 *                        again (quo-send.mjs quoRetry) or put away. */

import { newId, nowIso } from './db.mjs';
import { normalizePhone } from './canonical.mjs';
import { consentFromReply, readEvent } from './quo.mjs';
import { displayName } from './message-queue.mjs';

export const TEXT_RECEIVED = 'TEXT_RECEIVED';
const DELIVERY = { 'message.delivered': 'delivered', 'message.undelivered': 'undelivered', 'message.failed': 'failed' };

/* Who a phone belongs to: an active driver first, else the newest order with that number. */
export async function matchPhone(db, phoneKey) {
  if (!/^\d{10}$/.test(phoneKey)) return { driver: null, order: null };
  const tail = '%' + phoneKey.slice(-4);
  const [drivers, orders] = await Promise.all([
    db.prepare(`SELECT id, display_name, phone FROM drivers WHERE phone LIKE ? ORDER BY active DESC`).bind(tail).all().then((r) => r.results || [], () => []),
    db.prepare(`SELECT id, customer_name, phone FROM orders WHERE phone LIKE ? AND archived_at IS NULL ORDER BY created_at DESC LIMIT 25`)
      .bind(tail).all().then((r) => r.results || [], () => [])
  ]);
  return {
    driver: drivers.find((d) => normalizePhone(d.phone) === phoneKey) || null,
    order: orders.find((o) => normalizePhone(o.phone) === phoneKey) || null
  };
}

/* One verified webhook event. Answers what was done, for the dedupe log. */
export async function applyEvent(db, payload) {
  const ev = readEvent(payload);
  if (DELIVERY[ev.type]) {
    if (!ev.id) return 'NO_ID';
    const r = await db.prepare(`UPDATE quo_sends SET delivery_status = ?, delivery_error = ?, delivery_at = ?, updated_at = ?
                                 WHERE quo_message_id = ?`)
      .bind(DELIVERY[ev.type], ev.error ? String(ev.error).slice(0, 200) : null, ev.at || nowIso(), nowIso(), ev.id).run();
    return (r.meta && r.meta.changes) ? 'DELIVERY_' + DELIVERY[ev.type].toUpperCase() : 'DELIVERY_UNMATCHED';
  }
  if (ev.type !== 'message.received') return 'IGNORED';
  if (ev.direction && ev.direction !== 'incoming') return 'IGNORED_OUTGOING';
  const phoneKey = normalizePhone(ev.from);
  const m = await matchPhone(db, phoneKey);
  const id = newId('com'), ts = nowIso();
  const at = ev.at && Number.isFinite(Date.parse(ev.at)) ? new Date(Date.parse(ev.at)).toISOString() : ts;
  const idem = ev.id ? 'quo:in:' + ev.id : null;
  if (idem) {
    const seen = await db.prepare(`SELECT id FROM communication_events WHERE idempotency_key = ?`).bind(idem).first().catch(() => null);
    if (seen) return 'DUPLICATE';
  }
  await db.prepare(`INSERT INTO communication_events (id, order_id, route_stop_id, type, channel, body_text, actor_type, actor_id, status,
                      occurred_at, created_at, idempotency_key, external_id, phone_key, driver_id)
                    VALUES (?, ?, NULL, ?, 'SMS', ?, ?, ?, 'RECEIVED', ?, ?, ?, ?, ?, ?)`)
    .bind(id, m.driver ? null : (m.order && m.order.id) || null, TEXT_RECEIVED, String(ev.text || '').slice(0, 4000),
      m.driver ? 'DRIVER' : (m.order ? 'CUSTOMER' : 'UNKNOWN'), phoneKey || null, at, ts, idem, ev.id || null, phoneKey || null,
      (m.driver && m.driver.id) || null).run();
  const c = consentFromReply(ev.text);
  if (c && phoneKey.length === 10) {
    await db.prepare(`INSERT INTO contact_consent_events (id, phone_key, scope, action, method, evidence_text, source_comm_id, recorded_by,
                        occurred_at, recorded_at, data_mode) VALUES (?, ?, ?, ?, 'QUO_REPLY', ?, ?, 'QUO', ?, ?, 'PRODUCTION')`)
      .bind(newId('cns'), phoneKey, c.scope, c.action, String(ev.text || '').slice(0, 500), id, at, ts).run();
    return 'RECEIVED_' + c.action;
  }
  return 'RECEIVED';
}

const CONSENT_WORDS = { OPT_OUT: 'They texted STOP. HSF will not text them again.', WRONG_NUMBER: 'They said wrong number. HSF will not text this number again.',
  OPT_IN_WRITTEN: 'They texted START: texts to them are allowed again.' };

/* TODAY's "New replies": unread texts from the last 14 days, newest first, named. */
export async function unreadReplies(db, { limit = 30 } = {}) {
  const since = new Date(Date.now() - 14 * 86400000).toISOString();
  const { results = [] } = await db.prepare(
    `SELECT c.id, c.order_id, c.driver_id, c.body_text, c.occurred_at, c.phone_key, c.actor_type, o.customer_name, d.display_name AS driver_name
       FROM communication_events c
       LEFT JOIN orders o ON o.id = c.order_id
       LEFT JOIN drivers d ON d.id = c.driver_id
      WHERE c.type = ? AND c.read_at IS NULL AND c.occurred_at >= ?
      ORDER BY c.occurred_at DESC LIMIT ?`).bind(TEXT_RECEIVED, since, limit).all().catch(() => ({ results: [] }));
  return results.map((r) => {
    const c = consentFromReply(r.body_text);
    return { id: r.id, order_id: r.order_id || null, driver_id: r.driver_id || null, at: r.occurred_at, text: r.body_text || '',
      who: r.driver_name ? String(r.driver_name).replace(/^ZZ\s+/i, '') + ' (driver)' : (r.customer_name ? displayName(r.customer_name) : 'Number ending ' + String(r.phone_key || '').slice(-4)),
      phone: r.phone_key || null, consent: c ? c.action : null, consent_words: c ? CONSENT_WORDS[c.action] : null };
  });
}
export async function countUnread(db) {
  const since = new Date(Date.now() - 14 * 86400000).toISOString();
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM communication_events WHERE type = ? AND read_at IS NULL AND occurred_at >= ?`)
    .bind(TEXT_RECEIVED, since).first().catch(() => null);
  return Number((r && r.n) || 0);
}
export async function markRead(db, ids, by) {
  const list = (Array.isArray(ids) ? ids : []).map(String).filter((x) => /^[A-Za-z0-9_\-]+$/.test(x)).slice(0, 100);
  if (!list.length) return 0;
  const r = await db.prepare(`UPDATE communication_events SET read_at = ?, read_by = ? WHERE type = ? AND read_at IS NULL
                               AND id IN (${list.map(() => '?').join(',')})`).bind(nowIso(), by, TEXT_RECEIVED, ...list).run();
  return (r.meta && r.meta.changes) || 0;
}

/* Sends Quo said never arrived, not yet sent again or put away (7 days). */
export async function undeliveredSends(db) {
  const since = new Date(Date.now() - 7 * 86400000).toISOString();
  const { results = [] } = await db.prepare(
    `SELECT q.id, q.type, q.order_id, q.to_json, q.body_text, q.delivery_status, q.delivery_error, q.created_at, o.customer_name
       FROM quo_sends q LEFT JOIN orders o ON o.id = q.order_id
      WHERE q.delivery_status IN ('undelivered', 'failed') AND q.delivery_seen_at IS NULL AND q.created_at >= ?
        AND NOT EXISTS (SELECT 1 FROM quo_sends r WHERE r.retry_of = q.id AND r.state IN ('PENDING', 'SENT', 'UNKNOWN'))
      ORDER BY q.created_at DESC LIMIT 30`).bind(since).all().catch(() => ({ results: [] }));
  return results.map((r) => ({ id: r.id, type: r.type, order_id: r.order_id, text: r.body_text, at: r.created_at,
    who: r.customer_name ? displayName(r.customer_name) : 'Number ending ' + String(JSON.parse(r.to_json || '[]')[0] || '').slice(-4),
    status: r.delivery_status, error: r.delivery_error || null }));
}
export async function putAway(db, id, by) {
  const r = await db.prepare(`UPDATE quo_sends SET delivery_seen_at = ?, delivery_seen_by = ?, updated_at = ? WHERE id = ? AND delivery_seen_at IS NULL`)
    .bind(nowIso(), by, nowIso(), String(id || '')).run();
  return (r.meta && r.meta.changes) || 0;
}
