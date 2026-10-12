/* THE ACKNOWLEDGMENT — one domain service, one meaning.

   An online-order acknowledgment confirms RECEIPT. That is all it does.

   The old wording did far more than that: it named a requested date, asked
   "Does Saturday work for you?", promised a text the day before, and promised
   an ETA from the driver. Four commitments, sent automatically-ish by a person
   in a hurry, before anybody had looked at whether Saturday was even possible.
   The owner rejected it, and he was right to — every one of those sentences is
   a promise the business then has to keep, made at the one moment when nobody
   has yet decided anything.

   So: it does not schedule, does not confirm a Saturday, does not negotiate a
   date, does not assign a driver, does not promise a window, and does not
   mention day-before or ETA messaging. It says we have your order and we will
   be in touch. Everything else is a later conversation, made by a person who
   has looked at the day.

   TWO IMPLEMENTATIONS BECAME ONE. There were separate rules in
   /api/operator/orders/:id/acknowledge and /api/operator/messages-due, which
   drifted — one was idempotent per order per UTC day, the other was not. Both
   now delegate here. */

import { newId, nowIso, audit } from './db.mjs';

export const ACK_SENT = 'ACK_SENT';

import { senderPhrase } from './sender-identity.mjs';

import { customerSalutation, LAST_NAME_NEEDED_WORDS } from './customer-name.mjs';
import { hasNoPackage, NO_PACKAGE_WORDS } from './no-package.mjs';

/* MR. + LAST NAME (owner rule 2026-09-25). Never the first name. The variants are only built
   when this is known; `acknowledgmentVariants` returns none otherwise, and the card says
   CUSTOMER LAST NAME NEEDED. */
const hi = (o) => 'Hi ' + customerSalutation(o.customer_name, { title: o.title }).salutation + ', ';
export const ackCanBeDrafted = (o) => customerSalutation(o && o.customer_name, { title: o && o.title }).ok;

/* THE THREE VARIANTS. All three mean exactly the same thing, so the owner can
   pick the one that sounds like him without changing what was promised.

   EACH ONE INTRODUCES THE PERSON SENDING IT (5.0H.67). They used to open "this
   is High School Firewood", which is a company — and the customer is about to
   text a person back. `senderPhrase` resolves that from whoever is actually
   signed in when the draft is read. */
export const ACK_VARIANTS = [
  {
    id: 'RECOMMENDED',
    label: 'RECOMMENDED',
    build: (o, actor) => hi(o) + senderPhrase(actor) + ' ' +
      'Thanks for ordering from us. We received your online order and will follow up with delivery details the day before your order.'
  },
  /* THE OWNER'S WORDING, WORD FOR WORD (5.0H.83). The recommended variant is the
     canonical acknowledgement. "The day before your order" is a promise HSF
     keeps: the day-before message is planned and drafted for every delivery.
     It names no day and no time, so it still schedules nothing. */
  {
    id: 'SHORT',
    label: 'SHORT',
    build: (o, actor) => hi(o) + senderPhrase(actor) + ' ' +
      'Your online order came through. We will follow up with delivery details the day before your order. Thank you!'
  },
  {
    id: 'WARM',
    label: 'WARM',
    build: (o, actor) => hi(o) + senderPhrase(actor) + ' ' +
      'Thanks for choosing us. We received your online order and will be in touch with delivery details the day before your order.'
  }
];

export function acknowledgmentVariants(order, actor = null) {
  /* NO THANK-YOU FOR AN ORDER WITH NO PACKAGE (intake-no-package-1): there is nothing to confirm yet. */
  if (hasNoPackage(order)) return [];
  if (!ackCanBeDrafted(order)) return [];
  return ACK_VARIANTS.map((v) => ({ id: v.id, label: v.label, text: v.build(order, actor) }));
}

export function acknowledgmentText(order, opts = {}) {
  if (hasNoPackage(order)) return null;
  if (!ackCanBeDrafted(order)) return null;
  const want = String(opts.variant || 'RECOMMENDED').toUpperCase();
  const v = ACK_VARIANTS.find((x) => x.id === want) || ACK_VARIANTS[0];
  return v.build(order, opts.actor || null);
}

/* Wording this must never contain. Enforced by test, because the failure mode
   is a promise nobody knows was made.

   Matched on WORD BOUNDARIES, not as substrings. The first version of this list
   rejected all three approved variants, because "delivery details" contains the
   letters of "eta" — a checker that cries wolf gets switched off, and then the
   real thing slips through. */
export const FORBIDDEN_ACK_PATTERNS = [
  /* "the day before your order" is the approved promise (5.0H.83); any other
     "day before" (a named day, "the day before Saturday") still schedules. */
  /\bsaturday\b/, /\bsunday\b/, /\bday[ -]before\b(?! your order\b)/, /\beta\b/, /\betas\b/,
  /\bwe have you down\b/, /\bwork for you\b/, /\byour driver will\b/,
  /\btext you again\b/, /we[’']ll text/, /\bschedul(e|ed|ing)\b/,
  /\btime window\b/, /\bwe['’]ve got you down\b/, /\bconfirm(ed)? (your|the) (date|day|time)\b/
];

export function acknowledgmentCopyProblems(text) {
  const t = String(text || '').toLowerCase();
  return FORBIDDEN_ACK_PATTERNS.filter((re) => re.test(t)).map((re) => re.source);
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
export async function acknowledgmentCard(db, order, actor = null) {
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
    how_it_is_sent: 'HSF does not send this. Harlan sends it from Google Voice or Messages, ' +
      'then taps I SENT THIS TEXT.',
    variants: reachable ? acknowledgmentVariants(order, actor) : [],
    default_variant: 'RECOMMENDED',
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
