/* THE WAITING BOX: EVERY CUSTOMER HSF IS WAITING ON, IN ONE LIST (operator-release-b-3, Operator 5.0H.120.7; owner 2026-10-12).

   Owner: answers HSF is waiting on were scattered (a fee here, a day there, a time window nowhere). One list, seen by Bray AND Lyle, of
   the customers HSF has asked something and not heard back from, with a follow-up suggested only when it is appropriate: not after one
   day, about two days by default, sooner when the delivery day is close, and never nagging.

   NOTHING HERE IS A SECOND COPY OF THE TRUTH. Every row is derived on read from a record that already exists, so a row leaves the box
   for BOTH owners the moment the answer is recorded anywhere:

     FEE          delivery_fee_quotes: the newest fee text for the order's current measurement has no outcome yet, and the order is
                  still waiting on the decision (distance_state). The fee flow's own outcome buttons clear it.
     NEW_DAY      new_day_proposals (0100): a "Move to a day" text was sent and not answered. Answering it (YES / another day / NO) clears it.
     ADDRESS      the confirmation asked for the full delivery address (an ACK_SENT whose words say so) and the drive is still not measured.
     TIME_WINDOW  a text asked for the earliest and latest time (a confirmation, or a new-day text that was answered YES) and the order
                  still has no window. Entering the window on the order clears it.

     DAY          (intake-hardening-1) the confirmation asked which day works (ACK_ASK_DAY: the order had no day) and the order still
                  has none. Setting a requested or planned day on the order clears it.
     (fee-text-1) TIME_WINDOW and DAY also read the confirmation sent AFTER a fee was agreed (ACK_FOLLOW_UP_SENT): the first
                  text to a far order only asks about the fee, so the follow-up is the one that asks the day and the time.
     ADDRESS also covers an address with no town or ZIP (canonical.mjs addressNeedsTown) whose confirmation asked for it: it stays
                  until the address on the order says its town, whatever the map made of it.

     PACKAGE      an order came through with no package (no-package.mjs) and somebody asked what the customer wants (TEXT / COPY on the NO_PACKAGE
                  card, or "already asked outside the app"): a NO_PACKAGE_ASKED event, and the order still has no package. Adding the package or the
                  custom line clears it, as it clears the card.

   An order can be waiting on more than one thing (a far order's confirmation asks the fee AND the time): ONE ROW per order, naming all
   of them, led by the most important (fee, new day, address, time window). "Resolved" is also a fact a person can record
   (a WAIT_RESOLVED event: "they said they are flexible", "confirmed the address by phone"), which clears that one kind.

   THE FOLLOW-UP RULES (nudgeSchedule), all in one place so the screen, the tests and the owner can read the same numbers:
     - FIRST nudge due 48 hours after the text. SOONER when the day it is about is within 3 days of the text: the evening (6 PM Georgia)
       two days before that day, but never less than 6 hours after the text. The earlier of the two.
     - NEVER MORE THAN ONE NUDGE PER 48 HOURS: the second is due 48 hours after the first, whatever the day.
     - TWO NUDGES AND THEN STOP: after the second the row says CALL THEM and offers no further follow-up text.
   A nudge is recorded when a person says I SENT IT (a communication_events row, WAIT_NUDGE_<KIND>_SENT). HSF sends nothing. */

import { senderPhrase } from './sender-identity.mjs';
import { customerSalutation, withoutEmDash } from './customer-name.mjs';
import { feeSaid } from './long-distance.mjs';
import { ackDayWords, ACK_ASK_TIME, ACK_ASK_ADDRESS, ACK_ASK_DAY } from './acknowledgment.mjs';
import { addressNeedsTown } from './canonical.mjs';
import { addDays, daysBetween, businessDate, businessInstant } from './business-date.mjs';
import { noPackageQuestion, NO_PACKAGE_OPEN_STATUSES } from './no-package.mjs';

