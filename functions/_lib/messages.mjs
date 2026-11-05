/* What customer messages are owed right now, across every date.

   One implementation, used by both TODAY (which shows the cards) and
   /api/operator/messages-due (which serves the full list with draft text). Two
   copies of this query would drift, and the failure mode of drift here is a
   customer who never gets told their delivery is tomorrow. */

import { DAY_BEFORE_SENT, DAY_BEFORE_UPDATE_SENT } from './comms.mjs';
import { customerSalutation, properFirstName, LAST_NAME_NEEDED_WORDS } from './customer-name.mjs';
import { ACK_SENT, acknowledgmentVariants, acknowledgmentText } from './acknowledgment.mjs';
import { ackContext, ackFeeSummary, prefetchItems, packageWordsOf } from './ack-context.mjs';
import { readPolicy } from './delivery-fee-policy.mjs';
import { hasNoPackage } from './no-package.mjs';
import { addressNeedsTown } from './canonical.mjs';
import { businessToday, tomorrowOf, businessDayRange, businessHHMM } from './business-date.mjs';
import { clockWords } from './delivery-window.mjs';
import { promiseWindow, dayBeforeRouteText, dayBeforeUpdateText, whenWords,
         materialChanges, dayBeforeDeliveryDate, appointmentGap, updateKind, dayBeforeWhat } from './day-before.mjs';
import { isFillMySpace } from './order-items.mjs';
import { customerAmountFor } from './price-truth.mjs';
import { mentionedOrderIds, arePartners, isZeroTrip } from './split-trips.mjs';

/* "18:00" -> "6 PM" (operator-walkthrough-fixes-1: 12-hour times everywhere a person reads). */
function twelveHourClock(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return String(hhmm || '');
  const h = Number(m[1]), mm = Number(m[2]);
  return (h % 12 === 0 ? 12 : h % 12) + (mm ? ':' + String(mm).padStart(2, '0') : '') + ' ' + (h < 12 ? 'AM' : 'PM');
}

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

/* FOR THE OPERATOR'S EYES ONLY: card headings and "opens Messages to Pat". A customer's text is
   never addressed with this; it goes through customer-name.mjs (Mr. + last name). */
const firstName = (full) => String(full || '').trim().split(/\s+/)[0] || 'there';
/* A CUSTOMER'S first name on a label: properly capitalised ("dave" is "Dave"). Drivers keep firstName. */
const customerFirst = (full) => properFirstName(full) || 'there';

/* What a card says when the name on the order cannot be addressed as Mr. + last name. */
const LAST_NAME_WORDS_WHY = LAST_NAME_NEEDED_WORDS + '. HSF greets a customer by title and surname (Mr. or Ms. when recorded or ' +
  'obvious from the first name), otherwise by first name, and this order has no usable name. Add the name to the order, then send.';
const hoursSince = (iso) => (Date.now() - new Date(iso).getTime()) / 3600000;

function windowPhrase(order) {
  if (order.time_commitment) return order.time_commitment;
  if (order.time_window) return String(order.time_window).toLowerCase();
  return '';
}

