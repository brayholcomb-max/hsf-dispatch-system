/* THE DAY-AFTER MORNING AGGREGATE (notify-deeplink-1, owner-approved 2026-10-11).
 *
 * The routine day-after texts never buzz one by one. Each Eastern morning, at most ONCE, the owner of the
 * work (Lyle since lyle-texts-1; was Bray: task-ownership OBLIGATION_CUSTOMER_FOLLOW_UP) gets one push:
 *
 *   "6 customer follow-ups are ready"  ->  tapping opens his day-after queue at his first ranked customer.
 *
 * It is raised by the notifier Worker's existing scheduled pass (workers/notifier/index.mjs), between 8:00
 * and noon Eastern (after quiet hours end, and not for a morning that is already over), and only when the
 * day-after queue has something in it. The row it writes is an ordinary operator_events row, so it has
 * its own id (the notification_id its tap carries), appears in the feed, is kept consistent by every
 * other sync, and is sent by the same dispatcher with the same once-per-subject ledger: the subject is
 * the Eastern day, so a second pass, or a retry, can never buzz a second time.
 *
 * A CUSTOMER WHO HAS AN ISSUE is not part of this. It already has its own event and its own push
 * (CUSTOMER_ISSUE_OPEN) opening that customer's case. */
import { businessToday, businessMinutes } from './business-date.mjs';
import { messageQueue, DAY_AFTER_TYPES } from './message-queue.mjs';
import { recordEvent, dispatchPending, DAY_AFTER_STATE } from './operator-events.mjs';
import { ownerOf } from './task-ownership.mjs';

export const DAY_AFTER_WINDOW = { from: 8 * 60, to: 12 * 60 };   // Eastern minutes of the day

export async function dayAfterAggregate(db, env, { now = new Date().toISOString(), fetchImpl } = {}) {
  const nowMs = Date.parse(now);
  const today = businessToday(nowMs);
  const minute = businessMinutes(nowMs);
  if (minute === null || minute < DAY_AFTER_WINDOW.from || minute >= DAY_AFTER_WINDOW.to) return { skipped: 'OUTSIDE_MORNING' };
  const state = DAY_AFTER_STATE + today;
  const have = await db.prepare(`SELECT id FROM operator_events WHERE state_key = ?`).bind(state).first().catch(() => null);
  if (have) return { skipped: 'ALREADY_RAISED' };
  const owner = ownerOf({ type: 'OBLIGATION_CUSTOMER_FOLLOW_UP' }).owner;
  const q = await messageQueue(db, { identity: owner }, { today, dayAfterOnly: true }).catch(() => null);
  const n = q ? q.items.filter((i) => DAY_AFTER_TYPES.has(i.type)).length : 0;
  if (!n) return { skipped: 'NOTHING_READY' };
  await recordEvent(db, {
    source: 'DAY_AFTER', event_type: 'DAY_AFTER_READY', severity: 'ATTENTION', action_required: 1,
    subject_type: 'queue', subject_id: today, delivery_date: null, owner, open_screen: 'today', level: 'READY',
    summary: n === 1 ? '1 customer follow-up is ready' : n + ' customer follow-ups are ready',
    occurred_at: now, state_key: state, push_category: 'DAY_AFTER_READY'
  }, now);
  const pushed = await dispatchPending(db, env, { now, ...(fetchImpl ? { fetchImpl } : {}) });
  return { raised: true, count: n, pushed };
}
