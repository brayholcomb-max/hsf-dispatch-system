/* ON TIME AT THE BARN (on-time-1, owner 2026-11-06).
 *
 * Bray: "we need to make it so the drivers have to be more on time so we force them to do better. this needs to be saved
 * in and the software updated." On Friday 11/6 Milo McBurney was told 2:00 PM at the barn and got there about 3:00, and
 * three customers were pushed late in their windows. HSF had the told time (told-barn-time.mjs) and the barn tap
 * (shift-evidence.mjs) and never put the two side by side.
 *
 * WHAT THIS MODULE ANSWERS, from facts already recorded and nothing else:
 *
 *   barnLateness(row)    one driver-day: the told barn time against the first barn tap. Minutes late, on time or not.
 *                        NEVER FROM A MISSING RECORD (hsf-unfinished-stops): a day with a told time and no barn tap is
 *                        "no barn tap recorded", not late; a day with no told time is not judged at all.
 *   barnDays(db, ...)    every approved production driver-day in a date range, judged that way, with his "running late"
 *                        reports and the mid-route gap reasons. The scorecard reads it (on-time rate, average minutes late).
 *   barnWatch(db, ...)   TODAY, on the business today only: a driver with no barn check-in by the told time + 10 minutes,
 *                        or who said he is running late, or who checked in 10+ minutes late and has not left. Each one
 *                        carries the customers his lateness now puts at risk (their planned arrivals moved by the delay
 *                        past the plan's barn start, against the window each was texted the night before, else the
 *                        order's promise) and, for a customer the new time puts past that window, the update text in
 *                        Lyle's voice (promise-risk.mjs customerUpdateDraft). HSF sends nothing.
 *
 * "NO CHECK-IN" IS SAID AS SUCH. The card for a driver with no barn tap says "no check-in from his phone yet, as far as
 * HSF knows" (no signal at the barn is possible, the way route-not-started.mjs words it) and asks for a call. The scorecard
 * never counts that day as late.
 *
 * WHAT IS NOT HERE: pay. Pay starts at the told barn time already (hsf-driver-pay-rules); nothing in this file moves money.
 */
import { newId, nowIso, selectIn } from './db.mjs';
import { businessDate, businessMinutes, businessToday } from './business-date.mjs';
import { factsStatement, barnArrivalOf } from './shift-evidence.mjs';
import { withToldBarnTimes, hhmmOfClock, TOLD_EARLY_MINUTES } from './told-barn-time.mjs';
import { commitmentInterval } from './commitments.mjs';
import { clockWords } from './delivery-window.mjs';
import { customerUpdateDraft, PROMISE_POLICY } from './promise-risk.mjs';

/* At the barn no later than this many minutes after the told time is ON TIME. The barn tap is the moisture-meter tick or the
   first load started, which comes a few minutes after he pulls in. */
export const BARN_GRACE_MIN = 5;
/* TODAY's card: this many minutes past the told time with no barn check-in, or a check-in at least this late. */
export const ALERT_AFTER_MIN = 10;
/* No check-in this long after the told time: the card goes to the top (route-not-started.mjs calls 45 a no-show). */
export const BARN_NO_SHOW_MIN = 45;
/* A barn arrival this late counts toward the scorecard's "late barn arrivals" flag (2 in the window hold USE FIRST). */
export const LATE_FLAG_MIN = 15;
export const LATE_FLAG_DAYS = 2;
/* The phone asks "why?" when the drive between two stops took this much longer than the plan. */
export const GAP_ASK_OVER_MIN = 20;
export const GAP_REASONS = Object.freeze(['TRAFFIC', 'GAS', 'FOOD', 'WRONG_TURN', 'CUSTOMER_ISSUE', 'OTHER']);
export const GAP_REASON_WORDS = Object.freeze({ TRAFFIC: 'traffic', GAS: 'gas', FOOD: 'food', WRONG_TURN: 'wrong turn',
  CUSTOMER_ISSUE: 'customer issue', OTHER: 'other' });
/* "I'm running late" answers, in minutes from the tap. */
export const LATE_ETA_MAX_MIN = 240;

const ms = (x) => { const t = Date.parse(String(x || '')); return Number.isFinite(t) ? t : null; };
const firstName = (n) => String(n || '').trim().replace(/^ZZ\s+/i, '').split(/\s+/)[0] || 'the driver';
const mins = (n) => n + ' min';

