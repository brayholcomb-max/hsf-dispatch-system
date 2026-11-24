/* THE DAY CLOSE-OUT (operator-release-b-3, Operator 5.0H.120.4; owner 2026-10-12).
 *
 * The owner paid his drivers for 10/10 and 10/11 out of a chat, and said: "notice how I needed that specific information from
 * you to pay the guys. That's how I want the payment feature to be on the app. Here's how much cash we got, here's when they
 * started, here's when they ended... Here are the reviews that we got. It should just be really that easy."
 *
 * THIS IS THAT SCREEN'S ONE ANSWER for a delivery day. It is built from facts HSF already holds and takes the place of the
 * separate day-review sheet, pay texts and MARK PAID path (day-review.mjs stays as the settlement record and the list of days
 * owed; the screen that used to print it is gone):
 *
 *   CUSTOMERS  in delivery order: what they ordered, what they owed, what they paid and how, the tip, and who holds the cash.
 *   CASH       per driver: cash collected at the door, cash tips he kept, cash handed to Lyle (cash-handover.mjs). Mismatches plain.
 *   DRIVERS    the barn time Bray told him, the end (the driver's finish tap proposes it, Bray confirms or changes it), hours x $16,
 *              review incentives (named), referral bonuses (named), tips HSF owes versus tips he kept, TOTAL TO SEND, the finished
 *              text to copy, and PAID.
 *   REVIEWS    the paste box (review-paste.mjs): matched, one tap to confirm, and "Couldn't match, review later".
 *   CLOSE      the checks (only what is wrong), the expense line, and CLOSE OUT DAY.
 *
 * WHAT IS DERIVED AND WHAT A PERSON SAYS. Hours, labor, bonuses and the text are derived on every read from the pay rules (the
 * told start, the official end, $16 an hour, $5 a review, the referral table). What a person says is stored where it can be
 * audited: the told start he edits and the end he confirms (day_closeout_drivers), the cash Lyle took (driver_cash_handovers),
 * and PAID, which is the existing pay ledger (employee_work / employee_compensation / employee_compensation_payments, written
 * by comp-payments.mjs). A pay record that does not match what the screen computed is superseded, never edited, while it is
 * unpaid; once paid it is evidence and the screen says so.
 *
 * TIPS ARE NEVER REVENUE AND NEVER AN EXPENSE. Tip money HSF held is passed on to the driver in the same text; it is recorded as
 * sent on the driver's day row and appears nowhere in revenue or in the expense line. Cash tips a driver kept are shown and are
 * not owed.
 *
 * ONE EXPENSE LINE PER DAY, kept by HSF as well as by Bray's books: "10/10 - $278.93 (delivery labor), $20.00 (review
 * incentive), $10.00 (referral bonus)". Closing the day writes one row per category into `expenses` (source DAY_CLOSEOUT), so
 * HSF has its own record to compare with the books at year-end. */
import { activeHolds } from './held-stops.mjs';
import { moneyByDriver } from './money-by-driver.mjs';
import { dayMoney } from './day-money.mjs';
import { driverHourlyCents, owedFrom } from './back-office.mjs';
import { factsStatement, payStartBasis, payStartFrom, payEndFrom, endOfDay, barnArrivalOf } from './shift-evidence.mjs';
import { withToldBarnTimes } from './told-barn-time.mjs';
import { dayEndJudgement, lastDoorByRoute, measuredDriveBackByRoute } from './late-end-tap.mjs';
import { tipSplit, tipsHeldByHsf, tipsHeldByDelivery } from './tip-truth.mjs';
import { deliveredReferrals, recordReferralBonuses, REFERRAL_BONUS_FROM, REFERRAL_LABEL } from './referral-bonus.mjs';
import { cashFacts, liveHandovers } from './cash-handover.mjs';
import { unresolvedReviews, purgeReviewText } from './review-paste.mjs';
import { recordPayment } from './comp-payments.mjs';
import { confirmSettlement, daySettlement } from './day-review.mjs';
import { openDeviationsOn } from './custom-count-review.mjs';
import { businessInstant, businessClock, businessDate, addDays, dayOfWeek } from './business-date.mjs';
import { newId, nowIso, audit } from './db.mjs';

export const CATEGORY = Object.freeze({ LABOR: 'DELIVERY_LABOR', REVIEW: 'REVIEW_INCENTIVE', REFERRAL: 'REFERRAL_BONUS', GAS: 'GAS' });
export const CATEGORY_WORDS = Object.freeze({ DELIVERY_LABOR: 'delivery labor', REVIEW_INCENTIVE: 'review incentive', REFERRAL_BONUS: 'referral bonus', GAS: 'gas' });
/* HOURS ARE PAID TO THE NEAREST QUARTER HOUR (owner 2026-10-22, books-rhythm-1): "Tue 4:00-7:15 = $52". Hours worked out
   from the told start and the official end are rounded to the nearest 15 minutes (7.5 minutes rounds up) for every day from
   PAY_QUARTER_HOUR_FROM. 10/10 and 10/11 were paid to the minute out of a chat before the rule ($123.73 for 7:00 AM to
   2:44 PM), and those reconstructions stay as they were paid. Hours a person typed are his statement and are not rounded. */
export const PAY_QUARTER_HOUR_FROM = '2026-10-12';
export const roundQuarterHour = (minutes) => (minutes === null || minutes === undefined ? null : Math.round(Number(minutes) / 15) * 15);
/* How far from the day a driver's other unpaid days can be and still ride in the same text. */
export const ALSO_OWED_DAYS = 7;
const MIN_CREDIBLE_MINUTES = 15;

/* ------------------------------------------------------------------ WORDS */
const cents = (v) => Math.round(Number(v) || 0);
const dollars = (c) => '$' + (Math.abs(cents(c)) / 100).toFixed(2);
/* "$5" when whole, "$123.73" otherwise: how a person writes an amount in a text. */
export const textMoney = (c) => {
  const v = cents(c);
  return (v < 0 ? '-' : '') + '$' + (Math.abs(v) % 100 === 0 ? String(Math.abs(v) / 100) : (Math.abs(v) / 100).toFixed(2));
};
export const shortDate = (date) => { const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(date || '')); return m ? Number(m[1]) + '/' + Number(m[2]) : String(date || ''); };
const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const weekdayOf = (date) => { const d = dayOfWeek(date); return d === null ? shortDate(date) : WEEKDAY[d]; };
const firstOf = (name) => (String(name || '').trim().replace(/^ZZ\s+/i, '').split(/\s+/)[0]) || '';
const lastOf = (name) => {
  const parts = String(name || '').replace(/\s*(&|\band\b)\s*/gi, ' ').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'a customer';
  const l = parts[parts.length - 1];
  return l.charAt(0).toUpperCase() + l.slice(1);
};
const clockOf = (iso) => { const c = iso ? businessClock(iso) : null; return c ? c.replace(/[  ]/g, ' ') : null; };
const ms = (x) => { const t = Date.parse(String(x || '')); return Number.isFinite(t) ? t : null; };
const minutesBetween = (a, b) => {
  const x = ms(a), y = ms(b);
  if (x === null || y === null || y <= x) return null;
  const m = Math.round((y - x) / 60000);
  return m >= MIN_CREDIBLE_MINUTES ? m : null;
};
const hoursWords = (minutes) => {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  if (!m) return h + (h === 1 ? ' hour' : ' hours');
  return h ? h + (h === 1 ? ' hour ' : ' hours ') + m + ' minutes' : m + ' minutes';
};
const listWords = (xs) => xs.join(', ');

/* The one expense line for a day, from its parts [{category, cents}] (zero parts left out), as the owner writes it. */
export function expenseLine(date, parts) {
  const used = (parts || []).filter((p) => cents(p.cents) > 0);
  if (!used.length) return null;
  return shortDate(date) + ' - ' + used.map((p) => dollars(p.cents) + ' (' + (CATEGORY_WORDS[p.category] || p.category) + ')').join(', ');
}

/* ------------------------------------------------------------------ THE TEXT */

/* The finished text Bray copies and sends one driver, in the owner's words (no em dash, first names). `days` are the driver's
   day lines in date order; one day reads "for Saturday", two or more read "for Saturday and Sunday" with each day's own parts. */
export function driverText(firstName, days, { rate = 1600 } = {}) {
  const live = (days || []).filter((d) => d.total_with_tip_cents > 0);
  if (!live.length) return null;
  const rateWords = textMoney(rate) + '/hr';
  const partsOf = (d) => {
    const parts = [];
    if (d.labor_cents > 0) {
      const when = d.start_clock && d.end_clock ? d.start_clock + ' to ' + d.end_clock : (d.minutes ? hoursWords(d.minutes) : 'hours');
      parts.push(textMoney(d.labor_cents) + ' (delivery labor, ' + when + ' at ' + rateWords + ')');
    }
    if (d.adjustment_cents) {
      parts.push(textMoney(d.adjustment_cents) + ' (adjustment' + (d.adjustment_reason ? ', ' + String(d.adjustment_reason).replace(/[—–]/g, '-') : '') + ')');
    }
    if (d.review_cents > 0) parts.push(textMoney(d.review_cents) + ' (review incentive, ' + listWords(d.review_names) + ')');
    if (d.referral_cents > 0) parts.push(textMoney(d.referral_cents) + ' (referral bonus, ' + listWords(d.referral_names) + ')');
    if (d.tip_owed_cents > 0) parts.push(textMoney(d.tip_owed_cents) + ' tip' + (d.tip_words ? ' (' + d.tip_words + ')' : ''));
    if (d.gas_cents > 0 && d.paid_state !== 'PAID') parts.push(textMoney(d.gas_cents) + ' (gas)');
    return parts;
  };
  const total = live.reduce((n, d) => n + d.total_with_tip_cents, 0);
  const who = firstName || 'there';
  if (live.length === 1) {
    return 'Hey ' + who + ', sending you ' + textMoney(total) + ' for ' + weekdayOf(live[0].date) + ': ' + partsOf(live[0]).join(' + ') + '. Thanks!';
  }
  const days_ = live.map((d) => weekdayOf(d.date) + ' ' + shortDate(d.date) + ' (' + textMoney(d.total_with_tip_cents) + '): ' + partsOf(d).join(' + '));
  return 'Hey ' + who + ', sending you ' + textMoney(total) + ' for ' + live.map((d) => weekdayOf(d.date)).join(' and ') + '. ' +
    days_.join('. ') + '. Thanks!';
}

