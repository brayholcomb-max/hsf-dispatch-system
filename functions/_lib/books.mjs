/* CLOSE THE BOOKS (books-rhythm-1, Operator 5.0H.132.0; owner 2026-10-22).
 *
 * Every few days the owner pays his drivers for a run of delivery days at once (Thu-Mon) and copies the books into his
 * Google Sheet. Until now Claude wrote these for him by hand from the app's numbers; this is the app writing them, in his
 * formats, from the facts the day close-out already holds (day-closeout.mjs is the one answer per day; nothing here
 * re-derives pay, tips, reviews or referrals):
 *
 *   1. MONEY IN    each delivered stop's payment: confirm or record it (cash handed in, Venmo/Zelle seen, the tip), or
 *                  SETTLE AS AGREED when the owner agreed after delivery that the customer owes a different amount.
 *   2. HOURS       the told start and the official end per driver per day, prefilled from the app, editable. Hours the app
 *                  cannot work out are ASKED here, once, and never guessed: a driver with a missing start or end has no
 *                  pay text until a person says the time.
 *   3. REVIEWS     which 5-star reviews belong to which driver (the matcher's answer), and the owner can add one by name.
 *   4. RESULT      the pay table (full names, there are three Warricks), one pay text per driver, every revenue row for the
 *                  "2026" tab, one expense line per day.
 *   5. SENT        "I sent the money": per driver, Venmo or Zelle and the amount. The pay is recorded through the same
 *                  ledger PAID always used (payDriver), the send is kept in books_payouts, and each day whose checks are
 *                  clean is closed (closeOutDay), which clears EMPLOYEE_OWED, PAY_HOURS_NEEDED and the day's DAY_REVIEW.
 *
 * THE PAY RULE (owner): $16/hour from the TOLD barn time to the official end, rounded to the nearest quarter hour
 * (day-closeout.mjs PAY_QUARTER_HOUR_FROM); $5 per 5-star Google review from that driver's customers; tips that reached
 * HSF (Venmo, Zelle, cash handed in) are passed through to the driver and are never an expense; the distance fee stays
 * with HSF; gas, when Bray gives it, is its own line.
 *
 * Integer cents everywhere. No em dash in anything a person copies. */
import { dayCloseout, payDriver, closeOutDay, shortDate, weekdayOf, textMoney, expenseLine, CATEGORY } from './day-closeout.mjs';
import { daysNeedingReview, CATCH_UP_DAYS } from './day-review.mjs';
import { purgeReviewText, resolveReviewMatch, unresolvedReviews } from './review-paste.mjs';
import { salutationForOrder } from './customer-name.mjs';
import { tipsHeldByDelivery } from './tip-truth.mjs';
import { statusFor } from './revenue.mjs';
import { discharge } from './obligations.mjs';
import { businessToday, businessDate, addDays, dayOfWeek } from './business-date.mjs';
import { newId, nowIso, audit } from './db.mjs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const cents = (v) => Math.round(Number(v) || 0);
const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const noDash = (s) => String(s === null || s === undefined ? '' : s).replace(/[—–]/g, '-');
const firstOf = (name) => (String(name || '').trim().replace(/^ZZ\s+/i, '').split(/\s+/)[0]) || '';
/* "4:00 PM" -> "4:00": the owner writes pay hours without AM/PM ("Tue 4:00-7:15 = $52"). */
export const clockShort = (clock) => (clock ? String(clock).replace(/[  ]/g, ' ').replace(/\s*[AP]M$/i, '').trim() : null);
/* A sheet amount: "295", "295.50" (no dollar sign; the sheet column is a number). */
export const sheetMoney = (c) => { const v = cents(c); return (v < 0 ? '-' : '') + (Math.abs(v) % 100 === 0 ? String(Math.abs(v) / 100) : (Math.abs(v) / 100).toFixed(2)); };
/* "3.25 hours", "2 hours", "1 hour" for hours a person typed (no clock times to show). */
const hoursDecimal = (minutes) => { const h = Math.round((Number(minutes) / 60) * 100) / 100; return String(h) + (h === 1 ? ' hour' : ' hours'); };
/* "A", "A and B", "A, B and C" (the pay text); the crew text uses its own list rule. */
const andList = (xs) => (xs.length <= 1 ? xs.join('') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1]);

const METHOD_WORDS = { CASH: 'cash', CHECK: 'check', VENMO: 'Venmo', ZELLE: 'Zelle', WRITTEN_OFF: 'written off', UNPAID: 'not paid', UNRECORDED: 'not recorded' };
const methodWord = (m) => METHOD_WORDS[String(m || '').toUpperCase()] || String(m || '').toLowerCase() || 'not recorded';
/* Where a tip HSF passes on came from, in the pay text: "(it came to our Venmo)". */
export function tipCameWords(method) {
  const m = String(method || '').toUpperCase();
  if (m === 'VENMO') return 'it came to our Venmo';
  if (m === 'ZELLE') return 'it came to our Zelle';
  if (m === 'CASH') return 'you handed it in with the cash';
  if (m === 'CHECK') return 'it came in on the check';
  return 'it came to us';
}

/* ------------------------------------------------------------------ THE THREE COPY FORMATS (pure) */

/* THE PAY TEXT, in the owner's words, one line per thing with a blank line between every line so it pastes cleanly into
   Messages. `pay` is one driver's unpaid days from booksRange (or a hand-built object in a test):
     { first_name, days: [{ date, start_clock, end_clock, minutes, labor_cents, hours_kind, adjustment_cents, adjustment_reason }],
       tips: [{ customer_name, cents, method }], reviews: [{ salutation, cents }], referrals: [{ salutation, cents }],
       gas_cents, note }
   Returns null when there is nothing to send. The total is the sum of the lines, always. */
