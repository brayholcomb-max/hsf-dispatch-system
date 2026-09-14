/* THE FRIDAY TEXT (5.0H.67).

   WHAT THIS REPLACES, and why it was worth replacing.

   The old day-before message said, in full:

     "Hi ZZ, this is High School Firewood. You're still on our route for
      tomorrow. We currently expect afternoon. Your driver will text you again
      with an ETA before heading your way."

   Three things wrong with it, and all three matter to a customer deciding
   whether to be home:

     1. IT NAMED NOBODY. Not the sender, not the driver about to be in their
        driveway. A customer who replies is replying to a company.
     2. ITS TIMING CAME FROM THE ORDER FORM — `time_window` / `time_commitment`,
        which is what the customer ASKED FOR weeks ago, not what HSF actually
        planned. The optimizer had already produced a real projected arrival and
        frozen it at approval, and the message ignored it.
     3. "AFTERNOON" IS NOT AN ANSWER. It is the same thing they told us.

   So this builds the message from the APPROVED ROUTE: the driver who is
   actually assigned, and a range around the arrival the plan actually froze.

   WHY A RANGE AND NOT A TIME. The frozen `planned_arrival_min` is a single
   minute, and it is a projection: traffic, a long driveway, a customer who
   wants to talk. Telling somebody "9:12" would be false precision that HSF
   would then be judged against. A range that is honestly wide is worth more to
   the customer than a number that is precisely wrong.

   NOTHING HERE IS EVER SENT AUTOMATICALLY. It prepares a draft. Lyle or Bray
   reads it, sends it from Messages, and taps I SENT THIS TEXT. */

import { clockWords } from './delivery-window.mjs';
import { parseCommitment } from './commitments.mjs';
import { senderPhrase } from './sender-identity.mjs';

/* THE UNCERTAINTY POLICY, stated once and in one place.

   HSF has no plan-level uncertainty primitive — the optimizer freezes a point
   estimate and nothing models its error — so this is a deliberate, documented,
   conservative policy rather than a derived number.

   ASYMMETRIC ON PURPOSE. A delivery that runs late is the ordinary failure; one
   that arrives before the customer expected is rare and much less costly, and a
   driver early at an empty house helps nobody. So the range opens a little
   before the plan and closes rather further after it.

   Thirty before and sixty after gives a NINETY-MINUTE window, which is the
   wide end of the target and the honest one for a plan built the day before. */
export const EARLY_MINUTES = 30;
/* Fifty-five, not sixty, because both ends are rounded OUTWARD to five-minute
   boundaries and 30 + 60 + rounding produced a ninety-five-minute window — over
   the range this policy promises to stay inside. 30 + 55 + rounding is at most
   ninety, always. */
export const LATE_MINUTES = 55;

/* Rounded outward to five-minute boundaries, because "between 8:42 and 10:12"
   reads like a machine wrote it and invites precision nobody promised. */
const floor5 = (m) => Math.floor(m / 5) * 5;
const ceil5 = (m) => Math.ceil(m / 5) * 5;

const DAY_START = 0, DAY_END = 24 * 60 - 1;

/* THE RANGE A CUSTOMER IS TOLD.

   Returns { start, end, basis, needs_review, why } in minutes from midnight.
   `needs_review` is the honest refusal: it means a truthful clock range could
   not be produced, and the caller must NOT invent one or send a reassuring
   text. */