/* ------------------------------------------------------------------ SMALL READS */

async function ledgerFor(db, driverIds, dates) {
  if (!driverIds.length || !dates.length) return [];
  const dq = dates.map(() => '?').join(','), iq = driverIds.map(() => '?').join(',');
  const { results = [] } = await db.prepare(
    `SELECT w.id AS work_id, w.driver_id, w.work_date, w.minutes AS work_minutes, w.source AS work_source, w.start_at, w.end_at, w.notes AS work_notes,
            w.created_at AS work_created_at, w.route_id,
            c.id AS comp_id, c.minutes AS comp_minutes, c.hourly_cents, c.base_cents, c.bonus_cents, c.bonus_reason, c.adjustment_cents,
            c.adjustment_reason, c.owed_cents, c.paid_cents, c.paid_at, c.paid_method, c.paid_note, c.payment_status
       FROM employee_work w
       LEFT JOIN employee_compensation c ON c.work_id = w.id AND c.status = 'RECORDED' AND c.data_mode = 'PRODUCTION'
      WHERE w.status = 'RECORDED' AND w.data_mode = 'PRODUCTION' AND w.work_date IN (${dq}) AND w.driver_id IN (${iq})
      ORDER BY w.created_at ASC, w.rowid ASC`).bind(...dates, ...driverIds).all().catch(() => ({ results: [] }));
  return results;
}

/* Earned review bonuses for a driver: the delivery's day, the match, the customer. */
async function bonusRows(db, driverIds) {
  if (!driverIds.length) return [];
  const iq = driverIds.map(() => '?').join(',');
  const { results = [] } = await db.prepare(
    `SELECT b.id AS bonus_id, b.driver_id, b.amount_cents, b.status, b.compensation_id, m.id AS match_id, m.confidence, m.order_id,
            e.reviewer_name, e.rating, e.review_date, o.customer_name, r.route_date, s.id AS route_stop_id
       FROM driver_bonuses b
       JOIN review_matches m ON m.id = b.review_match_id
       JOIN review_events e ON e.id = m.review_event_id
       LEFT JOIN route_stops s ON s.id = m.route_stop_id
       LEFT JOIN routes r ON r.id = s.route_id
       LEFT JOIN orders o ON o.id = m.order_id
      WHERE b.status IN ('EARNED', 'PAID') AND b.driver_id IN (${iq})`).bind(...driverIds).all().catch(() => ({ results: [] }));
  return results;
}

async function closedDates(db, dates) {
  const out = new Set();
  if (!dates.length) return out;
  const q = dates.map(() => '?').join(',');
  const a = await db.prepare(`SELECT delivery_date AS d FROM day_closeouts WHERE delivery_date IN (${q})`).bind(...dates).all().catch(() => ({ results: [] }));
  for (const r of a.results || []) out.add(r.d);
  const b = await db.prepare(
    `SELECT entity_id AS d FROM operator_obligations WHERE type = 'DAY_REVIEW' AND entity_type = 'delivery_date'
        AND completed_at IS NOT NULL AND entity_id IN (${q})`).bind(...dates).all().catch(() => ({ results: [] }));
  for (const r of b.results || []) out.add(r.d);
  return out;
}

/* ------------------------------------------------------------------ THE WHOLE DAY */

/* Everything the close-out screen shows for one delivery day, derived now. Writes nothing (apart from erasing review text older
   than 30 days, which is housekeeping). `include`: the other days to ride in each driver's text (undefined = every unpaid day
   within a week; an array of dates = only those). */
