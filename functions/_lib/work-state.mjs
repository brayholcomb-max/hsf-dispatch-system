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

export const WORK_STATES = [
  'UNPAIRED', 'PAIRED_IDLE', 'TODAY_ASSIGNED_NOT_STARTED', 'ACTIVE_PRODUCTION', 'CLOSED'
];

/* The words a person reads. Deliberately not the enum: "NOT WORKING" is the
   answer to the question somebody is actually asking. */
export const WORK_STATE_WORDS = {
  UNPAIRED: 'No phone',
  PAIRED_IDLE: 'Not working',
  TODAY_ASSIGNED_NOT_STARTED: 'Not started',
  ACTIVE_PRODUCTION: 'Working now',
  CLOSED: 'Finished'
};

/* Only ACTIVE_PRODUCTION is working. Everything else, including a driver who
   has a route on their phone and has not left the barn, is not. */
export const isWorking = (state) => state === 'ACTIVE_PRODUCTION';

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

  const device = await db.prepare(
    `SELECT id, last_seen_at FROM driver_devices
      WHERE driver_id = ? AND active = 1
      ORDER BY COALESCE(last_seen_at, created_at) DESC LIMIT 1`
  ).bind(id).first();
  if (!device) return blank('UNPAIRED', day, 'No phone is paired to this driver');

  /* THE ONE ROUTE THAT COULD MEAN WORK: approved, this driver's, this day,
     production. A draft, a canceled route, yesterday's and tomorrow's are all
     excluded by this WHERE clause rather than by a later check somebody could
     forget. */
  const route = await db.prepare(
    `SELECT id, status, version, route_date, data_mode, practice_session_id
       FROM routes
      WHERE driver_id = ? AND route_date = ? AND status = 'APPROVED'
        AND practice_session_id IS NULL
        AND (data_mode IS NULL OR data_mode = 'PRODUCTION')
      ORDER BY version DESC LIMIT 1`
  ).bind(id, day).first();

  if (!route) {
    return {
      state: 'PAIRED_IDLE', working: false, words: WORK_STATE_WORDS.PAIRED_IDLE,
      why: 'This phone is set up, and there is no approved route for ' + day + '.',
      date: day, device_id: device.id, route_id: null, route_version: null,
      started_at: null, closed_at: null
    };
  }

  const departure = await db.prepare(
    `SELECT departed_at, released_at, blocked_reason FROM route_departures WHERE route_id = ?`
  ).bind(route.id).first();

  const stops = await db.prepare(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN status IN ('COMPLETE', 'CANCELED') THEN 1 ELSE 0 END) AS settled
       FROM route_stops WHERE route_id = ?`
  ).bind(route.id).first();

  const total = Number((stops && stops.total) || 0);
  const settled = Number((stops && stops.settled) || 0);
  const everythingSettled = total > 0 && settled >= total;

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
      why: 'That was ' + day + '. A day in the past is finished whatever the phone last said.',
      date: day, device_id: device.id, route_id: route.id, route_version: route.version,
      started_at: departure.departed_at, closed_at: departure.departed_at,
      closed_by: 'DAY_ROLLED'
    };
  }

  if (everythingSettled) {
    return {
      state: 'CLOSED', working: false, words: WORK_STATE_WORDS.CLOSED,
      why: 'Every stop is done or called off.',
      date: day, device_id: device.id, route_id: route.id, route_version: route.version,
      started_at: departure.departed_at, closed_at: null, closed_by: 'ROUTE_COMPLETE'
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
  const out = new Map();
  for (const id of driverIds || []) out.set(id, await workStateFor(db, id, opts));
  return out;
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
