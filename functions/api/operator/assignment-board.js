/* /api/operator/assignment-board — everything the Operator needs to assign a
   Saturday, in ONE date-scoped response (5.0H.15, Gate 1).

   Two defects made this necessary, and both were about reading the wrong set:

     THE DATE WAS NOT IN THE QUERY. The board called
     `/operator/orders?unassigned=1` with no date at all, and the orders list
     does not filter by date anyway — verified directly: `?date=` returns the
     same 200 rows whatever you pass, because 200 is the cap, not a filter. So
     a selected Saturday could show work belonging to another date, and could
     hide the order being looked for once the table grew past the cap.

     ONE SCREEN WAS THREE REQUESTS. Orders, drivers and the plan were fetched
     separately, so a slow response for an old date could paint over a newer
     one. One request per selected date cannot race itself.

   The date is authoritative through COALESCE(planned_date, requested_date),
   the same expression the eligibility service, the input hash and the 0018
   triggers use — so "which Saturday is this order on" has exactly one answer
   in this system.

     GET ?date=YYYY-MM-DD */

import { handler, ok, badRequest, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { getActiveStandards, forWood } from '../../_lib/standards.mjs';
import { woodContext } from '../../_lib/wood-type.mjs';
import { readItems, itemsSummary, canonicalPricing } from '../../_lib/order-items.mjs';
import { trucksByDriver, allTrucksByDriver, dayTruckChoices, describeTruck, readiness, chosenByWords, planningCapacityOf } from '../../_lib/trucks.mjs';
import { deliveryStatesForDate } from '../../_lib/delivery-state.mjs';
import { readinessForDrivers } from '../../_lib/readiness.mjs';
import { packLoads } from '../../_lib/loads.mjs';
import { checkCommitments } from '../../_lib/commitments.mjs';
import { validateDeliveryWindow } from '../../_lib/delivery-window.mjs';
import { DRIVES_SQL_BARE } from '../../_lib/roles.mjs';
import { firstRouteDriverIds, isTrained, RIDE_ALONG_WORDS } from '../../_lib/first-routes.mjs';
import { serviceMinutesForItems, serviceMinutesFor, defaultAssumptions, juniorEquivalent }
  from '../../_lib/optimizer/adapter.mjs';

const LABOR_RATE_CENTS_PER_HOUR = 1600;

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
    return badRequest('date=YYYY-MM-DD is required — this board is always about one day');
  }

  const std = await getActiveStandards(db);
  const assumptions = defaultAssumptions();

  /* ---- every order whose EFFECTIVE date is this one, and no other ---- */
  const { results: orders = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.title, o.phone, o.address, o.package, o.service,
            o.custom_pieces, o.amount_due_cents, o.amount_override_cents,
            o.order_status, o.requested_date, o.planned_date, o.revision,
            o.time_window, o.time_commitment, o.expected_home,
            o.preferred_driver_id, o.notes, o.wood_type,
            d.display_name AS preferred_driver_name,
            s.id AS stop_id, s.stop_sequence, s.status AS stop_status,
            s.finalized_amount_cents,
            r.id AS route_id, r.driver_id AS route_driver_id, r.status AS route_status,
            r.version AS route_version,
            rd.display_name AS route_driver_name
       FROM orders o
       LEFT JOIN drivers d ON d.id = o.preferred_driver_id
       /* ONE ROW PER ORDER, PROVEN BY CONSTRUCTION (5.0H.19).

          5.0H.15 scoped the route join to a live route on this date, which
          fixed a stop from another date being shown as this date's assignment.
          It left a worse bug behind: the routes join was written as
          LEFT JOIN routes r ON r.route_date = ? with NO correlation to the
          order, so it joined EVERY route on the day to EVERY order. With one driver that is invisible. With eight drivers on
          a 22-order Saturday the board returned 176 cards — every customer
          listed eight times — and the "every order exactly once" promise at the
          bottom of this payload was simply false.

          The stop is now selected by a correlated subquery that can return at
          most one row, and the route is reached THROUGH that stop. An order with
          no stop on this date joins to nothing and is UNASSIGNED, which is the
          truthful answer. */
       LEFT JOIN route_stops s ON s.id = (
              SELECT s2.id FROM route_stops s2
                JOIN routes r2 ON r2.id = s2.route_id
               WHERE s2.order_id = o.id
                 AND r2.route_date = ?
                 AND r2.status != 'CANCELED'
                 AND s2.status != 'CANCELED'
               ORDER BY s2.created_at DESC, s2.id DESC
               LIMIT 1)
       LEFT JOIN routes r ON r.id = s.route_id
       LEFT JOIN drivers rd ON rd.id = r.driver_id
      WHERE COALESCE(o.planned_date, o.requested_date) = ?
        AND o.archived_at IS NULL AND o.pre_cutover = 0
        AND o.practice_session_id IS NULL
      ORDER BY o.customer_name`
  ).bind(date, date).all();

  /* Orders with no date at all — a real repair queue, deliberately NOT shown
     as though they were on this Saturday. */
  const { results: dateNeeded = [] } = await db.prepare(
    `SELECT id, customer_name, package, service, order_status
       FROM orders
      WHERE planned_date IS NULL AND requested_date IS NULL
        AND archived_at IS NULL AND pre_cutover = 0
        AND order_status NOT IN ('COMPLETED', 'CANCELED')
        AND practice_session_id IS NULL
      ORDER BY created_at DESC`
  ).all();

  /* ---- candidate drivers, with everything that decides eligibility ---- */
  const { results: drivers = [] } = await db.prepare(
    `SELECT d.id, d.display_name, d.phone, d.training_status, d.driver_tier, d.created_at, d.preferred_group,
            (SELECT response FROM driver_availability a
              WHERE a.driver_id = d.id AND a.delivery_date = ?) AS availability,
            (SELECT requested_start FROM driver_availability a
              WHERE a.driver_id = d.id AND a.delivery_date = ?) AS avail_start,
            (SELECT estimated_end FROM driver_availability a
              WHERE a.driver_id = d.id AND a.delivery_date = ?) AS avail_end,
            (SELECT end_is_hard FROM driver_availability a
              WHERE a.driver_id = d.id AND a.delivery_date = ?) AS avail_end_hard,
            (SELECT second_start FROM driver_availability a
              WHERE a.driver_id = d.id AND a.delivery_date = ?) AS avail_second_start,
            (SELECT second_end FROM driver_availability a
              WHERE a.driver_id = d.id AND a.delivery_date = ?) AS avail_second_end,
            (SELECT end_measure FROM driver_availability a
              WHERE a.driver_id = d.id AND a.delivery_date = ?) AS avail_end_measure,
            (SELECT COUNT(*) FROM driver_devices dv
              WHERE dv.driver_id = d.id AND dv.active = 1) AS connected_devices
       FROM drivers d
      WHERE d.active = 1 AND ${DRIVES_SQL_BARE} AND d.practice_session_id IS NULL
      ORDER BY d.display_name`
  ).bind(date, date, date, date, date, date, date).all();

  /* DID THE CHANGE REACH THEM? (5.0H.57, Parts 40-41.)
     After SEND CHANGE this is the only question Harlan has, and until now the
     board could not answer it — a paired phone is not a delivered route. */
  const delivery = await deliveryStatesForDate(db, date).catch(() => new Map());
  const routeOfDriver = new Map();
  {
    const { results = [] } = await db.prepare(
      `SELECT id, driver_id FROM routes WHERE route_date = ? AND status = 'APPROVED'`
    ).bind(date).all().catch(() => ({ results: [] }));
    for (const r of results) routeOfDriver.set(r.driver_id, r.id);
  }

  const trucks = await trucksByDriver(db, { date });
  /* WHAT EACH DRIVER COULD BRING (5.0H.56 continuation, Item 2).

     `trucks` is what they ARE bringing — one truck, or nothing when a driver
     has several and nobody has chosen. That is the right input for capacity and
     it is deliberately empty in the ambiguous case. But the screen has to ASK
     the question, and a question needs its options, so the full list comes
     along too. Almost every driver has one truck and will never see any of
     this. */
  const allTrucks = await allTrucksByDriver(db, {});
  /* WHO SAID WHICH TRUCK (truck-pick-1): the driver now answers on his phone as well as Lyle here. Either answer
     plans the same; the board only says whose it was ("Lowell chose"). */
  const dayChoices = await dayTruckChoices(db, date);

  /* ---- shape each order once ---- */
  const cards = [];
  /* Each order in its own wood (wood-type-1): the board's truck fill agrees with the planner's. */
  const wood = await woodContext(db);
  for (const o of orders) {
    const items = await readItems(db, o.id);
    const oWood = wood.of({ wood_type: o.wood_type, planned_date: date });
    const ostd = forWood(std, oWood);
    const pricing = await canonicalPricing(db, o, std, oWood);
    const je = items.length
      ? items.reduce((n, it) => n + it.quantity *
          juniorEquivalent(it.package, ostd, it.custom_pieces), 0)
      : juniorEquivalent(o.package, ostd, o.custom_pieces);
    const serviceMinutes = items.length
      ? serviceMinutesForItems(items.map((i) => ({
          package: i.package, quantity: i.quantity, custom_pieces: i.custom_pieces })),
          o.service, assumptions, std)
      : serviceMinutesFor(o.package, o.service, assumptions);

    /* ONE state, never two. An order is in exactly one place. */
    let state = 'UNASSIGNED';
    if (o.order_status === 'CANCELED') state = 'CANCELED';
    else if (o.order_status === 'COMPLETED' || o.stop_status === 'COMPLETE') state = 'COMPLETE';
    else if (o.route_id && o.route_status === 'APPROVED') state = 'APPROVED';
    else if (o.route_id) state = 'DRAFT';

    /* The single most important blocker, not a list to read. */
    let blocker = null;
    if (!o.address) {
      blocker = { what: 'No address', who: 'The Operator adds it from the order',
                  action: 'ADD ADDRESS' };
    } else if (!o.phone) {
      blocker = { what: 'No phone number', who: 'The Operator adds it',
                  action: 'ADD PHONE' };
    }

    cards.push({
      order_id: o.id,
      customer_name: o.customer_name,
      title: o.title,
      items_summary: items.length ? itemsSummary(items) : (o.package || 'UNKNOWN'),
      items: items.map((i) => ({ package: i.package, quantity: i.quantity,
        custom_pieces: i.custom_pieces, seq: i.seq })),
      junior_equivalents: Math.round(je * 100) / 100,
      service: o.service,
      service_minutes: serviceMinutes,
      /* THE MONEY ON THE CARD IS THE MONEY THE CUSTOMER OWES (5.0H.19).

         This showed `pricing.amount_due_cents` — the order re-priced against
         TODAY'S standards. Change a package price and every Saturday already on
         the books silently changed value on this screen, while the customer's
         quote and the money screen (which reads the stored amount) did not
         move. Two numbers for one order, one of them not owed by anybody.

         The stored amount is the quote. The recomputed one is kept beside it,
         and only surfaces as DRIFT when they disagree — which is a real thing
         for the Operator to look at, not a number to bill from. */
      /* ONCE A DAY IS APPROVED, THE STOP'S FINALIZED AMOUNT IS THE AMOUNT
         (5.0H.21, Part 2).

         This read the order's quote and summed it into the day header. For an
         order corrected in the driveway that is the PRE-correction price, so
         this header said the Saturday was worth one figure while MONEY, the
         ledger and day-economics said another — the same disagreement the
         finalized column exists to end, surviving on the screen the Operator
         plans the day from. An order not yet on a route has no finalized amount
         and correctly falls back to its quote. */
      amount_due_cents: o.finalized_amount_cents !== null &&
                        o.finalized_amount_cents !== undefined
        ? Number(o.finalized_amount_cents)
        : (o.amount_due_cents === null || o.amount_due_cents === undefined
            ? pricing.amount_due_cents : Number(o.amount_due_cents)),
      priced_today_cents: pricing.amount_due_cents,
      price_drift: (o.amount_due_cents !== null && o.amount_due_cents !== undefined &&
        Number(o.amount_due_cents) !== Number(pricing.amount_due_cents))
        ? { quoted_cents: Number(o.amount_due_cents),
            today_cents: Number(pricing.amount_due_cents),
            what: 'This order was quoted at a different price than today\'s ' +
              'standards would give. The quote is what the customer owes.' }
        : null,
      effective_date: date,
      date_source: o.planned_date ? 'PLANNED' : 'REQUESTED',
      time_commitment: o.time_commitment || null,
      time_window: o.time_window || null,
      /* Short area context — the street and town, not the full line. */
      area: String(o.address || '').split(',').slice(-2).join(',').trim() || null,
      address: o.address,
      preferred_driver_id: o.preferred_driver_id,
      preferred_driver_name: o.preferred_driver_name,
      state,
      assigned_driver_id: o.route_driver_id || null,
      assigned_driver_name: o.route_driver_name || null,
      route_id: o.route_id || null,
      /* The version the screen was drawn from, so a structural change can be
         refused when a second device moved something first. */
      route_version: o.route_version === null || o.route_version === undefined
        ? null : Number(o.route_version),
      stop_id: o.stop_id || null,
      stop_sequence: o.stop_sequence || null,
      revision: o.revision,
      blocker
    });
  }

  /* ---- what each driver is currently carrying in the draft ---- */
  const loadByDriver = new Map();
  for (const c of cards) {
    if (!c.assigned_driver_id || c.state === 'CANCELED') continue;
    const cur = loadByDriver.get(c.assigned_driver_id) ||
      { je: 0, stops: 0, minutes: 0 };
    cur.je += c.junior_equivalents;
    cur.stops += 1;
    cur.minutes += c.service_minutes || 0;
    loadByDriver.set(c.assigned_driver_id, cur);
  }

  /* One query for the whole roster's readiness, not one per driver. */
  const readinessByDriver = await readinessForDrivers(db, drivers.map((d) => d.id), date);
  /* Who is on his first routes (owner 2026-10-17): said on his row, never a blocker. */
  const firstRoutes = await firstRouteDriverIds(db, drivers.map((d) => d.id), date);

  const driverRows = [];
  for (const d of drivers) {
    const truck = trucks.get(d.id) || null;
    const myTrucks = allTrucks.get(d.id) || [];
    const needsTruckChoice = myTrucks.length > 1 && !truck;
    const r = readiness(truck);
    const load = loadByDriver.get(d.id) || { je: 0, stops: 0, minutes: 0 };
    const rdy = readinessByDriver.get(d.id) || { ready: false, summary: 'Not checked yet.' };

    const blockers = [];
    const availability = String(d.availability || 'NOT_ASKED').toUpperCase();
    if (availability !== 'YES') {
      blockers.push({ kind: 'AVAILABILITY',
        what: availability === 'NO' ? 'Said no for this day' : 'Has not answered',
        who: 'The Operator asks; the driver answers', action: 'ASK OR RECORD' });
    }
    /* TRAINING IS NOT A BLOCKER (owner 2026-10-17: "That clear shouldn't exist"). A driver who has
       never finished a delivery carries `ride_along` below instead, and can be planned and approved. */
    if (!d.connected_devices) {
      blockers.push({ kind: 'PHONE', what: 'No connected phone',
        who: 'They ask for access; you approve it', action: 'CONNECT PHONE' });
    }
    if (needsTruckChoice) {
      /* ONE EXTRA CHOICE, AND ONLY FOR THE DRIVER WHO HAS ONE TO MAKE. This
         replaces the generic truck blocker because "no truck" is the wrong
         sentence for somebody who has two — it reads as a missing record when
         the missing thing is an answer. */
      blockers.push({ kind: 'TRUCK_CHOICE',
        what: 'Has ' + myTrucks.length + ' trucks — nobody has said which one is coming',
        who: 'You pick it, or the driver confirms it at the barn',
        action: 'PICK THE TRUCK' });
    } else if (!r.ready) {
      blockers.push({ kind: 'TRUCK', what: r.what, who: r.who, action: r.action });
    }

    const capacity = r.capacity;

    /* HOW MANY LOADS, BY LOADING RATHER THAN BY DIVIDING (5.0H.19).

       This was ceil(total JE / capacity). Wood does not divide: a truck holding
       3 with three customers of 2 each is 2 loads by arithmetic and 3 by
       loading. The commit walks the stops; so does this now, using the same
       function, so the header cannot say one barn reload while the driver's
       phone shows two. */
    const mine = cards
      .filter((c) => c.assigned_driver_id === d.id && c.state !== 'CANCELED')
      .sort((a, b) => (a.stop_sequence || 0) - (b.stop_sequence || 0))
      .map((c) => ({ id: c.order_id, je: c.junior_equivalents }));
    const packed = packLoads(mine, capacity);
    const loads = capacity ? Math.max(1, packed.loads) : null;
    driverRows.push({
      driver_id: d.id,
      driver_name: d.display_name,
      /* For "Tell him he isn't needed" (operator-walkthrough-fixes-1): the text goes to this number. Operator-only. */
      phone: d.phone || null,
      /* When they joined the roster, so a list of people nobody has asked yet can
         put the newest first — the driver being set up this week (5.0H.81D). */
      created_at: d.created_at || null,
      /* THE FIRST WAVE (5.0H.85): who Lyle asks first. Outreach order only; it
         never decides who can be planned or who gets a delivery. */
      preferred_group: !!d.preferred_group,
      availability,
      /* WHEN THEY SAID THEY CAN WORK (5.0H.81D), so the planning screen can say
         "YES · until 5:45" in the line it already shows, without a second read.
         An end the driver has to keep is marked apart from an estimate. */
      available_from: d.avail_start || null,
      available_until: d.avail_end || null,
      until_is_hard: !!d.avail_end_hard,
      /* day-recovery-1: LAST_DELIVERY ("till 4" and he goes home, the default) or BACK_AT_BARN. */
      end_measure: String(d.avail_end_measure || '').toUpperCase() === 'BACK_AT_BARN' ? 'BACK_AT_BARN' : 'LAST_DELIVERY',
      /* THE WINDOW AFTER A GAP (schedule-calendar-1, 0107), for the availability sheet's second window. */
      second_from: d.avail_second_start || null,
      second_until: d.avail_second_end || null,
      trained: isTrained(d),
      /* FIRST ROUTES: RIDE-ALONG WITH LYLE. Information for Lyle, never a reason to leave him out. */
      first_routes: firstRoutes.has(String(d.id)),
      ride_along: firstRoutes.has(String(d.id)) ? RIDE_ALONG_WORDS : null,
      connected: !!d.connected_devices,
      truck_evidence: r.evidence,
      capacity_juniors: capacity,
      /* THE ONE EXTRA QUESTION, and the answer if it has been given. A driver
         with one truck gets `truck_choices: null` and nothing changes for
         them. */
      truck_id: truck ? truck.id : null,
      truck_described_as: truck ? describeTruck(truck) : null,
      needs_truck_choice: needsTruckChoice,
      truck_choices: myTrucks.length > 1
        ? myTrucks.map((t) => ({ id: t.id, described_as: describeTruck(t),
                                 /* What it carries, so PICK THE TRUCK can show which helps the day
                                    (operator-walkthrough-fixes-1). Null when it is not measured. */
                                 capacity_juniors: planningCapacityOf(t),
                                 chosen: !!(truck && truck.id === t.id) }))
        : null,
      truck_chosen_by: myTrucks.length > 1 && truck && dayChoices.get(d.id) ? dayChoices.get(d.id).chosen_by : null,
      truck_chosen_words: myTrucks.length > 1 && truck && dayChoices.get(d.id)
        ? chosenByWords(dayChoices.get(d.id).chosen_by, d.display_name) : null,
      assigned_je: Math.round(load.je * 100) / 100,
      assigned_stops: load.stops,
      /* Load bands the Operator can see BEFORE assigning one more. */
      loads_needed: loads,
      reloads: loads === null ? null : Math.max(0, loads - 1),
      /* Room left in the CURRENT load, which is the number that decides whether
         one more customer needs another trip to the barn. */
      capacity_remaining: capacity === null ? null
        : Math.round(Math.max(0,
            capacity - (packed.perLoad[packed.perLoad.length - 1] || 0)) * 100) / 100,
      /* A single stop bigger than the whole truck can never be loaded, however
         the arithmetic reads. Named so approval can refuse it. */
      oversized_stops: packed.oversized,
      estimated_minutes: load.minutes,
      estimated_labor_cents: Math.round((load.minutes / 60) * LABOR_RATE_CENTS_PER_HOUR),
      /* IN HARLAN'S WORDS, NOT SYNC VOCABULARY. "WORKING FROM IT" and "WAITING
         FOR THEIR PHONE" are sentences about a person; DOWNLOADED and
         route_version are facts about a database. The state string is already
         written that way in delivery-state.mjs, so it travels as-is. */
      route_delivery: (function () {
        /* `dl`, not `d` — the loop variable is the driver, and shadowing it here
           made this read the wrong object entirely. */
        const dl = delivery.get(routeOfDriver.get(d.id) || '') || null;
        return dl ? { state: dl.state, detail: dl.detail, version: dl.route_version,
                      needs_a_call: !!dl.needs_a_call,
                      waited_minutes: dl.waited_minutes === undefined ? null : dl.waited_minutes }
                  : null;
      })(),
      departure_ready: rdy.ready,
      departure_summary: rdy.summary,
      eligible: blockers.length === 0,
      blockers,
      /* Why this driver is where they are in the list, in one line. */
      reason: blockers.length === 0
        ? (capacity && load.je === 0
            ? 'Free, ' + capacity + ' JE of evidenced capacity'
            : capacity
              ? Math.round((capacity * (loads || 1) - load.je) * 10) / 10 +
                ' JE left before another barn reload'
              : 'Available and connected')
        : blockers[0].what
    });
  }

  /* Eligible first, then by how much room is left; blocked drivers keep their
     blocker visible rather than being a greyed-out row with no explanation. */
  driverRows.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    const room = (b.capacity_remaining || 0) - (a.capacity_remaining || 0);
    if (room) return room;
    /* Between equals, the driver marked trained first. A preference, never a filter. */
    return (a.trained === b.trained) ? 0 : (a.trained ? -1 : 1);
  });

  const assignable = cards.filter((c) => c.state === 'UNASSIGNED' || c.state === 'DRAFT');

  /* ---------------------------------------------------------------------
     THE ONE HEADER HARLAN READS FIRST (5.0H.19, Part 1).

     Six questions used to live on five screens: how many orders, what are they
     worth, who is available, how many barn reloads, what is unassigned, what is
     blocking the day. Computed here, once, from the same rows the cards below
     are built from — a header that disagreed with the list underneath it would
     be worse than no header.
     --------------------------------------------------------------------- */
  const live = cards.filter((c) => c.state !== 'CANCELED');
  const scheduledCents = live.reduce((n, c) => n + (Number(c.amount_due_cents) || 0), 0);
  const unassignedCards = cards.filter((c) => c.state === 'UNASSIGNED');
  const atRiskCents = unassignedCards.reduce(
    (n, c) => n + (Number(c.amount_due_cents) || 0), 0);

  /* EVERY ORDER WITH NOBODY ON IT EXPLAINS ITSELF (5.0H.24, Part 12).

     The screen showed `UNASSIGNED  2` — a number, in a warning colour, with the
     orders behind it rendered by a different function further down the page. So
     Harlan learned that two customers had a problem and had to go and work out
     which two, and then work out why for himself.

     The reason is knowable here: this function already has every driver's
     availability, training, truck evidence and remaining room in the current
     load. Saying it costs nothing and turns a number into a task.

     Ordered by how much money is sitting on it, because if only one gets fixed
     before Saturday it should be the expensive one. */
  const availableForWork = driverRows.filter(
    (d) => d.availability === 'YES' && d.trained);
  const withKnownCapacity = availableForWork.filter((d) => d.capacity_juniors !== null);

  const whyUnplaced = (c) => {
    const need = Number(c.junior_equivalents) || 0;

    if (!availableForWork.length) {
      return driverRows.some((d) => d.availability === 'YES')
        ? { why: 'Nobody who has said they can drive is trained yet.',
            action: 'WHO\u2019S DRIVING' }
        : { why: 'Nobody has said they can drive this day yet.',
            action: 'WHO\u2019S DRIVING' };
    }
    if (!withKnownCapacity.length) {
      return { why: 'No driver who can drive has a truck we know the size of.',
               action: 'SAY WHAT A TRUCK CAN CARRY' };
    }
    const roomiest = withKnownCapacity.reduce((best, d) =>
      (best === null || (d.capacity_remaining || 0) > (best.capacity_remaining || 0)) ? d : best, null);
    const biggest = withKnownCapacity.reduce((best, d) =>
      (best === null || (d.capacity_juniors || 0) > (best.capacity_juniors || 0)) ? d : best, null);

    if (biggest && need > (biggest.capacity_juniors || 0) + 0.0001) {
      return { why: 'This order is bigger than any truck we know the size of. ' +
                 'It needs splitting, or a truck somebody has measured.',
               action: 'SAY WHAT A TRUCK CAN CARRY' };
    }
    const unmeasured = availableForWork.filter((d) => d.capacity_juniors === null);
    if (unmeasured.length) {
      return { why: unmeasured.length === 1
                 ? unmeasured[0].driver_name + ' could take this, but we do not ' +
                   'know what his truck holds.'
                 : unmeasured.length + ' drivers could take this, but we do not ' +
                   'know what their trucks hold.',
               action: 'SAY WHAT A TRUCK CAN CARRY',
               driver_id: unmeasured[0].driver_id };
    }
    if (roomiest && need > (roomiest.capacity_remaining || 0) + 0.0001) {
      return { why: 'Every driver who can drive is full. Adding this would mean ' +
                 'another trip back to the barn.',
               action: 'FIND A DRIVER' };
    }
    if (c.time_commitment) {
      return { why: 'The time promised to this customer does not fit the routes ' +
                 'as they stand.',
               action: 'FIX THE TIME' };
    }
    return { why: 'Nobody has been given this one yet.', action: 'ASSIGN A DRIVER' };
  };

  const unassignedExplained = unassignedCards
    .map((c) => {
      const r = whyUnplaced(c);
      return {
        order_id: c.order_id || c.id,
        customer_name: c.customer_name,
        items_summary: c.items_summary || c.package || '',
        amount_due_cents: Number(c.amount_due_cents) || 0,
        amount_display: c.amount_due_display || null,
        junior_equivalents: c.junior_equivalents,
        why: r.why,
        action: r.action,
        driver_id: r.driver_id || null
      };
    })
    .sort((a, b) => b.amount_due_cents - a.amount_due_cents);
  const availableDrivers = driverRows.filter((d) => d.availability === 'YES');
  const carrying = driverRows.filter((d) => d.assigned_stops > 0);
  const totalReloads = carrying.reduce((n, d) => n + (d.reloads || 0), 0);

  /* A BLOCKER IS SOMETHING THAT STOPS THE DAY, not everything imperfect.
     A driver with no truck who is carrying nothing is not blocking anybody. */
  /* CAN THE DAY KEEP THE TIMES IT PROMISED (5.0H.19)?

     The header asked this question for three passes and nothing answered it.
     Walked per driver, in delivery order, against each customer's recorded
     commitment. A conflict is a blocker with a name, a time and a repair — the
     Operator should not have to work out that stop five arrives at one o'clock
     for somebody promised eleven. */
  const timeConflicts = [];
  const unparsedCommitments = [];
  for (const d of carrying) {
    const mine = cards
      .filter((c) => c.assigned_driver_id === d.driver_id && c.state !== 'CANCELED')
      .sort((a, b) => (a.stop_sequence || 0) - (b.stop_sequence || 0));
    if (!mine.length) continue;
    const packed = packLoads(
      mine.map((c) => ({ id: c.order_id, je: c.junior_equivalents })),
      d.capacity_juniors);
    const check = checkCommitments(
      mine.map((c) => ({ id: c.order_id, customer_name: c.customer_name,
        service_minutes: c.service_minutes, time_commitment: c.time_commitment })),
      { bandOf: (id) => packed.bands.get(id) || 1 });
    for (const c of check.conflicts) {
      timeConflicts.push({ ...c, driver_id: d.driver_id, driver_name: d.driver_name });
    }
    for (const u of check.unknown) {
      unparsedCommitments.push({ ...u, driver_name: d.driver_name });
    }
  }

  /* A WINDOW THAT CONTRADICTS ITSELF BLOCKS THE DAY (5.0H.58, Phase 2).

     Not a warning, and not the same thing as a commitment nobody could parse.
     "When the kids are home" is words a person should read; "not before 9 PM,
     not after 1 PM" is a promise no route can keep, and the planner's answer
     to it was to plan the customer as though they had said nothing at all.
     Named here, so Harlan sees it on the board before he approves rather than
     discovering it when a driver is in the driveway. */
  const impossibleWindows = [];
  for (const c of cards) {
    if (c.state === 'CANCELED') continue;
    const w = validateDeliveryWindow(c.time_commitment,
      { service_minutes: c.service_minutes });
    if (w.ok) continue;
    impossibleWindows.push({
      order_id: c.order_id, customer_name: c.customer_name,
      text: w.text, reason: w.code, says: w.says
    });
  }

  const dayBlockers = [];

  for (const w of impossibleWindows) {
    dayBlockers.push({ kind: 'TIME_COMMITMENT_IMPOSSIBLE',
      order_id: w.order_id, customer_name: w.customer_name,
      what: w.customer_name + ' has a delivery time no route can keep: "' + w.text + '"',
      who: w.customer_name,
      action: w.says });
  }


  /* CAPACITY IS THE LOUDEST BLOCKER, WITH THE MONEY ON IT (5.0H.20, Parts 5, 9).

     "Missing input" is not a thing anybody can act on. A driver carrying real
     customers whose truck nobody has measured gets their own entry: the name,
     what they are carrying, what it is worth, and the one screen that fixes it.

     The money is phrased NEEDS CAPACITY CONFIRMATION rather than at risk or
     lost. Nothing has fallen through — something has to be found out, and it is
     usually one text message. */
  const needsCapacity = [];
  for (const d of carrying) {
    if (d.capacity_juniors !== null && d.capacity_juniors !== undefined) continue;
    const mine = cards.filter((c) => c.assigned_driver_id === d.driver_id &&
      c.state !== 'CANCELED');
    const cents = mine.reduce((n, c) => n + (Number(c.amount_due_cents) || 0), 0);
    needsCapacity.push({
      driver_id: d.driver_id, driver_name: d.driver_name,
      stops: mine.length,
      demand_summary: mine.map((c) => c.items_summary).filter(Boolean).join(' + '),
      junior_equivalents: Math.round(
        mine.reduce((n, c) => n + c.junior_equivalents, 0) * 100) / 100,
      amount_cents: cents,
      amount_display: '$' + (cents / 100).toFixed(2),
      what: 'HSF does not yet know how much ' + d.driver_name +
        '\u2019s truck safely holds.',
      action: 'ENTER ' + String(d.driver_name).split(' ')[0].toUpperCase() +
        '\u2019S TRUCK'
    });
    dayBlockers.push({
      who: d.driver_name, driver_id: d.driver_id,
      what: 'Truck capacity unknown \u2014 ' + mine.length + ' delivery(s), ' +
        '$' + (cents / 100).toFixed(2) + ' needs capacity confirmation',
      why: 'HSF does not yet know how much that truck safely holds',
      action: 'ENTER TRUCK INFO', kind: 'CAPACITY_UNKNOWN' });
  }

  for (const c of timeConflicts) {
    dayBlockers.push({
      who: c.customer_name, order_id: c.stop_id, driver_id: c.driver_id,
      what: 'Promised ' + c.commitment + ', estimated arrival ' + c.estimated_arrival,
      why: c.driver_name + '\u2019s route reaches them outside the promise',
      action: c.fix, kind: 'TIME_CONFLICT' });
  }
  for (const d of carrying) {
    for (const b of d.blockers) {
      /* Capacity has its own richer entry above. */
      if (b.kind === 'TRUCK') continue;
      dayBlockers.push({
        who: d.driver_name, driver_id: d.driver_id,
        what: b.what, why: b.who, action: b.action, kind: b.kind });
    }
  }
  for (const c of live) {
    if (c.blocker) {
      dayBlockers.push({
        who: c.customer_name, order_id: c.order_id,
        what: c.blocker.what, why: c.blocker.who, action: c.blocker.action,
        kind: 'ORDER' });
    }
  }

  return ok({
    delivery_date: date,
    /* Part 1: the whole day in one card. */
    day: {
      orders: live.length,
      scheduled_revenue_cents: scheduledCents,
      scheduled_revenue_display: '$' + (scheduledCents / 100).toFixed(2),
      available_drivers: availableDrivers.length,
      drivers_carrying: carrying.length,
      reloads: totalReloads,
      unassigned: unassignedCards.length,
      /* The number is kept — some screens want a count — but it now travels
         with the customers behind it and the reason for each. */
      unassigned_list: unassignedExplained,
      at_risk_cents: atRiskCents,
      at_risk_display: '$' + (atRiskCents / 100).toFixed(2),
      /* WOOD (5.0H.43, owner policy).

         Deliberately not a blocker, not a task, and not counted among the
         things that need Harlan. The app has no idea how much split seasoned
         wood is in the barn and is not going to pretend otherwise by counting
         sticks or inferring stock from expenses.

         It is a standing reminder on a day that has work in it, which is where
         a person would want to see it, and it never asks to be acknowledged. */
      wood_reminder: live.length > 0 ? {
        heading: 'WOOD',
        note: 'Make sure enough split, seasoned wood is ready. Start buying more wood soon.',
        informational: true,
        blocks_approval: false
      } : null,
      blockers: dayBlockers.length,
      blocker_list: dayBlockers.slice(0, 12),
      /* WHO LYLE RIDES WITH (owner 2026-10-17): drivers carrying deliveries on this day who have never
         finished one. Informational, like the wood reminder: it never blocks the approval. */
      ride_alongs: carrying.filter((d) => d.first_routes).map((d) => ({
        driver_id: d.driver_id, driver_name: d.driver_name, says: RIDE_ALONG_WORDS,
        informational: true, blocks_approval: false })),
      time_conflicts: timeConflicts.length,
      /* Part 5: the exact repair, per driver, with the demand and the money. */
      needs_capacity: needsCapacity,
      needs_capacity_cents: needsCapacity.reduce((n, x) => n + x.amount_cents, 0),
      needs_capacity_display: '$' +
        (needsCapacity.reduce((n, x) => n + x.amount_cents, 0) / 100).toFixed(2),
      /* A commitment nobody could parse is NOT a satisfied commitment. It is
         reported so a person reads the words the customer was given. */
      commitments_not_understood: unparsedCommitments,
      /* Distinct from the above: these are contradictions, not wording. */
      impossible_windows: impossibleWindows,
      commitment_basis: 'Arrival times are estimated from the workload model — ' +
        'service time per stop, nominal minutes between houses, and the barn ' +
        'reload. There is no map or traffic in this.',
      accounted_for: live.length - unassignedCards.length,
      /* The one sentence that says whether the day can be sent. */
      can_approve: unassignedCards.length === 0 && dayBlockers.length === 0 &&
        live.length > 0,
      headline: live.length === 0
        ? 'Nothing is on this day yet.'
        : (unassignedCards.length === 0 && dayBlockers.length === 0
            ? live.length + ' of ' + live.length + ' orders accounted for.'
            : (live.length - unassignedCards.length) + ' of ' + live.length +
              ' orders accounted for' +
              (dayBlockers.length ? ', ' + dayBlockers.length + ' blocker(s)' : '') + '.')
    },
    /* Counted, not paginated: the Operator must be able to see that the total
       on screen is the total that exists. */
    totals: {
      orders_on_this_date: cards.length,
      unassigned: cards.filter((c) => c.state === 'UNASSIGNED').length,
      draft: cards.filter((c) => c.state === 'DRAFT').length,
      approved: cards.filter((c) => c.state === 'APPROVED').length,
      complete: cards.filter((c) => c.state === 'COMPLETE').length,
      canceled: cards.filter((c) => c.state === 'CANCELED').length,
      date_needed: dateNeeded.length,
      assignable: assignable.length,
      day_junior_equivalents:
        Math.round(assignable.reduce((n, c) => n + c.junior_equivalents, 0) * 100) / 100
    },
    orders: cards,
    date_needed: dateNeeded.map((o) => ({
      order_id: o.id, customer_name: o.customer_name, package: o.package,
      what: 'No date on this order yet.', action: 'SET A DATE' })),
    drivers: driverRows,
    eligible_drivers: driverRows.filter((d) => d.eligible).length,
    labor_rate_cents_per_hour: LABOR_RATE_CENTS_PER_HOUR,
    stop_order_note: 'CAPACITY AND WORKLOAD SUGGESTION, NOT ROAD ORDER',
    note: 'Every order whose effective date is ' + date + ', exactly once. ' +
      'Orders with no date at all are listed separately and are never shown as ' +
      'though they were on this day.'
  });
});