export const WAIT_KINDS = ['PACKAGE', 'FEE', 'NEW_DAY', 'DAY', 'ADDRESS', 'TIME_WINDOW'];
const RANK = { PACKAGE: 0, FEE: 1, NEW_DAY: 2, DAY: 3, ADDRESS: 4, TIME_WINDOW: 5 };
export const NO_PACKAGE_ASKED = 'NO_PACKAGE_ASKED';
export const NUDGE_TYPE = Object.freeze({
  PACKAGE: 'WAIT_NUDGE_PACKAGE_SENT', FEE: 'WAIT_NUDGE_FEE_SENT', NEW_DAY: 'WAIT_NUDGE_NEW_DAY_SENT', DAY: 'WAIT_NUDGE_DAY_SENT',
  ADDRESS: 'WAIT_NUDGE_ADDRESS_SENT', TIME_WINDOW: 'WAIT_NUDGE_TIME_WINDOW_SENT'
});
export const NEW_DAY_PROPOSED = 'NEW_DAY_PROPOSED';
export const WAIT_RESOLVED = 'WAIT_RESOLVED';

/* THE NUMBERS (the owner's: "default about 2 days, sooner when the delivery day is close", never a nag). */
export const NUDGE_GAP_HOURS = 48;
export const MAX_NUDGES = 2;
export const NEAR_DAYS = 3;
export const NEAR_MIN_HOURS = 6;
export const NEAR_EVENING = '18:00';
const HOUR = 3600000;

/* WHEN THE NEXT FOLLOW-UP IS DUE, and what the row should say about it.
     askedAt     ISO time the text went out
     targetDate  YYYY-MM-DD the text is about (the delivery day, or the day proposed), or null
     nudges      ISO times of the follow-ups already sent for this ask
     now         ms
   -> { state: 'NOT_YET' | 'DUE' | 'CALL_THEM', due_at, nudges_sent, near }  */
export function nudgeSchedule({ askedAt, targetDate = null, nudges = [], now = Date.now() }) {
  const asked = Date.parse(askedAt);
  const sent = (nudges || []).map((n) => Date.parse(n)).filter(Number.isFinite).sort((a, b) => a - b);
  if (!Number.isFinite(asked)) return { state: 'NOT_YET', due_at: null, nudges_sent: sent.length, near: false };
  if (sent.length >= MAX_NUDGES) return { state: 'CALL_THEM', due_at: null, nudges_sent: sent.length, near: false };

  let due, near = false;
  if (sent.length === 1) {
    /* Never more than one nudge per 48 hours. */
    due = sent[0] + NUDGE_GAP_HOURS * HOUR;
  } else {
    due = asked + NUDGE_GAP_HOURS * HOUR;
    const askDay = businessDate(asked);
    const away = targetDate ? daysBetween(askDay, targetDate) : null;
    if (away !== null && away >= 0 && away <= NEAR_DAYS) {
      const evening = Date.parse(businessInstant(addDays(targetDate, -2), NEAR_EVENING) || '');
      const soonest = asked + NEAR_MIN_HOURS * HOUR;
      if (Number.isFinite(evening)) {
        const sooner = Math.max(soonest, evening);
        if (sooner < due) { due = sooner; near = true; }
      }
    }
  }
  return { state: now >= due ? 'DUE' : 'NOT_YET', due_at: new Date(due).toISOString(), nudges_sent: sent.length, near };
}

/* "2 days ago", "yesterday", "3 hours ago": how long ago the text went out. */
export function agoWords(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const h = Math.max(0, (now - t) / HOUR);
  if (h < 1) return 'just now';
  if (h < 24) { const n = Math.floor(h); return n + (n === 1 ? ' hour ago' : ' hours ago'); }
  const dayDiff = daysBetween(businessDate(t), businessDate(now));
  if (dayDiff === 1) return 'yesterday';
  return (dayDiff === null ? Math.floor(h / 24) : dayDiff) + ' days ago';
}

/* "in 20 hours", "in 2 days": how long until a follow-up becomes due. */
export function inWords(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const h = Math.max(0, (t - now) / HOUR);
  if (h < 1) return 'within the hour';
  if (h < 24) { const n = Math.round(h); return 'in ' + n + (n === 1 ? ' hour' : ' hours'); }
  const n = Math.round(h / 24);
  return 'in ' + n + (n === 1 ? ' day' : ' days');
}

/* ---------------------------------------------------------------------------
   THE WORDS
   --------------------------------------------------------------------------- */

const greeting = (order) => {
  const g = customerSalutation(order && order.customer_name, { title: order && order.title });
  return g.ok ? g.salutation : null;
};
const intro = (order, actor) => {
  const g = greeting(order);
  return g ? 'Hi ' + g + ', ' + senderPhrase(actor) : null;
};

