/* THE ACKNOWLEDGMENT / ORDER CONFIRMATION: one domain service, one meaning, ONE VERSION.

   It thanks the customer for the order (at the start and again at the end), says what happens next, and, for an order that
   needs it, carries the long-distance fee or asks for the address and, when no time is promised, asks for the earliest and
   latest time that works. The owner (2026-10-12) ruled on its shape: see the block above ACK_VARIANTS.

   TWO IMPLEMENTATIONS BECAME ONE. There were separate rules in /api/operator/orders/:id/acknowledge and
   /api/operator/messages-due, which drifted. Both now delegate here. */

import { newId, nowIso, audit } from './db.mjs';

export const ACK_SENT = 'ACK_SENT';

import { senderPhrase } from './sender-identity.mjs';

import { customerSalutation, LAST_NAME_NEEDED_WORDS, withoutEmDash } from './customer-name.mjs';
import { hasNoPackage, NO_PACKAGE_WORDS } from './no-package.mjs';

import { feeQuoteSentence, feeAskTail, FEE_SENTENCE_RE } from './long-distance.mjs';
import { recordCommunication } from './comms.mjs';

import { withAckContext, ackFeeSummary } from './ack-context.mjs';
import { withCashLine } from './zelle.mjs';

/* MR. + LAST NAME (owner rule 2026-09-25). Never the first name. The variants are only built
   when this is known; `acknowledgmentVariants` returns none otherwise, and the card says
   CUSTOMER LAST NAME NEEDED. */
const hi = (o) => 'Hi ' + customerSalutation(o.customer_name, { title: o.title }).salutation + ', ';
export const ackCanBeDrafted = (o) => customerSalutation(o && o.customer_name, { title: o && o.title }).ok;

/* ONE CONFIRMATION, ONE VERSION (owner 2026-10-12: "exactly one version", thanks at the start AND at the end).
   Lyle sends it. The shape:

     Hi <greeting>, this is <sender> with High School Firewood. Thank you so much for your order of a Junior!
     We'll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of.
     Thanks again for choosing High School Firewood!

   NEVER "THE BARN" (owner 2026-10-18): customers don't know what the barn is, so no customer text says it. The ETA text
   comes "when he leaves", and "the day of" goes after that.

   It names the PACKAGE only ("a Junior", "a Junior and a Sophomore"), never how it is loaded: no "stacked", "unstacked" or
   "dumped". It never says "a closer time". Two things can sit between the thanks:

     A FEE (a far order): NOT THIS SHAPE ANY MORE (fee-text-1, OWNER RULE 2026-11-03). The first text that raises a fee
       is the short fee question (feeFirstContact below): the thanks, where the wood is stored and how long the drive is,
       the fee and the total, "Does that work for you? Thank you!". No day, no day-before line, no time question, no cash
       line: those come in the FOLLOW-UP confirmation once the fee is agreed (the plain shape above; see FEE FOLLOW-UP).
     NO PROMISED TIME: "What's the earliest and latest time that works for you?" before the final thanks. A question promises
       nothing; the answer is what the owner records as a time window (and the WAITING box tracks it until then).
     AN UNMEASURABLE ADDRESS: "Can you confirm the full delivery address, including the city?" instead of the fee, and nothing
       about money. It does not show the address back (no customer text quotes a street).

   EACH ONE INTRODUCES THE PERSON SENDING IT (5.0H.67): `senderPhrase` resolves that from whoever is signed in. */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/* "Saturday, October 10" from a YYYY-MM-DD date; null when there is none. */
export function ackDayWords(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date || ''));
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
  return WEEKDAYS[d.getUTCDay()] + ', ' + MONTHS[d.getUTCMonth()] + ' ' + Number(m[3]);
}
export const hasTimePromised = (o) => !!(String((o && o.time_commitment) || '').trim() || String((o && o.time_window) || '').trim());
/* No day anywhere on the order: the customer did not pick one and nobody has set one (intake-hardening-1). */
/* Only a row that was asked for its dates can say it has none (the same guard as no-package.mjs hasNoPackage): a
   partial SELECT must never put "what day works" into a confirmation for an order that has a day. */
export const hasNoDay = (o) => !!o && Object.prototype.hasOwnProperty.call(o, 'requested_date') &&
  !String(o.planned_date || '').trim() && !String(o.requested_date || '').trim();

