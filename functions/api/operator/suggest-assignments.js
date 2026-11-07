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

import { handler, ok, badRequest, readJson, requireDb, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, auditStatement } from '../../_lib/db.mjs';
import { getActiveStandards, forWood } from '../../_lib/standards.mjs';
import { trucksByDriver, planningCapacityOf } from '../../_lib/trucks.mjs';
import { DRIVES_SQL_BARE } from '../../_lib/roles.mjs';
import { defaultAssumptions, juniorEquivalent, serviceMinutesForItems }
  from '../../_lib/optimizer/adapter.mjs';
import { packLoads } from '../../_lib/loads.mjs';
import { buildOptInput, recommendPlan } from '../../_lib/optimizer/adapter.mjs';
import { judgeOrders } from '../../_lib/priority.mjs';
import { loadInputs } from '../../_lib/day-inputs.mjs';
import { commitmentInterval } from '../../_lib/commitments.mjs';
import { computeTravelMatrix, orderMatrixPoint } from '../../_lib/geo-adapter.mjs';
import { homeBasePoint } from '../../_lib/home-base.mjs';
import { draftRouteRow } from '../../_lib/route-row.mjs';

/* TODO(driver-scorecard-1, owner 2026-11-01): prefer USE FIRST drivers. The scorecard's ordering is ready as
   plannerPreference(db) in _lib/driver-scorecard.mjs (driver_id -> { tier, composite, prefer }), and the Operator page
   "Drivers: who's best" already shows it as a "Suggested crew" line for the next YES day. It is deliberately NOT wired in
   here yet: this endpoint hands the optimizer the drivers and the optimizer decides the split, so a preference has to be a
   tie-breaker INSIDE the solve (two drivers equal under every hard rule), never a filter or an order of placement. The hard
   rules always win: a driver's stated start and end, referral pins, one worker per order, truck capacity. Wire it only with
   the planner suites (optimizer, operator-capacity, operator-repair, logistics-next) run before and after. */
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
    /* THE SPENT-KEY TABLE, NOT A LIKE OVER AUDIT JSON (5.0H.81B).

       This searched `audit_log.after_json` with the key pasted into a LIKE
       pattern, where `_` and `%` are WILDCARDS. Two real consequences, both
       bad: a key containing an underscore — which every key HSF mints does —
       could match a DIFFERENT key's audit row and report "already applied",
       placing nothing and losing the work silently; and a longer key made
       SQLite refuse the pattern outright ("LIKE or GLOB pattern too complex"),
       which surfaced as a 500 on a normal tap.

       `write_keys` already holds the spent key under an exact primary key, and
       the batch below is what spends it. Ask that, exactly. */
    const seen = await db.prepare(
      `SELECT write_key FROM write_keys WHERE write_key = ?`
    ).bind('sug:' + date + ':' + writeKey).first();
    if (seen) {
      return ok({ suggested: false, already_suggested: true,
        note: 'That suggestion was already applied. Nothing was placed twice.' });
    }
  }

  const std = await getActiveStandards(db);
  const assumptions = defaultAssumptions();

  /* ---- what is on this day ----

     THE SAME EIGHT ORDERS THE PLAN SCREEN SEES (5.0H.48B, Part 4).

     This ran its own query, and it named its columns: id, customer_name,
     package, custom_pieces, service, amount, time_commitment, preferred driver,
     status. It did NOT select the ADDRESS.

     The optimizer was therefore handed the day's customers with nowhere to
     drive to. It built a travel matrix over empty strings, planned a day
     against distances that did not exist, and wrote the result into the draft —
     while the plan screen, whose query does select the address, planned the
     real day. Five and three on the board, four and four on the plan beside it,
     from one database, one second apart.

     Nothing in that was a solver disagreement. It was two hand-written column
     lists, one of which was missing a field, in two files that nobody read side
     by side. The list lives in _lib/day-inputs.mjs now, exactly once. */
  const dayInputs = await loadInputs(db, date);
  const orders = dayInputs.orders;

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
    /* loadInputs resolved each order's wood (wood-type-1). */
    const ostd = forWood(std, o.wood_effective);
    const je = lines && lines.length
      ? lines.reduce((n, it) => n + (Number(it.quantity) || 1) *
          juniorEquivalent(it.package, ostd, it.custom_pieces), 0)
      : juniorEquivalent(o.package, ostd, o.custom_pieces);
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
  /* WHO MAY BE PLANNED WITH comes from _lib/day-inputs.mjs, which is the same
     list the plan screen is built from. This endpoint used to ask its own
     question — READY training and a connected phone, which the plan screen did
     not require — so the draft it wrote and the plan shown beside it were
     different days. See the note on planDrivers there. */
  const drivers = dayInputs.planDrivers.map((d) => ({
    id: d.id, display_name: d.display_name, training_status: d.training_status,
    availability: 'YES', connected_devices: d.connected_devices
  })).sort((a, b) => String(a.display_name).localeCompare(String(b.display_name)));

  const trucks = await trucksByDriver(db, { date });

  const fleet = [];
  for (const d of drivers) {
    if (String(d.availability || '').toUpperCase() !== 'YES') continue;
    /* Training is not read here (owner 2026-10-17): a driver who said YES can be planned whether or
       not he is marked trained. His first routes are said on the board, for Lyle. */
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

    /* Placing an order is planning: the planner's capacity, not the raw number (OS1 review S5). */
    const capacity = planningCapacityOf(trucks.get(d.id) || null);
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

  /* ---- THE PLACEMENT IS THE PLAN (5.0H.48) ----

     This used to be its own placer: biggest-order-first, into the emptiest
     truck that could take it without a new barn trip. Simple, explainable, and
     — this was the problem — a COMPLETELY DIFFERENT ANSWER from the one the
     optimizer produces.

     Both ran when Harlan tapped PLAN SATURDAY. The screen showed the
     optimizer's summary above this placer's draft, so "2 DRIVERS USED" sat on
     top of three driver route cards, and there was no way for a person to tell
     which half was about to be sent. (The answer was the optimizer's: approval
     has always committed the plan artifact. That made it a lie rather than a
     malfunction, which is worse.)

     There is one planner now. This endpoint asks the same optimizer the plan
     screen asks, and writes ITS answer into the draft — so the summary, the
     route cards, the assignment board and the approved day are all the same
     day, by construction rather than by two algorithms happening to agree.

     Everything around it is unchanged: still a draft, still never touches an
     approved route, still refuses to guess at capacity, still idempotent. */
  /* Whoever could not be placed, and whoever went onto a truck nobody has
     measured. Both are reported rather than hidden. */
  const unplaced = [];
  const provisional = [];

  const judgements = await judgeOrders(db, orders, date, commitmentInterval);

  /* Same gate and same shape as plan.js — see test-controls.test.mjs. */
  const roadHeader = testControlsEnabled(context.env)
    ? context.request.headers.get('X-HSF-Test-Road') : null;

  const barnPoint = await homeBasePoint(db);
  let matrix = null;
  if (barnPoint) {
    const road = await computeTravelMatrix(context.env, db,
      [barnPoint, ...orders.map(orderMatrixPoint)],
      { mode: 'ROAD_NETWORK', syntheticRoad: roadHeader === '1', screen: 'suggest', date });
    if (road && road.ok && road.matrix) matrix = road.matrix;
    else if (road && road.fallback_matrix) matrix = road.fallback_matrix;
  }

  const planInput = buildOptInput({
    orders, drivers: drivers.filter((d) => fleet.some((f) => f.driver_id === d.id)),
    trucks: [...trucks.values()],
    availability: drivers.map((d) => ({ driver_id: d.id, response: d.availability })),
    standards: std, loadPoint: { id: 'barn', name: 'The barn' },
    assumptions, matrix, judgements
  });
  const plan = recommendPlan(planInput, { judgements });

  const byDriverId = new Map(fleet.map((f) => [f.driver_id, f]));
  for (const a of (plan.assignments || [])) {
    const f = byDriverId.get(a.driver_id);
    if (!f) continue;
    for (const st of (a.stops || [])) {
      const o = orders.find((x) => x.id === st.order_id);
      if (!o || approvedOrderIds.has(o.id)) continue;
      const d = demand(o);
      f.je += d.je;
      f.minutes += d.minutes;
      f.stops.push(o.id);
      f.jeById.set(o.id, d.je);
      if (!f.capacity_known) {
        provisional.push({
          order_id: o.id, customer_name: o.customer_name,
          driver_id: f.driver_id, driver_name: f.driver_name,
          amount_due_cents: Number(o.amount_due_cents) || 0,
          junior_equivalents: Math.round(d.je * 100) / 100
        });
      }
    }
    f.loads = f.capacity_known ? Math.max(1, (a.loads || 1)) : 1;
  }

  /* WHAT THE OPTIMIZER WILL NOT GUESS AT (5.0H.12, preserved here in 5.0H.48).
   *
   * A driver whose truck has never been measured is not in the optimizer's
   * input at all — capacity fails closed, and a solver that invented a number
   * for an unmeasured truck would produce a day that cannot be driven.
   *
   * But "we have not measured that truck yet" is not "this customer cannot be
   * delivered to", and on a roster where nobody has recorded a truck — which
   * has been exactly production's state — refusing to place anything makes the
   * whole day look broken rather than incomplete. So the old provisional path
   * is kept for precisely this case: the order goes into the draft so Harlan can
   * organise the Saturday in one pass, and it is reported as needing a
   * measurement before the day can be approved. Nothing here ever claims it
   * FITS; there is no number to compare it against, and approval still fails
   * closed. */
  const unmeasured = fleet.filter((f) => !f.capacity_known);
  let nextUnmeasured = 0;

  for (const u of (plan.unassigned || [])) {
    const o = orders.find((x) => x.id === u.order_id);
    if (!o || approvedOrderIds.has(o.id)) continue;
    const d = demand(o);

    /* An order bigger than every measured truck is never placed — not even
       provisionally. Provisional means "we have not measured that truck yet";
       it does not mean "put it on a truck we know is too small". */
    const measuredNow = fleet.filter((f) => f.capacity_known);
    const biggestNow = measuredNow.length ? Math.max(...measuredNow.map((f) => f.capacity)) : 0;
    const cannotFitAnywhere = measuredNow.length > 0 && d.je > biggestNow + 0.0001;

    if (unmeasured.length && !cannotFitAnywhere) {
      /* Round-robin, so one unmeasured driver does not collect the whole day
         on the strength of a capacity nobody knows. */
      const f = unmeasured[nextUnmeasured % unmeasured.length];
      nextUnmeasured += 1;
      f.je += d.je;
      f.minutes += d.minutes;
      f.stops.push(o.id);
      f.jeById.set(o.id, d.je);
      provisional.push({
        order_id: o.id, customer_name: o.customer_name,
        driver_id: f.driver_id, driver_name: f.driver_name,
        amount_due_cents: Number(o.amount_due_cents) || 0,
        junior_equivalents: Math.round(d.je * 100) / 100
      });
      continue;
    }

    /* WHY, SPECIFICALLY. "It did not fit" is not a repair instruction. The one
       case worth naming on its own is an order bigger than every truck HSF
       owns, because no amount of rescheduling fixes it — division hides this
       completely, reporting a comfortable load count for a customer nobody can
       carry. */
    unplaced.push({
      order_id: o.id, customer_name: o.customer_name,
      amount_due_cents: Number(o.amount_due_cents) || 0,
      junior_equivalents: Math.round(d.je * 100) / 100,
      why: fleet.length === 0
        ? 'Nobody is available to drive on this day.'
        : cannotFitAnywhere
          ? 'This order is ' + (Math.round(d.je * 100) / 100) + ' Juniors and the ' +
            'biggest available truck holds ' + biggestNow +
            '. It cannot go on one truck in one trip.'
          : 'This one could not be fitted into the day without breaking a promise ' +
            'or running out of driver time.',
      fix: fleet.length === 0 ? 'ADD DRIVER' : 'UPDATE TRUCK'
    });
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
      /* A route canceled by an approval that emptied it is this driver's row back (route-row.mjs). */
      const row = await draftRouteRow(db, { date, driverId: f.driver_id, ts });
      routeId = row.routeId;
      statements.push(row.statement);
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

  const totalToPlace = orders.filter((x) => !approvedOrderIds.has(x.id)).length;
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
