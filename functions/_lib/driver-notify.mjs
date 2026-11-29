/* ALERTS ON THE DRIVER'S OWN PHONE (driver-push-1, owner 2026-10-17).
 *
 * Owner: "make sure the app can send notifications to the drivers. Make it easy for them." Then, the same evening:
 * "the driver alert should just be the morning of the day before so they're ready, and then another one the night
 * before too." Four kinds, and nothing else, ever:
 *
 *   DRIVER_ROUTE_READY    the moment a day is approved and HIS route on it is new
 *   DRIVER_ROUTE_CHANGED  the moment a re-approval (any source: Lyle's APPROVE & SEND, MANUAL, the auto REPAIR)
 *                         changes what he was already told: which stops, their order, or his barn time
 *   DRIVER_DAY_BEFORE     9 AM the day before his route day: "Tomorrow you're driving", his barn time
 *   DRIVER_NIGHT_BEFORE   7 PM the night before, only while he has NOT done Prepare for tomorrow (the same
 *                         detection that raises Lyle's DRIVER_GEAR_NOT_CONFIRMED card: gear-check.mjs)
 *
 * There is no morning-of "leave for the barn" alert: the owner dropped it (the two the day before are the ones).
 *
 * WHO HEARS IT. Exactly one person: the driver the route row names (routes.driver_id). The ledger row is keyed on
 * that driver, and a send reads only that driver's own subscriptions (driver_push_subscriptions.driver_id), so a
 * driver can never be buzzed about somebody else's route. A driver's phone is never in push_subscriptions, so no
 * Operator alert can reach it either (migration 0105).
 *
 * WHAT IT SAYS. The day, his barn time and what to bring. Never a customer: not a name, an address, an amount or a
 * count of anybody's wood. The push is bodiless like every HSF push (web-push.mjs); the phone asks
 * /api/driver/push-latest for the words of its own alert.
 *
 * WHEN IT MAY BUZZ. The owner's rules (notify-rules.mjs DRIVER_NOTIFY_KINDS): one switch per kind, and the owner's
 * ONE quiet-hours window (21:00 to 07:00 by default). None of the four goes through quiet hours unless the owner
 * ticks it. THE CHOICE FOR A ROUTE APPROVED IN QUIET HOURS: it is HELD and sent once when quiet hours end (7:00),
 * if it is still true (his route still exists, its day has not passed, and no later approval replaced it, in which
 * case only the newest one goes). Not skipped: a driver whose Sunday route was approved at 10 PM needs to hear it,
 * and 7 AM is soon enough for a day that is never earlier than the next one. The two scheduled kinds are
 * "of their moment" and expire instead: a 9 AM "tomorrow you're driving" is not sent at 7 PM, and a 7 PM
 * night-before held by quiet hours is never sent the next morning as "tomorrow".
 *
 * DEDUPED for ever by the ledger's unique (driver, kind, subject): a route notice is one per approved route
 * version, a day-before or night-before one per route day. A heartbeat every 15 minutes, a second sender (the
 * Pages app at approval and the notifier Worker), or a replayed approval can never buzz twice. The claim before a
 * send is the same compare-and-set shape as operator-events.mjs (rounds + last_attempt_at), so the two senders
 * cannot both send one alert.
 *
 * NOTHING HERE TEXTS ANYBODY, writes a customer communication, or touches a route. */

import { newId } from './db.mjs';
import { businessToday, businessMinutes, addDays, businessInstant, dayOfWeek } from './business-date.mjs';
import { sendPush, VAPID_PUBLIC_KEY } from './web-push.mjs';
import { readRules, driverKindRule, inQuiet, quietEndAfter } from './notify-rules.mjs';
import { hhmmOfClock } from './told-barn-time.mjs';
import { gearNotConfirmed, GEAR_CHECK_MINUTE } from './gear-check.mjs';

export const KINDS = Object.freeze({
  ROUTE_READY: 'DRIVER_ROUTE_READY', ROUTE_CHANGED: 'DRIVER_ROUTE_CHANGED',
  DAY_BEFORE: 'DRIVER_DAY_BEFORE', NIGHT_BEFORE: 'DRIVER_NIGHT_BEFORE',
  /* live-track-1 (owner 2026-11-14: three drivers drove without tapping GO). His barn time + 10 minutes, GO not tapped. */
  GO_REMINDER: 'DRIVER_GO_REMINDER'
});
/* The GO reminder: from his barn time + 10 min until + 2 h (after that, Lyle's ROUTE_NOT_STARTED / NO_SHOW alerts own it). */
export const GO_REMINDER_AFTER_MIN = 10;
export const GO_REMINDER_UNTIL_MIN = 120;
const ROUTE_KINDS = [KINDS.ROUTE_READY, KINDS.ROUTE_CHANGED];
export const TEST_KIND = 'DRIVER_TEST';