export async function customerMessagesDue(db, actor = null, { today: asOf = null } = {}) {
  /* `today` is for tests only (the endpoint accepts it only with HSF_TEST_CONTROLS). Everything
     here is derived from the business date, so a test can stand on any Friday. */
  const today = asOf || businessToday();
  /* THE CALENDAR DAY BEFORE (CUSTOMER PROMISE 2). Friday owes Saturday's texts from its first
     minute, whatever time the deliveries are planned for and whenever the app is first opened. */
  const tomorrow = dayBeforeDeliveryDate(today) || tomorrowOf(today);
  const todayWindow = businessDayRange(today);
  const due = [];
  /* The settings and the three reads below do not depend on each other; they start together
     (OCP1) so TODAY pays one round trip for them, not four. */
  const quiet = (p) => { p.catch(() => {}); return p; };
  const pre = {
    unacked: quiet(db.prepare(
        `SELECT o.* FROM orders o
          WHERE o.order_status = 'NEW'
            AND o.archived_at IS NULL
            AND COALESCE(o.pre_cutover, 0) = 0
            AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
            /* A LONG-DISTANCE ORDER IS CONFIRMED WITH ITS FEE (operator-release-b-3, owner 2026-10-12).
               It used to be held back here until the fee was settled (5.0H.58): the confirmation text
               told a customer what they owe, so it could not go before the fee was agreed. The owner's rule
               is the opposite: the confirmation IS how the customer is told the fee, straight away. So an order
               waiting on a fee, or whose address could not be measured, is in this list, and ackContext
               (ack-context.mjs) decides what its confirmation says. The orders still held are the ones whose
               fee text already went out (the fee flow owns them until the customer answers) and a hand quote. */
            AND COALESCE(o.distance_state, 'LOCAL')
                  IN ('LOCAL', 'FEE_ACCEPTED', 'FEE_WAIVED', 'UNCHECKED',
                      'AWAITING_DISTANCE_FEE_APPROVAL', 'NEEDS_REVIEW')
            AND NOT EXISTS (
              SELECT 1 FROM communication_events c
               WHERE c.order_id = o.id AND c.type = ? AND c.status = 'SENT')
          ORDER BY o.created_at`
      ).bind(ACK_SENT).all()),
    tomorrowStops: quiet(db.prepare(
        `SELECT o.*, s.id AS route_stop_id, s.stop_sequence,
                s.planned_arrival_min, s.planned_departure_min, s.status AS stop_status,
                s.finalized_amount_cents,
                s.visit_key, s.visit_index, s.visit_count,
                /* split-order-1: a part of an Operator split across drivers, and whether it is the one that collects. */
                CASE WHEN json_valid(s.operational_snapshot_json)
                      AND json_extract(s.operational_snapshot_json, '$.visit.split') IN (1, 'true') THEN 1 ELSE 0 END AS visit_split,
                CASE WHEN json_valid(s.operational_snapshot_json)
                      AND json_extract(s.operational_snapshot_json, '$.visit.final') IN (1, 'true') THEN 1 ELSE 0 END AS visit_final,
                r.route_date, r.id AS route_id, r.version AS route_version,
                r.driver_id, d.display_name AS driver_name
           FROM route_stops s
           JOIN routes r ON r.id = s.route_id
           LEFT JOIN drivers d ON d.id = r.driver_id
           JOIN orders o ON o.id = s.order_id
          WHERE r.route_date = ? AND r.status = 'APPROVED' AND s.status = 'PENDING'
            AND r.practice_session_id IS NULL
            AND (r.data_mode IS NULL OR r.data_mode = 'PRODUCTION')
            AND o.archived_at IS NULL
            AND COALESCE(o.pre_cutover, 0) = 0
            /* SENT ONCE FOR THIS DELIVERY IS SENT (CUSTOMER PROMISE 2). The stop is the delivery:
               a text sent for this stop on any day counts, so a message sent early is never asked
               for again. Today's window stays for old rows written before stops were recorded. */
            AND NOT EXISTS (
              SELECT 1 FROM communication_events c
               WHERE c.order_id = o.id AND c.type = ? AND c.status = 'SENT'
                 AND (c.route_stop_id = s.id
                      OR (c.occurred_at >= ? AND c.occurred_at < ?)
                      /* TOLD FOR A STOP THAT NO LONGER EXISTS (owner C1, 2026-10-09). Moving a delivery to
                         another driver deletes its stop and creates a new one with a new id. The customer
                         was still told; what changed is the update's business (below), not a second first
                         text. (Deleting the stop nulls the event's stop id; the snapshot keeps the
                         told delivery.) */
                      OR (c.route_stop_id IS NULL
                          AND EXISTS (SELECT 1 FROM customer_message_snapshots sn
                                       WHERE sn.order_id = o.id AND sn.delivery_date >= ?))))
          ORDER BY s.stop_sequence`
      ).bind(tomorrow, DAY_BEFORE_SENT, todayWindow.startIso, todayWindow.endIso, today).all()),
    sentDayBefore: quiet(db.prepare(
        `SELECT m.*, o.customer_name, o.title AS customer_title, o.phone, o.id AS order_id,
                o.package AS order_package, o.custom_pieces AS order_custom_pieces, o.fill_mode AS order_fill_mode,
                o.amount_override_reason AS order_override_reason,
                s.id AS now_route_stop_id,
                s.planned_arrival_min AS now_planned_arrival_min,
                s.planned_departure_min AS now_planned_departure_min,
                o.time_commitment AS now_commitment,
                /* THE STOP THE CUSTOMER'S DELIVERY IS ON NOW, and what became of it (owner C1).
                   A stop moved to another driver is deleted and recreated with a new id, so a join on the
                   snapshot's stop id found nothing: the driver change was never noticed. The current stop is
                   found by ORDER when the told one is gone. No stop anywhere (not even a draft route) is
                   REMOVED: the delivery fell off the day and the customer is still expecting it. */
                CASE WHEN s.id IS NOT NULL THEN s.status
                     WHEN EXISTS (SELECT 1 FROM route_stops z JOIN routes rz ON rz.id = z.route_id
                                   WHERE z.order_id = m.order_id AND rz.practice_session_id IS NULL
                                     AND z.status != 'CANCELED') THEN 'RESCHEDULING'
                     ELSE 'REMOVED' END AS now_stop_status,
                o.order_status AS now_order_status,
                r.route_date AS now_delivery_date, r.driver_id AS now_driver_id,
                r.version AS now_route_version, r.status AS now_route_status,
                d.display_name AS now_driver_name,
                (SELECT MAX(c.occurred_at) FROM communication_events c
                  WHERE c.order_id = m.order_id AND c.type = 'DAY_BEFORE_UPDATE_SENT'
                    AND c.status = 'SENT') AS last_update_event_at
           FROM customer_message_snapshots m
           JOIN orders o ON o.id = m.order_id
           LEFT JOIN route_stops s ON s.id = COALESCE(
                (SELECT x.id FROM route_stops x WHERE x.id = m.route_stop_id),
                (SELECT x2.id FROM route_stops x2 JOIN routes r2 ON r2.id = x2.route_id
                  WHERE x2.order_id = m.order_id AND r2.status = 'APPROVED'
                    AND r2.practice_session_id IS NULL AND x2.status != 'CANCELED'
                  ORDER BY r2.route_date DESC, r2.version DESC LIMIT 1))
           LEFT JOIN routes r ON r.id = s.route_id
           LEFT JOIN drivers d ON d.id = r.driver_id
          WHERE m.delivery_date >= ?
            AND o.archived_at IS NULL
            /* THE LATEST SNAPSHOT PER ORDER IS WHAT THE CUSTOMER CURRENTLY BELIEVES.
               Sending an update writes a new one, so the comparison below is always
               against the most recent thing they were actually told, not against
               Friday's original message for ever.

               That is what makes repeated replans converge: after an update is
               sent, the next replan is judged against the NEW range, so a stop that
               settles back inside it raises nothing, and a stop that moves out
               again correctly raises one card. PER ORDER, not per stop id (owner C1): the
               stop id changes when the delivery changes driver, and the customer's belief
               does not. */
            AND m.sent_at = (
              SELECT MAX(m2.sent_at) FROM customer_message_snapshots m2
               WHERE m2.order_id = m.order_id)
          ORDER BY m.sent_at`
      ).bind(today).all())
  };
  const cfg = await commsSettings(db);

  /* ARCHIVED AND PRE-CUTOVER WORK IS NOT WAITING FOR A REPLY (5.0H.37).

     This query had no archive filter at all, which is why an order the owner
     had quarantined months ago still appeared on the front screen every morning
     asking to be acknowledged. Two hundred and fifty of them did. The customer
     was never owed a text; the row was simply still in the table.

     An order that has been archived, or that was handled before the app went
     live, owes nobody a message. */
  const { results: unacked = [] } = await pre.unacked;
  let ackPolicy = null;
  /* The lines of the orders whose confirmation names what they ordered, read once. */
  /* EVERY confirmation names the package (owner 2026-10-12), so every unacknowledged order's lines are read, once. */
  const itemsByOrder = unacked.length ? await prefetchItems(db, unacked.map((o) => o.id)) : null;

  for (const o0 of unacked) {
    /* NO PLAIN THANK-YOU FOR AN ORDER WITH NO PACKAGE (intake-no-package-1). Lyle gets one NO_PACKAGE card
       that asks what the customer wants; the acknowledgment comes back once the order has a package. */
    if (hasNoPackage(o0)) continue;
    /* WHAT THIS ORDER'S CONFIRMATION SAYS ABOUT THE DRIVE (ack-context.mjs): null = the plain one. */
    let ackCtx = null;
    /* An address with no town or ZIP is asked about even when the map called it LOCAL (intake-hardening-1). */
    if ((o0.distance_state && o0.distance_state !== 'LOCAL') || addressNeedsTown(o0.address)) {
      if (String(o0.distance_state).toUpperCase() === 'AWAITING_DISTANCE_FEE_APPROVAL' && !ackPolicy) {
        ackPolicy = await readPolicy(db).catch(() => null);
      }
      ackCtx = await ackContext(db, o0, { livePolicy: ackPolicy, itemsByOrder }).catch(() => null);
      if (ackCtx && ackCtx.kind === 'HOLD') continue;
    }
    const o = { ...o0, ...(ackCtx ? { ack_ctx: ackCtx } : {}),
      ack_package_words: ackCtx && ackCtx.package_words !== undefined ? ackCtx.package_words : packageWordsOf(itemsByOrder && itemsByOrder.get(o0.id) && itemsByOrder.get(o0.id).length ? itemsByOrder.get(o0.id) : [{ package: o0.package, quantity: 1 }]) };
    const age = hoursSince(o.created_at);
    const phoneDigits = String(o.phone || '').replace(/\D/g, '');
    const reachable = phoneDigits.length >= 10;
    /* MR. + LAST NAME OR NO DRAFT (owner rule 2026-09-25). A name HSF cannot address properly is
       a card that says so, not a text that guesses. */
    const named = customerSalutation(o.customer_name, { title: o.title }).ok;
    const drafted = reachable && named;
    due.push({
      kind: 'ACKNOWLEDGMENT', type: ACK_SENT, order_id: o.id,
      customer_first_name: customerFirst(o.customer_name), customer_name: o.customer_name,
      /* The recorded title travels with the row (customer-messaging-1): the shared queue greets from it. */
      customer_title: o.title || null, created_at: o.created_at || null,
      phone: o.phone || null,
      phone_ok: reachable,
      package: o.package || null,
      service: o.service || null,
      /* The requested date is shown as CONTEXT for the person reading the card.
         It is deliberately not in the message: an acknowledgment confirms
         receipt and schedules nothing. */
      delivery_date: o.planned_date || o.requested_date || null,
      /* No day on the order (intake-hardening-1): this confirmation asks which day works, and the order then waits in the
         waiting box (DAY) until a day is set. */
      no_day: !(o.planned_date || o.requested_date),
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
      how_it_is_sent: 'HSF does not send this by itself. Lyle sends it from Quo, ' +
        'then taps I SENT THIS TEXT (SEND WITH QUO records it for him).',
      action_label: drafted ? 'I SENT THIS TEXT' : null,
      blocked_reason: !reachable ? 'PHONE NEEDED' : (named ? null : LAST_NAME_NEEDED_WORDS),
      last_name_needed: !named,
      needs_review: !named,
      review_reason: named ? null : LAST_NAME_WORDS_WHY,
      variants: drafted ? acknowledgmentVariants(o, actor) : [],
      suggested_text: drafted ? acknowledgmentText(o, { actor }) : null,
      /* A confirmation that also carries the long-distance fee, or asks for the address (null for a plain one).
         I SENT THIS TEXT on a fee confirmation records the fee as texted; the separate fee card is folded in. */
      /* Only when the confirmation can actually be drafted (a number to text and a name to address): otherwise the fee card is
         not folded away, so the fee is never left with nobody able to send it. */
      ack_fee: drafted ? ackFeeSummary(ackCtx) : null
    });
  }

  /* THE MESSAGE COMES FROM THE APPROVED ROUTE, NOT THE ORDER FORM (5.0H.67).
     So this now selects the things the plan actually decided — who is driving,
     the frozen arrival, the route version — instead of only the customer row.

     PRACTICE AND NON-PRODUCTION ROUTES ARE EXCLUDED. A rehearsal must never
     put a real customer on a list of people owed a text. */
  const { results: tomorrowStops = [] } = await pre.tomorrowStops;

  /* GEORGIA TIME, NOT THE WORKER'S (5.0H.79G). The Worker clock is UTC, so this
     read four hours fast and called Friday evening's texts overdue-until-morning.
     An unreadable clock reads as "not late": the card still shows either way,
     and wrongly telling Lyle to wait until morning is the worse mistake. */
  const nowHHMM = businessHHMM() || '00:00';
  /* Late enough that texting a customer would be rude rather than helpful. The
     obligation does NOT disappear — it stays on the list until someone handles
     it — but the advice changes from "send it" to "send it in the morning".
     Nagging someone into a 10pm text to a stranger is bad advice. */
  const TOO_LATE = '21:15';

  /* WHAT EACH CUSTOMER IS GETTING AND WHAT THEY OWE (day-before-style-1). The lines of every order on tomorrow's
     routes, read once, and the figure the DRIVER collects: the stop's frozen amount (price-truth.mjs keeps it equal to
     the wood plus any accepted long-distance fee), or, for a stop frozen without one, the same rule from the order. */
  const stopItems = tomorrowStops.length ? await prefetchItems(db, tomorrowStops.map((o) => o.id)) : new Map();
  const linesOf = (o) => {
    const it = stopItems.get(o.id);
    return it && it.length ? it : [{ package: o.package, quantity: 1, custom_pieces: o.custom_pieces }];
  };
  const totalOf = (o) => {
    const f = o.finalized_amount_cents;
    if (f !== null && f !== undefined && f !== '' && Number.isFinite(Number(f))) return Number(f);
    return customerAmountFor(o).customer_amount_cents;
  };

  /* ONE ORDER IN TWO TRUCKLOADS IS ONE TEXT (split-trips.mjs). The halves are found only when each names the other;
     a half whose partner is not on tomorrow's routes is read from the orders table, so it is still recognised. */
  const byId = new Map(tomorrowStops.map((o) => [o.id, o]));
  const outsideIds = [...new Set(tomorrowStops.flatMap((o) => mentionedOrderIds(o)).filter((id) => !byId.has(id)))];
  const outside = new Map();
  if (outsideIds.length) {
    try {
      const { results = [] } = await db.prepare(
        `SELECT id, amount_override_cents, amount_override_reason FROM orders
          WHERE id IN (${outsideIds.map(() => '?').join(',')})`).bind(...outsideIds).all();
      for (const r of results) outside.set(r.id, r);
    } catch { /* unreadable: a half whose partner cannot be read is held for a person below */ }
  }
  const partnerOf = new Map();
  for (const o of tomorrowStops) {
    for (const id of mentionedOrderIds(o)) {
      const other = byId.get(id) || outside.get(id);
      if (other && arePartners(o, other)) { partnerOf.set(o.id, { partner: other, inBatch: byId.has(id) }); break; }
    }
  }
  const rangeOf = (o) => promiseWindow({ plannedArrivalMin: o.planned_arrival_min,
    plannedDepartureMin: o.planned_departure_min, commitmentText: o.time_commitment || null });
  /* Both halves tomorrow, with the same driver, each with an honest window: one text, on the paying half's card. */
  const pairedTogether = (o) => {
    const sp = partnerOf.get(o.id);
    if (!sp || !sp.inBatch) return false;
    const p = sp.partner;
    return !!o.driver_id && o.driver_id === p.driver_id && o.route_date === p.route_date &&
      !rangeOf(o).needs_review && !rangeOf(p).needs_review;
  };
  const SPLIT_WHY = 'This order is delivered in two trips, and the other trip is not on tomorrow\u2019s approved routes ' +
    'with the same driver, so HSF will not guess what to tell them about the trips or the total. Write this text by hand.';

  /* ONE ORDER IN TRIPS BY ONE DRIVER (order-split-trips-1, release-c-1). The planner's own split gives the order one
     stop per trip (visit_count > 1); the customer gets ONE text on the first trip's card, in the same words as a
     hand-split pair: "in 2 trips", one window from the first trip's start to the last trip's end, the whole total
     "paid on the last trip". */
  const tripsOf = new Map();
  for (const o of tomorrowStops) {
    if (!(Number(o.visit_count) > 1)) continue;
    if (!tripsOf.has(o.id)) tripsOf.set(o.id, []);
    tripsOf.get(o.id).push(o);
  }
  for (const t of tripsOf.values()) t.sort((a, b) => (Number(a.visit_index) || 0) - (Number(b.visit_index) || 0));

  for (const o of tomorrowStops) {
    const trips = tripsOf.get(o.id) || null;
    if (trips && trips[0] !== o) continue;
    const split = trips ? null : (partnerOf.get(o.id) || null);
    const together = split ? pairedTogether(o) : false;
    /* The $0 first trip is told inside the paying trip's text. */
    if (together && isZeroTrip(o)) continue;
    const companion = together ? split.partner : null;

    const overdue = nowHHMM > cfg.day_before_send_by;
    const tooLate = nowHHMM > TOO_LATE;

    /* THE RANGE, OR AN HONEST REFUSAL. A stop with no frozen arrival, or one
       whose approved arrival breaks the window this customer was promised, does
       not get a reassuring text — it gets a card saying a person has to look. */
    /* THE PROMISE LIVES ON THE ORDER. `route_stops` has the frozen arrival; the
       hard window a customer was given is a property of what they ordered. */
    const commitment = o.time_commitment || null;
    /* AN ORDER THE OPERATOR SPLIT ACROSS DRIVERS (split-order-1): one text for every part, naming every driver. */
    const splitParts = !!(trips && trips.some((t) => Number(t.visit_split) === 1));
    /* Each trip's range; the customer's own promise is kept by the trip carrying the first portion, and by every
       part of a split (each is its own truck). */
    const tripRanges = trips ? trips.map((t) => promiseWindow({ plannedArrivalMin: t.planned_arrival_min,
      plannedDepartureMin: t.planned_departure_min,
      commitmentText: (splitParts || Number(t.visit_key) === 1) ? commitment : null })) : null;
    const own = tripRanges ? (tripRanges.find((r) => r.needs_review) || tripRanges[0]) : rangeOf(o);
    /* A text about trips gives ONE window that holds every load: the earliest start to the latest end. One window,
       so the words the send reads back (sent-window.mjs) are never two different promises. */
    const range = (tripRanges && !own.needs_review) ? {
      ...own, start: Math.min(...tripRanges.map((r) => r.start)), end: Math.max(...tripRanges.map((r) => r.end)),
      basis: 'TRIPS' }
      : companion ? (() => {
        const other = rangeOf(companion);
        return { ...own, start: Math.min(own.start, other.start), end: Math.max(own.end, other.end),
          basis: 'TWO_TRIPS', companion_range: { start: other.start, end: other.end } };
      })() : own;
    const tripCount = trips ? trips.length : (companion || split ? 2 : 1);
    const when = whenWords(o.route_date, today);
    const driverFirst = firstName(o.driver_name);
    const phoneDigits = String(o.phone || '').replace(/\D/g, '');
    const reachable = phoneDigits.length >= 10;
    const named = customerSalutation(o.customer_name, { title: o.title }).ok;
    /* A half of a two-trip order that cannot be told together with its other half is a person's job. */
    const splitAlone = !!split && !together;
    /* A card that cannot be sent truthfully for ANY of these reasons is one piece of work for a person. */
    const needsReview = range.needs_review || !named || splitAlone;
    const reviewWhy = !named ? LAST_NAME_WORDS_WHY : (splitAlone ? SPLIT_WHY : range.why);

    const lines = companion ? linesOf(companion).concat(linesOf(o)) : linesOf(o);
    const fill = isFillMySpace(o, lines) || (companion ? isFillMySpace(companion, lines) : false);
    const what = dayBeforeWhat(lines, { fillMySpace: fill });
    /* The trips' total is the paying (last) trip's figure; the earlier trips are frozen at $0. A split's total is the
       paying part's, whichever part that is. */
    const payer = splitParts ? (trips.find((t) => Number(t.visit_final) === 1) || trips[trips.length - 1]) : null;
    const total = payer ? totalOf(payer) : (trips ? totalOf(trips[trips.length - 1]) : totalOf(o));
    const crewFirst = splitParts ? [...new Set(trips.map((t) => firstName(t.driver_name)).filter(Boolean))] : null;

    due.push({
      kind: 'DAY_BEFORE', type: DAY_BEFORE_SENT, order_id: o.id,
      route_stop_id: o.route_stop_id,
      customer_first_name: customerFirst(o.customer_name), customer_name: o.customer_name,
      customer_title: o.title || null,
      phone: o.phone || null, phone_ok: reachable,
      delivery_date: o.route_date, window: windowPhrase(o) || null,
      /* The approved authority this draft was built from, carried so the send
         can be snapshotted and later changes can be judged against it. */
      route_id: o.route_id, route_version: o.route_version,
      driver_id: o.driver_id || null, driver_name: o.driver_name || null,
      driver_first_name: driverFirst,
      /* split-order-1: every driver of a split order, and who collects; null for every other order. */
      split_driver_names: splitParts ? [...new Set(trips.map((t) => t.driver_name).filter(Boolean))] : null,
      split_collector_name: payer ? payer.driver_name || null : null,
      planned_arrival_min: o.planned_arrival_min === null ||
                           o.planned_arrival_min === undefined
        ? null : Number(o.planned_arrival_min),
      commitment,
      range_start_min: range.start, range_end_min: range.end,
      range_basis: range.basis,
      /* Which policy produced the range, and the customer's own window it came from, so the card
         can say "their window 8 to 4, promised 8 to 2" instead of a bare range. */
      range_policy: range.policy || null,
      customer_window_start_min: range.customer_window ? range.customer_window.start : null,
      customer_window_end_min: range.customer_window ? range.customer_window.end : null,
      /* What the text says they are getting and what they owe (day-before-style-1). */
      package_words: what.fill ? 'Fill My Space' : (what.words || null),
      total_cents: what.fill ? null : (total === null || total === undefined ? null : total),
      /* A TWO-TRIP ORDER: the other half, told in this same text and recorded with it. */
      trips: tripCount,
      companion_order_id: companion ? companion.id : null,
      companion_route_stop_id: companion ? companion.route_stop_id : null,
      split_alone: splitAlone,
      needs_review: needsReview,
      last_name_needed: !named,
      review_reason: needsReview ? reviewWhy : null,
      due_status: overdue ? 'OVERDUE' : 'DUE TODAY',
      send_by: cfg.day_before_send_by,
      too_late_to_send: tooLate,
      action_label: reachable && !needsReview ? 'I SENT THIS TEXT' : null,
      blocked_reason: !reachable ? 'PHONE NEEDED'
        : (!named ? LAST_NAME_NEEDED_WORDS
          : (splitAlone ? 'TWO TRIPS: WRITE THIS TEXT BY HAND'
            : (range.needs_review ? 'TIMING NEEDS REVIEW' : null))),
      recommended_action: needsReview
        ? reviewWhy
        : (tooLate
          ? 'OVERDUE: send or update first thing tomorrow morning, unless this customer is already expecting a late message.'
          : (overdue ? 'Send this now. It is past ' + twelveHourClock(cfg.day_before_send_by) + '.'
                     : 'Send before ' + twelveHourClock(cfg.day_before_send_by) + '.')),
      /* NO TEXT AT ALL WHEN THE TIMING CANNOT BE STATED TRUTHFULLY. An empty
         draft is better than a confident wrong one; the card says what to fix. */
      /* The trips of a planner-split order, in the order the driver reaches them. */
      trip_ranges: tripRanges ? tripRanges.map((r, i) => ({ route_stop_id: trips[i].route_stop_id,
        trip: i + 1, range_start_min: r.start, range_end_min: r.end })) : null,
      suggested_text: needsReview ? null : dayBeforeRouteText({
        customerName: o.customer_name, customerTitle: o.title,
        driverFirstName: o.driver_name ? driverFirst : null, when,
        rangeStart: range.start, rangeEnd: range.end, actor,
        gap: tripRanges ? null : appointmentGap({ commitmentText: commitment, rangeStart: range.start,
                              rangeEnd: range.end, notes: o.notes }),
        what: what.words, fillMySpace: what.fill, totalCents: total, tripCount: tripCount > 1 && (trips || companion) ? tripCount : 1,
        driverFirstNames: crewFirst, collectorFirstName: payer ? firstName(payer.driver_name) : null
      })
    });
  }

  /* ---- WHEN THE PLAN CHANGED AFTER SOMEBODY WAS ALREADY TOLD (5.0H.67) ----

     The Friday message names a driver and gives a clock range, so a replan can
     make it untrue. This is where that becomes ONE piece of work for a person,
     and — just as importantly — where it does NOT.

     THE OPTIMIZER MOVES STOPS ON EVERY REPLAN. A second text because a delivery
     slid eleven minutes inside the window the customer already has is not
     service; it is noise, and it trains them to ignore the message that
     matters. `materialChanges` is the list of things a customer could actually
     act on. */
  const { results: sentDayBefore = [] } = await pre.sentDayBefore;
  /* The lines of the orders that may need an update, read once (only when there are any). */
  const updateItems = sentDayBefore.length ? await prefetchItems(db, sentDayBefore.map((m) => m.order_id)) : new Map();

  for (const m of sentDayBefore) {
    const nowFirst = firstName(m.now_driver_name);
    let changes = materialChanges(
      { driver_id: m.driver_id, driver_first_name: m.driver_first_name,
        delivery_date: m.delivery_date, range_start_min: m.range_start_min,
        range_end_min: m.range_end_min, commitment: m.commitment },
      { driver_id: m.now_driver_id, driver_first_name: nowFirst,
        delivery_date: m.now_delivery_date,
        planned_arrival_min: m.now_planned_arrival_min,
        commitment: m.now_commitment, stop_status: m.now_stop_status,
        order_status: m.now_order_status }
    );
    /* A CANCEL NOTICE THAT HAS GONE OUT IS DONE (owner C1). It states no window, so it writes no snapshot
       to move the baseline; the update event recorded after the last snapshot is what closes the card. */
    if (m.last_update_event_at && Date.parse(m.last_update_event_at) > Date.parse(m.sent_at)) {
      changes = changes.filter((c) => c.what !== 'STOP_CANCELED');
    }
    if (!changes.length) continue;

    const range = promiseWindow({ plannedArrivalMin: m.now_planned_arrival_min,
                                  plannedDepartureMin: m.now_planned_departure_min,
                                  commitmentText: m.now_commitment });
    const when = whenWords(m.now_delivery_date || m.delivery_date, today);
    const phoneDigits = String(m.phone || '').replace(/\D/g, '');
    const reachable = phoneDigits.length >= 10;
    /* A CANCELLED STOP GETS ITS OWN WORDING AND NO TIME; a moved day gets the new day first. */
    const kind = updateKind(changes);
    const canceled = kind === 'CANCEL';
    const named = customerSalutation(m.customer_name, { title: m.customer_title }).ok;
    /* A cancel notice states no time, so a missing range is not a reason to hold it back. */
    const timingOk = canceled || !range.needs_review;

    due.push({
      kind: 'DAY_BEFORE_UPDATE', type: DAY_BEFORE_UPDATE_SENT,
      /* Where the delivery is NOW; the told stop may be gone. */
      order_id: m.order_id, route_stop_id: m.now_route_stop_id || m.route_stop_id,
      update_kind: kind,
      customer_first_name: customerFirst(m.customer_name), customer_name: m.customer_name,
      customer_title: m.customer_title || null,
      phone: m.phone || null, phone_ok: reachable,
      delivery_date: m.now_delivery_date || m.delivery_date,
      driver_first_name: nowFirst,
      /* WHAT CHANGED, in words, so nobody has to compare two screens. */
      changes,
      change_summary: changes.map((c) => c.says).join(' '),
      told_range_start_min: m.range_start_min, told_range_end_min: m.range_end_min,
      told_driver_first_name: m.driver_first_name,
      range_start_min: canceled ? null : range.start, range_end_min: canceled ? null : range.end,
      needs_review: !timingOk || !named,
      last_name_needed: !named,
      review_reason: !named ? LAST_NAME_WORDS_WHY : (!timingOk ? range.why : null),
      due_status: 'DUE NOW',
      action_label: reachable && timingOk && named ? 'I SENT THIS TEXT' : null,
      blocked_reason: !reachable ? 'PHONE NEEDED'
        : (!named ? LAST_NAME_NEEDED_WORDS
          : (!timingOk ? 'TIMING NEEDS REVIEW' : null)),
      recommended_action: canceled
        ? 'This delivery is off the route and they are still expecting it. Send the text, or call them.'
        : (!named ? LAST_NAME_WORDS_WHY : range.needs_review ? range.why
          : 'They were told ' + (m.driver_first_name || 'a driver') +
            ', between ' + clockWords(m.range_start_min) + ' and ' +
            clockWords(m.range_end_min) + '. Send the update.'),
      suggested_text: !timingOk || !named ? null : dayBeforeUpdateText({
        customerName: m.customer_name, customerTitle: m.customer_title,
        driverFirstName: m.now_driver_name ? nowFirst : (m.driver_first_name || null), when,
        rangeStart: range.start, rangeEnd: range.end, actor, kind,
        /* What they are getting, as the first text said it. Half of a two-trip order is said as "your delivery":
           its own lines are only part of what they ordered. */
        what: mentionedOrderIds({ id: m.order_id, amount_override_reason: m.order_override_reason }).length ? null
          : dayBeforeWhat(updateItems.get(m.order_id) && updateItems.get(m.order_id).length ? updateItems.get(m.order_id)
              : [{ package: m.order_package, quantity: 1, custom_pieces: m.order_custom_pieces }],
            { fillMySpace: String(m.order_fill_mode || '').toUpperCase() === 'FILL_SPACE' }).words
      })
    });
  }

  const rank = { OVERDUE: 0, 'DUE NOW': 1, 'DUE TODAY': 2 };
  due.sort((a, b) => (rank[a.due_status] ?? 9) - (rank[b.due_status] ?? 9));
  return due;
}
