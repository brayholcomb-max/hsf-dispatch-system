/* THE BACK OFFICE (5.0H.72)
 *
 * What HSF is supposed to do here is arithmetic and matching, so that Bray
 * never retypes a fact the system already holds and never pays anybody twice
 * because two screens both knew about the same Saturday.
 *
 * THREE RULES RUN THROUGH ALL OF IT:
 *
 *   1. OWED IS A CALCULATION. PAID IS A FACT ABOUT THE WORLD. The app may
 *      compute the first for ever and must never conclude the second.
 *   2. UNKNOWN IS NOT ZERO. A stop with no verified amount is unverified, not
 *      paid, not free, and not $0.
 *   3. A MANUAL RECORD NEVER IMPERSONATES AN OBSERVED ONE. Everything carries
 *      how it was learned, and nothing invents a timeline to fill a column.
 */

import { businessToday } from './business-date.mjs';

export const WORK_SOURCES = ['APP_DERIVED', 'MANUAL_CONFIRMED', 'CORRECTION'];
export const PAY_METHODS = ['CASH', 'CHECK', 'VENMO', 'ZELLE', 'OTHER'];

/* A DELIBERATELY SHORT LIST (5.0H.72, Phase 5).
   A chart of accounts is a thing a business grows into, not a thing it is
   handed. Six buckets and OTHER cover every expense HSF has ever had, and an
   expense is NEVER blocked because none of them fits. */
export const EXPENSE_CATEGORIES = [
  'WOOD_INVENTORY', 'FUEL_VEHICLE', 'EQUIPMENT_TOOLS',
  'MARKETING', 'SOFTWARE_TECHNOLOGY', 'OTHER_OPERATING'
];

/* EMPLOYEE PAY IS NOT AN EXPENSE ENTRY. It has its own ledger with hours, a
   rate and a payment fact, and letting it be typed as a $104 expense would
   produce a number that no work record explains and that double-counts the
   moment the ledger pays it properly. */
export const EXPENSE_CATEGORY_REFUSED = 'EMPLOYEE_COMPENSATION';

/* ---------------------------------------------------------------- THE RATE
   One authority, versioned with the prices. Until 5.0H.72 the settled $16.00
   lived as the integer 1600 in six files. */
export async function driverHourlyCents(db) {
  try {
    const row = await db.prepare(
      `SELECT driver_hourly_cents FROM standards_revisions
        WHERE active = 1 ORDER BY rev DESC LIMIT 1`).first();
    const c = row && Number(row.driver_hourly_cents);
    if (Number.isFinite(c) && c > 0) return c;
  } catch { /* falls through to the settled rate below */ }
  return 1600;
}

/* ------------------------------------------------------------ WORK -> OWED
   Minutes times a rate, plus only the bonuses whose evidence exists. There is
   no rounding cleverness: minutes are exact, and the half-cent is resolved by
   rounding to the nearest cent once, at the end. */
export function owedFrom({ minutes, hourlyCents, bonusCents = 0, adjustmentCents = 0 }) {
  const m = Math.max(0, Number(minutes) || 0);
  const base = Math.round((m * Number(hourlyCents)) / 60);
  const owed = base + (Number(bonusCents) || 0) + (Number(adjustmentCents) || 0);
  return { base_cents: base, owed_cents: Math.max(0, owed) };
}

/* Minutes from whatever the person actually knew. Either a pair of times, or a
   duration — and never a duration reverse-engineered into invented times. */
export function minutesFrom({ startAt, endAt, hours, minutes }) {
  if (Number.isFinite(Number(minutes)) && minutes !== null && minutes !== '') {
    return Math.max(0, Math.round(Number(minutes)));
  }
  if (hours !== undefined && hours !== null && hours !== '' && Number.isFinite(Number(hours))) {
    return Math.max(0, Math.round(Number(hours) * 60));
  }
  const a = Date.parse(startAt || ''), b = Date.parse(endAt || '');
  if (isFinite(a) && isFinite(b) && b > a) return Math.round((b - a) / 60000);
  return null;   // NOT zero. Nobody said how long they worked.
}

