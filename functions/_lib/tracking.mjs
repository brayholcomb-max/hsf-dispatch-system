/* THE TRACKING SESSION, AGAINST THE DATABASE (5.0H.50).
 *
 * `location.mjs` holds the rules and touches nothing. This holds the writes.
 * The split exists so that every rule — what counts as a teleport, when a
 * session times out, how old "now" is allowed to be — can be tested without a
 * server, and so that the one place that opens and closes sessions is small
 * enough to read in a sitting.
 *
 * THE INVARIANT: at most one open session per driver. Everything else follows
 * from it. A phone that reboots rejoins its session rather than starting a
 * second one; a driver who somehow has two devices shares the session between
 * them; and "is HSF collecting location from this person right now" has exactly
 * one answer at any moment. */

import { newId, nowIso } from './db.mjs';
import { classifySample, sessionShouldEnd, freshness, accurateForMath } from './location.mjs';
import { speedFor } from './location-activity.mjs';
import { businessToday } from './business-date.mjs';

const today = () => businessToday();

/** The driver's open session, if there is one — after closing it should it have
 *  timed out. Reading is the moment HSF notices a forgotten route. */
export async function openSessionFor(db, driverId, { now = Date.now() } = {}) {
  const row = await db.prepare(
    `SELECT * FROM driver_tracking_sessions
      WHERE driver_id = ? AND ended_at IS NULL
      ORDER BY started_at DESC LIMIT 1`
  ).bind(driverId).first();
  if (!row) return null;

  const end = sessionShouldEnd(row, { now, today: today() });
  if (end) {
    await closeSession(db, row.id, end.ended_by);
    return null;
  }
  return row;
}

/** Open a session, or return the one already open. Never opens a second. */
export async function startSession(db, {
  driverId, routeId, date, deviceId, startedBy, provider = 'WEB_FOREGROUND',
  isPractice = false, now = Date.now()
}) {
  const existing = await openSessionFor(db, driverId, { now });
  if (existing) {
    /* A session that gains a real background provider says so — a driver who
       installs the native app mid-shift should not have to close the day for
       the Operator to describe it honestly. */
    if (provider === 'NATIVE_BACKGROUND' && existing.provider !== 'NATIVE_BACKGROUND') {
      await db.prepare(
        `UPDATE driver_tracking_sessions SET provider = ?, updated_at = ? WHERE id = ?`
      ).bind(provider, nowIso(), existing.id).run();
      existing.provider = provider;
    }
    return { session: existing, created: false };
  }
  const id = newId('trk');
  const at = new Date(now).toISOString();
  await db.prepare(
    `INSERT INTO driver_tracking_sessions
       (id, driver_id, route_id, delivery_date, device_id, started_at, started_by,
        provider, is_practice, sample_count, quarantined_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`
  ).bind(id, driverId, routeId || null, date, deviceId || null, at,
         startedBy, provider, isPractice ? 1 : 0, at, at).run();

  const session = await db.prepare(
    `SELECT * FROM driver_tracking_sessions WHERE id = ?`).bind(id).first();
  return { session, created: true };
}

export async function closeSession(db, sessionId, endedBy) {
  const at = nowIso();
  await db.prepare(
    `UPDATE driver_tracking_sessions
        SET ended_at = COALESCE(ended_at, ?), ended_by = COALESCE(ended_by, ?), updated_at = ?
      WHERE id = ?`
  ).bind(at, endedBy, at, sessionId).run();
  return { ended_at: at, ended_by: endedBy };
}

/** THE SESSIONS NOBODY CLOSED, closed by the notifier's quarter-hour pass (ops-fixes-1). The Operator's NOW screen used
 *  to close them by reading them; reading never writes now, so this is where a forgotten session ends, with its day
 *  summary written as FINISH DAY would. Bounded, idempotent, never throws. */
