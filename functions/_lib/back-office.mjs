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

import { businessToday, storedDaySql } from './business-date.mjs';
import { LEDGER_CUTOVER } from './review-attribution.mjs';
import { recordReferralBonuses, unpaidReferralBonuses, referralWords } from './referral-bonus.mjs';
import { newId } from './db.mjs';
import { properFirstName } from './customer-name.mjs';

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
/* MORE WORK THE SAME DAY IS SAID SO (money-books-fixes-1, B2). A second record for one person and
   one day is accepted only when the person entering it says it is ADDITIONAL work and why — a real
   evening after a real morning, a drive back to the barn the app never saw. The reason is kept at the
   front of the record's notes, where this detector reads it. */
export const ADDITIONAL_WORK_PREFIX = 'ADDITIONAL: ';

export async function duplicateWork(db, { dataMode = 'PRODUCTION' } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT w.driver_id, w.work_date, d.display_name AS driver_name,
            COUNT(*) AS n,
            SUM(CASE WHEN w.notes LIKE '${ADDITIONAL_WORK_PREFIX}%' THEN 1 ELSE 0 END) AS additional,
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
    /* TWO HAND-TYPED RECORDS ARE THE SAME DANGER (B2). Only an app record beside a typed one was
       ever called a likely duplicate, so typing a day in twice paid it twice in silence. What is
       NOT a likely duplicate is a day with one record plus records each marked ADDITIONAL, with a
       reason, by the person who entered them. */
    const unexplained = Number(r.n) - Number(r.additional || 0);
    const likely = unexplained > 1;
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
      likely_duplicate: likely,
      additional_records: Number(r.additional || 0),
      headline: (String(r.driver_name || 'A driver').split(/\s+/)[0] || 'A driver').toUpperCase() +
        ' HAS TWO WORK RECORDS FOR ' + r.work_date,
      detail: mixed && likely
        ? 'One came from the app closing that day and one was typed in later. ' +
          'Paying both would pay the same hours twice.'
        : likely
          ? 'The same day was typed in more than once and neither says it is extra work. ' +
            'Paying both would pay the same hours twice.'
          : 'More than one record for the same day, each extra one marked as additional work ' +
            'with a reason.',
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
    `SELECT c.id, c.amount_cents, c.expected_cents, c.amount_source, c.instrument,
            c.held_by_kind, c.held_by_driver_id, c.held_by_identity, c.order_id,
            c.route_stop_id, c.source, c.created_at,
            d.display_name AS driver_name
       FROM cash_custody c
       LEFT JOIN drivers d ON d.id = c.held_by_driver_id
      WHERE c.status = 'OPEN' AND c.data_mode = ?
      ORDER BY c.created_at ASC`
  ).bind(dataMode).all();
  /* AN ABSENT SOURCE IS AN UNVERIFIED ONE (5.0H.75). Rows written before the
     column existed were derived from the invoice too, so treating a missing
     value as "counted" would launder exactly the rows this fix exists for. */
  return results.map((r) => ({
    ...r,
    verified: r.amount_source === 'VERIFIED',
    expected_cents: r.expected_cents === null || r.expected_cents === undefined
      ? r.amount_cents : r.expected_cents
  }));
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
/* CAN THIS MAKE-GOOD BE PUT ON A SATURDAY? (5.0H.74)
 *
 * It used to mean "has somebody typed in a load equivalent", and the answer for
 * the real one was no, for ever, because that is arithmetic and the owner
 * rightly refused to do it by hand.
 *
 * The business rule he settled: a custom piece count is converted to a planning
 * load by dividing by the ACTIVE Junior piece standard, and
 * `juniorEquivalent('CUSTOM', …)` has always done exactly that. So a recovery
 * that knows how many pieces it owes IS plannable — HSF works the load out at
 * planning time, from the standard that is live then rather than one frozen
 * into this row.
 *
 * What genuinely cannot be planned is a promise nobody has quantified: "we owe
 * them some wood". That still says so, and still says it in words. */
export function recoveryPlanning(r) {
  const pieces = Number(r && r.custom_quantity);
  const qty = Number(r && r.quantity);
  const hasPieces = Number.isFinite(pieces) && pieces > 0;
  const hasPackage = !!(r && r.package) && Number.isFinite(qty) && qty > 0;
  /* An explicit equivalent still wins when somebody measured one. */
  const explicit = r && r.load_equivalent_juniors !== null &&
    r.load_equivalent_juniors !== undefined;
  const plannable = hasPieces || hasPackage || explicit;
  return {
    plannable,
    /* Named for what is actually missing, which is the quantity, not a
       conversion HSF is perfectly able to do itself. */
    blocked_reason: plannable ? null : 'HOW MUCH IS OWED IS NOT RECORDED',
    load_basis: explicit ? 'MEASURED'
      : (hasPieces ? 'PIECES_OVER_ACTIVE_JUNIOR_STANDARD'
        : (hasPackage ? 'PACKAGE' : null))
  };
}

