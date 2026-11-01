/* REPAIRING A SATURDAY THAT IS ALREADY HAPPENING (5.0H.52, Parts 1–4).
 *
 * THE DEFECT THIS ENDS.
 *
 * A repair re-solved the whole day. That is right at eight in the morning and
 * wrong at eleven: by then some deliveries have been made, and the optimizer —
 * which has no notion of history — is free to hand a finished customer to
 * somebody else. The approval then refuses it (PROTECTED_WORK_MOVED), correctly,
 * and the owner is left with a driver who has dropped out and a repair that
 * cannot be sent. The most realistic Saturday disruption there is had no
 * software answer.
 *
 * THE FIX: THE SOLVER NEVER SEES THE PAST.
 *
 * Work is classified before anything is planned:
 *
 *   DONE      delivered, cancelled — immutable, and its driver is immutable
 *   STARTED   the driver has arrived or parked — protected the same way, because
 *             a customer watching a truck in their driveway is not a stop to be
 *             reassigned
 *   FUTURE    nobody has touched it — the only work a repair may move
 *
 * Only FUTURE work is given to the optimizer. DONE and STARTED work is carried
 * through untouched, still attached to the driver who did it, and merged back in
 * front of whatever the optimizer decides. The result is a whole day — every
 * order present, so the approval's whole-day check passes — in which nothing
 * that has happened can move.
 *
 * WHERE EACH DRIVER STARTS FROM (Part 3). A driver halfway through their route
 * does not start the afternoon at the barn. The optimizer plans from the barn
 * because that is where a load comes from, so the honest thing this file does is
 * report each driver's true current position beside the plan rather than pretend
 * the projection accounts for it. Repair times are labelled as estimates for
 * drivers already out; the assignments — which is what a repair is for — are
 * exact.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO: touch money, touch completed history,
 * invent a driver, or produce anything that is not offered to a person before it
 * takes effect. */

import { loadInputs, dayTravelMatrix } from './day-inputs.mjs';
import { buildOptInput, recommendPlan, defaultAssumptions } from './optimizer/adapter.mjs';
import { judgeOrders } from './priority.mjs';
import { commitmentInterval } from './commitments.mjs';
import { committedPlan } from './committed-plan.mjs';
import { loadRoutePins, pinsForOrders, planWithPins, pinsNotKept, pinNotKeptWords } from './route-pins.mjs';
import { referralRepairPins } from './referral-pins.mjs';

/* Events that mean a driver has begun this customer. Arriving is enough: the
   truck is there and the customer has seen it. */
const STARTED_EVENTS = ['ARRIVED', 'PARKED', 'DELIVERED', 'PAYMENT', 'COMPLETE'];

/* AND THE ONE THAT MEANS HE IS ON HIS WAY (5.0H.57, Part 3).
 *
 * Between "scheduled" and "arrived" there is a state this software had no word
 * for: the driver has read the ETA, texted the customer, and set off. Nobody
 * has arrived anywhere, so the old classifier called that customer FUTURE and
 * a repair was free to give them to somebody else — while a truck was already
 * driving to their house and a text had already promised a time.
 *
 * EN_ROUTE is protected by default for that reason, and it is protected
 * DIFFERENTLY from STARTED: what is fixed is that this driver takes this
 * customer NEXT. Everything after them is still the optimizer's to arrange. */
const EN_ROUTE_EVENTS = ['STARTED_DRIVING'];

/**
 * Classify every stop on a committed day.
 *
 * Returns a map of order_id → { state, driver_id, driver_name, stop_sequence,
 * load_index } where state is DONE | STARTED | EN_ROUTE | FUTURE.
 */