export async function closeStaleSessions(db, { now = Date.now(), limit = 50 } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT * FROM driver_tracking_sessions WHERE ended_at IS NULL ORDER BY started_at ASC LIMIT ?`).bind(limit).all()
    .catch(() => ({ results: [] }));
  const closed = [];
  for (const row of results) {
    const end = sessionShouldEnd(row, { now, today: businessToday(now) });
    if (!end) continue;
    try {
      await closeSession(db, row.id, end.ended_by);
      const { driverDayLocation } = await import('./where-trucks.mjs');
      await driverDayLocation(db, row.driver_id, row.delivery_date, { persist: 'ALWAYS' }).catch(() => null);
      closed.push(row.id);
    } catch { /* the next pass tries again */ }
  }
  return { checked: results.length, closed: closed.length };
}

/** Close whatever is open for this driver. Idempotent: closing a closed day is
 *  not an error, it is a driver tapping the button twice. */
export async function stopTracking(db, driverId, endedBy = 'DRIVER_STOPPED') {
  const row = await db.prepare(
    `SELECT id FROM driver_tracking_sessions
      WHERE driver_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1`
  ).bind(driverId).first();
  if (!row) return { ended: false };
  await closeSession(db, row.id, endedBy);
  return { ended: true, session_id: row.id, ended_by: endedBy };
}

/** The newest believable sample of an open session — the driver's position. */
export async function lastGoodSample(db, sessionId) {
  return db.prepare(
    `SELECT lat, lng, accuracy_m, heading, speed_mps, speed_basis, recorded_at, received_at, source
       FROM driver_locations
      WHERE session_id = ? AND quality = 'GOOD'
      ORDER BY recorded_at DESC LIMIT 1`
  ).bind(sessionId).first();
}

/**
 * Record samples against a session.
 *
 * ORDERED BY THE PHONE'S CLOCK BEFORE ANYTHING ELSE, because a queue that
 * drained after a tunnel arrives in whatever order the queue felt like and the
 * teleport check is only meaningful in time order. A batch is graded against
 * the last good fix HSF already holds, then against itself.
 */
export async function recordSamples(db, session, samples, { now = Date.now(), activityFor = null } = {}) {
  const ordered = [...samples].sort((a, b) =>
    String(a.recorded_at || a.at || '').localeCompare(String(b.recorded_at || b.at || '')));

  let previous = await lastGoodSample(db, session.id);
  /* Speed is worked out only between fixes at 50 m or better (live-track-1): the reference for it is the last such. */
  let previousForSpeed = previous && accurateForMath(previous) ? previous : null;
  const accepted = [], quarantined = [], duplicates = [];
  const writes = [];
  const at = nowIso();

  for (const s of ordered) {
    const verdict = classifySample(s, previous, now);
    const recordedAt = String(s.recorded_at || s.at || '');
    /* SPEED, ALWAYS, WHEN IT CAN BE KNOWN (driver-location-1). The phone's own figure when it
       gave one; otherwise distance over time from the last good fix. Never invented. */
    const speed = speedFor({ ...s, recorded_at: recordedAt }, previousForSpeed);
    /* WHAT THE DRIVER WAS DOING, from his own events, as known when this arrived. */
    let act = null;
    if (activityFor) { try { act = activityFor(recordedAt); } catch { act = null; } }
    const row = {
      id: newId('loc'),
      session_id: session.id,
      driver_id: session.driver_id,
      route_id: session.route_id,
      delivery_date: session.delivery_date,
      route_version: s.route_version === undefined || s.route_version === null
        ? null : Number(s.route_version),
      recorded_at: recordedAt,
      received_at: at,
      lat: Number(s.lat), lng: Number(s.lng),
      accuracy_m: numOrNull(s.accuracy_m),
      heading: numOrNull(s.heading),
      speed_mps: speed.speed_mps,
      speed_basis: speed.basis,
      activity: act ? act.code : null,
      activity_ref: act ? act.ref : null,
      source: String(s.source || session.provider || 'WEB_FOREGROUND'),
      quality: verdict.quality,
      quality_reason: verdict.reason,
      write_key: s.write_key ? String(s.write_key) : null
    };
    /* A quarantined sample must not become the reference point for the next
       one, or a single bad fix drags the whole batch after it. */
    if (verdict.quality === 'GOOD') {
      previous = { lat: row.lat, lng: row.lng, recorded_at: row.recorded_at,
                   accuracy_m: row.accuracy_m };
      if (accurateForMath(previous)) previousForSpeed = previous;
      accepted.push(row);
    } else {
      quarantined.push({ recorded_at: row.recorded_at, reason: verdict.reason });
    }
    writes.push(
      db.prepare(
        `INSERT OR IGNORE INTO driver_locations
           (id, session_id, driver_id, route_id, delivery_date, route_version,
            recorded_at, received_at, lat, lng, accuracy_m, heading, speed_mps,
            source, quality, quality_reason, write_key, created_at,
            speed_basis, activity, activity_ref)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(row.id, row.session_id, row.driver_id, row.route_id, row.delivery_date,
             row.route_version, row.recorded_at, row.received_at, row.lat, row.lng,
             row.accuracy_m, row.heading, row.speed_mps, row.source, row.quality,
             row.quality_reason, row.write_key, at,
             row.speed_basis, row.activity, row.activity_ref)
    );
  }

  if (writes.length) await db.batch(writes);

  /* THE SESSION'S IDEA OF NOW is the newest GOOD sample it has ever held — not
     the newest in this batch. A queue replaying yesterday's tunnel must never
     move the dot backwards. */
  const newest = await lastGoodSample(db, session.id);
  const counted = await db.prepare(
    `SELECT COUNT(*) AS n,
            SUM(CASE WHEN quality = 'QUARANTINED' THEN 1 ELSE 0 END) AS bad
       FROM driver_locations WHERE session_id = ?`
  ).bind(session.id).first();

  await db.prepare(
    `UPDATE driver_tracking_sessions
        SET sample_count = ?, quarantined_count = ?, last_sample_at = ?,
            last_lat = ?, last_lng = ?, last_accuracy_m = ?,
            last_speed_mps = ?, last_speed_basis = ?, last_heading = ?, updated_at = ?
      WHERE id = ?`
  ).bind(Number((counted && counted.n) || 0), Number((counted && counted.bad) || 0),
         newest ? newest.recorded_at : session.last_sample_at || null,
         newest ? newest.lat : null, newest ? newest.lng : null,
         newest ? newest.accuracy_m : null,
         newest ? numOrNull(newest.speed_mps) : null, newest ? newest.speed_basis || null : null,
         newest ? numOrNull(newest.heading) : null, at, session.id).run();

  /* THE SPEED THE NEXT CADENCE IS CHOSEN FROM (live-track-1): the newest fix of this batch that has one. A vague fix
     (worse than 50 m) carries no speed, and must not drop a moving truck to the parked cadence. */
  const withSpeed = accepted.filter((r) => r.speed_mps !== null && r.speed_mps !== undefined)
    .sort((a, b) => String(a.recorded_at).localeCompare(String(b.recorded_at)));
  return {
    accepted: accepted.length,
    quarantined,
    duplicates: duplicates.length,
    current: newest || null,
    cadence_speed_mps: withSpeed.length ? withSpeed[withSpeed.length - 1].speed_mps : null
  };
}

