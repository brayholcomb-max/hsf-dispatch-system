/* WHAT "WORKING" MEANS, DECIDED ON THE SERVER (5.0H.58, Phase 3).

   THE FAILURE THIS EXISTS TO REMOVE. The owner opened the Driver app on his
   own phone, tapped into the departure checklist to look at it, and from then
   on the app described him as working. Nothing had happened: no route, no
   truck, no barn, no customer. `app.js` set `shift.startedAt = Date.now()` in
   the handler that OPENS the checklist screen, and everything downstream —
   the shift line, the driver's own name in a "current shift" card — read that
   timestamp as the answer to "is this person working".

   Two separate mistakes, and the second is the one worth naming:

     1. NAVIGATION WAS TREATED AS WORK. Opening a screen is not starting a
        shift. Neither is reading a route, looking at the map, opening a
        customer card, being given an assignment, or practising.

     2. THE PHONE WAS THE AUTHORITY. `startedAt` is a number in localStorage.
        Nothing validated it, nothing else could see it, and nothing could
        contradict it. A false "working" on one phone was unfalsifiable.

   SO THE STATE IS DERIVED HERE, FROM FACTS THE SERVER HOLDS:

     UNPAIRED                     no active device for this driver
     PAIRED_IDLE                  a phone, but no approved route today
     TODAY_ASSIGNED_NOT_STARTED   an approved route today, not departed
     ACTIVE_PRODUCTION            departed, and the day is not finished
     CLOSED                       every stop is settled, or the day has rolled

   EXPLICIT_START is the transition between the third and the fourth, and it
   has exactly one door: POST /api/driver/readiness with action DEPART. That
   endpoint is where every precondition is checked, and `route_departures`
   is the record it leaves. Nothing else may open a production session.

   PRACTICE IS NOT PRODUCTION, ANYWHERE. Every query below filters
   `practice_session_id IS NULL` and `data_mode = 'PRODUCTION'`, so a route
   built in Practice or by a test fixture cannot make anybody working. */

import { businessToday } from './business-date.mjs';
import { dayCloseFor } from './day-close.mjs';

export const WORK_STATES = [
  'UNPAIRED', 'PAIRED_IDLE', 'TODAY_ASSIGNED_NOT_STARTED', 'ACTIVE_PRODUCTION',
  /* 5.0H.66. DELIVERIES BEING DONE IS NOT THE DAY BEING DONE. This state used
     not to exist, so the moment the last stop went COMPLETE the server said
     CLOSED — with HSF's cash still in the truck, the shirt still on the driver,
     and closed_at set to null. The driver is not delivering and is not
     finished, and that is a real place to be for the twenty minutes it takes
     to drive back. */
  'DELIVERIES_DONE_CLOSEOUT_OPEN',
  'CLOSED'
];

/* The words a person reads. Deliberately not the enum: "NOT WORKING" is the
   answer to the question somebody is actually asking. */
export const WORK_STATE_WORDS = {
  UNPAIRED: 'No phone',
  PAIRED_IDLE: 'Not working',
  TODAY_ASSIGNED_NOT_STARTED: 'Not started',
  ACTIVE_PRODUCTION: 'Working now',
  DELIVERIES_DONE_CLOSEOUT_OPEN: 'Heading back',
  CLOSED: 'Finished'
};

/* Only ACTIVE_PRODUCTION is working. Everything else, including a driver who
   has a route on their phone and has not left the barn, is not.

   A DRIVER IN CLOSEOUT IS NOT "WORKING" EITHER (5.0H.66). They have no
   customer left and nothing HSF is waiting on them to deliver. Overloading
   this boolean to cover the drive home would have put every finished driver
   back on the Operator's screen as active work. */
export const isWorking = (state) => state === 'ACTIVE_PRODUCTION';

/* Deliveries are finished — for a route summary, a money screen, anything that
   asks "is there still a customer waiting". True for both of the last two
   states, and the reason they are separate rather than one. */
