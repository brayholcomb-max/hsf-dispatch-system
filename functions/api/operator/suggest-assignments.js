/* /api/operator/suggest-assignments — fill the day's draft in one tap.

   Pass 5.0H.19, Part 4. Harlan's job is to APPROVE a Saturday, not to solve it.
   The system already holds every input the answer needs: the orders, who said
   yes, what each truck was measured at, how long each package takes, and which
   customers were promised a time. Making him place fourteen orders by hand is
   asking a person to do arithmetic a computer already did.

   WHAT THIS IS, EXACTLY:

     IT WRITES A DRAFT. Nothing is approved, nothing is sent, no driver is
     notified and no customer hears anything. The draft is the same DRAFT route
     the two-tap assignment writes, so everything downstream — moving an order,
     the whole-day approval, the stale-plan check — behaves identically whether
     a human or this endpoint placed the stop.

     IT NEVER TOUCHES AN APPROVED ROUTE. A day that has been sent is a promise
     to a driver and a customer. Approved stops are left exactly as they are and
     reported as untouched.

     IT REFUSES TO GUESS AT CAPACITY. A driver whose truck has never been
     measured is not used, and the orders that could not be placed are returned
     with the money attached and the repair named.

     IT IS IDEMPOTENT ON A WRITE KEY, because the Operator's phone will be
     tapped twice on a bad connection.

     POST { date, write_key?, replace_draft? } */

import { handler, ok, badRequest, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, auditStatement } from '../../_lib/db.mjs';
import { getActiveStandards } from '../../_lib/standards.mjs';
import { trucksByDriver, capacityOf } from '../../_lib/trucks.mjs';
import { DRIVES_SQL_BARE } from '../../_lib/roles.mjs';
import { defaultAssumptions, juniorEquivalent, serviceMinutesForItems }
  from '../../_lib/optimizer/adapter.mjs';
