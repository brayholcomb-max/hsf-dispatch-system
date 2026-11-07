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
/* ---------------------------------------------------------------------------
   INTERVALS, PLURAL (5.0H.43)

   A customer may legitimately say "8-9 or 5-6", or give four separate windows.
   Until now the model held ONE (earliest, deadline) pair, so the first range
   matched won and every alternative the customer offered was silently thrown
   away — the plan could then be declared impossible while a window the customer
   had actually offered sat unused.

   The rule that matters most: DISJOINT WINDOWS ARE NEVER MERGED. "8-9 or 5-6"
   must never become "8-6", because that is a nine-hour availability the
   customer never gave and the driver would turn up at one o'clock.

   Overlapping or touching intervals with the SAME meaning may be unioned —
   "8-10" and "9-11" really is "8-11" — because that loses nothing.
   --------------------------------------------------------------------------- */
/* The floor of an evening-type ask with no clock time (owner default 2026-11-07). */
export const EVENING_FLOOR_MINUTES = 16 * 60;
export const OPERATING_DAY_START = 6 * 60;
export const OPERATING_DAY_END = 20 * 60;

export function normalizeIntervals(list) {
  const clean = (list || [])
    .filter((iv) => iv && Number.isFinite(iv.start) && Number.isFinite(iv.end) && iv.end > iv.start)
    .map((iv) => ({ start: iv.start, end: iv.end }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const out = [];
  for (const iv of clean) {
    const last = out[out.length - 1];
    /* Touching counts as overlapping: 8-10 and 10-12 is one 8-12 availability,
       and keeping them apart would only invent a boundary nobody meant. */
    if (last && iv.start <= last.end) last.end = Math.max(last.end, iv.end);
    else out.push({ ...iv });
  }
  return out;
}

/* What is left of the day once the customer's exclusions are removed. */
export function invertIntervals(excluded, dayStart = OPERATING_DAY_START,
                                dayEnd = OPERATING_DAY_END) {
  const blocked = normalizeIntervals(excluded);
  const allowed = [];
  let cursor = dayStart;
  for (const b of blocked) {
    if (b.start > cursor) allowed.push({ start: cursor, end: Math.min(b.start, dayEnd) });
    cursor = Math.max(cursor, b.end);
  }
  if (cursor < dayEnd) allowed.push({ start: cursor, end: dayEnd });
  return normalizeIntervals(allowed);
}

/* What is left of the windows the customer asked for once the exclusions are cut out. */
export function subtractIntervals(asked, excluded) {
  const blocked = normalizeIntervals(excluded);
  const out = [];
  for (const a of normalizeIntervals(asked)) {
    let cursor = a.start;
    for (const b of blocked) {
      if (b.end <= cursor || b.start >= a.end) continue;
      if (b.start > cursor) out.push({ start: cursor, end: b.start });
      cursor = Math.max(cursor, b.end);
    }
    if (cursor < a.end) out.push({ start: cursor, end: a.end });
  }
  return normalizeIntervals(out);
}

/* Every clock range in a piece of text, not merely the first.

   The meridiem rule matters here: in "8-9 or 5-6" the 5-6 has no am/pm, and
   reading it as five in the MORNING would put a driver on a doorstep before
   dawn. Each range resolves its own bare hours through the same 8-11 morning /
   12-7 afternoon rule the rest of this file uses. */
function allRanges(text) {
  /* "noon" is 12pm, so "8-6 except noon-1" is a range like any other. */
  const s = String(text).replace(/\bnoon\b/g, '12pm');
  const re = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:to|-|–|—|until|thru|through|and)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/g;
  const out = [];
  let m;
  while ((m = re.exec(s)) !== null) {
    const tail = m[6] || m[3] || null;
    const start = HHMM(m[1], m[2], m[3] || tail);
    const end = HHMM(m[4], m[5], tail);
    if (start !== null && end !== null && end > start) out.push({ start, end });
  }
  return out;
}

const EXCLUSION_RE = /\b(?:except|apart from|other than|but not|excluding|not)\b/;

export function parseCommitment(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const s = raw.toLowerCase();

  /* "NOT AFTER 3 PM" IS A DEADLINE (no-idle-1, 2026-11-07).
     The exclusion word "not" sent it into the exclusion branch, which found no range and fell through to the
     earliest pattern, whose "after 3" then matched: a customer who said "not after 3" was planned AFTER 3, the exact
     opposite. And "8am-6pm, not after 3pm" cut the customer's own 8-6 out of the day (the "not" made 8-6 the
     excluded range). Read here, before either: "not after" / "not later than" / "no later than" is the latest the
     visit may finish, and a range in the same words is kept up to it. */
  {
    const na = /\b(?:not\s+after|not\s+later\s+than|no\s+later\s+than)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/.exec(s);
    if (na) {
      const deadline = HHMM(na[1], na[2], na[3]);
      const head = s.slice(0, na.index);
      const ranges = allRanges(head);
      if (deadline !== null && ranges.length) {
        const kept = normalizeIntervals(ranges.map((iv) => ({ start: iv.start, end: Math.min(iv.end, deadline) })));
        if (!kept.length) return { kind: 'UNKNOWN', text: raw, intervals: [], earliestMinutes: null, deadlineMinutes: null };
        return orUnknown(raw, { kind: 'WINDOW', text: raw, intervals: kept, doneBy: true,
          earliestMinutes: kept[0].start, deadlineMinutes: kept[kept.length - 1].end });
      }
      const nb = /\b(?:after|not before|no earlier than|from)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/.exec(head);
      const earliest = nb ? HHMM(nb[1], nb[2], nb[3]) : null;
      if (earliest !== null && deadline !== null) {
        return orUnknown(raw, { kind: 'WINDOW', text: raw, intervals: [{ start: earliest, end: deadline }], doneBy: true,
          earliestMinutes: earliest, deadlineMinutes: deadline });
      }
      return orUnknown(raw, { kind: 'BEFORE', text: raw, earliestMinutes: null, deadlineMinutes: deadline });
    }
  }

  /* ANYTIME EXCEPT ... — the customer said when they are NOT available.

     This used to match the range pattern below and come back as an ALLOWED
     window, so "anytime except 12-2" scheduled the delivery for precisely the
     two hours the customer had ruled out. The inverse of what they asked for,
     and the sort of error that produces a phone call rather than a review.

     Inverted against the operating day, so the exclusion is honoured rather
     than discarded. */
  const excludes = EXCLUSION_RE.test(s) && !/\bnot\s+before\b/.test(s);
  if (excludes) {
    /* WHAT FOLLOWS THE EXCLUSION WORD IS BLOCKED; WHAT PRECEDES IT IS ASKED FOR.

       "8:00am-6:00pm except 10:00am-11:00am" used to collect EVERY range in the
       sentence as blocked, so the customer's own 8-6 window was excluded along
       with the 10-11 hole and the day came back as 6:00-8:00 and 6:00pm-8:00pm:
       the whole requested window lost. When the wording names a window first,
       the exclusion is cut out of that window; when it does not ("anytime
       except 10-11"), the exclusion is cut out of the operating day, as before. */
    const m = EXCLUSION_RE.exec(s);
    const head = s.slice(0, m.index);
    const tail = s.slice(m.index + m[0].length);
    const tailRanges = allRanges(tail);
    const blocked = tailRanges.length ? tailRanges : allRanges(s);
    const asked = tailRanges.length ? allRanges(head) : [];
    if (blocked.length) {
      const allowed = asked.length ? subtractIntervals(asked, blocked) : invertIntervals(blocked);
      if (allowed.length) {
        return { kind: 'WINDOW', text: raw, intervals: allowed,
                 excluded: blocked,
                 earliestMinutes: allowed[0].start,
                 deadlineMinutes: allowed[allowed.length - 1].end };
      }
      /* Excluding the entire window is not a window. A person should read it. */
      return { kind: 'UNKNOWN', text: raw, intervals: [],
               earliestMinutes: null, deadlineMinutes: null };
    }
  }

  /* One or more ranges: "5:00 to 6:00 PM", "between 1 and 3",
     "8-9 or 5-6", "8-9, 11-12, or 5-6". Every alternative is kept, separately.

     earliestMinutes / deadlineMinutes remain the ENVELOPE for the older callers
     that read them, but the checker uses `intervals` — so a two-window customer
     is never treated as continuously available between the two. */
  const ranges = allRanges(s);
  if (ranges.length) {
    const intervals = normalizeIntervals(ranges);
    return orUnknown(raw, {
      kind: 'WINDOW', text: raw,
      intervals,
      earliestMinutes: intervals[0].start,
      deadlineMinutes: intervals[intervals.length - 1].end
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
  /* "EVENING" HAS A HARD FLOOR (no-idle-1, owner default 2026-11-07). An evening-type ask with no clock time in it
     ("tomorrow evening", "after work", "after school", "tonight") means nobody is home before then: the visit may not
     start before EVENING_FLOOR_MINUTES (4:00 PM), and after that the evening is a soft preference (softWindowOf).
     It used to be a preference only, which let a plan arrive at 2 PM at a house with nobody home to pay. A time the
     customer actually said is read above, by the ranges / after / before patterns, and wins. */
  if (/\bevening\b|\bafter work\b|\bafter school\b|\btonight\b/.test(s)) {
    return { kind: 'AFTER', text: raw, preferred: 'EVENING', floor: true,
             earliestMinutes: EVENING_FLOOR_MINUTES, deadlineMinutes: null };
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

  /* THE ENVELOPE IS NOT THE PROMISE (5.0H.44).

     `start` and `end` above are the OUTER BOUNDS of what the customer said.
     For a single window they are the promise exactly. For every other kind
     they are dangerously wrong, because the gap in the middle disappears:

       "anytime except 11-1"     envelope 6:00-20:00   — the excluded hours
                                                          are inside it
       "8-9 or 4-5"              envelope 8:00-17:00   — noon is inside it

     This function returned only the envelope, and the adapter — the one caller
     that builds what the solver is actually given — wrapped it as the single
     acceptable interval. So 5.0H.43's exclusion fix reached parseCommitment()
     and checkCommitments() and stopped one function short of the code that
     plans the route. A customer who said "anytime except 11-1" was scheduled
     at 12:02, in the middle of the only hours they ruled out: the original
     inverted-exclusion bug, still live in the path that mattered.

     The engine has always been able to handle this — fitIntoIntervals() in
     schedule.ts walks a list and waits for the next window to open. It was
     simply never handed the list. Now it is.

     `intervals` is the promise. `start`/`end` stay for callers that genuinely
     want the envelope (a display range, a sort key), and are now documented as
     the envelope so nobody mistakes one for the other again. */
  const intervals = Array.isArray(c.intervals) && c.intervals.length
    ? c.intervals.map((iv) => ({ start: iv.start, end: iv.end }))
    : [{ start, end }];

  return { start, end, intervals, kind: c.kind, text: c.text, measures: measuresOf(c, intervals) };
}

/* ARRIVE INSIDE IT, OR BE DONE BY IT? (planner-fit-1, owner 2026-10-24 night).
 *
 * Since 5.0H.43 every customer window has meant "there AND finished inside it", which is right for a real
 * appointment ("8 to 10", "12 to 2") and wrong for the window every website order carries: the website's own
 * 8:00am-6:00pm (or 10-6, 8-7) is the customer saying when somebody can be home, not a deadline for the last
 * stick to be stacked. Read as a finish, an 8-6 customer could not be reached after 5:05 for a 55-minute Junior,
 * and on Sunday 10/25 that hour at the end of the day was what kept two customers off the plan. The day-before
 * text already says "arriving between ...", and promise-arrival-1 already judges that text by arrival.
 *
 * THE RULE, in one place, for every reader (planner, approval preflight, the route card's "keeps the promise",
 * live risk, the day-before window, ROLLING's walk):
 *
 *   ARRIVAL   a single window at least WIDE_WINDOW_MINUTES long (the website's day-long availability): the
 *             driver ARRIVES inside it; the visit may run past its end.
 *   FINISH    everything else keeps the 5.0H.43 rule, arrive inside and be finished by the end: a narrow window
 *             (a real appointment), a "before 11" / "by 11" / "not after 11" (an explicit done-by), several
 *             windows or an exclusion (a gap the customer is away for has to be respected by the whole visit).
 *
 * The threshold is a judgement, written down so it can be argued with: six hours separates every website
 * default HSF has seen (8-5, 8-6, 10-6, 8-7) from every appointment it has been given (8-10, 12-2, 10-12). */
export const WIDE_WINDOW_MINUTES = 6 * 60;
export const MEASURES = Object.freeze({ ARRIVAL: 'ARRIVAL', FINISH: 'FINISH' });
function measuresOf(c, intervals) {
  if (!c || c.kind !== 'WINDOW' || (c.excluded && c.excluded.length) || c.doneBy) return MEASURES.FINISH;
  if (!Array.isArray(intervals) || intervals.length !== 1) return MEASURES.FINISH;
  return intervals[0].end - intervals[0].start >= WIDE_WINDOW_MINUTES ? MEASURES.ARRIVAL : MEASURES.FINISH;
}

/* The latest a visit taking `serviceMinutes` may FINISH inside `iv`, under the window's measure. Every reader that
   used to compare a finish to `iv.end` compares it to this instead, so an arrival window lets the visit run on. */
export function finishLimit(iv, measures, serviceMinutes = 0) {
  return Number(iv.end) + (measures === MEASURES.ARRIVAL ? Math.max(0, Number(serviceMinutes) || 0) : 0);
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
    /* THE WHOLE VISIT MUST FIT INSIDE THE WINDOW (5.0H.43, owner rule).

       This compared ARRIVAL against the deadline, so a 55-minute Junior
       arriving at 8:55 into an 8-9 window came back MET — while the driver
       actually pulled away at 9:50, fifty minutes after the customer said they
       had to be gone. A broken promise the system reported as green.

       When a customer says 8-9 they mean HSF is there and finished inside that
       hour. So the test is arrival >= start AND arrival + service <= end, and
       with several windows offered the earliest one the whole visit fits into
       is chosen. */
    const service = Number(st.service_minutes) || 0;
    let windowChosen = null;
    let windowTooShort = null;

    /* planner-fit-1: a wide website window is kept by the ARRIVAL (finishLimit). */
    const measures = c ? measuresOf(c, c.intervals) : MEASURES.FINISH;
    if (c && c.kind !== 'PREFERENCE' && Array.isArray(c.intervals) && c.intervals.length) {
      let bestNoFit = null;
      for (const iv of c.intervals) {
        const arriveAt = Math.max(clockNow, iv.start);
        if (arriveAt + service <= finishLimit(iv, measures, service)) { windowChosen = { ...iv, arriveAt }; break; }
        /* Remember whether ANY window was long enough at all — "we cannot get
           there in time" and "you only gave us thirty minutes" are different
           problems with different repairs. */
        if (bestNoFit === null || (iv.end - iv.start) > (bestNoFit.end - bestNoFit.start)) {
          bestNoFit = iv;
        }
      }
      if (!windowChosen && bestNoFit && measures !== MEASURES.ARRIVAL && (bestNoFit.end - bestNoFit.start) < service) {
        windowTooShort = bestNoFit;
      }
      if (windowChosen) clockNow = windowChosen.arriveAt;
      else if (c.intervals.length) clockNow = Math.max(clockNow, c.intervals[0].start);
    } else if (c && c.kind !== 'PREFERENCE' &&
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
    } else if (c && Array.isArray(c.intervals) && c.intervals.length) {
      /* Multi-window: the verdict is simply whether a window was found that the
         WHOLE visit fits inside. */
      verdict = windowChosen ? 'MET' : 'LATE';
      if (!windowChosen) {
        const finish = clock(arrival + service);
        conflicts.push({
          stop_id: st.id, customer_name: st.customer_name,
          commitment: c.text,
          estimated_arrival: clock(arrival),
          estimated_finish: finish,
          windows_offered: c.intervals.map((iv) => clock(iv.start) + '-' + clock(iv.end)),
          what: windowTooShort
            ? 'This delivery takes about ' + service + ' minutes, but ' +
              st.customer_name + ' only gave us from ' + clock(windowTooShort.start) +
              ' to ' + clock(windowTooShort.end) + '.'
            : (c.intervals.length > 1
                ? st.customer_name + ' can take us ' +
                  c.intervals.map((iv) => clock(iv.start) + '-' + clock(iv.end)).join(' or ') +
                  ', and the route cannot finish inside any of them.'
                : 'The route reaches ' + st.customer_name + ' at ' + clock(arrival) +
                  ' and would finish at ' + finish + ', after the ' + c.text +
                  ' they were promised.'),
          fix: windowTooShort
            ? 'Ask for a wider time, or move this customer to another day.'
            : 'Move this customer earlier on the route, give them to a driver ' +
              'with a lighter morning, or ask for another time.'
        });
      }
    } else if (c && (c.deadlineMinutes !== null || c.earliestMinutes !== null)) {
      /* BEFORE / AFTER. The same rule applies: "before 11" means finished by
         eleven, not still unloading at ten to twelve. */
      const finishAt = arrival + service;
      const late = c.deadlineMinutes !== null && finishAt > c.deadlineMinutes;
      const early = c.earliestMinutes !== null && arrival < c.earliestMinutes;
      verdict = late ? 'LATE' : (early ? 'EARLY' : 'MET');
      if (late || early) {
        conflicts.push({
          stop_id: st.id, customer_name: st.customer_name,
          commitment: c.text,
          estimated_arrival: clock(arrival),
          estimated_finish: clock(finishAt),
          what: late
            ? 'The route reaches ' + st.customer_name + ' at ' + clock(arrival) +
              ' and would finish at ' + clock(finishAt) + ', after the ' +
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
