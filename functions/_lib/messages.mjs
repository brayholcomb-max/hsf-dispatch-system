/* What customer messages are owed right now, across every date.

   One implementation, used by both TODAY (which shows the cards) and
   /api/operator/messages-due (which serves the full list with draft text). Two
   copies of this query would drift, and the failure mode of drift here is a
   customer who never gets told their delivery is tomorrow. */

import { dayBeforeText, DAY_BEFORE_SENT } from './comms.mjs';
import { ACK_SENT, acknowledgmentVariants, acknowledgmentText } from './acknowledgment.mjs';
import { businessToday, tomorrowOf, businessDayRange } from './business-date.mjs';

export const COMMS_DEFAULTS = {
  /* Hours an unacknowledged order may sit before it reads OVERDUE rather than
     DUE NOW. It is DUE NOW from the moment it arrives either way — this only
     changes the wording, never whether the card is shown. The owner's rule is
     same-day, or the following morning if it arrived late. */
  ack_due_hours: 12,
  day_before_send_by: '18:00'
};

export async function commsSettings(db) {
  try {
    const row = await db.prepare(
      `SELECT value_json FROM operator_settings WHERE key = 'communications'`
    ).first();
    if (row && row.value_json) return { ...COMMS_DEFAULTS, ...JSON.parse(row.value_json) };
  } catch { /* older database without the table: defaults are correct */ }
  return { ...COMMS_DEFAULTS };
}

const firstName = (full) => String(full || '').trim().split(/\s+/)[0] || 'there';
const hoursSince = (iso) => (Date.now() - new Date(iso).getTime()) / 3600000;

function windowPhrase(order) {
  if (order.time_commitment) return order.time_commitment;
  if (order.time_window) return String(order.time_window).toLowerCase();
  return '';
}

export async function customerMessagesDue(db) {
  const cfg = await commsSettings(db);
  const today = businessToday();
  const tomorrow = tomorrowOf(today);
  const todayWindow = businessDayRange(today);
  const due = [];

  /* ARCHIVED AND PRE-CUTOVER WORK IS NOT WAITING FOR A REPLY (5.0H.37).

     This query had no archive filter at all, which is why an order the owner
     had quarantined months ago still appeared on the front screen every morning
     asking to be acknowledged. Two hundred and fifty of them did. The customer
     was never owed a text; the row was simply still in the table.

     An order that has been archived, or that was handled before the app went
     live, owes nobody a message. */
  const { results: unacked = [] } = await db.prepare(
    `SELECT o.* FROM orders o
      WHERE o.order_status = 'NEW'
        AND o.archived_at IS NULL
        AND COALESCE(o.pre_cutover, 0) = 0
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        /* AN UNSETTLED LONG-DISTANCE ORDER IS NOT PROMISED (5.0H.58, Phase 6).

           The acknowledgement text tells a customer what they owe and that
           HSF is coming. Sending it while the delivery fee for their address
           is still an open question would promise a price nobody has agreed
           to, and take back a surcharge conversation before it happened. The
           order is not refused and not cancelled — it is waiting on one
           answer, and it comes back into this list the moment there is one. */
        AND COALESCE(o.distance_state, 'LOCAL')
              IN ('LOCAL', 'FEE_ACCEPTED', 'FEE_WAIVED', 'UNCHECKED')
        AND NOT EXISTS (
          SELECT 1 FROM communication_events c
           WHERE c.order_id = o.id AND c.type = ? AND c.status = 'SENT')
      ORDER BY o.created_at`
  ).bind(ACK_SENT).all();

  for (const o of unacked) {
    const age = hoursSince(o.created_at);
    const phoneDigits = String(o.phone || '').replace(/\D/g, '');
    const reachable = phoneDigits.length >= 10;
    due.push({
      kind: 'ACKNOWLEDGMENT', type: ACK_SENT, order_id: o.id,
      customer_first_name: firstName(o.customer_name), customer_name: o.customer_name,
      phone: o.phone || null,
      phone_ok: reachable,
      package: o.package || null,
      service: o.service || null,
      /* The requested date is shown as CONTEXT for the person reading the card.
         It is deliberately not in the message: an acknowledgment confirms
         receipt and schedules nothing. */
      delivery_date: o.planned_date || o.requested_date || null,
      window: windowPhrase(o) || null,
      /* DUE NOW from the moment it lands. The old rule hid this for eighteen
         hours, which meant an order that arrived at breakfast was invisible
         until the following morning — and the owner found out about it from the
         customer. Quiet hours may one day change when a NOTIFICATION fires;
         they must never change whether the work exists. */
      due_status: age >= cfg.ack_due_hours ? 'OVERDUE' : 'DUE NOW',
      age_hours: Math.round(age * 10) / 10,
      heading: 'SUGGESTED DRAFT',
      caution: 'CHECK THE CUSTOMER, ORDER, AND WORDING BEFORE SENDING.',
      how_it_is_sent: 'HSF does not send this. Harlan sends it from Google Voice or Messages, ' +
        'then taps I SENT THIS TEXT.',
      action_label: reachable ? 'I SENT THIS TEXT' : null,
      blocked_reason: reachable ? null : 'PHONE NEEDED',
      variants: reachable ? acknowledgmentVariants(o) : [],
      suggested_text: reachable ? acknowledgmentText(o) : null
    });
  }

  const { results: tomorrowStops = [] } = await db.prepare(
    `SELECT o.*, s.id AS route_stop_id, r.route_date
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
      WHERE r.route_date = ? AND r.status = 'APPROVED' AND s.status = 'PENDING'
        AND o.archived_at IS NULL
        AND COALESCE(o.pre_cutover, 0) = 0
        AND NOT EXISTS (
          SELECT 1 FROM communication_events c
           WHERE c.order_id = o.id AND c.type = ? AND c.status = 'SENT'
             AND c.occurred_at >= ? AND c.occurred_at < ?)
      ORDER BY s.stop_sequence`
  ).bind(tomorrow, DAY_BEFORE_SENT, todayWindow.startIso, todayWindow.endIso).all();

  const nowHHMM = new Date().toTimeString().slice(0, 5);
  /* Late enough that texting a customer would be rude rather than helpful. The
     obligation does NOT disappear — it stays on the list until someone handles
     it — but the advice changes from "send it" to "send it in the morning".
     Nagging someone into a 10pm text to a stranger is bad advice. */
  const TOO_LATE = '21:15';

  for (const o of tomorrowStops) {
    const overdue = nowHHMM > cfg.day_before_send_by;
    const tooLate = nowHHMM > TOO_LATE;
    due.push({
      kind: 'DAY_BEFORE', type: DAY_BEFORE_SENT, order_id: o.id,
      route_stop_id: o.route_stop_id,
      customer_first_name: firstName(o.customer_name), customer_name: o.customer_name,
      delivery_date: o.route_date, window: windowPhrase(o) || null,
      due_status: overdue ? 'OVERDUE' : 'DUE TODAY',
      send_by: cfg.day_before_send_by,
      too_late_to_send: tooLate,
      recommended_action: tooLate
        ? 'OVERDUE — send or update first thing tomorrow morning, unless this customer is already expecting a late message.'
        : (overdue ? 'Send this now — it is past ' + cfg.day_before_send_by + '.' : 'Send before ' + cfg.day_before_send_by + '.'),
      suggested_text: dayBeforeText(o)
    });
  }

  const rank = { OVERDUE: 0, 'DUE NOW': 1, 'DUE TODAY': 2 };
  due.sort((a, b) => (rank[a.due_status] ?? 9) - (rank[b.due_status] ?? 9));
  return due;
}
