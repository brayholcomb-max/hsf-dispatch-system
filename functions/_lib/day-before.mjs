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

import { withCashLine } from './zelle.mjs';
import { clockWords } from './delivery-window.mjs';
import { parseCommitment, commitmentInterval, finishLimit } from './commitments.mjs';
import { senderPhrase, senderIsAPerson } from './sender-identity.mjs';
import { customerSalutation, withoutEmDash } from './customer-name.mjs';
import { PACKAGE_NAMES } from './ack-context.mjs';
import { feeSaid } from './long-distance.mjs';

/* THE UNCERTAINTY POLICY, stated once and in one place.

   HSF has no plan-level uncertainty primitive — the optimizer freezes a point
   estimate and nothing models its error — so this is a deliberate, documented,
   conservative policy rather than a derived number.

   ASYMMETRIC ON PURPOSE. A delivery that runs late is the ordinary failure; one
   that arrives before the customer expected is rare and much less costly, and a
   driver early at an empty house helps nobody. So the range opens a little
   before the plan and closes rather further after it.

   A WIDER WINDOW (two hours on 10-17, about two and a half since operator-walkthrough-fixes-1) (owner, 2026-10-17: "make the ranges a little bit bigger
   ... so we have more leeway"). It used to be ninety minutes, thirty before and
   fifty-five after. Then a driver dropped out the night before, the re-plan
   moved arrivals outside ninety-minute promises already sent, and those
   customers had to be texted again.
   The extra half hour goes on the LATE side, for the same reason the range was
   asymmetric to begin with: running late is the failure that happens. */
export const EARLY_MINUTES = 30;
/* ABOUT TWO AND A HALF HOURS (owner 10/17, "make the ranges a little bit bigger ... so we have more leeway"; the walkthrough
   of 2026-10-22, finding 14, still found 1 h 55 min texts against the ~2.5 h he asked for). A hundred and fifteen after,
   not a hundred and twenty, because both ends are rounded OUTWARD to five-minute boundaries: 30 + 115 is 145, and rounding
   adds at most five more, so the window is 145 or 150 minutes, never more than two and a half hours. The Operator's plan
   review shows this same window (route-view.mjs customer_window), so the plan and the text agree. */
