/* APPROVING A WHOLE DAY, ALL AT ONCE OR NOT AT ALL.

   What this replaces was genuinely dangerous. The old whole-day approval:

     * mutated routes one at a time, so a failure halfway through left some
       drivers with tomorrow's route and some with yesterday's;
     * silently `continue`d past an order that was already on another route,
       so a stop the Operator thought they had scheduled simply was not there;
     * left stale stops behind after a re-plan — a delivery removed from the
       plan stayed on the driver's phone;
     * approved each route by calling its own HTTP endpoint from inside the
       handler, which cannot participate in a transaction and doubles the
       failure surface for no benefit;
     * recorded the plan as APPROVED even when one of those calls came back
       {ok:false};
     * and had no idea whether the plan being approved was still based on
       current facts. A driver could withdraw at 6am and the 5am plan would
       still commit at 7am, assigning them a truck.

   The design here is deliberately boring:

     1. GET hands out a `plan_id` and an `input_hash` over every authoritative
        input.
     2. POST re-reads those inputs and recomputes the hash. Different means the
        world moved: REPLAN REQUIRED, and not one row is written.
     3. Preflight decides the exact final state and refuses the whole day if any
        part of it is wrong — before the first write.
     4. Every statement is built, then handed to `db.batch()`, which Cloudflare
        documents as transactional: a failure aborts the sequence.
        https://developers.cloudflare.com/d1/worker-api/d1-database/
     5. The idempotency key is unique, so a retry after a lost response returns
        the original commit rather than approving the day twice.

   No `fetch()` anywhere in this path. */

import { readBarnSettings, assumptionOverrides } from './barn-settings.mjs';
import { toldClockFromPlan } from './told-barn-time.mjs';
import { newId, nowIso, selectIn } from './db.mjs';
import { firstRouteDriverIds, RIDE_ALONG_WORDS } from './first-routes.mjs';
import { sha256Hex } from './auth.mjs';
import { operationalSnapshot } from './orders.mjs';
import { paymentObligationFor, workKindFor } from './payment-obligation.mjs';
import { customerAmountFor } from './price-truth.mjs';
import { referralBlockers } from './referral-pins.mjs';
import { activeHeldOrderIds } from './held-stops.mjs';
import { capacityOf, capacityDetail, trucksByDriver, allTrucksByDriver,
         describeTruck } from './trucks.mjs';
import { juniorEquivalent, defaultAssumptions, serviceMinutesForItems,
         serviceMinutesFor, orderJuniorEquivalent } from './optimizer/adapter.mjs';
import { seniorDeliveryOf } from './senior-delivery.mjs';
import { packLoads } from './loads.mjs';
import { numberVisits, visitWords } from './order-visits.mjs';
import { liveSplits, numberParts, partWords, firstNameOf, splitMatchesOrder } from './order-splits.mjs';
import { itemsSummary } from './order-items.mjs';
import { deriveBarnEvents } from './optimizer/vendor/optimizer/count.ts';
import { piecesFor } from './physical-load.mjs';
import { isWorked, isCanceled, workEventCountSql, closedAtDoorSql } from './worked.mjs';
import { tightStops } from './window-slack.mjs';
import { unpricedOrders } from './order-readiness.mjs';
import { checkCommitments, OPERATING_DAY_START, OPERATING_DAY_END } from './commitments.mjs';
import { hardCommitmentText } from './time-windows.mjs';
import { validateDeliveryWindow } from './delivery-window.mjs';
import { getActiveStandards, priceStop, forWood, pricingStandardsFor } from './standards.mjs';
import { woodContext, hashPartForDay } from './wood-type.mjs';

/* THE APPROVED TIMES, CHECKED BEFORE THEY ARE FROZEN (5.0H.44).
 *
 * The planned arrival on each stop arrives with the assignments, which come
 * from a browser, so it is treated the way every other client-supplied number
 * here is treated: checked, and dropped if it does not hold up. A baseline is
 * only useful if it is real, and a NULL baseline is handled everywhere
 * downstream as "no baseline" — which is a safe, honest state. A fabricated one
 * is not: it would make the day appear to be running late, or on time, against
 * a schedule nobody ever approved.
 *
 * Deliberately NOT rejected for being outside the plan's own expectations — an
 * unusual but coherent schedule is the operator's business. What is rejected is
 * a value that cannot be a clock time at all. */
function plannedMinute(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const m = Math.round(n);
  if (m < OPERATING_DAY_START || m > OPERATING_DAY_END) return null;
  return m;
}

/* A stop's frozen pair, only kept when both halves make sense together: a
   delivery cannot finish before it starts. */
function plannedPair(stop) {
  const arrive = plannedMinute(stop && stop.planned_arrival_min);
  let depart = plannedMinute(stop && stop.planned_departure_min);
  if (arrive === null) return { arrive: null, depart: null };
  if (depart !== null && depart < arrive) depart = null;
  return { arrive, depart };
}

/* ---------------------------------------------------------------------------
   THE INPUT HASH
   ---------------------------------------------------------------------------
   Everything the plan depended on. If any of it changed, the plan is stale.
   Deliberately includes the CURRENT route and stop state: a plan computed when
   a driver had no route is not the same plan once somebody has hand-built one
   for them. */
/* The stop position where a two-window driver's second part begins (0-based), or -1 (schedule-calendar-1). */
export function breakIndexOf(a) {
  const p = a && Array.isArray(a.parts) && a.parts.length > 1 ? a.parts[1] : null;
  const k = p ? Number(p.first_stop) - 1 : -1;
  return Number.isInteger(k) && k > 0 ? k : -1;
}

/* "typed Cumming, but 30076 is Roswell" — the first reason of an address that needs a look, short. */
function addressReasonWords(o) {
  let reasons = [];
  try { reasons = JSON.parse(o.address_reasons_json || '[]') || []; } catch { reasons = []; }
  const mm = reasons.find((r) => r.code === 'TOWN_ZIP_MISMATCH');
  if (mm) return 'typed ' + mm.typed_town + ', but ' + mm.zip + ' is ' + mm.zip_town;
  return reasons.length ? String(reasons[0].says || '').replace(/\.$/, '').replace(/^./, (c) => c.toLowerCase()) : 'needs a look';
}

