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
import { parseCommitment, commitmentInterval } from './commitments.mjs';
import { senderPhrase, senderIsAPerson } from './sender-identity.mjs';
import { customerSalutation, withoutEmDash } from './customer-name.mjs';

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

/* THE WIDEST HONEST PROMISE (CUSTOMER PROMISE 2, 2026-09-25).

   WHAT CHANGED, AND WHY. `arrivalRange` above gives every customer at most ninety minutes around
   the minute the optimizer froze. Measured on the first real Saturday checked (2026-09-26), every
   customer had given HSF a broad window of their own (8 to 4, 9 to 12, 10 to 1, 8 to 6) and would
   have been texted something like "between 9:45 and 11:10". That is fake precision in the one
   message a customer keeps, and it throws away the slack HSF needs on the day: a stop that takes
   longer, a reload, a truck that holds less, an added order, work moved between drivers. Every
   one of those becomes a second text when the promise is ninety minutes wide.

   THE OWNER'S POLICY, in priority order:
     1. never promise beyond the customer's real availability;
     2. never break a hard promise;
     3. keep the approved plan feasible (the window contains the approved arrival);
     4. leave as much room to adapt as honesty allows;
     5. no fake precision.
   So the day-before promise is the WIDEST window that fits inside what the customer gave us,
   contains the approved arrival, and still lets the delivery FINISH inside their window — capped
   at about six hours, because "some time between 8 and 6" stops being useful to somebody deciding
   whether to be home.

   WHAT IT NEVER DOES. It never invents availability the customer did not give. A customer with no
   stated window, or only a word like "morning", keeps the canonical range above: nothing they told
   us would support a wider claim. And it is never the planner's minute: planner ETA, day-before
   promise and day-of ETA are three different things (the driver texts the precise one on the day).

   SERVICE-CONTAINED. A customer window means arrive after it opens and be FINISHED before it
   closes (the planner, the approval preflight and promise-risk all hold that rule), and the
   promise means the same thing: the approved delivery, start to finish, lies inside it. A customer
   whose own window is six hours or less is promised exactly their window — a one-hour customer
   stays one hour. A first draft narrowed the promise to "arrival by the end minus the service
   time"; on the real 2026-09-19 Saturday that collapsed a 10:45-to-11:45 customer with a
   fifty-five-minute stack into no promise at all, where the plan kept their window perfectly. */
export const PROMISE_MAX_MINUTES = 6 * 60;
/* Where the planned arrival sits in a window that has to be cut down: two hours of room before it
   and four after, because running late is the ordinary failure. */
export const PROMISE_LEAD_MINUTES = 2 * 60;
/* Edges HSF chooses are said on the half hour; edges the customer chose are kept exactly. */
const floorTo = (m, g) => Math.floor(m / g) * g;

export function promiseWindow({ plannedArrivalMin, plannedDepartureMin = null,
                                commitmentText = null } = {}) {
  const has = (v) => !(v === null || v === undefined || v === '');
  const planned = has(plannedArrivalMin) ? Number(plannedArrivalMin) : NaN;
  const departure = has(plannedDepartureMin) ? Number(plannedDepartureMin) : NaN;

  /* ONLY A REAL, HARD WINDOW CAN BE WIDENED INTO. commitmentInterval is the planner's own reader:
     it returns null for no promise, a preference word, or text it cannot read. */
  const iv = commitmentText ? commitmentInterval(commitmentText) : null;
  const canWiden = Number.isFinite(planned) && Number.isFinite(departure) && departure >= planned &&
    iv && Array.isArray(iv.intervals) && iv.intervals.length;
  if (!canWiden) {
    const fallback = arrivalRange({ plannedArrivalMin, commitmentText });
    return { ...fallback, policy: 'CANONICAL_RANGE',
      policy_why: !Number.isFinite(planned) ? 'No approved arrival.'
        : (!iv ? 'The customer gave no clock window, so nothing supports a wider promise.'
               : 'The approved plan has no frozen finish for this stop.') };
  }

  const service = departure - planned;
  const ranges = iv.intervals.slice().sort((a, b) => a.start - b.start);
  /* The customer window the approved plan delivers in: arriving at the planned time, or waiting
     for the window to open if early, and FINISHED before it closes. */
  const window = ranges.find((r) => Math.max(planned, r.start) + service <= r.end && planned <= r.end) || null;
  if (!window) {
    return { start: null, end: null, basis: 'PLAN_BREAKS_COMMITMENT', needs_review: true,
      policy: 'WIDEST_HONEST',
      why: 'The approved plan does not finish this delivery inside what the customer was promised (' +
           commitmentText + '). Fix the route or talk to them; do not send a message that implies ' +
           'the promise still holds.',
      planned_arrival_min: planned, commitment: commitmentText };
  }
  const effective = Math.max(planned, window.start);
  const lo = window.start, hi = window.end;

  let start, end, basis;
  if (hi - lo <= PROMISE_MAX_MINUTES) {
    /* The customer's own window already fits: promise all of it. A one-hour customer stays one
       hour, a three-hour customer gets all three. */
    start = lo; end = hi; basis = 'CUSTOMER_WINDOW';
  } else {
    /* Cut six hours around the approved delivery, then slide it inside theirs. */
    let s0 = Math.min(effective - PROMISE_LEAD_MINUTES, hi - PROMISE_MAX_MINUTES);
    s0 = Math.max(lo, floorTo(s0, 30));
    start = s0;
    end = Math.min(hi, s0 + PROMISE_MAX_MINUTES);
    basis = 'WIDEST_HONEST';
  }

  /* It must contain the approved delivery, start to finish, or it is not honest. */
  if (!(end > start) || effective < start || effective + service > end) {
    return { start: null, end: null, basis: 'RANGE_COLLAPSED', needs_review: true,
      policy: 'WIDEST_HONEST',
      why: 'The customer\u2019s window and the approved plan leave no usable range to give them.' };
  }
  return { start, end, basis, needs_review: false, policy: 'WIDEST_HONEST',
    planned_arrival_min: planned, service_minutes: service,
    customer_window: { start: window.start, end: window.end },
    minutes_wide: end - start, commitment: commitmentText };
}

