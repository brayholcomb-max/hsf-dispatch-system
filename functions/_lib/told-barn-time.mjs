/* THE BARN TIME BRAY TOLD THE DRIVER (driver pay rules, owner 2026-10-11).
 *
 * "Pay is $16 an hour from the barn time I told the driver (Silas at the barn by 7 AM), not the app's barn tap or the
 * route departure." So pay starts at a time a person SAID, and this file finds it. It never invents one.
 *
 * WHERE THE TOLD TIME LIVES, in the order HSF trusts it:
 *
 *   1. THE SENT DRIVER GROUP TEXT (day_packets, kind DRIVER_GROUP, status SENT; migration 0094). Each driver has a
 *      line "Silas: at the barn 7:00 AM, out ...". The words a person said he sent are what the driver was told, even
 *      if the plan moved afterwards. When the day was sent twice (a changed plan, a second text), the LATEST sent one
 *      is what the driver last heard. Two drivers with the same first name make that line ambiguous: nothing is read.
 *   2. THE APPROVED PLAN (plan_versions.plan_json, the newest APPROVED version for the date): the same per-driver
 *      `starts_at_barn` the packet is built from. Used when the group text was never recorded as sent, which is every
 *      day before the day packet existed.
 *
 * No told time for that driver and day is not zero: pay then starts from the barn arrival tap and the row says so
 * ("PAY START: BARN ARRIVAL (no told time)"). Pure parsing is exported; the one reader is `withToldBarnTimes`, which
 * attaches `told_barn_at` (an ISO instant) and `told_barn_source` to fact rows already read, in two queries however
 * many rows there are. A failed read is "no told time", never an error: pay must still be derivable. */
import { selectIn } from './db.mjs';
import { businessInstant, businessClock } from './business-date.mjs';

export const TOLD_SOURCE = Object.freeze({
  DRIVER_GROUP_TEXT: 'DRIVER_GROUP_TEXT',
  ROUTE_FROZEN: 'ROUTE_FROZEN',
  APPROVED_PLAN: 'APPROVED_PLAN',
  CLOSEOUT_EDIT: 'CLOSEOUT_EDIT'
});
export const TOLD_SOURCE_WORDS = Object.freeze({
  DRIVER_GROUP_TEXT: 'the driver group text you sent',
  ROUTE_FROZEN: 'the barn time on his phone, frozen when the route was sent',
  APPROVED_PLAN: 'the approved plan; the group text was not recorded as sent',
  CLOSEOUT_EDIT: 'the barn time you set on the day close-out'
});

/* ONE TOLD BARN TIME (operator-walkthrough-fixes-1, walkthrough 2026-10-22 finding 7).
 *
 * The walkthrough found three barn times for one driver-day: his phone said 12:15, the Operator plan said 12:30 and the
 * close-out had none, so pay had no start. The owner asked (10/16) for the phone to show the barn time "a little
 * overestimated so they arrive early", and pays (10/11) from the time the driver was TOLD. Those are one time:
 *
 *   TOLD = the plan's barn start rounded DOWN to the quarter hour, then 15 minutes earlier (6:45 -> 6:30, 6:52 -> 6:30,
 *          7:00 -> 6:45). The Driver app's barnByMin (app.js) is the same rule; tests/backend/told-time-one.test.mjs runs
 *          that function against this one so they cannot drift.
 *
 * It is FROZEN with the approved route (routes.planned_schedule_json.told_barn_at, day-commit.mjs) and every surface reads
 * it from here: the driver group text's "at the barn" line, the Operator plan and TODAY's plan lines, NOW, and the
 * close-out, which pays from it. A route frozen before this field existed has the plan's starts_at_barn in the same
 * schedule, and the rule gives the same time the phone already showed. */
