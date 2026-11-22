/* WHERE ARE THE TRUCKS — the database half (driver-location-1).
 *
 * `location-activity.mjs` holds the rules; this loads one day's rows and hands them over. One
 * screen reads it (`/api/operator/where-trucks`), and the per-driver day summary is written from
 * here so that later work (profit sensors) can read moving, stopped and idle time without
 * recomputing a day of positions.
 *
 * READS ARE BOUNDED: one route's stops and events per driver, and that driver's positions for
 * that one day. Nothing here calls Google. */

import { toldClockOfSchedule } from './told-barn-time.mjs';
import { nowIso } from './db.mjs';
import { activityTimeline, activityAt, motionNow, seenNow, summarizeDay, thinTrail, clock,
         mph } from './location-activity.mjs';
import { PROVIDER_WORDS, sessionShouldEnd } from './location.mjs';
import { businessToday } from './business-date.mjs';
import { customerSalutation } from './customer-name.mjs';
import { latestReports, reportFor, judgeLocation } from './location-permission.mjs';
import { trucksByDriver } from './trucks.mjs';
import { toldFor } from './time-windows.mjs';
import { homeBasePoint } from './home-base.mjs';
import { liveNumbers, stopTimes, windowVerdict, windowWords, etaMinutesOf } from './live-track.mjs';
import { businessMinutes } from './business-date.mjs';
import { notUndoneSql } from './step-undo.mjs';

/* THE CUSTOMER, AS LYLE'S NOW SCREEN NAMES THEM (ops-lane-1): the last name, or — when HSF has
   only one word for them (owner rule 2026-10-03) — that word. Never an invented surname, never
   the full name and never the address. */
export function customerLabel(name) {
  const a = customerSalutation(name);
  if (!a || !a.ok) return null;
  /* An operator label, not a greeting: the surname when one is known, else the first name. */
  if (a.lastName) return a.lastName;
  return a.firstName || null;
}

/* Retention is the owner's decision (HSF_LOCATION_PRIVACY.md). Unset: raw positions are kept and nothing
   deletes them. Set: location-retention.mjs (the notifier cron) summarizes each old day, then deletes its raw
   fixes. A day's summary is written first and kept, and a day that cannot be summarized is kept and flagged. */
export const LOCATION_SETTINGS_DEFAULTS = { raw_retention_days: null };

export async function locationSettings(db) {
  try {
    const row = await db.prepare(
      `SELECT value_json FROM operator_settings WHERE key = 'location'`).first();
    const v = row ? JSON.parse(row.value_json) : {};
    return { ...LOCATION_SETTINGS_DEFAULTS, ...v };
  } catch { return { ...LOCATION_SETTINGS_DEFAULTS }; }
}

export function retentionWords(settings) {
  const days = settings && settings.raw_retention_days;
  return days
    ? { raw_days: Number(days), deletes: true,
        says: 'Raw positions older than ' + days + ' days are deleted once each day has been summarized. ' +
              'Day summaries are kept.' }
    : { raw_days: null, deletes: false,
        says: 'Raw positions are kept until the owner chooses a retention period. Nothing is deleted.' };
}

function minutesClock(min) {
  /* NULL IS "NO BASELINE", NOT MIDNIGHT (0045). Number(null) is 0, which printed 12:00 AM. */
  if (min === null || min === undefined || min === '') return null;
  const m = Number(min);
  if (!Number.isFinite(m)) return null;
  const h = Math.floor(m / 60) % 24, mm = Math.round(m % 60);
  return ((h + 11) % 12 + 1) + ':' + String(mm).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM');
}

/* The town of an address, "9 Invented Ridge Rd, Ball Ground, GA 30107" -> "Ball Ground": the part after the street,
   without the state and ZIP. Null when the address has no comma to tell the street from the town. */
