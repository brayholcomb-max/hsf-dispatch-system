/* THE DAY-AFTER CHECK-IN (5.0H.64).

   THE OWNER'S REQUIREMENT, WRITTEN DOWN HERE SO IT STOPS EVAPORATING. About a
   day after a delivery, Bray wants to text the customer himself and ask how it
   went. Not an automated blast — a personal message he sends from his own
   phone, with the words prepared and the number already in the To: field. It
   was discussed, it was not implemented, and it fell out of the backlog
   entirely between passes. This module is the durable version of it.

   WHAT COUNTS AS A DELIVERY, AND WHAT DOES NOT.

   The clock starts at the first authoritative DELIVERED event for a stop, and
   nothing else. Not PARKED — 5 September proved at length that a location is
   not a delivery. Not an ETA, not a GPS fix, not a route projection, and not
   route COMPLETE either: if the wood is truthfully down, the customer's day-
   after is a day after THAT, whether or not the driver ever closed the stop.

   ONE FOLLOW-UP PER DELIVERED STOP, and the idempotency is a query rather than
   a flag: an obligation exists while no FOLLOW_UP_SENT communication exists for
   that stop. Refreshes, replans, retries and duplicate event delivery all
   converge on the same answer because they are all asking the same question.

   THE LATE-CONFIRMATION PROBLEM, and why the wording changes.

   A driver closing out Saturday's stops on Tuesday produces a DELIVERED event
   dated to the day of the work, at noon, because the real hour is unknown. If
   that were fed to `delivered_at + 24h` the follow-up would be due Sunday —
   already past — and the message would open by telling the customer it has been
   "about a day" when it has been three. So a late confirmation makes the
   follow-up due immediately and switches to timing-neutral wording. The route
   date stays as the historical truth it is.

   AND THE THINGS THAT MUST NOT GET A CHEERFUL TEXT. A cancelled order, a stop
   the driver said was NOT delivered, and a customer who left a 1-3 star review
   are all excluded. The last one already has a service-recovery obligation of
   its own; sending "did everything go smoothly?" to somebody who has just told
   you it did not is worse than sending nothing. */

import { businessToday, businessDate } from './business-date.mjs';
import { senderPhrase } from './sender-identity.mjs';
import { salutationOrNull, properFirstName, LAST_NAME_NEEDED_WORDS } from './customer-name.mjs';

export const FOLLOW_UP_SENT = 'FOLLOW_UP_SENT';

/* About a day. Deliberately not "the next morning" — the point is that it
   arrives while the delivery is still fresh but the customer has had a night to
   look at the stack. */
export const FOLLOW_UP_AFTER_HOURS = 24;

/* COMPLETE IS THE ONLY CLOCK (5.0H.75).

   5.0H.73 anchored the check-in to COMPLETE and added a twelve-hour fallback:
   a stop that was DELIVERED and never completed would eventually use its
   delivery time instead, so that a customer was not left unasked for ever over
   a driver's bookkeeping omission.

   THE OWNER REMOVED THAT. His rule is one sentence — roughly 24 hours after the
   driver marks the order COMPLETE — and a second, quieter policy that fires
   twelve hours later on a different milestone is not that rule. It is a
   fallback nobody asked for, invisible on every screen, and it makes the
   question "when does the customer hear from us" have two answers depending on
   a state nobody is looking at.

   And it was solving the wrong problem in the wrong place. DELIVERED with no
   COMPLETE is an UNFINISHED CLOSEOUT. That already has a card, an owner and a
   name, and moving the customer's clock to paper over it hides the thing that
   actually needs fixing.

   The customer is not lost. When a delivery genuinely happened and the app did
   not record it, Bray records a truthful manual completion and the follow-up
   proceeds from that — with time-neutral wording, because by then it has not
   been "about a day". */

/* Beyond this a "how did it go" text is archaeology rather than customer care,
   and Harlan should not be handed a fortnight of them if something was broken. */
export const FOLLOW_UP_STOPS_AFTER_DAYS = 14;

const firstName = (full) => {
  const s = String(full || '').trim();
  if (!s) return null;
  const w = s.split(/\s+/)[0];
  return w || null;
};

