/* THE DAY THAT WAS SENT (5.0H.51).
 *
 * THE DEFECT THIS FILE EXISTS TO END.
 *
 * `/api/operator/plan` built its answer by running the optimizer over the day's
 * inputs — every time it was read, including after the day had been approved
 * and the routes were on the drivers' phones. Nothing ever read the commitment
 * back. So the Saturday screen was not a view of the sent day; it was a fresh
 * opinion about the same customers, and the optimizer is free to have a
 * different opinion, especially once some orders are completed.
 *
 * What that looked like: two drivers out, four deliveries done, and the map
 * showing Peter Ellery under Cole while Cole's phone had Dell Mercer and Dana's
 * phone had Peter. The phones were right. The screen was wrong. Nothing said so.
 *
 * THE SPLIT THIS ENFORCES.
 *
 *   COMMITTED PLAN     who does what, in what order, through which reloads
 *   CURRENT PROJECTION when the committed plan is now expected to happen
 *
 * Progress and location may move the second. Only an explicit, audited repair
 * may move the first — and a repair writes a new route version, which this
 * file then reads as the new commitment.
 *
 * WHERE THE TRUTH LIVES, and why it is split across two tables:
 *
 *   `routes` + `route_stops`   WHO carries WHOM, in WHAT ORDER, on WHICH LOAD.
 *                              This is what the drivers downloaded. It is the
 *                              authority, and it is deliberately not re-derived
 *                              from anything.
 *   `plan_versions.plan_json`  the reload TIMING skeleton — when a truck is back
 *                              at the barn, when it leaves again. Those are
 *                              properties of the schedule rather than of a stop,
 *                              so they have nowhere else to live.
 *
 * `route_stops.operational_snapshot_json` holds the customer as they were at
 * approval: name, package, price, promise. That is deliberate too. A route that
 * was sent is a promise about a specific job, and re-reading the customer row
 * would let an edit made at four o'clock silently change what a driver was sent
 * at eight. */

import { liveSplits } from './order-splits.mjs';
import { toldClockOfSchedule } from './told-barn-time.mjs';
const frozenToldOf = (json) => { try { const p = JSON.parse(json || 'null'); return !!(p && p.told_barn_at); } catch { return false; } };
import { itemsSummary } from './order-items.mjs';
import { reloadChoicesFor } from './reload-points.mjs';
import { hhmmToMinutes, minutesToHHMM } from './optimizer/adapter.mjs';
import { effectiveWindow } from './effective-window.mjs';
import { trucksByDriver, planningCapacityOf } from './trucks.mjs';

/** Human words for a package when the order has no itemised summary. */
function packageWords(pkg, snapshot) {
  const fromItems = snapshot && snapshot.items
    ? itemsSummary(snapshot.items, { fillMySpace: snapshot.fill_mode === 'FILL_SPACE' }) : null;
  if (fromItems) return fromItems;
  if (snapshot && snapshot.items_summary) return String(snapshot.items_summary);
  const p = String(pkg || '').toUpperCase();
  if (!p) return null;
  return p.charAt(0) + p.slice(1).toLowerCase();
}

/**
 * The committed plan for a date, in the shape `routeView` consumes — or null
 * when the day has no approved routes.
 *
 * Reads only. Nothing here re-derives an assignment, and there is no code path
 * in this file that could produce a driver-to-customer pairing that is not
 * already in the database.
 */
/* ONE READ PER REQUEST (today-speed-2): TODAY asks for the same day's committed plan twice (the day card's sent facts and
   the day packet). Kept per binding object, which is per request (coalescingDb wraps each request's binding), so it
   never outlives the request that read it. A plain binding is not memoized. */