export async function dayCloseout(db, date, { sender = 'BRAY', now = Date.now(), include = undefined, purge = true } = {}) {
  if (purge) await purgeReviewText(db, { now }).catch(() => null);
  const byDriver = await moneyByDriver(db, date);
  const dm = await dayMoney(db, date, { byDriver, sender });
  const [rate, policy, heldByDriver, heldByDelivery, handovers, coRows, settled, closedRow] = await Promise.all([
    driverHourlyCents(db), payStartBasis(db), tipsHeldByHsf(db, date).catch(() => new Map()), tipsHeldByDelivery(db, date).catch(() => new Map()),
    liveHandovers(db, date),
    db.prepare(`SELECT * FROM day_closeout_drivers WHERE delivery_date = ?`).bind(date).all().then((r) => r.results || []).catch(() => []),
    daySettlement(db, date).catch(() => null),
    db.prepare(`SELECT * FROM day_closeouts WHERE delivery_date = ?`).bind(date).first().catch(() => null)
  ]);
  const co = new Map(coRows.map((r) => [r.driver_id, r]));

  /* ---- who is on the day: drivers with routes, drivers with typed hours, drivers whose referral was delivered today ---- */
  const { results: routeFactRows = [] } = await factsStatement(db,
    `r.route_date = ? AND r.status = 'APPROVED' AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'`, [date],
    { select: 'r.planned_schedule_json' }).all().catch(() => ({ results: [] }));
  for (const f of routeFactRows) f.delivery_date = f.route_date;
  /* The last door event and any drive back he drove earlier, for every route of the day at once (late-end-tap.mjs). */
  const routeIdsAll = routeFactRows.map((f) => f.route_id);
  const [doorsAll, measuredAll] = await Promise.all([
    lastDoorByRoute(db, routeIdsAll).catch(() => new Map()), measuredDriveBackByRoute(db, routeIdsAll).catch(() => new Map())]);
  await withToldBarnTimes(db, routeFactRows);
  const referralsAll = (await deliveredReferrals(db).catch(() => [])).filter((r) => r.delivered_date === date);
  const driverIds = new Set(routeFactRows.map((f) => f.driver_id));
  for (const r of referralsAll) driverIds.add(r.driver_id);
  const workToday = await db.prepare(
    `SELECT DISTINCT driver_id FROM employee_work WHERE work_date = ? AND status = 'RECORDED' AND data_mode = 'PRODUCTION'`).bind(date).all()
    .then((r) => r.results || []).catch(() => []);
  for (const w of workToday) driverIds.add(w.driver_id);
  const ids = [...driverIds];
  const names = new Map();
  if (ids.length) {
    const { results = [] } = await db.prepare(`SELECT id, display_name FROM drivers WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all().catch(() => ({ results: [] }));
    for (const d of results) names.set(d.id, d.display_name);
  }

  /* ---- the ledger for this day and for the days that could ride in the same text ---- */
  const nearDates = [];
  for (let i = -ALSO_OWED_DAYS; i <= ALSO_OWED_DAYS; i++) { const d = addDays(date, i); if (d) nearDates.push(d); }
  const ledgerAll = await ledgerFor(db, ids, nearDates);
  const bonusesAll = await bonusRows(db, ids);
  const closedSet = await closedDates(db, [...new Set(bonusesAll.map((b) => b.route_date).filter(Boolean))]);

  /* ---- customers, in delivery order ---- */
  const allStops = [];
  for (const card of byDriver.drivers) for (const s of card.stops || []) allStops.push({ ...s, driver_id: card.driver_id, driver_name: card.driver_name });
  const stopIds = allStops.map((s) => s.route_stop_id), orderIds = allStops.map((s) => s.order_id);
  const doneAt = new Map(), orderInfo = new Map(), itemsByOrder = new Map(), splitByOrder = new Map();
  if (stopIds.length) {
    const q = stopIds.map(() => '?').join(',');
    const { results = [] } = await db.prepare(
      `SELECT route_stop_id, MAX(COALESCE(client_created_at, server_received_at)) AS at FROM completion_events
        WHERE event_type = 'COMPLETE' AND route_stop_id IN (${q}) GROUP BY route_stop_id`).bind(...stopIds).all().catch(() => ({ results: [] }));
    for (const r of results) doneAt.set(r.route_stop_id, r.at);
    const oq = orderIds.map(() => '?').join(',');
    const o = await db.prepare(
      `SELECT id, service, package, distance_state, distance_fee_cents, extra_work_cents, preferred_driver_id FROM orders WHERE id IN (${oq})`).bind(...orderIds).all().catch(() => ({ results: [] }));
    for (const r of o.results || []) orderInfo.set(r.id, r);
    const it = await db.prepare(`SELECT order_id, package, quantity, custom_pieces FROM order_items WHERE order_id IN (${oq}) ORDER BY seq`).bind(...orderIds).all().catch(() => ({ results: [] }));
    for (const r of it.results || []) { if (!itemsByOrder.has(r.order_id)) itemsByOrder.set(r.order_id, []); itemsByOrder.get(r.order_id).push(r); }
    const sp = await db.prepare(
      `SELECT order_id, UPPER(COALESCE(payment_method, '')) AS method, SUM(received_cents) AS cents FROM revenue_entries
        WHERE order_id IN (${oq}) AND status <> 'VOID' AND data_mode = 'PRODUCTION' AND COALESCE(payment_method, '') <> ''
        GROUP BY order_id, UPPER(COALESCE(payment_method, ''))`).bind(...orderIds).all().catch(() => ({ results: [] }));
    for (const r of sp.results || []) { if (!splitByOrder.has(r.order_id)) splitByOrder.set(r.order_id, []); splitByOrder.get(r.order_id).push({ method: r.method, cents: Number(r.cents) || 0 }); }
  }
  const PKG = { FRESHMAN: 'Freshman', SOPHOMORE: 'Sophomore', JUNIOR: 'Junior', SENIOR: 'Senior', CUSTOM: 'Custom' };
  const methodWords = (m) => ({ CASH: 'cash', CHECK: 'check', VENMO: 'Venmo', ZELLE: 'Zelle', SPLIT: 'two ways', UNPAID: 'unpaid', WRITTEN_OFF: 'written off', UNRECORDED: 'not recorded' })[String(m || '').toUpperCase()] || String(m || '').toLowerCase();
  const electronic = (m) => m === 'VENMO' || m === 'ZELLE';
  const firstNameOfDriver = (id, fallback) => firstOf(names.get(id) || fallback);
  const customers = allStops.map((s) => {
    const oi = orderInfo.get(s.order_id) || {};
    const items = itemsByOrder.get(s.order_id) || [];
    const itemWords = items.length
      ? items.map((i) => (Number(i.quantity) > 1 ? i.quantity + ' ' : '') + (PKG[i.package] || i.package) + (i.package === 'CUSTOM' && i.custom_pieces ? ' (' + i.custom_pieces + ' pieces)' : '')).join(' + ')
      : (PKG[oi.package] || oi.package || 'Order');
    const fee = String(oi.distance_state || '').toUpperCase() === 'FEE_ACCEPTED' ? cents(oi.distance_fee_cents) : 0;
    const service = oi.service ? String(oi.service).toLowerCase() : null;
    /* extra-work-hourly-1: timed extra work by the hour is part of what they owed, and said ("$39 extra work"). */
    const extra = cents(oi.extra_work_cents);
    const orderWords = itemWords + (service ? ', ' + service : '') + (fee > 0 ? ', ' + textMoney(fee) + ' fee' : '') +
      (extra > 0 ? ', ' + textMoney(extra) + ' extra work' : '');
    const method = String(s.method || '').toUpperCase();
    const physical = method === 'CASH' || method === 'CHECK';
    const settledHere = ['VERIFIED', 'RECONCILED'].includes(String(s.reconciliation_status || '').toUpperCase());
    let how = [];
    const split = splitByOrder.get(s.order_id) || [];
    /* split-pay-1: a delivery the driver recorded as paid two ways says each way, with HSF's part of each. */
    const paidTwoWays = method === 'SPLIT' && Array.isArray(s.parts) && s.parts.length > 0;
    if (paidTwoWays) how = s.parts.map((x) => ({ method: x.method, words: methodWords(x.method), cents: x.amount_cents,
      tip_cents: x.tip_cents, checked: !!x.settled }));
    else if (split.length >= 2) how = split.map((x) => ({ method: x.method, words: methodWords(x.method), cents: x.cents }));
    else if (s.collected_cents > 0 || (s.reported_cents !== null && s.reported_cents !== undefined)) how = [{ method, words: methodWords(method), cents: s.collected_cents }];
    else if (method && method !== 'UNRECORDED') how = [{ method, words: methodWords(method), cents: 0 }];
    let state = 'PAID';
    /* The order's money is collected on another stop (a trip, or the part of a split that collects): nothing is owed
       here, and the order is counted once, on that stop (split-order-1). */
    if (s.paid_on_other_stop && !(s.expected_cents > 0) && !(s.collected_cents > 0)) {
      state = 'NO_PAYMENT_DUE';
      how = [{ method: 'OTHER_STOP', words: s.collector_name ? 'collected by ' + firstNameOfDriver(null, s.collector_name)
        : 'collected on the last trip', cents: 0 }];
    }
    else if (s.written_off) state = 'WRITTEN_OFF';
    else if (paidTwoWays) {
      state = s.parts.some((x) => electronic(x.method) && !x.settled) ? 'NOT_CHECKED'
        : (s.collected_cents < s.expected_cents ? (s.collected_cents > 0 ? 'PART_PAID' : 'NOT_PAID') : 'PAID');
    }
    else if (electronic(method) && !settledHere) state = 'NOT_CHECKED';
    else if (!method || method === 'UNPAID' || method === 'UNRECORDED') state = 'NOT_PAID';
    else if (s.collected_cents < s.expected_cents) state = s.collected_cents > 0 ? 'PART_PAID' : 'NOT_PAID';
    const holder = paidTwoWays
      ? (Number(s.physical_cents || 0) > 0 ? (s.physical_received ? 'Lyle' : firstNameOfDriver(s.driver_id, s.driver_name)) : null)
      : physical && s.collected_cents > 0
      ? (String(s.custody_state || '') === 'RECEIVED' ? 'Lyle' : firstNameOfDriver(s.driver_id, s.driver_name)) : null;
    /* A split counts its cash part (as cash always is, with the driver or not) and the electronic parts somebody saw. */
    const splitReceived = paidTwoWays
      ? s.parts.reduce((n, x) => n + (x.method === 'CASH' || x.method === 'CHECK' ? Number(x.amount_cents || 0)
          : (x.settled ? Number(x.verified_amount_cents ?? x.amount_cents ?? 0) : 0)), 0) : null;
    return {
      route_stop_id: s.route_stop_id, order_id: s.order_id, name: s.customer_name || 'A customer', order: orderWords,
      driver_first: firstNameOfDriver(s.driver_id, s.driver_name), driver_id: s.driver_id,
      due_cents: s.expected_cents,
      received_cents: paidTwoWays ? Math.min(splitReceived, s.expected_cents)
        : state === 'NOT_CHECKED' ? 0 : Math.min(s.collected_cents, s.expected_cents),
      split: paidTwoWays || undefined,
      not_checked_cents: paidTwoWays ? s.parts.filter((x) => electronic(x.method) && !x.settled).reduce((n, x) => n + Number(x.amount_cents || 0), 0) : undefined,
      reported_cents: s.reported_cents, how, state, method, tip_cents: s.tip_cents, cash_holder: holder,
      done_at: doneAt.get(s.route_stop_id) || null, _seq: s.stop_sequence, _route: s.route_id
    };
  }).sort((a, b) => String(a.done_at || '~').localeCompare(String(b.done_at || '~')) || String(a._route).localeCompare(String(b._route)) || a._seq - b._seq)
    .map(({ _seq, _route, ...c }) => c);
  const revenue = customers.filter((c) => (c.state !== 'NOT_CHECKED' || c.split) && c.state !== 'WRITTEN_OFF').reduce((n, c) => n + Math.min(c.received_cents, c.due_cents), 0);
  const notChecked = customers.filter((c) => c.state === 'NOT_CHECKED');

  /* ---- cash, per driver ---- */
  const cashDrivers = byDriver.drivers.map((card) => {
    const f = cashFacts(card);
    const live = handovers.get(card.driver_id) || null;
    const handed = live ? Number(live.amount_cents) : (f.received_cents > 0 ? f.received_cents : null);
    const expected = f.collected_cents;
    const state = expected === 0 && handed === null ? 'NONE'
      : handed === null ? 'WAITING' : (handed === expected ? 'CONFIRMED' : 'MISMATCH');
    return {
      driver_id: card.driver_id, first_name: firstNameOfDriver(card.driver_id, card.driver_name), collected_cents: expected,
      tips_cash_kept_cents: card.tips_cash_kept_cents || 0, expected_back_cents: expected, handed_cents: handed,
      handed_source: live ? live.source : (handed !== null ? 'PER_DELIVERY' : null), state,
      short_cents: handed !== null ? Math.max(0, expected - handed) : 0, over_cents: handed !== null ? Math.max(0, handed - expected) : 0,
      unknown_deliveries: f.unknown_deliveries
    };
  });
  const cashWithLyle = cashDrivers.reduce((n, c) => n + (c.handed_cents || 0), 0);

  /* ---- drivers ---- */
  const referralBy = new Map();
  for (const r of referralsAll) { if (!referralBy.has(r.driver_id)) referralBy.set(r.driver_id, []); referralBy.get(r.driver_id).push(r); }
  const driverLines = [];
  for (const driverId of ids) {
    const display = names.get(driverId) || 'Driver';
    const first = firstOf(display);
    const facts = routeFactRows.filter((f) => f.driver_id === driverId);
    const card = byDriver.drivers.find((d) => String(d.driver_id) === String(driverId)) || null;
    const row = co.get(driverId) || null;
    const ledger = ledgerAll.filter((l) => l.driver_id === driverId && l.work_date === date);
    const comps = ledger.filter((l) => l.comp_id);
    const locked = comps.some((l) => l.paid_cents !== null && l.paid_cents !== undefined);
    const typed = ledger.find((l) => l.work_source === 'MANUAL_CONFIRMED' || l.work_source === 'CORRECTION') || null;
    const hasRoute = facts.length > 0;

    /* start: his edit, else the barn time Bray told him, else the barn tap, else the truck leaving */
    let startAt = null, startWords = null, startSource = null, startTold = null;
    if (hasRoute) {
      const starts = facts.map((f) => payStartFrom(f, policy.basis)).filter((s) => s.at);
      const best = starts.slice().sort((a, b) => ms(a.at) - ms(b.at))[0] || null;
      if (best) {
        startAt = best.at;
        startSource = row && row.told_start_at ? 'EDITED' : (best.used === 'TOLD_BARN_TIME' ? (best.told && best.told.source) || 'TOLD' : best.used);
        startWords = startSource === 'DRIVER_GROUP_TEXT' ? 'the group text you sent' : startSource === 'APPROVED_PLAN' ? 'the plan'
          : startSource === 'ROUTE_FROZEN' ? 'the barn time on his phone, set when the route was sent'
          : startSource === 'CLOSEOUT_EDIT' || startSource === 'EDITED' ? 'you set it' : startSource === 'BARN_ARRIVAL' ? 'he got to the barn (nobody told him a time)'
          : startSource === 'ROUTE_DEPARTURE'
            ? (best.told_after_departure && best.told
              ? 'the truck left the barn before his told time (' + (best.told.clock || '') + ')'
              : 'the truck left the barn (no told time, no barn tap)')
          : null;
        /* The told time itself, so the close-out shows the same time his phone and the plan did (finding 7). */
        if (best.told && best.told.clock) startTold = best.told.clock;
      }
      if (row && row.told_start_at) { startAt = row.told_start_at; startSource = 'EDITED'; startWords = 'you set it'; }
    }
    /* end: the driver's finish tap proposes it; Bray's confirmed/changed end is the official one */
    /* A finish or return tap long after his last door (ops-fixes-1) is not proposed silently: lateEnd carries the tap and
       the two ends worked out from the door, and the owner picks (or his earlier answer on MONEY is the proposal). */
    let proposedEnd = null, proposedWords = null, lateEnd = null, endStated = false, pickRequired = false;
    if (hasRoute) {
      const judged = await dayEndJudgement(db, facts, { doors: doorsAll, measured: measuredAll });
      if (judged.proposed_at) { proposedEnd = judged.proposed_at; proposedWords = judged.words; }
      lateEnd = judged.late; endStated = !!judged.stated; pickRequired = judged.pick_required;
    }
    const officialEnd = row ? row.official_end_at : null;
    const endConfirmed = !!officialEnd;
    const endUsed = officialEnd || proposedEnd;

    /* hours */
    let minutes = null, hoursKind = null;
    const ledgerMinutes = comps.length ? comps.reduce((n, l) => n + Number(l.comp_minutes || 0), 0) : null;
    if (hasRoute) {
      const live = minutesBetween(startAt, endUsed);
      if (locked) { minutes = ledgerMinutes; hoursKind = 'RECORDED'; }
      else if (typed && typed.work_source !== 'APP_DERIVED') { minutes = Number(typed.work_minutes); hoursKind = 'TYPED'; }
      else { minutes = live !== null && date >= PAY_QUARTER_HOUR_FROM ? roundQuarterHour(live) : live; hoursKind = live === null ? 'UNKNOWN' : 'TIMES'; }
    } else if (ledger.length) {
      minutes = ledger.reduce((n, l) => n + Number(l.work_minutes || 0), 0); hoursKind = 'TYPED';
    }
    const timesMinutes = hasRoute ? minutesBetween(startAt, endUsed) : null;
    const labor = locked ? comps.reduce((n, l) => n + Number(l.base_cents || 0), 0)
      : (minutes === null ? null : owedFrom({ minutes, hourlyCents: rate }).base_cents);
    const adjustment = comps.reduce((n, l) => n + Number(l.adjustment_cents || 0), 0);
    const adjustmentReason = (comps.find((l) => l.adjustment_cents) || {}).adjustment_reason || null;

    /* review incentives (named), by the delivery's day */
    const compIds = new Set(comps.map((l) => l.comp_id));
    /* A BONUS IS PAID EXACTLY ONCE (books-rhythm-1). One the owner already paid outside the pay ledger (PAID with no pay
       record: "already paid by hand", or sent with CLOSE THE BOOKS for a day that was already paid) never counts again,
       on its own day or riding late on a later one. */
    const reviewRows = bonusesAll.filter((b) => b.driver_id === driverId && b.route_date && (
      b.route_date === date || (b.route_date < date && closedSet.has(b.route_date) && !b.compensation_id && b.status === 'EARNED') || compIds.has(b.compensation_id)));
    const reviewItems = reviewRows.map((b) => {
      const stampedElsewhere = b.compensation_id && !compIds.has(b.compensation_id);
      const paidOutside = b.status === 'PAID' && !b.compensation_id;
      return { bonus_id: b.bonus_id, match_id: b.match_id, order_id: b.order_id || null, customer_name: b.customer_name || b.reviewer_name, reviewer_name: b.reviewer_name,
        cents: Number(b.amount_cents) || 0, counts: !stampedElsewhere && !paidOutside, late: b.route_date !== date, route_date: b.route_date,
        status: b.status, compensation_id: b.compensation_id || null, paid_outside: paidOutside };
    });
    const reviewCents = reviewItems.filter((r) => r.counts).reduce((n, r) => n + r.cents, 0);

    /* referral bonuses (named), by the day the referred order was delivered */
    const referralItems = (referralBy.get(driverId) || []).map((r) => {
      const preRule = r.delivered_date < REFERRAL_BONUS_FROM;
      const granted = r.in_ledger && !r.void;
      const stampedElsewhere = r.compensation_id && !compIds.has(r.compensation_id);
      return { order_id: r.order_id, customer_name: r.customer_name, cents: r.cents, pre_rule: preRule, granted, void: r.void,
        counts: !!r.cents && !stampedElsewhere && (granted || !preRule), can_toggle: preRule && !r.compensation_id && !!r.cents, bonus_id: r.bonus_id };
    });
    const referralCents = referralItems.filter((r) => r.counts).reduce((n, r) => n + r.cents, 0);

    /* tips: what he kept versus what HSF holds for him */
    const tipsRecorded = card ? Number(card.tips_cents || 0) : 0;
    const held = heldByDriver.get(driverId) || 0;
    const split = tipSplit({ recordedCents: tipsRecorded, hsfHoldsCents: held });
    const tipPaid = row && row.tip_paid_cents ? Number(row.tip_paid_cents) : 0;
    const tipOwed = Math.max(0, split.hsf_holds_cents - tipPaid);
    const tipStops = (card ? card.stops : []).filter((s) => Number(s.tip_cents) > 0);
    let tipWords = null;
    if (tipOwed > 0 || split.kept_by_driver_cents > 0) {
      if (tipStops.length === 1) {
        const name = lastOf(tipStops[0].customer_name);
        tipWords = split.kept_by_driver_cents > 0
          ? 'rest of the ' + name + ' tip, you kept ' + textMoney(split.kept_by_driver_cents) + ' of the ' + textMoney(split.recorded_cents)
          : name;
      } else if (split.kept_by_driver_cents > 0) tipWords = 'you kept ' + textMoney(split.kept_by_driver_cents) + ' in cash tips';
    }

    const payTotal = (labor || 0) + adjustment + reviewCents + referralCents;
    /* Gas Bray passes on for the day (0108): sent with the pay, its own expense category, never in the wage record. */
    const gas = row && row.gas_cents ? Math.max(0, Number(row.gas_cents)) : 0;
    const paidCents = comps.reduce((n, l) => n + Number(l.paid_cents || 0), 0);
    const owedCents = comps.reduce((n, l) => n + Number(l.owed_cents || 0), 0);
    const payRemaining = locked ? Math.max(0, owedCents - paidCents) : payTotal;
    const payState = comps.length && comps.every((l) => l.payment_status === 'PAID') ? 'PAID'
      : (comps.some((l) => l.payment_status === 'PARTIAL' || (l.paid_cents || 0) > 0) ? 'PART_PAID' : 'UNPAID');
    const paidWords = payState === 'PAID' ? 'PAID' : payState === 'PART_PAID' ? 'PART PAID' : 'NOT PAID';
    const paidAt = (comps.find((l) => l.paid_at) || {}).paid_at || null;
    const paidMethod = (comps.find((l) => l.paid_method) || {}).paid_method || null;

    const dayLine = {
      date, driver_id: driverId, first_name: first, has_route: hasRoute,
      start_at: startAt, start_clock: clockOf(startAt), start_source: startSource, start_words: startWords,
      told_edited: !!(row && row.told_start_at),
      told_clock: startTold,
      proposed_end_at: proposedEnd, proposed_end_clock: clockOf(proposedEnd), proposed_words: proposedWords,
      official_end_at: officialEnd, official_end_clock: clockOf(officialEnd), end_confirmed: endConfirmed,
      late_end: lateEnd, end_stated: endStated, end_pick_required: pickRequired && !endConfirmed && !locked,
      end_clock: clockOf(endUsed), minutes, hours_kind: hoursKind, hours_words: minutes === null ? null : hoursWords(minutes),
      times_minutes: timesMinutes, typed_minutes: typed ? Number(typed.work_minutes) : null,
      typed_differs: !!(typed && hasRoute && timesMinutes !== null && Math.abs(Number(typed.work_minutes) - timesMinutes) > 1),
      labor_cents: labor === null ? 0 : labor, labor_known: labor !== null,
      adjustment_cents: adjustment, adjustment_reason: adjustmentReason,
      review_cents: reviewCents, review_items: reviewItems, review_names: reviewItems.filter((r) => r.counts).map((r) => lastOf(r.customer_name)).sort(),
      referral_cents: referralCents, referral_items: referralItems, referral_names: referralItems.filter((r) => r.counts).map((r) => lastOf(r.customer_name)).sort(),
      tips_recorded_cents: split.recorded_cents, tips_kept_cents: split.kept_by_driver_cents, tip_hsf_holds_cents: split.hsf_holds_cents,
      tip_paid_cents: tipPaid, tip_owed_cents: tipOwed, tip_words: tipWords,
      gas_cents: gas,
      pay_total_cents: payTotal, pay_remaining_cents: payRemaining, total_with_tip_cents: payTotal + tipOwed + (payState === 'PAID' ? 0 : gas),
      comp_ids: comps.map((l) => l.comp_id), locked, paid_state: payState, paid_word: paidWords, paid_at: paidAt, paid_method: paidMethod,
      paid_cents: paidCents, owed_cents: owedCents,
      ledger_differs: locked && payTotal !== owedCents
    };
    driverLines.push(dayLine);
  }

  /* ---- other days that could ride in the same text (a driver paid for Saturday and Sunday together) ---- */
  const alsoByDriver = new Map();
  for (const l of ledgerAll) {
    if (l.work_date === date || !l.comp_id) continue;
    if (!(l.payment_status === 'OWED' || l.payment_status === 'PARTIAL')) continue;
    if (!alsoByDriver.has(l.driver_id)) alsoByDriver.set(l.driver_id, []);
    alsoByDriver.get(l.driver_id).push(l);
  }

  /* the unpaid hours of those days, as day lines (typed hours: labor from the pay record, no bonuses of their own) */
  const otherDayLine = (l) => {
    const first = firstOf(names.get(l.driver_id) || '');
    const labor = Number(l.base_cents || 0), adj = Number(l.adjustment_cents || 0);
    return {
      date: l.work_date, driver_id: l.driver_id, first_name: first, has_route: false, comp_ids: [l.comp_id],
      start_clock: clockOf(l.start_at), end_clock: clockOf(l.end_at), minutes: Number(l.comp_minutes || 0), hours_words: hoursWords(Number(l.comp_minutes || 0)),
      hours_kind: 'TYPED', labor_cents: labor, labor_known: true, adjustment_cents: adj, adjustment_reason: l.adjustment_reason || null,
      review_cents: 0, review_items: [], review_names: [], referral_cents: 0, referral_items: [], referral_names: [],
      bonus_cents: Number(l.bonus_cents || 0), tip_owed_cents: 0, tip_words: null,
      pay_total_cents: Number(l.owed_cents || 0), pay_remaining_cents: Math.max(0, Number(l.owed_cents || 0) - Number(l.paid_cents || 0)),
      total_with_tip_cents: Number(l.owed_cents || 0), paid_state: l.payment_status === 'PARTIAL' ? 'PART_PAID' : 'UNPAID',
      paid_cents: Number(l.paid_cents || 0), owed_cents: Number(l.owed_cents || 0), locked: false, other_day: true
    };
  };
  const includeSet = include === undefined ? null : new Set(include);
  for (const d of driverLines) {
    const also = (alsoByDriver.get(d.driver_id) || []).map(otherDayLine);
    d.also_owed = also.map((a) => ({ date: a.date, short_date: shortDate(a.date), weekday: weekdayOf(a.date), minutes: a.minutes, hours_words: a.hours_words,
      labor_cents: a.labor_cents, owed_cents: a.owed_cents, remaining_cents: a.pay_remaining_cents, comp_id: a.comp_ids[0],
      included: includeSet ? includeSet.has(a.date) : true }));
    const self = { ...d };
    d.text_days = [self, ...also.filter((a) => (includeSet ? includeSet.has(a.date) : true))].sort((x, y) => x.date.localeCompare(y.date));
    d.text = driverText(d.first_name, d.text_days, { rate });
    d.to_send_cents = d.text_days.reduce((n, x) => n + (x === self ? d.pay_remaining_cents + d.tip_owed_cents + (d.paid_state === 'PAID' ? 0 : d.gas_cents) : x.pay_remaining_cents), 0);
    d.total_text_cents = d.text_days.reduce((n, x) => n + x.total_with_tip_cents, 0);
    d.included_dates = d.text_days.filter((x) => x.date !== date).map((x) => x.date);
  }
  driverLines.sort((a, b) => a.first_name.localeCompare(b.first_name));

  /* ---- reviews: this day's, and the open list ---- */
  const dayReviews = [];
  for (const d of driverLines) for (const r of d.review_items) dayReviews.push({ ...r, driver_first: d.first_name });
  const open = await unresolvedReviews(db, { now });

  /* ---- the expense line(s) ---- */
  const parts = (lines) => [
    { category: CATEGORY.LABOR, cents: lines.reduce((n, d) => n + d.labor_cents + d.adjustment_cents, 0) },
    { category: CATEGORY.REVIEW, cents: lines.reduce((n, d) => n + d.review_cents, 0) },
    { category: CATEGORY.REFERRAL, cents: lines.reduce((n, d) => n + d.referral_cents, 0) },
    { category: CATEGORY.GAS, cents: lines.reduce((n, d) => n + (d.gas_cents || 0), 0) }
  ];
  const expenseDates = new Map();
  expenseDates.set(date, parts(driverLines));
  for (const d of driverLines) for (const x of d.text_days) {
    if (x.date === date) continue;
    const cur = expenseDates.get(x.date) || [{ category: CATEGORY.LABOR, cents: 0 }, { category: CATEGORY.REVIEW, cents: 0 }, { category: CATEGORY.REFERRAL, cents: 0 }, { category: CATEGORY.GAS, cents: 0 }];
    cur[0].cents += x.labor_cents + x.adjustment_cents;
    expenseDates.set(x.date, cur);
  }
  const expenseLines = [...expenseDates.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([d, p]) => ({ date: d, short_date: shortDate(d), text: expenseLine(d, p), parts: p.filter((x) => x.cents > 0), main: d === date }))
    .filter((e) => e.text);

  /* ---- checks: only what is wrong ---- */
  const checks = [];
  const closeout = dm.closeout || {};
  for (const d of driverLines) {
    if (d.end_pick_required) {
      const L = d.late_end;
      checks.push({ kind: 'END_NOT_CONFIRMED', late_end_tap: true, driver_id: d.driver_id, blocking: true, step: 'drivers',
        text: d.first_name + '’s ' + L.tap_words.replace(/^his /, '') + ' (' + L.tap_clock + ') came ' + L.gap_words + ' after his last door (' +
          L.last_door_clock + '). Pick his end: ' + (L.returned_clock ? L.returned_clock + ' if he drove back, ' : '') + L.home_clock +
          ' if he went home, or ' + L.tap_clock + '.' });
    } else if (d.has_route && !d.end_confirmed && !d.locked) {
      checks.push(d.proposed_end_at
        ? { kind: 'END_NOT_CONFIRMED', driver_id: d.driver_id, blocking: true, step: 'drivers', text: d.first_name + '’s end time needs your OK (' + d.proposed_end_clock + ').' }
        : { kind: 'MISSING_END', driver_id: d.driver_id, blocking: true, step: 'drivers', text: d.first_name + ' never finished the day, so there is no end time. Enter it.' });
    }
    if (d.has_route && d.hours_kind === 'UNKNOWN' && d.proposed_end_at && !d.locked) {
      checks.push({ kind: 'HOURS_UNKNOWN', driver_id: d.driver_id, blocking: true, step: 'drivers', text: 'HSF cannot work out ' + d.first_name + '’s hours. Set his start time.' });
    }
    if (!d.has_route && d.minutes === null && d.referral_cents === 0 && d.review_cents === 0) continue;
    if (d.total_with_tip_cents > 0 && !(d.paid_state === 'PAID' && d.tip_owed_cents === 0)) {
      checks.push({ kind: 'DRIVER_NOT_PAID', driver_id: d.driver_id, blocking: true, step: 'drivers', text: d.first_name + ' is not marked paid yet.' });
    }
    if (d.ledger_differs) {
      checks.push({ kind: 'PAID_DIFFERS', driver_id: d.driver_id, blocking: false, step: 'drivers',
        text: d.first_name + ' was paid ' + dollars(d.owed_cents) + ', and this screen works out ' + dollars(d.pay_total_cents) + '. What was paid stands.' });
    }
  }
  for (const c of cashDrivers) {
    if (c.state === 'WAITING') checks.push({ kind: 'CASH_NOT_CONFIRMED', driver_id: c.driver_id, blocking: true, step: 'cash', text: 'Cash from ' + c.first_name + ' (' + dollars(c.expected_back_cents) + ') is not confirmed.' });
    if (c.state === 'MISMATCH') checks.push({ kind: 'CASH_MISMATCH', driver_id: c.driver_id, blocking: true, step: 'cash',
      text: c.first_name + ' handed over ' + dollars(c.handed_cents) + ' and the day says ' + dollars(c.expected_back_cents) + (c.short_cents ? ': ' + dollars(c.short_cents) + ' short.' : ': ' + dollars(c.over_cents) + ' over.') });
  }
  if (notChecked.length) checks.push({ kind: 'PAYMENT_NOT_VERIFIED', blocking: true, step: 'customers',
    text: notChecked.length + (notChecked.length === 1 ? ' Venmo or Zelle payment' : ' Venmo or Zelle payments') + ' not checked in the account yet (' + dollars(notChecked.reduce((n, c) => n + (c.not_checked_cents ?? c.reported_cents), 0)) + ').' });
  const noAmount = Number((closeout.amount_unreported || {}).deliveries || 0);
  if (noAmount) checks.push({ kind: 'AMOUNT_NOT_RECORDED', blocking: true, step: 'customers', text: noAmount + (noAmount === 1 ? ' delivery has' : ' deliveries have') + ' no payment amount recorded.' });
  const cashNoAmount = cashDrivers.reduce((n, c) => n + c.unknown_deliveries, 0);
  if (cashNoAmount) checks.push({ kind: 'CASH_AMOUNT_NOT_RECORDED', blocking: true, step: 'cash', text: cashNoAmount + (cashNoAmount === 1 ? ' cash delivery has' : ' cash deliveries have') + ' no amount recorded.' });
  const unresolvedHold = open.filter((r) => !r.deferred);
  if (unresolvedHold.length) checks.push({ kind: 'UNMATCHED_REVIEW', blocking: true, step: 'reviews',
    text: unresolvedHold.length + (unresolvedHold.length === 1 ? ' review is' : ' reviews are') + ' not matched to a customer yet.' });
  /* What the day review used to list under "Needs a decision" and the close-out must not lose: a delivery nobody recorded or called off
     (it holds the close), and a custom count far from its estimate that nobody has reviewed (it is named, it decides nothing). */
  const { results: unaccounted = [] } = await db.prepare(
    `SELECT s.order_id, o.customer_name, s.status FROM route_stops s
       JOIN routes r ON r.id = s.route_id LEFT JOIN orders o ON o.id = s.order_id
      WHERE r.route_date = ? AND r.status = 'APPROVED' AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND UPPER(COALESCE(s.status, '')) NOT IN ('COMPLETE', 'CANCELED')`).bind(date).all().catch(() => ({ results: [] }));
  for (const u of unaccounted) {
    checks.push({ kind: 'DELIVERY_UNACCOUNTED', blocking: true, step: 'customers', order_id: u.order_id,
      text: (u.customer_name || 'A customer') + ' was on a route and nobody recorded the delivery or called it off.' });
  }
  /* A DELIVERY HELD FOR A DRIVER (day-recovery-1) is still owed: the day does not close over it. Give it a driver, or say
     why it no longer needs one (moved to another day, canceled). */
  for (const h of await activeHolds(db, date).catch(() => [])) {
    checks.push({ kind: 'HELD_STOP', blocking: true, step: 'customers', order_id: h.order_id,
      text: (h.customer_name || 'A customer') + ' is still waiting for a driver. Give the delivery a driver, or move it to another day.' });
  }
  const deviations = await openDeviationsOn(db, date).catch(() => []);
  for (const dv of deviations) {
    checks.push({ kind: 'CUSTOM_COUNT_DEVIATION', blocking: false, step: 'customers', order_id: dv.order_id,
      text: (dv.customer_name || 'A custom order') + ': the final count is far from the estimate and nobody has reviewed it.' });
  }
  const owing = (closeout.customer_unpaid || {}).customers || [];
  const notes = owing.map((c) => ({ kind: 'CUSTOMER_OWES', blocking: false, step: 'customers', text: c.name + ' still owes ' + dollars(c.cents) + ' (the day can close with it; it stays on MONEY until paid).' }));

  const blocking = checks.filter((c) => c.blocking);
  const closed = !!closedRow || !!settled;
  return {
    date, short_date: shortDate(date), weekday: weekdayOf(date), rate_cents: rate,
    closed, closed_at: closedRow ? closedRow.closed_at : (settled ? settled.completed_at : null), closed_by: closedRow ? closedRow.closed_by : (settled ? settled.completed_by : null),
    closed_expense_line: closedRow ? closedRow.expense_line : null,
    deliveries: customers.length,
    customers: { rows: customers, revenue_cents: revenue, tips_cents: customers.reduce((n, c) => n + c.tip_cents, 0), cash_with_lyle_cents: cashWithLyle,
      not_checked_cents: notChecked.reduce((n, c) => n + (c.not_checked_cents ?? c.reported_cents), 0), owing: owing.map((c) => ({ name: c.name, cents: c.cents })) },
    cash: { drivers: cashDrivers, with_lyle_cents: cashWithLyle, all_confirmed: cashDrivers.every((c) => c.state === 'CONFIRMED' || c.state === 'NONE') },
    drivers: driverLines,
    reviews: { for_day: dayReviews, open, paste_hint: 'Paste Google’s review list here.' },
    expense_lines: expenseLines,
    checks: [...checks, ...notes],
    can_close: !closed && blocking.length === 0 && (driverLines.length > 0 || customers.length > 0),
    summary: {
      revenue_cents: revenue, tips_cents: customers.reduce((n, c) => n + c.tip_cents, 0), cash_with_lyle_cents: cashWithLyle,
      labor_cents: driverLines.reduce((n, d) => n + d.labor_cents + d.adjustment_cents, 0),
      review_cents: driverLines.reduce((n, d) => n + d.review_cents, 0), referral_cents: driverLines.reduce((n, d) => n + d.referral_cents, 0),
      gas_cents: driverLines.reduce((n, d) => n + (d.gas_cents || 0), 0),
      tips_to_send_cents: driverLines.reduce((n, d) => n + d.tip_owed_cents, 0),
      to_send_cents: driverLines.reduce((n, d) => n + d.to_send_cents, 0)
    }
  };
}

/* ------------------------------------------------------------------ WHAT A PERSON SAYS */

const clockToHhmm = (c) => {
  const s = String(c || '').trim();
  let m = /^(\d{1,2}):(\d{2})\s*(am|pm)?$/i.exec(s);
  if (m) {
    let h = Number(m[1]); const mm = m[2];
    if (m[3]) { h = h % 12 + (m[3].toLowerCase() === 'pm' ? 12 : 0); }
    if (h > 23) return null;
    return String(h).padStart(2, '0') + ':' + mm;
  }
  m = /^(\d{1,2})\s*(am|pm)$/i.exec(s);
  if (m) return String(Number(m[1]) % 12 + (m[2].toLowerCase() === 'pm' ? 12 : 0)).padStart(2, '0') + ':00';
  return null;
};
export const instantOfClock = (date, clock) => { const hh = clockToHhmm(clock); return hh ? businessInstant(date, hh) : null; };

async function upsertDriverRow(db, date, driverId, set, ts) {
  await db.prepare(`INSERT INTO day_closeout_drivers (delivery_date, driver_id, updated_at) VALUES (?, ?, ?) ON CONFLICT(delivery_date, driver_id) DO NOTHING`).bind(date, driverId, ts).run();
  const cols = Object.keys(set);
  await db.prepare(`UPDATE day_closeout_drivers SET ${cols.map((c) => c + ' = ?').join(', ')}, updated_at = ? WHERE delivery_date = ? AND driver_id = ?`)
    .bind(...cols.map((c) => set[c]), ts, date, driverId).run();
}

/* "He was told 7:00 AM": Bray edits the told barn time. `clock` null clears the edit (the sent text / plan is read again). */
export async function setToldStart(db, { date, driverId, clock = null, by = 'operator' }) {
  const ts = nowIso();
  let at = null;
  if (clock !== null && clock !== '') {
    at = instantOfClock(date, clock);
    if (!at) return { ok: false, code: 'BAD_TIME', message: 'Type the time like 7:00 AM.' };
  }
  await upsertDriverRow(db, date, driverId, { told_start_at: at }, ts);
  await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'CLOSEOUT_TOLD_START_SET', entityType: 'driver', entityId: driverId, after: { date, told_start_at: at } }).catch(() => null);
  return { ok: true, told_start_at: at };
}

/* The official end: CONFIRM takes the end the app proposed (the driver's finish tap); CHANGE takes the time Bray types. */
export async function setOfficialEnd(db, { date, driverId, mode, clock = null, pick = null, by = 'operator' }) {
  const ts = nowIso();
  let at = null, basis = null;
  const { results = [] } = await factsStatement(db,
    `r.route_date = ? AND r.driver_id = ? AND r.status = 'APPROVED' AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'`, [date, driverId],
    { select: 'r.planned_schedule_json' }).all().catch(() => ({ results: [] }));
  const judged = await dayEndJudgement(db, results);
  const proposed = judged.proposed_at;
  const M = String(mode).toUpperCase();
  if (M === 'CONFIRM') {
    if (!proposed) return { ok: false, code: 'NO_PROPOSED_END', message: 'There is no end time to confirm. Type the time he finished.' };
    /* A LATE TAP IS NEVER CONFIRMED BLIND (ops-fixes-1): the owner picks one of the times shown. */
    if (judged.pick_required) {
      const L = judged.late;
      return { ok: false, code: 'END_PICK_REQUIRED', late_end: L,
        message: L.says + ' Pick his end: ' + (L.returned_clock ? L.returned_clock + ' (drove back), ' : '') + L.home_clock + ' (went home) or ' + L.tap_clock + '.' };
    }
    at = proposed; basis = 'CONFIRMED_PROPOSED';
  } else if (M === 'PICK') {
    const L = judged.late;
    const P = String(pick || '').toUpperCase();
    if (!L) return { ok: false, code: 'NOTHING_TO_PICK', message: 'His end time was not late. Confirm it or type it.' };
    if (P === 'TAP') { at = L.tap_at; basis = 'CONFIRMED_PROPOSED'; }
    else if (P === 'RETURNED') {
      if (!L.returned_at) return { ok: false, code: 'NO_DRIVE_BACK', message: 'HSF does not know his drive back. Type the time he got back.' };
      at = L.returned_at; basis = 'CHANGED';
    } else if (P === 'HOME') { at = L.home_at; basis = 'CHANGED'; }
    else return { ok: false, code: 'PICK_REQUIRED', message: 'Pick TAP, RETURNED or HOME.' };
  } else {
    at = instantOfClock(date, clock);
    if (!at) return { ok: false, code: 'BAD_TIME', message: 'Type the time like 2:44 PM.' };
    /* A finish after midnight is the next calendar morning: if it falls before the start, it is the next day. */
    basis = 'CHANGED';
  }
  const live = await db.prepare(`SELECT * FROM day_closeout_drivers WHERE delivery_date = ? AND driver_id = ?`).bind(date, driverId).first();
  const comp = await db.prepare(
    `SELECT c.paid_cents FROM employee_compensation c WHERE c.driver_id = ? AND c.work_date = ? AND c.status = 'RECORDED' AND c.paid_cents IS NOT NULL LIMIT 1`).bind(driverId, date).first().catch(() => null);
  if (comp) return { ok: false, code: 'ALREADY_PAID', message: 'He is already paid for this day, so his end time cannot change here.' };
  await upsertDriverRow(db, date, driverId, { official_end_at: at, end_basis: basis, end_proposed_at: proposed, end_confirmed_by: by, end_confirmed_at: ts }, ts);
  await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'CLOSEOUT_END_CONFIRMED', entityType: 'driver', entityId: driverId,
    before: live ? { official_end_at: live.official_end_at } : null,
    after: { date, official_end_at: at, basis, proposed, ...(judged.late ? { pick: M === 'PICK' ? String(pick).toUpperCase() : null,
      late_end: { tap_at: judged.late.tap_at, last_door_at: judged.late.last_door_at, returned_at: judged.late.returned_at, home_at: judged.late.home_at } } : {}) } }).catch(() => null);
  return { ok: true, official_end_at: at, basis };
}

