/* THE DRIVER SCORECARD: WHO TO USE FIRST (driver-scorecard-1, Operator 5.0H.158.0; owner 2026-11-01).
 *
 * The owner wants one always-current page that compares the drivers on speed, reviews, reliability / logistics fit and
 * economics, so he knows who to use first and who might not be worth the seat. It re-evaluates itself: nothing is stored,
 * every number is computed on the request from what HSF already records, so a new delivery, review or answer moves the card
 * the next time the page opens.
 *
 * THE DEFINITIONS ARE THE ONE-TIME PRODUCTION ANALYSIS'S (~/Downloads/HSF_DRIVER_SCORECARD_2026-11-01.md, section 5), so
 * the page and that report read the same numbers the same way. In short:
 *
 *   CLEAN ON-SITE TIME   first PARKED to last COMPLETE, both on the delivery's own ET day, and between 3 + 15 x JE and
 *                        90 + 90 x JE minutes. Anything else is not a time (tapped together, closed later, left open).
 *   SPEED (scored)       actual / planned on site (median over clean stops; planned = the planner's service model in the
 *                        stop's standards); on-site minutes per JE (median over clean stops of 0.3 JE or more); JE per paid
 *                        hour (JE on days with known hours / those hours). BARN LOADING per JE (first LOAD_STARTED to
 *                        LOAD_CONFIRMED; believable only at 3-120 min and 5-90 min/JE) is scored only when 5 or more of
 *                        his loads are believable. Production on 11/1 had 9 believable loads in all, so it is shown, LOW.
 *   REVIEWS (scored)     review rate on MATURE customers (delivered at least 4 days ago): customers with a matched review /
 *                        those customers. A review with no rating counts as five stars (every HSF Google review is). The
 *                        five-star rate is shown, not scored (it is the same number). Pending = NEEDS_REVIEW matches that
 *                        already name him, shown beside it.
 *   RELIABILITY (scored) YES rate (YES / asked, where asked = an availability row of YES, NO, MAYBE or PENDING, the two seed
 *                        dates left out); clean recording (done stops with a clean on-site time and no late close-out /
 *                        every stop on his past routes, an open past stop counting as a failure); on time (arrival no later
 *                        than the end of the window the customer was told the night before, else the promised window; early
 *                        is not late).
 *   ECONOMICS (scored)   contribution per paid hour on days with known hours: (revenue - $88 x JE - pay - $5 x five-star
 *                        reviews) / hours. Pay hours are the pay rule's (told barn time to official end), falling back to the
 *                        barn-arrival tap, then the departure; which clock each day used is LABELLED (hours_basis).
 *   SHOWN, NOT SCORED    answer rate (a group text nobody answered leaves no row, so it reads high), kept YES, route not
 *                        downloaded, revenue per paid hour, pay per JE, truck capacity, weekday YES, start and end limits,
 *                        phone alerts, referrals, revenue, pay cost.
 *
 * SCORING. Each scored measure is min-max normalised to 0-100 across the COHORT: the active drivers (not out) with 5 or more
 * done stops in the window; lower-is-better measures are inverted; a measure with no spread scores 50. A measure resting on
 * fewer than MIN_EVIDENCE (5) samples is LOW EVIDENCE: shown with its number, never scored. Category = the mean of its
 * scored measures; composite = the weighted mean over the categories that have a score (coverage = the share of the weight
 * that had evidence). Default weights: speed 25, reviews 25, reliability 30, economics 20; the owner's are in
 * operator_settings key `scorecard`.
 *
 * TIERS (the analysis's rules; a composite is relative, a tier is a judgement):
 *   DEVELOP    fewer than 3 days or fewer than 5 done stops. Never anything harsher on that little evidence.
 *   WATCH      a specific problem seen in enough samples: on site >= 1.40 x plan on 8+ clean stops; 2+ stops not closed on
 *              the day (closed on a later day, a late close-out, or a past stop still open); or an unresolved customer
 *              complaint (a make-good OPEN or SCHEDULED on his delivery). Always says what would settle it, and to keep using
 *              him while it settles. Nothing here ever says "cut".
 *   USE        established, with a flag too small for WATCH (>= 1.40 x plan on 5-7 stops, a possible no-show, 2+ late drops).
 *   USE FIRST  established, with no flag.
 * Inactive drivers and drivers who are OUT (crew-week's rule: NO on every weekend day for the next three weeks, no YES and no
 * route; Colby's injury rows say so) are shown greyed and never ranked or tiered.
 *
 * A SUGGESTION ONLY. plannerPreference / planner_hint / suggested_crew order drivers for a person's crew decision. The
 * planner's hard rules (a driver's stated start and end, referral pins, one worker per order, truck capacity) always win.
 */
import { driverFacts, seasonStart, WOOD_CENTS_PER_JE } from './driver-stats.mjs';
import { businessToday, businessDayOf, addDays, dayOfWeek } from './business-date.mjs';
import { windowOfRow } from './availability-state.mjs';
import { allTrucksByDriver, planningCapacityOf, describeTruck } from './trucks.mjs';
import { barnDays, barnSummary, barnSummaryWords, gapReasonWords, BARN_GRACE_MIN, LATE_FLAG_MIN, LATE_FLAG_DAYS } from './barn-on-time.mjs';

/* ------------------------------------------------------------------ CONSTANTS (returned with every answer) */
export const MIN_EVIDENCE = 5;
export const ESTABLISHED = Object.freeze({ days: 3, stops: 5 });
export const MATURE_DAYS = 4;
export const REVIEW_BONUS_CENTS = 500;
export const WATCH_PLAN_RATIO = 1.4;
export const WATCH_PLAN_STOPS = 8;
export const LOAD_BELIEVABLE = Object.freeze({ min: 3, max: 120, per_je_min: 5, per_je_max: 90 });
/* Availability rows written as seeds, not asks (production analysis 11/1): PENDING on these dates is left out. */
export const SEED_ASK_DATES = Object.freeze(['2026-08-15', '2027-09-16']);
export const WINDOW_KEYS = Object.freeze(['season', '90d', '30d']);
export const DEFAULT_WEIGHTS = Object.freeze({ speed: 25, reviews: 25, reliability: 30, economics: 20 });
export const CATEGORIES = Object.freeze(['speed', 'reviews', 'reliability', 'economics']);
export const CATEGORY_WORDS = Object.freeze({ speed: 'Speed', reviews: 'Reviews', reliability: 'Reliability', economics: 'Economics' });
export const TIERS = Object.freeze({ USE_FIRST: 'USE FIRST', USE: 'USE', DEVELOP: 'DEVELOP', WATCH: 'WATCH' });
const OUT_HORIZON_DAYS = 21;
const SUGGEST_AHEAD_DAYS = 14;

