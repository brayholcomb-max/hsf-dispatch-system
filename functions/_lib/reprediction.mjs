/* WHERE THE DAY IS ACTUALLY GOING — projected from what has already happened.
 *
 * On Thursday the planner says the Millers get their wood at 2:15. On Saturday
 * the first load takes twenty minutes longer to stack than anyone expected, the
 * second customer is not home, and by eleven o'clock the 2:15 is fiction. Until
 * now nothing noticed. The plan kept saying 2:15 because the plan was written
 * on Thursday, and the first person to find out was the customer.
 *
 * This projects the rest of the day forward from the last thing that actually
 * happened, so the operator learns at eleven what used to arrive as a phone
 * call at two.
 *
 * ── RE-PREDICT IS NOT RE-PLAN ─────────────────────────────────────────────
 *
 * This is the distinction the whole module is built around, so it is worth
 * being blunt about it.
 *
 *   RE-PLAN changes the day. Different order of stops, different driver,
 *   different loads. It is a decision, it needs the operator, and it produces a
 *   new approved route version that the drivers' phones must pick up.
 *
 *   RE-PREDICT changes nothing. Same stops, same order, same driver, same
 *   loads. Only the expected CLOCK TIMES move, because the day is running late.
 *
 * So this module is a pure function. It reads the frozen baseline and the
 * events that have been reported, and it returns a projection. It writes
 * nothing, it touches no route version, and no phone is told to re-download
 * anything. If a driver is an hour behind, that is information for the operator
 * — possibly information that a re-plan is WORTH DOING — but the re-plan is a
 * separate, deliberate, operator-approved act. A route version means somebody
 * approved something. Traffic is not somebody.
 *
 * ── WHAT IT IS ALLOWED TO KNOW ────────────────────────────────────────────
 *
 * There is no GPS here, no location stream, and nothing watching a truck's
 * speed. HSF's drivers are teenagers with their own phones, and continuous
 * tracking is both a thing nobody agreed to and a battery cost on a device the
 * business does not own. The evidence used is exactly what a driver already
 * taps: arrived, delivered, done. Those are facts he chose to report.
 *
 * Which means the projection is honest about being a projection. It is
 * PROJECTED FROM TODAY'S REPORTED PROGRESS — the plan's own travel and service
 * estimates, restarted from the last real timestamp. It is NOT a live traffic
 * ETA, and it must never be labelled as one, because no live traffic data is
 * involved. Calling an extrapolation a traffic ETA would be inventing a source.
 */

import { commitmentInterval, finishLimit } from './commitments.mjs';

/* Every projected time carries this, so no screen can present a guess as an
   observation and no screen can present an extrapolation as a traffic feed. */
export const BASIS = {
  ACTUAL: 'ACTUAL',                 /* a driver reported it; this one is fact */
  PROJECTED: 'PROJECTED_FROM_REPORTED_PROGRESS',
  PLANNED: 'APPROVED_PLAN'          /* nothing has happened yet to revise it */
};

/* The label a human sees. Deliberately not "ETA" and deliberately not
   "live": both would claim a data source HSF does not have. */
export const BASIS_LABEL = {
  ACTUAL: 'actual',
  PROJECTED_FROM_REPORTED_PROGRESS: 'projected from today’s progress',
  APPROVED_PLAN: 'as planned'
};

/* How late is worth saying out loud. Under a quarter hour is inside the
   promise window the customer was given anyway, so reporting it would be
   noise dressed up as an alert. */
export const LATE_THRESHOLD_MINUTES = 15;

/* And how late is worth interrupting somebody about. */
export const SERIOUS_LATE_MINUTES = 45;

/* HOW LONG SILENCE MEANS "WE DO NOT KNOW" RATHER THAN "HE IS LATE".
 *
 * These are two genuinely different states and conflating them produces a
 * confident lie. If the last thing anyone heard was a delivery at 10:12 and it
 * is now two o'clock, the truck is not necessarily an hour and a half behind —
 * the phone may have been in a dead zone since eleven, which happens on these
 * roads constantly. Projecting forward from a four-hour-old fact and printing
 * "90 MINUTES BEHIND" states as a measurement something that is a guess.
 *
 * So past this much silence the day reports NO_RECENT_REPORT and says when it
 * last heard anything. "You have not heard from Lowell since 10:12" is a thing
 * Harlan can act on. "90 minutes behind" invented from nothing is not. */
export const STALE_REPORT_MINUTES = 90;