export const LATE_MINUTES = 115;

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

   WHAT CHANGED, AND WHY. `arrivalRange` above gave every customer at most ninety minutes around
   the minute the optimizer froze. Measured on the first real Saturday checked (2026-09-26), every
   customer had given HSF a broad window of their own (8 to 4, 9 to 12, 10 to 1, 8 to 6) and would
   have been texted something like "between 9:45 and 11:10". That is fake precision in the one
   message a customer keeps, and it throws away the slack HSF needs on the day: a stop that takes
   longer, a reload, a truck that holds less, an added order, work moved between drivers. Every
   one of those becomes a second text when the promise is ninety minutes wide. (The canonical range
   is about two and a half hours (operator-walkthrough-fixes-1); that is still far narrower than the customer's own window.)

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
  /* planner-fit-1: a wide website window is kept by the arrival (commitments.mjs finishLimit). */
  const window = ranges.find((r) => Math.max(planned, r.start) + service <= finishLimit(r, iv.measures, service) && planned <= r.end) || null;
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

  /* It must contain the approved ARRIVAL, or it is not honest (planner-fit-1, owner 2026-10-24: the day-before
     window is judged by arrival inside it). Every day-before text says "arriving between X and Y"
     (day-before-style-1) and promise-arrival-1 already measures that text by the arrival; requiring the finish
     inside too collapsed the range for a stop arriving near the end of a wide window. */
  if (!(end > start) || effective < start || effective > end) {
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

/* THE "THIS COULD CHANGE" LINE (owner 2026-10-09, C1; ON since day-before-style-1, owner 2026-10-16).

   The owner's rule: every Friday text says the time could change and that we will say so if it does. It was built OFF
   while he decided; his own day-before wording (2026-10-16) carries it, so it is ON. One switch, here; dayBeforeRouteText
   also takes a `changeLine` override so both settings stay tested. "We" in the person and the company voice alike. No em dash.

   THE FOLLOW-UP DOES NOT DEPEND ON THIS SWITCH: dayBeforeUpdateText and the whole material-change path below
   work whether or not the first text promised one. */
export const FRIDAY_CHANGE_LINE = {
  enabled: true,
  text: 'This could change, and we\'ll let you know if it does.'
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

/* WHAT THE CUSTOMER IS GETTING, in their words (day-before-style-1).

   From the order's lines: "Junior", "3 Juniors", "Junior and Sophomore", "30 pieces of firewood". Read with "your"
   in front ("your 3 Juniors"), so no article. The PACKAGE only, never how it is loaded: the owner ruled "stacked" /
   "dumped" out of the customer texts (2026-10-12), so nothing here says it.

     { fill: true }      a Fill My Space line: "filling your space" (the app's customer wording, no-package.mjs), and
                         no total, because what fits is counted at the door
     { words: '...' }    every line could be named
     { words: null }     a line that cannot be said plainly (an unknown package, a custom line with no count): the
                         text says "your firewood"

   Lines of the same package add up, so the two halves of a split order read as one ("3 Juniors"). */
export function dayBeforeWhat(lines, { fillMySpace = false } = {}) {
  const counts = new Map();
  let pieces = 0, unknown = false, fill = false;
  for (const l of lines || []) {
    const p = String((l && l.package) || '').toUpperCase();
    const q = Math.round(Number(l && l.quantity) || 1);
    if (q < 1) { unknown = true; continue; }
    if (PACKAGE_NAMES[p]) counts.set(p, (counts.get(p) || 0) + q);
    else if (p === 'CUSTOM' && fillMySpace) fill = true;
    else if (p === 'CUSTOM' && Number(l.custom_pieces) > 0) pieces += q * Math.round(Number(l.custom_pieces));
    else unknown = true;
  }
  if (fill) return { fill: true, words: null };
  if (unknown || (!counts.size && !pieces)) return { fill: false, words: null };
  const parts = [...counts].map(([p, q]) => (q === 1 ? PACKAGE_NAMES[p][0] : q + ' ' + PACKAGE_NAMES[p][1]));
  if (pieces) parts.push(pieces + (pieces === 1 ? ' piece' : ' pieces') + ' of firewood');
  const words = parts.length === 1 ? parts[0]
    : parts.slice(0, -1).join(', ') + (parts.length > 2 ? ',' : '') + ' and ' + parts[parts.length - 1];
  return { fill: false, words };
}

/* THE DAY-BEFORE TEXT, IN LYLE'S STYLE (day-before-style-1, owner 2026-10-16).

   Lyle's own words for it (his name written as {sender}, because the template never hard-codes one): "hi Mr. Ashcroft
   this is {sender} with High School Firewood very much looking forward to making your delivery tomorrow for three juniors which will be a total of $900. Your driver will be Jed and Jed will text you
   tomorrow with an updated ETA once he leaves the barn with your order... This tells them what they're getting and it
   tells them again what they owe." Bray: make it sound better, and keep it that way. NEVER "THE BARN" (owner
   2026-10-18): customers don't know what the barn is, so the text says "when he leaves with your order", not "when he
   leaves the barn". So, sentence by sentence:

     Hi Mr. Willingham, this is {sender} with High School Firewood.
     We're looking forward to delivering your 3 Juniors tomorrow, for a total of $885.
     Tobin will be your driver, arriving between 8:00 AM and 2:00 PM, and he'll text you an updated arrival time when he
       leaves with your order.
     This could change, and we'll let you know if it does.
     Thank you!

   WHAT EACH PART IS BUILT FROM, and nothing else:
     greeting      customerSalutation, the one helper (obvious Mr./Ms. + last name, otherwise the first name; no usable
                   name returns null and the card says the name is needed)
     sender        senderPhrase(actor): Lyle signs as Lyle, Bray as Bray, the admin secret as the company
     what          dayBeforeWhat (above), from the order's lines
     total         `totalCents`, the figure the DRIVER COLLECTS (the stop's frozen amount, which includes an accepted
                   long-distance fee). Left out when it is unknown, zero (a make-good is never "a total of $0"), or a
                   Fill My Space estimate.
     time          the promise window the app already computes (promiseWindow: the customer's own window up to six
                   hours, or the 30-before / 80-after range), said as "between X and Y". A RANGE, not "around X": the
                   send records the window read from these words (sent-window.mjs), and every later replan is judged
                   against it. An appointment hole keeps its own sentence ("after it" / "before it").
     leaves        the driver texts the precise time himself on the day (the Driver app's ETA text); the customer is
                   never told "the barn" (owner 2026-10-18)

   A TWO-TRIP ORDER (`twoTrips`) is one text: what they ordered in full, "in two trips", the single total "paid on the
   last trip", and one window that holds both loads.

   AN ORDER THE OPERATOR SPLIT ACROSS DRIVERS (`driverFirstNames`, two or more; split-order-1) is one text too: both
   drivers by name, one window that holds every part, the one total and who it is paid to, and each driver texting his
   own arrival time when he leaves. Never one text per driver. */
export function dayBeforeRouteText({
  customerName, customerTitle = null, driverFirstName, when, rangeStart, rangeEnd, actor = null,
  gap = null, changeLine = FRIDAY_CHANGE_LINE,
  what = null, fillMySpace = false, totalCents = null, tripCount = 1, twoTrips = false,
  driverFirstNames = null, collectorFirstName = null
}) {
  const who = customerSalutation(customerName, { title: customerTitle });
  if (!who.ok) return null;
  const named = String(driverFirstName || '').trim();
  const Driver = named ? named.charAt(0).toUpperCase() + named.slice(1) : null;
  const day = when || 'soon';
  const between = 'between ' + clockWords(rangeStart) + ' and ' + clockWords(rangeEnd);
  /* HOW MANY TRUCKLOADS (release-c-1): a hand-split pair (`twoTrips`) or the planner's split (`tripCount`), one
     driver either way (owner 10/14: one worker per order). */
  const nTrips = Math.max(twoTrips ? 2 : 1, Math.round(Number(tripCount)) || 1);
  const inTrips = nTrips > 1;
  const TRIP_WORDS = { 2: 'two', 3: 'three', 4: 'four', 5: 'five' };
  const nWords = TRIP_WORDS[nTrips] || String(nTrips);
  const total = Number(totalCents);
  const saysTotal = !fillMySpace && totalCents !== null && totalCents !== undefined && totalCents !== '' &&
    Number.isFinite(total) && total > 0;

  const cap = (w) => { const t = String(w || '').trim(); return t ? t.charAt(0).toUpperCase() + t.slice(1) : ''; };
  const crew = Array.isArray(driverFirstNames) ? driverFirstNames.map(cap).filter(Boolean) : [];
  if (crew.length > 1) {
    const names = crew.length === 2 ? crew.join(' and ') : crew.slice(0, -1).join(', ') + ' and ' + crew[crew.length - 1];
    const payee = cap(collectorFirstName);
    const sText = withoutEmDash('Hi ' + who.salutation + ', ' + senderPhrase(actor) + ' ' +
      'We\'re looking forward to ' + (fillMySpace ? 'filling your space ' + day : 'delivering your ' + (what || 'firewood') + ' ' + day) +
      (saysTotal ? ', for a total of ' + feeSaid(total) + (payee ? ' paid once, to ' + payee : '') : '') + '. ' +
      names + ' will be your drivers, arriving ' + between + ', and they\'ll each text you an updated arrival time when they leave with your order. ' +
      (changeLine && changeLine.enabled ? changeLine.text + ' ' : '') +
      'Thank you!');
    return saysTotal || fillMySpace ? withCashLine(sText, 'Thank you!') : sText;
  }
  const getting = fillMySpace ? 'filling your space ' + day
    : 'delivering your ' + (what || 'firewood') + ' ' + day + (inTrips ? ' in ' + nWords + ' trips' : '');
  const owed = saysTotal ? ', for a total of ' + feeSaid(total) + (inTrips ? ' paid on the last trip' : '') : '';

  /* The precise time comes from the driver's own phone on the day. Every HSF driver is a guy (owner 10/16), so the
     sentence says "he" even when no first name is on the card (never on an approved route). */
  const leaves = (inTrips ? 'each time ' : 'when ') + 'he leaves with your order.';
  const tell = 'text you an updated arrival time ' + leaves;
  const forTrips = inTrips ? (nTrips === 2 ? ' for both trips' : ' for all ' + nWords + ' trips') : '';
  let driving;
  if (gap) {
    driving = (Driver ? Driver + ' will be your driver' + forTrips + '. ' : '') +
      'We know you have ' + gap.noun + ' from ' + clockWords(gap.gapStart) + ' to ' + clockWords(gap.gapEnd) +
      ', so we will ' + (gap.side === 'AFTER' ? 'make sure to get there after it, ' : 'be there before it, ') + between + '. ' +
      (Driver ? 'He\'ll ' : 'Your driver will ') + tell;
  } else if (Driver) {
    driving = Driver + ' will be your driver' + forTrips + ', arriving ' + between + ', and he\'ll ' + tell;
  } else {
    driving = 'Your driver will arrive ' + between + ', and he\'ll ' + tell;
  }

  /* WE PREFER CASH (cash-first-1, owner 2026-10-27): any text that says what they will pay says "We prefer cash, paid
     to your driver once it's delivered." on its own line, before the thanks. No Zelle: it is only a fallback. */
  const text = withoutEmDash('Hi ' + who.salutation + ', ' + senderPhrase(actor) + ' ' +
    'We\'re looking forward to ' + getting + owed + '. ' + driving + ' ' +
    (changeLine && changeLine.enabled ? changeLine.text + ' ' : '') +
    'Thank you!');
  return saysTotal || fillMySpace ? withCashLine(text, 'Thank you!') : text;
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
  kind = 'TIME', what = null
}) {
  const who = customerSalutation(customerName, { title: customerTitle });
  if (!who.ok) return null;
  const named = String(driverFirstName || '').trim();
  const Driver = named ? named.charAt(0).toUpperCase() + named.slice(1) : null;
  const person = senderIsAPerson(actor);
  const hello = 'Hi ' + who.salutation + ', ' + senderPhrase(actor) + ' ';
  const between = 'between ' + clockWords(rangeStart) + ' and ' + clockWords(rangeEnd);
  const letKnow = 'Please let ' + (person ? 'me' : 'us') + ' know if that creates any issue.';
  /* LYLE'S STYLE CARRIES INTO THE UPDATE (day-before-style-1): what they are getting, and that the driver texts the
     precise time when he leaves with the order, as the first text said (never "the barn" to a customer, owner
     2026-10-18). The total is not repeated: it has not changed. */
  const yours = 'your ' + (what || 'delivery');
  const leaves = Driver ? ', and he\'ll text you an updated arrival time when he leaves with your order'
    : ', and your driver will text you an updated arrival time when they leave with your order';
  if (kind === 'CANCEL') {
    return withoutEmDash(hello + 'Quick update: we are not able to deliver your firewood ' +
      (when || 'on that day') + ' after all. Sorry for the change. Please let ' + (person ? 'me' : 'us') +
      ' know what day works for you and ' + (person ? "I'll" : "we'll") + ' do ' + (person ? 'my' : 'our') +
      ' best to make it happen.');
  }
  if (kind === 'DAY') {
    return withoutEmDash(hello + 'Quick update: we need to move your delivery to ' + dayDestination(when) +
      '. ' + (Driver || 'Your driver') + ' is expected ' + between + ' that day' + leaves + '. Sorry for the change. ' + letKnow);
  }
  return withoutEmDash(hello + 'Quick update on ' + yours + ' ' +
    (when || 'soon') + ': ' + (Driver || 'your driver') + ' is now expected ' + between + leaves + '. ' +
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
