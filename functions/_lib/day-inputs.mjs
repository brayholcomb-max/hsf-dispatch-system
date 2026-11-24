/* THE ONE SET OF FACTS A SATURDAY IS PLANNED FROM (5.0H.48B, Part 4).
 *
 * Two endpoints plan the same day. /api/operator/plan answers "what would HSF
 * do?", and /api/operator/suggest-assignments writes that answer into the
 * draft the Operator edits and sends. They called the same solver, which is
 * why the "two planners" defect looked fixed — and they each built their own
 * WORLD to hand it: their own order query, their own driver filter, their own
 * assumptions. Same engine, two universes.
 *
 * The consequence a person saw: SUGGEST ASSIGNMENTS filled the board five and
 * three, and the plan screen beside it — recomputed from the same database, one
 * second later — said four and four. Nothing was broken. Nothing agreed either.
 *
 * The queries live here now, exactly once, and both endpoints call them. A day
 * cannot be planned from facts that were never assembled in one place.
 */

import { getActiveStandards, forWood } from './standards.mjs';
import { woodContext } from './wood-type.mjs';
import { allTrucksByDriver, trucksByDriver, describeTruck, readiness, capacityDetail } from './trucks.mjs';

import { buildOptInput, recommendPlan, defaultAssumptions, juniorEquivalent, orderJuniorEquivalent }
  from './optimizer/adapter.mjs';
import { judgeOrders } from './priority.mjs';
import { commitmentInterval } from './commitments.mjs';
import { homeBasePoint } from './home-base.mjs';
import { computeTravelMatrix, orderMatrixPoint } from './geo-adapter.mjs';
import { seniorDeliveryOf } from './senior-delivery.mjs';
import { loadRoutePins, pinsForOrders, planWithPins } from './route-pins.mjs';
import { applyReferralPins } from './referral-pins.mjs';
import { claimDoorReferrals } from './door-referrals.mjs';
import { readCrewIntent, applyCrewIntent, pinnedDriverIds } from './crew-intent.mjs';
import { isCanDrive } from './availability-state.mjs';
import { readBarnSettings, assumptionOverrides } from './barn-settings.mjs';
import { readPlannerTuning } from './planner-tuning.mjs';
import { firstRouteDriverIds } from './first-routes.mjs';
import { daylightFor } from './sunset.mjs';
import { liveSplits, splitMatchesOrder } from './order-splits.mjs';
import { attachTimeWindows } from './time-windows.mjs';

