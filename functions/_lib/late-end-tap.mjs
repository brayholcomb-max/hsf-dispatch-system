/* PAY ENDS AT THE LAST REAL WORK, NOT AT A LATE TAP (ops-fixes-1, Operator 5.0H.150.0; owner 2026-10-26).
 *
 * WHAT HAPPENED. 10/24 Milo's last stop finished at 2:20 PM and his pay record ran to his FINISH DAY tap at 4:12 PM.
 * 10/25 Rhett's last real work was 5:32 PM and his catch-up taps came at 7:11 PM. The close (or the barn return) tap was
 * taken as the end of paid time with nobody looking, because a tap is the only end the app had.
 *
 * THE RULE. When the tap that ends the day (FINISH DAY, or the barn return) is more than LATE_TAP_MINUTES after the last
 * thing the driver did at a customer's door (the last PAYMENT, COMPLETE or PHOTO), HSF does not use it silently. It works
 * out what the end would have been from the door:
 *
 *   drove back to the barn   last door + the drive back (the plan's, or one he drove earlier that day) + END_PAD_MINUTES
 *   went home                last door + END_PAD_MINUTES
 *
 * and shows those beside the tap, and the owner picks. Nothing here changes a recorded pay line: a pick on the day
 * close-out becomes the official end that the existing PAID step pays from, and an answer on MONEY -> Needs attention
 * is recorded as the owner's statement (LABOR_END_STATED + the shift fact) for the close-out to offer.
 *
 * A tap that is not later than the drive-back proposal is not late: a driver with a long drive home is not asked to
 * justify a return that fits the road. */

import { businessClock, businessHHMM } from './business-date.mjs';
import { loadEventRouteSql } from './day-association.mjs';
import { payEndFrom, endOfDay } from './shift-evidence.mjs';

export const LATE_TAP_MINUTES = 45;
export const END_PAD_MINUTES = 5;
export const DOOR_EVENTS = ['PAYMENT', 'COMPLETE', 'PHOTO'];

