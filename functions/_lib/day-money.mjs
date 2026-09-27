/* ONE DAY'S MONEY, ANSWERED ONCE (MB1, 2026-09-22).
 *
 * Every money surface used to answer "is this day's money finished?" its own way, and the
 * Saturday stage answered it with a query that knew about none of the decisions a person had
 * already made. It read `amount_override_cents - verified_amount_cents` straight off the order,
 * so CLOSE OUT THE MONEY stayed on the screen after an approved amount changed the price, after
 * a write-off, after cash was recorded received without re-typing the figure, and after the day
 * review was confirmed. That is the "close out the money keeps showing after confirming" report,
 * and it was true: nothing that a person did could ever clear it.
 *
 * This file does not add another money truth. It composes the ones that already exist:
 *
 *   what the customer owed      `price-truth.mjs` (finalized amount first, then the rule)
 *   what actually arrived       `money-truth.mjs` receivedFromPayment — cash when the business
 *                               has it, electronic when somebody verified it
 *   who holds business cash     the `cash_custody` ledger
 *   what a driver is owed       `employee_work` / `employee_compensation`
 *   what was spent              `expenses`
 *
 * TWO ENTRY POINTS, because they are asked in different places:
 *
 *   dayMoneyOpen()  one set-based question — is there money work left on this day, and how
 *                   much of it is known? TODAY asks this on every load, so it is one statement
 *                   plus the settlement check, and never a per-stop loop.
 *   dayMoney()      the whole day for the money screens: per driver, custody, pay, deposits.
 *
 * UNKNOWN IS NOT ZERO AND IT IS NOT A DEBT. A delivery where nobody recorded what was collected
 * is counted as a delivery with an unknown collection. It is never added to what a driver is
 * carrying, and never subtracted from what a customer owes. Production on 2026-09-19 has three
 * such stops, and $587.40 of "cash a driver is holding" that nobody ever said was collected.
 *
 * TIPS ARE NEVER HSF MONEY. They are read here only so a settlement can show them beside the
 * business figures and say they are the driver's. */
import { customerAmountSql } from './price-truth.mjs';
import { moneyByDriver } from './money-by-driver.mjs';
import { driverHourlyCents } from './back-office.mjs';
import { BONUS_CENTS, LEDGER_CUTOVER, BONUS_CLASS } from './review-attribution.mjs';

const money = (c) => '$' + (Number(c || 0) / 100).toFixed(2);
const int = (v) => (v === null || v === undefined ? null : Number(v));

/* What the customer owed for this stop: the amount frozen at approval when there is one, and
   otherwise the standing rule (override, accepted long-distance fee, complimentary is $0). */
const EXPECTED = `COALESCE(s.finalized_amount_cents, ${customerAmountSql('o')})`;

/* Money in hand, in SQL, by the same rule receivedFromPayment uses in JS. A driver saying
   "Venmo" is not money; cash counts when the business has it. */
const PHYSICAL = `UPPER(COALESCE(p.method,'')) IN ('CASH','CHECK')`;
/* COALESCE EVERY NULLABLE COLUMN. A stop whose custody state is NULL made `custody_state =
   'RECEIVED'` evaluate to NULL rather than false, and NULL propagated through the AND/OR into
   every CASE, so cash still with a driver silently counted as nothing at all. */
const GOT = `((${PHYSICAL} AND COALESCE(p.custody_state,'') = 'RECEIVED')
              OR (NOT ${PHYSICAL} AND UPPER(COALESCE(p.reconciliation_status,'')) IN ('VERIFIED','RECONCILED')
                  AND p.verified_amount_cents IS NOT NULL))`;
const WRITTEN_OFF = `UPPER(COALESCE(p.method,'')) = 'WRITTEN_OFF'`;
const NOTHING_RECORDED = `(p.route_stop_id IS NULL OR p.method IS NULL OR UPPER(p.method) = 'UNPAID')`;

/* IS THERE MONEY WORK LEFT ON THIS DAY?  One statement, plus "did a person already close it".
 *
 * Three different kinds of open money, kept apart because they need different actions:
 *   customer_owes        nobody has recorded any payment           → chase the customer
 *   with_driver          a driver reported cash nobody has counted → collect and count it
 *   awaiting_verification an electronic payment nobody has checked → check the account
 * and separately: deliveries where nobody recorded what was collected, which are UNKNOWN. */
