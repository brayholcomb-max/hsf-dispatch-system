/* CAN THIS DAY KEEP THE TIMES IT PROMISED (5.0H.19)?

   The Operator's screens asked "are customer timing commitments satisfied?" and
   nothing anywhere answered it. Ranking, suggestion and approval all sorted
   orders by whether commitment TEXT existed and then said nothing more, so a
   customer told "before 11:00" could be placed fifth on a route that reaches
   them at one o'clock, and every screen would look green.

   WHAT THIS DOES, AND WHAT IT REFUSES TO DO:

     It reads the commitment the Operator recorded, in the words they recorded
     it, and turns the common shapes into a deadline. "before 11:00", "by 11am",
     "5:00 to 6:00 PM", "morning", "afternoon".

     It walks the driver's stops in order, adding each stop's own service time
     and a flat allowance between houses, and reports the first commitment the
     walk cannot reach.

     IT DOES NOT CLAIM ROAD ACCURACY. There is no geocoding and no map here; the
     between-stop allowance is nominal and is labelled as an estimate wherever
     it surfaces. A commitment this says is met is "met on the workload model",
     which is a genuine early warning and not a promise.

     A COMMITMENT IT CANNOT PARSE IS NOT A PASS. Unrecognised wording comes back
     as UNKNOWN with the original text, so a person reads it, rather than being
     silently treated as satisfied. */

/* Deliberately nominal: no map, no traffic. Named so nothing can mistake it for
   a measured drive time. */
export const NOMINAL_MINUTES_BETWEEN_STOPS = 12;
export const NOMINAL_DAY_START_MINUTES = 8 * 60;   /* 8am at the barn */

/* A BARE HOUR STILL HAS TO MEAN SOMETHING (5.0H.19).

   "between 1 and 3" with no am/pm was read as 1am to 3am here and as the
   afternoon by the optimizer — two parts of one system disagreeing about a
   promise made to a customer. Nobody delivers firewood at one in the morning,
   so a bare hour is resolved the way a person reading the note would: 8 through
   11 is morning, 12 through 7 is afternoon or evening. Stated as a rule rather
   than left to whichever regex ran first. */
const assumeMeridiem = (hour) => (hour >= 8 && hour <= 11 ? 'am' : 'pm');

/* A BARE HOUR IS A CLOCK HOUR, 1 THROUGH 12.

   "13" and "0" with no meridiem were run through the 8-11/12-7 rule and came
   out as times, which the rule was never written to cover — and "13pm" and
   "0am" are not times at all. A delivery promise is written the way people
   write them; anything else is wording the app should hand back to a person
   rather than guess at. */
const plausibleBareHour = (h) => h >= 1 && h <= 12;

/* A TIME THAT IS NOT A TIME IS NOT A DEADLINE.

   "25:99" parsed happily into 1,599 minutes — a deadline late tomorrow that no
   route could ever miss, which is the most dangerous kind of wrong answer
   because it always reads as satisfied. Out-of-range values return null, and a
   commitment whose numbers are nonsense comes back UNKNOWN for a person to
   read. */
const HHMM = (h, m, pm) => {
  const hourRaw = Number(h);
  const minute = m === undefined || m === null || m === '' ? 0 : Number(m);
  if (!isFinite(hourRaw) || hourRaw < 0 || hourRaw > 23) return null;
  if (!isFinite(minute) || minute < 0 || minute > 59) return null;
  /* An explicit am/pm only makes sense on a clock hour: "13pm" and "0am" are
     not times, and turning them into 13:00 and 00:00 invented a deadline
     nobody wrote. */
  if (pm && !plausibleBareHour(hourRaw)) return null;
  /* Without a meridiem the inference rule only covers clock hours. */
  if (!pm && !plausibleBareHour(hourRaw)) return null;
  let hour = hourRaw;
  const meridiem = pm || assumeMeridiem(hour);
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;
  if (hour > 23) return null;
  return hour * 60 + minute;
};