export function townOf(address) {
  const parts = String(address || '').split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  let t = parts[1];
  if (/^(GA|Georgia)?\s*\d{5}(-\d{4})?$/i.test(t) || /^(GA|Georgia)$/i.test(t)) return null;
  t = t.replace(/\s+(GA|Georgia)\b.*$/i, '').replace(/\s+\d{5}(-\d{4})?$/, '').trim();
  return t || null;
}

/** The driver's route for the day, its stops, and every event that says what happened. */
/* "12:10" or "12:10 PM" -> "12:10 PM". */
function twelveHourOf(v) {
  const t = String(v || '').trim();
  if (/\b(AM|PM)$/i.test(t)) return t.toUpperCase().replace(/\s+/, ' ');
  const m = /^(\d{1,2}):(\d{2})/.exec(t);
  if (!m) return null;
  const h = Number(m[1]);
  return (h % 12 === 0 ? 12 : h % 12) + ':' + m[2] + ' ' + (h < 12 ? 'AM' : 'PM');
}

export async function loadActivityModel(db, driverId, date) {
  const route = await db.prepare(
    `SELECT id, version, status, planned_schedule_json FROM routes
      WHERE driver_id = ? AND route_date = ? AND status = 'APPROVED'
      ORDER BY updated_at DESC LIMIT 1`).bind(driverId, date).first().catch(() => null);
  if (!route) return { route: null, stops: [], timeline: activityTimeline({}), departedAt: null, closedAt: null };

  const { results: stops = [] } = await db.prepare(
    `SELECT s.id AS stop_id, s.order_id, s.stop_sequence, s.status, s.load_index,
            s.planned_arrival_min, o.customer_name, o.address, o.geocode_lat AS lat, o.geocode_lng AS lng
       FROM route_stops s JOIN orders o ON o.id = s.order_id
      WHERE s.route_id = ? ORDER BY s.stop_sequence`).bind(route.id).all()
    .catch(() => ({ results: [] }));

  for (const s of stops) s.customer_label = customerLabel(s.customer_name);
  const events = [];
  if (stops.length) {
    const ids = stops.map((s) => s.stop_id);
    for (let i = 0; i < ids.length; i += 80) {
      const slice = ids.slice(i, i + 80);
      const q = slice.map(() => '?').join(',');
      /* THE PHONE'S CLOCK FOR WHEN IT HAPPENED, the server's when the phone had none. An event
         queued in a dead zone still happened when the driver tapped it. */
      const { results = [] } = await db.prepare(
        `SELECT route_stop_id, event_type, COALESCE(client_created_at, server_received_at) AS at
           FROM completion_events WHERE route_stop_id IN (${q})`).bind(...slice).all()
        .catch(() => ({ results: [] }));
      for (const r of results) events.push({ kind: r.event_type, stop_id: r.route_stop_id, at: r.at });
    }
  }
  {
    const { results = [] } = await db.prepare(
      `SELECT load_index, event, COALESCE(client_created_at, created_at) AS at
         FROM route_load_events WHERE route_id = ?`).bind(route.id).all()
      .catch(() => ({ results: [] }));
    for (const r of results) events.push({ kind: r.event, load: r.load_index, at: r.at });
  }
  const dep = await db.prepare(
    `SELECT departed_at FROM route_departures WHERE route_id = ?`).bind(route.id).first()
    .catch(() => null);
  const close = await db.prepare(
    `SELECT closed_at FROM route_day_close WHERE route_id = ?`).bind(route.id).first()
    .catch(() => null);
  const departedAt = (dep && dep.departed_at) || null;
  const closedAt = (close && close.closed_at) || null;
  return { route, stops, departedAt, closedAt,
    timeline: activityTimeline({ stops, events, departedAt, closedAt }) };
}

/** Every believable position this driver's phone sent for the day, oldest first.
 *  `strict` lets a read error propagate instead of reading as "no positions": the retention job needs to know the
 *  difference between a quiet day and a failed read, because it deletes what it summarized. */