export function payText(pay) {
  const p = pay || {};
  const days = (p.days || []).filter((d) => cents(d.labor_cents) || cents(d.adjustment_cents));
  const tips = (p.tips || []).filter((t) => cents(t.cents) > 0);
  const reviews = (p.reviews || []).filter((r) => cents(r.cents) > 0);
  const referrals = (p.referrals || []).filter((r) => cents(r.cents) > 0);
  const gas = cents(p.gas_cents);
  const total = days.reduce((n, d) => n + cents(d.labor_cents) + cents(d.adjustment_cents), 0) +
    tips.reduce((n, t) => n + cents(t.cents), 0) + reviews.reduce((n, r) => n + cents(r.cents), 0) +
    referrals.reduce((n, r) => n + cents(r.cents), 0) + gas;
  if (total <= 0) return null;
  /* Which days it is for: every day with anything on it, by weekday ("Saturday and Sunday"). A weekday that appears twice
     in the range gets its date so the two can be told apart. */
  const payDates = [...new Set([...(p.days || []).map((d) => d.date), ...(p.pay_dates || [])].filter(Boolean))].sort();
  const names = payDates.map((d) => weekdayOf(d));
  const dup = (w) => names.filter((x) => x === w).length > 1;
  const dayName = (d) => { const w = weekdayOf(d); return dup(w) ? w + ' ' + shortDate(d) : w; };
  const shortName = (d) => { const i = dayOfWeek(d); const w = i === null ? shortDate(d) : WEEKDAY_SHORT[i]; return dup(weekdayOf(d)) ? w + ' ' + shortDate(d) : w; };
  const lines = [];
  const who = firstOf(p.first_name) || 'there';
  lines.push('Hey ' + who + ', here’s your pay for ' + (payDates.length ? andList(payDates.map(dayName)) : 'this week') + ': ' + textMoney(total) + '.');
  for (const d of days.slice().sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
    if (cents(d.labor_cents)) {
      const when = d.start_clock && d.end_clock && d.hours_kind !== 'TYPED' && d.hours_kind !== 'RECORDED'
        ? clockShort(d.start_clock) + '-' + clockShort(d.end_clock) : hoursDecimal(d.minutes);
      lines.push(shortName(d.date) + ' ' + when + ' = ' + textMoney(d.labor_cents));
    }
    if (cents(d.adjustment_cents)) lines.push('Adjustment' + (d.adjustment_reason ? ' (' + noDash(d.adjustment_reason) + ')' : '') + ' = ' + textMoney(d.adjustment_cents));
  }
  for (const t of tips) lines.push(noDash(t.customer_name) + '’s tip = ' + textMoney(t.cents) + ' (' + tipCameWords(t.method) + ')');
  if (reviews.length === 1) lines.push('Review from ' + noDash(reviews[0].salutation) + ' = ' + textMoney(reviews[0].cents));
  else if (reviews.length > 1) lines.push('Reviews from ' + andList(reviews.map((r) => noDash(r.salutation))) + ' = ' + textMoney(reviews.reduce((n, r) => n + cents(r.cents), 0)));
  for (const r of referrals) lines.push('Referral bonus for ' + noDash(r.salutation) + '’s order = ' + textMoney(r.cents));
  if (gas) lines.push('Gas = ' + textMoney(gas));
  if (p.note && String(p.note).trim()) lines.push(noDash(String(p.note).trim()));
  /* Apostrophes are typed straight in a text the owner pastes: "here's", "Bensworth's". */
  return lines.join('\n\n').replace(/’/g, '\'');
}

/* ONE REVENUE ROW for the "2026" tab: Name, MM/DD, Details, Review? (Y/N), Order, Due, Paid, tab-separated. */
export function revenueRow(r) {
  const cols = [noDash(r.name), shortDate(r.date), noDash(r.details), r.review ? 'Y' : 'N', noDash(r.order), sheetMoney(r.due_cents), sheetMoney(r.paid_cents)];
  return cols.map((c) => String(c).replace(/[\t\n\r]+/g, ' ')).join('\t');
}

/* The Order column: "Junior", "2 Juniors", "Junior + Sophomore + fee", "Custom (120 pieces)". */
const PKG = { FRESHMAN: ['Freshman', 'Freshmen'], SOPHOMORE: ['Sophomore', 'Sophomores'], JUNIOR: ['Junior', 'Juniors'], SENIOR: ['Senior', 'Seniors'], CUSTOM: ['Custom', 'Custom'] };
export function orderWords(items, { feeCents = 0, fallbackPackage = null } = {}) {
  const list = (items && items.length ? items : (fallbackPackage ? [{ package: fallbackPackage, quantity: 1 }] : []));
  const parts = list.map((i) => {
    const q = Math.max(1, Number(i.quantity) || 1);
    const names = PKG[String(i.package || '').toUpperCase()] || [String(i.package || 'Order'), String(i.package || 'Order')];
    if (String(i.package).toUpperCase() === 'CUSTOM') return 'Custom' + (i.custom_pieces ? ' (' + i.custom_pieces + ' pieces)' : '');
    return q > 1 ? q + ' ' + names[1] : names[0];
  });
  if (cents(feeCents) > 0) parts.push('fee');
  return parts.join(' + ') || 'Order';
}

/* ------------------------------------------------------------------ WHICH DAYS */

/* The delivery days in a range: every day with a delivered stop on an approved production route or recorded work. */
async function deliveryDatesBetween(db, from, to) {
  const out = new Set();
  const a = await db.prepare(
    `SELECT DISTINCT r.route_date AS d FROM routes r JOIN route_stops s ON s.route_id = r.id
      WHERE r.route_date >= ? AND r.route_date <= ? AND r.status = 'APPROVED' AND s.status = 'COMPLETE'
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'`).bind(from, to).all().catch(() => ({ results: [] }));
  for (const r of a.results || []) out.add(r.d);
  const b = await db.prepare(
    `SELECT DISTINCT work_date AS d FROM employee_work WHERE work_date >= ? AND work_date <= ? AND status = 'RECORDED' AND data_mode = 'PRODUCTION'`)
    .bind(from, to).all().catch(() => ({ results: [] }));
  for (const r of b.results || []) out.add(r.d);
  return [...out].sort();
}

/* The days the books are open for: delivered and not closed, oldest first (day-review.mjs is the one answer). */
export async function openBookDays(db, { today = businessToday() } = {}) {
  return (await daysNeedingReview(db, { today, lookbackDays: CATCH_UP_DAYS })).map((d) => d.date);
}

/* ------------------------------------------------------------------ THE WHOLE RANGE */

