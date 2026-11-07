/* /api/operator/plan — ONE recommended whole-day plan.

     GET  ?date=YYYY-MM-DD        → the recommendation (runs the engine)
     POST { date, action: 'APPROVE_ALL', plan }  → creates/updates every route,
            assigns stops in the recommended order, approves them all, and
            versions the plan. One action, per the owner's requirement.

   The plan comes from the EXISTING hsf-dispatch Revision 3 optimizer (vendored,
   see docs/LOGISTICS_INTEGRATION_V1.md) — no second optimizer was written. */

import { capacityOf, evidenceOf, trucksByDriver, readiness, planningCapacityOf } from '../../_lib/trucks.mjs';
import { noteRouteApprovals, deliverDriverAlerts } from '../../_lib/driver-notify.mjs';
import { handler, ok, badRequest, fail, readJson, requireDb, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { categorizeOrders } from '../../_lib/eligibility.mjs';
import { newId, nowIso, audit, selectIn } from '../../_lib/db.mjs';
import { getActiveStandards, forWood } from '../../_lib/standards.mjs';
import { buildOptInput, recommendPlan, defaultAssumptions, juniorEquivalent, searchMeter } from '../../_lib/optimizer/adapter.mjs';
import { judgeOrders } from '../../_lib/priority.mjs';
import { commitmentInterval } from '../../_lib/commitments.mjs';
import { recommend as recommendDeferral, serveAllFeasible, laborCentsFor, betterShortDay, pinsOnLeftOut }
  from '../../_lib/oversubscription.mjs';
import { OBJECTIVE } from '../../_lib/priority.mjs';
import { homeBasePoint } from '../../_lib/home-base.mjs';
import { routeView } from '../../_lib/route-view.mjs';
import { customerTotalInputs } from '../../_lib/customer-total.mjs';
import { committedPlan, uncommittedOrders, repairSignals } from '../../_lib/committed-plan.mjs';
import { repairPlan } from '../../_lib/repair-plan.mjs';
import { rollingRepair, automaticRollingRepair } from '../../_lib/rolling-dispatch.mjs';
import { respectBarnWood, barnWoodConstraints } from '../../_lib/route-repair-auto.mjs';
import { reloadChoicesFor, planningShape } from '../../_lib/reload-points.mjs';
import { loadInputs, dayTravelMatrix } from '../../_lib/day-inputs.mjs';
import { computeTravelMatrix, orderMatrixPoint } from '../../_lib/geo-adapter.mjs';
import { driverEvidence, rankDrivers } from '../../_lib/recommend.mjs';
import { computeInputHash, preflight, buildCommit, assignmentsFingerprint, eligibleOrderIds }
  from '../../_lib/day-commit.mjs';
import { issuePlanArtifact, verifyPlanSubmission, consumeArtifactStatement,
         casStatement, currentRevision, currentDateRevision, retentionStatements, PLAN_REFUSALS }
  from '../../_lib/plan-authority.mjs';
import { loadRoutePins, pinsForOrders, planWithPins, pinsNotKept, pinNotKeptWords } from '../../_lib/route-pins.mjs';
import { applyReferralPins, referralRepairPins } from '../../_lib/referral-pins.mjs';
import { measureUnmeasured } from '../../_lib/distance-on-arrival.mjs';
import { sendCheck, sendCheckSummary, testNowMs, PAST_TIMES_REFUSAL } from '../../_lib/send-check.mjs';
import { notePlan, lastCommitView, withDriverNames, sendOutcome } from '../../_lib/send-outcome.mjs';
import { crewReport } from '../../_lib/crew-intent.mjs';
import { ensureDayPackets } from '../../_lib/day-packet-store.mjs';
import { timeHandArrangement, HAND_ORDER_BASIS } from '../../_lib/manual-times.mjs';
import { addPullForward } from '../../_lib/idle-fill.mjs';
const planOrderIds = (p) => ((p && p.assignments) || []).flatMap((a) => (a.stops || []).map((st) => st.order_id));


/* WHAT THE PLAN DID NOT KNOW.

   A plan is only as good as its inputs, and the inputs that are missing are
   invisible on a screen that only shows the answer. The owner should be able to
   see, before approving, exactly which facts the engine had to work around:
   an address that cannot be driven to, a truck whose capacity was guessed, a
   driver who never said yes. Each entry names the thing and says what to do. */
/* The missing-input report for a day that has already been sent. Uses the same
   loader and the same helper as the planning path — the point is that the two
   screens cannot describe the same day differently. */
async function committedMissingInputs(db, date) {
  try {
    const inputs = await loadInputs(db, date);
    return missingInputs({
      orders: inputs.orders, planDrivers: inputs.planDrivers, trucks: inputs.trucks,
      truckChoicesNeeded: inputs.truckChoicesNeeded,
      availAll: inputs.availAll, drivers: inputs.drivers
    });
  } catch { return []; }
}

function missingInputs({ orders, planDrivers, trucks, availAll, drivers, truckChoicesNeeded }) {
  const items = [];

  /* NOBODY HAS SAID WHICH TRUCK (5.0H.56 continuation, Item 2).

     A driver with two trucks and no choice for this day has no capacity, so the
     optimizer leaves them out entirely. Without this blocker that reads as
     "Lowell wasn't needed today" rather than "nobody answered a question", and
     the day quietly plans around a driver who is available.

     It is HIGH because it removes a whole driver from Saturday, and because the
     answer takes one tap. */
  const needChoice = truckChoicesNeeded || [];
  const availableNeedChoice = needChoice.filter((c) =>
    (planDrivers || []).some((d) => d.id === c.driver_id));
  if (availableNeedChoice.length) {
    items.push({
      kind: 'TRUCK_NOT_CHOSEN',
      severity: 'HIGH',
      count: availableNeedChoice.length,
      what: availableNeedChoice.length === 1
        ? availableNeedChoice[0].display_name + ' can drive, but has more than one truck and nobody has said which one is coming'
        : availableNeedChoice.length + ' drivers have more than one truck and nobody has said which one is coming',
      who: availableNeedChoice.map((c) => c.display_name),
      do_this: 'Tap the driver on WHO CAN DRIVE and pick the truck. ' +
        'Until then they have no capacity and get no customers.',
      choices: availableNeedChoice
    });
  }

  const noAddress = orders.filter((o) => !String(o.address || '').trim());
  if (noAddress.length) {
    items.push({
      kind: 'INCOMPLETE_ADDRESS',
      severity: 'HIGH',
      count: noAddress.length,
      what: noAddress.length + (noAddress.length === 1 ? ' order has no address' : ' orders have no address'),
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
  /* Approval's question (Stage K0 port, OS1), so the missing-inputs list names every truck the
     planner will not use, including an UNKNOWN one that only carries a model or a single load. */
  /* THE TRUCKS OF THE DRIVERS ON THIS DAY (operator-p0-operability-1). `trucks` is every active driver's
     day truck; this named the UNKNOWN trucks of drivers who never said YES as what the plan did not
     know, and said nothing about a committed driver with no truck row. The crew report now names the
     committed driver; this list keeps to the trucks the day could actually use. */
  const onDay = new Set(planDrivers.map((d) => String(d.id)));
  const dayTrucks = trucks.filter((t) => onDay.has(String(t.driver_id)));
  const noEvidence = dayTrucks.filter((t) => planningCapacityOf(t) === null);
  const guessedTrucks = dayTrucks.filter((t) => evidenceOf(t) === 'ESTIMATED' && capacityOf(t) !== null);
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
/* HAS SATURDAY MOVED SINCE IT WAS SENT? (5.0H.57, Part 30.)
 *
 * `plan_commits.input_hash` is what the day was approved AGAINST — the exact
 * fingerprint of the orders, addresses, packages, windows and dates the plan
 * was built from. Recomputing it now and comparing is the whole test: if the
 * two differ, something a plan depends on has changed since the drivers were
 * sent out, and there is a change worth calculating.
 *
 * It is deliberately the same hash the APPROVAL checks. If it were a different
 * or looser test, this screen could offer a repair the approval would then
 * refuse — or, worse, stay silent about a change the approval would have
 * caught, which is how a customer goes missing.
 *
 * Cheap enough to run on an ordinary read: one hash over one day's orders.
 */
async function sentDayHasChanged(db, date) {
  try {
    const commit = await db.prepare(
      `SELECT input_hash FROM plan_commits
        WHERE delivery_date = ? AND status = 'COMMITTED'
        ORDER BY created_at DESC LIMIT 1`
    ).bind(date).first();
    if (!commit || !commit.input_hash) return false;
    const now = await computeInputHash(db, date);
    /* The hash itself when changed (truthy), so the automatic repair keys its answer on it (maps-cost-1). */
    return String(now) !== String(commit.input_hash) ? String(now) : false;
  } catch {
    /* A day that cannot be checked is not declared changed. Offering a repair
       on the strength of a failed query would put a proposal in front of Harlan
       for a day nothing had happened to. */
    return false;
  }
}

/* The newest recommended change for a day that has moved since it was sent.
 *
 * Returns an empty object when nothing has changed, so an unchanged day carries
 * no repair fields at all and the screen has nothing to render — rather than a
 * "no change needed" object every consumer has to learn to ignore.
 *
 * Never throws: a day whose change cannot be computed is a day Harlan still
 * needs to be able to open. */
async function automaticChange(db, env, date) {
  try {
    const changedHash = await sentDayHasChanged(db, date);
    if (!changedHash) return {};
    /* At most once in ten minutes while only the trucks move (maps-cost-1): see automaticRollingRepair. */
    const repaired = await automaticRollingRepair(db, env, date, { inputHash: changedHash }).catch(() => null);
    if (!repaired || !repaired.has_assignments) return {};
    return {
      repair_summary: repaired.summary,
      repair_kind: repaired.kind || 'ROLLING',
      repair_was_automatic: true,
      repair_road_basis: repaired.road_basis || null,
      repair_checked_at: repaired.checked_at || null,
      ...(repaired.road_note ? { repair_road_note: repaired.road_note } : {}),
      driver_anchors: repaired.anchors || null,
      onboard_inventory: repaired.inventory || null
    };
  } catch {
    return {};
  }
}

/* Has anybody actually done anything on this day yet?
 *
 * Deliberately broader than "is the committed state intact": a delivery that
 * has been made is a fact about the world, and it stays a fact when somebody
 * assigns a customer by hand five minutes later. */
async function dayHasStartedWork(db, date) {
  try {
    const commit = await db.prepare(
      `SELECT 1 AS ok FROM plan_commits
        WHERE delivery_date = ? AND status = 'COMMITTED' LIMIT 1`).bind(date).first();
    if (!commit) return false;
    const row = await db.prepare(
      `SELECT COUNT(*) AS n
         FROM route_stops s JOIN routes r ON r.id = s.route_id
        WHERE r.route_date = ? AND r.status != 'CANCELED'
          AND (UPPER(s.status) IN ('COMPLETE','CANCELED')
               OR EXISTS (SELECT 1 FROM completion_events e
                           WHERE e.route_stop_id = s.id))`
    ).bind(date).first();
    return !!(row && Number(row.n) > 0);
  } catch {
    return false;
  }
}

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

/* SAT-CREW: the owner's crew beside a sent day or a repair, so the one control reads the same there. */
async function sentDayCrew(db, date, planLike) {
  try {
    const inputs = await loadInputs(db, date);
    return crewReport({ inputs, plan: planLike, allDrivers: inputs.drivers });
  } catch (e) { return { error: String((e && e.message) || e) }; }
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

  /* THE LAST COMMIT IS READ FIRST (RI1-DECISION, 2026-09-25).

     This response is several reads, not one snapshot, and `last_commit` used to be the LAST of
     them — after the plan, and on a committed day after automaticChange(), which works out a whole
     repair and takes seconds on a slow machine. A commit landing in that window produced an answer
     that said "version 3" while carrying version 2's routes: the release gate caught it as the
     withdrawn driver still on a day whose new version had already dropped them. The next read was
     right, so nobody on a phone would have been hurt — but "did my approval land" is exactly the
     question this field answers, and it must never be ahead of the plan beside it.

     Read here, before anything about the plan, the commit can only be as new as the plan or older.
     A reader waiting for a new version therefore always gets that version's plan with it. */
  const lastCommitRow = await db.prepare(
    `SELECT idempotency_key, status, plan_id, input_hash, created_at, created_by, result_json
       FROM plan_commits WHERE delivery_date = ? AND status = 'COMMITTED'
      ORDER BY created_at DESC LIMIT 1`).bind(date).first().catch(() => null);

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
              s.visit_key, s.visit_count, s.load_je, s.operational_snapshot_json,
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
      /* NO TIMES BORROWED FROM ANOTHER PLAN (5.0H.44). Carrying over times from
         the plan this arrangement REPLACED would measure a hand-built day
         against a schedule for a different day and call the difference
         lateness. The stops start untimed here; the times are computed for THIS
         order just below (replan-after-drop-1), and a route that cannot be
         timed stays NULL, which every reader treats as "no baseline". */
      /* A trip of a split order keeps its portion when the day is re-arranged by hand
         (order-split-trips-1), so approval can tell the trips apart. */
      let visit = null;
      if (Number(row.visit_count) > 1) {
        let snap = {};
        try { snap = JSON.parse(row.operational_snapshot_json || '{}') || {}; } catch { snap = {}; }
        visit = { key: Number(row.visit_key) || 1, count: Number(row.visit_count),
          ...(snap.visit && snap.visit.split ? { split: true } : {}),
          je: row.load_je === null || row.load_je === undefined ? null : Number(row.load_je),
          pieces: snap.visit && snap.visit.pieces !== undefined ? snap.visit.pieces : null,
          items: Array.isArray(snap.items) ? snap.items.map((it) => ({ package: it.package,
            quantity: it.quantity, custom_pieces: it.custom_pieces ?? null })) : [] };
      }
      byDriver.get(row.driver_id).stops.push({
        order_id: row.order_id, customer_name: row.customer_name,
        stop_sequence: row.stop_sequence, service_minutes: null, package_label: '',
        planned_arrival_min: null, planned_departure_min: null,
        ...(visit ? { visit } : {})
      });
    }
    const manualAssignments = [...byDriver.values()];
    /* THE HAND ORDER, TIMED (replan-after-drop-1, production 10/17). Every route used to be frozen with
       NULL times, so a driver dropping out of Sunday could not be repaired ("nothing sent says when he
       leaves the barn") and the barn time, the PDF and the day-before windows had nothing to read. The
       optimizer's own timing model is run on exactly this order (see manual-times.mjs); a route it
       cannot time keeps NULL, alone. The times are estimates and say so; the order is still the
       Operator's, and the fingerprint (driver + ordered orders) is unchanged by them. */
    const handTimes = manualAssignments.length
      ? await timeHandArrangement(db, context.env, date, manualAssignments).catch(() => ({ timed: new Map(), untimed: [] }))
      : { timed: new Map(), untimed: [] };
    for (const a of manualAssignments) {
      const t = handTimes.timed.get(String(a.driver_id));
      if (!t) continue;
      const at = new Map(t.stops.map((st) => [st.order_id, st]));
      for (const st of a.stops) {
        const x = at.get(String(st.order_id)) || {};
        st.planned_arrival_min = x.planned_arrival_min ?? null;
        st.planned_departure_min = x.planned_departure_min ?? null;
      }
      Object.assign(a, { starts_at_barn: t.starts_at_barn, finishes: t.finishes, paid_minutes: t.paid_minutes,
        load_segments: t.load_segments, times_basis: t.times_basis });
    }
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
              'capacity, loads and promised times.',
              handTimes.timed.size
                ? 'The times are HSF\u2019s estimate for your order (loading, barn trips and driving included).'
                : 'HSF could not estimate times for this order, so none are sent.',
              ...handTimes.untimed.map((u) => 'No times for ' +
                ((manualAssignments.find((a) => a.driver_id === u.driver_id) || {}).driver_name || 'one driver') +
                '\u2019s route: HSF could not time it in this order.')],
      times_basis: handTimes.timed.size ? HAND_ORDER_BASIS : null,
      untimed_routes: handTimes.untimed
    } : null;

    const manualPlanId = 'manual_' + date + '_' + manualHash.slice(0, 16);
    const manualEligible = await eligibleOrderIds(db, date);
    const manualCanonical = manualAssignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((st) => ({ order_id: st.order_id,
        ...(st.visit ? { visit: st.visit } : {}) }))
    }));
    /* What approval freezes: the same decision, with the estimated times beside it. */
    const manualTimed = manualAssignments.map((a) => ({
      driver_id: a.driver_id, starts_at_barn: a.starts_at_barn || null, finishes: a.finishes || null,
      paid_minutes: a.paid_minutes ?? null, load_segments: a.load_segments || null, times_basis: a.times_basis || null,
      ...(Array.isArray(a.parts) ? { parts: a.parts } : {}),
      stops: a.stops.map((st) => ({ order_id: st.order_id, planned_arrival_min: st.planned_arrival_min,
        planned_departure_min: st.planned_departure_min, ...(st.visit ? { visit: st.visit } : {}) }))
    }));

    /* The server keeps this arrangement. Approval is checked against THIS row,
       not against anything the client sends back. */
    const manualArtifact = manualPlan ? await issuePlanArtifact(db, {
      planId: manualPlanId, date, source: 'MANUAL', dataMode: 'PRODUCTION',
      operatorId: (actor && actor.identity) || null,
      assignments: manualTimed, eligibleOrderIds: manualEligible,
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
      /* THE SAME CHECK THE SEND RUNS (Q3 S4), on the arrangement as it stands. */
      send_check: manualPlan ? sendCheckSummary(await sendCheck(db, { date, assignments: manualCanonical,
        eligible: manualEligible, manual: true, source: 'MANUAL', nowMs: testNowMs(context) }).catch(() => null)) : null,
      plan: manualPlan && Object.assign(manualPlan, {
        route_view: routeView(manualPlan, { date, travel_basis: manualPlan.travel_basis }) }),
      reason: manualPlan ? null : 'No stops have been arranged for that date yet',
      missing_inputs: [],
      top_drivers: []
    });
  }

  /* ======================================================================
     A DAY THAT HAS BEEN SENT IS READ, NOT RE-DECIDED (5.0H.51, P0).

     Everything below this block runs the optimizer. That is the right answer
     for a day being planned and the wrong answer for a day already on the
     drivers' phones: the optimizer is free to prefer a different assignment,
     and after some deliveries land it usually does. The screen then disagrees
     with the phones, and the screen is the one that is wrong.

     So once the day is approved, the plan comes from the commitment — the
     routes, the stops, the load bands, the frozen customer snapshot — and the
     optimizer is not asked. Progress and live location move the projected
     TIMES. Nothing here can move who carries whom; there is no code path in
     `committed-plan.mjs` that could invent one.

     Changing an approved day is a REPAIR: explicit, audited, and it writes a
     new route version, which this same read then returns as the new
     commitment.
     ====================================================================== */
  {
    /* THE EXPLICIT DOOR BACK TO THE OPTIMIZER (Part 7).
     *
     * A sent day can still need changing — a driver drops out, a customer moves
     * their window, a late order arrives. That is a REPAIR, and a repair is an
     * act, not a side effect of looking. `?replan=1` is the act: it asks for a
     * fresh plan and a fresh approval token, and the owner then approves it,
     * which writes a new route version and a new commitment.
     *
     * Everything else — every ordinary read, every refresh, every map open —
     * gets the day that was sent. */
    const wantsReplan = url.searchParams.get('replan') === '1' ||
                        url.searchParams.get('repair') === '1';
    const approvedState = await dayApprovedState(db, date);

    /* THE REPAIR THAT KNOWS WHAT HAS ALREADY HAPPENED (5.0H.52).
     *
     * `?replan=1` used to hand the whole day back to the optimizer, which then
     * proposed moving deliveries that were already made — and the approval
     * refused it. On a Saturday that is under way, the repair excludes finished
     * and started work from the solve and carries it through untouched, so the
     * proposal is one the approval can accept. */
    /* THE CHANGE IS CALCULATED WHETHER OR NOT SOMEBODY ASKED (5.0H.57, Part 30).
     *
     * `?replan=1` existed because building a repair was treated as an action
     * with a cost — Harlan tapped BUILD THE CHANGE and then looked at what came
     * back. But a proposal changes nothing: no route moves, no driver is told
     * anything, nothing is written that a person has not approved. The tap was
     * buying him the right to see information the software could simply have
     * had ready.
     *
     * So when a sent day no longer matches what was sent, the newest repair is
     * computed on the way past. Harlan opens the day and the answer is already
     * there. SEND remains an explicit human act, and it is the only thing that
     * changes anything.
     *
     * `?replan=1` still works, unchanged, because an Operator who wants to
     * force a fresh look should be able to. */
    /* A SENT DAY IS STILL WHAT THIS ENDPOINT RETURNS.
     *
     * The first version of this took the repair BRANCH whenever the day had
     * changed, which quietly replaced the committed-day response — no
     * `last_commit`, a different `source`, a different plan — on an ordinary
     * read. Everything downstream that asks "what was sent" got a proposal
     * instead, and a concurrency suite caught it by reading a field that had
     * silently vanished.
     *
     * So the automatic repair is ATTACHED to the sent day (further down),
     * never substituted for it. `?replan=1` is the explicit request to be
     * given the proposal AS the plan, and only that takes this branch. */
    /* A DAY THAT HAS STARTED MUST NOT BE OFFERED A NAKED RE-SOLVE
     * (found 5.0H.57).
     *
     * `dayApprovedState` compares the committed day against the routes as they
     * are now, and answers false the moment they differ — which includes the
     * ordinary act of assigning a customer by hand on a Saturday that is under
     * way. The endpoint then fell through to the normal planning path and
     * offered a fresh optimizer plan: a whole-day re-solve, free to hand an
     * already-delivered customer to somebody else.
     *
     * The approval refused it, correctly, with PROTECTED_WORK_MOVED. So nothing
     * unsafe could ship — but Harlan was handed a plan he could not send and no
     * way forward, at eleven o'clock on a Saturday, which is its own kind of
     * failure.
     *
     * THE RULE: once a day has been sent and anybody has done anything, the
     * only thing this endpoint may offer is a repair that knows what has
     * happened. Whether a draft assignment has drifted the routes since is
     * beside the point — the deliveries are still made. */
    const started = approvedState.approved ? false : await dayHasStartedWork(db, date);
    if ((approvedState.approved && wantsReplan) || (started && wantsReplan)) {
      /* ROLLING FIRST: from where the trucks actually are, with the wood
         actually in them. It falls back to the barn-start repair when the day
         has not left the barn yet, or when no anchor can be established — that
         is not a degraded answer, it is the correct one for a day that has not
         started. */
      let repaired = await rollingRepair(db, context.env, date).catch(() => null);
      let repairKind = 'ROLLING';
      /* ROLLING FIXES ORDERS. IT DOES NOT FIX DRIVERS (S12, 2026-09-18).
       *
       * ROLLING's whole job is inserting a new or changed ORDER into a day that is already
       * happening, anchored to where trucks actually are. It has nothing to offer when what
       * changed is a DRIVER: a confirmed driver's own hours tightened after the day was sent, so
       * his sent route's last stop now runs past his (possibly hard) end — no order moved, so
       * ROLLING correctly finds nothing to insert and hands back the day exactly as sent, which
       * `repairSignals` (below) now also checks independently and would call needing a repair.
       * A day that ROLLING would offer as its own answer while a real signal says otherwise is
       * not what a person should be sent to send. `repairPlan` re-solves the whole future
       * honestly, which is always safe here because nothing has actually started. */
      /* TIMES ROLLING COULD NOT STAND BEHIND ARE NOT OFFERED (rolling-reload-time-1). ROLLING says
         `times_honest: false` when, on its own final routes, adding a stop made somebody earlier: the
         walk has left a barn trip or a wait out. While no wood has left the barn the whole-day repair
         times every load from the barn itself, so it answers instead; once wood is aboard it would
         forget that wood (see below), so ROLLING's answer stands and the flag travels with it. */
      const untimed = !!(repaired && repaired.summary && repaired.summary.times_honest === false &&
        !(repaired.inventory || []).some((i) => Number(i.load_index) > 0));
      if (!repaired || !repaired.assignments.length || untimed) {
        repaired = await repairPlan(db, context.env, date).catch(() => null);
        repairKind = 'BARN_START';
      } else {
        const startedCount = (repaired.summary.started_count || 0) + (repaired.summary.en_route_count || 0) +
          (repaired.summary.done_count || 0);
        if (!startedCount) {
          const committedForSignal = await committedPlan(db, date).catch(() => null);
          const signals = committedForSignal ? await repairSignals(db, date, committedForSignal) : { needed: false };
          /* ST1: every driver-side truth ROLLING cannot see — hours, a pin, the truck — goes to the whole-day repair. */
          /* Once a load has left the barn, a barn-start re-solve would forget the wood aboard
             (a truck switch with the wood TRANSFERRED is exactly that day), so only the S12 hard
             end still re-solves then; the other driver-side reasons keep ROLLING's answer. */
          const woodAboard = (repaired.inventory || []).some((i) => Number(i.load_index) > 0);
          /* A DRIVER WHO DROPPED OUT IS A DRIVER-SIDE CHANGE TOO (replan-after-drop-1, production 10/17).
             ROLLING moves his customers onto routes that are already sent and never adds the driver who
             just said yes; on a hand-arranged day it could not even time them ("Nothing sent says when
             Bowman Jolliffe leaves the barn"), so both of Alton's customers were refused while Milo, free
             from 3 PM, was never asked. Before any wood has left the barn the whole-day repair re-plans
             the crew that is actually coming, which is what a dropped driver needs. */
          /* split-order-1: a split or merge after sending is the Operator's arrangement of drivers; ROLLING keeps the sent
             stops where they are, so only the whole-day repair can carry it out. */
          const DRIVER_SIDE = woodAboard ? ['DRIVER_HARD_END_EXCEEDED']
            : ['DRIVER_HARD_END_EXCEEDED', 'DRIVER_START_LATER', 'PIN_NOT_KEPT',
               'TRUCK_NOT_PLANNABLE', 'TRUCK_CHANGED', 'TRUCK_CANNOT_CARRY', 'SPLIT_CHANGED'];
          const s = repaired.summary || {};
          const withdrew = (s.withdrawn || []).some((x) => (x.released || []).length) ||
            !!(signals.needed && signals.reasons.some((r) => r.kind === 'DRIVER_WITHDREW'));
          /* ONLY WHEN ROLLING'S ANSWER IS NOT ENOUGH (release-c-1). The whole-day repair re-solves every future stop,
             so the driver who stayed could get his own customers back in a different order, after they were told a
             window, while REVIEW REPAIR said everybody else was unchanged (operator-capacity G, 2 runs of 3). It is
             needed when ROLLING could not place somebody, or when somebody who can drive the day is not on the sent
             routes (production 10/17: Milo, free from 3 PM, was never asked); otherwise ROLLING's insertion of the
             dropped driver's customers is the answer, as it was before replan-after-drop-1. */
          let freshDriver = false;
          if (withdrew && !woodAboard && !(s.refused || []).length) {
            const onSent = new Set(((committedForSignal && committedForSignal.assignments) || [])
              .filter((a) => (a.stops || []).length).map((a) => String(a.driver_id)));
            const withdrawnIds = new Set((s.withdrawn || []).map((x) => String(x.driver_id)));
            const can = await loadInputs(db, date).then((x) => x.planDrivers || []).catch(() => []);
            freshDriver = can.some((d) => !onSent.has(String(d.id)) && !withdrawnIds.has(String(d.id)));
          }
          const droppedWork = withdrew && ((s.refused || []).length > 0 || freshDriver);
          /* ROLLING REFUSING FOR WANT OF A SENT TIME IS NOT AN ANSWER (replan-after-drop-1). A route sent
             with no planned times cannot have anybody timed onto it; the whole-day repair times every
             load from the barn itself, so it answers instead of a refusal. */
          const blind = (s.untimed_drivers || []).length > 0 && (s.refused || []).length > 0;
          /* SAT-CREW: ROLLING inserts orders; it never adds a driver. When the owner selected a driver the
             sent routes leave home, or left out one who still has work, only the whole-day repair can
             answer — and it plans the owner's crew (loadInputs applies it). */
          let crewWants = false;
          if (!woodAboard) {
            const ci = await loadInputs(db, date).then((x) => x.crew).catch(() => null);
            const onRoutes = new Set(((committedForSignal && committedForSignal.assignments) || [])
              .filter((a) => (a.stops || []).length).map((a) => String(a.driver_id)));
            const sentAt = (lastCommitRow && lastCommitRow.created_at) || '';
            /* A selected driver the solver cannot see (no plannable truck) is not a reason to re-solve
               the whole day on every look (operator-p0-operability-1): only a usable selected driver
               left off the sent routes is. */
            crewWants = !!(ci && ((ci.usable_selected || ci.selected || []).some((id) => !onRoutes.has(String(id))) ||
              (ci.excluded || []).some((id) => onRoutes.has(String(id))) ||
              (ci.intent.owner_out_by && ci.updated_at && ci.updated_at > sentAt)));
          }
          if (crewWants || (!woodAboard && (droppedWork || blind)) ||
              (signals.needed && signals.reasons.some((r) => DRIVER_SIDE.includes(r.kind)))) {
            /* Labelled by what answered: a whole-day repair that failed leaves ROLLING's answer, and it
               is still called ROLLING (it used to be relabelled BARN_START whatever came back). */
            const whole = await repairPlan(db, context.env, date).catch(() => null);
            if (whole && whole.assignments && whole.assignments.length) {
              repaired = whole;
              repairKind = 'BARN_START';
            }
          }
        }
      }
      /* NOTHING HAS STARTED: A FRESH SOLVE ANSWERS TOO, AND THE BETTER DAY WINS (planner-fit-1, production
         Sun 2026-10-25). On an approved day nobody has driven yet, ROLLING inserts into the routes as sent and
         the barn-start repair only runs for the driver-side reasons above. Saturday night that left the owner a
         repair that served 13 of 15 and gave Warrick Chalmers two stops ending 3:14 PM while he could work to 6:45,
         beside a fresh plan of the same day that served everybody. While no delivery is done, started or on
         its way and no wood has left the barn (the whole-day repair's own classification says so: nothing
         fixed), the whole-day solve is run as well and kept when it serves MORE customers. Serving the same
         customers for less driver time is NOT enough (gate round 1 on release-o, browser/operator-capacity G): the
         whole-day solve re-orders every future stop, so the driver who stayed got his own customers back in a
         different order after they had been told a window, which release-c-1 ruled out. ROLLING's answer stands
         unless the whole-day solve gets somebody delivered that ROLLING leaves out. */
      if (repairKind !== 'BARN_START' && !((repaired && repaired.inventory) || []).some((i) => Number(i.load_index) > 0)) {
        const whole = await repairPlan(db, context.env, date).catch(() => null);
        if (whole && whole.assignments && whole.assignments.length && Number(whole.summary.fixed_count || 0) === 0) {
          const served = (r) => (r && r.assignments ? r.assignments.reduce((n, a) => n + (a.stops || []).length, 0) : 0);
          const sw = served(whole), sr = served(repaired);
          if (!repaired || !repaired.assignments.length || sw > sr) {
            repaired = whole;
            repairKind = 'BARN_START';
          }
        }
      }
      if (repaired && repaired.assignments.length) {
        /* WOOD STILL AT THE BARN GOES AFTER WOOD ON THE TRUCK (P2R). Applied here,
           where every repair is built, so what Lyle approves and what applies on
           its own are the same plan. See respectBarnWood. */
        const woodRules = await barnWoodConstraints(db, date).catch(() => []);
        repaired.assignments = respectBarnWood(repaired.assignments, woodRules);
        /* LYLE'S PINS, ON EXACTLY WHAT WILL BE REVIEWED AND SENT (IN-9). Each engine keeps and reports
           them; wood still at the barn is ordered after wood aboard just above, which can move a pinned
           stop, so the final assignments are checked again by the same checker. Anything not kept is
           named in the summary, and the automatic path turns it into PIN_NOT_KEPT for Lyle. */
        {
          const onDay = new Set(repaired.assignments.flatMap((a) => (a.stops || []).map((st) => String(st.order_id))));
          for (const u of (repaired.summary.unplaced || repaired.summary.refused || [])) onDay.add(String(u.order_id));
          const storedPins = pinsForOrders(await loadRoutePins(db, date), [...onDay]);
          /* The referrals the engines were handed (route-change-notice-1), so one the final order does not keep is
             named here instead of surfacing only as APPROVE_ALL's REFERRER_NOT_WITH_ORDER. */
          const dayOrders = await selectIn(db, (q) => `SELECT id, preferred_driver_id FROM orders WHERE id IN (${q})`,
            [...onDay]).catch(() => []);
          const livePins = storedPins.concat(await referralRepairPins(db, date, dayOrders, storedPins));
          const driverNames = new Map(((await db.prepare('SELECT id, display_name FROM drivers').all()
            .catch(() => null)) || { results: [] }).results.map((d) => [String(d.id), d.display_name]));
          const reported = new Map(((repaired.summary.pins_not_kept) || []).map((p) => [String(p.order_id), p]));
          const drivingIds = repaired.available_drivers ? new Set(repaired.available_drivers.map(String)) : null;
          const names = new Map();
          for (const a of repaired.assignments) for (const st of a.stops || []) names.set(String(st.order_id), st.customer_name || null);
          repaired.summary.pins_not_kept = livePins.length
            ? pinsNotKept({ assignments: repaired.assignments }, livePins, { drivingIds }).map((p) =>
                reported.get(String(p.order_id)) || { ...p, customer_name: names.get(String(p.order_id)) || null,
                  what: pinNotKeptWords(p, { customer: names.get(String(p.order_id)),
                    driverName: p.driver_id ? driverNames.get(String(p.driver_id)) || null : null,
                    because: woodRules.length ? 'wood still at the barn has to come after the wood already on the truck' : null }) })
            : [];
        }
        const eligible = await eligibleOrderIds(db, date);
        /* THE TIMES TRAVEL WITH THE REPAIR (owner cycle defect 1). Approval freezes the planned
           arrival and departure from this artifact, never from the request, and this artifact carried
           order ids only, so sending a REVIEW REPAIR (or an automatic one) erased every approved
           arrival on the day. The repair engines computed times: the barn-start repair from the
           optimizer, the rolling repair by walking its final order. Work already fixed keeps the time
           it was sent with. A time the engine did not compute stays unknown; it is never made up. */
        const sentTimes = new Map();
        for (const a of ((repaired.committed && repaired.committed.assignments) || [])) {
          for (const st of a.stops || []) {
            sentTimes.set(String(st.order_id), { arrive: st.planned_arrival_min, depart: st.planned_departure_min });
          }
        }
        const minute = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
        const canonical = repaired.assignments.map((a) => ({
          driver_id: a.driver_id,
          starts_at_barn: a.starts_at_barn || null,
          ...(Array.isArray(a.parts) ? { parts: a.parts } : {}),
          stops: a.stops.map((st) => {
            const sent = st.fixed ? (sentTimes.get(String(st.order_id)) || {}) : {};
            return { order_id: st.order_id,
              planned_arrival_min: minute(st.planned_arrival_min) ?? minute(sent.arrive),
              planned_departure_min: minute(st.planned_departure_min) ?? minute(sent.depart),
              ...(st.visit ? { visit: st.visit } : {}) };
          })
        }));
        const repairHash = await computeInputHash(db, date);
        const planId = 'repair_' + date + '_' + repairHash.slice(0, 16);
        const artifact = await issuePlanArtifact(db, {
          planId, date, source: 'REPAIR', dataMode: 'PRODUCTION',
          operatorId: (actor && actor.identity) || null,
          assignments: canonical, eligibleOrderIds: eligible,
          inputHash: repairHash,
          travelBasis: (repaired.committed && repaired.committed.travel_basis) || null
        });
        const basisOf = repaired.solved_with || repaired.committed;
        const shaped = {
          source: 'REPAIR',
          plan_kind: basisOf.plan_kind,
          plan_kind_label: basisOf.plan_kind_label,
          stop_order_is_road_aware: basisOf.stop_order_is_road_aware,
          travel_basis: basisOf.travel_basis,
          objective: repaired.committed.objective || {},
          assignments: repaired.assignments,
          unassigned: repaired.summary.unplaced ||
            (repaired.summary.refused || []).map((r) => ({
              order_id: r.order_id, customer_name: r.customer_name, why: r.why })),
          notes: []
        };
        return ok({
          delivery_date: date,
          source: 'REPAIR',
          plan_id: planId,
          input_hash: repairHash,
          plan_fingerprint: artifact ? artifact.fingerprint : null,
          server_plan_token: artifact ? artifact.token : null,
          plan_expires_at: artifact ? artifact.expires_at : null,
          plan_revision: await currentRevision(db, date, 'PRODUCTION'),
          plan_date_revision: await currentDateRevision(db, date, 'PRODUCTION'),
          eligible_order_ids: eligible,
          day_approved: true,
          plan: shaped,
          /* EVERYTHING A PERSON DECIDES ON, and nothing about the solver. */
          repair_summary: repaired.summary,
          repair_kind: repairKind,
          /* Where each truck was taken to be, and what was in it. Human-facing:
             the day screen says "Just finished Marsh, 4 min ago" rather than a
             coordinate, and a person can tell at a glance whether the plan was
             built on something real. */
          driver_anchors: repaired.anchors || null,
          onboard_inventory: repaired.inventory || null,
          repair_road_basis: repaired.road_basis || null,
          /* Automatic rather than asked for, so the screen can say so instead
             of offering a button that computes what is already computed. */
          repair_was_automatic: !wantsReplan,
          /* THE SAME CHECK THE SEND RUNS (Q3 S4), on the repair as offered. */
          send_check: sendCheckSummary(await sendCheck(db, { date, assignments: canonical, eligible,
            source: 'REPAIR', nowMs: testNowMs(context) }).catch(() => null)),
          crew: await sentDayCrew(db, date, { assignments: repaired.assignments, owner: repaired.owner || null }),
          missing_inputs: await committedMissingInputs(db, date),
          top_drivers: []
        });
      }
      /* No committed day to repair, or nothing left to plan: fall through to
         the ordinary planning path rather than inventing an answer. */
    }

    if (approvedState.approved && !wantsReplan) {
      const sent = await committedPlan(db, date);
      if (sent) {
        /* The frozen customer amount, with what it is made of (fee-total-display-1). */
        sent.route_view = routeView(sent, { date, travel_basis: sent.travel_basis, frozen: true,
          prices: await customerTotalInputs(db, planOrderIds(sent)).catch(() => null) });
        const late = await uncommittedOrders(db, date);
        return ok({
          delivery_date: date,
          source: 'COMMITTED',
          plan_id: null,
          input_hash: null,
          plan_fingerprint: null,
          /* NO TOKEN. A committed day is not an offer to approve — approving it
             again is a repair, which has its own path and its own version. */
          server_plan_token: null,
          plan_expires_at: null,
          plan_revision: await currentRevision(db, date, 'PRODUCTION'),
          plan_date_revision: await currentDateRevision(db, date, 'PRODUCTION'),
          eligibility: await categorizeOrders(db, date),
          day_approved: true,
          plan: sent,
          /* Orders that arrived after the day went out. Named beside the
             committed plan rather than folded into it, because putting a new
             customer on a sent route is a repair. */
          /* WHAT HAS CHANGED SINCE IT WENT OUT, and nothing about what to do —
             deciding that is a repair, and a repair is an act. */
          repair: await repairSignals(db, date, sent),
          not_on_a_route: late.map((o) => ({
            order_id: o.order_id, customer_name: o.customer_name,
            package: o.package, amount_due_cents: o.amount_due_cents,
            time_commitment: o.time_commitment || null
          })),
          /* THE SAME FACTS THE PLANNING SCREEN REPORTS. A day does not stop
             having unverified addresses or an unmeasured truck because it was
             sent, and hiding that after approval is how a known weakness
             becomes a surprise on Saturday morning. Read from the same helper,
             so the two screens cannot describe the day differently. */
          missing_inputs: await committedMissingInputs(db, date),
          crew: await sentDayCrew(db, date, { assignments: sent.assignments || [] }),
          top_drivers: [],
          /* THE CHANGE, ALREADY WORKED OUT (5.0H.57, Part 30).
           *
           * A proposal changes nothing — no route moves, no driver is told
           * anything, nothing is written that a person has not approved. So
           * making Harlan tap BUILD THE CHANGE was charging him for a
           * calculation. When the day no longer matches what was sent, the
           * newest change is computed here and travels beside the sent day.
           *
           * The sent day remains the answer to "what did we send". This is the
           * answer to "and what should we do about it", which is a different
           * question and gets a different field. */
          ...(await automaticChange(db, context.env, date)),
          ...(await (async () => {
            /* ONE PERSISTENT SEND OUTCOME (Q3 S1): version, when, and to whom, from the commit. */
            const lc = await withDriverNames(db, lastCommitView(lastCommitRow));
            return { last_commit: lc, send_outcome: await sendOutcome(db, { date, sent: true, lastCommit: lc }) };
          })().catch(() => ({ last_commit: null, send_outcome: null })))
        });
      }
    }
  }

  /* NEVER MEASURED IS NOT LOCAL, BEFORE THE PLAN IS OFFERED (Q3 S4). The approval measures any
     order nobody measured before it judges the day, so a far order first measured there was a
     refusal the screen had not shown. Measured here first, before the input hash and the token, so
     the plan on screen and the send judge the same distance. Swallowed, as at the approval. */
  await measureUnmeasured(context.env, db, date, { request: context.request }).catch(() => null);

  const inputsAll = await loadInputs(db, date);
  const { std, orders, drivers, planDrivers, availability, availAll, trucks,
          truckChoicesNeeded } = inputsAll;

  const dayJE = orders.reduce((n, o) =>
    n + (o.items_je != null ? o.items_je : juniorEquivalent(o.package, forWood(std, o.wood_effective), o.custom_pieces)), 0);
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
      /* DECLINED WAS MISSING HERE, AND ONLY HERE (found 5.0H.56 continuation).
         The Operator renders "Accepted N · pending N · declined N of N
         drivers" from this object. Every other return path builds it with all
         four counts; this one — the path taken whenever nobody has accepted
         yet, which is the state Harlan looks at FIRST every Saturday — omitted
         `declined`, so the line read "declined undefined". */
      coverage: {
        accepted: 0,
        pending: availAll.filter((a) => a.response === 'PENDING').length,
        declined: availAll.filter((a) => a.response === 'NO').length,
        drivers_on_file: drivers.length
      }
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
  const roadHeader = testControlsEnabled(context.env)
    ? context.request.headers.get('X-HSF-Test-Road') : null;

  const barnPoint = await homeBasePoint(db);
  /* RELOADS THE OPERATOR HAS MOVED OFF THE BARN (5.0H.49).

     Their points go into the SAME travel matrix as the customers, after them,
     which is what makes the change real rather than cosmetic: the leg into the
     reload, the leg out of it and every arrival that follows are measured, not
     relabelled. Their indices continue past the customers and that ordering is
     the contract buildOptInput relies on. */
  const reloadChoices = await reloadChoicesFor(db, date);
  const reloadShape = planningShape(reloadChoices, orders.length + 1);
  const travelPoints = barnPoint
    ? [barnPoint, ...orders.map(orderMatrixPoint),
       ...reloadShape.points.map((p) => (
         typeof p.latitude === 'number' && typeof p.longitude === 'number'
           ? { latitude: p.latitude, longitude: p.longitude,
               ...(p.place_id ? { place_id: p.place_id } : {}) }
           : { address: p.address || '' }))]
    : null;
  let matrix = null, travelNote = 'no home base on file', mapBudgetNote = null;
  if (travelPoints) {
    const road = await computeTravelMatrix(context.env, db, travelPoints, {
      mode: 'ROAD_NETWORK',
      /* Test controls only — see computeTravelMatrix. Lets the visual suite
         render the NORMAL road-aware Saturday on a machine with no Maps key,
         instead of only ever photographing the degraded fallback.

         Written in the house ternary shape on purpose: tests/backend/
         test-controls.test.mjs proves every test-header read in this file sits
         behind the gate, and it recognises that shape. Inventing a second
         idiom would have meant loosening the guard to accommodate it. */
      syntheticRoad: roadHeader === '1',
      screen: 'plan', date
    });
    if (road && road.ok && road.matrix) { matrix = road.matrix; travelNote = 'real road data'; }
    else if (road && road.fallback_matrix) {
      /* PAST THE MONTH'S ROAD-DATA BUDGET (maps-cost-1): roads already on file, estimates for the
         rest, labelled ESTIMATED so the plan is a CAPACITY DRAFT and says why. Planning never stops. */
      matrix = road.fallback_matrix; travelNote = road.reason || road.status; mapBudgetNote = road.note || null;
    }
    else travelNote = (road && (road.reason || road.status)) || 'travel provider unavailable';
  }

  /* WHO HSF PROTECTS, WORKED OUT BEFORE THE PLAN RATHER THAN AFTER (5.0H.45).

     On the overwhelming majority of Saturdays this changes nothing at all: the
     day fits, every customer is served, and the judgements only ever mattered
     as a tie-break that never got consulted. They are computed anyway, because
     the alternative is discovering on the one day it matters that the planner
     has no idea which customers HSF has already made promises to. */
  const judgements = await judgeOrders(db, orders, date, commitmentInterval);

  /* TWO PHASES, AND THE FIRST ONE ANSWERS THE ONLY QUESTION THAT MATTERS.
   *
   * PHASE 1 asks whether ANY plan serves every customer, with the search
   * steered hard toward finding one. If it does, that plan IS the day and this
   * function is finished: no economics are consulted, no contribution figures
   * compared, nobody deferred. Every candidate the search compared in this
   * phase serves everybody, so the term that steered it contributes the same
   * zero to all of them and cannot have changed which plan won.
   *
   * PHASE 2 only happens when no such plan could be found. The day is genuinely
   * short, somebody has to be told next week, and only now does the shortfall
   * objective apply — promises and stated urgency first, then revenue against
   * driver labour, with no per-customer term at all.
   *
   * Before 5.0H.46 there was one phase and a $400-per-customer weight doing the
   * work of this gate. It worked, but by asserting that a customer's existence
   * was worth $400 — a claim nobody made, which meant three customers could
   * beat one for hundreds of dollars less contribution. */
  /* THE OWNER'S ROUTE-ORDER DECISIONS (5.0H.79F). The optimizer suggests the
     order; Lyle decides it. A pin is read here, honoured as a solver invariant,
     and refused out loud if it would break a hard limit — see
     _lib/route-pins.mjs. Only pins for orders actually on this day count. */
  let routePins = pinsForOrders(await loadRoutePins(db, date), orders.map((o) => o.id));

  /* THE OWNER'S CREW AND BARN DEADLINE (SAT-CREW). loadInputs() already applied the crew (selected
     drivers marked, excluded ones gone); OWNER OUT BY is priced here. `crewOverride` builds the same day
     with a different crew, only to compare against it — never to send. */
  const crewIntent = (inputsAll.crew && inputsAll.crew.intent) || null;
  const buildFor = (objective, extra, crewOverride = null) => buildOptInput({
    orders, drivers: planDrivers, trucks,
    availability: crewOverride ? crewOverride.availability : availability, standards: std,
    loadPoint: { id: 'barn', name: 'The barn' }, assumptions: defaultAssumptions(inputsAll.assumptionOverrides),
    matrix, judgements, objective,
    reloadPoints: reloadShape.points, reloadPins: reloadShape.pins,
    ownerOutBy: crewOverride ? crewOverride.ownerOutBy : ((crewIntent && crewIntent.owner_out_by) || null),
    ...(extra || {})
  });

  /* REFERRALS GO TO THE REFERRER (owner, 10/8). An order that names a driver is pinned to him when he is
     driving the day — once, never over the owner's own pin; otherwise one note for the owner. */
  /* ONE SEARCH BUDGET FOR THE WHOLE REQUEST (plan-cpu-1): every solve below draws on it. See searchMeter. */
  const meter = searchMeter();
  const referral = await applyReferralPins(db, date, { inputs: inputsAll, pins: routePins,
    build: (extra) => buildFor(OBJECTIVE.SERVE_ALL, extra),
    recommend: (inp) => recommendPlan(inp, { judgements, meter }) });
  routePins = referral.pins;

  let pinResult = planWithPins({
    build: (extra) => buildFor(OBJECTIVE.SERVE_ALL, extra),
    recommend: (inp) => recommendPlan(inp, { judgements, meter }),
    pins: routePins
  });
  let plan = pinResult.plan;
  let objectiveUsed = OBJECTIVE.SERVE_ALL;

  plan.over_capacity = null;
  if (!serveAllFeasible(plan)) {
    /* Genuinely short. Re-plan under the shortfall objective, which is where
       revenue and labour finally get a say in WHO is served. */
    objectiveUsed = OBJECTIVE.SHORTFALL;
    /* A short day still honours the owner's pins — never silently dropped. */
    const serveAllTry = pinResult;
    pinResult = planWithPins({
      build: (extra) => buildFor(OBJECTIVE.SHORTFALL, extra),
      recommend: (inp) => recommendPlan(inp, { judgements, meter }),
      pins: routePins
    });
    /* THE BETTER OF THE TWO ATTEMPTS (logistics-next-1, production Sun 2026-11-01). Both are real, feasible
       days; the serve-all attempt sometimes leaves out a $0 delivery where the shortfall re-solve leaves out a
       $330 one (the search stops in different valleys). The shortfall comparison decides which one HSF keeps:
       promises, then stated urgency, then revenue less driver pay (priority.mjs compareSets). */
    const pick = betterShortDay(serveAllTry.plan, pinResult.plan, judgements);
    if (pick.plan === serveAllTry.plan) pinResult = serveAllTry;
    plan = pinResult.plan;
    plan.short_day_attempts = pick.attempts;

    /* Paid minutes live on plan.objective, not on the plan itself — reading
       the wrong one left every economic figure null, so the recommendation
       could say who to move but not what it saved. */
    const paidMinutes = plan.objective ? plan.objective.paid_minutes : null;
    plan.over_capacity = recommendDeferral({
      candidates: [{ plan: { ...plan,
        paid_minutes: paidMinutes,
        labor_cents: laborCentsFor(paidMinutes) } }],
      judgements,
      allOrderIds: orders.map((x) => x.id),
      date
    });
  }
  plan.travel_note = travelNote;
  /* Shown on the send bar and the review details when the month's road budget is used up. */
  if (mapBudgetNote) plan.map_budget_note = mapBudgetNote;
  /* THE ONE VIEW MODEL (5.0H.48B, Part 4).

     Attached to the plan itself so that every screen showing this Saturday —
     the day summary, the driver route cards, and the map when it is built —
     reads the SAME structure rather than each deriving its own. A component
     that lays out route_view cannot disagree with the plan, because it has
     nothing of its own to disagree with. */
  /* WHAT EACH CUSTOMER PAYS (fee-total-display-1, Lyle 2026-10-22): the wood the planner carries plus an
     accepted long-distance fee, from price-truth, never the wood alone. */
  plan.route_view = routeView(plan, { date, travel_basis: plan.travel_basis,
    prices: await customerTotalInputs(db, planOrderIds(plan)).catch(() => null) });
  /* Stated so a screen or a test can tell which question was being answered,
     without having to infer it from whether anybody was left out. */
  plan.objective_mode = objectiveUsed;
  /* A LATER DAY'S ORDER COULD FILL A WAIT (no-idle-1): the third fix the planner can see, read from other days. */
  await addPullForward(db, date, plan).catch(() => {});

  /* MINIMUM NEEDED AGAINST OWNER SELECTED (SAT-CREW). When the owner chose a crew or a barn deadline,
     the cheapest plan from the same drivers (today's behaviour: nobody selected, no deadline priced) is
     solved beside it, only so the screen can say what his choice buys and costs. When the deadline is
     missed and some committed driver is still home, "all committed" is tried too, so he can compare. */
  let crew = null;
  try {
    const plain = (rows) => rows.map((a) => { const { owner_required, ...rest } = a; return rest; });
    const solveWith = (over) => planWithPins({
      build: (extra) => buildFor(objectiveUsed, extra, over),
      recommend: (inp) => recommendPlan(inp, { judgements, meter }),
      pins: routePins
    }).plan;
    const intentSet = !!(crewIntent && (crewIntent.mode !== 'DEFAULT' || crewIntent.include.length ||
      crewIntent.exclude.length || crewIntent.owner_out_by));
    const minimum = intentSet ? solveWith({ availability: plain(availability), ownerOutBy: null }) : null;
    crew = crewReport({ inputs: inputsAll, plan, minimum, allDrivers: drivers });
    if (crewIntent && crewIntent.owner_out_by && crew.owner_out.met === false) {
      const home = (inputsAll.crew.committed || []).filter((id) => !(plan.assignments || []).some((a) => a.driver_id === id && (a.stops || []).length));
      if (home.length && crewIntent.mode !== 'USE_ALL') {
        const all = solveWith({ availability: availability.map((a) => ({ ...a, owner_required: 1 })), ownerOutBy: crewIntent.owner_out_by });
        const late = ((all.owner || {}).late_loads || []).length;
        const extra = (all.objective && plan.objective && Number.isFinite(all.objective.labor_cents) && Number.isFinite(plan.objective.labor_cents))
          ? all.objective.labor_cents - plan.objective.labor_cents : null;
        crew.alternative = { mode: 'USE_ALL', owner_out_at: (all.owner || {}).out_at || null, meets_owner_out: late === 0,
          keeps_every_promise: !!(all.objective && all.objective.feasible), extra_cents: extra,
          says: 'USE ALL COMMITTED: out of the barn about ' + ((all.owner || {}).out_at || '?') +
            (late === 0 ? ' (meets ' + crew.owner_out.by_at + ')' : ' (still after ' + crew.owner_out.by_at + ')') +
            (extra !== null ? ', ' + (extra >= 0 ? '+' : '−') + '$' + (Math.abs(extra) / 100).toFixed(2) + ' driver pay' : '') + '.' };
      }
    }
  } catch (e) { crew = { error: String((e && e.message) || e) }; }

  /* WHAT HSF SUGGESTED, WHAT LYLE DECIDED, AND WHAT THE DIFFERENCE COSTS
     (5.0H.79F). Carried on the plan so the screen can show both orders side by
     side and say the price in driver minutes, without re-solving anything. The
     driver only ever receives the final order; this is for the Operator. */
  plan.route_pins = {
    pins: routePins.map((p) => ({ order_id: p.order_id, kind: p.kind, reason: p.reason || null,
      target_driver_id: p.target_driver_id || null,
      seq_rank: p.seq_rank === undefined || p.seq_rank === null ? null : Number(p.seq_rank) })),
    applied: pinResult.applied || [],
    refused: pinResult.refused || null,
    conflicts: pinResult.conflicts || [],
    cost: pinResult.cost || null,
    /* "<Customer> was referred by <Driver>, who is not driving 10/10" — for the owner to decide. */
    referral_notes: referral.notes,
    suggested: (pinResult.suggested && pinResult.suggested.assignments || []).map((a) => ({
      driver_id: a.driver_id,
      finishes: a.finishes || null,
      order_ids: (a.stops || []).map((st) => st.order_id)
    })),
    suggested_paid_minutes: pinResult.suggested && pinResult.suggested.objective
      ? pinResult.suggested.objective.paid_minutes : null
  };
  /* A PIN ON A CUSTOMER WHO IS STILL OUT IS SAID ON THAT CUSTOMER (logistics-next-1, 10/31: "pins looked ignored").
     A pin (the owner's, or a referral from preferred_driver_id) is honoured, or refused out loud in route_pins; the
     refusal was only on the plan's heading, so the customer's own "has no driver" card read as if nothing had been
     asked. Now it carries the pin and why it was not kept, beside why they do not fit. */
  pinsOnLeftOut(plan, routePins, plan.route_pins, drivers);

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
     this plan and not a quietly edited one.

     THE PLANNED TIMES RIDE ALONG (5.0H.44). The stored artifact is the SERVER'S
     copy of its own plan, and buildCommit() approves from this copy rather than
     from anything the browser posts — so this is the right place, and the only
     safe place, for the times the baseline is frozen from. The Operator app
     posts order ids and nothing else; if the baseline were read from the post
     it would be null on every route, and a client that did send times would be
     dictating what "on schedule" means.

     Adding fields here cannot move the fingerprint: assignmentsFingerprint()
     reads driver_id and the ordered order_ids and nothing else, which is what
     makes it a fingerprint of the DECISION rather than of its presentation. */
  const offered = (plan.assignments || []).map((a) => ({
    driver_id: a.driver_id,
    starts_at_barn: a.starts_at_barn || null,
    finishes: a.finishes || null,
    paid_minutes: a.paid_minutes === undefined ? null : a.paid_minutes,
    load_segments: a.load_segments || null,
    /* A two-window driver's two parts (schedule-calendar-1), frozen by approval. */
    ...(Array.isArray(a.parts) ? { parts: a.parts } : {}),
    stops: a.stops.map((st) => ({
      order_id: st.order_id,
      planned_arrival_min: st.planned_arrival_min === undefined ? null : st.planned_arrival_min,
      planned_departure_min: st.planned_departure_min === undefined ? null : st.planned_departure_min,
      /* no-idle-1: the wait before this stop, frozen into its snapshot for the phone's early-arrival ask. */
      planned_wait_min: st.planned_wait_min === undefined ? null : st.planned_wait_min,
      /* One trip of a split order (order-split-trips-1): the portion approval freezes. */
      ...(st.visit ? { visit: st.visit } : {})
    }))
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

  const lastCommit = await withDriverNames(db, lastCommitView(lastCommitRow)).catch(() => null);
  const sendCheckView = sendCheckSummary(await sendCheck(db, { date, assignments: offered,
    eligible: await eligibleOrderIds(db, date), source: 'OPTIMIZER', nowMs: testNowMs(context) })
    .catch(() => null));
  const planLedger = await notePlan(db, date, offered, { nowMs: Date.now() });
  /* WHAT THE SEARCH COST (plan-cpu-1): solves run, how many came from the memo, work units spent, and how
     many solves the request budget cut short. Logged when the budget binds, so a production tail can say why a
     plan was searched less instead of only that a request was slow. */
  const searchEffort = { solves: meter.solves, memo_hits: meter.memo_hits, units: meter.spent,
    saved_units: meter.saved, capped_solves: meter.capped_solves };
  if (meter.capped_solves) console.log('plan-cpu: request search budget bound for ' + date + ' ' + JSON.stringify(searchEffort));

  return ok({
    delivery_date: date,
    plan_id: planId,
    search_effort: searchEffort,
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
    last_commit: lastCommit,
    /* BLOCKERS BEFORE THE BUTTON (Q3 S4): the send's own validator, run on this plan. */
    send_check: sendCheckView,
    /* ONE PERSISTENT SEND OUTCOME (Q3 S1) and the plan's number and time (S5). */
    send_outcome: await sendOutcome(db, { date, sent: false, lastCommit, inputHash,
      fingerprint: planFingerprint, check: sendCheckView }).catch(() => null),
    plan_ledger: planLedger,
    /* Everything the day is expected to cover. An approval that omits one of
       these is not a whole-day approval, and the server says so. */
    eligible_order_ids: await eligibleOrderIds(db, date),
    day_junior_equivalents: round2(dayJE),
    standards_rev: std.rev,
    plan,
    /* Shown above the approve button, not buried. */
    missing_inputs: missingInputs({ orders, planDrivers, trucks, availAll, drivers, truckChoicesNeeded }),
    /* SAT-CREW: MINIMUM NEEDED, OWNER SELECTED, the projected OWNER OUT time and why. */
    crew,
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
  /* A REPAIR IS ITS OWN KIND OF PLAN (5.0H.52).

     The artifact records which of the three produced it, and the approval must
     declare the same one — that is what stops an optimizer draft being approved
     as a hand arrangement. A repair carries finished work through untouched and
     is issued against its own artifact, so it needs its own name here rather
     than being mistaken for either of the others. */
  const isRepair = String(body.source || '').toUpperCase() === 'REPAIR' ||
                   String(body.plan_id || '').indexOf('repair_') === 0;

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
     second set of route versions and a second notification to every driver.

     A SUCCESS IS REPLAYED; A REFUSAL IS CHECKED AGAIN (Q3 S3, owner 2026-10-03 item 7). The server
     used to replay whatever a key got the first time, refusals included, so after the owner fixed
     what was wrong the same key answered PREFLIGHT_FAILED for ever. plan_commits rows are immutable
     evidence (0017) and the key is unique, so the refused row stays and the re-check is recorded
     under the next attempt of the same key: `<key>~1`, `<key>~2`. A COMMITTED row under any attempt
     of the key is still the answer, so a lost success can never approve the day twice. */
  const { results: priorRows = [] } = await db.prepare(
    `SELECT * FROM plan_commits
      WHERE idempotency_key = ? OR substr(idempotency_key, 1, length(?) + 1) = ? || '~'
      ORDER BY created_at`
  ).bind(idempotencyKey, idempotencyKey, idempotencyKey).all().catch(() => ({ results: [] }));
  const priorCommitted = priorRows.find((r) => r.status === 'COMMITTED') || null;
  /* A KEY IS ONE REQUEST, NOT ONE DAY (replan-after-drop-1, production 10/17). A script built its key
     from the plan fingerprint's first 24 characters, which are the first driver's id and part of his
     first order id, so a second, different hand arrangement of Sunday carried the first one's key and
     was answered "already approved" — the new order never reached anybody, and nothing said so. A
     replay is only the answer to the SAME decision: who carries whom, in what order, as committed. A
     retry after a lost response re-reads the plan (new plan id, new input hash, the commit changed
     the routes) and still sends that decision, so it is still replayed; a different arrangement
     under a used key is refused loudly, and nothing is changed. */
  const decisionPrint = (list) => (list || []).filter((a) => (a.stops || []).length)
    .map((a) => String(a.driver_id) + ':' + a.stops.map((st) => String(st.order_id)).join(','))
    .sort().join('|');
  let committedDecision = null;
  try {
    const st = priorCommitted && JSON.parse(priorCommitted.committed_state_json || 'null');
    if (st && Array.isArray(st.routes)) committedDecision = decisionPrint(st.routes);
  } catch { committedDecision = null; }
  if (priorCommitted && committedDecision !== null && committedDecision !== decisionPrint(assignments)) {
    return fail(409, 'IDEMPOTENCY_KEY_REUSED',
      'That approval key was already used to send a different plan for ' + date + '. Nothing was changed. ' +
      'Send this plan again with a new key.',
      { routes_changed: 0, refusal: 'IDEMPOTENCY_KEY_REUSED', replayed: false,
        used_by_plan_id: priorCommitted.plan_id || null });
  }
  if (priorCommitted) {
    let result = null;
    try { result = priorCommitted.result_json ? JSON.parse(priorCommitted.result_json) : null; } catch { result = null; }
    return ok({ ...(result || {}), replayed: true,
      note: 'This day was already approved with that key. Nothing was changed a second time.' });
  }
  /* The key every row this attempt writes is recorded under. */
  const attemptKey = priorRows.length ? idempotencyKey + '~' + priorRows.length : idempotencyKey;

  const ts = nowIso();
  const nowMs = testNowMs(context);
  /* A refusal row carries the blockers and the plan it judged, so a later read can tell whether
     the refusal is about the plan on screen now (S3), never a replay of an older one. */
  const rejectRow = (reason, extra = {}) => db.prepare(
    `INSERT INTO plan_commits (id, delivery_date, plan_id, input_hash, idempotency_key,
       status, reject_reason, result_json, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, 'REJECTED', ?, ?, ?, ?)`
  ).bind(newId('pcm'), date, planId, extra.input_hash || claimedHash, attemptKey, reason,
    JSON.stringify({ fingerprint: extra.fingerprint || claimedFingerprint, blockers: extra.blockers || [],
      ...(extra.result || {}) }),
    ts, (actor && actor.identity) || 'operator').run();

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
    source: isRepair ? 'REPAIR' : (manual ? 'MANUAL' : 'OPTIMIZER'),
    dataMode: 'PRODUCTION',
    operatorId: (actor && actor.identity) || null,
    submittedAssignments: assignments,
    claimedFingerprint
  });

  if (!verified.ok) {
    await rejectRow(verified.code);

    return badRequest(verified.message, {
      routes_changed: 0, refusal: verified.code,
      /* Not a blocker on the day: the plan on screen is not the one HSF can send any more. The
         phone fetches a fresh one and says so (S1). */
      replan_required: [PLAN_REFUSALS.EXPIRED, PLAN_REFUSALS.ALREADY_USED, PLAN_REFUSALS.UNKNOWN_TOKEN]
        .includes(verified.code) || undefined,
      blockers: [], attempt_key: attemptKey,
      server_fingerprint: verified.server_fingerprint,
      submitted_fingerprint: verified.submitted_fingerprint
    });
  }

  /* From here the plan is the SERVER'S copy, not the caller's. */
  const authoritativeAssignments = verified.assignments;
  const checkArgs = { date, assignments: authoritativeAssignments, eligible: verified.eligible, manual,
    source: isRepair ? 'REPAIR' : (manual ? 'MANUAL' : 'OPTIMIZER'), nowMs,
    /* "Materially" in the past: ten minutes, the life of the plan the screen judged with no grace. */
    graceMin: 10, acknowledgePastTimes: body.acknowledge_past_times === true };

  /* ---- 2a-bis. CAPACITY FAILS CLOSED (5.0H.12, Gate 1) ----

     Approval had no capacity check at all. The day-blockers list said a driver
     was not ready and the approval path did not consult it, so a route could
     be sent to a phone on the strength of a capacity that had never been
     recorded — the optimizer's old `: 1` fallback, or the column default.

     Checked against the SERVER'S assignments, after verification, so a client
     cannot dodge it by editing what it submits. Nothing is mutated on refusal:
     the REJECTED plan_commit below is the same evidence row every other
     refusal writes, and no route, stop, download or audit-success row is
     touched. The rule itself lives in send-check.mjs (Q3), the one validator the
     plan screen also runs. */
  {
    const cap = await sendCheck(db, { ...checkArgs, only: 'CAPACITY' });
    if (!cap.ok) {
      const full = await sendCheck(db, checkArgs);
      await rejectRow('CAPACITY_EVIDENCE_MISSING', { blockers: full.blockers });
      const notReady = cap.not_ready;
      return badRequest(
        'NOT APPROVED — ' + notReady.map((n) => n.driver_name).join(', ') +
        (notReady.length === 1 ? ' is' : ' are') + ' not ready for ' + date +
        '. Nothing was sent and nothing was changed.',
        { refusal: 'CAPACITY_EVIDENCE_MISSING', routes_changed: 0,
          not_ready: notReady, blockers: full.blockers, attempt_key: attemptKey });
    }
  }

  /* ---- 2b. IS THE PLAN STILL BASED ON CURRENT FACTS? ---- */
  const currentHash = await computeInputHash(db, date);
  if (claimedHash !== currentHash) {
    await rejectRow('STALE_PLAN');

    return badRequest(
      'REPLAN REQUIRED — something changed since this plan was worked out. It might be a ' +
      'driver answering, an order being edited, or a stop already being delivered. Nothing ' +
      'was changed. Open ROUTES again to get a fresh plan.',
      { replan_required: true, expected_input_hash: claimedHash, current_input_hash: currentHash,
        routes_changed: 0, refusal: 'STALE_PLAN', blockers: [], attempt_key: attemptKey }
    );
  }

  /* NEVER MEASURED IS NOT LOCAL (OS1). Any order of the day whose drive nobody measured is
     measured now, so the checks below judge a real answer: a long drive with the map on
     blocks on its price, and the map being off gives UNCHECKED, which never blocks a Saturday.
     Swallowed: a slow map must not turn an approval into a failure. The plan screen measures the
     same orders before it offers a plan (Q3), so this normally finds nothing and the screen's
     check and this one judged the same facts. */
  await measureUnmeasured(context.env, db, date, { request: context.request });

  /* ---- 2c / 3. THE WHOLE DAY, AND IS THE FINAL STATE ACCEPTABLE? Decided before any write. ----

     Every order eligible for this date has to appear exactly once. An approval
     that quietly leaves one out is the worst kind of failure here, because
     nothing looks wrong: no error, no warning, and one customer simply never
     gets a delivery. Then day-commit preflight (prices, promises, trucks, work
     already done) and, on the plan's own day, times already passed (Q3 S6). */
  const check = await sendCheck(db, checkArgs);

  if (check.omitted.length) {
    await rejectRow('INCOMPLETE_DAY', { input_hash: currentHash, blockers: check.blockers,
      result: { omitted: check.omitted, extra: [] } });

    return badRequest(
      'This is not a whole-day approval — ' + check.omitted.length + ' order(s) for ' + date +
        ' are not in it: ' + check.omitted_customers.join(', ') +
        '. Nothing was changed. Either put them on a route or cancel them, then approve again.',
      { routes_changed: 0, omitted_order_ids: check.omitted, unexpected_order_ids: [],
        omitted_customers: check.omitted_customers, refusal: 'INCOMPLETE_DAY',
        blockers: check.blockers, attempt_key: attemptKey });
  }

  if (check.problems.length) {
    await rejectRow('PREFLIGHT_FAILED', { input_hash: currentHash, blockers: check.blockers,
      result: { problems: check.problems } });

    return badRequest('This plan cannot be approved as it stands. Nothing was changed.', {
      problems: check.problems, warnings: check.warnings, routes_changed: 0,
      refusal: 'PREFLIGHT_FAILED', blockers: check.blockers, attempt_key: attemptKey
    });
  }

  if (!check.ok) {
    /* Certification (stub) or times already passed: the same blocker list the screen showed. */
    await rejectRow(check.refusal || 'NOT_SENDABLE', { input_hash: currentHash, blockers: check.blockers });
    return badRequest(check.refusal === 'PAST_TIMES'
      ? PAST_TIMES_REFUSAL
      : 'NOT SENT — ' + check.blockers[0].what + ' Nothing was changed.', {
      routes_changed: 0, refusal: check.refusal, blockers: check.blockers, attempt_key: attemptKey
    });
  }
  const pre = { warnings: check.warnings };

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
    /* Routes this plan emptied, now canceled (replan-after-drop-1): the driver has nothing on his phone. */
    canceled_routes: committedState.canceled_routes || [],
    warnings: pre.warnings,
    /* ONE PERSISTENT SEND OUTCOME (Q3 S1): when, and to whom, kept in the commit row itself so a
       reload reads the same SENT the tap produced. */
    sent_at: ts,
    drivers: committedState.routes.map((r) => ({ driver_id: r.driver_id,
      driver_name: (authoritativeAssignments.find((a) => String(a.driver_id) === String(r.driver_id)) || {}).driver_name || null })),
    idempotency_key: attemptKey
  };
  {
    const ids = result.drivers.map((d) => d.driver_id).filter(Boolean);
    if (ids.length) {
      const { results: nm = [] } = await db.prepare(
        `SELECT id, display_name FROM drivers WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()
        .catch(() => ({ results: [] }));
      const byId = new Map(nm.map((d) => [String(d.id), d.display_name]));
      result.drivers = result.drivers.map((d) => ({ ...d, driver_name: byId.get(String(d.driver_id)) || d.driver_name }));
    }
  }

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
  ).bind(commitId, date, planId, currentHash, attemptKey,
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

  /* THE DAY PACKET (owner-review-train-3): the day is sent, so the driver group text and Lyle's text are
     drafted from EXACTLY this plan. Drafts only; HSF sends nothing. After the response, and never allowed to
     fail or slow the approval: the Operator builds the same drafts on demand if this does not land. */
  const draftPackets = ensureDayPackets(db, date, { actor, opts: { env: context.env, requestUrl: context.request.url } }).catch(() => null);
  if (typeof context.waitUntil === 'function') context.waitUntil(draftPackets); else await draftPackets;
  /* TELL EACH DRIVER WHOSE ROUTE IS NEW OR CHANGED (driver-push-1). Only that driver, only when what his phone shows
     (his stops, their order, his barn time) differs from what he was last told; quiet hours hold it until 7 AM.
     Every approval source passes here (APPROVE & SEND, MANUAL, the automatic REPAIR). After the response, and never
     allowed to fail or slow the approval: a notice this cannot send now waits in driver_notifications for the
     notifier's next pass. */
  const driverAlerts = noteRouteApprovals(db, date, { now: Date.now() })
    .then(() => deliverDriverAlerts(db, context.env, { now: Date.now() })).catch(() => null);
  if (typeof context.waitUntil === 'function') context.waitUntil(driverAlerts); else await driverAlerts;
  return ok(result);
});

function round2(n) { return Math.round(n * 100) / 100; }