const PLAN_MEMO = new WeakMap();
export function committedPlan(db, date) {
  if (!db || !db.__coalescing) return committedPlanRead(db, date);
  let m = PLAN_MEMO.get(db);
  if (!m) { m = new Map(); PLAN_MEMO.set(db, m); }
  /* A write through the same binding (TODAY's converge phase) starts a new generation: nothing read before it is reused. */
  const key = date + '|' + ((db.stats && db.stats.writes) || 0);
  if (!m.has(key)) { const p = committedPlanRead(db, date); m.set(key, p); p.catch(() => m.delete(key)); }
  /* Each caller gets its own copy: one read, never one shared object a caller could change under another. */
  return m.get(key).then((x) => (x ? structuredClone(x) : x));
}
async function committedPlanRead(db, date) {
  /* EVERY READ ASKED TOGETHER (today-speed-2): the routes, their stops, the approved version, the plan artifact, the
     reload choices and the trucks do not depend on each other; started together a coalescing binding sends them as
     one round trip. The day with no approved routes still returns null. */
  const qp = (p) => { p.catch(() => {}); return p; };
  const stopsP = qp(db.prepare(
    `SELECT s.route_id, s.order_id, s.stop_sequence, s.load_index, s.load_je,
            s.planned_arrival_min, s.planned_departure_min, s.status,
            s.finalized_amount_cents, s.operational_snapshot_json
       FROM route_stops s JOIN routes r ON r.id = s.route_id
      WHERE r.route_date = ? AND r.status = 'APPROVED' AND s.status != 'CANCELED'
      ORDER BY s.stop_sequence`
  ).bind(date).all());
  const versionP = qp(db.prepare(
    `SELECT plan_json, objective_json, engine, version FROM plan_versions
      WHERE delivery_date = ? AND status = 'APPROVED'
      ORDER BY version DESC LIMIT 1`
  ).bind(date).first().catch(() => null));
  const artifactP = qp(db.prepare(
    `SELECT travel_basis FROM plan_artifacts
      WHERE delivery_date = ? AND travel_basis IS NOT NULL
      ORDER BY created_at DESC LIMIT 1`).bind(date).first().catch(() => null));
  const choicesP = qp(reloadChoicesFor(db, date).catch(() => []));
  const trucksP = qp(db.prepare(
    `SELECT driver_id, truck_type, truck_size, capacity_juniors, capacity_evidence
       FROM trucks WHERE active = 1`).all().catch(() => ({ results: [] })));
  const { results: routes = [] } = await db.prepare(
    `SELECT r.id, r.driver_id, r.version, r.barn_events_json, r.planned_schedule_json, d.display_name AS driver_name
       FROM routes r JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date = ? AND r.status = 'APPROVED'
      ORDER BY d.display_name`
  ).bind(date).all();
  if (!routes.length) return null;

  const { results: stops = [] } = await stopsP;

  /* The reload timing skeleton from the version that was approved. If it is
     missing — an old day, a hand-repaired route — the stops still stand and the
     day is drawn as one load, which is a smaller lie than inventing times. */
  let segmentsByDriver = new Map();
  let objective = null, engine = null, travelBasis = null, planVersion = null;
  const version = await versionP;
  if (version) planVersion = Number(version.version);
  if (version) {
    engine = version.engine || null;
    try { objective = JSON.parse(version.objective_json || 'null'); } catch { objective = null; }
    travelBasis = objective && (objective.travel_basis || objective.travelBasis) || null;
    /* HOW THE DAY WAS BUILT is a property of the day, not of the moment it is
       read. The plan artifact recorded it at approval; without it a sent day
       would forget whether its stop order had ever been checked against a
       map — which is the single most misleading thing this system could
       forget. */
    if (!travelBasis) {
      const artifact = await artifactP;
      travelBasis = artifact ? artifact.travel_basis : null;
    }
    try {
      const stored = JSON.parse(version.plan_json || '[]');
      for (const a of Array.isArray(stored) ? stored : []) {
        segmentsByDriver.set(a.driver_id || a.driverId, a);
      }
    } catch { segmentsByDriver = new Map(); }
  }

  /* WHERE EACH LOAD IS PICKED UP, AS IT NOW STANDS.
   *
   * A reload move is the one post-send change the owner makes routinely, and it
   * is exactly the kind of change this file exists to permit: explicit, audited,
   * recorded in `reload_point_choices`, and scoped to one driver and one load.
   * It does not move a customer between drivers and it does not reorder a
   * route — it changes where a truck goes to fill up.
   *
   * So the committed plan takes stop membership from the routes (frozen) and
   * load LOCATION from the current choice (a decision somebody made on the
   * record). Reading the frozen copy here would show the owner the barn on a
   * load they had personally redirected an hour earlier. */
  const chosen = new Map();
  for (const c of await choicesP) {
    chosen.set(c.driver_id + ':' + c.load_index, c);
  }

  const trucks = new Map();
  {
    const { results = [] } = await trucksP;
    for (const t of results) if (!trucks.has(t.driver_id)) trucks.set(t.driver_id, t);
  }

  const byRoute = new Map();
  for (const s of stops) {
    if (!byRoute.has(s.route_id)) byRoute.set(s.route_id, []);
    byRoute.get(s.route_id).push(s);
  }

  const assignments = routes.map((r) => {
    const mine = (byRoute.get(r.id) || []).slice()
      .sort((a, b) => (a.stop_sequence || 0) - (b.stop_sequence || 0));
    const stored = segmentsByDriver.get(r.driver_id) || {};
    const truck = trucks.get(r.driver_id) || {};

    const viewStops = mine.map((s) => {
      let snap = {};
      try { snap = JSON.parse(s.operational_snapshot_json || '{}') || {}; } catch { snap = {}; }
      const amount = s.finalized_amount_cents === null || s.finalized_amount_cents === undefined
        ? (snap.amount_due_cents === null || snap.amount_due_cents === undefined
            ? null : Number(snap.amount_due_cents))
        : Number(s.finalized_amount_cents);
      return {
        order_id: s.order_id,
        stop_sequence: Number(s.stop_sequence),
        customer_name: snap.name || null,
        package_label: (snap.visit && Number(snap.visit.count) > 1 && snap.visit.label
          ? snap.visit.label + ' · ' : '') + packageWords(snap.pkg, snap),
        /* One trip of a split order (order-split-trips-1), carried so a re-send keeps the trips. */
        ...(snap.visit && Number(snap.visit.count) > 1 ? { visit: {
          key: Number(snap.visit.key), index: Number(snap.visit.index) || null,
          count: Number(snap.visit.count), final: !!snap.visit.final, label: snap.visit.label || null,
          je: s.load_je === null || s.load_je === undefined ? null : Number(s.load_je),
          pieces: snap.visit.pieces === undefined ? null : snap.visit.pieces,
          items: Array.isArray(snap.items) ? snap.items.map((it) => ({ package: it.package,
            quantity: it.quantity, custom_pieces: it.custom_pieces ?? null })) : [],
          order_label: snap.visit.order_items_summary || null,
          /* split-order-1: a part of an Operator split across drivers, and who collects it. */
          ...(snap.visit.split ? { split: true, collector_name: snap.visit.collector_name || null } : {}) } } : {}),
        junior_equivalent: s.load_je === null || s.load_je === undefined ? null : Number(s.load_je),
        amount_due_cents: amount,
        /* The customer's own promise, as it stood when the day was sent. */
        committed: !!(snap.time_commitment && String(snap.time_commitment).trim()),
        time_commitment: snap.time_commitment || null,
        planned_arrival_min: s.planned_arrival_min === null || s.planned_arrival_min === undefined
          ? null : Number(s.planned_arrival_min),
        planned_departure_min: s.planned_departure_min === null || s.planned_departure_min === undefined
          ? null : Number(s.planned_departure_min),
        load_index: s.load_index === null || s.load_index === undefined ? 1 : Number(s.load_index),
        service_minutes: snap.service_minutes === undefined ? null : snap.service_minutes,
        /* Progress, so a view built from the commitment can still show what has
           happened to it. Never a reason to move anybody. */
        status: s.status
      };
    });

    /* The segments that actually have stops on them, in load order. A segment
       the stored plan describes but no committed stop belongs to is not part of
       this day and is dropped rather than drawn empty. */
    const loadIndexes = [...new Set(viewStops.map((s) => s.load_index))].sort((a, b) => a - b);
    const storedSegments = Array.isArray(stored.load_segments) ? stored.load_segments : [];
    const segments = loadIndexes.map((n) => {
      const seg = storedSegments.find((x) => Number(x.segment) === n) || {};
      const pick = chosen.get(r.driver_id + ':' + n) || null;
      return {
        segment: n,
        label: seg.label || ('LOAD ' + n),
        starts_at: pick ? (pick.label || pick.address || 'ELSEWHERE') : (seg.starts_at || 'THE BARN'),
        load_point_id: pick ? pick.load_point_id : (seg.load_point_id || null),
        load_point_name: pick ? (pick.label || pick.address || null) : (seg.load_point_name || null),
        at_home_base: pick ? false : (seg.at_home_base === undefined ? true : !!seg.at_home_base),
        is_reload: seg.is_reload === undefined ? n > 1 : !!seg.is_reload,
        loading_starts: seg.loading_starts || null,
        leaves_barn: seg.leaves_barn || null,
        back_at_barn: seg.back_at_barn || null,
        loading_minutes: seg.loading_minutes === undefined ? null : seg.loading_minutes,
        barn_wait_minutes: seg.barn_wait_minutes === undefined ? null : seg.barn_wait_minutes,
        capacity_juniors: seg.capacity_juniors === undefined
          ? (truck.capacity_juniors === undefined ? null : truck.capacity_juniors)
          : seg.capacity_juniors,
        capacity_used: seg.capacity_used === undefined ? null : seg.capacity_used,
        capacity_remaining: seg.capacity_remaining === undefined ? null : seg.capacity_remaining,
        at_capacity: !!seg.at_capacity
      };
    });

    /* COUNT / NO COUNT AS APPROVED (5.0H.81F). A sent day shows the frozen barn
       events, never a re-derivation, so Lyle reviews what the drivers received. */
    let barnEvents = null;
    try { barnEvents = r.barn_events_json ? JSON.parse(r.barn_events_json) : null; }
    catch { barnEvents = null; }
    if (Array.isArray(barnEvents)) {
      for (const seg of segments) {
        const e = barnEvents.find((x) => Number(x.load_index) === Number(seg.segment));
        if (!e) continue;
        seg.count = e.count;
        seg.count_why = e.why || null;
        seg.count_target_pieces = e.count_target_pieces == null ? null : Number(e.count_target_pieces);
      }
    }

    const reloads = segments.filter((s) => s.is_reload).length;
    return {
      barn_events: Array.isArray(barnEvents) ? barnEvents : null,
      driver_id: r.driver_id,
      driver_name: r.driver_name || null,
      truck_name: truck.truck_type
        ? String(truck.truck_type).charAt(0) + String(truck.truck_type).slice(1).toLowerCase()
        : null,
      capacity_juniors: truck.capacity_juniors === undefined ? null : truck.capacity_juniors,
      capacity_evidence: truck.capacity_evidence || null,
      loads: segments.length,
      reloads,
      starts_at_barn: stored.starts_at_barn || null,
      /* The one told barn time (operator-walkthrough-fixes-1, told-barn-time.mjs): from the sent plan's own barn start, so a
         changed plan changes it (and the group text goes stale); the route's frozen copy only when the plan has none. */
      /* A route sent BEFORE the told time was frozen (no told_barn_at in its schedule) keeps the barn time its crew text
         already said, the plan's own, so this release does not re-offer every sent day's crew text 15 minutes earlier. */
      told_barn_at: frozenToldOf(r.planned_schedule_json)
        ? (toldClockOfSchedule(stored) || toldClockOfSchedule(r.planned_schedule_json))
        : (stored.starts_at_barn || null),
      finishes: stored.finishes || null,
      paid_minutes: stored.paid_minutes === undefined ? null : stored.paid_minutes,
      route_id: r.id,
      route_version: Number(r.version),
      load_segments: segments,
      stops: viewStops
    };
  }).filter((a) => a.stops.length > 0);

  if (!assignments.length) return null;

  /* THE DAY KEEPS ITS OWN DESCRIPTION. A plan built without road data is a
     capacity draft whose stop order nobody checked against a map, and it does
     not stop being one because it was sent. The committed-ness is said by
     `source` and `committed`, not by overwriting what the day is. */
  const roadAware = travelBasis === 'REAL_ROAD_DATA';

  /* THE DAY'S OWN NUMBERS, from the day itself.
   *
   * The screen renders drivers-used, paid hours, reloads and labour from
   * `objective`. The approval only ever stored the optimizer's objective for
   * days the optimizer built, so a committed day arrived with an empty object
   * and the Saturday screen showed four blank tiles and "Not worked out" — a
   * sent day looking like a plan nobody had run. These are counted from the
   * commitment, which is where they were always available. */
  const paidMinutes = assignments.reduce((n, a) =>
    n + (Number(a.paid_minutes) || 0), 0);
  const reloadCount = assignments.reduce((n, a) => n + a.reloads, 0);
  const LABOUR_CENTS_PER_HOUR = 1600;
  const counted = {
    drivers_used: assignments.length,
    paid_minutes: paidMinutes || null,
    paid_hours: paidMinutes ? Math.round((paidMinutes / 60) * 10) / 10 : null,
    reloads: reloadCount,
    labor_cents: paidMinutes
      ? Math.round((paidMinutes / 60) * LABOUR_CENTS_PER_HOUR) : null,
    labor_rate_cents_per_hour: LABOUR_CENTS_PER_HOUR,
    deliveries: assignments.reduce((n, a) => n + a.stops.length, 0),
    /* A DAY THAT WAS SENT FITS, and the approval is what established that.
       Approval refuses a day that does not fit — capacity, promised windows,
       driver readiness — so a committed day has passed the check by existing.
       Reporting "NOT CHECKED" over a day already on the drivers' phones was
       the screen doubting a decision it had itself enforced. */
    feasible: true
  };

  return {
    source: 'COMMITTED',
    committed: true,
    plan_version: planVersion,
    plan_kind: roadAware ? 'ROUTE' : 'CAPACITY_DRAFT',
    plan_kind_label: roadAware
      ? 'ROUTE — road-aware'
      : 'CAPACITY DRAFT — MANUAL STOP ORDER REQUIRED',
    stop_order_is_road_aware: roadAware,
    engine,
    objective: Object.assign({}, counted, objective || {}),
    travel_basis: travelBasis,
    assignments,
    unassigned: [],
    notes: roadAware ? [] : [
      'CAPACITY DRAFT — MANUAL STOP ORDER REQUIRED. Who carries what, and ' +
      'whether it fits the day, is real. The ORDER of the stops has not been ' +
      'checked against a map — there is no geocoding or road data yet.'
    ]
  };
}

