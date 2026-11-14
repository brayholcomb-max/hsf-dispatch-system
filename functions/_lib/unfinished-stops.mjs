/* A CUSTOMER WHO WAS ARRIVED AT AND NEVER FINISHED (5.0H.59, Phase 1).

   WHAT HAPPENED ON SATURDAY 5 SEPTEMBER 2026, read out of production
   afterwards and not invented for this file:

     08:39  the truck was loaded
     08:58  the driver left the barn
     09:03  an ETA went to the first customer
     09:04  he started driving
     09:34  he PARKED at the first customer
     11:56  he loaded a SECOND load at the barn
     12:24  an ETA went to the second customer
     12:58  he started driving, and PARKED at the second customer
     14:38  his phone's last report — sitting on the FIRST customer's card

   He did the whole day. Both customers were driven to and parked at, with a
   barn reload in between, which is exactly the plan that was sent. And in the
   database both stops are still PENDING, there is no DELIVERED, no PAYMENT and
   no COMPLETE on either, no payment row, and $885 of booked work is recorded
   as having happened to nobody.

   THE APP'S DIAGNOSIS OF THIS WAS WRONG, and that is the defect. TODAY said
   "Running behind — 320 minutes", because the only question the day knew how
   to ask was "how does the projection compare to the plan". A number that says
   LATE sends the owner to ask why somebody is slow. The true sentence is that
   two deliveries were made and neither was written down, and the question is
   whether the customers paid.

   SO THERE IS A SECOND KIND OF TRUTH ABOUT A STOP, and it is not about time:

     WORKING       arrived recently, still going. An ordinary delivery.
     LEFT_OPEN     arrived, nothing since, and the driver has since worked a
                   LATER customer. He has moved on and left this one unwritten.
     STALLED       arrived, nothing since, and long enough that somebody should
                   look — no later customer to prove he moved on.
     DAY_ENDED     the delivery date has passed and the stop is still open.
                   What was actually delivered and what was paid are both
                   unanswered, and only the driver and the customer can say.

   WHAT PARKED PROVES, AND WHAT IT DOES NOT (corrected in 5.0H.60).

   A PARKED event is the driver's phone saying he reached that address. It is
   real evidence and it is worth a lot: it shows he followed the sent route,
   in order, including the barn reload. It proves nothing whatsoever about
   whether wood came off the truck, whether anybody was home, or whether a
   penny changed hands.

   An earlier version of this file said the wood "almost certainly went". That
   was an inference wearing the clothes of a finding, and a screen that reasons
   like that will eventually reason wrongly about somebody's money. Every
   sentence below now reports what is EVIDENCED and names what is UNANSWERED,
   and the action is always to ask the driver rather than to conclude. */

import { businessToday } from './business-date.mjs';
import { classifyStop, needsAttention } from './stop-outcome.mjs';

/* Events that mean somebody was physically at the customer. ETA_SENT and
   STARTED_DRIVING are on the way there and are deliberately NOT in this list:
   a driver who texted an ETA and then had the day fall apart has not arrived,
   and reporting him as having left a customer open would be a lie. */
export const ARRIVAL_EVENTS = ['ARRIVED', 'PARKED'];

/* Events that mean the delivery itself is finished, whatever the stop status
   column happens to say. */
export const FINISHING_EVENTS = ['COMPLETE', 'DELIVERED'];

/* Events that are the record of an order being called off rather than of work
   at somebody's house. Kept identical to worked.mjs on purpose. */
export const NON_WORK_EVENTS = ['CANCELLATION', 'ORDER_CHANGE'];

/* How long after arriving, with nothing since, a stop stops looking like an
   ordinary delivery in progress. A stacked Junior is about an hour of work, so
   this is deliberately generous: the point is to catch a day that has gone
   unrecorded, not to nag a driver who is stacking wood. */
export const STALLED_AFTER_MINUTES = 150;

export const UNFINISHED_STATES = ['WORKING', 'LEFT_OPEN', 'STALLED', 'DAY_ENDED'];