const payloadOf = (e) => {
  if (e && e.payload && typeof e.payload === 'object') return e.payload;
  try { return JSON.parse((e && e.event_payload_json) || '{}'); } catch { return {}; }
};

/* WAS THIS A LATE CONFIRMATION? Written by `api/driver/late-closeout.js`, which
   labels its events rather than leaving a reader to infer it from a timestamp. */
export const isLateConfirmation = (e) => {
  const p = payloadOf(e);
  return !!(p.late_confirmation || p.source === 'DRIVER_LATE_CLOSEOUT');
};

/* ---------------------------------------------------------------------------
   THE WORDS
   --------------------------------------------------------------------------- */

/* Bray's own message, in his own voice. Every branch below exists because the
   alternative would say something untrue.

     stacked vs dumped   asking a dump customer how "the stacking" went names
                         work nobody did
     5 star              thanked specifically, because it is worth thanking for
     4 star              thanked for taking the time, without calling it
                         five stars — the customer knows what they gave
     no review           no thank-you at all. Thanking somebody for a review
                         they did not leave is the kind of small false note that
                         makes a personal message read as a mailshot
     late confirmation   no "about a day", because it has not been */
export function followUpText({
  customerName, customerTitle = null, driverFirstName, stacked = true,
  reviewStars = null, late = false, actor = null, ownerName = null
} = {}) {
  /* MR. + LAST NAME (owner rule 2026-09-25). No usable last name, no draft: the card says
     CUSTOMER LAST NAME NEEDED instead. */
  const who = salutationOrNull(customerName, { title: customerTitle });
  if (!who) return null;
  const driver = driverFirstName || 'our driver';

  const opening = late
    ? 'I wanted to check in after your delivery.'
    : "I wanted to check in now that it's been about a day since your delivery.";

  const what = stacked
    ? 'the firewood, the stacking, and your experience with ' + driver
    : 'the firewood, the delivery, and your experience with ' + driver;

  /* THREE PARAGRAPHS, BECAUSE THE OWNER WROTE IT THAT WAY (5.0H.73).

     It arrived as three paragraphs with blank lines between them, and it reads
     as three: a greeting, a question, and an invitation to complain. Run
     together into one block it reads as a form letter, which is the one thing
     a message asking "how did we do" must not read as. */
  let text =
    /* THE ROUTINE DAY-AFTER CHECK-IN IS BRAY'S, AND SIGNS AS BRAY (5.0H.73).

       5.0H.67 made the sender whoever was signed in, which was right when
       either owner might send any message. This particular message is now
       Bray's job under the operating split — it is quality and reconciliation
       work, not a delivery decision — so it signs as Bray unless a caller
       explicitly overrides it. Lyle opening it and sending it would still be
       Lyle doing Bray a favour, and it would still be honest, because Bray is
       the person whose name is on the follow-up. */
    'Hi ' + who + ', ' + (ownerName
      ? 'this is ' + ownerName + ' with High School Firewood.'
      : senderPhrase(actor || 'BRAY')) + ' ' + opening + '\n\n' +
    'Did everything go smoothly with ' + what + '?\n\n' +
    "If there's anything we could have done better, I'd genuinely appreciate " +
    'hearing it.';

  /* NO GOOGLE-REVIEW THANK-YOU ON THIS MESSAGE ANY MORE (5.0H.73).

     A five-star review used to append a thank-you paragraph here. The owner's
     latest wording for the routine check-in does not contain it, and bolting it
     on turns a question into a thank-you note: a customer who has just been
     asked what could have been better, and then thanked for a great review in
     the same breath, is being told the answer before they give it.

     `reviewStars` is still read, and still suppresses the whole message for a
     one-to-three-star rating, which is the reason it was ever passed in. */
  return text;
}

/* ---------------------------------------------------------------------------
   WHAT IS DUE
   --------------------------------------------------------------------------- */

/* Every delivered stop whose customer has not yet been checked in on.

   Returns items shaped like the existing `customerMessagesDue` entries, because
   they land on the same screen and a second shape would mean a second card
   design for the same job. */