/* "2:00 PM" or "14:00" -> 840; anything else -> null. */
export function clockToMin(t) {
  const s = String(t || '').trim();
  const hhmm = hhmmOfClock(s) || (/^\d{1,2}:\d{2}$/.test(s) ? s : null);
  if (!hhmm) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return h < 24 && m < 60 ? h * 60 + m : null;
}
/* The plan's own barn start (not the earlier told time): what every planned arrival was computed from. */
export function planStartMin(plannedScheduleJson) {
  let p = null;
  try { p = typeof plannedScheduleJson === 'string' ? JSON.parse(plannedScheduleJson || 'null') : plannedScheduleJson; } catch { p = null; }
  return p && p.starts_at_barn ? clockToMin(p.starts_at_barn) : null;
}

/* ONE DRIVER-DAY. `row` is a factsStatement row with told_barn_at (withToldBarnTimes) attached. */
export function barnLateness(row) {
  const told = ms(row && row.told_barn_at);
  if (told === null) return { judged: false, why: 'NO_TOLD_TIME', told_at: null, arrived_at: null };
  const arrivedAt = barnArrivalOf(row);
  const arrived = ms(arrivedAt);
  if (arrived === null) return { judged: false, why: 'NO_BARN_TAP', told_at: row.told_barn_at, arrived_at: null };
  const late = Math.round((arrived - told) / 60000);
  return { judged: true, told_at: row.told_barn_at, arrived_at: arrivedAt, minutes_late: Math.max(0, late),
    early_minutes: late < 0 ? -late : 0, on_time: late <= BARN_GRACE_MIN };
}

/* ------------------------------------------------------------------ THE DAYS (scorecard) */
const PROD_ROUTE = `r.status = 'APPROVED' AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'`;

/* Every approved production driver-day from `from` to `to` (to is clipped to today: a day not yet here is not judged),
   each with its lateness, his running-late reports and the gap reasons on it. */
export async function barnDays(db, { from, to, now = Date.now() }) {
  const today = businessToday(now);
  const hi = to && to < today ? to : today;
  if (!from || from > hi) return [];
  let facts = [];
  try {
    const { results = [] } = await factsStatement(db, `r.route_date BETWEEN ? AND ? AND ${PROD_ROUTE}`, [from, hi]).all();
    facts = results;
  } catch { return []; }
  await withToldBarnTimes(db, facts);
  const reports = await selectIn(db, (q) =>
    `SELECT route_id, kind, eta_minutes, expected_at, reason, gap_minutes, created_at FROM driver_time_reports
      WHERE route_id IN (${q}) ORDER BY created_at ASC, rowid ASC`, facts.map((f) => f.route_id)).catch(() => []);
  const byRoute = new Map();
  for (const r of reports) { if (!byRoute.has(r.route_id)) byRoute.set(r.route_id, []); byRoute.get(r.route_id).push(r); }
  return facts.map((f) => {
    const mine = byRoute.get(f.route_id) || [];
    return { route_id: f.route_id, route_date: f.route_date, driver_id: f.driver_id, driver_name: f.driver_name,
      told_source: f.told_barn_source || null, ...barnLateness(f),
      said_late: mine.filter((r) => r.kind === 'RUNNING_LATE').length,
      gaps: mine.filter((r) => r.kind === 'GAP_REASON').map((r) => ({ reason: r.reason, gap_minutes: r.gap_minutes })) };
  });
}

/* ONE DRIVER'S DAYS, SUMMED. `days` are barnDays rows for him. */
export function barnSummary(days) {
  const judged = (days || []).filter((d) => d.judged);
  const onTime = judged.filter((d) => d.on_time).length;
  const late = judged.filter((d) => !d.on_time);
  const total = judged.reduce((n, d) => n + d.minutes_late, 0);
  const gaps = (days || []).flatMap((d) => d.gaps || []);
  const reasons = {};
  for (const g of gaps) reasons[g.reason] = (reasons[g.reason] || 0) + 1;
  return {
    judged: judged.length, on_time: onTime, late: late.length,
    rate: judged.length ? Math.round((onTime / judged.length) * 100) / 100 : null,
    avg_minutes_late: judged.length ? Math.round(total / judged.length) : null,
    worst_minutes_late: judged.length ? Math.max(...judged.map((d) => d.minutes_late)) : null,
    late_days: late.map((d) => ({ date: d.route_date, minutes_late: d.minutes_late })),
    flag_days: judged.filter((d) => d.minutes_late >= LATE_FLAG_MIN).length,
    no_tap_days: (days || []).filter((d) => !d.judged && d.why === 'NO_BARN_TAP').length,
    said_late_days: (days || []).filter((d) => d.said_late > 0).length,
    gap_count: gaps.length, gap_reasons: reasons
  };
}
/* "On time 3 of 5 days, average 12 min late" (the average counts on-time days as 0). */
export function barnSummaryWords(s) {
  if (!s || !s.judged) return null;
  return 'On time ' + s.on_time + ' of ' + s.judged + ' day' + (s.judged === 1 ? '' : 's') +
    ', average ' + mins(s.avg_minutes_late) + ' late' + (s.late ? ' (worst ' + mins(s.worst_minutes_late) + ')' : '');
}
export function gapReasonWords(s) {
  if (!s || !s.gap_count) return null;
  return Object.entries(s.gap_reasons).sort((a, b) => b[1] - a[1])
    .map(([k, v]) => v + ' ' + (GAP_REASON_WORDS[k] || k.toLowerCase())).join(', ');
}