export async function dayMoneyOpen(db, date, { dataMode = 'PRODUCTION' } = {}) {
  const rowP = db.prepare(
    `SELECT COUNT(*) AS deliveries,
            SUM(CASE WHEN ${WRITTEN_OFF} THEN 1 ELSE 0 END) AS written_off,
            SUM(CASE WHEN ${GOT} THEN 1 ELSE 0 END) AS received,
            SUM(CASE WHEN NOT ${GOT} AND NOT ${WRITTEN_OFF} AND ${NOTHING_RECORDED}
                     THEN 1 ELSE 0 END) AS customer_owes,
            COALESCE(SUM(CASE WHEN NOT ${GOT} AND NOT ${WRITTEN_OFF} AND ${NOTHING_RECORDED}
                              THEN ${EXPECTED} ELSE 0 END), 0) AS customer_owes_cents,
            SUM(CASE WHEN NOT ${GOT} AND NOT ${WRITTEN_OFF} AND NOT ${NOTHING_RECORDED}
                          AND ${PHYSICAL} THEN 1 ELSE 0 END) AS with_driver,
            COALESCE(SUM(CASE WHEN NOT ${GOT} AND NOT ${WRITTEN_OFF} AND NOT ${NOTHING_RECORDED}
                              AND ${PHYSICAL} THEN COALESCE(p.verified_amount_cents, 0) ELSE 0 END), 0)
              AS with_driver_counted_cents,
            SUM(CASE WHEN NOT ${GOT} AND NOT ${WRITTEN_OFF} AND NOT ${NOTHING_RECORDED}
                          AND NOT ${PHYSICAL} THEN 1 ELSE 0 END) AS awaiting_verification,
            COALESCE(SUM(CASE WHEN NOT ${GOT} AND NOT ${WRITTEN_OFF} AND NOT ${NOTHING_RECORDED}
                              AND NOT ${PHYSICAL} THEN ${EXPECTED} ELSE 0 END), 0)
              AS awaiting_verification_cents,
            SUM(CASE WHEN NOT ${GOT} AND NOT ${WRITTEN_OFF} AND NOT ${NOTHING_RECORDED}
                          AND p.verified_amount_cents IS NULL THEN 1 ELSE 0 END) AS unknown_collection
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN payment_status p ON p.route_stop_id = s.id
      WHERE r.route_date = ? AND r.status != 'CANCELED' AND s.status = 'COMPLETE'
        AND COALESCE(r.data_mode, 'PRODUCTION') = ?
        AND o.archived_at IS NULL AND o.pre_cutover = 0
        AND o.order_status NOT IN ('CANCELED', 'VOID')
        AND ${EXPECTED} > 0`
  ).bind(date, dataMode).first();
  /* CONFIRMING THE DAY IS A DECISION, AND IT STICKS. The review settles the day's money; if a
     new problem appears afterwards it raises its own card rather than reopening the stage.
     OS1: the entity type is 'delivery_date', the one `obligations.mjs` raises DAY_REVIEW under and
     `confirmSettlement` completes. This read 'delivery_day' (the staffing cards' type), so a real
     confirmed day never read as settled and its money card came back on every TODAY load. */
  const settledP = db.prepare(
    `SELECT completed_at FROM operator_obligations
      WHERE type = 'DAY_REVIEW' AND entity_type = 'delivery_date' AND entity_id = ?
        AND completed_at IS NOT NULL LIMIT 1`
  ).bind(date).first();
  const [row, settled] = await Promise.all([rowP, settledP]);
  const r = row || {};
  const n = (k) => Number(r[k] || 0);
  const open_deliveries = n('customer_owes') + n('with_driver') + n('awaiting_verification');
  const known_cents = n('customer_owes_cents') + n('with_driver_counted_cents') + n('awaiting_verification_cents');
  return {
    date,
    deliveries: n('deliveries'),
    received_deliveries: n('received'),
    written_off_deliveries: n('written_off'),
    customer_owes_cents: n('customer_owes_cents'),
    customer_owes_deliveries: n('customer_owes'),
    with_driver_deliveries: n('with_driver'),
    with_driver_counted_cents: n('with_driver_counted_cents'),
    awaiting_verification_cents: n('awaiting_verification_cents'),
    awaiting_verification_deliveries: n('awaiting_verification'),
    unknown_collection_deliveries: n('unknown_collection'),
    open_deliveries,
    known_open_cents: known_cents,
    settled: !!(settled && settled.completed_at),
    settled_at: (settled && settled.completed_at) || null,
    /* What the Saturday stage asks. A day nobody has closed out, with money still out. */
    open: open_deliveries > 0 && !(settled && settled.completed_at)
  };
}

