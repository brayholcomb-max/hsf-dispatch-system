/* DRIVER STATISTICS AND PROFIT, FROM RECORDS ONLY (driver-stats-1, owner 2026-10-20).
 *
 * The owner wants the app to keep score by itself, so he can see which drivers are better and make sound profit calls. Drivers
 * enter nothing extra: every figure here is read from facts HSF already stores when a driver taps through his day, when the
 * owner closes a day out, and when reviews are pasted.
 *
 * THE RULES THIS FILE KEEPS
 *
 *   NEVER INVENT A NUMBER. A figure that cannot be derived is UNKNOWN and says why ("no stop has a PARKED and COMPLETE pair").
 *     Unknown is never zero, and an average never quietly mixes measured and unmeasured things: it says how many it used.
 *   ONE MONEY TRUTH. What a delivery was worth is money-by-driver's answer (the frozen amount, an owner's correction first, a
 *     write-off respected, tips never). Paid hours and delivery labor are the day close-out's answer (day-money payLinesBetween:
 *     the told barn time to the official end, or the ledger's own minutes once a pay record exists). Nothing is priced twice.
 *   ESTIMATES SAY SO. Wood is not in the app's books: it is the owner's bought-wood figure, $88 per Junior-equivalent (winter
 *     2025-26 purchases, base case), and every profit figure built on it is an ESTIMATE with that basis attached.
 *   READS ONLY. Nothing here writes. The one recording gap (plan_actuals never filled) is closed at FINISH DAY, elsewhere.
 *
 * WHAT EACH FIGURE IS (also returned as `definitions`, so the screen and this file cannot drift):
 *   deliveries            completed stops on the driver's approved production routes.
 *   je_delivered          Junior-equivalents of those stops (the stop's load JE, else its frozen item lines).
 *   days_worked           days with a completed delivery or recorded paid time.
 *   paid_hours            the pay rule's minutes per day (told barn time -> official end, or the pay record). Days whose hours
 *                         are not derivable are counted and named, never guessed.
 *   revenue               what those deliveries were worth, net of owner corrections and write-offs. Tips excluded.
 *   labor                 delivery labor ($16/hr x paid hours, or the pay record's base plus adjustments).
 *   incentives            $5 review bonuses (by the reviewed delivery's day) and referral bonuses (by the delivered day).
 *   wood (estimate)       $88 x JE delivered.
 *   gross profit (est.)   revenue - wood - labor - incentives, over the days whose hours are known (and only those).
 *   profit per hour       that profit / those paid hours. Revenue per hour the same way.
 *   minutes per stop      PARKED (else ARRIVED) -> COMPLETE on the driver's phone, plausible values only (3-240 min).
 *   loading min per JE    LOAD_STARTED -> LOAD_CONFIRMED / JE on that load. The crew helping is not recorded, so this is the
 *                         barn's time on his truck, not his alone.
 *   drive minutes         STARTED_DRIVING -> arrival at that customer.
 *   on time               arrival inside the night-before range the customer was told, else inside the promised window
 *                         (time_commitment). A stop with neither has no promise to judge and is left out.
 *   unfinished            arrived at, never completed. Undocumented: completed with no COMPLETE tap from his phone, or no arrival tap.
 *   payment problems      UNPAID reported, no payment method recorded, or collected less than owed (not written off).
 *   count variance        barn COUNT loads: counted pieces against the load's target; plus door custom-count deviations.
 *   reviews               confident review matches to his delivery, dated on or after it (an older review is not about it).
 *   customer issues       service-recovery records opened against one of his deliveries.
 *   reliability           days he said YES; of those, days he changed to NO (late = from the day before on) and possible
 *                         no-shows (an approved route on a past day with no tap of any kind and nothing completed).
 */
import { payLaterAtSql } from './pay-later.mjs';
import { moneyByDriver } from './money-by-driver.mjs';
import { payLinesBetween } from './day-money.mjs';
import { earnedReferralRows } from './referral-bonus.mjs';
import { matchTier, TIER } from './review-attribution.mjs';
import { commitmentInterval } from './commitments.mjs';
import { businessToday, businessDate, businessMinutes, businessDayOf, addDays } from './business-date.mjs';
import { loadEventRouteSql, loadEventDaySql } from './day-association.mjs';
import { GO_INFERRED_LOAD_NOTE } from './onboard-inventory.mjs';
import { getStandardsByRev, forWood } from './standards.mjs';
import { juniorEquivalent, serviceMinutesForItems, defaultAssumptions } from './optimizer/adapter.mjs';
import { acceptedSurchargeCents, isComplimentary } from './price-truth.mjs';
import { PLAUSIBLE } from './learning.mjs';
import { CUSTOM_COUNT_DEVIATION } from './custom-count-review.mjs';
import { driverHourlyCents } from './back-office.mjs';
import { JUNIOR_GOAL_MINUTES, juniorGoalFor, stopSplit } from './junior-goal.mjs';
import { timedEventSql } from './stop-settle.mjs';
import { loadFlags } from './barn-checkin.mjs';

/* ------------------------------------------------------------------ ASSUMPTIONS (stated, returned with every answer) */
export const WOOD_CENTS_PER_JE = 8800;
export const WOOD_BASIS = 'Estimate: bought wood $88 per Junior-equivalent (winter 2025-26 purchases, $11,577.80 for 131.6 JE, ' +
  'base case; low $83, high $104). The app holds no wood cost records.';
/* The firewood season runs from late summer into January, so "this season" starts on August 1 and a January delivery stays
   in the season it belongs to. */
export const SEASON_START_MMDD = '08-01';
export const RECENT_DAYS = 30;
export const RANK_MIN_DELIVERIES = 3;
export const DRIVE_PLAUSIBLE = { min: 1, max: 180 };
const ARRIVAL_EVENTS = ['PARKED', 'ARRIVED'];
const DONE_EVENTS = ['COMPLETE', 'DELIVERED'];
const NON_WORK = ['CANCELLATION', 'ORDER_CHANGE'];
const ASSUMPTIONS = defaultAssumptions();

export const RANK_FORMULA = 'Each driver with at least ' + RANK_MIN_DELIVERIES + ' deliveries gets a place (1 = best) on four ' +
  'measures: profit per hour (counts twice), on-time %, reviews per delivery, and problems per delivery (fewer is better). ' +
  'Overall = the average of those places; the lowest average ranks first. A measure that is UNKNOWN for a driver is left out of ' +
  'his average, and ties go to the driver with more deliveries.';

export const DEFINITIONS = {
  deliveries: 'Completed stops on his approved routes.',
  je_delivered: 'Junior-equivalents of those stops (the stop’s load size, else its item lines).',
  days_worked: 'Days with a completed delivery or recorded paid time.',
  paid_hours: 'The pay rule: the barn time he was told to the official end of his day (or the pay record’s minutes).',
  revenue: 'What his deliveries were worth, after owner corrections and write-offs. Tips are never in it.',
  revenue_per_hour: 'Revenue on the days his hours are known, divided by those hours.',
  labor: 'Delivery labor: hours x the hourly rate, or the pay record’s base plus adjustments.',
  labor_pct: 'Labor as a share of revenue, on the days his hours are known.',
  incentives: '$5 review bonuses and referral bonuses, on the day of the delivery they came from.',
  wood: WOOD_BASIS,
  gross_profit: 'Estimate: revenue - wood - labor - incentives, on the days his hours are known.',
  profit_per_hour: 'That estimated profit divided by those paid hours.',
  minutes_per_stop: 'PARKED (else ARRIVED) to COMPLETE on his phone. Values under 3 or over 240 minutes are set aside.',
  junior_goal: 'Junior-only stops finished inside the owner’s goal (50 min a Junior), PARKED to COMPLETE. Coaching, not planning.',
  stop_split: 'Where a stop’s time goes: PARKED to START UNLOAD, START UNLOAD to STACKED, STACKED to COMPLETE (medians).',
  loading_minutes_per_je: 'LOAD STARTED to LOAD CONFIRMED, per Junior-equivalent on that load. Who helped load is not recorded.',
  drive_minutes: 'STARTED DRIVING to arriving at that customer.',
  on_time_pct: 'Arrived inside the range the customer was told the night before, else inside the promised time window. ' +
    'Stops with neither are not judged.',
  unfinished: 'Arrived at, never completed.',
  undocumented: 'Completed with no COMPLETE tap from the phone, or with no arrival tap.',
  payment_problems: 'UNPAID reported, no payment method recorded, or less collected than owed (not written off).',
  count_variance: 'Barn COUNT loads: pieces counted against the load’s target. Plus custom counts at the door that were flagged.',
  reviews_per_delivery: 'Reviews confidently matched to his deliveries and dated on or after the delivery, per delivery.',
  customer_issues: 'Make-good (service recovery) records opened against one of his deliveries.',
  reliability: 'Days he said YES; days he then changed to NO (late = the day before or later); possible no-shows.'
};

