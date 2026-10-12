/* HOW DID WE DO YESTERDAY? (P1, 2026-09-20)
 *
 * WHAT WENT WRONG. The owner finished a delivery day, opened the Operator app the next morning
 * expecting the day-after review, and found nothing. There was nothing to find: HSF had never had
 * a prior-day review. What it had instead was a scattering of individually true cards — six
 * VERIFY_PAYMENT obligations, "$1030.40 IN CASH IS STILL WITH A DRIVER", five 24-hour check-ins —
 * every one of them owned by BRAY's back office rather than by the person who had just run the
 * day, and none of them adding up to "the day is done, here is what it came to". He was about to
 * reconcile a Saturday by hand beside an app that already knew every number.
 *
 * SO THIS IS A DERIVED VIEW, NOT A REPORT SOMEBODY RUNS. Nothing here is scheduled, and nothing
 * here depends on a notification arriving. `daysNeedingReview` asks the database a question about
 * business truth — which finished delivery days have not been settled — and it answers the same
 * way whether the owner opened the app that evening, three days later, or never. A missed cron is
 * not allowed to become a missed review.
 *
 * THE ORDER OF THE QUESTIONS IS THE OWNER'S, and it is not the order the old money screen used:
 *
 *   1. DO WE HAVE HSF'S MONEY BACK?   Drivers keep their tips and return the business's cash.
 *                                     So the first number is cash that has not reached the barn,
 *                                     not whether every customer row has been re-confirmed.
 *   2. WHAT DO WE OWE THE DRIVERS?    Hours × the settled rate, plus bonuses whose evidence
 *                                     exists, and never a tip — a tip is already theirs.
 *   3. WHAT IS GENUINELY UNRESOLVED?  Exceptions and follow-ups that still need a person.
 *
 * WHAT IT REFUSES TO DO. It never invents a figure: a day whose hours cannot be derived says so
 * rather than reporting zero, an unmatched review earns nobody a bonus, and a tip HSF was never
 * told about is not guessed at. It writes nothing except the settlement the owner confirms.
 */
import { moneyByDriver } from './money-by-driver.mjs';
import { dayMoney } from './day-money.mjs';
import { businessToday, addDays } from './business-date.mjs';
import { nowIso, newId, audit } from './db.mjs';
import { openDeviationsOn } from './custom-count-review.mjs';

/* DELIBERATELY NOT IMPORTING FROM obligations.mjs. That module imports THIS one to derive the
   DAY_REVIEW obligation, and a cycle between the two would make the load order of a Worker
   bundle part of whether TODAY renders. The one write this file needs is a single UPDATE, so it
   owns it rather than reaching back across the cycle for a helper. */

/* A five-star review is worth $5 to the driver who earned it. Settled policy, stated once. */
export const REVIEW_BONUS_CENTS = 500;

/* How far back a catch-up looks. Long enough to survive a holiday, short enough that HSF is not
   still asking about a Saturday nobody remembers. */
export const CATCH_UP_DAYS = 30;

const money = (c) => '$' + (Number(c || 0) / 100).toFixed(2);
const hhmm = (mins) => {
  if (mins === null || mins === undefined || !Number.isFinite(mins)) return null;
  const m = Math.max(0, Math.round(mins));
  return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
};

/* ---------------------------------------------------------------------------
   WHICH DAYS ARE OWED A REVIEW

   The test is business truth and nothing else: a production route that was approved, at least one
   delivery actually completed on it, the date is behind us, and no settlement has been confirmed.
   --------------------------------------------------------------------------- */