export async function booksRange(db, { from = null, to = null, today = businessToday(), now = Date.now(), sender = 'BRAY' } = {}) {
  await purgeReviewText(db, { now }).catch(() => null);
  let dates;
  if (from && to && DATE.test(from) && DATE.test(to)) dates = await deliveryDatesBetween(db, from <= to ? from : to, from <= to ? to : from);
  else dates = await openBookDays(db, { today });
  const rangeFrom = dates[0] || from || today, rangeTo = dates[dates.length - 1] || to || today;

  const days = [];
  for (const date of dates) days.push(await dayCloseout(db, date, { sender, now, include: [], purge: false }));

  /* ---- who everybody is: full names (three Warricks), order facts, titles ---- */
  const driverIds = [...new Set(days.flatMap((d) => d.drivers.map((x) => x.driver_id)))];
  const fullName = new Map();
  if (driverIds.length) {
    const { results = [] } = await db.prepare(`SELECT id, display_name FROM drivers WHERE id IN (${driverIds.map(() => '?').join(',')})`).bind(...driverIds).all().catch(() => ({ results: [] }));
    for (const r of results) fullName.set(r.id, String(r.display_name || '').trim());
  }
  const orderIds = [...new Set(days.flatMap((d) => d.customers.rows.map((c) => c.order_id)))];
  const stopIds = [...new Set(days.flatMap((d) => d.customers.rows.map((c) => c.route_stop_id)))];
  const orders = new Map(), items = new Map(), entries = new Map(), settles = new Map(), notes = new Map(), reviewed = new Set();
  if (orderIds.length) {
    const oq = orderIds.map(() => '?').join(',');
    const o = await db.prepare(`SELECT id, customer_name, title, package, distance_state, distance_fee_cents, extra_work_cents FROM orders WHERE id IN (${oq})`).bind(...orderIds).all().catch(() => ({ results: [] }));
    for (const r of o.results || []) orders.set(r.id, r);
    const it = await db.prepare(`SELECT order_id, package, quantity, custom_pieces FROM order_items WHERE order_id IN (${oq}) ORDER BY seq`).bind(...orderIds).all().catch(() => ({ results: [] }));
    for (const r of it.results || []) { if (!items.has(r.order_id)) items.set(r.order_id, []); items.get(r.order_id).push(r); }
    const nt = await db.prepare(`SELECT order_id, note FROM books_order_notes WHERE order_id IN (${oq})`).bind(...orderIds).all().catch(() => ({ results: [] }));
    for (const r of nt.results || []) notes.set(r.order_id, r.note);
    const rv = await db.prepare(
      `SELECT DISTINCT m.order_id FROM review_matches m JOIN review_events e ON e.id = m.review_event_id
        WHERE m.status = 'MATCHED' AND m.order_id IN (${oq})`).bind(...orderIds).all().catch(() => ({ results: [] }));
    for (const r of rv.results || []) reviewed.add(r.order_id);
  }
  /* Orders a review or a referral in the range is about (a late review can be for an earlier delivery): their titles. */
  const extraOrders = [...new Set(days.flatMap((d) => d.drivers.flatMap((x) => x.review_items.map((r) => r.order_id).concat(x.referral_items.map((r) => r.order_id)))))]
    .filter((id) => id && !orders.has(id));
  if (extraOrders.length) {
    const o = await db.prepare(`SELECT id, customer_name, title, package, distance_state, distance_fee_cents, extra_work_cents FROM orders WHERE id IN (${extraOrders.map(() => '?').join(',')})`).bind(...extraOrders).all().catch(() => ({ results: [] }));
    for (const r of o.results || []) orders.set(r.id, r);
  }
  if (stopIds.length) {
    const sq = stopIds.map(() => '?').join(',');
    const e = await db.prepare(
      `SELECT id, order_id, route_stop_id, amount_cents, received_cents, status, payment_method, tip_cents, difference_cents, difference_class
         FROM revenue_entries WHERE route_stop_id IN (${sq}) AND status <> 'VOID' AND data_mode = 'PRODUCTION'
        ORDER BY created_at ASC`).bind(...stopIds).all().catch(() => ({ results: [] }));
    for (const r of e.results || []) entries.set(r.route_stop_id, r);
    const ids = [...entries.values()].map((x) => x.id);
    if (ids.length) {
      const s = await db.prepare(`SELECT * FROM revenue_settlements WHERE revenue_entry_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at ASC`).bind(...ids).all().catch(() => ({ results: [] }));
      for (const r of s.results || []) settles.set(r.revenue_entry_id, r);
    }
  }
  const tipsByDay = new Map();
  for (const d of days) tipsByDay.set(d.date, await tipsHeldByDelivery(db, d.date).catch(() => new Map()));
  const heldOf = (date, c) => { const m = tipsByDay.get(date) || new Map(); return m.get('stop:' + c.route_stop_id) || m.get('order:' + c.order_id) || 0; };
  const salutation = (orderId, name) => {
    const o = orders.get(orderId) || { customer_name: name };
    const g = salutationForOrder(o);
    return g.ok ? g.salutation : (firstOf(o.customer_name || name) || 'a customer');
  };

  /* ---- 1. MONEY IN, and the revenue rows ---- */
  const money = [];
  const revenueRows = [];
  for (const d of days) {
    const rows = d.customers.rows.map((c) => {
      const entry = entries.get(c.route_stop_id) || null;
      const settle = entry ? settles.get(entry.id) || null : null;
      const held = heldOf(d.date, c);
      const o = orders.get(c.order_id) || {};
      const fee = String(o.distance_state || '').toUpperCase() === 'FEE_ACCEPTED' ? cents(o.distance_fee_cents) : 0;
      const adjusted = entry && String(entry.status) === 'ADJUSTED';
      const due = adjusted ? cents(entry.amount_cents) : cents(c.due_cents);
      const receivedAll = entry ? cents(entry.received_cents) : cents(c.received_cents);
      const paid = c.state === 'NOT_CHECKED' ? 0 : Math.max(0, receivedAll - held - (entry && String(entry.difference_class || '') === 'UNCLASSIFIED' ? Math.max(0, cents(entry.difference_cents)) : 0));
      const driverFull = fullName.get(c.driver_id) || c.driver_first;
      const details = [driverFull];
      const how = (c.how || []).length >= 2 ? c.how.map((h) => methodWord(h.method) + ' $' + sheetMoney(h.cents)).join(', ') : methodWord(c.method);
      if (settle && settle.kind === 'REFUND_GIVEN') {
        /* What the customer paid in all is what HSF kept plus what it gave back: "Zelle $885, $100 refunded (2 of 3 Juniors delivered)". */
        details.push(methodWord(c.method) + ' $' + sheetMoney(cents(settle.agreed_cents) + cents(settle.refund_cents)) + ', $' + sheetMoney(settle.refund_cents) + ' refunded (' + noDash(settle.reason) + ')');
      } else if (settle) {
        details.push(how + ', settled at $' + sheetMoney(settle.agreed_cents) + ', was $' + sheetMoney(settle.original_amount_cents) + ' (' + noDash(settle.reason) + ')');
      } else if (c.state === 'NOT_CHECKED') details.push(how + ' not checked yet');
      else if (c.state === 'NOT_PAID') details.push(c.method && c.method !== 'UNPAID' && c.method !== 'UNRECORDED' ? how + ', not paid yet' : 'not paid yet');
      else if (c.state === 'PART_PAID') details.push(how + ', part paid');
      else details.push(how);
      /* extra-work-hourly-1: the timed extra work by the hour is part of what was due; said, so the row reads true. */
      if (cents(o.extra_work_cents) > 0) details.push('includes $' + sheetMoney(o.extra_work_cents) + ' extra work by the hour');
      if (held > 0) details.push('$' + sheetMoney(held) + ' tip (came to our ' + methodWord(c.method) + ')');
      const kept = Math.max(0, cents(c.tip_cents) - held);
      if (kept > 0) details.push('$' + sheetMoney(kept) + ' tip (he kept it)');
      if (entry && String(entry.difference_class || '') === 'UNCLASSIFIED' && cents(entry.difference_cents) > 0) details.push('$' + sheetMoney(entry.difference_cents) + ' over, not decided yet');
      if (notes.get(c.order_id)) details.push(notes.get(c.order_id));
      const row = {
        date: d.date, name: (o.customer_name || c.name || '').replace(/^ZZ\s+/i, ''), details: details.filter(Boolean).join('; '),
        review: reviewed.has(c.order_id), order: orderWords(items.get(c.order_id), { feeCents: fee, fallbackPackage: o.package }),
        due_cents: due, paid_cents: paid
      };
      revenueRows.push({ ...row, order_id: c.order_id, text: revenueRow(row) });
      return {
        route_stop_id: c.route_stop_id, order_id: c.order_id, revenue_entry_id: entry ? entry.id : null, name: c.name, order: c.order,
        driver_id: c.driver_id, driver_name: driverFull, method: c.method, method_words: methodWord(c.method), how: c.how,
        state: settle ? 'SETTLED' : c.state, due_cents: due, original_due_cents: cents(c.due_cents), received_cents: receivedAll,
        reported_cents: c.reported_cents, tip_cents: cents(c.tip_cents), tip_held_cents: held, cash_holder: c.cash_holder,
        ledger_status: entry ? entry.status : null, settled: settle ? { kind: settle.kind, reason: settle.reason, agreed_cents: settle.agreed_cents,
          original_amount_cents: settle.original_amount_cents, refund_cents: settle.refund_cents } : null,
        note: notes.get(c.order_id) || null,
        can_settle: !!entry && !settle && (c.state === 'PART_PAID' || c.state === 'NOT_PAID' || (entry && ['PARTIAL', 'UNPAID'].includes(String(entry.status))))
      };
    });
    money.push({ date: d.date, short_date: d.short_date, weekday: d.weekday, closed: d.closed, rows, cash: d.cash.drivers,
      checks: d.checks.filter((c) => c.step === 'customers' || c.step === 'cash') });
  }

  /* ---- 2. HOURS, 3. REVIEWS, 4. PAY ---- */
  const hours = [];
  const reviewRows = [];
  const byDriver = new Map();
  for (const d of days) {
    for (const x of d.drivers) {
      const name = fullName.get(x.driver_id) || x.first_name;
      if (x.has_route || x.minutes !== null) {
        hours.push({
          date: d.date, short_date: d.short_date, weekday: d.weekday, driver_id: x.driver_id, driver_name: name, has_route: x.has_route,
          start_clock: x.start_clock, start_words: x.start_words, start_source: x.start_source, told_edited: x.told_edited,
          end_clock: x.end_confirmed ? x.official_end_clock : (x.end_pick_required ? null : x.proposed_end_clock), end_confirmed: x.end_confirmed, proposed_words: x.proposed_words,
          /* A late finish tap (ops-fixes-1): no end is prefilled; the owner picks one of the times shown. */
          late_end: x.end_pick_required ? x.late_end : null, end_pick_required: !!x.end_pick_required,
          minutes: x.minutes, hours_kind: x.hours_kind, labor_cents: x.labor_cents, labor_known: x.labor_known, locked: x.locked,
          gas_cents: x.gas_cents || 0,
          missing: x.locked || x.hours_kind === 'TYPED' ? [] : [x.has_route && !x.start_at ? 'start' : null, x.has_route && !x.proposed_end_at && !x.end_confirmed ? 'end' : null].filter(Boolean),
          needs_ok: x.has_route && !x.locked && !x.end_confirmed && x.hours_kind !== 'TYPED'
        });
      }
      for (const r of x.review_items) {
        reviewRows.push({ date: d.date, driver_id: x.driver_id, driver_name: name, bonus_id: r.bonus_id, match_id: r.match_id,
          customer_name: r.customer_name, reviewer_name: r.reviewer_name, cents: r.cents, counts: r.counts, late: r.late });
      }
      if (!byDriver.has(x.driver_id)) byDriver.set(x.driver_id, { driver_id: x.driver_id, full_name: name, first_name: firstOf(name), days: [] });
      byDriver.get(x.driver_id).days.push({ d, x });
    }
  }

  const pays = [];
  for (const p of byDriver.values()) {
    const unpaid = p.days.filter(({ x }) => !(x.paid_state === 'PAID' && !x.tip_owed_cents));
    const blocked = [];
    const dayLines = [], tips = [], reviews = [], referrals = [];
    let gas = 0, toSend = 0, labor = 0, review = 0, referral = 0, tipTotal = 0;
    const seenBonus = new Set();
    for (const { d, x } of unpaid) {
      const hasWork = x.has_route || x.minutes !== null || x.review_cents || x.referral_cents || x.tip_owed_cents;
      if (!hasWork) continue;
      if (x.has_route && !x.locked && x.hours_kind !== 'TYPED') {
        if (x.minutes === null) blocked.push({ date: d.date, why: !x.start_at ? 'NO_START' : 'NO_END', words: weekdayOf(d.date) + ': ' + (!x.start_at ? 'when was he told to be at the barn?' : 'when did he finish?') });
        else if (!x.end_confirmed) blocked.push({ date: d.date, why: 'END_NOT_CONFIRMED', words: weekdayOf(d.date) + ': his end time needs your OK (' + (x.proposed_end_clock || '?') + ').' });
      }
      const laborLeft = x.paid_state === 'PAID' ? 0 : (x.labor_known ? x.labor_cents : 0);
      const adjLeft = x.paid_state === 'PAID' ? 0 : x.adjustment_cents;
      dayLines.push({ date: d.date, weekday: d.weekday, short_date: d.short_date, start_clock: x.start_clock, end_clock: x.end_clock, minutes: x.minutes,
        hours_kind: x.hours_kind, labor_cents: laborLeft, labor_known: x.labor_known || !x.has_route, adjustment_cents: adjLeft, adjustment_reason: x.adjustment_reason,
        paid_state: x.paid_state });
      labor += laborLeft + adjLeft;
      if (x.paid_state !== 'PAID') {
        for (const r of x.review_items.filter((y) => y.counts && !seenBonus.has(y.bonus_id))) {
          seenBonus.add(r.bonus_id);
          reviews.push({ date: d.date, customer_name: r.customer_name, salutation: salutation(r.order_id, r.customer_name), cents: r.cents, bonus_id: r.bonus_id, order_id: r.order_id || null });
          review += r.cents;
        }
        for (const r of x.referral_items.filter((y) => y.counts)) {
          referrals.push({ date: d.date, customer_name: r.customer_name, salutation: salutation(r.order_id, r.customer_name), cents: r.cents });
          referral += r.cents;
        }
        gas += x.gas_cents || 0;
      }
      if (x.tip_owed_cents > 0) {
        const mine = d.customers.rows.filter((c) => c.driver_id === x.driver_id).map((c) => ({ c, held: heldOf(d.date, c) })).filter((t) => t.held > 0);
        const heldSum = mine.reduce((n, t) => n + t.held, 0);
        if (mine.length && heldSum === x.tip_owed_cents) {
          for (const t of mine) tips.push({ date: d.date, customer_name: (t.c.name || '').replace(/^ZZ\s+/i, ''), cents: t.held, method: t.c.method });
        } else tips.push({ date: d.date, customer_name: 'Customers', cents: x.tip_owed_cents, method: null });
        tipTotal += x.tip_owed_cents;
      }
      toSend += (x.paid_state === 'PAID' ? 0 : x.pay_remaining_cents + (x.gas_cents || 0)) + x.tip_owed_cents;
    }
    /* A REVIEW BONUS FOR A DAY ALREADY PAID (the Google feed found it later): owed once, on its own line, unless a later
       unpaid day in the range already carries it. Sending the money (or "already paid by hand") marks it PAID, outside
       the wage ledger, so neither these books nor EMPLOYEE_OWED can count it again. */
    const extraBonusIds = [];
    for (const { d, x } of p.days.filter(({ x: y }) => y.paid_state === 'PAID')) {
      for (const r of x.review_items.filter((y) => !y.compensation_id && y.status === 'EARNED' && y.counts && !seenBonus.has(y.bonus_id))) {
        seenBonus.add(r.bonus_id);
        extraBonusIds.push(r.bonus_id);
        reviews.push({ date: r.route_date || d.date, customer_name: r.customer_name, salutation: salutation(r.order_id, r.customer_name), cents: r.cents, bonus_id: r.bonus_id,
          order_id: r.order_id || null, after_pay: true });
        review += r.cents;
        toSend += r.cents;
      }
    }
    const paidDays = p.days.filter(({ x }) => x.paid_state === 'PAID' && !x.tip_owed_cents && (x.has_route || x.minutes !== null))
      .map(({ d, x }) => ({ date: d.date, paid_at: x.paid_at, paid_method: x.paid_method, paid_cents: x.paid_cents }));
    const payDates = dayLines.map((l) => l.date).concat(tips.map((t) => t.date), reviews.map((r) => r.date), referrals.map((r) => r.date));
    const noteRow = await db.prepare(`SELECT note FROM books_pay_notes WHERE driver_id = ? AND from_date = ? AND to_date = ?`).bind(p.driver_id, rangeFrom, rangeTo).first().catch(() => null);
    const pay = { first_name: p.first_name, days: dayLines, tips, reviews, referrals, gas_cents: gas, note: noteRow ? noteRow.note : null, pay_dates: payDates };
    const text = blocked.length ? null : payText(pay);
    pays.push({
      driver_id: p.driver_id, full_name: p.full_name, first_name: p.first_name,
      days: dayLines, tips, reviews, referrals, gas_cents: gas, note: pay.note,
      labor_cents: labor, review_cents: review, referral_cents: referral, tips_cents: tipTotal,
      total_cents: toSend, blocked, text, paid_days: paidDays, extra_bonus_ids: extraBonusIds,
      dates: [...new Set(unpaid.map(({ d }) => d.date))].sort(),
      state: toSend === 0 && !blocked.length ? (paidDays.length ? 'PAID' : 'NOTHING') : (blocked.length ? 'NEEDS_HOURS' : 'TO_SEND')
    });
  }
  pays.sort((a, b) => a.full_name.localeCompare(b.full_name));

  /* ---- the expense lines: one per day, in the owner's words ---- */
  const expenseLines = days.map((d) => {
    if (d.closed && d.closed_expense_line) return { date: d.date, text: d.closed_expense_line, complete: true, closed: true };
    const parts = [
      { category: CATEGORY.LABOR, cents: d.drivers.reduce((n, x) => n + (x.labor_known ? x.labor_cents : 0) + x.adjustment_cents, 0) },
      { category: CATEGORY.REVIEW, cents: d.drivers.reduce((n, x) => n + x.review_cents, 0) },
      { category: CATEGORY.REFERRAL, cents: d.drivers.reduce((n, x) => n + x.referral_cents, 0) },
      { category: CATEGORY.GAS, cents: d.drivers.reduce((n, x) => n + (x.gas_cents || 0), 0) }
    ];
    return { date: d.date, text: expenseLine(d.date, parts), complete: d.drivers.every((x) => !x.has_route || x.labor_known), closed: false };
  }).filter((e) => e.text);

  const open = await unresolvedReviews(db, { now }).catch(() => []);
  const stopsForPick = days.flatMap((d) => d.customers.rows.map((c) => ({ route_stop_id: c.route_stop_id, order_id: c.order_id, date: d.date,
    customer_name: c.name, driver_name: fullName.get(c.driver_id) || c.driver_first, reviewed: reviewed.has(c.order_id) })));

  const blockingChecks = days.flatMap((d) => d.checks.filter((c) => c.blocking).map((c) => ({ ...c, date: d.date })));
  return {
    from: rangeFrom, to: rangeTo, dates, today,
    days: days.map((d) => ({ date: d.date, short_date: d.short_date, weekday: d.weekday, closed: d.closed, deliveries: d.deliveries, can_close: d.can_close })),
    money, hours, reviews: { rows: reviewRows, open, stops: stopsForPick },
    pay: pays, revenue_rows: revenueRows, expense_lines: expenseLines,
    copy: {
      revenue: revenueRows.map((r) => r.text).join('\n'),
      expenses: expenseLines.map((e) => e.text).join('\n')
    },
    checks: blockingChecks,
    totals: {
      owed_cents: pays.reduce((n, p) => n + p.total_cents, 0),
      drivers_owed: pays.filter((p) => p.total_cents > 0 || p.blocked.length).length,
      hours_missing: hours.filter((h) => h.missing.length).length,
      hours_to_ok: hours.filter((h) => h.needs_ok).length,
      revenue_cents: revenueRows.reduce((n, r) => n + r.paid_cents, 0)
    }
  };
}