/* ------------------------------------------------------------------ PAID */

/* Make the pay ledger say what the screen computed, for one driver and day, while it is still unpaid. Returns the pay record
   (id and owed) or a refusal. A record already paid is evidence and is returned as it is. */
async function ensurePayRecord(db, line, { rate, by, ts }) {
  const ledger = (await ledgerFor(db, [line.driver_id], [line.date]));
  const primary = ledger.find((l) => !String(l.work_notes || '').startsWith('ADDITIONAL: ')) || ledger[0] || null;
  const paidAny = ledger.find((l) => l.comp_id && l.paid_cents !== null && l.paid_cents !== undefined);
  if (paidAny) return { ok: true, comp_id: paidAny.comp_id, locked: true, owed_cents: Number(paidAny.owed_cents) };

  const minutes = line.minutes;
  if (minutes === null || minutes === undefined) return { ok: false, code: 'HOURS_UNKNOWN', message: 'His hours are not known yet.' };
  const bonus = line.review_cents + line.referral_cents;
  const bonusReason = [
    line.review_items.filter((r) => r.counts).length ? line.review_items.filter((r) => r.counts).length + ' five-star review bonus' + (line.review_items.filter((r) => r.counts).length === 1 ? '' : 'es') : null,
    line.referral_cents ? REFERRAL_LABEL + ' ' + textMoney(line.referral_cents) : null
  ].filter(Boolean).join('; ') || null;
  const adj = primary && primary.comp_id ? Number(primary.adjustment_cents || 0) : 0;
  const adjReason = primary && primary.comp_id ? primary.adjustment_reason || null : null;
  const { base_cents, owed_cents } = owedFrom({ minutes, hourlyCents: rate, bonusCents: bonus, adjustmentCents: adj });
  const note = 'DAY CLOSE-OUT ' + shortDate(line.date) + (line.start_clock && line.end_clock ? ': ' + line.start_clock + ' to ' + line.end_clock : ': ' + hoursWords(minutes));

  const stmts = [];
  let workId = primary ? primary.work_id : null;
  let supersededComp = primary && primary.comp_id ? primary.comp_id : null;
  const sameMinutes = primary && Number(primary.work_minutes) === minutes;
  if (primary && primary.comp_id && sameMinutes && Number(primary.hourly_cents) === rate && Number(primary.bonus_cents) === bonus && Number(primary.adjustment_cents || 0) === adj) {
    /* The record already says exactly this: only make sure the bonuses are stamped to it. */
    await stampBonuses(db, line, primary.comp_id);
    return { ok: true, comp_id: primary.comp_id, owed_cents: Number(primary.owed_cents), unchanged: true };
  }
  let newWork = null;
  if (!primary || !sameMinutes) {
    newWork = newId('wrk');
    if (primary) stmts.push(db.prepare(`UPDATE employee_work SET status = 'SUPERSEDED', updated_at = ? WHERE id = ? AND status = 'RECORDED'`).bind(ts, primary.work_id));
    if (supersededComp) stmts.push(db.prepare(`UPDATE employee_compensation SET status = 'SUPERSEDED', updated_at = ? WHERE id = ? AND status = 'RECORDED' AND paid_cents IS NULL`).bind(ts, supersededComp));
    stmts.push(db.prepare(
      `INSERT INTO employee_work (id, driver_id, work_date, work_type, start_at, end_at, minutes, source, route_id, evidence, status, supersedes_id, notes, data_mode,
                                  entered_by, created_at, updated_at)
       VALUES (?, ?, ?, 'DELIVERY_DRIVER', ?, ?, ?, ?, ?, 'STATED', 'RECORDED', ?, ?, 'PRODUCTION', ?, ?, ?)`
    ).bind(newWork, line.driver_id, line.date, line.start_at || null, line.official_end_at || null, minutes, primary ? 'CORRECTION' : 'MANUAL_CONFIRMED',
      (primary && primary.route_id) || null, primary ? primary.work_id : null, note, by, ts, ts));
    workId = newWork;
  } else if (supersededComp) {
    stmts.push(db.prepare(`UPDATE employee_compensation SET status = 'SUPERSEDED', updated_at = ? WHERE id = ? AND status = 'RECORDED' AND paid_cents IS NULL`).bind(ts, supersededComp));
  }
  const compId = newId('cmp');
  stmts.push(db.prepare(
    `INSERT INTO employee_compensation (id, driver_id, work_id, work_date, minutes, hourly_cents, base_cents, bonus_cents, bonus_reason, adjustment_cents, adjustment_reason,
                                        owed_cents, payment_status, source, status, supersedes_id, notes, data_mode, entered_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OWED', ?, 'RECORDED', ?, ?, 'PRODUCTION', ?, ?, ?)`
  ).bind(compId, line.driver_id, workId, line.date, minutes, rate, base_cents, bonus, bonusReason, adj, adjReason, owed_cents,
    supersededComp ? 'CORRECTION' : 'MANUAL_CONFIRMED', supersededComp, note, by, ts, ts));
  await db.batch(stmts);
  await stampBonuses(db, line, compId, supersededComp);
  await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'CLOSEOUT_PAY_RECORD', entityType: 'employee_compensation', entityId: compId,
    before: supersededComp ? { superseded: supersededComp } : null, after: { date: line.date, minutes, base_cents, bonus_cents: bonus, owed_cents, note } }).catch(() => null);
  return { ok: true, comp_id: compId, owed_cents, created: true };
}