export async function daysNeedingReview(db, { today = null, lookbackDays = CATCH_UP_DAYS } = {}) {
  const asOf = today || businessToday();
  const from = addDays(asOf, -lookbackDays);

  /* Both reads start together (OCP1): the settled list is tiny, and asking for it only after the
     first answer came back cost TODAY a round trip. */
  const settledP = db.prepare(
    `SELECT entity_id, completed_at FROM operator_obligations
      WHERE type = 'DAY_REVIEW' AND entity_type = 'delivery_date'
        AND completed_at IS NOT NULL`
  ).all();
  settledP.catch(() => {});
  const { results: days = [] } = await db.prepare(
    `SELECT r.route_date AS date,
            COUNT(DISTINCT CASE WHEN s.status = 'COMPLETE' THEN s.id END) AS completed,
            COUNT(DISTINCT r.driver_id) AS drivers
       FROM routes r
       JOIN route_stops s ON s.route_id = r.id
      WHERE r.route_date >= ? AND r.route_date < ?
        AND r.status = 'APPROVED'
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
      GROUP BY r.route_date
      HAVING completed > 0
      ORDER BY r.route_date ASC`
  ).bind(from, asOf).all();
  if (!days.length) return [];

  /* SETTLED IS AN OBLIGATION THAT WAS COMPLETED, and that is deliberately the only record of it.
     A second "settled" flag somewhere else is how two screens start disagreeing about whether a
     day is done — which is the bug class this whole pass exists to end. */
  const { results: settled = [] } = await settledP;
  const done = new Set(settled.map((s) => s.entity_id));

  return days.filter((d) => !done.has(d.date))
    .map((d) => ({ date: d.date, completed: Number(d.completed), drivers: Number(d.drivers) }));
}

/* Has this exact day already been settled? */
export async function daySettlement(db, date) {
  return db.prepare(
    `SELECT id, completed_at, completed_by, evidence_ref FROM operator_obligations
      WHERE type = 'DAY_REVIEW' AND entity_type = 'delivery_date' AND entity_id = ?
        AND completed_at IS NOT NULL
      ORDER BY completed_at DESC LIMIT 1`).bind(date).first();
}

/* ---------------------------------------------------------------------------
   THE REVIEW ITSELF
   --------------------------------------------------------------------------- */