export async function loadInputs(db, date) {
  /* THE DAY'S INDEPENDENT READS, STARTED TOGETHER (today-speed-2): the standards, the fleet, the day's trucks and the
     owner's crew choice do not depend on the orders or on each other. Started here, they travel with the reads below
     in one round trip on a coalescing binding; every one is awaited exactly where it was before. */
  const qp = (p) => { p.catch(() => {}); return p; };
  const stdP = qp(getActiveStandards(db));
  const allTrucksP = qp(allTrucksByDriver(db, {}));
  const dayTruckP = qp(trucksByDriver(db, { date }));
  const intentP = qp(readCrewIntent(db, date));
  const barnP = qp(readBarnSettings(db));
  /* live-dispatch-1: the owner's planner_tuning switch (planner-tuning.mjs), read with the others. */
  const tuningP = qp(readPlannerTuning(db));
  /* review-ref-1: a friend a driver named at the door who has now ordered goes with that driver, before the day is read
     (door-referrals.mjs; the referral pins below then apply to it like any referred order). Never fails the plan. */
  await claimDoorReferrals(db).catch(() => []);

  /* Unassigned orders, plus orders already on a route for this date (so a
     re-plan sees the whole day, not just the leftovers).

     PRODUCTION ONLY. There was no data_mode filter here, which meant a practice
     order could be planned onto a real driver's route and approved — a teenager
     sent to an address invented for a tutorial. Practice rows are excluded at
     the source, not filtered out later by whoever remembers. */
  /* SELECTED-DATE ONLY (0018): the plan's candidates are orders whose
     EFFECTIVE date (planned_date, else requested_date) is this date — plus
     orders already pending on this date's live routes. Orders for other days,
     orders with no date, and orders hidden behind historical stops are all
     handled by the eligibility service with named categories; none of them
     silently joins this plan. */
  /* A DELIVERED STOP IS STILL PART OF THE DAY (5.0H.50).
   *
   * The comment above says a re-plan should see the whole day rather than the
   * leftovers, and until this pass the query did not do that: an order became
   * COMPLETED the moment the driver finished it and fell straight out of the
   * planning input. Every read of the plan after that was an optimisation of
   * what remained.
   *
   * The consequence was only visible with a shift actually running, which is
   * why it survived: two drivers out, one completes two stops, and the next
   * look at the Saturday screen shows ONE driver holding nine customers —
   * including four that the other driver has on their phone and is at that
   * moment driving to. The Operator's map, the route cards and the drivers'
   * routes all disagreed, and the screen was the one that was wrong.
   *
   * An order on this date's live route belongs to this date's plan whatever
   * the driver has already done with it. Progress is drawn on top of the day;
   * it does not silently remove work from it. */
  const ordersP = qp(db.prepare(
    `SELECT o.* FROM orders o
      WHERE o.archived_at IS NULL AND o.pre_cutover = 0
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND (
          (o.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
            AND COALESCE(o.planned_date, o.requested_date) = ?)
          OR EXISTS (SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id
                      WHERE s.order_id = o.id AND r.route_date = ? AND r.status != 'CANCELED'
                        AND s.status != 'CANCELED')
        )
        AND NOT EXISTS (SELECT 1 FROM route_stops s2 JOIN routes r2 ON r2.id = s2.route_id
                         WHERE s2.order_id = o.id AND r2.route_date != ?
                           AND r2.status != 'CANCELED' AND s2.status = 'PENDING')
      ORDER BY o.created_at`
  ).bind(date, date, date).all());

  /* ONLY CAN_DRIVE IS PLANNED WITH (availability-state.mjs). A driver who said yes, in any of the ways a
     yes is said, is the stored YES; a MAYBE is shown to the owner and never planned; an unanswered or
     PENDING driver is reported as coverage risk rather than silently assumed. */
  /* With the window of the work offer each driver ACCEPTED (ST1): an accepted window binds the
     planner (effective-window.mjs), and this is the one read that brings it in. */
  const availP = qp(db.prepare(
    `SELECT a.*, o.window_start AS accepted_start, o.window_end AS accepted_end
       FROM driver_availability a
       LEFT JOIN driver_outreach o ON o.id = a.commit_offer_id AND o.kind = 'WORK_OFFER'
      WHERE a.delivery_date = ?`
  ).bind(date).all());

  const driversP = qp(db.prepare(
    `SELECT d.*,
            (SELECT COUNT(*) FROM driver_devices dv
              WHERE dv.driver_id = d.id AND dv.active = 1) AS connected_devices
       FROM drivers d
      WHERE d.active = 1 AND d.practice_session_id IS NULL`
  ).all());
  const std = await stdP;
  const { results: orders = [] } = await ordersP;
  const { results: availAll = [] } = await availP;
  const yes = availAll.filter(isCanDrive);
  const { results: drivers = [] } = await driversP;
  const yesIds = new Set(yes.map((a) => a.driver_id));

  /* WHO MAY BE PLANNED WITH — ONE RULE (5.0H.48B, Part 4).

     The recommendation endpoint required only that a driver had said YES. The
     endpoint that WRITES the draft additionally required READY training and a
     connected phone. So the two produced different days from the same database
     one second apart: five and three on the board, four and four on the plan
     screen beside it.

     THE RULE IS: THEY SAID YES, AND THEY DRIVE. Nothing else.

     Not because a connected phone does not matter — it matters so much that
     the board will not call a day approvable without it — but because it is a
     BLOCKER, and this product has one way of handling a blocker: name
     it on the board, say who fixes it and what the fix is, and refuse the
     approval until it is done. The assignment board already draws exactly that,
     per driver, in words. Silently dropping somebody out of the plan instead
     would answer "why isn't Cole on Saturday?" with an empty space.

     So a driver missing a phone appears in the plan AND appears on the board as
     NOT READY with the repair beside them, and APPROVE & SEND is what will not
     move until it is done. */
  const planDrivers = drivers.filter((d) =>
    yesIds.has(d.id) &&
    (d.role === null || d.role === undefined || d.role === 'DRIVER' || d.role === 'BOTH'));

  /* THE TRUCK FOR THIS DAY, NOT EVERY TRUCK ON FILE (5.0H.56 continuation,
     Item 2).

     This read every active truck and handed the list to the optimizer, which
     kept the FIRST row it saw per driver. That was correct while a driver could
     only have one truck. It is not correct now: one driver has his own Frontier
     and access to his father's Silverado, and "whichever row SQLite returned
     first" would plan Saturday against a truck he may not be bringing — and the
     two have materially different beds, so the error is a real overload or a
     real reload, not a cosmetic one.

     `trucksByDriver` with a date resolves each driver to the truck chosen for
     that day, or to their only truck when they have one, and DELIBERATELY
     RESOLVES TO NOTHING when a driver has several and nobody has said which.
     A driver with no resolved truck has no capacity, and the optimizer already
     refuses to plan a driver it cannot answer for — so the day fails closed and
     names the missing choice instead of guessing at it.

     `allTrucks` is kept alongside for the screens that must show what a driver
     COULD bring in order to ask the question. */
  const allTrucks = await allTrucksP;
  const dayTruck = await dayTruckP;
  const trucks = [];
  for (const t of dayTruck.values()) trucks.push(t);

  /* WHO STILL NEEDS TO BE ASKED. Named here, once, so the plan, the assignment
     board and day-commit all read the same answer rather than each deciding
     for itself what an unresolved driver means. */
  const truckChoicesNeeded = [];
  for (const d of drivers) {
    const list = allTrucks.get(d.id) || [];
    if (list.length > 1 && !dayTruck.has(d.id)) {
      truckChoicesNeeded.push({
        driver_id: d.id,
        display_name: d.display_name,
        options: list.map((t) => ({ id: t.id, described_as: describeTruck(t) }))
      });
    }
  }

  /* MIXED ITEMS (0018): each candidate carries its item rows and an
     item-derived junior-equivalent total. A legacy order with no items keeps
     the single-package path; a projected package of 'MIXED' must never reach
     juniorEquivalent(), whose unknown-package fallback (0.5) would silently
     misload a truck. */
  await decorateOrders(db, orders, date, std);
  /* WHY A COMMITTED DRIVER MAY STILL GET NO WORK (operator-p0-operability-1).

     Commitment is decided here from the YES rows; whether a driver can be PLANNED is decided in
     buildOptInput from his truck (planningCapacityOf), which drops him from the solve with no
     fallback. Those two answers never met: USE ALL COMMITTED counted him as selected, the solver
     never saw him, and the crew report could only say "no truck size" by set difference, the same
     sentence for a truck that is on file and one that is not. The same readiness() the adapter
     applies is asked here, per committed driver, so the crew report can name the actual state.
     Nothing is filtered by it: UNKNOWN still means no work. */
  const plannability = planDrivers.map((d) => {
    const list = allTrucks.get(d.id) || [];
    const truck = dayTruck.get(d.id) || null;
    if (!list.length) return { driver_id: String(d.id), plannable: false, kind: 'NO_TRUCK', truck_id: null, evidence: 'NO_TRUCK' };
    if (!truck) return { driver_id: String(d.id), plannable: false, kind: 'TRUCK_NOT_CHOSEN', truck_id: null, evidence: null };
    const r = readiness(truck);
    if (r.ready) return { driver_id: String(d.id), plannable: true, kind: null, truck_id: truck.id, evidence: r.evidence };
    /* Two real loads that cannot both be true fail closed with their own question (CHECK THE TWO
       LOADS); readiness() folds that into "no usable number", and "record it" would be the wrong ask. */
    const det = capacityDetail(truck);
    return { driver_id: String(d.id), plannable: false, truck_id: truck.id, evidence: r.evidence,
      kind: det.basis === 'EVIDENCE_CONFLICT' ? 'TRUCK_EVIDENCE_CONFLICT'
        : (r.evidence === 'UNKNOWN' ? 'TRUCK_CAPACITY_UNKNOWN' : 'TRUCK_CAPACITY_NO_NUMBER'),
      conflict: det.basis === 'EVIDENCE_CONFLICT' ? (det.conflict || null) : null };
  });

  /* THE OWNER'S BARN (planner-fit-1): how many trucks load at once and when every truck is back. Read once here
     so every planner that loads the day plans the same barn. See barn-settings.mjs. */
  const barn = await barnP.catch(() => null);
  const tuning = await tuningP.catch(() => ({ on: false, overrides: {} }));
  /* First routes, only when the tuning is on (the trainee numbers): one read, nothing otherwise. */
  if (tuning.on) {
    const firsts = await firstRouteDriverIds(db, planDrivers.map((d) => d.id), date).catch(() => new Set());
    for (const d of planDrivers) d.first_routes = firsts.has(String(d.id));
  }
  const inputs = { std, orders, drivers, planDrivers, availability: yes, availAll, trucks,
           allTrucks, dayTruck, truckChoicesNeeded, plannability,
           barn, planner_tuning: tuning.on, assumptionOverrides: { ...assumptionOverrides(barn), ...tuning.overrides, daylight: daylightFor(date) } };
  /* THE OWNER'S CREW FOR THIS DAY (SAT-CREW). Applied here, once, so every planner that reads the day
     plans the crew the owner chose: excluded drivers leave the solve, selected ones are marked on their
     availability row. A day with no stored intent is untouched. See crew-intent.mjs. */
  const intent = await intentP;
  applyCrewIntent(inputs, intent, { pinnedDriverIds: intent.stored ? await pinnedDriverIds(db, date) : [], plannability });
  return inputs;
}