/* ---------------------------------------------------------------------------
   Time helpers. Minutes from local midnight throughout, matching the scheduler.
   --------------------------------------------------------------------------- */
export function minutesFromClock(text) {
  if (text === null || text === undefined) return null;
  const m = String(text).match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  if (!(h >= 0 && h <= 23 && mi >= 0 && mi <= 59)) return null;
  return h * 60 + mi;
}

export function clockFromMinutes(min) {
  if (min === null || min === undefined || !Number.isFinite(min)) return null;
  const wrapped = ((Math.round(min) % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60), mi = wrapped % 60;
  return String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0');
}

/* THE BUSINESS TIMEZONE. Every planned time in this system is a local
   wall-clock time — 9:00 means nine in the morning in Ball Ground, Georgia —
   while every stored timestamp is UTC, because the Driver app stamps events
   with `new Date().toISOString()` and a Worker runs in UTC.

   Reading the hour straight out of an ISO string is therefore wrong by the
   whole UTC offset, and wrong in the direction that matters: a delivery at
   13:02Z is 9:02 in the morning here, and treating it as 13:02 would report an
   on-time driver as four hours late and put every remaining customer's
   projection into the evening. Converted properly, once, here. */
const BUSINESS_TZ = 'America/New_York';

function localParts(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (isNaN(d.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: BUSINESS_TZ,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false
    }).formatToParts(d);
    const get = (t) => (parts.find((p) => p.type === t) || {}).value;
    const h = Number(get('hour')), mi = Number(get('minute'));
    if (!Number.isFinite(h) || !Number.isFinite(mi)) return null;
    return {
      date: get('year') + '-' + get('month') + '-' + get('day'),
      minutes: (h % 24) * 60 + mi
    };
  } catch { return null; }
}

/* An event's local time. `client_created_at` is when the driver's phone says he
   tapped it, which is the fact we want; `server_received_at` is when the tap
   reached us, which on a bad signal can be hours later and would make a driver
   look late for a delivery he made on time. So the phone's clock wins, and the
   server's time is only the fallback when the phone did not send one.

   A phone clock can of course be wrong. An event whose LOCAL date is not the
   route's date is not usable as a position in that route's timeline and is
   dropped rather than trusted — note that this is judged after the timezone
   conversion, so a delivery at 8pm on Saturday (which is Sunday in UTC) is
   still Saturday's. */
export function eventMinutes(event, dateISO) {
  const raw = event.client_created_at || event.server_received_at || null;
  if (!raw) return null;
  const local = localParts(raw);
  if (!local) return null;
  const want = event.local_date || dateISO;
  if (want && local.date !== want) return null;
  return local.minutes;
}

/* ---------------------------------------------------------------------------
   THE PROJECTION.

   Inputs are deliberately plain data, not database rows, so this is testable
   without a database and cannot accidentally write anything.

     stops   [{ route_stop_id, order_id, name, stop_sequence, status,
                planned_arrival_min, planned_departure_min,
                time_commitment, load_index,
                actual_arrival_min, actual_departure_min }]
     nowMin  minutes from midnight, the moment the projection is being made for

   Every stop comes back with a `projected_arrival_min` and the BASIS that
   produced it, so the caller never has to guess which numbers are facts.
   --------------------------------------------------------------------------- */