/** What the phone said about the app being on screen (driver-location-1). A web phone stops
 *  reporting the moment the app leaves the screen; when it manages to say so first, the
 *  Operator reads "app closed since 10:42" instead of guessing at silence. */
export async function recordAppState(db, session, appState, at = nowIso()) {
  const st = String(appState || '').toUpperCase();
  if (!session || (st !== 'VISIBLE' && st !== 'HIDDEN')) return { recorded: false };
  const when = Number.isFinite(Date.parse(at)) && Date.parse(at) <= Date.now() + 120000 ? at : nowIso();
  /* Never let an older report overwrite a newer one: beacons from a closing page can land late. */
  await db.prepare(
    `UPDATE driver_tracking_sessions SET app_state = ?, app_state_at = ?, updated_at = ?
      WHERE id = ? AND (app_state_at IS NULL OR app_state_at <= ?)`
  ).bind(st, when, nowIso(), session.id, when).run();
  return { recorded: true, app_state: st, at: when };
}

/** What the Operator needs about one driver's live position, or an honest null. */
export async function liveLocationFor(db, driverId, date, { now = Date.now() } = {}) {
  const session = await db.prepare(
    `SELECT * FROM driver_tracking_sessions
      WHERE driver_id = ? AND delivery_date = ?
      ORDER BY started_at DESC LIMIT 1`
  ).bind(driverId, date).first();

  if (!session) {
    return { tracking: false, provider: 'NONE', sample: null, freshness: freshness(null, now) };
  }
  const ended = session.ended_at ? null : sessionShouldEnd(session, { now, today: today() });
  if (ended) await closeSession(db, session.id, ended.ended_by);

  const closed = !!session.ended_at || !!ended;
  const sample = session.last_lat === null || session.last_lat === undefined
    ? null
    : { lat: session.last_lat, lng: session.last_lng,
        accuracy_m: session.last_accuracy_m, at: session.last_sample_at };

  return {
    tracking: !closed,
    session_id: session.id,
    provider: session.provider,
    started_at: session.started_at,
    ended_at: session.ended_at || (ended ? nowIso() : null),
    ended_by: session.ended_by || (ended ? ended.ended_by : null),
    is_practice: !!session.is_practice,
    samples: Number(session.sample_count || 0),
    quarantined: Number(session.quarantined_count || 0),
    /* A CLOSED SESSION HAS NO CURRENT POSITION. Where a driver was at four
       o'clock is history; drawing it as a live dot at six is the single most
       dishonest thing this feature could do. */
    sample: closed ? null : sample,
    last_known: sample,
    freshness: freshness(closed ? null : (sample && sample.at), now)
  };
}

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