export async function openServiceRecovery(db, { dataMode = 'PRODUCTION', includeScheduled = true } = {}) {
  /* THE FULFILMENT'S STATE COMES WITH IT (5.0H.76). A promise that is already
     on a Saturday as a delivery must not also be a card telling somebody to put
     it on a Saturday — that is the duplicate the owner reported. A promise
     whose fulfilment was cancelled is owed again, and says so. */
  const { results = [] } = await db.prepare(
    `SELECT r.*, f.order_status AS fulfilment_status, oo.customer_name AS customer_name
       FROM service_recovery r
       LEFT JOIN orders f ON f.id = r.fulfilled_order_id
       LEFT JOIN orders oo ON oo.id = r.original_order_id
      WHERE r.status IN ('OPEN','SCHEDULED') AND r.data_mode = ?
      ORDER BY COALESCE(r.due_by, r.requested_date, r.created_at) ASC`
  ).bind(dataMode).all();
  const DEAD = ['CANCELED', 'VOID'];
  const mapped = results.map((r) => ({
    ...r,
    ...recoveryPlanning(r),
    live_fulfilment: !!(r.fulfilled_order_id && r.fulfilment_status &&
      DEAD.indexOf(String(r.fulfilment_status).toUpperCase()) === -1)
  }));
  return includeScheduled ? mapped : mapped.filter((r) => !r.live_fulfilment);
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
  /* The Georgia day, not the UTC date of the instant (ops-integrity-1). */
  const expDays = storedDaySql({ dateCol: 'business_date', stampCol: 'occurred_at' }, lo, hi);
  const exp = await db.prepare(
    `SELECT COALESCE(SUM(amount_cents),0) AS c, COUNT(*) AS n
       FROM expenses
      WHERE data_mode = ? AND status <> 'VOID'
        /* the day close-out's rows are labor and bonuses, counted under compensation below */
        AND COALESCE(source, '') <> 'DAY_CLOSEOUT'
        AND ${expDays.sql}`)
    .bind(dataMode, ...expDays.binds).first();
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
  /* THE SAME FACTS THE SHIFT READ MODEL USES (timekeeping-1), so the work record, the MONEY day line and the RETURN
     TIME REQUIRED card can never be computed from different rows. */
  const [close, policy] = await Promise.all([
    factsStatement(db, 'r.id = ? AND c.route_id IS NOT NULL', [routeId]).first(),
    payStartBasis(db)
  ]);
  if (!close) return { created: false, reason: 'DAY_NOT_CLOSED' };
  close.delivery_date = close.route_date;
  await withToldBarnTimes(db, [close]);

  /* WHERE THE PAID DAY STARTS IS THE OWNER'S RULE (driver pay rules, 2026-10-11): THE BARN TIME BRAY TOLD THE DRIVER,
     from the sent driver group text or the approved plan (told-barn-time.mjs) to the day's close (the owner may still edit
     the end: "official end"). With no told time for that driver and day it starts at the barn arrival tap, with neither at
     the departure, and the record says which, because a floor is a real time and a guess is not. An explicit stored
     override (BARN_ARRIVAL / ROUTE_DEPARTURE) is honoured as before. */
  const start = payStartFrom(close, policy.basis);
  const startAt = start.at;
  const startNote = payStartNote(start, policy.basis);
  /* A CLOSE RECORDED THE NEXT DAY IS NOT A RETURN TIME. Conrad closed the 5th
     on the 6th: a real confirmation, and useless as a clock. Deriving hours
     from it would say he worked twenty-six hours. */
  const endAt = payEndFrom(close);
  let minutes = minutesFrom({ startAt, endAt });
  /* A ZERO-MINUTE DAY IS NOT A DAY (5.0H.73).

     A departure and a close recorded in the same second — a replayed sync, a
     test fixture, a phone whose clock jumped — produces 0, which is a number,
     which would sail past the null check below and become a work record worth
     nothing. Somebody would then be shown as owed $0.00 for a Saturday he
     worked. Unknown is not zero here either, so anything under a threshold no
     real firewood delivery could fit inside is reported as unknown. */
  const MIN_CREDIBLE_MINUTES = 15;
  if (minutes !== null && minutes < MIN_CREDIBLE_MINUTES) minutes = null;
  if (minutes === null) {
    /* The day closed but HSF cannot say how long it took. That is a fact to
       report to Bray, not a zero to record. */
    return { created: false, reason: 'HOURS_UNKNOWN', driver_id: close.driver_id,
             work_date: close.delivery_date,
             why: (Number(close.recorded_late) === 1)
               ? 'The day was closed on a later date, so the close time is not a return time.'
               : policy.basis === 'BARN_ARRIVAL' || policy.basis === 'TOLD_BARN_TIME'
                 ? 'HSF has no told barn time, barn arrival or departure time for that day, so it recorded nothing rather than a ' +
                   'zero-hour shift.'
                 : 'HSF has no usable departure time for that day, so it recorded ' +
                   'nothing rather than a zero-hour shift.' };
  }

  const existing = await db.prepare(
    `SELECT id FROM employee_work
      WHERE driver_id = ? AND work_date = ? AND source = 'APP_DERIVED'
        AND status = 'RECORDED' AND data_mode = 'PRODUCTION'`)
    .bind(close.driver_id, close.delivery_date).first();
  if (existing) return { created: false, reason: 'ALREADY_DERIVED', work_id: existing.id };

  /* HOURS SOMEBODY ALREADY TYPED FOR THIS PERSON AND DAY (ops-integrity-1, RISK-2). Only an earlier
     APP record stopped a derivation, so a day Bray had entered by hand and then the driver finished
     became two work rows and two amounts owed. The typed record stands; what the app worked out is
     kept beside it for comparison (heldDerivationEvidence) and raised on Needs attention when the two
     differ — never paid a second time. */
  /* Computed under the owner's pay basis (timekeeping-1), and it says which, so the comparison is like for like. */
  const app = { driver_id: close.driver_id, work_date: close.delivery_date, start_at: startAt, end_at: endAt,
    minutes, route_id: routeId, start_basis: start.used || policy.basis, basis_chosen: !!policy.chosen,
    start_is_departure_floor: !!start.fallback, notes: startNote };
  const held = await holdDerivationIfWorkExists(db, app, { now });
  if (held) return held;

  return {
    created: true,
    record: {
      driver_id: close.driver_id, work_date: close.delivery_date,
      start_at: startAt, end_at: endAt, minutes,
      source: 'APP_DERIVED', evidence: 'OBSERVED',
      /* `route_day_close` is keyed by route_id — it has no `id` column, and
         reading one produced an undefined bind that D1 refused, which the
         close's own try/catch then swallowed. The close's identity IS its
         route. */
      route_id: routeId, day_close_id: close.route_id, entered_by,
      notes: startNote, start_basis: start.used, start_is_departure_floor: start.fallback,
      created_at: now, updated_at: now
    }
  };
}

/* ANY RECORDED WORK FOR THAT PERSON AND DAY STOPS A SECOND, APP-DERIVED ONE (ops-integrity-1).
   Returns the held answer (and keeps the app's figure in audit_log, once per route) or null. */
async function holdDerivationIfWorkExists(db, app, { now = null } = {}) {
  const typed = await db.prepare(
    `SELECT id, minutes, source FROM employee_work
      WHERE driver_id = ? AND work_date = ? AND status = 'RECORDED' AND data_mode = 'PRODUCTION'
      ORDER BY created_at ASC LIMIT 1`).bind(app.driver_id, app.work_date).first();
  if (!typed) return null;
  const ts = now || new Date().toISOString();
  await db.prepare(
    `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
     SELECT ?, 'SYSTEM', 'FINISH_DAY', 'WORK_DERIVATION_HELD', 'route', ?, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM audit_log WHERE action = 'WORK_DERIVATION_HELD'
                          AND entity_type = 'route' AND entity_id = ?)`
  ).bind(newId('aud'), app.route_id, JSON.stringify({ work_id: typed.id, minutes: Number(typed.minutes), source: typed.source }),
    JSON.stringify({ ...app, held_because: 'WORK_ALREADY_RECORDED' }), ts, app.route_id).run().catch(() => null);
  return { created: false, reason: 'WORK_ALREADY_RECORDED', work_id: typed.id, driver_id: app.driver_id,
           work_date: app.work_date, app_record: app,
           why: 'Hours for this person and day were already recorded (' + typed.source + '). The app\u2019s figure (' +
             app.minutes + ' min) is kept for comparison and was not added.' };
}