/* The one sentence for a day's open money. Unknown deliveries are named, never priced. */
export function openMoneyWords(o, { includeUnknown = true } = {}) {
  if (!o || !o.deliveries) return 'No deliveries to count money for.';
  if (o.settled && o.open_deliveries) return 'Closed out. ' + plural(o.open_deliveries, 'delivery', 'deliveries') + ' still open.';
  if (!o.open_deliveries) return 'All the money is accounted for.';
  const parts = [];
  if (o.customer_owes_deliveries) parts.push(money(o.customer_owes_cents) + ' not paid');
  if (o.with_driver_deliveries) {
    const counted = o.with_driver_counted_cents;
    parts.push(counted > 0
      ? money(counted) + ' of cash still with a driver'
      : plural(o.with_driver_deliveries, 'cash delivery', 'cash deliveries') + ' still with a driver');
  }
  if (o.awaiting_verification_deliveries) parts.push(money(o.awaiting_verification_cents) + ' paid but not checked');
  let says = parts.join(' · ');
  if (includeUnknown && o.unknown_collection_deliveries) {
    says += ' · ' + plural(o.unknown_collection_deliveries, 'delivery', 'deliveries') + ' with no collected figure';
  }
  return says;
}

const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

/* ------------------------------------------------------------------ THE WHOLE DAY */

