/* THE SCHEDULE AS A CALENDAR: WHO CAN WORK WHEN, AND WHAT IS BOOKED (schedule-calendar-1, owner 2026-10-22).
 *
 * The owner wanted to SEE the week the way Google Calendar or Outlook show time blocks: which drivers can work when,
 * and what is booked on top. This adds one `calendar` object to each day of GET /operator/schedule. It composes rows
 * the schedule already reads, plus four cheap reads made together; it never solves, repairs or writes.
 *
 *   LANES      one per driver who has an answer for the day (CAN DRIVE or MAYBE; a NO is only named under "Can't
 *              work"), and one for a driver on a route with no answer on file. The window is availability-state.mjs's
 *              own reading of the row (windowOfRow): a start, a HARD end only when a person stated it, an estimated
 *              end otherwise. The data model holds ONE window per driver per day, so a "tryouts 12-2:30" gap shows as
 *              the window plus the note he gave.
 *   ROUTES     SENT: an APPROVED route, from the barn time frozen at approval to the expected return, each load and
 *              each stop at its planned times. DRAFT: the planner's newest plan for the day that nobody approved
 *              (plan_artifacts, the exact plan the day screen last offered), or, when there is none, a DRAFT route
 *              someone arranged by hand. A draft is never drawn for a driver who already has a sent route.
 *   SUMMARY    orders, Juniors (the day's booked junior-equivalents, day-room.mjs), revenue, drivers who said YES,
 *              and when the day is short, the staffing engine's own answer in words ("Needs 1 more driver"). That
 *              answer is the one TODAY and outreach read (staffing_fp:<date>, staffing-refresh.mjs); nothing here
 *              works out a second one.
 *   SUNSET     at the barn (sunset.mjs).
 *
 * Minutes are minutes of the business day (7:30 AM = 450). A time HSF does not have is null, never invented. */
import { stateOfRow, windowOfRow, canonicalOf } from './availability-state.mjs';
import { windowWords } from './availability-words.mjs';
import { sunsetMinute } from './sunset.mjs';
import { jeWords } from './day-room.mjs';

/* The grid the Operator draws: 7 AM to 8 PM. Sent to the phone so the two never disagree. */
export const CAL_FROM_MIN = 7 * 60;
export const CAL_TO_MIN = 20 * 60;

/* "7:30 AM", "07:30", "7:30" and "19:05" all read as minutes; anything else is null. */
export function clockMin(t) {
  const s = String(t === null || t === undefined ? '' : t).trim();
  let m = /^(\d{1,2}):(\d{2})\s*([AaPp])\.?\s*[Mm]\.?$/.exec(s);
  if (m) {
    let h = Number(m[1]) % 12;
    if (/p/i.test(m[3])) h += 12;
    return h * 60 + Number(m[2]);
  }
  m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(s);
  return m && Number(m[1]) < 24 ? Number(m[1]) * 60 + Number(m[2]) : null;
}
export function minWords(min) {
  if (min === null || min === undefined || !Number.isFinite(Number(min))) return null;
  const v = Math.round(Number(min)), h = Math.floor(v / 60) % 24;
  return ((h % 12) || 12) + ':' + String(v % 60).padStart(2, '0') + ' ' + (h >= 12 ? 'PM' : 'AM');
}
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

/* THE STAFFING ENGINE'S ANSWER, in the words a day head shows. Only a short day says anything. */
export function shortWords(decision) {
  const d = decision || null;
  if (!d || d.state !== 'REQUIRED') return null;
  const n = Number(d.required_more);
  if (d.mode === 'REPLACE' || (d.required_more !== null && d.required_more !== undefined && n === 0)) {
    return { more: 0, words: 'Needs a different driver' };
  }
  if (Number.isFinite(n) && n > 0) return { more: n, words: 'Needs ' + plural(n, 'more driver', 'more drivers') };
  return { more: null, words: 'Needs more drivers' };
}