export function reproject(stops, opts = {}) {
  const nowMin = opts.nowMin === undefined || opts.nowMin === null ? null : Number(opts.nowMin);
  const ordered = (stops || []).slice().sort(
    (a, b) => Number(a.stop_sequence || 0) - Number(b.stop_sequence || 0));

  /* THE ANCHOR: the latest thing that actually happened.

     Everything after it is projected forward from it using the plan's own
     durations. This is the whole model, and it is chosen deliberately over
     computing a "rate" from the driver's morning. With three or four
     observations a rate is noise — one chatty customer becomes a 40% slowdown
     applied to the entire afternoon — and the learning layer already exists to
     turn many Saturdays into revised durations properly. What today can tell us
     honestly is simply WHERE HE IS AND WHEN HE GOT THERE. */
  let anchorIndex = -1, anchorMin = null;
  ordered.forEach((s, i) => {
    const dep = num(s.actual_departure_min);
    const arr = num(s.actual_arrival_min);
    const observed = dep !== null ? dep : arr;
    if (observed !== null) { anchorIndex = i; anchorMin = observed; }
  });

  /* A driver who is simply LATE STARTING is behind before any stop is done, and
     the anchor cannot see it because nothing has been reported yet. The clock
     itself is the evidence: if the first stop was due at 9:00 and it is 9:40
     with nothing reported, the day is forty minutes behind. */
  const out = [];
  let carry = null;      /* the running projected clock */
  let slipMinutes = 0;   /* how far behind the baseline the projection has drifted */

  /* Has anything actually diverged from the approved plan yet? Until it has,
     the plan IS the projection and every stop should say so. Walking the
     schedule forward reproduces the same times either way, but labelling those
     times "projected" would tell the operator that something has been revised
     when nothing has happened at all. */
  let deviated = false;

  for (let i = 0; i < ordered.length; i++) {
    const s = ordered[i];
    const plannedArr = num(s.planned_arrival_min);
    const plannedDep = num(s.planned_departure_min);
    const actualArr = num(s.actual_arrival_min);
    const actualDep = num(s.actual_departure_min);

    let arrival, basis;
    /* The driver's own pace, before any wait for a window: what "running ahead" is measured by. */
    let paceArrival = null;

    if (actualArr !== null) {
      arrival = actualArr;
      basis = BASIS.ACTUAL;
      deviated = true;
      carry = actualDep !== null ? actualDep : actualArr + serviceOf(s, plannedArr, plannedDep);
    } else if (i <= anchorIndex) {
      /* A stop before the anchor with no arrival of its own — skipped, or its
         event never made it. It has no projected time, because inventing one
         would put a number on a delivery nobody reported. */
      arrival = null;
      basis = null;
    } else {
      /* Projected. Walk forward from wherever the carry currently is, using the
         planned gap between this stop and the last one. */
      const prev = i > 0 ? ordered[i - 1] : null;
      const prevPlannedDep = prev ? num(prev.planned_departure_min) : null;
      const gap = (plannedArr !== null && prevPlannedDep !== null)
        ? Math.max(0, plannedArr - prevPlannedDep)
        : null;

      if (carry === null) {
        /* Nothing has happened yet. The plan stands, unless the clock has
           already passed the planned arrival — in which case the day is late by
           the amount of time that has elapsed past it. */
        if (plannedArr === null) { arrival = null; basis = null; }
        else if (nowMin !== null && nowMin > plannedArr) {
          /* The clock alone is evidence: due at 9:00, it is 10:30, nothing
             reported. That is a deviation even though no button was pressed. */
          arrival = nowMin; basis = BASIS.PROJECTED; deviated = true;
        } else { arrival = plannedArr; basis = BASIS.PLANNED; }
      } else if (gap !== null) {
        arrival = carry + gap;
        basis = deviated ? BASIS.PROJECTED : BASIS.PLANNED;
      } else if (plannedArr !== null) {
        arrival = Math.max(carry, plannedArr);
        basis = deviated ? BASIS.PROJECTED : BASIS.PLANNED;
      } else {
        arrival = null; basis = null;
      }

      /* A projection can never be in the past. If the driver is standing at a
         stop right now, the next one cannot be projected for ten minutes ago. */
      if (arrival !== null && nowMin !== null && arrival < nowMin) {
        arrival = nowMin;
        basis = BASIS.PROJECTED;
        deviated = true;
      }
      /* A DRIVER AHEAD OF THE PLAN WAITS FOR THE WINDOW (OCP1). The window's start is the
         earliest ARRIVAL: the planner already makes a driver wait at the kerb rather than knock
         early, so a projection that walks forward from an early morning must wait too — at this
         stop, and for every stop after it. Only for the window the approved plan aimed at: a
         plan outside every window is a broken promise and stays one. */
      if (arrival !== null && plannedArr !== null && s.time_commitment) {
        const iv = commitmentInterval(s.time_commitment);
        const aimed = iv && iv.intervals && iv.intervals.find((r) => plannedArr >= r.start && plannedArr <= r.end);
        if (aimed && arrival < aimed.start) { paceArrival = arrival; arrival = aimed.start; }
      }
      if (arrival !== null) carry = arrival + serviceOf(s, plannedArr, plannedDep);
    }

    const delta = (arrival !== null && plannedArr !== null) ? arrival - plannedArr : null;
    const paceDelta = paceArrival !== null && plannedArr !== null ? paceArrival - plannedArr : delta;
    if (paceDelta !== null && basis !== BASIS.PLANNED) slipMinutes = paceDelta;

    out.push({
      route_stop_id: s.route_stop_id,
      order_id: s.order_id,
      name: s.name || '',
      stop_sequence: Number(s.stop_sequence || 0),
      status: s.status || 'PENDING',
      load_index: s.load_index === undefined ? null : s.load_index,
      planned_arrival_min: plannedArr,
      planned_departure_min: plannedDep,
      planned_service_minutes: num(s.planned_service_minutes),
      planned_arrival: clockFromMinutes(plannedArr),
      projected_arrival_min: arrival,
      projected_arrival: clockFromMinutes(arrival),
      basis,
      basis_label: basis ? BASIS_LABEL[basis] : null,
      /* Positive means later than promised. */
      delta_minutes: delta,
      ...promiseRisk(s, arrival, plannedArr)
    });
  }

  return { stops: out, ...daySummary(out, slipMinutes, nowMin, anchorMin) };
}

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/* How long this stop takes, from the baseline. Falls back to nothing rather
   than a made-up default: a stop with no planned duration contributes no time,
   which keeps the projection conservative instead of confidently wrong. */