/* ------------------------------------------------------------------ TODAY'S ONE CARD */

/* "Books to close: 3 days, $412 owed to 4 drivers". One read of each open day (no review purge, no other days riding). */
export async function booksSummary(db, { today = businessToday(), now = Date.now() } = {}) {
  const dates = await openBookDays(db, { today });
  if (!dates.length) return { days: 0, dates: [], owed_cents: 0, drivers: 0, hours_missing: 0 };
  const owed = new Map();
  let hoursMissing = 0;
  const all = await Promise.all(dates.map((date) => dayCloseout(db, date, { now, include: [], purge: false }).catch(() => null)));
  for (const co of all) {
    if (!co) continue;
    for (const x of co.drivers) {
      if (x.has_route && x.minutes === null && !x.locked) hoursMissing += 1;
      const left = (x.paid_state === 'PAID' ? 0 : x.pay_remaining_cents + (x.gas_cents || 0)) + x.tip_owed_cents;
      if (left > 0 || (x.has_route && x.minutes === null && !x.locked)) owed.set(x.driver_id, (owed.get(x.driver_id) || 0) + left);
    }
  }
  const owedCents = [...owed.values()].reduce((n, v) => n + v, 0);
  return { days: dates.length, dates, from: dates[0], to: dates[dates.length - 1], owed_cents: owedCents, drivers: owed.size, hours_missing: hoursMissing };
}