/* The review bonuses and referral rows this pay record takes are stamped with it, so no later pay record takes them again. */
async function stampBonuses(db, line, compId, oldCompId = null) {
  const stmts = [];
  if (oldCompId) {
    stmts.push(db.prepare(`UPDATE driver_bonuses SET compensation_id = NULL WHERE compensation_id = ?`).bind(oldCompId));
    stmts.push(db.prepare(`UPDATE driver_referral_bonuses SET compensation_id = NULL WHERE compensation_id = ?`).bind(oldCompId));
  }
  for (const r of line.review_items.filter((x) => x.counts)) {
    stmts.push(db.prepare(`UPDATE driver_bonuses SET compensation_id = ? WHERE id = ? AND (compensation_id IS NULL OR compensation_id = ?)`).bind(compId, r.bonus_id, compId));
  }
  for (const r of line.referral_items.filter((x) => x.counts && x.bonus_id)) {
    stmts.push(db.prepare(`UPDATE driver_referral_bonuses SET compensation_id = ? WHERE id = ? AND (compensation_id IS NULL OR compensation_id = ?)`).bind(compId, r.bonus_id, compId));
  }
  if (stmts.length) await db.batch(stmts);
}

/* PAID: Bray sent the Venmo. Records the pay (and the tip money HSF passed on) for the day and for every other day that rode in
   the same text, as the existing pay ledger records it: one payment per day's pay record, with the amount and the date. */
