/* WHERE THE TRUCKS ARE — the rules, in one place (5.0H.50).
 *
 * This file is the authority on four questions, and nothing else in the system
 * is allowed to answer them:
 *
 *   1. Is HSF allowed to be collecting location right now?   (the session)
 *   2. Is this sample believable?                            (quarantine)
 *   3. How old is "now"?                                     (staleness)
 *   4. What is this driver actually doing?                   (status)
 *
 * The reason they live together is that every one of them has been got wrong in
 * a shipped product somewhere: tracking that never stops, a map that draws a
 * teleport as a drive, a dot that looks live and is forty minutes old, and a
 * status derived from GPS that contradicts what the driver typed. Keeping the
 * policy in one auditable place is the only way the tests can hold it.
 *
 * NOTHING HERE MARKS A DELIVERY. Location is evidence about travel. The
 * business facts — arrived, parked, delivered, paid — come from the driver's
 * own actions and nowhere else. A geofence may SUGGEST; it never records. */

import { businessToday } from './business-date.mjs';

/* ---------------------------------------------------------------------------
   STALENESS
   ---------------------------------------------------------------------------
   A dot on a map makes an implicit claim about the present. These thresholds
   are what makes the claim honest, and the words are the ones the Operator
   shows — not "stale", which means nothing to a person waiting on a truck. */
export const FRESH_SECONDS = 180;      /* under three minutes: just say the time */
export const AGING_SECONDS = 600;      /* three to ten: say how long ago */
                                       /* over ten: say the update is delayed */

export function freshness(sampleAtIso, now = Date.now()) {
  if (!sampleAtIso) {
    return { state: 'NONE', age_seconds: null,
             says: 'No location yet', stale: true };
  }
  const t = Date.parse(sampleAtIso);
  if (!Number.isFinite(t)) {
    return { state: 'NONE', age_seconds: null, says: 'No location yet', stale: true };
  }
  const age = Math.max(0, Math.round((now - t) / 1000));
  if (age <= FRESH_SECONDS) {
    return { state: 'FRESH', age_seconds: age, says: clockOf(t), stale: false };
  }
  if (age <= AGING_SECONDS) {
    return { state: 'AGING', age_seconds: age,
             says: 'Last update ' + humanAge(age) + ' ago', stale: false };
  }
  return { state: 'STALE', age_seconds: age,
           says: 'Location update delayed — last seen ' + humanAge(age) + ' ago',
           stale: true };
}

export function humanAge(seconds) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 90) return s + ' sec';
  const m = Math.round(s / 60);
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60), rem = m % 60;
  return h + 'h' + (rem ? ' ' + rem + 'm' : '');
}

