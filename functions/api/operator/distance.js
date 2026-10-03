/* /api/operator/distance
 *
 *   GET               every order waiting on a long-distance decision, with the
 *                     working, the proposed fee and the message to send.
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
import { salutationOrNull, LAST_NAME_NEEDED_WORDS } from '../../_lib/customer-name.mjs';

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

  const q = road.available
    ? distanceQuote({ minutes: road.minutes, miles: road.miles, subtotalCents: subtotal })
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
          state, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
      subtotal, q.state, ts).run();
  }

  /* The order carries the CURRENT answer. The fee stays null until somebody
     records one — a proposal is not a charge. */
  await db.prepare(
    `UPDATE orders SET distance_state = ?, updated_at = ? WHERE id = ?`
  ).bind(q.state === 'LOCAL' ? 'LOCAL' : q.state, ts, order.id).run();

  return { quote: q, version, road };
}

/* THE ONE OBLIGATION, DEDUPLICATED. raiseMany updates an open obligation of
   the same (type, entity) rather than adding a second, so a recompute on every
   TODAY load cannot produce a pile of identical cards. */
export async function raiseDistanceObligations(db) {
  const { results: waiting = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.distance_state, o.amount_due_cents, o.amount_override_cents,
            q.proposed_fee_cents, q.subtotal_cents, q.road_minutes, q.road_miles
       FROM orders o
       LEFT JOIN order_distance_quotes q
         ON q.id = (SELECT id FROM order_distance_quotes q2
                     WHERE q2.order_id = o.id ORDER BY q2.quote_version DESC LIMIT 1)
      WHERE o.distance_state IN
              ('AWAITING_DISTANCE_FEE_APPROVAL', 'MANUAL_QUOTE_REQUIRED', 'NEEDS_REVIEW')
        AND o.order_status NOT IN ('CANCELED', 'VOID', 'COMPLETED')
        AND o.archived_at IS NULL`
  ).all();

  const specs = waiting.map((w) => {
    const far = w.distance_state === 'MANUAL_QUOTE_REQUIRED';
    const unknown = w.distance_state === 'NEEDS_REVIEW';
    /* PL-3: the fee is labelled as the fee, and a total only appears when the wood has a price. */
    const subtotal = w.subtotal_cents === null || w.subtotal_cents === undefined
      ? subtotalOf(w) : Number(w.subtotal_cents);
    const shown = feePresentation({ state: w.distance_state, feeCents: w.proposed_fee_cents,
      subtotalCents: subtotal,
      priceKnown: orderPriceKnown({ subtotalCents: subtotal, overrideCents: w.amount_override_cents }) });
    return {
      type: 'LONG_DISTANCE_PRICE_REQUIRED',
      entityType: 'order', entityId: w.id,
      urgency: 'HIGH',
      summary: 'LONG-DISTANCE PRICE REQUIRED — ' + (w.customer_name || 'this order'),
      detail: unknown
        ? 'The drive to this address could not be measured, so it cannot be treated as local.'
        : (Math.round(Number(w.road_minutes) || 0) + ' minutes each way' +
           (w.road_miles ? ', ' + (Math.round(Number(w.road_miles) * 10) / 10) + ' miles' : '') +
           '. ' + (far
             ? feeSentence(shown) + ' Too far for an automatic price: quote it yourself or decline it.'
             : feeSentence(shown)))
    };
  });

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

  const { results: rows = [] } = await db.prepare(
    `SELECT o.id AS order_id, o.customer_name, o.title, o.address, o.distance_state,
            o.distance_fee_cents, o.amount_due_cents, o.amount_override_cents,
            o.requested_date, o.planned_date,
            q.quote_version, q.road_minutes, q.road_miles, q.excess_minutes,
            q.excess_miles, q.labour_cents, q.mileage_cents, q.cost_cents,
            q.proposed_fee_cents, q.subtotal_cents, q.state AS quote_state,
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

  const orders = rows.map((r) => {
    const subtotal = r.subtotal_cents === null || r.subtotal_cents === undefined
      ? subtotalOf(r) : Number(r.subtotal_cents);
    const q = distanceQuote({ minutes: r.road_minutes, miles: r.road_miles,
      subtotalCents: subtotal });
    /* PL-3: a total is only ever a known price plus the fee. Before the wood is priced there is
       no total, on the screen or in the text to the customer. */
    const priceKnown = orderPriceKnown({ subtotalCents: subtotal, overrideCents: r.amount_override_cents });
    const knownTotal = (priceKnown && subtotal !== null && r.proposed_fee_cents !== null)
      ? subtotal + Number(r.proposed_fee_cents) : null;
    const shown = feePresentation({ state: r.distance_state,
      feeCents: r.distance_state === 'FEE_ACCEPTED' ? r.distance_fee_cents : r.proposed_fee_cents,
      subtotalCents: subtotal, priceKnown });
    return {
      order_id: r.order_id,
      customer_name: r.customer_name,
      /* The area, not the doorstep: this list is read on a screen and the
         street number adds nothing to the decision. */
      area: String(r.address || '').split(',').slice(-2).join(',').trim() || null,
      delivery_date: r.planned_date || r.requested_date || null,
      state: r.distance_state,
      quote_version: r.quote_version,
      road_minutes: r.road_minutes === null ? null : Math.round(Number(r.road_minutes)),
      road_miles: r.road_miles === null ? null : Math.round(Number(r.road_miles) * 10) / 10,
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
      why: q.why,
      working: q.working || null,
      /* "This is $0.00 of wood" is not a fact about an order with no price yet (PL-3). */
      subtotal_note: priceKnown ? (q.subtotal_note || null) : null,
      /* Mr. + last name and the signed-in sender (OS1). Null with last_name_needed when HSF does
         not know the surname: the sheet says so instead of offering an unaddressed text. */
      customer_message: customerFeeText({
        surchargeCents: r.proposed_fee_cents,
        totalCents: knownTotal,
        customerName: r.customer_name, title: r.title, actor: actor && actor.identity
      }),
      last_name_needed: !salutationOrNull(r.customer_name, { title: r.title }),
      last_name_words: salutationOrNull(r.customer_name, { title: r.title }) ? null : LAST_NAME_NEEDED_WORDS,
      /* WHETHER THE CUSTOMER WAS TOLD (OS1): an answer recorded on this quote is the customer
         having been told and having said something. Until then, nobody has recorded telling them. */
      customer_told: !!r.answered_at,
      answered_as: r.answered_as, answered_at: r.answered_at,
      answered_by: r.answered_by, answered_note: r.answered_note,
      settled: isSettled(r.distance_state)
    };
  });

  return ok({
    orders,
    waiting: orders.filter((o) => !o.settled).length,
    barn: '4081 Timber Ridge Road, Ball Ground, GA',
    basis: 'One-way road time and road miles from the barn, from real road data. ' +
      'Never a straight-line distance. The first 45 minutes are the normal ' +
      'delivery area; the extra is charged at two-way wages and mileage, plus a ' +
      'third for the Saturday it uses up, rounded up to the next $5 with a $25 ' +
      'minimum. Over 90 minutes each way HSF quotes by hand.'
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
  const orderId = String(body.order_id || '').trim();
  if (!orderId) return badRequest('order_id is required');

  const order = await db.prepare(
    `SELECT id, customer_name, title, address, amount_due_cents, amount_override_cents,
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
        totalCents: quote.total_cents === undefined || !priceKnown ? null : quote.total_cents,
        customerName: order.customer_name, title: order.title, actor: actor && actor.identity
      }),
      last_name_needed: !who,
      last_name_words: who ? null : LAST_NAME_NEEDED_WORDS,
      price_known: priceKnown,
      ...feePresentation({ state: quote.state, feeCents: quote.surcharge_cents,
        subtotalCents: subtotal, priceKnown }),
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

  /* THE ANSWER IS THE ONLY HUMAN STEP (CR1, distance fee). What the customer owes,
     what the driver is told to collect on a day already sent, and an existing
     charge all follow it here. Nobody adds the fee anywhere else. */
  let charge = null;
  try {
    charge = await convergeChargeExpectation(db, { orderId, actor: actor.identity,
      reason: 'DISTANCE_FEE_' + answer, includePendingStops: true });
  } catch { charge = null; }

  return ok({
    order_id: orderId, state, fee_cents: fee, fee_display: dollars(fee),
    quote_version: current.quote_version,
    customer_amount_cents: charge ? charge.customer_amount_cents : null,
    driver_stops_updated: charge ? charge.stops_updated : 0,
    note: answer === 'WAIVED'
      ? 'Recorded. The drive is not charged for, and the reason is on the order.'
      : 'Recorded. The fee is added to what the customer owes, what the driver collects and the charge. The wood is still recorded as wood.'
  });
});
