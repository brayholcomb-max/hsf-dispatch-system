/* /api/operator/plan — ONE recommended whole-day plan.

     GET  ?date=YYYY-MM-DD        → the recommendation (runs the engine)
     POST { date, action: 'APPROVE_ALL', plan }  → creates/updates every route,
            assigns stops in the recommended order, approves them all, and
            versions the plan. One action, per the owner's requirement.

   The plan comes from the EXISTING hsf-dispatch Revision 3 optimizer (vendored,
   see docs/LOGISTICS_INTEGRATION_V1.md) — no second optimizer was written. */

import { capacityOf, evidenceOf, trucksByDriver, readiness } from '../../_lib/trucks.mjs';
import { handler, ok, badRequest, fail, readJson, requireDb, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { categorizeOrders } from '../../_lib/eligibility.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { getActiveStandards } from '../../_lib/standards.mjs';
import { buildOptInput, recommendPlan, defaultAssumptions, juniorEquivalent } from '../../_lib/optimizer/adapter.mjs';
import { computeTravelMatrix } from '../../_lib/geo-adapter.mjs';
import { driverEvidence, rankDrivers } from '../../_lib/recommend.mjs';
import { computeInputHash, preflight, buildCommit, assignmentsFingerprint, eligibleOrderIds }
  from '../../_lib/day-commit.mjs';
import { issuePlanArtifact, verifyPlanSubmission, consumeArtifactStatement,
         casStatement, currentRevision, currentDateRevision, retentionStatements, PLAN_REFUSALS }
  from '../../_lib/plan-authority.mjs';

async function loadInputs(db, date) {
  const std = await getActiveStandards(db);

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
  const { results: orders = [] } = await db.prepare(
    `SELECT o.* FROM orders o
      WHERE o.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
        AND o.archived_at IS NULL AND o.pre_cutover = 0
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND (
          COALESCE(o.planned_date, o.requested_date) = ?
          OR EXISTS (SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id
                      WHERE s.order_id = o.id AND r.route_date = ? AND r.status != 'CANCELED'
                        AND s.status = 'PENDING')
        )
        AND NOT EXISTS (SELECT 1 FROM route_stops s2 JOIN routes r2 ON r2.id = s2.route_id
                         WHERE s2.order_id = o.id AND r2.route_date != ?
                           AND r2.status != 'CANCELED' AND s2.status = 'PENDING')
      ORDER BY o.created_at`
  ).bind(date, date, date).all();

  /* Only drivers who said YES are planned with. PENDING drivers are reported
     as coverage risk rather than silently assumed. */
  const { results: availAll = [] } = await db.prepare(
    `SELECT * FROM driver_availability WHERE delivery_date = ?`
  ).bind(date).all();
  const yes = availAll.filter((a) => a.response === 'YES');

  const { results: drivers = [] } = await db.prepare(
    `SELECT * FROM drivers WHERE active = 1 AND practice_session_id IS NULL`
  ).all();
  const yesIds = new Set(yes.map((a) => a.driver_id));
  const planDrivers = drivers.filter((d) => yesIds.has(d.id));

  const { results: trucks = [] } = await db.prepare(
    `SELECT * FROM trucks WHERE active = 1 AND practice_session_id IS NULL`
  ).all();

  /* MIXED ITEMS (0018): each candidate carries its item rows and an
     item-derived junior-equivalent total. A legacy order with no items keeps
     the single-package path; a projected package of 'MIXED' must never reach
     juniorEquivalent(), whose unknown-package fallback (0.5) would silently
     misload a truck. */
  if (orders.length) {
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
    for (const o of orders) {
      o.items = byOrder.get(o.id) || null;
      o.items_je = o.items
        ? o.items.reduce((n, it) => n + it.quantity * juniorEquivalent(it.package, std, it.custom_pieces), 0)
        : null;
    }
  }
  return { std, orders, drivers, planDrivers, availability: yes, availAll, trucks };
}

/* WHAT THE PLAN DID NOT KNOW.

   A plan is only as good as its inputs, and the inputs that are missing are
   invisible on a screen that only shows the answer. The owner should be able to
   see, before approving, exactly which facts the engine had to work around:
   an address that cannot be driven to, a truck whose capacity was guessed, a
   driver who never said yes. Each entry names the thing and says what to do. */
function missingInputs({ orders, planDrivers, trucks, availAll, drivers }) {
  const items = [];

  const noAddress = orders.filter((o) => !String(o.address || '').trim());
  if (noAddress.length) {
    items.push({
      kind: 'INCOMPLETE_ADDRESS',
      severity: 'HIGH',
      count: noAddress.length,
      what: noAddress.length + ' order(s) have no address',
      who: noAddress.map((o) => o.customer_name),
      do_this: 'Open each order and add the address, or the driver will have nowhere to go.'
    });
  }

  /* Geocoding is not switched on yet, so nothing has a verified pin. Saying so
     is the point: the plan looks map-based and is not. */
  const unverified = orders.filter((o) => String(o.address || '').trim() &&
    String(o.geocode_status || '') !== 'OK');
  if (unverified.length) {
    items.push({
      kind: 'UNVERIFIED_LOCATION',
      severity: 'MEDIUM',
      count: unverified.length,
      what: unverified.length + ' address(es) have never been checked on a map',
      who: [],
      do_this: 'Nothing to fix today. Read the stop order yourself before approving.'
    });
  }

  /* 5.0H.12: read the evidence field, and separate "estimated" from
     "no usable evidence at all" — they need different sentences and different
     repair actions. */
  const noEvidence = trucks.filter((t) => capacityOf(t) === null);
  const guessedTrucks = trucks.filter((t) => evidenceOf(t) === 'ESTIMATED' && capacityOf(t) !== null);
  if (noEvidence.length) {
    items.push({
      kind: 'UNKNOWN_TRUCK_CAPACITY',
      severity: 'HIGH',
      count: noEvidence.length,
      what: noEvidence.length + ' truck(s) have no recorded capacity — UNKNOWN means unknown',
      who: noEvidence.map((t) => t.name),
      do_this: 'Record an estimated or observed capacity before approving. ' +
        'Truck size and bed dimensions describe the truck; they are not a measurement.'
    });
  }
  if (guessedTrucks.length) {
    items.push({
      kind: 'ESTIMATED_TRUCK_CAPACITY',
      severity: 'MEDIUM',
      count: guessedTrucks.length,
      what: guessedTrucks.length + ' truck(s) use an estimated capacity, not a measured one',
      who: guessedTrucks.map((t) => t.name),
      do_this: 'After a real load, record what actually fit. Until then reloads are a guess.'
    });
  }

  const pending = availAll.filter((a) => a.response === 'PENDING');
  if (pending.length) {
    const byId = new Map(drivers.map((d) => [d.id, d.display_name]));
    items.push({
      kind: 'DRIVER_HAS_NOT_ACCEPTED',
      severity: 'MEDIUM',
      count: pending.length,
      what: pending.length + ' driver(s) have not answered yet and were left out of the plan',
      who: pending.map((a) => byId.get(a.driver_id) || a.driver_id),
      /* So the screen can offer the deliberate override for the one real case:
         the Operator has spoken to them and the app never heard about it. */
      driver_ids: pending.map((a) => a.driver_id),
      do_this: 'Record their answer, then re-plan. If you already know they are working, ' +
        'confirm it here — that is your word, recorded, not theirs.'
    });
  }

  if (!planDrivers.some((d) => trucks.some((t) => t.driver_id === d.id))) {
    if (trucks.length) {
      items.push({
        kind: 'NO_TRUCK_MATCHED',
        severity: 'LOW',
        count: 0,
        what: 'No truck on file is tied to a driver who accepted this day',
        who: [],
        do_this: 'Assign trucks to drivers in MORE → trucks so capacity is per-truck, not generic.'
      });
    }
  }

  return items;
}

/* IS THE DAY, AS IT CURRENTLY STANDS, ALREADY APPROVED?

   The obvious test — compare the last commit's input hash to the current one —
   cannot work, and it took a browser run to see why: the input hash includes
   route and stop state ON PURPOSE, so a successful approval always changes it.
   The comparison was therefore false immediately after every success, and the
   screen offered a fresh APPROVE button seconds after approving. Tapping it
   produced a second route version, which every driver then has to accept again.

   What actually answers the question is the ARRANGEMENT: every route for the
   date is APPROVED, and the stops on them are exactly what the last commit
   recorded. If somebody has since moved a stop, added one, or created a route,
   this is false and the day genuinely does need approving again. */
async function dayApprovedState(db, date) {
  const commit = await db.prepare(
    `SELECT * FROM plan_commits
      WHERE delivery_date = ? AND status = 'COMMITTED'
      ORDER BY created_at DESC LIMIT 1`
  ).bind(date).first();
  if (!commit) return { approved: false, commit: null };

  let committed = null;
  try { committed = JSON.parse(commit.committed_state_json || 'null'); } catch { committed = null; }
  if (!committed || !Array.isArray(committed.routes)) return { approved: false, commit };

  const { results: now = [] } = await db.prepare(
    `SELECT r.id AS route_id, r.driver_id, r.status, s.order_id, s.stop_sequence
       FROM routes r
       LEFT JOIN route_stops s ON s.route_id = r.id
      WHERE r.route_date = ? AND r.status != 'CANCELED'
      ORDER BY r.driver_id, s.stop_sequence`
  ).bind(date).all();

  if (now.some((r) => r.status !== 'APPROVED')) return { approved: false, commit };

  const byDriver = new Map();
  for (const r of now) {
    if (!r.order_id) continue;
    if (!byDriver.has(r.driver_id)) byDriver.set(r.driver_id, []);
    byDriver.get(r.driver_id).push(r.order_id);
  }
  const nowPrint = [...byDriver.entries()]
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    .map(([d, orders]) => d + ':' + orders.join(',')).join('|');

  const committedPrint = committed.routes
    .slice()
    .sort((a, b) => String(a.driver_id).localeCompare(String(b.driver_id)))
    .map((r) => r.driver_id + ':' + (r.stops || []).map((st) => st.order_id).join(','))
    .join('|');

  return { approved: nowPrint === committedPrint && nowPrint.length > 0, commit };
}

/* The barn as a routable point. A place_id or verified lat/lng is used when
   the operator has confirmed one; otherwise the street address itself is the
   identity, which Routes resolves inside the routing request — so HSF never
   enables or pays for a second Google API. */
async function homeBasePoint(db) {
  const r = await db.prepare(
    `SELECT street, city, state, zip, latitude, longitude, place_id
       FROM load_points WHERE is_home_base = 1 AND active = 1 LIMIT 1`).first();
  if (!r) return null;
  const address = [r.street, r.city, r.state, r.zip].filter(Boolean).join(', ');
  if (!address && !r.place_id && typeof r.latitude !== 'number') return null;
  return {
    address,
    ...(r.place_id ? { place_id: r.place_id } : {}),
    ...(typeof r.latitude === 'number' && typeof r.longitude === 'number'
      ? { latitude: r.latitude, longitude: r.longitude } : {})
  };
}

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return badRequest('date=YYYY-MM-DD is required');

  /* Every refresh of this screen mints an artifact, so this is also where old
     ones are let go: expired more than an hour (nothing in flight can use one —
     verification refuses at ten minutes), consumed more than a week (the
     durable evidence is plan_commits). One batch, three bounded deletes. */
  await db.batch(retentionStatements(db));

  /* ?source=MANUAL — approve the day AS ARRANGED, through the same service.

     The manual path is real: the Operator drags stops into the order they want,
     and then has to be able to approve it. Before 5.0H.4 that went through the
     single-route endpoint, which skipped every protection the whole-day commit
     has. Deleting that endpoint without replacing the workflow would have made
     manual arrangement unapprovable.

     So MANUAL returns the day's CURRENT arrangement as the plan — same plan id,
     same input hash, same fingerprint, same commit path. The optimizer is not
     consulted, because the Operator has already decided; everything that makes
     approval safe still applies. */
  const source = String(url.searchParams.get('source') || '').toUpperCase();
  if (source === 'MANUAL') {
    const { results: arranged = [] } = await db.prepare(
      `SELECT r.id AS route_id, r.driver_id, r.status, r.version,
              d.display_name AS driver_name,
              s.order_id, s.stop_sequence, s.status AS stop_status,
              o.customer_name
         FROM routes r
         JOIN route_stops s ON s.route_id = r.id
         LEFT JOIN drivers d ON d.id = r.driver_id
         LEFT JOIN orders o ON o.id = s.order_id
        WHERE r.route_date = ? AND r.status != 'CANCELED'
          AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
        ORDER BY r.driver_id, s.stop_sequence`
    ).bind(date).all();

    const byDriver = new Map();
    for (const row of arranged) {
      if (!byDriver.has(row.driver_id)) {
        byDriver.set(row.driver_id, {
          driver_id: row.driver_id, driver_name: row.driver_name,
          route_id: row.route_id, stops: []
        });
      }
      byDriver.get(row.driver_id).stops.push({
        order_id: row.order_id, customer_name: row.customer_name,
        stop_sequence: row.stop_sequence, service_minutes: null, package_label: ''
      });
    }
    const manualAssignments = [...byDriver.values()];
    const manualHash = await computeInputHash(db, date);
    const manualPlan = manualAssignments.length ? {
      engine: 'MANUAL — arranged by the Operator',
      travel_basis: 'ESTIMATED',
      plan_kind: 'CAPACITY_DRAFT',
      plan_kind_label: 'CAPACITY DRAFT — MANUAL STOP ORDER REQUIRED',
      stop_order_is_road_aware: false,
      /* FEASIBLE IS NOT A DEFAULT (5.0H.20).

         This said `feasible: true` unconditionally, and the Operator's screen
         renders that as "Fits the day YES". Nothing had been checked: not the
         truck, not the loads, not a promised time. On a day where a driver's
         capacity is simply unknown, the planning screen therefore made a
         confident operational claim and the approval then refused the very same
         plan — the screen telling Harlan one thing and the system another.

         An arrangement nobody has evaluated is UNKNOWN. It is a true answer, it
         is what the Operator actually has, and approval is still the thing that
         decides. */
      objective: { drivers_used: manualAssignments.length, paid_hours: null,
                   reloads: null, feasible: null, feasibility: 'UNKNOWN',
                   feasibility_note: 'You arranged this yourself. HSF has not ' +
                     'checked it against truck capacity, loads or promised ' +
                     'times — APPROVE & SEND is what checks that.' },
      violations: [],
      assignments: manualAssignments,
      unassigned: [],
      notes: ['You arranged these stops yourself. HSF has not checked the order ' +
              'against a map, and is not pretending to.',
              'Nothing here says this day fits. Approving it is what checks ' +
              'capacity, loads and promised times.']
    } : null;

    const manualPlanId = 'manual_' + date + '_' + manualHash.slice(0, 16);
    const manualEligible = await eligibleOrderIds(db, date);
    const manualCanonical = manualAssignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((st) => ({ order_id: st.order_id }))
    }));

    /* The server keeps this arrangement. Approval is checked against THIS row,
       not against anything the client sends back. */
    const manualArtifact = manualPlan ? await issuePlanArtifact(db, {
      planId: manualPlanId, date, source: 'MANUAL', dataMode: 'PRODUCTION',
      operatorId: (actor && actor.identity) || null,
      assignments: manualCanonical, eligibleOrderIds: manualEligible,
      inputHash: manualHash, travelBasis: 'ESTIMATED'
    }) : null;

    return ok({
      delivery_date: date,
      source: 'MANUAL',
      plan_id: manualPlanId,
      input_hash: manualHash,
      plan_fingerprint: manualArtifact ? manualArtifact.fingerprint : null,
      server_plan_token: manualArtifact ? manualArtifact.token : null,
      plan_expires_at: manualArtifact ? manualArtifact.expires_at : null,
      plan_revision: await currentRevision(db, date, 'PRODUCTION'),
      plan_date_revision: await currentDateRevision(db, date, 'PRODUCTION'),
      eligible_order_ids: manualEligible,
      day_approved: (await dayApprovedState(db, date)).approved,
      plan: manualPlan,
      reason: manualPlan ? null : 'No stops have been arranged for that date yet',
      missing_inputs: [],
      top_drivers: []
    });
  }

  const { std, orders, drivers, planDrivers, availability, availAll, trucks } = await loadInputs(db, date);

  const dayJE = orders.reduce((n, o) =>
    n + (o.items_je != null ? o.items_je : juniorEquivalent(o.package, std, o.custom_pieces)), 0);
  const evidence = await driverEvidence(db, date);

  /* THE EARLY RETURNS CARRY ELIGIBILITY TOO. These are the paths where a
     blank plan used to be the whole explanation — the exact mechanism that
     made a real customer invisible: a day with orders but zero YES answers said
     only "no driver has accepted" and listed nobody. Now every return names
     every order's category for the date. */
  const eligibility = await categorizeOrders(db, date);
  if (!orders.length) {
    return ok({ delivery_date: date, plan: null, reason: 'No orders to plan for that date',
      eligibility,
      top_drivers: rankDrivers(evidence, { dayJuniorEquivalents: dayJE }), day_junior_equivalents: round2(dayJE) });
  }
  if (!planDrivers.length) {
    return ok({
      delivery_date: date, plan: null,
      reason: 'No driver has accepted this day yet — ask for availability first',
      eligibility,
      day_junior_equivalents: round2(dayJE),
      top_drivers: rankDrivers(evidence, { dayJuniorEquivalents: dayJE }),
      coverage: { accepted: 0, pending: availAll.filter((a) => a.response === 'PENDING').length, drivers_on_file: drivers.length }
    });
  }

  /* REAL ROADS, IF WE HAVE THEM.

     The engine has always taken the travel matrix as an interface, and until
     now nothing ever handed it one — so every plan fell back to the estimator
     and was honestly labelled ESTIMATED. This is the wire.

     Point 0 is the barn, matching buildOptInput's own convention, so the
     return-to-barn and midday reload legs are real road time rather than a
     flat 15-minute guess. On the first real HSF day those legs ran 18.6 to
     32.3 minutes: the guess was low by 24% to 116%, on every reload.

     computeTravelMatrix already owns the expensive parts — cache-first reuse,
     the in-flight collapse, the element ceiling and the retry cap — so this
     adds a call, not a spending path. If ANYTHING comes back short of real
     data for every leg, buildOptInput falls back to the estimator on its own
     and the plan says ESTIMATED. A half-built road matrix is not road data. */
  const barnPoint = await homeBasePoint(db);
  const travelPoints = barnPoint
    ? [barnPoint, ...orders.map((o) => ({ address: o.address || '' }))]
    : null;
  let matrix = null, travelNote = 'no home base on file';
  if (travelPoints) {
    const road = await computeTravelMatrix(context.env, db, travelPoints, { mode: 'ROAD_NETWORK' });
    if (road && road.ok && road.matrix) { matrix = road.matrix; travelNote = 'real road data'; }
    else travelNote = (road && (road.reason || road.status)) || 'travel provider unavailable';
  }

  const input = buildOptInput({
    orders, drivers: planDrivers, trucks, availability, standards: std,
    loadPoint: { id: 'barn', name: 'The barn' }, assumptions: defaultAssumptions(),
    matrix
  });
  const plan = recommendPlan(input);
  plan.travel_note = travelNote;

  /* Per-driver deltas straight from the plan, so the top-three ranking is
     grounded in what the engine actually did rather than a guess. */
  const planDeltas = {};
  plan.assignments.forEach((a) => {
    planDeltas[a.driver_id] = {
      stops: a.stops.length, loads: a.loads, reloads: a.reloads,
      paid_minutes: null   // per-driver paid minutes need the schedule detail; kept null rather than invented
    };
  });

  /* THE PLAN IS IDENTIFIED, AND SO ARE THE FACTS IT WAS BUILT ON.

     Without this the Operator could look at a plan, take a phone call in which
     a driver withdraws, and then approve the plan anyway — assigning a truck to
     somebody who just said no. The hash covers every authoritative input, so
     the commit can tell that the world moved. */
  const inputHash = await computeInputHash(db, date);
  const planId = 'plan_' + date + '_' + inputHash.slice(0, 16);

  /* The exact assignment set this plan IS. POST checks the client sent back
     this plan and not a quietly edited one. */
  const offered = (plan.assignments || []).map((a) => ({
    driver_id: a.driver_id, stops: a.stops.map((st) => ({ order_id: st.order_id }))
  }));
  const planFingerprint = assignmentsFingerprint(offered);

  /* Issued once, so the token and the expiry the caller is told about are the
     same artifact. */
  const optimizerArtifact = await issuePlanArtifact(db, {
    planId, date, source: 'OPTIMIZER', dataMode: 'PRODUCTION',
    operatorId: (actor && actor.identity) || null,
    assignments: offered, eligibleOrderIds: await eligibleOrderIds(db, date),
    inputHash, standardsRev: std.rev, travelBasis: plan.travel_basis
  });

  return ok({
    delivery_date: date,
    plan_id: planId,
    input_hash: inputHash,
    plan_fingerprint: planFingerprint,
    /* THE EXPIRY IS SURFACED, NOT ONLY ENFORCED (5.0H.20).

       Plan artifacts have always expired — `verifyPlanSubmission` refuses a
       stale one — and the MANUAL envelope reported `plan_expires_at` while this
       one did not. A test asserted the optimizer envelope carried an expiry and
       ended in `|| true`, so it passed for six passes while the field was
       simply absent. A screen that cannot see the expiry cannot warn anybody
       before their approval is refused. */
    server_plan_token: optimizerArtifact.token,
    plan_expires_at: optimizerArtifact.expires_at,
    plan_revision: await currentRevision(db, date, 'PRODUCTION'),
    plan_date_revision: await currentDateRevision(db, date, 'PRODUCTION'),
    /* EVERY order's whereabouts for this date, so a blank plan is never the
       whole story (P0 G3). A real $590 order was the founding case. */
    eligibility,
    /* Whether the day AS IT NOW STANDS is already approved — computed from the
       arrangement, because approving changes the input hash by design. */
    day_approved: (await dayApprovedState(db, date)).approved,
    /* The most recent commit for this date, so a client that lost a response
       can tell whether its approval actually landed instead of guessing. */
    /* The last COMMITTED one. Rejections are recorded too — deliberately, they
       are evidence — but a client reconciling a lost response is asking "did my
       approval land", and handing it a rejection row answers a different
       question. */
    last_commit: await db.prepare(
      `SELECT idempotency_key, status, plan_id, input_hash, created_at, created_by, result_json
         FROM plan_commits WHERE delivery_date = ? AND status = 'COMMITTED'
        ORDER BY created_at DESC LIMIT 1`
    ).bind(date).first().then(function (r) {
      if (!r) return null;
      var res = null;
      try { res = r.result_json ? JSON.parse(r.result_json) : null; } catch (e) { res = null; }
      return {
        idempotency_key: r.idempotency_key, status: r.status, plan_id: r.plan_id,
        input_hash: r.input_hash, created_at: r.created_at, created_by: r.created_by,
        plan_version: res && res.plan_version, routes: res && res.routes ? res.routes.length : null
      };
    }),
    /* Everything the day is expected to cover. An approval that omits one of
       these is not a whole-day approval, and the server says so. */
    eligible_order_ids: await eligibleOrderIds(db, date),
    day_junior_equivalents: round2(dayJE),
    standards_rev: std.rev,
    plan,
    /* Shown above the approve button, not buried. */
    missing_inputs: missingInputs({ orders, planDrivers, trucks, availAll, drivers }),
    top_drivers: rankDrivers(evidence, { planDeltas, dayJuniorEquivalents: dayJE }),
    coverage: {
      accepted: availability.length,
      pending: availAll.filter((a) => a.response === 'PENDING').length,
      declined: availAll.filter((a) => a.response === 'NO').length,
      drivers_on_file: drivers.length
    }
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const date = String(body.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('date=YYYY-MM-DD is required');
  if (String(body.action || '').toUpperCase() !== 'APPROVE_ALL') {
    return badRequest("action must be 'APPROVE_ALL'");
  }
  const assignments = Array.isArray(body.assignments) ? body.assignments : null;
  if (!assignments || !assignments.length) return badRequest('assignments are required');

  /* ALL THREE ARE REQUIRED. Stale protection is not optional.

     5.0H.3 accepted a missing `input_hash` and simply skipped the staleness
     check — which meant the one caller that mattered, the Operator's own APPROVE
     & SEND button, could have committed a plan built before a driver withdrew.
     (It could not, in fact, because it sent no idempotency key either and was
     rejected outright. A broken button hid an unsafe default.) */
  const idempotencyKey = String(
    body.idempotency_key || context.request.headers.get('Idempotency-Key') || ''
  ).trim();
  const planId = String(body.plan_id || '').trim();
  const claimedHash = String(body.input_hash || '').trim();

  const serverToken = String(body.server_plan_token || '').trim();
  const claimedFingerprint = String(body.plan_fingerprint || '').trim();
  /* Declared here, with the other request fields, because the plan verification
     below needs it — it was declared after that block and threw
     "Cannot access 'manual' before initialization" on every approval. */
  const manual = String(body.source || '').toUpperCase() === 'MANUAL' ||
                 String(body.plan_id || '').indexOf('manual_') === 0;

  const missing = [];
  if (!planId) missing.push('plan_id');
  if (!claimedHash) missing.push('input_hash');
  if (!idempotencyKey) missing.push('idempotency_key');
  if (!serverToken) missing.push('server_plan_token');
  if (!claimedFingerprint) missing.push('plan_fingerprint');
  if (missing.length) {
    return badRequest(
      'This approval is missing ' + missing.join(', ') + '. Open ROUTES again to get a ' +
      'fresh plan and approve from there — without these, HSF cannot tell whether the ' +
      'plan is still current or whether this is a repeat of a request that already went ' +
      'through. Nothing was changed.',
      { missing, routes_changed: 0 });
  }

  /* ---- 1. HAVE WE ALREADY DONE THIS? ----

     A phone on a bad connection sends the request, loses the response, and the
     Operator taps again. That must return what happened the first time — not a
     second set of route versions and a second notification to every driver. */
  const prior = await db.prepare(
    `SELECT * FROM plan_commits WHERE idempotency_key = ?`
  ).bind(idempotencyKey).first();
  if (prior) {
    let result = null;
    try { result = prior.result_json ? JSON.parse(prior.result_json) : null; } catch { result = null; }
    if (prior.status === 'COMMITTED') {
      return ok({ ...(result || {}), replayed: true,
        note: 'This day was already approved with that key. Nothing was changed a second time.' });
    }
    return badRequest(prior.reject_reason || 'That plan was already rejected.', {
      replayed: true, status: prior.status
    });
  }

  const ts = nowIso();

  /* ---- 2. IS THIS THE PLAN THE SERVER OFFERED? ----

     5.0H.4 compared `body.plan_fingerprint` to a fingerprint computed from
     `body.assignments`. Both come from the client: alter them together and it
     passed, and omitting the fingerprint skipped the check entirely because it
     was guarded by `&&`. It looked like a boundary and was a formality.

     This runs FIRST, before the staleness check: an unknown token or a token
     replayed against another date should say so, rather than reporting the
     hash mismatch that naturally follows from it.

     The server now holds the plan it offered, in `plan_artifacts`, and compares
     the SUBMITTED assignments to the fingerprint in that row. Nothing in the
     request can change what is on the other side of the comparison. */
  const verified = await verifyPlanSubmission(db, {
    token: serverToken, planId, date,
    source: manual ? 'MANUAL' : 'OPTIMIZER',
    dataMode: 'PRODUCTION',
    operatorId: (actor && actor.identity) || null,
    submittedAssignments: assignments,
    claimedFingerprint
  });

  if (!verified.ok) {
    await db.prepare(
      `INSERT INTO plan_commits (id, delivery_date, plan_id, input_hash, idempotency_key,
         status, reject_reason, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, 'REJECTED', ?, ?, ?)`
    ).bind(newId('pcm'), date, planId, claimedHash, idempotencyKey,
      verified.code, ts, (actor && actor.identity) || 'operator').run();

    return badRequest(verified.message, {
      routes_changed: 0, refusal: verified.code,
      server_fingerprint: verified.server_fingerprint,
      submitted_fingerprint: verified.submitted_fingerprint
    });
  }

  /* From here the plan is the SERVER'S copy, not the caller's. */
  const authoritativeAssignments = verified.assignments;

  /* ---- 2a-bis. CAPACITY FAILS CLOSED (5.0H.12, Gate 1) ----

     Approval had no capacity check at all. The day-blockers list said a driver
     was not ready and the approval path did not consult it, so a route could
     be sent to a phone on the strength of a capacity that had never been
     recorded — the optimizer's old `: 1` fallback, or the column default.

     Checked against the SERVER'S assignments, after verification, so a client
     cannot dodge it by editing what it submits. Nothing is mutated on refusal:
     the REJECTED plan_commit below is the same evidence row every other
     refusal writes, and no route, stop, download or audit-success row is
     touched. */
  {
    const assignedDriverIds = [...new Set(
      authoritativeAssignments.map((a) => a.driver_id || a.driverId).filter(Boolean))];
    const truckMap = await trucksByDriver(db);
    const { results: driverRows = [] } = assignedDriverIds.length
      ? await db.prepare(
          `SELECT d.id, d.display_name,
                  (SELECT response FROM driver_availability av
                    WHERE av.driver_id = d.id AND av.delivery_date = ?) AS response,
                  (SELECT COUNT(*) FROM driver_working_confirmations w
                    WHERE w.driver_id = d.id AND w.delivery_date = ?
                      AND w.data_mode = 'PRODUCTION') AS overridden
             FROM drivers d
            WHERE d.id IN (${assignedDriverIds.map(() => '?').join(',')})`
        ).bind(date, date, ...assignedDriverIds).all()
      : { results: [] };

    const notReady = [];
    for (const d of driverRows) {
      const truck = truckMap.get(d.id) || null;
      const r = readiness(truck);
      const saidYes = String(d.response || '').toUpperCase() === 'YES';
      const overridden = Number(d.overridden || 0) > 0;
      if (!saidYes && !overridden) {
        notReady.push({ driver_id: d.id, driver_name: d.display_name,
          missing: 'AVAILABILITY',
          what: d.display_name + ' has not said YES for ' + date + '.',
          why: 'A route is a commitment to a person, not a guess about them.',
          who: 'The Operator asks; the driver answers.',
          action: 'ASK OR RECORD AVAILABILITY' });
        continue;
      }
      if (!r.ready) {
        notReady.push({ driver_id: d.id, driver_name: d.display_name,
          missing: r.evidence === 'NO_TRUCK' ? 'TRUCK' : 'CAPACITY_EVIDENCE',
          what: d.display_name + ' — ' + r.what,
          why: r.why, who: r.who, action: r.action });
      }
    }

    if (notReady.length) {
      await db.prepare(
        `INSERT INTO plan_commits (id, delivery_date, plan_id, input_hash, idempotency_key,
           status, reject_reason, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, 'REJECTED', ?, ?, ?)`
      ).bind(newId('pcm'), date, planId, claimedHash, idempotencyKey,
        'CAPACITY_EVIDENCE_MISSING', ts, (actor && actor.identity) || 'operator').run();

      return badRequest(
        'NOT APPROVED — ' + notReady.map((n) => n.driver_name).join(', ') +
        (notReady.length === 1 ? ' is' : ' are') + ' not ready for ' + date +
        '. Nothing was sent and nothing was changed.',
        { refusal: 'CAPACITY_EVIDENCE_MISSING', routes_changed: 0,
          not_ready: notReady });
    }
  }

  /* ---- 2b. IS THE PLAN STILL BASED ON CURRENT FACTS? ---- */
  const currentHash = await computeInputHash(db, date);
  if (claimedHash !== currentHash) {
    await db.prepare(
      `INSERT INTO plan_commits (id, delivery_date, plan_id, input_hash, idempotency_key,
         status, reject_reason, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, 'REJECTED', ?, ?, ?)`
    ).bind(newId('pcm'), date, planId, claimedHash, idempotencyKey,
      'STALE_PLAN', ts, (actor && actor.identity) || 'operator').run();

    return badRequest(
      'REPLAN REQUIRED — something changed since this plan was worked out. It might be a ' +
      'driver answering, an order being edited, or a stop already being delivered. Nothing ' +
      'was changed. Open ROUTES again to get a fresh plan.',
      { replan_required: true, expected_input_hash: claimedHash, current_input_hash: currentHash,
        routes_changed: 0 }
    );
  }

  /* ---- 2c. DOES IT COVER THE WHOLE DAY? ----

     Every order eligible for this date has to appear exactly once. An approval
     that quietly leaves one out is the worst kind of failure here, because
     nothing looks wrong: no error, no warning, and one customer simply never
     gets a delivery. */
  const eligible = verified.eligible;
  const submittedOrders = new Set();
  for (const a of authoritativeAssignments) {
    for (const st of (a.stops || [])) submittedOrders.add(String(st.order_id || ''));
  }
  const omitted = eligible.filter((id) => !submittedOrders.has(id));
  /* An order that is not yet on a route for this date is a NEW addition, which
     is the normal case for a first approval — not an error. Only a DROPPED
     scheduled delivery is refused. */
  const extra = [];

  if (omitted.length || extra.length) {
    const { results: names = [] } = omitted.length
      ? await db.prepare(
          `SELECT id, customer_name FROM orders WHERE id IN (${omitted.map(() => '?').join(',')})`
        ).bind(...omitted).all()
      : { results: [] };

    await db.prepare(
      `INSERT INTO plan_commits (id, delivery_date, plan_id, input_hash, idempotency_key,
         status, reject_reason, result_json, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, 'REJECTED', ?, ?, ?, ?)`
    ).bind(newId('pcm'), date, planId, currentHash, idempotencyKey,
      'INCOMPLETE_DAY', JSON.stringify({ omitted, extra }), ts,
      (actor && actor.identity) || 'operator').run();

    return badRequest(
      omitted.length
        ? 'This is not a whole-day approval — ' + omitted.length + ' order(s) for ' + date +
          ' are not in it: ' + names.map((n) => n.customer_name).join(', ') +
          '. Nothing was changed. Either put them on a route or cancel them, then approve again.'
        : 'This plan contains ' + extra.length + ' order(s) that are not eligible for ' + date +
          '. Nothing was changed.',
      { routes_changed: 0, omitted_order_ids: omitted, unexpected_order_ids: extra,
        omitted_customers: names.map((n) => n.customer_name) });
  }

  /* ---- 3. IS THE FINAL STATE ACCEPTABLE? Decided before any write. ---- */
  const pre = await preflight(db, { date, assignments: authoritativeAssignments, manual });
  if (!pre.ok) {
    await db.prepare(
      `INSERT INTO plan_commits (id, delivery_date, plan_id, input_hash, idempotency_key,
         status, reject_reason, result_json, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, 'REJECTED', ?, ?, ?, ?)`
    ).bind(newId('pcm'), date, String(body.plan_id || ''), currentHash, idempotencyKey,
      'PREFLIGHT_FAILED', JSON.stringify({ problems: pre.problems }), ts,
      (actor && actor.identity) || 'operator').run();

    return badRequest('This plan cannot be approved as it stands. Nothing was changed.', {
      problems: pre.problems, warnings: pre.warnings, routes_changed: 0
    });
  }

  /* ---- 4. BUILD EVERY STATEMENT, THEN COMMIT THEM AS ONE ---- */
  const { statements, committedState, standardsRev } = await buildCommit(db, {
    date, assignments: authoritativeAssignments, actorId: (actor && actor.identity) || 'operator'
  });

  const verRow = await db.prepare(
    `SELECT MAX(version) AS m FROM plan_versions WHERE delivery_date = ?`
  ).bind(date).first();
  const version = Number((verRow && verRow.m) || 0) + 1;
  const commitId = newId('pcm');

  const result = {
    delivery_date: date,
    plan_version: version,
    plan_commit_id: commitId,
    input_hash: currentHash,
    standards_rev: standardsRev,
    routes: committedState.routes.map((r) => ({
      route_id: r.route_id, driver_id: r.driver_id, version: r.version,
      stops: r.stops.length, ok: true
    })),
    removed_stops: committedState.removed_stops.length,
    warnings: pre.warnings
  };

  /* The plan version and the commit record go in the SAME batch as the routes.
     Recording an APPROVED plan whose routes did not land is precisely the lie
     the old code told. */
  statements.push(db.prepare(
    `INSERT INTO plan_versions
       (id, delivery_date, version, status, engine, objective_json, plan_json,
        explanation_json, created_at, created_by, approved_at, plan_commit_id, input_hash)
     VALUES (?, ?, ?, 'APPROVED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(newId('pln'), date, version,
    body.engine || 'hsf-dispatch Revision 3 (vendored)',
    JSON.stringify(body.objective || null),
    JSON.stringify(authoritativeAssignments),
    JSON.stringify(body.notes || null), ts,
    (actor && actor.identity) || 'operator', ts, commitId, currentHash));

  statements.push(db.prepare(
    `INSERT INTO plan_commits (id, delivery_date, plan_id, input_hash, idempotency_key,
       status, committed_state_json, result_json, statement_count, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, 'COMMITTED', ?, ?, ?, ?, ?)`
  ).bind(commitId, date, planId, currentHash, idempotencyKey,
    JSON.stringify(committedState), JSON.stringify(result), statements.length + 1, ts,
    (actor && actor.identity) || 'operator'));

  /* THE AUDIT RECORD GOES IN THE SAME BATCH.

     It was written after the batch. If the batch succeeded and the request then
     died — a Worker timeout, a dropped connection — the day was approved with no
     record of who approved it. And if the audit write itself failed, the commit
     stood anyway. An audit trail that is not part of the transaction it audits
     has holes in exactly the places where something went wrong. */
  statements.push(db.prepare(
    `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id,
       before_json, after_json, created_at)
     VALUES (?, 'OPERATOR', ?, 'PLAN_APPROVE_ALL', 'plan', ?, NULL, ?, ?)`
  ).bind(newId('aud'), (actor && actor.identity) || 'operator', date,
    JSON.stringify({ version, commit: commitId, input_hash: currentHash,
      routes: result.routes, removed_stops: result.removed_stops }), ts));

  /* THE RACE, CLOSED IN THE DATABASE.

     5.0H.4 re-read the input hash immediately before `db.batch()` and called
     the race closed. It was narrowed, not closed: two phones can both re-read
     the same value, both pass, and both commit. There is no lock to hold across
     that gap from a Worker, so no amount of re-reading fixes it.

     What does fix it is making the assertion part of the transaction. The batch
     inserts a row into `plan_cas` naming the revision it expects; a BEFORE
     INSERT trigger raises ABORT if that is not the current revision, and an
     abort inside a D1 batch rolls the whole batch back. Two approvals racing:
     the first bumps the revision inside its own batch, the second's trigger
     fires and its entire batch — routes, stops, versions, audit, everything —
     never lands.
     https://developers.cloudflare.com/d1/worker-api/d1-database/ */
  const expectedRevision = verified.artifact.plan_revision;
  const expectedDateRevision = verified.artifact.date_revision;

  /* BOTH components of the composite authority (0017), from the ARTIFACT —
     the revisions the server itself recorded when it offered this plan. The
     trigger aborts the whole batch if either moved: a global input (an order,
     a driver, a truck, standards, travel, a geocode) or a date-scoped one for
     THIS date (availability, route work, a confirmation, a committed plan). */
  statements.unshift(casStatement(db, {
    date, dataMode: 'PRODUCTION', expectedRevision,
    expectedDateRevision: expectedDateRevision ?? 0, token: serverToken
  }));

  /* No explicit revision advance here any more. The batch's own route and stop
     writes fire the 0016 planning-authority triggers, so approving advances the
     global revision inside this same transaction — which is what invalidates
     every other plan token in flight, including the one a second phone is
     holding. An explicit bump on top would just double-count. */

  /* The token is spent inside the transaction, so it cannot be replayed even by
     two requests arriving together. */
  statements.push(consumeArtifactStatement(db, serverToken, (actor && actor.identity) || 'operator'));

  /* D1 documents batch() as transactional: a failing statement aborts the
     sequence. That is what makes this all-or-none.
     https://developers.cloudflare.com/d1/worker-api/d1-database/

     A failure injected by a test — or a genuine constraint violation — must
     leave the day exactly as it was, INCLUDING no plan_commits row, so the
     Operator can simply try again. */
  /* GENUINE MID-BATCH FAILURE INJECTION.

     Every earlier "failure" test refused at preflight, which proves the guard
     but not the transaction — nothing had been written yet, so of course nothing
     changed. To prove all-or-none you have to make a statement INSIDE the batch
     fail after other statements in the same batch have already been prepared.

     This inserts a statement that violates a NOT NULL constraint at a chosen
     position. It is reachable only with an Operator token AND an explicit
     header, and it never runs in a request that does not ask for it. */
  /* `Number(null)` is 0, and 0 is a finite number >= 0 — so reading this header
     without first checking it EXISTS made the injection fire on every single
     approval, and every approval failed. Caught here rather than in the field,
     but only because the suite ran; the code read as if it were guarded. */
  /* STRUCTURALLY ABSENT IN PRODUCTION (5.0H.7): both controls read the header
     only when the environment carries HSF_TEST_CONTROLS=1, which comes from
     .dev.vars — a file wrangler never deploys. An authenticated Operator
     sending these headers to the live site changes nothing, and /api/health
     reports the flag so that can be checked from outside. */
  const injectHeader = testControlsEnabled(context.env)
    ? context.request.headers.get('X-HSF-Test-Fail-At') : null;
  const injectAt = injectHeader === null ? NaN : Number(injectHeader);
  if (injectHeader !== null && Number.isFinite(injectAt) && injectAt >= 0) {
    const pos = Math.min(injectAt, statements.length);
    statements.splice(pos, 0, db.prepare(
      `INSERT INTO routes (id, route_date, driver_id, status, version, created_at, updated_at)
       VALUES (NULL, NULL, NULL, NULL, NULL, NULL, NULL)`
    ));
  }

  /* RACE-HARNESS PAUSE.

     The dangerous window is between the last authoritative read above and the
     batch below. Real concurrency lands there by chance; the harness lands
     there on purpose: an explicit header holds this request at exactly that
     point while the test commits a competing mutation, then releases it. The
     0016 triggers have advanced the authority by then, so the CAS statement at
     the head of this batch must abort the whole thing.

     Guarded like X-HSF-Test-Fail-At: requires an Operator token plus the
     explicit header, never fires otherwise, and a caller abusing it only slows
     their own request (capped at 5s). */
  const pauseHeader = testControlsEnabled(context.env)
    ? context.request.headers.get('X-HSF-Test-Pause-Ms') : null;
  const pauseMs = pauseHeader === null ? NaN : Number(pauseHeader);
  if (pauseHeader !== null && Number.isFinite(pauseMs) && pauseMs > 0) {
    await new Promise((r) => setTimeout(r, Math.min(pauseMs, 5000)));
  }

  try {
    await db.batch(statements);
  } catch (err) {
    /* The CAS trigger raises this exact string. A lost race is not a server
       error — it is somebody else having approved first, and the honest answer
       is the same REPLAN REQUIRED a stale plan gets. */
    if (/REPLAN_REQUIRED/.test(String((err && err.message) || err))) {
      return badRequest(
        'REPLAN REQUIRED — the day changed while this approval was in flight. Another ' +
        'phone may have approved, or a stop may have been delivered. Nothing was changed. ' +
        'Open ROUTES again to get a fresh plan.',
        { replan_required: true, routes_changed: 0, raced: true,
          expected_revision: expectedRevision });
    }
    return fail(500, 'COMMIT_FAILED',
      'The day was not approved. Nothing was changed — the whole approval is applied ' +
      'together or not at all, so no driver has half a route. ' +
      String((err && err.message) || err),
      { routes_changed: 0, committed: false });
  }

  /* No audit call here: it is inside the batch above, where it belongs. */
  return ok(result);
});

function round2(n) { return Math.round(n * 100) / 100; }