function clockOf(ms) {
  try {
    return new Date(ms).toLocaleTimeString('en-US',
      { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
  } catch { return new Date(ms).toISOString().slice(11, 16); }
}

/* ---------------------------------------------------------------------------
   QUARANTINE — a phone that lies is still a phone
   ---------------------------------------------------------------------------
   Consumer GPS jumps. Coming out of a tunnel, a phone will happily report a
   position eleven miles away with an accuracy of two kilometres, and if that
   sample is treated as the truck's position then the map shows a driver in the
   next county, the ETA collapses, and — worse — the travel-learning model
   records a leg that never happened.

   Samples are never discarded. A rejected sample that vanished would make the
   next bug unprovable. It is stored, marked, and excluded from anything that
   matters. */

/* Faster than this and it is not a pickup truck on a Georgia county road: 55
   metres per second is 123 mph. Deliberately generous — the point is to catch
   teleports, not speeding, and HSF does not police driver speed (Part 35). */
export const MAX_PLAUSIBLE_MPS = 55;
/* A fix this vague cannot place a truck on a road. */
export const MAX_USABLE_ACCURACY_M = 500;
/* Phone clocks drift; two minutes into the future is drift, an hour is wrong. */
export const MAX_CLOCK_SKEW_SECONDS = 120;

export function classifySample(sample, previousGood, now = Date.now()) {
  const lat = Number(sample.lat), lng = Number(sample.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
      lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { quality: 'QUARANTINED', reason: 'IMPOSSIBLE_COORDINATES' };
  }
  /* 0,0 is the Atlantic. It is what a broken location library sends. */
  if (lat === 0 && lng === 0) {
    return { quality: 'QUARANTINED', reason: 'NULL_ISLAND' };
  }
  const at = Date.parse(sample.recorded_at || sample.at || '');
  if (!Number.isFinite(at)) {
    return { quality: 'QUARANTINED', reason: 'NO_TIMESTAMP' };
  }
  if (at - now > MAX_CLOCK_SKEW_SECONDS * 1000) {
    return { quality: 'QUARANTINED', reason: 'TIMESTAMP_IN_FUTURE' };
  }
  const acc = sample.accuracy_m === null || sample.accuracy_m === undefined
    ? null : Number(sample.accuracy_m);
  if (acc !== null && Number.isFinite(acc) && acc > MAX_USABLE_ACCURACY_M) {
    return { quality: 'QUARANTINED', reason: 'ACCURACY_TOO_POOR' };
  }
  if (previousGood) {
    const prevAt = Date.parse(previousGood.recorded_at);
    const dt = (at - prevAt) / 1000;
    /* Only forward-in-time pairs say anything about speed. An out-of-order
       sample from a queue that drained late is history, not a teleport. */
    if (Number.isFinite(dt) && dt > 0.5) {
      const metres = haversineMetres(previousGood.lat, previousGood.lng, lat, lng);
      if (metres / dt > MAX_PLAUSIBLE_MPS) {
        return { quality: 'QUARANTINED', reason: 'IMPOSSIBLE_JUMP' };
      }
    }
  }
  return { quality: 'GOOD', reason: null };
}

export function haversineMetres(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/* ---------------------------------------------------------------------------
   CADENCE — Life360-like usefulness without Life360's battery bill
   ---------------------------------------------------------------------------
   Harlan needs to know where a truck is, not to watch it move continuously. A
   fix every forty-five seconds while driving put the dot within about half a
   mile of the truck at all times. live-track-1 (owner 2026-11-13, "full live
   tracking ... how fast they're moving and everything") moved driving and
   closing-in to every 20 s, the floor both the web page and the iPhone app
   already enforce: about a fifth of a mile at 40 mph, speed readings three
   times as often, and a stop's arrival known to within 20 s. Parked stays
   rare, which is where a phone spends most of its day. The iPhone app (build 4)
   takes the cadence from the server's answer, so this reaches it without a new
   build.

   BEST IN CLASS (owner 2026-11-13 night: "really, really accurate, like the
   finest in the industry and even better"): driving, a fix every 10 s or every
   25 m, whichever comes first, at the highest accuracy; parked or at a stop,
   every 60 s. The web page applies 10 s. The iPhone app (build 4) applies the
   same server cadence but keeps its own built-in 20 s floor (HSFLocationCore
   floorSeconds) and iOS's 25 m distance filter, so on the iPhone it is every 20 s
   driving and nothing while parked, until a new build lowers that floor.

   The phone applies this; the server states it so the two cannot drift apart
   and so the policy is testable without a phone. */
export const CADENCE = {
  /* Driving: often enough that the dot is never badly wrong. */
  MOVING:      { every_seconds: 10,  or_metres: 25 },
  /* Parked at a customer, or sitting at the barn: rarely. */
  STATIONARY:  { every_seconds: 60,  or_metres: 50 },
  /* Closing on the next customer or the reload, where the ETA matters most. */
  NEAR_TARGET: { every_seconds: 10,  or_metres: 25 },
  /* Nothing is ever sampled faster than this, whatever the state says. */
  FLOOR_SECONDS: 10,
  /* Under this distance from the next target, NEAR_TARGET applies. */
  NEAR_TARGET_METRES: 400,
  /* At or above this speed the driver is moving. 2 m/s is a brisk walk. */
  MOVING_MPS: 2
};

/* A FIX THIS VAGUE STILL DRAWS THE DOT, BUT NEVER COUNTS (live-track-1, owner 2026-11-13 night). Speed, miles, moving
   and stopped time, the long stops and the stop visits read only fixes at or better than this; the dot on the map is
   the newest believable fix whatever its accuracy (under MAX_USABLE_ACCURACY_M), with its +/- shown. */
export const MATH_ACCURACY_M = 50;
export function accurateForMath(sample) {
  const a = sample && sample.accuracy_m;
  if (a === null || a === undefined || a === '') return true;   // no accuracy reported: nothing to hold against it
  const n = Number(a);
  return !Number.isFinite(n) || n <= MATH_ACCURACY_M;
}

export function cadenceFor({ speed_mps = null, metres_to_target = null } = {}) {
  if (metres_to_target !== null && Number.isFinite(metres_to_target) &&
      metres_to_target <= CADENCE.NEAR_TARGET_METRES) {
    return { mode: 'NEAR_TARGET', ...CADENCE.NEAR_TARGET };
  }
  if (speed_mps !== null && Number.isFinite(speed_mps) && speed_mps >= CADENCE.MOVING_MPS) {
    return { mode: 'MOVING', ...CADENCE.MOVING };
  }
  return { mode: 'STATIONARY', ...CADENCE.STATIONARY };
}

/* ---------------------------------------------------------------------------
   THE SESSION — tracking belongs to work, and to nothing else
   --------------------------------------------------------------------------- */

/* A session with no sample for this long is assumed finished. A driver who
   forgets to close out must not leave HSF collecting location into the evening,
   and the tail of such a session is quarantined rather than believed. */
export const SESSION_IDLE_TIMEOUT_MINUTES = 90;

export function sessionShouldEnd(session, { now = Date.now(), today = null } = {}) {
  if (!session || session.ended_at) return null;
  const day = today || businessToday(now);
  if (String(session.delivery_date) < day) {
    return { ended_by: 'DAY_ROLLED',
             why: 'The delivery date has passed and the route was never closed.' };
  }
  const last = Date.parse(session.last_sample_at || session.started_at);
  if (Number.isFinite(last) &&
      now - last > SESSION_IDLE_TIMEOUT_MINUTES * 60 * 1000) {
    return { ended_by: 'STALE_TIMEOUT',
             why: 'Nothing has been heard from this phone for ' +
                  SESSION_IDLE_TIMEOUT_MINUTES + ' minutes.' };
  }
  return null;
}

/* ---------------------------------------------------------------------------
   STATUS — what a person would say the driver is doing
   ---------------------------------------------------------------------------
   Derived from the driver's own reported events first, and location only as a
   qualifier. The words are the ones Harlan would use; there is no state-machine
   vocabulary on this screen. */
export function driverStatus({ stops = [], legs = [], departed = false,
                               routeComplete = false, freshnessState = 'NONE',
                               nextStopName = null, atReload = false } = {}) {
  const done = stops.filter((s) => s.status === 'COMPLETED' || s.status === 'COMPLETE').length;
  const total = stops.length;

  if (routeComplete || (total > 0 && done === total)) {
    return { code: 'ROUTE_COMPLETE', says: 'Route complete' };
  }
  if (!departed) {
    /* AN EVENT FACT, NOT A LOCATION ONE. The driver has not reported leaving,
       and that is true however old the last fix is. */
    return { code: 'AT_BARN', says: 'Loading at the barn' };
  }
  /* EVERY PRESENT-TENSE INFERENCE BELOW THIS LINE NEEDS A RECENT POSITION.
     "Reloading" read off a twenty-five-minute-old fix is the same overclaim as
     "Driving to Peter" — it says HSF knows what the driver is doing now. */
  if (atReload && freshnessState !== 'STALE') {
    return { code: 'RELOADING', says: 'Reloading', present_tense: true };
  }
  /* WHAT HSF KNOWS, AND NOT A WORD MORE (5.0H.51, Part 10).
   *
   * With a position twenty-five minutes old, "Driving to Peter Ellery" is a
   * guess dressed as an observation. HSF knows where the truck WAS and what the
   * plan SAYS happens next; it does not know what the driver is doing now.
   *
   * An earlier version printed the delay twice and dropped the useful fact; the
   * correction over-steered and printed a present-tense claim the evidence does
   * not support. Fresh evidence says what is happening. Stale evidence says
   * what is planned, in the future tense, and the screen shows the age beside
   * it. */
  if (freshnessState === 'STALE') {
    /* SAID ONCE. The panel's first line is already the age of the position and
       the line under this one is already what the plan says next, so a bare
       "Location delayed" here was the same fact a third time. With nothing to
       add, this says nothing. */
    return nextStopName
      ? { code: 'PLANNED_NEXT', says: 'Next planned: ' + nextStopName,
          location_stale: true, present_tense: false }
      : { code: 'LOCATION_STALE', says: null, location_stale: true,
          present_tense: false };
  }
  return nextStopName
    ? { code: 'DRIVING', says: 'Driving to ' + nextStopName, present_tense: true }
    : { code: 'ON_ROUTE', says: 'On the route', present_tense: true };
}

/* ---------------------------------------------------------------------------
   HOW THE OPERATOR IS ALLOWED TO DESCRIBE ALL THIS
   ---------------------------------------------------------------------------
   One sentence per provider, so the map can never imply a continuity the
   platform does not give it. The web fallback is not background tracking and
   the screen must not pretend otherwise. */
export const PROVIDER_WORDS = {
  NATIVE_BACKGROUND: 'Live location from the Driver app, including while the ' +
                     'phone is locked.',
  WEB_FOREGROUND:    'Location updates only while the Driver app is open on ' +
                     'the phone. Not continuous.',
  MANUAL_TEST:       'Test location. Not a real driver.',
  NONE:              'No live location. Progress is what the driver reported.'
};
