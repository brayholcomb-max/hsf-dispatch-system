/* IS THIS DRIVER'S PHONE ACTUALLY ALLOWED TO SHARE ITS LOCATION? (release-c location, owner 2026-10-16)
 *
 * Owner: "When they're getting location, we need to know if they don't have it on Always Allow or if they
 * turned it off. Very important for the operator to see and check with the guys, and he should get a
 * notification."
 *
 * WHAT THE PHONE CAN SAY TODAY, and nothing more (no state is ever invented; UNKNOWN is a state):
 *
 *   permission  the HSF Driver iPhone app (window.HSFLocationNative.status(), shipped in build 4) reports
 *               the raw iOS answer: ALWAYS, WHEN_IN_USE, DENIED, RESTRICTED, NOT_DETERMINED. Safari / the
 *               Home Screen web app can only say GRANTED, PROMPT or DENIED (navigator.permissions, and a
 *               watchPosition PERMISSION_DENIED error). A web page can never be "Always".
 *   precision   no shipped build reports it. HSF reads it from the accuracy of the fixes it already stores
 *               (precisionFromSamples). A phone that one day reports it outright (the native spec) wins.
 *   services    Location Services off for the whole phone: iOS reports that to the app as DENIED, so it is
 *               folded into "location is off". UNKNOWN unless a phone says otherwise.
 *   low_power   no shipped build can tell. UNKNOWN unless a phone says otherwise.
 *   sharing off the driver's own "Turn off sharing for this route" is already a fact on the server: the
 *               tracking session ends DRIVER_STOPPED (location.js STOP). Read from there, not re-reported.
 *
 * STORED AS AN EVENT, NOT A NEW TABLE. One audit_log row (entity_type device_location_permission, entity_id
 * the paired device) each time a phone's answer CHANGES. The newest row per device is the current state;
 * the rows before it are when it changed. No migration: audit_log already has the (entity_type, entity_id,
 * created_at) index this reads with.
 *
 * WHO IS ASKED ABOUT. A driver on an APPROVED production route today or tomorrow whose day is not closed.
 * A phone that has never reported says nothing (the phone-readiness card already covers a silent phone);
 * a phone that reported UNKNOWN says nothing; a web phone that is allowed while open and precise says
 * nothing (it is the best a web page can be, and the NOW screen already says "only while the app is open").
 *
 * NOTHING HERE SENDS ANYTHING. No customer and no driver is ever messaged. */

import { newId, nowIso } from './db.mjs';
import { businessToday, addDays, businessClock } from './business-date.mjs';

export const ENTITY = 'device_location_permission';
export const ACTION = 'LOCATION_PERMISSION';

const PROVIDERS = ['NATIVE_BACKGROUND', 'WEB_FOREGROUND'];
const PERMISSIONS = ['ALWAYS', 'WHEN_IN_USE', 'NOT_DETERMINED', 'DENIED', 'RESTRICTED', 'GRANTED', 'PROMPT', 'UNKNOWN'];
const PRECISIONS = ['PRECISE', 'APPROXIMATE', 'UNKNOWN'];
const ON_OFF = ['ON', 'OFF', 'UNKNOWN'];
const ERRORS = ['PERMISSION_DENIED', 'POSITION_UNAVAILABLE', 'TIMEOUT'];

const pick = (v, list, fallback = 'UNKNOWN') => {
  const s = String(v === null || v === undefined ? '' : v).toUpperCase().trim();
  return list.indexOf(s) !== -1 ? s : fallback;
};

/* ONLY THESE FIELDS, ONLY THESE WORDS. Anything else a phone sends is dropped, so nothing free-text (and
   no position) can ever be stored here. */
export function normalizeReport(body) {
  const b = body && typeof body === 'object' ? body : {};
  return {
    provider: pick(b.provider, PROVIDERS, null),
    permission: pick(b.permission, PERMISSIONS),
    precision: pick(b.precision, PRECISIONS),
    services: pick(b.services, ON_OFF),
    low_power: pick(b.low_power, ON_OFF),
    error: pick(b.error, ERRORS, null)
  };
}