/* --------------------------------------------------------- DOUBLE PAYMENT
   THE FAILURE THIS EXISTS TO PREVENT:
   Conrad's Saturday closes in the app and produces a work record. A fortnight
   later Bray is told "Conrad worked six and a half hours that day" and types
   it in. Both are true statements about the same day, and paying both is
   paying Conrad twice.
   The database already refuses a second APP_DERIVED row for a day. This is the
   half the database cannot do: noticing that a MANUAL row describes a day an
   APP row already covers, and refusing to answer which is right. */
export async function duplicateWork(db, { dataMode = 'PRODUCTION' } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT w.driver_id, w.work_date, d.display_name AS driver_name,
            COUNT(*) AS n,
            SUM(w.minutes) AS total_minutes,
            GROUP_CONCAT(w.id) AS ids,
            GROUP_CONCAT(w.source) AS sources,
            GROUP_CONCAT(w.minutes) AS minutes_each
       FROM employee_work w
       JOIN drivers d ON d.id = w.driver_id
      WHERE w.status = 'RECORDED' AND w.data_mode = ?
      GROUP BY w.driver_id, w.work_date
     HAVING COUNT(*) > 1`
  ).bind(dataMode).all();

  return results.map((r) => {
    const sources = String(r.sources || '').split(',');
    const mixed = sources.includes('APP_DERIVED') &&
      sources.some((s) => s === 'MANUAL_CONFIRMED');
    return {
      driver_id: r.driver_id,
      driver_name: r.driver_name,
      work_date: r.work_date,
      record_ids: String(r.ids || '').split(','),
      sources,
      minutes_each: String(r.minutes_each || '').split(',').map(Number),
      total_minutes: Number(r.total_minutes) || 0,
      /* An app record and a hand-typed record for the same day is the
         dangerous shape. Two manual records may be a real morning and a real
         evening, so it is reported without an accusation. */
      likely_duplicate: mixed,
      headline: (String(r.driver_name || 'A driver').split(/\s+/)[0] || 'A driver').toUpperCase() +
        ' HAS TWO WORK RECORDS FOR ' + r.work_date,
      detail: mixed
        ? 'One came from the app closing that day and one was typed in later. ' +
          'Paying both would pay the same hours twice.'
        : 'Two records for the same day. They may both be real; nothing has ' +
          'been paid on either.',
      action: 'Open the day and say which record is true.'
    };
  });
}

/* ---------------------------------------------------------- WHAT IS OWED
   Completed work with no live compensation row, or a compensation row that has
   never been paid. This is the query behind PEOPLE TO PAY. */
export async function peopleToPay(db, { dataMode = 'PRODUCTION' } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT c.id, c.driver_id, c.work_id, c.work_date, c.minutes,
            c.hourly_cents, c.base_cents, c.bonus_cents, c.bonus_reason,
            c.adjustment_cents, c.adjustment_reason, c.owed_cents,
            c.paid_cents, c.payment_status, c.source,
            d.display_name AS driver_name,
            w.source AS work_source, w.evidence AS work_evidence
       FROM employee_compensation c
       JOIN drivers d ON d.id = c.driver_id
       LEFT JOIN employee_work w ON w.id = c.work_id
      WHERE c.status = 'RECORDED' AND c.data_mode = ?
        AND c.payment_status IN ('OWED','PARTIAL')
      ORDER BY c.work_date ASC`
  ).bind(dataMode).all();
  return results.map((r) => ({
    ...r,
    still_owed_cents: Math.max(0, Number(r.owed_cents || 0) - Number(r.paid_cents || 0))
  }));
}

