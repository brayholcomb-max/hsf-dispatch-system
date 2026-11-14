/* LIVE TRACKING, IN NUMBERS LYLE AND BRAY CAN READ AT A GLANCE (live-track-1).
 *
 * Owner (Bray), 2026-11-13: "We need full live tracking ... I want to see how fast they're moving and everything.
 * It should be really important that we're getting all the numbers from that."
 *
 * Every number here is derived from what HSF already stores (driver_locations, the route, the driver's own taps, the
 * told window). Nothing new is collected and nothing is written: where-trucks.mjs loads the rows, this file turns them
 * into the four things the NOW screen shows for each truck:
 *
 *   live line     current speed (or how long stopped), average moving speed, miles today, how old the position is,
 *                 and how accurate it is (+/- m); speed and miles read only fixes at 50 m or better
 *   stop times    for each stop the truck has been at today: arrived, left, minutes there (GPS, not taps), and
 *                 "here N min so far" for the stop he is at now
 *   next window   the window the customer was TOLD for the next stop, and whether the truck is on time for it:
 *                 the live road ETA when there is one; without one, only the plain fact that the window has ended
 *   refresh       the NOW screen asks again every REFRESH_SECONDS
 *
 * WHAT IT DOES NOT CLAIM. A GPS arrival is the first fix inside the stop's radius, so it is late by up to one sampling
 * interval (20 s driving since live-track-1). A stop with no geocode has no GPS time. An ETA verdict exists only when
 * a road ETA exists; "probably fine" is never printed without one. Location never marks anything delivered. */

import { computeDayFacts } from './location-facts.mjs';
import { clock, mph } from './location-activity.mjs';
import { businessMinutes } from './business-date.mjs';

/* How often the NOW screen asks again while it is open. The phones send every 20 s while driving (CADENCE.MOVING), so
   asking every 20 s means a moving truck moves on the screen at about the rate it reports. */
export const REFRESH_SECONDS = 20;
/* Arriving this much before the told window opens is worth saying (a customer told 10-12 is not home at 9:30). */
export const EARLY_SAY_MINUTES = 15;

const num = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));

/** Minutes from midnight -> "9:30 AM". Null for nothing. */
export function minClock(min) {
  const m = num(min);
  if (m === null) return null;
  const h = Math.floor(m / 60) % 24, mm = Math.round(m % 60);
  return ((h + 11) % 12 + 1) + ':' + String(mm).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM');
}

/** A told window in words: "9:00 – 11:30 AM", or "11:00 AM – 1:30 PM" across noon. */
export function windowWords(win) {
  if (!win) return null;
  const a = minClock(win.start_min), b = minClock(win.end_min);
  if (!a || !b) return null;
  const [at, ap] = a.split(' '), [, bp] = b.split(' ');
  return (ap === bp ? at : a) + ' – ' + b;
}

/**
 * Is the truck on time for the next stop's told window?
 *
 *   window   { start_min, end_min } the customer was told, or null
 *   etaMin   the live road ETA as minutes from midnight (business clock), or null
 *   nowMin   now, minutes from midnight
 *   atStop   he is at that stop already (arrived): nothing to predict
 *
 * Returns null when there is nothing honest to say, else { code, minutes, says }:
 *   LATE      the ETA is past the window's end, or (no ETA) the window has already ended
 *   EARLY     the ETA is EARLY_SAY_MINUTES or more before the window opens
 *   ON_TIME   the ETA falls inside the window (or just before it)
 */
export function windowVerdict({ window: win = null, etaMin = null, nowMin = null, atStop = false } = {}) {
  if (!win || atStop) return null;
  const start = num(win.start_min), end = num(win.end_min);
  if (start === null || end === null) return null;
  const eta = num(etaMin), now = num(nowMin);
  if (eta !== null) {
    if (eta > end) {
      const late = Math.round(eta - end);
      return { code: 'LATE', minutes: late, basis: 'ETA', says: 'About ' + late + ' min late for ' + windowWords(win) };
    }
    if (eta <= start - EARLY_SAY_MINUTES) {
      const early = Math.round(start - eta);
      return { code: 'EARLY', minutes: early, basis: 'ETA', says: 'About ' + early + ' min early (window opens ' + minClock(start) + ')' };
    }
    return { code: 'ON_TIME', minutes: 0, basis: 'ETA', says: 'On time for ' + windowWords(win) };
  }
  /* No road ETA: the only thing known without guessing is that the window is already over. */
  if (now !== null && now > end) {
    const over = Math.round(now - end);
    return { code: 'LATE', minutes: over, basis: 'WINDOW_ENDED', says: 'Window ended ' + over + ' min ago (' + windowWords(win) + ')' };
  }
  return null;
}