export async function classifyWork(db, date) {
  const byOrder = new Map();

  const { results: stops = [] } = await db.prepare(
    `SELECT s.id AS stop_id, s.order_id, s.status, s.stop_sequence, s.load_index,
            r.driver_id, d.display_name AS driver_name
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date = ? AND r.status = 'APPROVED'
      ORDER BY s.stop_sequence`
  ).bind(date).all().catch(() => ({ results: [] }));
  if (!stops.length) return byOrder;

  /* WHO HAS BEEN STARTED. One query for the day rather than one per stop: a
     Saturday has a dozen stops and a repair should not cost a dozen round
     trips. */
  const started = new Set();
  const enRoute = new Set();
  {
    const ids = stops.map((s) => s.stop_id);
    const all = [...STARTED_EVENTS, ...EN_ROUTE_EVENTS];
    for (let i = 0; i < ids.length; i += 80) {
      const slice = ids.slice(i, i + 80);
      const marks = slice.map(() => '?').join(',');
      const { results = [] } = await db.prepare(
        `SELECT DISTINCT route_stop_id, event_type FROM completion_events
          WHERE route_stop_id IN (${marks})
            AND event_type IN (${all.map(() => '?').join(',')})`
      ).bind(...slice, ...all).all().catch(() => ({ results: [] }));
      for (const r of results) {
        if (EN_ROUTE_EVENTS.includes(String(r.event_type).toUpperCase())) {
          enRoute.add(r.route_stop_id);
        } else {
          started.add(r.route_stop_id);
        }
      }
    }
  }

  for (const s of stops) {
    const done = String(s.status).toUpperCase() === 'COMPLETE' ||
                 String(s.status).toUpperCase() === 'CANCELED';
    byOrder.set(s.order_id, {
      stop_id: s.stop_id,
      /* Order matters: a driver who set off and then arrived is STARTED, not
         EN_ROUTE. The later fact is the truer one. */
      /* DELIVERED AND CANCELLED ARE BOTH IMMUTABLE AND ARE NOT THE SAME NEWS.
         The state is DONE for both, because neither may be moved by a repair.
         But a screen that adds them together and says "2 deliveries done" is
         telling Harlan wood went out to somebody who rang up and cancelled. */
      outcome: String(s.status).toUpperCase() === 'CANCELED' ? 'CANCELED'
             : (String(s.status).toUpperCase() === 'COMPLETE' ? 'DELIVERED' : null),
      state: done ? 'DONE'
        : started.has(s.stop_id) ? 'STARTED'
        : enRoute.has(s.stop_id) ? 'EN_ROUTE'
        : 'FUTURE',
      driver_id: s.driver_id,
      driver_name: s.driver_name,
      stop_sequence: Number(s.stop_sequence),
      load_index: s.load_index === null || s.load_index === undefined ? 1 : Number(s.load_index),
      status: s.status
    });
  }
  return byOrder;
}

/**
 * Build a repair for a day that is already under way.
 *
 * Returns null when there is nothing committed to repair. Otherwise a
 * plan-shaped object plus the summary a person needs to decide on it.
 */