/* TODAY READS THE SUMMARY, IT DOES NOT WORK IT OUT (books-rhythm-1). Working it out reads every open day's close-out, which
   is a dozen round trips TODAY must not wait for on every load (today-round-trips: production paid ~45 ms each). The
   answer is kept in operator_settings for the business day it was worked out on: TODAY shows it and refreshes it in the
   background after answering; every write in CLOSE THE BOOKS refreshes it at once, so a send clears the card straight
   away. When the open days changed (or on a new day) TODAY shows "Books to close: N days" and works the amounts out in
   the background. */
export const BOOKS_SUMMARY_KEY = 'books_summary';
export async function storeBooksSummary(db, { today = businessToday(), now = Date.now() } = {}) {
  const summary = await booksSummary(db, { today, now });
  const ts = nowIso();
  await db.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, 'SYSTEM:books')
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
    .bind(BOOKS_SUMMARY_KEY, JSON.stringify({ today, computed_at: ts, summary }), ts).run().catch(() => null);
  return summary;
}
export async function readBooksSummary(db, { today = businessToday() } = {}) {
  const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`).bind(BOOKS_SUMMARY_KEY).first().catch(() => null);
  try { const v = row ? JSON.parse(row.value_json) : null; return v && v.today === today && v.summary ? v.summary : null; } catch { return null; }
}

export function booksCardTitle(s) {
  const days = s.days + (s.days === 1 ? ' day' : ' days');
  /* Not worked out yet (TODAY's first look at newly open days): what is known, nothing guessed. */
  if (s.owed_cents === null || s.owed_cents === undefined || !s.drivers) return 'Books to close: ' + days;
  /* Nothing can be added up until somebody says the hours: say that, never "$0 owed". */
  if (!s.owed_cents && s.hours_missing) return 'Books to close: ' + days + ', hours needed for ' + s.drivers + (s.drivers === 1 ? ' driver' : ' drivers');
  return 'Books to close: ' + days + ', ' + textMoney(s.owed_cents) + (s.hours_missing ? '+' : '') + ' owed to ' + s.drivers + (s.drivers === 1 ? ' driver' : ' drivers');
}

/* ------------------------------------------------------------------ WHAT A PERSON SAYS */

export async function setGas(db, { date, driverId, gasCents, by = 'operator' }) {
  const g = Math.max(0, cents(gasCents));
  const ts = nowIso();
  const paid = await db.prepare(`SELECT 1 AS x FROM employee_compensation WHERE driver_id = ? AND work_date = ? AND status = 'RECORDED' AND payment_status = 'PAID' LIMIT 1`).bind(driverId, date).first().catch(() => null);
  if (paid) return { ok: false, code: 'ALREADY_PAID', message: 'He is already paid for this day, so the gas cannot change here.' };
  await db.prepare(`INSERT INTO day_closeout_drivers (delivery_date, driver_id, updated_at) VALUES (?, ?, ?) ON CONFLICT(delivery_date, driver_id) DO NOTHING`).bind(date, driverId, ts).run();
  await db.prepare(`UPDATE day_closeout_drivers SET gas_cents = ?, updated_at = ? WHERE delivery_date = ? AND driver_id = ?`).bind(g || null, ts, date, driverId).run();
  await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'BOOKS_GAS_SET', entityType: 'driver', entityId: driverId, after: { date, gas_cents: g } }).catch(() => null);
  return { ok: true, gas_cents: g };
}

export async function setOrderNote(db, { orderId, note, by = 'operator' }) {
  const text = noDash(String(note || '').trim()).slice(0, 200);
  const ts = nowIso();
  const prior = await db.prepare(`SELECT note FROM books_order_notes WHERE order_id = ?`).bind(orderId).first().catch(() => null);
  if (!text) await db.prepare(`DELETE FROM books_order_notes WHERE order_id = ?`).bind(orderId).run();
  else await db.prepare(`INSERT INTO books_order_notes (order_id, note, updated_by, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(order_id) DO UPDATE SET note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).bind(orderId, text, by, ts).run();
  await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'BOOKS_ORDER_NOTE', entityType: 'order', entityId: orderId, before: prior ? { note: prior.note } : null, after: { note: text || null } }).catch(() => null);
  return { ok: true, note: text || null };
}

