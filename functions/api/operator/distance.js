/* /api/operator/distance
 *
 *   GET               every order waiting on a long-distance decision, with the
 *                     working, the proposed fee and the message to send. READS ONLY
 *                     (ops-fixes-1): the two sweeps it used to run first are POST SETTLE.
 *   POST {action: 'SETTLE'}  the housekeeping: bring legacy proposals under the policy and
 *                     waive the fee on orders already delivered (delivered-fee-settle.mjs).
 *                     The Operator sends it before reading; every completion path and
 *                     every TODAY load (raiseDistanceObligations) do it too.
 *   POST {order_id}   measure (or re-measure) one address and quote it.
 *   POST {order_id, answer}  record what the customer said.
 *
 * THE RULE THIS ENDPOINT EXISTS TO KEEP: nothing here changes a price by
 * itself. A quote is a proposal until a person records an answer, and an order
 * waiting on that answer is not promised and not finally planned.
 *
 * See functions/_lib/long-distance.mjs for the arithmetic and why it is what
 * it is, and migrations/0052 for why the fee is stored apart from the wood.
 */

import { handler, ok, badRequest, notFound, requireDb, readJson, testControlsEnabled }
  from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { computeTravelMatrix } from '../../_lib/geo-adapter.mjs';
import { homeBasePoint } from '../../_lib/home-base.mjs';
import { raiseMany, dischargeMany } from '../../_lib/obligations.mjs';
import { convergeChargeExpectation } from '../../_lib/price-truth.mjs';
import { distanceQuote, customerFeeText, roadFromBarn, isSettled, roadFailureState,
  feePresentation, feeSentence, feeAmountWords, orderPriceKnown } from '../../_lib/long-distance.mjs';
import { salutationOrNull, LAST_NAME_NEEDED_WORDS, properFirstName } from '../../_lib/customer-name.mjs';
import { feeQuoteText } from '../../_lib/long-distance.mjs';
import { getActiveStandards } from '../../_lib/standards.mjs';
import { readItems } from '../../_lib/order-items.mjs';
import { readPolicy, normalizePolicy, orderJe, tripsFor, recommendDeliveryFee }
  from '../../_lib/delivery-fee-policy.mjs';
import { eventsInBackground } from '../../_lib/operator-events.mjs';
import { tripsForOrder, offerFor, latestFeeQuote, feeTextFigures, quoteSubtotal, totalWithFee, overrideIncludesFee } from '../../_lib/delivery-fee-offer.mjs';
import { foldedFeeOrders } from '../../_lib/ack-context.mjs';
import { settleDeliveredFees } from '../../_lib/delivered-fee-settle.mjs';

const dollars = (cents) => '$' + (Math.round(Number(cents) || 0) / 100).toFixed(2);

/* The wood, before any fee, exactly as the order screens compute it. */
const subtotalOf = (o) => {
  const override = o.amount_override_cents;
  if (override !== null && override !== undefined) return Number(override);
  return o.amount_due_cents === null || o.amount_due_cents === undefined
    ? null : Number(o.amount_due_cents);
};

async function latestQuote(db, orderId) {
  return db.prepare(
    `SELECT * FROM order_distance_quotes WHERE order_id = ?
      ORDER BY quote_version DESC LIMIT 1`).bind(orderId).first();
}