function serviceOf(stop, plannedArr, plannedDep) {
  if (plannedArr !== null && plannedDep !== null && plannedDep >= plannedArr) {
    return plannedDep - plannedArr;
  }
  const explicit = num(stop.planned_service_minutes);
  return explicit === null ? 0 : explicit;
}

/* ---------------------------------------------------------------------------
   WHOSE PROMISE IS NOW AT RISK.

   The point of projecting at all. A customer who said "before noon" and is now
   projected for 12:40 is the thing the operator needs to see, while there is
   still time to call.

   The window is read through commitmentInterval() — the ONE reader of a
   customer's promised time. A second interpretation of "morning" living in this
   file is exactly the class of bug that made the planner and the approval
   preflight disagree, and it is not being reintroduced here.
   --------------------------------------------------------------------------- */
function promiseRisk(stop, arrival, plannedArr) {
  /* Only a COMMITMENT can be broken. `time_window` is the operator's soft
     preference ("morning"), and commitmentInterval() deliberately returns null
     for those, so a preference can never raise an alarm here — the same rule
     the planner and the approval preflight follow. */
  const text = stop.time_commitment || '';
  const iv = text ? commitmentInterval(text) : null;
  if (!iv || arrival === null) {
    return { promise: text || null, promise_kept: null, promise_risk: null };
  }

  /* EVERY window the customer offered, not the span between the first and the
     last — the distinction that let a "anytime except 11-1" customer be
     scheduled at noon. See commitmentInterval() in commitments.mjs. */
  const ranges = iv.intervals;
  if (!ranges || !ranges.length) {
    return { promise: text, promise_kept: null, promise_risk: null };
  }

  /* Service-contained, the same semantic the planner and the preflight use: the
     delivery has to FINISH inside the window, not merely start inside it. */
  const finish = arrival + serviceOf(stop, plannedArr, num(stop.planned_departure_min));

  /* planner-fit-1: a wide website window is kept by the arrival (commitments.mjs finishLimit). */
  const fits = ranges.some((r) => arrival >= r.start && finish <= finishLimit(r, iv.measures, finish - arrival));
  if (fits) return { promise: text, promise_kept: true, promise_risk: null };

  /* By how much is it missed? The smallest overrun across the alternatives the
     customer offered, because they only need one of them to work. */
  const overrun = Math.min(...ranges.map((r) => {
    const limit = finishLimit(r, iv.measures, finish - arrival);
    if (finish > limit) return finish - limit;
    if (arrival < r.start) return r.start - arrival;   /* too early is a miss too */
    return 0;
  }));

  return {
    promise: text,
    promise_kept: false,
    promise_risk: {
      minutes_over: overrun,
      hard: true,
      severity: overrun >= SERIOUS_LATE_MINUTES ? 'CRITICAL' : 'WARN'
    }
  };
}

/* ---------------------------------------------------------------------------
   The one-line answer: is today fine?
   --------------------------------------------------------------------------- */