export function arrivalRange({ plannedArrivalMin, commitmentText = null } = {}) {
  /* NULL IS NOT MIDNIGHT, AND `Number(null)` IS ZERO.
     `planned_arrival_min` is NULL for stops approved before the schedule was
     frozen and for any route the planner could not schedule. Migration 0045
     says in as many words that every reader must treat NULL as "no baseline",
     not as midnight.
     The first version of this guard was `Number.isFinite(Number(plannedArrivalMin))`
     — and `Number(null)` is 0, which is perfectly finite. It cheerfully offered
     a customer "between 12:00 AM and 1:00 AM". The emptiness is checked BEFORE
     the coercion now. */
  const missing = plannedArrivalMin === null || plannedArrivalMin === undefined ||
                  plannedArrivalMin === '';
  const planned = missing ? NaN : Number(plannedArrivalMin);

  if (!Number.isFinite(planned)) {
    return { start: null, end: null, basis: 'NO_PLANNED_ARRIVAL', needs_review: true,
      why: 'The approved route has no planned arrival for this stop, so there is ' +
           'no honest time to give the customer.' };
  }

  let start = floor5(planned - EARLY_MINUTES);
  let end = ceil5(planned + LATE_MINUTES);
  let basis = 'PLANNED_ARRIVAL';

  /* A HARD COMMITMENT OUTRANKS THE POLICY, in both directions.

     If the customer was promised "before 2pm", the message may not offer a
     range that runs to 2:30 — that is HSF quietly moving its own goalposts in
     a text the customer will keep. The range is clipped to what was promised. */
  const commitment = commitmentText ? parseCommitment(commitmentText) : null;
  const earliest = commitment && Number.isFinite(commitment.earliestMinutes)
    ? commitment.earliestMinutes : null;
  const deadline = commitment && Number.isFinite(commitment.deadlineMinutes)
    ? commitment.deadlineMinutes : null;

  if (earliest !== null || deadline !== null) {
    /* THE PLAN ITSELF BREAKS THE PROMISE. Do not paper over this with a
       reassuring text — the customer was told one thing and the route says
       another, and a person has to decide what happens. */
    if ((deadline !== null && planned > deadline) ||
        (earliest !== null && planned < earliest)) {
      return { start: null, end: null, basis: 'PLAN_BREAKS_COMMITMENT', needs_review: true,
        why: 'The approved arrival is outside what this customer was promised (' +
             commitmentText + '). Fix the route or talk to them; do not send a ' +
             'message that implies the promise still holds.',
        planned_arrival_min: planned, commitment: commitmentText };
    }
    if (earliest !== null) start = Math.max(start, earliest);
    if (deadline !== null) end = Math.min(end, deadline);
    basis = 'PLANNED_ARRIVAL_WITHIN_COMMITMENT';
  }

  start = Math.max(DAY_START, start);
  end = Math.min(DAY_END, end);

  /* Clipping can collapse the range to nothing or invert it when a promise is
     narrower than the policy. A one-minute "range" is not a range. */
  if (end <= start) {
    return { start: null, end: null, basis: 'RANGE_COLLAPSED', needs_review: true,
      why: 'The promised window and the planned arrival leave no usable range ' +
           'to give the customer.' };
  }

  return { start, end, basis, needs_review: false,
    planned_arrival_min: planned,
    minutes_wide: end - start,
    commitment: commitmentText || null };
}

/* "tomorrow", or the actual day.

   ONLY EVER "tomorrow" WHEN IT LITERALLY IS. The day-before queue runs on the
   business date in Georgia, and a message sent from a session whose clock has
   rolled — or a card worked late on a Friday night — must not tell somebody
   "tomorrow" about a delivery two days out. */