const shortFirstLast = (name) => {
  const w = String(name || '').replace(/\([^)]*\)/g, ' ').split(/\s+/).filter(Boolean);
  if (!w.length) return 'this customer';
  /* Capitalised the way every customer label is ("colin lyllingham" reads "Colin L."). */
  const first = properFirstName(w.join(' ')) || w[0].replace(/[^A-Za-z\u00C0-\u024F'\u2019-]/g, '') || w[0];
  const last = w.length > 1 ? w[w.length - 1].replace(/[^A-Za-z\u00C0-\u024F]/g, '') : '';
  return first + (last ? ' ' + last[0].toUpperCase() + '.' : '');
};
const firstOnly = (name) => shortFirstLast(name).split(' ')[0];
const feeWords = (cents) => {
  const c = Math.round(Number(cents) || 0);
  return '$' + (c % 100 === 0 ? String(c / 100) : (c / 100).toFixed(2));
};
export { shortFirstLast, firstOnly, feeWords };
export { tripsForOrder, offerFor, latestFeeQuote, openFeeQuote } from '../../_lib/delivery-fee-offer.mjs';

const OUTCOME_WORDS = {
  DECLINED_FEE: 'said no to the', DECLINED_TOTAL: 'said no to the total with the',
  DECLINED_OTHER: 'said no, not about the', NO_RESPONSE: 'has not answered about the',
  CANCELLED_OTHER: 'cancelled, not over the', ACCEPTED: 'accepted the'
};

/* ONE QUOTE, WRITTEN AS A NEW VERSION. Never an update: the figure a customer
   agreed to in October is a fact about October. */
export async function quoteOrder(env, db, order, {
  fetchImpl = null, force = false, syntheticRoad = false, statedRoad = null
} = {}) {
  const address = String(order.address || '').trim();
  const subtotal = subtotalOf(order);

  const road = statedRoad && isFinite(statedRoad.minutes) && statedRoad.minutes > 0
    ? { available: true, minutes: statedRoad.minutes,
        miles: isFinite(statedRoad.miles) ? statedRoad.miles : null,
        basis: 'STATED_BY_TEST_CONTROL' }
    : await roadFromBarn(env, db, address,
        { computeTravelMatrix, homeBasePoint, fetchImpl, force, syntheticRoad });

  const policy = await readPolicy(db);
  const loads = road.available ? await tripsForOrder(db, order, policy) : { je: null, trips: 1 };

  const q = road.available
    ? distanceQuote({ minutes: road.minutes, miles: road.miles, subtotalCents: subtotal,
        trips: loads.trips, policy })
    : (function () {
        /* THE FAIL-CLOSED DIRECTION, in both kinds. A road that could not be
           measured never reads as a short one, and never carries a fee. What
           differs is whose problem it is — see roadFailureState. */
        const state = roadFailureState(road.reason);
        return {
          state, required: true, minutes: null, miles: null,
          surcharge_cents: null, total_cents: null,
          why: state === 'UNCHECKED'
            ? 'The map is not answering (' + (road.reason || 'unknown') + '), so no ' +
              'address is being checked for distance at the moment. Nothing is blocked ' +
              'by this — but nobody has looked, so do not assume this one is close.'
            : 'The drive to this address could not be worked out. A map that cannot ' +
              'find it is a warning that a driver may not find it either. Check the address.'
        };
      })();

  const prior = await latestQuote(db, order.id);
  const version = prior ? Number(prior.quote_version) + 1 : 1;
  const ts = nowIso();

  /* NOTHING IS WRITTEN FOR AN ADDRESS THAT IS SIMPLY LOCAL and was local last
     time too. Re-measuring the same short address every time TODAY loads would
     be a table full of rows saying nothing happened. */
  const unchangedLocal = q.state === 'LOCAL' && prior &&
    prior.state === 'LOCAL' && String(prior.address_measured) === address;

  if (!unchangedLocal) {
    await db.prepare(
      `INSERT INTO order_distance_quotes
         (id, order_id, quote_version, address_measured, road_minutes, road_miles,
          road_basis, excess_minutes, excess_miles, labour_cents, mileage_cents,
          cost_cents, overhead_multiplier, proposed_fee_cents, subtotal_cents,
          state, created_at, policy_version, policy_json, expected_trips, order_je)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(newId('dq'), order.id, version, address,
      q.minutes === null ? null : q.minutes, q.miles === null ? null : q.miles,
      road.available ? (road.basis || 'REAL_ROAD_DATA') : (road.reason || 'UNAVAILABLE'),
      q.excess_minutes === undefined ? null : q.excess_minutes,
      q.excess_miles === undefined ? null : q.excess_miles,
      q.labour_cents === undefined ? null : q.labour_cents,
      q.mileage_cents === undefined ? null : q.mileage_cents,
      q.cost_cents === undefined ? null : q.cost_cents,
      q.overhead_multiplier === undefined ? null : q.overhead_multiplier,
      q.surcharge_cents === undefined ? null : q.surcharge_cents,
      subtotal, q.state, ts, policy.policy_version, JSON.stringify(policy),
      road.available ? loads.trips : null, road.available ? loads.je : null).run();
  }

  /* The order carries the CURRENT answer. The fee stays null until somebody
     records one — a proposal is not a charge. */
  await db.prepare(
    `UPDATE orders SET distance_state = ?, updated_at = ? WHERE id = ?`
  ).bind(q.state === 'LOCAL' ? 'LOCAL' : q.state, ts, order.id).run();

  return { quote: q, version, road };
}

/* A PROPOSAL THAT PREDATES THE POLICY OBJECT IS BROUGHT UNDER IT, ONCE (delivery-fee-economics-1).
   An unanswered quote with no policy snapshot was made by the retired wages-plus-mileage formula and
   has never been put to a customer (nothing is texted automatically, and a sent fee quote blocks this).
   It is rewritten under the policy in force so the card, the text and the figure the accept path
   stores are the same number. An answered quote, and any quote already texted, is never touched. */
export async function refreshLegacyProposals(db) {
  const { results: rows = [] } = await db.prepare(
    `SELECT q.id AS dq_id, q.road_minutes, q.road_miles, o.id, o.package, o.custom_pieces, o.distance_state
       FROM order_distance_quotes q JOIN orders o ON o.id = q.order_id
      WHERE q.policy_json IS NULL AND q.answered_at IS NULL AND q.road_minutes IS NOT NULL
        AND q.state IN ('AWAITING_DISTANCE_FEE_APPROVAL', 'MANUAL_QUOTE_REQUIRED')
        AND q.quote_version = (SELECT MAX(quote_version) FROM order_distance_quotes z WHERE z.order_id = q.order_id)
        AND o.distance_state IN ('AWAITING_DISTANCE_FEE_APPROVAL', 'MANUAL_QUOTE_REQUIRED')
        AND NOT EXISTS (SELECT 1 FROM delivery_fee_quotes f WHERE f.order_id = o.id)`
  ).all().catch(() => ({ results: [] }));
  if (!rows.length) return 0;
  const policy = await readPolicy(db);
  let n = 0;
  for (const r of rows) {
    const t = await tripsForOrder(db, r, policy);
    const rec = recommendDeliveryFee({ minutes: r.road_minutes, miles: r.road_miles, trips: t.trips, policy });
    if (rec.free || rec.fee_cents === null) continue;
    await db.batch([
      db.prepare(
        `UPDATE order_distance_quotes SET proposed_fee_cents = ?, policy_version = ?, policy_json = ?,
                expected_trips = ?, order_je = ?, state = 'AWAITING_DISTANCE_FEE_APPROVAL',
                cost_cents = ?, labour_cents = ?, mileage_cents = 0
          WHERE id = ? AND answered_at IS NULL AND policy_json IS NULL`
      ).bind(rec.fee_cents, policy.policy_version, JSON.stringify(policy), t.trips, t.je,
        rec.estimated_cost_cents, rec.estimated_cost_cents, r.dq_id),
      db.prepare(`UPDATE orders SET distance_state = 'AWAITING_DISTANCE_FEE_APPROVAL' WHERE id = ? AND distance_state = ?`)
        .bind(r.id, r.distance_state)
    ]);
    n++;
  }
  return n;
}

/* THE ONE OBLIGATION, DEDUPLICATED. raiseMany updates an open obligation of
   the same (type, entity) rather than adding a second, so a recompute on every
   TODAY load cannot produce a pile of identical cards. */
export async function raiseDistanceObligations(db) {
  await refreshLegacyProposals(db).catch(() => 0);
  /* A DELIVERED ORDER IS NOT WAITING ON A FEE (5.0H.120.6). The completion paths settle it in their own batch; this
     catches any order that was completed some other way, and the ones already stuck, before the cards are drawn. */
  await settleDeliveredFees(db).catch(() => null);
  const { results: waiting = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.title, o.package, o.custom_pieces, o.distance_state, o.amount_due_cents,
            o.amount_override_cents, o.pricing_treatment,
            q.id AS dq_id, q.proposed_fee_cents, q.subtotal_cents, q.road_minutes, q.road_miles,
            q.policy_json, q.expected_trips, q.order_je
       FROM orders o
       LEFT JOIN order_distance_quotes q
         ON q.id = (SELECT id FROM order_distance_quotes q2
                     WHERE q2.order_id = o.id ORDER BY q2.quote_version DESC LIMIT 1)
      WHERE o.distance_state IN
              ('AWAITING_DISTANCE_FEE_APPROVAL', 'MANUAL_QUOTE_REQUIRED', 'NEEDS_REVIEW')
        AND o.order_status NOT IN ('CANCELED', 'VOID', 'COMPLETED')
        AND o.archived_at IS NULL`
  ).all();

  const livePolicy = waiting.length ? await readPolicy(db) : null;
  const specs = [];
  for (const w of waiting) {
    const unknown = w.distance_state === 'NEEDS_REVIEW';
    if (unknown) {
      specs.push({
        type: 'LONG_DISTANCE_PRICE_REQUIRED', entityType: 'order', entityId: w.id, urgency: 'HIGH',
        summary: 'Check the address: ' + shortFirstLast(w.customer_name),
        detail: 'The drive to this address could not be measured, so it cannot be treated as local.'
      });
      continue;
    }
    /* THE FEE IS THE POLICY'S, NOT LYLE'S (owner 2026-10-08). The card is an alert to text the
       customer, or, once the text is sent, a note that HSF is waiting on their answer. */
    const offer = await offerFor(db, w, w, { livePolicy });
    const fee = offer.rec.fee_cents;
    const last = await latestFeeQuote(db, w.id, w.dq_id);
    const sent = last && !last.outcome ? last : null;
    const subtotal = quoteSubtotal(w, w);
    const priceKnown = orderPriceKnown({ subtotalCents: subtotal, overrideCents: w.amount_override_cents });
    const mins = offer.rec.minutes;
    const tail = mins + ' min one way' + (offer.trips > 1 ? ' \u00b7 ' + offer.trips + ' trips' : '') +
      (offer.rec.custom_quote_allowed ? ' \u00b7 custom quote allowed' : '') +
      (priceKnown ? '' : '. The order price is not set yet, so there is no order total');
    if (sent) {
      specs.push({
        type: 'LONG_DISTANCE_PRICE_REQUIRED', entityType: 'order', entityId: w.id, urgency: 'NORMAL',
        summary: 'Waiting on ' + firstOnly(w.customer_name) + ' about the ' + feeWords(sent.quoted_fee_cents) + ' fee',
        detail: tail
      });
    } else if (last) {
      /* The customer answered no, or never answered: nothing is cancelled or deleted for them. The
         card says where it stands and offers to text again. */
      specs.push({
        type: 'LONG_DISTANCE_PRICE_REQUIRED', entityType: 'order', entityId: w.id, urgency: 'NORMAL',
        summary: firstOnly(w.customer_name) + ' ' + (OUTCOME_WORDS[last.outcome] || 'did not take the') +
          ' ' + feeWords(last.quoted_fee_cents) + ' fee',
        detail: tail
      });
    } else {
      specs.push({
        type: 'LONG_DISTANCE_PRICE_REQUIRED', entityType: 'order', entityId: w.id, urgency: 'HIGH',
        summary: 'Text ' + shortFirstLast(w.customer_name) + ' the long-distance fee: ' + feeWords(fee) +
          (priceKnown && subtotal !== null ? ' (total ' + feeWords(totalWithFee(w, subtotal, fee)) + ')' : ''),
        detail: tail
      });
    }
  }

  if (specs.length) await raiseMany(db, specs);

  /* SETTLED ORDERS LET GO OF THE OBLIGATION. Accepted, waived, local, canceled
     or delivered — every one of them means there is nothing left to decide. */
  const { results: settled = [] } = await db.prepare(
    `SELECT o.id FROM orders o
      WHERE (o.distance_state IS NULL
             OR o.distance_state IN ('LOCAL', 'FEE_ACCEPTED', 'FEE_WAIVED', 'UNCHECKED')
             OR o.order_status IN ('CANCELED', 'VOID', 'COMPLETED')
             OR o.archived_at IS NOT NULL)
        AND EXISTS (SELECT 1 FROM operator_obligations b
                     WHERE b.type = 'LONG_DISTANCE_PRICE_REQUIRED'
                       AND b.entity_type = 'order' AND b.entity_id = o.id
                       AND b.completed_at IS NULL)`
  ).all();
  if (settled.length) {
    await dischargeMany(db, settled.map((r) => ({
      type: 'LONG_DISTANCE_PRICE_REQUIRED', entityType: 'order', entityId: r.id,
      by: 'SYSTEM', evidence: 'settled'
    })));
  }
  return { raised: specs.length, discharged: settled.length };
}

/* ---------------------------------------------------------------------------
   GET — everything waiting on a decision
   --------------------------------------------------------------------------- */

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  /* Reading never writes (ops-fixes-1): refreshLegacyProposals and settleDeliveredFees are POST SETTLE. */
  const livePolicy = await readPolicy(db);

  const { results: rows = [] } = await db.prepare(
    `SELECT o.id AS order_id, o.customer_name, o.title, o.address, o.phone, o.distance_state,
            o.distance_fee_cents, o.amount_due_cents, o.amount_override_cents, o.pricing_treatment,
            o.package, o.custom_pieces, o.service,
            o.requested_date, o.planned_date,
            q.id AS dq_id, q.quote_version, q.road_minutes, q.road_miles, q.excess_minutes,
            q.excess_miles, q.labour_cents, q.mileage_cents, q.cost_cents,
            q.proposed_fee_cents, q.subtotal_cents, q.state AS quote_state,
            q.policy_json, q.expected_trips, q.order_je,
            q.created_at AS quoted_at, q.answered_as, q.answered_fee_cents,
            q.answered_by, q.answered_at, q.answered_note
       FROM orders o
       LEFT JOIN order_distance_quotes q
         ON q.id = (SELECT id FROM order_distance_quotes q2
                     WHERE q2.order_id = o.id ORDER BY q2.quote_version DESC LIMIT 1)
      WHERE o.distance_state IS NOT NULL
        AND o.distance_state NOT IN ('LOCAL', 'UNCHECKED')
        AND o.order_status NOT IN ('CANCELED', 'VOID')
        AND o.archived_at IS NULL
      ORDER BY q.road_minutes DESC`
  ).all();

  /* Which of the far orders still to be told have their fee inside an UNSENT confirmation (operator-release-b-3). */
  const foldedIds = await foldedFeeOrders(db, rows.filter((r) => r.distance_state === 'AWAITING_DISTANCE_FEE_APPROVAL').map((r) => r.order_id));
  const orders = [];
  for (const r of rows) {
    const subtotal = quoteSubtotal(r, r);
    const unmeasured = r.road_minutes === null || r.road_minutes === undefined;
    const offer = unmeasured ? null : await offerFor(db, { ...r, id: r.order_id }, r, { livePolicy });
    const rec = offer ? offer.rec : null;
    const last = unmeasured ? null : await latestFeeQuote(db, r.order_id, r.dq_id);
    const sent = last && !last.outcome ? last : null;
    /* PL-3: a total is only ever a known price plus the fee. Before the wood is priced there is
       no total, on the screen or in the text to the customer. */
    const priceKnown = orderPriceKnown({ subtotalCents: subtotal, overrideCents: r.amount_override_cents });
    const recFee = rec && rec.fee_cents !== null ? rec.fee_cents : null;
    const knownTotal = (priceKnown && subtotal !== null && r.proposed_fee_cents !== null && r.proposed_fee_cents !== undefined)
      ? totalWithFee(r, subtotal, Number(r.proposed_fee_cents)) : null;
    const shown = feePresentation({ state: r.distance_state,
      feeCents: r.distance_state === 'FEE_ACCEPTED' ? r.distance_fee_cents : r.proposed_fee_cents,
      subtotalCents: subtotal, priceKnown, feeIncluded: overrideIncludesFee(r) });
    /* The confirmation text (acknowledgment.mjs) takes these two numbers from the same function. */
    const { fee_cents: textFee, total_cents: textTotal } = feeTextFigures({ rec, sent, subtotal, priceKnown, order: r });
    const settled = isSettled(r.distance_state);
    const phase = settled ? 'DONE' : unmeasured ? 'ADDRESS' : (sent ? 'WAITING' : (last ? 'CLOSED' : 'TEXT'));
    orders.push({
      order_id: r.order_id,
      customer_name: r.customer_name,
      phone: r.phone || null,
      first_name: firstOnly(r.customer_name),
      name_short: shortFirstLast(r.customer_name),
      /* The area, not the doorstep: this list is read on a screen and the
         street number adds nothing to the decision. */
      area: String(r.address || '').split(',').slice(-2).join(',').trim() || null,
      delivery_date: r.planned_date || r.requested_date || null,
      state: r.distance_state,
      phase,
      quote_version: r.quote_version,
      road_minutes: r.road_minutes === null ? null : Math.round(Number(r.road_minutes)),
      road_miles: r.road_miles === null ? null : Math.round(Number(r.road_miles) * 10) / 10,
      expected_trips: offer ? offer.trips : null,
      order_je: offer ? offer.je : null,
      custom_quote_allowed: !!(rec && rec.custom_quote_allowed),
      policy_version: offer ? offer.policy.policy_version : null,
      recommended_fee_cents: recFee,
      recommended_fee_display: recFee === null ? null : dollars(recFee),
      /* An ESTIMATE of the driver's paid time for the extra minutes there and back. Not a cost
         anyone has been charged; mileage is not reimbursed so it is not in it. */
      estimated_cost_cents: rec ? rec.estimated_cost_cents : null,
      subtotal_cents: subtotal,
      subtotal_display: subtotal === null ? null : dollars(subtotal),
      proposed_fee_cents: r.proposed_fee_cents,
      proposed_fee_display: r.proposed_fee_cents === null ? null : dollars(r.proposed_fee_cents),
      proposed_total_cents: knownTotal,
      proposed_total_display: knownTotal === null ? null : dollars(knownTotal),
      price_known: priceKnown,
      proposed_fee_words: r.proposed_fee_cents === null ? null : feeAmountWords(r.proposed_fee_cents),
      fee_line: shown.fee_line,
      total_line: shown.total_line,
      why: rec ? rec.why : null,
      working: rec ? rec.working : null,
      subtotal_note: null,
      /* THE TEXT LYLE SENDS: the policy fee (or the fee Bray changed and the reason is recorded),
         the total when the wood is priced. First-name greeting by the existing salutation rule and
         the signed-in sender. Nothing is sent from here: the sheet copies it or opens Messages. */
      fee_text: textFee === null ? null : feeQuoteText({
        feeCents: textFee, totalCents: textTotal, minutes: r.road_minutes,
        customerName: r.customer_name, title: r.title, actor: actor && actor.identity }),
      last_outcome: last ? last.outcome : null,
      fee_quote: sent ? {
        id: sent.id, quoted_fee_cents: sent.quoted_fee_cents, recommended_fee_cents: sent.recommended_fee_cents,
        quoted_at: sent.quoted_at, overridden: !!sent.overridden, expected_trips: sent.expected_trips,
        approved_by: sent.approved_by
      } : null,
      /* Mr. + last name and the signed-in sender (OS1). Null with last_name_needed when HSF does
         not know the surname: the sheet says so instead of offering an unaddressed text. */
      customer_message: customerFeeText({
        surchargeCents: r.proposed_fee_cents,
        totalCents: knownTotal, minutes: r.road_minutes,
        customerName: r.customer_name, title: r.title, actor: actor && actor.identity
      }),
      last_name_needed: !salutationOrNull(r.customer_name, { title: r.title }),
      last_name_words: salutationOrNull(r.customer_name, { title: r.title }) ? null : LAST_NAME_NEEDED_WORDS,
      /* WHETHER THE CUSTOMER WAS TOLD (OS1): an answer recorded on this quote is the customer
         having been told and having said something. Until then, nobody has recorded telling them. */
      /* TRUE while the order's confirmation is unsent and carries the fee: the confirmation is the one thing to send, so
         the screens do not list this order as a fee text to send, and opening its fee opens the confirmation. */
      confirmation_unsent: foldedIds.has(r.order_id),
      customer_told: !!r.answered_at || !!sent,
      answered_as: r.answered_as, answered_at: r.answered_at,
      answered_by: r.answered_by, answered_note: r.answered_note,
      settled
    });
  }

  return ok({
    orders,
    waiting: orders.filter((o) => !o.settled).length,
    to_text: orders.filter((o) => o.phase === 'TEXT' && !o.confirmation_unsent).length,
    waiting_on_answer: orders.filter((o) => o.phase === 'WAITING').length,
    barn: '4081 Timber Ridge Road, Ball Ground, GA',
    basis: 'One-way road time and road miles from the barn, from real road data. ' +
      'Never a straight-line distance. Delivery is included through ' + livePolicy.free_minutes +
      ' minutes one way. Past that the fee is the policy figure: ' + dollars(livePolicy.per_minute_cents) +
      ' a minute over, minimum ' + dollars(livePolicy.min_cents) + ', to the nearest ' +
      dollars(livePolicy.round_to_cents) + ', more for extra trips. Over ' + livePolicy.custom_quote_minutes +
      ' minutes a custom quote is allowed.',
    policy_version: livePolicy.policy_version
  });
});

