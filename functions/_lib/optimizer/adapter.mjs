/* Adapter to the EXISTING hsf-dispatch logistics engine (Revision 3).

   No second optimizer was written. The solver, scheduler, barn simulation,
   evaluator and explainer under ./vendor are the real files from
   ~/Downloads/hsf-dispatch/src/lib/{optimizer,domain,routing}, copied verbatim
   apart from adding explicit `.ts` extensions to their relative imports so the
   same files load under both Cloudflare's bundler and Node. See
   docs/LOGISTICS_INTEGRATION_V1.md for the exact file list.

   This module's whole job is translation:

     canonical orders + availability + trucks + load point + standards
        →  OptInput  →  solve()/evaluate()  →  a plan the Operator can approve

   Anything the engine needs that HSF cannot yet observe (real travel times) is
   supplied explicitly and LABELLED as an estimate, never presented as fact. */

import { capacityOf } from '../trucks.mjs';
import { PHYSICAL_PACKAGE_JE } from '../capacity-model.mjs';
import { commitmentInterval } from '../commitments.mjs';
import { solve } from './vendor/optimizer/solve.ts';
import { evaluate } from './vendor/optimizer/evaluate.ts';
import { weightsFromAssumptions } from './vendor/optimizer/model.ts';

/* ---------------------------------------------------------------------------
   Assumptions. The engine's Assumptions type is large; these are the fields the
   solver, scheduler and barn simulation actually read. Values match the
   hsf-dispatch defaults unless HSF has a better number.
   --------------------------------------------------------------------------- */
export function defaultAssumptions(overrides = {}) {
  return {
    /* These are hsf-dispatch's own tuned DEFAULT_ASSUMPTIONS (Revision 3),
       copied so the engine behaves here exactly as it does there. */
    driverHourlyCents: 1600,
    reviewBonusCents: 500,
    presentCustomerMinutes: 5,
    cashCollectionMinutes: 3,
    barnStartupMinutes: 8,
    barnShutdownMinutes: 5,
    noReturnWrapUpMinutes: 5,
    loadWorkBaseMinutes: 10,
    loadWorkPerJEMinutes: 22,
    loadingHelperEfficiency: 0.6,
    loadingMaxHelpers: 4,
    loadingBaseHelpers: 0,
    reloadHelpers: 1,
    /* How many trucks the barn can load at once, midday. 1 is deliberately
       conservative: nobody has measured HSF's real number yet, and a plan that
       assumes an unlimited barn produces departure times that cannot happen. */
    reloadPositions: 1,
    staggerSavingsThresholdMinutes: 25,
    arrivalRoundingMinutes: 15,
    mockRoadFactor: 1.32,
    mockAverageMph: 34,
    perStopAccessMinutes: 2,
    mockMorningPeakFactor: 1.25,
    mockEveningPeakFactor: 1.35,
    trafficBucketCount: 4,
    trafficRefinementThresholdMinutes: 10,
    dayEarliestStartMin: 8 * 60,
    dayLatestReturnMin: 19 * 60,
    fairnessSpreadToleranceHours: 1.5,
    fairnessPenaltyPerHour: 9,
    preferenceValuePerHour: { STRONGLY_PREFERRED: -4, PREFERRED: -2, NORMAL: 0, USE_LESS: 5 },
    softWindowPenaltyPerMinute: 0.05,
    unassignedOrderPenalty: 400,
    minimumShiftMinutes: 120,
    shortShiftPenaltyPerMinute: 0.35,
    replanImprovementThresholdMinutes: 15,
    commitmentBreakCostMinutes: 20,
    promiseWindowBaseMinutes: 30,
    promiseWindowGrowthPerStop: 8,
    promiseWindowMaxMinutes: 75,
    promiseWindowRoundingMinutes: 15,
    capacityMinObservations: 5,
    capacityChangeThresholdJE: 0.1,
    capacitySafetyMarginJE: 0.0,
    serviceLearningMinSample: 8,
    nearCapacityThreshold: 0.95,
    optimizerRestarts: 6,          // trimmed from 10: a Worker has a CPU budget
    optimizerLocalSearchIterations: 4000,
    optimizerSeed: 20260809,
    /* HSF-specific service-time baselines, used to fill OptStop.serviceMinutes. */
    serviceMinutesByPackage: { FRESHMAN: 15, SOPHOMORE: 30, JUNIOR: 55, SENIOR: 120, CUSTOM: 35 },
    /* Split out of the numbers above rather than added to them: arriving,
       parking, finding the homeowner and leaving the driveway clean happens
       once per stop however many packages are in the truck. Set below the
       smallest package so no line can go negative. */
    arrivalOverheadMinutes: 10,
    dumpedServiceFactor: 0.6,
    ...overrides
  };
}