export function whenWords(deliveryDate, businessTodayDate) {
  const d = String(deliveryDate || '');
  const t = String(businessTodayDate || '');
  if (!d) return null;
  if (t) {
    const next = new Date(Date.parse(t + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
    if (d === next) return 'tomorrow';
    if (d === t) return 'today';
  }
  const dt = new Date(d + 'T12:00:00Z');
  if (isNaN(dt)) return 'on ' + d;
  return 'on ' + dt.toLocaleDateString('en-US',
    { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

/* THE MESSAGE. Built only from things that are true: the customer's name, the
   driver actually assigned on the approved route, the day, and a range the plan
   supports. */
export function dayBeforeRouteText({
  customerFirstName, driverFirstName, when, rangeStart, rangeEnd, actor = null
}) {
  const who = customerFirstName || 'there';
  const driver = driverFirstName || 'your driver';
  /* THE GENERAL TIME TODAY, THE PRECISE ONE TOMORROW (5.0H.79F).

     The owner's instruction: plan every route the day before, give each
     customer a general time now, and tell them a more precise one is coming on
     the day. The range is the frozen planned arrival widened for the
     uncertainty of a whole Saturday, and the new last sentence says plainly
     that this is not the final word — so a customer is never left holding a
     day-before estimate as though it were a promise to the minute. */
  return 'Hi ' + who + ', ' + senderPhrase(actor) + ' Just wanted to let you know that ' +
    driver + ' is scheduled to deliver your firewood ' + (when || 'soon') + '. ' +
    'We currently expect them to arrive between ' + clockWords(rangeStart) +
    ' and ' + clockWords(rangeEnd) + '. ' +
    /* WHO SENDS THE PRECISE TIME (5.0H.83). The day-of ETA is texted from the
       driver's phone just before they head out, signed by the driver. "I'll
       send you" was signed by Lyle and promised a text Lyle does not send.
       And "tomorrow" is only true when the delivery is tomorrow. */
    driver.charAt(0).toUpperCase() + driver.slice(1) + ' will text you a more precise arrival time ' +
    (when === 'tomorrow' ? 'tomorrow' : (when === 'today' ? 'today' : 'that day')) +
    ' before heading your way. ' +
    'If that timing creates any issue, just let me know. Thanks!';
}

/* THE UPDATE, when something the customer was already told is no longer true.
   Deliberately short and it apologises, because HSF changed the plan, not
   them. */
export function dayBeforeUpdateText({
  customerFirstName, driverFirstName, when, rangeStart, rangeEnd, actor = null
}) {
  const who = customerFirstName || 'there';
  const driver = driverFirstName || 'your driver';
  return 'Hi ' + who + ', ' + senderPhrase(actor) + ' Quick update on your delivery ' +
    (when || 'soon') + ': ' + driver + ' is now expected between ' +
    clockWords(rangeStart) + ' and ' + clockWords(rangeEnd) + '. ' +
    'Sorry for the change. Please let me know if that creates any issue.';
}

/* WHAT WOULD MAKE AN ALREADY-SENT MESSAGE UNTRUE (Phase 3).

   `sent` is the structured snapshot of what the customer was actually told —
   never prose parsed back out of the message. `now` is the current approved
   truth. Returns a list of reasons, empty when nothing material changed.

   THE WHOLE POINT IS WHAT IS *NOT* HERE. The optimizer moves stops by a few
   minutes on every replan. A second text for a change the customer cannot even
   detect is not service, it is noise, and it teaches them to ignore the ones
   that matter. */
export function materialChanges(sent, now) {
  if (!sent || !now) return [];
  const out = [];

  if (sent.driver_id && now.driver_id && sent.driver_id !== now.driver_id) {
    out.push({ what: 'DRIVER_CHANGED',
      says: 'A different driver is coming than the one the customer was told about.',
      from: sent.driver_first_name || sent.driver_id, to: now.driver_first_name || now.driver_id });
  }

  if (sent.delivery_date && now.delivery_date && sent.delivery_date !== now.delivery_date) {
    out.push({ what: 'DATE_CHANGED',
      says: 'The delivery day changed after the customer was told.',
      from: sent.delivery_date, to: now.delivery_date });
  }

  /* THE RANGE THE CUSTOMER HOLDS IS THE TEST, not the planned minute. A stop
     that moves twelve minutes inside the window they were given has not
     changed anything they can act on. */
  const planned = Number(now.planned_arrival_min);
  const s = Number(sent.range_start_min), e = Number(sent.range_end_min);
  if (Number.isFinite(planned) && Number.isFinite(s) && Number.isFinite(e)) {
    if (planned < s || planned > e) {
      out.push({ what: 'OUTSIDE_SENT_RANGE',
        says: 'The planned arrival is now outside the window the customer was given.',
        from: clockWords(s) + '–' + clockWords(e), to: clockWords(planned) });
    }
  }

  if ((sent.commitment || null) !== (now.commitment || null)) {
    out.push({ what: 'COMMITMENT_CHANGED',
      says: 'The promised window changed, so the message they have is no longer right.',
      from: sent.commitment || 'none', to: now.commitment || 'none' });
  }

  if (now.stop_status && ['CANCELED', 'REMOVED'].includes(String(now.stop_status).toUpperCase())) {
    out.push({ what: 'STOP_CANCELED',
      says: 'This delivery is no longer on a route and the customer is still expecting it.' });
  }

  return out;
}