export async function daySamples(db, driverId, date, { strict = false } = {}) {
  const q = db.prepare(
    `SELECT lat, lng, accuracy_m, heading, speed_mps, speed_basis, recorded_at, activity,
            activity_ref, session_id
       FROM driver_locations
      WHERE driver_id = ? AND delivery_date = ? AND quality = 'GOOD'
      ORDER BY recorded_at ASC`).bind(driverId, date);
  if (strict) { const { results = [] } = await q.all(); return results; }
  const { results = [] } = await q.all().catch(() => ({ results: [] }));
  return results;
}

export async function daySessions(db, driverId, date, { strict = false } = {}) {
  const q = db.prepare(
    `SELECT * FROM driver_tracking_sessions WHERE driver_id = ? AND delivery_date = ?
      ORDER BY started_at ASC`).bind(driverId, date);
  if (strict) { const { results = [] } = await q.all(); return results; }
  const { results = [] } = await q.all().catch(() => ({ results: [] }));
  return results;
}

/** Write (or rewrite) the day's summary. Derived, so rewriting it is always safe. */
export async function persistDaySummary(db, driverId, date, summary, { status, isPractice, sessions }) {
  await db.prepare(
    `INSERT INTO driver_location_day_summary
       (driver_id, delivery_date, computed_at, status, is_practice, sessions, samples,
        first_sample_at, last_sample_at, moving_seconds, stopped_seconds, dark_seconds,
        distance_m, max_speed_mps, avg_moving_speed_mps, idle_gap_count, idle_gaps_json,
        dark_gaps_json)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(driver_id, delivery_date) DO UPDATE SET
       computed_at = excluded.computed_at, status = excluded.status,
       is_practice = excluded.is_practice, sessions = excluded.sessions,
       samples = excluded.samples, first_sample_at = excluded.first_sample_at,
       last_sample_at = excluded.last_sample_at, moving_seconds = excluded.moving_seconds,
       stopped_seconds = excluded.stopped_seconds, dark_seconds = excluded.dark_seconds,
       distance_m = excluded.distance_m, max_speed_mps = excluded.max_speed_mps,
       avg_moving_speed_mps = excluded.avg_moving_speed_mps,
       idle_gap_count = excluded.idle_gap_count, idle_gaps_json = excluded.idle_gaps_json,
       dark_gaps_json = excluded.dark_gaps_json`
  ).bind(driverId, date, nowIso(), status, isPractice ? 1 : 0, sessions || 0, summary.samples,
         summary.first_sample_at, summary.last_sample_at, summary.moving_seconds,
         summary.stopped_seconds, summary.dark_seconds, summary.distance_m,
         summary.max_speed_mps, summary.avg_moving_speed_mps, summary.idle_gap_count,
         JSON.stringify(summary.idle_gaps), JSON.stringify(summary.dark_gaps)).run();
}

/**
 * One driver's day of location, summarised — the function profit sensors read.
 * `persist` writes the summary row (OPEN while a session runs, FINAL once all are closed).
 */
