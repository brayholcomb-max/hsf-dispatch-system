/* A DRIVER WHO HAS NOT LEFT THE BARN BY THE PLANNED TIME (notify-lyle-1).
 *
 * Specified in OWNER_LIGHT_AUTOMATION_SPEC ("Route not started": a TODAY card and a push 20 minutes
 * after the planned first departure; after 45 minutes it is a no-show) and held back until DP1's
 * one-departure was live, because before Driver 4.20.0 tapping GO recorded nothing and the alert
 * would have fired for trucks that were already out. 4.20.0 is production, so the departure row
 * (`route_departures.departed_at`, written only by POST /api/driver/readiness DEPART) is the fact.
 *
 * WHAT COUNTS. Today's APPROVED production route, with deliveries still open, whose driver has no
 * departure, no closed day, no completed stop, and has not said NO for the day (that is a dropped
 * driver, a different and louder card). The planned time is the one frozen at approval
 * (`planned_schedule_json`: the first load's `leaves_barn`, else `starts_at_barn`); a route
 * approved without one is never late, because HSF does not invent a start time.
 *
 * NEVER A VERDICT. It says the phone has not recorded leaving. A driver who left without tapping
 * is possible (no signal at the barn); the card says "has not left — as far as HSF knows" and asks
 * Lyle to call, never to reassign on its own. */

import { businessMinutes } from './business-date.mjs';
import { clockWords } from './delivery-window.mjs';

export const LATE_AFTER_MIN = 20;
export const NO_SHOW_AFTER_MIN = 45;

const hhmmToMin = (s) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

export function plannedLeaveMin(planJson) {
  let p = null; try { p = planJson ? JSON.parse(planJson) : null; } catch { p = null; }
  if (!p) return null;
  const seg = Array.isArray(p.load_segments) && p.load_segments.length ? p.load_segments[0] : null;
  const v = hhmmToMin(seg && seg.leaves_barn);
  return v !== null ? v : hhmmToMin(p.starts_at_barn);
}

export function lateLevel(minutesLate) {
  if (minutesLate === null || minutesLate < LATE_AFTER_MIN) return null;
  return minutesLate >= NO_SHOW_AFTER_MIN ? 'NO_SHOW' : 'LATE';
}

/* Every route on `date` that is late to leave at `nowMs`. `date` must be the business today: on
   any other day there is no clock to be late against. */
export async function routesNotStarted(db, { date, nowMs = Date.now() } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT r.id AS route_id, r.route_date, r.driver_id, r.planned_schedule_json, d.display_name,
            (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id
               AND s.status NOT IN ('COMPLETE','CANCELED')) AS open_stops,
            (SELECT a.response FROM driver_availability a
              WHERE a.driver_id = r.driver_id AND a.delivery_date = r.route_date) AS said
       FROM routes r LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date = ? AND r.status = 'APPROVED'
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION' AND r.practice_session_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM route_departures dep WHERE dep.route_id = r.id AND dep.departed_at IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM route_day_close c WHERE c.route_id = r.id)
        AND NOT EXISTS (SELECT 1 FROM route_stops s2 WHERE s2.route_id = r.id AND UPPER(s2.status) = 'COMPLETE')`
  ).bind(date).all().catch(() => ({ results: [] }));
  const now = businessMinutes(nowMs);
  const out = [];
  for (const r of results) {
    if (!Number(r.open_stops)) continue;
    if (String(r.said || '').toUpperCase() === 'NO') continue;
    const leave = plannedLeaveMin(r.planned_schedule_json);
    if (leave === null || now === null) continue;
    const late = now - leave;
    const level = lateLevel(late);
    if (!level) continue;
    out.push({ route_id: r.route_id, route_date: r.route_date, driver_id: r.driver_id,
      driver_name: r.display_name || null, open_stops: Number(r.open_stops), planned_leave_min: leave,
      planned_leave_words: clockWords(leave), minutes_late: late, level });
  }
  return out;
}