function daySummary(projected, slipMinutes, nowMin, anchorMin) {
  const remaining = projected.filter((s) => String(s.status).toUpperCase() === 'PENDING');
  const done = projected.filter((s) => String(s.status).toUpperCase() === 'COMPLETE');
  const atRisk = projected.filter(
    (s) => s.promise_risk && s.promise_risk.hard &&
           String(s.status).toUpperCase() === 'PENDING');

  const lastProjected = projected.reduce(
    (m, s) => (s.projected_arrival_min !== null && s.projected_arrival_min > m
      ? s.projected_arrival_min : m), -Infinity);
  const lastPlanned = projected.reduce(
    (m, s) => (s.planned_arrival_min !== null && s.planned_arrival_min > m
      ? s.planned_arrival_min : m), -Infinity);

  const behind = Math.round(slipMinutes || 0);

  /* SILENCE IS NOT LATENESS. If the last report is hours old, the projection
     past it is extrapolation from a stale fact and must not be dressed up as a
     measurement — see STALE_REPORT_MINUTES. The distinction matters because the
     two call for different actions: "he is behind" means warn the customers,
     "we have not heard from him since 10:12" means call the driver. */
  const silentFor = (anchorMin !== null && anchorMin !== undefined && nowMin !== null)
    ? Math.max(0, nowMin - anchorMin) : null;
  const stale = silentFor !== null && silentFor > STALE_REPORT_MINUTES &&
                remaining.length > 0;

  return {
    now_min: nowMin,
    stops_total: projected.length,
    stops_done: done.length,
    stops_remaining: remaining.length,
    /* Positive = running late. This is the number the operator actually wants. */
    running_behind_minutes: behind,
    running_state: stale ? 'NO_RECENT_REPORT'
      : behind >= SERIOUS_LATE_MINUTES ? 'SERIOUSLY_BEHIND'
      : behind >= LATE_THRESHOLD_MINUTES ? 'BEHIND'
      : behind <= -LATE_THRESHOLD_MINUTES ? 'AHEAD'
      : 'ON_TRACK',
    /* When anybody last heard anything, and how long ago that was. Null means
       nothing has been reported at all today. */
    last_report: clockFromMinutes(anchorMin === undefined ? null : anchorMin),
    minutes_since_report: silentFor,
    /* True when the projection past the last report is extrapolation over a
       long silence. A screen showing these times should say so. */
    projection_is_stale: stale,
    projected_finish: Number.isFinite(lastProjected) ? clockFromMinutes(lastProjected) : null,
    planned_finish: Number.isFinite(lastPlanned) ? clockFromMinutes(lastPlanned) : null,
    promises_at_risk: atRisk.map((s) => ({
      order_id: s.order_id, name: s.name,
      promise: s.promise,
      projected_arrival: s.projected_arrival,
      minutes_over: s.promise_risk.minutes_over,
      severity: s.promise_risk.severity
    })),
    /* Said in full every time it is returned, so no caller can present this as
       something it is not. */
    disclosure: 'Projected from reported driver progress and the approved plan’s ' +
      'own travel and service estimates. Not a live traffic ETA — no live ' +
      'traffic or location data is used.',
    creates_route_version: false
  };
}

/* HSF's clock. Minutes from local midnight in the business timezone, which is
   the timezone every planned time is expressed in. A Worker runs in UTC, so
   asking `new Date()` for the hour directly would have the whole day four or
   five hours out and would report a driver as wildly late at 8am. */
export function nowMinutesLocal(iso) {
  const local = localParts(iso);
  return local ? local.minutes : null;
}

/* The business-local calendar date, so a caller can ask "is this route today?"
   with the same clock the projections use. */
export function localDate(iso) {
  const local = localParts(iso);
  return local ? local.date : null;
}

/* ---------------------------------------------------------------------------
   THE LIVE VIEW, PER DRIVER, READ FROM THE DATABASE.

   Read-only by construction: this issues SELECTs and nothing else. There is no
   write path in this file at all, which is the cheapest possible guarantee that
   a projection can never turn into an approval.
   --------------------------------------------------------------------------- */