/* Work nobody has calculated pay for yet. Not an error — it is the queue. */
export async function workWithoutCompensation(db, { dataMode = 'PRODUCTION' } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT w.id, w.driver_id, w.work_date, w.minutes, w.source, w.evidence,
            d.display_name AS driver_name
       FROM employee_work w
       JOIN drivers d ON d.id = w.driver_id
       LEFT JOIN employee_compensation c
              ON c.work_id = w.id AND c.status = 'RECORDED'
      WHERE w.status = 'RECORDED' AND w.data_mode = ? AND c.id IS NULL
      ORDER BY w.work_date ASC`
  ).bind(dataMode).all();
  return results;
}

/* ------------------------------------------------------------ CASH CUSTODY
   Money that a delivery says was collected and that nobody has said reached
   the business. The open row is the money; a handoff is a new row. */
export async function cashOutstanding(db, { dataMode = 'PRODUCTION' } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT c.id, c.amount_cents, c.instrument, c.held_by_kind,
            c.held_by_driver_id, c.held_by_identity, c.order_id,
            c.route_stop_id, c.source, c.created_at,
            d.display_name AS driver_name
       FROM cash_custody c
       LEFT JOIN drivers d ON d.id = c.held_by_driver_id
      WHERE c.status = 'OPEN' AND c.data_mode = ?
      ORDER BY c.created_at ASC`
  ).bind(dataMode).all();
  return results;
}

/* --------------------------------------------------- CUSTOMER MONEY, HONESTLY
   Reported is what a driver tapped. Verified is what somebody checked. The gap
   between them is the whole job, and it is never closed by assuming. */
export async function customerMoneyOpen(db, { dataMode = 'PRODUCTION' } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT r.id, r.occurred_date, r.amount_cents, r.received_cents, r.status,
            r.payment_method, r.source_type, r.order_id, r.driver_id,
            r.difference_cents, r.difference_class
       FROM revenue_entries r
      WHERE r.data_mode = ? AND r.status IN ('UNPAID','PARTIAL')
      ORDER BY r.occurred_date ASC`
  ).bind(dataMode).all();
  return results;
}

/* -------------------------------------------------- WHAT HSF STILL OWES IN WOOD */
export async function openServiceRecovery(db, { dataMode = 'PRODUCTION' } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT * FROM service_recovery
      WHERE status IN ('OPEN','SCHEDULED') AND data_mode = ?
      ORDER BY COALESCE(due_by, requested_date, created_at) ASC`
  ).bind(dataMode).all();
  return results.map((r) => ({
    ...r,
    /* A make-good cannot be planned until somebody knows what it weighs in a
       truck. Saying so is the honest answer; guessing a Junior to make the
       solver accept it is not. */
    plannable: r.load_equivalent_juniors !== null && r.load_equivalent_juniors !== undefined,
    blocked_reason: (r.load_equivalent_juniors === null || r.load_equivalent_juniors === undefined)
      ? 'LOAD SIZE NEEDS CONFIRMATION' : null
  }));
}

/* ------------------------------------------------------------ THE TOTALS
   SEPARATE TOTALS, NEVER A PROFIT LINE (Phase 11).
   HSF does not know every cost it has. Subtracting the costs it happens to
   know from the revenue it happens to have recorded produces a number that
   looks like profit and is not one, and a wrong profit figure is worse than no
   profit figure because somebody will make a decision with it. */