export const TOLD_EARLY_MINUTES = 15;
export function toldMinutesFromPlan(startMin) {
  if (startMin === null || startMin === undefined || startMin === '') return null;
  const m = Number(startMin);
  if (!Number.isFinite(m)) return null;
  return Math.max(0, Math.floor(m / 15) * 15 - TOLD_EARLY_MINUTES);
}
/* 750 -> "12:30 PM". */
export function clockOfMinutes(min) {
  if (min === null || min === undefined || !Number.isFinite(Number(min))) return null;
  const h24 = Math.floor(Number(min) / 60) % 24, mm = Number(min) % 60;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return h12 + ':' + String(mm).padStart(2, '0') + ' ' + (h24 < 12 ? 'AM' : 'PM');
}
/* The plan's barn start ("12:30 PM") -> the time the driver is told ("12:15 PM"). Null when it is not a clock. */
export function toldClockFromPlan(planClock) {
  const hhmm = hhmmOfClock(planClock);
  if (!hhmm) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return clockOfMinutes(toldMinutesFromPlan(h * 60 + m));
}
/* The told time a frozen route schedule holds (routes.planned_schedule_json): the frozen told time, else the rule applied to
   the frozen plan start (a route sent before the told time was frozen). Null when the route has neither. */
export function toldClockOfSchedule(plannedScheduleJson) {
  let p = null;
  try { p = typeof plannedScheduleJson === 'string' ? JSON.parse(plannedScheduleJson || 'null') : plannedScheduleJson; } catch { p = null; }
  if (!p) return null;
  if (p.told_barn_at && hhmmOfClock(p.told_barn_at)) return String(p.told_barn_at);
  return p.starts_at_barn ? toldClockFromPlan(String(p.starts_at_barn)) : null;
}

/* "7:00 AM" -> "07:00"; anything else -> null. */
export function hhmmOfClock(t) {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(t || '').trim());
  if (!m) return null;
  const h = Number(m[1]) % 12 + (m[3].toUpperCase() === 'PM' ? 12 : 0);
  return String(h).padStart(2, '0') + ':' + m[2];
}

const firstWord = (display) => {
  const parts = String(display || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length > 1 && /^zz$/i.test(parts[0])) parts.shift();
  return parts[0] || '';
};
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* The barn time a driver group text gives one driver ("Silas: at the barn 7:00 AM, out ..."), as the clock words the
   text used ("7:00 AM"). Null when the text has no such line for him, or the first name appears on more than one line. */
export function toldFromPacketText(text, driverDisplayName) {
  const name = firstWord(driverDisplayName);
  if (!name || !text) return null;
  const re = new RegExp('^' + escapeRe(name) + ': at the barn (\\d{1,2}:\\d{2} (?:AM|PM))\\b', 'gim');
  const hits = [...String(text).matchAll(re)].map((m) => m[1]);
  return hits.length === 1 ? hits[0] : null;
}

/* The barn time the approved plan holds for one driver. `planJson` is plan_versions.plan_json (an array of per-driver
   assignments). Null when it is not parseable or does not name the driver. */
export function toldFromPlanJson(planJson, driverId) {
  let plan = null;
  try { plan = JSON.parse(planJson || 'null'); } catch { plan = null; }
  const list = Array.isArray(plan) ? plan : [];
  const a = list.find((x) => x && String(x.driver_id || x.driverId) === String(driverId));
  const clock = a && a.starts_at_barn ? String(a.starts_at_barn) : null;
  return clock && hhmmOfClock(clock) ? clock : null;
}

/* Attach the told time to fact rows ({ route_date, driver_id, driver_name, ... }), in place, and return them.
   `told_barn_at` is the ISO instant of that wall clock on the route's business date.
   THE ORDER: the close-out edit (a person typed it), the sent group text (the words a person sent), the time frozen with
   the sent route (what his phone showed), the approved plan (a day sent before routes carried a schedule). */