export const deliveriesDone = (state) =>
  state === 'DELIVERIES_DONE_CLOSEOUT_OPEN' || state === 'CLOSED';

/* THE THINGS THAT LOOK LIKE STARTING AND ARE NOT. Kept as a list because it
   is the requirement, and because a test can walk it. */
export const NOT_A_START = [
  'OPEN_THE_APP', 'OPEN_THE_CHECKLIST', 'COMPLETE_THE_CHECKLIST', 'PREVIEW_A_ROUTE',
  'VIEW_THE_MAP', 'OPEN_A_CUSTOMER', 'RECEIVE_AN_ASSIGNMENT', 'OPEN_AN_OLD_ROUTE',
  'OPEN_A_FUTURE_ROUTE', 'OPEN_A_DRAFT_ROUTE', 'OPEN_A_CANCELED_ROUTE',
  'OPEN_A_SUPERSEDED_ROUTE', 'ENTER_PRACTICE', 'COMPLETE_PRACTICE', 'LEAVE_PRACTICE'
];

/* ---------------------------------------------------------------------------
   THE READ
   --------------------------------------------------------------------------- */

/* `date` is the driver's own local delivery date. The caller supplies it —
   the server's UTC clock is an hour ahead of Georgia for part of every night,
   and a route is a day in Georgia, not a day in UTC. */