export async function backOfficeTotals(db, { from, to, dataMode = 'PRODUCTION' } = {}) {
  const lo = from || '0000-01-01', hi = to || '9999-12-31';
  const rev = await db.prepare(
    `SELECT COALESCE(SUM(amount_cents),0) AS recognised,
            COALESCE(SUM(received_cents),0) AS received,
            COUNT(*) AS n
       FROM revenue_entries
      WHERE data_mode = ? AND status <> 'VOID'
        AND occurred_date BETWEEN ? AND ?`).bind(dataMode, lo, hi).first();
  const outstanding = await db.prepare(
    `SELECT COALESCE(SUM(amount_cents - received_cents),0) AS c
       FROM revenue_entries
      WHERE data_mode = ? AND status IN ('UNPAID','PARTIAL')
        AND occurred_date BETWEEN ? AND ?`).bind(dataMode, lo, hi).first();
  const exp = await db.prepare(
    `SELECT COALESCE(SUM(amount_cents),0) AS c, COUNT(*) AS n
       FROM expenses
      WHERE data_mode = ? AND status <> 'VOID'
        AND COALESCE(business_date, substr(occurred_at,1,10)) BETWEEN ? AND ?`)
    .bind(dataMode, lo, hi).first();
  const pay = await db.prepare(
    `SELECT COALESCE(SUM(owed_cents),0) AS owed,
            COALESCE(SUM(COALESCE(paid_cents,0)),0) AS paid, COUNT(*) AS n
       FROM employee_compensation
      WHERE data_mode = ? AND status = 'RECORDED'
        AND work_date BETWEEN ? AND ?`).bind(dataMode, lo, hi).first();

  return {
    range: { from: lo === '0000-01-01' ? null : lo, to: hi === '9999-12-31' ? null : hi },
    revenue: {
      recognised_cents: Number(rev.recognised) || 0,
      received_cents: Number(rev.received) || 0,
      outstanding_cents: Number(outstanding.c) || 0,
      entries: Number(rev.n) || 0,
      label: 'Revenue recorded',
      basis: 'Authoritative revenue entries. Recognised is what HSF is owed; ' +
             'received is what has been reported as collected.'
    },
    expenses: {
      total_cents: Number(exp.c) || 0, entries: Number(exp.n) || 0,
      label: 'Recorded operating expenses',
      basis: 'What has been entered. Not a complete cost of doing business.'
    },
    compensation: {
      owed_cents: Number(pay.owed) || 0, paid_cents: Number(pay.paid) || 0,
      entries: Number(pay.n) || 0,
      label: 'Employee compensation',
      basis: 'Owed is calculated from work records. Paid is only what somebody ' +
             'recorded as actually paid.'
    },
    /* Deliberately absent: profit. See the comment above this function. */
    profit_cents: null,
    profit_basis: 'HSF does not know every cost it has, so it does not compute ' +
                  'profit. These totals are what it can stand behind.'
  };
}

/* ------------------------------------------------- FINISH DAY -> BACK OFFICE
   The Driver already told HSF who worked, when the day started and when it
   ended. Asking Bray to type that in again would be the app failing at the one
   thing it is for.

   WHAT IT WILL NOT DO: derive work from a day that did not close. A route that
   was downloaded and abandoned is not a shift, and 5.0H.71 is the pass that
   learned what happens when a missing value is read as a number. */
export async function deriveWorkFromDayClose(db, { routeId, now = new Date().toISOString(), entered_by = 'SYSTEM' } = {}) {
  const close = await db.prepare(
    `SELECT c.route_id, c.driver_id, c.delivery_date, c.closed_at,
            c.recorded_late, c.money_handoff, c.money_note,
            dep.departed_at
       FROM route_day_close c
       LEFT JOIN route_departures dep ON dep.route_id = c.route_id
      WHERE c.route_id = ?`).bind(routeId).first();
  if (!close) return { created: false, reason: 'DAY_NOT_CLOSED' };

  /* THE DAY STARTED WHEN THE TRUCK LEFT, and that is a separate, explicit
     record. It is not the moment the phone opened the app, read the route, or
     looked at the map. */
  const startAt = close.departed_at || null;
  /* A CLOSE RECORDED THE NEXT DAY IS NOT A RETURN TIME. Conrad closed the 5th
     on the 6th: a real confirmation, and useless as a clock. Deriving hours
     from it would say he worked twenty-six hours. */
  const endAt = (Number(close.recorded_late) === 1) ? null : (close.closed_at || null);
  const minutes = minutesFrom({ startAt, endAt });
  if (minutes === null) {
    /* The day closed but HSF cannot say how long it took. That is a fact to
       report to Bray, not a zero to record. */
    return { created: false, reason: 'HOURS_UNKNOWN', driver_id: close.driver_id,
             work_date: close.delivery_date,
             why: (Number(close.recorded_late) === 1)
               ? 'The day was closed on a later date, so the close time is not a return time.'
               : 'HSF has no departure time for that day.' };
  }

  const existing = await db.prepare(
    `SELECT id FROM employee_work
      WHERE driver_id = ? AND work_date = ? AND source = 'APP_DERIVED'
        AND status = 'RECORDED' AND data_mode = 'PRODUCTION'`)
    .bind(close.driver_id, close.delivery_date).first();
  if (existing) return { created: false, reason: 'ALREADY_DERIVED', work_id: existing.id };

  return {
    created: true,
    record: {
      driver_id: close.driver_id, work_date: close.delivery_date,
      start_at: startAt, end_at: endAt, minutes,
      source: 'APP_DERIVED', evidence: 'OBSERVED',
      route_id: routeId, day_close_id: close.id, entered_by,
      created_at: now, updated_at: now
    }
  };
}