/* Every measure: its category, which way is better, what one sample is, and whether it can be scored. */
export const METRICS = Object.freeze({
  actual_vs_planned:   { category: 'speed', label: 'On site vs plan', better: 'LOW', unit: 'stops', scored: true,
    basis: 'Median of clean driveway minutes / the minutes the planner allowed. 1.00x is exactly the plan.' },
  onsite_min_per_je:   { category: 'speed', label: 'On site per Junior', better: 'LOW', unit: 'stops', scored: true,
    basis: 'Median clean PARKED-to-COMPLETE minutes per Junior-equivalent, stops of 0.3 JE or more.' },
  je_per_paid_hour:    { category: 'speed', label: 'Juniors per paid hour', better: 'HIGH', unit: 'stops', scored: true,
    basis: 'JE delivered on the days his paid hours are known, per paid hour.' },
  barn_min_per_je:     { category: 'speed', label: 'Barn loading per Junior', better: 'LOW', unit: 'believable loads', scored: true,
    basis: 'LOAD STARTED to LOAD CONFIRMED per JE, believable loads only (3-120 min, 5-90 min/JE). Who helped is not recorded.' },
  review_rate:         { category: 'reviews', label: 'Customers who reviewed', better: 'HIGH', unit: 'customers', scored: true,
    basis: 'Customers delivered at least ' + MATURE_DAYS + ' days ago with a matched review. A review with no rating is five stars.' },
  five_star_rate:      { category: 'reviews', label: 'Five-star reviews', better: 'HIGH', unit: 'customers', scored: false,
    basis: 'The same customers, five-star reviews only (every HSF review so far is five stars).' },
  yes_rate:            { category: 'reliability', label: 'Said YES when asked', better: 'HIGH', unit: 'asks', scored: true,
    basis: 'YES / days with an availability answer or open ask on file.' },
  clean_recording:     { category: 'reliability', label: 'Stops recorded cleanly', better: 'HIGH', unit: 'stops', scored: true,
    basis: 'Stops with a believable PARKED and COMPLETE on the day and no late close-out / every stop on his past routes.' },
  on_time:             { category: 'reliability', label: 'On time for the window', better: 'HIGH', unit: 'stops', scored: true,
    basis: 'Arrived no later than the end of the window told the night before, else the promised window. Early is not late.' },
  /* on-time-1 (owner 2026-11-06): "force them to do better". The told barn time against his first barn tap; a day with no
     barn tap is not judged (never late from a missing record). */
  barn_on_time:        { category: 'reliability', label: 'On time at the barn', better: 'HIGH', unit: 'days', scored: true,
    basis: 'Days his first barn tap (the moisture meter, or loading load 1) was no more than ' + BARN_GRACE_MIN + ' min after the ' +
      'barn time he was told / days with both. A day with no barn tap is not counted either way.' },
  response_rate:       { category: 'reliability', label: 'Answered when asked', better: 'HIGH', unit: 'asks', scored: false,
    basis: 'A group text nobody answered leaves no row, so this reads high. Shown, not scored.' },
  kept_word:           { category: 'reliability', label: 'Kept his YES', better: 'HIGH', unit: 'YES days', scored: false,
    basis: 'YES days not later changed to NO and not a possible no-show.' },
  not_downloaded_rate: { category: 'reliability', label: 'Route not downloaded', better: 'LOW', unit: 'route days', scored: false,
    basis: 'Past route days on which his phone never downloaded the route.' },
  contribution_per_paid_hour: { category: 'economics', label: 'Profit per paid hour (est.)', better: 'HIGH', unit: 'stops', scored: true,
    basis: 'Revenue - $88 wood per JE - pay - $5 per five-star review, per paid hour, on days with known hours. Not true profit: ' +
      'truck miles, fuel and the owners’ own time are not in the app.' },
  revenue_per_paid_hour: { category: 'economics', label: 'Revenue per paid hour', better: 'HIGH', unit: 'stops', scored: false,
    basis: 'Revenue on the days his paid hours are known, per paid hour.' },
  cost_per_je:         { category: 'economics', label: 'Pay per Junior', better: 'LOW', unit: 'stops', scored: false,
    basis: 'Pay ($16/hr from the told barn time, else the barn arrival, to the official end, plus $5 per five-star review) per JE.' }
});

export const INFO_LABELS = Object.freeze({
  days_worked: 'Days worked', deliveries: 'Deliveries', je_delivered: 'Juniors delivered', review_count: 'Reviews',
  pending_reviews: 'Reviews waiting for a match', referrals: 'Referrals', weekday_yes: 'Weekday availability',
  limits: 'Start and end limits', truck_capacity: 'Truck capacity', alerts: 'Phone alerts', revenue: 'Revenue delivered',
  pay_cost: 'Pay cost', paid_hours: 'Paid hours', not_closed_on_day: 'Stops not closed on the day', complaints: 'Open complaints',
  barn_30d: 'At the barn, last 30 days', gap_reasons: 'Why drives ran long (he said)'
});
const START_WORDS = { TOLD_BARN_TIME: 'told barn time', BARN_ARRIVAL: 'barn arrival tap', ROUTE_DEPARTURE: 'departure tap' };

/* ------------------------------------------------------------------ SMALL HELPERS */
const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;
const pct = (x) => Math.round(x * 100) + '%';
const money = (c) => {
  const v = Math.round(Number(c) || 0);
  return (v < 0 ? '-$' : '$') + (Math.abs(v) / 100).toFixed(Math.abs(v) % 100 ? 2 : 0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
};
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const medianLow = (xs) => { if (!xs.length) return null; const s = [...xs].sort(); return s[Math.floor((s.length - 1) / 2)]; };
const ms = (x) => { const t = Date.parse(String(x || '')); return Number.isFinite(t) ? t : null; };
const clock = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m) return String(hhmm || '');
  const h = Number(m[1]); return (h % 12 === 0 ? 12 : h % 12) + ':' + m[2] + ' ' + (h >= 12 ? 'PM' : 'AM');
};
const isWeekday = (date) => { const i = dayOfWeek(date); return i !== null && i >= 1 && i <= 5; };
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

/* A measure as the screen shows it, before normalising. n is the evidence, in `unit`. */
export function rawMetric(key, value, display, n, extra = {}) {
  const s = METRICS[key];
  const unknown = value === null || value === undefined;
  return { key, label: s.label, category: s.category, better: s.better, unit: s.unit, value: unknown ? null : value,
    display: unknown ? 'UNKNOWN' : display, n: n || 0, unknown, low_evidence: !unknown && (n || 0) < MIN_EVIDENCE,
    scorable: s.scored, scored: false, score: null, ...extra };
}