/* Any shape whose numbers did not survive validation is UNKNOWN, not a pass. */
const orUnknown = (raw, parsed) => {
  const bad = (parsed.earliestMinutes === null && parsed.deadlineMinutes === null &&
    parsed.kind !== 'NONE');
  /* AN INVERTED WINDOW IS NOT A WINDOW.

     "between 7 and 8" with the bare-hour rule gives 19:00 to 08:00 — a window
     that closes eleven hours before it opens, against which every arrival is
     both early and late. Wording that produces one is handed back for a person
     to read, which is what "I do not understand this" should always do. */
  const inverted = parsed.kind === 'WINDOW' &&
    parsed.earliestMinutes !== null && parsed.deadlineMinutes !== null &&
    parsed.deadlineMinutes < parsed.earliestMinutes;
  return (bad || inverted)
    ? { kind: 'UNKNOWN', text: raw, earliestMinutes: null, deadlineMinutes: null }
    : parsed;
};

/* Returns { kind, deadlineMinutes, earliestMinutes, text } or null. */
export function parseCommitment(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const s = raw.toLowerCase();

  /* A range: "5:00 to 6:00 PM", "between 1 and 3". The LATE end is the
     deadline; the early end matters too, because arriving before somebody is
     home is its own broken promise. */
  const range = s.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:to|-|–|until|and)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/);
  if (range) {
    const tailMeridiem = range[6] || range[3] || null;
    return orUnknown(raw, {
      kind: 'WINDOW', text: raw,
      earliestMinutes: HHMM(range[1], range[2], range[3] || tailMeridiem),
      deadlineMinutes: HHMM(range[4], range[5], tailMeridiem)
    });
  }

  /* EARLIEST FIRST, DEADLINE SECOND.

     "not before 11" contains the substring "before 11". Matching the deadline
     pattern first turned an EARLIEST into a DEADLINE — the exact opposite of
     what the customer asked for, and the kind of error that puts a driver in
     somebody's driveway at eight in the morning when they said not before
     eleven. */
  const after = s.match(/\b(?:after|not before|no earlier than|from)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/);
  if (after) {
    return orUnknown(raw, { kind: 'AFTER', text: raw, deadlineMinutes: null,
      earliestMinutes: HHMM(after[1], after[2], after[3]) });
  }

  /* ANCHORED so "not before 11" cannot match here after the earliest pattern
     has already declined it for some other reason. */
  const before = s.match(/(?:^|[^a-z])(?:before|by|prior to|no later than)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/);
  if (before && !/\bnot\s+before\b/.test(s)) {
    return orUnknown(raw, { kind: 'BEFORE', text: raw, earliestMinutes: null,
      deadlineMinutes: HHMM(before[1], before[2], before[3]) });
  }

  /* A TIME OF DAY IS A PREFERENCE. A CLOCK TIME IS A PROMISE.
     (5.0H.22, Part 6.)

     These returned a hard WINDOW — 8-12 for "morning", 12-5 for "afternoon" —
     shaped identically to a genuinely promised "5:00 to 6:00 PM". Anything
     downstream then enforced it: the solver got a hard interval it had to
     satisfy, and the approval preflight raised TIME_COMMITMENT_CONFLICT if the
     route reached the customer outside it, which fails the whole day's approval
     with a 400.

     So a customer who merely said they would rather have it in the morning
     could make an entire Saturday unsendable because the route got to them at
     one o'clock. That is the exact failure Part 6 names.

     Nobody promises "morning". They promise "before 11" or "between 5 and 6" —
     and both of those are matched above, as real windows, and still enforced.
     A bare time-of-day word is what somebody would LIKE, and it is treated as
     what it is: honoured where the plan can, never a reason the day cannot go.

     PREFERENCE is deliberately its own kind rather than NONE. NONE means the
     customer does not care; this customer does, and the difference is worth
     keeping — the plan should still try, and the screen should still say so. */
  if (/\bmorning\b/.test(s)) {
    return { kind: 'PREFERENCE', text: raw, preferred: 'MORNING',
             earliestMinutes: 8 * 60, deadlineMinutes: 12 * 60 };
  }
  if (/\bafternoon\b/.test(s)) {
    return { kind: 'PREFERENCE', text: raw, preferred: 'AFTERNOON',
             earliestMinutes: 12 * 60, deadlineMinutes: 17 * 60 };
  }
  if (/\bevening\b/.test(s)) {
    return { kind: 'PREFERENCE', text: raw, preferred: 'EVENING',
             earliestMinutes: 17 * 60, deadlineMinutes: 20 * 60 };
  }
  if (/\bnone\b|\banytime\b|\bany time\b|\bno preference\b/.test(s)) {
    return { kind: 'NONE', text: raw, earliestMinutes: null, deadlineMinutes: null };
  }

  /* Unrecognised is UNKNOWN, never "fine". */
  return { kind: 'UNKNOWN', text: raw, earliestMinutes: null, deadlineMinutes: null };
}