const minutesBetween = (aIso, bMs) => {
  const a = Date.parse(aIso);
  if (!isFinite(a)) return null;
  return Math.round((bMs - a) / 60000);
};

/* EVERY STOP ON A DAY THAT WAS ARRIVED AT AND NOT FINISHED.

   One query for the stops and one for their events, because HSF does dozens of
   deliveries a Saturday and a per-stop round trip would be a per-stop round
   trip for ever. */
export async function unfinishedStops(db, { date, now = Date.now(), lookBackDays = 21 } = {}) {
  const day = String(date || businessToday(now));

  /* A WINDOW, NOT A DAY. Conrad's Saturday was still unrecorded the following
     morning, and a screen that only ever looks at the selected date would have
     forgotten it the moment the clock rolled — which is precisely when the
     money is most likely to be lost. It keeps asking until somebody answers,
     and it stops at three weeks because beyond that it is an accounting job
     rather than a thing to do today. */
  const from = new Date(Date.parse(day + 'T12:00:00Z') - lookBackDays * 86400000)
    .toISOString().slice(0, 10);

  const { results: stops = [] } = await db.prepare(
    `SELECT s.id AS stop_id, s.route_id, s.order_id, s.status, s.stop_sequence,
            r.driver_id, r.route_date, r.version AS route_version,
            d.display_name AS driver_name,
            o.customer_name,
            COALESCE(o.amount_override_cents, o.amount_due_cents, 0) AS due_cents,
            (SELECT COALESCE(SUM(p.verified_amount_cents), 0)
               FROM payment_status p WHERE p.route_stop_id = s.id) AS paid_cents
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date BETWEEN ? AND ?
        AND r.status != 'CANCELED'
        AND r.practice_session_id IS NULL
        AND (r.data_mode IS NULL OR r.data_mode = 'PRODUCTION')
        AND s.status NOT IN ('COMPLETE', 'CANCELED')
        AND o.order_status NOT IN ('CANCELED', 'VOID')
        AND o.archived_at IS NULL
        -- Recorded by hand afterwards (RECORD DELIVERY): what was delivered and paid is answered.
        AND NOT EXISTS (SELECT 1 FROM past_deliveries pd WHERE pd.order_id = s.order_id)
      ORDER BY r.route_date, r.driver_id, s.stop_sequence`
  ).bind(from, day).all();

  if (!stops.length) return [];

  const ids = stops.map((s) => s.stop_id);
  const placeholders = ids.map(() => '?').join(',');
  const { results: events = [] } = await db.prepare(
    `SELECT route_stop_id, event_type, event_payload_json,
            client_created_at, server_received_at
       FROM completion_events
      WHERE route_stop_id IN (${placeholders})
      ORDER BY server_received_at`
  ).bind(...ids).all();

  const byStop = new Map();
  for (const e of events) {
    if (!byStop.has(e.route_stop_id)) byStop.set(e.route_stop_id, []);
    byStop.get(e.route_stop_id).push(e);
  }
  /* THE AFTER PHOTO THAT REACHED HSF ON ITS OWN (price-photo-1), and THE DRIVER WHO TRIED TO FINISH HIS DAY
     (driver-close-1): read once each, for the office's "Driver says delivered" (stop-settle.mjs officeCompleteCheck
     is the same rule, asked per stop when the button is pressed). */
  const photoStops = new Set();
  try {
    const { results: ph = [] } = await db.prepare(
      `SELECT DISTINCT route_stop_id FROM photo_assets WHERE route_stop_id IN (${placeholders})`).bind(...ids).all();
    for (const p of ph) photoStops.add(p.route_stop_id);
  } catch (e) { /* no photo table on a very old database: the PHOTO event alone decides */ }
  const refusedAt = new Map();
  try {
    const routeIds = [...new Set(stops.map((s) => s.route_id))];
    const { results: rf = [] } = await db.prepare(
      `SELECT entity_id, MAX(created_at) AS at FROM audit_log
        WHERE action = 'DAY_CLOSE_REFUSED' AND entity_type = 'route'
          AND entity_id IN (${routeIds.map(() => '?').join(',')}) GROUP BY entity_id`).bind(...routeIds).all();
    for (const r of rf) refusedAt.set(r.entity_id, r.at);
  } catch (e) { /* the card still shows once the stop is no longer WORKING */ }

  /* THE LAST MOMENT ANY WORK HAPPENED ANYWHERE ON EACH DRIVER'S DAY. This is
     what tells LEFT_OPEN from STALLED: a driver who parked at customer one and
     then parked at customer two has demonstrably moved on. */
  const dayKey = (s) => s.driver_id + '|' + s.route_date;
  const lastSeqWorkedByDriver = new Map();
  for (const s of stops) {
    for (const e of (byStop.get(s.stop_id) || [])) {
      if (NON_WORK_EVENTS.indexOf(e.event_type) !== -1) continue;
      const k = dayKey(s);
      const seq = Number(s.stop_sequence) || 0;
      if ((lastSeqWorkedByDriver.get(k) || 0) < seq) lastSeqWorkedByDriver.set(k, seq);
    }
  }

  const today = businessToday(now);
  const out = [];

  for (const s of stops) {
    const mine = byStop.get(s.stop_id) || [];
    const arrival = mine.filter((e) => ARRIVAL_EVENTS.indexOf(e.event_type) !== -1);
    if (!arrival.length) continue;                     // never got there; not this problem

    /* 5.0H.61 — THIS USED TO DROP THE STOP THE MOMENT A DELIVERED EVENT
       EXISTED, because DELIVERED was in FINISHING_EVENTS and nothing ever
       emitted one, so the branch was dead code that looked harmless.

       It is not harmless now. The Driver app records DELIVERED as soon as the
       wood is truthfully down, which is exactly the point — and under the old
       rule a stop whose wood had arrived but whose payment and closeout were
       still missing would vanish from Harlan's list at the moment it became
       most worth asking about. A finished DELIVERY is not a finished STOP. */

    /* DID HE SAY HE WAS MOVING ON? (5.0H.60, Phase 2)

       Since this pass a driver cannot silently open another customer: the app
       asks, and if he says he could not finish, that answer is an EXCEPTION
       event with a reason. A stop he DECLARED he was leaving is a different
       thing from one he simply walked away from — the first is a driver doing
       the right thing with a bad customer, the second is the failure this
       whole file exists to catch. Both need Harlan; only one is anybody's
       fault. */
    const declared = mine.some((e) => e.event_type === 'EXCEPTION');

    const arrivedAt = arrival[0].server_received_at;
    const lastHere = mine[mine.length - 1].server_received_at;
    const sinceArrival = minutesBetween(arrivedAt, now);
    const sinceAnything = minutesBetween(lastHere, now);

    /* Did this driver work a LATER customer after leaving this one? That is the
       difference between "he is still there" and "he moved on and left it". */
    const latestSeqWorked = lastSeqWorkedByDriver.get(dayKey(s)) || 0;
    const movedOn = latestSeqWorked > (Number(s.stop_sequence) || 0);

    const dayIsPast = String(s.route_date) < today;

    /* THE OUTCOME, from the shared classifier, so the Operator screens and
       this list can never disagree about what happened at a customer. */
    const outcome = classifyStop({
      stop: { status: s.status, stop_sequence: s.stop_sequence },
      events: mine, movedOn, dayIsPast
    });
    if (outcome.state === 'COMPLETE') continue;        // genuinely finished
    if (!needsAttention(outcome.state) && outcome.state !== 'PARKED_IN_PROGRESS') continue;

    /* The older time-shaped state is kept because the wording downstream reads
       it, and because "he has been there four hours" is a different and still
       useful fact from "nothing was recorded". */
    let state;
    if (dayIsPast) state = 'DAY_ENDED';
    else if (movedOn) state = 'LEFT_OPEN';
    else if (sinceAnything !== null && sinceAnything >= STALLED_AFTER_MINUTES) state = 'STALLED';
    else state = 'WORKING';

    const owed = Math.max(0, Number(s.due_cents || 0) - Number(s.paid_cents || 0));
    const photoRecorded = mine.some((e) => e.event_type === 'PHOTO') || photoStops.has(s.stop_id);

    out.push({
      stop_id: s.stop_id, route_id: s.route_id, order_id: s.order_id,
      driver_id: s.driver_id, driver_name: s.driver_name || 'The driver',
      customer_name: s.customer_name, stop_sequence: s.stop_sequence,
      route_date: s.route_date, route_version: s.route_version,
      state,
      /* THE OUTCOME STATE (5.0H.61): what is actually known about the wood and
         the money, as opposed to how long he has been standing there. */
      outcome: outcome.state,
      outcome_words: outcome.words,
      outcome_action: outcome.action,
      delivery_recorded: outcome.delivery_recorded,
      payment_event_recorded: outcome.payment_recorded,
      moved_on_reason: outcome.moved_on_reason,
      /* True when the driver told us he was moving on, rather than us noticing
         afterwards that he had. */
      driver_said_so: declared || outcome.driver_said_so,
      arrived_at: arrivedAt,
      last_event_at: lastHere,
      last_event_type: mine[mine.length - 1].event_type,
      minutes_since_arrival: sinceArrival,
      minutes_since_anything: sinceAnything,
      events: mine.map((e) => e.event_type),
      moved_on_to_a_later_customer: movedOn,
      /* THE PART THAT COSTS MONEY. A delivery nobody wrote down is a delivery
         nobody billed for. */
      due_cents: Number(s.due_cents || 0),
      paid_cents: Number(s.paid_cents || 0),
      unrecorded_cents: owed,
      payment_recorded: Number(s.paid_cents || 0) > 0,
      /* "DRIVER SAYS DELIVERED" (driver-close-1): HSF holds the delivery, the payment and the after photo, and only the
         finish is missing. The office may take the driver's word for that last step; for anything less it may not. */
      photo_recorded: photoRecorded,
      office_complete_ok: outcome.state === 'PAYMENT_RECORDED_CLOSEOUT_OPEN' &&
        mine.some((e) => e.event_type === 'DELIVERED') && photoRecorded,
      /* He tapped FINISH DAY and HSF refused it because of an open stop: shown at once, not after 150 minutes. */
      close_refused_at: refusedAt.get(s.route_id) || null
    });
  }
  return out;
}

