/* The selected-date eligibility service (Pass 5.0H.8, P0 Gate 3).

   ONE service answers "where is every order for this date?", and both the
   recommended plan and the manual board consume it — so a blank plan can
   never again be the whole explanation. Every real active order falls into
   EXACTLY ONE visible category, each carrying one next action:

     READY_FOR_THIS_DATE     — a plan candidate for the selected date
     ALREADY_ON_THIS_DATE    — pending on this date's live route
     ON_ANOTHER_DATE         — with that date and a MOVE action
     DATE_NEEDED             — open, no effective date anywhere
     MISSING_ADDRESS         — effective date matches but nowhere to drive;
                               assignable only through an explicit warning
     NEEDS_SOURCE_REVIEW     — duplicate/ambiguous intake awaiting a person
     COMPLETED / CANCELED    — closed, shown when asked

   EIGHT CATEGORIES, AND THAT IS THE HONEST NUMBER (5.0H.9 finding A). The
   5.0H.8 comment claimed nine and named DRIVER_OR_TRUCK_INPUT_NEEDED, which
   never existed in the array — because it is not a property of an ORDER at
   all. "No driver has answered" and "this truck has no capacity evidence" are
   properties of the DAY, and one blocked day would otherwise re-label every
   order on it, which is exactly the conflation that hid Wayne. Day readiness
   is returned separately as `day_blockers`, so the screen can say both facts
   at once: this order is READY, and the day is blocked on driver answers.

   The founding case was an order that was NEW, effective date set, address present,
   zero stops — READY FOR THIS DATE, while the screen separately says the DAY
   is blocked on driver answers. Two facts, both visible, neither hiding the
   other.

   The effective date is COALESCE(planned_date, requested_date) — the same
   expression the 0018 authority triggers, the input hash and loadInputs()
   use. Keep the four in lockstep. */

import { planningCapacityOf } from './trucks.mjs';
import { hasNoPackage, NO_PACKAGE_WORDS } from './no-package.mjs';

export const CATEGORIES = [
  'READY_FOR_THIS_DATE', 'ALREADY_ON_THIS_DATE', 'ON_ANOTHER_DATE',
  'DATE_NEEDED', 'MISSING_ADDRESS', 'NEEDS_SOURCE_REVIEW',
  'COMPLETED', 'CANCELED'
];