/* THE MOVE-TO-A-DAY TEXT (owner 2026-10-12). Asks plainly whether that day works and, in the same first text, the earliest and latest
   time. It never says "this weekend we're delivering", and never "if that day doesn't work, tell us another". */
export const NEW_DAY_ASK = 'If so, what\'s the earliest and latest time that works for you?';
export function newDayText({ order, date, actor = null }) {
  const day = ackDayWords(date);
  const head = intro(order, actor);
  if (!head || !day) return null;
  return withoutEmDash(head + ' Thank you for your order! Would ' + day + ' work for your delivery? ' + NEW_DAY_ASK + ' Thanks so much!');
}

/* A FOLLOW-UP: short, thanks at the start, the one question again. */
export function nudgeText({ kind, order, actor = null, feeCents = null, proposedDate = null, targetDate = null }) {
  const head = intro(order, actor);
  if (!head) return null;
  let q = null;
  if (kind === 'FEE') {
    if (feeCents === null || feeCents === undefined) return null;
    q = 'does the ' + feeSaid(feeCents) + ' long-distance delivery fee work for you? Just reply YES and we will get you on the schedule.';
  } else if (kind === 'NEW_DAY') {
    const day = ackDayWords(proposedDate);
    if (!day) return null;
    q = 'would ' + day + ' work for your delivery? ' + NEW_DAY_ASK;
  } else if (kind === 'PACKAGE') {
    q = noPackageQuestion(order).charAt(0).toLowerCase() + noPackageQuestion(order).slice(1);
  } else if (kind === 'DAY') {
    q = ACK_ASK_DAY.charAt(0).toLowerCase() + ACK_ASK_DAY.slice(1);
  } else if (kind === 'ADDRESS') {
    q = ACK_ASK_ADDRESS.charAt(0).toLowerCase() + ACK_ASK_ADDRESS.slice(1);
  } else if (kind === 'TIME_WINDOW') {
    const day = ackDayWords(targetDate);
    q = 'what\'s the earliest and latest time that works for your delivery' + (day ? ' on ' + day : '') + '?';
  } else return null;
  return withoutEmDash(head + ' Thanks again for your order! Just following up: ' + q);
}

/* ---------------------------------------------------------------------------
   THE BOX
   --------------------------------------------------------------------------- */

/* A live production order that still has a future. */
const OPEN = `o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0 AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
  AND o.practice_session_id IS NULL AND UPPER(COALESCE(o.order_status, '')) NOT IN ('COMPLETED', 'CANCELED', 'CANCELLED', 'VOID')`;
const NO_WINDOW = `TRIM(COALESCE(o.time_window, '')) = '' AND TRIM(COALESCE(o.time_commitment, '')) = ''`;
const NO_DAY = `TRIM(COALESCE(o.planned_date, '')) = '' AND TRIM(COALESCE(o.requested_date, '')) = ''`;
const q = (db, sql, ...binds) => db.prepare(sql).bind(...binds).all().then((r) => r.results || [], () => []);

const phoneOk = (p) => String(p || '').replace(/\D/g, '').length >= 10;
const dayOf = (o) => o.planned_date || o.requested_date || null;