/* ------------------------------------------------------------------ THE CUSTOMERS HIS LATENESS PUTS AT RISK */

/* The window a stop is held to, as minutes: the one texted the night before (the latest snapshot for the stop), else the
   order's promise (time_commitment, then time_window) through the one reader of a promise. The interval holding the
   planned arrival, else the last one. Null when there is none. */
export function windowOf({ snapshot = null, commitment = null, timeWindow = null, plannedArrival = null }) {
  if (snapshot && snapshot.range_start_min !== null && snapshot.range_end_min !== null &&
      snapshot.range_start_min !== undefined && snapshot.range_end_min !== undefined) {
    return { start: Number(snapshot.range_start_min), end: Number(snapshot.range_end_min), basis: 'DAY_BEFORE_TEXT' };
  }
  for (const text of [commitment, timeWindow]) {
    let c = null;
    try { c = text ? commitmentInterval(text) : null; } catch { c = null; }
    const ivs = c && Array.isArray(c.intervals) ? c.intervals : [];
    if (!ivs.length) continue;
    const hit = plannedArrival === null ? null : ivs.find((iv) => plannedArrival >= iv.start && plannedArrival <= iv.end);
    const iv = hit || ivs[ivs.length - 1];
    return { start: iv.start, end: iv.end, basis: text === commitment ? 'PROMISED_WINDOW' : 'ORDER_WINDOW' };
  }
  return null;
}

/* Each open stop moved by `shift` minutes: LATE past its window (with the update text when it is clearly past), TIGHT
   within PROMISE_POLICY.ATTENTION_AT_MIN of the end (no text: inside the window nobody is texted), and nothing for the
   rest. Pure. */
export function customersAtRisk(stops, { shift, actor = null }) {
  const out = [];
  if (!(shift > 0)) return out;
  for (const s of stops || []) {
    const pa = s.planned_arrival_min === null || s.planned_arrival_min === undefined ? null : Number(s.planned_arrival_min);
    if (pa === null || !Number.isFinite(pa)) continue;
    const win = windowOf({ snapshot: s.snapshot || null, commitment: s.time_commitment, timeWindow: s.time_window, plannedArrival: pa });
    if (!win) continue;
    const now = pa + shift;
    const slack = win.end - now;
    if (slack > PROMISE_POLICY.ATTENTION_AT_MIN) continue;
    const base = { route_stop_id: s.id, order_id: s.order_id, name: s.customer_name || 'A customer', phone: s.phone || null,
      planned_min: pa, planned_clock: clockWords(pa), now_min: now, now_clock: clockWords(Math.ceil(now / 5) * 5),
      window_start_clock: clockWords(win.start), window_end_clock: clockWords(win.end), window_basis: win.basis };
    if (slack >= 0) { out.push({ ...base, level: 'TIGHT', minutes_over: 0, slack, text: null }); continue; }
    const draft = customerUpdateDraft({ customerName: s.customer_name, customerTitle: s.title || null,
      forecastArrivalMin: now, minutesOver: -slack, actor });
    out.push({ ...base, level: draft.text ? 'LATE' : (draft.reason === 'WATCHING' ? 'TIGHT' : 'LATE'), minutes_over: -slack,
      slack, text: draft.text || null, why: draft.text ? null : (draft.why || draft.blocked_reason || null) });
  }
  return out.sort((a, b) => a.slack - b.slack);
}

/* ------------------------------------------------------------------ TODAY */