/* 9:00 AM to noon Eastern the day before. A route approved after noon was already announced by ROUTE_READY the
   moment it was approved, so a "tomorrow you're driving" at 3 PM would only be the same news twice. */
export const DAY_BEFORE_FROM_MIN = 9 * 60;
export const DAY_BEFORE_UNTIL_MIN = 12 * 60;
/* A route notice sent this recently makes the morning one redundant (approved at 8:50, ready at 8:50: no second
   buzz at 9:00). */
export const DAY_BEFORE_QUIET_AFTER_ROUTE_HOURS = 3;
/* The same bound as the Operator alerts: a phone that refuses eight rounds is broken, not slow. */
export const ROUND_LIMIT = 8;
/* How long a sent alert can still be the answer to a phone's "what was that push?". The push TTL is an hour. */
export const LATEST_WITHIN_MINUTES = 60;

export const FALLBACK = Object.freeze({ title: 'High School Firewood', body: 'Open HSF to see what changed.',
  tag: 'hsf-driver-alert', url: '#/home' });
export const TEST_WORDS = Object.freeze({ title: 'High School Firewood',
  body: 'Test alert: this phone will get your HSF alerts.' });

/* ------------------------------------------------------------------ the words */

/* BE AT THE BARN BY, the figure his phone's night card shows (app.js barnByMin, owner 2026-10-16: "a little
   overestimated so they arrive early"): the approved barn start rounded DOWN to the quarter hour, then 15 minutes
   earlier. The same formula on both sides, so the alert and the card can never name different times. Null when the
   route carries no barn time: the alert then says nothing about the barn, never an invented time. */
export function barnByMin(startMin) {
  const m = Number(startMin);
  if (startMin === null || startMin === undefined || startMin === '' || !Number.isFinite(m)) return null;
  return Math.max(0, Math.floor(m / 15) * 15 - 15);
}
/* routes.planned_schedule_json -> the barn-by minute (the same field /api/driver/route/current sends the phone). */
export function barnByOfSchedule(plannedScheduleJson) {
  let p = null;
  try { p = plannedScheduleJson ? JSON.parse(plannedScheduleJson) : null; } catch { p = null; }
  const hhmm = p && p.starts_at_barn ? hhmmOfClock(String(p.starts_at_barn)) : null;
  if (!hhmm) return null;
  return barnByMin(Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5)));
}
export function clockOfMin(min) {
  const h24 = Math.floor(min / 60) % 24, mm = min % 60;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return h12 + ':' + (mm < 10 ? '0' : '') + mm + ' ' + (h24 < 12 ? 'AM' : 'PM');
}
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/* "today", "tomorrow", "Sunday" within the week, "Sunday, Oct 25" beyond it. Computed when the alert is SENT, so a
   route notice held overnight by quiet hours says "today" on the morning it is about, not "tomorrow". */
export function dayWord(routeDate, today) {
  if (routeDate === today) return 'today';
  if (routeDate === addDays(today, 1)) return 'tomorrow';
  const dow = dayOfWeek(routeDate);
  const name = dow === null ? String(routeDate) : WEEKDAYS[dow];
  const ahead = Math.round((Date.parse(routeDate + 'T12:00:00Z') - Date.parse(today + 'T12:00:00Z')) / 86400000);
  if (ahead > 1 && ahead < 7) return name;
  return name + ', ' + MONTHS[Number(String(routeDate).slice(5, 7)) - 1] + ' ' + Number(String(routeDate).slice(8, 10));
}

/* EVERY DRIVER ALERT'S WORDS, in one place. Title says what; body says the one thing to do; url is where a tap
   opens on his phone (the Driver app's own screens: home, stops, Ready for tomorrow). */
