/* REORDER OPPORTUNITIES REACH LYLE AND BRAY (ops-lane-1, owner answers 2026-10-05).
 *
 *   WHO     Both Lyle and Bray are reminded; whoever acts first wins. The queue is one table on the
 *           server (reorder_opportunities), so once either of them marks a customer APPROVE / SKIP /
 *           I SENT IT it is no longer due for the other, and the count below drops for both.
 *   HOW     A notification through the owner's rules (notify-rules.mjs kind REORDER_DUE, sent to
 *           BOTH by default): "8 past customers are due for a reorder text." Sent at most once a
 *           day, only in the evening window (17:00 until half an hour before quiet hours begin,
 *           20:30 with the default 21:00),
 *           only when customers became due since the last one that reached a phone, and never in
 *           quiet hours (an evening alert that quiet hours held is dropped when the evening ends,
 *           not released at 7 in the morning). A tap opens ORDERS -> Reorder opportunities.
 *           Plus one TODAY card, on both owners' TODAY, while any are due and unhandled.
 *   NEVER   Nothing here contacts a customer. The texts are still copied and sent by a person.
 *
 * The count is read from the queue table; the queue itself is kept current by repeat-revenue.mjs
 * derive(), which the event sync runs once a business day and every sync in the evening window. */

import { derive, seasonOf, HOLD, readBatchSize, textedToday, notNowMark } from './repeat-revenue.mjs';
import { businessMinutes } from './business-date.mjs';
import { inQuiet, FRESH_MINUTES } from './notify-rules.mjs';

export const REORDER_EVENING = { from: '17:00', to: '21:00' };
const toMin = (s) => { const m = /^(\d{2}):(\d{2})$/.exec(String(s || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

/* The evening window: 17:00 until half an hour before quiet hours begin (20:30 with the default
   21:00 start). Half an hour, because notify-rules decide() treats an alert raised within its
   freshness of quiet hours as held until morning, and an evening reminder must never wait for the
   morning: it is raised early enough to go out, or not at all. */
export function eveningWindow(rules) {
  const from = toMin(REORDER_EVENING.from);
  let to = toMin(REORDER_EVENING.to);
  const q = rules && rules.quiet;
  const qs = q && q.on ? toMin(q.start) : null;
  if (qs !== null && qs > from && qs < to) to = qs;
  if (q && q.on) to = Math.max(from, to - FRESH_MINUTES);
  return { from, to };
}
/* Evening, and not inside quiet hours however the owner set them: a reminder is never even
   raised while quiet hours hold, so there is nothing to release the next morning. */
export function inEvening(rules, nowMs) {
  const m = businessMinutes(nowMs);
  const w = eveningWindow(rules);
  return m !== null && m >= w.from && m < w.to && !inQuiet(rules, nowMs);
}

/* Customers due and not yet handled by anybody (not approved-and-sent, not skipped, not on hold, not passed over
   for today with NOT NOW, reorder-easy-1). */
export async function reordersDue(db, today) {
  const { results = [] } = await db.prepare(
    `SELECT id, created_at FROM reorder_opportunities
      WHERE season = ? AND data_mode = 'PRODUCTION' AND state IN ('ELIGIBLE','APPROVED') AND sent_at IS NULL
        AND COALESCE(blocker, '') <> ? AND COALESCE(blocker, '') <> ? AND (window_closes_on IS NULL OR window_closes_on >= ?)`
  ).bind(seasonOf(today), HOLD, notNowMark(today), today).all().catch(() => ({ results: [] }));
  return results;
}

/* TODAY'S BATCH (owner change 9): what is left of the owner's daily number after every reorder text
   already marked sent today. The card and the evening reminder count at most this many, so they
   name the same batch Customer messages shows, never the whole contact list. */
export async function batchLeft(db, today) {
  const [size, texted] = await Promise.all([readBatchSize(db), textedToday(db, today)]);
  return Math.max(0, size - texted.reorder_sent);
}
export async function dueTodayCount(db, today, due) {
  /* Both asked at once (today-speed-2): one round trip, not two. */
  const leftP = batchLeft(db, today);
  leftP.catch(() => {});
  const rows = due || await reordersDue(db, today);
  return rows.length ? Math.min(rows.length, await leftP) : 0;
}

/* When a reorder reminder last reached a phone. Due rows created after it are NEW. */
export async function lastReorderNotice(db) {
  const r = await db.prepare(
    `SELECT MAX(COALESCE(last_attempt_at, sent_at)) AS at FROM notification_sends
      WHERE category = 'REORDER_DUE' AND delivered > 0`).first().catch(() => null);
  return (r && r.at) || null;
}

/* Keep the queue current: once per business day, and on every sync in the evening window. */
export async function keepQueueCurrent(db, today, { evening = false } = {}) {
  const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = 'repeat_revenue_derived_on'`)
    .first().catch(() => null);
  let last = null; try { last = row ? JSON.parse(row.value_json) : null; } catch { last = null; }
  if (!evening && last === today) return false;
  try { await derive(db, today); } catch { return false; }
  await db.prepare(
    `INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES ('repeat_revenue_derived_on', ?, ?, 'SYSTEM')
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  ).bind(JSON.stringify(today), new Date().toISOString()).run().catch(() => null);
  return true;
}

export const dueWords = (n) => n === 1 ? '1 past customer is due for a reorder text'
  : n + ' past customers are due for a reorder text';

/* The feed event that carries the evening reminder, or null. */
export async function reorderEvent(db, { today, now, rules }) {
  const nowMs = Date.parse(now);
  const evening = inEvening(rules, nowMs);
  await keepQueueCurrent(db, today, { evening });
  if (!evening) return null;
  const due = await reordersDue(db, today);
  if (!due.length) return null;
  const since = await lastReorderNotice(db);
  const fresh = since ? due.filter((r) => String(r.created_at || '') > since) : due;
  if (!fresh.length) return null;
  const n = await dueTodayCount(db, today, due);
  if (!n) return null;
  return { source: 'REORDER', event_type: 'REORDER_DUE', severity: 'ATTENTION', action_required: 1,
    subject_type: 'reorder_day', subject_id: today, delivery_date: null, owner: 'OPERATOR', open_screen: 'reorders',
    level: 'DUE', summary: dueWords(n), count: n, new_count: fresh.length,
    occurred_at: now, state_key: 'REORDER_DUE:' + today, push_category: 'REORDER_DUE' };
}