/* Everything the money screens need for one day, derived once. Nothing here writes. */
export async function dayMoney(db, date, { dataMode = 'PRODUCTION' } = {}) {
  const openP = dayMoneyOpen(db, date, { dataMode });
  const custodyP = db.prepare(
    `SELECT c.id, c.amount_cents, c.expected_cents, c.amount_source, c.instrument, c.status,
            c.held_by_kind, c.held_by_driver_id, c.route_stop_id, c.order_id, c.created_at,
            c.deposited_at, c.deposit_reference, d.display_name AS driver_name
       FROM cash_custody c
       LEFT JOIN drivers d ON d.id = c.held_by_driver_id
       LEFT JOIN route_stops s ON s.id = c.route_stop_id
       LEFT JOIN routes r ON r.id = s.route_id
      WHERE c.data_mode = ? AND (r.route_date = ? OR (c.route_stop_id IS NULL AND substr(c.created_at,1,10) = ?))
      ORDER BY c.created_at ASC`
  ).bind(dataMode, date, date).all();
  const payP = db.prepare(
    `SELECT r.id AS route_id, r.driver_id, d.display_name AS driver_name,
            dep.departed_at, dc.closed_at, dc.return_at, dc.return_kind, dc.recorded_late,
            dc.money_handoff,
            w.id AS work_id, w.minutes, w.source AS work_source, w.evidence AS work_evidence,
            c.id AS comp_id, c.owed_cents, c.paid_cents, c.payment_status, c.bonus_cents,
            c.hourly_cents, c.paid_method, c.paid_at
       FROM routes r
       JOIN drivers d ON d.id = r.driver_id
       LEFT JOIN route_departures dep ON dep.route_id = r.id
       LEFT JOIN route_day_close dc ON dc.route_id = r.id
       LEFT JOIN employee_work w ON w.driver_id = r.driver_id AND w.work_date = r.route_date
                                AND w.status = 'RECORDED' AND w.data_mode = ?
       LEFT JOIN employee_compensation c ON c.work_id = w.id AND c.status = 'RECORDED'
      WHERE r.route_date = ? AND r.status = 'APPROVED'
        AND COALESCE(r.data_mode, 'PRODUCTION') = ?`
  ).bind(dataMode, date, dataMode).all();
  const expensesP = db.prepare(
    `SELECT id, amount_cents, description, category, vendor, source
       FROM expenses
      WHERE COALESCE(business_date, substr(occurred_at, 1, 10)) = ?
        AND status != 'VOID' AND data_mode = ?`
  ).bind(date, dataMode).all();
  const bonusP = db.prepare(
    `SELECT b.id, b.driver_id, b.amount_cents, b.status, b.review_match_id,
            e.confirmed_date, e.review_date, d.display_name AS driver_name
       FROM driver_bonuses b
       JOIN review_matches m ON m.id = b.review_match_id
       JOIN review_events e ON e.id = m.review_event_id
       LEFT JOIN drivers d ON d.id = b.driver_id
      WHERE b.status = 'EARNED'`
  ).all();
  const rateP = driverHourlyCents(db);
  const byDriverP = moneyByDriver(db, date).catch(() => null);

  const [open, custody, pay, expenses, bonuses, rate, byDriver] = await Promise.all([
    openP, custodyP, payP, expensesP, bonusP, rateP, byDriverP
  ]);

  const custodyRows = (custody && custody.results) || [];
  const payRows = (pay && pay.results) || [];
  const expenseRows = (expenses && expenses.results) || [];
  const bonusRows = (bonuses && bonuses.results) || [];

  /* WHOSE CASH, AND IS IT COUNTED. An EXPECTED_ONLY row is a delivery where the driver said
     "cash" and nobody said how much. It is reported as a delivery with no counted figure, never
     as money the driver is holding — HSF has no evidence of the amount. */
  const cashByDriver = new Map();
  let toDepositCents = 0;
  const deposits = [];
  for (const c of custodyRows) {
    if (c.status === 'OPEN' && c.held_by_kind === 'DRIVER') {
      const k = c.held_by_driver_id || 'unknown';
      const e = cashByDriver.get(k) || { driver_id: c.held_by_driver_id, driver_name: c.driver_name,
        counted_cents: 0, counted_deliveries: 0, uncounted_deliveries: 0, uncounted_expected_cents: 0 };
      if (c.amount_source === 'VERIFIED') { e.counted_cents += Number(c.amount_cents || 0); e.counted_deliveries += 1; }
      else { e.uncounted_deliveries += 1; e.uncounted_expected_cents += Number(c.expected_cents || c.amount_cents || 0); }
      cashByDriver.set(k, e);
    }
    /* Cash the business has and has not banked yet. A deposit is the end of the trail. */
    if (c.held_by_kind === 'OWNER' && c.status === 'OPEN') {
      toDepositCents += Number(c.amount_cents || 0);
      deposits.push({ id: c.id, amount_cents: c.amount_cents, since: c.created_at });
    }
  }

  /* WHAT EACH DRIVER IS OWED, and when HSF cannot work it out, why.
     A $0 answer where the truth is "we do not know" is the one thing this must never say. */
  const drivers = payRows.map((r) => {
    const cash = cashByDriver.get(r.driver_id) || null;
    const customer = byDriver && byDriver.drivers
      ? byDriver.drivers.find((d) => d.driver_id === r.driver_id) : null;
    const hours = hoursState(r, rate);
    const earned = bonusRows.filter((b) => b.driver_id === r.driver_id);
    const automatic = earned.filter((b) => bonusClass(b) === BONUS_CLASS.AUTOMATIC);
    const advisory = earned.filter((b) => bonusClass(b) !== BONUS_CLASS.AUTOMATIC);
    const bonusCents = automatic.reduce((n, b) => n + Number(b.amount_cents || BONUS_CENTS), 0);
    const owed = r.comp_id !== null && r.comp_id !== undefined ? int(r.owed_cents) : hours.labor_cents;
    const paid = int(r.paid_cents) || 0;
    return {
      driver_id: r.driver_id,
      driver_name: r.driver_name,
      cash_to_return_cents: cash ? cash.counted_cents : 0,
      cash_uncounted_deliveries: cash ? cash.uncounted_deliveries : 0,
      cash_returned: !cash,
      tips_kept_cents: customer ? Number(customer.tips_cents || 0) : 0,
      hours,
      labor_cents: hours.labor_cents,
      bonus_cents: bonusCents,
      bonus_advisory: advisory.length,
      owed_cents: owed === null ? null : owed + (r.comp_id ? 0 : bonusCents),
      paid_cents: paid,
      pay_state: payState(r, hours),
      paid_method: r.paid_method || null,
      paid_at: r.paid_at || null,
      comp_id: r.comp_id || null,
      work_id: r.work_id || null
    };
  });

  const recordedExpenses = expenseRows.reduce((n, e) => n + Number(e.amount_cents || 0), 0);
  const laborKnown = drivers.every((d) => d.labor_cents !== null);
  const laborCents = drivers.reduce((n, d) => n + Number(d.labor_cents || 0), 0);
  const bonusCents = drivers.reduce((n, d) => n + Number(d.bonus_cents || 0), 0);
  const receivedCents = byDriver && byDriver.totals ? Number(byDriver.totals.reconciled_cents || 0) : null;

  /* WHAT HSF KNOWS IT SPENT. Driver pay and earned bonuses are costs HSF already knows because
     it derived them from recorded work — they are read from the pay ledger rather than copied
     into the expense book, because a cost recorded twice is a wrong cost and `expenses` refuses
     EMPLOYEE_COMPENSATION for that reason. Fuel, wood, wear and everything else HSF has no
     trustworthy source for stays unknown and is never estimated. */
  const knownCosts = laborCents + bonusCents + recordedExpenses;
  const unknown = [];
  if (!laborKnown) unknown.push('what some drivers worked');
  if (!recordedExpenses) unknown.push('fuel, wood and running costs (nothing recorded)');
  if (open.unknown_collection_deliveries) unknown.push('what was collected at ' + plural(open.unknown_collection_deliveries, 'delivery', 'deliveries'));

  return {
    date,
    open,
    customer: byDriver ? {
      charged_cents: byDriver.totals.expected_cents,
      received_cents: byDriver.totals.reconciled_cents,
      outstanding_cents: byDriver.totals.outstanding_cents,
      deliveries: byDriver.totals.deliveries
    } : null,
    cash: {
      with_drivers: [...cashByDriver.values()],
      with_drivers_counted_cents: [...cashByDriver.values()].reduce((n, c) => n + c.counted_cents, 0),
      uncounted_deliveries: [...cashByDriver.values()].reduce((n, c) => n + c.uncounted_deliveries, 0),
      to_deposit_cents: toDepositCents,
      to_deposit: deposits
    },
    drivers,
    costs: {
      labor_cents: laborCents,
      labor_complete: laborKnown,
      bonus_cents: bonusCents,
      recorded_expenses_cents: recordedExpenses,
      known_total_cents: knownCosts,
      unknown
    },
    /* A DAY'S POSITION, ONLY WHEN IT IS HONEST. Money in, less the costs HSF actually knows.
       It is never called profit, and it is withheld entirely while a figure is missing. */
    position: {
      received_cents: receivedCents,
      known_costs_cents: knownCosts,
      contribution_cents: receivedCents === null || !laborKnown ? null : receivedCents - knownCosts,
      complete: receivedCents !== null && laborKnown && !open.unknown_collection_deliveries && !unknown.length,
      basis: 'Money that actually arrived, less the costs HSF can prove. Not profit: ' +
        'fuel, wood and wear are not recorded anywhere.'
    },
    words: {
      open: openMoneyWords(open),
      /* The screen prints unknown deliveries on their own line, so the sentence beside "HSF
         money" does not say it twice. */
      open_short: openMoneyWords(open, { includeUnknown: false }),
      cash: toDepositCents > 0 ? money(toDepositCents) + ' of cash is with HSF and not deposited yet.' : null
    }
  };
}

