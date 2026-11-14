/* WHAT A DRIVER IS DOING, HOW FAST, AND WHEN HSF LAST HEARD (driver-location-1).
 *
 * Owner, 2026-10-05: "Lyle has to be able to track their location. We can store data on them,
 * on how fast they're moving, as well as know what they're doing at all times."
 *
 * Pure rules, no database: `where-trucks.mjs` loads the rows and hands them here, so every
 * sentence the Operator reads can be tested without a server.
 *
 * FOUR ANSWERS, FROM TWO KINDS OF EVIDENCE, NEVER MIXED UP:
 *
 *   activity   what the driver is doing. From the driver's OWN app events (loaded, left the barn,
 *              arrived, completed, back at the barn, finished the day). Location never invents an
 *              activity: a truck parked in a driveway is not "at stop 3" until the driver says so.
 *   motion     how fast the truck is going, or how long it has been still. From positions only.
 *   seen       how old the newest position is, and why there is none: app closed (the phone said
 *              so), no update (silent), day finished.
 *   summary    moving, stopped and dark time for the day, idle stretches of 20 minutes or more
 *              with where they happened. Dark time (the phone was not reporting) is never counted
 *              as moving or as stopped.
 *
 * A WEB PHONE ONLY REPORTS WHILE THE APP IS OPEN. Every answer here is written so that silence
 * reads as silence: "App closed since 10:42", never a dot that looks current. */

import { haversineMetres, humanAge, FRESH_SECONDS, AGING_SECONDS, accurateForMath } from './location.mjs';
import { businessClock } from './business-date.mjs';

export const MPS_TO_MPH = 2.236936;
/* At or above this the truck is moving. 2 m/s is a brisk walk, and the same threshold the
   sampling cadence uses (CADENCE.MOVING_MPS). */
export const MOVING_MPS = 2;
/* Two fixes this close are the same place. Phone GPS wanders 10-50 m standing still. */
export const STOP_RADIUS_M = 120;
/* Movement under this between two fixes is jitter, not driving. */
export const JITTER_M = 35;
/* Owner: idle gaps of more than 20 minutes, with where. */
export const IDLE_GAP_MINUTES = 20;
/* A stretch with no position longer than this is DARK: nothing is claimed about it. Long enough
   that the stationary cadence (one fix every 3 minutes) never trips it. */
export const DARK_GAP_SECONDS = 600;
/* The trail sent to the Operator. A day is a few hundred fixes; the screen needs the shape. */
export const MAX_TRAIL_POINTS = 400;

export function mph(mps) {
  const n = num(mps);
  return n === null ? null : Math.round(n * MPS_TO_MPH);
}

/* A clock time in words, on the ONE business clock (business-date.mjs businessClock): this file
   reads the time, it does not hold a timezone policy of its own (business-date suite, ops-lane-1). */
export function clock(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return null;
  return businessClock(t);
}

function minutesWords(seconds) {
  const m = Math.max(0, Math.round(seconds / 60));
  if (m < 1) return 'under a minute';
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60), rem = m % 60;
  return h + ' h' + (rem ? ' ' + rem + ' min' : '');
}

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/* ---------------------------------------------------------------------------
   SPEED — the phone's if it gave one, otherwise worked out from the last fix
   ---------------------------------------------------------------------------
   iPhone Safari usually reports no speed at all; Android Chrome reports one while moving. When
   the phone gives none, the distance from the previous good fix over the time between them is
   the speed, provided the two are close enough in time to mean anything. Jitter inside the
   phone's own accuracy is not movement. */
export function speedFor(sample, previous) {
  /* A FIX WORSE THAN 50 m SAYS NOTHING ABOUT SPEED (live-track-1): neither its own figure nor distance from it. */
  if (!accurateForMath(sample)) return { speed_mps: null, basis: 'NONE' };
  const dev = num(sample && sample.speed_mps);
  if (dev !== null && dev >= 0) return { speed_mps: round2(dev), basis: 'DEVICE' };
  if (previous && accurateForMath(previous)) {
    const dt = (Date.parse(sample.recorded_at) - Date.parse(previous.recorded_at)) / 1000;
    if (Number.isFinite(dt) && dt >= 5 && dt <= DARK_GAP_SECONDS) {
      const d = haversineMetres(Number(previous.lat), Number(previous.lng),
                                Number(sample.lat), Number(sample.lng));
      const noise = Math.min(100, Math.max(JITTER_M, num(sample.accuracy_m) || 0,
                                                     num(previous.accuracy_m) || 0));
      return { speed_mps: round2(d <= noise ? 0 : d / dt), basis: 'COMPUTED' };
    }
  }
  return { speed_mps: null, basis: 'NONE' };
}