/* THE SENTENCES, each exported once so the Waiting box, the checker and the tests read the same words. */
export const ACK_THANKS_END = 'Thanks again for choosing High School Firewood!';
export const ACK_PROMISE = 'We\'ll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of.';
export const ACK_ASK_TIME = 'What\'s the earliest and latest time that works for you?';
export const ACK_ASK_ADDRESS = 'Can you confirm the full delivery address, including the city?';
/* AN ORDER WITH NO DAY (intake-hardening-1, 2026-10-17). It sat in the plan screen's "No date yet" list and the
   confirmation never asked, so the customer waited to be told a day nobody was going to pick. The confirmation now
   asks, before the time question, and the waiting box keeps the order (DAY) until a day is on it. It names no
   weekday and promises none: the answer is a day the customer offers, which Lyle sets on the order. */
export const ACK_ASK_DAY = 'What day works best for your delivery?';
export const ACK_THANKS_START = (ctx) => 'Thank you so much for your order' + (ctx && ctx.package_words ? ' of ' + ctx.package_words : '') + '!';
/* THE CONFIRMATION NAMES THE DAY (owner 10/17: "All we need to do is just confirm things", the order AND the day; walkthrough
   2026-10-22, finding 14: Harold's, Wendy's and Chris's confirmations never said Saturday, Oct 31 although it was on the
   page). "Your delivery is on Saturday, October 31." Never a time: the window goes only in the day-before text. */
export const ACK_DAY = (dayWords) => 'Your delivery is on ' + dayWords + '.';
/* The order's delivery day: the planned day, else the day the customer asked for. Null when it has none. */
export const ackDeliveryDate = (o) => String((o && (o.planned_date || o.requested_date)) || '').slice(0, 10) || null;

/* "Hi <greeting>, this is <sender> with High School Firewood. Thank you so much for your order of a Junior! Your delivery is on
   Saturday, October 31. <middle> <promise> <ask> Thanks again...".
   `middle` is the fee sentence (a far order) or the address question (cannot be measured), else nothing. THE DAY-BEFORE LINE
   STAYS IN EVERY VERSION (walkthrough finding 14: the fee and address versions dropped it): the customer always hears when
   the next text comes. */
/* THE FIRST CONTACT FOR A FAR ORDER (fee-text-1, OWNER RULE 2026-11-03). Customers measure the drive from the Cumming
   address on our Google listing and a fee surprises them, so the first text says the wood is in Ball Ground and how long
   the drive is, then asks ONE question and stops:

     Hi Mr. Brown, this is <sender> with High School Firewood. Thank you so much for your order of a Junior! Our firewood
     storage is in Ball Ground, which is about a 46-minute drive from your home. Delivery is free within 45 minutes, so
     there is a $20 long-distance fee and your total would be $315. Does that work for you? Thank you!

   The fee sentence is long-distance.mjs feeQuoteSentence, the fee sheet's own, so the two can never differ. */
function feeFirstContact(o, actor, ctx) {
  const sentence = feeQuoteSentence({ feeCents: ctx.fee_cents, totalCents: ctx.total_cents, minutes: ctx.minutes });
  return withoutEmDash([hi(o) + senderPhrase(actor),
    ACK_THANKS_START({ package_words: (ctx && ctx.package_words) || o.ack_package_words || null }),
    sentence, feeAskTail()].filter(Boolean).join(' '));
}

function confirmation(o, actor, ctx, middle) {
  const day = hasNoDay(o) ? null : ackDayWords(ackDeliveryDate(o));
  const parts = [hi(o) + senderPhrase(actor), ACK_THANKS_START({ package_words: (ctx && ctx.package_words) || o.ack_package_words || null }),
    day ? ACK_DAY(day) : null, middle, ACK_PROMISE];
  if (hasNoDay(o)) parts.push(ACK_ASK_DAY);
  if (!hasTimePromised(o)) parts.push(ACK_ASK_TIME);
  parts.push(ACK_THANKS_END);
  /* WE PREFER CASH (cash-first-1, owner 2026-10-27), on its own line before the final thanks: "We prefer cash, paid to
     your driver once it's delivered." No Zelle here: Zelle is only a fallback where cash cannot work. */
  return withCashLine(withoutEmDash(parts.filter(Boolean).join(' ')), ACK_THANKS_END);
}

