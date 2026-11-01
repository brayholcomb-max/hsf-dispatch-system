/* THE SCHEDULE — what is booked, day by day, for Lyle to look at (schedule-tab-1, owner 2026-10-18).
 *
 * Owner, 10/18: "make a live updated and clear schedule for the operator to look at in the app that has its own
 * tab." This is what the Operator's SCHEDULE tab reads: one entry per day from `from`, `days` long.
 *
 * READ-ONLY AND CHEAP. Nothing here writes, and nothing here runs the planner. Every fact is composed from
 * rows already in the database:
 *
 *   SENT       the day has an APPROVED production route with at least one stop. Each driver with his barn
 *              time (frozen at approval, else the hours he gave), his stops in driving order, and for TODAY
 *              where each stop stands (done / on the way / there now / to go) from his own app events.
 *   NOT_SENT   orders are booked for the day (planned_date, else requested_date) and no route was sent.
 *              The orders, and who said YES with their hours.
 *   NOTHING    nothing booked and nothing sent.
 *
 * Also per day: drivers who said YES and have no stops ("Free, not used"), and on a sent day any order booked
 * for that day that is on no sent route (the one thing here that is wrong rather than normal).
 *
 * ROOM AND COULD MOVE (schedule-capacity-1, owner 2026-10-20): each day also says how much more it can take
 * ("Room for N more", in junior-equivalents, from the planner's own inputs: day-room.mjs) or why it cannot say
 * ("No drivers yet"), and the few deliveries it would make sense to move, each with one line why. Suggestions
 * only: nothing here moves an order or sends a text.
 *
 * MONEY IS THE CUSTOMER AMOUNT. A sent stop carries the figure frozen on it (route_stops.finalized_amount_cents,
 * which already includes an accepted long-distance fee: price-truth.mjs); an order not yet sent is the same
 * rule computed from the order (customerAmountFor). A trip that collects nothing adds nothing.
 *
 * Never: a CANCELED or archived order, a CANCELED stop, a route with no stops left, a practice or test row. */
import { businessToday, addDays, dayOfWeek, businessMinutes } from './business-date.mjs';
import { dayRoom, jeWords } from './day-room.mjs';
import { customerAmountFor, acceptedSurchargeCents } from './price-truth.mjs';
import { itemsSummary, isFillMySpace } from './order-items.mjs';
import { NO_PAYMENT_DUE } from './payment-obligation.mjs';
import { windowOfRow } from './availability-state.mjs';
import { windowWords } from './availability-words.mjs';
import { loadActivityModel } from './where-trucks.mjs';
import { activityAt } from './location-activity.mjs';
import { homeBasePoint } from './home-base.mjs';
import { calendarReads, dayCalendar } from './schedule-calendar.mjs';

export const SCHEDULE_DEFAULT_DAYS = 7;
export const SCHEDULE_MAX_DAYS = 21;
export const SCHEDULE_REFRESH_SECONDS = 60;

const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};

export function dayWords(date) {
  const [y, m, d] = String(date).split('-').map(Number);
  const w = dayOfWeek(date);
  if (!y || !m || !d || w === null) return String(date);
  return DOW[w] + ', ' + MON[m - 1] + ' ' + d;
}