const sameState = (a, b) => !!a && !!b && ['provider', 'permission', 'precision', 'services', 'low_power', 'error']
  .every((k) => (a[k] || null) === (b[k] || null));

/* One row when the answer changed, nothing when it did not. A phone with no device id (an old pairing)
   is keyed by its driver. */
export async function recordLocationPermission(db, { driverId, deviceId = null, report, now = nowIso() } = {}) {
  if (!driverId) return { recorded: false, why: 'NO_DRIVER' };
  const state = normalizeReport(report);
  const entityId = deviceId || ('driver:' + driverId);
  const prev = await db.prepare(
    `SELECT after_json FROM audit_log WHERE entity_type = ? AND entity_id = ?
      ORDER BY created_at DESC, rowid DESC LIMIT 1`).bind(ENTITY, entityId).first().catch(() => null);
  let before = null;
  try { before = prev ? JSON.parse(prev.after_json) : null; } catch { before = null; }
  if (sameState(before, state)) return { recorded: false, changed: false, state };
  await db.prepare(
    `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
     VALUES (?, 'DRIVER', ?, ?, ?, ?, ?, ?, ?)`
  ).bind(newId('aud'), driverId, ACTION, ENTITY, entityId, before ? JSON.stringify(before) : null,
    JSON.stringify(state), now).run();
  return { recorded: true, changed: true, state };
}

/* THE iPHONE APP'S ENGINE, AS IT SAID WHEN IT CAME BACK TO THE SCREEN (live-track-1). The same one-row-per-change shape
   as the permission, under its own entity. Only these fields and words; never a position. */
export const HEALTH_ENTITY = 'device_location_health';
export const HEALTH_ACTION = 'LOCATION_HEALTH';
export function normalizeHealth(body) {
  const b = body && typeof body === 'object' ? body : {};
  const iso = (v) => (v && Number.isFinite(Date.parse(String(v))) ? new Date(Date.parse(String(v))).toISOString() : null);
  return {
    verdict: pick(b.verdict, ['OK', 'REARM', 'STOP']),
    why: pick(b.why, ['NOT_RUNNING', 'NOT_UPDATING', 'SESSION_CLOSED'], null),
    native_active: b.native_active === true, native_updating: b.native_updating === true,
    session_open: b.session_open === true,
    last_sent_at: iso(b.last_sent_at),
    queued: Number.isFinite(Number(b.queued)) && b.queued !== null ? Math.max(0, Math.min(100000, Math.round(Number(b.queued)))) : null,
    permission: pick(b.permission, PERMISSIONS)
  };
}
export async function recordLocationHealth(db, { driverId, deviceId = null, report, now = nowIso() } = {}) {
  if (!driverId) return { recorded: false };
  const state = normalizeHealth(report);
  const entityId = deviceId || ('driver:' + driverId);
  const prev = await db.prepare(
    `SELECT after_json FROM audit_log WHERE entity_type = ? AND entity_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`)
    .bind(HEALTH_ENTITY, entityId).first().catch(() => null);
  let before = null;
  try { before = prev ? JSON.parse(prev.after_json) : null; } catch { before = null; }
  /* "Changed" ignores the clock fields: the same engine state is not news because a minute passed. */
  const same = before && ['verdict', 'why', 'native_active', 'native_updating', 'session_open', 'permission']
    .every((k) => before[k] === state[k]);
  if (same) return { recorded: false, state };
  await db.prepare(
    `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
     VALUES (?, 'DRIVER', ?, ?, ?, ?, ?, ?, ?)`
  ).bind(newId('aud'), driverId, HEALTH_ACTION, HEALTH_ENTITY, entityId, before ? JSON.stringify(before) : null,
    JSON.stringify(state), now).run();
  return { recorded: true, state };
}