export async function setPayNote(db, { driverId, from, to, note, by = 'operator' }) {
  const text = noDash(String(note || '').trim()).slice(0, 400);
  const ts = nowIso();
  if (!text) await db.prepare(`DELETE FROM books_pay_notes WHERE driver_id = ? AND from_date = ? AND to_date = ?`).bind(driverId, from, to).run();
  else await db.prepare(`INSERT INTO books_pay_notes (driver_id, from_date, to_date, note, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(driver_id, from_date, to_date) DO UPDATE SET note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(driverId, from, to, text, by, ts).run();
  return { ok: true, note: text || null };
}

/* SETTLE AS AGREED (owner, 2026-10-22). After delivery the owner and the customer agreed on a different amount: HSF gave a
   refund (Raymond Willingham: $885 charged for 3 Juniors, 2 delivered, $100 refunded by Zelle, $785 kept), or a fee was
   re-figured (Shawn Bansworth: charged $439 for two trips, one was driven, he paid $429, nothing more owed). The entry sat
   at PARTIAL forever and raised "Still unpaid" on TODAY.

   It goes through the same status CORRECT BALANCE writes (revenue.js): ADJUSTED, at the agreed amount, which is what
   ADJUSTED_SQL reads as the money authority for the delivery, what FOLLOW_UP_UNPAID no longer picks up, and what money.js
   refuses to undo. The original charge, what had been received, the refund and the reason are kept in revenue_settlements
   and the audit log; the note on the entry says it in words.

   What HSF keeps must equal the agreed amount: received less the refund (when the refund is still inside what was
   received), or received as it is (when the refund was already taken out). Anything else would leave money nobody
   explained, so it is refused with the numbers. */
export const SETTLE_KINDS = Object.freeze({ REFUND_GIVEN: 'refund given', FEE_REFIGURED: 'fee re-figured', OTHER: 'other' });
export async function settleAsAgreed(db, { revenueEntryId = null, routeStopId = null, agreedCents, kind, reason, refundCents = 0, refundMethod = null, by = 'operator' }) {
  const k = String(kind || '').toUpperCase();
  if (!SETTLE_KINDS[k]) return { ok: false, code: 'BAD_KIND', message: 'Say why: refund given, fee re-figured, or other.' };
  const why = noDash(String(reason || '').trim());
  if (why.length < 3) return { ok: false, code: 'REASON_REQUIRED', message: 'Say what was agreed, in a few words. It goes in the books.' };
  const agreed = cents(agreedCents);
  if (!Number.isFinite(Number(agreedCents)) || agreed < 0) return { ok: false, code: 'BAD_AMOUNT', message: 'Type the agreed amount, like 785.' };
  const refund = Math.max(0, cents(refundCents));
  if (k === 'REFUND_GIVEN' && refund <= 0) return { ok: false, code: 'REFUND_REQUIRED', message: 'How much was refunded?' };
  const entry = revenueEntryId
    ? await db.prepare(`SELECT * FROM revenue_entries WHERE id = ?`).bind(revenueEntryId).first()
    : await db.prepare(`SELECT * FROM revenue_entries WHERE route_stop_id = ? AND status <> 'VOID' AND data_mode = 'PRODUCTION' ORDER BY created_at LIMIT 1`).bind(routeStopId).first();
  if (!entry) return { ok: false, code: 'NO_SUCH_ENTRY', message: 'That delivery has no revenue line to settle.' };
  if (String(entry.status) === 'VOID') return { ok: false, code: 'VOID', message: 'That revenue line is void.' };
  const prior = await db.prepare(`SELECT agreed_cents, reason FROM revenue_settlements WHERE revenue_entry_id = ? ORDER BY created_at DESC LIMIT 1`).bind(entry.id).first().catch(() => null);
  if (prior) return { ok: false, code: 'ALREADY_SETTLED', message: 'This delivery was already settled at $' + sheetMoney(prior.agreed_cents) + ' (' + prior.reason + '). Correct the revenue line if that was wrong.' };
  const received = cents(entry.received_cents);
  let keptAfter;
  if (received === agreed) keptAfter = received;
  else if (refund > 0 && received - refund === agreed) keptAfter = received - refund;
  else {
    return { ok: false, code: 'AMOUNTS_DO_NOT_AGREE',
      message: 'HSF has $' + sheetMoney(received) + ' recorded for this delivery' + (refund ? ' (less the $' + sheetMoney(refund) + ' refund, $' + sheetMoney(received - refund) + ')' : '') +
        ', not $' + sheetMoney(agreed) + '. Record the missing payment first, or settle at what HSF actually kept.',
      received_cents: received, refund_cents: refund, agreed_cents: agreed };
  }
  const ts = nowIso();
  const noteLine = 'Settled as agreed (' + SETTLE_KINDS[k] + ': ' + why + '): was $' + sheetMoney(entry.amount_cents) + ', now $' + sheetMoney(agreed) + '.' +
    (refund ? ' $' + sheetMoney(refund) + ' refunded' + (refundMethod ? ' by ' + methodWord(refundMethod) : '') + '.' : '') + ' By ' + by + '.';
  const id = newId('rst');
  await db.batch([
    db.prepare(`INSERT INTO revenue_settlements (id, revenue_entry_id, order_id, kind, reason, original_amount_cents, received_before_cents, refund_cents, refund_method,
                                                 agreed_cents, status_before, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, entry.id, entry.order_id || null, k, why, cents(entry.amount_cents), received, refund, refundMethod ? String(refundMethod).toUpperCase() : null, agreed, entry.status, by, ts),
    /* ADJUSTED, as CORRECT BALANCE writes it: the agreed amount is what was owed, what was kept is what was received, no
       shortfall is left behind, and nothing is counted as new money. */
    db.prepare(`UPDATE revenue_entries SET amount_cents = ?, received_cents = ?, status = 'ADJUSTED',
                       difference_cents = CASE WHEN difference_cents < 0 THEN 0 ELSE difference_cents END,
                       note = COALESCE(note || char(10), '') || ?, updated_at = ? WHERE id = ?`)
      .bind(agreed, keptAfter, noteLine, ts, entry.id)
  ]);
  await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'REVENUE_SETTLED_AS_AGREED', entityType: 'revenue_entry', entityId: entry.id,
    before: { amount_cents: cents(entry.amount_cents), received_cents: received, status: entry.status },
    after: { amount_cents: agreed, received_cents: keptAfter, status: 'ADJUSTED', kind: k, reason: why, refund_cents: refund, settlement_id: id } }).catch(() => null);
  /* The unpaid card is answered by the decision itself, the way a confirmed payment discharges VERIFY_PAYMENT. */
  for (const type of ['FOLLOW_UP_UNPAID', 'VERIFY_PAYMENT']) {
    await discharge(db, { type, entityType: 'revenue_entry', entityId: entry.id, by, evidence: 'books:settled' }).catch(() => null);
  }
  return { ok: true, settlement_id: id, revenue_entry_id: entry.id, status: 'ADJUSTED', due_cents: agreed, received_cents: keptAfter,
    status_would_have_been: statusFor(agreed, keptAfter) };
}