export async function dayReview(db, date) {
  const settledRow = await daySettlement(db, date);

  /* ---- what happened ---- */
  const { results: stops = [] } = await db.prepare(
    `SELECT s.id AS stop_id, s.status, s.order_id, r.driver_id, d.display_name AS driver_name,
            o.customer_name
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       LEFT JOIN drivers d ON d.id = r.driver_id
       LEFT JOIN orders o ON o.id = s.order_id
      WHERE r.route_date = ? AND r.status = 'APPROVED'
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'`
  ).bind(date).all();

  const completed = stops.filter((s) => String(s.status).toUpperCase() === 'COMPLETE');
  const canceled = stops.filter((s) => String(s.status).toUpperCase() === 'CANCELED');
  /* Anything still PENDING on a day that is over was neither delivered nor cancelled. That is not
     a rounding error, it is a customer nobody has accounted for. */
  const unaccounted = stops.filter((s) => !['COMPLETE', 'CANCELED'].includes(String(s.status).toUpperCase()));

  /* ---- the money, from the one computation the money screen uses ---- */
  const byDriver = await moneyByDriver(db, date);

  /* ---- HSF's cash: what is recorded as still being out there ----
     `cash_custody` is the ledger of business money that a delivery says was collected and that
     nobody has recorded reaching the business. A driver ticking MONEY HANDED OVER on his phone at
     the barn is his statement, not the business's receipt, and the two are kept apart on purpose:
     one of them is evidence and the other is a plan. */
  const { results: custody = [] } = await db.prepare(
    `SELECT c.id, c.amount_cents, c.expected_cents, c.amount_source, c.instrument,
            c.held_by_driver_id, c.status, d.display_name AS driver_name
       FROM cash_custody c
       LEFT JOIN drivers d ON d.id = c.held_by_driver_id
      WHERE c.status = 'OPEN'
        AND COALESCE(c.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND c.order_id IN (SELECT s.order_id FROM route_stops s JOIN routes r ON r.id = s.route_id
                            WHERE r.route_date = ?)`
  ).bind(date).all();

  /* TWO DIFFERENT FACTS THAT MUST NEVER BE ADDED TOGETHER INTO ONE NUMBER.
   *
   *   COUNTED    a driver reported taking this much (`amount_source = 'VERIFIED'`). HSF knows
   *              that money exists and knows it has not been recorded as reaching the business.
   *   UNREPORTED nobody said what was collected at all, so the only figure available is what the
   *              customer OWED. That is not money in somebody's pocket — it is an unknown, and
   *              treating it as cash a driver is carrying would be the app accusing him of
   *              holding an amount nobody has ever counted.
   *
   * The existing CASH_WITH_DRIVER card already got this right in words; the review keeps the two
   * apart in the data as well, so no screen downstream can quietly sum them. */
  const outstandingByDriver = new Map();
  for (const c of custody) {
    const key = c.held_by_driver_id || 'UNKNOWN';
    /* COUNTED MEANS THE FIGURE HE COUNTED (MB1). This read `expected_cents` first, which is
       what the customer owed — so a driver who counted $300 against a $590 invoice was reported
       under "COUNTED" as carrying $590. The counted figure is `amount_cents`; the invoice is
       only the fallback for a row where nobody counted anything. */
    const amount = Number(c.amount_source === 'VERIFIED'
      ? (c.amount_cents === null || c.amount_cents === undefined ? c.expected_cents : c.amount_cents)
      : (c.expected_cents === null || c.expected_cents === undefined ? c.amount_cents : c.expected_cents)) || 0;
    const cur = outstandingByDriver.get(key) ||
      { counted_cents: 0, counted_items: 0, unreported_cents: 0, unreported_items: 0,
        driver_name: c.driver_name };
    if (c.amount_source === 'VERIFIED') { cur.counted_cents += amount; cur.counted_items += 1; }
    else { cur.unreported_cents += amount; cur.unreported_items += 1; }
    outstandingByDriver.set(key, cur);
  }

  /* ---- what each driver is owed: THE ONE PAY ANSWER (OS1) ----
     This used to re-derive hours from the day-close, re-read the ledger, count bonuses by review
     date and ignore approved adjustments: a third answer beside the money screen and the back
     office. It now reads the money screen's own per-driver line (`driverPayLine` in
     day-money.mjs), which takes the ledger's figures whenever a pay record exists. */
  const money_ = await dayMoney(db, date, { byDriver });
  const payByDriver = new Map((money_.drivers || []).map((d) => [d.driver_id, d]));

  const drivers = (byDriver.drivers || []).map((m) => {
    const line = payByDriver.get(m.driver_id) || null;
    const minutes = line ? line.paid_minutes : null;
    const hoursBasis = !line ? null
      : (line.pay_basis === 'LEDGER' ? 'RECORDED' : (line.hours && line.hours.basis !== 'UNKNOWN' ? line.hours.basis : null));
    const hoursUnknownWhy = minutes !== null ? null
      : (line && line.hours && line.hours.why) || 'This driver never closed the day in the app.';
    const pay = line && line.owed_cents !== null
      ? { base_cents: line.base_cents, bonus_cents: line.bonus_cents, owed_cents: line.owed_cents } : null;
    const bonusCount = line ? line.bonus_count : 0;
    const bonusCents = line ? line.bonus_cents : 0;
    /* The referral bonus is its own line beside the review bonus (driver pay rules, owner 2026-10-11). */
    const referralCount = line ? line.referral_bonus_count || 0 : 0;
    const referralCents = line ? line.referral_bonus_cents || 0 : 0;
    const rate = line ? line.hourly_cents : null;
    const closeHandoff = line ? line.money_handoff : null;

    const out = outstandingByDriver.get(m.driver_id) || null;

    return {
      driver_id: m.driver_id,
      driver_name: m.driver_name,
      deliveries: m.deliveries,

      /* HSF's money */
      business_expected_cents: m.expected_cents,
      business_collected_cents: m.collected_cents,
      customers_still_owing_cents: m.outstanding_cents,
      cash_counted_not_back_cents: out ? out.counted_cents : 0,
      cash_counted_not_back_items: out ? out.counted_items : 0,
      cash_unreported_cents: out ? out.unreported_cents : 0,
      cash_unreported_items: out ? out.unreported_items : 0,
      driver_says_handed_over: String(closeHandoff || '') === 'DONE',

      /* the driver's own money, never mixed in with HSF's */
      tips_cents: m.tips_cents,
      /* ... and which part of it HSF received (owed to him) and which part he kept in cash (operator-release-b-2) */
      tips_hsf_holds_cents: m.tips_hsf_holds_cents || 0,
      tips_cash_kept_cents: m.tips_cash_kept_cents || 0,

      /* what HSF owes them */
      paid_minutes: minutes,
      paid_hours_display: hhmm(minutes),
      hours_basis: hoursBasis,
      hours_unknown_why: hoursUnknownWhy,
      hourly_cents: rate,
      review_bonus_count: bonusCount,
      review_bonus_cents: bonusCents,
      referral_bonus_count: referralCount,
      referral_bonus_cents: referralCents,
      pay_recorded: !!(line && line.comp_id),
      hourly_pay_cents: pay ? pay.base_cents : null,
      adjustment_cents: line ? line.adjustment_cents : 0,
      adjustment_reason: line ? line.adjustment_reason : null,
      owed_cents: pay ? pay.owed_cents : null,
      paid_cents: line ? line.paid_cents : 0,
      pay_state: line ? line.pay_state : 'PAY_NOT_CALCULATED',
      paid_word: line ? line.paid_word : 'UNPAID',
      /* the same object the money screen shows, so a test can compare them field for field */
      pay: line,

      display: {
        business_expected: money(m.expected_cents),
        cash_counted_not_back: money(out ? out.counted_cents : 0),
        cash_unreported: money(out ? out.unreported_cents : 0),
        customers_still_owing: money(m.outstanding_cents),
        tips: money(m.tips_cents),
        tips_hsf_holds: money(m.tips_hsf_holds_cents || 0),
        tips_cash_kept: money(m.tips_cash_kept_cents || 0),
        hourly_pay: pay ? money(pay.base_cents) : null,
        review_bonus: money(bonusCents),
        referral_bonus: money(referralCents),
        owed: pay ? money(pay.owed_cents) : null
      }
    };
  });

  const cashCountedCents = drivers.reduce((n, d) => n + d.cash_counted_not_back_cents, 0);
  const cashUnreportedCents = drivers.reduce((n, d) => n + d.cash_unreported_cents, 0);
  const customersOwingCents = drivers.reduce((n, d) => n + d.customers_still_owing_cents, 0);
  const payOwedCents = drivers.reduce((n, d) => n + (d.owed_cents || 0), 0);
  const tipsCents = drivers.reduce((n, d) => n + d.tips_cents, 0);
  /* PAID BY VENMO OR ZELLE MEANS PAID (MB1). `by_method` holds what each delivery was WORTH,
     not what arrived, so this line printed expected money under a heading that claims it is in
     the account — beside cash figures that are genuinely verified. It is the verified part now,
     and what is still unchecked is reported separately as exactly that. */
  const nonCashCents = (byDriver.drivers || []).reduce(
    (n, d) => n + Number(d.non_cash_received_cents || 0), 0);
  const nonCashAwaitingCents = (byDriver.drivers || []).reduce(
    (n, d) => n + Number(d.non_cash_awaiting_cents || 0), 0);

  /* ---- what still genuinely needs a person ---- */
  const exceptions = [];
  for (const d of drivers) {
    if (d.cash_counted_not_back_cents > 0) {
      exceptions.push({
        kind: 'CASH_NOT_BACK', driver_id: d.driver_id,
        what: d.driver_name + ' reported taking ' + d.display.cash_counted_not_back +
          ' in cash and nobody has recorded it reaching the business.',
        evidence: d.cash_counted_not_back_items + ' ' +
          (d.cash_counted_not_back_items === 1 ? 'delivery' : 'deliveries') +
          ' where he said what he took' +
          (d.driver_says_handed_over
            ? ', and he ticked MONEY HANDED OVER when he closed the day — that is his word, not a receipt.'
            : ', and the day was closed without recording a handover.'),
        blocks: false,
        action: 'COUNT IT IN'
      });
    }
    if (d.cash_unreported_cents > 0) {
      exceptions.push({
        kind: 'CASH_AMOUNT_UNREPORTED', driver_id: d.driver_id,
        what: 'Nobody recorded what was collected on ' + d.cash_unreported_items + ' of ' +
          d.driver_name + '’s ' + (d.cash_unreported_items === 1 ? 'delivery' : 'deliveries') +
          '. Those customers owed ' + d.display.cash_unreported + '.',
        /* Named exactly, because "expected" and "counted" being confused for each other is how a
           driver gets asked to hand over an amount nobody has ever counted. */
        evidence: 'That figure is what the customers owed, not an amount anybody has counted — ' +
          'HSF does not know what changed hands at those doors.',
        blocks: false, action: 'ASK WHAT WAS TAKEN'
      });
    }
    /* ONE PROBLEM, ONE CARD. A delivery where nobody recorded what was collected is ALSO, by
       arithmetic, a delivery with nothing collected against it — so it lands in both figures. It
       is one fact about one doorstep, and listing it twice is how seven deliveries turn into ten
       cards and the owner stops reading them. Only money still owed that the unreported
       deliveries do NOT already explain gets a card of its own. */
    const unexplained = d.customers_still_owing_cents - d.cash_unreported_cents;
    if (unexplained > 0) {
      exceptions.push({
        kind: 'CUSTOMER_STILL_OWES', driver_id: d.driver_id,
        what: money(unexplained) + ' of what customers owed on ' +
          d.driver_name + '’s deliveries has not been collected.',
        evidence: 'Frozen delivery amounts against what was reported collected.',
        blocks: false, action: 'OPEN THE MONEY SCREEN'
      });
    }
    if (d.paid_minutes === null) {
      exceptions.push({
        kind: 'HOURS_UNKNOWN', driver_id: d.driver_id,
        what: 'HSF cannot say how long ' + d.driver_name + ' worked, so it cannot say what he is owed.',
        evidence: d.hours_unknown_why, blocks: false, action: 'RECORD THE HOURS'
      });
    }
  }
  for (const s of unaccounted) {
    exceptions.push({
      kind: 'DELIVERY_UNACCOUNTED', order_id: s.order_id,
      what: (s.customer_name || 'A customer') + ' was on ' + (s.driver_name || 'a driver') +
        '’s route and the app has no record of the delivery happening or being called off.',
      evidence: 'The stop is still ' + String(s.status).toLowerCase() + '.',
      blocks: true, action: 'SAY WHAT HAPPENED'
    });
  }

  /* A CUSTOM COUNT FAR FROM ITS ESTIMATE THAT NOBODY HAS REVIEWED (LD-3 review flag). Listed
     here so the day cannot be closed without it being in front of the person closing it; it
     does not block the confirm (the flag decides nothing), and confirming names it on the
     settlement record (confirmSettlement). Its TODAY card stays open until Lyle resolves it. */
  const deviations = await openDeviationsOn(db, date).catch(() => []);
  for (const d of deviations) {
    const f = d.facts;
    exceptions.push({
      kind: 'CUSTOM_COUNT_DEVIATION', order_id: d.order_id, exception_id: d.exception_id,
      what: (d.customer_name || 'A custom order') + (f
        ? ' was estimated at ' + f.estimate_pieces + ' pieces (' +
          (f.estimate_cents === null ? 'amount not recorded' : money(f.estimate_cents)) + ') and counted ' +
          f.counted_pieces + '; the count priced it at ' +
          (f.proposed_cents === null ? 'an unknown amount' : money(f.proposed_cents)) + '. Nobody has reviewed it.'
        : ': the final count is far from the estimate and nobody has reviewed it.'),
      evidence: d.message || 'Raised when the final count was recorded.',
      facts: f || null,
      blocks: false, action: 'REVIEW THE COUNT'
    });
  }

  /* Post-delivery follow-ups genuinely owed for this day's customers. A PRE-delivery message task
     is never listed here: the delivery has happened, so asking about it again is noise. */
  const { results: followUps = [] } = await db.prepare(
    `SELECT b.type, b.entity_id, b.summary FROM operator_obligations b
      WHERE b.completed_at IS NULL
        AND b.type IN ('VERIFY_PAYMENT', 'FOLLOW_UP_UNPAID', 'REVIEW_SERVICE_FOLLOW_UP')
        AND b.entity_type = 'order'
        AND b.entity_id IN (SELECT s.order_id FROM route_stops s JOIN routes r ON r.id = s.route_id
                             WHERE r.route_date = ?)`
  ).bind(date).all();

  /* "ALL BACK" IS THE MONEY SCREEN'S ANSWER TOO (5.0H.119.1). This used to look only at cash still with a
     driver, so a day whose cash was counted in with no custody row (or sat in the house, undeposited) read
     "All of HSF's money is accounted for". `money_.summary` is the one server figure for it. */
  const toBankCents = Number((money_.summary && money_.summary.cash_to_bank_cents) || 0);
  const allBack = cashCountedCents === 0 && cashUnreportedCents === 0 && customersOwingCents === 0 &&
    !!(money_.summary && money_.summary.accounted_for);

  return {
    date,
    settled: !!settledRow,
    settled_at: settledRow ? settledRow.completed_at : null,
    settled_by: settledRow ? settledRow.completed_by : null,

    deliveries: {
      completed: completed.length,
      canceled: canceled.length,
      unaccounted: unaccounted.length,
      drivers_used: new Set(stops.map((s) => s.driver_id)).size
    },

    money: {
      business_expected_cents: byDriver.totals.expected_cents,
      business_collected_cents: drivers.reduce((n, d) => n + d.business_collected_cents, 0),
      cash_counted_not_back_cents: cashCountedCents,
      cash_unreported_cents: cashUnreportedCents,
      cash_to_bank_cents: toBankCents,
      customers_still_owing_cents: customersOwingCents,
      non_cash_cents: nonCashCents,
      non_cash_awaiting_cents: nonCashAwaitingCents,
      driver_tips_cents: tipsCents,
      driver_pay_owed_cents: payOwedCents,
      display: {
        business_expected: money(byDriver.totals.expected_cents),
        cash_counted_not_back: money(cashCountedCents),
        cash_unreported: money(cashUnreportedCents),
        cash_to_bank: money(toBankCents),
        customers_still_owing: money(customersOwingCents),
        non_cash: money(nonCashCents),
        non_cash_awaiting: money(nonCashAwaitingCents),
        driver_tips: money(tipsCents),
        driver_pay_owed: money(payOwedCents)
      },
      headline: allBack
        ? 'All of HSF’s money is accounted for.'
        : (cashCountedCents > 0
          ? money(cashCountedCents) + ' of HSF’s cash was reported taken and has not been ' +
            'recorded as reaching the business.'
          : (cashUnreportedCents > 0
            ? 'Nobody recorded what was collected on some deliveries — those customers owed ' +
              money(cashUnreportedCents) + '.'
            : (customersOwingCents > 0
              ? money(customersOwingCents) + ' of what customers owed has not been collected.'
              : ((money_.summary && money_.summary.line) || 'Some of the money is not accounted for yet.')))),
      tips_note: 'Tips belong to the driver and are theirs to keep. They are shown so you can ' +
        'see them, and they are not part of any HSF figure here.'
    },

    drivers,
    exceptions,
    unreviewed_custom_counts: deviations.map((d) => ({ exception_id: d.exception_id,
      order_id: d.order_id, customer_name: d.customer_name, facts: d.facts || null })),
    follow_ups: followUps.map((f) => ({ type: f.type, order_id: f.entity_id, what: f.summary })),
    /* A clean day is one where nothing needs deciding — the review is then one number and a
       button, which is the whole point of it. */
    clean: exceptions.length === 0
  };
}