/* WHAT HAS CHANGED SINCE THE DAY WENT OUT (5.0H.51, Part 7).
 *
 * A sent day is authority, and it stays authority until somebody deliberately
 * changes it. But "the plan does not move on its own" is only half a product:
 * the other half is noticing when the world has moved and saying so ONCE.
 *
 * This is the detection half. It compares the committed day against what is
 * true now and returns the reasons a repair might be wanted — a driver who
 * withdrew after the day was sent, a customer whose promised window changed, an
 * order that arrived late, a cancellation. It never repairs anything and never
 * moves anybody; a repair is an act the owner takes.
 *
 * SILENCE IS THE NORMAL ANSWER. Ordinary lateness is not here, because ordinary
 * lateness changes times and the times take care of themselves. */
export async function repairSignals(db, date, committed) {
  const reasons = [];
  if (!committed) return { needed: false, reasons };

  const driverIds = committed.assignments.map((a) => a.driver_id);
  const nameOf = new Map(committed.assignments.map((a) => [a.driver_id, a.driver_name]));

  /* EVERY QUESTION BELOW, ASKED AT ONCE (today-speed-2). None depends on another; asked one after another they were
     eight round trips on every TODAY with a sent day. The checks still run in their old order on the answers. */
  const qp = (p) => { p.catch(() => {}); return p; };
  const marksAll = driverIds.map(() => '?').join(',');
  const pre = driverIds.length ? {
    said: qp(db.prepare(
      `SELECT a.driver_id, a.response, a.requested_start, a.estimated_end, a.end_is_hard, a.end_basis, a.commit_offer_id,
              a.second_start, a.second_end,
              o.window_start AS accepted_start, o.window_end AS accepted_end
         FROM driver_availability a LEFT JOIN driver_outreach o ON o.id = a.commit_offer_id AND o.kind = 'WORK_OFFER'
        WHERE a.delivery_date = ? AND a.driver_id IN (${marksAll})`
    ).bind(date, ...driverIds).all().catch(() => db.prepare(
      `SELECT driver_id, response, estimated_end, end_is_hard FROM driver_availability
        WHERE delivery_date = ? AND driver_id IN (${marksAll})`).bind(date, ...driverIds).all())
      .catch(() => ({ results: [] }))),
    avRows: qp(db.prepare(
      `SELECT a.driver_id, a.requested_start, a.estimated_end, a.end_is_hard, a.end_basis, a.commit_offer_id,
              o.window_start AS accepted_start, o.window_end AS accepted_end
         FROM driver_availability a LEFT JOIN driver_outreach o ON o.id = a.commit_offer_id AND o.kind = 'WORK_OFFER'
        WHERE a.delivery_date = ? AND a.driver_id IN (${marksAll}) AND a.response = 'YES'`
    ).bind(date, ...driverIds).all().catch(() => ({ results: [] }))),
    pins: qp(db.prepare(
      `SELECT order_id, kind, target_driver_id, seq_rank FROM route_order_pins
        WHERE delivery_date = ? AND removed_at IS NULL`).bind(date).all().catch(() => ({ results: [] }))),
    approvedTrucks: qp(db.prepare(
      `SELECT driver_id, approved_truck_id, approved_capacity_je FROM routes
        WHERE route_date = ? AND status = 'APPROVED'`).bind(date).all().catch(() => ({ results: [] }))),
    dayTruck: qp(trucksByDriver(db, { date }).catch(() => null))
  } : null;
  const windowsP = qp(db.prepare(
    `SELECT s.order_id, s.operational_snapshot_json, o.time_commitment AS now_commitment,
            o.customer_name, o.order_status
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
      WHERE r.route_date = ? AND r.status = 'APPROVED' AND s.status = 'PENDING'`
  ).bind(date).all().catch(() => ({ results: [] })));
  const lateP = qp(uncommittedOrders(db, date));

  /* A DRIVER WHO SAID YES AND THEN COULD NOT COME. Their customers are still on
     their route and their phone still has them. */
  if (driverIds.length) {
    const { results = [] } = await pre.said;
    const said = new Map(results.map((r) => [r.driver_id, r.response]));
    for (const id of driverIds) {
      const r = said.get(id);
      if (r && r !== 'YES') {
        reasons.push({
          kind: 'DRIVER_WITHDREW', driver_id: id,
          what: (nameOf.get(id) || 'A driver') + ' can no longer drive this day',
          who: [nameOf.get(id) || id]
        });
      }
    }

    /* A DRIVER WHOSE HOURS TIGHTENED AFTER THE DAY WAS SENT (S12, 2026-09-18).
     *
     * `DRIVER_WITHDREW` catches a driver who is no longer coming. It never
     * caught the case a Saturday actually produced: Warrick Chalmers stayed YES, but
     * his answer changed from "done around 4" to "must be done by 2:00, hard"
     * — an hour after his sent route's last stop was still planned to depart.
     * Nothing here disagreed. `repairSignals` returned `needed: false`, the
     * Operator screen showed no UPDATE PLAN button, and a route that no longer
     * fits its own driver's day would have sat there looking fine.
     *
     * Checked against the LAST stop's planned departure — not arrival — because
     * a driver is not done with paid work the moment he knocks; the minutes
     * that get him back in the truck are still his hard end's problem. A driver
     * with no stated HARD end is not checked: an ordinary estimate is allowed
     * to slip, same as it always has, and only a stated hard limit is a promise
     * this could break. */
    /* ST1: every limit the planner keeps — a hard tick, an accepted offer (+ grace), an end a person
       entered (+ grace) — read through the one function that defines them. */
    /* A TWO-WINDOW DAY (schedule-calendar-1, 0107): the day's last binding end is the second window's (none
       when it gave none), and no stop may sit in the break between the two. */
    const hh = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
    const breakByDriver = new Map();
    const endByDriver = new Map(results
      .map((r) => {
        const w = effectiveWindow(r);
        const s2 = hh(r.second_start), e2 = hh(r.second_end);
        if (w.end_is_hard && w.end_min !== null && s2 !== null && s2 >= w.end_min && String(r.response || 'YES') === 'YES') {
          breakByDriver.set(r.driver_id, { from: w.end_min, until: s2 });
          return [r.driver_id, { end_is_hard: e2 !== null, end_min: e2 }];
        }
        return [r.driver_id, w];
      })
      .filter(([, w]) => w.end_is_hard && w.end_min !== null)
      .map(([id, w]) => [id, w.end_min]));
    for (const a of committed.assignments) {
      const br = breakByDriver.get(a.driver_id);
      if (!br) continue;
      const inGap = (a.stops || []).filter((s) => String(s.status).toUpperCase() === 'PENDING' &&
        Number.isFinite(s.planned_arrival_min) && (s.planned_departure_min ?? s.planned_arrival_min) > br.from && s.planned_arrival_min < br.until);
      if (inGap.length) {
        reasons.push({
          kind: 'DRIVER_HARD_END_EXCEEDED', driver_id: a.driver_id,
          what: (a.driver_name || 'A driver') + '’s sent route has ' + (inGap.length === 1 ? 'a stop' : inGap.length + ' stops') +
            ' in his break (' + minutesToHHMM(br.from) + ' to ' + minutesToHHMM(br.until) + ')',
          who: [a.driver_name || a.driver_id]
        });
      }
    }
    if (endByDriver.size) {
      for (const a of committed.assignments) {
        const hardEnd = endByDriver.get(a.driver_id);
        if (hardEnd === null || hardEnd === undefined) continue;
        const stops = (a.stops || []).filter((s) => String(s.status).toUpperCase() !== 'CANCELED');
        if (!stops.length) continue;
        const last = stops[stops.length - 1];
        const lastMinute = Number.isFinite(last.planned_departure_min) ? last.planned_departure_min
          : Number.isFinite(last.planned_arrival_min) ? last.planned_arrival_min : null;
        if (lastMinute === null || lastMinute <= hardEnd) continue;
        const overBy = lastMinute - hardEnd;
        reasons.push({
          kind: 'DRIVER_HARD_END_EXCEEDED', driver_id: a.driver_id,
          what: (a.driver_name || 'A driver') + '’s sent route now runs about ' +
            Math.round(overBy) + ' minutes past the ' + minutesToHHMM(hardEnd) +
            ' hard end recorded for this day',
          who: [a.driver_name || a.driver_id]
        });
      }
    }
  }

  /* EVERY OTHER FEASIBILITY-CHANGING TRUTH (ST1, owner rule 2026-09-27). A sent route is never
     silently mutated; what it does is stop reading as fine. Each of these marks the day as needing a
     repair, which is worked out and put in front of Lyle to review — and a stop already started or
     finished is never touched by that repair (repair-plan / rolling-dispatch protect them). */
  if (driverIds.length) {
    const pending = (a) => (a.stops || []).filter((s) => String(s.status || '').toUpperCase() === 'PENDING');
    const clockMin = (t) => { const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(t || '').trim());
      return m ? (Number(m[1]) % 12 + (m[3].toUpperCase() === 'PM' ? 12 : 0)) * 60 + Number(m[2]) : null; };

    /* A LATER START than the route was built around: his own hours, or the shift he accepted. */
    const { results: avRows = [] } = await pre.avRows;
    const winBy = new Map(avRows.map((r) => [r.driver_id, effectiveWindow(r)]));
    for (const a of committed.assignments) {
      const w = winBy.get(a.driver_id);
      const p = pending(a);
      if (!w || w.start_min === null || p.length !== (a.stops || []).length || !p.length) continue;  // started: not a start question
      const barn = clockMin(a.starts_at_barn);
      const firstArrival = Number.isFinite(p[0].planned_arrival_min) ? p[0].planned_arrival_min : null;
      const routeStart = barn !== null ? barn : firstArrival;
      if (routeStart !== null && routeStart < w.start_min) {
        reasons.push({ kind: 'DRIVER_START_LATER', driver_id: a.driver_id,
          what: (a.driver_name || 'A driver') + ' now starts at ' + w.start + ', after his sent route begins',
          who: [a.driver_name || a.driver_id] });
      }
    }

    /* AN OWNER'S PIN THE SENT ROUTE DOES NOT KEEP: a stop assigned to a driver the route does not give
       it to, or a place in his day the route does not keep. */
    const { results: pins = [] } = await pre.pins;
    const where = new Map();
    for (const a of committed.assignments) {
      (a.stops || []).forEach((st, i) => where.set(st.order_id, { driver_id: a.driver_id, name: a.driver_name, i, status: st.status,
        customer: st.customer_name }));
    }
    for (const pin of pins) {
      const w = where.get(pin.order_id);
      if (!w || String(w.status || '').toUpperCase() !== 'PENDING') continue;
      if (pin.target_driver_id && pin.target_driver_id !== w.driver_id) {
        reasons.push({ kind: 'PIN_NOT_KEPT', order_id: pin.order_id,
          what: (w.customer || 'A customer') + ' is pinned to another driver, and the sent route has them with ' + (w.name || 'someone else'),
          who: [w.customer || pin.order_id] });
      }
    }
    const ranked = new Map();
    for (const pin of pins) {
      const w = where.get(pin.order_id);
      if (!w || pin.seq_rank === null || pin.seq_rank === undefined) continue;
      if (pin.target_driver_id && pin.target_driver_id !== w.driver_id) continue;
      if (!ranked.has(w.driver_id)) ranked.set(w.driver_id, []);
      ranked.get(w.driver_id).push({ rank: Number(pin.seq_rank), i: w.i, order_id: pin.order_id, customer: w.customer, name: w.name });
    }
    for (const list of ranked.values()) {
      const byRank = list.slice().sort((x, y) => x.rank - y.rank);
      for (let k = 1; k < byRank.length; k++) {
        if (byRank[k].i < byRank[k - 1].i) {
          reasons.push({ kind: 'PIN_NOT_KEPT', order_id: byRank[k].order_id,
            what: (byRank[k].name || 'A driver') + '’s sent route does not keep the order the owner pinned',
            who: [byRank[k].customer || byRank[k].order_id] });
          break;
        }
      }
    }

    /* THE TRUCK: a different truck chosen for the day, or a capacity on record that no longer carries
       the loads the route was built with. (A truck refusing a load at the barn is its own field event,
       CAPACITY_MISS; this is the record changing.) */
    const { results: approvedTrucks = [] } = await pre.approvedTrucks;
    const approvedBy = new Map(approvedTrucks.map((r) => [r.driver_id, r]));
    const dayTruck = await pre.dayTruck;
    if (dayTruck) {
      for (const a of committed.assignments) {
        const p = pending(a);
        if (!p.length) continue;
        const truck = dayTruck.get(a.driver_id) || null;
        /* Plannable is approval's question (OS1 review S5): planningCapacityOf, not the raw number. */
        const cap = truck ? planningCapacityOf(truck) : null;
        const was = approvedBy.get(a.driver_id) || {};
        if (cap === null || cap === undefined) {
          reasons.push({ kind: 'TRUCK_NOT_PLANNABLE', driver_id: a.driver_id,
            what: (a.driver_name || 'A driver') + '’s truck for this day has no size HSF can plan with',
            who: [a.driver_name || a.driver_id] });
          continue;
        }
        if (was.approved_truck_id && truck && truck.id && was.approved_truck_id !== truck.id) {
          reasons.push({ kind: 'TRUCK_CHANGED', driver_id: a.driver_id,
            what: (a.driver_name || 'A driver') + ' is now down for a different truck than his sent route was built for',
            who: [a.driver_name || a.driver_id] });
          continue;
        }
        const loads = new Map();
        for (const st of p) loads.set(st.load_index, (loads.get(st.load_index) || 0) + (Number(st.junior_equivalent) || 0));
        const biggest = Math.max(0, ...loads.values());
        if (biggest > cap + 1e-6) {
          reasons.push({ kind: 'TRUCK_CANNOT_CARRY', driver_id: a.driver_id,
            what: (a.driver_name || 'A driver') + '’s truck is now recorded at ' + (Math.round(cap * 100) / 100) +
              ' Juniors, and a sent load is ' + (Math.round(biggest * 100) / 100),
            who: [a.driver_name || a.driver_id] });
        }
      }
    }
  }

  /* A CUSTOMER WHO CHANGED THEIR PROMISE after the route was built. The route
     was planned around the old window. */
  {
    const { results = [] } = await windowsP;
    for (const row of results) {
      let snap = {};
      try { snap = JSON.parse(row.operational_snapshot_json || '{}') || {}; } catch { snap = {}; }
      const was = String(snap.time_commitment || '').trim();
      const now = String(row.now_commitment || '').trim();
      if (was !== now) {
        reasons.push({
          kind: 'WINDOW_CHANGED', order_id: row.order_id,
          what: row.customer_name + (now ? ' now needs ' + now : ' no longer has a promised time'),
          who: [row.customer_name]
        });
      }
      if (String(row.order_status).toUpperCase() === 'CANCELED') {
        reasons.push({
          kind: 'CANCELED', order_id: row.order_id,
          what: row.customer_name + ' cancelled and is still on a route',
          who: [row.customer_name]
        });
      }
    }
  }

  /* AN ORDER SPLIT BETWEEN DRIVERS, OR MERGED BACK, AFTER THE DAY WENT OUT (split-order-1). The sent routes carry the
     old arrangement; only a fresh plan of the day can put every part on its driver, or the whole order on one. */
  {
    const sentParts = new Map();
    for (const a of committed.assignments || []) for (const st of (a.stops || [])) {
      if (String(st.status || '').toUpperCase() === 'CANCELED') continue;
      if (!sentParts.has(st.order_id)) sentParts.set(st.order_id, { name: st.customer_name || 'A customer', list: [] });
      sentParts.get(st.order_id).list.push({ driver_id: String(a.driver_id), key: st.visit ? Number(st.visit.key) : null,
        split: !!(st.visit && st.visit.split) });
    }
    const live = await liveSplits(db, date, [...sentParts.keys()]).catch(() => new Map());
    for (const [orderId, sent] of sentParts) {
      const sp = live.get(orderId) || null;
      const wasSplit = sent.list.some((x) => x.split);
      const matches = sp ? (sent.list.length === sp.count && sp.parts.every((p) =>
        sent.list.some((x) => x.split && x.key === p.key && x.driver_id === String(p.driver_id)))) : !wasSplit;
      if (!matches) {
        reasons.push({ kind: 'SPLIT_CHANGED', order_id: orderId,
          what: sent.name + (sp ? ' is now split between drivers' : ' is no longer split between drivers') + ' and the sent routes still have it as before',
          who: [sent.name] });
      }
    }
  }

  /* AN ORDER THAT ARRIVED AFTER THE DAY WENT OUT. */
  const late = await lateP;
  for (const o of late) {
    reasons.push({
      kind: 'NOT_ON_A_ROUTE', order_id: o.order_id,
      what: o.customer_name + ' is not on anybody\'s route',
      who: [o.customer_name]
    });
  }

  return { needed: reasons.length > 0, reasons };
}

/**
 * Orders on the date that are NOT on a committed route — a late arrival, or one
 * added after the day went out. They are reported beside the committed plan
 * rather than folded into it, because putting a new customer on a route is a
 * repair and repairs are explicit.
 */
export async function uncommittedOrders(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT o.id AS order_id, o.customer_name, o.package, o.amount_due_cents,
            o.time_commitment, o.address
       FROM orders o
      WHERE o.archived_at IS NULL AND o.pre_cutover = 0
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND o.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
        AND COALESCE(o.planned_date, o.requested_date) = ?
        AND NOT EXISTS (
          SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id
           WHERE s.order_id = o.id AND r.route_date = ?
             AND r.status = 'APPROVED' AND s.status != 'CANCELED')
      ORDER BY o.created_at`
  ).bind(date, date).all().catch(() => ({ results: [] }));
  return results;
}
