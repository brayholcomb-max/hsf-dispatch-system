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
  APPROVED_PLAN: 'APPROVED_PLAN',
  CLOSEOUT_EDIT: 'CLOSEOUT_EDIT'
});
export const TOLD_SOURCE_WORDS = Object.freeze({
  DRIVER_GROUP_TEXT: 'the driver group text you sent',
  APPROVED_PLAN: 'the approved plan; the group text was not recorded as sent',
  CLOSEOUT_EDIT: 'the barn time you set on the day close-out'
});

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
   `told_barn_at` is the ISO instant of that wall clock on the route's business date. */
export async function withToldBarnTimes(db, rows) {
  const list = (rows || []).filter(Boolean);
  const dates = [...new Set(list.map((r) => r.route_date).filter(Boolean))];
  if (!dates.length) return rows;
  const packets = new Map(), plans = new Map();
  try {
    const found = await selectIn(db, (q) =>
      `SELECT delivery_date, COALESCE(sent_text, text) AS t FROM day_packets
        WHERE kind = 'DRIVER_GROUP' AND status = 'SENT' AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'
          AND delivery_date IN (${q}) ORDER BY sent_at ASC, rowid ASC`, dates);
    /* Every sent text, newest first: a crew update says only the drivers who changed (crew-text-1), so a driver it
       does not name was told by the text before it. */
    for (const p of found) packets.set(p.delivery_date, [p.t, ...(packets.get(p.delivery_date) || [])]);
  } catch { /* no packet table or an unreadable row: no told time from it */ }
  try {
    const found = await selectIn(db, (q) =>
      `SELECT delivery_date, plan_json FROM plan_versions
        WHERE status = 'APPROVED' AND delivery_date IN (${q}) ORDER BY version ASC`, dates);
    for (const p of found) plans.set(p.delivery_date, p.plan_json);
  } catch { /* the same: pay never fails because the plan could not be read */ }
  for (const r of list) {
    let clock = null, source = null;
    if (packets.has(r.route_date)) {
      for (const t of packets.get(r.route_date)) { clock = toldFromPacketText(t, r.driver_name); if (clock) break; }
      if (clock) source = TOLD_SOURCE.DRIVER_GROUP_TEXT;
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
     the told time (pay, the money screen, the close-out) sees it. */
  try {
    const edits = await selectIn(db, (q) =>
      `SELECT delivery_date, driver_id, told_start_at FROM day_closeout_drivers
        WHERE told_start_at IS NOT NULL AND delivery_date IN (${q})`, dates);
    const by = new Map(edits.map((e) => [e.delivery_date + '|' + e.driver_id, e.told_start_at]));
    for (const r of list) {
      const at = by.get(r.route_date + '|' + r.driver_id);
      if (at) { r.told_barn_at = at; r.told_barn_clock = businessClock(at); r.told_barn_source = TOLD_SOURCE.CLOSEOUT_EDIT; }
    }
  } catch { /* no table yet, or unreadable: the sent text and the plan stand */ }
  return rows;
}