/* The newest answer from every active phone of these drivers: Map(driver_id -> [{device_id, state, at}]). */
export async function latestReports(db, driverIds) {
  const ids = [...new Set((driverIds || []).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const marks = ids.map(() => '?').join(',');
  const { results = [] } = await db.prepare(
    `SELECT a.actor_id AS driver_id, a.entity_id, a.after_json, a.created_at
       FROM audit_log a
      WHERE a.entity_type = ? AND a.actor_id IN (${marks})
        AND (a.entity_id LIKE 'driver:%' OR a.entity_id IN
              (SELECT v.id FROM driver_devices v WHERE v.driver_id = a.actor_id AND v.active = 1))
        /* THE NEWEST ROW, ONE PER PHONE (release-c-1). Two reports in the same millisecond (the readiness check and the
           change report arriving together) tie on created_at, and a random id is no order: insertion order is. */
        AND a.rowid = (SELECT b.rowid FROM audit_log b
                        WHERE b.entity_type = a.entity_type AND b.entity_id = a.entity_id
                        ORDER BY b.created_at DESC, b.rowid DESC LIMIT 1)`
  ).bind(ENTITY, ...ids).all().catch(() => ({ results: [] }));
  for (const r of results) {
    let state = null; try { state = JSON.parse(r.after_json); } catch { state = null; }
    if (!state) continue;
    if (!out.has(r.driver_id)) out.set(r.driver_id, []);
    out.get(r.driver_id).push({ device_id: String(r.entity_id).startsWith('driver:') ? null : r.entity_id,
      state, at: r.created_at });
  }
  return out;
}

/* APPROXIMATE, FROM WHAT THE PHONE SENT. With Precise Location off, iOS hands out a rough area kilometres
   wide instead of a point; a GPS fix in a truck is tens of metres. Three fixes in a row all this rough is
   not a bad moment, it is a setting. One tight fix proves precise. Anything else is UNKNOWN. */
export const APPROXIMATE_FROM_M = 1500;
export const PRECISE_UNDER_M = 200;
export function precisionFromSamples(samples) {
  const acc = (samples || []).map((s) => (s && s.accuracy_m !== null && s.accuracy_m !== undefined
    && s.accuracy_m !== '' ? Number(s.accuracy_m) : NaN)).filter((n) => Number.isFinite(n));
  if (!acc.length) return { precision: 'UNKNOWN', accuracy_m: null };
  const last = acc[acc.length - 1];
  const tail = acc.slice(-3);
  if (tail.length === 3 && tail.every((n) => n >= APPROXIMATE_FROM_M)) return { precision: 'APPROXIMATE', accuracy_m: last };
  if (last < PRECISE_UNDER_M) return { precision: 'PRECISE', accuracy_m: last };
  return { precision: 'UNKNOWN', accuracy_m: last };
}

/* ------------------------------------------------------------------ the words */

const NATIVE_PATH = 'Settings > HSF Driver > Location > Always, and Precise Location on';
const WEB_PATH = 'Settings > Privacy & Security > Location Services > Safari Websites > While Using the App, ' +
  'and Precise Location on';
/* His first name; a fixture's "ZZ " prefix is not a name (the same rule as notify-target.mjs). */
const firstOf = (name) => (String(name || '').trim().replace(/^zz\s+/i, '').split(/\s+/)[0] || 'the driver');

/* What is wrong, worst first. Each: the card's headline, one sentence of why it matters, and what to tell
   him, in the words of the Settings screens he will actually see. */
export const PROBLEMS = {
  SHARING_OFF: { rank: 0, push: 'turned off location sharing' },
  LOCATION_OFF: { rank: 1, push: 'has location off' },
  LOCATION_BLOCKED: { rank: 1, push: 'has location blocked' },
  /* live-track-1 (owner 2026-11-13, "I need to know immediately"): he tapped GO and no position has come in since. */
  NO_FIX: { rank: 1, push: 'started his route and HSF has no location' },
  /* live-track-1 (Warrick, 11/14: on Always, dark 35 min). The iPhone app was sending, and stopped while he was DRIVING (not
     at a stop, where build 4 rightly sends nothing while the truck is still). */
  STALE: { rank: 1, push: 'stopped sending location while driving' },
  NOT_ANSWERED: { rank: 2, push: 'has not allowed location' },
  NOT_ALWAYS: { rank: 3, push: 'has location on While Using, not Always' },
  APPROXIMATE: { rank: 4, push: 'has Precise Location off' }
};

function wordsFor(problem, { first, web, at, accuracy_m, goAt = null, noFixMin = null }) {
  const path = web ? WEB_PATH : NATIVE_PATH;
  switch (problem) {
    case 'STALE':
      return { headline: first + '\u2019s iPhone app stopped sending his location',
        detail: 'Nothing from his phone for ' + (noFixMin || STALE_MINUTES) + ' min while he is driving between stops. ' +
          'The app may have been closed, or the phone is off or out of signal.',
        tell: 'Text ' + first + ' (button below): opening the HSF Driver app for a moment starts it again.' };
    case 'NO_FIX':
      return { headline: first + ' started his route and HSF has no location from his phone',
        detail: 'He tapped GO' + (goAt ? ' at ' + goAt : '') + (noFixMin ? ' (' + noFixMin + ' min ago)' : '') +
          ' and not one position has arrived since. Location may be off, or he is not in the HSF Driver app.',
        tell: 'Text ' + first + ' (button below) or call him: ' + NATIVE_PATH + '.' };
    case 'SHARING_OFF':
      return { headline: first + ' turned off location sharing',
        detail: 'He turned it off in the HSF app' + (at ? ' at ' + at : '') + ' with his route still going. ' +
          'HSF cannot see his truck.',
        tell: 'Call ' + first + '. Tell him: open HSF, tap Settings, and under Location tap TURN LOCATION SHARING ' +
          'BACK ON.' };
    case 'LOCATION_OFF':
      return { headline: first + '’s phone has location off for HSF',
        detail: 'HSF cannot see his truck. Either location is off for HSF, or Location Services is off for the ' +
          'whole phone.',
        tell: 'Tell ' + first + ': ' + path + '. If that is greyed out, turn on Settings > Privacy & Security > ' +
          'Location Services first.' };
    case 'LOCATION_BLOCKED':
      return { headline: first + '’s phone blocks location for HSF',
        detail: 'A restriction on his phone (Screen Time, or a parent’s settings) stops HSF seeing his truck.',
        tell: 'Tell ' + first + ': Settings > Screen Time > Content & Privacy Restrictions > Location Services > ' +
          'Allow Changes. Then ' + path + '.' };
    case 'NOT_ANSWERED':
      return { headline: first + ' has not allowed location yet',
        detail: 'His phone never answered the location question, so HSF cannot see his truck.',
        tell: web ? 'Tell ' + first + ': open HSF and tap Allow when it asks for your location.'
          : 'Tell ' + first + ': open HSF Driver and tap Allow when it asks. Then ' + path + '.' };
    case 'NOT_ALWAYS':
      return { headline: first + '’s location is on While Using, not Always',
        detail: 'HSF can lose his truck when he switches to Maps or locks the phone, and cannot pick it back up ' +
          'if the app is closed.',
        tell: 'Tell ' + first + ': ' + NATIVE_PATH + '.' };
    case 'APPROXIMATE':
      return { headline: first + '’s location is approximate, not precise',
        detail: 'His phone is sending a rough area' + (accuracy_m ? ' about ' +
          (accuracy_m >= 1609 ? Math.round(accuracy_m / 1609) + ' mi' : Math.round(accuracy_m) + ' m') + ' wide' : '') +
          ', not where his truck is.',
        tell: 'Tell ' + first + ': ' + path + '.' };
    default:
      return null;
  }
}

/* ONE DRIVER, ONE ROUTE: the worst thing wrong, or null when nothing is known to be wrong.
 *
 *   report     the newest answer from the phone that speaks for him (or null: never reported)
 *   samples    today's newest fixes on this route, oldest first (precision when the phone did not say)
 *   session    his newest tracking session for this route (sharing turned off by him)
 *   departed   he has left the barn on it (a phone that has not been asked yet is not a problem before) */
/* GO WITH NO POSITION (live-track-1). After this long with not one fix since GO, HSF says so out loud, whatever the
   phone last reported: a phone that denied and never told HSF looks exactly like this. */
export const NO_FIX_MINUTES = 5;
/* THE ONES THAT CANNOT WAIT (live-track-1): during his route today, HSF cannot see the truck at all. These buzz as their
   own push kind (DRIVER_LOCATION_DENIED), so a phone already buzzed for "not on Always" still buzzes when it gets worse,
   and the TODAY card is red with one-tap TEXT HIM. */
export const SEVERE_PROBLEMS = ['SHARING_OFF', 'LOCATION_OFF', 'LOCATION_BLOCKED', 'NO_FIX', 'STALE'];
/* WENT DARK WHILE DRIVING (live-track-1): the iPhone app, between stops, nothing for this long. */
export const STALE_MINUTES = 15;
/* For STALE: the app's own words would be wrong ("location is off"), so the text asks him to open the app. NEW WORDING:
   the owner's OK is needed before it is first sent; the card only drafts it. */
export function locationStaleText(firstName) {
  const f = String(firstName || '').trim();
  return 'Hey ' + (f || 'there') + ', this is Harry, Bray\u2019s AI assistant. HSF stopped getting your location. ' +
    'Please open the HSF Driver app for a moment so it starts again.';
}
/* The text the owner wrote for it (2026-11-13). Drivers only; Harry is the AI assistant's name on driver texts. */
export function locationOffText(firstName) {
  const f = String(firstName || '').trim();
  return 'Hey ' + (f || 'there') + ', this is Harry, Bray\u2019s AI assistant. Your location is off in the HSF app. ' +
    'Please open Settings > HSF Driver > Location > Always.';
}

export function judgeLocation({ driverName = '', report = null, samples = [], session = null, departed = false,
                                dayClosed = false, goAt = null, lastFixAt = null, now = null,
                                drivingSince = null, nativeSession = false } = {}) {
  if (dayClosed) return null;
  const first = firstOf(driverName);
  const st = report ? normalizeReport(report.state || report) : null;
  const web = !!st && st.provider === 'WEB_FOREGROUND';
  const found = [];

  const endedBy = session ? String(session.ended_by || '').toUpperCase() : '';
  if (session && session.ended_at && endedBy === 'DRIVER_STOPPED') found.push('SHARING_OFF');

  if (st) {
    const p = st.permission;
    if (p === 'DENIED' || st.services === 'OFF' || (st.error === 'PERMISSION_DENIED' && p !== 'ALWAYS' && p !== 'WHEN_IN_USE')) {
      found.push('LOCATION_OFF');
    } else if (p === 'RESTRICTED') {
      found.push('LOCATION_BLOCKED');
    } else if ((p === 'NOT_DETERMINED' || p === 'PROMPT') && departed) {
      found.push('NOT_ANSWERED');
    } else if (p === 'WHEN_IN_USE') {
      found.push('NOT_ALWAYS');
    }
  }
  /* GO, AND NOTHING SINCE (live-track-1). Only when the caller knows when GO was (TODAY's own check does). A fix up to
     two minutes before GO counts: the phone often has one from the barn as it opens the session. */
  let noFixMin = null;
  const goMs = Date.parse(goAt || ''), nowMs = now === null ? NaN : Number(now);
  if (departed && Number.isFinite(goMs) && Number.isFinite(nowMs) && nowMs - goMs >= NO_FIX_MINUTES * 60000) {
    const lastMs = Date.parse(lastFixAt || '');
    if (!Number.isFinite(lastMs) || lastMs < goMs - 120000) {
      found.push('NO_FIX');
      noFixMin = Math.round((nowMs - goMs) / 60000);
    }
  }
  /* WENT DARK WHILE DRIVING (live-track-1). The iPhone app's session is open, he is between stops (his own last tap was
     leaving one, or leaving the barn), and the newest fix is older than STALE_MINUTES and older than that tap. */
  if (nativeSession && departed && found.indexOf('NO_FIX') === -1 && Number.isFinite(nowMs)) {
    const lastMs = Date.parse(lastFixAt || ''), drivMs = Date.parse(drivingSince || '');
    if (Number.isFinite(lastMs) && Number.isFinite(drivMs) && nowMs - lastMs >= STALE_MINUTES * 60000 &&
        nowMs - drivMs >= STALE_MINUTES * 60000) {
      found.push('STALE');
      noFixMin = Math.round((nowMs - Math.max(lastMs, drivMs)) / 60000);
    }
  }
  /* The phone's own word on precision wins; otherwise the fixes it sent today. */
  const fromFixes = precisionFromSamples(samples);
  const precision = st && st.precision !== 'UNKNOWN' ? st.precision : fromFixes.precision;
  if (precision === 'APPROXIMATE' && found.indexOf('LOCATION_OFF') === -1 && found.indexOf('LOCATION_BLOCKED') === -1) {
    found.push('APPROXIMATE');
  }
  if (!found.length) return null;
  found.sort((a, b) => PROBLEMS[a].rank - PROBLEMS[b].rank);
  const problem = found[0];
  const at = session && session.ended_at ? businessClock(session.ended_at) : null;
  const w = wordsFor(problem, { first, web, at, accuracy_m: fromFixes.accuracy_m,
    goAt: Number.isFinite(goMs) ? businessClock(goMs) : null, noFixMin });
  const also = found.slice(1).map((k) => PROBLEMS[k].push);
  return {
    problem, problems: found,
    headline: w.headline,
    detail: w.detail + (also.length ? ' Also: he ' + also.join('; ') + '.' : ''),
    tell: w.tell,
    push_words: first + ' ' + PROBLEMS[problem].push,
    phone: {
      provider: st ? st.provider : null,
      permission: st ? st.permission : 'UNKNOWN',
      precision, precision_basis: st && st.precision !== 'UNKNOWN' ? 'PHONE' : (fromFixes.precision === 'UNKNOWN' ? null : 'FIXES'),
      accuracy_m: fromFixes.accuracy_m,
      services: st ? st.services : 'UNKNOWN',
      low_power: st ? st.low_power : 'UNKNOWN',
      reported_at: report ? report.at || null : null,
      device_id: report ? report.device_id || null : null,
      sharing_off_at: problem === 'SHARING_OFF' || found.indexOf('SHARING_OFF') !== -1 ? session.ended_at : null
    }
  };
}

/* ------------------------------------------------------------------ the database half */

/* THE PHONE THAT SPEAKS FOR HIM: the one carrying today's session when it has said anything, else the one
   that reported most recently. */
export function reportFor(reports, session = null) {
  const mine = reports || [];
  return (session && session.device_id && mine.find((x) => x.device_id === session.device_id)) ||
    mine.slice().sort((a, b) => String(b.at).localeCompare(String(a.at)))[0] || null;
}

/* EVERY DRIVER ON AN APPROVED ROUTE ON THESE DAYS WHOSE LOCATION IS KNOWN TO BE WRONG. One row each:
   { route_id, route_date, driver_id, driver_name, driver_phone, ...judgeLocation }. Defaults to today
   and tomorrow. Never throws: an unreadable answer is no card, never a guessed one. */
export async function locationProblems(db, { days = null, now = Date.now() } = {}) {
  const today = businessToday(now);
  const want = (days && days.length ? days : [today, addDays(today, 1)]).filter(Boolean);
  if (!want.length) return [];
  const q = (sql, ...b) => db.prepare(sql).bind(...b).all().then((r) => r.results || []).catch(() => []);
  const marks = want.map(() => '?').join(',');
  const routes = await q(
    `SELECT r.id AS route_id, r.route_date, r.driver_id, d.display_name AS driver_name, d.phone AS driver_phone,
            EXISTS (SELECT 1 FROM route_departures dep WHERE dep.route_id = r.id AND dep.departed_at IS NOT NULL) AS departed,
            (SELECT MIN(dep.departed_at) FROM route_departures dep WHERE dep.route_id = r.id) AS departed_at,
            EXISTS (SELECT 1 FROM route_day_close c WHERE c.route_id = r.id) AS closed
       FROM routes r JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date IN (${marks}) AND r.status = 'APPROVED' AND r.practice_session_id IS NULL
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION' AND d.active = 1
      ORDER BY r.route_date, d.display_name`, ...want);
  if (!routes.length) return [];
  const reports = await latestReports(db, routes.map((r) => r.driver_id));
  const out = [];
  for (const r of routes) {
    if (Number(r.closed)) continue;
    const isToday = r.route_date === today;
    const sessions = isToday ? await q(
      `SELECT id, device_id, started_at, ended_at, ended_by, provider FROM driver_tracking_sessions
        WHERE driver_id = ? AND delivery_date = ? AND is_practice = 0
        ORDER BY started_at DESC LIMIT 1`, r.driver_id, r.route_date) : [];
    const session = sessions[0] || null;
    const samples = session && !session.ended_at ? (await q(
      `SELECT accuracy_m, recorded_at FROM driver_locations
        WHERE driver_id = ? AND delivery_date = ? AND quality = 'GOOD'
        ORDER BY recorded_at DESC LIMIT 3`, r.driver_id, r.route_date)).reverse() : [];
    const report = reportFor(reports.get(r.driver_id) || [], session);
    /* GO: the departure, else the moment sharing opened (the load left the barn). Only today's route is asked. */
    const departed = !!Number(r.departed) || !!session;
    const goAt = isToday ? (r.departed_at || (session && session.started_at) || null) : null;
    const lastFix = goAt ? (await q(
      `SELECT MAX(recorded_at) AS at FROM driver_locations WHERE driver_id = ? AND delivery_date = ? AND quality = 'GOOD'`,
      r.driver_id, r.route_date))[0] : null;
    /* DRIVING SINCE: his newest own tap, when it says he is on the road (left a stop, or started driving to one); a tap
       saying he is AT a stop (arrived, parking, delivering) means no position is expected while the truck is still. */
    let drivingSince = null;
    if (session && !session.ended_at && String(session.provider || '') === 'NATIVE_BACKGROUND') {
      const last = (await q(
        `SELECT e.event_type AS t, COALESCE(e.client_created_at, e.server_received_at) AS at
           FROM completion_events e JOIN route_stops s ON s.id = e.route_stop_id
          WHERE s.route_id = ? ORDER BY at DESC LIMIT 1`, r.route_id))[0];
      if (!last) drivingSince = goAt;
      else if (['STARTED_DRIVING', 'COMPLETE'].indexOf(String(last.t)) !== -1) drivingSince = last.at;
    }
    const verdict = judgeLocation({ driverName: r.driver_name, report, samples, session,
      departed, dayClosed: false, goAt, lastFixAt: lastFix ? lastFix.at : null, now,
      drivingSince, nativeSession: !!drivingSince });
    if (!verdict) continue;
    /* SEVERE: his route is going today and HSF cannot see the truck at all (live-track-1). */
    const severe = isToday && departed && SEVERE_PROBLEMS.indexOf(verdict.problem) !== -1;
    const first = firstOf(r.driver_name);
    out.push({ route_id: r.route_id, route_date: r.route_date, driver_id: r.driver_id,
      driver_name: r.driver_name, driver_phone: r.driver_phone || null, is_today: isToday, ...verdict,
      severe, driver_first: first, go_at: goAt,
      driver_text: severe ? (verdict.problem === 'STALE' ? locationStaleText(first) : locationOffText(first)) : null });
  }
  return out;
}