export async function followUpsDue(db, { now = Date.now(), actor = null } = {}) {
  const cutoff = new Date(now - FOLLOW_UP_STOPS_AFTER_DAYS * 86400000).toISOString();

  /* Delivered stops, with everything the message needs, and nothing it does
     not. One query: HSF does dozens of deliveries a Saturday and a per-stop
     round trip would be a per-stop round trip for ever. */
  const { results: rows = [] } = await db.prepare(
    `SELECT c.route_stop_id, c.event_type, c.event_payload_json, c.client_created_at,
            c.server_received_at,
            s.order_id, s.status AS stop_status,
            r.route_date, r.driver_id,
            d.display_name AS driver_name,
            o.customer_name, o.title AS customer_title, o.phone, o.service, o.order_status, o.archived_at,
            (SELECT re.rating FROM review_matches m
               JOIN review_events re ON re.id = m.review_event_id
              WHERE m.route_stop_id = s.id AND m.status = 'MATCHED'
              ORDER BY re.imported_at DESC LIMIT 1) AS review_stars
       FROM completion_events c
       JOIN route_stops s ON s.id = c.route_stop_id
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE c.event_type IN ('DELIVERED', 'COMPLETE')
        AND c.server_received_at >= ?
        AND r.practice_session_id IS NULL
        AND (r.data_mode IS NULL OR r.data_mode = 'PRODUCTION')
        AND o.order_status NOT IN ('CANCELED', 'VOID')
        AND o.archived_at IS NULL
        AND s.status != 'CANCELED'
        AND NOT EXISTS (SELECT 1 FROM communication_events cc
                         WHERE cc.route_stop_id = c.route_stop_id
                           AND cc.type = '${FOLLOW_UP_SENT}'
                           AND cc.status = 'SENT')
      ORDER BY c.server_received_at`
  ).bind(cutoff).all();

  /* THE FIRST EVENT OF EACH KIND WINS. A correction or a replayed event must
     not restart the clock — the customer's day-after is a day after the
     delivery, not a day after somebody re-sent a record of it.

     Both kinds are collected per stop so the anchor below can prefer COMPLETE
     and fall back to DELIVERED. */
  const completeFirst = new Map();
  for (const row of rows) {
    if (row.event_type !== 'COMPLETE') continue;
    const k = row.route_stop_id;
    const t = Date.parse(row.client_created_at || row.server_received_at || '');
    const prev = completeFirst.get(k);
    if (!prev || (isFinite(t) && t < prev.t)) completeFirst.set(k, { t, row });
  }
  const firstPerStop = new Map();
  for (const row of rows) {
    if (row.event_type !== 'DELIVERED') continue;
    if (!firstPerStop.has(row.route_stop_id)) firstPerStop.set(row.route_stop_id, row);
  }

  const due = [];
  for (const row of firstPerStop.values()) {
    const stars = row.review_stars === null || row.review_stars === undefined
      ? null : Number(row.review_stars);

    /* A CUSTOMER WHO HAS ALREADY TOLD US IT WENT BADLY gets the existing
       service-recovery obligation, not a cheerful "did everything go
       smoothly?". Suppressing this is the whole reason the rating is read. */
    if (Number.isFinite(stars) && stars > 0 && stars <= 3) continue;

    /* LATE IS A FACT ABOUT THE CLOCK, NOT ONLY ABOUT THE PATH (5.0H.64).
     *
     * The late-closeout endpoint labels its events, and that was the only test
     * here at first. Production immediately showed the other case: on
     * 2026-09-06 a driver finished two 5 September stops through the ORDINARY
     * wizard, which stamps DELIVERED with the phone's clock — so the event said
     * "delivered today" about wood that went down on Saturday.
     *
     * Trusting that would have opened the customer's text with "it's been about
     * a day since your delivery" three days after the fact. So a delivery event
     * recorded well after the route's own date is treated as late whatever path
     * produced it. The route date is the historical truth; the event time is
     * only when somebody got round to typing it. */
    const routeDay = String(row.route_date || '');
    /* The event's GEORGIA date, not its UTC date: a delivery recorded at 8:30 PM Eastern is already the
       next day in UTC and read as late (2026-10-06). */
    const eventAt = row.client_created_at || row.server_received_at || '';
    const eventDay = (eventAt && businessDate(Date.parse(eventAt))) || String(eventAt).slice(0, 10);
    const recordedLate = !!(routeDay && eventDay && eventDay > routeDay);
    const late = isLateConfirmation(row) || recordedLate;
    /* `client_created_at` is the phone's own clock and is what the driver
       actually observed; receipt time is only a fallback for an event that
       arrived without one. */
    const deliveredAt = row.client_created_at || row.server_received_at;
    const deliveredMs = Date.parse(deliveredAt);

    /* THE ANCHOR, AND THE ONLY ONE (5.0H.75). COMPLETE is the driver's
       terminal action on the stop, and it is what the owner asked for. There
       is no second milestone and no timer that quietly promotes one. */
    const completed = completeFirst.get(row.route_stop_id);
    const completedMs = completed && isFinite(completed.t) ? completed.t : null;

    /* DELIVERED WITH NO COMPLETE IS NOT A CUSTOMER PROBLEM. It is an unfinished
       closeout, which has its own card and its own owner. Nothing is due here
       until the stop is actually finished — or until somebody records, by hand,
       that it was. */
    if (completedMs === null && !late) continue;
    const anchorMs = completedMs;

    const dueAtMs = late || !isFinite(anchorMs)
      ? deliveredMs || now                 /* late: due as soon as it is known */
      : anchorMs + FOLLOW_UP_AFTER_HOURS * 3600000;

    const ready = late ? true : now >= dueAtMs;
    if (!ready) continue;

    const phoneDigits = String(row.phone || '').replace(/\D/g, '');
    const stacked = String(row.service || '').toUpperCase() !== 'DUMPED';

    due.push({
      kind: 'FOLLOW_UP', type: FOLLOW_UP_SENT,
      order_id: row.order_id, route_stop_id: row.route_stop_id,
      customer_name: row.customer_name,
      customer_first_name: properFirstName(row.customer_name) || firstName(row.customer_name),
      phone: row.phone || null,
      phone_ok: phoneDigits.length >= 10,
      driver_name: row.driver_name || null,
      driver_first_name: firstName(row.driver_name),
      service: row.service || null,
      stacked,
      review_stars: Number.isFinite(stars) ? stars : null,
      delivered_at: deliveredAt,
      route_date: row.route_date,
      late_confirmation: late,
      /* Which of the two made it late, so a reader can tell a driver who used
         the recovery path from one who finished an old stop the ordinary way. */
      late_reason: !late ? null : (isLateConfirmation(row) ? 'DRIVER_LATE_CLOSEOUT' : 'RECORDED_AFTER_THE_DAY'),
      due_at: isFinite(dueAtMs) ? new Date(dueAtMs).toISOString() : null,
      due_status: 'DUE NOW',
      body: followUpText({
        customerName: row.customer_name, customerTitle: row.customer_title,
        driverFirstName: firstName(row.driver_name),
        stacked, reviewStars: stars, late, actor
      })
    });
    /* No draft without a last name, and the card says why rather than going quiet. */
    const last = due[due.length - 1];
    if (!last.body) {
      last.last_name_needed = true;
      last.blocked_reason = LAST_NAME_NEEDED_WORDS;
      last.needs_review = true;
      last.review_reason = LAST_NAME_NEEDED_WORDS + '. Add their last name to the order; HSF ' +
        'texts customers by title and last name, or by first name when the name is unclear.';
    }
  }

  /* Oldest delivery first: the customer who has been waiting longest for
     somebody to ask is the one to ask first. */
  due.sort((a, b) => String(a.delivered_at).localeCompare(String(b.delivered_at)));
  return due;
}

/* One line for the Operator's card. Deliberately short — the message itself is
   right underneath it, and a summary that repeats the message is noise. */
export function saysAboutFollowUp(f) {
  const who = f.customer_first_name || 'a customer';
  const by = f.driver_first_name ? 'Delivered by ' + f.driver_first_name : 'Delivered';
  return {
    headline: '24-HOUR CHECK-IN — ' + who,
    detail: f.late_confirmation
      ? by + ' on ' + f.route_date + ', confirmed late — due now'
      : by + ' — due now',
    action: 'Text them yourself. The words are ready and the number is on the card.'
  };
}

/* Today, in Georgia — exported so a caller does not reach for its own clock. */
export const followUpDay = (now = Date.now()) => businessToday(now);