export async function waitingBox(db, actor = null, { now = Date.now() } = {}) {
  const [fee, newDay, ackTime, yesNoWindow, address, nudgeRows, resolvedRows, packageAsked, ackDay] = await Promise.all([
    q(db, `SELECT o.*, f.id AS w_id, f.quoted_at AS w_at, f.quoted_by AS w_by, f.quoted_fee_cents AS w_fee
             FROM delivery_fee_quotes f JOIN orders o ON o.id = f.order_id
            WHERE f.outcome IS NULL AND o.distance_state IN ('AWAITING_DISTANCE_FEE_APPROVAL', 'MANUAL_QUOTE_REQUIRED') AND ${OPEN}
              AND f.id = (SELECT f2.id FROM delivery_fee_quotes f2 WHERE f2.order_id = o.id
                           AND f2.distance_quote_id = (SELECT d.id FROM order_distance_quotes d WHERE d.order_id = o.id ORDER BY d.quote_version DESC LIMIT 1)
                          ORDER BY f2.quoted_at DESC, f2.rowid DESC LIMIT 1)`),
    q(db, `SELECT o.*, p.id AS w_id, p.proposed_at AS w_at, p.proposed_by AS w_by, p.proposed_date AS w_date
             FROM new_day_proposals p JOIN orders o ON o.id = p.order_id
            WHERE p.answer IS NULL AND p.data_mode = 'PRODUCTION' AND ${OPEN}`),
    q(db, `SELECT o.*, c.id AS w_id, c.occurred_at AS w_at, c.actor_id AS w_by
             FROM communication_events c JOIN orders o ON o.id = c.order_id
            WHERE c.type IN ('ACK_SENT', 'ACK_FOLLOW_UP_SENT') AND c.status = 'SENT' AND c.channel = 'SMS' AND c.body_text LIKE '%earliest and latest%'
              AND ${NO_WINDOW} AND ${OPEN}`),
    q(db, `SELECT o.*, p.id AS w_id, p.proposed_at AS w_at, p.proposed_by AS w_by
             FROM new_day_proposals p JOIN orders o ON o.id = p.order_id
            WHERE p.answer = 'YES' AND p.data_mode = 'PRODUCTION' AND ${NO_WINDOW} AND ${OPEN}
              AND p.id = (SELECT p2.id FROM new_day_proposals p2 WHERE p2.order_id = o.id AND p2.answer = 'YES' ORDER BY p2.proposed_at DESC LIMIT 1)`),
    q(db, `SELECT o.*, c.id AS w_id, c.occurred_at AS w_at, c.actor_id AS w_by
             FROM communication_events c JOIN orders o ON o.id = c.order_id
            WHERE c.type = 'ACK_SENT' AND c.status = 'SENT' AND c.channel = 'SMS' AND c.body_text LIKE '%confirm the full delivery address%'
              AND ${OPEN}`).then((rows) => rows.filter((o) => ['NEEDS_REVIEW', 'UNCHECKED'].includes(String(o.distance_state || '').toUpperCase()) ||
                addressNeedsTown(o.address))),
    q(db, `SELECT order_id, type, occurred_at FROM communication_events WHERE type LIKE 'WAIT_NUDGE_%' AND status = 'SENT' ORDER BY occurred_at`),
    q(db, `SELECT order_id, body_text, occurred_at FROM communication_events WHERE type = '${WAIT_RESOLVED}' AND status = 'SENT'`),
    q(db, `SELECT o.*, c.id AS w_id, c.occurred_at AS w_at, c.actor_id AS w_by, c.channel AS w_channel
             FROM communication_events c JOIN orders o ON o.id = c.order_id
            WHERE c.type = '${NO_PACKAGE_ASKED}' AND c.status = 'SENT' AND TRIM(COALESCE(o.package, '')) = ''
              AND UPPER(COALESCE(o.order_status, '')) IN (${NO_PACKAGE_OPEN_STATUSES.map((x) => "'" + x + "'").join(', ')}) AND ${OPEN}
              AND c.id = (SELECT c2.id FROM communication_events c2 WHERE c2.order_id = o.id AND c2.type = '${NO_PACKAGE_ASKED}' AND c2.status = 'SENT' ORDER BY c2.occurred_at LIMIT 1)`),
    q(db, `SELECT o.*, c.id AS w_id, c.occurred_at AS w_at, c.actor_id AS w_by
             FROM communication_events c JOIN orders o ON o.id = c.order_id
            WHERE c.type IN ('ACK_SENT', 'ACK_FOLLOW_UP_SENT') AND c.status = 'SENT' AND c.channel = 'SMS' AND c.body_text LIKE '%What day works best for your delivery%'
              AND ${NO_DAY} AND ${OPEN}`)
  ]);

  const resolvedAfter = (orderId, kind, at) => resolvedRows.some((r) => r.order_id === orderId &&
    String(r.body_text || '').startsWith(kind + ':') && String(r.occurred_at) >= String(at));

  /* order id -> { order, waits: { KIND: { at, by, ...extra } } } */
  const byOrder = new Map();
  const add = (o, kind, extra) => {
    if (resolvedAfter(o.id, kind, o.w_at)) return;
    if (!byOrder.has(o.id)) byOrder.set(o.id, { order: o, waits: {} });
    const prior = byOrder.get(o.id).waits[kind];
    if (!prior || String(o.w_at) > String(prior.at)) byOrder.get(o.id).waits[kind] = { at: o.w_at, by: o.w_by, id: o.w_id, ...extra };
  };
  for (const o of packageAsked) add(o, 'PACKAGE', { channel: o.w_channel });
  for (const o of fee) add(o, 'FEE', { fee_cents: o.w_fee });
  for (const o of newDay) add(o, 'NEW_DAY', { date: o.w_date });
  for (const o of ackDay) add(o, 'DAY', {});
  for (const o of address) add(o, 'ADDRESS', {});
  for (const o of ackTime) add(o, 'TIME_WINDOW', { source: 'CONFIRMATION' });
  for (const o of yesNoWindow) add(o, 'TIME_WINDOW', { source: 'NEW_DAY_YES' });

  const rows = [];
  for (const { order: o, waits } of byOrder.values()) {
    const kinds = Object.keys(waits).sort((a, b) => RANK[a] - RANK[b]);
    const kind = kinds[0];
    const w = waits[kind];
    const targetDate = kind === 'NEW_DAY' ? w.date : dayOf(o);
    const mine = nudgeRows.filter((n) => n.order_id === o.id && n.type === NUDGE_TYPE[kind] && String(n.occurred_at) >= String(w.at)).map((n) => n.occurred_at);
    const sched = nudgeSchedule({ askedAt: w.at, targetDate, nudges: mine, now });
    const draft = sched.state === 'DUE'
      ? nudgeText({ kind, order: o, actor, feeCents: w.fee_cents, proposedDate: w.date, targetDate })
      : null;
    const g = customerSalutation(o.customer_name, { title: o.title });
    const day = ackDayWords(targetDate);
    const what = {
      PACKAGE: 'Package answer',
      FEE: 'Fee answer' + (w.fee_cents !== null && w.fee_cents !== undefined ? ' (' + feeSaid(w.fee_cents) + ')' : ''),
      NEW_DAY: 'New day answer' + (day ? ' (' + day + ')' : ''),
      DAY: 'Which day',
      ADDRESS: 'Address check',
      TIME_WINDOW: 'Time window'
    };
    const phone = phoneOk(o.phone);
    rows.push({
      key: 'WAIT:' + o.id, order_id: o.id, kind, kinds,
      customer_name: o.customer_name || null, greeting: g.ok ? g.salutation : null, phone: o.phone || null, phone_ok: phone,
      display_name: g.ok ? g.salutation : (o.customer_name || 'Customer'),
      what: kinds.map((k) => what[k] || k).join(' and '),
      waiting_on: kinds.map((k) => ({ kind: k, ...(k === 'FEE' ? { fee_cents: waits[k].fee_cents } : {}), ...(k === 'NEW_DAY' ? { date: waits[k].date } : {}) })),
      asked_at: w.at, asked_by: w.by || null, asked_ago: agoWords(w.at, now),
      target_date: targetDate, proposed_date: w.date || null,
      follow_up: {
        state: sched.state, due_at: sched.due_at, nudges_sent: sched.nudges_sent, near: sched.near,
        draft, blocked_reason: sched.state !== 'DUE' ? null : (!phone ? 'PHONE NEEDED' : (draft ? null : 'CUSTOMER NAME REQUIRED')),
        label: sched.state === 'DUE' ? 'FOLLOW UP' : (sched.state === 'CALL_THEM' ? 'CALL THEM' : null),
        words: sched.state === 'CALL_THEM' ? 'Nudged ' + sched.nudges_sent + ' times. Call them.'
          : (sched.state === 'NOT_YET' ? 'Follow-up ' + inWords(sched.due_at, now) : '')
      },
      delivery_date: dayOf(o)
    });
  }
  const rank = (r) => (r.follow_up.state === 'CALL_THEM' ? 0 : (r.follow_up.state === 'DUE' ? 1 : 2));
  rows.sort((a, b) => rank(a) - rank(b) || String(a.asked_at).localeCompare(String(b.asked_at)));
  return {
    rows,
    counts: {
      total: rows.length,
      follow_up_due: rows.filter((r) => r.follow_up.state === 'DUE').length,
      call_them: rows.filter((r) => r.follow_up.state === 'CALL_THEM').length
    },
    rules: { first_nudge_hours: NUDGE_GAP_HOURS, near_days: NEAR_DAYS, near_evening: NEAR_EVENING, gap_hours: NUDGE_GAP_HOURS, max_nudges: MAX_NUDGES }
  };
}