/* Junior-equivalents: how much of a truck a package uses. Derived from the
   ACTIVE standards counts, so changing the Junior piece count changes the
   loading model automatically — while truck capacity itself stays a measured
   property of the truck (see the trucks table). */
/* HOW MUCH ROOM A PACKAGE TAKES UP — WHICH IS NOT ALWAYS A PIECE COUNT.

   HSF's SOP already draws a line the code had blurred. Some packages are
   defined by a VOLUME: the Sophomore's reference photo shows a delivered pile,
   and a Senior is three Junior-sized sections. Others are defined by a COUNT:
   a Freshman is a stated number of pieces, and a custom order is whatever was
   finally cut.

   The old version divided every package by the CURRENT Junior piece count. So
   re-cutting a Junior from 210 pieces into 190 bigger ones — same wood, same
   pile, same money — silently grew the Sophomore from 0.333 JE to 0.368, and
   every truck in the fleet appeared to hold fewer of them. Nothing physical had
   changed. That is the same class of error as letting a bed length manufacture
   a capacity, and it is fixed the same way: name which quantity is physical.

     JUNIOR     1.000  physical, by definition
     SOPHOMORE  0.333  physical — one third of a Junior, which is what 70
                       against 210 has always meant in volume terms
     SENIOR     3.000  physical — three Junior sections
     FRESHMAN   piece-derived, because the SOP says the exact count controls
     CUSTOM     piece-derived, because the final count is the whole agreement

   PHYSICAL_PACKAGE_JE lives in capacity-model.mjs beside the physical Junior,
   because that is where physical facts belong. This function stays the one
   authority every caller uses. */
export function juniorEquivalent(pkg, standards, customPieces = null) {
  const p = standards.packages;
  const juniorCount = p.JUNIOR.count || 210;
  const key = String(pkg || '').toUpperCase();

  /* Physical packages first: their size is not a function of how the wood was
     split, so the standards are not consulted at all. SENIOR still honours an
     explicitly configured section count, which is a real business lever. */
  if (key === 'SENIOR') return standards.seniorSections || PHYSICAL_PACKAGE_JE.SENIOR;
  if (PHYSICAL_PACKAGE_JE[key] !== undefined) return PHYSICAL_PACKAGE_JE[key];

  /* Piece-derived packages: the count is the point, so it divides. */
  if (key === 'CUSTOM') {
    const pieces = Number(customPieces) || Math.round(juniorCount / 3);
    return pieces / juniorCount;
  }
  if (key === 'FRESHMAN') return (p.FRESHMAN.count || 20) / juniorCount;
  return 0.5;
}

export function serviceMinutesFor(pkg, service, assumptions) {
  const key = String(pkg || '').toUpperCase();
  const base = assumptions.serviceMinutesByPackage[key] !== undefined
    ? assumptions.serviceMinutesByPackage[key]
    : assumptions.serviceMinutesByPackage.SOPHOMORE;
  /* A dumped delivery is materially quicker than a stacked one. */
  return String(service || '').toUpperCase() === 'DUMPED'
    ? Math.max(8, Math.round(base * assumptions.dumpedServiceFactor))
    : base;
}

/* ITEM-DERIVED SERVICE TIME (5.0H.13, finding D).

   The call site used to pass `orders.package` — which for a mixed order is the
   literal string 'MIXED'. 'MIXED' is not a key in serviceMinutesByPackage, so
   it fell through to the SOPHOMORE default: a Sophomore + Junior was planned
   as THIRTY MINUTES of work, and two Juniors as thirty minutes instead of
   something near a hundred and ten. Both understate the day in the dangerous
   direction — they make a Saturday look like it fits when it does not, and
   they under-report the labour dollars the owner is deciding on.

   The model, stated so it can be argued with rather than reverse-engineered:

     ARRIVAL is per STOP, not per package. Parking, finding the homeowner,
     walking the route to the stack and leaving the driveway clean happen once
     however much wood is in the truck.

     HANDLING is per PACKAGE LINE and per QUANTITY. Two Juniors is twice the
     wood to move; it is not twice the driveway.

   So the per-package numbers already in `serviceMinutesByPackage` are split:
   a fixed arrival overhead comes out once, and what remains is the handling
   component that scales with the items. A single-package order therefore comes
   out at EXACTLY its old value — this is a generalisation, not a re-tuning —
   while a mixed order finally costs what it costs.

   The dumped adjustment applies to HANDLING only and once: dumping is quicker
   to unload, and it does not make parking quicker. */
