/* /api/operator/assignment-options — who should carry THIS customer.

   Pass 5.0H.19, Part 3. Tapping ASSIGN DRIVER used to produce an alphabetical
   roster. Harlan then had to hold six things in his head per name — is she
   available, is his truck measured, how full is that truck already, does adding
   this order push them into a second barn trip, does it break the 5pm the
   customer was promised — and do it again for the next name. That is a
   logistics puzzle, and the system already knows every one of those answers.

   So the ranking happens here, on the server, against THIS order:

     RECOMMENDED       the ones that genuinely fit, best first
     OTHER AVAILABLE   eligible, but with a consequence stated
     BLOCKED           not eligible, with the reason and the repair

   Blocked drivers are shown, never hidden: "why can't I pick Conrad" is a
   question with an answer, and the answer is usually a two-minute fix. But they
   are never mixed in with valid choices.

   RANKED ON EVIDENCE ONLY. A driver with no measured truck is blocked, not
   optimistically placed — UNKNOWN capacity is not a large capacity.

     GET ?date=YYYY-MM-DD&order_id=… */

import { handler, ok, badRequest, notFound, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { getActiveStandards, forWood } from '../../_lib/standards.mjs';
import { woodContext } from '../../_lib/wood-type.mjs';
import { trucksByDriver, readiness } from '../../_lib/trucks.mjs';
import { readinessForDrivers } from '../../_lib/readiness.mjs';
import { readItems } from '../../_lib/order-items.mjs';
import { DRIVES_SQL_BARE } from '../../_lib/roles.mjs';
import { firstRouteDriverIds, isTrained, RIDE_ALONG_WORDS } from '../../_lib/first-routes.mjs';
import { defaultAssumptions, juniorEquivalent, serviceMinutesForItems }
  from '../../_lib/optimizer/adapter.mjs';
import { packLoads } from '../../_lib/loads.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LABOR_RATE_CENTS_PER_HOUR = 1600;

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = String(url.searchParams.get('date') || '').trim();
  const orderId = String(url.searchParams.get('order_id') || '').trim();
  if (!DATE_RE.test(date)) return badRequest('date must be YYYY-MM-DD');
  if (!orderId) return badRequest('order_id is required');

  const std = await getActiveStandards(db);
  const assumptions = defaultAssumptions();

  const order = await db.prepare(
    `SELECT o.id, o.customer_name, o.package, o.custom_pieces, o.service, o.wood_type,
            o.amount_due_cents, o.time_commitment, o.time_window,
            o.preferred_driver_id, o.revision,
            COALESCE(o.planned_date, o.requested_date) AS effective_date,
            /* If this order is already on a route, what it is worth is the
               stop's finalized amount, not the original quote — otherwise
               reassigning a corrected order shows the price from before the
               driver counted it (5.0H.21, Part 2). */
            (SELECT s.finalized_amount_cents FROM route_stops s
              WHERE s.order_id = o.id AND s.finalized_amount_cents IS NOT NULL
                AND s.status != 'CANCELED'
              ORDER BY s.finalized_at DESC LIMIT 1) AS finalized_amount_cents
       FROM orders o WHERE o.id = ?`
  ).bind(orderId).first();
  if (!order) return notFound('No such order');

  const items = await readItems(db, orderId);
  /* In the order's own wood (wood-type-1), as the planner measures it. */
  const wood = await woodContext(db);
  const woodStd = (o) => forWood(std, wood.of({ wood_type: o.wood_type, planned_date: date }));
  const orderJe = items.length
    ? items.reduce((n, it) => n + it.quantity *
        juniorEquivalent(it.package, woodStd(order), it.custom_pieces), 0)
    : juniorEquivalent(order.package, woodStd(order), order.custom_pieces);
  const orderMinutes = items.length
    ? serviceMinutesForItems(items.map((i) => ({
        package: i.package, quantity: i.quantity, custom_pieces: i.custom_pieces })),
        order.service, assumptions, std)
    : null;

  /* Everyone who could drive, and what they already hold on this date. */
  const { results: drivers = [] } = await db.prepare(
    `SELECT d.id, d.display_name, d.training_status,
            (SELECT response FROM driver_availability a
              WHERE a.driver_id = d.id AND a.delivery_date = ?) AS availability,
            (SELECT COUNT(*) FROM driver_devices dv
              WHERE dv.driver_id = d.id AND dv.active = 1) AS connected_devices
       FROM drivers d
      WHERE d.active = 1 AND ${DRIVES_SQL_BARE} AND d.practice_session_id IS NULL
      ORDER BY d.display_name`
  ).bind(date).all();

  /* The current DRAFT on this date, per driver, from the same rows the board
     draws. Two different answers to "how full is that truck" would be worse
     than none. */
  const { results: placed = [] } = await db.prepare(
    `SELECT s.order_id, s.id AS stop_id, r.driver_id, r.status AS route_status,
            o.package, o.custom_pieces, o.service, o.time_commitment, o.wood_type
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
      WHERE r.route_date = ? AND r.status != 'CANCELED' AND s.status != 'CANCELED'`
  ).bind(date).all();

  const placedIds = placed.map((p) => p.order_id);
  const itemsByOrder = new Map();
  if (placedIds.length) {
    for (let i = 0; i < placedIds.length; i += 80) {
      const slice = placedIds.slice(i, i + 80);
      const q = slice.map(() => '?').join(',');
      const { results: rows = [] } = await db.prepare(
        `SELECT order_id, package, quantity, custom_pieces FROM order_items
          WHERE order_id IN (${q}) ORDER BY order_id, seq`
      ).bind(...slice).all();
      for (const r of rows) {
        if (!itemsByOrder.has(r.order_id)) itemsByOrder.set(r.order_id, []);
        itemsByOrder.get(r.order_id).push(r);
      }
    }
  }

  const load = new Map();
  for (const p of placed) {
    const lines = itemsByOrder.get(p.order_id);
    const je = lines && lines.length
      ? lines.reduce((n, it) => n + (Number(it.quantity) || 1) *
          juniorEquivalent(it.package, woodStd(p), it.custom_pieces), 0)
      : juniorEquivalent(p.package, woodStd(p), p.custom_pieces);
    const minutes = lines && lines.length
      ? serviceMinutesForItems(lines.map((i) => ({
          package: i.package, quantity: i.quantity, custom_pieces: i.custom_pieces })),
          p.service, assumptions, std)
      : 0;
    const cur = load.get(p.driver_id) ||
      { je: 0, stops: 0, minutes: 0, approved: false, commitments: 0, lines: [] };
    cur.lines.push({ id: p.order_id, je });
    cur.je += je;
    cur.stops += 1;
    cur.minutes += minutes || 0;
    if (p.route_status === 'APPROVED') cur.approved = true;
    if (String(p.time_commitment || '').trim()) cur.commitments += 1;
    /* This order may already be on somebody: that is a MOVE, not an add. */
    if (p.order_id === orderId) cur.hasThisOrder = true;
    load.set(p.driver_id, cur);
  }

  const trucks = await trucksByDriver(db, { date });
  const rdyByDriver = await readinessForDrivers(db, drivers.map((d) => d.id), date);

  /* By loading, not by dividing — the same walk the commit uses. Division says
     a 3-Junior truck carries three 2-Junior customers in two trips; loading it
     takes three. */
  const loadsOf = (lines, capacity) =>
    capacity ? Math.max(1, packLoads(lines, capacity).loads) : null;

  const options = [];
  /* First routes (owner 2026-10-17): said on the row, never a blocker. */
  const firstRoutes = await firstRouteDriverIds(db, drivers.map((d) => d.id), date);
  for (const d of drivers) {
    const truck = trucks.get(d.id) || null;
    const r = readiness(truck);
    const capacity = r.capacity;
    const cur = load.get(d.id) ||
      { je: 0, stops: 0, minutes: 0, approved: false, commitments: 0,
        hasThisOrder: false, lines: [] };

    /* If this order is already theirs, it is not "adding" anything. */
    const alreadyMine = !!cur.hasThisOrder;
    const baseLines = (cur.lines || []).filter((l) => l.id !== orderId);
    const baseJe = baseLines.reduce((n, l) => n + l.je, 0);
    const baseStops = alreadyMine ? cur.stops - 1 : cur.stops;
    const baseMinutes = alreadyMine ? cur.minutes - (orderMinutes || 0) : cur.minutes;

    const loadsBefore = loadsOf(baseLines, capacity);
    const loadsAfter = loadsOf(baseLines.concat([{ id: orderId, je: orderJe }]), capacity);
    const addsReload = loadsBefore !== null && loadsAfter !== null &&
      loadsAfter > Math.max(1, loadsBefore || 1);
    /* A customer bigger than the whole truck is not a "reload" — they cannot be
       carried at all, and saying "would add a barn reload" would be a lie. */
    const tooBig = capacity !== null && orderJe > capacity + 0.0001;

    /* WHY THIS DRIVER IS OR IS NOT A CHOICE. Availability first, because it is
       the one thing no amount of capacity can substitute for. */
    const blockers = [];
    const availability = String(d.availability || 'NOT_ASKED').toUpperCase();
    if (availability === 'NO') {
      blockers.push({ kind: 'AVAILABILITY', what: 'Said no for this day',
        action: 'CHANGE AVAILABILITY' });
    } else if (availability !== 'YES') {
      blockers.push({ kind: 'AVAILABILITY', what: 'Has not answered about this day',
        action: 'ASK OR RECORD' });
    }
    /* TRAINING IS NOT A BLOCKER (owner 2026-10-17). A new driver can be picked; his row says
       FIRST ROUTES: RIDE-ALONG WITH LYLE so Lyle knows to go with him. */
    const isFirst = firstRoutes.has(String(d.id));
    if (!d.connected_devices) {
      blockers.push({ kind: 'PHONE', what: 'No connected phone',
        action: 'CONNECT PHONE' });
    }
    /* AN UNMEASURED TRUCK DOES NOT HIDE A DRIVER (5.0H.20, Parts 2 and 3).

       This made the truck a BLOCKER, which put the driver behind "why not the
       others" and out of the two-tap flow. On a roster where nobody has
       recorded a truck — production, today — that made the whole assignment
       screen unusable: no recommended drivers, no other available drivers, and
       a customer who looked unassignable.

       Assigning is a draft decision; approving is the safety decision. So an
       unmeasured truck is a CAPACITY-UNVERIFIED driver who can be picked, with
       the fact stated on their row and a one-tap repair beside it — and the
       approval still refuses until it is recorded. What is never said is that
       the load fits, because there is no number to compare it against. */
    const capacityUnknown = !r.ready && r.evidence !== 'OK' && capacity === null;
    if (!r.ready && !capacityUnknown) {
      blockers.push({ kind: 'TRUCK', what: r.what || 'Truck capacity unknown',
        action: r.action || 'FIX TRUCK' });
    }
    if (tooBig) {
      blockers.push({ kind: 'TOO_BIG',
        what: 'This order is ' + (Math.round(orderJe * 100) / 100) +
          ' Junior-equivalents and their truck holds ' + capacity +
          '. HSF\u2019s plan brings an order like this in trips by one driver; assigning it by hand cannot.',
        action: 'USE HSF\u2019S PLAN (TRIPS) OR ANOTHER TRUCK' });
    }
    if (cur.approved) {
      blockers.push({ kind: 'APPROVED',
        what: 'Their day is already approved and sent',
        action: 'REPLAN THE DAY' });
    }

    const eligible = blockers.length === 0;
    const addedMinutes = orderMinutes || 0;

    /* THE ONE LINE UNDER THE NAME. Plain English, and it says the consequence
       rather than a score. */
    let fitLine;
    if (!eligible) fitLine = blockers[0].what;
    else if (capacity === null) fitLine = 'CAPACITY NOT YET VERIFIED';
    else if (addsReload) fitLine = 'Would add a barn reload';
    else fitLine = 'Fits the current load';

    options.push({
      driver_id: d.id,
      driver_name: d.display_name,
      availability,
      eligible,
      already_assigned: alreadyMine,
      capacity_juniors: capacity,
      assigned_stops: baseStops,
      assigned_je: Math.round(baseJe * 100) / 100,
      loads_before: loadsBefore,
      loads_after: loadsAfter,
      adds_reload: addsReload,
      /* Room left in the LAST load after this one goes on: what decides whether
         the next customer needs another trip. */
      capacity_remaining_after: capacity === null ? null
        : (function () {
            const packed = packLoads(
              baseLines.concat([{ id: orderId, je: orderJe }]), capacity);
            const last = packed.perLoad[packed.perLoad.length - 1] || 0;
            return Math.round(Math.max(0, capacity - last) * 100) / 100;
          })(),
      added_minutes: addedMinutes,
      added_labor_cents: Math.round((addedMinutes / 60) * LABOR_RATE_CENTS_PER_HOUR),
      estimated_minutes_after: baseMinutes + addedMinutes,
      time_commitments_carried: cur.commitments,
      departure_ready: (rdyByDriver.get(d.id) || {}).ready === true,
      preferred: order.preferred_driver_id === d.id,
      trained: isTrained(d),
      first_routes: isFirst,
      ride_along: isFirst ? RIDE_ALONG_WORDS : null,
      fit: fitLine,
      /* Every detail Harlan might want, none of it in the way. */
      /* True of a driver who can be picked but whose truck is unmeasured. The
         assignment happens; the day cannot be approved until this is repaired. */
      capacity_unverified: eligible && capacity === null,
      needs_truck_action: capacity === null ? 'ENTER TRUCK INFO' : null,
      detail: [
        baseStops + ' stop' + (baseStops === 1 ? '' : 's') + ' assigned',
        capacity === null
          ? 'HSF does not know how much this truck safely carries'
          : (Math.round(Math.max(0, capacity -
              (packLoads(baseLines.concat([{ id: orderId, je: orderJe }]), capacity)
                .perLoad.slice(-1)[0] || 0)) * 10) / 10) +
            ' Junior-equivalents left in this load',
        addedMinutes ? 'Adds about ' + addedMinutes + ' minutes of work' : null,
        addsReload ? 'Needs a second trip to the barn' : null,
        isFirst ? RIDE_ALONG_WORDS : null
      ].filter(Boolean),
      blockers
    });
  }

  /* THE ORDER OF THE LIST IS THE RECOMMENDATION.

     Preference is a tiebreak, never a trump: an order that names a driver who
     would need a reload is still worse than one that fits, and the Operator can
     always scroll. Fewest reloads first, then most room left, then the lighter
     day — which is the balance Part 10 asks for without any weights to tune. */
  const rank = (a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    /* Evidenced capacity ahead of unknown, always. */
    if (a.capacity_unverified !== b.capacity_unverified) {
      return a.capacity_unverified ? 1 : -1;
    }
    if (a.adds_reload !== b.adds_reload) return a.adds_reload ? 1 : -1;
    if (a.preferred !== b.preferred) return a.preferred ? -1 : 1;
    const ra = a.capacity_remaining_after, rb = b.capacity_remaining_after;
    if (ra !== null && rb !== null && Math.abs(rb - ra) > 0.01) return rb - ra;
    if (a.estimated_minutes_after !== b.estimated_minutes_after) {
      return a.estimated_minutes_after - b.estimated_minutes_after;
    }
    /* Between equals, the driver marked trained first. A preference, never a filter. */
    if (a.trained !== b.trained) return a.trained ? -1 : 1;
    return String(a.driver_name).localeCompare(String(b.driver_name));
  };

  const eligible = options.filter((o) => o.eligible).sort(rank);
  const blocked = options.filter((o) => !o.eligible).sort(rank);

  /* RECOMMENDED is the ones that genuinely fit — never a fixed top-N, because
     "recommended" has to mean something. If nothing fits, nothing is
     recommended and the screen says why. */
  /* RECOMMENDED MEANS PROVEN FIT.

     A driver whose truck has never been measured cannot be recommended — there
     is nothing to recommend them on. They remain pickable, under OTHER
     AVAILABLE, with the reason on the row: known capacity ranks ahead of
     unknown, which is what Part 4 asks for. */
  const recommended = eligible.filter((o) => !o.adds_reload && !o.capacity_unverified);
  const otherAvailable = eligible.filter((o) => o.adds_reload || o.capacity_unverified);

  return ok({
    delivery_date: date,
    order: {
      order_id: order.id,
      customer_name: order.customer_name,
      junior_equivalents: Math.round(orderJe * 100) / 100,
      service_minutes: orderMinutes,
      amount_due_cents: order.finalized_amount_cents !== null &&
                        order.finalized_amount_cents !== undefined
        ? Number(order.finalized_amount_cents)
        : order.amount_due_cents,
      time_commitment: order.time_commitment || null,
      time_window: order.time_window || null,
      revision: order.revision,
      currently_with: (placed.find((p) => p.order_id === orderId) || {}).driver_id || null
    },
    recommended,
    other_available: otherAvailable,
    blocked,
    counts: {
      recommended: recommended.length,
      other_available: otherAvailable.length,
      blocked: blocked.length
    },
    /* When nothing fits, say what would fix it rather than showing an empty
       list and leaving Harlan to work it out. */
    /* Everything Harlan needs to know about the pick he is about to make. */
    capacity_unverified_count: eligible.filter((o) => o.capacity_unverified).length,
    nothing_fits: recommended.length === 0 && otherAvailable.length === 0
      ? {
          what: 'No available driver can take this order as things stand.',
          why: blocked.length
            ? blocked[0].driver_name + ' and ' + Math.max(0, blocked.length - 1) +
              ' other(s) are blocked: ' + blocked[0].fit
            : 'Nobody has said yes to this day yet.',
          fix: 'Record availability, or fix a truck, then try again.'
        }
      : null,
    stop_order_note: 'CAPACITY AND WORKLOAD SUGGESTION, NOT ROAD ORDER'
  });
});