/* Every driver on `date` (the business today) who needs this card at `nowMs`. */
export async function barnWatch(db, { date, nowMs = Date.now(), actor = null }) {
  if (!date || date !== businessToday(nowMs)) return [];
  let facts = [];
  try {
    const { results = [] } = await factsStatement(db, `r.route_date = ? AND ${PROD_ROUTE}`, [date], {
      select: `r.planned_schedule_json, d.phone AS driver_phone,
        (SELECT a.response FROM driver_availability a WHERE a.driver_id = r.driver_id AND a.delivery_date = r.route_date) AS said,
        (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id AND s.status NOT IN ('COMPLETE', 'CANCELED')) AS open_stops,
        (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id AND UPPER(s.status) = 'COMPLETE') AS done_stops`
    }).all();
    facts = results;
  } catch { return []; }
  facts = facts.filter((f) => !f.departed_at && !f.closed_route_id && Number(f.open_stops) > 0 && !Number(f.done_stops) &&
    String(f.said || '').toUpperCase() !== 'NO');
  if (!facts.length) return [];
  /* The told times and the running-late reports are independent: asked together, one round trip (maps-cost-1 gate, 11/7). */
  const [, reports] = await Promise.all([
    withToldBarnTimes(db, facts),
    selectIn(db, (q) =>
      `SELECT route_id, eta_minutes, expected_at, client_at, recorded_at, created_at FROM driver_time_reports
        WHERE kind = 'RUNNING_LATE' AND route_id IN (${q}) ORDER BY created_at ASC, rowid ASC`, facts.map((f) => f.route_id)).catch(() => [])
  ]);
  const nowMin = businessMinutes(nowMs);
  const latest = new Map();
  for (const r of reports) latest.set(r.route_id, r);

  const out = [];
  for (const f of facts) {
    const told = ms(f.told_barn_at);
    if (told === null || nowMin === null) continue;          // no told time: there is nothing to be late against
    const toldMin = businessMinutes(told);
    const arrivedAt = barnArrivalOf(f);
    const report = latest.get(f.route_id) || null;
    let state = null, barnAtMin = null;
    if (arrivedAt) {
      const a = businessMinutes(ms(arrivedAt));
      if (a - toldMin < ALERT_AFTER_MIN) continue;
      state = 'ARRIVED_LATE'; barnAtMin = a;
    } else if (report && ms(report.expected_at) !== null) {
      const e = businessDate(ms(report.expected_at)) === date ? businessMinutes(ms(report.expected_at)) : null;
      if (e === null) continue;
      barnAtMin = Math.max(e, nowMin);
      if (barnAtMin - toldMin <= BARN_GRACE_MIN && nowMin - toldMin < ALERT_AFTER_MIN) continue;
      state = 'SAID_LATE';
    } else if (nowMin - toldMin >= ALERT_AFTER_MIN) {
      state = 'NO_CHECK_IN'; barnAtMin = nowMin;
    } else continue;

    const minutesLate = Math.max(0, barnAtMin - toldMin);
    const start = planStartMin(f.planned_schedule_json);
    const shift = Math.max(0, barnAtMin - (start === null ? toldMin + TOLD_EARLY_MINUTES : start));
    const stops = await openStops(db, f.route_id, date);
    const customers = customersAtRisk(stops, { shift, actor });
    out.push({ route_id: f.route_id, route_date: date, driver_id: f.driver_id, driver_name: f.driver_name || null,
      driver_first: firstName(f.driver_name), driver_phone: f.driver_phone || null, state,
      told_clock: clockWords(toldMin), told_source: f.told_barn_source || null, minutes_late: minutesLate,
      barn_at_clock: clockWords(barnAtMin), arrived_at: arrivedAt || null,
      report: report ? { eta_minutes: Number(report.eta_minutes), expected_clock: clockWords(businessMinutes(ms(report.expected_at))),
        said_clock: clockWords(businessMinutes(ms(report.client_at || report.recorded_at))) } : null,
      plan_start_clock: start === null ? null : clockWords(start), shift_minutes: shift,
      open_stops: Number(f.open_stops), customers,
      late_customers: customers.filter((c) => c.level === 'LATE').length });
  }
  return out;
}