export async function withToldBarnTimes(db, rows) {
  const list = (rows || []).filter(Boolean);
  const dates = [...new Set(list.map((r) => r.route_date).filter(Boolean))];
  if (!dates.length) return rows;
  const packets = new Map(), plans = new Map(), frozen = new Map();
  /* THE FOUR READS ARE ASKED TOGETHER (maps-cost-1 gate, 11/7). They are independent, and awaited one after another they were
     four D1 round trips on every TODAY once on-time-1 read told barn times there (today-round-trips: 24 against 22). Asked at
     once they coalesce into one; each still fails alone, exactly as before. */
  const read = (sql) => selectIn(db, sql, dates).then((v) => v, () => null);
  const [routesFound, packetsFound, plansFound, editsFound] = await Promise.all([
    read((q) => `SELECT route_date, driver_id, planned_schedule_json FROM routes
        WHERE status = 'APPROVED' AND planned_schedule_json IS NOT NULL AND route_date IN (${q})
        ORDER BY version ASC, rowid ASC`),
    read((q) => `SELECT delivery_date, COALESCE(sent_text, text) AS t FROM day_packets
        WHERE kind = 'DRIVER_GROUP' AND status = 'SENT' AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'
          AND delivery_date IN (${q}) ORDER BY sent_at ASC, rowid ASC`),
    read((q) => `SELECT delivery_date, plan_json FROM plan_versions
        WHERE status = 'APPROVED' AND delivery_date IN (${q}) ORDER BY version ASC`),
    read((q) => `SELECT delivery_date, driver_id, told_start_at FROM day_closeout_drivers
        WHERE told_start_at IS NOT NULL AND delivery_date IN (${q})`)
  ]);
  try {
    for (const r of routesFound || []) {
      const clock = toldClockOfSchedule(r.planned_schedule_json);
      if (clock) frozen.set(r.route_date + '|' + r.driver_id, clock);
    }
  } catch { /* no schedule column or an unreadable row: the texts and the plan stand */ }
  /* Every sent text, newest first: a crew update says only the drivers who changed (crew-text-1), so a driver it
     does not name was told by the text before it. (No packet table or an unreadable row: no told time from it.) */
  for (const p of packetsFound || []) packets.set(p.delivery_date, [p.t, ...(packets.get(p.delivery_date) || [])]);
  /* The same for the plan: pay never fails because the plan could not be read. */
  for (const p of plansFound || []) plans.set(p.delivery_date, p.plan_json);
  for (const r of list) {
    let clock = null, source = null;
    if (packets.has(r.route_date)) {
      for (const t of packets.get(r.route_date)) { clock = toldFromPacketText(t, r.driver_name); if (clock) break; }
      if (clock) source = TOLD_SOURCE.DRIVER_GROUP_TEXT;
    }
    if (!clock && frozen.has(r.route_date + '|' + r.driver_id)) {
      clock = frozen.get(r.route_date + '|' + r.driver_id);
      source = TOLD_SOURCE.ROUTE_FROZEN;
    }
    if (!clock && plans.has(r.route_date)) {
      clock = toldFromPlanJson(plans.get(r.route_date), r.driver_id);
      if (clock) source = TOLD_SOURCE.APPROVED_PLAN;
    }
    const hhmm = clock ? hhmmOfClock(clock) : null;
    const at = hhmm ? businessInstant(r.route_date, hhmm) : null;
    r.told_barn_at = at;
    r.told_barn_clock = at ? clock : null;
    r.told_barn_source = at ? source : null;
  }
  /* THE BARN TIME BRAY SET ON THE DAY CLOSE-OUT WINS (owner 2026-10-12: "told start, editable"). The sent text or the plan is
     what he told the driver; when that is wrong or was said another way, he types the real one there, and every reader of
     the told time (pay, the money screen, the close-out) sees it. (No table yet, or unreadable: the sent text and the plan stand.) */
  try {
    const by = new Map((editsFound || []).map((e) => [e.delivery_date + '|' + e.driver_id, e.told_start_at]));
    for (const r of list) {
      const at = by.get(r.route_date + '|' + r.driver_id);
      if (at) { r.told_barn_at = at; r.told_barn_clock = businessClock(at); r.told_barn_source = TOLD_SOURCE.CLOSEOUT_EDIT; }
    }
  } catch { /* unreadable: the sent text and the plan stand */ }
  return rows;
}