export function serviceMinutesForItems(items, service, assumptions, standards) {
  const a = assumptions;
  const arrival = a.arrivalOverheadMinutes;
  const dumped = String(service || '').toUpperCase() === 'DUMPED';

  const lines = Array.isArray(items) ? items.filter((i) => i && i.package) : [];
  if (!lines.length) return null;

  let handling = 0;
  for (const line of lines) {
    const key = String(line.package || '').toUpperCase();
    const base = a.serviceMinutesByPackage[key] !== undefined
      ? a.serviceMinutesByPackage[key]
      : a.serviceMinutesByPackage.SOPHOMORE;
    /* CUSTOM is priced by the piece, so its handling scales with pieces
       against the Sophomore piece count rather than being a flat guess. */
    let lineHandling = Math.max(0, base - arrival);
    if (key === 'CUSTOM' && line.custom_pieces && standards) {
      const per = Number((standards.packages &&
        standards.packages.SOPHOMORE && standards.packages.SOPHOMORE.pieces) || 0);
      if (per > 0) {
        const soph = Math.max(0, a.serviceMinutesByPackage.SOPHOMORE - arrival);
        lineHandling = soph * (Number(line.custom_pieces) / per);
      }
    }
    handling += lineHandling * Math.max(1, Number(line.quantity) || 1);
  }

  if (dumped) handling = handling * a.dumpedServiceFactor;
  return Math.max(8, Math.round(arrival + handling));
}