const ms = (x) => { const t = Date.parse(String(x || '')); return Number.isFinite(t) ? t : null; };
const iso = (t) => (t === null ? null : new Date(t).toISOString());
export const clockWords = (at) => { const c = at ? businessClock(Date.parse(at)) : null; return c ? c.replace(/[  ]/g, ' ') : null; };
const gapWords = (m) => (m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min');

/* "1:35 PM" -> minutes after midnight, or null. */
function clockMinutes(t) {
  const m = /^(\d{1,2}):(\d{2})\s*([AP])M$/i.exec(String(t || '').trim());
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (/p/i.test(m[3])) h += 12;
  return h * 60 + Number(m[2]);
}

/* The planned drive back from the last customer of the last load, from the plan frozen at approval (road data at the
   time it was planned). Null when the plan does not say. */
export function plannedDriveBackMinutes(scheduleJson) {
  let plan = null;
  try { plan = scheduleJson ? JSON.parse(scheduleJson) : null; } catch { plan = null; }
  const segs = plan && Array.isArray(plan.load_segments) ? plan.load_segments : [];
  const last = segs[segs.length - 1];
  if (!last) return null;
  const a = clockMinutes(last.last_finish), b = clockMinutes(last.back_at_barn);
  return a !== null && b !== null && b > a ? b - a : null;
}

/* The last door event of each route: when the driver last did something at a customer's door. */
export async function lastDoorByRoute(db, routeIds) {
  const out = new Map();
  const ids = [...new Set((routeIds || []).filter(Boolean))];
  if (!ids.length) return out;
  const { results = [] } = await db.prepare(
    `SELECT s.route_id, MAX(COALESCE(ce.client_created_at, ce.server_received_at)) AS at
       FROM completion_events ce JOIN route_stops s ON s.id = ce.route_stop_id
      WHERE s.route_id IN (${ids.map(() => '?').join(',')})
        AND ce.event_type IN (${DOOR_EVENTS.map(() => '?').join(',')})
      GROUP BY s.route_id`).bind(...ids, ...DOOR_EVENTS).all().catch(() => ({ results: [] }));
  for (const r of results) if (r.at) out.set(r.route_id, r.at);
  return out;
}

/* A DRIVE BACK HE ACTUALLY DROVE THAT DAY: an earlier load's barn return (one followed by another departure) minus the
   last door event of that load. The latest believable one (5 to 120 minutes), or null. */
export async function measuredDriveBackByRoute(db, routeIds) {
  const out = new Map();
  const ids = [...new Set((routeIds || []).filter(Boolean))];
  if (!ids.length) return out;
  const q = ids.map(() => '?').join(',');
  const [loads, doors] = await Promise.all([
    db.prepare(
      `SELECT ${loadEventRouteSql('le')} AS route_id, le.event, COALESCE(le.client_created_at, le.created_at) AS at
         FROM route_load_events le
        WHERE ${loadEventRouteSql('le')} IN (${q}) AND le.event IN ('LEFT_BARN', 'RETURNED_TO_BARN')`).bind(...ids).all()
      .then((r) => r.results || []).catch(() => []),
    db.prepare(
      `SELECT s.route_id, COALESCE(ce.client_created_at, ce.server_received_at) AS at
         FROM completion_events ce JOIN route_stops s ON s.id = ce.route_stop_id
        WHERE s.route_id IN (${q}) AND ce.event_type IN (${DOOR_EVENTS.map(() => '?').join(',')})`).bind(...ids, ...DOOR_EVENTS).all()
      .then((r) => r.results || []).catch(() => [])
  ]);
  for (const id of ids) {
    const lefts = loads.filter((l) => l.route_id === id && l.event === 'LEFT_BARN').map((l) => ms(l.at)).filter((t) => t !== null).sort((a, b) => a - b);
    const backs = loads.filter((l) => l.route_id === id && l.event === 'RETURNED_TO_BARN').map((l) => ms(l.at)).filter((t) => t !== null).sort((a, b) => a - b);
    const doorTimes = doors.filter((d) => d.route_id === id).map((d) => ms(d.at)).filter((t) => t !== null);
    let best = null;
    for (const back of backs) {
      if (!lefts.some((l) => l > back)) continue;             // the day's final return is the one being judged
      const left = lefts.filter((l) => l < back).pop();
      if (left === undefined) continue;
      const lastDoor = doorTimes.filter((t) => t > left && t < back).sort((a, b) => a - b).pop();
      if (lastDoor === undefined) continue;
      const m = Math.round((back - lastDoor) / 60000);
      if (m >= 5 && m <= 120) best = m;
    }
    if (best !== null) out.set(id, best);
  }
  return out;
}

/* THE JUDGEMENT, for one route. `endKind` is how the day ended as HSF knows it: RETURNED (a barn return or a handoff),
   HOME (the owner said he went home) or null (nobody knows). Returns null when the tap is not late, else what the owner
   is shown: the tap, the last door, and the two proposals (returned_at may be null when no drive back is known). */
export function lateEndTap({ tapAt, tapWords = 'his finish tap', lastDoorAt, endKind = null, plannedBack = null, measuredBack = null }) {
  const tap = ms(tapAt), door = ms(lastDoorAt);
  if (tap === null || door === null) return null;
  const gap = Math.round((tap - door) / 60000);
  if (!(gap > LATE_TAP_MINUTES)) return null;
  const drive = plannedBack !== null && plannedBack !== undefined ? Number(plannedBack)
    : (measuredBack !== null && measuredBack !== undefined ? Number(measuredBack) : null);
  const driveBasis = plannedBack !== null && plannedBack !== undefined ? 'PLANNED'
    : (measuredBack !== null && measuredBack !== undefined ? 'MEASURED' : null);
  const returnedT = drive === null ? null : door + (drive + END_PAD_MINUTES) * 60000;
  const homeT = door + END_PAD_MINUTES * 60000;
  /* A tap no later than the drive-back proposal fits the road: it is not a late tap. */
  if (endKind !== 'HOME' && returnedT !== null && tap <= returnedT) return null;
  const kind = endKind === 'RETURNED' || endKind === 'HOME' ? endKind : null;
  const suggested = kind === 'HOME' ? homeT : kind === 'RETURNED' ? returnedT : null;
  const driveWords = drive === null ? null
    : drive + ' min drive back (' + (driveBasis === 'PLANNED' ? 'the plan' : 'his own drive back earlier that day') + ')';
  return {
    tap_at: iso(tap), tap_clock: clockWords(iso(tap)), tap_hhmm: businessHHMM(tap), tap_words: tapWords,
    last_door_at: iso(door), last_door_clock: clockWords(iso(door)), gap_minutes: gap, gap_words: gapWords(gap),
    drive_back_minutes: drive, drive_back_basis: driveBasis,
    returned_at: iso(returnedT), returned_clock: returnedT === null ? null : clockWords(iso(returnedT)),
    returned_hhmm: returnedT === null ? null : businessHHMM(returnedT),
    returned_words: returnedT === null ? null
      : 'last door ' + clockWords(iso(door)) + ' + ' + driveWords + ' + ' + END_PAD_MINUTES + ' min',
    home_at: iso(homeT), home_clock: clockWords(iso(homeT)),
    home_words: 'last door ' + clockWords(iso(door)) + ' + ' + END_PAD_MINUTES + ' min',
    end_kind: kind,
    suggested_at: suggested === null ? null : iso(suggested),
    suggested_clock: suggested === null ? null : clockWords(iso(suggested)),
    says: 'His ' + tapWords.replace(/^his /, '') + ' (' + clockWords(iso(tap)) + ') came ' + gapWords(gap) +
      ' after his last door (' + clockWords(iso(door)) + ').'
  };
}

/* ONE DRIVER'S DAY END, AS THE CLOSE-OUT PROPOSES IT. `facts` are his routes for the day as factsStatement reads them
   (with r.planned_schedule_json selected). The tap that ends the day is his finish tap, else his barn return; when it
   is late the owner must pick, unless he already said how the day ended (LABOR_END on MONEY, or the RETURN TIME card),
   in which case that statement is the proposal. `doors` / `measured` may be passed in when the caller judged many
   routes at once. */
export async function dayEndJudgement(db, facts, { doors = null, measured = null } = {}) {
  const ends = (facts || []).map((f) => {
    const e = payEndFrom(f);
    if (e) return { at: e, words: 'his finish tap', f };
    const eod = endOfDay(f);
    return eod && eod.at ? { at: eod.at, words: 'his return to the barn', f } : null;
  }).filter(Boolean);
  const best = ends.sort((a, b) => ms(b.at) - ms(a.at))[0] || null;
  if (!best) return { proposed_at: null, words: null, late: null, stated: null, pick_required: false };
  const ids = facts.map((f) => f.route_id);
  const doorMap = doors || await lastDoorByRoute(db, ids).catch(() => new Map());
  const measuredMap = measured || await measuredDriveBackByRoute(db, ids).catch(() => new Map());
  const lastDoor = ids.map((id) => doorMap.get(id)).filter(Boolean).sort((a, b) => ms(a) - ms(b)).pop() || null;
  const eod = endOfDay(best.f);
  const kind = eod.kind === 'BARN' || eod.kind === 'HANDOFF' ? 'RETURNED' : eod.kind === 'NO_RETURN' ? 'HOME' : null;
  const late = lateEndTap({ tapAt: best.at, tapWords: best.words, lastDoorAt: lastDoor, endKind: kind,
    plannedBack: plannedDriveBackMinutes(best.f.planned_schedule_json),
    measuredBack: measuredMap.has(best.f.route_id) ? measuredMap.get(best.f.route_id) : null });
  let stated = null;
  if (late && eod.source === 'OWNER') {
    stated = eod.kind === 'NO_RETURN'
      ? { at: late.home_at, words: 'what you said: he went home (last door + ' + END_PAD_MINUTES + ' min)' }
      : (eod.at ? { at: eod.at, words: 'what you said: he was back at the barn' } : null);
  }
  return { proposed_at: stated ? stated.at : best.at, words: stated ? stated.words : best.words, late, stated,
    pick_required: !!late && !stated };
}