const clock = (mins) => {
  if (mins === null || mins === undefined) return null;
  const h = Math.floor(mins / 60), m = Math.round(mins % 60);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return hh + ':' + String(m).padStart(2, '0') + ' ' + ampm;
};

/* THE PLANNER'S VIEW OF THE SAME PROMISE (5.0H.20, Part 1C).

   The optimizer had its own parser. It read "before 11" and "after 2" and a
   dash-separated range, ignored "by 11am", "not before 11", "morning" and
   "between 1 and 3" entirely, and used a different bare-hour rule (1-6 means
   afternoon) from the one the board and the approval preflight use. So the
   thing that DECIDES the route and the thing that CHECKS the route could read
   one customer's promise two different ways — the planner cheerfully producing
   a day the approval screen would then call a conflict, or worse, the planner
   ignoring a promise the checker also happened to miss.

   One parser, one answer. This is the shape the solver wants: a hard interval
   in minutes from midnight, or null.

   `time_window` — MORNING / AFTERNOON — is a separate, softer thing the
   Operator records, and stays separate: a window is a preference and a
   commitment is a promise. */
export function commitmentInterval(text) {
  const c = parseCommitment(text);
  if (!c) return null;
  /* A PREFERENCE IS NOT A HARD INTERVAL. Returning one here is what made a
     customer's "afternoon" a constraint the solver had to satisfy and the
     approval had to refuse over. The plan still knows the preference — it
     travels as `time_window` and is scored softly — it just cannot make the
     day impossible. (5.0H.22, Part 6.) */
  if (c.kind === 'NONE' || c.kind === 'UNKNOWN' || c.kind === 'PREFERENCE') return null;

  /* The day's outer bounds, used only to close an open-ended promise into an
     interval the solver can hold. "before 11" does not mean "not before 6"; it
     means the solver may not schedule past 11. */
  const DAY_START = 6 * 60, DAY_END = 20 * 60;
  const start = c.earliestMinutes === null ? DAY_START : c.earliestMinutes;
  const end = c.deadlineMinutes === null ? DAY_END : c.deadlineMinutes;
  if (!(end > start)) return null;
  return { start, end, kind: c.kind, text: c.text };
}

/* stops: [{ id, customer_name, service_minutes, time_commitment }] in delivery
   order. loadReturns: how many times the driver goes back to the barn before
   each stop, keyed by stop id (a reload costs the drive back plus loading). */