/* THE CLEAN ON-SITE TIME OF ONE DONE STOP (analysis section 5), or null with why. */
export function cleanOnsite(stop) {
  const je = Number(stop.je) || 0;
  if (!stop.parked_at || !stop.complete_last_at) return { ok: false, why: 'NO_PARKED_OR_COMPLETE' };
  if (businessDayOf(stop.parked_at) !== stop.date || businessDayOf(stop.complete_last_at) !== stop.date) return { ok: false, why: 'CLOSED_ON_LATER_DAY' };
  const m = (ms(stop.complete_last_at) - ms(stop.parked_at)) / 60000;
  if (!(je > 0)) return { ok: false, why: 'NO_SIZE' };
  if (m < 3 + 15 * je) return { ok: false, why: 'TOO_SHORT', minutes: r1(m) };
  if (m > 90 + 90 * je) return { ok: false, why: 'LIKELY_LEFT_OPEN', minutes: r1(m) };
  return { ok: true, minutes: r1(m) };
}

/* ------------------------------------------------------------------ WEIGHTS (operator_settings key `scorecard`) */
export function cleanWeights(v) {
  const out = { ...DEFAULT_WEIGHTS };
  if (!v || typeof v !== 'object') return out;
  for (const k of CATEGORIES) {
    const n = Number(v[k]);
    if (Number.isInteger(n) && n >= 0 && n <= 100) out[k] = n;
  }
  return CATEGORIES.some((k) => out[k] > 0) ? out : { ...DEFAULT_WEIGHTS };
}
export function weightProblem(k, v) {
  if (!CATEGORIES.includes(k)) return 'Unknown weight: ' + k;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 100) return k + ' must be a whole number from 0 to 100';
  return null;
}
export async function readWeights(db) {
  const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = 'scorecard'`).first().catch(() => null);
  let v = null;
  try { v = row && row.value_json ? JSON.parse(row.value_json) : null; } catch { v = null; }
  return { weights: cleanWeights(v), saved: !!v };
}

/* ------------------------------------------------------------------ WINDOWS */
export function scorecardWindow(key, today) {
  const k = WINDOW_KEYS.includes(key) ? key : 'season';
  if (k === '30d') return { key: k, label: 'Last 30 days', from: addDays(today, -29), to: today };
  if (k === '90d') return { key: k, label: 'Last 90 days', from: addDays(today, -89), to: today };
  return { key: 'season', label: 'This season (since ' + seasonStart(today) + ')', from: seasonStart(today), to: today };
}

/* ------------------------------------------------------------------ EXTRA READS (what driverFacts did not need) */
const rows = (p) => p.then((r) => r.results || []).catch(() => []);
async function readExtras(db, from, to) {
  const [drivers, asks, downloads, alerts, pending, lateCloseouts, complaints, anyReview] = await Promise.all([
    rows(db.prepare(`SELECT id, display_name, active, role FROM drivers
                      WHERE practice_session_id IS NULL AND (role IS NULL OR role IN ('DRIVER', 'BOTH'))`).all()),
    rows(db.prepare(`SELECT driver_id, delivery_date, response, requested_start, estimated_end, end_is_hard, end_basis, note,
                            second_start, second_end FROM driver_availability WHERE delivery_date BETWEEN ? AND ?`).bind(from, to).all()),
    rows(db.prepare(`SELECT DISTINCT d.route_id FROM route_downloads d JOIN routes r ON r.id = d.route_id
                      WHERE r.route_date BETWEEN ? AND ?`).bind(from, to).all()),
    rows(db.prepare(`SELECT driver_id, COUNT(*) AS n FROM driver_push_subscriptions WHERE active = 1 GROUP BY driver_id`).all()),
    rows(db.prepare(`SELECT DISTINCT m.driver_id, m.order_id FROM review_matches m
                      JOIN route_stops s ON s.order_id = m.order_id JOIN routes r ON r.id = s.route_id
                     WHERE UPPER(COALESCE(m.status, '')) = 'NEEDS_REVIEW' AND m.driver_id IS NOT NULL AND r.driver_id = m.driver_id
                       AND r.route_date BETWEEN ? AND ?`).bind(from, to).all()),
    rows(db.prepare(`SELECT DISTINCT route_stop_id FROM late_closeouts WHERE business_date BETWEEN ? AND ?`).bind(from, to).all()),
    rows(db.prepare(`SELECT id, original_order_id, original_date, status, reason FROM service_recovery
                      WHERE original_order_id IS NOT NULL AND status IN ('OPEN', 'SCHEDULED')
                        AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'`).all()),
    db.prepare(`SELECT 1 AS x FROM review_events LIMIT 1`).first().catch(() => null)
  ]);
  return { drivers, asks, downloads: new Set(downloads.map((r) => r.route_id)), alerts: new Map(alerts.map((r) => [r.driver_id, Number(r.n) || 0])),
    pending, lateStops: new Set(lateCloseouts.map((r) => r.route_stop_id)), complaints, reviewsKnown: !!anyReview };
}

