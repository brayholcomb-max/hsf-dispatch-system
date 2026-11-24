/* WHAT EACH DRIVER SHOULD BE HANDING OVER — the one computation (P1, 2026-09-20).
 *
 * This was the body of `/api/operator/money-by-driver`, and it is the only place in HSF that
 * knows how to price a completed stop honestly: the frozen snapshot at its own standards
 * revision, a door-side correction outranking an order-level override, a reported zero that is
 * not the same as nothing reported, a write-off the whole screen has to respect, and tips that
 * never enter an HSF figure. The day review (`day-review.mjs`) needs exactly the same answer, and
 * the one thing it must never do is compute money a second way — two screens disagreeing about
 * what a Saturday was worth is the failure this file's own history is made of.
 *
 * So it moved here unchanged, and the endpoint became a wrapper around it. Every comment below
 * records a real defect; none of them are hypothetical.
 */
import { getStandardsByRev } from './standards.mjs';
import { priceItems, normalizeItems } from './order-items.mjs';
import { customerAmountFor } from './price-truth.mjs';
import { effectiveTipSql, tipSplit, tipsHeldByHsf } from './tip-truth.mjs';
import { partsForStops, partSettled, physicalOf, receivedFromParts, partsView, splitWords } from './split-pay.mjs';

const METHODS = ['CASH', 'CHECK', 'VENMO', 'ZELLE'];
const PHYSICAL = new Set(['CASH', 'CHECK']);
const money = (c) => '$' + (Number(c || 0) / 100).toFixed(2);

export { PHYSICAL, METHODS };

/* WHAT THE OWNER SAID IT WAS WORTH (money-books-fixes-1, B3). A ledger line the owner ADJUSTED
   (CORRECT BALANCE) is the money authority for that delivery: price-truth never moves it again, and
   neither may this screen. The frozen stop amount is what approval knew; the correction is what the
   owner knows. Read per stop, in the row query, with the order's key first and the stop's own line
   as the fallback for a line written before keys existed. A write-off is ADJUSTED too, and keeps the
   delivery's full amount, so reading it here changes nothing about a write-off. */
export const ADJUSTED_SQL = `COALESCE(
    (SELECT e.amount_cents FROM revenue_entries e
      WHERE e.status = 'ADJUSTED' AND e.source_key = 'HSF-ORDER-' || o.id LIMIT 1),
    (SELECT e2.amount_cents FROM revenue_entries e2
      WHERE e2.status = 'ADJUSTED' AND e2.source_type = 'APP_DELIVERY' AND e2.source_ref = 'stop:' || s.id LIMIT 1))`;

/* WHAT THIS DELIVERY SHOULD HAVE COLLECTED — THE ONE RULE (CR1, extracted unchanged).

   Money-by-driver has always owned this precedence, and TODAY carried its own
   copy that read a field priceItems() does not return (`.totalCents`), so a
   completed MIXED order showed a blank amount and a false "does not match".
   One function now, read by both, so the review, the money screen and TODAY's
   alerts cannot disagree about what a customer owed.

   finalized amount (approval froze it, or a correction superseded it)
     → else the snapshot's item lines, priced
     → else the legacy stop's own stamped amount
   and an order-level override applies only when nothing was finalized. */
export function expectedStopCents(row, snap, std) {
  let expected = 0;
  let lines = null;
  const snapItems = Array.isArray(snap && snap.items) ? snap.items : null;
  const finalized = row.finalized_amount_cents !== null && row.finalized_amount_cents !== undefined;
  if (finalized) {
    expected = Number(row.finalized_amount_cents);
    if (snapItems && snapItems.length) {
      const norm = normalizeItems(snapItems);
      lines = norm.items.map((i) => ({
        package: i.package, quantity: i.quantity, custom_pieces: i.custom_pieces }));
    }
  } else if (snapItems && snapItems.length) {
    const norm = normalizeItems(snapItems);
    const priced = priceItems(std, norm.items, { service: (snap && snap.service) || row.service,
      woodType: (snap && snap.wood_type) || null });
    expected = Number(priced.amount_due_cents || 0);
    lines = norm.items.map((i) => ({
      package: i.package, quantity: i.quantity, custom_pieces: i.custom_pieces }));
  } else {
    /* Legacy stop with no item lines in its snapshot. Its own stamped amount
       is still the honest answer for that day. */
    expected = Number(row.amount_override_cents != null
      ? row.amount_override_cents : (row.amount_due_cents || 0));
  }
  /* AN OVERRIDE DOES NOT OUTRANK THE FINALIZED AMOUNT (5.0H.21): it only applies
     to a stop that has no finalized amount at all. */
  if (row.amount_override_cents != null && !finalized) {
    expected = Number(row.amount_override_cents);
  }
  /* AN ACCEPTED LONG-DISTANCE FEE (CR1). A finalized amount already carries it —
     approval froze the customer amount. Anything priced here is the wood, so the
     accepted fee is added once, and a make-good stays $0. */
  if (!finalized) {
    const customer = customerAmountFor(row, { product: expected }).customer_amount_cents;
    if (customer !== null && customer !== undefined) expected = customer;
  }
  return { expected, lines };
}