/**
 * The one-line live numbers for a truck.
 *   summary  summarizeDay's answer (distance_m, avg_moving_speed_mps, moving/stopped seconds)
 *   motion   motionNow's answer
 *   seen     seenNow's answer
 */
export function liveNumbers({ summary = null, motion = null, seen = null, accuracy_m = null } = {}) {
  const s = summary || {};
  const miles = num(s.distance_m) === null ? null : Math.round((Number(s.distance_m) / 1609.344) * 10) / 10;
  const avg = mph(s.avg_moving_speed_mps);
  const moving = motion && motion.state === 'MOVING';
  const stopped = motion && motion.state === 'STOPPED';
  const live = !!(seen && seen.live);
  const parts = [];
  if (live && moving) parts.push(motion.mph + ' mph now');
  else if (live && stopped && motion.says) parts.push(motion.says);
  if (avg) parts.push('avg ' + avg + ' mph moving');
  if (miles !== null && s.samples) parts.push(miles + ' mi today');
  /* HOW SURE THE DOT IS (live-track-1, owner 2026-11-13 night): the newest fix's own accuracy, "\u00b18 m". */
  const acc = num(accuracy_m);
  if (live && acc !== null) parts.push('\u00b1' + Math.round(acc) + ' m');
  return {
    mph_now: live && moving ? motion.mph : (live && stopped ? 0 : null),
    stopped_seconds_now: live && stopped ? (num(motion.seconds) || 0) : null,
    avg_moving_mph: avg,
    top_mph: mph(s.max_speed_mps),
    miles_today: s.samples ? miles : null,
    moving_min: num(s.moving_seconds) === null ? null : Math.round(s.moving_seconds / 60),
    stopped_min: num(s.stopped_seconds) === null ? null : Math.round(s.stopped_seconds / 60),
    age_seconds: seen && num(seen.age_seconds) !== null ? seen.age_seconds : null,
    accuracy_m: acc === null ? null : Math.round(acc),
    says: parts.join(' · ') || null
  };
}

/**
 * Time at each stop today, from the GPS (location-facts.mjs, the same rules the retention summary keeps).
 *
 *   samples  the day's GOOD fixes, oldest first
 *   stops    the timeline's stops: { stop_id, order_id, number, load_index, lat, lng, customer_label, status }
 *   barn     { lat, lng } or null
 *   seen     seenNow's answer (is the newest fix current?)
 *   now      ms
 *
 * One entry per stop the truck has actually been at, in driving order:
 *   { n, name, arrive, leave, dwell_min, here_now, says }
 * `here_now` is the visit that runs to the newest fix while the phone is live: he is there now, and its minutes run
 * to now ("here 12 min so far"). A stop with no geocode, or never visited, is left out (unseen: never invented).
 */
export function stopTimes({ samples = [], stops = [], barn = null, seen = null, now = Date.now() } = {}) {
  if (!samples.length || !stops.length) return [];
  const list = stops.map((s) => ({ route_stop_id: s.stop_id, order_id: s.order_id, number: s.number,
    load_index: s.load_index, lat: num(s.lat), lng: num(s.lng) }));
  let facts;
  try { facts = computeDayFacts({ samples, stops: list, barn }).facts; } catch { return []; }
  const byId = new Map(stops.map((s) => [s.stop_id, s]));
  const lastAt = samples[samples.length - 1].recorded_at;
  const out = [];
  for (const f of facts.stops || []) {
    if (!f.seen) continue;
    const s = byId.get(f.route_stop_id) || {};
    const done = ['COMPLETE', 'COMPLETED'].includes(String(s.status || '').toUpperCase());
    const hereNow = !!(seen && seen.live) && f.depart_at === lastAt && !done;
    const minutes = hereNow
      ? Math.max(0, Math.round((now - Date.parse(f.arrive_at)) / 60000))
      : Math.round(Number(f.dwell_min) || 0);
    const name = s.customer_label || null;
    out.push({
      n: f.number, stop_id: f.route_stop_id, name,
      arrive: clock(f.arrive_at), leave: hereNow ? null : clock(f.depart_at),
      arrive_at: f.arrive_at, leave_at: hereNow ? null : f.depart_at,
      dwell_min: minutes, here_now: hereNow, evidence: f.evidence,
      says: 'Stop ' + f.number + (name ? ' · ' + name : '') + ': ' +
        (hereNow ? 'here ' + minutes + ' min so far (since ' + clock(f.arrive_at) + ')'
                 : minutes + ' min (' + clock(f.arrive_at) + ' – ' + clock(f.depart_at) + ')')
    });
  }
  out.sort((a, b) => Date.parse(a.arrive_at) - Date.parse(b.arrive_at));
  return out;
}

/** An ISO instant -> minutes from midnight on the business clock, or null. */
export function etaMinutesOf(iso) {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? businessMinutes(t) : null;
}