export async function openStops(db, routeId, date) {
  const { results = [] } = await db.prepare(
    `SELECT s.id, s.order_id, s.planned_arrival_min, s.stop_sequence, o.customer_name, o.title, o.phone,
            o.time_commitment, o.time_window
       FROM route_stops s JOIN orders o ON o.id = s.order_id
      WHERE s.route_id = ? AND s.status NOT IN ('COMPLETE', 'CANCELED')
      ORDER BY s.planned_arrival_min ASC, s.stop_sequence ASC`).bind(routeId).all().catch(() => ({ results: [] }));
  if (!results.length) return [];
  const { results: snaps = [] } = await db.prepare(
    `SELECT route_stop_id, order_id, range_start_min, range_end_min, sent_at FROM customer_message_snapshots
      WHERE delivery_date = ? AND range_start_min IS NOT NULL AND range_end_min IS NOT NULL
      ORDER BY sent_at ASC`).bind(date).all().catch(() => ({ results: [] }));
  return results.map((s) => {
    /* The latest text the customer got for the day: this stop's own, else his order's (a re-approval gives a new stop id). */
    const mine = snaps.filter((x) => x.route_stop_id === s.id);
    const theirs = mine.length ? mine : snaps.filter((x) => x.order_id === s.order_id);
    return { ...s, snapshot: theirs.length ? theirs[theirs.length - 1] : null };
  });
}

/* THE CARD'S WORDS (TODAY), from one barnWatch entry. */
export function lateBarnCardWords(w) {
  const name = w.driver_name || 'A driver';
  const first = w.driver_first || firstName(name);
  const late = w.customers.filter((c) => c.level === 'LATE');
  const tight = w.customers.filter((c) => c.level === 'TIGHT');
  let headline, detail;
  if (w.state === 'NO_CHECK_IN') {
    headline = name + ' has not checked in at the barn';
    detail = 'Told ' + w.told_clock + '. No barn check-in from his phone yet, ' + mins(w.minutes_late) +
      ' past (as far as HSF knows: no signal at the barn is possible).';
  } else if (w.state === 'SAID_LATE') {
    headline = name + ' is running late to the barn';
    detail = 'Told ' + w.told_clock + '. At ' + w.report.said_clock + ' he said ' + mins(w.report.eta_minutes) +
      ', so about ' + w.barn_at_clock + ' (' + mins(w.minutes_late) + ' late).';
  } else {
    headline = name + ' got to the barn ' + mins(w.minutes_late) + ' late';
    detail = 'Told ' + w.told_clock + ', checked in ' + w.barn_at_clock + '. He has not left yet.';
  }
  if (w.shift_minutes > 0) {
    detail += late.length || tight.length
      ? ' ' + (late.length ? late.length + (late.length === 1 ? ' customer is' : ' customers are') + ' now past their window' : '') +
        (late.length && tight.length ? ', ' : (tight.length ? ' ' : '')) +
        (tight.length ? tight.length + (tight.length === 1 ? ' is' : ' are') + ' close to the end of theirs' : '') + '.'
      : ' Every customer is still inside their window.';
  } else detail += ' The plan had room for it: no customer moves.';
  const action = late.length
    ? 'Text the ' + (late.length === 1 ? 'customer' : late.length + ' customers') + ' past their window. The words are written; HSF does not send them.'
    : (w.state === 'NO_CHECK_IN' ? 'Call ' + first + '.' : 'Nothing to send yet. Watch it.');
  return { headline, detail, action };
}

/* ------------------------------------------------------------------ WRITING (the driver's two taps) */

/* The phone's time when believable (not ahead of the receipt by more than 10 minutes, not more than 6 hours old), else
   the receipt. */
export function believedTime(clientAt, receivedAt) {
  const c = ms(clientAt), r = ms(receivedAt);
  if (c !== null && r !== null && c <= r + 10 * 60000 && c >= r - 6 * 3600000) return { at: new Date(c).toISOString(), basis: 'PHONE' };
  return { at: new Date(r).toISOString(), basis: 'RECEIPT' };
}

export function timeReportStatement(db, { route, driverId, kind, etaMinutes = null, expectedAt = null, routeStopId = null,
  reason = null, gapMinutes = null, plannedDriveMinutes = null, clientKey, clientAt = null, timeBasis, recordedAt = null, deviceId = null }) {
  const heard = recordedAt || nowIso();
  return db.prepare(
    `INSERT OR IGNORE INTO driver_time_reports
       (id, route_id, driver_id, route_date, kind, eta_minutes, expected_at, route_stop_id, reason, gap_minutes,
        planned_drive_minutes, client_key, client_at, time_basis, recorded_at, device_id, data_mode, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(newId('dtr'), route.id, driverId, route.route_date, kind, etaMinutes, expectedAt, routeStopId, reason, gapMinutes,
    plannedDriveMinutes, String(clientKey).slice(0, 120), clientAt ? String(clientAt).slice(0, 40) : null, timeBasis, heard,
    deviceId, String(route.data_mode || 'PRODUCTION').toUpperCase(), heard);
}