export async function workStateFor(db, driverId, { date, now = Date.now() } = {}) {
  const id = String(driverId || '').trim();
  const day = String(date || businessToday(now));
  if (!id) return blank('UNPAIRED', day, 'No driver');

  /* The phone and the route are asked for together, and so are the three facts about the route
     further down (OCP1): two round trips per driver instead of five. The rules are unchanged. */
  const deviceP = db.prepare(
    `SELECT id, last_seen_at FROM driver_devices
      WHERE driver_id = ? AND active = 1
      ORDER BY COALESCE(last_seen_at, created_at) DESC LIMIT 1`
  ).bind(id).first();
  deviceP.catch(() => {});

  /* THE ONE ROUTE THAT COULD MEAN WORK: approved, this driver's, this day,
     production. A draft, a canceled route, yesterday's and tomorrow's are all
     excluded by this WHERE clause rather than by a later check somebody could
     forget. */
  const routeP = db.prepare(
    `SELECT id, status, version, route_date, data_mode, practice_session_id
       FROM routes
      WHERE driver_id = ? AND route_date = ? AND status = 'APPROVED'
        AND practice_session_id IS NULL
        AND (data_mode IS NULL OR data_mode = 'PRODUCTION')
      ORDER BY version DESC LIMIT 1`
  ).bind(id, day).first();
  routeP.catch(() => {});
  const device = await deviceP;
  if (!device) return blank('UNPAIRED', day, 'No phone is paired to this driver');
  const route = await routeP;
  if (!route) return decideWorkState({ day, now, device, route: null });

  /* THE ONLY THING THAT CLOSES A DAY (5.0H.66) is `close`: one row, written by an explicit
     FINISH DAY on the phone. Its absence is not an inference that something is wrong — it is
     simply nobody having closed the day yet. */
  const [departure, close, stops] = await Promise.all([
    db.prepare(
      `SELECT departed_at, released_at, blocked_reason FROM route_departures WHERE route_id = ?`
    ).bind(route.id).first(),
    dayCloseFor(db, route.id),
    db.prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status IN ('COMPLETE', 'CANCELED') THEN 1 ELSE 0 END) AS settled
         FROM route_stops WHERE route_id = ?`
    ).bind(route.id).first()
  ]);
  return decideWorkState({ day, now, device, route, departure, close, stops });
}

/* THE RULE, APART FROM THE READ (operator-p0-operability-1).

   The decision was welded to its five queries, so a screen that asks about forty drivers paid
   forty times the round trips: the Drivers & Trucks roster was that screen, and on D1 from a
   Pages Function each round trip is tens to hundreds of milliseconds. The facts are now gathered
   either one driver at a time (workStateFor) or for every driver at once (workStatesBatch), and
   both hand them to this one function, so the two can never disagree about what "working" means. */
export function decideWorkState({ day, now = Date.now(), device, route, departure = null, close = null, stops = null }) {
  if (!route) {
    return {
      state: 'PAIRED_IDLE', working: false, words: WORK_STATE_WORDS.PAIRED_IDLE,
      why: 'This phone is set up, and there is no approved route for ' + day + '.',
      date: day, device_id: device.id, route_id: null, route_version: null,
      started_at: null, closed_at: null
    };
  }

  const total = Number((stops && stops.total) || 0);
  const settled = Number((stops && stops.settled) || 0);
  const everythingSettled = total > 0 && settled >= total;

  /* A DAY SOMEBODY CLOSED IS CLOSED, whatever else is missing (5.0H.66).
     Checked BEFORE the departure record, deliberately. A close is a durable
     fact a driver created at the end of the day; a missing departure row is an
     absence, and it has an ordinary cause — the DEPART request was made at a
     barn with no signal and its queued event has not landed yet. Reading the
     absence as "never started" would report a finished Saturday as one that
     never happened. */
  if (close) {
    return {
      state: 'CLOSED', working: false, words: WORK_STATE_WORDS.CLOSED,
      why: 'Closed at ' + close.closed_at +
        (close.return_kind === 'BARN' ? ', back at the barn.'
          : close.return_kind === 'HANDOFF'
            ? ', handed off at ' + (close.return_label || 'another location') + '.'
            : '.'),
      date: day, device_id: device.id, route_id: route.id, route_version: route.version,
      started_at: departure ? departure.departed_at : null,
      closed_at: close.closed_at, closed_by: 'FINISH_DAY', day_close: close,
      stops_total: total, stops_settled: settled
    };
  }

  if (!departure || !departure.departed_at) {
    return {
      state: 'TODAY_ASSIGNED_NOT_STARTED', working: false,
      words: WORK_STATE_WORDS.TODAY_ASSIGNED_NOT_STARTED,
      why: everythingSettled
        ? 'Every stop on this route is settled and nobody left the barn.'
        : 'The route is on their phone. They have not left the barn.',
      date: day, device_id: device.id, route_id: route.id, route_version: route.version,
      started_at: null, closed_at: null,
      blocked_reason: (departure && departure.blocked_reason) || null
    };
  }

  /* THE DAY HAS ROLLED. A session still open on a past date is not somebody
     working through the night; it is a day nobody closed. Reported as CLOSED
     with the reason, never as work in progress. */
  const today = businessToday(now);
  if (day < today) {
    return {
      state: 'CLOSED', working: false, words: WORK_STATE_WORDS.CLOSED,
      why: close
        ? 'That was ' + day + ', and it was closed at ' + close.closed_at + '.'
        : 'That was ' + day + '. A day in the past is finished whatever the phone last said.',
      date: day, device_id: device.id, route_id: route.id, route_version: route.version,
      started_at: departure.departed_at,
      /* A REAL CLOSE TIME WHEN THERE IS ONE. Using the departure time as the
         close time — which is what this did — said every driver finished the
         moment they left the barn. */
      closed_at: close ? close.closed_at : departure.departed_at,
      closed_by: close ? 'FINISH_DAY' : 'DAY_ROLLED',
      day_close: close || null
    };
  }

  /* THE DAY IS CLOSED WHEN SOMEBODY CLOSED IT (5.0H.66), and not before.

     This branch used to return CLOSED on `everythingSettled` alone, with
     `closed_at: null` and `closed_by: 'ROUTE_COMPLETE'` — a finished day with
     no finish time, decided by the last delivery rather than by the driver.
     (The close itself is handled above, before the departure check.) */
  if (everythingSettled) {
    return {
      state: 'DELIVERIES_DONE_CLOSEOUT_OPEN', working: false,
      words: WORK_STATE_WORDS.DELIVERIES_DONE_CLOSEOUT_OPEN,
      why: 'Every stop is done or called off, and the day has not been closed yet. ' +
           'HSF property and money come back before it is.',
      date: day, device_id: device.id, route_id: route.id, route_version: route.version,
      started_at: departure.departed_at, closed_at: null, closed_by: null,
      day_close: null, stops_total: total, stops_settled: settled
    };
  }

  return {
    state: 'ACTIVE_PRODUCTION', working: true, words: WORK_STATE_WORDS.ACTIVE_PRODUCTION,
    why: 'They left the barn at ' + departure.departed_at + ' and the route is not finished.',
    date: day, device_id: device.id, route_id: route.id, route_version: route.version,
    started_at: departure.departed_at, closed_at: null,
    stops_total: total, stops_settled: settled
  };
}

/* Many drivers at once, in a constant number of round trips (operator-p0-operability-1): the phones
   and the day's routes for every driver together, then the departures, closes and stop counts for
   every route together. Same facts, same decideWorkState, per driver. */
export async function workStatesBatch(db, driverIds, { date, now = Date.now() } = {}) {
  const day = String(date || businessToday(now));
  const ids = [...new Set((driverIds || []).map((x) => String(x || '').trim()).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const chunksOf = (xs) => { const c = []; for (let i = 0; i < xs.length; i += 80) c.push(xs.slice(i, i + 80)); return c; };
  const marks = (xs) => xs.map(() => '?').join(',');

  const deviceRows = [], routeRows = [];
  await Promise.all(chunksOf(ids).map(async (c) => {
    const [dv, rt] = await Promise.all([
      db.prepare(
        `SELECT driver_id, id, last_seen_at, created_at FROM driver_devices
          WHERE active = 1 AND driver_id IN (${marks(c)})
          ORDER BY COALESCE(last_seen_at, created_at) DESC`
      ).bind(...c).all(),
      db.prepare(
        `SELECT id, driver_id, status, version, route_date, data_mode, practice_session_id
           FROM routes
          WHERE route_date = ? AND status = 'APPROVED'
            AND practice_session_id IS NULL
            AND (data_mode IS NULL OR data_mode = 'PRODUCTION')
            AND driver_id IN (${marks(c)})
          ORDER BY version DESC`
      ).bind(day, ...c).all()
    ]);
    deviceRows.push(...((dv && dv.results) || []));
    routeRows.push(...((rt && rt.results) || []));
  }));
  /* The first row per driver is the latest, exactly as the single read's LIMIT 1 picks it. */
  const deviceBy = new Map();
  for (const r of deviceRows) if (!deviceBy.has(String(r.driver_id))) deviceBy.set(String(r.driver_id), r);
  const routeBy = new Map();
  for (const r of routeRows) if (!routeBy.has(String(r.driver_id))) routeBy.set(String(r.driver_id), r);

  const routeIds = ids.filter((id) => deviceBy.has(id) && routeBy.has(id)).map((id) => routeBy.get(id).id);
  const depBy = new Map(), closeBy = new Map(), stopsBy = new Map();
  await Promise.all(chunksOf(routeIds).map(async (c) => {
    const [dep, cl, st] = await Promise.all([
      db.prepare(`SELECT route_id, departed_at, released_at, blocked_reason FROM route_departures
                   WHERE route_id IN (${marks(c)})`).bind(...c).all(),
      db.prepare(`SELECT * FROM route_day_close WHERE route_id IN (${marks(c)})`).bind(...c).all(),
      db.prepare(`SELECT route_id, COUNT(*) AS total,
                         SUM(CASE WHEN status IN ('COMPLETE', 'CANCELED') THEN 1 ELSE 0 END) AS settled
                    FROM route_stops WHERE route_id IN (${marks(c)}) GROUP BY route_id`).bind(...c).all()
    ]);
    for (const r of (dep && dep.results) || []) depBy.set(r.route_id, r);
    for (const r of (cl && cl.results) || []) closeBy.set(r.route_id, r);
    for (const r of (st && st.results) || []) stopsBy.set(r.route_id, r);
  }));

  for (const id of ids) {
    const device = deviceBy.get(id);
    if (!device) { out.set(id, blank('UNPAIRED', day, 'No phone is paired to this driver')); continue; }
    const route = routeBy.get(id) || null;
    out.set(id, decideWorkState({ day, now, device, route,
      departure: route ? (depBy.get(route.id) || null) : null,
      close: route ? (closeBy.get(route.id) || null) : null,
      stops: route ? (stopsBy.get(route.id) || null) : null }));
  }
  return out;
}

function blank(state, day, why) {
  return {
    state, working: false, words: WORK_STATE_WORDS[state], why,
    date: day, device_id: null, route_id: null, route_version: null,
    started_at: null, closed_at: null
  };
}

/* Many drivers at once, for the Operator's screens. One query per driver is
   fine at HSF's size and keeps the rule in exactly one place. */
export async function workStatesFor(db, driverIds, opts = {}) {
  return workStatesBatch(db, driverIds, opts);
}

/* ---------------------------------------------------------------------------
   THE TRANSITION
   --------------------------------------------------------------------------- */

/* WHAT AN EXPLICIT START HAS TO SATISFY, checked in one place so the endpoint
   cannot drift from the state machine that reads its result. Returns null when
   the driver may start, or a refusal naming exactly what is missing.

   Readiness itself is NOT checked here — `readinessState()` already owns that,
   it produces the sentence a driver reads, and duplicating it would give two
   answers to one question. This covers the rest of the preconditions. */
export function startRefusal({ route, driverId, date, prior, requestedVersion }) {
  if (!route) return { reason: 'NO_ROUTE', says: 'There is no route to start.' };
  if (route.driver_id !== driverId) {
    return { reason: 'NOT_YOUR_ROUTE', says: 'That is not your route.' };
  }
  if (route.status !== 'APPROVED') {
    return { reason: 'ROUTE_NOT_APPROVED',
      says: 'That route has not been approved yet. Nothing was changed.' };
  }
  if (route.practice_session_id) {
    return { reason: 'PRACTICE_ROUTE',
      says: 'That is a practice route. Nothing in Practice starts a real day.' };
  }
  if (route.data_mode && route.data_mode !== 'PRODUCTION') {
    return { reason: 'NOT_PRODUCTION',
      says: 'That route is not a production route.' };
  }

  /* THE DATE THE DRIVER IS ACTUALLY STANDING IN. A route for next Saturday is
     not started today by tapping the wrong button, and a route from last
     Saturday is not restarted at all. */
  const routeDay = String(route.route_date || '');
  const day = String(date || '');
  if (routeDay && day && routeDay !== day) {
    return { reason: 'WRONG_DAY',
      says: routeDay > day
        ? 'That route is for ' + routeDay + '. It cannot be started today.'
        : 'That route was for ' + routeDay + '. A day in the past cannot be started again.' };
  }

  /* THE VERSION ON THE PHONE. Starting against a plan that has been replaced
     puts a driver on a route nobody is expecting them to run. */
  if (requestedVersion !== undefined && requestedVersion !== null &&
      Number(requestedVersion) !== Number(route.version)) {
    return { reason: 'STALE_VERSION',
      says: 'Your phone has version ' + requestedVersion + ' and the route is now version ' +
        route.version + '. Let it update, then leave.' };
  }

  /* ALREADY STARTED IS NOT AN ERROR. A double tap, a retry after a tunnel, a
     second tab and a replayed offline queue all arrive here, and every one of
     them means the same thing as the first. The caller writes idempotently. */
  if (prior && prior.departed_at) {
    return { reason: 'ALREADY_STARTED', already: true,
      says: 'You already left the barn at ' + prior.departed_at + '.' };
  }
  return null;
}