/* OUT (crew-week's rule): NO on every weekend day from tomorrow through three weeks out, no YES and no route in that time. */
async function readOut(db, today, drivers) {
  const start = addDays(today, 1), end = addDays(today, OUT_HORIZON_DAYS);
  const [answers, routes] = await Promise.all([
    rows(db.prepare(`SELECT driver_id, delivery_date, response, note FROM driver_availability WHERE delivery_date BETWEEN ? AND ?
                      ORDER BY delivery_date ASC`).bind(start, end).all()),
    rows(db.prepare(`SELECT DISTINCT driver_id FROM routes WHERE route_date BETWEEN ? AND ? AND status IN ('APPROVED', 'DRAFT')
                      AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION' AND practice_session_id IS NULL`).bind(start, end).all())
  ]);
  const weekend = [];
  for (let d = start; d <= end; d = addDays(d, 1)) { const i = dayOfWeek(d); if (i === 0 || i === 6) weekend.push(d); }
  const onRoute = new Set(routes.map((r) => r.driver_id));
  const out = new Map();
  for (const d of drivers) {
    if (Number(d.active) !== 1) { out.set(d.id, { kind: 'INACTIVE', why: 'Not active on the roster.' }); continue; }
    const mine = answers.filter((a) => a.driver_id === d.id);
    const no = mine.filter((a) => String(a.response).toUpperCase() === 'NO');
    const noDays = new Set(no.map((a) => a.delivery_date));
    const yes = mine.some((a) => String(a.response).toUpperCase() === 'YES') || onRoute.has(d.id);
    if (!yes && weekend.length && weekend.every((x) => noDays.has(x))) {
      const note = [...no].reverse().map((a) => String(a.note || '').trim()).find(Boolean) || null;
      out.set(d.id, { kind: 'OUT', why: note ? 'Out: ' + note : 'Out: said NO to every weekend day for the next three weeks.' });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ ONE DRIVER'S MEASURES (pure) */
export function driverMeasures({ id, name, stops, loads, days, avail, noShows, routes, reviewsKnown = true, asks = [], downloads = new Set(),
  trucks = [], alertCount = 0, referrals = 0, pending = 0, lateStops = new Set(), complaints = [], today, barnDaysIn = [], barnDays30 = [] }) {
  const done = stops.filter((f) => f.complete);
  const deliveries = done.length;
  const dates = [...new Set(done.map((s) => s.date))];
  const M = {};
  const clean = new Map(done.map((s) => [s.stop_id, cleanOnsite(s)]));

  /* ---- SPEED ---- */
  const cleanStops = done.filter((s) => clean.get(s.stop_id).ok);
  const vsPlan = cleanStops.filter((s) => Number(s.planned_service_minutes) > 0).map((s) => clean.get(s.stop_id).minutes / s.planned_service_minutes);
  const ratio = median(vsPlan);
  M.actual_vs_planned = rawMetric('actual_vs_planned', ratio === null ? null : r2(ratio), ratio === null ? '' : r2(ratio).toFixed(2) + 'x',
    vsPlan.length, ratio === null ? { why: deliveries ? 'No stop has a clean PARKED-to-COMPLETE time and a planned time.' : 'No deliveries.' } : {});
  const perJe = cleanStops.filter((s) => s.je >= 0.3).map((s) => clean.get(s.stop_id).minutes / s.je);
  const pj = median(perJe);
  M.onsite_min_per_je = rawMetric('onsite_min_per_je', pj === null ? null : r1(pj), pj === null ? '' : r1(pj) + ' min', perJe.length,
    pj === null ? { why: deliveries ? 'No stop has a clean PARKED-to-COMPLETE time.' : 'No deliveries.' } : {});

  const believable = loads.filter((l) => l.minutes !== null && l.je > 0 && l.minutes >= LOAD_BELIEVABLE.min && l.minutes <= LOAD_BELIEVABLE.max &&
    l.minutes / l.je >= LOAD_BELIEVABLE.per_je_min && l.minutes / l.je <= LOAD_BELIEVABLE.per_je_max);
  const lMin = believable.reduce((n, l) => n + l.minutes, 0), lJe = believable.reduce((n, l) => n + l.je, 0);
  const barn = believable.length ? r1(lMin / lJe) : null;
  M.barn_min_per_je = rawMetric('barn_min_per_je', barn, barn === null ? '' : barn + ' min', believable.length,
    { loads_total: loads.length, why: barn === null ? (loads.length ? 'None of his ' + plural(loads.length, 'load') +
      ' has believable LOAD STARTED and LOAD CONFIRMED taps (tapped together, missing, or hours apart).' : 'No barn load taps.') : undefined,
    note: loads.length > believable.length ? (loads.length - believable.length) + ' more tapped, not believable. Who helped load is not recorded.'
      : 'Who helped load is not recorded.' });

  const known = days.filter((d) => d.minutes !== null && d.labor_cents !== null);
  const kHours = known.reduce((n, d) => n + d.minutes, 0) / 60;
  const knownDates = new Set(known.map((d) => d.date));
  const kStops = done.filter((s) => knownDates.has(s.date));
  const kJe = r2(kStops.reduce((n, s) => n + (s.je || 0), 0));
  const kJeUnknown = kStops.filter((s) => !s.je).length;
  const startCounts = {};
  for (const d of known) { const k = d.start_used || (d.work_only ? 'PAY_RECORD' : 'PAY_RECORD'); startCounts[k] = (startCounts[k] || 0) + 1; }
  const hoursBasis = Object.entries(startCounts).map(([k, v]) => (START_WORDS[k] || 'pay record') + ' ' + plural(v, 'day')).join(', ');
  const noHoursWhy = known.length ? (kJeUnknown ? kJeUnknown + ' stop(s) on those days have no known size.' : 'Paid hours are zero.')
    : 'No day in this window has known paid hours (a pay record, or a start tap or told barn time and an official end).';
  const jeh = known.length && kHours > 0 && !kJeUnknown ? r2(kJe / kHours) : null;
  M.je_per_paid_hour = rawMetric('je_per_paid_hour', jeh, jeh === null ? '' : jeh.toFixed(2) + ' JE/h', kStops.length,
    jeh === null ? { why: noHoursWhy } : { je: kJe, hours: r1(kHours), hours_basis: hoursBasis });

  /* ---- REVIEWS ---- */
  const matureBy = addDays(today, -MATURE_DAYS);
  const customers = new Map();
  for (const s of done) {
    const c = customers.get(s.order_id) || { reviews: 0, five: 0, mature: false };
    c.reviews += (s.reviews || 0) + (s.reviews_undated || 0);
    c.five += (s.five_star || 0) + (s.five_star_undated || 0);
    c.mature = c.mature || s.date <= matureBy;
    customers.set(s.order_id, c);
  }
  const mature = [...customers.values()].filter((c) => c.mature);
  const reviewed = mature.filter((c) => c.reviews > 0).length, fived = mature.filter((c) => c.five > 0).length;
  const pendingNote = pending ? ' (+' + pending + ' waiting for a match)' : '';
  const noReviews = !reviewsKnown ? { why: 'No reviews have reached HSF yet (they arrive when they are pasted or imported).' }
    : !mature.length ? { why: customers.size ? 'No customer was delivered at least ' + MATURE_DAYS + ' days ago yet.' : 'No deliveries.' } : null;
  M.review_rate = rawMetric('review_rate', noReviews ? null : r2(reviewed / mature.length),
    noReviews ? '' : pct(reviewed / mature.length) + ' (' + reviewed + ' of ' + mature.length + ')' + pendingNote, mature.length,
    noReviews || { reviewed, customers: mature.length, pending });
  M.five_star_rate = rawMetric('five_star_rate', noReviews ? null : r2(fived / mature.length),
    noReviews ? '' : pct(fived / mature.length) + ' (' + fived + ' of ' + mature.length + ')', mature.length, noReviews || {});
  const reviewCount = done.reduce((n, s) => n + (s.reviews || 0) + (s.reviews_undated || 0), 0);
  const fiveCount = done.reduce((n, s) => n + (s.five_star || 0) + (s.five_star_undated || 0), 0);

  /* ---- RELIABILITY ---- */
  const asked = asks.filter((r) => {
    const resp = String(r.response || '').toUpperCase();
    if (!['YES', 'NO', 'MAYBE', 'PENDING'].includes(resp)) return false;
    return !(resp === 'PENDING' && SEED_ASK_DATES.includes(r.delivery_date));
  });
  const yesN = asked.filter((r) => String(r.response).toUpperCase() === 'YES').length;
  const answered = asked.filter((r) => String(r.response).toUpperCase() !== 'PENDING').length;
  M.yes_rate = rawMetric('yes_rate', asked.length ? r2(yesN / asked.length) : null,
    asked.length ? pct(yesN / asked.length) + ' (' + yesN + ' of ' + asked.length + ')' : '', asked.length,
    asked.length ? {} : { why: 'No availability answer or open ask on file for this window.' });
  M.response_rate = rawMetric('response_rate', asked.length ? r2(answered / asked.length) : null,
    asked.length ? pct(answered / asked.length) + ' (' + answered + ' of ' + asked.length + ')' : '', asked.length,
    asked.length ? { note: METRICS.response_rate.basis } : { why: 'No availability answer or open ask on file for this window.' });

  const past = stops.filter((s) => s.date < today && String(s.status || '').toUpperCase() !== 'CANCELED');
  const recOk = past.filter((s) => s.complete && clean.get(s.stop_id) && clean.get(s.stop_id).ok && !lateStops.has(s.stop_id)).length;
  M.clean_recording = rawMetric('clean_recording', past.length ? r2(recOk / past.length) : null,
    past.length ? pct(recOk / past.length) + ' (' + recOk + ' of ' + past.length + ')' : '', past.length,
    past.length ? {} : { why: 'No past stops in this window.' });

  const judged = done.filter((s) => s.timing && s.timing.judged);
  const onTime = judged.filter((s) => s.timing.on_time || s.timing.early).length;
  M.on_time = rawMetric('on_time', judged.length ? r2(onTime / judged.length) : null,
    judged.length ? pct(onTime / judged.length) + ' (' + onTime + ' of ' + judged.length + ')' : '', judged.length,
    judged.length ? { late: judged.length - onTime } : { why: deliveries ? 'No delivery has both an arrival tap and a told or promised window.' : 'No deliveries.' });

  /* AT THE BARN ON TIME (on-time-1): this window's days scored; the last 30 days shown on the card. */
  const bs = barnSummary(barnDaysIn), b30 = barnSummary(barnDays30);
  M.barn_on_time = rawMetric('barn_on_time', bs.judged ? bs.rate : null,
    bs.judged ? pct(bs.rate) + ' (' + bs.on_time + ' of ' + bs.judged + ')' : '', bs.judged,
    bs.judged ? { avg_minutes_late: bs.avg_minutes_late, worst_minutes_late: bs.worst_minutes_late, late_days: bs.late_days,
      note: 'Average ' + bs.avg_minutes_late + ' min late' + (bs.no_tap_days ? '; ' + plural(bs.no_tap_days, 'day') + ' with no barn tap, not counted' : '') + '.' }
      : { why: bs.no_tap_days ? 'No day with both a told barn time and a barn tap (' + plural(bs.no_tap_days, 'day') + ' with no barn tap).'
        : 'No day in this window with a told barn time and a barn tap.' });

  const yesDays = avail.filter((h) => h.said_yes);
  const drops = yesDays.filter((h) => h.dropped), late = drops.filter((h) => h.late_drop);
  const kept = yesDays.length ? Math.max(0, yesDays.length - drops.length - noShows.length) : 0;
  M.kept_word = rawMetric('kept_word', yesDays.length ? r2(kept / yesDays.length) : null,
    yesDays.length ? pct(kept / yesDays.length) + ' (' + kept + ' of ' + yesDays.length + ')' : '', yesDays.length,
    yesDays.length ? { dropped: drops.length, late_drops: late.length, possible_no_shows: noShows.length } : { why: 'No YES on record for this window.' });

  const pastRoutes = routes.filter((r) => r.route_date < today);
  const notDl = pastRoutes.filter((r) => !downloads.has(r.id));
  M.not_downloaded_rate = rawMetric('not_downloaded_rate', pastRoutes.length ? r2(notDl.length / pastRoutes.length) : null,
    pastRoutes.length ? notDl.length + ' of ' + plural(pastRoutes.length, 'day') : '', pastRoutes.length,
    pastRoutes.length ? { days: notDl.map((r) => r.route_date) } : { why: 'No past route days in this window.' });

  /* ---- ECONOMICS ---- */
  const kRev = known.reduce((n, d) => n + d.revenue_cents, 0);
  const kLabor = known.reduce((n, d) => n + d.labor_cents, 0);
  const kFive = kStops.reduce((n, s) => n + (s.five_star || 0) + (s.five_star_undated || 0), 0);
  const payCost = kLabor + kFive * REVIEW_BONUS_CENTS;
  const contrib = known.length && kHours > 0 && !kJeUnknown ? Math.round((kRev - WOOD_CENTS_PER_JE * kJe - payCost) / kHours) : null;
  M.contribution_per_paid_hour = rawMetric('contribution_per_paid_hour', contrib, contrib === null ? '' : money(contrib) + '/h', kStops.length,
    contrib === null ? { why: noHoursWhy } : { estimate: true, hours_basis: hoursBasis });
  const rph = known.length && kHours > 0 ? Math.round(kRev / kHours) : null;
  M.revenue_per_paid_hour = rawMetric('revenue_per_paid_hour', rph, rph === null ? '' : money(rph) + '/h', kStops.length,
    rph === null ? { why: noHoursWhy } : { hours_basis: hoursBasis });
  const cpj = known.length && kJe > 0 && !kJeUnknown ? Math.round(payCost / kJe) : null;
  M.cost_per_je = rawMetric('cost_per_je', cpj, cpj === null ? '' : money(cpj) + '/JE', kStops.length, cpj === null ? { why: noHoursWhy } : {});

  /* ---- PROBLEMS THE TIER READS ---- */
  const closedLate = done.filter((s) => (s.complete_last_at && businessDayOf(s.complete_last_at) > s.date) || lateStops.has(s.stop_id));
  const leftOpen = stops.filter((s) => s.unfinished);
  const notClosed = closedLate.length + leftOpen.length;
  const myOrders = new Set(done.map((s) => s.order_id));
  const openComplaints = complaints.filter((c) => myOrders.has(c.original_order_id));

  /* ---- SHOWN, NOT SCORED ---- */
  const revenueAll = days.reduce((n, d) => n + d.revenue_cents, 0);
  const jeAll = r2(done.reduce((n, s) => n + (s.je || 0), 0));
  const weekdayAsked = asked.filter((a) => isWeekday(a.delivery_date));
  const weekdayYes = weekdayAsked.filter((a) => String(a.response).toUpperCase() === 'YES').length;
  const yesRows = asked.filter((r) => String(r.response).toUpperCase() === 'YES');
  const wins = yesRows.map((r) => windowOfRow(r)).filter(Boolean);
  const typStart = medianLow(yesRows.map((r) => r.requested_start).filter(Boolean));
  const typEnd = medianLow(yesRows.map((r) => r.estimated_end).filter(Boolean));
  const hardEnds = [...new Set(wins.filter((w) => w.end_is_hard && w.end).map((w) => w.end))].sort();
  const caps = (trucks || []).map((t) => ({ truck: describeTruck(t), je: planningCapacityOf(t), basis: t.capacity_evidence || null }));
  const bestCap = caps.filter((c) => c.je).sort((a, b) => b.je - a.je)[0] || null;
  const info = {
    days_worked: { value: dates.length, display: String(dates.length) },
    deliveries: { value: deliveries, display: String(deliveries) },
    je_delivered: { value: jeAll, display: jeAll + ' JE' },
    review_count: { value: reviewCount, display: String(reviewCount) + (fiveCount ? ' (' + fiveCount + ' five-star)' : ''), five_star: fiveCount },
    pending_reviews: { value: pending, display: String(pending), note: pending ? 'Possible matches naming him, waiting for you in Reviews.' : undefined },
    referrals: { value: referrals, display: String(referrals) },
    weekday_yes: { value: weekdayYes, display: weekdayAsked.length ? 'YES on ' + weekdayYes + ' of ' + weekdayAsked.length + ' weekdays asked'
      : 'Never asked about a weekday', asked: weekdayAsked.length },
    limits: { value: typStart || typEnd || null,
      display: !yesRows.length ? 'No YES on file in these days'
        : (typStart || typEnd ? 'Usually ' + (typStart ? 'from ' + clock(typStart) : '') + (typStart && typEnd ? ' ' : '') +
          (typEnd ? 'until ' + clock(typEnd) : '') : 'No hours given on ' + plural(yesRows.length, 'YES day')) +
          (hardEnds.length ? '; hard ends ' + hardEnds.map(clock).join(', ') : ''),
      typical_start: typStart, typical_end: typEnd, hard_ends: hardEnds, whole_day: wins.filter((w) => w.whole_day).length, yes_days: yesRows.length },
    truck_capacity: bestCap ? { value: bestCap.je, display: bestCap.je + ' JE (' + bestCap.truck + (bestCap.basis ? ', ' + String(bestCap.basis).toLowerCase() : '') + ')', trucks: caps }
      : { value: null, display: caps.length ? 'UNKNOWN: no measured truck, so no work' : 'No truck on file', unknown: true, trucks: caps },
    alerts: { value: alertCount > 0, display: alertCount > 0 ? 'On' : 'Off' },
    revenue: { value: revenueAll, display: money(revenueAll) },
    pay_cost: known.length ? { value: payCost, display: money(payCost), note: 'On the ' + plural(known.length, 'day') + ' his hours are known.' }
      : { value: null, display: 'UNKNOWN', unknown: true, why: noHoursWhy },
    paid_hours: known.length ? { value: r1(kHours), display: r1(kHours) + ' h', note: 'Hours from: ' + hoursBasis + '.', basis: startCounts }
      : { value: null, display: 'UNKNOWN', unknown: true, why: noHoursWhy },
    not_closed_on_day: { value: notClosed, display: String(notClosed), closed_later: closedLate.map((s) => s.date), left_open: leftOpen.map((s) => s.date) },
    complaints: { value: openComplaints.length, display: String(openComplaints.length),
      items: openComplaints.map((c) => ({ date: c.original_date, status: c.status, reason: c.reason || null })) },
    barn_30d: b30.judged ? { value: b30.rate, display: barnSummaryWords(b30), avg_minutes_late: b30.avg_minutes_late, judged: b30.judged,
        on_time: b30.on_time, late_days: b30.late_days, said_late_days: b30.said_late_days,
        note: b30.said_late_days ? 'Said he was running late on ' + plural(b30.said_late_days, 'day') + '.' : undefined }
      : { value: null, display: 'No barn day to judge yet', unknown: true,
        why: b30.no_tap_days ? plural(b30.no_tap_days, 'day') + ' with no barn tap: not counted.' : 'No route day with a told barn time in the last 30 days.' },
    gap_reasons: { value: bs.gap_count, display: bs.gap_count ? gapReasonWords(bs) : 'None asked',
      note: bs.gap_count ? 'Asked when a drive between two stops took 20+ min longer than planned.' : undefined, reasons: bs.gap_reasons }
  };

  const flags = [];
  if (noShows.length) flags.push(plural(noShows.length, 'possible no-show'));
  if (late.length >= 2) flags.push(late.length + ' late drops');
  if (bs.flag_days >= LATE_FLAG_DAYS) flags.push(bs.flag_days + ' barn arrivals ' + LATE_FLAG_MIN + '+ min late');
  const k = { id, name, M, info, deliveries, days: dates.length, flags, notClosed, openComplaints };
  return { driver_id: id, full_name: name, status: 'ACTIVE', status_why: null, metrics: M, info, deliveries, days_worked: dates.length,
    flags, _k: k };
}

/* ------------------------------------------------------------------ NORMALISE, COMPOSE, TIER (pure, over the whole page) */
export function scoreCohort(cards, weights = DEFAULT_WEIGHTS) {
  const w = cleanWeights(weights);
  const cohort = cards.filter((c) => c.status === 'ACTIVE' && c.deliveries >= MIN_EVIDENCE);
  const range = {};
  for (const key of Object.keys(METRICS)) {
    if (!METRICS[key].scored) continue;
    const vals = cohort.map((c) => c.metrics[key]).filter((m) => m && !m.unknown && !m.low_evidence).map((m) => m.value);
    range[key] = vals.length ? { min: Math.min(...vals), max: Math.max(...vals), n: vals.length } : null;
  }
  for (const c of cards) {
    const inCohort = cohort.includes(c);
    for (const m of Object.values(c.metrics)) {
      const rg = range[m.key];
      if (!inCohort || !m.scorable || m.unknown || m.low_evidence || !rg) { m.scored = false; m.score = null; continue; }
      const t = rg.max === rg.min ? 0.5 : (m.value - rg.min) / (rg.max - rg.min);
      m.score = r1((m.better === 'LOW' ? 1 - t : t) * 100);
      m.scored = true;
    }
    const categories = {};
    let wSum = 0, sSum = 0, wAll = 0;
    for (const cat of CATEGORIES) {
      const scored = Object.values(c.metrics).filter((m) => m.category === cat && m.scored);
      const score = scored.length ? r1(scored.reduce((n, m) => n + m.score, 0) / scored.length) : null;
      categories[cat] = { key: cat, label: CATEGORY_WORDS[cat], weight: w[cat], score, scored: scored.length,
        metrics: Object.keys(c.metrics).filter((k) => c.metrics[k].category === cat) };
      wAll += w[cat];
      if (score !== null && w[cat] > 0) { wSum += w[cat]; sSum += score * w[cat]; }
    }
    c.categories = categories;
    c.composite = c.status === 'ACTIVE' && wSum > 0 ? r1(sSum / wSum) : null;
    c.coverage_pct = c.status === 'ACTIVE' && wAll > 0 ? Math.round((wSum / wAll) * 100) : 0;
    if (c.status === 'ACTIVE') Object.assign(c, tierFor(c));
    c.key_numbers = [
      { key: 'onsite_min_per_je', label: 'On site / Junior', display: keyDisplay(c.metrics.onsite_min_per_je) },
      { key: 'on_time', label: 'On time', display: keyDisplay(c.metrics.on_time, (m) => pct(m.value)) },
      /* on-time-1: the last 30 days, always, beside the window's numbers. */
      { key: 'barn_30d', label: 'Barn on time (30 d)', display: barnKeyDisplay(c.info && c.info.barn_30d) },
      { key: 'contribution_per_paid_hour', label: 'Profit / paid hr (est.)', display: keyDisplay(c.metrics.contribution_per_paid_hour) }
    ];
  }
  return { cohort: cohort.map((c) => c.driver_id), ranges: range, weights: w };
}
const barnKeyDisplay = (f) => (!f || f.value === null || f.value === undefined ? 'Unknown'
  : pct(f.value) + ', avg ' + f.avg_minutes_late + ' min late');
const keyDisplay = (m, f) => (!m || m.unknown ? 'Unknown' : (f ? f(m) : m.display) + (m.low_evidence ? ' (low evidence)' : ''));

/* THE TIER AND ITS ONE-LINE WHY, with the evidence numbers. */
export function tierFor(card) {
  const M = card.metrics;
  const k = card._k || { notClosed: 0, openComplaints: [] };
  const lc = (m) => m.label.charAt(0).toLowerCase() + m.label.slice(1);
  const ev = (m) => m.display + (/\d+ of \d+/.test(m.display) ? '' : ' (' + m.n + ' ' + m.unit + ')');
  const scored = Object.values(M).filter((m) => m.scored);
  const best = [...scored].sort((a, b) => b.score - a.score).slice(0, 2).map((m) => lc(m) + ' ' + ev(m)).join(', ');
  const score = card.composite === null ? 'no score yet' : card.composite + '/100 (' + card.coverage_pct + '% of the weight has evidence)';
  const work = plural(card.days_worked, 'day') + ', ' + plural(card.deliveries, 'stop');

  if (card.days_worked < ESTABLISHED.days || card.deliveries < ESTABLISHED.stops) {
    const moreDays = Math.max(ESTABLISHED.days - card.days_worked, 0), moreStops = Math.max(ESTABLISHED.stops - card.deliveries, 0);
    return { tier: TIERS.DEVELOP, why: 'DEVELOP: ' + work + ' so far; ' + score + (best ? '; best ' + best : '') + '.',
      settle: 'What would settle it: ' + [moreDays ? plural(moreDays, 'more day') : null, moreStops ? plural(moreStops, 'more stop') : null]
        .filter(Boolean).join(' and ') + ' tapped through in the app (PARKED and COMPLETE at the door).' };
  }
  const ratio = M.actual_vs_planned;
  const problems = [], settle = [];
  if (ratio && !ratio.unknown && ratio.value >= WATCH_PLAN_RATIO && ratio.n >= WATCH_PLAN_STOPS) {
    problems.push('on site ' + ratio.display + ' plan on ' + plural(ratio.n, 'clean stop'));
    settle.push('10 more clean PARKED-to-COMPLETE stops, to see whether he stays above ' + WATCH_PLAN_RATIO.toFixed(2) + 'x plan');
  }
  if (k.notClosed >= 2) {
    problems.push(k.notClosed + ' stops not closed on the day');
    settle.push('his next 5 stops closed at the door');
  }
  if (k.openComplaints.length) {
    problems.push(plural(k.openComplaints.length, 'open customer complaint') + ' (' + k.openComplaints.map((c) => c.original_date).join(', ') + ')');
    settle.push('a decision on the open complaint');
  }
  if (problems.length) {
    return { tier: TIERS.WATCH, why: 'WATCH: ' + problems.join('; ') + '. ' + work + ', ' + score + '.',
      settle: 'What would settle it: ' + settle.join('; ') + '. Keep using him while it settles: a missed tap reads the same as a slow stop.' };
  }
  const small = [...card.flags];
  if (ratio && !ratio.unknown && !ratio.low_evidence && ratio.value >= WATCH_PLAN_RATIO) small.push('on site ' + ratio.display + ' plan on ' + plural(ratio.n, 'stop'));
  if (small.length) {
    return { tier: TIERS.USE, why: 'USE: ' + work + ', ' + score + '; held from USE FIRST by ' + small.join(' and ') + '.',
      settle: 'What would settle it: his next ' + MIN_EVIDENCE + ' stops and YES days, kept and tapped through.' };
  }
  return { tier: TIERS.USE_FIRST, why: 'USE FIRST: ' + work + ', ' + score + (best ? '; best ' + best : '') + '.', settle: null };
}

/* ------------------------------------------------------------------ THE WHOLE ANSWER */
export async function driverScorecard(db, { window = 'season', now = Date.now(), weights = null } = {}) {
  const today = businessToday(now);
  const w = scorecardWindow(window, today);
  const saved = await readWeights(db);
  const wts = weights ? cleanWeights(weights) : saved.weights;

  const from30 = addDays(today, -29);
  const [{ ctx, rate }, x, trucks, barn] = await Promise.all([
    driverFacts(db, { lo: w.from, hi: w.to, today }),
    readExtras(db, w.from, w.to),
    allTrucksByDriver(db).catch(() => new Map()),
    barnDays(db, { from: w.from < from30 ? w.from : from30, to: today, now }).catch(() => [])
  ]);
  const outBy = await readOut(db, today, x.drivers);
  const inW = (d) => d >= w.from && d <= w.to;

  const ids = new Map(x.drivers.map((d) => [d.id, d]));
  for (const r of ctx.routes) if (r.driver_id && !ids.has(r.driver_id)) ids.set(r.driver_id, { id: r.driver_id, display_name: r.driver_name, active: 0 });

  const cards = [];
  for (const [id, d] of ids) {
    const card = driverMeasures({
      id, name: String(d.display_name || ctx.driverName.get(id) || 'A driver').trim(), today, reviewsKnown: x.reviewsKnown,
      stops: ctx.stopFacts.filter((f) => f.driver_id === id && inW(f.date)),
      loads: ctx.loadFacts.filter((l) => l.driver_id === id && inW(l.date)),
      days: [...ctx.dd.values()].filter((v) => v.driver_id === id && inW(v.date)),
      avail: [...ctx.avail.values()].filter((h) => h.driver_id === id && inW(h.date)),
      noShows: ctx.noShows.filter((n) => n.driver_id === id && inW(n.date)),
      routes: ctx.routes.filter((r) => r.driver_id === id && inW(r.route_date)),
      asks: x.asks.filter((r) => r.driver_id === id),
      downloads: x.downloads, trucks: trucks.get(id) || [], alertCount: x.alerts.get(id) || 0,
      referrals: (ctx.referralRows || []).filter((r) => r.driver_id === id && r.delivered_date && inW(r.delivered_date)).length,
      pending: new Set(x.pending.filter((p) => p.driver_id === id).map((p) => p.order_id)).size,
      lateStops: x.lateStops, complaints: x.complaints,
      barnDaysIn: barn.filter((b) => b.driver_id === id && inW(b.route_date)),
      barnDays30: barn.filter((b) => b.driver_id === id && b.route_date >= from30 && b.route_date <= today)
    });
    const out = outBy.get(id) || (Number(d.active) === 1 ? null : { kind: 'INACTIVE', why: 'Not active on the roster.' });
    if (out) Object.assign(card, { status: out.kind, status_why: out.why, tier: null, why: out.why, settle: null });
    cards.push(card);
  }
  const scoring = scoreCohort(cards, wts);
  rankCards(cards);
  for (const c of cards) delete c._k;
  return {
    generated_at: new Date(now).toISOString(), today,
    window: w, windows: WINDOW_KEYS.map((k) => ({ key: k, label: scorecardWindow(k, today).label })),
    weights: wts, weights_saved: saved.saved, default_weights: DEFAULT_WEIGHTS,
    drivers: cards,
    cohort: scoring.cohort, ranges: scoring.ranges,
    suggested_crew: await suggestedCrew(db, today, cards),
    planner_hint: plannerHintOf(cards),
    min_evidence: MIN_EVIDENCE, established: ESTABLISHED, tiers: TIERS, metrics: METRICS, info_labels: INFO_LABELS,
    assumptions: { hourly_cents: rate, review_bonus_cents: REVIEW_BONUS_CENTS, wood_cents_per_je: WOOD_CENTS_PER_JE, mature_days: MATURE_DAYS,
      load_believable: LOAD_BELIEVABLE, seed_ask_dates: SEED_ASK_DATES },
    how: 'Each scored measure is ranked 0-100 against the other drivers with ' + MIN_EVIDENCE + '+ stops in these days (best 100, ' +
      'worst 0). A measure resting on fewer than ' + MIN_EVIDENCE + ' stops, days or asks is LOW EVIDENCE: shown, not scored. Category = ' +
      'the average of its measures; score = the categories weighted (speed ' + wts.speed + ', reviews ' + wts.reviews + ', reliability ' +
      wts.reliability + ', economics ' + wts.economics + ') over the ones with evidence. The score is relative; the tier is the call: ' +
      'DEVELOP under 3 days or 5 stops; WATCH for a problem seen often enough (1.40x plan on 8+ stops, 2+ stops not closed on the ' +
      'day, an open complaint); USE FIRST otherwise. Inactive and out drivers are not ranked. Computed fresh every time; nothing is stored.',
    discipline: 'A suggestion only. A driver’s stated hours, referral pins and one worker per order always win.'
  };
}

/* Ranked first (tier order: USE FIRST, USE, DEVELOP, WATCH; then composite), then active drivers with nothing to score yet,
   then the greyed ones (inactive, out), each of those by deliveries and name. */
const TIER_ORDER = { 'USE FIRST': 0, USE: 1, DEVELOP: 2, WATCH: 3 };
export function rankCards(cards) {
  const ranked = (c) => c.status === 'ACTIVE' && c.composite !== null;
  const group = (c) => (ranked(c) ? 0 : (c.status === 'ACTIVE' ? 1 : 2));
  cards.sort((a, b) => {
    const ra = group(a), rb = group(b);
    if (ra !== rb) return ra - rb;
    if (ra === 0) return (TIER_ORDER[a.tier] - TIER_ORDER[b.tier]) || (b.composite - a.composite) || (b.deliveries - a.deliveries) ||
      a.full_name.localeCompare(b.full_name);
    return (b.deliveries - a.deliveries) || a.full_name.localeCompare(b.full_name);
  });
  let place = 0;
  for (const c of cards) c.rank = ranked(c) ? ++place : null;
  return cards;
}

/* THE PLANNER HOOK (suggestion only): USE FIRST, USE, DEVELOP, WATCH, each by composite; out and inactive drivers absent. A
   consumer may use it to break a tie between drivers who are equal under every hard rule; never to exceed a driver's stated
   hours, move a referral pin or split an order. */
export function plannerHintOf(cards) {
  const list = cards.filter((c) => c.status === 'ACTIVE' && c.tier)
    .sort((a, b) => (TIER_ORDER[a.tier] - TIER_ORDER[b.tier]) || ((b.composite ?? -1) - (a.composite ?? -1)) || (b.deliveries - a.deliveries));
  return list.map((c, i) => ({ driver_id: c.driver_id, full_name: c.full_name, tier: c.tier, composite: c.composite, prefer: i + 1 }));
}
export async function plannerPreference(db, { now = Date.now() } = {}) {
  const sc = await driverScorecard(db, { window: 'season', now });
  return new Map(sc.planner_hint.map((h) => [h.driver_id, h]));
}

/* SUGGESTED CREW: the next day (today through two weeks out) on which somebody active said YES, those drivers in the
   planner hint's order with the hours each gave. A line to read, not a plan. */
async function suggestedCrew(db, today, cards) {
  const results = await rows(db.prepare(
    `SELECT driver_id, delivery_date, response, requested_start, estimated_end, end_is_hard, end_basis, second_start, second_end
       FROM driver_availability WHERE delivery_date BETWEEN ? AND ? AND response = 'YES' ORDER BY delivery_date ASC`)
    .bind(today, addDays(today, SUGGEST_AHEAD_DAYS)).all());
  const byId = new Map(cards.map((c) => [c.driver_id, c]));
  const usable = results.filter((r) => byId.has(r.driver_id) && byId.get(r.driver_id).status === 'ACTIVE');
  if (!usable.length) return null;
  const date = usable[0].delivery_date;
  const hint = new Map(plannerHintOf(cards).map((h) => [h.driver_id, h.prefer]));
  const day = usable.filter((r) => r.delivery_date === date).sort((a, b) => (hint.get(a.driver_id) || 999) - (hint.get(b.driver_id) || 999));
  const winWords = (r) => {
    const v = windowOfRow(r); if (!v) return '';
    if (v.whole_day) return 'all day';
    return (v.start ? 'from ' + clock(v.start) : '') + (v.start && v.end ? ' ' : '') + (v.end ? 'until ' + clock(v.end) : '');
  };
  return { date, drivers: day.map((r) => { const c = byId.get(r.driver_id);
    return { driver_id: r.driver_id, full_name: c.full_name, tier: c.tier, composite: c.composite, hours: winWords(r) }; }),
  note: 'Suggestion only: the planner still keeps every driver’s stated hours, referral pins and one worker per order.' };
}