/* ---------------------------------------------------------------------------
   CONFIRMING IT

   IDEMPOTENT BY CONSTRUCTION. The settlement IS the discharged obligation, so confirming twice
   updates nothing the second time: `discharge` only touches rows where `completed_at IS NULL`.
   There is no second flag to fall out of step with it, and no way for a later refresh to
   resurrect a day somebody has already closed — a day whose obligation is completed is filtered
   out of `daysNeedingReview` before anything is raised.
   --------------------------------------------------------------------------- */
export async function confirmSettlement(db, date, { by = 'operator', note = null, closingWith = null,
                                                     unreviewedCounts = null } = {}) {
  const existing = await daySettlement(db, date);
  if (existing) {
    return { settled: true, already: true, settled_at: existing.completed_at,
             settled_by: existing.completed_by };
  }
  const ts = nowIso();
  const res = await db.prepare(
    `UPDATE operator_obligations
        SET completed_at = ?, completed_by = ?, evidence_ref = ?
      WHERE type = 'DAY_REVIEW' AND entity_type = 'delivery_date' AND entity_id = ?
        AND completed_at IS NULL`
  ).bind(ts, by, 'DAY_SETTLED:' + ts, date).run();
  let changed = (res.meta && res.meta.changes) || 0;
  /* A CONFIRM IS NEVER LOST (OS1). The settlement is the completed DAY_REVIEW row, and that row
     only exists once a TODAY load has derived it. A confirm that arrived first used to update
     nothing and still answer "settled", so the day came straight back as owed a review. It now
     writes the completed row itself; the partial unique index only covers OPEN rows, so this can
     never collide with one. */
  if (!changed) {
    await db.prepare(
      `INSERT INTO operator_obligations (id, type, entity_type, entity_id, urgency, summary,
         created_at, completed_at, completed_by, evidence_ref)
       VALUES (?, 'DAY_REVIEW', 'delivery_date', ?, 'HIGH', ?, ?, ?, ?, ?)`
    ).bind(newId('obl'), date, 'Day settled ' + date, ts, ts, by, 'DAY_SETTLED:' + ts).run();
    changed = 1;
  }
  await audit(db, {
    actorType: 'OPERATOR', actorId: by, action: 'DAY_SETTLEMENT_CONFIRMED',
    entityType: 'delivery_date', entityId: date,
    after: { settled: true, note: note || null, closing_with: closingWith || null,
             /* LD-3: a day closed over an unreviewed custom-count deviation says so, by name. */
             ...(unreviewedCounts && unreviewedCounts.length ? { unreviewed_custom_counts: unreviewedCounts } : {}) }
  });
  return { settled: true, already: false, obligations_closed: changed, settled_at: ts };
}

/* THE WORDS ON THE CARD. "Yesterday" while it is yesterday, and the date once it is older —
   saying "yesterday" about a Saturday three days ago is the kind of small lie that makes an owner
   stop believing the rest of the screen. */
export function dayReviewTitle(date, today = null) {
  const asOf = today || businessToday();
  if (date === addDays(asOf, -1)) return 'Yesterday needs a quick review';
  return 'The ' + date + ' delivery day still needs a review';
}