/* ------------------------------------------------------------------ SMALL HELPERS */
const ms = (x) => { const t = Date.parse(String(x || '')); return Number.isFinite(t) ? t : null; };
const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;
const minutesBetween = (a, b) => { const x = ms(a), y = ms(b); return x === null || y === null ? null : r1((y - x) / 60000); };
const money = (c) => {
  const v = Math.round(Number(c) || 0);
  const s = (Math.abs(v) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (v < 0 ? '-$' : '$') + s;
};
const pct = (x) => Math.round(x * 100) + '%';
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : r1((s[m - 1] + s[m]) / 2);
};
const mean = (xs) => (xs.length ? r1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

/* A figure is { value, display } or { value: null, unknown: true, why }. */
export const known = (value, display, extra = {}) => ({ value, display, unknown: false, ...extra });
export const unknownFig = (why, extra = {}) => ({ value: null, display: 'UNKNOWN', unknown: true, why, ...extra });

export function seasonStart(today) {
  const y = Number(String(today).slice(0, 4));
  const thisYear = y + '-' + SEASON_START_MMDD;
  return today >= thisYear ? thisYear : (y - 1) + '-' + SEASON_START_MMDD;
}

/* The windows the screen shows: this season and the last 30 days by default, or one range asked for. */
export function windowsFor({ from = null, to = null, now = Date.now() } = {}) {
  const today = businessToday(now);
  if (from || to) {
    const f = from || seasonStart(today), t = to || today;
    return [{ key: 'RANGE', label: f + ' to ' + t, from: f, to: t }];
  }
  return [
    { key: 'SEASON', label: 'This season (since ' + seasonStart(today) + ')', from: seasonStart(today), to: today },
    { key: 'LAST_30_DAYS', label: 'Last ' + RECENT_DAYS + ' days', from: addDays(today, -(RECENT_DAYS - 1)), to: today }
  ];
}

const safeJson = (s, d = null) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

/* ------------------------------------------------------------------ READS */

/* Every approved production route in the range, with its driver. */
async function readRoutes(db, from, to) {
  const { results = [] } = await db.prepare(
    `SELECT r.id, r.route_date, r.driver_id, r.load_count, r.barn_events_json, d.display_name AS driver_name
       FROM routes r JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date BETWEEN ? AND ? AND r.status = 'APPROVED'
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION' AND r.practice_session_id IS NULL`).bind(from, to).all();
  return results;
}

async function readStops(db, from, to) {
  const { results = [] } = await db.prepare(
    `SELECT s.id, s.route_id, s.order_id, s.status, s.load_index, s.load_je, s.standards_rev, s.wood_type, s.operational_snapshot_json,
            o.customer_name, o.package, o.custom_pieces, o.time_commitment, o.amount_due_cents, o.amount_override_cents,
            o.distance_state, o.distance_fee_cents, o.extra_work_cents, o.pricing_treatment, o.service_recovery_id,
            p.method, p.verified_amount_cents, p.route_stop_id AS payment_row,
            ${payLaterAtSql('s.id')} AS pay_later_at
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN payment_status p ON p.route_stop_id = s.id
      WHERE r.route_date BETWEEN ? AND ? AND r.status = 'APPROVED'
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION' AND r.practice_session_id IS NULL`).bind(from, to).all();
  return results;
}

async function readStopEvents(db, from, to) {
  const { results = [] } = await db.prepare(
    `SELECT ce.route_stop_id, ce.event_type, COALESCE(ce.client_created_at, ce.server_received_at) AS at
       FROM completion_events ce
       JOIN route_stops s ON s.id = ce.route_stop_id
       JOIN routes r ON r.id = s.route_id
      WHERE r.route_date BETWEEN ? AND ? AND r.status = 'APPROVED'
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION' AND r.practice_session_id IS NULL
        /* driver-close-1: a COMPLETE (or late DELIVERED) nobody timed is not a tap to measure (stop-settle.mjs). */
        AND ${timedEventSql('ce.event_id')}
      ORDER BY at ASC`).bind(from, to).all();
  return results;
}

async function readLoadEvents(db, from, to) {
  const { results = [] } = await db.prepare(
    `SELECT ${loadEventRouteSql('le')} AS route_id, le.load_index, le.event, COALESCE(le.client_created_at, le.created_at) AS at,
            le.planned_je, le.counted_pieces, le.barn_event_json, COALESCE(le.note, '') AS note, le.honesty_flags
       FROM route_load_events le
      WHERE ${loadEventDaySql('le')} BETWEEN ? AND ?
      ORDER BY at ASC`).bind(from, to).all();
  return results;
}

/* Is there ANY sign the driver worked this route? (a departure, a load tap, a shift tap, a day close, a stop tap) */
async function readActivity(db, from, to) {
  const out = new Set();
  const q = async (sql) => {
    const { results = [] } = await db.prepare(sql).bind(from, to).all().catch(() => ({ results: [] }));
    for (const r of results) if (r.route_id) out.add(r.route_id);
  };
  await q(`SELECT route_id FROM route_departures WHERE delivery_date BETWEEN ? AND ?`);
  await q(`SELECT ${loadEventRouteSql('le')} AS route_id FROM route_load_events le WHERE ${loadEventDaySql('le')} BETWEEN ? AND ?`);
  await q(`SELECT route_id FROM shift_events WHERE route_date BETWEEN ? AND ? AND source <> 'OWNER'`);
  await q(`SELECT route_id FROM route_day_close WHERE delivery_date BETWEEN ? AND ?`);
  return out;
}

async function readSnapshots(db, from, to) {
  const { results = [] } = await db.prepare(
    `SELECT order_id, route_stop_id, delivery_date, range_start_min, range_end_min, sent_at
       FROM customer_message_snapshots
      WHERE delivery_date BETWEEN ? AND ? AND range_start_min IS NOT NULL AND range_end_min IS NOT NULL
      ORDER BY sent_at ASC`).bind(from, to).all().catch(() => ({ results: [] }));
  /* The latest message the customer got for that day is what they were last told. */
  const by = new Map();
  for (const s of results) by.set(s.order_id + '|' + s.delivery_date, s);
  return by;
}

async function readReviews(db, from, to) {
  const { results = [] } = await db.prepare(
    `SELECT m.id AS match_id, m.status, m.confidence, m.order_id, COALESCE(m.route_stop_id, s2.id) AS route_stop_id,
            e.rating, e.review_date, e.review_date_basis, e.raw_json
       FROM review_matches m
       JOIN review_events e ON e.id = m.review_event_id
       LEFT JOIN route_stops s2 ON m.route_stop_id IS NULL AND s2.order_id = m.order_id AND s2.status = 'COMPLETE'
       JOIN route_stops s ON s.id = COALESCE(m.route_stop_id, s2.id)
       JOIN routes r ON r.id = s.route_id
      WHERE r.route_date BETWEEN ? AND ? AND UPPER(COALESCE(m.status, '')) <> 'REJECTED'`).bind(from, to).all().catch(() => ({ results: [] }));
  return results;
}

/* The real dates of every review HSF holds. Reviews reach HSF when somebody pastes them; a window nobody pasted reviews for has
   no review evidence at all, and "0 reviews" there would be a confident wrong answer. */
async function readReviewDates(db) {
  const { results = [] } = await db.prepare(
    `SELECT review_date FROM review_events WHERE UPPER(COALESCE(review_date_basis, '')) = 'REAL' AND review_date IS NOT NULL`)
    .all().catch(() => ({ results: [] }));
  return results.map((r) => businessDayOf(r.review_date)).filter(Boolean);
}

async function readReviewBonuses(db, from, to) {
  const { results = [] } = await db.prepare(
    `SELECT b.driver_id, b.amount_cents, r.route_date
       FROM driver_bonuses b
       JOIN review_matches m ON m.id = b.review_match_id
       JOIN route_stops s ON s.id = m.route_stop_id
       JOIN routes r ON r.id = s.route_id
      WHERE b.status IN ('EARNED', 'PAID') AND r.route_date BETWEEN ? AND ?`).bind(from, to).all().catch(() => ({ results: [] }));
  return results;
}

async function readRecoveries(db) {
  const { results = [] } = await db.prepare(
    `SELECT id, original_order_id, status FROM service_recovery
      WHERE original_order_id IS NOT NULL AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND status <> 'CANCELLED'`).all().catch(() => ({ results: [] }));
  return results;
}

async function readCountDeviations(db, from, to) {
  const { results = [] } = await db.prepare(
    `SELECT x.route_stop_id FROM exceptions x
       JOIN route_stops s ON s.id = x.route_stop_id JOIN routes r ON r.id = s.route_id
      WHERE x.type = ? AND r.route_date BETWEEN ? AND ?`).bind(CUSTOM_COUNT_DEVIATION, from, to).all().catch(() => ({ results: [] }));
  return results;
}

async function readAvailability(db, from, to) {
  const [rows, audits, obligations] = await Promise.all([
    db.prepare(`SELECT driver_id, delivery_date, response, override_prior FROM driver_availability WHERE delivery_date BETWEEN ? AND ?`)
      .bind(from, to).all().then((r) => r.results || []).catch(() => []),
    db.prepare(`SELECT action, entity_id, after_json, created_at FROM audit_log
                 WHERE action IN ('AVAILABILITY_YES', 'AVAILABILITY_NO', 'OUTREACH_ANSWER_YES', 'OUTREACH_ANSWER_NO')
                 ORDER BY created_at ASC`).all().then((r) => r.results || []).catch(() => []),
    db.prepare(`SELECT entity_id, created_at FROM operator_obligations WHERE type = 'DRIVER_COMMITMENT_CHANGED'`)
      .all().then((r) => r.results || []).catch(() => [])
  ]);
  return { rows, audits, obligations };
}

async function readWorkOnly(db, from, to) {
  const { results = [] } = await db.prepare(
    `SELECT w.driver_id, w.work_date, w.minutes, w.source, d.display_name AS driver_name,
            c.base_cents, c.adjustment_cents, c.hourly_cents
       FROM employee_work w
       JOIN drivers d ON d.id = w.driver_id
       LEFT JOIN employee_compensation c ON c.work_id = w.id AND c.status = 'RECORDED' AND c.data_mode = 'PRODUCTION'
      WHERE w.status = 'RECORDED' AND w.data_mode = 'PRODUCTION' AND w.work_date BETWEEN ? AND ?
        AND NOT EXISTS (SELECT 1 FROM routes r WHERE r.driver_id = w.driver_id AND r.route_date = w.work_date
                          AND r.status = 'APPROVED' AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION')`)
    .bind(from, to).all().catch(() => ({ results: [] }));
  return results;
}

/* ------------------------------------------------------------------ JE OF A STOP */
async function jeOfStop(s, stdFor) {
  if (Number(s.load_je) > 0) return Number(s.load_je);
  const snap = safeJson(s.operational_snapshot_json, {}) || {};
  /* In the wood the stop went out as (wood-type-1); a stop approved before 0111 has none. */
  const std = forWood(await stdFor(s.standards_rev), s.wood_type || snap.wood_type || null);
  const items = Array.isArray(snap.items) && snap.items.length ? snap.items : null;
  if (items) {
    let je = 0;
    for (const it of items) {
      const pkg = String(it.package || '').toUpperCase();
      if (!pkg) return null;
      je += (Number(it.quantity) || 1) * juniorEquivalent(pkg, std, it.custom_pieces);
    }
    return je > 0 ? r2(je) : null;
  }
  const pkg = String(snap.pkg || s.package || '').toUpperCase();
  if (!pkg || pkg === 'MIXED' || pkg === 'NO_PACKAGE') return null;
  return juniorEquivalent(pkg, std, s.custom_pieces);
}

/* ------------------------------------------------------------------ ON TIME */
export function judgeArrival({ arrivalAt, routeDate, range = null, commitment = null }) {
  if (!arrivalAt) return { judged: false, why: 'NO_ARRIVAL' };
  if (businessDate(ms(arrivalAt)) !== routeDate) return { judged: false, why: 'ARRIVAL_NOT_ON_THE_DAY' };
  const at = businessMinutes(ms(arrivalAt));
  let intervals = null, basis = null;
  if (range && range.range_start_min !== null && range.range_end_min !== null) {
    intervals = [{ start: Number(range.range_start_min), end: Number(range.range_end_min) }];
    basis = 'NIGHT_BEFORE_RANGE';
  } else {
    const c = commitment ? commitmentInterval(commitment) : null;
    if (c && c.intervals && c.intervals.length) { intervals = c.intervals; basis = 'PROMISED_WINDOW'; }
  }
  if (!intervals) return { judged: false, why: 'NO_PROMISE' };
  const inside = intervals.some((iv) => at >= iv.start && at <= iv.end);
  const early = !inside && at < Math.min(...intervals.map((iv) => iv.start));
  return { judged: true, on_time: inside, early, late: !inside && !early, basis, arrival_min: at };
}

/* ------------------------------------------------------------------ RELIABILITY */
/* Per driver-day: did he say YES at some point, did he later say NO (and when), and is it a drop? */
export function availabilityHistory({ rows, audits, obligations }) {
  const by = new Map();
  const get = (driverId, date) => {
    const k = date + '|' + driverId;
    if (!by.has(k)) by.set(k, { driver_id: driverId, date, said_yes: false, yes_at: null, no_after_yes_at: null, current: null });
    return by.get(k);
  };
  for (const a of audits) {
    const after = safeJson(a.after_json, {}) || {};
    const date = after.date;
    if (!date || !a.entity_id) continue;
    const yes = /_YES$/.test(a.action), no = /_NO$/.test(a.action);
    const h = get(a.entity_id, date);
    if (yes) { h.said_yes = true; h.yes_at = h.yes_at || a.created_at; h.no_after_yes_at = null; }
    if (no && h.said_yes) h.no_after_yes_at = a.created_at;
  }
  for (const r of rows) {
    const h = get(r.driver_id, r.delivery_date);
    h.current = String(r.response || '').toUpperCase();
    if (h.current === 'YES') { h.said_yes = true; h.no_after_yes_at = null; }
    const prior = safeJson(r.override_prior, null);
    if (h.current === 'NO' && prior && prior.state === 'CAN_DRIVE') {
      h.said_yes = true; h.no_after_yes_at = h.no_after_yes_at || prior.at || null; h.dropped_by_override = true;
    }
  }
  for (const o of obligations) {
    const [date, driverId] = String(o.entity_id || '').split('|');
    if (!date || !driverId || !by.has(date + '|' + driverId)) continue;
    const h = by.get(date + '|' + driverId);
    if (h.current === 'NO') { h.said_yes = true; h.no_after_yes_at = h.no_after_yes_at || o.created_at; }
  }
  for (const h of by.values()) {
    h.dropped = h.said_yes && h.current !== 'YES' && (h.current === 'NO' || !!h.no_after_yes_at);
    const noDay = h.no_after_yes_at ? businessDayOf(h.no_after_yes_at) : null;
    h.late_drop = h.dropped && !!noDay && noDay >= addDays(h.date, -1);
  }
  return by;
}

/* ------------------------------------------------------------------ THE WHOLE ANSWER */
export async function driverStats(db, { from = null, to = null, now = Date.now(), concurrency = 6 } = {}) {
  const today = businessToday(now);
  const windows = windowsFor({ from, to, now });
  const lo = windows.reduce((m, w) => (w.from < m ? w.from : m), windows[0].from);
  const hi = windows.reduce((m, w) => (w.to > m ? w.to : m), windows[0].to);
  const { ctx, rate } = await driverFacts(db, { lo, hi, today, concurrency });
  const out = windows.map((w) => windowAnswer(w, ctx));
  const dayRows = daysAnswer(ctx, windows[0].from, windows[0].to);

  return {
    generated_at: new Date(now).toISOString(),
    today,
    from: windows[0].from, to: windows[0].to,
    windows: out,
    days: dayRows,
    assumptions: { wood_cents_per_je: WOOD_CENTS_PER_JE, wood_basis: WOOD_BASIS, hourly_cents: rate,
      season_starts: SEASON_START_MMDD, rank_min_deliveries: RANK_MIN_DELIVERIES },
    rank_formula: RANK_FORMULA,
    definitions: DEFINITIONS,
    discipline: 'Read from records only. Nothing here is entered by a driver, nothing is written, and an UNKNOWN is never a zero.'
  };
}

/* ------------------------------------------------------------------ THE FACTS, ONCE (driver-scorecard-1)
   Everything a stop, a load and a driver-day can say, between lo and hi. driverStats and the driver scorecard
   (driver-scorecard.mjs) both read these, so the two screens can never disagree about what a driver did. */
export async function driverFacts(db, { lo, hi, today, concurrency = 6 }) {
  const [routes, stops, stopEvents, loadEvents, activity, snapshots, reviews, reviewBonuses, recoveries, deviations,
    availability, workOnly, payByDate, referralRows, rate, reviewDates] = await Promise.all([
    readRoutes(db, lo, hi), readStops(db, lo, hi), readStopEvents(db, lo, hi), readLoadEvents(db, lo, hi),
    readActivity(db, lo, hi), readSnapshots(db, lo, hi), readReviews(db, lo, hi), readReviewBonuses(db, lo, hi),
    readRecoveries(db), readCountDeviations(db, lo, hi), readAvailability(db, lo, hi), readWorkOnly(db, lo, hi),
    payLinesBetween(db, lo, hi).catch(() => new Map()), earnedReferralRows(db).catch(() => []), driverHourlyCents(db),
    readReviewDates(db)
  ]);

  const routeById = new Map(routes.map((r) => [r.id, r]));
  const driverName = new Map();
  for (const r of routes) driverName.set(r.driver_id, r.driver_name);
  for (const w of workOnly) driverName.set(w.driver_id, w.driver_name);

  /* MONEY, from the one money computation, for every date that has a completed stop. */
  const moneyDates = [...new Set(stops.filter((s) => s.status === 'COMPLETE').map((s) => routeById.get(s.route_id).route_date))].sort();
  const moneyStop = new Map();
  for (let i = 0; i < moneyDates.length; i += concurrency) {
    const batch = await Promise.all(moneyDates.slice(i, i + concurrency).map((d) => moneyByDriver(db, d)));
    for (const day of batch) for (const card of day.drivers) for (const st of card.stops) moneyStop.set(st.route_stop_id, st);
  }

  const stdCache = new Map();
  const stdFor = async (rev) => { const k = rev === null || rev === undefined ? 'active' : rev;
    if (!stdCache.has(k)) stdCache.set(k, await getStandardsByRev(db, rev)); return stdCache.get(k); };

  const evByStop = new Map();
  for (const e of stopEvents) { if (!evByStop.has(e.route_stop_id)) evByStop.set(e.route_stop_id, []); evByStop.get(e.route_stop_id).push(e); }
  const reviewsByStop = new Map();
  for (const r of reviews) { if (!reviewsByStop.has(r.route_stop_id)) reviewsByStop.set(r.route_stop_id, []); reviewsByStop.get(r.route_stop_id).push(r); }
  const recoveryOrders = new Map();
  for (const r of recoveries) recoveryOrders.set(r.original_order_id, (recoveryOrders.get(r.original_order_id) || 0) + 1);
  const deviationStops = new Set(deviations.map((d) => d.route_stop_id));

  /* ---- ONE ROW PER STOP: everything a stop can say about the driver who had it ---- */
  const stopFacts = [];
  for (const s of stops) {
    const rt = routeById.get(s.route_id);
    if (!rt) continue;
    const evs = evByStop.get(s.id) || [];
    const first = (types) => { const e = evs.find((x) => types.includes(x.event_type)); return e ? e.at : null; };
    const parked = first(['PARKED']), arrived = first(['ARRIVED']);
    const arrivalAt = parked || arrived;
    const completeAt = first(['COMPLETE']) || first(['DELIVERED']);
    const lastComplete = (() => { const c = evs.filter((x) => x.event_type === 'COMPLETE'); return c.length ? c[c.length - 1].at : null; })();
    const startedAt = (() => {
      const a = ms(arrivalAt);
      const c = evs.filter((x) => x.event_type === 'STARTED_DRIVING' && (a === null || ms(x.at) <= a));
      return c.length ? c[c.length - 1].at : null;
    })();
    const complete = s.status === 'COMPLETE';
    const f = { stop_id: s.id, route_id: s.route_id, order_id: s.order_id, date: rt.route_date, driver_id: rt.driver_id,
      customer_name: s.customer_name, status: s.status, complete, load_index: Number(s.load_index) || 1 };
    f.has_work_event = evs.some((x) => !NON_WORK.includes(x.event_type));
    /* The raw taps the driver scorecard judges for itself (driver-scorecard-1): first PARKED, last COMPLETE. */
    f.parked_at = parked; f.complete_last_at = lastComplete;
    f.arrived = !!arrivalAt;
    f.unfinished = !complete && s.status !== 'CANCELED' && evs.some((x) => ARRIVAL_EVENTS.includes(x.event_type)) && rt.route_date < today;
    if (complete) {
      f.je = await jeOfStop(s, stdFor);
      const m = moneyStop.get(s.id) || null;
      if (m) {
        const writtenOff = m.written_off ? Math.max(0, m.expected_cents - (m.collected_cents || 0)) : 0;
        f.revenue_cents = m.expected_cents - writtenOff;
        f.expected_cents = m.expected_cents;
        f.collected_cents = m.collected_cents;
        f.reported_cents = m.reported_cents;
        f.written_off = !!m.written_off;
      } else { f.revenue_cents = null; }
      f.fee_cents = isComplimentary(s) ? 0 : acceptedSurchargeCents(s);
      f.completed_in_app = evs.some((x) => DONE_EVENTS.includes(x.event_type));
      f.no_arrival_tap = f.completed_in_app && !arrivalAt;
      f.undocumented = !f.completed_in_app || f.no_arrival_tap;
      /* Minutes in the driveway, and the drive there. Implausible values are set aside, never averaged. */
      const svc = parked ? minutesBetween(parked, completeAt) : minutesBetween(arrived, completeAt);
      f.service_minutes = svc;
      f.service_ok = svc !== null && svc >= PLAUSIBLE.SERVICE_MINUTES.min && svc <= PLAUSIBLE.SERVICE_MINUTES.max;
      /* What the planner expected the driveway to take (plan-actuals' model, in the standards the stop was frozen at), so
         actual against planned can be read per driver (driver-scorecard-1). Null when the stop carries no item lines. */
      const snapP = safeJson(s.operational_snapshot_json, {}) || {};
      const linesP = Array.isArray(snapP.items) && snapP.items.length ? snapP.items : (snapP.pkg ? [{ package: snapP.pkg, quantity: 1 }] : []);
      let plannedSvc = null;
      try { plannedSvc = linesP.length ? serviceMinutesForItems(linesP, snapP.service, ASSUMPTIONS, await stdFor(s.standards_rev)) : null; }
      catch { plannedSvc = null; }
      f.planned_service_minutes = Number(plannedSvc) > 0 ? r1(Number(plannedSvc)) : null;
      /* THE JUNIOR GOAL AND THE SPLIT (live-dispatch-1, owner 11/7): PARKED -> START UNLOAD -> STACKED -> COMPLETE. */
      const goal = juniorGoalFor(linesP);
      f.junior_goal_minutes = goal ? goal.minutes : null;
      f.split = stopSplit({ parkedAt: parked, unloadAt: first(['UNLOAD_STARTED']), stackedAt: first(['STACKED']), completeAt });
      const drive = minutesBetween(startedAt, arrivalAt);
      f.drive_minutes = drive;
      f.drive_ok = drive !== null && drive >= DRIVE_PLAUSIBLE.min && drive <= DRIVE_PLAUSIBLE.max;
      f.timing = judgeArrival({ arrivalAt, routeDate: rt.route_date,
        range: snapshots.get(s.order_id + '|' + rt.route_date) || null, commitment: s.time_commitment });
      /* Payment: what the driver reported, against what the delivery was worth. */
      const method = String(s.method || '').toUpperCase();
      const owes = (f.expected_cents || 0) > 0;
      /* pay-later-1 (owner 2026-11-07): "Customer not home / will pay later" is not the driver failing to collect. */
      f.pay_later = owes && method === 'UNPAID' && !!s.pay_later_at;
      f.pay_unpaid = owes && method === 'UNPAID' && !f.pay_later;
      f.pay_method_missing = owes && !method;
      f.pay_short = owes && !f.written_off && method && method !== 'UNPAID' && f.reported_cents !== null && f.reported_cents !== undefined &&
        Number(f.reported_cents) < Number(f.expected_cents);
      /* Reviews: confident, dated on or after this delivery (an older review cannot be about it). */
      f.reviews = 0; f.five_star = 0; f.reviews_undated = 0; f.five_star_undated = 0; f.reviews_older = 0;
      /* A review with no rating (the sheet-imported ones) is five stars: every HSF Google review is (owner; scorecard 11/1). */
      const fiveStar = (rv) => rv.rating === null || rv.rating === undefined || rv.rating === '' || Number(rv.rating) === 5;
      for (const rv of reviewsByStop.get(s.id) || []) {
        if (matchTier(rv) !== TIER.CONFIDENT) continue;
        const day = String(rv.review_date_basis || '').toUpperCase() === 'REAL' ? businessDayOf(rv.review_date) : null;
        if (!day) { f.reviews_undated += 1; if (fiveStar(rv)) f.five_star_undated += 1; continue; }
        const slack = Number((safeJson(rv.raw_json, {}) || {}).date_precision_days) || 0;
        if (addDays(day, slack) < rt.route_date) { f.reviews_older += 1; continue; }
        f.reviews += 1;
        if (fiveStar(rv)) f.five_star += 1;
      }
      f.customer_issues = recoveryOrders.get(s.order_id) || 0;
      f.count_deviation = deviationStops.has(s.id);
    }
    stopFacts.push(f);
  }

  /* ---- LOADS: minutes at the barn per JE, and barn counts against target ---- */
  const loadFacts = [];
  const byLoad = new Map();
  for (const e of loadEvents) {
    if (!routeById.has(e.route_id)) continue;
    const k = e.route_id + '|' + e.load_index;
    if (!byLoad.has(k)) byLoad.set(k, []);
    byLoad.get(k).push(e);
  }
  for (const [k, evs] of byLoad) {
    const [routeId, li] = k.split('|');
    const rt = routeById.get(routeId);
    const real = evs.filter((e) => e.note !== GO_INFERRED_LOAD_NOTE);
    const startE = real.find((e) => e.event === 'LOAD_STARTED');
    const confE = real.filter((e) => e.event === 'LOAD_CONFIRMED').pop();
    const minutes = startE && confE ? minutesBetween(startE.at, confE.at) : null;
    const plannedJe = [...evs].reverse().find((e) => e.planned_je !== null && e.planned_je !== undefined && Number(e.planned_je) > 0);
    const je = plannedJe ? Number(plannedJe.planned_je)
      : stopFacts.filter((f) => f.route_id === routeId && f.load_index === Number(li) && f.je).reduce((n, f) => n + f.je, 0) || null;
    const counted = real.filter((e) => e.event === 'LOAD_COUNTED' && Number(e.counted_pieces) > 0).pop();
    let target = null;
    if (counted) {
      /* In the wood he said was on the truck (wood-at-barn-1): the WOOD_LOADED row carries the target in that wood. */
      const woodE = real.filter((e) => e.event === 'WOOD_LOADED' && e.barn_event_json).pop();
      const inWood = safeJson(woodE && woodE.barn_event_json, null);
      if (inWood && Number(inWood.count_target_pieces) > 0) target = Number(inWood.count_target_pieces);
      const startedBarn = safeJson(startE && startE.barn_event_json, null);
      if (target === null && startedBarn && Number(startedBarn.count_target_pieces) > 0) target = Number(startedBarn.count_target_pieces);
      if (target === null) {
        const plan = safeJson(rt.barn_events_json, []);
        const seg = Array.isArray(plan) ? plan.find((b) => Number(b.load_index) === Number(li)) : null;
        if (seg && Number(seg.count_target_pieces) > 0) target = Number(seg.count_target_pieces);
      }
    }
    /* barn-checkin-1: a load whose barn taps were flagged (off site, no location, started-to-ready under 2 min) is never a
       loading-speed sample. */
    const flags = loadFlags(evs);
    loadFacts.push({ route_id: routeId, driver_id: rt.driver_id, date: rt.route_date, load_index: Number(li), minutes, je,
      flags,
      minutes_ok: minutes !== null && minutes >= PLAUSIBLE.LOAD_MINUTES.min && minutes <= PLAUSIBLE.LOAD_MINUTES.max && je > 0 &&
        !flags.length,
      counted: counted ? Number(counted.counted_pieces) : null, target });
  }

  /* ---- DRIVER-DAYS: deliveries, money, hours, labor ---- */
  const dd = new Map();
  const ddOf = (driverId, date) => {
    const k = date + '|' + driverId;
    if (!dd.has(k)) dd.set(k, { driver_id: driverId, date, deliveries: 0, je: 0, je_unknown: 0, revenue_cents: 0, revenue_unknown: 0,
      fee_cents: 0, minutes: null, labor_cents: null, hours_why: null, has_pay_line: false, review_bonus_cents: 0, referral_cents: 0,
      work_only: false });
    return dd.get(k);
  };
  for (const f of stopFacts) {
    if (!f.complete) continue;
    const d = ddOf(f.driver_id, f.date);
    d.deliveries += 1;
    if (f.je) d.je += f.je; else d.je_unknown += 1;
    if (f.revenue_cents === null) d.revenue_unknown += 1; else d.revenue_cents += f.revenue_cents;
    d.fee_cents += f.fee_cents || 0;
  }
  for (const [date, lines] of payByDate) {
    for (const p of lines) {
      const mins = p.paid_minutes;
      const hasTime = mins !== null && mins !== undefined;
      /* An approved route with nothing completed and no paid time is not a day worked (it may be a no-show; see reliability). */
      if (!hasTime && !dd.has(date + '|' + p.driver_id)) continue;
      const d = ddOf(p.driver_id, date);
      d.has_pay_line = true;
      if (hasTime && p.labor_cents !== null && p.labor_cents !== undefined) {
        d.minutes = Number(mins);
        d.labor_cents = Number(p.labor_cents) + Number(p.adjustment_cents || 0);
        d.pay_basis = p.pay_basis;
        d.start_used = (p.hours && p.hours.start_used) || null;
      } else {
        d.hours_why = (p.hours && p.hours.why) || 'No paid hours can be derived for this day.';
      }
    }
  }
  for (const w of workOnly) {
    const d = ddOf(w.driver_id, w.work_date);
    d.work_only = true;
    const mins = Number(w.minutes) || 0;
    d.minutes = (d.minutes || 0) + mins;
    const base = w.base_cents !== null && w.base_cents !== undefined ? Number(w.base_cents)
      : Math.round((mins / 60) * Number(w.hourly_cents || rate));
    d.labor_cents = (d.labor_cents || 0) + base + Number(w.adjustment_cents || 0);
  }
  for (const d of dd.values()) {
    if (d.minutes === null && !d.hours_why) d.hours_why = 'No pay record and no finished day in the app, so no paid hours.';
  }
  for (const b of reviewBonuses) {
    if (!dd.has(b.route_date + '|' + b.driver_id)) continue;
    dd.get(b.route_date + '|' + b.driver_id).review_bonus_cents += Number(b.amount_cents || 0);
  }
  for (const r of referralRows) {
    if (!r.delivered_date || r.delivered_date < lo || r.delivered_date > hi || !r.driver_id) continue;
    ddOf(r.driver_id, r.delivered_date).referral_cents += Number(r.cents || 0);
    if (!driverName.has(r.driver_id)) driverName.set(r.driver_id, r.driver_name || null);
  }

  const avail = availabilityHistory(availability);
  /* Possible no-shows: an approved route on a past day, at least one stop, nothing completed, and not one tap of any kind. */
  const noShows = [];
  const stopsByRoute = new Map();
  for (const f of stopFacts) { if (!stopsByRoute.has(f.route_id)) stopsByRoute.set(f.route_id, []); stopsByRoute.get(f.route_id).push(f); }
  for (const rt of routes) {
    if (rt.route_date >= today) continue;
    const ss = stopsByRoute.get(rt.id) || [];
    if (!ss.length || ss.some((f) => f.complete || f.has_work_event) || activity.has(rt.id)) continue;
    noShows.push({ driver_id: rt.driver_id, date: rt.route_date, route_id: rt.id, stops: ss.length });
  }

  const ctx = { stopFacts, loadFacts, dd, avail, noShows, driverName, reviewDates, routes, referralRows, availability };
  return { ctx, rate };
}

/* ------------------------------------------------------------------ ONE WINDOW: per driver, ranked */
function windowAnswer(w, { stopFacts, loadFacts, dd, avail, noShows, driverName, reviewDates = [] }) {
  const inW = (date) => date >= w.from && date <= w.to;
  const ids = new Set();
  for (const d of dd.values()) if (inW(d.date) && (d.deliveries || d.minutes !== null || d.has_pay_line)) ids.add(d.driver_id);
  for (const n of noShows) if (inW(n.date)) ids.add(n.driver_id);
  for (const h of avail.values()) if (inW(h.date) && h.dropped) ids.add(h.driver_id);
  const drivers = [...ids].filter(Boolean).map((id) => driverCard(id, w, {
    stops: stopFacts.filter((f) => f.driver_id === id && inW(f.date)),
    loads: loadFacts.filter((l) => l.driver_id === id && inW(l.date)),
    days: [...dd.values()].filter((d) => d.driver_id === id && inW(d.date)),
    avail: [...avail.values()].filter((h) => h.driver_id === id && inW(h.date)),
    noShows: noShows.filter((n) => n.driver_id === id && inW(n.date)),
    name: driverName.get(id) || 'A driver',
    reviewsKnown: reviewDates.some((d) => d >= w.from)
  }));
  rankDrivers(drivers);
  const sum = (k) => drivers.reduce((n, d) => n + (d.raw[k] || 0), 0);
  return {
    key: w.key, label: w.label, from: w.from, to: w.to,
    drivers,
    totals: { deliveries: sum('deliveries'), revenue_cents: sum('revenue_cents'), revenue: money(sum('revenue_cents')),
      drivers: drivers.length }
  };
}

export function driverCard(id, w, { stops, loads, days, avail, noShows, name, reviewsKnown = true }) {
  const done = stops.filter((f) => f.complete);
  const deliveries = done.length;
  const worked = days.filter((d) => d.deliveries > 0 || d.minutes !== null);
  const known = days.filter((d) => d.minutes !== null && d.labor_cents !== null);
  const unknownDays = days.filter((d) => (d.deliveries > 0 || d.has_pay_line) && d.minutes === null);
  const raw = { deliveries };

  const card = { driver_id: id, driver_name: name, first_name: String(name || '').replace(/^ZZ\s+/i, '').split(/\s+/)[0] || name };
  const f = {};
  f.deliveries = known_(deliveries, String(deliveries));

  /* JE */
  const jeKnown = done.filter((s) => s.je);
  const je = r2(jeKnown.reduce((n, s) => n + s.je, 0));
  f.je_delivered = !deliveries ? known_(0, '0')
    : jeKnown.length ? known_(je, je + ' JE', jeKnown.length < deliveries ? { note: (deliveries - jeKnown.length) + ' delivery(ies) with no known size' } : {})
      : unknownFig('None of his deliveries has a known size.');
  raw.je = je;

  f.days_worked = known_(worked.length, String(worked.length));

  /* Hours */
  const minutes = known.reduce((n, d) => n + d.minutes, 0);
  f.paid_hours = known.length ? known_(r1(minutes / 60), r1(minutes / 60) + ' h',
      unknownDays.length ? { note: 'Hours unknown on ' + unknownDays.length + ' day(s): ' + unknownDays.map((d) => d.date + ' (' + d.hours_why + ')').join('; ') } : {})
    : (days.length ? unknownFig(unknownDays.length ? unknownDays.map((d) => d.date + ': ' + d.hours_why).join('; ') : 'No paid time recorded.') : unknownFig('No days in this window.'));
  raw.hours = r1(minutes / 60);

  /* Money */
  const revUnknown = days.reduce((n, d) => n + d.revenue_unknown, 0);
  const revenue = days.reduce((n, d) => n + d.revenue_cents, 0);
  raw.revenue_cents = revenue;
  f.revenue = revUnknown && revUnknown === deliveries && deliveries ? unknownFig('No money record for his deliveries.')
    : known_(revenue, money(revenue), revUnknown ? { note: revUnknown + ' delivery(ies) with no money record are not in it' } : {});
  const fees = days.reduce((n, d) => n + d.fee_cents, 0);
  f.fees_kept = known_(fees, money(fees));
  const incentives = days.reduce((n, d) => n + d.review_bonus_cents + d.referral_cents, 0);
  f.incentives = known_(incentives, money(incentives));

  const kRev = known.reduce((n, d) => n + d.revenue_cents, 0);
  const kLabor = known.reduce((n, d) => n + d.labor_cents, 0);
  const kInc = known.reduce((n, d) => n + d.review_bonus_cents + d.referral_cents, 0);
  const kJeUnknown = known.reduce((n, d) => n + d.je_unknown, 0);
  const kWood = Math.round(known.reduce((n, d) => n + d.je, 0) * WOOD_CENTS_PER_JE);
  const kHours = minutes / 60;
  const basisNote = known.length < worked.length ? 'From ' + known.length + ' of ' + worked.length + ' days (hours unknown on the rest).' : null;
  const noHours = 'No day in this window has known paid hours' + (unknownDays.length ? ': ' + unknownDays.map((d) => d.date + ' (' + d.hours_why + ')').join('; ') : '.');
  f.labor = known.length ? known_(kLabor, money(kLabor), basisNote ? { note: basisNote } : {}) : unknownFig(noHours);
  f.labor_pct = known.length && kRev > 0 ? known_(r1((kLabor / kRev) * 100), pct(kLabor / kRev), basisNote ? { note: basisNote } : {})
    : unknownFig(known.length ? 'No revenue on the days his hours are known.' : noHours);
  f.revenue_per_hour = known.length && kHours > 0 ? known_(Math.round(kRev / kHours), money(kRev / kHours) + '/h', basisNote ? { note: basisNote } : {})
    : unknownFig(noHours);
  f.wood_estimate = known_(Math.round(je * WOOD_CENTS_PER_JE), money(je * WOOD_CENTS_PER_JE), { estimate: true, note: WOOD_BASIS });
  if (!known.length) {
    f.gross_profit = unknownFig(noHours); f.profit_per_hour = unknownFig(noHours);
  } else if (kJeUnknown) {
    const why = kJeUnknown + ' delivery(ies) on those days have no known size, so the wood cost cannot be estimated.';
    f.gross_profit = unknownFig(why); f.profit_per_hour = unknownFig(why);
  } else {
    const profit = kRev - kWood - kLabor - kInc;
    f.gross_profit = known_(profit, money(profit), { estimate: true, note: (basisNote ? basisNote + ' ' : '') + 'Revenue ' + money(kRev) +
      ' - wood ' + money(kWood) + ' - labor ' + money(kLabor) + ' - incentives ' + money(kInc) + '.' });
    f.profit_per_hour = kHours > 0 ? known_(Math.round(profit / kHours), money(profit / kHours) + '/h', { estimate: true, note: basisNote || undefined })
      : unknownFig('Paid hours are zero.');
    raw.profit_per_hour = kHours > 0 ? profit / kHours : null;
  }

  /* Time */
  const svc = done.filter((s) => s.service_ok).map((s) => s.service_minutes);
  const svcAside = done.filter((s) => s.service_minutes !== null && !s.service_ok).length;
  f.minutes_per_stop = svc.length ? known_(median(svc), median(svc) + ' min', { average: mean(svc), n: svc.length, set_aside: svcAside })
    : unknownFig(deliveries ? 'No delivery has an arrival and a COMPLETE tap' + (svcAside ? ' that is plausible (' + svcAside + ' set aside)' : '') + '.' : 'No deliveries.');
  /* THE JUNIOR GOAL (coaching, live-dispatch-1): how many of his Junior-only stops were done inside the goal, and where
     the time went when he tapped START UNLOAD and STACKED. Never a planning number. */
  const juniorStops = done.filter((s) => s.service_ok && s.junior_goal_minutes);
  const inGoal = juniorStops.filter((s) => s.service_minutes <= s.junior_goal_minutes).length;
  f.junior_goal = juniorStops.length
    ? known_(Math.round((inGoal / juniorStops.length) * 100), inGoal + ' of ' + juniorStops.length + ' Junior stops in ' + JUNIOR_GOAL_MINUTES + ' min',
      { in_goal: inGoal, n: juniorStops.length, goal_minutes: JUNIOR_GOAL_MINUTES, median_minutes: median(juniorStops.map((s) => s.service_minutes)) })
    : unknownFig(deliveries ? 'No Junior-only delivery has a PARKED and a COMPLETE tap.' : 'No deliveries.');
  const splitOf = (k) => done.map((s) => s.split && s.split[k]).filter((v) => v !== null && v !== undefined && v >= 0 && v <= 240);
  const sb = splitOf('before_unload'), su = splitOf('unload_and_stack'), sa = splitOf('after_stack');
  f.stop_split = su.length
    ? known_(median(su), 'unloading + stacking ' + median(su) + ' min', { before_unload: sb.length ? median(sb) : null,
      unload_and_stack: median(su), after_stack: sa.length ? median(sa) : null, n: su.length,
      note: 'PARKED -> START UNLOAD -> STACKED -> COMPLETE taps on his phone (medians).' })
    : unknownFig(deliveries ? 'No delivery has both a START UNLOAD and a STACKED tap yet.' : 'No deliveries.');
  const okLoads = loads.filter((l) => l.minutes_ok);
  const loadMin = okLoads.reduce((n, l) => n + l.minutes, 0), loadJe = okLoads.reduce((n, l) => n + l.je, 0);
  f.loading_minutes_per_je = okLoads.length ? known_(r1(loadMin / loadJe), r1(loadMin / loadJe) + ' min/JE', { n: okLoads.length,
      note: 'Who helped load is not recorded.' })
    : unknownFig(loads.length ? 'No load has both a LOAD STARTED and a LOAD CONFIRMED tap with a known size.' : 'No barn load taps recorded.');
  const drives = done.filter((s) => s.drive_ok).map((s) => s.drive_minutes);
  f.drive_minutes = drives.length ? known_(median(drives), median(drives) + ' min', { average: mean(drives), n: drives.length })
    : unknownFig(deliveries ? 'No delivery has a STARTED DRIVING tap before its arrival.' : 'No deliveries.');

  /* On time */
  const judged = done.filter((s) => s.timing && s.timing.judged);
  const onTime = judged.filter((s) => s.timing.on_time).length;
  const notJudged = done.length - judged.length;
  const whyNot = {};
  for (const s of done) if (s.timing && !s.timing.judged) whyNot[s.timing.why] = (whyNot[s.timing.why] || 0) + 1;
  f.on_time_pct = judged.length ? known_(Math.round((onTime / judged.length) * 100), pct(onTime / judged.length), { on_time: onTime,
      judged: judged.length, early: judged.filter((s) => s.timing.early).length, late: judged.filter((s) => s.timing.late).length,
      by_range: judged.filter((s) => s.timing.basis === 'NIGHT_BEFORE_RANGE').length, not_judged: notJudged, not_judged_why: whyNot })
    : unknownFig(deliveries ? 'No delivery has both an arrival tap and a promised time (' + Object.entries(whyNot).map(([k, v]) => v + ' ' + k).join(', ') + ').' : 'No deliveries.');
  raw.on_time = judged.length ? onTime / judged.length : null;

  /* Problems */
  const unfinished = stops.filter((s) => s.unfinished).length;
  const undocumented = done.filter((s) => s.undocumented).length;
  f.unfinished = known_(unfinished, String(unfinished));
  f.undocumented = known_(undocumented, String(undocumented), { off_app: done.filter((s) => !s.completed_in_app).length,
    no_arrival_tap: done.filter((s) => s.no_arrival_tap).length });
  const unpaid = done.filter((s) => s.pay_unpaid).length, missing = done.filter((s) => s.pay_method_missing).length,
    short = done.filter((s) => s.pay_short).length;
  const payProblems = unpaid + missing + short;
  f.payment_problems = known_(payProblems, String(payProblems), { unpaid, method_missing: missing, short });
  const counts = loads.filter((l) => l.counted !== null && l.target);
  const offs = counts.map((l) => Math.abs(l.counted - l.target) / l.target);
  const doorFlags = done.filter((s) => s.count_deviation).length;
  const offPct = counts.length ? r1((offs.reduce((a, b) => a + b, 0) / offs.length) * 100) : null;
  f.count_variance = counts.length ? known_(offPct, offPct + '% off', { n: counts.length,
      over_10pct: offs.filter((x) => x > 0.1).length, door_flags: doorFlags })
    : (doorFlags ? known_(null, doorFlags + ' door flag(s)', { n: 0, door_flags: doorFlags }) :
      unknownFig('No barn COUNT load with a target, and no custom count flagged at the door.'));
  const reviews = done.reduce((n, s) => n + s.reviews, 0), five = done.reduce((n, s) => n + s.five_star, 0);
  f.reviews_per_delivery = !reviewsKnown ? unknownFig('No reviews dated in these days have reached HSF (reviews arrive when they are pasted on the day close-out).')
    : deliveries ? known_(r1((reviews / deliveries) * 100) / 100, reviews + ' / ' + deliveries, { reviews, five_star: five,
      undated: done.reduce((n, s) => n + s.reviews_undated, 0), older_than_delivery: done.reduce((n, s) => n + s.reviews_older, 0) })
    : unknownFig('No deliveries.');
  raw.reviews_per_delivery = deliveries && reviewsKnown ? reviews / deliveries : null;
  const issues = done.reduce((n, s) => n + s.customer_issues, 0);
  f.customer_issues = known_(issues, String(issues));

  /* Reliability */
  const yesDays = avail.filter((h) => h.said_yes);
  const drops = yesDays.filter((h) => h.dropped), late = drops.filter((h) => h.late_drop);
  f.reliability = yesDays.length || noShows.length
    ? known_(yesDays.length ? Math.round(((yesDays.length - drops.length - noShows.length) / yesDays.length) * 100) : null,
      yesDays.length ? pct(Math.max(0, yesDays.length - drops.length - noShows.length) / yesDays.length) + ' kept' : noShows.length + ' possible no-show(s)',
      { said_yes: yesDays.length, dropped: drops.length, late_drops: late.length, possible_no_shows: noShows.length,
        dropped_days: drops.map((h) => h.date), no_show_days: noShows.map((n) => n.date),
        note: 'From the availability audit trail; a change made before the app recorded who said what is not visible.' })
    : unknownFig('No YES on record for this window.');

  raw.problems = unfinished + undocumented + payProblems + issues + drops.length + noShows.length;
  raw.problems_per_delivery = deliveries ? raw.problems / deliveries : null;
  f.problems_per_delivery = deliveries ? known_(r1((raw.problems / deliveries) * 100) / 100, raw.problems + ' / ' + deliveries)
    : unknownFig('No deliveries.');

  card.figures = f;
  card.raw = raw;
  card.headline = ['profit_per_hour', 'on_time_pct', 'reviews_per_delivery', 'deliveries'];
  return card;
}
const known_ = known;

/* The places, and the overall rank, by the formula above. */
export function rankDrivers(drivers) {
  const eligible = drivers.filter((d) => d.raw.deliveries >= RANK_MIN_DELIVERIES);
  const measures = [
    { key: 'profit_per_hour', weight: 2, better: 'HIGH', get: (d) => d.raw.profit_per_hour },
    { key: 'on_time_pct', weight: 1, better: 'HIGH', get: (d) => d.raw.on_time },
    { key: 'reviews_per_delivery', weight: 1, better: 'HIGH', get: (d) => d.raw.reviews_per_delivery },
    { key: 'problems_per_delivery', weight: 1, better: 'LOW', get: (d) => d.raw.problems_per_delivery }
  ];
  for (const d of drivers) d.places = {};
  for (const m of measures) {
    const have = eligible.filter((d) => m.get(d) !== null && m.get(d) !== undefined);
    for (const d of have) {
      const v = m.get(d);
      d.places[m.key] = 1 + have.filter((o) => (m.better === 'HIGH' ? m.get(o) > v + 1e-9 : m.get(o) < v - 1e-9)).length;
    }
  }
  for (const d of drivers) {
    if (d.raw.deliveries < RANK_MIN_DELIVERIES) {
      d.score = null; d.rank = null;
      d.rank_words = 'Not ranked: ' + d.raw.deliveries + ' of the ' + RANK_MIN_DELIVERIES + ' deliveries needed.';
      continue;
    }
    let w = 0, s = 0;
    for (const m of measures) if (d.places[m.key]) { w += m.weight; s += m.weight * d.places[m.key]; }
    d.score = w ? Math.round((s / w) * 100) / 100 : null;
    d.rank_words = d.score === null ? 'Not ranked: every measure is UNKNOWN.'
      : 'Average place ' + d.score + ' (' + measures.filter((m) => d.places[m.key]).map((m) => m.key.replace(/_/g, ' ') + ' ' + d.places[m.key] + (m.weight > 1 ? ' x' + m.weight : '')).join(', ') + ')';
  }
  drivers.sort((a, b) => {
    if (a.score === null && b.score === null) return b.raw.deliveries - a.raw.deliveries || String(a.driver_name).localeCompare(String(b.driver_name));
    if (a.score === null) return 1;
    if (b.score === null) return -1;
    return a.score - b.score || b.raw.deliveries - a.raw.deliveries;
  });
  let place = 0;
  for (const d of drivers) if (d.score !== null) d.rank = ++place;
  return drivers;
}

/* ------------------------------------------------------------------ PROFIT BY DAY */
function daysAnswer({ dd, driverName }, from, to) {
  const byDate = new Map();
  for (const d of dd.values()) {
    if (d.date < from || d.date > to) continue;
    if (!byDate.has(d.date)) byDate.set(d.date, []);
    byDate.get(d.date).push(d);
  }
  return [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([date, list]) => {
    const deliveries = list.reduce((n, d) => n + d.deliveries, 0);
    const revenue = list.reduce((n, d) => n + d.revenue_cents, 0);
    const je = r2(list.reduce((n, d) => n + d.je, 0));
    const jeUnknown = list.reduce((n, d) => n + d.je_unknown, 0);
    const wood = Math.round(je * WOOD_CENTS_PER_JE);
    const fees = list.reduce((n, d) => n + d.fee_cents, 0);
    const incentives = list.reduce((n, d) => n + d.review_bonus_cents + d.referral_cents, 0);
    const working = list.filter((d) => d.deliveries > 0 || d.has_pay_line || d.work_only);
    const missing = working.filter((d) => d.labor_cents === null);
    const labor = working.reduce((n, d) => n + (d.labor_cents || 0), 0);
    const who = (d) => (String(driverName.get(d.driver_id) || 'A driver').replace(/^ZZ\s+/i, '').split(/\s+/)[0]);
    const row = { date, deliveries, je, drivers: working.map(who),
      revenue: known(revenue, money(revenue)), fees_kept: known(fees, money(fees)),
      wood_estimate: known(wood, money(wood), { estimate: true }), incentives: known(incentives, money(incentives)) };
    row.labor = missing.length ? unknownFig('Paid hours unknown for ' + missing.map((d) => who(d) + ' (' + d.hours_why + ')').join('; '),
      { partial_cents: labor }) : known(labor, money(labor));
    if (missing.length) {
      row.profit = unknownFig('Labor is not known for ' + missing.map(who).join(', ') + '.');
      row.margin = unknownFig('Labor is not known.');
    } else if (jeUnknown) {
      row.profit = unknownFig(jeUnknown + ' delivery(ies) have no known size, so wood cannot be estimated.');
      row.margin = unknownFig('Wood cannot be estimated.');
    } else {
      const p = revenue - wood - labor - incentives;
      row.profit = known(p, money(p), { estimate: true });
      row.margin = revenue > 0 ? known(Math.round((p / revenue) * 100), pct(p / revenue), { estimate: true }) : unknownFig('No revenue that day.');
    }
    return row;
  });
}