/* --------------------------------------------------------- THE BRAY QUEUE
   Everything the back office is currently on the hook for, in one read, so
   that MONEY can show one next action rather than a dashboard. */
export async function backOfficeNeeds(db, { dataMode = 'PRODUCTION', now = Date.now() } = {}) {
  const out = [];
  const money = (c) => '$' + (Math.abs(Number(c) || 0) / 100).toFixed(2);

  for (const d of await duplicateWork(db, { dataMode })) {
    if (!d.likely_duplicate) continue;
    out.push({ severity: 'HARD', type: 'POSSIBLE_DUPLICATE_WORK',
      title: d.headline, detail: d.detail, recommended_action: d.action,
      driver_id: d.driver_id, work_date: d.work_date, record_ids: d.record_ids });
  }

  const owed = await peopleToPay(db, { dataMode });
  if (owed.length) {
    const total = owed.reduce((s, r) => s + r.still_owed_cents, 0);
    out.push({ severity: 'WARN', type: 'EMPLOYEE_OWED',
      title: owed.length === 1
        ? (String(owed[0].driver_name || '').split(/\s+/)[0] || 'Someone').toUpperCase() +
          ' IS OWED ' + money(owed[0].still_owed_cents)
        : owed.length + ' PEOPLE ARE OWED ' + money(total),
      detail: 'Calculated from recorded work. Nobody is marked paid until a ' +
              'payment is actually recorded.',
      recommended_action: 'Open PEOPLE TO PAY.',
      owed_cents: total, people: owed.length });
  }

  const cash = await cashOutstanding(db, { dataMode });
  const withDriver = cash.filter((c) => c.held_by_kind === 'DRIVER');
  if (withDriver.length) {
    const total = withDriver.reduce((s, c) => s + Number(c.amount_cents || 0), 0);
    out.push({ severity: 'WARN', type: 'CASH_WITH_DRIVER',
      title: money(total) + ' IN CASH IS STILL WITH A DRIVER',
      detail: 'Marked collected on a delivery. Nobody has recorded it reaching ' +
              'the business.',
      recommended_action: 'Record the handoff when you have it.',
      amount_cents: total, items: withDriver.length });
  }

  const recovery = await openServiceRecovery(db, { dataMode });
  for (const r of recovery) {
    out.push({ severity: 'WARN', type: 'SERVICE_RECOVERY_DUE',
      title: 'A CUSTOMER IS OWED A MAKE-UP DELIVERY',
      detail: (r.custom_description || (r.quantity + ' × ' + r.package)) +
        (r.blocked_reason ? '. ' + r.blocked_reason + ' before it can be planned.' : '.'),
      recommended_action: r.blocked_reason
        ? 'Confirm what this takes up in a truck.'
        : 'Put it on a Saturday.',
      service_recovery_id: r.id, blocks_delivery: false });
  }
  return out;
}