export async function repairPlan(db, env, date, { syntheticRoad = false } = {}) {
  const committed = await committedPlan(db, date);
  if (!committed) return null;

  const work = await classifyWork(db, date);
  const fixed = [...work.entries()].filter(([, w]) => w.state !== 'FUTURE');
  const fixedIds = new Set(fixed.map(([orderId]) => orderId));

  const inputs = await loadInputs(db, date);
  const { std, planDrivers, trucks } = inputs;

  /* THE SOLVER NEVER SEES THE PAST. */
  const futureOrders = inputs.orders.filter((o) => !fixedIds.has(o.id));

  /* A driver who has withdrawn is not available to carry future work — that is
     usually the whole reason a repair is happening. `loadInputs` already filters
     to drivers who said YES, so this is simply what it returns now. */
  const availableIds = new Set(planDrivers.map((d) => d.id));

  /* LYLE'S PINS ON THE WORK THAT CAN STILL MOVE (IN-9). The same two-pass every fresh plan uses
     (route-pins.mjs planWithPins): the solver is given his decisions, and a decided plan that would
     break a hard limit or not do what he said is refused OUT LOUD — the repair then uses HSF's own
     answer and names each pin it could not keep, never silently. Pins on done or started work are
     kept by definition and are not handed to the solver. */
  const storedPins = pinsForOrders(await loadRoutePins(db, date), futureOrders.map((o) => o.id));
  /* A referral on a sent day is a pin to the referrer (route-change-notice-1, referral-pins.mjs referralRepairPins). */
  const pins = storedPins.concat(await referralRepairPins(db, date, futureOrders, storedPins));
  let futurePlan = null;
  let pinResult = null;
  if (futureOrders.length) {
    const judgements = await judgeOrders(db, futureOrders, date, commitmentInterval);
    const matrix = await dayTravelMatrix(env, db, futureOrders, { syntheticRoad });
    /* THE OWNER'S CREW SURVIVES A REPAIR (SAT-CREW). A selected driver stays selected — the repair may
       not collapse the day back to the cheapest crew — except one who already has work that is done or
       under way: he is on the day, so the future need not be bent to give him more. */
    const busy = new Set(fixed.map(([, w]) => String(w.driver_id)));
    const build = (extra) => buildOptInput({
      orders: futureOrders, drivers: planDrivers, trucks,
      availability: inputs.availability.map((a) => (a.owner_required && busy.has(String(a.driver_id))
        ? { ...a, owner_required: 0 } : a)), standards: std,
      loadPoint: { id: 'barn', name: 'The barn' },
      assumptions: defaultAssumptions(inputs.assumptionOverrides), matrix, judgements,
      ownerOutBy: (inputs.crew && inputs.crew.intent.owner_out_by) || null,
      ...(extra || {})
    });
    /* A PIN TO A DRIVER WHO IS NOT ON THE DAY CANNOT BE HANDED TO THE SOLVER (release-c-1). Since a dropped
       driver goes to this whole-day repair (replan-after-drop-1), the pin Lyle set on the driver who just said
       NO reached planWithPins, which refuses the whole decided day when ANY one decision cannot be kept: every
       other pin was dropped with it, and each was then reported with the dead pin's reason ("Zzstay ... That
       driver is not driving this day"), about a driver who is. The dead pin is still judged and named below
       (pinsNotKept, DRIVER_NOT_ON_DAY); the solver is given only the pins it can keep. */
    const solvable = pins.filter((p) => !p.target_driver_id || availableIds.has(String(p.target_driver_id)));
    pinResult = planWithPins({ build, recommend: (inp) => recommendPlan(inp, { judgements }), pins: solvable });
    futurePlan = pinResult.plan;
  }

  /* ---- MERGE: fixed work first, then whatever the optimizer decided ---- */
  const byDriver = new Map();
  const ensure = (driverId, driverName) => {
    if (!byDriver.has(driverId)) {
      byDriver.set(driverId, { driver_id: driverId, driver_name: driverName || null, stops: [] });
    }
    return byDriver.get(driverId);
  };

  /* Fixed work keeps its driver and its order. */
  for (const [orderId, w] of fixed) {
    ensure(w.driver_id, w.driver_name).stops.push({
      order_id: orderId, fixed: true, state: w.state,
      was_sequence: w.stop_sequence, load_index: w.load_index
    });
  }
  for (const a of byDriver.values()) {
    a.stops.sort((x, y) => (x.was_sequence || 0) - (y.was_sequence || 0));
  }

  /* Future work goes wherever the optimizer put it. */
  const nameOf = new Map(planDrivers.map((d) => [d.id, d.display_name]));
  for (const a of (futurePlan && futurePlan.assignments) || []) {
    const target = ensure(a.driver_id, a.driver_name || nameOf.get(a.driver_id));
    for (const st of (a.stops || []).slice()
      .sort((x, y) => (x.stop_sequence || 0) - (y.stop_sequence || 0))) {
      target.stops.push({ ...st, fixed: false, state: 'FUTURE' });
    }
  }

  /* Renumber, because the merged day is a new sequence. */
  const assignments = [...byDriver.values()].map((a) => ({
    driver_id: a.driver_id,
    driver_name: a.driver_name,
    stops: a.stops.map((st, i) => ({ ...st, stop_sequence: i + 1 }))
  })).filter((a) => a.stops.length > 0);

  /* ---- WHAT THIS CHANGES, in the terms a person decides in ---- */
  const wasDriver = new Map();
  for (const a of committed.assignments) {
    for (const st of a.stops) wasDriver.set(st.order_id, a.driver_name || a.driver_id);
  }
  const nowDriver = new Map();
  for (const a of assignments) {
    for (const st of a.stops) nowDriver.set(st.order_id, a.driver_name || a.driver_id);
  }
  const customerOf = new Map();
  for (const a of committed.assignments) {
    for (const st of a.stops) customerOf.set(st.order_id, st.customer_name);
  }
  for (const o of inputs.orders) if (!customerOf.has(o.id)) customerOf.set(o.id, o.customer_name);

  const moves = [];
  for (const [orderId, to] of nowDriver) {
    const from = wasDriver.get(orderId);
    if (!from) moves.push({ order_id: orderId, who: customerOf.get(orderId), from: null, to, kind: 'JOINS' });
    else if (from !== to) moves.push({ order_id: orderId, who: customerOf.get(orderId), from, to, kind: 'MOVES' });
  }
  /* A CUSTOMER WHO WILL NOT FIT IS NAMED. The fallback printed an order id —
     "1 customer(s) will not fit: ord_6ae3abc747ac..." — which tells the owner
     nothing about who they have to ring. Every order on the day is in
     `inputs.orders`, so there is always a name to use. */
  const orderName = new Map(inputs.orders.map((o) => [o.id, o.customer_name]));
  const unplaced = ((futurePlan && futurePlan.unassigned) || []).map((u) => ({
    order_id: u.order_id,
    who: u.customer_name || customerOf.get(u.order_id) || orderName.get(u.order_id) || 'A customer'
  }));

  /* THE INVARIANT, CHECKED RATHER THAN ASSUMED. If this ever fails the repair
     is not offered: it would be refused by the approval anyway, and a proposal
     that cannot be sent is worse than none. */
  const protectedMoved = moves.filter((m) => fixedIds.has(m.order_id));

  /* LYLE'S PINS, CHECKED ON THE MERGED DAY (IN-9): only the future stops are judged, by the one
     checker. A refusal's own sentence (a promise, a load, a hard end) travels with each pin it cost. */
  const driverName = new Map((inputs.drivers || []).map((d) => [String(d.id), d.display_name]));
  const because = pinResult && pinResult.refused ? String(pinResult.refused.says || '').replace(/\.$/, '') || null : null;
  const pinsMissed = pins.length
    ? pinsNotKept({ assignments }, pins, { drivingIds: availableIds }).map((p) => ({
        ...p, customer_name: orderName.get(p.order_id) || customerOf.get(p.order_id) || null,
        what: pinNotKeptWords(p, { customer: orderName.get(p.order_id) || customerOf.get(p.order_id),
          driverName: p.driver_id ? driverName.get(String(p.driver_id)) : null,
          because: p.why === 'DRIVER_NOT_ON_DAY' ? null : because })
      }))
    : [];

  return {
    date,
    /* The plan, in the shape the approval accepts. */
    assignments,
    /* Everything a person needs to decide, and nothing about the solver. */
    summary: {
      fixed_count: fixed.length,
      done_count: fixed.filter(([, w]) => w.state === 'DONE').length,
      started_count: fixed.filter(([, w]) => w.state === 'STARTED').length,
      future_count: futureOrders.length,
      moves,
      unplaced,
      drivers_after: assignments.length,
      /* True when the repair is safe to offer. */
      sendable: protectedMoved.length === 0 && unplaced.length === 0,
      protected_moved: protectedMoved,
      /* Lyle's pins this repair does not keep, each with the reason (IN-9). Empty when all are kept. */
      pins_not_kept: pinsMissed,
      /* Times for a driver already on the road are projections from a plan that
         starts at the barn; the assignment is exact and the clock is not. */
      times_are_estimates: fixed.length > 0
    },
    available_drivers: [...availableIds],
    /* SAT-CREW: owner-out and any selected driver the future work could not use, with the reason. */
    owner: futurePlan ? (futurePlan.owner || null) : null,
    /* What the future work costs (planner-fit-1), so plan.js can weigh this whole-day answer against ROLLING's. */
    objective: futurePlan ? (futurePlan.objective || null) : null,
    /* The roads THIS solve used (planner-fit-1): the sent day's own label could say ESTIMATED for a repair
       solved on real road data, and the screen then told the owner to put the stops in order himself. */
    solved_with: futurePlan ? { travel_basis: futurePlan.travel_basis, plan_kind: futurePlan.plan_kind,
      plan_kind_label: futurePlan.plan_kind_label, stop_order_is_road_aware: futurePlan.stop_order_is_road_aware } : null,
    committed
  };
}