function bonusClass(b) {
  const when = b.confirmed_date || b.review_date || null;
  return when && String(when) >= LEDGER_CUTOVER ? BONUS_CLASS.AUTOMATIC : BONUS_CLASS.ADVISORY;
}

/* HOURS, OR WHY NOT. The clock is the driver's own: he left the barn, and he closed the day.
   When either end is missing the answer is "this needs a person", never zero. */
export function hoursState(r, rate) {
  const hourly = Number(rate || 0) || null;
  if (r.minutes !== null && r.minutes !== undefined) {
    const minutes = Number(r.minutes);
    return { minutes, basis: r.work_source === 'MANUAL_CONFIRMED' ? 'STATED' : 'RECORDED',
      needs_review: false, why: null,
      labor_cents: hourly ? Math.round((minutes / 60) * hourly) : null, hourly_cents: hourly };
  }
  const why = !r.closed_at ? 'The day was never finished in the app.'
    : r.recorded_late ? 'The day was closed on a later date, so the clock cannot be trusted.'
    : !r.departed_at ? 'No departure was recorded, so there is no start time.'
    : 'There is no usable start and end.';
  return { minutes: null, basis: 'UNKNOWN', needs_review: true, why, labor_cents: null, hourly_cents: hourly };
}

function payState(r, hours) {
  if (r.payment_status === 'PAID') return 'PAID';
  if (r.payment_status === 'PARTIAL') return 'PART_PAID';
  if (r.comp_id) return 'READY_TO_PAY';
  if (hours.needs_review) return 'HOURS_NEED_REVIEW';
  return 'PAY_NOT_CALCULATED';
}