/* WRITE AN APP-DERIVED WORK RECORD, ONLY IF THE DAY HAS NONE (ops-integrity-1, RISK-2). One statement:
   the check and the insert cannot be split by hours typed at the same moment. Used by FINISH DAY
   (day-close.js) and the back office's derive_work. When it inserts nothing because work exists,
   the app's figure is held as evidence exactly as deriveWorkFromDayClose does. */
export async function recordDerivedWork(db, r, { id = newId('wrk'), enteredBy = 'FINISH_DAY', ts } = {}) {
  const at = ts || new Date().toISOString();
  const res = await db.prepare(
    `INSERT INTO employee_work (id, driver_id, work_date, work_type, start_at, end_at,
       minutes, source, evidence, route_id, day_close_id, status, notes, data_mode,
       entered_by, created_at, updated_at)
     SELECT ?,?,?, 'DELIVERY_DRIVER', ?,?,?, 'APP_DERIVED', 'OBSERVED', ?,?, 'RECORDED', ?,
            'PRODUCTION', ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM employee_work x WHERE x.driver_id = ? AND x.work_date = ?
                          AND x.status = 'RECORDED' AND x.data_mode = 'PRODUCTION')`
  ).bind(id, r.driver_id, r.work_date, r.start_at, r.end_at, r.minutes,
    /* The pay-basis note (timekeeping-1): without it a barn-arrival-paid day reads as departure-based. */
    r.route_id, r.day_close_id, r.notes || null, enteredBy, at, at, r.driver_id, r.work_date).run();
  if (res && res.meta && res.meta.changes) return { inserted: true, work_id: id };
  const held = await holdDerivationIfWorkExists(db, r, { now: at });
  return { inserted: false, held, work_id: held ? held.work_id : null };
}

/* THE APP'S FIGURE BESIDE TYPED HOURS, while it still matters (before the typed day is paid) and
   only when the two differ by more than a quarter of an hour. Raised as the existing
   likely-duplicate review, not as a second amount. */
export async function heldDerivations(db) {
  const { results = [] } = await db.prepare(
    `SELECT a.entity_id AS route_id, a.after_json, w.id AS work_id, w.minutes AS typed_minutes, w.source,
            w.driver_id, w.work_date, d.display_name AS driver_name, c.payment_status
       FROM audit_log a
       JOIN employee_work w ON w.id = json_extract(a.before_json, '$.work_id') AND w.status = 'RECORDED'
       JOIN drivers d ON d.id = w.driver_id
       LEFT JOIN employee_compensation c ON c.work_id = w.id AND c.status = 'RECORDED'
      WHERE a.action = 'WORK_DERIVATION_HELD' AND a.entity_type = 'route'`).all().catch(() => ({ results: [] }));
  const out = [];
  for (const r of results) {
    if (r.payment_status === 'PAID' || r.payment_status === 'PARTIAL') continue;
    let app = {};
    try { app = JSON.parse(r.after_json || '{}'); } catch { app = {}; }
    const appMin = Number(app.minutes), typedMin = Number(r.typed_minutes);
    if (!Number.isFinite(appMin) || Math.abs(appMin - typedMin) <= 15) continue;
    const h = (m) => (m / 60).toFixed(2).replace(/\.00$/, '');
    out.push({ driver_id: r.driver_id, driver_name: r.driver_name, work_date: r.work_date, work_id: r.work_id,
      route_id: r.route_id, typed_minutes: typedMin, app_minutes: appMin,
      headline: (String(r.driver_name || 'A driver').split(/\s+/)[0] || 'A driver').toUpperCase() +
        '\u2019S HOURS FOR ' + r.work_date + ' DIFFER FROM THE APP',
      detail: 'Recorded: ' + h(typedMin) + ' h (' + (r.source === 'APP_DERIVED' ? 'app' : 'typed') + '); that is what will be paid. ' +
        'FINISH DAY worked out ' + h(appMin) + ' h' +
        (app.start_basis ? ' (' + (app.start_basis === 'TOLD_BARN_TIME' ? 'from the barn time you told the driver'
          : (app.start_basis === 'BARN_ARRIVAL' ? 'from barn arrival' : 'from when the truck left')) +
          (app.basis_chosen ? '' : ', owner has not chosen the pay start') + ')' : '') +
        '; it was kept for comparison and not added.',
      action: 'Check the hours before paying.' });
  }
  return out;
}

/* --------------------------------------------------------- THE BRAY QUEUE
   Everything the back office is currently on the hook for, in one read, so
   that MONEY can show one next action rather than a dashboard. */
import { moneyNeeds } from './money-truth.mjs';
import { effectiveTipSql, openTipBalances } from './tip-truth.mjs';
import { factsStatement, payStartBasis, payStartFrom, payEndFrom, payStartNote, returnTimeRequired,
  returnTimeCard, payStartReview, payStartCard } from './shift-evidence.mjs';
import { withToldBarnTimes } from './told-barn-time.mjs';
import { pendingHandovers } from './cash-handover.mjs';