/* THE DAY-BEFORE TEXT IS OWED ON THE CALENDAR DAY BEFORE, not twenty-four hours before.
   A Saturday delivery is Friday's work from the first minute of Friday in Georgia until it is
   sent — whatever time the delivery is planned for, and whenever somebody first opens the app. */
export function dayBeforeDeliveryDate(businessTodayDate) {
  const t = String(businessTodayDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  return new Date(Date.parse(t + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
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

/* THE "ROUTES CAN CHANGE" LINE, behind ONE switch (owner, 2026-10-09: "Hey, this could change. We will notify
   you if it does."). The owner is still deciding whether EVERY Friday text carries it, so it is built and OFF.
   Turn it on by flipping `enabled` here, nowhere else; dayBeforeRouteText also takes a `changeLine` override so
   both settings are tested. When on, it sits just before "Thanks for choosing us!". "We" in the person and the
   company voice alike, so the line is the same whoever sends it. No em dash.

   THE FOLLOW-UP DOES NOT DEPEND ON THIS SWITCH: dayBeforeUpdateText and the whole material-change path below
   work whether or not the first text promised one. */
export const FRIDAY_CHANGE_LINE = {
  enabled: false,
  text: 'Routes can sometimes change the day before; if yours does, we will text you right away.'
};

/* WHEN THE CUSTOMER'S OWN WINDOW HAS A HOLE IN IT (owner C2, 2026-10-09).

   A customer whose commitment reads "8:00am-10:00am or 11:00am-6:00pm" is unavailable from 10:00 to
   11:00. If the window we are about to promise sits entirely after that hole, the text says so ("we
   will make sure to get there after it"); entirely before it, "we will be there before it". Anything
   else (no hole, or a window that straddles it) says nothing special and the plain sentence is used.

   THE WORD. "an appointment" only when the order's own notes use the word; otherwise "something",
   because HSF does not know what the customer has on. */
export function appointmentGap({ commitmentText = null, rangeStart, rangeEnd, notes = null } = {}) {
  const iv = commitmentText ? commitmentInterval(commitmentText) : null;
  if (!iv || !Array.isArray(iv.intervals) || iv.intervals.length < 2) return null;
  const s = Number(rangeStart), e = Number(rangeEnd);
  if (!Number.isFinite(s) || !Number.isFinite(e) || rangeStart === null || rangeEnd === null) return null;
  const sorted = iv.intervals.slice().sort((a, b) => a.start - b.start);
  let after = null, before = null;
  for (let i = 0; i + 1 < sorted.length; i++) {
    const gapStart = sorted[i].end, gapEnd = sorted[i + 1].start;
    if (!(gapEnd > gapStart)) continue;
    if (s >= gapEnd) after = { gapStart, gapEnd };           /* the nearest hole behind the window */
    if (e <= gapStart && !before) before = { gapStart, gapEnd }; /* the nearest hole ahead of it */
  }
  const noun = /\bappointments?\b/i.test(String(notes || '')) ? 'an appointment' : 'something';
  if (after) return { side: 'AFTER', ...after, noun };
  if (before) return { side: 'BEFORE', ...before, noun };
  return null;
}

/* THE MESSAGE. Built only from things that are true: the customer's name, the
   driver actually assigned on the approved route, the day, and a range the plan
   supports.

   THE OWNER'S FIELD-PROVEN COPY (FIELD RELIABILITY SPRINT 1). The owner sent this
   by hand on 2026-09-25, signed with his own name, and it is the wording the
   template now follows, sentence for sentence, with only the facts parameterised
   ({sender} is whoever is signed in, from sender-identity.mjs):

     "Hi Mr. Webb, this is {sender} with High School Firewood. Lowell is scheduled to
      deliver your firewood tomorrow, and we expect to arrive between 8:00 AM and
      2:00 PM. Lowell will text you a more exact arrival time tomorrow before
      heading your way. If you need a narrower time, let me know and I'll do my
      best to make it work. Thanks for choosing us!"

   2026-10-09 (owner, C1): the "routes can sometimes change" line (FRIDAY_CHANGE_LINE, off until the owner decides)
   sits before the thanks.
   2026-10-09 (owner, C2): a customer with a hole in their window hears about it ("after it").

   THE NARROWER-TIME LINE IS AN OFFER, NOT A PROMISE. The window is the widest
   honest one (promiseWindow); a customer who needs less of their Saturday tied
   up is invited to say so, and a person decides. Whatever narrower window is then
   texted is recorded from the text actually sent (see sent-window.mjs).

   MR. + LAST NAME, ALWAYS (owner rule 2026-09-25). With no usable last name this
   returns null and the caller shows CUSTOMER LAST NAME NEEDED instead of a draft. */
export function dayBeforeRouteText({
  customerName, customerTitle = null, driverFirstName, when, rangeStart, rangeEnd, actor = null,
  gap = null, changeLine = FRIDAY_CHANGE_LINE, trips = null
}) {
  const who = customerSalutation(customerName, { title: customerTitle });
  if (!who.ok) return null;
  const driver = driverFirstName || 'your driver';
  const Driver = driver.charAt(0).toUpperCase() + driver.slice(1);
  /* "let me know" is only honest when a person is writing; the company fallback
     speaks as "us". */
  const person = senderIsAPerson(actor);
  const between = 'between ' + clockWords(rangeStart) + ' and ' + clockWords(rangeEnd);
  /* ONE ORDER, SEVERAL TRIPS (order-split-trips-1). More wood than the truck carries at once comes
     in trips by the same driver, and the customer hears every one of them in this one text. */
  const ORDINAL = ['first', 'second', 'third', 'fourth', 'fifth'];
  const tripWords = Array.isArray(trips) && trips.length > 1
    ? ' in ' + trips.length + ' trips, because your order is more than ' + driver + '’s truck carries at ' +
      'once. We expect ' + trips.map((t, i) => (i === trips.length - 1 && i > 0 ? 'and ' : '') + 'the ' +
        (i === trips.length - 1 && i > 0 ? 'last' : (ORDINAL[i] || ('trip ' + (i + 1)))) + ' trip between ' +
        clockWords(t.start) + ' and ' + clockWords(t.end)).join(trips.length > 2 ? ', ' : ' ') +
      '. You pay once, on the last trip. '
    : null;
  const timing = tripWords
    ? tripWords
    : gap
    ? '. We know you have ' + gap.noun + ' from ' + clockWords(gap.gapStart) + ' to ' +
      clockWords(gap.gapEnd) + ', so we will ' +
      (gap.side === 'AFTER' ? 'make sure to get there after it, ' : 'be there before it, ') + between + '. '
    : ', and we expect to arrive ' + between + '. ';
  return withoutEmDash('Hi ' + who.salutation + ', ' + senderPhrase(actor) + ' ' +
    Driver + ' is scheduled to deliver your firewood ' + (when || 'soon') + timing +
    /* WHO SENDS THE PRECISE TIME (5.0H.83). The day-of ETA is texted from the
       driver's phone just before they head out, signed by the driver. And
       "tomorrow" is only true when the delivery is tomorrow. */
    Driver + ' will text you a more exact arrival time ' +
    (when === 'tomorrow' ? 'tomorrow' : (when === 'today' ? 'today' : 'that day')) +
    ' before heading your way. ' +
    (person
      ? "If you need a narrower time, let me know and I'll do my best to make it work. "
      : "If you need a narrower time, let us know and we'll do our best to make it work. ") +
    (changeLine && changeLine.enabled ? changeLine.text + ' ' : '') +
    'Thanks for choosing us!');
}

/* WHICH KIND OF UPDATE the changes call for: the customer's delivery is off (CANCEL), on another day
   (DAY), or the same day with another driver or time (TIME). A cancel outranks a move. */
export function updateKind(changes) {
  const what = new Set((changes || []).map((c) => c.what));
  if (what.has('STOP_CANCELED')) return 'CANCEL';
  if (what.has('DATE_CHANGED')) return 'DAY';
  return 'TIME';
}

/* "tomorrow" / "today" / "on Saturday, October 17" as a destination: "to tomorrow", "to Saturday, October 17". */
const dayDestination = (when) => {
  const w = String(when || '').trim();
  if (!w) return 'a new day';
  return w.replace(/^on\s+/i, '');
};

/* THE UPDATE, when something the customer was already told is no longer true.
   Deliberately short and it apologises, because HSF changed the plan, not
   them. Null when the last name is needed, exactly like the first message.

   THREE WORDINGS (owner C1, 2026-10-09), because "now expected between X and Y" is wrong for two of the
   cases that raise this card:
     TIME    same day, another driver or another time: the original update.
     DAY     the delivery moved to another day: says so, then gives the new window.
     CANCEL  the delivery is off the route: says so and asks what day works. It states no time. */
export function dayBeforeUpdateText({
  customerName, customerTitle = null, driverFirstName, when, rangeStart, rangeEnd, actor = null,
  kind = 'TIME'
}) {
  const who = customerSalutation(customerName, { title: customerTitle });
  if (!who.ok) return null;
  const driver = driverFirstName || 'your driver';
  const person = senderIsAPerson(actor);
  const hello = 'Hi ' + who.salutation + ', ' + senderPhrase(actor) + ' ';
  const between = 'between ' + clockWords(rangeStart) + ' and ' + clockWords(rangeEnd);
  const letKnow = 'Please let ' + (person ? 'me' : 'us') + ' know if that creates any issue.';
  if (kind === 'CANCEL') {
    return withoutEmDash(hello + 'Quick update: we are not able to deliver your firewood ' +
      (when || 'on that day') + ' after all. Sorry for the change. Please let ' + (person ? 'me' : 'us') +
      ' know what day works for you and ' + (person ? "I'll" : "we'll") + ' do ' + (person ? 'my' : 'our') +
      ' best to make it happen.');
  }
  if (kind === 'DAY') {
    return withoutEmDash(hello + 'Quick update: we need to move your delivery to ' + dayDestination(when) +
      '. ' + driver.charAt(0).toUpperCase() + driver.slice(1) + ' is expected ' + between +
      ' that day. Sorry for the change. ' + letKnow);
  }
  return withoutEmDash(hello + 'Quick update on your delivery ' +
    (when || 'soon') + ': ' + driver + ' is now expected ' + between + '. ' +
    'Sorry for the change. ' + letKnow);
}

/* WHAT WOULD MAKE AN ALREADY-SENT MESSAGE UNTRUE (Phase 3).

   `sent` is the structured snapshot of what the customer was actually told —
   never prose parsed back out of the message. `now` is the current approved
   truth. Returns a list of reasons, empty when nothing material changed.

   THE WHOLE POINT IS WHAT IS *NOT* HERE. The optimizer moves stops by a few
   minutes on every replan. A second text for a change the customer cannot even
   detect is not service, it is noise, and it teaches them to ignore the ones
   that matter. */
/* A DELIVERY THAT HAS HAPPENED HAS NOTHING TO UPDATE (owner cycle defect 2). A "your delivery changed"
   text to somebody whose firewood is already stacked is not service, whatever a later replan did to
   the route's planned minutes. */
const DELIVERED_STOP = new Set(['COMPLETE', 'COMPLETED', 'DELIVERED', 'RESOLVED']);

/* A time nobody knows is UNKNOWN, never midnight (owner cycle defect 2). Number(null) is 0, and 0 is
   12:00 AM: a stop whose approved arrival had been erased was told its delivery "is now expected"
   at midnight. */
function minuteOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function materialChanges(sent, now) {
  if (!sent || !now) return [];
  if (DELIVERED_STOP.has(String(now.stop_status || '').toUpperCase()) ||
      String(now.order_status || '').toUpperCase() === 'COMPLETED') return [];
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
  const planned = minuteOrNull(now.planned_arrival_min);
  const s = minuteOrNull(sent.range_start_min), e = minuteOrNull(sent.range_end_min);
  if (planned !== null && s !== null && e !== null) {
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