export async function liveProgress(db, date, opts = {}) {
  /* THE CLOCK ONLY COUNTS ON THE DAY ITSELF.
   *
   * The wall clock is real evidence — a stop due at 9:00 with nothing reported
   * at 10:30 is genuinely half an hour behind — but only if today IS the
   * delivery day. TODAY is routinely asked about NEXT Saturday, and comparing
   * this evening's clock against next Saturday's nine o'clock would report a
   * day that has not started as nine hours late, with every customer's promise
   * flagged as broken, before anybody has loaded a truck.
   *
   * So off the day, there is no clock: the projection rests only on what has
   * actually been reported, which for a future Saturday is nothing at all —
   * and "nothing has happened yet, this is the plan" is the truth. */
  const isToday = date === localDate();
  const nowMin = opts.nowMin !== undefined && opts.nowMin !== null
    ? Number(opts.nowMin)
    : (isToday ? nowMinutesLocal() : null);

  const { results: rows = [] } = await db.prepare(
    `SELECT s.id AS route_stop_id, s.order_id, s.stop_sequence, s.status,
            s.load_index, s.planned_arrival_min, s.planned_departure_min,
            r.id AS route_id, r.driver_id, r.status AS route_status,
            d.display_name AS driver_name,
            o.customer_name, o.time_commitment, o.time_window
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       LEFT JOIN drivers d ON d.id = r.driver_id
       LEFT JOIN orders o ON o.id = s.order_id
      WHERE r.route_date = ? AND r.status = 'APPROVED'
      ORDER BY r.driver_id, s.stop_sequence`
  ).bind(date).all();

  if (!rows.length) {
    return { date, now_min: nowMin, is_delivery_day: isToday, drivers: [],
             promises_at_risk: [], any_behind: false, creates_route_version: false };
  }

  const { results: events = [] } = await db.prepare(
    `SELECT e.route_stop_id, e.event_type, e.client_created_at, e.server_received_at
       FROM completion_events e
       JOIN route_stops s ON s.id = e.route_stop_id
       JOIN routes r ON r.id = s.route_id
      WHERE r.route_date = ? AND r.status = 'APPROVED'
        AND e.event_type IN ('ARRIVED', 'DELIVERED', 'COMPLETE')`
  ).bind(date).all();

  const actuals = actualsFromEvents(events, date);

  const byDriver = new Map();
  for (const r of rows) {
    if (!byDriver.has(r.driver_id)) {
      byDriver.set(r.driver_id, {
        driver_id: r.driver_id, driver_name: r.driver_name || '', stops: []
      });
    }
    const a = actuals.get(r.route_stop_id) || null;
    byDriver.get(r.driver_id).stops.push({
      route_stop_id: r.route_stop_id,
      order_id: r.order_id,
      name: r.customer_name || '',
      stop_sequence: r.stop_sequence,
      status: r.status,
      load_index: r.load_index,
      planned_arrival_min: r.planned_arrival_min,
      planned_departure_min: r.planned_departure_min,
      time_commitment: r.time_commitment || '',
      time_window: r.time_window || '',
      actual_arrival_min: a ? a.arrival : null,
      actual_departure_min: a ? a.departure : null
    });
  }

  const drivers = [];
  const atRisk = [];
  for (const d of byDriver.values()) {
    const projection = reproject(d.stops, { nowMin });
    drivers.push({ driver_id: d.driver_id, driver_name: d.driver_name, ...projection });
    for (const p of projection.promises_at_risk) {
      atRisk.push({ ...p, driver_id: d.driver_id, driver_name: d.driver_name });
    }
  }

  return {
    date,
    now_min: nowMin,
    /* False when this is a plan for a day that has not arrived. Every screen
       reading `running_behind_minutes` should know which it is looking at. */
    is_delivery_day: isToday,
    drivers,
    /* Worst first: the customer whose promise is furthest gone is the call to
       make first. */
    promises_at_risk: atRisk.sort((a, b) => b.minutes_over - a.minutes_over),
    any_behind: drivers.some((d) => d.running_state === 'BEHIND' ||
                                    d.running_state === 'SERIOUSLY_BEHIND'),
    any_silent: drivers.some((d) => d.running_state === 'NO_RECENT_REPORT'),
    disclosure: drivers.length ? drivers[0].disclosure : null,
    /* Restated at every level, because every level is somewhere a screen might
       read it and conclude the day had been re-planned. */
    creates_route_version: false
  };
}

/* ---------------------------------------------------------------------------
   Turning stored rows into the plain input above. Kept here so every caller
   reads events the same way, and so the "which timestamp counts" decision is
   made exactly once.
   --------------------------------------------------------------------------- */
export function actualsFromEvents(events, dateISO) {
  const byStop = new Map();
  for (const e of (events || [])) {
    const id = e.route_stop_id;
    if (!id) continue;
    const min = eventMinutes(e, dateISO);
    if (min === null) continue;
    const type = String(e.event_type || '').toUpperCase();
    const cur = byStop.get(id) || { arrival: null, departure: null };

    /* ARRIVED is the arrival. If a driver never taps arrived but does tap
       delivered, the delivery timestamp is the only evidence there is, and
       using it as the arrival would overstate how late he was — so it sets the
       departure and the arrival is left unknown rather than guessed. */
    if (type === 'ARRIVED') {
      cur.arrival = cur.arrival === null ? min : Math.min(cur.arrival, min);
    } else if (type === 'DELIVERED' || type === 'COMPLETE') {
      cur.departure = cur.departure === null ? min : Math.max(cur.departure, min);
    }
    byStop.set(id, cur);
  }
  return byStop;
}