export function checkCommitments(stops, opts = {}) {
  const startMinutes = opts.startMinutes === undefined
    ? NOMINAL_DAY_START_MINUTES : opts.startMinutes;
  const between = opts.betweenMinutes === undefined
    ? NOMINAL_MINUTES_BETWEEN_STOPS : opts.betweenMinutes;
  const reloadMinutes = opts.reloadMinutes === undefined ? 35 : opts.reloadMinutes;
  /* THE FIRST CUSTOMER IS NOT AT THE BARN.

     The walk gave the first stop no travel time at all, so a promise for early
     in the morning read as comfortably met when the driver still had to drive
     there. Nominal, like every other leg here, and labelled as such. */
  const firstLeg = opts.firstLegMinutes === undefined ? between : opts.firstLegMinutes;
  const bandOf = opts.bandOf || (() => 1);

  let clockNow = startMinutes;
  let lastBand = null;
  const rows = [];
  const conflicts = [];
  const unknown = [];
  /* Preferences the route did not manage to hit. Reported, never blocking. */
  const preferencesMissed = [];

  for (const st of (stops || [])) {
    const band = bandOf(st.id) || 1;
    if (lastBand === null) clockNow += firstLeg;
    else if (band !== lastBand) clockNow += reloadMinutes;
    else clockNow += between;
    lastBand = band;

    const c = parseCommitment(st.time_commitment);
    /* A DRIVER WHO ARRIVES EARLY WAITS.

       The walk previously carried the early arrival straight into the next
       stop's clock, so every customer after an early one was credited with time
       the driver spends sitting in a driveway — and downstream promises came
       back MET when they were not. Waiting is what actually happens. */
    /* Waiting is only worth doing for a real promise. Holding the truck at the
       kerb to satisfy somebody's stated preference would delay every customer
       behind them for something nobody agreed to. */
    if (c && c.kind !== 'PREFERENCE' &&
        c.earliestMinutes !== null && clockNow < c.earliestMinutes) {
      clockNow = c.earliestMinutes;
    }
    const arrival = clockNow;
    let verdict = 'NO_COMMITMENT';
    if (c && c.kind === 'UNKNOWN') {
      verdict = 'UNKNOWN';
      unknown.push({ stop_id: st.id, customer_name: st.customer_name, text: c.text });
    } else if (c && c.kind === 'PREFERENCE') {
      /* Honoured where the route allows, never a reason the day cannot go out.
         Reported so the screen can still say whether it was hit, because the
         customer did ask and somebody may want to phone them. */
      const missed = (c.deadlineMinutes !== null && arrival > c.deadlineMinutes) ||
        (c.earliestMinutes !== null && arrival < c.earliestMinutes);
      verdict = missed ? 'PREFERENCE_MISSED' : 'MET';
      if (missed) {
        preferencesMissed.push({
          stop_id: st.id, customer_name: st.customer_name,
          preferred: c.preferred || c.text,
          estimated_arrival: clock(arrival),
          what: st.customer_name + ' asked for the ' +
            String(c.preferred || c.text).toLowerCase() + '; the route reaches ' +
            'them about ' + clock(arrival) + '. Nothing is wrong — it is worth ' +
            'a text if you want to keep them happy.'
        });
      }
    } else if (c && (c.deadlineMinutes !== null || c.earliestMinutes !== null)) {
      const late = c.deadlineMinutes !== null && arrival > c.deadlineMinutes;
      /* After the wait above, arriving early is only possible when waiting
         would push past the deadline — which is a real conflict, not an early
         arrival. */
      const early = c.earliestMinutes !== null && arrival < c.earliestMinutes;
      verdict = late ? 'LATE' : (early ? 'EARLY' : 'MET');
      if (late || early) {
        conflicts.push({
          stop_id: st.id, customer_name: st.customer_name,
          commitment: c.text,
          estimated_arrival: clock(arrival),
          what: late
            ? 'The estimated arrival is ' + clock(arrival) + ', after the ' +
              c.text + ' this customer was promised.'
            : 'The estimated arrival is ' + clock(arrival) + ', before the ' +
              c.text + ' window opens.',
          fix: late ? 'Move this customer earlier on the route, or to a driver ' +
                      'with a lighter morning.'
                    : 'Move this customer later on the route.'
        });
      }
    }

    rows.push({
      stop_id: st.id, customer_name: st.customer_name,
      commitment: st.time_commitment || null,
      estimated_arrival: clock(arrival), estimated_arrival_minutes: arrival,
      verdict
    });
    clockNow += Number(st.service_minutes) || 0;
  }

  return {
    rows, conflicts, unknown,
    /* Separate from `conflicts` on purpose. Everything downstream treats a
       conflict as a reason the day cannot be sent; a missed preference is a
       reason to send a text. Merging them is what made a customer's stated
       preference able to stop a Saturday. */
    preferences_missed: preferencesMissed,
    preferences_missed_count: preferencesMissed.length,
    conflict_count: conflicts.length,
    unknown_count: unknown.length,
    finished_at: clock(clockNow),
    /* THE LABEL TRAVELS WITH THE ANSWER. */
    basis: 'Estimated from the workload model: a ' + startMinutes / 60 + 'am start, ' +
      firstLeg + ' nominal minutes from the barn to the first customer, ' +
      'each stop\'s own service time, ' + between + ' nominal minutes between ' +
      'houses and ' + reloadMinutes + ' for a barn reload. There is no map and no ' +
      'traffic in this — it is an early warning, not a driving time.'
  };
}