export async function payDriver(db, date, driverId, { include = undefined, method = 'VENMO', by = 'operator', writeKey = null, paidAt = null, now = Date.now() } = {}) {
  const ts = nowIso();
  const co = await dayCloseout(db, date, { now, include });
  const line = co.drivers.find((d) => String(d.driver_id) === String(driverId));
  if (!line) return { ok: false, code: 'NO_SUCH_DRIVER_DAY', message: 'That driver is not on this day.' };
  if (line.has_route && !line.end_confirmed && !line.locked) return { ok: false, code: 'END_NOT_CONFIRMED', message: 'Confirm ' + line.first_name + '’s end time first.' };
  const rate = co.rate_cents;
  const baseKey = String(writeKey || '').replace(/[^A-Za-z0-9:_.-]/g, '').slice(0, 40) || null;
  const out = { ok: true, days: [], tip_sent_cents: 0 };
  /* Referral rows not yet in the ledger (delivered since the rule) are written before they are stamped. */
  if (line.referral_items.some((r) => r.counts && !r.bonus_id)) {
    await recordReferralBonuses(db, { driverId, now: ts }).catch(() => null);
    const again = await dayCloseout(db, date, { now, include });
    const l2 = again.drivers.find((d) => String(d.driver_id) === String(driverId));
    if (l2) Object.assign(line, { referral_items: l2.referral_items, referral_cents: l2.referral_cents, referral_names: l2.referral_names, pay_total_cents: l2.pay_total_cents });
  }
  for (const dayLine of line.text_days) {
    const dl = dayLine === line || dayLine.date === date ? line : dayLine;
    let compId, owed;
    if (dl.other_day) { compId = dl.comp_ids[0]; owed = dl.owed_cents; }
    else {
      const rec = await ensurePayRecord(db, dl, { rate, by, ts });
      if (!rec.ok) return rec;
      compId = rec.comp_id; owed = rec.owed_cents;
    }
    const comp = await db.prepare(`SELECT owed_cents, paid_cents FROM employee_compensation WHERE id = ?`).bind(compId).first();
    const remaining = Math.max(0, Number(comp.owed_cents) - Number(comp.paid_cents || 0));
    if (remaining > 0) {
      const key = baseKey ? (baseKey + ':' + compId).slice(0, 80) : null;
      const r = await recordPayment(db, { compensation_id: compId, amount: (remaining / 100).toFixed(2), method, paid_at: paidAt || businessDate(now),
        write_key: key && key.length >= 8 ? key : undefined, reason: null }, { identity: by });
      if (r.status !== 200) return { ok: false, code: (r.body && r.body.error && r.body.error.code) || 'NOT_PAID', message: (r.body && r.body.error && r.body.error.message) || 'The payment was not recorded.' };
    }
    out.days.push({ date: dl.date, comp_id: compId, owed_cents: owed, paid_cents: remaining });
  }
  if (line.tip_owed_cents > 0) {
    await upsertDriverRow(db, date, driverId, { tip_paid_cents: line.tip_hsf_holds_cents, tip_paid_at: paidAt || businessDate(now), tip_paid_method: method }, ts);
    out.tip_sent_cents = line.tip_owed_cents;
  }
  await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'CLOSEOUT_DRIVER_PAID', entityType: 'driver', entityId: driverId,
    after: { date, days: out.days, tip_sent_cents: out.tip_sent_cents, method } }).catch(() => null);
  /* A work-only day (hours but no deliveries) that rode in this text is closed by being paid: its expense line is written now. */
  for (const d of out.days) {
    if (d.date === date) continue;
    const delivered = await db.prepare(`SELECT 1 AS x FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE r.route_date = ? AND s.status = 'COMPLETE' LIMIT 1`).bind(d.date).first();
    if (!delivered) await closeWorkOnlyDay(db, d.date, { by, now }).catch(() => null);
  }
  return out;
}