/* ---------------------------------------------------------------------------
   POST — measure one, or answer one
   --------------------------------------------------------------------------- */

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  if (String(body.action || '').toUpperCase() === 'SETTLE') {
    const refreshed = await refreshLegacyProposals(db).catch(() => 0);
    const settled = await settleDeliveredFees(db).catch(() => null);
    return ok({ refreshed, settled: (settled && settled.settled) || [] });
  }
  const orderId = String(body.order_id || '').trim();
  if (!orderId) return badRequest('order_id is required');

  const order = await db.prepare(
    `SELECT id, customer_name, title, address, amount_due_cents, amount_override_cents, pricing_treatment,
            distance_state, distance_fee_cents, order_status
       FROM orders WHERE id = ?`).bind(orderId).first();
  if (!order) return notFound('No such order');

  const answer = String(body.answer || '').trim().toUpperCase();

  /* ---- measure (or re-measure) ---- */
  if (!answer) {
    if (!String(order.address || '').trim()) {
      return badRequest('That order has no address yet, so the drive cannot be measured.');
    }
    /* TEST CONTROLS, AND WHY THIS ONE HAD TO BE ADDED.
     *
     * The planner's `X-HSF-Test-Road: 1` gives a deterministic fake matrix, and
     * it is the right tool for routing — but its pseudo-coordinates are bounded
     * to a small grid and the furthest two addresses it can produce are about
     * forty-one minutes apart. Every interesting case for THIS feature is on
     * the other side of forty-five, so that control cannot reach any of them.
     *
     * So a suite may state the road outright. It is gated exactly like every
     * other test control — HSF_TEST_CONTROLS, which production reports as off
     * on /api/health — and it is the only way to exercise a ninety-minute
     * address without a live Google key and a real bill. */
    const controls = testControlsEnabled(context.env);
    const roadHeader = controls ? context.request.headers.get('X-HSF-Test-Road') : null;
    const statedMinutes = controls ? context.request.headers.get('X-HSF-Test-Road-Minutes') : null;
    const statedMiles = controls ? context.request.headers.get('X-HSF-Test-Road-Miles') : null;

    const { quote, version, road } = await quoteOrder(context.env, db, order, {
      force: body.force === true,
      syntheticRoad: roadHeader === '1',
      statedRoad: statedMinutes === null ? null : {
        minutes: Number(statedMinutes),
        miles: statedMiles === null ? null : Number(statedMiles)
      }
    });
    await raiseDistanceObligations(db);
    /* The moment an order is measured past the free limit, the event feed is brought current so the
       "needs a fee text" alert goes out now, not at the next heartbeat. */
    eventsInBackground(context, db);
    await audit(db, {
      actorType: 'OPERATOR', actorId: actor.identity, action: 'DISTANCE_QUOTED',
      entityType: 'order', entityId: orderId,
      after: { version, state: quote.state, minutes: quote.minutes,
               fee_cents: quote.surcharge_cents, road_available: road.available }
    });
    const subtotal = subtotalOf(order);
    const priceKnown = orderPriceKnown({ subtotalCents: subtotal, overrideCents: order.amount_override_cents });
    /* ADDRESSED AND SIGNED, like the GET (OS1 review L4): Mr. + last name and who is writing, no
       em dash, and no draft at all when HSF does not know the surname. The unaddressed owner
       sentence is never handed back where somebody could copy it to a customer. */
    const who = salutationOrNull(order.customer_name, { title: order.title });
    return ok({
      order_id: orderId, quote_version: version, ...quote,
      customer_message: customerFeeText({
        surchargeCents: quote.surcharge_cents,
        /* No known price, no total in the text (PL-3). */
        totalCents: quote.total_cents === undefined || !priceKnown ? null
          : totalWithFee(order, subtotal, quote.surcharge_cents),
        minutes: quote.minutes,
        customerName: order.customer_name, title: order.title, actor: actor && actor.identity
      }),
      last_name_needed: !who,
      last_name_words: who ? null : LAST_NAME_NEEDED_WORDS,
      price_known: priceKnown,
      ...feePresentation({ state: quote.state, feeCents: quote.surcharge_cents,
        subtotalCents: subtotal, priceKnown, feeIncluded: overrideIncludesFee(order) }),
      road_available: road.available, road_reason: road.reason || null
    });
  }

  /* ---- record what the customer said ---- */
  if (['ACCEPTED', 'EDITED', 'WAIVED'].indexOf(answer) === -1) {
    return badRequest('answer must be ACCEPTED, EDITED or WAIVED');
  }
  const current = await latestQuote(db, orderId);
  if (!current) return badRequest('That order has not been quoted yet.');
  if (current.answered_at) {
    return badRequest('That quote was already answered — ' + current.answered_as +
      ' on ' + current.answered_at + '. Re-measure it to start a new one.');
  }

  let fee = null;
  if (answer === 'ACCEPTED') {
    fee = current.proposed_fee_cents;
    if (fee === null || fee === undefined) {
      return badRequest('There is no proposed fee to accept. This one needs a quote by hand.');
    }
  } else if (answer === 'EDITED') {
    if (body.fee_cents === undefined || body.fee_cents === null) {
      return badRequest('Say what you are charging.');
    }
    fee = Math.round(Number(body.fee_cents));
    if (!isFinite(fee) || fee < 0) return badRequest('The fee must be a whole number of cents.');
  } else {
    fee = 0;
  }

  /* A FIGURE NOBODY CAN EXPLAIN LATER IS A FIGURE NOBODY SHOULD HAVE CHARGED.
     Accepting the proposal as-is is self-explaining; changing it or waiving it
     is not. */
  const note = String(body.note || '').trim();
  if ((answer === 'WAIVED' || answer === 'EDITED') && !note) {
    return badRequest(answer === 'WAIVED'
      ? 'Say why you are not charging for the drive.'
      : 'Say why you are charging a different figure.');
  }

  const applied = await applyDistanceAnswer(db, { order, current, answer, fee, note, actor });
  if (applied.already_answered) {
    return badRequest('That quote was already answered ' + applied.answered_as + ' on ' + applied.answered_at + '.');
  }
  return ok(applied);
});