function round2(n) { return Math.round(n * 100) / 100; }

/* ---------------------------------------------------------------------------
   ACTIVITY — replayed from the driver's own events
   ---------------------------------------------------------------------------
   `model` is { stops, events, departedAt, closedAt }:
     stops  [{ stop_id, order_id, customer_name, load_index, status }] in driving order
     events [{ at, kind, stop_id?, load? }] — kind is a completion event type
            (STARTED_DRIVING, ARRIVED, PARKED, DELIVERED, PAYMENT, COMPLETE) or a load event
            (LOAD_STARTED, LOAD_CONFIRMED, LEFT_BARN, RETURNED_TO_BARN, RETURNED_TO_HANDOFF)
   The answer is what was true just after the last event at or before `at`. */
export const ACTIVITY = {
  NOT_STARTED: 'NOT_STARTED',
  AT_BARN_LOADING: 'AT_BARN_LOADING',
  DRIVING_TO_STOP: 'DRIVING_TO_STOP',
  AT_STOP: 'AT_STOP',
  RETURNING: 'RETURNING',
  RELOADING: 'RELOADING',
  BACK_AT_BARN: 'BACK_AT_BARN',
  DAY_FINISHED: 'DAY_FINISHED'
};

const AT_STOP_EVENTS = ['ARRIVED', 'PARKED', 'DELIVERED', 'PAYMENT', 'PHOTO'];

export function activityTimeline({ stops = [], events = [], departedAt = null, closedAt = null } = {}) {
  const list = events
    .filter((e) => e && Number.isFinite(Date.parse(e.at)))
    .map((e) => ({ ...e, kind: String(e.kind || '').toUpperCase(), t: Date.parse(e.at) }));
  if (departedAt && Number.isFinite(Date.parse(departedAt))) {
    list.push({ kind: 'DEPARTED', at: departedAt, t: Date.parse(departedAt), load: 1 });
  }
  if (closedAt && Number.isFinite(Date.parse(closedAt))) {
    list.push({ kind: 'DAY_CLOSED', at: closedAt, t: Date.parse(closedAt) });
  }
  /* Stable: two events in the same second keep the order a day happens in. */
  const rank = { LOAD_STARTED: 0, LOAD_CONFIRMED: 1, DEPARTED: 2, LEFT_BARN: 3, STARTED_DRIVING: 4,
                 ARRIVED: 5, PARKED: 6, DELIVERED: 7, PAYMENT: 8, PHOTO: 9, COMPLETE: 10,
                 RETURNED_TO_BARN: 11, RETURNED_TO_HANDOFF: 11, DAY_CLOSED: 12 };
  list.sort((a, b) => (a.t - b.t) || ((rank[a.kind] ?? 9) - (rank[b.kind] ?? 9)));
  const ordered = stops.map((s, i) => ({ ...s, number: i + 1,
    load_index: num(s.load_index) || 1,
    canceled: String(s.status || '').toUpperCase() === 'CANCELED' }));
  return { stops: ordered, events: list };
}

