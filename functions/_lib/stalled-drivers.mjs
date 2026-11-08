/* A DRIVER WHO HAS NOT MOVED ON (live-dispatch-1; ON_TIME_ROOT_CAUSE_2026-11-07, fix #1).
 *
 * Saturday 11/7 two of the three late customers came from silent gaps in the middle of a route: Sawyer finished
 * Mr. Hensley at 9:22 and parked at Ms. Stoddard at 11:50 (a ~20 min drive), Bowman finished Mr. Hyllingham ~9:35 and set off
 * for Mr. Stanbury at 11:31. Neither phone said anything in between, and nobody noticed until the customers were late.
 * Caught at +20 minutes, both customers were on time (94 and 46 minutes of slack).
 *
 * THE RULE. On the route's own day, a driver whose last stop was finished (COMPLETE, or closed at the door) at least
 * STALL_AFTER_MIN minutes ago, with work still waiting, and with no tap since (no drive, no ETA text, no arrival, no barn
 * event) has stalled. TODAY says so (DRIVER_STALLED, Lyle and Bray) with a one-tap check-in text and a call. It never
 * judges why: a dead phone, a lunch, a wrong turn and a flat tire all look the same here. The card goes away by itself
 * the moment his phone says anything.
 *
 * ONE READ, started with TODAY's other reads (today.js), so it rides the same round trip on a coalescing binding. */

import { businessMinutes, businessToday } from './business-date.mjs';
import { openStops, customersAtRisk } from './barn-on-time.mjs';

export const STALL_AFTER_MIN = 20;
export const STALL_CRITICAL_MIN = 45;
const MOVE_EVENTS = "('STARTED_DRIVING', 'ETA_SENT', 'PARKED', 'ARRIVED', 'DELIVERED', 'UNLOAD_STARTED', 'STACKED', 'DOOR_CANCELED', 'PAYMENT')";
const ts = (e) => `COALESCE(${e}.client_created_at, ${e}.server_received_at)`;

const clock = (min) => {
  if (!Number.isFinite(min)) return null;
  const m = ((Math.round(min) % 1440) + 1440) % 1440, h = Math.floor(m / 60);
  return (h % 12 === 0 ? 12 : h % 12) + ':' + String(m % 60).padStart(2, '0') + (h < 12 ? ' AM' : ' PM');
};

export async function stalledDrivers(db, { date, nowMs = Date.now() }) {
  const p = await routeProgress(db, { date, nowMs });
  return p.stalled;
}

/* Every route of the day with where it stands: { rows, stalled }. Each row carries delay_min: how far behind its plan
   the route is now, from the last stop he finished (finished late by X; or, not moved on since, the minutes past that
   stop's planned departure). */