/* Every completed stop on that date, by driver. Pure: reads, returns, writes nothing. */
export async function moneyByDriver(db, date) {
  const { results: rows = [] } = await db.prepare(
    `SELECT s.id AS route_stop_id, s.status AS stop_status, s.standards_rev, s.stop_sequence, r.id AS route_id,
            s.operational_snapshot_json,
            o.id AS order_id, o.customer_name, o.package, o.service,
            o.amount_due_cents, o.amount_override_cents, s.finalized_amount_cents,
            o.distance_state, o.distance_fee_cents, o.extra_work_cents, o.pricing_treatment, o.service_recovery_id,
            r.driver_id, d.display_name AS driver_name,
            p.method, p.verified_amount_cents, p.reconciliation_status,
            p.custody_state,
            /* data-repair-1 (B): the tip after any owner correction; the driver's own figure when there is none. */
            ${effectiveTipSql('s.id', 'p.tip_cents')} AS tip_cents,
            ${ADJUSTED_SQL} AS adjusted_cents
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN drivers d ON d.id = r.driver_id
       LEFT JOIN payment_status p ON p.route_stop_id = s.id
      WHERE r.route_date = ? AND r.status != 'CANCELED'
      ORDER BY d.display_name, s.stop_sequence`
  ).bind(date).all();

  const byDriver = new Map();
  const stdCache = new Map();
  /* split-pay-1: the parts of every stop paid two ways, read once for the day. */
  const splitParts = await partsForStops(db, rows.filter((r) => String(r.method || '').toUpperCase() === 'SPLIT' &&
    r.stop_status === 'COMPLETE').map((r) => r.route_stop_id));

  for (const row of rows) {
    /* An unfinished or canceled delivery is not money. Counting it would make
       every Saturday afternoon look like a shortfall.

       The stored value is 'COMPLETE' — this read 'COMPLETED' in the first
       draft, so EVERY completed delivery was skipped and every card came back
       empty. It went unnoticed because the test it was written against never
       completed a delivery. Both halves of that were Codex findings. */
    if (row.stop_status !== 'COMPLETE') continue;

    let snap = {};
    try { snap = row.operational_snapshot_json ? JSON.parse(row.operational_snapshot_json) : {}; }
    catch { snap = {}; }

    /* THE FROZEN MIXED AMOUNT. The snapshot's item lines priced at the
       snapshot's own standards revision — not `orders.package`, which reads
       'MIXED' and prices as nothing meaningful. */
    /* ONE LOOKUP PER PRICE REVISION, NOT PER DELIVERY (MB1). `getStandardsByRev` is uncached, so
       a twenty-stop Saturday made twenty sequential round trips (~45 ms each) before this screen
       could answer. Every stop on a day shares a handful of revisions. */
    if (!stdCache.has(row.standards_rev)) stdCache.set(row.standards_rev, await getStandardsByRev(db, row.standards_rev));
    const std = stdCache.get(row.standards_rev);
    const priced = expectedStopCents(row, snap, std);
    const lines = priced.lines;
    /* B3: the owner's correction, when there is one, is what this delivery should have collected.
       Comparing the verified figure with the frozen amount instead listed a corrected delivery as a
       mismatch and offered a CONFIRM that, prefilled with the stale amount, undid the correction. */
    const ownerCorrected = row.adjusted_cents !== null && row.adjusted_cents !== undefined &&
      Number(row.adjusted_cents) !== priced.expected;
    const expected = row.adjusted_cents !== null && row.adjusted_cents !== undefined
      ? Number(row.adjusted_cents) : priced.expected;

    const key = row.driver_id || 'UNASSIGNED';
    if (!byDriver.has(key)) {
      byDriver.set(key, {
        driver_id: row.driver_id, driver_name: row.driver_name || 'Unassigned',
        deliveries: 0, expected_cents: 0,
        by_method: { CASH: 0, CHECK: 0, VENMO: 0, ZELLE: 0, UNRECORDED: 0 },
        reconciled_cents: 0, collected_cents: 0, outstanding_cents: 0,
        physical_with_driver_cents: 0,
        /* Electronic money, split by whether anybody has actually seen it arrive. `by_method`
           holds what each delivery was WORTH, which is not the same question and must never be
           printed as "paid by Venmo or Zelle" (MB1). */
        non_cash_received_cents: 0, non_cash_awaiting_cents: 0,
        needs_verification: [], unpaid: [], mismatches: [], short_paid: [],
        written_off: [], written_off_cents: 0,
        /* Deliveries whose amount is the owner's correction rather than the frozen figure. Shown
           as information, never as something to confirm. */
        owner_corrected: [],
        tips_cents: 0,
        /* EVERY COMPLETED DELIVERY, ONE ROW EACH (day close-out, 2026-10-12): the customers list reads the same priced
           rows the totals above are made of, so the close-out can never show a customer a figure the totals did not use. */
        stops: []
      });
    }
    const card = byDriver.get(key);
    if (ownerCorrected) {
      card.owner_corrected.push({ route_stop_id: row.route_stop_id, order_id: row.order_id,
        customer_name: row.customer_name, frozen_cents: priced.expected, corrected_cents: expected,
        what: row.customer_name + ' — corrected by the owner to ' + money(expected) +
          ' (the route said ' + money(priced.expected) + ').' });
    }
    card.deliveries += 1;
    card.expected_cents += expected;

    const method = String(row.method || '').toUpperCase();
    /* ONE DELIVERY PAID TWO WAYS (split-pay-1). Each part is counted where it belongs: its share of what the delivery
       was worth under its own method, the cash part in the driver's pocket until it is counted in, each Venmo or Zelle
       part on the check-this list on its own (with the id its button needs). The customer's collected figure is the
       driver's total, exactly as for one method. */
    if (method === 'SPLIT') {
      const parts = splitParts.get(row.route_stop_id) || [];
      const partSum = parts.reduce((n, x) => n + Number(x.amount_cents || 0), 0);
      for (const x of parts) card.by_method[x.method] = (card.by_method[x.method] || 0) + Math.min(Number(x.amount_cents || 0), expected);
      if (expected > partSum) card.by_method.UNRECORDED += expected - partSum;
      card.tips_cents += Number(row.tip_cents || 0);
      const reportedS = row.verified_amount_cents === null || row.verified_amount_cents === undefined ? null : Number(row.verified_amount_cents);
      const collectedS = reportedS !== null ? reportedS : partSum;
      card.collected_cents += collectedS;
      const phys = physicalOf(parts);
      const receivedS = receivedFromParts(parts);
      const allIn = parts.length > 0 && parts.every(partSettled);
      const words = splitWords(parts);
      if (allIn) {
        card.reconciled_cents += receivedS;
        if (receivedS !== expected) {
          card.mismatches.push({ route_stop_id: row.route_stop_id, order_id: row.order_id, customer_name: row.customer_name,
            expected_cents: expected, recorded_cents: receivedS, difference_cents: receivedS - expected, method: 'SPLIT',
            what: row.customer_name + ' — expected ' + money(expected) + ', recorded ' + money(receivedS) + ' (' + words + ').',
            is_physical: false, action: 'CONFIRM THE CORRECT AMOUNT' });
        }
      }
      for (const x of parts) {
        if (x.method !== 'VENMO' && x.method !== 'ZELLE') continue;
        if (partSettled(x)) { card.non_cash_received_cents += Number(x.verified_amount_cents || 0); continue; }
        card.non_cash_awaiting_cents += Number(x.amount_cents || 0);
        card.needs_verification.push({
          route_stop_id: row.route_stop_id, order_id: row.order_id, customer_name: row.customer_name,
          method: x.method, part_id: x.id, split: true, expected_cents: Number(x.amount_cents || 0),
          what: row.customer_name + ' — ' + money(x.amount_cents) + ' by ' + x.method + ' (paid two ways: ' + words +
            '), not yet confirmed in the account.' +
            (Number(x.tip_cents || 0) > 0 ? ' The ' + x.method + ' also carried ' + money(x.tip_cents) + ' of the tip.' : ''),
          action: 'CHECK ' + x.method + ' AND CONFIRM'
        });
      }
      if (!phys.received && phys.cents > 0) card.physical_with_driver_cents += phys.cents;
      if (!allIn && collectedS > 0 && collectedS < expected) {
        card.short_paid.push({ route_stop_id: row.route_stop_id, order_id: row.order_id, customer_name: row.customer_name,
          expected_cents: expected, collected_cents: collectedS, short_cents: expected - collectedS, method: 'SPLIT',
          what: row.customer_name + ' paid ' + money(collectedS) + ' of ' + money(expected) + ' (' + words + ') — ' +
            money(expected - collectedS) + ' still owed.',
          who: (row.driver_name || 'the driver') + ' took the part payment.', action: 'COLLECT THE REST OR WRITE IT OFF' });
      }
      card.stops.push({
        route_stop_id: row.route_stop_id, route_id: row.route_id, stop_sequence: Number(row.stop_sequence) || 0,
        order_id: row.order_id, customer_name: row.customer_name, method: 'SPLIT', reported_cents: reportedS,
        expected_cents: expected, collected_cents: collectedS, tip_cents: Number(row.tip_cents || 0),
        custody_state: row.custody_state || null,
        reconciliation_status: String(row.reconciliation_status || 'PENDING').toUpperCase(),
        written_off: false, owner_corrected: ownerCorrected, lines,
        paid_on_other_stop: !!(snap.visit && Number(snap.visit.count) > 1 && !snap.visit.final),
        collector_name: (snap.visit && snap.visit.collector_name) || null,
        /* What only a split has: the parts, HSF's physical part and whether it is counted in, the money that arrived. */
        parts: partsView(parts), split_words: words, physical_cents: phys.cents, physical_received: phys.received,
        physical_instrument: phys.instrument, received_cents: receivedS, all_in: allIn
      });
      continue;
    }
    const bucket = METHODS.indexOf(method) === -1 ? 'UNRECORDED' : method;
    card.by_method[bucket] += expected;

    /* Tips are counted so the Operator can SEE them, and are deliberately kept
       out of every HSF figure below. */
    card.tips_cents += Number(row.tip_cents || 0);

    /* A REPORTED ZERO IS NOT THE SAME AS NOTHING REPORTED.

       `Number(x || 0)` collapses them, and every branch below then treats a
       confirmed $0 receipt as "no figure given" and substitutes the full
       expected amount. On a $590 delivery that reports $590 collected and $0
       outstanding — the customer's debt erased by somebody recording that they
       paid nothing. (Codex audit, 5.0H.21.) */
    const reported = row.verified_amount_cents === null ||
      row.verified_amount_cents === undefined ? null : Number(row.verified_amount_cents);
    const verified = reported === null ? 0 : reported;
    const status = String(row.reconciliation_status || 'PENDING').toUpperCase();

    /* WHAT THE CUSTOMER HAS PAID IS NOT THE SAME QUESTION AS WHETHER THE MONEY
       HAS REACHED THE BARN (5.0H.21, Part 2).

       `outstanding_cents` was `expected - reconciled`, and `reconciled` only
       counted a payment once its status reached VERIFIED or RECONCILED. Cash a
       driver had collected and reported sat in neither: not reconciled, not
       unpaid (a method was recorded), not needing verification (cash is
       physical). So $300 collected against a $590 delivery reported $590
       outstanding — the customer shown as owing money they had already handed
       over, on a screen used to chase people.

       Two different, truthful numbers now: COLLECTED is what customers have
       actually paid, and drives the outstanding balance; RECONCILED stays what
       has been confirmed at the barn, and `physical_with_driver_cents` already
       tracks what is still in a driver's pocket.

       Collected covers both ways money is known to have changed hands: a driver
       reporting the amount they took, and the Operator confirming receipt
       without re-typing a figure. Counted once either way. */
    /* A WRITE-OFF IS A DECISION THE WHOLE SCREEN HAS TO RESPECT.

       The global money screen was taught this and the per-driver card was not,
       so writing off a $295 delivery left THIS card showing $295 outstanding
       with CHECK THIS ONE — and the driver who took the run getting asked about
       money the Operator had decided to stop chasing. Two screens, one decision,
       and only one of them told. (Codex audit round 5, 5.0H.21.) */
    const wasWrittenOff = method === 'WRITTEN_OFF';
    const settledHere = status === 'VERIFIED' || status === 'RECONCILED';
    /* A figure the driver or Operator actually reported wins — including zero.
       Only when NO figure was given does a settled status imply the full
       amount, which is the "confirmed received, nobody retyped it" case. */
    const collectedHere = reported !== null ? reported : (settledHere ? expected : 0);
    card.collected_cents += collectedHere;
    card.stops.push({
      route_stop_id: row.route_stop_id, route_id: row.route_id, stop_sequence: Number(row.stop_sequence) || 0,
      order_id: row.order_id, customer_name: row.customer_name, method: bucket, reported_cents: reported,
      expected_cents: expected, collected_cents: collectedHere, tip_cents: Number(row.tip_cents || 0),
      custody_state: row.custody_state || null, reconciliation_status: status,
      written_off: method === 'WRITTEN_OFF', owner_corrected: ownerCorrected, lines,
      /* An earlier trip, or a part of an Operator split that does not collect (split-order-1): the order's money is
         taken on another stop, so this one is $0 by HSF's decision, not unpaid. */
      paid_on_other_stop: !!(snap.visit && Number(snap.visit.count) > 1 && !snap.visit.final),
      collector_name: (snap.visit && snap.visit.collector_name) || null
    });

    /* An electronic payment is money when somebody verified it, and a claim until then. */
    if (!wasWrittenOff && (bucket === 'VENMO' || bucket === 'ZELLE')) {
      if (settledHere && reported !== null) card.non_cash_received_cents += reported;
      else card.non_cash_awaiting_cents += expected;
    }

    if (status === 'VERIFIED' || status === 'RECONCILED') {
      card.reconciled_cents += reported !== null ? reported : expected;
      if (!wasWrittenOff && reported !== null && Math.abs(verified - expected) > 0) {
        card.mismatches.push({
          route_stop_id: row.route_stop_id,
          order_id: row.order_id, customer_name: row.customer_name,
          expected_cents: expected, recorded_cents: verified,
          difference_cents: verified - expected, method: bucket,
          what: row.customer_name + ' — expected ' + money(expected) +
            ', recorded ' + money(verified) + '.' +
            (verified === 0
              ? ' Nothing was recognised for this delivery.'
              : ''),
          /* CASH IS NOT VERIFIED IN AN ACCOUNT. This offered one action for
             every mismatch, and it posted ELECTRONIC_VERIFIED — which sets the
             custody state to N/A, so confirming a CASH discrepancy quietly
             erased the record of who was holding the notes. */
          is_physical: PHYSICAL.has(bucket),
          action: verified === 0
            ? 'CHECK THIS ONE'
            : (PHYSICAL.has(bucket) ? 'CONFIRM WHAT WAS TAKEN' : 'CONFIRM THE CORRECT AMOUNT')
        });
      }
    } else if (!method || method === 'UNPAID') {
      /* A DRIVER SAYING "THEY DIDN'T PAY" IS NOT AN UNCONFIRMED TRANSFER.

         `UNPAID` is a method the phone can report, and it is not in METHODS, so
         it bucketed to UNRECORDED, failed the PHYSICAL test, and landed in
         NEEDS VERIFICATION — telling the Operator to "check UNRECORDED and
         confirm" a payment that the driver had explicitly reported did not
         happen. There is no account to check. It belongs with the unpaid, which
         is the list that gets chased. */
      card.unpaid.push({
        route_stop_id: row.route_stop_id,
        order_id: row.order_id, customer_name: row.customer_name,
        expected_cents: expected, lines,
        what: row.customer_name + ' — ' + money(expected) +
          (method === 'UNPAID'
            ? ', reported UNPAID by the driver.'
            : ' with no payment recorded.'),
        who: (row.driver_name || 'the driver') + ' is responsible for following it up.',
        action: 'RECORD OR CHASE THIS PAYMENT'
      });
    } else if (!PHYSICAL.has(bucket)) {
      card.needs_verification.push({
        route_stop_id: row.route_stop_id,
        order_id: row.order_id, customer_name: row.customer_name,
        method: bucket, expected_cents: expected,
        what: row.customer_name + ' — ' + money(expected) + ' by ' + bucket +
          ', not yet confirmed in the account.',
        action: 'CHECK ' + bucket + ' AND CONFIRM'
      });
    }

    /* WHAT IS IN THE DRIVER'S POCKET IS WHAT THEY TOOK, NOT WHAT WAS OWED.

       This added the full expected amount. On a $590 delivery where the
       customer handed over $300, the barn was told the driver is carrying $590
       — so counting the cash comes up $290 short and the driver gets asked
       about money the customer still owes. Two different people chased for the
       same gap. (Codex audit, 5.0H.21.) */
    /* THE CUSTODY STATE IS `RECEIVED`. THERE IS NO `HANDED_OVER`.

       This compared against a state nothing ever writes — the schema comment in
       0002 says WITH_DRIVER | RECEIVED | N/A, `money.js` writes RECEIVED, and
       `events.js` reads RECEIVED. So the comparison was always true and cash
       the Operator had already counted in and marked received stayed on the
       card as "still with them", permanently. The driver gets asked for money
       that is sitting in the barn. (Codex audit round 2, 5.0H.21.) */
    if (PHYSICAL.has(bucket) && String(row.custody_state || '') !== 'RECEIVED') {
      card.physical_with_driver_cents += collectedHere;
    }

    /* OUTSTANDING MONEY WITH NOBODY'S NAME ON IT CANNOT BE CHASED.

       A customer who paid PART of the bill lands in none of the three lists
       above: they are not unpaid (a method was recorded), they do not need
       verification (cash is physical), and the mismatch branch only fires once
       a payment is VERIFIED or RECONCILED. So the card said "$290 still
       outstanding" and named nobody — on the screen whose entire purpose is
       working out who to call.

       This was hidden before this pass, because outstanding was
       expected-minus-reconciled and therefore wrong in the same direction for
       everyone. Making the total honest made the missing name visible. */
    /* NOT ALSO A MISMATCH. A settled short payment is already listed above, and
       counting it in both put the same shortfall into `outstanding_named_cents`
       twice — $245 outstanding reported as $490 named — and rendered two
       controls for one stop. `short_paid` is for money taken but not yet
       settled; `mismatches` is for money settled at the wrong figure. One stop,
       one list. (Codex audit round 3, 5.0H.21.) */
    if (wasWrittenOff) {
      card.written_off_cents += Math.max(0, expected - collectedHere);
      card.written_off.push({
        route_stop_id: row.route_stop_id,
        order_id: row.order_id, customer_name: row.customer_name,
        expected_cents: expected, written_off_cents: Math.max(0, expected - collectedHere),
        what: row.customer_name + ' — ' + money(Math.max(0, expected - collectedHere)) +
          ' written off. Not being chased.'
      });
    }

    if (!wasWrittenOff && !settledHere && collectedHere > 0 && collectedHere < expected) {
      card.short_paid.push({
        route_stop_id: row.route_stop_id,
        order_id: row.order_id, customer_name: row.customer_name,
        expected_cents: expected, collected_cents: collectedHere,
        short_cents: expected - collectedHere, method: bucket,
        what: row.customer_name + ' paid ' + money(collectedHere) + ' of ' +
          money(expected) + ' — ' + money(expected - collectedHere) + ' still owed.',
        who: (row.driver_name || 'the driver') + ' took the part payment.',
        action: 'COLLECT THE REST OR WRITE IT OFF'
      });
    }
  }

  /* EVERY ACTIONABLE LINE CARRIES THE ID ITS BUTTON NEEDS.

     `route_stop_id` was selected by the query and then left off every entry, so
     the MONEY screen rendered MARK UNPAID / RESOLVE, I SEE THE PAYMENT and
     CONFIRM THE CORRECT AMOUNT with an empty `data-stop` — three buttons on
     Harlan's money screen that could not work. Found by following the wiring
     from the endpoint to the button rather than by testing the endpoint alone,
     which is the difference between a tested endpoint and a delivered
     workflow. */
  /* TIPS, SAID HONESTLY (operator-release-b-2). A recorded tip is the driver's; only the part that reached HSF is owed to him, and the
     rest is cash he already has (tip-truth.mjs). "Tips he keeps $25" said both as one number. */
  const heldTips = await tipsHeldByHsf(db, date).catch(() => new Map());
  const drivers = [...byDriver.values()].map((c) => {
    /* What the customers still owe, less what has been written off — a debt
       the Operator has decided not to pursue is not an outstanding task, and
       showing it as one is how the same delivery gets chased twice. It is
       reported on its own line so it is visible rather than vanished. */
    c.outstanding_cents = Math.max(0,
      c.expected_cents - c.collected_cents - c.written_off_cents);
    /* What has not yet been confirmed at the barn — a different problem, and
       one the Operator solves by counting cash rather than by phoning anybody. */
    c.unreconciled_cents = Math.max(0, c.collected_cents - c.reconciled_cents);
    /* The one sentence the Operator reads first. */
    c.summary = c.outstanding_cents === 0 && !c.unpaid.length && !c.needs_verification.length
      ? 'All square — ' + money(c.expected_cents) + ' across ' + c.deliveries + ' deliveries.'
      : money(c.outstanding_cents) + ' still outstanding of ' + money(c.expected_cents) + '.';
    /* Every outstanding penny must be attributable to a named customer. If it
       is not, the number is a mystery rather than a task, and this says so
       instead of letting the Operator hunt for it. */
    const named = c.unpaid.reduce((n, u) => n + Number(u.expected_cents || 0), 0) +
      c.short_paid.reduce((n, u) => n + Number(u.short_cents || 0), 0) +
      /* A settled payment recorded for LESS than the delivery was worth — a
         write-off, or a confirmed short payment — is outstanding money with a
         customer's name already on it. Leaving it out of this sum reported it
         as unattributed and sent the Operator looking for a mystery. */
      c.mismatches.reduce((n, m) =>
        n + Math.max(0, Number(m.expected_cents || 0) - Number(m.recorded_cents || 0)), 0);
    c.outstanding_named_cents = named;
    c.outstanding_unattributed_cents = Math.max(0, c.outstanding_cents - named);
    if (c.outstanding_unattributed_cents > 0) {
      c.summary += ' ' + money(c.outstanding_unattributed_cents) +
        ' of that is not tied to a named customer — open the day to see why.';
    }
    c.settled = c.outstanding_cents === 0 && !c.unpaid.length &&
      !c.needs_verification.length && !c.mismatches.length && !c.short_paid.length;
    const tipParts = tipSplit({ recordedCents: c.tips_cents, hsfHoldsCents: heldTips.get(c.driver_id) || 0 });
    c.tips_hsf_holds_cents = tipParts.hsf_holds_cents;
    c.tips_cash_kept_cents = tipParts.kept_by_driver_cents;
    c.display = {
      cash: money(c.by_method.CASH), checks: money(c.by_method.CHECK),
      venmo: money(c.by_method.VENMO), zelle: money(c.by_method.ZELLE),
      non_cash_received: money(c.non_cash_received_cents),
      non_cash_awaiting: money(c.non_cash_awaiting_cents),
      expected: money(c.expected_cents), reconciled: money(c.reconciled_cents),
      outstanding: money(c.outstanding_cents),
      physical_with_driver: money(c.physical_with_driver_cents),
      written_off: money(c.written_off_cents),
      tips: money(c.tips_cents),
      tips_hsf_holds: money(c.tips_hsf_holds_cents),
      tips_cash_kept: money(c.tips_cash_kept_cents)
    };
    return c;
  }).sort((a, b) => (b.outstanding_cents - a.outstanding_cents) ||
    String(a.driver_name).localeCompare(String(b.driver_name)));

  return {
    delivery_date: date,
    drivers,
    totals: {
      expected_cents: drivers.reduce((n, d) => n + d.expected_cents, 0),
      reconciled_cents: drivers.reduce((n, d) => n + d.reconciled_cents, 0),
      outstanding_cents: drivers.reduce((n, d) => n + d.outstanding_cents, 0),
      deliveries: drivers.reduce((n, d) => n + d.deliveries, 0)
    },
    settled_drivers: drivers.filter((d) => d.settled).length,
    exceptions_first: drivers.filter((d) => !d.settled).map((d) => d.driver_name),
    tips_note: 'Tips are the driver’s money. They are shown here so you can see them, ' +
      'and they are not part of any expected, reconciled or outstanding figure.',
    basis: 'Every amount is the one frozen into that stop when the driver received it — ' +
      'its own item lines at its own standards revision. A later price change never ' +
      'rewrites what a past Saturday was worth.'
  };
}