/* THE ONE TRAVEL MATRIX REQUEST, on the one gate.

   The road header is a TEST control and is read through testControlsEnabled by
   the caller — it never reaches production, where the argument is always null.
   Kept as a parameter rather than read from the environment here so the gate
   stays in the endpoint, where the guard suite can see it. */
export async function dayTravelMatrix(env, db, orders, { syntheticRoad = false, date = null } = {}) {
  const barnPoint = await homeBasePoint(db);
  if (!barnPoint) return null;
  const road = await computeTravelMatrix(env, db,
    [barnPoint, ...orders.map(orderMatrixPoint)],
    { mode: 'ROAD_NETWORK', syntheticRoad, screen: 'day', date });
  /* Past the month's road budget: what is on file plus estimates, labelled ESTIMATED (maps-cost-1). */
  return road && road.ok && road.matrix ? road.matrix : (road && road.fallback_matrix) || null;
}

/**
 * THE DAY, PLANNED. One function, so a recommendation and the draft written
 * from it are the same arrangement rather than two answers a second apart.
 *
 * Returns the plan the optimizer produced plus the judgements it was given, so
 * a caller that needs to explain a deferral does not re-derive the policy.
 */
export async function planDay(db, env, date, { syntheticRoad = false, objective } = {}) {
  const world = await dayWorld(db, env, date, { syntheticRoad });
  /* THE OWNER'S PINS APPLY HERE TOO (5.0H.79F). The preflight and the planner
     diagnostic read this; if they planned without Lyle's "make-good first" they
     would describe a different Saturday from the one he is about to send. */
  const r = planWithPins({
    build: (extra) => world.buildFor(objective, extra),
    recommend: (inp) => recommendPlan(inp, { judgements: world.judgements }),
    pins: world.pins
  });
  return { inputs: world.inputs, judgements: world.judgements, matrix: world.matrix,
           buildFor: world.buildFor, plan: r.plan, suggested: r.suggested, pins: r };
}