export async function backOfficeNeeds(db, { dataMode = 'PRODUCTION', now = Date.now() } = {}) {
  const out = [];
  const money = (c) => '$' + (Math.abs(Number(c) || 0) / 100).toFixed(2);

  /* MONEY TRUTH (5.0H.82). Bray's work only where automation could not decide.
     The historical-delivery question is already its own card
     (HISTORICAL_CLOSEOUT_NEEDED), so it is not repeated here. */
  /* THE FIVE QUESTIONS START TOGETHER (OCP1). None reads what another decides; asked one after
     another they cost TODAY a D1 round trip each. The order the cards are added in — and so the
     order Bray reads them in — is unchanged. */
  const quiet = (p) => { p.catch(() => {}); return p; };
  const truthP = dataMode === 'PRODUCTION' ? quiet(moneyNeeds(db, {})) : null;
  const dupP = quiet(duplicateWork(db, { dataMode }));
  const owedP = quiet(peopleToPay(db, { dataMode }));
  const cashP = quiet(cashOutstanding(db, { dataMode }));
  /* A DRIVER IS BACK AND NOBODY HAS SAID WHAT CASH HE HANDED OVER (day close-out, owner 2026-10-12): Lyle's one card. */
  const handoverP = dataMode === 'PRODUCTION' ? quiet(pendingHandovers(db, { today: businessToday(now) })) : null;
  const recoveryP = quiet(openServiceRecovery(db, { dataMode, includeScheduled: false }));
  /* THE SHIFT'S TWO OPEN QUESTIONS (timekeeping-1): a day finished with no return to the barn, asked while it is fresh,
     and (only under an explicit pay-start override) unpaid days worked out under the other rule. The owner chose the
     told barn time on 2026-10-11, so there is no "not chosen" question. Started with the rest, so TODAY pays no extra
     round trip for them. */
  const returnP = quiet(returnTimeRequired(db, { now, dataMode }));
  const payStartP = quiet(payStartReview(db, { dataMode }));
  /* NOBODY CAN BE PAID FOR THAT DAY, AND NOTHING SAID SO (MB1). A day the driver finished but
     never departed from in the app has no start time, so no work record is derived, so no pay
     is released — and the app went quiet about it. Production's 2026-09-19 is exactly this:
     both routes closed at the barn, neither has a departure, nobody has been paid. */
  /* A TIP BIGGER THAN THE DELIVERY IS A QUESTION, NOT A FACT (MB1). Production's 2026-09-19 has
     a $305.00 tip recorded against a $295.00 delivery — almost certainly the whole payment typed
     into the tip box. A tip is the driver's money and HSF will not quietly reclassify it, so it
     asks. */
  const oddTipP = quiet(db.prepare(
    `SELECT s.id AS route_stop_id, o.customer_name, ${effectiveTipSql('s.id', 'p.tip_cents')} AS tip_cents,
            COALESCE(s.finalized_amount_cents, o.amount_due_cents) AS due_cents, r.route_date
       FROM payment_status p
       JOIN route_stops s ON s.id = p.route_stop_id
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
      WHERE COALESCE(${effectiveTipSql('s.id', 'p.tip_cents')}, 0) > 0
        AND COALESCE(${effectiveTipSql('s.id', 'p.tip_cents')}, 0) >= COALESCE(s.finalized_amount_cents, o.amount_due_cents, 0)
        AND COALESCE(r.data_mode, 'PRODUCTION') = ?
      ORDER BY r.route_date DESC LIMIT 5`
  ).bind(dataMode).all());
  /* WHOSE DAY HAS NO HOURS, BY PERSON AND DAY (money-books-fixes-1, B2). This matched work to a
     route, and hours typed on ENTER HOURS carry no route — so a day that had been entered and PAID
     (production's 2026-09-19, both drivers) stayed on the card for ever, and the card counted routes
     rather than days. Work is a person's day, whichever door it came through: a record for that
     driver on that date, from any source, answers it. And a delivered day nobody finished in the app
     never closed, so it was never asked about at all (Lowell's 2026-09-26) — against this card's own
     rule. A day counts once it is over (before today, by the Georgia calendar) and something on it
     was delivered, or once it was closed. */
  const hoursP = quiet(db.prepare(
    `SELECT r.driver_id, r.route_date, d.display_name AS driver_name,
            MIN(r.id) AS route_id, GROUP_CONCAT(r.id) AS route_ids,
            MAX(dep.departed_at) AS departed_at,
            MAX(CASE WHEN c.route_id IS NULL THEN 0 ELSE 1 END) AS closed,
            MAX(COALESCE(c.recorded_late, 0)) AS recorded_late
       FROM routes r
       JOIN drivers d ON d.id = r.driver_id
       LEFT JOIN route_day_close c ON c.route_id = r.id
       LEFT JOIN route_departures dep ON dep.route_id = r.id
      WHERE r.status <> 'CANCELED' AND COALESCE(r.data_mode, 'PRODUCTION') = ?
        AND r.practice_session_id IS NULL
        AND (c.route_id IS NOT NULL
             OR (r.route_date < ? AND EXISTS (SELECT 1 FROM route_stops s
                                               WHERE s.route_id = r.id AND s.status = 'COMPLETE')))
        AND NOT EXISTS (SELECT 1 FROM employee_work w
                         WHERE w.driver_id = r.driver_id AND w.work_date = r.route_date
                           AND w.status = 'RECORDED' AND w.data_mode = ?)
      GROUP BY r.driver_id, r.route_date
      ORDER BY r.route_date ASC, d.display_name ASC`
  ).bind(dataMode, businessToday(now), dataMode).all());

  if (dataMode === 'PRODUCTION') {
    try {
      const truth = await truthP;
      const c = truth.counts;
      /* THE PILE, SPLIT (money-texts-1, owner 2026-10-25: "25 PAYMENTS TO VERIFY" mixed everything). One card for what
         only needs the owner to LOOK (cash not handed in, Venmo / Zelle / a check not confirmed), by method, confirmed in
         one go on MONEY → REVIEW; one for the REAL PROBLEMS (not paid, short, an amount nobody recorded), which are on
         Still owed with the text to send. The confirm endpoint is the same (money-truth VERIFY_PAYMENT). */
      const look = truth.payments.filter((p) => p.verify_bucket === 'LOOK');
      const problems = truth.payments.filter((p) => p.verify_bucket !== 'LOOK');
      if (look.length) {
        const groups = truth.look_groups || [];
        const cents = look.reduce((s, p) => s + Math.max(0, Number(p.reported_cents || 0)), 0);
        out.push({ severity: 'WARN', type: 'PAYMENT_NEEDS_VERIFICATION',
          title: look.length + (look.length === 1 ? ' PAYMENT TO CONFIRM' : ' PAYMENTS TO CONFIRM'),
          detail: groups.map((g) => g.words + ' ' + g.count + ' (' + money(g.cents) + ')').join(' \u00b7 ') + '. ' +
            'The driver reported them in full. Look in the cash, Venmo and Chase, then confirm all you have seen at once.',
          recommended_action: 'Open MONEY → REVIEW, tick what you have seen, and CONFIRM ALL I\u2019VE SEEN.',
          amount_cents: cents, items: look.length, groups });
      }
      if (problems.length) {
        const due = problems.reduce((s, p) => s + Math.max(0, Number(p.amount_cents || 0) - Number(p.received_cents || 0)), 0);
        const tally = new Map();
        for (const p of problems) tally.set(p.problem_words, (tally.get(p.problem_words) || 0) + 1);
        out.push({ severity: 'WARN', type: 'PAYMENT_PROBLEMS',
          title: problems.length + (problems.length === 1 ? ' PAYMENT PROBLEM' : ' PAYMENT PROBLEMS'),
          detail: [...tally.entries()].map(([w, n]) => n + ' ' + String(w).toLowerCase()).join(' \u00b7 ') + '. ' +
            money(due) + ' HSF has not received. Each one is on Still owed with the text to send.',
          recommended_action: 'Open Still owed.', card_action: 'owed-open',
          amount_cents: due, items: problems.length });
      }
      /* Revenue Track is the owner's informal sheet, never a back-office task (5.0H.84). */
      for (const q of truth.data_questions) {
        out.push({ severity: 'WARN', type: 'MONEY_DATA_QUESTION',
          title: q.type === 'UNLINKED_MONEY_MAY_COVER_ORDERS'
            ? 'DOES ' + money(q.amount_cents) + ' RECORDED ON ' + q.entry_date + ' COVER ' + q.order_ids.length +
              (q.order_ids.length === 1 ? ' DELIVERY?' : ' DELIVERIES?')
            : 'ONE ORDER HAS ' + q.entries + ' MONEY LINES',
          detail: q.type === 'UNLINKED_MONEY_MAY_COVER_ORDERS'
            ? 'It matches what the ' + q.business_date + ' orders were due. Linking it stops that money being booked twice.'
            : 'HSF books one charge per real order. A person has to say which line is right.',
          recommended_action: 'Open MONEY → REVIEW.', record_ids: q.entry_id ? [q.entry_id] : [q.order_id] });
      }
    } catch { /* money truth being unreadable must not take the back office down */ }
  }

  for (const d of await dupP) {
    if (!d.likely_duplicate) continue;
    out.push({ severity: 'HARD', type: 'POSSIBLE_DUPLICATE_WORK',
      title: d.headline, detail: d.detail, recommended_action: d.action,
      driver_id: d.driver_id, work_date: d.work_date, record_ids: d.record_ids });
  }
  /* Typed hours beside what the app worked out and did not add (ops-integrity-1, RISK-2). */
  if (dataMode === 'PRODUCTION') {
    for (const h of await heldDerivations(db).catch(() => [])) {
      out.push({ severity: 'WARN', type: 'POSSIBLE_DUPLICATE_WORK', held_app_record: true,
        title: h.headline, detail: h.detail, recommended_action: h.action,
        driver_id: h.driver_id, work_date: h.work_date, record_ids: [h.work_id] });
    }
  }

  const owed = await owedP;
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

  for (const t of (((await oddTipP) || {}).results || [])) {
    out.push({ severity: 'WARN', type: 'TIP_LOOKS_WRONG',
      title: money(t.tip_cents) + ' TIP ON A ' + money(t.due_cents) + ' DELIVERY?',
      detail: 'A tip at least as large as the delivery usually means the whole payment was typed ' +
        'into the tip box. A tip is the driver\u2019s money, so HSF will not change it on its own.',
      recommended_action: 'Open MONEY and correct the payment if that is what happened.',
      record_ids: [t.route_stop_id], amount_cents: t.tip_cents, work_date: t.route_date });
  }

  /* A TIP THE OWNER CORRECTED LEFT A BALANCE (data-repair-1, B). The driver already had more (or less) than
     the corrected tip. Paid history is never rewritten, so the difference is its own item and stays here
     until the owner says it has been settled. */
  if (dataMode === 'PRODUCTION') {
    try {
      for (const b of await openTipBalances(db)) {
        const first = (String(b.driver_name || '').split(/\s+/)[0] || 'The driver');
        const owesBack = Number(b.balance_cents) > 0;
        out.push({ severity: 'WARN', type: 'TIP_BALANCE_OPEN',
          title: owesBack ? first.toUpperCase() + ' OWES HSF ' + money(b.balance_cents) + ' BACK ON A TIP'
            : 'HSF OWES ' + first.toUpperCase() + ' ' + money(b.balance_cents) + ' ON A TIP',
          detail: 'The tip on ' + (b.customer_name || 'a delivery') + ' (' + b.delivery_date + ') was corrected from ' +
            money(b.old_tip_cents) + ' to ' + money(b.new_tip_cents) + '. ' + first + ' already has ' + money(b.driver_received_cents) +
            ' of it. What was paid is left as it was; this is the difference.',
          recommended_action: owesBack ? 'Settle it when ' + first + ' has paid it back.' : 'Settle it when ' + first + ' has been paid it.',
          correction_id: b.id, driver_id: b.driver_id, record_ids: [b.route_stop_id],
          amount_cents: Math.abs(Number(b.balance_cents)), balance_cents: Number(b.balance_cents), work_date: b.delivery_date });
      }
    } catch { /* the tip ledger being unreadable must not take the back office down */ }
  }

  /* PAY HOURS NEED REVIEW — never a $0 day, and never silence. */
  const hoursRows = ((await hoursP) || {}).results || [];
  if (hoursRows.length) {
    const days = [...new Set(hoursRows.map((r) => r.route_date))];
    const who = [...new Set(hoursRows.map((r) => String(r.driver_name || '').split(/\s+/)[0]))].filter(Boolean);
    const neverClosed = hoursRows.filter((r) => !Number(r.closed)).length;
    out.push({ severity: 'WARN', type: 'PAY_HOURS_NEEDED',
      title: hoursRows.length === 1
        ? (who[0] || 'SOMEBODY').toUpperCase() + '’S HOURS FOR ' + days[0] + ' NEED REVIEW'
        : hoursRows.length + ' DAYS OF PAY NEED HOURS',
      detail: hoursRows.every((r) => !r.departed_at && Number(r.closed))
        ? 'The day was finished in the app but no departure was recorded, so HSF has no start ' +
          'time and cannot work out what is owed. It is not $0 — it is unknown.'
        : neverClosed === hoursRows.length
          ? 'Deliveries were made but the day was never finished in the app, so HSF has no end ' +
            'time and cannot work out what is owed. It is not $0 — it is unknown.'
          : 'HSF cannot work the hours out from what the app recorded. Nobody is paid from a guess.',
      recommended_action: hoursRows.length === 1 ? 'Enter the hours ' + (who[0] || 'he') + ' worked.'
        : 'Open PEOPLE TO PAY and enter the hours worked.',
      days, people: who.length, items: hoursRows.length, never_closed: neverClosed,
      driver_days: hoursRows.map((r) => ({ driver_id: r.driver_id, work_date: r.route_date,
        closed: !!Number(r.closed), departed: !!r.departed_at })),
      /* ONE DAY, ONE DRIVER: the card opens the hours sheet itself (DP1). */
      work_date: days.length === 1 ? days[0] : null,
      hours_driver_id: hoursRows.length === 1 ? hoursRows[0].driver_id : null,
      record_ids: hoursRows.map((r) => r.route_id) });
  }

  /* RETURN TIME REQUIRED — one card per day that ended away from the barn with nobody saying where. Bounded by the
     drivers who closed in the look-back; capped anyway, the rest counted on the last card. */
  try {
    const need = (await returnP) || [];
    const shown = need.slice(0, 6);
    for (const r of shown) out.push(returnTimeCard(r));
    if (need.length > shown.length) {
      out[out.length - 1].detail += ' ' + (need.length - shown.length) + ' more days need the same answer.';
    }
  } catch { /* the shift read being unreadable must not take the back office down */ }

  /* WHEN PAY STARTS, while the owner has not said (or changed his answer after days were worked out). */
  try {
    const review = await payStartP;
    const card = review ? payStartCard(review) : null;
    if (card) out.push(card);
  } catch { /* advisory */ }

  const cash = await cashP;
  const withDriver = cash.filter((c) => c.held_by_kind === 'DRIVER');
  if (withDriver.length) {
    const total = withDriver.reduce((s, c) => s + Number(c.amount_cents || 0), 0);
    const unverified = withDriver.filter((c) => !c.verified).length;
    /* THE HEADLINE STOPS SHORT OF WHAT HSF KNOWS (5.0H.75). It used to read
       "$295 IN CASH IS STILL WITH A DRIVER" on the strength of an invoice.
       When nobody has counted it, the number is what the customer owed and the
       card says so. */
    /* THE HEADLINE IS ONLY EVER THE COUNTED MONEY (MB1). With some deliveries counted and
       some not, `total` mixed counted cash with invoice amounts and the card announced the sum
       as cash a driver is carrying. The figure is what was counted; the rest is said in words,
       as deliveries nobody has a figure for. */
    const countedTotal = withDriver.filter((c) => c.verified)
      .reduce((s, c) => s + Number(c.amount_cents || 0), 0);
    const uncountedExpected = withDriver.filter((c) => !c.verified)
      .reduce((s, c) => s + Number(c.expected_cents || c.amount_cents || 0), 0);
    out.push({ severity: 'WARN', type: 'CASH_WITH_DRIVER',
      title: unverified === withDriver.length
        ? 'CASH FROM ' + withDriver.length +
          (withDriver.length === 1 ? ' DELIVERY' : ' DELIVERIES') + ' IS STILL WITH A DRIVER'
        : money(countedTotal) + ' IN CASH IS STILL WITH A DRIVER',
      detail: unverified === withDriver.length
        ? 'Nobody recorded how much was collected, so HSF cannot say what is being carried. ' +
          'What the customers owed came to ' + money(uncountedExpected) + '.'
        : unverified
          ? money(countedTotal) + ' was counted and is not recorded as reaching the business. ' +
            unverified + (unverified === 1 ? ' more delivery has' : ' more deliveries have') +
            ' no collected figure at all.'
          : 'Counted and still not recorded as reaching the business.',
      recommended_action: 'Record the handoff, and the amount, when you have it.',
      amount_cents: countedTotal, expected_cents: uncountedExpected,
      expected_only: unverified === withDriver.length,
      unverified_items: unverified, items: withDriver.length });
  }

  /* "SILAS IS BACK: CASH HE HANDED YOU? $300  [CONFIRM] [DIFFERENT AMOUNT]" (owner 2026-10-12). One card per driver and day, on Lyle's
     TODAY; one tap records it (day-closeout.js, action handover). The amount is what the driver collected in cash at the door. */
  if (handoverP) {
    try {
      for (const h of ((await handoverP) || []).slice(0, 6)) {
        const first = (String(h.driver_name || '').replace(/^ZZ\s+/i, '').split(/\s+/)[0] || 'The driver');
        const amt = h.expected_cents % 100 === 0 ? '$' + (h.expected_cents / 100) : money(h.expected_cents);
        out.push({ severity: 'WARN', type: 'CASH_HANDOVER',
          title: first + ' is back: cash he handed you? ' + amt,
          detail: first + ' collected ' + money(h.expected_cents) + ' in cash at the doors on ' + h.date + '. Tap CONFIRM if he handed you that.',
          recommended_action: 'CONFIRM, or enter what he really handed you.',
          driver_id: h.driver_id, first_name: first, work_date: h.date, amount_cents: h.expected_cents });
      }
    } catch { /* the cash read being unreadable must not take the back office down */ }
  }

  /* ONLY THE PROMISES THAT ARE NOT ALREADY A DELIVERY ON SOMEBODY'S SCREEN.
     A make-good that is on Saturday is on TODAY as that Saturday's work; a
     second card about the same job is the duplicate this pass removes. */
  const recovery = await recoveryP;
  for (const r of recovery) {
    /* A CUSTOMER WHO HAS AN ISSUE, NOT YET A MAKE-UP DELIVERY (day-after-1). CUSTOMER HAS AN ISSUE on the
       day-after sheet opens a case with no wood quantified: nobody has decided what HSF owes. Calling that
       "owed a make-up delivery" invents a decision. It is one actionable card, it ranks above the routine
       texts (today.js), and it hides that customer's review request until it is resolved. */
    const isIssue = !r.plannable && !r.live_fulfilment && !r.fulfilled_order_id &&
      String(r.pricing_treatment || 'UNRESOLVED') === 'UNRESOLVED';
    const who = properFirstName(r.customer_name);
    out.push({ severity: 'WARN', type: 'SERVICE_RECOVERY_DUE',
      title: isIssue ? 'A CUSTOMER HAS AN ISSUE' : 'A CUSTOMER IS OWED A MAKE-UP DELIVERY',
      detail: isIssue
        ? (who ? who + ' reported a problem with the delivery' : 'A customer reported a problem with the delivery') +
          '. Nobody has decided yet what HSF is doing about it.'
        : (r.custom_description || (r.quantity + ' × ' + r.package)) +
          (r.blocked_reason ? '. ' + r.blocked_reason + ' before it can be planned.' : '.'),
      recommended_action: isIssue
        ? 'Call them, find out what happened, and decide what HSF will do.'
        : (r.blocked_reason ? 'Confirm what this takes up in a truck.' : 'Put it on a Saturday.'),
      service_recovery_id: r.id, blocks_delivery: false,
      /* ONE CUSTOMER, ONE CONCERN (OS1): the customer this make-good is for, so their check-in,
         review and delivery-issue cards fold behind it instead of standing beside it. Read only
         by customer-concern.mjs; the card's own button is unchanged. */
      concern_order_id: r.original_order_id || null });
  }
  return out;
}