export async function driverDayLocation(db, driverId, date, { persist = false, samples = null,
                                                                sessions = null } = {}) {
  const list = samples || await daySamples(db, driverId, date);
  const sess = sessions || await daySessions(db, driverId, date);
  const summary = summarizeDay(list);
  const status = sess.some((s) => !s.ended_at) ? 'OPEN' : 'FINAL';
  const isPractice = sess.length > 0 && sess.every((s) => !!s.is_practice);
  /* A DAY WHOSE RAW POSITIONS WERE DELETED KEEPS ITS SUMMARY (location-retention.mjs). Reading such a day finds no
     fixes, and writing that "nothing" over the stored totals would turn a kept work record into zeros. So a day the
     retention job has begun deleting is never persisted from here. */
  const retired = persist && sess.length
    ? await db.prepare(
        `SELECT raw_deleted_rows FROM driver_location_day_summary WHERE driver_id = ? AND delivery_date = ?`)
        .bind(driverId, date).first().then((r) => !!r && Number(r.raw_deleted_rows) > 0).catch(() => false)
    : false;
  if (persist && sess.length && !retired) {
    try {
      /* A screen refreshing every half minute must not rewrite the row every half minute: only
         when the day's status changed, the samples changed and five minutes have passed, or
         the caller insists (a session closing). */
      let write = persist === 'ALWAYS';
      if (!write) {
        const row = await db.prepare(
          `SELECT status, samples, computed_at FROM driver_location_day_summary
            WHERE driver_id = ? AND delivery_date = ?`).bind(driverId, date).first();
        const age = row ? Date.now() - Date.parse(row.computed_at) : Infinity;
        write = !row || row.status !== status ||
          (Number(row.samples) !== summary.samples && age > 5 * 60000);
      }
      if (write) await persistDaySummary(db, driverId, date, summary, { status, isPractice, sessions: sess.length });
    } catch { /* a summary is derived; it can be written next time */ }
  }
  /* What is on file for the day, so a reader can tell a stored summary from a fresh one. */
  const stored = await db.prepare(
    `SELECT status, computed_at, samples FROM driver_location_day_summary
      WHERE driver_id = ? AND delivery_date = ?`).bind(driverId, date).first().catch(() => null);
  return { driver_id: driverId, delivery_date: date, status, is_practice: isPractice,
           sessions: sess.length, ...summary, stored: stored || null };
}

/** THE NEXT DAY ANYBODY DELIVERS after `date` (ops-lane-1, NOW's calm line): a sent or planned
 *  route first, else an open order booked for a later day. Null when nothing is booked. */
export async function nextDeliveryAfter(db, date) {
  const r = await db.prepare(
    `SELECT MIN(route_date) AS d FROM routes WHERE route_date > ? AND status <> 'CANCELED'
        AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'`).bind(date).first().catch(() => null);
  if (r && r.d) return r.d;
  const o = await db.prepare(
    `SELECT MIN(COALESCE(planned_date, requested_date)) AS d FROM orders
      WHERE COALESCE(planned_date, requested_date) > ?
        AND UPPER(COALESCE(order_status, '')) NOT IN ('CANCELED', 'CANCELLED', 'COMPLETE', 'COMPLETED', 'DELIVERED', 'VOID', 'ARCHIVED')
        AND archived_at IS NULL AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'`).bind(date).first().catch(() => null);
  return (o && o.d) || null;
}