export function activityAt(timeline, atMs = Date.now()) {
  const { stops = [], events = [] } = timeline || {};
  const done = new Set();
  const stopById = new Map(stops.map((s) => [s.stop_id, s]));
  const open = (s) => !s.canceled && !done.has(s.stop_id);
  const nextOpen = (fromLoad) => stops.find((s) => open(s) && s.load_index >= fromLoad) || null;
  let state = { code: ACTIVITY.NOT_STARTED, since: null };
  let left = false;

  for (const e of events) {
    if (e.t > atMs) break;
    const stop = e.stop_id ? stopById.get(e.stop_id) : null;
    switch (e.kind) {
      case 'LOAD_STARTED':
      case 'LOAD_CONFIRMED': {
        const load = num(e.load) || 1;
        if (state.code === ACTIVITY.DAY_FINISHED) break;
        state = load > 1 || left
          ? { code: ACTIVITY.RELOADING, load, since: e.at }
          : { code: ACTIVITY.AT_BARN_LOADING, load, since: e.at };
        break;
      }
      case 'DEPARTED':
      case 'LEFT_BARN': {
        if (state.code === ACTIVITY.DAY_FINISHED) break;
        /* DEPARTED and LEFT_BARN for load 1 are the same moment told twice. */
        if (left && (num(e.load) || 1) === 1 &&
            state.code !== ACTIVITY.RELOADING && state.code !== ACTIVITY.BACK_AT_BARN &&
            state.code !== ACTIVITY.AT_BARN_LOADING) break;
        left = true;
        const target = nextOpen(num(e.load) || 1);
        state = target
          ? { code: ACTIVITY.DRIVING_TO_STOP, stop: target, implied: true, since: e.at }
          : { code: ACTIVITY.RETURNING, to: 'BARN', since: e.at };
        break;
      }
      case 'STARTED_DRIVING':
        if (stop && state.code !== ACTIVITY.DAY_FINISHED) {
          left = true;
          state = { code: ACTIVITY.DRIVING_TO_STOP, stop, implied: false, since: e.at };
        }
        break;
      case 'COMPLETE': {
        if (!stop) break;
        done.add(stop.stop_id);
        if (state.code === ACTIVITY.DAY_FINISHED) break;
        const sameLoad = stops.find((s) => open(s) && s.load_index === stop.load_index);
        const later = stops.find((s) => open(s) && s.load_index > stop.load_index);
        state = sameLoad
          ? { code: ACTIVITY.DRIVING_TO_STOP, stop: sameLoad, implied: true, since: e.at, after: stop }
          : { code: ACTIVITY.RETURNING, to: later ? 'RELOAD' : 'BARN', since: e.at, after: stop };
        break;
      }
      case 'RETURNED_TO_BARN':
      case 'RETURNED_TO_HANDOFF': {
        if (state.code === ACTIVITY.DAY_FINISHED) break;
        const more = nextOpen(1);
        state = more
          ? { code: ACTIVITY.RELOADING, load: more.load_index, since: e.at }
          : { code: ACTIVITY.BACK_AT_BARN, handoff: e.kind === 'RETURNED_TO_HANDOFF', since: e.at };
        break;
      }
      case 'DAY_CLOSED':
        state = { code: ACTIVITY.DAY_FINISHED, since: e.at };
        break;
      default:
        if (AT_STOP_EVENTS.includes(e.kind) && stop && !done.has(stop.stop_id) &&
            state.code !== ACTIVITY.DAY_FINISHED) {
          left = true;
          state = { code: ACTIVITY.AT_STOP, stop, since: state.code === ACTIVITY.AT_STOP &&
            state.stop && state.stop.stop_id === stop.stop_id ? state.since : e.at };
        }
    }
  }
  return describeActivity(state);
}