/* THE SENTENCE A PERSON READS. Deliberately says what is EVIDENCED and what is
   UNANSWERED, and never guesses which. */
export function saysAbout(u) {
  const money = '$' + (u.unrecorded_cents / 100).toFixed(2);
  const hours = u.minutes_since_arrival === null ? null
    : Math.round(u.minutes_since_arrival / 60 * 10) / 10;
  /* EVERYTHING BUT THE FINISH (driver-close-1, Bowman's and Sawyer's open stops on 11/14). Said first, whatever the day: the
     delivery, the payment and the photo are on HSF, so the one question is whether the driver says he delivered. */
  if (u.office_complete_ok) {
    return {
      headline: u.customer_name + ': delivered and paid, not finished on the phone',
      detail: u.driver_name + ' recorded the delivery, the payment and the after photo' +
        (u.route_date ? ' on ' + u.route_date : '') + ', but the stop was never finished, so ' +
        (u.close_refused_at ? 'HSF refused his FINISH DAY. ' : 'his day cannot close. ') +
        'The money is recorded.',
      action: 'If ' + u.driver_name + ' says he delivered, tap DRIVER SAYS DELIVERED. HSF records it as the office\u2019s, ' +
        'with no time.'
    };
  }

  if (u.state === 'DAY_ENDED') {
    return {
      headline: u.customer_name + ' was never marked delivered',
      detail: u.driver_name + ' reached ' + u.customer_name + ' on ' + u.route_date +
        ' and nothing was recorded after that. Whether the wood was delivered is ' +
        'unanswered. ' +
        (u.payment_recorded ? 'A payment is recorded.' : money + ' is not recorded as paid.'),
      action: 'Ask ' + u.driver_name + ' whether ' + u.customer_name + ' actually got ' +
        'the wood, and how much they paid and by what method. Record only what he ' +
        'confirms, under MORE — Record a manual day.'
    };
  }
  /* 5.0H.61 — THE TWO STATES WHERE SOMETHING IS ACTUALLY KNOWN.

     Before this pass every one of these stops was the same shape of mystery:
     the driver got there and nothing came back. Now the wood and the money
     record themselves as they become true, so a stop can be part-finished — and
     the wording has to say WHICH part, or a screen that knows the wood arrived
     still sends Harlan to ask whether it did. */
  if (u.outcome === 'PAYMENT_RECORDED_CLOSEOUT_OPEN') {
    return {
      headline: u.customer_name + ' is paid and not closed out',
      detail: u.driver_name + ' recorded the delivery and the payment' +
        (hours === null ? '' : ' ' + hours + ' hours ago') +
        ', and never finished the stop on his phone. The money is recorded. ' +
        'The stop is not.',
      action: 'Nothing is at risk. Ask ' + u.driver_name + ' to open ' +
        u.customer_name + ' and finish it, or close it out here.'
    };
  }
  if (u.outcome === 'DELIVERED_CLOSEOUT_OPEN') {
    return {
      headline: u.customer_name + ' got the wood — the payment is unanswered',
      detail: u.driver_name + ' recorded the delivery' +
        (hours === null ? '' : ' ' + hours + ' hours ago') +
        ' and never recorded how they paid. The wood is not in question. ' +
        money + ' is.',
      action: 'Ask ' + u.driver_name + ' how ' + u.customer_name +
        ' paid, then finish the stop on his phone or record the payment here.'
    };
  }
  if (u.state === 'LEFT_OPEN' && u.driver_said_so) {
    /* HE TOLD US. Since 5.0H.60 the app asks before a driver can open another
       customer, so this is a driver doing the right thing with a bad stop —
       and the money is still unbilled, which is why it is still here. */
    return {
      headline: u.driver_name + ' could not finish ' + u.customer_name,
      detail: u.driver_name + ' said he was moving on and gave a reason' +
        (hours === null ? '' : ', ' + hours + ' hours ago') + '. ' +
        'The delivery did not happen and ' + money + ' is not billed.',
      action: 'Decide what to do about ' + u.customer_name + ': send somebody back, ' +
        'move them to another Saturday, or ring them yourself.'
    };
  }
  if (u.state === 'LEFT_OPEN') {
    return {
      headline: u.driver_name + ' moved on with ' + u.customer_name + ' unfinished',
      detail: u.driver_name + ' reached ' + u.customer_name +
        (hours === null ? '' : ' ' + hours + ' hours ago') +
        ' and has since worked a later customer without finishing this one. ' +
        'Whether the delivery happened is unanswered, and ' + money +
        ' is not recorded as paid.',
      action: 'Ring ' + u.driver_name + '. Ask whether ' + u.customer_name +
        ' got the wood and what they paid — then finish it on his phone or record ' +
        'it here. Nobody has billed for it either way.'
    };
  }
  if (u.state === 'STALLED') {
    return {
      headline: u.driver_name + ' has been at ' + u.customer_name + ' a long time',
      detail: 'Reached them' + (hours === null ? '' : ' ' + hours + ' hours ago') +
        ' and nothing has been recorded since. That is either a hard delivery or a ' +
        'phone that stopped being tapped, and the app cannot tell which.',
      action: 'Ring ' + u.driver_name + '.'
    };
  }
  return {
    headline: u.driver_name + ' is at ' + u.customer_name,
    detail: 'Reached them' + (u.minutes_since_arrival === null ? ''
      : ' ' + u.minutes_since_arrival + ' minutes ago') + '. Normal.',
    action: null
  };
}

/* Only the ones a person should be told about. WORKING is an ordinary delivery
   and says nothing. */
export const needsAPerson = (u) => u.state !== 'WORKING' || !!u.close_refused_at;