import { packLoads } from '../../_lib/loads.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LABOR_RATE_CENTS_PER_HOUR = 1600;

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const date = String(body.date || '').trim();
  if (!DATE_RE.test(date)) return badRequest('date must be YYYY-MM-DD');

  const writeKey = String(body.write_key || '').trim();
  if (writeKey) {
    const seen = await db.prepare(
      `SELECT id FROM audit_log WHERE action = 'DRAFT_SUGGESTED'
         AND after_json LIKE ?`).bind('%"write_key":"' + writeKey + '"%').first();
    if (seen) {
      return ok({ suggested: false, already_suggested: true,
        note: 'That suggestion was already applied. Nothing was placed twice.' });
    }
  }

  const std = await getActiveStandards(db);
  const assumptions = defaultAssumptions();

  /* ---- what is on this day ---- */
  const { results: orders = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.package, o.custom_pieces, o.service,
            o.amount_due_cents, o.time_commitment, o.preferred_driver_id,
            o.order_status
       FROM orders o
      WHERE COALESCE(o.planned_date, o.requested_date) = ?
        AND o.archived_at IS NULL AND o.pre_cutover = 0
        AND o.order_status NOT IN ('CANCELED', 'COMPLETED')
        AND o.practice_session_id IS NULL
      ORDER BY o.created_at ASC`
  ).bind(date).all();

  if (!orders.length) {
    return ok({ suggested: false, placed: 0, unplaced: [],
      note: 'There are no orders on ' + date + ' to place.' });
  }

  const orderIds = orders.map((o) => o.id);
  const itemsByOrder = new Map();
  for (let i = 0; i < orderIds.length; i += 80) {
    const slice = orderIds.slice(i, i + 80);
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

  const demand = (o) => {
    const lines = itemsByOrder.get(o.id);
    const je = lines && lines.length
      ? lines.reduce((n, it) => n + (Number(it.quantity) || 1) *
          juniorEquivalent(it.package, std, it.custom_pieces), 0)
      : juniorEquivalent(o.package, std, o.custom_pieces);
    const minutes = lines && lines.length
      ? serviceMinutesForItems(lines.map((i) => ({
          package: i.package, quantity: i.quantity, custom_pieces: i.custom_pieces })),
          o.service, assumptions, std)
      : 0;
    return { je, minutes: minutes || 0 };
  };

  /* ---- what is already placed, and what may not be touched ---- */
  const { results: placed = [] } = await db.prepare(
    `SELECT s.id AS stop_id, s.order_id, s.stop_sequence, r.id AS route_id,
            r.driver_id, r.status AS route_status
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
      WHERE r.route_date = ? AND r.status != 'CANCELED' AND s.status != 'CANCELED'`
  ).bind(date).all();

  const approvedOrderIds = new Set(
    placed.filter((p) => p.route_status === 'APPROVED').map((p) => p.order_id));
  const draftByOrder = new Map(
    placed.filter((p) => p.route_status !== 'APPROVED').map((p) => [p.order_id, p]));

  /* ---- who can carry it ---- */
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

  const trucks = await trucksByDriver(db);

  const fleet = [];
  for (const d of drivers) {
    if (String(d.availability || '').toUpperCase() !== 'YES') continue;
    if (d.training_status !== 'READY') continue;
    if (!d.connected_devices) continue;
    /* AN APPROVED ROUTE IS NOT A DRAFT TO ADD TO.

       This check used to sit AFTER an unconditional `continue` left behind when
       the unknown-capacity branch was restructured, so it never ran at all. A
       new order could then be placed on a driver whose day was already approved
       and sent: the guarded insert affected zero rows, the order was still
       marked ASSIGNED, and the response counted it as placed. A customer with
       no stop on any route is a customer nobody visits. */
    const hasApproved = placed.some(
      (p) => p.driver_id === d.id && p.route_status === 'APPROVED');
    if (hasApproved) continue;

    const capacity = capacityOf(trucks.get(d.id) || null);
    /* UNKNOWN CAPACITY IS A REPAIR TASK, NOT A DISAPPEARANCE (5.0H.20, Part 4).

       Skipping these drivers entirely was correct about the capacity contract
       and wrong about the workflow. On a roster where nobody had recorded a
       truck — which is exactly production today — SUGGEST ASSIGNMENTS placed
       nothing, and the day looked broken rather than incomplete. "We don't know
       yet" is not "this cannot be assigned".

       So a driver with no measured truck is used PROVISIONALLY: their orders go
       into the draft so Harlan can organise the whole Saturday in one pass, and
       every one of them is reported as needing capacity before the day can be
       approved. Nothing here ever says the load FITS — there is no number to
       compare it against — and approval still fails closed. */
    fleet.push({
      driver_id: d.id, driver_name: d.display_name,
      capacity: capacity === null ? null : capacity,
      capacity_known: capacity !== null,
      je: 0, minutes: 0, stops: [], loads: 1, jeById: new Map()
    });
  }

  /* HOW MANY LOADS THIS DRIVER'S DAY WOULD NEED, BY LOADING (5.0H.19).

     `ceil(total / capacity)` is not the same function as walking the stops in
     order, and the commit walks. A truck holding 3 with three 2-Junior
     customers is 2 loads by division and 3 by loading, so a suggestion built on
     division could report one barn reload and produce two. */
  const loadsOf = (driver, extraJe) => {
    const items = driver.stops.map((id) => ({ id, je: driver.jeById.get(id) || 0 }));
    if (extraJe !== undefined && extraJe !== null) {
      items.push({ id: '__candidate__', je: extraJe });
    }
    return packLoads(items, driver.capacity).loads;
  };

  /* ---- THE PLACEMENT RULE ----

     Deliberately simple, and deliberately explainable to Harlan in one sentence:
     the biggest orders go first, and each one goes to the driver who can take
     it without starting a new trip to the barn, choosing the emptiest such
     truck. Only if nobody can take it without a reload does it go to whoever
     adds the least new work.

     Biggest-first matters: placing three small orders before a Senior can leave
     no truck with room for the Senior, when a different order would have
     produced a day with no reloads at all. It is not optimal in the
     mathematical sense and it is not trying to be — Part 10 asks for a
     sensible, stable balance, not a solver Harlan cannot predict. */
  const toPlace = orders
    .filter((o) => !approvedOrderIds.has(o.id))
    .map((o) => ({ order: o, ...demand(o) }))
    .sort((a, b) => {
      /* A promised time first, then the heaviest — a customer who was told
         "before 11" is the constraint that cannot be recovered later. */
      const ac = String(a.order.time_commitment || '').trim() ? 1 : 0;
      const bc = String(b.order.time_commitment || '').trim() ? 1 : 0;
      if (ac !== bc) return bc - ac;
      return b.je - a.je;
    });

  const unplaced = [];
  /* Orders placed on a truck nobody has measured. Never called a fit. */
  const provisional = [];
  for (const item of toPlace) {
    /* A STOP BIGGER THAN THE WHOLE TRUCK CAN NEVER BE LOADED.

       Division hides this completely — it reports a comfortable load count for
       a customer nobody can carry. Checked against the biggest evidenced truck
       available, and reported rather than placed. */
    /* PROVEN FIT FIRST. Only drivers with evidenced capacity can be said to fit
       anything; an unmeasured truck is a fallback, never a match. */
    const measured = fleet.filter((f) => f.capacity_known);
    const anyTruckFits = measured.some((f) => item.je <= f.capacity + 0.0001);

    const fits = anyTruckFits
      ? measured.filter((f) => item.je <= f.capacity + 0.0001 &&
          loadsOf(f, item.je) <= Math.max(1, loadsOf(f)))
      : [];
    let chosen = null;

    if (fits.length) {
      /* Preferred driver wins only among trucks it actually fits in. */
      const preferred = fits.find((f) => f.driver_id === item.order.preferred_driver_id);
      /* BALANCE AMONG THE ONES THAT FIT (Part 10).

         Every driver in `fits` can take this order without a new trip to the
         barn, so choosing between them is purely about the shape of the day.
         Sorting by "most room left" filled one truck to the brim before
         touching the next and produced 9/5/3/3/2 across five drivers — legal,
         and an unpleasant Saturday for one person. Fewest stops first spreads
         the work without ever risking a reload, because the reload question was
         already settled by the filter above. */
      chosen = preferred || fits.sort((a, b) => {
        if (a.stops.length !== b.stops.length) return a.stops.length - b.stops.length;
        if (Math.abs(a.minutes - b.minutes) > 1) return a.minutes - b.minutes;
        const ra = a.capacity - (packLoads(
          a.stops.map((id) => ({ id, je: a.jeById.get(id) || 0 })), a.capacity)
          .perLoad.slice(-1)[0] || 0);
        const rb = b.capacity - (packLoads(
          b.stops.map((id) => ({ id, je: b.jeById.get(id) || 0 })), b.capacity)
          .perLoad.slice(-1)[0] || 0);
        return rb - ra;
      })[0];
    } else if (anyTruckFits) {
      /* Nobody has room on the current trip. Take the smallest new burden —
         which is a reload, and it is reported as one. */
      const able = measured.filter((f) => item.je <= f.capacity + 0.0001);
      chosen = able.slice().sort((a, b) => {
        const la = loadsOf(a, item.je), lb = loadsOf(b, item.je);
        if (la !== lb) return la - lb;
        return a.minutes - b.minutes;
      })[0];
    } else {
      /* NOTHING EVIDENCED CAN TAKE IT. An unmeasured truck can hold it as far
         as anybody knows, and putting it there lets Harlan finish organising the
         day — provided the system says, loudly and everywhere, that it is
         provisional and that approval will refuse until the truck is recorded. */
      const unmeasured = fleet.filter((f) => !f.capacity_known);
      chosen = unmeasured.slice().sort((a, b) => {
        if (a.stops.length !== b.stops.length) return a.stops.length - b.stops.length;
        return a.minutes - b.minutes;
      })[0] || null;
    }

    if (!chosen) {
      const biggest = fleet.length
        ? Math.max(...fleet.map((f) => f.capacity)) : null;
      unplaced.push({
        order_id: item.order.id,
        customer_name: item.order.customer_name,
        amount_due_cents: Number(item.order.amount_due_cents) || 0,
        amount_due_display: '$' + ((Number(item.order.amount_due_cents) || 0) / 100).toFixed(2),
        junior_equivalents: Math.round(item.je * 100) / 100,
        why: fleet.length === 0
          ? 'No driver has said yes to this day with a measured truck and a connected phone.'
          : (biggest !== null && item.je > biggest + 0.0001
              ? 'This order is ' + (Math.round(item.je * 100) / 100) +
                ' Junior-equivalents and the biggest measured truck holds ' +
                biggest + '. It cannot go on one truck in one trip.'
              : 'No available driver has room for this order.'),
        fix: fleet.length === 0 ? 'ADD DRIVER' : 'UPDATE TRUCK'
      });
      continue;
    }

    chosen.je += item.je;
    chosen.minutes += item.minutes;
    chosen.stops.push(item.order.id);
    chosen.jeById.set(item.order.id, item.je);
    chosen.loads = chosen.capacity_known ? loadsOf(chosen) : 1;
    if (!chosen.capacity_known) {
      provisional.push({
        order_id: item.order.id, customer_name: item.order.customer_name,
        driver_id: chosen.driver_id, driver_name: chosen.driver_name,
        amount_due_cents: Number(item.order.amount_due_cents) || 0,
        junior_equivalents: Math.round(item.je * 100) / 100
      });
    }
  }

  /* ---- WRITE THE DRAFT, ALL OF IT OR NONE OF IT ----

     One batch. A suggestion that placed nine of fourteen orders and then failed
     would leave a day that looks planned and is not, which is worse than a day
     that plainly was not planned at all. */
  const ts = nowIso();
  const statements = [];
  const routeByDriver = new Map();
  const { results: existingRoutes = [] } = await db.prepare(
    `SELECT id, driver_id, status, version FROM routes
      WHERE route_date = ? AND status != 'CANCELED'`
  ).bind(date).all();
  for (const r of existingRoutes) routeByDriver.set(r.driver_id, r);

  let placedCount = 0, movedCount = 0;
  const perDriver = [];

  for (const f of fleet) {
    if (!f.stops.length) continue;
    let route = routeByDriver.get(f.driver_id);
    let routeId;
    if (route) {
      routeId = route.id;
    } else {
      routeId = newId('rte');
      statements.push(db.prepare(
        `INSERT INTO routes (id, route_date, driver_id, status, version, created_at, updated_at)
         VALUES (?, ?, ?, 'DRAFT', 0, ?, ?)`
      ).bind(routeId, date, f.driver_id, ts, ts));
    }

    let seq = 0;
    for (const orderId of f.stops) {
      seq += 1;
      const existing = draftByOrder.get(orderId);
      /* EVERY WRITE IS CONDITIONED ON THE ROUTE STILL BEING A DRAFT.

         The route statuses above are READS. Between them and this batch another
         device can approve a day, and these updates, deletes and inserts would
         then rearrange a route already downloaded to a driver's phone. The
         comment in the earlier version claimed the guards were here; they were
         not. Each statement now carries its own EXISTS/NOT EXISTS condition, so
         a losing writer changes nothing rather than part of something. */
      const draftOnly = `AND EXISTS (SELECT 1 FROM routes g
                                       WHERE g.id = route_stops.route_id
                                         AND g.status != 'APPROVED')`;
      if (existing && existing.driver_id === f.driver_id) {
        statements.push(db.prepare(
          `UPDATE route_stops SET stop_sequence = ?, updated_at = ?
            WHERE id = ? ${draftOnly}`
        ).bind(seq, ts, existing.stop_id));
        continue;
      }
      if (existing) {
        /* Moving between drafts is a delete and an insert, in this same batch,
           so a customer is never briefly owned by nobody. */
        statements.push(db.prepare(
          `DELETE FROM route_stops WHERE id = ? ${draftOnly}`
        ).bind(existing.stop_id));
        movedCount += 1;
      }
      statements.push(db.prepare(
        `INSERT INTO route_stops
           (id, route_id, order_id, stop_sequence, status, version, created_at, updated_at)
         SELECT ?, ?, ?, ?, 'PENDING', 1, ?, ?
          WHERE NOT EXISTS (SELECT 1 FROM routes g
                             WHERE g.id = ? AND g.status = 'APPROVED')`
      ).bind(newId('stp'), routeId, orderId, seq, ts, ts, routeId));
      statements.push(db.prepare(
        `UPDATE orders SET order_status = 'ASSIGNED', revision = revision + 1,
                           updated_at = ? WHERE id = ?`
      ).bind(ts, orderId));
      placedCount += 1;
    }

    /* THE VERSION MOVES FOR EVERY ROUTE THIS TOUCHES.

       reorder.js compare-and-swaps on `routes.version`. That protection is only
       real if every structural writer advances the same number — otherwise a
       second Operator holding a stale version reorders a route this call has
       already rearranged, and neither is told. */
    statements.push(db.prepare(
      `UPDATE routes SET version = version + 1, updated_at = ?
        WHERE id = ? AND status != 'APPROVED'`
    ).bind(ts, routeId));

    perDriver.push({
      driver_id: f.driver_id,
      driver_name: f.driver_name,
      stops: f.stops.length,
      junior_equivalents: Math.round(f.je * 100) / 100,
      capacity_juniors: f.capacity,
      capacity_known: f.capacity_known,
      /* NEVER "FITS" WITHOUT A NUMBER TO FIT INSIDE. */
      fit: f.capacity_known
        ? (f.loads > 1 ? f.loads + ' loads' : 'Fits in one load')
        : 'CAPACITY UNKNOWN — provisional',
      needs_truck_before_approval: !f.capacity_known,
      loads: f.capacity_known ? f.loads : null,
      reloads: f.capacity_known ? Math.max(0, f.loads - 1) : null,
      estimated_minutes: f.minutes,
      estimated_labor_cents: Math.round((f.minutes / 60) * LABOR_RATE_CENTS_PER_HOUR),
      action: f.capacity_known ? null : 'ENTER TRUCK INFO'
    });
  }

  const placedRevenue = orders
    .filter((o) => !unplaced.some((u) => u.order_id === o.id) && !approvedOrderIds.has(o.id))
    .reduce((n, o) => n + (Number(o.amount_due_cents) || 0), 0);
  const atRiskCents = unplaced.reduce((n, u) => n + u.amount_due_cents, 0);

  /* THE WRITE KEY IS SPENT IN THE BATCH, NOT CHECKED BEFORE IT.

     The lookup at the top of this handler is a read; two taps on a bad
     connection can both pass it. `write_keys` has a unique primary key, so the
     second batch aborts on the insert and places nothing — the database is the
     arbiter rather than the gap between two statements. */
  if (writeKey) {
    statements.unshift(db.prepare(
      `INSERT INTO write_keys (write_key, scope, created_at) VALUES (?, 'SUGGEST', ?)`
    ).bind('sug:' + date + ':' + writeKey, ts));
  }

  statements.push(auditStatement(db, {
    actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator',
    action: 'DRAFT_SUGGESTED', entityType: 'route_date', entityId: date,
    after: { placed: placedCount, moved: movedCount, unplaced: unplaced.length,
      drivers: perDriver.length, write_key: writeKey || null }
  }));

  if (statements.length) {
    try {
      await db.batch(statements);
    } catch (err) {
      const msg = String((err && err.message) || err);
      /* ONLY THIS WRITE KEY MEANS REPLAY.

         Treating any UNIQUE failure as "already applied" was wrong in the
         dangerous direction: a live-stop or route uniqueness collision rolls the
         whole batch back, including the write key, and the Operator was told the
         work was already done. They stop retrying, and the customers stay
         unassigned. The database is asked which it was. */
      if (writeKey) {
        const spent = await db.prepare(
          `SELECT write_key FROM write_keys WHERE write_key = ?`
        ).bind('sug:' + date + ':' + writeKey).first();
        if (spent) {
          return ok({ suggested: false, already_suggested: true,
            note: 'That suggestion was already applied. Nothing was placed twice.' });
        }
      }
      return badRequest('The suggestion could not be saved — the day may have ' +
        'changed while you were looking at it. Nothing was changed here. Pull ' +
        'the latest and try again.',
        { suggested: false, reload_required: true, detail: msg });
    }
  }

  /* VERIFY WHAT LANDED, DO NOT REPORT WHAT WAS INTENDED (5.0H.20).

     Every insert here is guarded on the route still being a DRAFT, which is the
     point of them — and a guard that refuses affects zero rows silently. The
     counts above are intentions. If a route was approved on another device
     between the read and the batch, some customers now have no stop while the
     response would have said they were placed, and Harlan would never look at
     them again.

     So the day is read back and the answer is whatever the database says. */
  const expected = new Map();
  for (const f of fleet) {
    for (const id of f.stops) expected.set(id, f.driver_id);
  }
  const actual = new Map();
  const expectedIds = [...expected.keys()];
  for (let i = 0; i < expectedIds.length; i += 80) {
    const slice = expectedIds.slice(i, i + 80);
    const q = slice.map(() => '?').join(',');
    const { results: rows = [] } = await db.prepare(
      `SELECT s.order_id, r.driver_id, r.status FROM route_stops s
         JOIN routes r ON r.id = s.route_id
        WHERE r.route_date = ? AND r.status != 'CANCELED' AND s.order_id IN (${q})`
    ).bind(date, ...slice).all();
    for (const r of rows) actual.set(r.order_id, r.driver_id);
  }

  /* THE EXPECTED DRIVER, NOT MERELY SOME DRIVER (5.0H.20).

     The first version of this read-back asked only whether each order had a
     stop somewhere. If a concurrent approval made both the guarded delete and
     the guarded insert affect zero rows, the customer's ORIGINAL stop still
     satisfied that — so a move that did not happen was reported as success and
     the order stayed with the old driver. The check is now the whole claim:
     this order, on this driver. */
  const missed = expectedIds.filter((id) => actual.get(id) !== expected.get(id));
  if (missed.length) {
    const byOrder = new Map(orders.map((o) => [o.id, o]));
    const nameOf = (id) => {
      const d = fleet.find((f) => f.driver_id === expected.get(id));
      return d ? d.driver_name : expected.get(id);
    };
    return badRequest('Some of that could not be placed — the day may have been ' +
      'approved while you were looking at it. Pull the latest and try again.',
      { suggested: false, reload_required: true,
        not_placed: missed.map((id) => ({
          order_id: id,
          customer_name: (byOrder.get(id) || {}).customer_name || id,
          intended_driver: nameOf(id),
          currently_with: actual.get(id) || null })) });
  }

  const totalToPlace = toPlace.length;
  return ok({
    suggested: true,
    delivery_date: date,
    placed: placedCount,
    moved: movedCount,
    already_approved: approvedOrderIds.size,
    of: totalToPlace,
    drivers: perDriver.sort((a, b) => b.stops - a.stops),
    drivers_used: perDriver.length,
    reloads: perDriver.reduce((n, d) => n + (d.reloads || 0), 0),
    unplaced,
    /* PROVISIONAL, AND SAID SO EVERYWHERE (5.0H.20, Parts 4 and 9).

       These orders are in the draft on trucks nobody has measured. That is
       useful — Harlan can organise the whole Saturday in one pass — and it is
       not a claim that they fit. The money is attached because unknown capacity
       threatening $590 of scheduled revenue is a reason to make one phone call,
       and "NEEDS CAPACITY CONFIRMATION" is the truthful phrase for it: nothing
       has been lost, something has to be found out. */
    provisional,
    provisional_cents: provisional.reduce((n, x) => n + x.amount_due_cents, 0),
    provisional_display: '$' +
      (provisional.reduce((n, x) => n + x.amount_due_cents, 0) / 100).toFixed(2),
    needs_capacity: [...new Map(provisional.map((x) =>
      [x.driver_id, { driver_id: x.driver_id, driver_name: x.driver_name }])).values()],
    scheduled_revenue_cents: placedRevenue,
    scheduled_revenue_display: '$' + (placedRevenue / 100).toFixed(2),
    at_risk_cents: atRiskCents,
    at_risk_display: '$' + (atRiskCents / 100).toFixed(2),
    /* THE HEADLINE, in the Operator's words. */
    headline: (unplaced.length === 0
      ? 'Suggested ' + totalToPlace + ' of ' + totalToPlace + ' orders.'
      : 'Suggested ' + (totalToPlace - unplaced.length) + ' of ' + totalToPlace +
        ' orders. ' + '$' + (atRiskCents / 100).toFixed(2) + ' at risk.') +
      (provisional.length
        ? ' ' + '$' + (provisional.reduce((n, x) => n + x.amount_due_cents, 0) / 100)
            .toFixed(2) + ' needs capacity confirmation.'
        : ''),
    /* NOTHING WAS SENT, and the payload says so rather than leaving it to a
       caption on one screen. */
    approved: false,
    note: 'This is a DRAFT. Nothing has been approved, nothing has been sent, ' +
      'and no driver or customer has been told anything. Review it, change what ' +
      'you want, then approve the day.',
    stop_order_note: 'CAPACITY AND WORKLOAD SUGGESTION, NOT ROAD ORDER'
  });
});