/** The whole screen: every driver with a route (or a session) on this day. */
export async function whereTrucks(db, date, { now = Date.now(), liveEtaFor = null } = {}) {
  const { results: routeRows = [] } = await db.prepare(
    `SELECT r.driver_id, d.display_name, d.phone FROM routes r JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date = ? AND r.status = 'APPROVED'
     UNION
     SELECT t.driver_id, d.display_name, d.phone FROM driver_tracking_sessions t
       JOIN drivers d ON d.id = t.driver_id WHERE t.delivery_date = ?`)
    .bind(date, date).all().catch(() => ({ results: [] }));

  const today = businessToday(now);
  const drivers = [];
  /* What each phone last said it is allowed to do (release-c location), one read for everyone. */
  const permissionReports = await latestReports(db, routeRows.map((r) => r.driver_id)).catch(() => new Map());
  /* THE TRUCK ON THE MAP TAG (map-visual-1): "Gunnar · F-150". The truck he is bringing that day, by its model (or
     make); nothing when it is not known. One read for everyone; a failed read only drops the word. */
  const trucks = await trucksByDriver(db, { date }).catch(() => new Map());
  /* THE BARN, so a stop list does not count the barn as a customer (live-track-1). One read; null when not on file. */
  const barn = await homeBasePoint(db).then((h) => (h && typeof h.latitude === 'number'
    ? { lat: h.latitude, lng: h.longitude } : null)).catch(() => null);
  for (const row of routeRows) {
    const driverId = row.driver_id;
    const model = await loadActivityModel(db, driverId, date);
    const sessions = await daySessions(db, driverId, date);
    /* A session nobody closed READS as closed here (ops-fixes-1: reading never writes). The close itself is written by the
       driver's own next post, FINISH DAY, and the notifier's quarter-hour pass (tracking.mjs closeStaleSessions). */
    for (const s of sessions) {
      if (s.ended_at) continue;
      const end = sessionShouldEnd(s, { now, today });
      if (end) { s.ended_at = new Date(now).toISOString(); s.ended_by = end.ended_by; }
    }
    const session = sessions.length ? sessions[sessions.length - 1] : null;
    const samples = await daySamples(db, driverId, date);
    const last = samples.length ? samples[samples.length - 1] : null;

    const activity = activityAt(model.timeline, now);
    /* Out of the barn by the departure record or by his own events (a load that left). */
    const departed = !!model.departedAt ||
      !['NOT_STARTED', 'AT_BARN_LOADING'].includes(activity.code);
    const seen = seenNow({ session, lastSampleAt: last ? last.recorded_at : null, now,
                           dayClosedAt: model.closedAt, departed });
    /* WHETHER THE APP IS ON THE SCREEN, ONLY WHEN THE PHONE SAID SO (ops-lane-1). Driver 4.20.0
       (live) never reports it, so for its phones this is UNKNOWN and nothing on the screen claims
       "app closed": a quiet phone reads "No update since ... App closed or no signal." */
    const appSaid = String((session && session.app_state) || '').toUpperCase();
    seen.app_visibility = appSaid === 'VISIBLE' || appSaid === 'HIDDEN' ? appSaid : 'UNKNOWN';
    const motion = seen.state === 'FINISHED' || !last
      ? { state: 'UNKNOWN', says: null, mph: null }
      : motionNow(samples.slice(-40), { now, live: seen.live });

    /* THE NEXT STOP, from the driver's own progress, with the time the plan gave it. */
    const ordered = model.timeline.stops;
    let next = null;
    const settled = (s) => ['COMPLETE', 'CANCELED'].includes(String(s.status).toUpperCase());
    if (activity.code === 'DRIVING_TO_STOP' || activity.code === 'AT_STOP') {
      /* A split order has a stop per trip (order-split-trips-1): the trip still to do is the one. */
      next = ordered.find((s) => s.order_id === activity.ref && !settled(s)) ||
        ordered.find((s) => s.order_id === activity.ref) || null;
    } else if (activity.code !== 'DAY_FINISHED' && activity.code !== 'BACK_AT_BARN') {
      next = ordered.find((s) => !settled(s)) || null;
    }
    let eta = null;
    if (next && liveEtaFor && seen.live && last && activity.code === 'DRIVING_TO_STOP' &&
        Number.isFinite(Number(next.lat)) && Number.isFinite(Number(next.lng))) {
      try {
        eta = await liveEtaFor({ driverId, date, route: model.route,
          from: { lat: Number(last.lat), lng: Number(last.lng), at: last.recorded_at },
          target: { kind: 'CUSTOMER', ref: next.order_id, name: next.customer_name,
                    lat: Number(next.lat), lng: Number(next.lng) } });
      } catch { eta = null; }
    }

    /* WHAT THE CUSTOMER WAS TOLD (walkthrough 2026-10-22: NOW said "planned 1:25 PM" while Jake had texted Rebecca 12:10 PM).
       The driver's on-my-way text records the time he told them (ETA_SENT, told_eta "12:10"); that is the time Lyle sees. */
    let toldEta = null;
    if (next && next.stop_id) {
      const e = await db.prepare(
        /* driver-undo-1: an arrival text the driver took back ("I didn't send it") is not what they were told. */
        `SELECT e.event_payload_json AS p FROM completion_events e WHERE e.route_stop_id = ? AND e.event_type = 'ETA_SENT'
            AND ${notUndoneSql('e')}
          ORDER BY COALESCE(e.client_created_at, e.server_received_at) DESC LIMIT 1`).bind(next.stop_id).first().catch(() => null);
      let pay = null;
      try { pay = e && e.p ? JSON.parse(e.p) : null; } catch { pay = null; }
      toldEta = pay && pay.told_eta ? twelveHourOf(pay.told_eta) : null;
    }
    /* THE WINDOW THE CUSTOMER WAS TOLD for the next stop, and whether he is on time for it (live-track-1): the live road
       ETA when there is one; without one, only that the window has already ended. Never a guess. */
    let toldWindow = null;
    if (next && next.order_id) {
      const tw = await toldFor(db, [next.order_id], date).catch(() => new Map());
      const w = tw.get(String(next.order_id));
      toldWindow = w && Number.isFinite(w.start_min) && Number.isFinite(w.end_min) ? { start_min: w.start_min, end_min: w.end_min } : null;
    }
    const verdict = next && date === today && seen.state !== 'FINISHED'
      ? windowVerdict({ window: toldWindow, etaMin: eta && eta.eta_iso ? etaMinutesOf(eta.eta_iso) : null,
          nowMin: businessMinutes(now), atStop: activity.code === 'AT_STOP' })
      : null;

    /* The one told barn time, frozen with his route (told-barn-time.mjs), for a driver who has not left yet. */
    const toldBarn = model.route ? toldClockOfSchedule(model.route.planned_schedule_json) : null;

    /* READING NEVER WRITES (ops-fixes-1). The day's summary row is kept by the driver's own location posts (throttled,
       functions/api/driver/location.js), FINISH DAY and the session's end; NOW only reads it. */
    const summary = await driverDayLocation(db, driverId, date,
      { persist: false, samples, sessions });
    const provider = session ? session.provider : 'NONE';
    const showPosition = !!last && seen.state !== 'NOT_STARTED';
    /* NOT ON ALWAYS, OFF, APPROXIMATE, OR TURNED OFF (release-c location): the same judgement TODAY and the
       push use, so the card here and the card there say the same thing. Practice runs are not asked about. */
    const realSession = session && !session.is_practice ? session : null;
    const locationCheck = model.route ? judgeLocation({ driverName: row.display_name,
      report: reportFor(permissionReports.get(driverId) || [], realSession),
      samples: realSession && !realSession.ended_at ? samples.slice(-3) : [],
      session: date === today ? realSession : null, departed, dayClosed: !!model.closedAt }) : null;

    drivers.push({
      driver_id: driverId,
      driver_name: row.display_name,
      /* For the CALL button a late-driver alert lands on (notify-deeplink-1). Operator-only endpoint. */
      driver_phone: row.phone || null,
      route_id: model.route ? model.route.id : null,
      told_barn_at: toldBarn,
      stops: ordered.length,
      stops_done: ordered.filter((s) => String(s.status).toUpperCase() === 'COMPLETE').length,
      stops_left: ordered.filter((s) => !['COMPLETE', 'CANCELED'].includes(String(s.status).toUpperCase())).length,
      seen,
      /* CURRENT only while the phone is live; otherwise the last place it reported, said as such. */
      position: showPosition
        ? { lat: Number(last.lat), lng: Number(last.lng), at: last.recorded_at,
            accuracy_m: last.accuracy_m === null ? null : Number(last.accuracy_m),
            current: !!seen.live, at_clock: clock(last.recorded_at),
            /* WHICH WAY HE IS FACING (map-visual-1): the phone's own heading, only while it is live and the truck is
               actually moving (over ~4 mph); a parked phone's heading is noise. Same sample, nothing new stored. */
            heading: mapHeading(last, seen) }
        : null,
      truck: truckTag(trucks.get(driverId)),
      motion,
      activity,
      /* THE DAY'S STOPS, for the live map (operator-map-1): each in order, where it is, and whether it is done.
         A stop with no geocoded point has no pin (lat/lng null); nothing is guessed. */
      stops_map: ordered.map((s) => ({
        n: s.number, order_id: s.order_id, name: s.customer_label || null,
        lat: Number.isFinite(Number(s.lat)) && s.lat !== null ? Number(s.lat) : null,
        lng: Number.isFinite(Number(s.lng)) && s.lng !== null ? Number(s.lng) : null,
        done: settled(s), planned: minutesClock(s.planned_arrival_min)
      })),
      next: next ? {
        stop_number: next.number, order_id: next.order_id, customer_name: next.customer_label || null,
        /* "Stop 2 of 3 · Cassius Vance, Ball Ground" on NOW (operator-redesign-1, O8): the town only, never the street. */
        town: townOf(next.address),
        planned: minutesClock(next.planned_arrival_min),
        told: toldEta,
        eta: eta && eta.arrives ? eta.arrives : null,
        eta_basis: eta ? eta.basis : null,
        window: toldWindow,
        window_says: windowWords(toldWindow),
        verdict
      } : null,
      /* THE NUMBERS AT A GLANCE (live-track-1): speed now, average moving speed, miles today, age of the position. */
      live: liveNumbers({ summary, motion, seen, accuracy_m: last ? last.accuracy_m : null }),
      /* TIME AT EACH STOP TODAY, from the GPS (location-facts.mjs rules): arrived, left, minutes; the one he is at now
         counts up. A stop with no geocode or never visited is not listed. */
      stop_times: stopTimes({ samples, stops: ordered, barn, seen, now }),
      trail: thinTrail(samples),
      summary: {
        status: summary.status, samples: summary.samples, stored: summary.stored,
        moving_seconds: summary.moving_seconds, stopped_seconds: summary.stopped_seconds,
        dark_seconds: summary.dark_seconds, distance_m: summary.distance_m,
        top_mph: mph(summary.max_speed_mps), avg_mph: mph(summary.avg_moving_speed_mps),
        idle_gaps: summary.idle_gaps.map((g) => ({ ...g, from_clock: clock(g.from), to_clock: clock(g.to) })),
        dark_gaps: summary.dark_gaps.map((g) => ({ ...g, from_clock: clock(g.from), to_clock: clock(g.to) })),
        says: summary.says
      },
      provider,
      provider_says: PROVIDER_WORDS[provider] || PROVIDER_WORDS.NONE,
      location_check: locationCheck,
      is_practice: !!(session && session.is_practice)
    });
  }

  /* Who needs looking at first: silent phones, then moving trucks, then the rest. */
  const order = { SILENT: 0, APP_CLOSED: 1, NO_LOCATION: 2, AGING: 3, LIVE: 4, WAITING: 5,
                  TURNED_OFF: 6, NOT_STARTED: 7, FINISHED: 8 };
  drivers.sort((a, b) => ((order[a.seen.state] ?? 9) - (order[b.seen.state] ?? 9)) ||
    String(a.driver_name).localeCompare(String(b.driver_name)));
  return drivers;
}

/* map-visual-1: the live map's heading arrow and truck word. Pure. */
export function mapHeading(sample, seen) {
  if (!sample || !seen || !seen.live) return null;
  const h = Number(sample.heading), v = Number(sample.speed_mps);
  if (sample.heading === null || sample.heading === undefined || !Number.isFinite(h) || h < 0) return null;
  if (!Number.isFinite(v) || v < 1.8) return null;
  return Math.round(h) % 360;
}
export function truckTag(t) {
  if (!t) return null;
  const w = String(t.model || t.make || '').replace(/\s+/g, ' ').trim();
  return w ? w.slice(0, 18) : null;
}