/* "Add a name": a 5-star review the owner knows about (Google's feed is not connected) for a delivery in the range. It is a
   review event like a pasted one, matched by a person, and the $5 is decided by the one bonus rule (review-attribution). */
export async function addReviewFor(db, { routeStopId, reviewerName, rating = 5, reviewDate = null, by = 'operator', now = Date.now() }) {
  const name = String(reviewerName || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2) return { ok: false, code: 'NAME_REQUIRED', message: 'Type the reviewer’s name as Google shows it.' };
  const stop = await db.prepare(`SELECT s.id, r.route_date FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.id = ?`).bind(routeStopId).first();
  if (!stop) return { ok: false, code: 'NO_SUCH_DELIVERY', message: 'Pick the delivery this review is for.' };
  const ts = new Date(now).toISOString();
  const date = reviewDate && DATE.test(reviewDate) ? reviewDate : businessDate(now);
  const key = 'books:' + routeStopId + ':' + name.toLowerCase();
  const known = await db.prepare(`SELECT e.id, m.id AS match_id FROM review_events e LEFT JOIN review_matches m ON m.review_event_id = e.id
     WHERE e.source = 'GOOGLE_PASTE' AND e.external_id = ?`).bind(key).first();
  if (known) return { ok: true, already: true, match_id: known.match_id };
  const evId = newId('rvw'), matchId = newId('rvm');
  await db.prepare(`INSERT INTO review_events (id, source, external_id, reviewer_name, normalized_name, rating, review_text, review_date, review_date_basis, raw_json, imported_at)
                    VALUES (?, 'GOOGLE_PASTE', ?, ?, ?, ?, NULL, ?, 'REAL', ?, ?)`)
    .bind(evId, key, name, name.toLowerCase(), Math.max(1, Math.min(5, Number(rating) || 5)), date, JSON.stringify({ added_by: by, from: 'CLOSE_THE_BOOKS' }), ts).run();
  await db.prepare(`INSERT INTO review_matches (id, review_event_id, order_id, route_stop_id, driver_id, status, confidence, evidence_json, created_at)
                    VALUES (?, ?, NULL, NULL, NULL, 'NEEDS_REVIEW', 'NO_CANDIDATE', ?, ?)`)
    .bind(matchId, evId, JSON.stringify({ reviewer_name: name, why: 'added by the owner on CLOSE THE BOOKS' }), ts).run();
  const r = await resolveReviewMatch(db, matchId, { routeStopId, by, now: ts });
  return { ...r, review_event_id: evId };
}

/* ------------------------------------------------------------------ I SENT THE MONEY */

/* One driver, the days of the range he is owed for, the method and the amount Bray sent. The amount must be what the
   books say (a different amount means something above is wrong, and it is said, not absorbed). Each day is paid through
   payDriver (the pay ledger, the review and referral stamps, the tip passed on), the send is recorded, and every day whose
   checks are now clean is closed. */