export const ACK_VARIANTS = [
  {
    id: 'RECOMMENDED',
    label: 'RECOMMENDED',
    build: (o, actor) => {
      /* `ack_ctx` is attached by whoever read the order from the database (withAckContext); a bare order object, as
         in a unit test, has none and gets the plain confirmation. */
      const ctx = o && o.ack_ctx;
      if (ctx && ctx.kind === 'FEE') return feeFirstContact(o, actor, ctx);
      if (ctx && ctx.kind === 'ADDRESS') return confirmation(o, actor, ctx, ACK_ASK_ADDRESS);
      return confirmation(o, actor, ctx, null);
    }
  }
];

/* THE ONE CONFIRMATION. `acknowledgmentVariants` survives as a list of exactly one, for the callers that read `variants[0]`. */
export function acknowledgmentVariants(order, actor = null) {
  /* NO THANK-YOU FOR AN ORDER WITH NO PACKAGE (intake-no-package-1): there is nothing to confirm yet. */
  if (hasNoPackage(order)) return [];
  if (!ackCanBeDrafted(order)) return [];
  return ACK_VARIANTS.map((v) => ({ id: v.id, label: v.label, text: v.build(order, actor) }));
}

export function acknowledgmentText(order, opts = {}) {
  if (hasNoPackage(order)) return null;
  if (!ackCanBeDrafted(order)) return null;
  return ACK_VARIANTS[0].build(order, opts.actor || null);
}

/* Wording a confirmation must never contain. Enforced by test, because the failure mode is a promise nobody knows was made
   or a word the owner has ruled out of every customer text.

   Matched on WORD BOUNDARIES, not as substrings ("delivery details" contains the letters of "eta"; a checker that cries
   wolf gets switched off). The approved sentences (the promise, the question, the fee sentence) are removed first; what
   remains must not schedule, name a day or use the ruled-out words. */