export async function computeInputHash(db, date) {
  const parts = [];
  /* EVERY INPUT IS READ AT ONCE (OCP1). The reads are independent and the hash is assembled below in
     exactly the old order, so the value for the same data is unchanged; asked together they are one
     D1 round trip (one consistent snapshot, when the binding coalesces) instead of nine. A read that
     fails still fails where it always did, inside its own section. */
  const quiet = (p) => { p.catch(() => {}); return p; };
  const pre = {
    orders: quiet(db.prepare(
        `SELECT o.id, o.address, o.package, o.service, o.amount_override_cents, o.custom_pieces,
                o.time_window, o.time_commitment, o.expected_home,
                (SELECT GROUP_CONCAT(i.package || 'x' || i.quantity ||
                        COALESCE('@' || i.custom_pieces, ''), ',')
                   FROM order_items i WHERE i.order_id = o.id
                  ORDER BY i.seq) AS items
           FROM orders o
          WHERE o.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
            AND o.archived_at IS NULL AND o.pre_cutover = 0
            AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
            AND COALESCE(o.planned_date, o.requested_date) = ?
          ORDER BY o.id`
      ).bind(date).all()),
    avail: quiet(db.prepare(
        /* ST1: end_is_hard and the accepted offer (its window) bind the planner, so they are input. */
        `SELECT a.driver_id, a.response, a.requested_start, a.estimated_end, a.end_is_hard, a.commit_offer_id, a.end_basis,
                a.second_start, a.second_end, a.end_measure,
                (SELECT o.window_start || '-' || o.window_end FROM driver_outreach o
                  WHERE o.id = a.commit_offer_id) AS accepted_window
           FROM driver_availability a WHERE a.delivery_date = ? ORDER BY a.driver_id`
      ).bind(date).all().catch(() => db.prepare(
        `SELECT driver_id, response, requested_start, estimated_end, end_is_hard
           FROM driver_availability WHERE delivery_date = ? ORDER BY driver_id`).bind(date).all())),
    drivers: quiet(db.prepare(
        `SELECT id, active, training_status, driver_tier, role FROM drivers
          WHERE practice_session_id IS NULL ORDER BY id`
      ).all()),
    trucks: quiet(db.prepare(
        /* 5.0H.12: the hash must move when the EVIDENCE moves. It read
           capacity_source only, so recording a real observation left an approved
           plan looking current when its capacity basis had changed underneath. */
        `SELECT id, driver_id, capacity_juniors, capacity_source, capacity_evidence,
                evidence_note, active FROM trucks
          WHERE practice_session_id IS NULL ORDER BY id`
      ).all()),
    routeState: quiet(db.prepare(
        `SELECT r.id, r.status, r.version, r.driver_id,
                s.id AS stop_id, s.order_id, s.stop_sequence, s.status AS stop_status
           FROM routes r LEFT JOIN route_stops s ON s.route_id = r.id
          WHERE r.route_date = ?
            AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
            AND r.practice_session_id IS NULL
          ORDER BY r.id, s.stop_sequence`
      ).bind(date).all()),
    orderPins: quiet(db.prepare(
          `SELECT order_id, kind, target_driver_id, seq_rank FROM route_order_pins
            WHERE delivery_date = ? AND removed_at IS NULL
            ORDER BY order_id, kind`
        ).bind(date).all().catch(() => db.prepare(
          `SELECT order_id, kind FROM route_order_pins
            WHERE delivery_date = ? AND removed_at IS NULL
            ORDER BY order_id, kind`).bind(date).all())),
    /* ST1: which truck a driver brings THIS day decides what fits. Appended only when chosen. */
    dayTrucks: quiet(db.prepare(
        `SELECT driver_id, truck_id FROM driver_day_truck
          WHERE delivery_date = ? AND practice_session_id IS NULL ORDER BY driver_id, truck_id`
      ).bind(date).all().catch(() => ({ results: [] }))),
    /* A leg out of a truck's position ('gps:', maps-cost-1) is not a planning input: only the rolling
       repair reads it. In the hash it made every sent day look changed each time a truck moved, which
       re-ran the automatic repair, which bought the truck's road again. No such rows existed before
       0119, so every hash already stored is unchanged. */
    legs: quiet(db.prepare(
        `SELECT origin_key, dest_key, departure_bucket, duration_seconds, distance_meters, status
           FROM travel_matrix_cache
          WHERE origin_key NOT LIKE 'gps:%'
          ORDER BY origin_key, dest_key, departure_bucket`
      ).all().catch(() => ({ results: [] }))),
    pins: quiet(db.prepare(
        `SELECT address_key, status, latitude, longitude, place_id, confidence, invalidated_at
           FROM geocode_cache ORDER BY address_key, created_at`
      ).all().catch(() => ({ results: [] }))),
    /* SAT-CREW: the owner's crew and barn deadline for the day are planner input. */
    crew: quiet(db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`)
      .bind('crew_intent:' + date).first().catch(() => null)),
    /* no-idle-1 (0119): what each order's customer ASKED for is planner input (time-windows.mjs attachTimeWindows).
       Appended only when present, so a day nobody recorded one for hashes exactly as before. */
    asked: quiet(db.prepare(
        `SELECT w.order_id, w.window_text, w.firmness, w.recorded_at FROM order_time_windows w
           JOIN orders o ON o.id = w.order_id
          WHERE w.kind = 'ASKED' AND COALESCE(o.planned_date, o.requested_date) = ?
          ORDER BY w.order_id, w.recorded_at, w.created_at, w.rowid`).bind(date).all().catch(() => ({ results: [] }))),
    /* A TOLD window the Operator RECORDED (a call, a hand-sent text) is an Operator act, so it stales an open plan.
       The day-before / update texts themselves (customer_message_snapshots) and a driver's early-arrival answer are
       NOT hashed: they happen after the day is sent, and hashing them would make every sent day look changed the
       moment its texts go out (sentDayHasChanged -> an automatic repair nobody asked for). A replan reads them. */
    told: quiet(db.prepare(
        `SELECT order_id, window_text AS a, delivery_date AS b, recorded_at AS at FROM order_time_windows
          WHERE kind = 'TOLD' AND delivery_date = ? ORDER BY order_id, recorded_at, rowid`).bind(date).all().catch(() => ({ results: [] })))
  };
  const stdP = quiet(getActiveStandards(db));
  /* WOOD (wood-type-1): the day's wood and any order's own wood are planner input. Read apart from
     the order SELECT above, whose column list the authority contract pins to the 0018 trigger. */
  const woodP = quiet(woodContext(db));
  const woodOrdersP = quiet(db.prepare(
    `SELECT id, wood_type FROM orders
      WHERE wood_type IS NOT NULL AND order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
        AND archived_at IS NULL AND pre_cutover = 0 AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND COALESCE(planned_date, requested_date) = ?
      ORDER BY id`).bind(date).all().catch(() => ({ results: [] })));

  /* EXACTLY THE FIELDS THE PLANNER READS, AND NOTHING THAT MERELY TICKED.

     This used to include order_status and updated_at. Both change on an
     acknowledgment — which changes NOTHING a plan depends on, since NEW,
     ACKNOWLEDGED and ASSIGNED are planned identically — so acknowledging an
     order staled every open plan for no reason. Membership in this filtered
     list carries the openness; the fields below are the ones the optimizer
     and pricing actually consume (time_window and time_commitment included:
     adapter.mjs reads both); requested_date joined because it decides which
     day wants the order. The 0017 trigger WHEN clauses watch this exact set,
     and tests/backend/authority-scope keeps the two lists honest. */
  /* SELECTED-DATE ORDERS (0018). Membership = open + PRODUCTION + effective
     date (planned_date, else requested_date) equal to THIS date — an order for
     Saturday is Saturday's input and nobody else's, and an order with no
     effective date is DATE NEEDED and belongs to no plan. expected_home is in
     the field list because buildOptInput() reads it (presenceRequired) — its
     omission was 5.0H.8 audit finding 1, a reproducible stale-plan hole. The
     items line makes mixed packages part of the content. A mechanical test
     (authority-contract) diffs these columns against the 0018 trigger WHEN
     fields, so the two lists cannot drift silently. */
  const { results: orders = [] } = await pre.orders;
  for (const o of orders) {
    parts.push('o:' + o.id + '|' +
      (o.address || '') + '|' + (o.package || '') + '|' + (o.service || '') + '|' +
      (o.amount_override_cents ?? '') + '|' + (o.custom_pieces ?? '') + '|' +
      (o.time_window || '') + '|' + (o.time_commitment || '') + '|' +
      (o.expected_home || '') + '|' + (o.items || ''));
  }

  const { results: avail = [] } = await pre.avail;
  for (const a of avail) {
    /* A "must be done by" tick and an accepted work offer bind the planner (ST1), so ticking one, or
       accepting an offer, makes the plan and the staffing answer stale. Appended only when present,
       so a row with neither hashes exactly as it always did and no open plan is invalidated by this. */
    const binds = (Number(a.end_is_hard) ? '|hard' : '') +
      (String(a.end_basis || '') === 'STATED' && a.estimated_end ? '|stated' : '') +
      (a.commit_offer_id ? '|offer:' + a.commit_offer_id + '@' + (a.accepted_window || '') : '') +
      /* A second window plans a second part of the day (0107): present only when there is one. */
      (a.second_start ? '|second:' + a.second_start + '-' + (a.second_end || '') : '') +
      /* day-recovery-1: an end measured BACK AT THE BARN plans differently; the default (last delivery) hashes as before. */
      (String(a.end_measure || '').toUpperCase() === 'BACK_AT_BARN' ? '|barn-end' : '');
    parts.push('a:' + a.driver_id + '|' + (a.response || '') + '|' +
      (a.requested_start || '') + '|' + (a.estimated_end || '') + binds);
  }

  /* no-idle-1: the newest ask per order, and every TOLD window the Operator recorded for the day. */
  {
    const last = new Map();
    for (const w of ((await pre.asked).results || [])) last.set(w.order_id, w);
    for (const w of last.values()) parts.push('ask:' + w.order_id + '|' + (w.window_text || '') + '|' + (w.firmness || ''));
    for (const t of ((await pre.told).results || [])) parts.push('told:' + (t.order_id || '') + '|' + (t.a ?? '') + '|' + (t.b ?? '') + '|' + (t.at || ''));
  }

  const { results: drivers = [] } = await pre.drivers;
  for (const d of drivers) {
    parts.push('d:' + d.id + '|' + d.active + '|' + (d.training_status || '') + '|' +
      (d.driver_tier ?? '') + '|' + (d.role || ''));
  }

  const { results: trucks = [] } = await pre.trucks;
  for (const t of trucks) {
    parts.push('t:' + t.id + '|' + (t.driver_id || '') + '|' + t.capacity_juniors + '|' +
      (t.capacity_source || '') + '|' + (t.capacity_evidence || '') + '|' +
      (t.evidence_note || '') + '|' + t.active);
  }

  const { results: dayTrucks = [] } = await pre.dayTrucks;
  for (const t of dayTrucks) parts.push('dt:' + t.driver_id + '|' + (t.truck_id || ''));

  const std = await stdP;
  parts.push('std:' + std.rev);
  /* Appended only when a wood is set somewhere, so a database that never set one hashes as before. */
  const woodPart = hashPartForDay(await woodP, date);
  if (woodPart) parts.push(woodPart);
  for (const w of ((await woodOrdersP).results || [])) parts.push('w:' + w.id + '|' + w.wood_type);

  /* The same-day route and stop state. A stop somebody completed while the plan
     sat on screen changes what a commit is allowed to do to it. */
  const { results: routeState = [] } = await pre.routeState;
  for (const r of routeState) {
    parts.push('r:' + r.id + '|' + r.status + '|' + r.version + '|' + (r.driver_id || '') + '|' +
      (r.stop_id || '') + '|' + (r.order_id || '') + '|' + (r.stop_sequence ?? '') + '|' +
      (r.stop_status || ''));
  }

  /* THE OWNER'S ROUTE-ORDER DECISIONS ARE PLANNER INPUT (5.0H.79F).

     A "this customer first" pin changes the plan, so it has to change this hash — the
     plan id is derived from it, and without this a pin set AFTER approval would
     leave the day reading as approved while the route Lyle now wants is not
     the route the driver holds.

     Added only when a pin exists, so a day nobody has pinned hashes exactly as
     it did before and no open plan is invalidated by this release. A database
     that has not run migration 0063 simply has no pins. */
  try {
    const { results: orderPins = [] } = await pre.orderPins;
    /* Which driver a pin names, and its place in his sequence, are the pin (ST1): moving a pin from
       Lowell to Conrad is a different plan. Appended only when set, so FIRST pins hash as before. */
    for (const p of orderPins) {
      parts.push('pin:' + p.order_id + '|' + (p.kind || '') +
        (p.target_driver_id ? '|to:' + p.target_driver_id : '') +
        (p.seq_rank !== null && p.seq_rank !== undefined ? '|rank:' + p.seq_rank : ''));
    }
  } catch { /* no pin table yet: no pins */ }

  /* THE OPERATOR'S SPLITS ACROSS DRIVERS ARE PLANNER INPUT (split-order-1). Appended only when one exists, so a day
     nobody split hashes exactly as before. */
  try {
    const { results: splitRows = [] } = await db.prepare(
      `SELECT order_id, part_key, part_count, driver_id, items_json, collects FROM order_split_parts
        WHERE delivery_date = ? AND merged_at IS NULL ORDER BY order_id, part_key`).bind(date).all();
    for (const r of splitRows) {
      parts.push('split:' + r.order_id + '|' + r.part_key + '/' + r.part_count + '|' + r.driver_id + '|' + r.items_json + '|' + r.collects);
    }
  } catch { /* no split table yet (0117 pending): no splits */ }

  /* TRAVEL AND LOCATION DATA, BY CONTENT — NOT BY ROW COUNT.

     This was `COUNT(*) FROM travel_matrix_cache`, which is not a revision. Edit
     a leg in place and the count is identical; invalidate one and add one and
     the count is identical again. A plan built on ten-minute legs would then
     commit unchanged after somebody corrected them to twenty-five, and the
     driver's day would silently not fit.

     The values themselves go into the hash, so any change to what the plan was
     computed from changes the hash. Same for geocodes: a corrected pin moves the
     stop, and a plan built on the old one is stale. */
  const { results: legs = [] } = await pre.legs;
  for (const l of legs) {
    parts.push('tm:' + l.origin_key + '>' + l.dest_key + '@' + l.departure_bucket +
      '=' + l.duration_seconds + '/' + (l.distance_meters ?? '') + '/' + l.status);
  }

  const { results: pins = [] } = await pre.pins;
  for (const g of pins) {
    parts.push('geo:' + g.address_key + '=' + g.status + '/' + (g.latitude ?? '') + ',' +
      (g.longitude ?? '') + '/' + (g.place_id || '') + '/' + (g.confidence || '') +
      '/' + (g.invalidated_at ? 'X' : '-'));
  }

  /* THE OWNER'S CREW (SAT-CREW). Selecting all committed drivers, leaving one out or setting OWNER OUT
     BY changes the plan, so an open plan built before it is stale. Appended only when an intent is
     stored (the default deletes the row), so every other day hashes exactly as before. */
  const crewRow = await pre.crew;
  if (crewRow && crewRow.value_json) parts.push('crew:' + crewRow.value_json);

  parts.push('date:' + date);

  return sha256Hex(parts.join('\n'));
}

/* THE PLAN THE SERVER OFFERED, AS A SINGLE STRING.

   Without this, POST accepted whatever assignments the client sent as long as
   the input hash matched — so a client could drop one house from the plan and
   the server would happily call the result a whole-day approval. The customer
   would never be told, because from HSF's point of view nothing went wrong.

   Order matters: a reordered plan is a different driving order and therefore a
   different plan. Manual reordering goes through the stop-reorder endpoint,
   which bumps the route and produces a new plan_id on the next GET. */
export function assignmentsFingerprint(assignments) {
  return (assignments || [])
    .map((a) => String(a.driver_id || '') + ':' +
      (a.stops || []).map((s) => String(s.order_id || '')).join(','))
    .join('|');
}

/* Orders that are ALREADY COMMITTED TO THIS DATE — the ones a whole-day
   approval must not quietly drop.

   The first version of this returned every open order regardless of date, on
   the reasoning that the planner considers them all. That was wrong in a way
   that would have blocked real work: HSF carries orders for future Saturdays at
   all times, and demanding that every one of them appear in Tuesday's approval
   makes approval impossible. It also broke six test suites, which is how it was
   caught.

   What actually needs protecting is narrower and real: an order that is
   currently on a route for THIS date. Those are the deliveries somebody has
   already scheduled, and an approval that silently removes one is a customer
   who never gets told. Orders not yet scheduled are the planner's business, and
   the plan fingerprint already ensures the approved plan is the offered one. */
export async function eligibleOrderIds(db, date) {
  /* Orders currently on a route for this date. */
  const { results = [] } = await db.prepare(
    `SELECT DISTINCT o.id FROM orders o
       JOIN route_stops s ON s.order_id = o.id
       JOIN routes r ON r.id = s.route_id
      WHERE r.route_date = ? AND r.status != 'CANCELED'
        AND s.status = 'PENDING'
        AND o.order_status NOT IN ('CANCELED', 'COMPLETED')
        AND COALESCE(o.data_mode, 'PRODUCTION') = COALESCE(r.data_mode, 'PRODUCTION')
      ORDER BY o.id`
  ).bind(date).all();
  const ids = new Set(results.map((r) => r.id));

  /* AND ORDERS THE LAST APPROVAL PROMISED.

     Current route state alone is not enough. Pull a stop off a route and it
     stops being "on a route for this date" — so the protection that is supposed
     to stop a scheduled delivery disappearing evaporates at exactly the moment
     somebody removes it. What was promised to a customer is what the last
     commit contained, so that is what the next approval has to account for. */
  const lastCommit = await db.prepare(
    `SELECT committed_state_json FROM plan_commits
      WHERE delivery_date = ? AND status = 'COMMITTED'
      ORDER BY created_at DESC LIMIT 1`
  ).bind(date).first();
  if (lastCommit && lastCommit.committed_state_json) {
    let state = null;
    try { state = JSON.parse(lastCommit.committed_state_json); } catch { state = null; }
    for (const r of (state && state.routes) || []) {
      for (const st of (r.stops || [])) if (st.order_id) ids.add(st.order_id);
    }
  }

  if (!ids.size) return [];

  /* Except anything since cancelled or completed — those are legitimately gone,
     and the message tells the Operator that cancelling is how you drop one.
     And except an order the go-live cutover took out of active work (pre_cutover, scripts/cutover.mjs): the
     planner never offers one (day-inputs.mjs, eligibility.mjs), so demanding it here refused the server's own
     plan for that day ("not a whole-day approval") with no way to put it on a route. Found on a Saturday gate
     (2026-10-24): the dev seed's demo day is today, the cutover cancelled its route, and every approval for
     today was refused over the two pre-cutover demo orders. */
  /* AND EXCEPT AN ORDER DEFERRED OFF THIS DAY (planner-fit-1, production Sat 2026-10-24 night). POST /defer moves
     planned_date and records the deferral (deferred_from_date = this day), and takes the stop off the route; but the
     last commit still listed the order, so it stayed "promised" here and every APPROVE_ALL of the day was refused
     ("2 order(s) for 2026-10-25 are not in it") for customers the owner had deliberately moved to Monday. A
     deferral is the explicit, audited way an order leaves a day, so an order whose deferral FROM this day is
     recorded and whose date is now another day leaves the whole-day check. An order merely edited to another
     date with no deferral is still held, as before. */
  const list = [...ids];
  const live = (await selectIn(db, (q) =>
    `SELECT id, deferred_from_date, COALESCE(planned_date, requested_date) AS on_date FROM orders
      WHERE id IN (${q})
        AND order_status NOT IN ('CANCELED', 'COMPLETED')
        AND COALESCE(pre_cutover, 0) = 0`, list))
    .filter((r) => !(r.deferred_from_date === date && r.on_date && r.on_date !== date));
  /* AND EXCEPT AN ORDER MOVED OFF THIS DAY WITH ITS STOP CLOSED (live-dispatch-1, Aubrey 11/7). POST /orders/:id/move
     now takes the stop it leaves behind off this day in the same batch (moved-stop.mjs: removed with a tombstone, or
     kept closed as MOVED). An order whose date is now another day and whose stop here was taken off that way is not
     promised here any more, or the old day could never be approved again. */
  const movedOff = new Set();
  {
    const away = live.filter((r) => r.on_date && r.on_date !== date).map((r) => r.id);
    if (away.length) {
      const tomb = await selectIn(db, (q) =>
        `SELECT DISTINCT t.order_id FROM route_stop_tombstones t JOIN routes r ON r.id = t.route_id
          WHERE r.route_date = ? AND t.order_id IN (${q})`, away, [date]).catch(() => []);
      const kept = await selectIn(db, (q) =>
        `SELECT DISTINCT s.order_id FROM route_stops s JOIN routes r ON r.id = s.route_id
          WHERE r.route_date = ? AND s.door_outcome = 'MOVED' AND s.order_id IN (${q})`, away, [date]).catch(() => []);
      for (const r of [...tomb, ...kept]) movedOff.add(r.order_id);
    }
  }
  /* AND EXCEPT A DELIVERY HELD FOR A DRIVER (day-recovery-1, Hinkle on Sunday 11/8). A held stop is still owed today and is
     shown first on TODAY as "Needs a driver" (held-stops.mjs); it blocks the close-out, not the rest of the day's approval.
     A plan that DOES carry it is fine too: that is how it gets a driver. */
  const held = await activeHeldOrderIds(db, date).catch(() => new Set());
  for (const id of held) movedOff.add(id);
  const stillPromised = live.filter((r) => !movedOff.has(r.id));
  live.length = 0; live.push(...stillPromised);
  live.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return live.map((r) => r.id);
}

/* ---------------------------------------------------------------------------
   STOPS CLOSED AT THE DOOR STAY WHERE THEY ARE (live-dispatch-1, production Sat 2026-11-07)
   ---------------------------------------------------------------------------
   Dan canceled at the door after Bowman had tapped PARKED, and the Operator set his order CANCELED. From then on no
   whole-day approval could land: a plan that carried Dan was refused (CANCELED_ORDER), and every plan that did not
   carry him tried to DELETE his stop, which 0029's trigger refuses for a stop with work on it (COMMIT_FAILED). Two
   same-day orders never reached a phone.

   A closed stop (CANCELED, and worked on or given a door outcome: worked.mjs isClosedAtDoor) is part of the day's
   history, like a delivered one. Every approval takes it OUT of the plan it judges and writes (whatever the plan
   says about it), keeps the row exactly as it is, never deletes it, and never blocks on it. */
export async function closedAtDoorOn(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT s.id AS stop_id, s.order_id, s.route_id, r.driver_id, o.customer_name, s.door_outcome
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       LEFT JOIN orders o ON o.id = s.order_id
      WHERE r.route_date = ? AND r.status != 'CANCELED' AND ${closedAtDoorSql('s')}`
  ).bind(date).all().catch(() => ({ results: [] }));
  const byOrder = new Map();
  /* A STOP CLOSED BECAUSE ITS DRIVER WAS OUT (day-recovery-1, door_outcome DRIVER_OUT) is kept as it is, like any closed
     stop, but its ORDER is still a delivery to make today (moved to another driver, or held for one): it is not taken out
     of the plans that carry it. */
  for (const r of results) if (String(r.door_outcome || '').toUpperCase() !== 'DRIVER_OUT') byOrder.set(String(r.order_id), r);
  return { byOrder, stopIds: new Set(results.map((r) => r.stop_id)) };
}

/* The plan without its closed stops, and which ones it carried. Never mutates the caller's plan. */
export function withoutClosedStops(assignments, closed) {
  const dropped = [];
  if (!closed || !closed.byOrder || !closed.byOrder.size || !Array.isArray(assignments)) return { assignments, dropped };
  const out = assignments.map((a) => {
    const stops = (a.stops || []).filter((st) => {
      const hit = closed.byOrder.get(String((st && st.order_id) || '').trim());
      if (hit) dropped.push({ order_id: hit.order_id, customer_name: hit.customer_name || null, driver_id: a.driver_id, door_outcome: hit.door_outcome || null });
      return !hit;
    });
    return stops.length === (a.stops || []).length ? a : { ...a, stops };
  });
  return { assignments: out, dropped };
}

/* ---------------------------------------------------------------------------
   PREFLIGHT — decide the whole final state, and refuse before writing
   --------------------------------------------------------------------------- */
export async function preflight(db, { date, assignments, manual = false }) {
  const problems = [];
  const warnings = [];

  /* A STOP CLOSED AT THE DOOR is history, not a delivery to plan (live-dispatch-1): out of the plan before any check,
     said once as a warning, never a refusal. */
  const closedDay = await closedAtDoorOn(db, date);
  {
    const cut = withoutClosedStops(assignments, closedDay);
    assignments = cut.assignments;
    for (const d of cut.dropped) {
      warnings.push({ kind: 'KEPT_CLOSED_AT_DOOR', order_id: d.order_id, customer_name: d.customer_name,
        what: (d.customer_name || 'A customer') + (d.door_outcome === 'MOVED' ? ' moved to another day after a driver had started on it.'
          : ' was closed at the door.') + ' The stop stays on the route as it is.' });
    }
  }

  if (!Array.isArray(assignments) || !assignments.length) {
    problems.push({ kind: 'EMPTY_PLAN', what: 'The plan has no assignments.' });
    return { ok: false, problems, warnings };
  }

  /* Every order exactly once, across the whole day. A duplicate here is two
     drivers turning up at one house. */
  const seen = new Map();
  for (const a of assignments) {
    for (const st of (a.stops || [])) {
      const id = String(st.order_id || '').trim();
      if (!id) { problems.push({ kind: 'MISSING_ORDER_ID', what: 'A stop has no order id.' }); continue; }
      seen.set(id, (seen.get(id) || 0) + 1);
    }
  }
  /* ONE ORDER, SEVERAL TRIPS (order-split-trips-1). An order may appear more than once only as the
     portions of a split order — every appearance a different portion, all of them on ONE driver, and
     exactly as many as the plan said. Anything else is still two deliveries of one order. */
  const visitsOf = new Map();
  for (const a of assignments) {
    for (const st of (a.stops || [])) {
      const id = String(st.order_id || '').trim();
      if (!id) continue;
      if (!visitsOf.has(id)) visitsOf.set(id, []);
      visitsOf.get(id).push({ driver_id: String(a.driver_id || '').trim(), visit: st.visit || null });
    }
  }
  /* AN ORDER THE OPERATOR SPLIT ACROSS DRIVERS (split-order-1) is read from HIS decision in the database, never from
     the plan: every part on the driver he named, each part once, all of them. Anything else is refused by name. */
  const pfSplits = await liveSplits(db, date, [...seen.keys()]);
  const splitLines = new Map();
  if (pfSplits.size) {
    for (const r of await selectIn(db, (q) => `SELECT order_id, package, quantity, custom_pieces FROM order_items
        WHERE order_id IN (${q}) ORDER BY order_id, seq`, [...pfSplits.keys()])) {
      if (!splitLines.has(r.order_id)) splitLines.set(r.order_id, []);
      splitLines.get(r.order_id).push(r);
    }
  }
  for (const [id, sp] of pfSplits) {
    const list = visitsOf.get(id) || [];
    for (const x of list) if (x.visit) x.visit.split = true;
    if (!splitMatchesOrder(sp, splitLines.get(id) || [])) {
      problems.push({ kind: 'SPLIT_NO_LONGER_ADDS_UP', order_id: id,
        what: 'This order changed after it was split between ' + sp.parts.map((p) => firstNameOf(p.driver_name) || 'a driver').join(' and ') +
          ', so the parts no longer add up to it.',
        action: 'Change the split on the order, or merge it back into one.' });
      continue;
    }
    const byKey = new Map(list.filter((x) => x.visit).map((x) => [Number(x.visit.key), x]));
    const intact = list.length === sp.count && byKey.size === sp.count &&
      sp.parts.every((p) => byKey.has(p.key) && byKey.get(p.key).driver_id === String(p.driver_id));
    if (intact) continue;
    const named = sp.parts.map((p) => firstNameOf(p.driver_name) || 'a driver');
    const missing = sp.parts.filter((p) => !byKey.has(p.key) || byKey.get(p.key).driver_id !== String(p.driver_id));
    const asOne = list.length && !list.some((x) => x.visit);
    problems.push({ kind: asOne ? 'SPLIT_NOT_IN_PLAN' : 'ORDER_SPLIT_CHANGED',
      order_id: id,
      what: 'This order is split between ' + named.join(' and ') + ', and this plan ' +
        (asOne ? 'has it as one delivery.'
          : 'does not have ' + (missing.length ? missing.map((p) => firstNameOf(p.driver_name) || 'a driver').join(' and ') + '’s part on ' +
            (missing.length === 1 ? 'his' : 'their') + ' route.' : 'every part where the split puts it.')),
      action: missing.some((p) => !byKey.has(p.key))
        ? 'Check that every driver in the split is driving this day, then open ROUTES again. Or merge the order back into one.'
        : 'Open ROUTES again for a fresh plan, or merge the order back into one.' });
  }
  for (const [id, n] of seen) {
    if (n <= 1) continue;
    if (pfSplits.has(id)) continue;
    const list = visitsOf.get(id) || [];
    const drivers = new Set(list.map((x) => x.driver_id));
    const keys = new Set(list.map((x) => x.visit && Number(x.visit.key)));
    const wellFormed = list.every((x) => x.visit && Number(x.visit.count) === n) && keys.size === n;
    if (drivers.size > 1) {
      problems.push({ kind: 'ORDER_SPLIT_ACROSS_DRIVERS', order_id: id,
        what: 'That order is on ' + drivers.size + ' drivers in this plan. One order is delivered by one ' +
          'worker: every trip of it goes with the same driver.',
        action: 'Re-plan, or move every trip of this order to one driver.' });
    } else if (!wellFormed) {
      problems.push({ kind: 'DUPLICATE_ORDER', order_id: id,
        what: 'That order appears ' + n + ' times in this plan. One delivery cannot go to two drivers.' });
    }
  }

  const ids = [...seen.keys()];
  if (!ids.length) {
    problems.push({ kind: 'EMPTY_PLAN', what: 'The plan has no stops.' });
    return { ok: false, problems, warnings };
  }

  const orders = await selectIn(db, (q) =>
    `SELECT id, customer_name, address, order_status, data_mode,
            package, custom_pieces, service, time_commitment, time_window, distance_state,
            pricing_treatment, canonical_key, amount_override_cents, amount_override_reason,
            preferred_driver_id, address_status, address_checked_for, address_provider, address_reasons_json,
            address_suggested
       FROM orders WHERE id IN (${q})`, ids);
  const byId = new Map(orders.map((o) => [o.id, o]));

  /* Which of these were already delivered ON THIS DATE. Keeping such a stop in
     a re-approved plan is correct and required; adding one that was delivered
     somewhere else is a redelivery. */
  const completedHere = new Set();
  for (let i = 0; i < ids.length; i += 80) {
    const slice = ids.slice(i, i + 80);
    const q = slice.map(() => '?').join(',');
    const { results: doneRows = [] } = await db.prepare(
      `SELECT s.order_id FROM route_stops s
         JOIN routes r ON r.id = s.route_id
        WHERE r.route_date = ? AND s.status = 'COMPLETE'
          AND s.order_id IN (${q})`
    ).bind(date, ...slice).all();
    for (const r of doneRows) completedHere.add(r.order_id);
  }

  for (const id of ids) {
    const o = byId.get(id);
    if (!o) {
      problems.push({ kind: 'UNKNOWN_ORDER', order_id: id,
        what: 'That order does not exist. The plan was built from something that has since been removed.' });
      continue;
    }
    if (o.order_status === 'CANCELED') {
      problems.push({ kind: 'CANCELED_ORDER', order_id: id, customer_name: o.customer_name,
        what: o.customer_name + ' cancelled. Re-plan without them.' });
    }
    /* A DELIVERED ORDER IS NOT A NEW JOB — BUT RE-APPROVAL IS NOT REDELIVERY.

       Preflight refused CANCELED orders and said nothing about COMPLETED ones,
       so a customer who had already had their firewood could be put back on a
       route and delivered a second time.

       The distinction matters, and the first version of this check got it
       wrong: re-approving a Saturday that already contains a delivered stop is
       completely normal — the PROTECTED_WORK rule below actually REQUIRES that
       stop to stay in the plan. What is not normal is adding a completed order
       to a day it was never delivered on. So the refusal is scoped to exactly
       that: delivered, and not already delivered here. */
    if (o.order_status === 'COMPLETED' && !completedHere.has(id)) {
      problems.push({ kind: 'COMPLETED_ORDER', order_id: id, customer_name: o.customer_name,
        what: o.customer_name + ' has already been delivered. Putting them back ' +
          'on a route would send a driver to deliver the same order twice.',
        action: 'Re-plan without them. If they ordered again, that is a new order.' });
    }
    if (!String(o.address || '').trim()) {
      /* Not a hard failure — the owner is allowed to send a driver to an
         address they will phone through — but it must be a deliberate choice
         rather than something that slid past. */
      warnings.push({ kind: 'NO_ADDRESS', order_id: id, customer_name: o.customer_name,
        what: o.customer_name + ' has no address on file.' });
    }
  }

  /* Drivers: on the roster, active, and they said yes. */
  const driverIds = assignments.map((a) => String(a.driver_id || '').trim()).filter(Boolean);
  if (driverIds.length !== assignments.length) {
    problems.push({ kind: 'MISSING_DRIVER_ID', what: 'An assignment has no driver.' });
  }
  if (driverIds.length) {
    const drv = await selectIn(db, (q) =>
      `SELECT id, display_name, active, training_status FROM drivers
        WHERE id IN (${q})`, driverIds);
    const dById = new Map(drv.map((d) => [d.id, d]));
    const { results: yes = [] } = await db.prepare(
      `SELECT driver_id, response FROM driver_availability WHERE delivery_date = ?`
    ).bind(date).all();
    const answer = new Map(yes.map((a) => [a.driver_id, a.response]));
    const firstRoutes = await firstRouteDriverIds(db, driverIds, date);

    /* Deliberate, attributed overrides — never inferred. */
    const { results: confirmed = [] } = await db.prepare(
      `SELECT driver_id, confirmed_by, reason, confirmed_at
         FROM driver_working_confirmations
        WHERE delivery_date = ? AND data_mode = 'PRODUCTION'`
    ).bind(date).all().catch(() => ({ results: [] }));
    const confirmations = new Map(confirmed.map((c) => [c.driver_id, c]));

    for (const id of driverIds) {
      const d = dById.get(id);
      if (!d) {
        problems.push({ kind: 'UNKNOWN_DRIVER', driver_id: id,
          what: 'That driver is not on the roster.' });
        continue;
      }
      if (!d.active) {
        problems.push({ kind: 'INACTIVE_DRIVER', driver_id: id, driver_name: d.display_name,
          what: d.display_name + ' is not an active driver.' });
      }
      if (answer.get(id) !== 'YES') {
        /* PLACING A STOP ON SOMEBODY IS NOT THEM AGREEING TO WORK.

           5.0H.4 downgraded this to a warning whenever the plan came from manual
           arrangement, reasoning that the Operator had "evidently decided". That
           inference is wrong and the cost of it lands on a teenager: a route
           goes out to somebody who never said yes, and nobody finds out until
           Saturday morning.

           A recorded YES is required. If the Operator genuinely knows the driver
           is working — they said so in person, or by phone — that is a separate,
           deliberate, attributed record, not something inferred from a drag. */
        const override = confirmations.get(id);
        if (override) {
          warnings.push({ kind: 'DRIVER_CONFIRMED_BY_OPERATOR', driver_id: id,
            driver_name: d.display_name,
            what: d.display_name + ' has not answered in the app, but ' + override.confirmed_by +
              ' confirmed they are working (' + override.reason + ').' });
        } else {
          problems.push({ kind: 'DRIVER_HAS_NOT_ACCEPTED', driver_id: id, driver_name: d.display_name,
            what: d.display_name + ' has not said they are available for ' + date + '. ' +
              (manual
                ? 'Putting a stop on somebody is not the same as them agreeing to work. ' +
                  'Record their answer, or use CONFIRM DRIVER IS WORKING if you know for certain.'
                : 'Record their answer first.') });
        }
      }
      /* TRAINING NEVER BLOCKS A DAY (owner 2026-10-17). A driver on his first routes is said, so Lyle
         knows to ride along, and the approval goes ahead. training_status is not read here at all. */
      if (firstRoutes.has(String(id))) {
        warnings.push({ kind: 'DRIVER_FIRST_ROUTES', driver_id: id, driver_name: d.display_name,
          what: d.display_name + ' \u2014 ' + RIDE_ALONG_WORDS + '.' });
      }
    }
  }

  /* A PROMISE THE ROUTE CANNOT KEEP IS SAID AT APPROVAL TOO (5.0H.19).

     The assignment board checks commitments and refuses to call the day
     approvable. That is a screen. Approval is the thing that actually sends a
     day to a driver and a promise to a customer, and it was not checking at
     all — so a day approved through any other path, or from a screen drawn
     before the last change, went out with a promise nobody could keep.

     A WARNING, not a refusal. The Operator may know something the model does
     not — a customer who said "before 11 but call me" — and blocking the whole
     Saturday over a nominal arrival estimate with no map in it would be the
     system overruling the person on worse information. It is stated, by name,
     with the time, so nobody can say they were not told. */
  const pfStd = await getActiveStandards(db);
  /* The owner's barn (planner-fit-1): the same two numbers the planner used. */
  const pfAssumptions = defaultAssumptions(assumptionOverrides(await readBarnSettings(db)));
  const pfTrucks = await trucksByDriver(db, { date });
  /* What each driver COULD bring, so a refusal can name the actual choice
     rather than telling somebody to go and look it up. */
  const pfAllTrucks = await allTrucksByDriver(db, {});
  const { results: pfDrvRows = [] } = await db.prepare(
    `SELECT id, display_name FROM drivers`).all();
  const drvName = new Map(pfDrvRows.map((d) => [d.id, d.display_name]));
  const pfItems = new Map();
  for (let i = 0; i < ids.length; i += 80) {
    const slice = ids.slice(i, i + 80);
    const q = slice.map(() => '?').join(',');
    const { results: rows = [] } = await db.prepare(
      `SELECT order_id, package, quantity, custom_pieces FROM order_items
        WHERE order_id IN (${q}) ORDER BY order_id, seq`
    ).bind(...slice).all();
    for (const r of rows) {
      if (!pfItems.has(r.order_id)) pfItems.set(r.order_id, []);
      pfItems.get(r.order_id).push(r);
    }
  }
  /* Each order measured in its own wood (wood-type-1), as the planner and the pagett measure it. */
  const pfWood = await woodContext(db);
  /* loading-clarity-1: a Senior delivery is 1.033 Juniors here too (orderJuniorEquivalent), as the solver planned it. */
  const pfJe = (o) => orderJuniorEquivalent(o, forWood(pfStd, pfWood.of(o)), pfItems.get(o.id));
  const pfMinutes = (o) => {
    const lines = pfItems.get(o.id);
    return (lines && lines.length
      ? serviceMinutesForItems(lines.map((i) => ({
          package: i.package, quantity: i.quantity, custom_pieces: i.custom_pieces })),
          o.service, pfAssumptions, pfStd)
      : serviceMinutesFor(o.package, o.service, pfAssumptions)) || 0;
  };

  for (const a of assignments) {
    /* One entry per STOP (a split order has one per trip), and the orders once each. */
    const mineStops = (a.stops || [])
      .map((st) => ({ o: byId.get(String(st.order_id).trim()), visit: st.visit || null }))
      .filter((x) => x.o);
    const mine = [...new Map(mineStops.map((x) => [x.o.id, x.o])).values()];
    if (!mine.length) continue;
    /* AN ADDRESS THAT NEEDS A LOOK IS NAMED AT THE SEND (address-truth-1, 2026-10-23: Conrad's map went to the wrong
       town). Never a block: the day goes out, and these stops are named so nobody sends them without knowing. Also an
       address the map was asked about and could not answer. An order never checked at all (older than the check) is
       left to the backfill rather than named on every approval. */
    const addrNow = (o) => String(o.address_checked_for || '') === String(o.address || '').trim() ? o.address_status : null;
    const looks = mine.filter((o) => addrNow(o) === 'NEEDS_LOOK');
    if (looks.length) {
      warnings.push({ kind: 'ADDRESS_NEEDS_LOOK', driver_id: a.driver_id, order_ids: looks.map((o) => o.id),
        customer_names: looks.map((o) => o.customer_name),
        what: 'Check ' + (looks.length === 1 ? 'this address' : 'these addresses') + ' before the driver goes: ' +
          looks.map((o) => (o.customer_name || 'a customer') + ' (' + addressReasonWords(o) + ')').join('; ') + '.',
        why: 'Nothing is blocked. The driver\u2019s map could go to the wrong place.' });
    }
    const unverified = mine.filter((o) => addrNow(o) === 'NOT_CHECKED' && o.address_provider && o.address_provider !== 'NONE');
    if (unverified.length) {
      warnings.push({ kind: 'ADDRESS_NOT_VERIFIED', driver_id: a.driver_id, order_ids: unverified.map((o) => o.id),
        customer_names: unverified.map((o) => o.customer_name),
        what: 'Not checked on the map (it did not answer): ' + unverified.map((o) => o.customer_name || 'a customer').join(', ') + '.',
        why: 'Nothing is blocked. Read these addresses yourself.' });
    }

    const stopKey = (x) => (x.visit ? x.o.id + '#v' + Number(x.visit.key) : x.o.id);
    const orderOfKey = new Map(mineStops.map((x) => [stopKey(x), x.o]));
    const truck = pfTrucks.get(String(a.driver_id || '').trim()) || null;

    /* NO RESOLVED TRUCK, NO APPROVAL (5.0H.56 continuation, Item 2).

       `trucksByDriver` returns nothing for a driver who has several trucks and
       no choice recorded for this day — that is the whole point of it, and
       everything upstream is built to fail closed rather than pick one. This is
       the last gate before drivers are dispatched, and it was the one place
       where an unresolved truck did not stop anything: `capacityOf(null)` is
       null, and `packLoads` with a null capacity does not refuse.

       Approving here would send a driver a route planned against no truck at
       all. Refused by name, with the question that answers it. */
    if (!truck) {
      const who = drvName.get(String(a.driver_id || '').trim()) || a.driver_id;
      const opts = (pfAllTrucks.get(String(a.driver_id || '').trim()) || []);
      problems.push({
        kind: opts.length > 1 ? 'TRUCK_NOT_CHOSEN' : 'NO_TRUCK_FOR_DRIVER',
        driver_id: a.driver_id,
        customer_name: null,
        what: opts.length > 1
          ? who + ' has ' + opts.length + ' trucks and nobody has said which one is ' +
            'coming on ' + date + '. The route was planned against no truck at all.'
          : who + ' has ' + (mine.length === 1 ? '1 customer' : mine.length + ' customers') +
            ' on this day and no truck on file. There is nothing to load.',
        action: opts.length > 1
          ? 'Pick the truck: ' + opts.map((t) => describeTruck(t)).join(' or ') + '.'
          : 'Add ' + who + "'s truck, or move these customers to another driver."
      });
      continue;
    }

    const pfBreak = breakIndexOf(a);
    const packed = packLoads(
      mineStops.map((x, k) => ({ ...(x.visit
        ? { id: stopKey(x), je: Number(x.visit.je) || 0,
            pieces: piecesFor({ items: x.visit.items || null }, pfStd) }
        : { id: x.o.id, je: pfJe(x.o),
            pieces: piecesFor({ items: pfItems.get(x.o.id) || null, package: x.o.package,
              custom_pieces: x.o.custom_pieces, senior_delivery: seniorDeliveryOf(x.o, pfItems.get(x.o.id)) }, pfStd) }),
        ...(k === pfBreak ? { breakBefore: true } : {}) })), capacityOf(truck));
    /* A split order's trips together carry the whole order — no more, no less. */
    for (const o of mine) {
      /* A part of an Operator split carries its own share; the split itself is checked above (split-order-1). */
      const trips = mineStops.filter((x) => x.o.id === o.id && x.visit && !x.visit.split);
      if (!trips.length) continue;
      const carried = trips.reduce((n, x) => n + (Number(x.visit.je) || 0), 0);
      if (Math.abs(carried - pfJe(o)) > 0.01) {
        problems.push({ kind: 'ORDER_SPLIT_CHANGED', order_id: o.id, customer_name: o.customer_name,
          driver_id: a.driver_id,
          what: o.customer_name + '’s trips add up to ' + (Math.round(carried * 100) / 100) +
            ' Junior-equivalents and the order is ' + (Math.round(pfJe(o) * 100) / 100) + '. The order ' +
            'changed after this plan was made.',
          action: 'Open ROUTES again for a fresh plan.' });
      }
    }

    /* A LOAD THAT CANNOT BE LOADED IS A PROBLEM, NOT A WARNING (5.0H.19).

       A single customer whose order is bigger than the whole truck is not a
       judgment call the Operator can override with local knowledge — there is
       no arrangement of the day in which that wood goes on that truck in one
       trip. Division hid it completely: ceil(total/capacity) reports a
       comfortable load count for a stop nobody can carry. Refused by name, with
       the customer, the size and the truck, so the fix is obvious. */
    for (const oversizedId of packed.oversized) {
      const o = orderOfKey.get(oversizedId) || null;
      const orderId = o ? o.id : oversizedId;
      const cap = capacityOf(truck);
      problems.push({ kind: 'ORDER_LARGER_THAN_TRUCK',
        order_id: orderId, customer_name: o ? o.customer_name : orderId,
        driver_id: a.driver_id,
        what: (o ? o.customer_name : 'That order') + ' is ' +
          (Math.round(pfJe(o || {}) * 100) / 100) + ' Junior-equivalents and that ' +
          'truck was measured at ' + cap + '. It cannot go on in one trip, ' +
          'however the day is arranged.',
        /* order-split-trips-1: HSF's own plan splits such an order into trips by one driver. This
           refusal is now reached by a hand arrangement, or a package no truck can carry at all. */
        action: 'Use HSF’s plan, which brings it in trips by the same driver, or move this customer ' +
          'to a bigger truck.' });
    }
    /* THE LAST LOAD IS COUNTED WITH 5% EXTRA, AND THAT HAS TO FIT (5.0H.81E).
       packLoads repartitions until it does, so this only survives when one
       delivery on its own cannot be counted onto the truck. The day is refused
       with who and why; nobody is asked to guess a truck size to make it pass. */
    if (packed.capacity_known && packed.countTargetFits === false && !packed.oversized.length) {
      const events = packed.barnEvents || [];
      const last = events[events.length - 1] || null;
      const who = drvName.get(String(a.driver_id || '').trim()) || a.driver_id;
      problems.push({ kind: 'COUNT_TARGET_OVER_CAPACITY',
        driver_id: a.driver_id, customer_name: null,
        what: who + '’s last load would need ' +
          (last && last.count_target_je !== null ? last.count_target_je : '?') +
          ' Junior-equivalents counted onto a truck measured at ' + capacityOf(truck) +
          '. The count includes 5% extra, and that wood has to fit too.',
        action: 'Move a customer on that load to another driver or another day.' });
    }
    /* A split order's promise is kept by its first portion; the later trips carry none
       (order-visits.mjs rule 5). Each trip is timed with its own wood. */
    const visitMinutes = (x) => (serviceMinutesForItems((x.visit.items || []).map((i) => ({
      package: i.package, quantity: i.quantity, custom_pieces: i.custom_pieces })),
      x.o.service, pfAssumptions, pfStd) || 0);
    const check = checkCommitments(
      mineStops.map((x) => ({ id: stopKey(x), customer_name: x.o.customer_name,
        service_minutes: x.visit ? visitMinutes(x) : pfMinutes(x.o),
        /* no-idle-1: the website's all-day default is flexible (an ask, on the plan), so only a hard promise refuses. */
        time_commitment: (!x.visit || x.visit.split || Number(x.visit.key) === 1) ? hardCommitmentText(x.o) : null })),
      { bandOf: (id) => packed.bands.get(id) || 1 });
    for (const c of check.conflicts) {
      const owner = orderOfKey.get(c.stop_id);
      if (owner) c.stop_id = owner.id;
    }
    for (const u of check.unknown) {
      const owner = orderOfKey.get(u.stop_id);
      if (owner) u.stop_id = owner.id;
    }
    const firstTripMinutes = new Map(mineStops.filter((x) => x.visit && Number(x.visit.key) === 1)
      .map((x) => [x.o.id, visitMinutes(x)]));
    /* A PROMISE THE PLAN CANNOT KEEP FAILS CLOSED (5.0H.20, Part 1E).

       These were warnings. Approval committed first and returned the warnings
       afterwards, and the Operator's approve button did not read them — so a
       day could be dispatched against a customer's stated commitment without
       anybody seeing that it had been. A warning nobody is shown is not a
       warning; it is a record that we knew.

       A REFUSAL, with the customer, the promise, the time the route actually
       reaches them, and what to do about it. The Operator can still send the
       day — by moving the stop, by giving it to somebody with a lighter
       morning, or by recording that the customer agreed to something else. What
       they cannot do is approve it as though it were feasible.

       The arrival estimate has no map in it and says so. That is a reason to
       state the basis on the refusal, which it does, not a reason to let a
       broken promise through silently. */
    for (const c of check.conflicts) {
      problems.push({ kind: 'TIME_COMMITMENT_CONFLICT',
        order_id: c.stop_id, customer_name: c.customer_name,
        driver_id: a.driver_id,
        what: c.customer_name + ' was promised ' + c.commitment +
          ', and this plan reaches them at about ' + c.estimated_arrival + '.',
        why: check.basis,
        action: c.fix });
    }
    /* A WINDOW THAT CONTRADICTS ITSELF IS NOT A WARNING (5.0H.58, Phase 2).

       "Not before 9 PM, not after 1 PM" cannot be kept by any route, and the
       parser's answer to it was silence — commitmentInterval returned null and
       the solver planned the customer as though they had said nothing. It then
       landed here as TIME_COMMITMENT_NOT_UNDERSTOOD, a warning nothing reads,
       and the day was approved.

       Since this pass no door writes one, so this can only be a row that
       predates the validator or arrived around it. It is refused BY NAME, and
       kept distinct from a genuine sentence a customer wrote — "when the kids
       are home" is not a contradiction, it is words, and it stays a warning. */
    /* AN ORDER WAITING ON A DISTANCE DECISION IS NOT FINALLY PLANNED
       (5.0H.58, Phase 6). Approving the day is the moment HSF commits to a
       customer, and committing before the price of reaching them is settled
       is exactly the order the whole feature exists to prevent. Refused by
       name, with the one screen that fixes it. */
    for (const o of mine) {
      /* NEVER MEASURED IS NOT LOCAL (OS1). A NULL state used to default to LOCAL here, so an
         order whose quote failed on arrival rode to Review & Send as if somebody had looked.
         plan.js measures the day's NULL orders just before this runs; one still NULL is treated
         like UNCHECKED below: said out loud on the approval, never a block, never LOCAL. */
      const ds = String(o.distance_state || 'NOT_MEASURED').toUpperCase();
      /* UNCHECKED means the map is off, which is HSF's problem and not this
         customer's — see roadFailureState in _lib/long-distance.mjs. It is
         reported on the day rather than stopping it. */
      if (ds === 'LOCAL' || ds === 'FEE_ACCEPTED' || ds === 'FEE_WAIVED' ||
          ds === 'UNCHECKED' || ds === 'NOT_MEASURED') continue;
      problems.push({ kind: 'LONG_DISTANCE_PRICE_REQUIRED',
        order_id: o.id, customer_name: o.customer_name,
        driver_id: a.driver_id,
        what: o.customer_name + ' is outside the normal delivery area and the price ' +
          'of getting there has not been settled.',
        why: 'Approving the day is when HSF commits to a customer. Committing before ' +
          'the drive is priced is how a Saturday ends up carrying a job that costs ' +
          'more than it pays.',
        action: 'Open the LONG-DISTANCE PRICE REQUIRED card on TODAY: send the ' +
          'customer the fee, or waive it with a reason.' });
    }

    /* A DELIVERY NOBODY HAS SIZED OR PRICED IS NOT READY TO SEND (Saturday hotfix, 2026-09-16).
       A custom order with no piece count reached the route at a made-up size and $0 due, and the
       Driver app shows $0 as NO PAYMENT DUE. The Saturday preflight now says so before the button;
       this is the same definition asked again at the last gate, so the screen and the send agree. */
    for (const u of await unpricedOrders(db, date, { orderIds: mine.map((o) => o.id) })) {
      problems.push({ kind: 'ORDER_NOT_PRICED',
        order_id: u.order_id, customer_name: u.customer_name, driver_id: a.driver_id,
        what: u.customer_name + ': ' + u.says,
        action: u.do_this });
    }

    /* SAID OUT LOUD, NEVER SILENTLY ASSUMED. A day planned while the map was
       off has not had a single address checked for distance, and the honest
       thing is to say so on the approval rather than let a green screen imply
       somebody looked. */
    const unchecked = mine.filter(
      (o) => String(o.distance_state || '').toUpperCase() === 'UNCHECKED' || !o.distance_state);
    const mapOff = unchecked.some((o) => o.distance_state);
    if (unchecked.length) {
      warnings.push({ kind: 'DISTANCE_NOT_CHECKED',
        driver_id: a.driver_id,
        order_ids: unchecked.map((o) => o.id),
        what: (unchecked.length === 1
          ? unchecked[0].customer_name + ' has not been checked for distance'
          : unchecked.length + ' customers have not been checked for distance') +
          (mapOff ? ' — the map is off.' : ' — nobody has measured the drive yet.'),
        why: 'Nothing is blocked by this. Nobody has looked, so do not assume ' +
          'these addresses are close to the barn.' });
    }

    for (const o of mine) {
      const w = validateDeliveryWindow(o.time_commitment,
        { service_minutes: firstTripMinutes.has(o.id) ? firstTripMinutes.get(o.id) : pfMinutes(o),
          package: o.package, service: o.service });
      if (w.ok) continue;
      problems.push({ kind: 'TIME_COMMITMENT_IMPOSSIBLE',
        order_id: o.id, customer_name: o.customer_name,
        driver_id: a.driver_id,
        what: o.customer_name + ' has a delivery time no route can keep: "' +
          (w.text || o.time_commitment) + '". ' + w.says,
        why: 'A window that closes before it opens is not a promise anyone can keep, ' +
          'and planning around it silently is how a customer gets a delivery in the ' +
          'hours they ruled out.',
        action: 'Open the order and set the two times the right way round.' });
    }
    for (const u of check.unknown) {
      warnings.push({ kind: 'TIME_COMMITMENT_NOT_UNDERSTOOD',
        order_id: u.stop_id, customer_name: u.customer_name,
        what: u.customer_name + ' has a promised time the app could not read: "' +
          u.text + '". Check it yourself.' });
    }
  }

  /* WORK ALREADY DONE IS NEVER OVERWRITTEN.

     Any existing stop for this date that the plan does not keep would be
     removed. If a driver has already started or finished it, removing it would
     delete the record of something that really happened — so the whole plan is
     refused and the Operator is told exactly which stop caused it. */
  const { results: current = [] } = await db.prepare(
    `SELECT s.id AS stop_id, s.order_id, s.status, r.id AS route_id, r.driver_id,
            o.customer_name,
            (SELECT COUNT(*) FROM completion_events e
              WHERE e.route_stop_id = s.id
                AND e.event_type NOT IN ('CANCELLATION', 'ORDER_CHANGE')) AS events
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       LEFT JOIN orders o ON o.id = s.order_id
      WHERE r.route_date = ? AND r.status != 'CANCELED'`
  ).bind(date).all();

  const keep = new Set(ids);
  for (const s of current) {
    /* Closed at the door: kept as it is by the commit, so never removed and never moved (live-dispatch-1). */
    if (closedDay.stopIds.has(s.stop_id)) continue;
    /* One shared predicate — see _lib/worked.mjs. `status != PENDING` counted a
       CANCELED stop as worked, so a customer who called off made re-planning
       the rest of the Saturday impossible. */
    const worked = isWorked(s.status, s.events);
    if (!keep.has(s.order_id) && worked) {
      problems.push({
        kind: 'PROTECTED_WORK', stop_id: s.stop_id, order_id: s.order_id,
        customer_name: s.customer_name,
        what: (s.customer_name || 'A stop') + ' has already been worked on (' + s.status +
          '). This plan would remove it, so nothing was changed. Re-plan with that stop in it.'
      });
    }
    /* Moving a worked stop to a different driver is the same problem. */
    if (keep.has(s.order_id) && worked) {
      const target = assignments.find((a) => (a.stops || []).some((x) => x.order_id === s.order_id));
      if (target && String(target.driver_id) !== String(s.driver_id)) {
        problems.push({
          kind: 'PROTECTED_WORK_MOVED', stop_id: s.stop_id, order_id: s.order_id,
          customer_name: s.customer_name,
          what: (s.customer_name || 'A stop') + ' has already been worked on and cannot be ' +
            'moved to another driver.'
        });
      }
    }
  }

  /* ROOM BEFORE THE END OF THE WINDOW (live-dispatch-1, Mr. Mullingham 11/7: planned 16 min before his 4:30 end, 4th stop,
     after a reload). Said on the approval, never a refusal: window-slack.mjs. */
  for (const a of assignments) {
    const list = (a.stops || []).map((st) => {
      const o = byId.get(String(st.order_id || '').trim()) || {};
      return { order_id: o.id || st.order_id, customer_name: o.customer_name || null, planned_arrival_min: plannedPair(st).arrive,
        load_index: st.load_index ?? null, window_text: o.time_commitment || o.time_window || null };
    });
    for (const t of tightStops(list)) {
      warnings.push({ kind: 'TIGHT_TO_WINDOW_END', order_id: t.order_id, customer_name: t.customer_name, driver_id: a.driver_id,
        room_minutes: t.room, required_minutes: t.required, what: t.what });
    }
  }

  /* A REFERRED ORDER GOES WITH THE KID WHO REFERRED IT (owner, 10/8): never silently with someone else. */
  problems.push(...await referralBlockers(db, date, { assignments, orders }));

  return { ok: problems.length === 0, problems, warnings, order_ids: ids };
}

/* ---------------------------------------------------------------------------
   BUILD EVERY STATEMENT, THEN COMMIT THEM AS ONE
   --------------------------------------------------------------------------- */
export async function buildCommit(db, { date, assignments, actorId, onlyDriverIds = null }) {
  const ts = nowIso();
  /* Closed at the door: never re-written, never deleted (live-dispatch-1). */
  const closedDay = await closedAtDoorOn(db, date);
  assignments = withoutClosedStops(assignments, closedDay).assignments;
  /* ONE DRIVER'S ROUTE, NOBODY ELSE'S (live-dispatch-1 "Add to driver now"): when the caller names the drivers it is
     changing, only their routes and stops are read, kept or removed here. Every other route of the day is not
     touched. Null is the whole day, as every approval before this. */
  const scoped = Array.isArray(onlyDriverIds) && onlyDriverIds.length
    ? new Set(onlyDriverIds.map((x) => String(x))) : null;
  const inScope = (driverId) => !scoped || scoped.has(String(driverId));
  const std = await getActiveStandards(db);
  const pinnedStd = new Map();   /* price-change-1: older revisions an order is priced under, read once */
  /* THE WOOD EACH STOP GOES OUT AS (wood-type-1, 2026-10-24). Resolved per order (its own, else
     the day's, else the default, else NORMAL), measured and priced with that wood's counts, and
     STAMPED on the stop beside the standards revision, so the phone and the server price a counted
     custom stop on the same curve. */
  const wood = await woodContext(db);
  /* An order committed onto this date goes out with this date's wood unless it has its own. */
  const woodOn = (o) => wood.of({ wood_type: o ? o.wood_type : null, planned_date: date });
  /* Evidenced truck capacity per driver, read once — the load bands below are
     computed from it and from nothing else. */
  const truckByDriver = await trucksByDriver(db, { date });
  const statements = [];
  const committedState = { delivery_date: date, routes: [] };

  const { results: allRoutes = [] } = await db.prepare(
    `SELECT * FROM routes WHERE route_date = ? AND status != 'CANCELED'`
  ).bind(date).all();
  const existingRoutes = allRoutes.filter((r) => inScope(r.driver_id));
  const routeByDriver = new Map(existingRoutes.map((r) => [r.driver_id, r]));

  const { results: allStops = [] } = await db.prepare(
    `SELECT s.*, r.driver_id FROM route_stops s
       JOIN routes r ON r.id = s.route_id
      WHERE r.route_date = ? AND r.status != 'CANCELED'`
  ).bind(date).all();
  const existingStops = allStops.filter((s) => inScope(s.driver_id));

  /* A DRIVER WHO COMES BACK GETS HIS ROUTE BACK (replan-after-drop-1). A route this commit empties is
     canceled (below), and a date has one route per driver (UNIQUE route_date, driver_id), so a driver
     who drops out and is then put back on the day must reuse that row rather than insert a second one.
     Anything still on it is treated like any other stop on the day: kept if the plan keeps it,
     otherwise remembered and removed. */
  {
    const wanted = new Set(assignments.filter((a) => (a.stops || []).some((x) => String(x.order_id || '').trim()))
      .map((a) => String(a.driver_id).trim()));
    const { results: canceled = [] } = await db.prepare(
      `SELECT * FROM routes WHERE route_date = ? AND status = 'CANCELED'`).bind(date).all().catch(() => ({ results: [] }));
    for (const r of canceled) {
      if (!wanted.has(String(r.driver_id)) || routeByDriver.has(r.driver_id) || !inScope(r.driver_id)) continue;
      routeByDriver.set(r.driver_id, r);
      const { results: left = [] } = await db.prepare(
        `SELECT s.*, r.driver_id FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.route_id = ?`
      ).bind(r.id).all().catch(() => ({ results: [] }));
      existingStops.push(...left);
    }
  }

  const keptStopIds = new Set();
  /* Stops deleted because their order moved to another driver, so a split order's trips are
     deleted once each. */
  const movedAway = new Set();
  const orderIds = [];
  for (const a of assignments) for (const st of (a.stops || [])) orderIds.push(String(st.order_id));

  const orderRows = await selectIn(db, (q) =>
    `SELECT * FROM orders WHERE id IN (${q})`, orderIds);
  const orderById = new Map(orderRows.map((o) => [o.id, o]));

  /* THE PACKAGE LINES GO INTO THE FROZEN SNAPSHOT (5.0H.11).

     The snapshot is what the driver's phone actually receives, and for a mixed
     order the legacy `package` column holds the literal string MIXED. Freezing
     that alone sent a phone the word MIXED where the packages should be. One
     query for every order on the day, grouped in memory — the same shape as
     everything else in this commit. */
  const itemRows = await selectIn(db, (q) =>
    `SELECT order_id, package, quantity, custom_pieces, seq FROM order_items
      WHERE order_id IN (${q}) ORDER BY order_id, seq`, orderIds);
  const itemsByOrder = new Map();
  for (const r of itemRows) {
    if (!itemsByOrder.has(r.order_id)) itemsByOrder.set(r.order_id, []);
    itemsByOrder.get(r.order_id).push({
      package: r.package, quantity: Number(r.quantity) || 1, custom_pieces: r.custom_pieces });
  }

  /* AN OPERATOR SPLIT ACROSS DRIVERS (split-order-1): numbered across its drivers by the approved arrivals ("Part 1 of 2"
     gets there first), and the part he chose collects, else the one that arrives last. Decided here from his split in
     the database and the approved times, never trusted from the plan. */
  const commitSplits = await liveSplits(db, date, orderIds);
  {
    const partsByOrder = new Map();
    for (const a of assignments) for (const st of (a.stops || [])) {
      const oid = String(st.order_id || '').trim();
      if (!commitSplits.has(oid) || !st.visit) continue;
      st.visit.split = true;
      if (!partsByOrder.has(oid)) partsByOrder.set(oid, []);
      partsByOrder.get(oid).push({ visit: st.visit, planned_arrival_min: plannedPair(st).arrive, driver_id: String(a.driver_id).trim() });
    }
    for (const [oid, list] of partsByOrder) {
      const sp = commitSplits.get(oid);
      numberParts(list, sp.collects);
      const payer = list.find((x) => x.visit.final) || null;
      const payerPart = payer ? sp.parts.find((p) => String(p.driver_id) === payer.driver_id) : null;
      for (const x of list) {
        x.visit.collector_driver_id = payer ? payer.driver_id : null;
        x.visit.collector_name = payerPart ? payerPart.driver_name || null : null;
        x.visit.driver_names = sp.parts.map((p) => p.driver_name).filter(Boolean);
      }
    }
  }

  for (const a of assignments) {
    const driverId = String(a.driver_id).trim();
    const stops = (a.stops || []).filter((s) => String(s.order_id || '').trim());

    let route = routeByDriver.get(driverId);
    let routeId, nextVersion;
    if (route) {
      routeId = route.id;
      nextVersion = Number(route.version || 0) + 1;
    } else {
      routeId = newId('rte');
      nextVersion = 1;
      statements.push(db.prepare(
        `INSERT INTO routes (id, route_date, driver_id, status, version, created_at, updated_at)
         VALUES (?, ?, ?, 'DRAFT', 0, ?, ?)`
      ).bind(routeId, date, driverId, ts, ts));
    }

    const stopsHere = existingStops.filter((s) => s.route_id === routeId);
    /* A stop is one PORTION of an order (order-split-trips-1): an unsplit stop is portion 1, so a
       re-approval that starts or stops splitting an order keeps the row it already had. */
    const portionOf = (key) => (key === null || key === undefined ? 1 : Number(key));
    const stopByVisit = new Map(stopsHere.map((s) => [s.order_id + '|' + portionOf(s.visit_key), s]));
    const stopKeyOf = (st) => String(st.order_id).trim() + (st.visit ? '#v' + Number(st.visit.key) : '');
    /* Trip 1 of 2 is the one reached first; the last trip collects. Decided again here, from the
       approved order, rather than trusted from the plan. */
    numberVisits(stops.filter((st) => !(st.visit && st.visit.split))
      .map((st) => ({ order_id: String(st.order_id).trim(), visit: st.visit || null })));
    const frozen = [];

    /* LOAD BANDING AT COMMIT (5.0H.18, Gate 4).

       The planner produced LOAD / BARN RELOAD bands and none of it survived
       approval, so the driver received a flat customer list with the barn trip
       in the middle invisible. Banded here, on the server, by walking the
       approved stop order and starting a new load when the truck would be
       overfilled.

       Capacity comes from `capacityOf()` — evidence only. A driver with no
       evidenced capacity never reaches this code, because approval already
       failed closed for them. */
    const bandTruck = truckByDriver.get(driverId) || null;
    const bandCapacity = capacityOf(bandTruck);

    /* THE BANDS COME FROM packLoads, NOT FROM A SECOND WALK (5.0H.19).

       This file kept its own copy of the loading walk. Two implementations of
       "how many truckloads is this day" is exactly the divergence the shared
       function was written to end — the board could say one barn reload while
       the committed route had two, on the same approved Saturday. The stop
       order is fixed by the time this runs, so the bands can simply be computed
       once, here, from the same function every screen uses. */
    const bandItems = stops.map((st) => {
      const oid = String(st.order_id).trim();
      const o = orderById.get(oid);
      if (st.visit) {
        /* One trip of a split order carries its own portion of the wood. */
        return { id: stopKeyOf(st), je: Number(st.visit.je) || 0,
          pieces: piecesFor({ items: st.visit.items || null }, forWood(std, woodOn(o))) };
      }
      const lines = itemsByOrder.get(oid);
      const ostd = forWood(std, woodOn(o));
      /* loading-clarity-1: a Senior delivery is 1.033 Juniors and 165 pieces, the same as the solver's. */
      const senior = o ? seniorDeliveryOf(o, lines) : null;
      const je = orderJuniorEquivalent({ ...(o || {}), senior_delivery: senior }, ostd, lines);
      /* 5.0H.81E: the physical pieces beside the engine number, so the COUNT
         target is derived from wood a person counts. Unknown stays null. */
      const pieces = piecesFor({ items: lines && lines.length ? lines : null,
        package: o ? o.package : null, custom_pieces: o ? o.custom_pieces : null, senior_delivery: senior }, ostd);
      return { id: oid, je, pieces };
    });
    /* A TWO-WINDOW DAY: no load spans the driver's break (schedule-calendar-1). */
    const breakAt = breakIndexOf(a);
    if (breakAt > 0 && bandItems[breakAt]) bandItems[breakAt] = { ...bandItems[breakAt], breakBefore: true };
    const banded = packLoads(bandItems, bandCapacity);

    /* A DEPARTURE THAT HAPPENED IS HISTORY (5.0H.81F, Stage C2).

       Re-approving a day mid-Saturday re-derives only the future. A load the
       driver already started keeps the COUNT / NO COUNT and target photographed
       at LOAD_STARTED; the FINAL rule then applies to the loads still to come. */
    if (route && banded.capacity_known) {
      const executed = [];
      try {
        const { results: started = [] } = await db.prepare(
          `SELECT load_index, barn_event_json FROM route_load_events
            WHERE route_id = ? AND event = 'LOAD_STARTED' AND barn_event_json IS NOT NULL`
        ).bind(routeId).all();
        for (const row of started) {
          try {
            const e = JSON.parse(row.barn_event_json);
            if (e && (e.count === 'COUNT' || e.count === 'NO_COUNT')) {
              executed.push({ load_index: Number(row.load_index), count: e.count,
                count_target_pieces: e.count_target_pieces == null ? null : Number(e.count_target_pieces) });
            }
          } catch { /* an unreadable photograph is not history anybody can use */ }
        }
      } catch { /* no history readable: the day is derived as if nothing had left */ }
      if (executed.length) {
        const byLoad = [];
        for (const b of bandItems) {
          const i = (banded.bands.get(b.id) || 1) - 1;
          (byLoad[i] = byLoad[i] || []).push(b);
        }
        banded.barnEvents = deriveBarnEvents(byLoad.filter(Boolean), bandCapacity, executed);
      }
    }
    const jeByKey = new Map(bandItems.map((b) => [b.id, b.je]));
    const maxLoad = Math.max(1, banded.loads, ...(a.explicit_loads
      ? stops.map((st) => Math.round(Number(st.load_index) || 1)) : []));

    let seq = 0;
    for (const st of stops) {
      seq += 1;
      const orderId = String(st.order_id).trim();
      const o = orderById.get(orderId);
      const visit = st.visit || null;
      const visitKey = visit ? Number(visit.key) : null;
      const existing = stopByVisit.get(orderId + '|' + portionOf(visitKey));

      /* An order sitting on ANOTHER driver's route for this date is moved here
         rather than skipped. The old code `continue`d, which is how a stop the
         Operator had scheduled ended up on nobody's route. Every trip of it moves:
         one order, one worker (order-split-trips-1). */
      /* A PART OF AN OPERATOR SPLIT (split-order-1) lives on its own driver's route beside the other parts, so only a
         stop elsewhere for THIS part is moved away. Any other stop elsewhere is moved away before this one is written,
         also when this route already has the order (a split taken back, or trips turned into a split). */
      const splitPart = !!(visit && visit.split);
      const absentHere = !stopsHere.some((s) => s.order_id === orderId);
      {
        for (const elsewhere of existingStops.filter((s) => s.order_id === orderId && s.route_id !== routeId &&
            /* A closed stop stays where it is (live-dispatch-1; a DRIVER_OUT stop of an order now on this route). */
            !closedDay.stopIds.has(s.id) &&
            (!splitPart || portionOf(s.visit_key) === portionOf(visitKey)) &&
            ((absentHere && !splitPart) || String(s.status || '').toUpperCase() === 'PENDING'))) {
          if (movedAway.has(elsewhere.id)) continue;
          movedAway.add(elsewhere.id);
          statements.push(db.prepare(`DELETE FROM route_stops WHERE id = ?`).bind(elsewhere.id));
        }
      }

      const snapshot = operationalSnapshot(o || { id: orderId },
        visit ? (visit.items || []) : (itemsByOrder.get(orderId) || null));
      snapshot.route_version = nextVersion;
      snapshot.stop_sequence = seq;
      const overrideCents = (o && o.amount_override_cents !== null && o.amount_override_cents !== undefined)
        ? o.amount_override_cents : (o ? o.amount_due_cents : null);
      const stopWood = woodOn(o);
      /* price-change-1: an order placed under an older price list is priced and stamped with that revision. */
      const pstd = await pricingStandardsFor(db, o, std, pinnedStd);
      const priced = priceStop(pstd, {
        pkg: o && o.package, service: o && o.service,
        customPieces: o && o.custom_pieces,
        amountOverrideCents: overrideCents,
        atDoorDump: false,
        woodType: stopWood
      });
      snapshot.standards_rev = pstd.rev;
      snapshot.wood_type = stopWood;
      snapshot.custom_pieces = o ? o.custom_pieces : null;
      snapshot.amount_override_reason = (o && o.amount_override_reason) || null;
      /* WHAT THE DRIVER COLLECTS IS THE CUSTOMER AMOUNT (CR1, distance fee): the
         wood as priced plus an ACCEPTED long-distance fee, and $0 for a make-good.
         The wood and the fee stay visible beside it. See price-truth.mjs. */
      const customer = customerAmountFor(o || {}, { product: priced.amount_due_cents });
      snapshot.product_amount_cents = priced.amount_due_cents;
      snapshot.surcharge_cents = customer.surcharge_cents;
      snapshot.amount_due_cents = customer.customer_amount_cents;
      snapshot.amount_due_basis = priced.basis;
      snapshot.target_count = priced.target_count;

      /* IS THERE MONEY TO COLLECT AT THIS DOOR (5.0H.79).

         Decided here, from the amount that was just priced and frozen, and
         carried with it. The Driver's phone reads this decision rather than
         re-deriving one from a dollar string — which is how a complimentary
         make-good ended up asking a customer how they would like to pay
         nothing. See _lib/payment-obligation.mjs.

         Frozen ALONGSIDE the amount deliberately: if a later pass changes how
         a price is computed, the obligation moves with it, and a route already
         on a phone keeps the pair it was approved with. */
      /* WHETHER A PERSON SET THE TOTAL — the explicit column, and nothing else.

         `priced.basis` cannot answer this here. The `overrideCents` fallback
         above hands a STORED amount_due_cents to priceStop as if it were an
         override, and an uncounted CUSTOM order is stored with amount_due_cents
         0 and no override. So priceStop reports ORDER_TOTAL_OVERRIDE for a
         paying customer nobody has counted yet — the first end-to-end test of
         this rule caught exactly that. A complimentary make-good, a full
         discount and a correction to $0 all set amount_override_cents
         explicitly; that column is the owner's decision, the basis is not. */
      const priceSetByPerson = !!o && o.amount_override_cents !== null &&
        o.amount_override_cents !== undefined;
      snapshot.payment_obligation = paymentObligationFor(snapshot.amount_due_cents,
        priceSetByPerson ? 'ORDER_TOTAL_OVERRIDE' : 'COMPUTED');
      snapshot.work_kind = workKindFor(o);

      /* ONE TRIP OF A SPLIT ORDER (order-split-trips-1). The order is still the unit of money: the
         LAST trip collects the whole amount, and every earlier trip is $0 with nothing to collect —
         decided here, by HSF, so the phone skips the payment step instead of asking for nothing.
         The trip carries its own wood (snapshot items above) and says which trip it is. */
      if (visit) {
        const whole = itemsByOrder.get(orderId) || null;
        snapshot.visit = { key: visitKey, index: Number(visit.index) || null,
          count: Number(visit.count) || null, final: !!visit.final,
          label: visit.split ? partWords(visit) : visitWords(visit), pieces: visit.pieces === undefined ? null : visit.pieces,
          order_items_summary: whole && whole.length ? itemsSummary(whole) : (o && o.package) || null,
          order_amount_due_cents: snapshot.amount_due_cents,
          /* split-order-1: one part of an Operator split, who collects the order, and everyone carrying it. */
          ...(visit.split ? { split: true, collector_driver_id: visit.collector_driver_id || null,
            collector_name: visit.collector_name || null, driver_names: visit.driver_names || [] } : {}) };
        snapshot.target_count = visit.pieces === undefined ? snapshot.target_count : visit.pieces;
        if (!visit.final) {
          snapshot.product_amount_cents = 0;
          snapshot.surcharge_cents = 0;
          snapshot.amount_due_cents = 0;
          snapshot.payment_obligation = paymentObligationFor(0, 'ORDER_TOTAL_OVERRIDE');
        }
      }

      /* This stop's junior-equivalents and its band, both from the one shared
         packing above. */
      const stopJe = jeByKey.get(stopKeyOf(st)) || 0;
      /* A LIVE ADD SAYS WHICH LOAD EACH STOP GOES ON (live-dispatch-1): the loads already driven are history, so the
         Operator's "Add to driver now" sends the bands it showed instead of re-packing the whole day from load 1. */
      const loadIndex = a.explicit_loads && Number(st.load_index) > 0 ? Math.round(Number(st.load_index))
        : (banded.bands.get(stopKeyOf(st)) || 1);
      const visitIndex = visit ? (Number(visit.index) || null) : null;
      const visitCount = visit ? (Number(visit.count) || null) : null;

      /* The approved projection for this customer, frozen beside the sequence
         and the price. Re-prediction reads it and never writes it — see
         migration 0045. */
      const plannedAt = plannedPair(st);
      /* THE WAIT THE PLAN BUILT IN BEFORE THIS STOP (no-idle-1), frozen with the times so the phone can tell when he
         is on track to arrive before the customer's window and offer "Ask to come early". Null on an old plan. */
      {
        const w = Number(st.planned_wait_min);
        snapshot.planned_wait_min = Number.isFinite(w) && w >= 0 && w < 720 ? Math.round(w) : null;
      }

      const stopId = existing ? existing.id : newId('stp');
      if (existing) {
        keptStopIds.add(existing.id);

        /* A FINISHED DELIVERY IS HISTORY (5.0H.20, Part 1D).

           Re-approving a day rewrote EVERY stop it kept, including the ones a
           driver had already delivered: a fresh snapshot, today's standards
           revision, a new sequence, a new load band, a bumped version. So
           changing one unfinished customer at four o'clock silently restated
           what a delivery finished at ten had been worth, and a standards
           change between the two rewrote the price of work that was already
           done and possibly already paid for. The evidence of what actually
           happened is not the Operator's to revise by re-approving.

           A COMPLETE stop keeps its snapshot, its standards revision, its
           amount and its version exactly as they were. Its position and band
           are left alone too: the day it was delivered on is the day it was
           delivered on, and renumbering it to fit a plan made afterwards would
           make the route history disagree with itself.

           This is not a way to hide a mistake. A completed delivery that was
           genuinely wrong is corrected through the driver's own per-line
           correction, which writes an amendment and an audit row — a record of
           the change, rather than a quiet replacement of the original. */
        if (String(existing.status).toUpperCase() === 'COMPLETE') {
          statements.push(db.prepare(
            `UPDATE route_stops SET updated_at = ? WHERE id = ? AND status = 'COMPLETE'`
          ).bind(ts, existing.id));
        } else {
          /* APPROVAL FREEZES THE FINALIZED AMOUNT (5.0H.21, Part 2).

             Approving a day is what authorises a price for it, so that is where
             the one downstream figure is written. Completion, MONEY, the ledger
             and reconciliation all read this rather than re-pricing anything of
             their own. */
          /* BUT IT DOES NOT OVERWRITE WHAT A DRIVER COUNTED AT THE DOOR.

             A correction made in the driveway writes an amendment and a
             `CORRECTION:driver` finalized amount, and deliberately does NOT
             rewrite `order_items` — the customer's original order is what they
             asked for, and the amendment is what they actually took. So a
             re-approval, which rebuilds the snapshot from the canonical order
             lines, would compute the PRE-correction price and stamp it over the
             driver's evidence.

             That is a live sequence, not a hypothetical: driver corrects a stop
             and has not marked it complete; the Operator re-approves the day
             because something else changed; the customer is re-billed for wood
             they did not take. 0030's freeze only protects a COMPLETE stop, and
             this stop is still PENDING.

             Somebody stood in the driveway and counted. A re-approval that never
             saw the load does not get to overrule that. The snapshot, sequence
             and load banding still update — the day genuinely was re-planned —
             but the amount and its basis are left alone, and the
             ORDER_CHANGED_AFTER_APPROVAL exception the correction raised is
             already telling the Operator to look. */
          const keepDriverAmount =
            String(existing.finalized_basis || '').startsWith('CORRECTION:');
          if (keepDriverAmount) {
            statements.push(db.prepare(
              `UPDATE route_stops
                  SET stop_sequence = ?, operational_snapshot_json = ?, version = ?,
                      standards_rev = ?, load_index = ?, load_je = ?,
                      planned_arrival_min = ?, planned_departure_min = ?,
                      visit_key = ?, visit_index = ?, visit_count = ?, updated_at = ?
                WHERE id = ? AND status != 'COMPLETE'`
            ).bind(seq, JSON.stringify(snapshot), Number(existing.version || 0) + 1,
              pstd.rev, loadIndex, stopJe, plannedAt.arrive, plannedAt.depart,
              visitKey, visitIndex, visitCount, ts, existing.id));
            /* wood_type is not written here either: a counted stop keeps the wood it was counted as. */
            /* wood-at-barn-1: nor below, once the driver SAID the wood (at the barn or the door, wood_source):
               a re-approval re-plans the day, it does not re-decide what is already on his truck. */
          } else {
            statements.push(db.prepare(
              `UPDATE route_stops
                  SET stop_sequence = ?, operational_snapshot_json = ?, version = ?,
                      standards_rev = ?, load_index = ?, load_je = ?,
                      planned_arrival_min = ?, planned_departure_min = ?,
                      finalized_amount_cents = ?, finalized_basis = ?, finalized_at = ?,
                      visit_key = ?, visit_index = ?, visit_count = ?,
                      wood_type = CASE WHEN wood_source IS NOT NULL THEN wood_type ELSE ? END, updated_at = ?
                WHERE id = ? AND status != 'COMPLETE'`
            ).bind(seq, JSON.stringify(snapshot), Number(existing.version || 0) + 1,
              pstd.rev, loadIndex, stopJe, plannedAt.arrive, plannedAt.depart,
              snapshot.amount_due_cents === null || snapshot.amount_due_cents === undefined
                ? null : Number(snapshot.amount_due_cents),
              'APPROVAL:rev' + pstd.rev, ts,
              visitKey, visitIndex, visitCount,
              stopWood, ts, existing.id));
          }
        }
      } else {
        statements.push(db.prepare(
          `INSERT INTO route_stops
             (id, route_id, order_id, stop_sequence, status, version,
              operational_snapshot_json, standards_rev, load_index, load_je,
              planned_arrival_min, planned_departure_min,
              finalized_amount_cents, finalized_basis, finalized_at,
              visit_key, visit_index, visit_count, wood_type,
              created_at, updated_at)
           VALUES (?, ?, ?, ?, 'PENDING', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(stopId, routeId, orderId, seq, JSON.stringify(snapshot), pstd.rev,
          loadIndex, stopJe, plannedAt.arrive, plannedAt.depart,
          snapshot.amount_due_cents === null || snapshot.amount_due_cents === undefined
            ? null : Number(snapshot.amount_due_cents),
          'APPROVAL:rev' + pstd.rev, ts, visitKey, visitIndex, visitCount, stopWood, ts, ts));
      }

      statements.push(db.prepare(
        `UPDATE orders SET order_status = 'ASSIGNED', updated_at = ?
          WHERE id = ? AND order_status IN ('NEW','ACKNOWLEDGED')`
      ).bind(ts, orderId));

      frozen.push({ stop_id: stopId, order_id: orderId, stop_sequence: seq,
                    amount_due_cents: snapshot.amount_due_cents,
                    ...(visit ? { visit_key: visitKey, visit_index: visitIndex, visit_count: visitCount,
                                  visit_final: !!visit.final } : {}) });
    }

    /* The route records how many loads the day needs and what the truck was
       evidenced at, so the phone can say "LOAD 2 of 3" without replanning.

       AND WHAT IT BELIEVED WHEN IT SAID SO (5.0H.38).

       Capacity improves by itself now: a real load that fits raises the number,
       a load that does not lowers it, and the model behind it can be revised.
       That is the point, and it creates a hazard for the record — a plan
       approved in September must not look, read back in December, as though it
       had been made against December's better information.

       So the basis is frozen here with the route: which truck, what number,
       what kind of evidence it was, and which model revision produced it.
       Learning may improve the truck. It may not rewrite what an approved day
       claimed at the time it was approved. */
    const capDetail = capacityDetail(bandTruck);
    statements.push(db.prepare(
      `UPDATE routes SET load_count = ?, capacity_je = ?,
              approved_capacity_je = ?, approved_capacity_basis = ?,
              approved_capacity_model_rev = ?, approved_truck_id = ?,
              approved_truck_described_as = ?, barn_events_json = ?
        WHERE id = ?`
    ).bind(maxLoad, bandCapacity, bandCapacity,
      capDetail.basis || 'UNKNOWN',
      (bandTruck && bandTruck.capacity_model_rev) || null,
      (bandTruck && bandTruck.id) || null,
      /* WHICH truck, in words. Now that a driver can have two, an id alone
         leaves a person reading the history unable to tell whether Saturday was
         approved against the Frontier or the Silverado. */
      (bandTruck && describeTruck(bandTruck)) || null,
      /* 5.0H.81E: COUNT / NO COUNT and the target, derived with the bands above
         by the same function, frozen with them. */
      JSON.stringify(banded.barnEvents || []),
      routeId));

    /* THE ROUTE-LEVEL BASELINE (5.0H.44).

       The per-stop times are frozen on route_stops; this is the rest of the
       approved projection — when the truck loads, when it leaves, when it is
       back, and the paid minutes the day was approved on. Frozen once, here,
       and never rewritten by a live projection.

       That separation is the whole point. If today's projection were allowed
       to update this, then by five o'clock every Saturday would appear to have
       gone exactly to plan, because the plan would have been quietly rewritten
       to match the day. Each "we ran an hour late" would erase its own
       evidence, and the learning layer would have nothing to learn from. */
    const planBaseline = {
      frozen_at: ts,
      route_version: nextVersion,
      starts_at_barn: a.starts_at_barn || null,
      /* THE ONE TOLD BARN TIME, frozen here (operator-walkthrough-fixes-1): the time his phone shows, the group text says,
         and pay starts from. told-barn-time.mjs owns the rule. */
      told_barn_at: a.starts_at_barn ? toldClockFromPlan(a.starts_at_barn) : null,
      finishes: a.finishes || null,
      paid_minutes: a.paid_minutes === undefined ? null : a.paid_minutes,
      /* ESTIMATED_FOR_HAND_ORDER when the Operator arranged the order and HSF only timed it
         (replan-after-drop-1); absent for the planner's own plans. */
      ...(a.times_basis ? { times_basis: a.times_basis } : {}),
      /* A TWO-WINDOW DAY (schedule-calendar-1): the two parts as planned, and the break between them, with the
         load the driver comes back for after it. Absent on every ordinary day. */
      ...(Array.isArray(a.parts) && a.parts.length > 1 ? {
        parts: a.parts.map((p) => ({ part: p.part, starts_at_barn: p.starts_at_barn || null, finishes: p.finishes || null,
          paid_minutes: p.paid_minutes ?? null })),
        breaks: [{ from: a.parts[0].finishes || null, until: a.parts[1].starts_at_barn || null,
          before_load: banded && banded.breakAt ? banded.breakAt : null }]
      } : {}),
      load_segments: Array.isArray(a.load_segments)
        ? a.load_segments.map((seg) => ({
            segment: seg.segment, label: seg.label, is_reload: !!seg.is_reload,
            ...(seg.part ? { part: seg.part } : {}),
            ...(seg.break_until ? { break_from: seg.break_from || null, break_until: seg.break_until } : {}),
            loading_starts: seg.loading_starts || null,
            leaves_barn: seg.leaves_barn || null,
            back_at_barn: seg.back_at_barn || null,
            first_arrival: seg.first_arrival || null,
            last_finish: seg.last_finish || null
          }))
        : null
    };
    statements.push(db.prepare(
      `UPDATE routes SET planned_schedule_json = ?, planned_schedule_at = ? WHERE id = ?`
    ).bind(JSON.stringify(planBaseline), ts, routeId));

    statements.push(db.prepare(
      `UPDATE routes SET status = 'APPROVED', approved_at = ?, version = ?, updated_at = ? WHERE id = ?`
    ).bind(ts, nextVersion, ts, routeId));

    committedState.routes.push({ route_id: routeId, driver_id: driverId, version: nextVersion, stops: frozen });
  }

  /* STALE STOPS. Anything on this date that the plan did not keep is removed.
     Preflight has already refused the whole plan if any of them had been
     worked on, so nothing here can delete a reported fact. Leaving them was how
     a cancelled delivery stayed on a driver's phone after a re-plan. */
  const removed = [];
  for (const s of existingStops) {
    if (movedAway.has(s.id)) continue;
    /* A STOP CLOSED AT THE DOOR IS NEVER REMOVED (live-dispatch-1): it is the record of a visit, kept as it is. */
    if (closedDay.stopIds.has(s.id)) continue;
    /* Wanted means this order AND this portion of it (order-split-trips-1). */
    const portion = s.visit_key === null || s.visit_key === undefined ? 1 : Number(s.visit_key);
    const stillWanted = assignments.some((a) =>
      (a.stops || []).some((x) => String(x.order_id) === s.order_id &&
        (x.visit ? Number(x.visit.key) : 1) === portion));
    if (!stillWanted) {
      /* REMEMBERED, IN THE SAME BATCH (P2R). A phone that was offline still holds
         this stop; the tombstone is what lets its replayed events be refused with
         the real reason instead of a bare NOT_YOURS. */
      statements.push(db.prepare(
        `INSERT OR REPLACE INTO route_stop_tombstones (stop_id, order_id, route_id, driver_id, removed_at)
         SELECT s.id, s.order_id, s.route_id, r.driver_id, ?
           FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.id = ?`
      ).bind(ts, s.id));
      statements.push(db.prepare(`DELETE FROM route_stops WHERE id = ?`).bind(s.id));
      removed.push({ stop_id: s.id, order_id: s.order_id });
    }
  }
  committedState.removed_stops = removed;

  /* A ROUTE THIS PLAN EMPTIED IS CANCELED, NOT LEFT APPROVED (replan-after-drop-1, production 10/17).
     Alton dropped out of Sunday; once his customers were moved to other drivers his route had no stops
     and was still APPROVED version 3, so his phone kept a sent day with nobody on it and every screen
     counted him as driving. A route that had stops before this commit and has none in it is canceled in
     the same batch, its version moved on so a phone holding the old one learns it is stale. The SQL
     re-checks emptiness after the deletes above, so a stop the plan kept can never be stranded on a
     canceled route; preflight has already refused any plan that would remove worked stops. */
  const plannedStops = new Map();
  for (const a of assignments) {
    const id = String(a.driver_id).trim();
    plannedStops.set(id, (plannedStops.get(id) || 0) + (a.stops || []).filter((x) => String(x.order_id || '').trim()).length);
  }
  const canceledRoutes = [];
  for (const r of existingRoutes) {
    if (plannedStops.get(String(r.driver_id)) > 0) continue;
    const had = existingStops.filter((x) => x.route_id === r.id);
    if (!had.length || had.some((x) => String(x.status).toUpperCase() === 'COMPLETE' || closedDay.stopIds.has(x.id))) continue;
    statements.push(db.prepare(
      `UPDATE routes SET status = 'CANCELED', version = version + 1, updated_at = ?
        WHERE id = ? AND status != 'CANCELED'
          AND NOT EXISTS (SELECT 1 FROM route_stops WHERE route_id = ?)`
    ).bind(ts, r.id, r.id));
    canceledRoutes.push({ route_id: r.id, driver_id: r.driver_id });
  }
  if (canceledRoutes.length) {
    const gone = new Set(canceledRoutes.map((c) => c.route_id));
    committedState.routes = committedState.routes.filter((r) => !gone.has(r.route_id));
  }
  committedState.canceled_routes = canceledRoutes;

  /* AN APPROVAL THAT INCLUDES A CHANGED STOP ANSWERS "CHANGED AFTER APPROVAL" (production 2026-10-22). After a MANUAL
     re-approval of Fri, Oct 23 the ORDER_CHANGED_AFTER_APPROVAL exception an order edit raised stayed open for hours: only
     the stop-correction paths ever resolved it. Re-approving the day with that stop on an approved route is the answer it
     asked for, from any source (planner or MANUAL). Only the order-edit kind ("Changed after approval: ..."); a driver's
     correction at the door is about money and keeps its own card. Same batch, so it closes only if the approval lands. */
  statements.push(db.prepare(
    `UPDATE exceptions SET resolved = 1, resolved_at = ?, resolved_by = 'SYSTEM',
            resolution_note = 'Resolved automatically: the route was approved again with this stop on it.'
      WHERE resolved = 0 AND type = 'ORDER_CHANGED_AFTER_APPROVAL' AND message LIKE 'Changed after approval:%'
        AND created_at <= ?
        AND route_stop_id IN (SELECT s.id FROM route_stops s JOIN routes r ON r.id = s.route_id
                               WHERE r.route_date = ? AND r.status = 'APPROVED')`
  ).bind(ts, ts, date));

  return { statements, committedState, ts, standardsRev: std.rev };
}