/* ------------------------------------------------------------------ CLOSE OUT DAY */

/* The day's expense parts from the pay ledger: what was actually recorded for the day's pay, by category. */
export async function ledgerExpenseParts(db, date) {
  const comps = await db.prepare(
    `SELECT c.id, c.base_cents, c.adjustment_cents FROM employee_compensation c
      WHERE c.work_date = ? AND c.status = 'RECORDED' AND c.data_mode = 'PRODUCTION'`).bind(date).all().then((r) => r.results || []).catch(() => []);
  const ids = comps.map((c) => c.id);
  let review = 0, referral = 0;
  if (ids.length) {
    const q = ids.map(() => '?').join(',');
    const a = await db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS c FROM driver_bonuses WHERE compensation_id IN (${q}) AND status <> 'VOID'`).bind(...ids).first();
    const b = await db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS c FROM driver_referral_bonuses WHERE compensation_id IN (${q}) AND status <> 'VOID'`).bind(...ids).first();
    review = Number(a && a.c) || 0; referral = Number(b && b.c) || 0;
  }
  const gasRow = await db.prepare(`SELECT COALESCE(SUM(gas_cents), 0) AS c FROM day_closeout_drivers WHERE delivery_date = ? AND gas_cents > 0`).bind(date).first().catch(() => null);
  return [
    { category: CATEGORY.LABOR, cents: comps.reduce((n, c) => n + Number(c.base_cents || 0) + Number(c.adjustment_cents || 0), 0) },
    { category: CATEGORY.REVIEW, cents: review },
    { category: CATEGORY.REFERRAL, cents: referral },
    { category: CATEGORY.GAS, cents: Number(gasRow && gasRow.c) || 0 }
  ];
}