/* The Operator's words. A customer's name is fine here: this is Lyle's screen. */
export function describeActivity(state) {
  /* ops-lane-1: the customer by last name (where-trucks.mjs customerLabel), never the full name. */
  const nameOf = (s) => (s && Object.prototype.hasOwnProperty.call(s, 'customer_label')) ? s.customer_label : (s && s.customer_name);
  const who = (s) => s ? 'stop ' + s.number + (nameOf(s) ? ' · ' + nameOf(s) : '') : 'the next stop';
  const out = { code: state.code, since: state.since || null,
    ref: state.stop ? state.stop.order_id : (state.load ? String(state.load) : null),
    stop_number: state.stop ? state.stop.number : null,
    customer_name: state.stop ? nameOf(state.stop) || null : null };
  switch (state.code) {
    case ACTIVITY.NOT_STARTED: out.says = 'Not started yet'; break;
    case ACTIVITY.AT_BARN_LOADING: out.says = 'At the barn, loading'; break;
    case ACTIVITY.RELOADING: out.says = 'Reloading' + (state.load ? ' (load ' + state.load + ')' : ''); break;
    case ACTIVITY.DRIVING_TO_STOP:
      out.says = (state.implied ? 'On the way to ' : 'Driving to ') + who(state.stop);
      out.implied = !!state.implied;
      break;
    case ACTIVITY.AT_STOP: out.says = 'At ' + who(state.stop); break;
    case ACTIVITY.RETURNING:
      out.says = state.to === 'RELOAD' ? 'Heading back to reload' : 'Heading back to the barn';
      break;
    case ACTIVITY.BACK_AT_BARN:
      out.says = state.handoff ? 'Dropped the truck off' : 'Back at the barn';
      break;
    case ACTIVITY.DAY_FINISHED: out.says = 'Day finished'; break;
    default: out.says = null;
  }
  return out;
}

/* ---------------------------------------------------------------------------
   MOTION — moving at what speed, or stopped for how long
   --------------------------------------------------------------------------- */
export function motionNow(samples, { now = Date.now(), live = true } = {}) {
  const good = (samples || []).filter((s) => Number.isFinite(Date.parse(s.recorded_at)) && accurateForMath(s));
  if (!good.length) return { state: 'UNKNOWN', says: null, mph: null };
  const last = good[good.length - 1];
  const prev = good.length > 1 ? good[good.length - 2] : null;
  let speed = num(last.speed_mps);
  if (speed === null && prev) speed = speedFor(last, prev).speed_mps;

  /* The stationary run that ends at the newest fix: every fix back from it that is still in the
     same place and not moving. */
  let runStart = last;
  for (let i = good.length - 2; i >= 0; i--) {
    const s = good[i];
    const near = haversineMetres(Number(s.lat), Number(s.lng), Number(last.lat), Number(last.lng)) <= STOP_RADIUS_M;
    const slow = num(s.speed_mps) === null || num(s.speed_mps) < MOVING_MPS;
    const gap = (Date.parse(good[i + 1].recorded_at) - Date.parse(s.recorded_at)) / 1000;
    if (!near || !slow || gap > DARK_GAP_SECONDS) break;
    runStart = s;
  }

  if (speed !== null && speed >= MOVING_MPS) {
    const m = mph(speed);
    return { state: 'MOVING', mph: m, speed_mps: speed, at: last.recorded_at,
      says: live ? 'Moving ' + m + ' mph' : 'Was moving ' + m + ' mph at ' + clock(last.recorded_at) };
  }
  if (speed === null && runStart === last) {
    return { state: 'UNKNOWN', says: null, mph: null, at: last.recorded_at };
  }
  const end = live ? Math.max(now, Date.parse(last.recorded_at)) : Date.parse(last.recorded_at);
  const seconds = Math.max(0, (end - Date.parse(runStart.recorded_at)) / 1000);
  return { state: 'STOPPED', mph: 0, speed_mps: 0, since: runStart.recorded_at, seconds: Math.round(seconds),
    lat: Number(last.lat), lng: Number(last.lng), at: last.recorded_at,
    says: live ? 'Stopped ' + minutesWords(seconds)
               : 'Was stopped at ' + clock(last.recorded_at) };
}

/* ---------------------------------------------------------------------------
   SEEN — how old the position is, and the honest reason when there is none
   --------------------------------------------------------------------------- */