/* THE DAY, ASSEMBLED ONCE, SOLVABLE MANY TIMES (5.0H.78).
 *
 * `planDay` answers one question: what does HSF do with this Saturday? The
 * contingency engine asks a different KIND of question — what would happen if
 * one more person said yes, or if the person who said yes fell through — and
 * answering it means solving the same day five or six times over.
 *
 * The expensive part of a solve is not the solver. It is `dayTravelMatrix`,
 * which is a network request to a mapping provider, and re-issuing it once per
 * scenario would turn a what-if into a bill. The geography does not change
 * between scenarios; only who is driving does. So the world — orders,
 * judgements, roads — is built ONCE, and `planWith` takes the roster as an
 * argument.
 *
 * Everything still goes through `buildOptInput`, so a counterfactual day is
 * built by exactly the same rules as the real one. A what-if that was assembled
 * differently from the day it is being compared against would be worse than no
 * what-if at all. */
export async function dayWorld(db, env, date, { syntheticRoad = false } = {}) {
  const inputs = await loadInputs(db, date);
  const { std, orders, planDrivers, trucks } = inputs;
  const judgements = await judgeOrders(db, orders, date, commitmentInterval);
  const matrix = await dayTravelMatrix(env, db, orders, { syntheticRoad, date });
  let pins = pinsForOrders(await loadRoutePins(db, date), orders.map((o) => o.id));
  /* THE CANONICAL TRUCK CAPACITY IS THE PLANNING AUTHORITY (owner decision,
     2026-09-12). The optimizer does the load math from each delivery's demand
     and the truck's current capacity; nobody is asked to confirm it, and no
     per-day manual load constraint is read here any more. */
  const build = (drivers, availability, obj, extra, dayTrucks, dayOrders) => buildOptInput({
    orders: dayOrders || orders, drivers, trucks: dayTrucks || trucks, availability,
    standards: std, loadPoint: { id: 'barn', name: 'The barn' },
    assumptions: defaultAssumptions(inputs.assumptionOverrides), matrix, judgements, objective: obj,
    /* SAT-CREW: the owner's barn deadline, on every solve of this day. */
    ownerOutBy: (inputs.crew && inputs.crew.intent.owner_out_by) || null,
    ...(extra || {})
  });
  /* REFERRALS GO TO THE REFERRER (owner, 10/8): an order that names a driver is pinned to him when he is
     driving the day, once, and never over the owner's own pin. See referral-pins.mjs. */
  const referral = await applyReferralPins(db, date, { inputs, pins,
    build: (extra) => build(planDrivers, inputs.availability, undefined, extra),
    recommend: (inp) => recommendPlan(inp, { judgements }) });
  pins = referral.pins;
  return {
    inputs, judgements, matrix, pins, referralNotes: referral.notes,
    buildFor: (obj, extra) => build(planDrivers, inputs.availability, obj, extra),
    /* EVERY CONTINGENCY HONOURS THE PINS. "What if Cole says yes" is a question
       about the day Lyle has decided on, so a scenario must keep the make-good first
       rather than quietly comparing against a route nobody is going to drive. */
    /* `extraTrucks` (S5): a what-if may give a driver HSF has no plannable truck for a PROVISIONAL
       one, so the question "would it help if they came?" can be answered at all. It replaces that
       driver's truck for this solve only; nothing is written, and the real day keeps refusing to
       plan an unknown truck. */
    /* `orders` (P3): a staffing what-if may ask "could this crew also take one more Junior?". The
       hypothetical order exists for the length of one solve and is never written, never routed and
       never shown to a customer — see _lib/staffing-tightness.mjs. */
    /* `keepPins` (ST1): a staffing what-if that KEEPS a confirmed driver on his own base-plan stops —
       "who delivers it" pins for this solve only, in place of any live pin on the same delivery. */
    planWith: (drivers, availability, obj, { extraTrucks = null, orders: withOrders = null, keepPins = null } = {}) => planWithPins({
      build: (extra) => build(drivers, availability, obj, extra, extraTrucks && extraTrucks.length
        ? trucks.filter((t) => !extraTrucks.some((x) => x.driver_id === t.driver_id)).concat(extraTrucks)
        : null, withOrders),
      recommend: (inp) => recommendPlan(inp, { judgements }),
      pins: keepPins && keepPins.length
        ? (pins || []).filter((p) => !keepPins.some((k) => k.order_id === p.order_id)).concat(keepPins)
        : pins
    }).plan
  };
}