/* HSF's own record: one row per category per day, source DAY_CLOSEOUT. A retry changes the amount of the row that is there and
   never adds a second (the unique index in 0099). Tips are not in it. */
export async function writeExpenseRows(db, date, parts, { by = 'operator' } = {}) {
  const ts = nowIso();
  let written = 0;
  for (const p of parts) {
    if (cents(p.cents) <= 0) continue;
    const desc = (CATEGORY_WORDS[p.category] || p.category).replace(/^./, (c) => c.toUpperCase()) + ' ' + shortDate(date);
    await db.prepare(
      `INSERT INTO expenses (id, amount_cents, description, occurred_at, source, status, data_mode, created_by, created_at, updated_at, business_date, category, notes)
       VALUES (?, ?, ?, ?, 'DAY_CLOSEOUT', 'RECORDED', 'PRODUCTION', ?, ?, ?, ?, ?, ?)
       ON CONFLICT (business_date, category) WHERE source = 'DAY_CLOSEOUT' AND status <> 'VOID' AND data_mode = 'PRODUCTION'
       DO UPDATE SET amount_cents = excluded.amount_cents, updated_at = excluded.updated_at`
    ).bind(newId('exp'), cents(p.cents), desc, businessInstant(date, '12:00') || ts, by, ts, ts, date, p.category, 'Written when the day was closed out. Pay is counted from the pay ledger; tips are never in it.').run();
    written += 1;
  }
  return written;
}

async function closeWorkOnlyDay(db, date, { by, now }) {
  const parts = await ledgerExpenseParts(db, date);
  const line = expenseLine(date, parts);
  if (!line) return null;
  await writeExpenseRows(db, date, parts, { by });
  await db.prepare(`INSERT INTO day_closeouts (delivery_date, closed_at, closed_by, expense_line, summary_json) VALUES (?, ?, ?, ?, ?) ON CONFLICT(delivery_date) DO NOTHING`)
    .bind(date, nowIso(), by, line, JSON.stringify({ work_only: true, parts })).run();
  return line;
}

export async function closeOutDay(db, date, { by = 'operator', now = Date.now() } = {}) {
  const prior = await db.prepare(`SELECT * FROM day_closeouts WHERE delivery_date = ?`).bind(date).first();
  if (prior) return { ok: true, already: true, expense_line: prior.expense_line, closed_at: prior.closed_at };
  const co = await dayCloseout(db, date, { now });
  if (co.closed) return { ok: true, already: true, expense_line: co.closed_expense_line, closed_at: co.closed_at };
  const blocking = co.checks.filter((c) => c.blocking);
  if (blocking.length) return { ok: false, code: 'CHECKS_OPEN', message: 'The day is not clean yet: ' + blocking[0].text, checks: blocking };
  if (!co.drivers.length && !co.customers.rows.length) return { ok: false, code: 'NOTHING_TO_CLOSE', message: 'There is nothing to close on ' + date + '.' };
  const parts = await ledgerExpenseParts(db, date);
  const line = expenseLine(date, parts) || (shortDate(date) + ' - $0.00');
  await writeExpenseRows(db, date, parts, { by });
  const ts = nowIso();
  const summary = { ...co.summary, parts, drivers: co.drivers.map((d) => ({ driver_id: d.driver_id, total_cents: d.pay_total_cents, tip_sent_cents: d.tip_paid_cents })) };
  await db.prepare(`INSERT INTO day_closeouts (delivery_date, closed_at, closed_by, expense_line, summary_json) VALUES (?, ?, ?, ?, ?) ON CONFLICT(delivery_date) DO NOTHING`)
    .bind(date, ts, by, line, JSON.stringify(summary)).run();
  const delivered = co.customers.rows.length > 0;
  if (delivered) {
    const closing = (co.customers.owing || []).map((c) => ({ name: c.name, cents: c.cents }));
    await confirmSettlement(db, date, { by, note: 'DAY CLOSE-OUT', closingWith: closing.length ? closing : null });
  }
  await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'DAY_CLOSED_OUT', entityType: 'delivery_date', entityId: date, after: { expense_line: line, parts } }).catch(() => null);
  return { ok: true, closed: true, expense_line: line, expense_lines: co.expense_lines.map((e) => e.text), closed_at: ts, parts };
}

/* "USE THE TIMES": hours Bray typed earlier differ from the start and end on this screen. They stand (never assume entered hours
   are mistakes); this is Bray saying the times are right. The typed record and its unpaid pay record are superseded and kept,
   the bonuses they took are released, and the screen reads from the times. A paid record is evidence and is not touched. */
export async function useTimes(db, { date, driverId, by = 'operator' }) {
  const ts = nowIso();
  const ledger = (await ledgerFor(db, [driverId], [date])).filter((l) => l.work_source === 'MANUAL_CONFIRMED' || l.work_source === 'CORRECTION');
  if (!ledger.length) return { ok: true, already: true };
  if (ledger.some((l) => l.paid_cents !== null && l.paid_cents !== undefined)) return { ok: false, code: 'ALREADY_PAID', message: 'That day is already paid, so its hours stay as they are.' };
  const stmts = [];
  for (const l of ledger) {
    if (l.comp_id) {
      stmts.push(db.prepare(`UPDATE driver_bonuses SET compensation_id = NULL WHERE compensation_id = ?`).bind(l.comp_id));
      stmts.push(db.prepare(`UPDATE driver_referral_bonuses SET compensation_id = NULL WHERE compensation_id = ?`).bind(l.comp_id));
      stmts.push(db.prepare(`UPDATE employee_compensation SET status = 'SUPERSEDED', updated_at = ? WHERE id = ? AND status = 'RECORDED' AND paid_cents IS NULL`).bind(ts, l.comp_id));
    }
    stmts.push(db.prepare(`UPDATE employee_work SET status = 'SUPERSEDED', updated_at = ? WHERE id = ? AND status = 'RECORDED'`).bind(ts, l.work_id));
  }
  await db.batch(stmts);
  await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'CLOSEOUT_USE_TIMES', entityType: 'driver', entityId: driverId, after: { date, superseded: ledger.map((l) => l.work_id) } }).catch(() => null);
  return { ok: true, superseded: ledger.length };
}