export function seenNow({ session = null, lastSampleAt = null, now = Date.now(),
                          dayClosedAt = null, departed = false } = {}) {
  const ended = session && session.ended_at;
  const endedBy = session && String(session.ended_by || '').toUpperCase();
  if (dayClosedAt || (ended && (endedBy === 'DAY_CLOSED' || endedBy === 'ROUTE_COMPLETE'))) {
    const at = dayClosedAt || session.ended_at;
    return { state: 'FINISHED', live: false, says: 'Day finished ' + (clock(at) || '') };
  }
  if (!session) {
    return departed
      ? { state: 'NO_LOCATION', live: false,
          says: 'No location from this phone today' }
      : { state: 'NOT_STARTED', live: false, says: 'Not on the road yet' };
  }
  const lastAt = Date.parse(lastSampleAt || '');
  if (ended) {
    const when = clock(Number.isFinite(lastAt) ? lastSampleAt : session.ended_at);
    if (endedBy === 'DRIVER_STOPPED') {
      return { state: 'TURNED_OFF', live: false, says: 'Driver turned location off at ' + clock(session.ended_at) };
    }
    return { state: 'SILENT', live: false,
      says: 'Phone stopped reporting at ' + when + '. App closed or no signal.' };
  }
  const appHiddenAt = String(session.app_state || '').toUpperCase() === 'HIDDEN'
    ? Date.parse(session.app_state_at || '') : NaN;
  if (!Number.isFinite(lastAt)) {
    if (Number.isFinite(appHiddenAt)) {
      return { state: 'APP_CLOSED', live: false, says: 'App closed since ' + clock(session.app_state_at) };
    }
    const started = Date.parse(session.started_at || '');
    return Number.isFinite(started) && now - started <= 120000
      ? { state: 'WAITING', live: false, says: 'Waiting for the first position' }
      : { state: 'SILENT', live: false, says: 'No position yet. App closed or location off.' };
  }
  const age = Math.max(0, Math.round((now - lastAt) / 1000));
  if (age <= FRESH_SECONDS) {
    return { state: 'LIVE', live: true, age_seconds: age,
      says: age < 60 ? 'Seen just now' : 'Seen ' + Math.round(age / 60) + ' min ago' };
  }
  /* THE PHONE SAID SO. The app told HSF it left the screen, and nothing has come since. */
  if (Number.isFinite(appHiddenAt) && appHiddenAt >= lastAt - 90000) {
    return { state: 'APP_CLOSED', live: false, age_seconds: age,
      says: 'App closed since ' + clock(session.app_state_at) };
  }
  if (age <= AGING_SECONDS) {
    return { state: 'AGING', live: true, age_seconds: age, says: 'Seen ' + humanAge(age) + ' ago' };
  }
  return { state: 'SILENT', live: false, age_seconds: age,
    says: 'No update since ' + clock(lastSampleAt) + '. App closed or no signal.' };
}

/* ---------------------------------------------------------------------------
   THE DAY — moving, stopped, dark, and the long stops
   --------------------------------------------------------------------------- */