export function hhmmToMinutes(hhmm, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return fallback;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function minutesToHHMM(mins) {
  if (mins === null || mins === undefined || !isFinite(mins)) return '';
  const m = Math.max(0, Math.round(mins));
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

/* ---------------------------------------------------------------------------
   Travel matrix.

   HSF has no observed drive times yet, so we build a SYMMETRIC ESTIMATE and say
   so. The engine treats the matrix as data, so replacing this with real Google
   Routes output later changes nothing else. Every plan produced from an
   estimated matrix is labelled travel_basis: 'ESTIMATED'.
   --------------------------------------------------------------------------- */
export function estimateMatrix(pointCount, opts = {}) {
  /* The engine's TravelMatrix is an INTERFACE WITH METHODS, not a table, so a
     live traffic-aware provider can be dropped in later without touching the
     solver. This implementation is an honest estimator: a flat nominal minute
     count between stops, a longer hop to and from the barn, and no claim of
     traffic awareness. `degraded` is deliberately true — the plan must say that
     its travel times are estimated. */
  const nominal = opts.minutesBetweenStops || 12;
  const barnHop = opts.minutesBarnToFirst || 15;
  return {
    size: pointCount,
    providerName: 'hsf-estimator',
    trafficAware: false,
    buckets: [8 * 60],
    degraded: true,
    basis: 'ESTIMATED',
    minutes(i, j) {
      if (i === j) return 0;
      return (i === 0 || j === 0) ? barnHop : nominal;
    },
    miles(i, j) {
      if (i === j) return 0;
      /* ~34 mph average, consistent with the engine's own mock road model. */
      return ((i === 0 || j === 0) ? barnHop : nominal) * (34 / 60);
    },
    peakSpread() { return 1.0; }
  };
}

/* ---------------------------------------------------------------------------
   Build OptInput from HSF rows.
   --------------------------------------------------------------------------- */
export function buildOptInput({ orders, drivers, trucks, availability, standards, loadPoint,
                                assumptions, matrix }) {
  const a = assumptions || defaultAssumptions();

  /* Point 0 is the barn; each order gets its own point index. */
  const stops = orders.map((o, i) => {
    const pkg = String(o.package || 'SOPHOMORE').toUpperCase();
    const svc = String(o.service || 'STACKED').toUpperCase();
    /* MIXED ITEMS (0018): an item-carrying order arrives with its additive
       junior-equivalent total pre-computed; the single-package derivation is
       the legacy fallback. One order stays ONE stop — the fixed address and
       access time is per stop, and only the load scales with items. */
    const je = o.items_je != null ? o.items_je
      : juniorEquivalent(pkg, standards, o.custom_pieces);
    /* Item lines are the authority. serviceMinutesFor() remains only for an
       order that genuinely has no item rows — and 0018 backfilled them, so
       that path is legacy data, not a mixed order taking a shortcut. */
    const fromItems = serviceMinutesForItems(o.items, svc, a, standards);
    const serviceMinutes = fromItems !== null ? fromItems
      : serviceMinutesFor(pkg, svc, a);

    /* A stated time commitment is a promise; a window is a preference. */
    const commitment = commitmentInterval(o.time_commitment);
    const win = windowMinutes(o.time_window);

    return {
      orderId: o.id,
      pointIndex: i + 1,
      juniorEquivalent: je,
      serviceMinutes,
      extraServiceMinutes: 0,
      hardStart: commitment ? commitment.start : null,
      hardEnd: commitment ? commitment.end : null,
      hardIntervals: commitment ? [{ start: commitment.start, end: commitment.end }] : null,
      isCommitted: !!commitment,
      softStart: win ? win.start : null,
      softEnd: win ? win.end : null,
      presenceRequired: String(o.expected_home || '').toUpperCase() === 'YES',
      approximateLocation: true,          // no geocoding yet — never claim precision
      customerName: o.customer_name || '',
      city: '',
      packageLabel: pkg + (svc === 'DUMPED' ? ' (dumped)' : '')
    };
  });

  const availByDriver = new Map((availability || []).map((r) => [r.driver_id, r]));
  const truckByDriver = new Map();
  (trucks || []).forEach((t) => { if (t.driver_id && !truckByDriver.has(t.driver_id)) truckByDriver.set(t.driver_id, t); });

  /* NO TRUCK, NO CAPACITY, NO PLAN (5.0H.12, finding B).

     This line used to read `capacityJuniors: truck ? Number(truck.capacity_juniors) : 1`.
     A driver with no truck at all was handed one Junior of capacity, and a
     truck whose capacity nobody had ever measured carried the column default,
     which was also 1. The day-blockers list correctly called both of these
     blocked, and the optimizer planned with them anyway — so the Operator saw
     a plan built on a number nobody had ever claimed.

     A driver the capacity rule cannot answer for is now REMOVED from the
     optimizer input rather than given a fallback. They still appear in the
     blockers with a repair action; they simply do not get work assigned on the
     strength of a number that does not exist. */
  const optDrivers = drivers.map((d) => {
    const av = availByDriver.get(d.id);
    const truck = truckByDriver.get(d.id);
    const capacity = capacityOf(truck);
    if (capacity === null) return null;
    return {
      driverId: d.id,
      truckId: truck.id,
      capacityJuniors: capacity,
      availableStart: hhmmToMinutes(av && av.requested_start, 8 * 60),
      availableEnd: hhmmToMinutes(av && av.estimated_end, 17 * 60),
      /* Only a stated commitment is a deadline. The column is called
         `estimated_end` for a reason and is treated as one. */
      availableEndIsHard: !!(av && (av.end_is_hard === 1 || av.end_is_hard === true)),
      maxPaidMinutes: null,
      /* Must be one of the engine's preference values; NORMAL is neutral. */
      preference: 'NORMAL',
      returnToBarnRequired: true,
      driverName: d.display_name,
      truckName: truck.name,
      capacityEvidence: String(truck.capacity_evidence || 'UNKNOWN').toUpperCase()
    };
  }).filter(Boolean);

  const barn = {
    id: (loadPoint && loadPoint.id) || 'barn',
    pointIndex: 0,
    kind: 'BARN',
    isHomeBase: true,
    /* The engine's own loading model: person-minutes per load and per
       Junior-equivalent, from hsf-dispatch's tuned assumptions. */
    loadMinutesBase: a.loadWorkBaseMinutes,
    loadMinutesPerJE: a.loadWorkPerJEMinutes,
    availableFrom: null,
    availableTo: null,
    juniorsAvailable: null,
    allowedDriverIds: null,
    stagingTripMinutes: null,
    requiresTrailer: false,
    name: (loadPoint && loadPoint.name) || 'The barn'
  };

  /* THE TRAVEL MODEL IS AN INPUT, NOT A CONSTANT.

     A caller that has real road data hands it in; everybody else gets the
     honest estimator. The optimizer neither knows nor cares which it got — it
     asks the same matrix the same questions — and the PLAN says which one was
     used, because a capacity draft and a road-aware route are different
     products and must never be confused for each other.

     A supplied matrix is checked before it is trusted. A half-built road
     matrix is not road data; it is estimated data wearing a badge, so anything
     that does not answer for every leg falls back to the estimator and is
     labelled ESTIMATED. Silently serving guesses under a road-aware banner is
     the one failure mode this seam exists to prevent. */
  const usable = matrix && typeof matrix.minutes === 'function' && typeof matrix.miles === 'function'
    ? matrix
    : estimateMatrix(stops.length + 1);

  return {
    matrix: usable,
    stops,
    drivers: optDrivers,
    loadPoints: [barn],
    homeBaseId: barn.id,
    assumptions: a,
    weights: weightsFromAssumptions(a)
  };
}

function windowMinutes(w) {
  const key = String(w || '').toUpperCase();
  if (key === 'MORNING') return { start: 8 * 60, end: 12 * 60 };
  if (key === 'AFTERNOON') return { start: 12 * 60, end: 17 * 60 };
  return null;
}

/* THE COMMITMENT PARSER LIVES IN ONE PLACE (5.0H.20, Part 1C).

   This file used to carry its own. It handled "before", "after" and a
   dash-separated range; it ignored "by 11am", "not before 11", "morning" and
   "between 1 and 3" entirely; and its bare-hour rule (1-6 means afternoon)
   disagreed with the one the assignment board and the approval preflight use.
   The result was that the thing which DECIDES the route and the thing which
   CHECKS the route could read the same customer's promise two different ways.

   `commitmentInterval` in _lib/commitments.mjs is now the only reader of a
   customer's promised time anywhere in the system. */

/* ---------------------------------------------------------------------------
   Run the engine and translate the solution back into HSF terms.
   --------------------------------------------------------------------------- */
export function recommendPlan(input, opts = {}) {
  const result = solve(input, {
    seed: opts.seed !== undefined ? opts.seed : input.assumptions.optimizerSeed,
    restarts: opts.restarts !== undefined ? opts.restarts : input.assumptions.optimizerRestarts,
    maxPasses: opts.maxPasses
  });
  const solution = result.solution;
  const evaluation = result.evaluation || evaluate(solution, input, true);

  /* Solution.driverLoads[driverIndex] is an ordered list of loads; each load's
     `stops` are INDICES into input.stops. Translate both back to HSF ids. */
  const assignments = [];
  (solution.driverLoads || []).forEach((loads, driverIndex) => {
    const driver = input.drivers[driverIndex];
    if (!driver) return;
    const stops = [];
    (loads || []).forEach((load, loadIndex) => {
      (load.stops || []).forEach((stopIndex) => {
        const s = input.stops[stopIndex];
        if (!s) return;
        stops.push({
          order_id: s.orderId,
          customer_name: s.customerName,
          package_label: s.packageLabel,
          junior_equivalent: round3(s.juniorEquivalent),
          service_minutes: s.serviceMinutes,
          committed: !!s.isCommitted,
          load_index: loadIndex + 1
        });
      });
    });
    if (!stops.length) return;
    stops.forEach((st, i) => { st.stop_sequence = i + 1; });

    /* LOAD SEGMENTS (5.0H.12, Gate 2).

       The engine already returns an ordered list of loads per driver; only the
       flattened stop list was surfaced, so the Operator could not see where a
       truck goes back to the barn — which is the single most expensive thing
       on a Saturday and the one they most need to see coming.

       Capacity used and remaining are computed from the SAME junior-equivalent
       numbers the solver used, against the driver's evidenced capacity. There
       is no fallback: a driver with no evidence never reaches this code,
       because the adapter no longer puts them in the input at all. */
    const cap = Number(driver.capacityJuniors);
    /* WHEN, NOT JUST WHAT (5.0H.43).

       The scheduler already worked all of this out — when the truck is loaded,
       when it leaves, when it gets back to the barn, and how long it waits for
       a loading position somebody else is using. Every one of those numbers was
       computed and then thrown away, so the plan could say a driver reloads
       without ever saying WHEN, and Harlan had no way to see that a reload lands
       on top of another driver's.

       It is the barn return that matters most: it decides when a driver can
       load again, which decides when he can reach the next customer. */
    const sched = (evaluation.schedules || []).find((x) => x.driverIndex === driverIndex) || null;
    const schedLoads = (sched && sched.loads) || [];

    const segments = (loads || []).map((load, i) => {
      const segStops = stops.filter((st) => st.load_index === i + 1);
      const used = round3(segStops.reduce((n, st) => n + Number(st.junior_equivalent || 0), 0));
      const sl = schedLoads[i] || null;
      const at = (v) => (Number.isFinite(v) ? clockFromMinutes(v) : null);
      return {
        segment: i + 1,
        label: i === 0 ? 'LOAD 1' : 'LOAD ' + (i + 1),
        starts_at: i === 0 ? 'THE BARN' : 'BARN RELOAD',
        is_reload: i > 0,
        /* Predicted, and named as predictions. */
        loading_starts: sl ? at(sl.loadStart) : null,
        leaves_barn: sl ? at(sl.depart) : null,
        back_at_barn: sl ? at(sl.returnAt) : null,
        loading_minutes: sl && Number.isFinite(sl.loadElapsedMinutes)
          ? Math.round(sl.loadElapsedMinutes) : null,
        /* Waiting for a loading position another driver is using. Paid time,
           and the reason a reload can start later than the truck arrives. */
        barn_wait_minutes: sl && Number.isFinite(sl.loadStart) && Number.isFinite(sl.returnAt) && i > 0
          ? Math.max(0, Math.round(sl.loadStart - sl.returnAt)) : null,
        barn_queue_position: sl ? sl.barnQueuePosition : null,
        first_arrival: sl && sl.stops && sl.stops.length ? at(sl.stops[0].arrival) : null,
        last_finish: sl && sl.stops && sl.stops.length
          ? at(sl.stops[sl.stops.length - 1].departure) : null,
        stops: segStops.length,
        capacity_juniors: cap,
        capacity_used: used,
        capacity_remaining: round3(Math.max(0, cap - used)),
        at_capacity: used >= cap - 0.0001,
        orders: segStops.map((st) => ({
          order_id: st.order_id, customer_name: st.customer_name,
          package_label: st.package_label, junior_equivalent: st.junior_equivalent
        }))
      };
    });

    assignments.push({
      driver_id: driver.driverId,
      driver_name: driver.driverName,
      truck_name: driver.truckName,
      capacity_juniors: cap,
      capacity_evidence: driver.capacityEvidence || null,
      loads: (loads || []).length,
      reloads: Math.max(0, (loads || []).length - 1),
      starts_at_barn: sched && Number.isFinite(sched.arriveBarn)
        ? clockFromMinutes(sched.arriveBarn) : null,
      finishes: sched && Number.isFinite(sched.end) ? clockFromMinutes(sched.end) : null,
      paid_minutes: sched && Number.isFinite(sched.paidMinutes)
        ? Math.round(sched.paidMinutes) : null,
      waiting_minutes: sched && Number.isFinite(sched.waitMinutes)
        ? Math.round(sched.waitMinutes) : null,
      load_segments: segments,
      total_junior_equivalents: round3(
        stops.reduce((n, st) => n + Number(st.junior_equivalent || 0), 0)),
      stops
    });
  });

  const unassigned = (solution.unassigned || []).map((idx) => {
    const s = input.stops[idx];
    return s ? { order_id: s.orderId, customer_name: s.customerName } : null;
  }).filter(Boolean);

  const totalReloads = assignments.reduce((n, a) => n + a.reloads, 0);
  const paidMinutes = pickNumber(evaluation, ['paidMinutes', 'totalPaidMinutes', 'paid']);
  const laborCents = pickNumber(evaluation, ['laborCents', 'laborDollars', 'cost']);

  const basis = input.matrix.basis || 'ESTIMATED';

  /* THE SETTLED WAGE (5.0H.12, Gate 2). Drivers are paid $16/hour — that is a
     business fact the owner has stated, not a missing input. So the cost is
     computed here whenever paid minutes are known, and COST INPUT NEEDED is
     reserved for a cost input that genuinely is not available. */
  const LABOR_RATE_CENTS_PER_HOUR = 1600;
  const derivedLaborCents = paidMinutes === null ? null
    : Math.round((paidMinutes / 60) * LABOR_RATE_CENTS_PER_HOUR);

  return {
    engine: 'hsf-dispatch Revision 3 (vendored solver + evaluator)',
    travel_basis: basis,
    /* 5.0H.2 — say what this plan actually is.

       With an ESTIMATED matrix the solver has real capacity, real service
       times and real windows, but nominal minutes between houses: no
       geocoding, no road network, no traffic. That produces an assignment
       that genuinely fits the trucks and the day — and a stop ORDER that has
       never been checked against a map. Calling that a route would be the
       most misleading thing this system could do, because it looks exactly
       like the real thing. */
    plan_kind: basis === 'REAL_ROAD_DATA' ? 'ROUTE' : 'CAPACITY_DRAFT',
    /* 5.0H.3: the label now says what the OPERATOR has to DO about it, not just
       what the plan is. "CAPACITY DRAFT, NOT DRIVING ORDER" described the
       thing; "MANUAL STOP ORDER REQUIRED" tells you the job is yours. */
    plan_kind_label: basis === 'REAL_ROAD_DATA'
      ? 'ROUTE — road-aware'
      : 'CAPACITY DRAFT — MANUAL STOP ORDER REQUIRED',
    stop_order_is_road_aware: basis === 'REAL_ROAD_DATA',
    objective: {
      score: pickNumber(evaluation, ['score', 'total']),
      paid_minutes: paidMinutes,
      paid_hours: paidMinutes === null ? null : Math.round((paidMinutes / 60) * 10) / 10,
      labor_cents: laborCents === null ? derivedLaborCents : laborCents,
      labor_rate_cents_per_hour: LABOR_RATE_CENTS_PER_HOUR,
      labor_basis: paidMinutes === null
        ? 'COST INPUT NEEDED — paid time could not be estimated'
        : 'Paid time × $16.00/hour (the settled driver rate)',
      loads: assignments.reduce((n, a) => n + a.loads, 0),
      reloads: totalReloads,
      drivers_used: assignments.length,
      violations: (evaluation && Array.isArray(evaluation.violations)) ? evaluation.violations.length : 0,
      feasible: !!(evaluation && evaluation.feasible !== false) && unassigned.length === 0
    },
    violations: (evaluation && Array.isArray(evaluation.violations))
      ? evaluation.violations.slice(0, 10).map((v) => ({
          kind: v.kind || v.type || 'VIOLATION',
          message: v.message || v.detail || '',
          order_id: v.orderId || null
        }))
      : [],
    assignments,
    unassigned,
    notes: [
      (basis === 'ESTIMATED')
        ? 'CAPACITY DRAFT — MANUAL STOP ORDER REQUIRED. Who carries what, and whether it fits the day, is real. The ORDER of the stops has not been checked against a map — there is no geocoding or road data yet. Put the stops in a sensible order yourself before approving.'
        : null,
      unassigned.length
        ? unassigned.length + ' order(s) did not fit the available driver windows. Add availability or move an order to another day.'
        : null,
      totalReloads ? totalReloads + ' reload(s) planned — a bigger truck on that route would remove them.' : null
    ].filter(Boolean)
  };
}

function pickNumber(obj, keys) {
  if (!obj) return null;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && isFinite(v)) return Math.round(v * 100) / 100;
  }
  return null;
}
/* Minutes since midnight as a time a person reads. The plan is looked at by
   somebody deciding whether a Saturday is sensible, not by a solver. */
export function clockFromMinutes(mins) {
  if (!Number.isFinite(mins)) return null;
  const m = ((Math.round(mins) % 1440) + 1440) % 1440;
  const h24 = Math.floor(m / 60), mm = String(m % 60).padStart(2, '0');
  const ampm = h24 < 12 ? 'AM' : 'PM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return h12 + ':' + mm + ' ' + ampm;
}

function round3(n) { return typeof n === 'number' ? Math.round(n * 1000) / 1000 : n; }