export async function routeProgress(db, { date, nowMs = Date.now() }) {
  const empty = { rows: [], stalled: [] };
  if (!date || date !== businessToday(nowMs)) return empty;
  if (!date || date !== businessToday(nowMs)) return [];
  let rows = [];
  try {
    const { results = [] } = await db.prepare(
      `SELECT r.id AS route_id, r.driver_id, d.display_name AS driver_name, d.phone AS driver_phone,
              (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id AND s.status = 'PENDING') AS open_n,
              (SELECT MAX(${ts('e')}) FROM completion_events e JOIN route_stops s ON s.id = e.route_stop_id
                WHERE s.route_id = r.id AND e.event_type = 'COMPLETE') AS done_at,
              (SELECT s.planned_departure_min FROM completion_events e JOIN route_stops s ON s.id = e.route_stop_id
                WHERE s.route_id = r.id AND e.event_type = 'COMPLETE' ORDER BY ${ts('e')} DESC LIMIT 1) AS done_planned_dep,
              (SELECT o.customer_name FROM completion_events e JOIN route_stops s ON s.id = e.route_stop_id
                 JOIN orders o ON o.id = s.order_id
                WHERE s.route_id = r.id AND e.event_type = 'COMPLETE' ORDER BY ${ts('e')} DESC LIMIT 1) AS done_name,
              (SELECT MAX(COALESCE(s.door_outcome_at, s.canceled_at)) FROM route_stops s
                WHERE s.route_id = r.id AND s.status = 'CANCELED' AND s.door_outcome IS NOT NULL AND s.door_outcome NOT IN ('MOVED', 'DRIVER_OUT')) AS closed_at,
              (SELECT MAX(${ts('e')}) FROM completion_events e JOIN route_stops s ON s.id = e.route_stop_id
                WHERE s.route_id = r.id AND s.status = 'PENDING' AND e.event_type IN ${MOVE_EVENTS}) AS moved_at,
              (SELECT MAX(le.created_at) FROM route_load_events le WHERE le.route_id = r.id) AS barn_at
         FROM routes r JOIN drivers d ON d.id = r.driver_id
        WHERE r.route_date = ? AND r.status = 'APPROVED' AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
          AND r.practice_session_id IS NULL`
    ).bind(date).all();
    rows = results;
  } catch { return empty; }
  const ms = (x) => { const t = Date.parse(String(x || '')); return Number.isFinite(t) && t <= nowMs + 120000 ? t : null; };
  const out = [];
  const nowMin = businessMinutes(new Date(nowMs));
  for (const r of rows) {
    r.delay_min = 0;
    if (!(Number(r.open_n) > 0)) continue;
    const done = Math.max(ms(r.done_at) || 0, ms(r.closed_at) || 0);
    if (!done) continue;                                   /* not out yet: the barn cards say that */
    const since = Math.max(ms(r.moved_at) || 0, ms(r.barn_at) || 0);
    const dep = r.done_planned_dep === null || r.done_planned_dep === undefined ? null : Number(r.done_planned_dep);
    if (Number.isFinite(dep) && ms(r.done_at)) {
      const doneMin = businessMinutes(new Date(ms(r.done_at)));
      r.delay_min = Math.max(0, Math.round(since >= done ? doneMin - dep : Math.max(doneMin, nowMin) - dep));
    }
    if (since >= done) continue;                           /* he has moved on since */
    const minutes = Math.floor((nowMs - done) / 60000);
    if (minutes < STALL_AFTER_MIN) continue;
    const first = String(r.driver_name || 'the driver').trim().split(/\s+/)[0];
    const where = (ms(r.done_at) || 0) >= (ms(r.closed_at) || 0) ? r.done_name : null;
    const doneClock = clock(businessMinutes(new Date(done)));
    out.push({ route_id: r.route_id, driver_id: r.driver_id, driver_name: r.driver_name || null, driver_first: first,
      driver_phone: r.driver_phone || null, minutes, open_stops: Number(r.open_n), last_customer: where || null, done_clock: doneClock,
      level: minutes >= STALL_CRITICAL_MIN ? 'CRITICAL' : 'HARD',
      check_in_text: 'Hi ' + first + ', checking in. You finished ' + (where ? where.split(/\s+/)[0] + '’s' : 'your last stop') +
        ' at ' + doneClock + '. Is anything holding you up? Reply when you can.' });
  }
  return { rows, stalled: out.sort((a, b) => b.minutes - a.minutes) };
}

/* THE CUSTOMERS A LATE ROUTE PUTS PAST THEIR WINDOW (live-dispatch-1, ON_TIME_ROOT_CAUSE fix #3): every open stop moved
   by the route's delay, judged against the window the customer was TEXTED (the day-before text, else the promise), and
   the update text written (customerUpdateDraft: from the person looking, Mr./Ms. + last name, no barn). Only routes at
   least LATE_DELAY_MIN behind. Nothing is sent. */
export const LATE_DELAY_MIN = 10;
export async function runningLateCustomers(db, progress, { date, actor = null }) {
  const late = (progress && progress.rows || []).filter((r) => Number(r.delay_min) >= LATE_DELAY_MIN && Number(r.open_n) > 0);
  if (!late.length) return [];
  const lists = await Promise.all(late.map((r) => openStops(db, r.route_id, date).catch(() => [])));
  const out = [];
  late.forEach((r, i) => {
    for (const c of customersAtRisk(lists[i], { shift: Number(r.delay_min), actor })) {
      if (c.level !== 'LATE') continue;
      out.push({ ...c, route_id: r.route_id, driver_id: r.driver_id, driver_name: r.driver_name || null, delay_min: Number(r.delay_min) });
    }
  });
  return out;
}

export function stalledCardWords(w) {
  return {
    headline: (w.driver_name || 'A driver') + ' has not moved on' + (w.last_customer ? ' from ' + w.last_customer : ''),
    detail: 'Finished at ' + w.done_clock + ', ' + w.minutes + ' min ago. No drive, arrival or barn tap since. ' +
      w.open_stops + (w.open_stops === 1 ? ' delivery is' : ' deliveries are') + ' waiting.',
    action: 'Check in with ' + w.driver_first + '.'
  };
}