export function summarizeDay(samples, { idleMinutes = IDLE_GAP_MINUTES,
                                        darkSeconds = DARK_GAP_SECONDS } = {}) {
  const all = (samples || []).filter((s) => Number.isFinite(Date.parse(s.recorded_at)))
    .sort((a, b) => Date.parse(a.recorded_at) - Date.parse(b.recorded_at));
  /* THE MATH READS ONLY FIXES AT 50 m OR BETTER (live-track-1): a vague fix is counted as a fix and drawn as the dot,
     but never adds miles, speed, moving or stopped time. */
  const good = all.filter(accurateForMath);
  const out = { samples: all.length, first_sample_at: all.length ? all[0].recorded_at : null,
    last_sample_at: all.length ? all[all.length - 1].recorded_at : null, vague_samples: all.length - good.length,
    moving_seconds: 0, stopped_seconds: 0, dark_seconds: 0, distance_m: 0,
    max_speed_mps: null, avg_moving_speed_mps: null, idle_gaps: [], dark_gaps: [] };
  if (good.length < 2) return finish(out);

  let run = null;            /* { anchor, from, to, bracketed } — the current stationary stretch */
  const closeRun = () => {
    if (!run) return;
    const seconds = (Date.parse(run.to.recorded_at) - Date.parse(run.from.recorded_at)) / 1000;
    if (seconds >= idleMinutes * 60) {
      out.idle_gaps.push({ from: run.from.recorded_at, to: run.to.recorded_at,
        minutes: Math.round(seconds / 60), lat: Number(run.anchor.lat), lng: Number(run.anchor.lng),
        /* What he was doing there: the first fix taken while stopped knows best (the one
           before it is often the last fix of the drive in). */
        activity: (run.first && run.first.activity) || run.from.activity || null,
        activity_ref: (run.first && run.first.activity_ref) || run.from.activity_ref || null,
        /* CONTINUOUS: the phone reported throughout. BRACKETED: it went quiet in the middle and
           was in the same place on both sides, which is evidence, not proof. */
        evidence: run.bracketed ? 'BRACKETED' : 'CONTINUOUS' });
    }
    run = null;
  };

  for (let i = 1; i < good.length; i++) {
    const a = good[i - 1], b = good[i];
    const dt = (Date.parse(b.recorded_at) - Date.parse(a.recorded_at)) / 1000;
    if (!(dt > 0)) continue;
    const d = haversineMetres(Number(a.lat), Number(a.lng), Number(b.lat), Number(b.lng));
    const dev = num(b.speed_mps);
    if (dev !== null && dev < 70) out.max_speed_mps = Math.max(out.max_speed_mps || 0, dev);
    if (dt > darkSeconds) {
      out.dark_seconds += dt;
      out.dark_gaps.push({ from: a.recorded_at, to: b.recorded_at, minutes: Math.round(dt / 60) });
      /* Same place on both sides of the quiet stretch keeps a stop going (or starts one at the
         fix before it); anywhere else ends it. */
      if (d <= STOP_RADIUS_M) {
        if (run && haversineMetres(Number(run.anchor.lat), Number(run.anchor.lng),
                                   Number(b.lat), Number(b.lng)) <= STOP_RADIUS_M) {
          run.to = b; run.bracketed = true;
        } else { closeRun(); run = { anchor: a, from: a, first: b, to: b, bracketed: true }; }
      } else { closeRun(); }
      continue;
    }
    const segSpeed = d <= JITTER_M ? 0 : d / dt;
    if (segSpeed >= MOVING_MPS) {
      out.moving_seconds += dt;
      out.distance_m += d;
      if (segSpeed < 70) out.max_speed_mps = Math.max(out.max_speed_mps || 0, segSpeed);
      closeRun();
    } else {
      out.stopped_seconds += dt;
      if (!run) run = { anchor: a, from: a, first: b, to: b, bracketed: false };
      else if (haversineMetres(Number(run.anchor.lat), Number(run.anchor.lng),
                               Number(b.lat), Number(b.lng)) <= STOP_RADIUS_M) run.to = b;
      else { closeRun(); run = { anchor: a, from: a, first: b, to: b, bracketed: false }; }
    }
  }
  closeRun();
  return finish(out);

  function finish(o) {
    o.moving_seconds = Math.round(o.moving_seconds);
    o.stopped_seconds = Math.round(o.stopped_seconds);
    o.dark_seconds = Math.round(o.dark_seconds);
    o.distance_m = Math.round(o.distance_m);
    o.avg_moving_speed_mps = o.moving_seconds > 0 ? round2(o.distance_m / o.moving_seconds) : null;
    o.max_speed_mps = o.max_speed_mps === null ? null : round2(o.max_speed_mps);
    o.idle_gap_count = o.idle_gaps.length;
    o.says = {
      moving: minutesWords(o.moving_seconds),
      stopped: minutesWords(o.stopped_seconds),
      dark: o.dark_seconds ? minutesWords(o.dark_seconds) : null,
      miles: Math.round((o.distance_m / 1609.344) * 10) / 10,
      top_mph: mph(o.max_speed_mps),
      avg_mph: mph(o.avg_moving_speed_mps)
    };
    return o;
  }
}

/* The breadcrumb trail: every fix if there are few, an even thinning if there are many, and
   always the newest one. */
export function thinTrail(samples, max = MAX_TRAIL_POINTS) {
  const list = samples || [];
  if (list.length <= max) return list.map(point);
  const step = Math.ceil(list.length / max);
  const out = [];
  for (let i = 0; i < list.length; i += step) out.push(point(list[i]));
  const last = list[list.length - 1];
  if (out[out.length - 1].at !== last.recorded_at) out.push(point(last));
  return out;
  function point(s) {
    return { lat: Number(s.lat), lng: Number(s.lng), at: s.recorded_at,
      mph: mph(s.speed_mps) };
  }
}
