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
import { driverHourlyCents, owedFrom, minutesFrom } from './back-office.mjs';
import { payStartBasis, payStartFrom, payBasisConsequence, barnArrivalOf, PAY_START_DEFAULT, basisOfRecord,
  HONEST_SE, HONEST_LE }
  from './shift-evidence.mjs';
import { GO_INFERRED_LOAD_NOTE } from './onboard-inventory.mjs';
import { BONUS_CENTS, LEDGER_CUTOVER, BONUS_CLASS } from './review-attribution.mjs';
import { earnedReferralRows, REFERRAL_LABEL } from './referral-bonus.mjs';
import { tipSplit, tipsHeldByHsf } from './tip-truth.mjs';
import { withToldBarnTimes } from './told-barn-time.mjs';
import { storedDaySql } from './business-date.mjs';
import { loadEventRouteSql } from './day-association.mjs';
import { cashNotBanked } from './money-evidence.mjs';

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
                          AND p.verified_amount_cents IS NULL THEN 1 ELSE 0 END) AS unknown_collection,
            SUM(CASE WHEN NOT ${GOT} AND NOT ${WRITTEN_OFF}
                          AND (p.route_stop_id IS NULL OR p.method IS NULL) THEN 1 ELSE 0 END) AS nothing_recorded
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
    /* Part of customer_owes: deliveries where the driver recorded no payment at all (not even
       UNPAID). Nobody has said the customer did not pay; nobody has said anything (OS1). */
    nothing_recorded_deliveries: n('nothing_recorded'),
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
export async function dayMoney(db, date, { dataMode = 'PRODUCTION', byDriver: givenByDriver = null, sender = 'BRAY' } = {}) {
  const openP = dayMoneyOpen(db, date, { dataMode });
  /* A ROW WITH NO DELIVERY BELONGS TO THE GEORGIA DAY IT WAS RECORDED ON, and an expense to the day
     somebody said or, failing that, the Georgia day it was recorded on (ops-integrity-1): the UTC
     date of the instant put everything after 8 PM EDT on tomorrow's money. */
  const looseCustody = storedDaySql({ stampCol: 'c.created_at' }, date);
  const expenseDay = storedDaySql({ dateCol: 'business_date', stampCol: 'occurred_at' }, date);
  const custodyP = db.prepare(
    `SELECT c.id, c.amount_cents, c.expected_cents, c.amount_source, c.instrument, c.status,
            c.held_by_kind, c.held_by_driver_id, c.route_stop_id, c.order_id, c.created_at,
            c.deposited_at, c.deposit_reference, d.display_name AS driver_name
       FROM cash_custody c
       LEFT JOIN drivers d ON d.id = c.held_by_driver_id
       LEFT JOIN route_stops s ON s.id = c.route_stop_id
       LEFT JOIN routes r ON r.id = s.route_id
      WHERE c.data_mode = ? AND (r.route_date = ? OR (c.route_stop_id IS NULL AND ${looseCustody.sql}))
      ORDER BY c.created_at ASC`
  ).bind(dataMode, date, ...looseCustody.binds).all();
  const payP = payRowsQuery(db, date, dataMode);
  const expensesP = db.prepare(
    `SELECT id, amount_cents, description, category, vendor, source
       FROM expenses
      WHERE ${expenseDay.sql}
        AND status != 'VOID' AND data_mode = ?
        /* The close-out's own expense rows are the labor and bonuses already counted from the pay ledger below; counting them
           again here would double the day's cost. */
        AND COALESCE(source, '') <> 'DAY_CLOSEOUT'`
  ).bind(...expenseDay.binds, dataMode).all();
  const bonusP = earnedBonusesQuery(db);
  const referralP = earnedReferralRows(db).catch(() => []);
  const heldTipsP = tipsHeldByHsf(db, date).catch(() => new Map());
  const owingP = owingQuery(db, date, dataMode);
  const rateP = driverHourlyCents(db);
  const byDriverP = givenByDriver ? Promise.resolve(givenByDriver) : moneyByDriver(db, date).catch(() => null);

  const policyP = payStartBasis(db);
  /* Cash counted in whose whereabouts nobody has said (no custody row at all): the SAME rows MONEY → Needs
     attention lists, for this delivery day. A failed read is not "none": it is carried as unreadable. */
  const notBankedP = cashNotBanked(db, { date }).catch(() => null);
  const [open, custody, pay, expenses, bonuses, rate, byDriver, owing, policy, notBankedRows, referralRows, heldTips] = await Promise.all([
    openP, custodyP, payP, expensesP, bonusP, rateP, byDriverP, owingP.catch(() => ({ results: [] })), policyP, notBankedP, referralP, heldTipsP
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
     A $0 answer where the truth is "we do not know" is the one thing this must never say.

     OS1: THIS IS THE ONE PER-DRIVER PAY ANSWER. The day review and the back office used to work it
     out their own ways (the review re-derived hours and ignored adjustments; this ignored the
     ledger's base and adjustment). `driverPayLine` is now the only place, the review reads these
     rows, and when the ledger has a pay record its figures are the answer, field for field. A
     driver with two routes on one day is one person with one pay line. */
  /* THE BARN TIME EACH DRIVER WAS TOLD (driver pay rules 2026-10-11): pay starts there, so the line reads it. */
  await withToldBarnTimes(db, payRows);
  const drivers = payLines(payRows, { rate, bonusRows, referralRows, policy }).map((line) => {
    const cash = cashByDriver.get(line.driver_id) || null;
    const customer = byDriver && byDriver.drivers
      ? byDriver.drivers.find((d) => d.driver_id === line.driver_id) : null;
    return {
      driver_id: line.driver_id,
      driver_name: line.driver_name,
      first_name: line.first_name,
      cash_to_return_cents: cash ? cash.counted_cents : 0,
      cash_uncounted_deliveries: cash ? cash.uncounted_deliveries : 0,
      cash_returned: !cash,
      /* the driver's own money, never part of pay and never HSF's */
      tips_kept_cents: customer ? Number(customer.tips_cents || 0) : 0,
      /* ... and how much of it HSF ever received: only that part is owed to him; the rest is cash he already has
         (tip-truth.mjs tipSplit). Neither is revenue or an expense. */
      ...(() => {
        const t = tipSplit({ recordedCents: customer ? customer.tips_cents : 0, hsfHoldsCents: heldTips.get(line.driver_id) || 0 });
        return { tips_hsf_holds_cents: t.hsf_holds_cents, tips_cash_kept_cents: t.kept_by_driver_cents,
          tips_words: t.recorded_cents || t.hsf_holds_cents
            ? (t.kept_by_driver_cents ? money(t.kept_by_driver_cents) + ' kept by driver (cash)' : null) : null };
      })(),
      ...line
    };
  });
  const recordedExpenses = expenseRows.reduce((n, e) => n + Number(e.amount_cents || 0), 0);
  const laborKnown = drivers.every((d) => d.labor_cents !== null);
  const laborCents = drivers.reduce((n, d) => n + Number(d.labor_cents || 0), 0);
  const bonusCents = drivers.reduce((n, d) => n + Number(d.bonus_cents || 0), 0);
  const referralBonusCents = drivers.reduce((n, d) => n + Number(d.referral_bonus_cents || 0), 0);
  const adjustmentCents = drivers.reduce((n, d) => n + Number(d.adjustment_cents || 0), 0);
  /* MONEY IN FOR THE DAY'S POSITION LEAVES OUT TIPS (driver pay rules, owner 2026-10-11). A payment verified at its full
     amount carries the tip inside it (money-truth stores the total handed over); the part HSF's ledger holds as the driver's
     tip is his, never revenue, so it is taken out here. Revenue totals already exclude it (collected = the smaller of received
     and charged). */
  const tipsInsideReconciled = [...heldTips.values()].reduce((n, c) => n + Number(c || 0), 0);
  const receivedCents = byDriver && byDriver.totals
    ? Math.max(0, Number(byDriver.totals.reconciled_cents || 0) - tipsInsideReconciled) : null;

  /* WHAT HSF KNOWS IT SPENT. Driver pay and earned bonuses are costs HSF already knows because
     it derived them from recorded work — they are read from the pay ledger rather than copied
     into the expense book, because a cost recorded twice is a wrong cost and `expenses` refuses
     EMPLOYEE_COMPENSATION for that reason. Fuel, wood, wear and everything else HSF has no
     trustworthy source for stays unknown and is never estimated. */
  const knownCosts = laborCents + bonusCents + referralBonusCents + adjustmentCents + recordedExpenses;
  const unknown = [];
  if (!laborKnown) unknown.push('what some drivers worked');
  if (!recordedExpenses) unknown.push('fuel, wood and running costs (nothing recorded)');
  if (open.unknown_collection_deliveries) unknown.push('what was collected at ' + plural(open.unknown_collection_deliveries, 'delivery', 'deliveries'));

  /* THE ONE CASH-TO-BANK FIGURE. Cash in the house waiting for a deposit (a custody row held by the owner)
     plus cash counted in with no custody row (asked on MONEY → Needs attention). The summary's "Cash to
     bank" and its "accounted for" sentence both read `summary`; nothing on the screen re-derives them. */
  const notBanked = notBankedRows || [];
  const notBankedCents = notBanked.reduce((n, x) => n + Number(x.counted_cents || 0), 0);
  const toBankCents = toDepositCents + notBankedCents;
  const accountedFor = open.open_deliveries === 0 && toBankCents === 0 && notBankedRows !== null;
  const summaryLine = accountedFor ? 'All the money for this day is accounted for.'
    : open.open_deliveries ? openMoneyWords(open, { includeUnknown: false })
    : notBankedRows === null ? 'The cash that was counted in could not be read just now.'
    : money(toBankCents) + ' of cash is counted and not banked yet.';

  return {
    date,
    open,
    summary: {
      cash_to_bank_cents: toBankCents,
      cash_to_bank_in_house_cents: toDepositCents,
      cash_to_bank_unplaced_cents: notBankedCents,
      cash_to_bank_unplaced_deliveries: notBanked.length,
      cash_unreadable: notBankedRows === null,
      accounted_for: accountedFor,
      line: summaryLine
    },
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
      to_deposit: deposits,
      /* counted in, never put on the deposit list: the rows Needs attention asks about */
      not_banked_cents: notBankedCents,
      not_banked: notBanked.map((x) => ({ route_stop_id: x.route_stop_id, customer_name: x.customer_name,
        counted_cents: x.counted_cents }))
    },
    drivers,
    costs: {
      labor_cents: laborCents,
      labor_complete: laborKnown,
      bonus_cents: bonusCents,
      referral_bonus_cents: referralBonusCents,
      adjustment_cents: adjustmentCents,
      /* Driver pay is its own figure, never mixed into the business money above it. */
      driver_pay_owed_cents: laborKnown ? drivers.reduce((n, d) => n + Number(d.owed_cents || 0), 0) : null,
      driver_pay_unpaid_cents: drivers.reduce((n, d) => n + Number(d.still_owed_cents || 0), 0),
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
    closeout: closeoutFrom({ date, open, drivers, toDepositCents,
      owing: (owing && owing.results) || [] }),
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
   When either end is missing the answer is "this needs a person", never zero.
   OS1: a closed day whose work record has not been written yet (the release is waiting on a stop,
   or the write failed and the sweep has not run) is read from the same two clocks the back office
   derives from, with the same 15-minute floor, so the review and this screen give one answer. */
export const MIN_CREDIBLE_MINUTES = 15;
export function hoursState(r, rate, policy = null) {
  const hourly = Number(rate || 0) || null;
  if (r.minutes !== null && r.minutes !== undefined) {
    const minutes = Number(r.minutes);
    /* Which clock started the pay, when the record says (driver-scorecard-1 labels it): TOLD_BARN_TIME, BARN_ARRIVAL or
       ROUTE_DEPARTURE from the record's PAY START note; null for a record that does not say. */
    const said = /^PAY START: /.test(String(r.work_notes || '')) ? basisOfRecord(r.work_notes) : null;
    return { minutes, basis: r.work_source === 'MANUAL_CONFIRMED' ? 'STATED' : 'RECORDED', ...(said ? { start_used: said } : {}),
      needs_review: false, why: null,
      labor_cents: hourly ? Math.round((minutes / 60) * hourly) : null, hourly_cents: hourly };
  }
  /* The same start the work record will use (timekeeping-1, pay.start_basis): the departure until the owner chooses,
     the first barn tap under BARN_ARRIVAL. */
  const start = payStartFrom(r, (policy && policy.basis) || PAY_START_DEFAULT);
  if (r.closed_at && Number(r.recorded_late) !== 1 && start.at) {
    const derived = minutesFrom({ startAt: start.at, endAt: r.closed_at });
    if (derived !== null && derived >= MIN_CREDIBLE_MINUTES) {
      return { minutes: derived, basis: 'DERIVED', ...(start.used ? { start_used: start.used } : {}), needs_review: false, why: null,
        labor_cents: hourly ? Math.round((derived / 60) * hourly) : null, hourly_cents: hourly };
    }
  }
  const why = !r.closed_at ? 'The day was never finished in the app.'
    : r.recorded_late ? 'The day was closed on a later date, so the clock cannot be trusted.'
    : !start.at ? 'No departure was recorded, so there is no start time.'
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

/* ------------------------------------------------------------------ ONE PAY LINE (OS1)
 *
 * Per driver: the minutes actually paid, the hourly rate used, base, review bonuses, approved
 * adjustments, the total owed and PAID/UNPAID. Tips are never here; the caller carries them
 * beside the line, as the driver's own money.
 *
 * WHEN THE LEDGER HAS A PAY RECORD, IT IS THE ANSWER. Its minutes, rate, base, bonus and
 * adjustment are what Bray will pay against, and re-deriving over the top of a recorded decision
 * is how two screens start disagreeing. Before a record exists the same arithmetic the release
 * will use (`owedFrom`) is applied to the same inputs: the driver's clock, the settled rate, and
 * only the automatic bonuses the release would take (HSF's own ledger, not yet in a pay packet).
 * A bonus already stamped into an earlier pay packet is never shown again. */
export function driverPayLine(r, { rate, bonuses = [], referrals = [], policy = null } = {}) {
  const comp = r.comp_id !== null && r.comp_id !== undefined;
  const hours = hoursState(r, rate, policy);
  const unstamped = bonuses.filter((b) => !b.compensation_id);
  const automatic = unstamped.filter((b) => bonusClass(b) === BONUS_CLASS.AUTOMATIC);
  const advisory = unstamped.filter((b) => bonusClass(b) !== BONUS_CLASS.AUTOMATIC);
  /* THE REFERRAL BONUS IS ITS OWN LINE (driver pay rules, owner 2026-10-11): orders this driver referred and that were
     delivered. With a pay record it is what that record took (the ledger rows stamped with it); before one exists it is
     what the release would take. It is part of what HSF owes him, never of the review bonus beside it. */
  const mine = (referrals || []).filter((x) => String(x.driver_id) === String(r.driver_id));
  const refTaken = comp ? mine.filter((x) => x.compensation_id === r.comp_id) : mine.filter((x) => !x.compensation_id);
  const referral = refTaken.reduce((n, x) => n + Number(x.cents || 0), 0);
  let minutes, hourly, base, bonus, bonusCount, adjustment, adjustmentReason, owed, basis;
  if (comp) {
    minutes = int(r.comp_minutes) !== null ? int(r.comp_minutes) : hours.minutes;
    hourly = int(r.hourly_cents) !== null ? int(r.hourly_cents) : hours.hourly_cents;
    bonus = Math.max(0, (int(r.bonus_cents) || 0) - referral);
    adjustment = int(r.adjustment_cents) || 0;
    adjustmentReason = r.adjustment_reason || null;
    owed = int(r.owed_cents);
    base = int(r.base_cents) !== null ? int(r.base_cents)
      : (owed !== null ? owed - bonus - referral - adjustment : null);
    const stamped = bonuses.filter((b) => b.compensation_id === r.comp_id).length;
    bonusCount = stamped || (bonus ? Math.max(1, Math.round(bonus / BONUS_CENTS)) : 0);
    basis = 'LEDGER';
  } else {
    minutes = hours.minutes;
    hourly = hours.hourly_cents;
    bonus = automatic.reduce((n, b) => n + Number(b.amount_cents || BONUS_CENTS), 0);
    bonusCount = automatic.length;
    adjustment = 0;
    adjustmentReason = null;
    if (minutes === null || !hourly) { base = null; owed = null; }
    else {
      const o = owedFrom({ minutes, hourlyCents: hourly, bonusCents: bonus + referral });
      base = o.base_cents; owed = o.owed_cents;
    }
    basis = minutes === null ? 'UNKNOWN' : 'CALCULATED';
  }
  const paid = int(r.paid_cents) || 0;
  const state = payState(r, hours);
  return {
    hours,
    paid_minutes: minutes,
    paid_hours_display: hm(minutes),
    hourly_cents: hourly,
    base_cents: base,
    labor_cents: base,
    bonus_cents: bonus,
    bonus_count: bonusCount,
    bonus_advisory: advisory.length,
    referral_bonus_label: REFERRAL_LABEL,
    referral_bonus_cents: referral,
    referral_bonus_count: refTaken.length,
    referral_bonus_orders: refTaken.map((x) => ({ order_id: x.order_id, customer_name: x.customer_name || null, cents: x.cents })),
    adjustment_cents: adjustment,
    adjustment_reason: adjustmentReason,
    owed_cents: owed,
    paid_cents: paid,
    still_owed_cents: owed === null ? null : Math.max(0, owed - paid),
    pay_state: state,
    paid: state === 'PAID',
    /* A PART-PAYMENT IS NEITHER (data-repair-1, D): it reads PART PAID, never PAID and never plain UNPAID. */
    paid_word: state === 'PAID' ? 'PAID' : (state === 'PART_PAID' ? 'PART PAID' : 'UNPAID'),
    pay_basis: basis,
    paid_method: r.paid_method || null,
    paid_at: r.paid_at || null,
    comp_id: r.comp_id || null,
    work_id: r.work_id || null,
    /* WHAT EACH PAY-START RULE WOULD PAY (timekeeping-1), where pay is reviewed: "Arrival-based: 7.05 h / $112.80 ·
       Departure-based: 5.53 h / $88.53", and whether the owner has chosen. Null when the day has no end yet. */
    start_basis: r.closed_at && Number(r.recorded_late) !== 1
      ? payBasisConsequence({ arrivalAt: barnArrivalOf(r), departedAt: r.departed_at || null, endAt: r.closed_at,
          hourlyCents: hourly || rate, policy, toldAt: r.told_barn_at || null })
      : null
  };
}

const hm = (mins) => {
  if (mins === null || mins === undefined || !Number.isFinite(Number(mins))) return null;
  const m = Math.max(0, Math.round(Number(mins)));
  return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
};
const firstName = (name) => (String(name || '').trim().replace(/^ZZ\s+/i, '').split(/\s+/)[0]) || null;
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function dayWords(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!m) return String(date || '');
  const wd = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay();
  return DAYS[wd] + ' ' + Number(m[2]) + '/' + Number(m[3]);
}

/* THE TEXT BRAY SENDS A DRIVER IS NOT BUILT HERE ANY MORE. It used to be (payText: "Hi Arlo, here is your pay ..."), from
   the pay line alone, which knew nothing of which customers' reviews and tips were behind the figures. The day close-out
   (day-closeout.mjs driverText) writes the one finished text, in the owner's words, with the told start and end, the named
   reviews and referrals, and the tip split. */

/* ------------------------------------------------------------------ THE BUSINESS CLOSEOUT (OS1)
 *
 * The owner's end of a day, in the order he closes it:
 *
 *   MONEY BACK    no cash still with a driver, no electronic payment unchecked, and no delivery
 *                 where nobody reported what the customer paid (a cash amount never given, or no
 *                 payment recorded at all). Two things deliberately do NOT block it (owner
 *                 decisions): cash in the house that is not banked yet (it is shown, it is Bray's
 *                 deposit), and a customer the driver recorded as not paying (named, and the day
 *                 may close with it).
 *   DRIVERS PAID  every driver on an approved route has a pay record marked PAID.
 *   DAY CLOSED    a person confirmed the day (the DAY_REVIEW settlement). Terminal: nothing later
 *                 reopens it; late money raises its own card instead.
 *
 * Tips and driver pay are carried here and never added to business money. Pure: it only reads
 * what `dayMoney` already derived. */
export function closeoutFrom({ date, open, drivers = [], toDepositCents = 0, owing = [] }) {
  const o = open || {};
  const n = (k) => Number(o[k] || 0);
  const withDriver = n('with_driver_deliveries');
  const electronic = n('awaiting_verification_deliveries');
  const unreported = n('unknown_collection_deliveries') + n('nothing_recorded_deliveries');
  const kinds = [withDriver, electronic, unreported].filter((x) => x > 0).length;
  const moneyBack = kinds === 0;
  const unpaid = drivers.filter((d) => d.pay_state !== 'PAID');
  const unknownPay = drivers.filter((d) => d.owed_cents === null || d.owed_cents === undefined);
  const driversPaid = drivers.length > 0 ? unpaid.length === 0 : n('deliveries') === 0;
  const customers = owing.map((r) => ({ order_id: r.order_id, name: r.customer_name || 'A customer',
    cents: Number(r.cents || 0) }));
  const balanceCents = customers.reduce((t, c) => t + c.cents, 0);
  const tips = drivers.reduce((t, d) => t + Number(d.tips_kept_cents || 0), 0);
  const payOwed = drivers.reduce((t, d) => t + Number(d.owed_cents || 0), 0);
  const payUnpaid = drivers.reduce((t, d) => t + Number(d.still_owed_cents || 0), 0);
  const moneyParts = [];
  if (withDriver) {
    const counted = n('with_driver_counted_cents');
    moneyParts.push(counted > 0 ? money(counted) + ' cash still with a driver'
      : plural(withDriver, 'cash delivery', 'cash deliveries') + ' still with a driver');
  }
  if (electronic) moneyParts.push(money(n('awaiting_verification_cents')) + ' paid electronically, not checked');
  if (unreported) moneyParts.push(plural(unreported, 'delivery', 'deliveries') + ' with no amount reported');
  const balanceWords = customers.length
    ? customers.map((c) => c.name + ' still owes ' + money(c.cents)).join(' · ') : null;
  return {
    date,
    cash_with_driver: { deliveries: withDriver, counted_cents: n('with_driver_counted_cents') },
    electronic_unverified: { deliveries: electronic, cents: n('awaiting_verification_cents') },
    amount_unreported: { deliveries: unreported },
    customer_unpaid: { deliveries: customers.length, cents: balanceCents, customers },
    cash_to_deposit_cents: Number(toDepositCents || 0),
    /* the driver's own money, shown and never counted as HSF's */
    tips_cents: tips,
    /* what HSF owes its drivers, kept apart from what customers paid HSF */
    driver_pay: {
      owed_cents: unknownPay.length ? null : payOwed,
      unpaid_cents: payUnpaid,
      unpaid_drivers: unpaid.map((d) => ({ driver_id: d.driver_id, first_name: d.first_name || d.driver_name,
        still_owed_cents: d.still_owed_cents, pay_state: d.pay_state, comp_id: d.comp_id || null })),
      hours_unknown: unknownPay.length,
      all_paid: driversPaid
    },
    money_back: moneyBack,
    money_back_kinds: kinds,
    drivers_paid: driversPaid,
    closed: !!o.settled,
    closed_at: o.settled_at || null,
    can_close: moneyBack && driversPaid && !o.settled,
    words: {
      money_back: moneyBack ? 'The money is back.' : moneyParts.join(' · '),
      balance: balanceWords,
      deposit: Number(toDepositCents || 0) > 0
        ? money(toDepositCents) + ' cash to deposit (it does not hold the day open).' : null,
      close: o.settled ? 'Closed.'
        : ('Money back. Drivers paid.' + (balanceWords ? ' Closing with: ' + balanceWords + ' (it stays on MONEY until paid).' : '') +
          (Number(toDepositCents || 0) > 0 ? ' ' + money(toDepositCents) + ' cash to deposit.' : ''))
    }
  };
}

/* ------------------------------------------------------------------ SHARED READS (OS1)
   The money screen and the day card read the same rows through the same statements, so the
   pay line and the closeout can never be computed from two different queries. */
/* `to` (driver-stats-1): the same rows for every day from `date` through `to`, so a season is one statement. */
function payRowsQuery(db, date, dataMode, to = null) {
  return db.prepare(
    `SELECT r.id AS route_id, r.driver_id, d.display_name AS driver_name, r.route_date,
            dep.departed_at,
            /* THE OFFICIAL END IS BRAY'S (day close-out, owner 2026-10-12): the end he confirmed or changed beats the driver's
               finish tap, and a late-recorded close stops mattering once a person has said when the day really ended. */
            COALESCE(co.official_end_at, dc.closed_at) AS closed_at, dc.return_at, dc.return_kind,
            CASE WHEN co.official_end_at IS NOT NULL THEN 0 ELSE dc.recorded_late END AS recorded_late,
            /* timekeeping-1: the barn arrival, for the pay-start rule and for what the other rule would pay. */
            /* barn-checkin-1: an OFF_SITE tap is not a barn arrival (shift-evidence.mjs HONEST_SE / HONEST_LE). */
            (SELECT MIN(se.occurred_at) FROM shift_events se WHERE se.route_id = r.id AND se.event = 'BARN_ARRIVAL'
                AND se.business_date = r.route_date AND ${HONEST_SE}) AS shift_arrival_at,
            (SELECT MIN(COALESCE(le.client_created_at, le.created_at)) FROM route_load_events le
              WHERE ${loadEventRouteSql('le')} = r.id AND le.load_index = 1
                AND le.event IN ('LOAD_STARTED', 'LOAD_COUNTED', 'LOAD_CONFIRMED')
                AND COALESCE(le.note, '') <> ? AND ${HONEST_LE}) AS load_arrival_at,
            dc.money_handoff,
            w.id AS work_id, w.minutes, w.source AS work_source, w.evidence AS work_evidence, w.notes AS work_notes,
            c.id AS comp_id, c.owed_cents, c.paid_cents, c.payment_status, c.bonus_cents,
            c.hourly_cents, c.paid_method, c.paid_at,
            c.minutes AS comp_minutes, c.base_cents, c.bonus_reason,
            c.adjustment_cents, c.adjustment_reason
       FROM routes r
       JOIN drivers d ON d.id = r.driver_id
       LEFT JOIN route_departures dep ON dep.route_id = r.id
       LEFT JOIN route_day_close dc ON dc.route_id = r.id
       LEFT JOIN day_closeout_drivers co ON co.delivery_date = r.route_date AND co.driver_id = r.driver_id
       LEFT JOIN employee_work w ON w.driver_id = r.driver_id AND w.work_date = r.route_date
                                AND w.status = 'RECORDED' AND w.data_mode = ?
       LEFT JOIN employee_compensation c ON c.work_id = w.id AND c.status = 'RECORDED'
      WHERE ${to ? 'r.route_date BETWEEN ? AND ?' : 'r.route_date = ?'} AND r.status = 'APPROVED'
        AND COALESCE(r.data_mode, 'PRODUCTION') = ?
      ORDER BY d.display_name, r.id`
  ).bind(GO_INFERRED_LOAD_NOTE, dataMode, ...(to ? [date, to] : [date]), dataMode).all();
}
function earnedBonusesQuery(db) {
  return db.prepare(
    `SELECT b.id, b.driver_id, b.amount_cents, b.status, b.review_match_id, b.compensation_id,
            e.confirmed_date, e.review_date, d.display_name AS driver_name
       FROM driver_bonuses b
       JOIN review_matches m ON m.id = b.review_match_id
       JOIN review_events e ON e.id = m.review_event_id
       LEFT JOIN drivers d ON d.id = b.driver_id
      WHERE b.status = 'EARNED'`
  ).all();
}
function owingQuery(db, date, dataMode) {
  /* WHO STILL OWES, BY NAME (OS1 closeout). A day may close with a customer balance still owed,
     and when it does the confirm names them; the same predicate as `customer_owes` above. */
  return db.prepare(
    `SELECT o.id AS order_id, o.customer_name, ${EXPECTED} AS cents
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN payment_status p ON p.route_stop_id = s.id
      WHERE r.route_date = ? AND r.status != 'CANCELED' AND s.status = 'COMPLETE'
        AND COALESCE(r.data_mode, 'PRODUCTION') = ?
        AND o.archived_at IS NULL AND o.pre_cutover = 0
        AND o.order_status NOT IN ('CANCELED', 'VOID')
        AND ${EXPECTED} > 0
        AND NOT ${GOT} AND NOT ${WRITTEN_OFF} AND ${NOTHING_RECORDED}
        AND p.route_stop_id IS NOT NULL AND p.method IS NOT NULL
      ORDER BY o.customer_name`
  ).bind(date, dataMode).all();
}

/* One pay line per driver on the day's approved routes (a driver with two routes is one person). */
function payLines(payRows, { rate, bonusRows, referralRows = [], policy = null }) {
  const seen = new Set();
  const out = [];
  for (const r of payRows) {
    if (seen.has(r.driver_id)) continue;
    seen.add(r.driver_id);
    out.push({ driver_id: r.driver_id, driver_name: r.driver_name, first_name: firstName(r.driver_name),
      money_handoff: r.money_handoff || null,
      ...driverPayLine(r, { rate, bonuses: bonusRows.filter((b) => b.driver_id === r.driver_id), referrals: referralRows, policy }) });
  }
  return out;
}

/* EACH DRIVER'S PAID HOURS AND DELIVERY LABOR, DAY BY DAY, FOR A RANGE (driver-stats-1).
 *
 * The same pay rows, told barn times and driverPayLine as the day close-out, so the statistics and the pay screen can never
 * disagree about how long somebody worked or what his time cost. LABOR ONLY: review and referral bonuses are passed as
 * empty lists here, because driverPayLine hands every unstamped bonus to EACH unpaid day it is asked about (right for one
 * day's pay screen, a double count across a season). The statistics read those from their own ledgers, by delivery day.
 * Returns a Map date -> [pay line]. Reads only. */
export async function payLinesBetween(db, from, to, { dataMode = 'PRODUCTION' } = {}) {
  const [pay, rate, policy] = await Promise.all([payRowsQuery(db, from, dataMode, to), driverHourlyCents(db), payStartBasis(db)]);
  const rows = (pay && pay.results) || [];
  await withToldBarnTimes(db, rows);
  const byDate = new Map();
  for (const r of rows) {
    if (!byDate.has(r.route_date)) byDate.set(r.route_date, []);
    byDate.get(r.route_date).push(r);
  }
  const out = new Map();
  for (const [date, list] of byDate) out.set(date, payLines(list, { rate, bonusRows: [], referralRows: [], policy }));
  return out;
}

/* THE DAY CARD'S CLOSING FACTS (OS1), in one set of reads started together: what is still open,
   each driver's pay state, who still owes by name, and whether a person closed the day. The same
   `closeoutFrom` the money screen uses; tips are not read here because no stage waits on them. */
export async function dayCloseFacts(db, date, { dataMode = 'PRODUCTION' } = {}) {
  const [open, pay, bonuses, rate, owing, house, policy, referralRows] = await Promise.all([
    dayMoneyOpen(db, date, { dataMode }),
    payRowsQuery(db, date, dataMode),
    earnedBonusesQuery(db).catch(() => ({ results: [] })),
    driverHourlyCents(db),
    owingQuery(db, date, dataMode).catch(() => ({ results: [] })),
    /* Cash in the house for this day, not banked yet: shown, never a reason the day is open. */
    db.prepare(
      `SELECT COALESCE(SUM(c.amount_cents), 0) AS cents
         FROM cash_custody c
         JOIN route_stops s ON s.id = c.route_stop_id
         JOIN routes r ON r.id = s.route_id
        WHERE c.data_mode = ? AND r.route_date = ? AND c.held_by_kind = 'OWNER' AND c.status = 'OPEN'`
    ).bind(dataMode, date).first().catch(() => null),
    payStartBasis(db),
    earnedReferralRows(db).catch(() => [])
  ]);
  const payRows = (pay && pay.results) || [];
  await withToldBarnTimes(db, payRows);
  const drivers = payLines(payRows, { rate, bonusRows: (bonuses && bonuses.results) || [], referralRows, policy });
  return closeoutFrom({ date, open, drivers, toDepositCents: Number((house && house.cents) || 0),
    owing: (owing && owing.results) || [] });
}