/* THE PLANNER'S VIEW OF EACH ORDER (no-idle-1: lifted out of loadInputs unchanged, so the read-only what-if can
   plan an order from another day exactly as its own day would): its item rows and junior-equivalents, its wood, an
   Operator split, and what the customer asked for and was told. */
export async function decorateOrders(db, orders, date, std) {
  if (!orders || !orders.length) return orders;
  /* SCOPED TO THIS DAY (5.0H.19).

     This read the ENTIRE order_items table — every line of every order ever
     taken — to decorate the handful on one Saturday. It is bounded by nothing
     and grows forever; the same defect took the Worker down when the local
     database reached a few thousand orders. Chunked because D1 caps bound
     parameters per statement well below SQLite's own limit. */
  const dayOrderIds = orders.map((o) => o.id);
  const itemRows = [];
  for (let i = 0; i < dayOrderIds.length; i += 80) {
    const slice = dayOrderIds.slice(i, i + 80);
    const q = slice.map(() => '?').join(',');
    const { results: chunk = [] } = await db.prepare(
      `SELECT order_id, package, quantity, custom_pieces, seq
         FROM order_items WHERE order_id IN (${q}) ORDER BY order_id, seq`
    ).bind(...slice).all();
    itemRows.push(...chunk);
  }
  const byOrder = new Map();
  for (const r of itemRows) {
    if (!byOrder.has(r.order_id)) byOrder.set(r.order_id, []);
    byOrder.get(r.order_id).push(r);
  }
  /* EACH ORDER'S WOOD (wood-type-1, 2026-10-24): its own, else the day's, else the default, else
     NORMAL — resolved once here, so every planner caller packs a Mexican custom order at
     pieces / 160 of a Junior and counts a Mexican Junior as 160 pieces (rev 7; 180 on rev 6). buildOptInput reads it as
     `wood_effective`; the raw column stays what the Operator set. */
  const wood = await woodContext(db);
  for (const o of orders) {
    o.items = byOrder.get(o.id) || null;
    o.wood_effective = wood.of(o);
    const ostd = forWood(std, o.wood_effective);
    /* loading-clarity-1: one Senior delivery is 165 pieces / 1.033 Juniors (orderJuniorEquivalent), decided once here. */
    o.senior_delivery = seniorDeliveryOf(o, o.items);
    o.items_je = o.items || o.senior_delivery ? orderJuniorEquivalent(o, ostd, o.items) : null;
  }
  /* THE OPERATOR'S SPLIT ACROSS DRIVERS (split-order-1, migration 0117): an order he split carries its parts, and
     buildOptInput plans each part as its own stop on its own driver. Read here, once, so every planner that loads
     the day honours it. An order nobody split has none and plans exactly as before. */
  /* Asked with the split read, not after it (live-dispatch-1: no-idle-1's windows added round trips to TODAY's budget). */
  const windowsP = attachTimeWindows(db, orders, date).catch(() => {});
  const splits = await liveSplits(db, date, dayOrderIds);
  for (const o of orders) {
    const sp = splits.get(o.id) || null;
    o.split = sp && splitMatchesOrder(sp, o.items) ? sp : null;
  }
  /* WHAT THEY ASKED FOR AND WHAT THEY WERE TOLD (no-idle-1, time-windows.mjs): a FLEXIBLE ask is scored as a
     preference, a told window is a soft promise. A HARD ask is already the time_commitment. Read here, once. */
  await windowsP;
  return orders;
}