/* ===========================================================================
   CLOSE YOUR WORK, AND PAY REVIEW FOLLOWS (5.0H.73)
   ===========================================================================

   The owner's idea, in his words: "we don't pay till they mark their orders
   complete. Just tell them, when they do that, it triggers us to pay."

   Two halves, and both matter.

   THE GATE. A route's pay is not released until every stop on it has a
   truthful terminal state and the day is durably closed. Not "mostly done",
   not "the driver says so" — the stops themselves, read from the database.

   THE PROMISE. Once those are true, HSF does the rest. Bray does not press
   CALCULATE. The only thing left for a person is the payment itself, because
   that is the only part that is a fact about the world rather than arithmetic.

   WHAT IT IS NOT: a punishment. A driver who genuinely worked and whose day
   never got recorded is still paid, through the manual path, and the record
   says it was manual. The gate is an incentive to close the day, not a way to
   avoid paying a seventeen-year-old for work he did. */

export const PAY_STATES = [
  'WORK_IN_PROGRESS', 'CLOSEOUT_INCOMPLETE', 'PAY_CALCULATION_PENDING',
  'READY_TO_PAY', 'PARTIAL', 'PAID', 'NEEDS_MANUAL_REVIEW'
];

/* A stop is finished when it has an answer, not when somebody stopped looking
   at it. COMPLETE is the ordinary one; a cancellation and a resolved exception
   are the other two truthful ways a stop ends. */