/* "$295" for whole dollars, "$295.50" otherwise. */
export function moneyWords(cents) {
  const c = num(cents);
  if (c === null) return null;
  const neg = c < 0, a = Math.abs(Math.round(c));
  const s = a % 100 === 0 ? String(a / 100) : (a / 100).toFixed(2);
  return (neg ? '-$' : '$') + s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/* A planner minute as a clock: 591 -> "9:51 AM". */
function minuteClock(min) {
  const v = num(min);
  if (v === null) return null;
  const m = Math.round(v), h = Math.floor(m / 60) % 24;
  return ((h % 12) || 12) + ':' + String(m % 60).padStart(2, '0') + ' ' + (h >= 12 ? 'PM' : 'AM');
}
/* "07:30" -> "7:30 AM". */
function hhmmClock(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
  return m ? minuteClock(Number(m[1]) * 60 + Number(m[2])) : null;
}
/* The barn time the route was APPROVED with (routes.planned_schedule_json, frozen once at approval). */
function frozenBarnTime(json) {
  let p = null;
  try { p = json ? JSON.parse(json) : null; } catch { p = null; }
  const t = p && p.starts_at_barn ? String(p.starts_at_barn).trim() : '';
  return /^\d{1,2}:\d{2}\s*(AM|PM)$/i.test(t) ? t.toUpperCase().replace(/\s+/, ' ') : null;
}

/* The town: the part of the address after the first comma, up to the state ("123 Main St, Cumming, GA 30040"
   -> "Cumming"). Nothing after a comma, nothing said. */
export function townOf(address) {
  const parts = String(address || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const t = parts[1].replace(/\s+(GA|Georgia)\b.*$/i, '').replace(/\s+\d{5}(-\d{4})?$/, '').trim();
  return t || null;
}

/* What the customer was promised, in words. */
export function promiseWords(commitment, window) {
  const c = String(commitment || '').trim();
  if (c) return c;
  const w = String(window || '').trim().toUpperCase();
  if (w === 'MORNING') return 'Morning';
  if (w === 'AFTERNOON') return 'Afternoon';
  return w ? String(window).trim() : null;
}

function packageWords(pkg, service, items, order) {
  const what = items && items.length
    ? itemsSummary(items, { fillMySpace: isFillMySpace(order, items) })
    : (pkg ? String(pkg).charAt(0) + String(pkg).slice(1).toLowerCase() : null);
  const svc = String(service || '').toUpperCase();
  const how = /^STACK/.test(svc) ? 'stacked' : (/^DUMP/.test(svc) ? 'dumped' : null);
  return [what, how].filter(Boolean).join(', ') || null;
}

const STOP_WORDS = { DONE: 'Done', ON_THE_WAY: 'On the way', THERE: 'There now', TO_GO: 'To go' };

const ORDER_COLS = `o.id AS order_id, o.customer_name, o.address, o.package, o.service, o.fill_mode,
  o.time_commitment, o.time_window, o.amount_due_cents, o.amount_override_cents, o.distance_state,
  o.distance_fee_cents, o.extra_work_cents, o.pricing_treatment, o.service_recovery_id, o.preferred_driver_id`;

const LIVE_ORDER = `o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0
  AND UPPER(COALESCE(o.order_status, '')) NOT IN ('CANCELED', 'CANCELLED', 'VOID')
  AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION' AND o.practice_session_id IS NULL`;

const SENT_ROUTE = `r.status = 'APPROVED' AND r.practice_session_id IS NULL
  AND (r.data_mode IS NULL OR r.data_mode = 'PRODUCTION')`;

async function itemsByOrder(db, orderIds) {
  const out = new Map();
  const ids = [...new Set(orderIds)];
  for (let i = 0; i < ids.length; i += 80) {
    const slice = ids.slice(i, i + 80);
    const { results = [] } = await db.prepare(
      `SELECT order_id, package, quantity, custom_pieces, seq FROM order_items
        WHERE order_id IN (${slice.map(() => '?').join(',')}) ORDER BY order_id, seq`).bind(...slice).all()
      .catch(() => ({ results: [] }));
    for (const r of results) {
      if (!out.has(r.order_id)) out.set(r.order_id, []);
      out.get(r.order_id).push(r);
    }
  }
  return out;
}

function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || null;
}

/** The schedule from `from` for `days` days. Pure reads. */
export async function scheduleView(db, { from = null, days = SCHEDULE_DEFAULT_DAYS, now = Date.now() } = {}) {
  const today = businessToday(now);
  const start = from || today;
  const n = Math.max(1, Math.min(SCHEDULE_MAX_DAYS, Math.floor(Number(days) || SCHEDULE_DEFAULT_DAYS)));
  const end = addDays(start, n - 1);

  /* 1. THE SENT ROUTES AND THEIR STOPS. */
  const { results: routes = [] } = await db.prepare(
    `SELECT r.id, r.route_date, r.driver_id, r.planned_schedule_json, r.approved_at,
            d.display_name AS driver_name, d.phone AS driver_phone
       FROM routes r JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date BETWEEN ? AND ? AND ${SENT_ROUTE}
      ORDER BY r.route_date, d.display_name`).bind(start, end).all();
  const { results: stopRows = [] } = await db.prepare(
    `SELECT s.id AS stop_id, s.route_id, s.stop_sequence, s.status, s.finalized_amount_cents,
            s.operational_snapshot_json, s.planned_arrival_min, s.planned_departure_min, s.load_index,
            o.geocode_lat AS lat, o.geocode_lng AS lng, ${ORDER_COLS}
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
      WHERE r.route_date BETWEEN ? AND ? AND ${SENT_ROUTE}
        AND UPPER(COALESCE(s.status, '')) != 'CANCELED' AND ${LIVE_ORDER}
      ORDER BY s.route_id, s.stop_sequence`).bind(start, end).all();

  /* 2. ORDERS BOOKED IN THE RANGE THAT ARE ON NO SENT ROUTE FOR THEIR DAY. */
  const { results: booked = [] } = await db.prepare(
    `SELECT ${ORDER_COLS}, COALESCE(o.planned_date, o.requested_date) AS day,
            o.requested_date, o.planned_date, o.created_at,
            (SELECT p.display_name FROM drivers p WHERE p.id = o.preferred_driver_id) AS preferred_driver_name
       FROM orders o
      WHERE COALESCE(o.planned_date, o.requested_date) BETWEEN ? AND ?
        AND ${LIVE_ORDER} AND UPPER(COALESCE(o.order_status, '')) != 'COMPLETED'
        AND NOT EXISTS (SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id
                         WHERE s.order_id = o.id AND r.route_date = COALESCE(o.planned_date, o.requested_date)
                           AND ${SENT_ROUTE} AND UPPER(COALESCE(s.status, '')) != 'CANCELED')
      ORDER BY day, o.created_at`).bind(start, end).all();

  /* 3. WHO SAID YES, with the window of the work offer each accepted (the same read the planner makes). Every answer
     is read (schedule-calendar-1: MAYBE and NO are drawn too); the list below keeps only the YES rows, as before. */
  const { results: answerRows = [] } = await db.prepare(
    `SELECT a.*, w.window_start AS accepted_start, w.window_end AS accepted_end,
            d.display_name AS driver_name, d.phone AS driver_phone
       FROM driver_availability a
       JOIN drivers d ON d.id = a.driver_id
       LEFT JOIN driver_outreach w ON w.id = a.commit_offer_id AND w.kind = 'WORK_OFFER'
      WHERE a.delivery_date BETWEEN ? AND ? AND a.response IN ('YES', 'MAYBE', 'NO')
        AND d.active = 1 AND d.practice_session_id IS NULL
      ORDER BY a.delivery_date, d.display_name`).bind(start, end).all();
  const yesRows = answerRows.filter((a) => a.response === 'YES');
  const answersByDay = new Map();
  for (const a of answerRows) {
    if (!answersByDay.has(a.delivery_date)) answersByDay.set(a.delivery_date, []);
    answersByDay.get(a.delivery_date).push(a);
  }

  const items = await itemsByOrder(db, stopRows.map((s) => s.order_id).concat(booked.map((o) => o.order_id)));

  const stopsByRoute = new Map();
  for (const s of stopRows) {
    if (!stopsByRoute.has(s.route_id)) stopsByRoute.set(s.route_id, []);
    stopsByRoute.get(s.route_id).push(s);
  }
  const yesByDay = new Map();
  for (const a of yesRows) {
    if (!yesByDay.has(a.delivery_date)) yesByDay.set(a.delivery_date, []);
    yesByDay.get(a.delivery_date).push(a);
  }
  const bookedByDay = new Map();
  for (const o of booked) {
    if (!bookedByDay.has(o.day)) bookedByDay.set(o.day, []);
    bookedByDay.get(o.day).push(o);
  }

  const orderLine = (o) => {
    const amt = customerAmountFor(o);
    const fee = amt.complimentary ? 0 : acceptedSurchargeCents(o);
    return {
      order_id: o.order_id,
      customer_name: o.customer_name || 'Customer',
      town: townOf(o.address),
      package_words: packageWords(o.package, o.service, items.get(o.order_id), o),
      amount_cents: amt.customer_amount_cents,
      amount_words: amt.complimentary ? 'No charge' : (amt.customer_amount_cents === null ? 'Price not set' : moneyWords(amt.customer_amount_cents)),
      fee_cents: fee || 0,
      fee_words: fee ? 'includes ' + moneyWords(fee) + ' long-distance fee' : null,
      promise: promiseWords(o.time_commitment, o.time_window),
      preferred_driver: o.preferred_driver_name ? firstName(o.preferred_driver_name) : null
    };
  };
  const hoursOf = (a) => {
    const w = windowOfRow(a);
    return w ? windowWords(w) : null;
  };

  /* ROOM FOR N MORE (schedule-capacity-1): each day from the planner's own inputs (day-room.mjs), all at once. */
  const sentOrderIds = new Set(stopRows.map((s) => s.order_id));
  const dates = Array.from({ length: n }, (_, i) => addDays(start, i));
  /* THE CALENDAR'S OWN READS (schedule-calendar-1) and the barn, started with the rooms so they go together. */
  const [rooms, calReads, home] = await Promise.all([
    Promise.all(dates.map((date) => dayRoom(db, date, {
      nowMin: date === today ? businessMinutes(now) : null, sentOrderIds }).catch(() => null))),
    calendarReads(db, { start, end, dates, today }).catch(() => null),
    homeBasePoint(db).catch(() => null)
  ]);
  const roomByDate = new Map(dates.map((d, i) => [d, rooms[i]]));
  const barnPoint = home && typeof home.latitude === 'number' ? { lat: home.latitude, lng: home.longitude } : null;
  /* A SENT DAY THAT CARRIES EVERY ORDER IS PLANNED, NEVER "OVER" (schedule-capacity-2, live 10/20): the approved routes
     are the proof the day fits, and they beat an estimate. Its room is said quietly beside "Routes sent"; the orders that
     "do not fit" are not offered for moving. A sent day with an order on no route keeps the estimate. */
  const sentDays = new Set(routes.filter((r) => stopRows.some((s) => s.route_id === r.id)).map((r) => r.route_date));
  for (const date of dates) {
    const r = roomByDate.get(date);
    if (!r || !sentDays.has(date) || (bookedByDayOf(booked, date)).length) continue;
    const roomJe = Number(r.room_je) || 0;
    roomByDate.set(date, { ...r, state: 'SENT', attention: false, not_fit: [], over_je: 0,
      line: roomJe >= 0.5 ? 'Routes sent · room for ' + jeWords(roomJe) + ' more' + (roomJe <= 1 ? ' Junior' : ' Juniors') : 'Routes sent' });
  }
  const couldMove = couldMoveByDay({ dates, today, roomByDate, booked });

  const out = [];
  for (let i = 0; i < n; i++) {
    const date = addDays(start, i);
    const isToday = date === today;
    const dayRoutes = routes.filter((r) => r.route_date === date && (stopsByRoute.get(r.id) || []).length);
    const yes = yesByDay.get(date) || [];
    const yesOf = new Map(yes.map((a) => [a.driver_id, a]));
    const drivers = [];
    let deliveries = 0, cents = 0;

    for (const r of dayRoutes) {
      const stops = stopsByRoute.get(r.id) || [];
      /* WHERE EACH STOP STANDS. Done is stored for any day; "on the way" and "there now" are only ever today,
         from the driver's own app events (the same reading NOW makes, without its writes). */
      let act = null;
      if (isToday) {
        try { act = activityAt((await loadActivityModel(db, r.driver_id, date)).timeline, now); } catch { act = null; }
      }
      const avail = yesOf.get(r.driver_id) || null;
      const list = stops.map((s, k) => {
        let snap = {};
        try { snap = s.operational_snapshot_json ? JSON.parse(s.operational_snapshot_json) : {}; } catch { snap = {}; }
        let c = num(s.finalized_amount_cents);
        if (c === null) c = num(snap.amount_due_cents);
        if (c === null) c = customerAmountFor(s).customer_amount_cents;
        const noPay = snap.payment_obligation === NO_PAYMENT_DUE || c === 0;
        const st = String(s.status || '').toUpperCase();
        const done = st === 'COMPLETE' || st === 'COMPLETED';
        let status = done ? 'DONE' : 'TO_GO';
        if (!done && act && act.ref === s.order_id) {
          if (act.code === 'DRIVING_TO_STOP') status = 'ON_THE_WAY';
          else if (act.code === 'AT_STOP') status = 'THERE';
        }
        const fee = acceptedSurchargeCents(s);
        const trip = snap.visit && Number(snap.visit.count) > 1 && snap.visit.label ? String(snap.visit.label) : null;
        return {
          number: k + 1,
          stop_id: s.stop_id,
          order_id: s.order_id,
          customer_name: s.customer_name || 'Customer',
          town: townOf(s.address),
          package_words: (snap.items_summary ? String(snap.items_summary) : null) ||
            packageWords(s.package, s.service, items.get(s.order_id), s),
          trip,
          amount_cents: noPay ? 0 : c,
          amount_words: noPay ? 'No payment this trip' : (c === null ? 'Price not set' : moneyWords(c)),
          fee_cents: noPay ? 0 : fee,
          fee_words: !noPay && fee ? 'includes ' + moneyWords(fee) + ' long-distance fee' : null,
          promise: promiseWords(s.time_commitment, s.time_window),
          planned_arrival: minuteClock(s.planned_arrival_min),
          /* WHERE IT IS, for the day's route map (operator-map-1): the order's geocoded point, or null (never a guess). */
          lat: Number.isFinite(Number(s.lat)) && s.lat !== null ? Number(s.lat) : null,
          lng: Number.isFinite(Number(s.lng)) && s.lng !== null ? Number(s.lng) : null,
          status,
          status_words: STOP_WORDS[status]
        };
      });
      const driverCents = list.reduce((t, s) => t + (s.amount_cents || 0), 0);
      deliveries += list.length;
      cents += driverCents;
      drivers.push({
        driver_id: r.driver_id,
        driver_name: r.driver_name,
        driver_phone: r.driver_phone || null,
        barn_time: frozenBarnTime(r.planned_schedule_json) || (avail ? hoursStart(avail) : null),
        stops: list,
        done: list.filter((s) => s.status === 'DONE').length,
        money_cents: driverCents,
        money_words: moneyWords(driverCents),
        /* Today only: what he is doing now, in the NOW tab's words. */
        now_words: isToday && act && act.code !== 'NOT_STARTED' ? (act.says || null) : null
      });
    }

    const used = new Set(drivers.map((d) => d.driver_id));
    const yesList = yes.map((a) => ({
      driver_id: a.driver_id, driver_name: a.driver_name, driver_phone: a.driver_phone || null, hours: hoursOf(a)
    }));
    const free = yesList.filter((a) => !used.has(a.driver_id));
    const bookedHere = (bookedByDay.get(date) || []).map(orderLine);
    const sent = drivers.length > 0;
    if (!sent) {
      deliveries = bookedHere.length;
      cents = bookedHere.reduce((t, o) => t + (o.amount_cents || 0), 0);
    }
    const state = sent ? 'SENT' : (bookedHere.length ? 'NOT_SENT' : 'NOTHING');
    const dayOut = {
      date,
      day_words: dayWords(date),
      is_today: isToday,
      state,
      state_words: state === 'SENT' ? 'Sent to drivers' : (state === 'NOT_SENT' ? 'Not sent yet' : 'Nothing booked'),
      drivers,
      /* NOT_SENT: the day's orders. SENT: orders booked for the day that are on no sent route (wrong, said). */
      orders: sent ? [] : bookedHere,
      not_on_route: sent ? bookedHere : [],
      said_yes: yesList,
      free,
      deliveries,
      money_cents: cents,
      money_words: moneyWords(cents),
      room: roomWords(roomByDate.get(date)),
      could_move: couldMove.get(date) || []
    };
    /* THE DAY AS A CALENDAR (schedule-calendar-1): lanes of who can work when, routes on top, the day's head, sunset. */
    try {
      const lines = new Map(bookedHere.map((o) => [o.order_id, o]));
      dayOut.calendar = dayCalendar({ date, today, day: dayOut, availRows: answersByDay.get(date) || [],
        sentRoutes: dayRoutes, sentStopsByRoute: stopsByRoute,
        orderLineOf: (id) => lines.get(id) || null,
        artifact: calReads ? calReads.newestArtifact.get(date) || null : null,
        draftRows: calReads ? calReads.draftRows.get(date) || [] : [],
        staffing: calReads ? calReads.staffingByDate.get(date) || null : null,
        room: roomByDate.get(date) || null, barn: barnPoint, textsOwed: calReads ? calReads.textsOwed.get(date) || 0 : 0 });
    } catch { dayOut.calendar = null; }
    out.push(dayOut);
  }
  /* THE BARN, for the route maps (operator-map-1): the home base's point when it has one on file. */
  const barn = barnPoint;
  return { from: start, days: n, today, refresh_seconds: SCHEDULE_REFRESH_SECONDS, barn, schedule: out };
}

/* The barn time he gave, when the route froze none: the start of his hours. */
function hoursStart(a) {
  const w = windowOfRow(a);
  return w && w.start ? hhmmClock(w.start) : null;
}

/* THE ROOM LINE A DAY CARD SHOWS: the number, or why there is none. Never a number the server does not have. */
function roomWords(r) {
  if (!r) return { state: 'UNKNOWN', line: 'Room unknown: the day could not be read.', attention: true };
  return { state: r.state, line: r.line, attention: !!r.attention, room_je: r.room_je, capacity_je: r.capacity_je,
    booked_je: r.booked_je, over_je: r.over_je || 0,
    drivers: (r.drivers || []).map((d) => ({ driver_id: d.driver_id, trips: d.trips, je: d.je })) };
}

/* COULD MOVE: the few deliveries it would make sense to move, each with one line why (schedule-capacity-1, owner
 * 2026-10-20). A suggestion list only: nothing here moves an order or texts anyone. The owner's planning rules:
 *   1. A day over capacity: the orders that do not fit (day-room.mjs picks them: last booked, never promised, never sent).
 *   2. An order planned on a different day from the one the customer asked for.
 *   3. A weekday delivery, when a weekend day this week has room (Saturday first) and nobody promised it a time.
 * Moves are offered to days with room, weekends first and Saturday first, and each suggestion spends that room so two
 * suggestions never count on the same space. Today is never asked to move. At most three per day. */
export const COULD_MOVE_MAX = 3;
function couldMoveByDay({ dates, today, roomByDate, booked }) {
  const left = new Map(dates.map((d) => [d, Number((roomByDate.get(d) || {}).room_je) || 0]));
  const dow = (d) => dayOfWeek(d);
  const isWeekend = (d) => dow(d) === 6 || dow(d) === 0;
  const future = dates.filter((d) => d > today);
  /* Saturday first, then Sunday, each soonest first; then the other days, soonest first. */
  const rank = (d) => (dow(d) === 6 ? 0 : (dow(d) === 0 ? 1 : 2));
  const targets = future.slice().sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const bookedById = new Map(booked.map((o) => [o.order_id, o]));
  const take = (from, je, { weekendOnly = false } = {}) => {
    for (const d of targets) {
      if (d === from || (weekendOnly && !isWeekend(d))) continue;
      if ((left.get(d) || 0) + 1e-9 >= je) { left.set(d, left.get(d) - je); return d; }
    }
    return null;
  };
  const out = new Map();
  for (const date of dates) {
    if (date <= today) continue;
    const r = roomByDate.get(date);
    if (!r) continue;
    const je = r.je_by_order || {};
    const list = [], seen = new Set();
    const push = (id, reason, to) => {
      if (seen.has(id) || list.length >= COULD_MOVE_MAX) return;
      const o = bookedById.get(id) || {};
      seen.add(id);
      list.push({ order_id: id, customer_name: o.customer_name || 'Customer',
        je: je[id] || null, reason, to_date: to, to_words: to ? dayWords(to) : null });
    };
    /* 1. Over capacity. */
    for (const x of (r.not_fit || [])) {
      const to = take(date, x.je);
      push(x.order_id, 'Doesn’t fit: the day is over by about ' + jeWords(r.over_je) + (r.over_je <= 1 ? ' Junior' : ' Juniors') +
        (to ? '. ' + dayWords(to) + ' has room.' : '.'), to);
    }
    /* Only orders not yet on a sent route are offered for the rest. */
    const here = booked.filter((o) => o.day === date && !String(o.time_commitment || '').trim());
    /* 2. Asked for another day. */
    for (const o of here) {
      if (!o.requested_date || !o.planned_date || o.requested_date === o.planned_date) continue;
      const asked = o.requested_date;
      const roomThere = asked > today && left.has(asked) && (left.get(asked) || 0) + 1e-9 >= (je[o.order_id] || 1);
      if (roomThere) left.set(asked, left.get(asked) - (je[o.order_id] || 1));
      push(o.order_id, 'Asked for ' + dayWords(asked) + (roomThere ? ', which has room.' : '.'), roomThere ? asked : null);
    }
    /* 3. A weekday delivery, with a weekend day that has room. */
    /* A day already over capacity has said what to move; it does not also offer the ones that fit. */
    if (!isWeekend(date) && !(r.not_fit || []).length) {
      for (const o of here) {
        if (seen.has(o.order_id)) continue;
        const to = take(date, je[o.order_id] || 1, { weekendOnly: true });
        if (to) push(o.order_id, 'Weekday delivery: ' + dayWords(to) + ' has room.', to);
      }
    }
    if (list.length) out.set(date, list);
  }
  return out;
}

function bookedByDayOf(booked, date) { return booked.filter((o) => o.day === date); }