export function driverWords(kind, { routeDate, barnBy = null, today }) {
  const day = dayWord(routeDate, today);
  const barn = barnBy === null || barnBy === undefined ? null : clockOfMin(Number(barnBy));
  const Day = day.charAt(0).toUpperCase() + day.slice(1);
  switch (kind) {
    case KINDS.ROUTE_READY:
      return { title: 'Your route for ' + day + ' is ready',
        body: (barn ? 'Be at the barn by ' + barn + '. ' : '') + 'Tap to see it.', url: '#/home' };
    case KINDS.ROUTE_CHANGED:
      return { title: 'Your route for ' + day + ' changed',
        body: (barn ? 'Be at the barn by ' + barn + '. ' : '') + 'Tap to see it.', url: '#/home' };
    case KINDS.DAY_BEFORE:
      return { title: Day === 'Tomorrow' ? 'Tomorrow you’re driving' : Day + ' you’re driving',
        body: (barn ? 'Be at the barn by ' + barn + '. ' : '') + 'Tap to see your stops.', url: '#/stops' };
    /* Owner 2026-10-21: "Tomorrow: be at the barn by H:MM. Open the app and tap Prepare for tomorrow." Only while he
       has not prepared (the raise and the send both check), once per route day. */
    /* live-track-1: once, if GO was not tapped by his barn time + 10 min. */
    case KINDS.GO_REMINDER:
      return { title: 'Tap GO in HSF when you leave the barn',
        body: (barn ? 'You were due at the barn by ' + barn + '. ' : '') + 'GO starts your route and your location.',
        url: '#/home' };
    case KINDS.NIGHT_BEFORE:
      return { title: barn ? Day + ': be at the barn by ' + barn : Day + ' you’re driving',
        body: 'Open the app and tap Prepare for ' + day + '.', url: '#/checkapp' };
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ reading the routes */

const q = (db, sql, ...b) => db.prepare(sql).bind(...b).all().then((r) => r.results || []).catch(() => []);

/* The routes a driver alert can be about: APPROVED, PRODUCTION, not practice, an active driver, at least one stop
   that is not cancelled. The same population gear-check.mjs asks about. */
async function approvedRoutes(db, dates, { routeIds = null } = {}) {
  if (!dates.length) return [];
  return q(db,
    `SELECT r.id AS route_id, r.route_date, r.driver_id, r.version, r.planned_schedule_json
       FROM routes r JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date IN (${dates.map(() => '?').join(',')}) AND r.status = 'APPROVED'
        AND r.practice_session_id IS NULL AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION' AND d.active = 1
        AND EXISTS (SELECT 1 FROM route_stops s WHERE s.route_id = r.id AND UPPER(s.status) <> 'CANCELED')
        ${routeIds ? `AND r.id IN (${routeIds.map(() => '?').join(',')})` : ''}
      ORDER BY r.route_date, r.driver_id`, ...dates, ...(routeIds || []));
}

/* WHAT HE WOULD NOTICE CHANGED: which stops (each order and its trip), in what order, on which load, and the barn
 * time his phone shows. Deliberately NOT each stop's planned minute: every re-solve moves those by a few minutes,
 * and "your route changed" for a two-minute drift is how a driver learns to ignore the buzz. The barn time is the
 * time he is told to be somewhere; that one is in. */
/* The stops the fingerprint is made of, in the order he drives them (route-change-notice-1 stores these with the
   notice, so the Operator can say WHAT changed: driver_notifications.stops_json, migration 0115). */
export function routeStopList(db, routeId) {
  return q(db,
    `SELECT order_id, COALESCE(visit_key, 1) AS visit, COALESCE(load_index, 1) AS load_index FROM route_stops
      WHERE route_id = ? AND UPPER(status) <> 'CANCELED' ORDER BY stop_sequence, id`, routeId);
}
export async function routeFingerprint(db, routeId, plannedScheduleJson, stopList = null) {
  const stops = stopList || await routeStopList(db, routeId);
  const barn = barnByOfSchedule(plannedScheduleJson);
  const text = stops.map((s) => s.order_id + '/' + s.visit + '/' + s.load_index).join(',') + '|barn:' + (barn === null ? '-' : barn);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* ------------------------------------------------------------------ raising */

async function queue(db, row, nowIso) {
  const res = await db.prepare(
    `INSERT OR IGNORE INTO driver_notifications
       (id, driver_id, kind, subject_key, route_id, route_date, route_version, fingerprint, barn_by_min, status,
        due_at, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`
  ).bind(newId('dnt'), row.driver_id, row.kind, row.subject_key, row.route_id || null, row.route_date || null,
    row.route_version === undefined ? null : row.route_version, row.fingerprint || null,
    row.barn_by_min === undefined ? null : row.barn_by_min, row.due_at || nowIso, row.expires_at || null,
    nowIso, nowIso).run().catch(() => null);
  return !!(res && res.meta && res.meta.changes);
}

/* A DAY WAS APPROVED (functions/api/operator/plan.js, after the batch commits; every source goes through it,
 * including the automatic repair). For each driver with a route on that date, compare what his phone will now
 * show with what he was last told:
 *
 *   the same as the newest notice already raised   nothing (a re-approval that changed someone else's route)
 *   the same as the last one he was SENT           nothing, and an unsent newer one is withdrawn (A, then B held
 *                                                  overnight, then back to A: he already knows A)
 *   different, and he was told before              DRIVER_ROUTE_CHANGED
 *   different, and he was never told               DRIVER_ROUTE_READY
 *
 * Any notice for his day still waiting (held by quiet hours, or not yet sendable) is SUPERSEDED first, so only the
 * newest version of his day ever reaches him. A driver taken off the day entirely is not told by this pass (his
 * route row is gone or empty; Lyle tells him, and the next approval of a day he is on will speak). Never throws. */
export async function noteRouteApprovals(db, date, { now = Date.now() } = {}) {
  const nowMs = typeof now === 'string' ? Date.parse(now) : Number(now);
  const nowIso = new Date(nowMs).toISOString();
  const today = businessToday(nowMs);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) || date < today) return { raised: [] };
  const routes = await approvedRoutes(db, [date]);
  const raised = [];
  for (const r of routes) {
    const stopList = await routeStopList(db, r.route_id);
    const fp = await routeFingerprint(db, r.route_id, r.planned_schedule_json, stopList);
    const rows = await q(db,
      `SELECT id, kind, status, fingerprint FROM driver_notifications
        WHERE driver_id = ? AND route_date = ? AND kind IN (?, ?) ORDER BY created_at DESC, rowid DESC`,
      r.driver_id, date, ...ROUTE_KINDS);
    const newest = rows[0] || null;
    if (newest && newest.fingerprint === fp) continue;
    await db.prepare(
      `UPDATE driver_notifications SET status = 'SUPERSEDED', updated_at = ?
        WHERE driver_id = ? AND route_date = ? AND kind IN (?, ?) AND status IN ('PENDING', 'HELD')`)
      .bind(nowIso, r.driver_id, date, ...ROUTE_KINDS).run().catch(() => null);
    const lastSent = rows.find((x) => x.status === 'SENT') || null;
    if (lastSent && lastSent.fingerprint === fp) continue;
    /* "CHANGED", NOT "READY", WHEN HIS PHONE ALREADY HAD AN EARLIER VERSION (route-change-notice-1). A driver with
       alerts off was never SENT anything, so 11/1's v5 told Warrick Cleland "your route is ready" about a route his phone
       had been driving since v3. What his phone downloaded counts as being told. */
    const phoneHad = lastSent ? null : await db.prepare(
      `SELECT 1 AS x FROM route_downloads WHERE route_id = ? AND route_version < ? LIMIT 1`)
      .bind(r.route_id, r.version).first().catch(() => null);
    const kind = lastSent || phoneHad ? KINDS.ROUTE_CHANGED : KINDS.ROUTE_READY;
    const made = await queue(db, {
      driver_id: r.driver_id, kind, subject_key: r.route_id + ':v' + r.version, route_id: r.route_id,
      route_date: date, route_version: r.version, fingerprint: fp, barn_by_min: barnByOfSchedule(r.planned_schedule_json),
      /* A route notice stays true through its own day; held overnight it goes at 7 AM. */
      expires_at: businessInstant(addDays(date, 1), '00:00')
    }, nowIso);
    if (made) {
      /* WHAT THIS NOTICE IS ABOUT, for the Operator's "text these drivers" card (route-change-notice.mjs). A separate
         write, so a database without migration 0115 still raises and sends the alert; it only loses the detail. */
      await db.prepare(`UPDATE driver_notifications SET stops_json = ? WHERE driver_id = ? AND kind = ? AND subject_key = ?`)
        .bind(JSON.stringify(stopList), r.driver_id, kind, r.route_id + ':v' + r.version).run().catch(() => null);
      raised.push({ driver_id: r.driver_id, kind, route_id: r.route_id });
    }
  }
  return { raised };
}

/* THE TWO SCHEDULED ALERTS, raised by the notifier's 15-minute heartbeat (workers/notifier). Each decides for itself
   whether this is its moment; outside it, nothing is raised. Never throws. */
export async function raiseScheduledDriverAlerts(db, { now = Date.now() } = {}) {
  const nowMs = typeof now === 'string' ? Date.parse(now) : Number(now);
  const nowIso = new Date(nowMs).toISOString();
  const today = businessToday(nowMs);
  const tomorrow = addDays(today, 1);
  const min = businessMinutes(nowMs);
  const raised = [];
  if (min === null) return { raised };

  /* THE MORNING OF THE DAY BEFORE. */
  if (min >= DAY_BEFORE_FROM_MIN && min < DAY_BEFORE_UNTIL_MIN) {
    const since = new Date(nowMs - DAY_BEFORE_QUIET_AFTER_ROUTE_HOURS * 3600000).toISOString();
    for (const r of await approvedRoutes(db, [tomorrow])) {
      const recent = await db.prepare(
        `SELECT 1 AS x FROM driver_notifications WHERE driver_id = ? AND route_date = ? AND kind IN (?, ?)
            AND status = 'SENT' AND sent_at >= ? LIMIT 1`)
        .bind(r.driver_id, tomorrow, ...ROUTE_KINDS, since).first().catch(() => null);
      if (recent) continue;
      if (await queue(db, { driver_id: r.driver_id, kind: KINDS.DAY_BEFORE, subject_key: tomorrow, route_id: r.route_id,
        route_date: tomorrow, route_version: r.version, barn_by_min: barnByOfSchedule(r.planned_schedule_json),
        expires_at: businessInstant(today, '19:00') }, nowIso)) {
        raised.push({ driver_id: r.driver_id, kind: KINDS.DAY_BEFORE });
      }
    }
  }

  /* THE NIGHT BEFORE, only for a driver who has not done Prepare for tomorrow. "Has not" is exactly Lyle's gear card
     (gear-check.mjs): no readiness receipt for that date that carries his wheelbarrow and strap. One detection, so
     the driver is buzzed for precisely the drivers Lyle is told to text. */
  if (min >= GEAR_CHECK_MINUTE) {
    const open = (await gearNotConfirmed(db, { now: nowMs })).filter((g) => !g.is_today && g.route_date === tomorrow);
    if (open.length) {
      const routes = new Map((await approvedRoutes(db, [tomorrow], { routeIds: open.map((g) => g.route_id) }))
        .map((r) => [r.route_id, r]));
      for (const g of open) {
        const r = routes.get(g.route_id);
        if (!r) continue;
        if (await queue(db, { driver_id: g.driver_id, kind: KINDS.NIGHT_BEFORE, subject_key: tomorrow, route_id: r.route_id,
          route_date: tomorrow, route_version: r.version, barn_by_min: barnByOfSchedule(r.planned_schedule_json),
          /* Of its evening: held by quiet hours, it expires at midnight rather than saying "tomorrow" on the day. */
          expires_at: businessInstant(tomorrow, '00:00') }, nowIso)) {
          raised.push({ driver_id: g.driver_id, kind: KINDS.NIGHT_BEFORE });
        }
      }
    }
  }
  /* THE GO REMINDER (live-track-1): today's route, his barn time + 10 min has passed (and not + 2 h), and nothing says
     he has left: no departure, no load that left the barn, no open location session. Once per route day. */
  for (const r of await approvedRoutes(db, [today])) {
    const barnBy = barnByOfSchedule(r.planned_schedule_json);
    if (barnBy === null || min < barnBy + GO_REMINDER_AFTER_MIN || min >= barnBy + GO_REMINDER_UNTIL_MIN) continue;
    if (await hasLeft(db, r)) continue;
    if (await queue(db, { driver_id: r.driver_id, kind: KINDS.GO_REMINDER, subject_key: today, route_id: r.route_id,
      route_date: today, route_version: r.version, barn_by_min: barnBy,
      expires_at: businessInstant(today, hhmm(barnBy + GO_REMINDER_UNTIL_MIN)) }, nowIso)) {
      raised.push({ driver_id: r.driver_id, kind: KINDS.GO_REMINDER });
    }
  }
  return { raised };
}

const hhmm = (min) => String(Math.floor(Math.min(min, 1439) / 60)).padStart(2, '0') + ':' + String(Math.min(min, 1439) % 60).padStart(2, '0');
/* Has he left the barn on this route, by anything the server holds? */
export async function hasLeft(db, route) {
  const r = await db.prepare(
    `SELECT (SELECT COUNT(*) FROM route_departures WHERE route_id = ? AND departed_at IS NOT NULL)
          + (SELECT COUNT(*) FROM route_load_events WHERE route_id = ? AND event = 'LEFT_BARN')
          + (SELECT COUNT(*) FROM driver_tracking_sessions WHERE driver_id = ? AND delivery_date = ? AND is_practice = 0) AS n`)
    .bind(route.route_id, route.route_id, route.driver_id, route.route_date).first().catch(() => null);
  return !!(r && Number(r.n) > 0);
}

/* ------------------------------------------------------------------ sending */

const setRow = (db, id, fields, nowIso) => {
  const keys = Object.keys(fields);
  return db.prepare(`UPDATE driver_notifications SET ${keys.map((k) => k + ' = ?').join(', ')}, updated_at = ? WHERE id = ?`)
    .bind(...keys.map((k) => fields[k]), nowIso, id).run().catch(() => null);
};

/* His phones with alerts on. A phone Lyle revoked (REVOKE THIS PHONE) hears nothing more, structurally: the join
   requires its pairing to be live. */
const subsFor = (db, driverId, deviceId = null) => q(db,
  `SELECT s.id, s.endpoint, s.p256dh, s.auth FROM driver_push_subscriptions s
     LEFT JOIN driver_devices dd ON dd.id = s.driver_device_id
    WHERE s.driver_id = ? AND s.active = 1 AND (s.driver_device_id IS NULL OR dd.active = 1)` +
  (deviceId ? ' AND s.driver_device_id = ?' : '') + ' ORDER BY s.created_at', ...(deviceId ? [driverId, deviceId] : [driverId]));

/* One push to each of the given subscriptions. A 404/410 retires that subscription (the phone dropped it); any other
   failure is a bad minute and changes nothing about the phone. */
async function pushTo(db, env, subs, { nowIso, fetchImpl }) {
  const priv = env && env.HSF_VAPID_PRIVATE_KEY;
  let delivered = 0, lastError = null;
  for (const sub of subs) {
    const r = await sendPush({ subscription: { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      privateKeyD: priv, publicKey: (env && env.HSF_VAPID_PUBLIC_KEY) || VAPID_PUBLIC_KEY,
      subject: (env && env.HSF_VAPID_SUBJECT) || 'mailto:highschool.firewood@gmail.com',
      ...(fetchImpl ? { fetchImpl } : {}) }).catch((e) => ({ ok: false, reason: 'THREW', error: String(e) }));
    if (r && r.ok) {
      delivered++;
      await db.prepare(`UPDATE driver_push_subscriptions SET last_used_at = ?, last_error = NULL WHERE id = ?`)
        .bind(nowIso, sub.id).run().catch(() => null);
      continue;
    }
    lastError = String((r && (r.error || (r.reason + (r.status ? ' ' + r.status : '')))) || 'FAILED').slice(0, 200);
    await db.prepare(`UPDATE driver_push_subscriptions SET ${r && r.dead ? 'active = 0, ' : ''}last_error = ?, updated_at = ? WHERE id = ?`)
      .bind(r && r.dead ? 'Push service says this subscription is gone' : lastError, nowIso, sub.id).run().catch(() => null);
  }
  return { delivered, lastError };
}

/* Is a waiting alert still true at the moment it would go? */
async function stillTrue(db, row, { today, nowMs, gearOpen }) {
  if (row.route_date && row.route_date < today) return 'its day has passed';
  if (row.expires_at && nowMs >= Date.parse(row.expires_at)) return 'past its moment';
  if (row.route_id) {
    const r = await db.prepare(`SELECT 1 AS x FROM routes WHERE id = ? AND driver_id = ? AND status = 'APPROVED'`)
      .bind(row.route_id, row.driver_id).first().catch(() => null);
    if (!r) return 'the route is no longer his, or no longer approved';
  }
  if (row.kind === KINDS.GO_REMINDER &&
      await hasLeft(db, { route_id: row.route_id, driver_id: row.driver_id, route_date: row.route_date })) {
    return 'he has left the barn';
  }
  if (row.kind === KINDS.NIGHT_BEFORE) {
    const open = await gearOpen();
    if (!open.has(row.route_id)) return 'he has prepared for tomorrow';
  }
  return null;
}

/* SEND WHAT IS DUE. Either sender may call this (the Pages app right after an approval, the notifier every 15
 * minutes); the claim makes each alert go once. For each due row:
 *
 *   no longer true                 EXPIRED, with why
 *   the owner switched it off      OFF
 *   quiet hours                    HELD until they end (unless the owner lets this kind through)
 *   he has no phone with alerts on PENDING, noted: it goes the moment he turns them on, while it is still true
 *   no signing key where this ran  PENDING, noted: the other sender (the notifier Worker) can still send it
 *   otherwise                      claimed, sent to every phone he turned alerts on, SENT or (after ROUND_LIMIT
 *                                  rounds that reached nobody) FAILED */
export async function deliverDriverAlerts(db, env, { now = Date.now(), fetchImpl, limit = 100 } = {}) {
  const nowMs = typeof now === 'string' ? Date.parse(now) : Number(now);
  const nowIso = new Date(nowMs).toISOString();
  const today = businessToday(nowMs);
  const rows = await q(db,
    `SELECT * FROM driver_notifications WHERE status IN ('PENDING', 'HELD') AND due_at <= ? AND kind <> ?
      ORDER BY due_at, created_at LIMIT ?`, nowIso, TEST_KIND, limit);
  const out = { considered: rows.length, sent: 0, held: 0, expired: 0, off: 0, waiting: 0, failed: 0 };
  if (!rows.length) return out;
  const rules = await readRules(db);
  let gearCache = null;
  const gearOpen = async () => {
    if (!gearCache) gearCache = new Set((await gearNotConfirmed(db, { now: nowMs })).map((g) => g.route_id));
    return gearCache;
  };
  const priv = env && env.HSF_VAPID_PRIVATE_KEY;
  for (const row of rows) {
    const why = await stillTrue(db, row, { today, nowMs, gearOpen });
    if (why) { await setRow(db, row.id, { status: 'EXPIRED', last_error: why }, nowIso); out.expired++; continue; }
    const rule = driverKindRule(rules, row.kind);
    if (!rule.on) { await setRow(db, row.id, { status: 'OFF', last_error: 'switched off in the owner’s rules' }, nowIso); out.off++; continue; }
    if (!rule.through_quiet && inQuiet(rules, nowMs)) {
      const until = new Date(quietEndAfter(rules, nowMs)).toISOString();
      await setRow(db, row.id, { status: 'HELD', due_at: until, last_error: 'HELD_QUIET_HOURS until ' + until }, nowIso);
      out.held++; continue;
    }
    const subs = await subsFor(db, row.driver_id);
    /* Noted once, not rewritten every 15 minutes while nothing changes. */
    const wait = async (msg) => {
      if (row.status !== 'PENDING' || row.last_error !== msg) await setRow(db, row.id, { status: 'PENDING', last_error: msg }, nowIso);
      out.waiting++;
    };
    if (!subs.length) { await wait('NO_PHONE: he has not turned alerts on'); continue; }
    if (!priv) { await wait('NOT_CONFIGURED: HSF_VAPID_PRIVATE_KEY is not set where this ran'); continue; }
    /* THE WORDS ARE FIXED AT THE CLAIM, before the push leaves, so the phone's question ("what was that?") can be
       answered even if it arrives before the send is recorded. */
    const words = driverWords(row.kind, { routeDate: row.route_date, barnBy: row.barn_by_min, today });
    if (!words) { await setRow(db, row.id, { status: 'EXPIRED', last_error: 'not a driver alert kind' }, nowIso); out.expired++; continue; }
    const claim = await db.prepare(
      `UPDATE driver_notifications SET rounds = rounds + 1, last_attempt_at = ?, title = ?, body = ?, url = ?, updated_at = ?
        WHERE id = ? AND status IN ('PENDING', 'HELD') AND rounds < ? AND COALESCE(last_attempt_at, '') < ?`)
      .bind(nowIso, words.title, words.body, words.url, nowIso, row.id, ROUND_LIMIT, new Date(nowMs - 60000).toISOString())
      .run().catch(() => null);
    if (!(claim && claim.meta && claim.meta.changes)) continue;
    const { delivered, lastError } = await pushTo(db, env, subs, { nowIso, fetchImpl });
    const rounds = Number(row.rounds || 0) + 1;
    if (delivered) {
      await setRow(db, row.id, { status: 'SENT', sent_at: nowIso, attempted: Number(row.attempted || 0) + subs.length,
        delivered: Number(row.delivered || 0) + delivered, last_error: null }, nowIso);
      out.sent++;
    } else {
      await setRow(db, row.id, { status: rounds >= ROUND_LIMIT ? 'FAILED' : 'PENDING',
        attempted: Number(row.attempted || 0) + subs.length, last_error: lastError }, nowIso);
      if (rounds >= ROUND_LIMIT) out.failed++; else out.waiting++;
    }
  }
  return out;
}

/* ONE PASS OF THE HEARTBEAT: raise what is due, then send what is due. */
export async function driverAlertsTick(db, env, { now = Date.now(), fetchImpl } = {}) {
  const raised = await raiseScheduledDriverAlerts(db, { now });
  const delivered = await deliverDriverAlerts(db, env, { now, fetchImpl });
  return { raised: raised.raised.length, ...delivered };
}

/* SEND ME A TEST ALERT (the Driver's Settings). To the phone that asked when it has alerts on, else to every phone
   he turned them on. Through the same ledger and the same "what was that push?" answer as a real alert, so a test
   that arrives proves the whole path. Not subject to quiet hours: he asked for it, now. */
export async function sendDriverTest(db, env, { driverId, deviceId = null, now = Date.now(), fetchImpl } = {}) {
  const nowMs = typeof now === 'string' ? Date.parse(now) : Number(now);
  const nowIso = new Date(nowMs).toISOString();
  if (!(env && env.HSF_VAPID_PRIVATE_KEY)) return { ok: false, reason: 'NOT_CONFIGURED' };
  let subs = deviceId ? await subsFor(db, driverId, deviceId) : [];
  if (!subs.length) subs = await subsFor(db, driverId);
  if (!subs.length) return { ok: false, reason: 'NO_PHONE' };
  const id = newId('dnt');
  await db.prepare(
    `INSERT INTO driver_notifications (id, driver_id, kind, subject_key, status, due_at, title, body, url, rounds,
                                       last_attempt_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'PENDING', ?, ?, ?, '#/setup', 1, ?, ?, ?)`)
    .bind(id, driverId, TEST_KIND, 'test:' + nowIso + ':' + id, nowIso, TEST_WORDS.title, TEST_WORDS.body, nowIso, nowIso, nowIso)
    .run();
  const { delivered, lastError } = await pushTo(db, env, subs, { nowIso, fetchImpl });
  await setRow(db, id, { status: delivered ? 'SENT' : 'FAILED', sent_at: delivered ? nowIso : null,
    attempted: subs.length, delivered, last_error: delivered ? null : lastError }, nowIso);
  return { ok: delivered > 0, phones: subs.length, accepted: delivered, error: delivered ? null : lastError };
}

/* ------------------------------------------------------------------ what the lock screen says */

/* THE ANSWER TO "WHAT WAS THAT PUSH?" for one phone, proven by its own push endpoint. Its driver's oldest alert from
   the last hour that this phone has not shown yet, claimed for this phone (claimed_json) so two pushes a minute
   apart show two alerts. An alert being sent right now counts (its words are fixed at the claim). Nothing
   unclaimed: null, and the caller shows the plain fallback, never another driver's alert. */
export async function latestDriverPushFor(db, endpoint, { now = Date.now() } = {}) {
  if (!endpoint) return null;
  /* security-1 (owner 2026-11-29: "revoke kicks it out"): the subscription must belong to a phone that is still paired.
     A revoked phone kept its endpoint and could read its driver's alerts for the next hour. */
  const sub = await db.prepare(
    `SELECT s.id, s.driver_id FROM driver_push_subscriptions s
      WHERE s.endpoint = ? AND s.active = 1
        AND (s.driver_device_id IS NULL OR EXISTS (
              SELECT 1 FROM driver_devices dv WHERE dv.id = s.driver_device_id AND dv.active = 1))`)
    .bind(String(endpoint)).first().catch(() => null);
  if (!sub) return null;
  const nowMs = typeof now === 'string' ? Date.parse(now) : Number(now);
  const since = new Date(nowMs - LATEST_WITHIN_MINUTES * 60000).toISOString();
  const rows = await q(db,
    `SELECT id, kind, title, body, url, claimed_json FROM driver_notifications
      WHERE driver_id = ? AND title IS NOT NULL AND status IN ('SENT', 'PENDING') AND last_attempt_at >= ?
      ORDER BY last_attempt_at ASC, created_at ASC LIMIT 30`, sub.driver_id, since);
  for (const r of rows) {
    let claimed = [];
    try { claimed = r.claimed_json ? JSON.parse(r.claimed_json) : []; } catch { claimed = []; }
    if (!Array.isArray(claimed)) claimed = [];
    if (claimed.indexOf(sub.id) !== -1) continue;
    const next = JSON.stringify(claimed.concat([sub.id]).slice(-20));
    /* Compare-and-set on the old value: two fetches racing for one alert, one wins. */
    const res = await db.prepare(
      `UPDATE driver_notifications SET claimed_json = ? WHERE id = ? AND COALESCE(claimed_json, '') = ?`)
      .bind(next, r.id, r.claimed_json || '').run().catch(() => null);
    if (!(res && res.meta && res.meta.changes)) continue;
    return { title: r.title, body: r.body, url: r.url || FALLBACK.url, tag: 'hsf-driver-' + r.id,
      notification_id: r.id, kind: r.kind };
  }
  return null;
}