/* One route's time blocks, from the plan frozen at approval (or a plan offered), and its stops' own times. */
function routeBlocks({ plan, stops }) {
  const p = plan || {};
  const segs = Array.isArray(p.load_segments) ? p.load_segments : [];
  const loads = segs.map((s, i) => {
    const start = clockMin(s.loading_starts) ?? clockMin(s.leaves_barn);
    const end = clockMin(s.back_at_barn) ?? clockMin(s.last_finish);
    return { n: num(s.segment) || i + 1, label: s.label || ('Load ' + (i + 1)), reload: !!s.is_reload,
      start_min: start, end_min: end, leaves_min: clockMin(s.leaves_barn) };
  }).filter((l) => l.start_min !== null || l.end_min !== null);
  const timed = stops.filter((s) => s.start_min !== null);
  /* No segments frozen: each load is the span of its stops, so the load is still drawn. */
  if (!loads.length) {
    const byLoad = new Map();
    for (const s of timed) {
      const k = s.load || 1;
      const b = byLoad.get(k) || { n: k, label: 'Load ' + k, reload: k > 1, start_min: s.start_min, end_min: s.end_min ?? s.start_min };
      b.start_min = Math.min(b.start_min, s.start_min);
      b.end_min = Math.max(b.end_min, s.end_min ?? s.start_min);
      byLoad.set(k, b);
    }
    loads.push(...[...byLoad.values()].sort((a, b) => a.n - b.n));
  }
  const starts = [clockMin(p.starts_at_barn), ...loads.map((l) => l.start_min), ...timed.map((s) => s.start_min)].filter((x) => x !== null);
  const ends = [clockMin(p.finishes), ...loads.map((l) => l.end_min), ...timed.map((s) => s.end_min ?? s.start_min)].filter((x) => x !== null);
  const start = clockMin(p.starts_at_barn) ?? (starts.length ? Math.min(...starts) : null);
  const end = clockMin(p.finishes) ?? (ends.length ? Math.max(...ends) : null);
  return { start_min: start, end_min: end, start_words: minWords(start), end_words: minWords(end), loads,
    untimed: stops.length - timed.length };
}

/** The four extra reads, all at once. `routeIds` are the sent routes' ids in the range. */
export async function calendarReads(db, { start, end, dates }) {
  const keys = dates.map((d) => 'staffing_fp:' + d);
  const [artifacts, drafts, staffing] = await Promise.all([
    db.prepare(
      `SELECT delivery_date, assignments_json, created_at, source FROM plan_artifacts
        WHERE delivery_date BETWEEN ? AND ? AND data_mode = 'PRODUCTION' AND consumed_at IS NULL
        ORDER BY delivery_date, created_at DESC`).bind(start, end).all().catch(() => ({ results: [] })),
    db.prepare(
      `SELECT r.id AS route_id, r.route_date, r.driver_id, r.updated_at, d.display_name AS driver_name,
              s.order_id, s.stop_sequence, s.load_index, s.planned_arrival_min, s.planned_departure_min
         FROM routes r JOIN drivers d ON d.id = r.driver_id
         JOIN route_stops s ON s.route_id = r.id
        WHERE r.route_date BETWEEN ? AND ? AND r.status = 'DRAFT' AND r.practice_session_id IS NULL
          AND (r.data_mode IS NULL OR r.data_mode = 'PRODUCTION')
          AND UPPER(COALESCE(s.status, '')) != 'CANCELED'
        ORDER BY r.route_date, r.id, s.stop_sequence`).bind(start, end).all().catch(() => ({ results: [] })),
    keys.length
      ? db.prepare(`SELECT key, value_json FROM operator_settings WHERE key IN (${keys.map(() => '?').join(',')})`)
        .bind(...keys).all().catch(() => ({ results: [] }))
      : Promise.resolve({ results: [] })
  ]);
  const newestArtifact = new Map();
  for (const a of artifacts.results || []) if (!newestArtifact.has(a.delivery_date)) newestArtifact.set(a.delivery_date, a);
  const draftRows = new Map();
  for (const r of drafts.results || []) {
    if (!draftRows.has(r.route_date)) draftRows.set(r.route_date, []);
    draftRows.get(r.route_date).push(r);
  }
  const staffingByDate = new Map();
  for (const r of staffing.results || []) {
    const v = parse(r.value_json);
    if (v && v.decision) staffingByDate.set(String(r.key).slice('staffing_fp:'.length), { decision: v.decision, computed_at: v.computed_at || null });
  }
  return { newestArtifact, draftRows, staffingByDate };
}