const TERMINAL_STOP_STATUSES = ['COMPLETE', 'CANCELED', 'RESOLVED'];

export async function routePayReadiness(db, routeId) {
  const route = await db.prepare(
    `SELECT r.id, r.driver_id, r.route_date, r.status,
            d.display_name AS driver_name
       FROM routes r LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE r.id = ?`).bind(routeId).first();
  if (!route) return { state: 'NEEDS_MANUAL_REVIEW', reason: 'NO_SUCH_ROUTE' };

  const { results: stops = [] } = await db.prepare(
    `SELECT id, status, order_id, stop_sequence FROM route_stops
      WHERE route_id = ? ORDER BY stop_sequence`).bind(routeId).all();

  const close = await db.prepare(
    `SELECT route_id, closed_at FROM route_day_close WHERE route_id = ?`)
    .bind(routeId).first();

  /* LEFT FOR THE OFFICE (move-stop-1, owner 11/22: "pay for his DELIVERED stops goes through right away; only the skipped
     stops wait for the office"). A stop the driver left open at FINISH DAY ("The office moved these / I'm not doing them",
     an open DRIVER_LEFT_STOP problem on a closed day) is the office's to settle: it no longer holds his pay. It is still
     owed and still on TODAY; it is listed here as left_for_office. */
  let leftForOffice = new Set();
  if (close) {
    const { results: left = [] } = await db.prepare(
      `SELECT DISTINCT e.route_stop_id FROM exceptions e JOIN route_stops s ON s.id = e.route_stop_id
        WHERE s.route_id = ? AND e.type = 'DRIVER_LEFT_STOP' AND e.resolved = 0`).bind(routeId).all()
      .catch(() => ({ results: [] }));
    leftForOffice = new Set(left.map((r) => String(r.route_stop_id)));
  }
  const notTerminal = stops.filter(
    (s) => TERMINAL_STOP_STATUSES.indexOf(String(s.status || '').toUpperCase()) === -1);
  const unfinished = notTerminal.filter((s) => !leftForOffice.has(String(s.id)));

  const work = await db.prepare(
    `SELECT id, minutes FROM employee_work
      WHERE route_id = ? AND status = 'RECORDED' AND data_mode = 'PRODUCTION'`)
    .bind(routeId).first();

  const comp = work ? await db.prepare(
    `SELECT id, owed_cents, paid_cents, payment_status FROM employee_compensation
      WHERE work_id = ? AND status = 'RECORDED' AND data_mode = 'PRODUCTION'`)
    .bind(work.id).first() : null;

  const base = {
    route_id: routeId, driver_id: route.driver_id, driver_name: route.driver_name,
    work_date: route.route_date,
    stops_total: stops.length, stops_finished: stops.length - unfinished.length,
    unfinished: unfinished.map((s) => ({ stop_id: s.id, order_id: s.order_id,
      seq: s.stop_sequence, status: s.status })),
    left_for_office: notTerminal.filter((s) => leftForOffice.has(String(s.id))).map((s) => ({ stop_id: s.id, order_id: s.order_id })),
    day_closed: !!close, work_id: work ? work.id : null,
    compensation_id: comp ? comp.id : null
  };

  if (comp && comp.payment_status === 'PAID') return { ...base, state: 'PAID' };
  if (comp && comp.payment_status === 'PARTIAL') return { ...base, state: 'PARTIAL' };
  if (comp) return { ...base, state: 'READY_TO_PAY', owed_cents: comp.owed_cents };

  if (unfinished.length) return { ...base, state: 'WORK_IN_PROGRESS' };
  if (!close) return { ...base, state: 'CLOSEOUT_INCOMPLETE' };

  /* Everything the gate asks for is true and no pay record exists yet. That is
     not a failure — it is the window between the close and the derivation, and
     the repair sweep below closes it. */
  return { ...base, state: 'PAY_CALCULATION_PENDING' };
}