export async function sentTheMoney(db, { driverId, from, to, method, amountCents, by = 'operator', paidOn = null, now = Date.now(), writeKey = null }) {
  const m = String(method || '').toUpperCase();
  if (m !== 'VENMO' && m !== 'ZELLE') return { ok: false, code: 'BAD_METHOD', message: 'Venmo or Zelle?' };
  const books = await booksRange(db, { from, to, now });
  const p = books.pay.find((x) => String(x.driver_id) === String(driverId));
  if (!p) return { ok: false, code: 'NO_SUCH_DRIVER', message: 'That driver has nothing in these days.' };
  if (p.blocked.length) return { ok: false, code: 'HOURS_NEEDED', message: p.blocked[0].words, blocked: p.blocked };
  if (p.total_cents <= 0) return { ok: true, already: true, closed: [] };
  if (cents(amountCents) !== p.total_cents) {
    return { ok: false, code: 'AMOUNT_DIFFERS', message: 'The books say ' + textMoney(p.total_cents) + ' for ' + p.first_name + ', not ' + textMoney(amountCents) +
      '. Fix the hours, reviews or tips first, so the books and the send agree.', expected_cents: p.total_cents };
  }
  const day = paidOn && DATE.test(paidOn) ? paidOn : businessDate(now);
  const out = [];
  for (const date of p.dates) {
    const r = await payDriver(db, date, driverId, { include: [], method: m, by, paidAt: day, now, writeKey: writeKey ? String(writeKey).slice(0, 30) + ':' + date : null });
    if (!r.ok) return { ...r, paid_dates: out };
    out.push(date);
  }
  await markBonusesPaid(db, p, { day, by });
  const payoutId = newId('bpo');
  await db.prepare(`INSERT INTO books_payouts (id, driver_id, from_date, to_date, dates_json, method, kind, amount_cents, wages_cents, tips_cents, gas_cents, pay_text, paid_on, created_by, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, 'SENT', ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(payoutId, driverId, books.from, books.to, JSON.stringify(out), m, p.total_cents, p.labor_cents + p.review_cents + p.referral_cents, p.tips_cents, p.gas_cents,
      p.text, day, by, nowIso()).run();
  await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'BOOKS_MONEY_SENT', entityType: 'driver', entityId: driverId,
    after: { payout_id: payoutId, dates: out, method: m, amount_cents: p.total_cents, tips_cents: p.tips_cents, gas_cents: p.gas_cents } }).catch(() => null);
  const closed = [], stillOpen = [];
  for (const date of p.dates) {
    const c = await closeOutDay(db, date, { by, now }).catch((e) => ({ ok: false, message: String(e && e.message) }));
    if (c && c.ok) closed.push(date); else stillOpen.push({ date, why: (c && c.message) || 'not clean yet' });
  }
  return { ok: true, payout_id: payoutId, paid_dates: out, amount_cents: p.total_cents, closed, still_open: stillOpen };
}

/* Every review bonus this send paid is PAID: the ones that went into a pay record (stamped by payDriver) and the ones for
   days already paid, which never enter the wage ledger and get their own expense row (source BOOKS) on their delivery day. */
async function markBonusesPaid(db, p, { day, by }) {
  const stamped = await db.prepare(
    `SELECT b.id FROM driver_bonuses b JOIN employee_compensation c ON c.id = b.compensation_id
      WHERE b.driver_id = ? AND b.status = 'EARNED' AND c.payment_status = 'PAID'`).bind(p.driver_id).all().catch(() => ({ results: [] }));
  const stmts = (stamped.results || []).map((r) => db.prepare(`UPDATE driver_bonuses SET status = 'PAID', paid_at = ? WHERE id = ? AND status = 'EARNED'`).bind(day, r.id));
  const ts = nowIso();
  for (const r of p.reviews.filter((x) => x.after_pay)) {
    stmts.push(db.prepare(`UPDATE driver_bonuses SET status = 'PAID', paid_at = ? WHERE id = ? AND status = 'EARNED' AND compensation_id IS NULL`).bind(day, r.bonus_id));
    stmts.push(db.prepare(`INSERT INTO expenses (id, amount_cents, description, occurred_at, source, status, data_mode, created_by, created_at, updated_at, business_date, category, notes)
                           VALUES (?, ?, ?, ?, 'BOOKS', 'RECORDED', 'PRODUCTION', ?, ?, ?, ?, 'REVIEW_INCENTIVE', ?)`)
      .bind(newId('exp'), cents(r.cents), 'Review incentive ' + shortDate(r.date) + ' (paid after the day was paid)', ts, by, ts, ts, r.date,
        'Bonus ' + r.bonus_id + ' for ' + noDash(r.customer_name) + ', paid ' + day + '.'));
  }
  if (stmts.length) await db.batch(stmts);
}

/* ALREADY PAID BY HAND (one-time backfill, owner 2026-10-22). Bray paid some days and review bonuses out of his own Venmo
   or Zelle before the app knew. scope REVIEWS marks only the review bonuses the books would pay (on unpaid days and after
   paid ones) as PAID on that date, outside the wage ledger, so neither the books nor EMPLOYEE_OWED count them again; ALL
   also records the days' pay as paid on that date through the pay ledger (it needs the hours, like any pay). */
export async function paidByHand(db, { driverId, from, to, method = 'VENMO', paidOn, scope = 'ALL', by = 'operator', now = Date.now() }) {
  const m = String(method || '').toUpperCase();
  if (m !== 'VENMO' && m !== 'ZELLE') return { ok: false, code: 'BAD_METHOD', message: 'Venmo or Zelle?' };
  if (!DATE.test(String(paidOn || ''))) return { ok: false, code: 'BAD_DATE', message: 'Which day did you pay him?' };
  const sc = String(scope || 'ALL').toUpperCase() === 'REVIEWS' ? 'REVIEWS' : 'ALL';
  const books = await booksRange(db, { from, to, now });
  const p = books.pay.find((x) => String(x.driver_id) === String(driverId));
  if (!p) return { ok: false, code: 'NO_SUCH_DRIVER', message: 'That driver has nothing in these days.' };
  if (sc === 'ALL' && p.blocked.length) return { ok: false, code: 'HOURS_NEEDED', message: p.blocked[0].words, blocked: p.blocked };
  const ts = nowIso();
  const paidDates = [];
  if (sc === 'ALL') {
    for (const date of p.dates) {
      const r = await payDriver(db, date, driverId, { include: [], method: m, by, paidAt: paidOn, now });
      if (!r.ok) return { ...r, paid_dates: paidDates };
      paidDates.push(date);
    }
    await markBonusesPaid(db, p, { day: paidOn, by });
  } else {
    const stmts = p.reviews.map((r) => db.prepare(`UPDATE driver_bonuses SET status = 'PAID', paid_at = ? WHERE id = ? AND status = 'EARNED' AND compensation_id IS NULL`).bind(paidOn, r.bonus_id));
    if (stmts.length) await db.batch(stmts);
  }
  const cents_ = sc === 'ALL' ? p.total_cents : p.review_cents;
  const payoutId = newId('bpo');
  await db.prepare(`INSERT INTO books_payouts (id, driver_id, from_date, to_date, dates_json, method, kind, amount_cents, wages_cents, tips_cents, gas_cents, pay_text, paid_on, created_by, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, 'BY_HAND', ?, ?, ?, ?, NULL, ?, ?, ?)`)
    .bind(payoutId, driverId, books.from, books.to, JSON.stringify(paidDates), m, cents_, sc === 'ALL' ? p.labor_cents + p.review_cents + p.referral_cents : p.review_cents,
      sc === 'ALL' ? p.tips_cents : 0, sc === 'ALL' ? p.gas_cents : 0, paidOn, by, ts).run();
  await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'BOOKS_PAID_BY_HAND', entityType: 'driver', entityId: driverId,
    after: { payout_id: payoutId, scope: sc, paid_on: paidOn, method: m, dates: paidDates, bonuses: p.reviews.map((r) => r.bonus_id), amount_cents: cents_ } }).catch(() => null);
  const closed = [];
  if (sc === 'ALL') for (const date of p.dates) { const c = await closeOutDay(db, date, { by, now }).catch(() => null); if (c && c.ok) closed.push(date); }
  return { ok: true, payout_id: payoutId, scope: sc, paid_dates: paidDates, bonuses: p.reviews.map((r) => r.bonus_id), amount_cents: cents_, closed };
}

/* Close every day of the range whose checks are clean (after the last driver is paid, or a day with nobody to pay). */
export async function closeCleanDays(db, { from, to, by = 'operator', now = Date.now() }) {
  const dates = await deliveryDatesBetween(db, from, to);
  const closed = [], stillOpen = [];
  for (const date of dates) {
    const c = await closeOutDay(db, date, { by, now }).catch((e) => ({ ok: false, message: String(e && e.message) }));
    if (c && c.ok) closed.push(date); else stillOpen.push({ date, why: (c && c.message) || 'not clean yet', checks: (c && c.checks) || [] });
  }
  return { ok: true, closed, still_open: stillOpen };
}

export const _test = { andList, hoursDecimal, deliveryDatesBetween, addDays };