export async function categorizeOrders(db, date, { includeClosed = false } = {}) {
  const { results: rows = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.order_status, o.address, o.phone,
            o.package, o.custom_pieces, o.service, o.amount_due_cents,
            o.amount_override_cents, o.expected_home, o.preferred_driver_id,
            o.requested_date, o.planned_date,
            COALESCE(o.planned_date, o.requested_date) AS effective_date,
            (SELECT COUNT(*) FROM raw_order_sources r
              WHERE r.canonical_order_id = o.id AND r.review_flag = 1) AS review_count,
            live.route_id AS live_route_id,
            live.route_date AS live_route_date,
            (SELECT GROUP_CONCAT(i.package || 'x' || i.quantity ||
                    COALESCE('@' || i.custom_pieces, ''), ', ')
               FROM order_items i WHERE i.order_id = o.id
              ORDER BY i.seq) AS items_summary
       FROM orders o
       LEFT JOIN (SELECT s.order_id, s.route_id, r.route_date
                    FROM route_stops s JOIN routes r ON r.id = s.route_id
                   WHERE s.status = 'PENDING' AND r.status != 'CANCELED') live
              ON live.order_id = o.id
      WHERE COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        /* Preserved source history is not work. See 0035. */
        AND o.archived_at IS NULL AND o.pre_cutover = 0
        AND o.practice_session_id IS NULL
      ORDER BY o.created_at`
  ).bind().all();

  const buckets = {};
  for (const c of CATEGORIES) buckets[c] = [];

  for (const o of rows) {
    const open = ['NEW', 'ACKNOWLEDGED', 'ASSIGNED'].includes(o.order_status);
    const entry = {
      order_id: o.id,
      customer_name: o.customer_name,
      order_status: o.order_status,
      effective_date: o.effective_date,
      /* The day the customer asked for, so a screen about one Saturday can show
         only the orders somebody wanted on it (5.0H.81D). */
      requested_date: o.requested_date || null,
      items_summary: o.items_summary || o.package || null,
      expected_home: o.expected_home,
      preferred_driver_id: o.preferred_driver_id || null
    };

    if (o.order_status === 'CANCELED') {
      if (includeClosed) buckets.CANCELED.push({ ...entry, action: null });
      continue;
    }
    if (o.order_status === 'COMPLETED' || o.order_status === 'VOID') {
      if (includeClosed) buckets.COMPLETED.push({ ...entry, action: null });
      continue;
    }
    if (!open) continue;

    /* AN ORDER WITH NO PACKAGE IS NOT A PLAN CANDIDATE (intake-no-package-1). It has no price and no
       load, so the planner must not invent either. It waits where a person looks, with the one action. */
    if (!o.items_summary && !o.live_route_id && hasNoPackage(o)) {
      buckets.NEEDS_SOURCE_REVIEW.push({ ...entry, no_package: true,
        action: NO_PACKAGE_WORDS + ': ask the customer what they want, then add the package or the custom line on ORDERS. It is in no plan until then.' });
      continue;
    }
    if (o.review_count > 0) {
      buckets.NEEDS_SOURCE_REVIEW.push({ ...entry,
        action: 'Resolve the duplicate/source review on ORDERS before planning.' });
      continue;
    }
    if (o.live_route_id && o.live_route_date === date) {
      buckets.ALREADY_ON_THIS_DATE.push({ ...entry,
        route_id: o.live_route_id, action: null });
      continue;
    }
    if (o.live_route_id && o.live_route_date !== date) {
      buckets.ON_ANOTHER_DATE.push({ ...entry,
        other_date: o.live_route_date, on_route: true,
        action: 'On a live route for ' + o.live_route_date +
          '. MOVE TO THIS DATE re-plans it here (audited).' });
      continue;
    }
    if (!o.effective_date) {
      buckets.DATE_NEEDED.push({ ...entry,
        action: 'Give this order a delivery date — it is in no day’s plan until then.' });
      continue;
    }
    if (o.effective_date !== date) {
      buckets.ON_ANOTHER_DATE.push({ ...entry,
        other_date: o.effective_date, on_route: false,
        action: 'Wants ' + o.effective_date + '. MOVE TO THIS DATE changes its planned date (audited).' });
      continue;
    }
    if (!String(o.address || '').trim()) {
      buckets.MISSING_ADDRESS.push({ ...entry,
        action: 'Add the address. It can be assigned anyway, but only through the explicit warning.' });
      continue;
    }
    buckets.READY_FOR_THIS_DATE.push({ ...entry, action: null });
  }

  return {
    date,
    categories: buckets,
    counts: Object.fromEntries(CATEGORIES.map((c) => [c, buckets[c].length])),
    category_count: CATEGORIES.length,
    plan_candidates: buckets.READY_FOR_THIS_DATE.length + buckets.ALREADY_ON_THIS_DATE.length,
    day_blockers: await dayBlockers(db, date)
  };
}

/* DAY-LEVEL readiness, deliberately separate from order categories. Each entry
   says what is missing, why it matters, who fixes it, and one action. */
export async function dayBlockers(db, date) {
  const blockers = [];

  const avail = await db.prepare(
    `SELECT
        SUM(CASE WHEN response = 'YES' THEN 1 ELSE 0 END) AS yes,
        SUM(CASE WHEN response = 'PENDING' OR response IS NULL THEN 1 ELSE 0 END) AS pending,
        COUNT(*) AS asked
       FROM driver_availability WHERE delivery_date = ?`
  ).bind(date).first();
  const yes = Number((avail && avail.yes) || 0);
  if (!yes) {
    blockers.push({
      kind: 'NO_DRIVER_HAS_ACCEPTED',
      what: 'No driver has said YES for ' + date + '.',
      why: 'A plan needs at least one driver who has accepted the day.',
      who: 'The Operator asks; the drivers answer.',
      action: 'Ask for availability, or record an answer you already have.',
      detail: { asked: Number((avail && avail.asked) || 0),
                pending: Number((avail && avail.pending) || 0), accepted: yes }
    });
  }

  /* Trucks and capacity evidence for the drivers who DID accept. */
  const { results: accepted = [] } = await db.prepare(
    `SELECT d.id, d.display_name
       FROM driver_availability a JOIN drivers d ON d.id = a.driver_id
      WHERE a.delivery_date = ? AND a.response = 'YES'
        AND d.practice_session_id IS NULL`
  ).bind(date).all();
  for (const d of accepted) {
    /* THE PLANNER'S OWN ANSWER (5.0H.81E). This counted a truck as usable only
       when a person had typed OBSERVED or ESTIMATED, so a truck the capacity
       model can plan from its measured bed (MODEL_ESTIMATE), or one with a
       field-proven lower bound, raised a blocker the planner did not have.
       `capacityOf` is what plans the day, so it is what decides here. */
    const { results: rows = [] } = await db.prepare(
      `SELECT * FROM trucks WHERE driver_id = ? AND active = 1 AND practice_session_id IS NULL`
    ).bind(d.id).all();
    d.trucks = rows.length;
    /* Approval's question (Stage K0 port, OS1): a truck the planner may not use is named here,
       with the one action, instead of the driver silently falling out of the plan. */
    d.with_capacity = rows.filter((t) => (planningCapacityOf(t) || 0) > 0).length;
    if (!d.trucks) {
      blockers.push({
        kind: 'DRIVER_HAS_NO_TRUCK', driver_id: d.id, driver_name: d.display_name,
        what: d.display_name + ' has accepted but has no truck on file.',
        why: 'Every driver drives their own truck, and a load cannot be planned without one.',
        who: 'The driver enters it in the Driver app; the Operator can correct it.',
        action: 'Add the truck profile for ' + d.display_name + '.'
      });
    } else if (!d.with_capacity) {
      blockers.push({
        kind: 'TRUCK_CAPACITY_UNKNOWN', driver_id: d.id, driver_name: d.display_name,
        what: d.display_name + '\u2019s truck has no capacity evidence.',
        why: 'HSF cannot work out a safe load for a truck it has no measurements for.',
        who: 'The driver or the Operator records the truck bed; real loads improve it from there.',
        action: 'Record the truck bed length, width and side height. Until then HSF plans without this truck.'
      });
    }
  }
  return blockers;
}