/* WORK PLUS RATE, WRITTEN ONCE. Returns the compensation row, creating it only
   if the gate is satisfied and one does not already exist. Idempotent by the
   unique index on work_id as well as by the check here, because two syncs
   arriving together must not produce two amounts owed. */
export async function releasePayForRoute(db, routeId, { now, entered_by = 'SYSTEM' } = {}) {
  const ready = await routePayReadiness(db, routeId);
  if (ready.state !== 'PAY_CALCULATION_PENDING') {
    return { created: false, state: ready.state, reason: ready.state, readiness: ready };
  }
  if (!ready.work_id) {
    return { created: false, state: 'NEEDS_MANUAL_REVIEW', reason: 'NO_WORK_RECORD',
             readiness: ready };
  }

  const work = await db.prepare(
    `SELECT * FROM employee_work WHERE id = ?`).bind(ready.work_id).first();
  const rate = await driverHourlyCents(db);
  /* EARNED BONUSES REACH THE PAY PACKET (MB1).
   *
   * This released `bonus_cents = 0` always, and nothing anywhere joined `driver_bonuses` to the
   * pay ledger — so a $5 a driver had earned could only reach him if somebody remembered it and
   * typed it in. Only bonuses HSF's own ledger decided are taken automatically: a review from
   * before the ledger cutover may already have been paid in cash at the time, and paying from
   * "we have no record" is how somebody is paid twice. Those stay advisory and are surfaced for
   * a person to check. The bonus rows are stamped with the compensation row they went into, so a
   * second release cannot pick them up again. */
  const { results: earned = [] } = await db.prepare(
    `SELECT b.id, b.amount_cents
       FROM driver_bonuses b
       JOIN review_matches m ON m.id = b.review_match_id
       JOIN review_events e ON e.id = m.review_event_id
      WHERE b.driver_id = ? AND b.status = 'EARNED' AND b.compensation_id IS NULL
        AND COALESCE(e.confirmed_date, e.review_date, '') >= ?`
  ).bind(work.driver_id, LEDGER_CUTOVER).all().catch(() => ({ results: [] }));
  const reviewCents = earned.reduce((n, b) => n + Number(b.amount_cents || 0), 0);
  const ts = now || new Date().toISOString();
  /* REFERRAL BONUS (driver pay rules, owner 2026-10-11): an order this driver referred, once it is delivered, earns him
     $30 / $10 / $4 / $100 by package, once per order (referral-bonus.mjs; the UNIQUE index in 0097 is what keeps it
     once). It rides in the same bonus_cents with its own words in bonus_reason, and the ledger row is stamped with this
     pay record, exactly as the review bonuses above are. A driver with no pay record yet collects it at his next one. */
  await recordReferralBonuses(db, { driverId: work.driver_id, now: ts });
  const referred = await unpaidReferralBonuses(db, work.driver_id);
  const referralCents = referred.reduce((n, b) => n + Number(b.amount_cents || 0), 0);
  const bonusCents = reviewCents + referralCents;
  const bonusReason = [
    earned.length ? earned.length + ' five-star review bonus' + (earned.length === 1 ? '' : 'es') : null,
    referred.length ? referralWords(referralCents, referred.length) : null
  ].filter(Boolean).join('; ') || null;
  const { base_cents, owed_cents } = owedFrom({ minutes: work.minutes, hourlyCents: rate, bonusCents });
  const id = 'cmp_' + [...crypto.getRandomValues(new Uint8Array(10))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');

  try {
    await db.prepare(
      `INSERT INTO employee_compensation (id, driver_id, work_id, work_date, minutes,
         hourly_cents, base_cents, bonus_cents, bonus_reason, adjustment_cents, owed_cents,
         payment_status, source, status, data_mode, entered_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,0,?, 'OWED', 'SYSTEM_DERIVED', 'RECORDED', 'PRODUCTION',
               ?, ?, ?)`
    ).bind(id, work.driver_id, work.id, work.work_date, work.minutes, rate,
      base_cents, bonusCents, bonusReason,
      owed_cents, entered_by, ts, ts).run();
    /* Stamped only after the row exists, so a failed release leaves the bonuses payable. */
    if (earned.length) {
      await db.batch(earned.map((b) => db.prepare(
        `UPDATE driver_bonuses SET compensation_id = ? WHERE id = ? AND compensation_id IS NULL`
      ).bind(id, b.id))).catch(() => null);
    }
    if (referred.length) {
      await db.batch(referred.map((b) => db.prepare(
        `UPDATE driver_referral_bonuses SET compensation_id = ? WHERE id = ? AND compensation_id IS NULL`
      ).bind(id, b.id))).catch(() => null);
    }
  } catch (e) {
    /* The unique index did its job: another sync got there first. That is a
       success, not an error. */
    const existing = await db.prepare(
      `SELECT id FROM employee_compensation
        WHERE work_id = ? AND status = 'RECORDED' AND data_mode = 'PRODUCTION'`)
      .bind(work.id).first();
    if (existing) return { created: false, state: 'READY_TO_PAY', compensation_id: existing.id,
                           reason: 'ALREADY_RELEASED' };
    throw e;
  }
  return { created: true, state: 'READY_TO_PAY', compensation_id: id,
           owed_cents, minutes: work.minutes, driver_id: work.driver_id };
}

/* THE REPAIR SWEEP.

   A post-close write can fail: the database is busy, the worker is evicted, the
   request is cut off after the close was saved. The driver's day is closed
   either way — that is the rule the close is built on — so the pay it should
   have produced would otherwise sit unmade for ever, and nobody would know,
   because the failure left no trace on any screen.

   So every eligible closed day is swept. It is deterministic, it is safe to run
   as often as anything likes, and it creates exactly one compensation record
   per route because `releasePayForRoute` is idempotent. */
export async function sweepUnpaidClosedDays(db, { now, limit = 50 } = {}) {
  const { results: candidates = [] } = await db.prepare(
    `SELECT c.route_id
       FROM route_day_close c
       JOIN routes r ON r.id = c.route_id
       LEFT JOIN employee_work w
              ON w.route_id = c.route_id AND w.status = 'RECORDED'
             AND w.data_mode = 'PRODUCTION'
       LEFT JOIN employee_compensation p
              ON p.work_id = w.id AND p.status = 'RECORDED'
             AND p.data_mode = 'PRODUCTION'
      WHERE p.id IS NULL
        AND r.practice_session_id IS NULL
        AND (r.data_mode IS NULL OR r.data_mode = 'PRODUCTION')
      ORDER BY c.closed_at DESC
      LIMIT ?`).bind(limit).all();

  const out = { checked: candidates.length, released: [], not_ready: [] };
  for (const c of candidates) {
    try {
      const r = await releasePayForRoute(db, c.route_id, { now, entered_by: 'REPAIR_SWEEP' });
      if (r.created) out.released.push({ route_id: c.route_id, compensation_id: r.compensation_id });
      else out.not_ready.push({ route_id: c.route_id, state: r.state });
    } catch (e) {
      out.not_ready.push({ route_id: c.route_id, state: 'ERROR' });
    }
  }
  return out;
}