export const FORBIDDEN_ACK_PATTERNS = [
  /\bsaturday\b/, /\bsunday\b/, /\bday[ -]before\b/, /\beta\b/, /\betas\b/,
  /\bwe have you down\b/, /\bwork for you\b/, /\byour driver will\b/,
  /\btext you again\b/, /we[\u2019']ll text/, /\bschedul(e|ed|ing)\b/,
  /\btime window\b/, /\bwe['\u2019]ve got you down\b/, /\bconfirm(ed)? (your|the) (date|day|time)\b/,
  /* owner 2026-10-12: name the package only; never how it is loaded; never "a closer time" */
  /\bstack(ed|ing)?\b/, /\bunstacked\b/, /\bdump(ed|ing)?\b/, /\bcloser time\b/
];

const SANCTIONED_QUESTION = /what[\u2019']s the earliest and latest time that works for you\?/i;
const SANCTIONED_DAY_QUESTION = /what day works best for your delivery\?/i;
const SANCTIONED_PROMISE = new RegExp(ACK_PROMISE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "[\u2019']"), 'i');
/* The day sentence names a weekday on purpose; it is the one place a confirmation may (operator-walkthrough-fixes-1). */
const SANCTIONED_DAY = /your delivery is on (?:sunday|monday|tuesday|wednesday|thursday|friday|saturday), [a-z]+ \d{1,2}\./i;
export function acknowledgmentCopyProblems(text) {
  /* The fee sentence is the owner's own fee text, word for word (it says "work for you" on purpose; the older wording said
     "the schedule"). */
  const t = String(text || '').replace(FEE_SENTENCE_RE, ' ').replace(SANCTIONED_QUESTION, ' ').replace(SANCTIONED_DAY_QUESTION, ' ')
    .replace(SANCTIONED_DAY, ' ')
    .replace(SANCTIONED_PROMISE, ' ').toLowerCase();
  return FORBIDDEN_ACK_PATTERNS.filter((re) => re.test(t)).map((re) => re.source);
}

/* ---------------------------------------------------------------------------
   FEE FOLLOW-UP (fee-text-1, OWNER RULE 2026-11-03)
   ---------------------------------------------------------------------------
   A far order's first text is only the fee question. Once the customer says yes (the fee is ACCEPTED, or Bray waives
   it), they are still owed what every other customer hears first: the day, "We'll text you the day before...", the
   time question when no time is promised, and "We prefer cash". That is the NORMAL confirmation, word for word (the
   plain shape above), sent as a second text and recorded as ACK_FOLLOW_UP_SENT (communication_events.type is free
   text; no migration). It is owed when:
     - the order's first confirmation (ACK_SENT, a real SMS) stated a long-distance fee and NOT the day-before line,
       sent on or after FEE_QUESTION_FIRST_SINCE (older fee confirmations always carried that line until 11/3, except
       a handful in mid-October that the owner already followed up by hand: they are not raised again);
     - the fee is settled yes (FEE_ACCEPTED or FEE_WAIVED);
     - the order is live (not archived, cancelled, void or completed) and no day-before text has gone to it yet (that
       text tells them the day, the driver, the window and cash, so a confirmation after it would repeat it);
     - no follow-up is recorded yet.
   It rides the same card, sheet and Quo send as the confirmation (kind ACKNOWLEDGMENT, type ACK_SENT); the record step
   (recordAckAndFee) sees the follow-up is owed and writes ACK_FOLLOW_UP_SENT instead of a second ACK_SENT. */
export const ACK_FOLLOW_UP_SENT = 'ACK_FOLLOW_UP_SENT';
/* 2026-11-03 00:00 in Georgia (EST after the 11/1 change): the first fee question went out on this day. */
export const FEE_QUESTION_FIRST_SINCE = '2026-11-03T05:00:00.000Z';

/* The SQL that says which orders are owed the follow-up. `o` is orders. Shared by the due list and the record step. */
export const FEE_FOLLOW_UP_OWED_SQL = `
      o.distance_state IN ('FEE_ACCEPTED', 'FEE_WAIVED')
  AND o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0
  AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION' AND o.practice_session_id IS NULL
  AND UPPER(COALESCE(o.order_status, '')) NOT IN ('COMPLETED', 'CANCELED', 'CANCELLED', 'VOID')
  AND EXISTS (SELECT 1 FROM communication_events a
               WHERE a.order_id = o.id AND a.type = 'ACK_SENT' AND a.status = 'SENT' AND a.channel = 'SMS'
                 AND a.occurred_at >= '${FEE_QUESTION_FIRST_SINCE}'
                 AND a.body_text LIKE '%long-distance fee%' AND a.body_text NOT LIKE '%the day before%')
  AND NOT EXISTS (SELECT 1 FROM communication_events f
                   WHERE f.order_id = o.id AND f.type = '${ACK_FOLLOW_UP_SENT}' AND f.status = 'SENT')
  AND NOT EXISTS (SELECT 1 FROM communication_events d
                   WHERE d.order_id = o.id AND d.type = 'DAY_BEFORE_SENT' AND d.status = 'SENT')`;

/* The orders owed the follow-up confirmation now (oldest first). */
export async function feeFollowUpsOwed(db) {
  try {
    const { results = [] } = await db.prepare(
      `SELECT o.* FROM orders o WHERE ${FEE_FOLLOW_UP_OWED_SQL} ORDER BY o.created_at`).all();
    return results;
  } catch { return []; }
}

/* For one order: { owed, sent } where `sent` is the follow-up already recorded (or null). */
export async function feeFollowUpState(db, orderId) {
  const owed = await db.prepare(`SELECT o.id FROM orders o WHERE o.id = ? AND ${FEE_FOLLOW_UP_OWED_SQL}`)
    .bind(orderId).first().catch(() => null);
  const sent = await db.prepare(
    `SELECT id, occurred_at, actor_id, channel, body_text FROM communication_events
      WHERE order_id = ? AND type = ? AND status = 'SENT' ORDER BY occurred_at LIMIT 1`)
    .bind(orderId, ACK_FOLLOW_UP_SENT).first().catch(() => null);
  return { owed: !!owed, sent: sent || null };
}

/* Recording that the follow-up really went (or was handled another way). Same refusals as the confirmation: no phone,
   no text. Idempotent on its own key (the sheet's confirmation key + ':agreed'), and once per order. */
export async function recordFeeFollowUp(db, { orderId, actorId, bodyText = null, channel = null, alreadyHandled = false,
  note = null, idempotencyKey = null }) {
  const st = await feeFollowUpState(db, orderId);
  if (st.sent) {
    return { recorded: false, already: true, follow_up: true, communication_id: st.sent.id,
      sent_at: st.sent.occurred_at, sent_by: st.sent.actor_id };
  }
  if (!alreadyHandled) {
    const order = await db.prepare(`SELECT phone, customer_name FROM orders WHERE id = ?`).bind(orderId).first();
    if (String((order && order.phone) || '').replace(/\D/g, '').length < 10) {
      return { recorded: false, already: false, no_phone: true,
        error: 'There is no usable phone number for ' + ((order && order.customer_name) || 'this customer') +
          ', so a text cannot have been sent. Add a number, or use ALREADY HANDLED to record how you really reached them.' };
    }
  }
  const rec = await recordCommunication(db, {
    orderId, type: ACK_FOLLOW_UP_SENT, channel: alreadyHandled ? (channel || 'CALL') : 'SMS',
    bodyText: alreadyHandled ? ('Handled directly: ' + String(note || 'spoke with the customer')) : bodyText,
    actorType: 'OPERATOR', actorId, idempotencyKey: (idempotencyKey || ('ack:' + orderId + ':' + ACK_SENT)) + ':agreed'
  });
  return { recorded: !rec.already, already: !!rec.already, follow_up: true, communication_id: rec.id,
    sent_at: rec.occurred_at, sent_by: actorId };
}

/* ---------------------------------------------------------------------------
   STATE
   --------------------------------------------------------------------------- */

/* ONE ACKNOWLEDGMENT PER ORDER, EVER.

   The old rule was per order per UTC day — so the same customer could be
   acknowledged again "tomorrow", and because the boundary was UTC, tomorrow
   started at 8pm local. Receiving an order happens once. */
export async function acknowledgmentStatus(db, orderId) {
  const row = await db.prepare(
    `SELECT id, occurred_at, actor_id, channel, body_text, status
       FROM communication_events
      WHERE order_id = ? AND type = ? AND status = 'SENT'
      ORDER BY occurred_at LIMIT 1`
  ).bind(orderId, ACK_SENT).first();

  if (!row) return { sent: false };
  return {
    sent: true,
    communication_id: row.id,
    sent_at: row.occurred_at,
    sent_by: row.actor_id,
    channel: row.channel,
    body_text: row.body_text,
    already_handled: row.channel !== 'SMS'
  };
}

/* Recording that a human really sent it.

   `idempotencyKey` is the same value from TODAY and from ORDERS, so two taps on
   two screens resolve to one record rather than two. The unique index on that
   column is what makes this safe against a genuine race rather than merely
   unlikely. */
export async function recordAcknowledgment(db, {
  orderId, actorId, bodyText = null, channel = null,
  alreadyHandled = false, note = null, idempotencyKey = null
}) {
  /* `channel` defaults to NULL, not to 'SMS'.

     It defaulted to 'SMS', and the caller passes `body.channel` — undefined
     when nobody set one. So `channel || 'CALL'` below resolved to 'SMS', and an
     ALREADY HANDLED phone call was recorded as a text message that was never
     sent. Caught by the test asking what the channel actually said. */
  const resolvedChannel = alreadyHandled ? (channel || 'CALL') : 'SMS';

  /* THE KEY'S INTENT IS CHECKED BEFORE ANY SHORTCUT.

     The order-level "already acknowledged" answer used to come first, which
     meant an acknowledged order swallowed EVERY key — including one that
     belongs to a different order, channel or wording. The caller then read
     "already done" about a message that was never examined, and a real
     cross-wired key (two cards open, a stale tab, a copy-pasted request) went
     unnoticed precisely when it mattered. A conflicting key is a conflict no
     matter what state the order is in. */
  if (idempotencyKey) {
    const byKey = await db.prepare(
      `SELECT id, order_id, type, channel, occurred_at, actor_id, body_text
         FROM communication_events WHERE idempotency_key = ?`
    ).bind(idempotencyKey).first();
    if (byKey) {
      const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
      const sameChannel = String(byKey.channel || '') === resolvedChannel;
      /* A wording CONFLICT needs two wordings. A replay without a body — the
         retry path re-sends the key alone — makes no claim about the text, and
         a record stored without one asserts none. Requiring equality there
         turned every legitimate replay into a refusal, which the suite caught
         within the hour. Both sides present and differing: that is the
         cross-wired case, and it still refuses. */
      const sameBody = alreadyHandled ||
        !norm(bodyText) || !norm(byKey.body_text) ||
        norm(byKey.body_text) === norm(bodyText);
      if (byKey.order_id !== orderId || byKey.type !== ACK_SENT || !sameChannel || !sameBody) {
        return {
          recorded: false, already: false, conflict: true,
          error: 'That key already belongs to a different message' +
            (byKey.order_id !== orderId ? ' (a different order)' :
             !sameChannel ? ' (a different channel)' :
             !sameBody ? ' (different wording)' : '') +
            '. Nothing was recorded — refresh and try again.'
        };
      }
      return { recorded: false, already: true, communication_id: byKey.id,
        sent_at: byKey.occurred_at, sent_by: byKey.actor_id };
    }
  }

  const existing = await acknowledgmentStatus(db, orderId);
  if (existing.sent) {
    return { recorded: false, already: true, ...existing };
  }

  /* NO PHONE MEANS NO TEXT — ENFORCED HERE, NOT ONLY HIDDEN IN THE UI.

     The card already withholds the send action when there is no usable number.
     A hidden button is not a rule, though: anyone holding an Operator token
     could POST directly and put "we texted them" in the record for a customer
     nobody could text. ALREADY HANDLED stays available, because a phone call is
     a real thing that really happened. */
  if (!alreadyHandled) {
    const order = await db.prepare(`SELECT phone, customer_name, package FROM orders WHERE id = ?`)
      .bind(orderId).first();
    /* THE SAME RULE AS THE CARD, ENFORCED HERE (intake-no-package-1). A plain "thanks for your order" must
       not be recorded as sent for an order with no package; ALREADY HANDLED (a real call) still can. */
    if (order && hasNoPackage(order)) {
      return {
        recorded: false, already: false, no_package: true,
        error: NO_PACKAGE_WORDS + ': ' + (order.customer_name || 'this order') + ' came through with no package, ' +
          'so there is nothing to confirm yet. Ask what they want and add it to the order first, or use ' +
          'ALREADY HANDLED if you spoke with them.'
      };
    }
    const digits = String((order && order.phone) || '').replace(/\D/g, '');
    if (digits.length < 10) {
      return {
        recorded: false, already: false, no_phone: true,
        error: 'There is no usable phone number for ' +
          ((order && order.customer_name) || 'this customer') + ', so a text cannot have ' +
          'been sent. Add a number, or use ALREADY HANDLED to record how you really ' +
          'reached them.'
      };
    }
  }


  const id = newId('com');
  const ts = nowIso();

  /* THE EVENT, THE ORDER STATE AND THE AUDIT LAND TOGETHER.

     These were three sequential writes. If the request died between the first
     and the second, the customer was acknowledged and the order still read NEW —
     so the card came back and invited a second text to somebody who had already
     had one. The obligation is derived from the event, so it discharges from
     the same row; the projection and the audit now share its transaction. */
  try {
    await db.batch([
      db.prepare(
        `INSERT INTO communication_events
           (id, order_id, route_stop_id, type, channel, body_text, actor_type, actor_id,
            status, occurred_at, created_at, idempotency_key)
         VALUES (?, ?, NULL, ?, ?, ?, 'OPERATOR', ?, 'SENT', ?, ?, ?)`
      ).bind(id, orderId, ACK_SENT,
        resolvedChannel,
        alreadyHandled ? ('Handled directly: ' + String(note || 'spoke with the customer')) : bodyText,
        actorId, ts, ts, idempotencyKey),
      db.prepare(
        `UPDATE orders SET order_status = 'ACKNOWLEDGED', updated_at = ?
          WHERE id = ? AND order_status = 'NEW'`
      ).bind(ts, orderId),
      db.prepare(
        `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id,
           before_json, after_json, created_at)
         VALUES (?, 'OPERATOR', ?, ?, 'order', ?, NULL, ?, ?)`
      ).bind(newId('aud'), actorId, 'COMM_' + ACK_SENT, orderId,
        JSON.stringify({ channel: resolvedChannel, idempotency_key: idempotencyKey,
                         already_handled: alreadyHandled }), ts)
    ]);
  } catch (err) {
    /* The unique indexes did their job: somebody else got there first, in
       another tab or on another phone. That is a success, not an error — the
       customer was acknowledged. Report what actually exists. */
    const raced = await acknowledgmentStatus(db, orderId);
    if (raced.sent) {
      /* And repair the projection if the winning write left it behind. */
      await db.prepare(
        `UPDATE orders SET order_status = 'ACKNOWLEDGED', updated_at = ?
          WHERE id = ? AND order_status = 'NEW'`
      ).bind(ts, orderId).run();
      return { recorded: false, already: true, raced: true, ...raced };
    }
    throw err;
  }

  return { recorded: true, already: false, communication_id: id, sent_at: ts, sent_by: actorId,
    channel: resolvedChannel, already_handled: alreadyHandled };
}

/* Everything the acknowledgment card needs, in one shape, so TODAY and ORDERS
   cannot render two different versions of the same fact. */
export async function acknowledgmentCard(db, order0, actor = null) {
  const withCtx = await withAckContext(db, order0).catch(() => order0);
  const ctx = withCtx.ack_ctx || null;
  const order = ctx && ctx.kind === 'HOLD' ? { ...order0, ack_package_words: withCtx.ack_package_words || null } : withCtx;
  const status = await acknowledgmentStatus(db, order.id);
  const phone = String(order.phone || '').replace(/\D/g, '');
  const reachable = phone.length >= 10;

  return {
    order_id: order.id,
    customer_name: order.customer_name,
    phone: order.phone || null,
    phone_ok: reachable,
    package: order.package || null,
    service: order.service || null,
    requested_date: order.requested_date || order.planned_date || null,
    received_at: order.created_at,

    heading: 'SUGGESTED DRAFT',
    caution: 'CHECK THE CUSTOMER, ORDER, AND WORDING BEFORE SENDING.',
    how_it_is_sent: 'HSF does not send this by itself. Lyle sends it from Quo, ' +
        'then taps I SENT THIS TEXT (SEND WITH QUO records it for him).',
    variants: reachable ? acknowledgmentVariants(order, actor) : [],
    default_variant: 'RECOMMENDED',
    /* WHAT THIS CONFIRMATION ALSO DOES (owner 2026-10-12): carries the long-distance fee, or asks for the address.
       Null for a plain confirmation. The sheet says it above the draft; sending it records the fee as texted. */
    ack_fee: ackFeeSummary(order.ack_ctx || null),
    no_package: hasNoPackage(order),

    /* No phone means no send action at all — not a disabled button that looks
       like it might work. The same for a name HSF cannot address as Mr. + last name. */
    action: status.sent ? null : (reachable && !hasNoPackage(order) && ackCanBeDrafted(order) ? 'I SENT THIS TEXT' : null),
    blocked_reason: !reachable ? 'PHONE NEEDED'
      : (hasNoPackage(order) ? NO_PACKAGE_WORDS : (ackCanBeDrafted(order) ? null : LAST_NAME_NEEDED_WORDS)),
    last_name_needed: !ackCanBeDrafted(order),

    sent: status.sent,
    sent_at: status.sent ? status.sent_at : null,
    sent_by: status.sent ? status.sent_by : null,
    already_handled: status.sent ? !!status.already_handled : false,
    channel: status.sent ? status.channel : null,
    /* The exact wording that was sent, so TODAY and ORDERS show the same text
       and not two paraphrases of it. */
    sent_body: status.sent ? status.body_text : null,
    /* The one string both screens render. `openAck()` already read this field;
       it was never returned, so ORDERS showed a bare checkmark. */
    sent_display: status.sent
      ? 'SENT ' + businessLocalTime(status.sent_at) + ' BY ' + (status.sent_by || 'operator') +
        (status.already_handled ? ' (' + (status.channel || 'CALL') + ', not a text)' : '')
      : null
  };
}

/* The America/New_York business date, for DISPLAY only.

   The acknowledgment's idempotency rule is order + type and has nothing to do
   with dates — that was the bug. But "sent at 8:14 PM" has to read as the
   evening it happened, not as the next day, which is what a UTC render did. */
export function businessLocalTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('en-US', {
      timeZone: 'America/New_York',
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
    });
  } catch { return String(iso); }
}

export function businessDate(iso) {
  try {
    return new Date(iso || Date.now()).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  } catch { return String(iso || '').slice(0, 10); }
}