/* THE ONE PLACE A FEE ANSWER IS APPLIED (delivery-fee-economics-1 extracted it from the POST below,
   behaviour unchanged). The quote row, the order's fee, the audit row and the charge convergence all
   happen here. The quote row is re-read just before and written with `answered_at IS NULL`, so a
   second SAID YES finds it answered and applies nothing: the fee reaches the order once. */
export async function applyDistanceAnswer(db, { order, current, answer, fee, note, actor }) {
  const orderId = order.id;
  const fresh = await db.prepare(`SELECT answered_at, answered_as FROM order_distance_quotes WHERE id = ?`)
    .bind(current.id).first();
  if (fresh && fresh.answered_at) return { already_answered: true, answered_as: fresh.answered_as, answered_at: fresh.answered_at };
  const ts = nowIso();
  const state = answer === 'WAIVED' ? 'FEE_WAIVED' : 'FEE_ACCEPTED';
  await db.batch([
    db.prepare(
      `UPDATE order_distance_quotes
          SET answered_as = ?, answered_fee_cents = ?, answered_by = ?,
              answered_at = ?, answered_note = ?, state = ?
        WHERE id = ? AND answered_at IS NULL`
    ).bind(answer, fee, actor.identity, ts, note || null, state, current.id),
    db.prepare(
      `UPDATE orders SET distance_state = ?, distance_fee_cents = ?, updated_at = ?
        WHERE id = ?`).bind(state, fee, ts, orderId)
  ]);

  await raiseDistanceObligations(db);
  await audit(db, {
    actorType: 'OPERATOR', actorId: actor.identity, action: 'DISTANCE_FEE_' + answer,
    entityType: 'order', entityId: orderId,
    before: { state: order.distance_state, fee_cents: order.distance_fee_cents },
    after: { state, fee_cents: fee, quote_version: current.quote_version, note: note || null }
  });

  /* A fee waived by hand on an order that was ALREADY DELIVERED (David P., 10/12) closes its unanswered fee text too (the sweep, narrowed
     to this order): no view reports an unanswered quote for a delivered order. Nothing happens for an order that is not delivered. */
  if (answer === 'WAIVED') await settleDeliveredFees(db, { orderIds: [orderId] }).catch(() => null);

  /* THE ANSWER IS THE ONLY HUMAN STEP (CR1, distance fee). What the customer owes,
     what the driver is told to collect on a day already sent, and an existing
     charge all follow it here. Nobody adds the fee anywhere else. */
  let charge = null;
  try {
    charge = await convergeChargeExpectation(db, { orderId, actor: actor.identity,
      reason: 'DISTANCE_FEE_' + answer, includePendingStops: true });
  } catch { charge = null; }

  return {
    order_id: orderId, state, fee_cents: fee, fee_display: dollars(fee),
    quote_version: current.quote_version,
    customer_amount_cents: charge ? charge.customer_amount_cents : null,
    driver_stops_updated: charge ? charge.stops_updated : 0,
    note: answer === 'WAIVED'
      ? 'Recorded. The drive is not charged for, and the reason is on the order.'
      : 'Recorded. The fee is added to what the customer owes, what the driver collects and the charge. The wood is still recorded as wood.'
  };
}