/** One day's calendar. Pure over what scheduleView and calendarReads already hold. */
export function dayCalendar({ date, today, day, availRows = [], sentRoutes = [], sentStopsByRoute = new Map(),
                              orderLineOf = () => null, artifact = null, draftRows = [], staffing = null, room = null,
                              barn = null }) {
  /* SENT routes, with their stops' frozen times. */
  const lanes = new Map();
  const laneFor = (id, name) => {
    if (!lanes.has(id)) lanes.set(id, { driver_id: id, driver_name: name || 'Driver', first_name: firstName(name),
      answer: null, window: null, note: null, route: null });
    return lanes.get(id);
  };
  const sentStopIds = new Set();
  const lastApproval = sentRoutes.reduce((t, r) => (r.approved_at && r.approved_at > t ? r.approved_at : t), '');
  for (const r of sentRoutes) {
    const rows = sentStopsByRoute.get(r.id) || [];
    if (!rows.length) continue;
    const view = (day.drivers || []).find((d) => d.driver_id === r.driver_id) || null;
    const words = new Map(((view && view.stops) || []).map((s) => [s.stop_id, s]));
    const stops = rows.map((s, k) => {
      sentStopIds.add(s.order_id);
      const w = words.get(s.stop_id) || {};
      const a = num(s.planned_arrival_min), dep = num(s.planned_departure_min);
      return { order_id: s.order_id, number: k + 1, customer_name: w.customer_name || s.customer_name || 'Customer',
        package_words: w.package_words || null, start_min: a, end_min: dep !== null && a !== null && dep > a ? dep : null,
        load: num(s.load_index) || 1, status: w.status || null };
    });
    const lane = laneFor(r.driver_id, r.driver_name);
    lane.route = { kind: 'SENT', ...routeBlocks({ plan: parse(r.planned_schedule_json), stops }), stops };
  }

  /* DRAFT: the planner's newest plan nobody approved, or a hand-made DRAFT route. Never over a sent one. */
  const drafts = [];
  const plan = artifact && (!lastApproval || String(artifact.created_at) > lastApproval) ? parse(artifact.assignments_json) : null;
  if (Array.isArray(plan) && plan.length) {
    for (const a of plan) {
      const stops = (a.stops || []).filter((s) => !sentStopIds.has(String(s.order_id))).map((s, k) => {
        const o = orderLineOf(String(s.order_id)) || {};
        const t = num(s.planned_arrival_min), dep = num(s.planned_departure_min);
        return { order_id: String(s.order_id), number: k + 1, customer_name: o.customer_name || 'Customer',
          package_words: o.package_words || (s.visit && s.visit.label) || null, start_min: t,
          end_min: dep !== null && t !== null && dep > t ? dep : null, load: num(s.load_index) || 1, status: null };
      });
      if (stops.length) drafts.push({ driver_id: String(a.driver_id), plan: a, stops, name: null });
    }
  } else {
    const byRoute = new Map();
    for (const r of draftRows) {
      if (sentStopIds.has(r.order_id)) continue;
      if (!byRoute.has(r.route_id)) byRoute.set(r.route_id, { driver_id: r.driver_id, name: r.driver_name, plan: null, stops: [] });
      const o = orderLineOf(r.order_id) || {};
      const b = byRoute.get(r.route_id);
      const t = num(r.planned_arrival_min), dep = num(r.planned_departure_min);
      b.stops.push({ order_id: r.order_id, number: b.stops.length + 1, customer_name: o.customer_name || 'Customer',
        package_words: o.package_words || null, start_min: t, end_min: dep !== null && t !== null && dep > t ? dep : null,
        load: num(r.load_index) || 1, status: null });
    }
    drafts.push(...byRoute.values());
  }

  /* ANSWERS: CAN DRIVE and MAYBE get a lane; a NO is named under "Can't work". */
  const cant = [];
  const nameOf = new Map(availRows.map((a) => [a.driver_id, a.driver_name]));
  for (const a of availRows) {
    const state = stateOfRow(a);
    if (state === 'CANNOT_DRIVE') { cant.push({ driver_id: a.driver_id, driver_name: a.driver_name, first_name: firstName(a.driver_name) }); continue; }
    if (state !== 'CAN_DRIVE' && state !== 'MAYBE') continue;
    const w = windowOfRow(a) || {};
    const lane = laneFor(a.driver_id, a.driver_name);
    lane.answer = state;
    const endEst = clockMin(w.end_estimate);
    lane.window = { start_min: clockMin(w.start), end_min: w.end_is_hard ? clockMin(w.end) : endEst,
      end_is_hard: !!w.end_is_hard, end_estimate: !w.end_is_hard && endEst !== null, whole_day: !!w.whole_day,
      words: windowWords(w).replace(/ \(has to be done by then\)$/, ', must leave by then').replace(/ \(hard stop\)$/, ', must leave by then') };
    const c = canonicalOf(a);
    lane.note = c.note || c.response_text || null;
  }
  for (const d of drafts) {
    const lane = laneFor(d.driver_id, d.name || nameOf.get(d.driver_id) || null);
    if (lane.route && lane.route.kind === 'SENT') continue;
    lane.route = { kind: 'DRAFT', ...routeBlocks({ plan: d.plan, stops: d.stops }), stops: d.stops };
  }
  /* A lane whose name the answers did not carry (a draft for a driver with no answer): the sent view may. */
  for (const l of lanes.values()) {
    if (l.driver_name === 'Driver') {
      const v = (day.drivers || []).find((x) => x.driver_id === l.driver_id);
      if (v) { l.driver_name = v.driver_name; l.first_name = firstName(v.driver_name); }
    }
  }
  /* Sent routes first by barn time, then drafts, then CAN DRIVE, then MAYBE; names alphabetical within. */
  const rank = (l) => (l.route && l.route.kind === 'SENT' ? 0 : l.route ? 1 : l.answer === 'CAN_DRIVE' ? 2 : 3);
  const sorted = [...lanes.values()].sort((a, b) => rank(a) - rank(b) ||
    ((a.route && a.route.start_min) ?? 9999) - ((b.route && b.route.start_min) ?? 9999) ||
    String(a.driver_name).localeCompare(String(b.driver_name)));

  const yes = availRows.filter((a) => stateOfRow(a) === 'CAN_DRIVE').length;
  const je = room && room.booked_je !== null && room.booked_je !== undefined ? Number(room.booked_je) : null;
  /* SHORT, from the staffing engine's stored answer; a sent day is planned and says nothing. A day with orders and no
     driver who said YES says so in the list's own words even before the engine has answered. */
  let short = null;
  if (day.state !== 'SENT' && date >= today) {
    short = shortWords(staffing && staffing.decision);
    if (!short && day.deliveries > 0 && !yes) short = { more: null, words: 'No driver has said YES yet' };
  }
  const sunset = sunsetMinute(date, barn);
  return {
    from_min: CAL_FROM_MIN, to_min: CAL_TO_MIN,
    sunset_min: sunset, sunset_words: minWords(sunset),
    summary: {
      orders: day.deliveries || 0,
      juniors: je, juniors_words: je !== null && je > 0 ? jeWords(je) + (je <= 1 ? ' Junior' : ' Juniors') : null,
      revenue_cents: day.money_cents || 0, revenue_words: day.money_words || '$0',
      drivers_yes: yes, short,
      staffing_at: staffing ? staffing.computed_at : null
    },
    lanes: sorted,
    cant_work: cant.sort((a, b) => String(a.driver_name).localeCompare(String(b.driver_name)))
  };
}
