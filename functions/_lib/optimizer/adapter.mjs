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

import { tunedMatrix } from '../planner-tuning.mjs';
import { planningCapacityOf } from '../trucks.mjs';
import { effectiveWindow } from '../effective-window.mjs';
import { PHYSICAL_PACKAGE_JE } from '../capacity-model.mjs';
import Pricing from '../../../pricing.js';
import { piecesFor, physicalWords } from '../physical-load.mjs';
import { seniorDeliveryOf } from '../senior-delivery.mjs';
import { forWood } from '../standards.mjs';
import { commitmentInterval, parseCommitment, finishLimit, MEASURES } from '../commitments.mjs';
import { idleReport } from './idle-report.mjs';
import { planningWindowsOf } from '../time-windows.mjs';
import { itemsSummary, isFillMySpace } from '../order-items.mjs';
import { deferPenalty, OBJECTIVE } from '../priority.mjs';
import { lightOf, LIGHT } from '../sunset.mjs';
import { whyUnplacedAll } from './why-unplaced.mjs';
import { solve, repairFinalLoads, searchBudget, searchUnitCost } from './vendor/optimizer/solve.ts';
import { evaluate, evaluationCount } from './vendor/optimizer/evaluate.ts';
import { weightsFromAssumptions, cloneSolution, pruneEmptyLoads } from './vendor/optimizer/model.ts';
import { deriveBarnEvents } from './vendor/optimizer/count.ts';
import { planVisits, visitId, numberVisits, visitWords } from '../order-visits.mjs';
import { numberParts, partWords } from '../order-splits.mjs';

/* THE DAY HSF ASSUMES WHEN A CONFIRMED DRIVER GAVE NO HOURS (named in LC1, 2026-09-23).
 *
 * A route needs a bound at both ends, so a driver who said YES and named no times has to be
 * planned inside something; refusing to plan somebody who agreed to work would be worse than
 * assuming an ordinary day. These were two bare numbers inline, which made the assumption
 * invisible — nothing could tell the one person who could correct it that HSF was holding him to
 * hours he never gave. Named here so the Driver app can say so in his own words, and so the two
 * places can never drift apart.
 *
 * THIS IS NOT THE 7 PM BARN RULE. That is `dayLatestReturnMin` below, it is a business ceiling,
 * and it is hard for everybody. This is only the stand-in for a missing answer. */
export const ASSUMED_DRIVER_START_MIN = 8 * 60;
export const ASSUMED_DRIVER_END_MIN = 17 * 60;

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
    /* How many trucks the barn can load at once, all day: reloads, and since barn-six-1 the morning too (each driver
       loading his own truck, PARALLEL; owner 2026-11-23: "We've been able to fit up to six in there"; the setting
       allows 1..8). It was 1, "deliberately conservative" while nobody had said; the owner said on 2026-10-24: "The barn can handle two at a time to
       load up." So the default is 2, and the live number is the owner's setting (barn-settings.mjs,
       operator_settings `barn.load_positions`), passed in by every planner through loadInputs(). A plan that
       assumes an unlimited barn still produces departure times that cannot happen, so it is never unlimited. */
    reloadPositions: 2,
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
    /* THE BARN RETURN LIMIT: every truck back by this minute (the 7 PM rule). A setting since planner-fit-1
       (`barn.latest_return`, default 19:00, so nothing changes until the owner sets a later one); it binds
       every driver, and a driver's own hard end binds before it. */
    dayLatestReturnMin: 19 * 60,
    fairnessSpreadToleranceHours: 1.5,
    /* A DECISION THAT WAS RECORDED IN A FILE THAT DOES NOT RUN (found in LC1, 2026-09-23).
     *
     * READ THIS BEFORE CHANGING THE NUMBER BELOW.
     *
     * The owner settled this in 5.0H.48B, Part 13, and the decision was written down at length:
     * the twenty-line comment in vendor/domain/assumptions.ts explains that HSF does not split a
     * Saturday across more teenagers so everybody gets a shift, and sets the penalty to 0.
     *
     * That file is imported with `import type` only. Nothing reads its values, so the decision has
     * never taken effect. Every live plan is built from THIS object, which still charges $9 an
     * hour against any day where one driver's hours differ from another's by more than ninety
     * minutes — so HSF has been paying to even out shifts on days it decided not to care about
     * evening out.
     *
     * WHY IT IS STILL 9. Setting it to 0 is one character and it is very probably right. It is
     * also a change to the shape of every plan the business makes, and it showed that immediately:
     * `browser/operator-repair` went 35/0 to 26/1, because its fixture's two-driver repaired day
     * was being produced by this penalty rather than by the work. The product was correct in both
     * runs — a repair now consolidates onto one driver, nothing goes unserved — but the suite's
     * precondition ("a second driver is on the repaired day", which it needs in order to withdraw
     * one) no longer holds, and two attempts to re-establish it from the work rather than from the
     * objective did not hold either.
     *
     * So it does not ride along inside a pass about driver availability. It needs its own slice,
     * with that fixture rebuilt so the scenario stands on the work. `tests/backend/
     * logistics-objective.test.mjs` pins this discrepancy so it cannot be forgotten, and flipping
     * that test is the first step of the slice that fixes it. */
    fairnessPenaltyPerHour: 9,
    preferenceValuePerHour: { STRONGLY_PREFERRED: -4, PREFERRED: -2, NORMAL: 0, USE_LESS: 5 },
    softWindowPenaltyPerMinute: 0.05,
    /* DAYLIGHT IS SOFT (logistics-next-1). `daylight` is the day's { sunrise_min, sunset_min, dark_min } (sunset.mjs
       daylightFor), handed in by loadInputs() for the day being planned; null plans exactly as before. A visit
       minute outside daylight costs the soft-window rate. */
    daylight: null,
    afterDarkPenaltyPerMinute: 0.05,
    /* NO DRIVER WAITING AROUND (no-idle-1, owner 2026-11-07). Each minute a driver sits parked for a customer's window
       to open costs this on top of his wage (evaluate.ts idlePenalty): $1 a minute, so a 2 h 47 min wait before a
       5:00 PM window costs ~$167 more than the wage, and the search swaps, re-orders or arrives early with an ask
       before it waits. Below a customer left out (400) for any wait under ~6 h. A told window is a soft promise:
       arriving before it is an ask (cheap, below idle), after it a broken promise (dear, above idle). */
    idlePenaltyPerMinute: 1.0,
    /* Each wait's first 15 minutes are arrival rounding, not idle: priced from the 16th minute. */
    idleGraceMinutes: 15,
    toldEarlyPenaltyPerMinute: 0.15,
    toldLatePenaltyPerMinute: 2.0,
    /* Outside a FLEXIBLE window (the website's 8-6, owner default 11/7: allowed as an ask, never silent; at most
       FLEX_STRETCH_MINUTES either side): early is priced at the soft-window / after-dark rate, so an early ask beats
       a driver waiting and is weighed evenly against delivering at dusk (0.5 pushed whole stops into the dark in the
       11/1 shape, logistics-next); late is priced like breaking a told window. */
    flexEarlyPenaltyPerMinute: 0.05,
    flexLatePenaltyPerMinute: 2.0,
    /* live-dispatch-1 (planner-tuning.mjs): the 11/7 on-time numbers. Neutral here; the owner's planner_tuning switch
       supplies the real ones through loadInputs(). */
    driveTimeFactor: 1,
    legPadMinutes: 0,
    customFillBaseMinutes: null,
    customFillPerJEMinutes: null,
    traineeExtraBarnMinutes: 0,
    traineeFirstStopExtraMinutes: 0,
    windowEndSlackMinutes: null,
    windowEndSlackPenaltyPerMinute: 0,
    /* A wait longer than this is a plan warning before approval ("Conrad waits 2 h 47 min before Dan"). */
    idleWarnMinutes: 15,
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
    /* The FLOOR, not the number. solve() scales restarts up on small days,
       where they are cheap and where the oracle found the solver leaving
       money on the table. See restartBudget() in vendor/optimizer/solve.ts. */
    optimizerRestarts: 6,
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
     SENIOR     3.100  physical — a little more than three Juniors (senior-3-1)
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
     split, so the standards are not consulted at all. SENIOR honours the size a
     revision carries (packages.SENIOR_JE), else the owner's 3.1 (senior-3-1). It no
     longer reads seniorSections: that is how many deliveries, not how big. */
  if (key === 'SENIOR') return Pricing.seniorJe(p);
  if (PHYSICAL_PACKAGE_JE[key] !== undefined) return PHYSICAL_PACKAGE_JE[key];

  /* Piece-derived packages: the count is the point, so it divides. */
  if (key === 'CUSTOM') {
    const pieces = Number(customPieces) || Math.round(juniorCount / 3);
    return pieces / juniorCount;
  }
  /* FRESHMAN is physical now and is handled by the table above; this branch
     stays only so a standards file that predates the change still resolves
     rather than falling through to the 0.5 default. */
  if (key === 'FRESHMAN') return PHYSICAL_PACKAGE_JE.FRESHMAN;
  return 0.5;
}

/* THE TRUCK ONE ORDER TAKES (loading-clarity-1): its item lines through juniorEquivalent, except ONE SENIOR DELIVERY,
   which is 3.1 / 3 = 1.033 of a Junior (owner 2026-11-24: 165 pieces from the Senior pile), never its Junior line's
   1.0 and never a SENIOR line's whole 3.1. `lines` are the order's item rows (null: the order's own package). Every
   planner path that packs a whole order (the solver's input, the approval's load bands, the preflight, the auto
   repair) calls this, so they cannot size a Senior delivery differently. */
export function orderJuniorEquivalent(order, ostd, lines = null) {
  const o = order || {};
  const list = Array.isArray(lines) && lines.length ? lines : null;
  const senior = o.senior_delivery !== undefined ? o.senior_delivery : seniorDeliveryOf(o, list);
  if (senior) return Pricing.seniorDeliveryJe(ostd && ostd.packages);
  return list
    ? list.reduce((n, it) => n + (Number(it.quantity) || 1) * juniorEquivalent(it.package, ostd, it.custom_pieces), 0)
    : juniorEquivalent(o.package, ostd, o.custom_pieces);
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
    /* HOW LONG A CUSTOM LOAD TAKES TO HANDLE (rewritten 5.0H.75).
     *
     * THIS BRANCH NEVER RAN. It read `standards.packages.SOPHOMORE.pieces`, and
     * the standards model has always called that field `count`. `per` was
     * therefore 0, the guard below it failed, and every CUSTOM order — one
     * piece or six hundred — was given the same flat 35 minutes. On the real
     * Saturday that gave a 220-stick delivery the same handling as a token one,
     * and the day was quietly understated.
     *
     * FIXING THE FIELD NAME WOULD HAVE BEEN THE WRONG FIX. Scaling from the
     * Sophomore made a Junior-sized custom order cost 70 minutes against an
     * actual Junior's 55 — a 27% surcharge for describing the same wood by the
     * piece instead of by the package, growing to 190 against 165 at three
     * Juniors. Nobody decided that; it was an artefact of which package the
     * ratio happened to be taken from.
     *
     * So handling scales on the JUNIOR-EQUIVALENT, using `juniorEquivalent`
     * itself — the same one conversion the owner settled on for load, and the
     * same one the truck capacity check uses. There is now exactly one place
     * that turns a piece count into an amount of wood, and both the space it
     * takes and the time it takes are derived from it.
     *
     * What that produces against the packages HSF already prices:
     *
     *     20 pieces (a Freshman)    14.3 min   vs  15
     *     70 pieces (a Sophomore)   25.0 min   vs  30
     *    210 pieces (a Junior)      55.0 min   vs  55   exact
     *    420 pieces (two Juniors)  100.0 min   vs 110
     *
     * The Sophomore sits five minutes low because a small load carries
     * proportionally more handling than a big one, which the fixed arrival
     * overhead only partly captures. That is a real curve and this is a
     * straight line through the Junior. It is left straight deliberately: one
     * conversion that is exact at the size HSF actually delivers beats two
     * authorities and a fitted constant nobody can explain later. */
    let lineHandling = Math.max(0, base - arrival);
    if (key === 'CUSTOM' && line.custom_pieces && standards) {
      const je = juniorEquivalent('CUSTOM', standards, line.custom_pieces);
      if (je > 0) {
        const juniorHandling = Math.max(0, a.serviceMinutesByPackage.JUNIOR - arrival);
        lineHandling = juniorHandling * je;
        /* live-dispatch-1 (planner_tuning on): a custom fill takes 19 + 45 x JE in all (Mr. Stanbury 11/7). */
        if (Number.isFinite(Number(a.customFillBaseMinutes)) && a.customFillBaseMinutes !== null && Number(a.customFillPerJEMinutes) > 0) {
          lineHandling = Math.max(0, Number(a.customFillBaseMinutes) + Number(a.customFillPerJEMinutes) * je - arrival);
        }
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
                                assumptions, matrix, judgements, objective,
                                reloadPoints, reloadPins, seed, firstPins,
                                driverPins, sequencePins,
                                separations, loadCaps, ownerOutBy = null }) {
  const a = assumptions || defaultAssumptions();

  /* WHAT IT COSTS TO LEAVE EACH CUSTOMER OUT (5.0H.45).

     Supplied by _lib/priority.mjs, which is the one place HSF's policy about
     who gets deferred is written down. Absent — which is every caller that has
     no opinion, including most tests — every stop falls back to the flat
     penalty and the day plans exactly as it did before. */
  const judgementByOrder = new Map(
    (judgements || []).filter((j) => j && j.order_id).map((j) => [j.order_id, j]));
  /* SERVE_ALL while probing for a plan that serves everybody; SHORTFALL once
     that probe has shown none exists. See _lib/priority.mjs. */
  const objectiveMode = objective || OBJECTIVE.SERVE_ALL;

  /* Point 0 is the barn; each order gets its own point index. */
  let stops = orders.map((o, i) => {
    const pkg = String(o.package || 'SOPHOMORE').toUpperCase();
    const svc = String(o.service || 'STACKED').toUpperCase();
    /* THIS ORDER'S WOOD (wood-type-1, 2026-10-24). loadInputs resolves it (the order's own, else the
       day's, else the default, else NORMAL); its standards are that wood's counts. A Mexican Junior
       is still one Junior of truck, but 110 Mexican custom pieces are 110/160 of one, and a counted
       Mexican Junior is 160 pieces (rev 7; 180 on rev 6), not 210. No wood (tests, old callers) = the standards as given. */
    const ostd = forWood(standards, o.wood_effective);
    /* MIXED ITEMS (0018): an item-carrying order arrives with its additive
       junior-equivalent total pre-computed; the single-package derivation is
       the legacy fallback. One order stays ONE stop — the fixed address and
       access time is per stop, and only the load scales with items. */
    const je = o.items_je != null ? o.items_je
      : juniorEquivalent(pkg, ostd, o.custom_pieces);
    /* Item lines are the authority. serviceMinutesFor() remains only for an
       order that genuinely has no item rows — and 0018 backfilled them, so
       that path is legacy data, not a mixed order taking a shortcut. */
    const fromItems = serviceMinutesForItems(o.items, svc, a, ostd);
    const serviceMinutes = fromItems !== null ? fromItems
      : serviceMinutesFor(pkg, svc, a);

    /* A stated time commitment is a promise; a window is a preference. WHAT IS HARD AND WHAT IS AN ASK (no-idle-1,
       time-windows.mjs planningWindowsOf): the website's all-day default (8-6) is FLEXIBLE, so the plan may go
       outside it, priced as an ask the Operator sees (flexStart/flexEnd); an evening-type ask holds a hard 4 PM
       floor. Everything else on time_commitment is the hard promise it always was. */
    const pw = planningWindowsOf(o);
    const commitment = commitmentInterval(pw.hard);
    const flexIv = pw.flexible ? flexWindowOf(pw.flexible) : null;
    /* The flexible window is still the customer's window on the route card (shown, and judged by arrival), only not
       a bound the solver must keep. */
    const flexCommit = !commitment && flexIv ? commitmentInterval(pw.flexible) : null;
    /* TWO WINDOWS, NEVER CONFUSED (no-idle-1, time-windows.mjs). What the CUSTOMER asked for, when it was recorded as
       flexible, is their preference (scored softly; a HARD ask is already the time_commitment above). What HSF TOLD
       them (the day-before or update text) is a soft promise the plan may move from by asking. loadInputs attaches
       both; an order without them plans exactly as before. */
    const askedSoft = o.asked_window && o.asked_window.firmness === 'FLEXIBLE' && !flexIv ? softWindowOf(o.asked_window.text) : null;
    const win = askedSoft || windowMinutes(o.time_window);
    const told = o.told_window && Number.isFinite(Number(o.told_window.start_min)) && Number.isFinite(Number(o.told_window.end_min))
      ? { start: Number(o.told_window.start_min), end: Number(o.told_window.end_min) } : null;

    return {
      orderId: o.id,
      pointIndex: i + 1,
      juniorEquivalent: je,
      serviceMinutes,
      extraServiceMinutes: 0,
      hardStart: commitment ? commitment.start : null,
      hardEnd: commitment ? commitment.end : null,
      /* EVERY window the customer offered, not the span from the first to the
         last. Wrapping the envelope as a single interval here is what let the
         planner schedule "anytime except 11-1" at noon — see the note on
         commitmentInterval() in _lib/commitments.mjs. */
      /* ARRIVE INSIDE, OR BE DONE BY (planner-fit-1): the scheduler holds the WHOLE visit inside each interval,
         so a wide website window, which is kept by the arrival (commitments.mjs measuresOf), is handed over with
         its end moved out by this visit's own minutes: arriving at 5:59 for an 8-6 customer is inside it. An
         appointment or a done-by keeps its end exactly. `promiseIntervals` are the customer's own, for display. */
      hardIntervals: commitment ? commitment.intervals.map((iv) => ({ start: iv.start,
        end: finishLimit(iv, commitment.measures, serviceMinutes) }))
        /* A FLEXIBLE all-day window may be stretched by an ask, not without limit: at most FLEX_STRETCH_MINUTES before
           it opens or after it closes (no 6 AM doorbell for an 8-6 customer). Inside the stretch it is priced. */
        : (flexCommit ? flexCommit.intervals.map((iv) => ({ start: Math.max(0, iv.start - FLEX_STRETCH_MINUTES),
          end: finishLimit({ start: iv.start, end: iv.end + FLEX_STRETCH_MINUTES }, flexCommit.measures, serviceMinutes) })) : null),
      promiseIntervals: commitment ? commitment.intervals.map((iv) => ({ ...iv }))
        : (flexCommit ? flexCommit.intervals.map((iv) => ({ ...iv })) : null),
      promiseMeasures: commitment ? commitment.measures : (flexCommit ? flexCommit.measures : null),
      promiseFlexible: !commitment && !!flexCommit,
      /* Policy in, one number. The optimizer never learns why. */
      deferPenalty: judgementByOrder.has(o.id)
        ? deferPenalty(judgementByOrder.get(o.id), objectiveMode) : null,
      isCommitted: !!commitment,
      softStart: win ? win.start : null,
      softEnd: win ? win.end : null,
      toldStart: told ? told.start : null,
      toldEnd: told ? told.end : null,
      flexStart: flexIv ? flexIv.start : null,
      flexEnd: flexIv ? flexIv.end : null,
      flexText: flexIv ? pw.flexible : null,
      presenceRequired: String(o.expected_home || '').toUpperCase() === 'YES',
      approximateLocation: true,          // no geocoding yet — never claim precision
      customerName: o.customer_name || '',
      /* Carried through so a route card can show the promise and the price
         without a second lookup. Display only — the solver reads hardIntervals
         for timing and never these. */
      timeCommitmentText: o.time_commitment || '',
      hardCommitmentText: pw.hard || '',
      amountDueCents: (o.amount_override_cents !== null && o.amount_override_cents !== undefined)
        ? Number(o.amount_override_cents)
        : (o.amount_due_cents === null || o.amount_due_cents === undefined
            ? null : Number(o.amount_due_cents)),
      city: '',
      /* WHAT THEY ORDERED, IN THE WORDS ON THE ORDER (5.0H.48B, Part 3C).

         This was the enum: JUNIOR, SOPHOMORE, MIXED. A route card printed
         "Marla Whitfield · $295.00" and nothing about the wood, so the one
         thing the person loading the truck needs was the one thing missing —
         and for a mixed order "MIXED" actively hid it.

         The item lines are the authority and itemsSummary() is the one place
         they are turned into words, so the route card, the order card and the
         driver's phone cannot describe the same delivery differently. An order
         with no item rows is legacy data and falls back to its package name. */
      packageLabel: (Array.isArray(o.items) && o.items.length
        ? itemsSummary(o.items, { fillMySpace: isFillMySpace(o, o.items) })
        : pkg[0] + pkg.slice(1).toLowerCase()) + (svc === 'DUMPED' ? ' (dumped)' : ''),
      /* THE PHYSICAL TRUTH, BESIDE THE ENGINE'S (5.0H.80). Junior-equivalents
         are what the pagett needs; pieces of wood are what the person loading
         the truck needs, and the Operator screen leads with them. */
      pieces: piecesFor(o, ostd),
      physicalLabel: physicalWords(o, ostd,
        (Array.isArray(o.items) && o.items.length
          ? itemsSummary(o.items, { fillMySpace: isFillMySpace(o, o.items) })
          : pkg[0] + pkg.slice(1).toLowerCase()) + (svc === 'DUMPED' ? ' (dumped)' : ''))
    };
  });

  const availByDriver = new Map((availability || []).map((r) => [r.driver_id, r]));
  /* ONE TRUCK PER DRIVER, OR NONE — NEVER "THE FIRST ONE" (5.0H.56
     continuation, Item 2).

     This kept the first row it saw per driver and dropped the rest. While a
     driver could only have one truck that was a harmless guard against
     duplicate rows. Now that a driver may legitimately have two, "first one
     wins" means the planner silently chooses which of Lowell's trucks Saturday
     is built around — and the Frontier and the Silverado do not hold the same
     amount, so the wrong pick is a real overload or a real wasted reload.

     The caller (`loadInputs`) now resolves the day's truck before this point
     and passes exactly one per driver, or none. Two rows for one driver
     reaching here means that resolution was bypassed, so the driver is dropped
     rather than guessed at: no capacity means no assignment, which the day
     blockers already explain in words. Failing closed is the only safe
     reading — driving somebody else's truck is a permission a person gives. */
  const truckByDriver = new Map();
  const ambiguousDrivers = new Set();
  (trucks || []).forEach((t) => {
    if (!t.driver_id) return;
    if (truckByDriver.has(t.driver_id)) { ambiguousDrivers.add(t.driver_id); return; }
    truckByDriver.set(t.driver_id, t);
  });
  for (const id of ambiguousDrivers) truckByDriver.delete(id);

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
    /* APPROVAL'S ANSWER, NOT A PLANNER-ONLY ONE (Stage K0 port, OS1): a truck approval would
       refuse is not planned, so a day cannot be planned and then refused at SEND. */
    const capacity = planningCapacityOf(truck);
    if (capacity === null) return null;
    const win = effectiveWindow(av || null);
    return {
      driverId: d.id,
      truckId: truck.id,
      capacityJuniors: capacity,
      /* THE ONE READER OF A DRIVER'S HOURS (ST1). An exact bound a person gave (the "must be done by"
         tick, or an end he or Bray entered) binds with no grace; an ACCEPTED route-derived offer binds
         with ACCEPTED_OFFER_TOLERANCE_MIN; an estimate — including HSF's own round template — is
         costed, never refused. No hours at all: the assumed ordinary day, soft. See effective-window.mjs. */
      availableStart: win.start_min !== null ? win.start_min : ASSUMED_DRIVER_START_MIN,
      availableEnd: win.end_min !== null ? win.end_min : ASSUMED_DRIVER_END_MIN,
      availableEndIsHard: win.end_is_hard,
      /* day-recovery-1: a stated end is his LAST DELIVERY done unless he must be back at the barn by it. */
      endMeasure: win.end_measure,
      maxPaidMinutes: null,
      /* Must be one of the engine's preference values; NORMAL is neutral. */
      preference: 'NORMAL',
      returnToBarnRequired: true,
      driverName: d.display_name,
      truckName: truck.name,
      capacityEvidence: String(truck.capacity_evidence || 'UNKNOWN').toUpperCase(),
      /* THE OWNER SELECTED HIM (SAT-CREW). Marked on his availability row by crew-intent.mjs, so every
         caller that plans from loadInputs() carries the owner's crew without knowing about it. */
      ownerRequired: !!(av && Number(av.owner_required)),
      /* live-dispatch-1 (planner_tuning on): a driver on his first routes (loadInputs marks first_routes). */
      ...(d.first_routes && (Number(a.traineeExtraBarnMinutes) || Number(a.traineeFirstStopExtraMinutes))
        ? { extraStartupMinutes: Number(a.traineeExtraBarnMinutes) || 0, firstStopExtraMinutes: Number(a.traineeFirstStopExtraMinutes) || 0 }
        : {})
    };
  }).filter(Boolean);

  /* A SECOND WINDOW IS A SECOND SHIFT (schedule-calendar-1, migration 0107; owner 2026-10-22: "tryouts 12 to 2:30").
     The engine has no break inside a driver's day, so the window after the gap is planned as its own vehicle: the
     same driver, the same truck, starting at the barn when the second window opens and back by its end. The first
     window already ends at its stated must-leave-by (hard, no grace), so nothing is planned in the gap, and the one
     barn bay still loads one truck at a time across both. recommendPlan folds the two back into ONE driver's day in
     two parts. Only a CAN DRIVE whose first window has a stated end and whose second starts at or after it. */
  for (const d of optDrivers.slice()) {
    const two = secondShiftOf(availByDriver.get(d.driverId), d, a);
    if (two) optDrivers.push(two);
  }

  /* ONE ORDER, SEVERAL TRIPS BY THE SAME DRIVER (order-split-trips-1). An order bigger than the
     biggest truck driving today cannot go in one load, and it used to be left unassigned for that
     reason alone. It is divided here into portions of whole packages that each fit that truck (see
     _lib/order-visits.mjs), and each portion is a stop of its own at the same address: `<id>#v<k>`.
     recommendPlan keeps every portion with ONE driver and maps them back to the order. An order
     that fits some truck is untouched, so every other day plans exactly as before. */
  /* ONE ORDER, SPLIT BY THE OPERATOR ACROSS DRIVERS (split-order-1, _lib/order-splits.mjs). An order he split
     becomes one stop per part, `<id>#v<k>` like a trip, each pinned to the driver he named (a hard pin: the solver
     moves it only within that driver's day) and each keeping the customer's whole promise, because each part is its
     own truck. Never kept together, never re-split into trips, never invented: only an order that carries a split
     (loadInputs reads it) is touched, and every other order goes on to the trip rule below exactly as before. */
  const splitCap = optDrivers.reduce((m, d) => Math.max(m, Number(d.capacityJuniors) || 0), 0);
  const visitGroups = new Map();
  const splitGroups = new Map();
  const splitPins = [];
  if (splitCap > 0 || orders.some((o) => o && o.split)) {
    const juniorPieces = (standards && standards.packages && standards.packages.JUNIOR &&
      Number(standards.packages.JUNIOR.count)) || 210;
    const expanded = [];
    stops.forEach((st, i) => {
      const so = orders[i];
      if (so && so.split && Array.isArray(so.split.parts) && so.split.parts.length > 1) {
        const pstd = forWood(standards, so.wood_effective);
        const psvc = String(so.service || 'STACKED').toUpperCase();
        const commitment = commitmentInterval(planningWindowsOf(so).hard);
        const ids = [];
        for (const part of so.split.parts) {
          const id = visitId(so.id, part.key);
          ids.push(id);
          const label = itemsSummary(part.items) + (psvc === 'DUMPED' ? ' (dumped)' : '');
          const minutes = serviceMinutesForItems(part.items, psvc, a, pstd);
          const svcMin = minutes !== null ? minutes : st.serviceMinutes;
          expanded.push({
            ...st,
            orderId: id,
            parentOrderId: so.id,
            visitKey: part.key,
            visitCount: so.split.parts.length,
            visitItems: part.items,
            splitPart: true,
            splitDriverId: String(part.driver_id),
            juniorEquivalent: round3(part.items.reduce((n, it) => n + it.quantity * juniorEquivalent(it.package, pstd, null), 0)),
            serviceMinutes: svcMin,
            /* THE PROMISE, ON EVERY PART (order-splits.mjs rule 3), its end measured with this part's own minutes. */
            hardIntervals: commitment ? commitment.intervals.map((iv) => ({ start: iv.start,
              end: finishLimit(iv, commitment.measures, svcMin) })) : null,
            pieces: piecesFor({ items: part.items }, pstd),
            packageLabel: label,
            physicalLabel: physicalWords({ items: part.items }, pstd, label),
            parentPackageLabel: st.packageLabel
          });
          splitPins.push({ orderId: id, driverId: String(part.driver_id) });
        }
        splitGroups.set(so.id, { ids, collects: so.split.collects == null ? null : Number(so.split.collects) });
        return;
      }
      if (!(splitCap > 0) || !(st.juniorEquivalent > splitCap + 1e-9)) { expanded.push(st); return; }
      const o = orders[i];
      const lines = Array.isArray(o.items) && o.items.length ? o.items
        : [{ package: o.package, quantity: 1, custom_pieces: o.custom_pieces }];
      /* The order's own wood, as above (wood-type-1). */
      const vstd = forWood(standards, o.wood_effective);
      const vPieces = (vstd && vstd.packages && vstd.packages.JUNIOR && Number(vstd.packages.JUNIOR.count)) || juniorPieces;
      const plan = planVisits(lines, splitCap, {
        jeOf: (pkg, cp) => juniorEquivalent(pkg, vstd, cp), piecesPerJe: vPieces });
      if (!plan || !plan.ok) { expanded.push(st); return; }
      const svc = String(o.service || 'STACKED').toUpperCase();
      const ids = [];
      for (const portion of plan.portions) {
        const id = visitId(o.id, portion.key);
        ids.push(id);
        const label = itemsSummary(portion.items) + (svc === 'DUMPED' ? ' (dumped)' : '');
        const minutes = serviceMinutesForItems(portion.items, svc, a, vstd);
        /* THE PROMISE IS KEPT BY THE FIRST PORTION (order-visits.mjs rule 5). */
        const keeps = portion.key === 1;
        expanded.push({
          ...st,
          orderId: id,
          parentOrderId: o.id,
          visitKey: portion.key,
          visitCount: plan.portions.length,
          visitItems: portion.items,
          juniorEquivalent: portion.je,
          serviceMinutes: minutes !== null ? minutes : st.serviceMinutes,
          hardStart: keeps ? st.hardStart : null,
          hardEnd: keeps ? st.hardEnd : null,
          hardIntervals: keeps ? st.hardIntervals : null,
          promiseIntervals: keeps ? st.promiseIntervals : null,
          promiseMeasures: keeps ? st.promiseMeasures : null,
          isCommitted: keeps ? st.isCommitted : false,
          timeCommitmentText: keeps ? st.timeCommitmentText : '',
          /* The later trips keep the customer's hours as a PREFERENCE, so the planner brings the rest
             of the order as soon as it reasonably can rather than at the end of the day. */
          softStart: keeps ? st.softStart : (st.softStart ?? st.hardStart ?? null),
          softEnd: keeps ? st.softEnd : (st.softEnd ?? st.hardEnd ?? null),
          /* What the customer was told is about the first trip (no-idle-1). */
          toldStart: keeps ? st.toldStart : null,
          toldEnd: keeps ? st.toldEnd : null,
          flexStart: keeps ? st.flexStart : null,
          flexEnd: keeps ? st.flexEnd : null,
          pieces: piecesFor({ items: portion.items }, vstd),
          packageLabel: label,
          physicalLabel: physicalWords({ items: portion.items }, vstd, label),
          parentPackageLabel: st.packageLabel
        });
      }
      visitGroups.set(o.id, ids);
    });
    stops = expanded;
  }
  /* A DRIVER SPLIT IS THE OPERATOR'S DECISION ABOUT WHO CARRIES EACH PART, so no other route decision applies to that
     order (loadRoutePins already leaves them out; this holds for every caller). The physical facts (a load cap, two
     deliveries that cannot ride together) apply to every part. Then each part is pinned to its driver. */
  if (splitGroups.size) {
    const partsOf = (id) => (splitGroups.has(id) ? splitGroups.get(id).ids : [id]);
    seed = (seed || []).map((sl) => ({ ...sl, stops: (sl.stops || []).filter((x) => !(x && splitGroups.has(x.orderId))) }));
    firstPins = (firstPins || []).filter((x) => !(x && splitGroups.has(x.orderId)));
    driverPins = (driverPins || []).filter((x) => !(x && splitGroups.has(x.orderId))).concat(splitPins);
    sequencePins = (sequencePins || []).map((g) => (g ? { ...g, orderIds: (g.orderIds || []).filter((o) => !splitGroups.has(o)) } : g));
    loadCaps = (loadCaps || []).flatMap((c) => (c && splitGroups.has(c.orderId) ? partsOf(c.orderId).map((orderId) => ({ ...c, orderId })) : [c]));
    separations = (separations || []).flatMap((x) => {
      if (!x) return [x];
      const out = [];
      for (const A of partsOf(x.orderIdA)) for (const B of partsOf(x.orderIdB)) out.push({ ...x, orderIdA: A, orderIdB: B });
      return out;
    });
  }
  /* A route decision names the ORDER; on a split order it applies to its portions. */
  const allVisits = (id) => visitGroups.get(id) || [id];
  const firstVisit = (id) => (visitGroups.get(id) || [id])[0];
  if (visitGroups.size) {
    seed = (seed || []).map((sl) => ({ ...sl,
      stops: (sl.stops || []).map((x) => (x && visitGroups.has(x.orderId) ? { ...x, orderId: firstVisit(x.orderId) } : x)) }));
    firstPins = (firstPins || []).map((x) => (x && visitGroups.has(x.orderId) ? { ...x, orderId: firstVisit(x.orderId) } : x));
    driverPins = (driverPins || []).flatMap((x) => (x && visitGroups.has(x.orderId)
      ? allVisits(x.orderId).map((orderId) => ({ ...x, orderId })) : [x]));
    sequencePins = (sequencePins || []).map((g) => (g ? { ...g, orderIds: (g.orderIds || []).flatMap(allVisits) } : g));
    loadCaps = (loadCaps || []).flatMap((c) => (c && visitGroups.has(c.orderId)
      ? allVisits(c.orderId).map((orderId) => ({ ...c, orderId })) : [c]));
    separations = (separations || []).flatMap((x) => {
      if (!x) return [x];
      const out = [];
      for (const A of allVisits(x.orderIdA)) for (const B of allVisits(x.orderIdB)) out.push({ ...x, orderIdA: A, orderIdB: B });
      return out;
    });
  }

  /* A DRIVER DECISION ON A TWO-WINDOW DAY (schedule-calendar-1). A pin names the driver (a referral, the owner's
     choice), never a part of his day: a customer whose promise only the second window can keep is held on the second
     part, everything else on the first, so a pin can never force an afternoon promise into the morning. */
  {
    const partTwoOf = new Map(optDrivers.filter((d) => d.partOf).map((d) => [d.partOf, d]));
    if (partTwoOf.size && Array.isArray(driverPins) && driverPins.length) {
      const fits = (ivs, d) => ivs.some((iv) => iv.start < d.availableEnd && iv.end > d.availableStart);
      driverPins = driverPins.map((p) => {
        const two = p && partTwoOf.get(p.driverId);
        if (!two) return p;
        const base = optDrivers.find((d) => d.driverId === p.driverId);
        const st = stops.find((x) => x.orderId === p.orderId);
        const ivs = st && (st.hardIntervals || (Number.isFinite(st.hardStart) && Number.isFinite(st.hardEnd) ? [{ start: st.hardStart, end: st.hardEnd }] : null));
        return ivs && ivs.length && base && !fits(ivs, base) && fits(ivs, two) ? { ...p, driverId: two.driverId } : p;
      });
    }
  }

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
  const usable = tunedMatrix(matrix && typeof matrix.minutes === 'function' && typeof matrix.miles === 'function'
    ? matrix
    : estimateMatrix(stops.length + 1), a.driveTimeFactor, a.legPadMinutes);

  /* WHERE ELSE WOOD CAN BE PICKED UP TODAY (5.0H.49).

     The barn is the default and remains the default. These are the places the
     Operator has deliberately chosen for a particular reload — normally because
     he is driving the wood out there himself rather than making a driver come
     back for it.

     They are handed to the engine as ordinary load points, which is the whole
     reason this needs so little new machinery: the scheduler has always known
     how to load a truck somewhere that is not the barn, cost the travel into
     and out of it, and push every arrival after it. What was missing was
     anybody telling it about a second place.

     Their point indices continue past the customers. A point with no travel
     index cannot be routed to, so it is dropped rather than planned around —
     an unroutable reload is refused at the door in reload-points.js, and this
     is the second gate. */
  const extraPoints = (reloadPoints || [])
    .filter((p) => p && p.id && Number.isInteger(p.pointIndex))
    .map((p) => ({
      id: p.id,
      pointIndex: p.pointIndex,
      kind: 'STAGING',
      isHomeBase: false,
      loadMinutesBase: a.loadWorkBaseMinutes,
      loadMinutesPerJE: a.loadWorkPerJEMinutes,
      /* HSF does not know when the wood will be there unless the owner said so,
         and will not invent a time. Null means "no stated window", which the
         scheduler treats as no constraint — the obligation to have the wood
         there by the shown time is the owner's, and the route says so. */
      availableFrom: Number.isFinite(p.availableFrom) ? p.availableFrom : null,
      availableTo: Number.isFinite(p.availableTo) ? p.availableTo : null,
      /* Likewise unknown. Claiming a quantity nobody counted is the inventory
         mistake this product refuses to make. */
      juniorsAvailable: null,
      allowedDriverIds: Array.isArray(p.allowedDriverIds) ? p.allowedDriverIds : null,
      /* Harlan's own trip out there is real and is NOT modelled — see
         _lib/reload-points.mjs. Left null rather than guessed, so nothing can
         quietly present a remote reload as a saving. */
      stagingTripMinutes: null,
      requiresTrailer: false,
      name: p.name || 'Reload point'
    }));

  return {
    matrix: usable,
    stops,
    drivers: optDrivers,
    loadPoints: [barn, ...extraPoints],
    homeBaseId: barn.id,
    /* order id -> its portions' planner ids, for recommendPlan (order-split-trips-1). */
    visitGroups: Object.fromEntries(visitGroups),
    /* order id -> { ids: its parts' planner ids, collects } for an Operator split across drivers (split-order-1). */
    splitGroups: Object.fromEntries(splitGroups),
    reloadPins: (reloadPins || []).filter(
      (x) => x && x.driverId && x.loadPointId && Number(x.loadIndex) >= 2),
    /* THE OWNER'S ROUTE-ORDER DECISIONS (5.0H.79F). `seed` places a pinned
       stop on its driver's first load before construction, so everything else
       is packed around it; `firstPins` holds it at position 0 through the
       search. Both are built by _lib/route-pins.mjs and are absent — exactly
       the old behaviour — on any day nobody has pinned. Orders that are not on
       this day are dropped here rather than reaching the solver as phantoms. */
    seed: (seed || []).map((sl) => ({
      ...sl,
      stops: (sl.stops || []).filter((x) => stops.some((st) => st.orderId === x.orderId))
    })).filter((sl) => sl.stops.length > 0),
    firstPins: (firstPins || []).filter(
      (x) => x && x.orderId && stops.some((st) => st.orderId === x.orderId)),
    /* THE OPERATOR'S OTHER ROUTE DECISIONS (5.0H.81D): who delivers, and the
       order of a driver's day. Built by _lib/route-pins.mjs; orders not on this
       day are dropped here like every other pin. A decision naming a driver who
       is not driving this day reaches the solver, which skips it — and the
       caller then sees the decision was not kept and says so, rather than the
       filter hiding it. */
    driverPins: (driverPins || []).filter(
      (x) => x && x.orderId && x.driverId && stops.some((st) => st.orderId === x.orderId)),
    sequencePins: (sequencePins || [])
      .map((g) => ({ driverId: g && g.driverId,
        orderIds: ((g && g.orderIds) || []).filter((o) => stops.some((st) => st.orderId === o)) }))
      .filter((g) => g.driverId && g.orderIds.length),
    /* DELIVERIES THE OWNER SAYS CANNOT RIDE TOGETHER (5.0H.80). A physical
       fact the junior-equivalent model cannot see, kept as a constraint on
       load membership and nothing else. A pair naming an order this day does
       not have is dropped rather than reaching the solver as a phantom. */
    /* What a refused load proves about size, per delivery (5.0H.80). */
    loadCaps: (loadCaps || []).filter(
      (c) => c && c.orderId && Number.isFinite(Number(c.maxJuniorEquivalents)) &&
        stops.some((st) => st.orderId === c.orderId)),
    separations: (separations || []).filter(
      (x) => x && x.orderIdA && x.orderIdB &&
        stops.some((st) => st.orderId === x.orderIdA) &&
        stops.some((st) => st.orderId === x.orderIdB)),
    /* A DRIVER WHO SAID "7:00" STARTS AT 7:00 (S10, 2026-09-18). The engine floors every barn arrival at
       dayEarliestStartMin (8:00), so a recorded earlier start was silently ignored and an 8:00–9:13 customer
       could not be reached by anyone. The floor now follows the earliest start a driver actually gave; a driver
       who gave none still starts no earlier than 8:00, because their availableStart is 8:00. */
    assumptions: { ...a, dayEarliestStartMin: Math.min(a.dayEarliestStartMin,
      ...optDrivers.map((d) => d.availableStart).filter((m) => Number.isFinite(m))) },
    weights: weightsFromAssumptions(a),
    /* OWNER OUT BY (SAT-CREW). Priced only while HSF is looking for a plan that serves everyone; on a
       short day (SHORTFALL) who is served comes first and the deadline is reported, never traded for a
       customer. */
    ownerOutByMin: ownerOutBy ? hhmmToMinutes(ownerOutBy, null) : null,
    ownerOutPenalize: !!(ownerOutBy && hhmmToMinutes(ownerOutBy, null) !== null && objectiveMode === OBJECTIVE.SERVE_ALL)
  };
}

/* A SELECTED DRIVER GETS WORK, OR A NAMED REASON (SAT-CREW, 2026-09-29).
 *
 * The search already prices a selected driver left home (evaluate.ts OWNER_IDLE_PENALTY). This is the
 * belt to that brace, run once on the solver's answer: for each selected driver still without work, every
 * delivery that can move (not pinned elsewhere, not on a wholesale-locked load, not the only delivery of
 * another selected driver) is tried as his own load, and the cheapest one that keeps every promise, truck
 * and hour is applied. If none does, he stays home and the reason is the one the attempts ran into —
 * never a silent collapse to the smaller crew. */
const IDLE_REASON_WORDS = {
  NO_DELIVERIES_LEFT: 'there are fewer deliveries than selected drivers',
  PINNED_ELSEWHERE: 'every delivery is pinned to another driver',
  TRUCK_TOO_SMALL: 'his truck is smaller than every delivery',
  CUSTOMER_WINDOW: 'every delivery he could take would miss a customer’s promised time',
  DRIVER_AVAILABILITY: 'every delivery he could take runs past his hours or another driver’s',
  TRUCK_CAPACITY: 'every delivery he could take overloads a truck',
  BARN_LOADING: 'every delivery he could take breaks a loading point’s limits',
  NOT_FEASIBLE: 'no delivery he could take keeps every promise'
};
const VIOLATION_REASON = { HARD_WINDOW: 'CUSTOMER_WINDOW', DRIVER_END: 'DRIVER_AVAILABILITY', MAX_HOURS: 'DRIVER_AVAILABILITY',
  CAPACITY: 'TRUCK_CAPACITY', COUNT_TARGET: 'TRUCK_CAPACITY', STAGING_SUPPLY: 'BARN_LOADING', STAGING_DRIVER: 'BARN_LOADING',
  SUPPLIER_MISUSE: 'BARN_LOADING' };
export function ensureOwnerCrew(solution, input) {
  const idle = [], moved = [];
  let sol = solution;
  const hasWork = (s, d) => (s.driverLoads[d] || []).some((l) => l.stops.length > 0);
  const required = input.drivers.map((dr, d) => (dr.ownerRequired ? d : -1)).filter((d) => d >= 0);
  for (const d of required) {
    if (hasWork(sol, d)) continue;
    const driver = input.drivers[d];
    const home = input.homeBaseId;
    let best = null, bestScore = Infinity, attempts = 0, pinned = 0, tooBig = 0, lastSelected = 0;
    const kinds = new Map(); let sample = null;
    const tryMove = (build) => {
      const trial = build();
      if (!trial) return;
      repairFinalLoads(trial, input);
      pruneEmptyLoads(trial);
      const e = evaluate(trial, input, false);
      attempts++;
      if (e.feasible) {
        if (e.score < bestScore) { bestScore = e.score; best = trial; }
      } else {
        for (const v of e.violations || []) {
          const k = VIOLATION_REASON[v.kind] || 'NOT_FEASIBLE';
          kinds.set(k, (kinds.get(k) || 0) + 1);
          if (!sample) sample = v.detail || null;
        }
      }
    };
    input.drivers.forEach((_, d2) => {
      if (d2 === d) return;
      const loads = sol.driverLoads[d2] || [];
      const stopsOf = loads.reduce((n, l) => n + l.stops.length, 0);
      loads.forEach((load, li) => {
        load.stops.forEach((stopIndex, pos) => {
          if (load.locked || load.lockedStops.includes(stopIndex)) { pinned++; return; }
          if (input.stops[stopIndex].juniorEquivalent > driver.capacityJuniors + 1e-9) { tooBig++; return; }
          /* Taking another selected driver's only delivery just moves the empty seat. */
          if (input.drivers[d2].ownerRequired && stopsOf <= 1) { lastSelected++; return; }
          tryMove(() => {
            const t = cloneSolution(sol);
            t.driverLoads[d2][li].stops.splice(pos, 1);
            t.driverLoads[d].push({ loadPointId: home, stops: [stopIndex], lockedStops: [], locked: false });
            return t;
          });
        });
      });
    });
    for (const stopIndex of sol.unassigned || []) {
      if (input.stops[stopIndex].juniorEquivalent > driver.capacityJuniors + 1e-9) { tooBig++; continue; }
      tryMove(() => {
        const t = cloneSolution(sol);
        t.unassigned = t.unassigned.filter((x) => x !== stopIndex);
        t.driverLoads[d].push({ loadPointId: home, stops: [stopIndex], lockedStops: [], locked: false });
        return t;
      });
    }
    if (best) {
      const got = (best.driverLoads[d] || []).flatMap((l) => l.stops).map((i) => input.stops[i].orderId);
      moved.push({ driver_id: driver.driverId, order_ids: got });
      sol = best;
      continue;
    }
    let reason;
    if (!attempts && lastSelected && !pinned && !tooBig) reason = 'NO_DELIVERIES_LEFT';
    else if (!attempts && pinned && !tooBig) reason = 'PINNED_ELSEWHERE';
    else if (!attempts && tooBig) reason = 'TRUCK_TOO_SMALL';
    else if (!attempts) reason = 'NO_DELIVERIES_LEFT';
    else reason = [...kinds.entries()].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))[0]?.[0] || 'NOT_FEASIBLE';
    idle.push({ driver_id: driver.driverId, driver_name: driver.driverName, reason,
      says: String(driver.driverName || 'This driver') + ' has no work: ' + IDLE_REASON_WORDS[reason] +
        (sample && attempts ? ' (' + String(sample).replace(/[.\s]+$/, '') + ')' : '') + '.',
      tried: attempts });
  }
  return { solution: sol, idle, moved, changed: sol !== solution };
}

function windowMinutes(w) {
  const key = String(w || '').toUpperCase();
  if (key === 'MORNING') return { start: 8 * 60, end: 12 * 60 };
  if (key === 'AFTERNOON') return { start: 12 * 60, end: 17 * 60 };
  return null;
}

/* How far an ask may stretch a flexible all-day window, either side (owner default 11/7: outside it is an ask, never
   silent; this keeps the ask a reasonable one). */
export const FLEX_STRETCH_MINUTES = 60;

/* A FLEXIBLE CLOCK WINDOW (the website's 8-6, or a flexible ask with clock times): arriving outside it is an ASK,
   priced (evaluate.ts flexPenalty) and listed on the plan (plan.asks). A word ("evening", "morning") is not one:
   that is a soft preference (softWindowOf). */
export function flexWindowOf(text) {
  const c = parseCommitment(text);
  if (!c || c.kind === 'NONE' || c.kind === 'UNKNOWN' || c.kind === 'PREFERENCE' || c.floor) return null;
  const start = Number.isFinite(c.earliestMinutes) ? c.earliestMinutes : null;
  const end = Number.isFinite(c.deadlineMinutes) ? c.deadlineMinutes : null;
  if (start === null && end === null) return null;
  return { start, end };
}

/* A FLEXIBLE ask as a soft window (no-idle-1): "evening", "after 4", "5-6:30 if possible". Its outer bounds, scored
   softly; never a reason the day cannot go. Nothing readable = no preference. An evening-type word's soft part is
   the evening proper (5-8 PM); its 4 PM floor is hard (time_commitment). */
export function softWindowOf(text) {
  const c = parseCommitment(text);
  if (!c || c.kind === 'NONE' || c.kind === 'UNKNOWN') return null;
  if (c.floor) return { start: 17 * 60, end: 20 * 60 };
  const start = c.earliestMinutes === null || c.earliestMinutes === undefined ? null : c.earliestMinutes;
  const end = c.deadlineMinutes === null || c.deadlineMinutes === undefined ? null : c.deadlineMinutes;
  if (start === null && end === null) return null;
  return { start, end };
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

/* ONE WORKER PER ORDER, FOR A SPLIT ORDER (order-split-trips-1).
 *
 * The solver places each portion of a split order wherever it is cheapest, which on a day with two
 * drivers could be one trip on each truck. That is two workers on one order, which the owner ruled out
 * (10/14). So: if a split order's portions landed on more than one driver, the day is solved once
 * more with every portion pinned to the driver already carrying most of it. Whatever still does not
 * hold together — portions on two drivers, or some placed and some not — is taken off the day as a
 * whole and reported unassigned. Never half an order, never two drivers. */
export function keepVisitsTogether(solution, input, opts = {}) {
  const groups = input.visitGroups || {};
  const parents = Object.keys(groups);
  if (!parents.length) return { changed: false, solution, input };
  const indexOf = new Map(input.stops.map((s, i) => [s.orderId, i]));
  const where = (sol) => {
    const at = new Map();
    (sol.driverLoads || []).forEach((loads, d) => (loads || []).forEach((l) => (l.stops || []).forEach((si) => at.set(si, d))));
    return at;
  };
  const broken = (sol) => {
    const at = where(sol);
    const out = [];
    for (const p of parents) {
      const idx = groups[p].map((id) => indexOf.get(id)).filter((i) => i !== undefined);
      const drivers = new Set(idx.filter((i) => at.has(i)).map((i) => at.get(i)));
      const placed = idx.filter((i) => at.has(i)).length;
      if (drivers.size > 1 || (placed > 0 && placed < idx.length)) out.push({ parent: p, idx, at });
    }
    return out;
  };
  let bad = broken(solution);
  if (!bad.length) return { changed: false, solution, input };

  let curInput = input, curSol = solution;
  const pins = [];
  for (const b of bad) {
    const weight = new Map();
    for (const i of b.idx) if (b.at.has(i)) {
      const d = b.at.get(i);
      weight.set(d, (weight.get(d) || 0) + (Number(input.stops[i].juniorEquivalent) || 0));
    }
    const best = [...weight.entries()].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0];
    if (!best) continue;
    const driverId = input.drivers[best[0]].driverId;
    for (const id of groups[b.parent]) pins.push({ orderId: id, driverId });
  }
  if (pins.length) {
    curInput = { ...input, driverPins: [...(input.driverPins || []), ...pins] };
    const again = solveOnce(curInput, {
      seed: opts.seed !== undefined ? opts.seed : curInput.assumptions.optimizerSeed,
      restarts: opts.restarts, maxPasses: opts.maxPasses, meter: opts.meter });
    curSol = again.solution;
    bad = broken(curSol);
  }
  if (bad.length) {
    curSol = cloneSolution(curSol);
    const drop = new Set(bad.flatMap((b) => b.idx));
    for (const loads of curSol.driverLoads || []) for (const l of loads || []) {
      l.stops = (l.stops || []).filter((si) => !drop.has(si));
      l.lockedStops = (l.lockedStops || []).filter((si) => !drop.has(si));
    }
    curSol.unassigned = [...new Set([...(curSol.unassigned || []), ...drop])];
    repairFinalLoads(curSol, curInput);
    pruneEmptyLoads(curSol);
  }
  return { changed: true, solution: curSol, input: curInput };
}

/* EVERY PART OF AN OPERATOR SPLIT ON THE DRIVER HE NAMED, OR ON NOBODY (split-order-1).
 *
 * Each part is pinned to its driver, and the solver keeps a pin whenever that driver is on the day. A driver who is
 * not (he said no, his truck has no size) has no pin the solver can hold, so his part could land on whoever is
 * cheapest, which would be HSF inventing a split the owner never made. That part is taken off the day and reported,
 * the other parts stay where they are, and approval then refuses the half-placed order by name. No second solve. */
export function keepPartsOnTheirDrivers(solution, input) {
  const groups = input.splitGroups || {};
  const parents = Object.keys(groups);
  if (!parents.length) return { changed: false, solution, stray: [] };
  const want = new Map();
  input.stops.forEach((st, i) => { if (st && st.splitPart) want.set(i, st.splitDriverId); });
  const stray = new Set();
  (solution.driverLoads || []).forEach((loads, d) => {
    const dr = input.drivers[d] || {};
    for (const l of loads || []) for (const si of (l.stops || [])) {
      if (!want.has(si)) continue;
      const w = want.get(si);
      if (dr.driverId !== w && dr.partOf !== w) stray.add(si);
    }
  });
  if (!stray.size) return { changed: false, solution, stray: [] };
  const sol = cloneSolution(solution);
  for (const loads of sol.driverLoads || []) for (const l of loads || []) {
    l.stops = (l.stops || []).filter((si) => !stray.has(si));
    l.lockedStops = (l.lockedStops || []).filter((si) => !stray.has(si));
  }
  sol.unassigned = [...new Set([...(sol.unassigned || []), ...stray])];
  repairFinalLoads(sol, input);
  pruneEmptyLoads(sol);
  return { changed: true, solution: sol, stray: [...stray] };
}

/* ONE DAY IS SOLVED ONCE PER REQUEST (planner-speed-2, 2026-10-17).
 *
 * A plan request asks the solver the same question more than once: the referral pass plans the day
 * with no pins, and planWithPins then plans that identical day again; the crew comparison and the
 * send check do the same. Each repeat cost a full solve (about 2.5 s on a 60-delivery day), for an
 * answer that cannot differ, because solve() is a pure function of its input — no clock, no random
 * number it does not seed itself.
 *
 * So the answer is remembered against EVERYTHING the solver reads: the whole OptInput as JSON, the
 * travel matrix fingerprinted by every minute and mile it answers at each of its traffic buckets (a
 * matrix whose numbers changed is a different day), and the seed, restarts, passes and budget.
 * Anything else that carries a function is not remembered at all. A hit hands back a copy and
 * re-scores it, so no caller can reach into another caller's plan.
 *
 * AND ONCE PER ISOLATE, NOT ONLY PER REQUEST (plan-cpu-1, 2026-10-23). The memo used to be held per
 * matrix OBJECT, and every request builds its own matrix object, so every open of the Operator's plan
 * re-solved a day nobody had touched: on production's 10/25 that was ~30 s of CPU per open. The key
 * already carries the matrix's numbers, so it is held by key alone, in a small most-recently-used
 * table: a Worker isolate that is asked about the same unchanged day again answers from it. Exactly
 * the same plan either way (same key, pure function); an isolate that is new simply solves once. */
const SOLVE_MEMO_ENTRIES = 24;
const ANSWERS_PER_DAY = 4;
const solveMemo = new Map();
/** Tests only: forget every remembered solve. */
export function clearSolveMemo() { solveMemo.clear(); }

function matrixFingerprint(matrix, size) {
  const times = Array.isArray(matrix.buckets) && matrix.buckets.length ? matrix.buckets : [8 * 60];
  const parts = [String(matrix.providerName), String(matrix.basis), String(matrix.trafficAware), size];
  for (const t of times) {
    for (let i = 0; i < size; i++) for (let j = 0; j < size; j++) parts.push(matrix.minutes(i, j, t));
  }
  for (let i = 0; i < size; i++) for (let j = 0; j < size; j++) parts.push(matrix.miles(i, j));
  return parts.join(',');
}

/* ONE PLAN REQUEST, ONE SEARCH BUDGET (plan-cpu-1, 2026-10-23).
 *
 * solve() bounds ONE solve (searchBudget, a count of days scored). A plan request runs several: HSF's
 * own suggestion and the owner's pinned plan, a retry before a refusal, the shortfall pair on a day
 * that does not fit, the crew comparison. Each could spend a whole solve's budget, so nothing bounded
 * the request, and a Pages Function is killed at 30 s of CPU (production runs this code several times
 * slower than a laptop). A meter is created per request and handed to every solve in it. A solve that
 * cannot outspend what the request has left (its own budget is smaller) is run exactly as before; one
 * that could is told to start no new restart once the request's budget is spent (`restartCap`), and it
 * is always allowed at least MIN_SOLVE_UNITS, so the owner's pinned plan is never starved by the
 * suggestion before it. Restart 0 always runs and no search is cut mid-walk, so a capped solve is the
 * same search with fewer restarts. A COUNT in the solver's own work units (one scored day costs
 * searchUnitCost), never a clock: the same request on the same day gives the same plan every time.
 *
 * Sized above the days HSF plans today, so their plans are the plans they always were: production's
 * 10/25 (13 deliveries, 3 drivers, real roads) spends ~9M units across its two solves, a 14-delivery
 * day ~10.5M. A 20-delivery 4-driver day (~28M uncapped) gets fewer restarts on its second solve, and a
 * request that would spend more (a short day's four solves, a retry) runs its later solves with fewer
 * restarts instead of dying: on production's copy, 10/25 with a 14th order went from ~13 s of laptop CPU
 * (about 80 s on a Worker, so it always died) to ~3.5 s. */
export const REQUEST_SEARCH_UNITS = 16_000_000;
export const MIN_SOLVE_UNITS = 3_000_000;
export function searchMeter(units = REQUEST_SEARCH_UNITS) {
  return { remaining: units, spent: 0, saved: 0, solves: 0, memo_hits: 0, capped_solves: 0 };
}

export function solveOnce(input, solveOpts) {
  const { meter, ...opts } = solveOpts || {};
  /* What this solve may spend: no cap when its own budget fits in what the request has left (then it can
     never be the request's budget that stops it). */
  let unit = 0;
  if (meter && opts.budget === undefined && opts.restartCap === undefined &&
      input && Array.isArray(input.stops) && Array.isArray(input.drivers)) {
    unit = searchUnitCost(input);
    const left = Math.floor(Math.max(meter.remaining, MIN_SOLVE_UNITS) / unit);
    if (left < searchBudget(input)) opts.restartCap = left;
  }
  const before = evaluationCount();
  /* A memo hit is charged what the solve it remembers spent. So what a request has left after each solve, and
     therefore every later solve's cap and plan, is the same whether or not the isolate remembered anything:
     the same request on the same day gives the same plan, warm or cold. `units` is reported as spent too, so
     a hit shows as work saved, not work that was never needed. */
  const charge = (hit, result, evals) => {
    if (!meter) return;
    meter.solves++;
    if (result && result.capStoppedAt !== null && result.capStoppedAt !== undefined) meter.capped_solves++;
    const units = evals * (unit || searchUnitCost(input));
    if (hit) { meter.memo_hits++; meter.saved = (meter.saved || 0) + units; }
    else meter.spent += units;
    meter.remaining -= units;
  };
  const matrix = input && input.matrix;
  if (!matrix || typeof matrix !== 'object' || typeof matrix.minutes !== 'function') {
    const r = solve(input, opts); charge(false, r, evaluationCount() - before); return r;
  }
  let key;
  try {
    const size = Math.max(Number(matrix.size) || 0,
      1 + (input.stops || []).reduce((m, s) => Math.max(m, Number(s.pointIndex) || 0), 0),
      1 + (input.loadPoints || []).reduce((m, p) => Math.max(m, Number(p.pointIndex) || 0), 0));
    /* The restart cap is NOT in the key: an answer is reused for any cap that would have run the same
       restarts (see fitsCap), so a day asked again by a request with more or less budget left still hits. */
    key = JSON.stringify([opts.seed, opts.restarts, opts.maxPasses, opts.budget]) + '|' +
      JSON.stringify(input, (k, v) => {
        if (k === 'matrix') return undefined;
        if (typeof v === 'function') throw new Error('unkeyable');
        /* JSON would write Infinity and NaN as null and a Map or Set as {}: two different days. */
        if (typeof v === 'number' && !Number.isFinite(v)) return 'n:' + String(v);
        if (v instanceof Map) return { m: [...v.entries()] };
        if (v instanceof Set) return { s: [...v.values()] };
        return v;
      }) + '|' + matrixFingerprint(matrix, size);
  } catch {
    const r = solve(input, opts); charge(false, r, evaluationCount() - before); return r;
  }
  /* A remembered solve ran restarts while their start count was under its cap. Another cap runs exactly the
     same restarts, so gives exactly the same plan, when it is above where the last one began and (if a cap
     stopped that solve) no higher than where it stopped. No cap is an infinite one. */
  const cap = opts.restartCap === undefined ? Infinity : opts.restartCap;
  const fitsCap = (h) => h.lastRestartAt < cap &&
    (h.capStoppedAt === null || h.capStoppedAt === undefined ? true : cap <= h.capStoppedAt);
  /* One day can be asked under different caps in one request (HSF's suggestion early, the shortfall suggestion
     late, on the same input), so a key keeps an answer per cap window rather than the last one only. */
  const answers = solveMemo.get(key) || [];
  const hit = answers.find(fitsCap);
  if (hit) {
    /* Most recently used goes to the back, so the oldest is the one let go. */
    solveMemo.delete(key); solveMemo.set(key, answers);
    charge(true, hit, hit.evals);
    const solution = cloneSolution(hit.solution);
    return { solution, evaluation: evaluate(solution, input, true), fromRestart: hit.fromRestart,
      lastRestartAt: hit.lastRestartAt, capStoppedAt: hit.capStoppedAt };
  }
  const result = solve(input, opts);
  const evals = evaluationCount() - before;
  charge(false, result, evals);
  solveMemo.delete(key);
  solveMemo.set(key, [...answers, { solution: cloneSolution(result.solution), fromRestart: result.fromRestart,
    lastRestartAt: result.lastRestartAt ?? 0, capStoppedAt: result.capStoppedAt ?? null, evals }].slice(-ANSWERS_PER_DAY));
  while (solveMemo.size > SOLVE_MEMO_ENTRIES) solveMemo.delete(solveMemo.keys().next().value);
  return result;
}

/* THE SECOND SHIFT OF A TWO-WINDOW DAY (schedule-calendar-1). Its planner id is `<driver>#p2`; it never leaves
   recommendPlan under that id. */
export const PART_TWO_SUFFIX = '#p2';
const hhmmMin = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
export function secondShiftOf(av, d, a) {
  if (!av || !d || String(av.response || '') !== 'YES') return null;
  const s = hhmmMin(av.second_start), e = hhmmMin(av.second_end);
  if (s === null || !d.availableEndIsHard || !Number.isFinite(d.availableEnd) || s < d.availableEnd) return null;
  if (e !== null && e <= s) return null;
  const latest = a && Number.isFinite(a.dayLatestReturnMin) ? a.dayLatestReturnMin : 19 * 60;
  return { ...d, driverId: d.driverId + PART_TWO_SUFFIX, partOf: d.driverId, part: 2,
    availableStart: s, availableEnd: e !== null ? e : Math.max(latest, s), availableEndIsHard: e !== null, ownerRequired: false,
    /* His afternoon load is his own, at the barn when he gets back: never part of the pooled morning loading. */
    soloFirstLoad: true };
}

/* ONE DRIVER, TWO PARTS: the second shift's assignment folded into the first (or standing alone, under the
   driver's own id, when the first part has nothing). Loads and stops continue the first part's numbering; the
   second part's first load is a return to the barn after the break, and says until when. Paid minutes are the two
   parts' own, so the gap is never paid time. */
export function foldParts(assignments) {
  const twos = assignments.filter((x) => x.part_of);
  if (!twos.length) return assignments;
  const out = assignments.filter((x) => !x.part_of);
  for (const p2 of twos) {
    const id = p2.part_of;
    const i = out.findIndex((x) => x.driver_id === id);
    const clean = { ...p2, driver_id: id };
    delete clean.part_of; delete clean.part;
    if (i === -1) {
      out.push({ ...clean, parts: [{ part: 2, starts_at_barn: p2.starts_at_barn, finishes: p2.finishes, paid_minutes: p2.paid_minutes,
        first_stop: 1, stops: (p2.stops || []).length }],
        stops: (p2.stops || []).map((st) => ({ ...st, part: 2 })),
        load_segments: (p2.load_segments || []).map((sg) => ({ ...sg, part: 2 })) });
      continue;
    }
    const p1 = out[i];
    const n1 = (p1.load_segments || []).length || Math.max(0, ...(p1.stops || []).map((st) => Number(st.load_index) || 1));
    const k1 = (p1.stops || []).length;
    const stops2 = (p2.stops || []).map((st, j) => ({ ...st, part: 2, load_index: (Number(st.load_index) || 1) + n1, stop_sequence: k1 + j + 1 }));
    const segs2 = (p2.load_segments || []).map((sg, j) => ({ ...sg, part: 2, segment: (Number(sg.segment) || j + 1) + n1,
      label: 'LOAD ' + ((Number(sg.segment) || j + 1) + n1), is_reload: true, starts_at: j === 0 ? 'BARN RELOAD' : sg.starts_at,
      ...(j === 0 ? { break_from: p1.finishes || null, break_until: p2.starts_at_barn || sg.loading_starts || null } : {}) }));
    const sum = (k) => (Number.isFinite(p1[k]) || Number.isFinite(p2[k])) ? (Number(p1[k]) || 0) + (Number(p2[k]) || 0) : null;
    out[i] = {
      ...p1,
      loads: (p1.loads || 0) + (p2.loads || 0),
      reloads: Math.max(0, (p1.loads || 0) + (p2.loads || 0) - 1),
      finishes: p2.finishes || p1.finishes,
      paid_minutes: sum('paid_minutes'),
      waiting_minutes: sum('waiting_minutes'),
      load_segments: [...(p1.load_segments || []).map((sg) => ({ ...sg, part: 1 })), ...segs2],
      barn_events: [...(p1.barn_events || []), ...(p2.barn_events || []).map((e) => ({ ...e, load_index: (Number(e.load_index) || 1) + n1 }))],
      total_junior_equivalents: round3((Number(p1.total_junior_equivalents) || 0) + (Number(p2.total_junior_equivalents) || 0)),
      stops: [...(p1.stops || []).map((st) => ({ ...st, part: 1 })), ...stops2],
      parts: [
        { part: 1, starts_at_barn: p1.starts_at_barn, finishes: p1.finishes, paid_minutes: p1.paid_minutes, first_stop: 1, stops: k1 },
        { part: 2, starts_at_barn: p2.starts_at_barn, finishes: p2.finishes, paid_minutes: p2.paid_minutes, first_stop: k1 + 1, stops: stops2.length }
      ]
    };
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Run the engine and translate the solution back into HSF terms.
   --------------------------------------------------------------------------- */
export function recommendPlan(input, opts = {}) {
  const result = solveOnce(input, {
    seed: opts.seed !== undefined ? opts.seed : input.assumptions.optimizerSeed,
    /* Left undefined on purpose: solve() sizes the restart budget to the day,
       treating assumptions.optimizerRestarts as the floor. Pinning it here
       would hold every day to the small-day number. */
    restarts: opts.restarts,
    maxPasses: opts.maxPasses,
    meter: opts.meter
  });
  let solution = result.solution;
  let evaluation = result.evaluation || evaluate(solution, input, true);
  /* NOBODY STAYS HOME WHILE A CUSTOMER IS LEFT OUT (planner-fit-1, production Sun 2026-10-25).
   *
   * "HSF decides the crew" (crew intent DEFAULT) is the cheapest plan, and the cheapest plan may leave a
   * committed driver home. That is right when everybody is served and wrong when somebody is not: on Sunday
   * DEFAULT used three of the four drivers who said YES while customers were left UNASSIGNED. So when this
   * plan leaves a customer out and a committed driver has no work, the day is solved once more with every
   * committed driver selected (the same pricing USE ALL COMMITTED uses), and that plan is kept when it leaves
   * FEWER customers out — judged on this day's own objective, never the selection's price. So DEFAULT now
   * means "the fewest drivers that serve everybody who can be served". A day that serves everybody never
   * comes here. One more solve, on the request's own search budget (the meter). */
  let crewRetry = null;
  if ((solution.unassigned || []).length && !opts.noCrewRetry) {
    const worked = (sol, d) => ((sol.driverLoads || [])[d] || []).some((l) => (l.stops || []).length > 0);
    const idle = input.drivers.filter((d, i) => !d.partOf && !d.ownerRequired && !worked(solution, i));
    if (idle.length) {
      const allIn = { ...input, drivers: input.drivers.map((d) => (d.partOf ? d : { ...d, ownerRequired: true })) };
      const alt = solveOnce(allIn, {
        seed: opts.seed !== undefined ? opts.seed : input.assumptions.optimizerSeed,
        restarts: opts.restarts, maxPasses: opts.maxPasses, meter: opts.meter });
      const given = ensureOwnerCrew(alt.solution, allIn).solution;
      const altEval = evaluate(given, input, true);
      const before = (solution.unassigned || []).length, after = (given.unassigned || []).length;
      /* JUDGED BY WHAT IS LEFT OUT, IN MONEY (logistics-next-1): each customer left out costs their own
         deferPenalty (promise band + what they pay), so "fewer left out" was right on a plain day and wrong when
         the all-in plan serves one more $39 Freshman by leaving out a $330 Junior. Kept when it leaves less
         value out; on a tie of value, when it leaves fewer customers out (the old rule). */
      const outBefore = Number(evaluation.unassignedPenalty) || 0, outAfter = Number(altEval.unassignedPenalty) || 0;
      crewRetry = { tried: true, idle_driver_ids: idle.map((d) => d.driverId), left_out_before: before,
        left_out_after: after, kept: false };
      if (altEval.feasible !== false && (outAfter < outBefore - 1e-6 || (Math.abs(outAfter - outBefore) <= 1e-6 && after < before))) {
        solution = given; evaluation = altEval; crewRetry.kept = true;
      }
    }
  }
  /* SAT-CREW: a driver the owner selected is used when any feasible plan can use him, or named. */
  const crew = input.drivers.some((d) => d.ownerRequired)
    ? ensureOwnerCrew(solution, input) : { solution, idle: [], moved: [], changed: false };
  if (crew.changed) { solution = crew.solution; evaluation = evaluate(solution, input, true); }
  /* ONE WORKER PER ORDER (owner 10/14; order-split-trips-1). A split order's portions all go to one
     driver, or none of them go. */
  {
    const kept = keepVisitsTogether(solution, input, opts);
    if (kept.changed) {
      input = kept.input;
      solution = kept.solution;
      evaluation = evaluate(solution, input, true);
    }
  }

  /* A SECOND OPINION FOR A TWO-WINDOW DAY (schedule-calendar-1). The search moves one stop at a time, so it can
     miss the plan where a morning customer moves into the first part to make room for a promised afternoon one in
     the second (measured: 3 of 4 delivered instead of 4 of 4). When a day with a second part leaves a customer out
     whose promise only a second part's window can keep, the day is solved once more with that customer on that
     part, and the better of the two plans (fewer left out, then the lower cost) is kept. Never runs on a day with no
     second window. */
  if (input.drivers.some((d) => d.partOf) && (solution.unassigned || []).length) {
    const overlaps = (iv, d) => iv.start < d.availableEnd && iv.end > d.availableStart;
    const pins = [];
    /* The customers left out, and the promised ones the second parts already carry: both are held on a second part
       whose window alone keeps their promise, so the search has to find room for the rest elsewhere. */
    const onPart = [];
    (solution.driverLoads || []).forEach((loads, di) => {
      if (!input.drivers[di] || !input.drivers[di].partOf) return;
      for (const l of loads || []) for (const si of (l.stops || [])) onPart.push(si);
    });
    const partOfStop = new Map();
    (solution.driverLoads || []).forEach((loads, di) => {
      const dv = input.drivers[di];
      if (!dv || !dv.partOf) return;
      for (const l of loads || []) for (const si of (l.stops || [])) partOfStop.set(si, dv);
    });
    for (const si of [...solution.unassigned, ...onPart]) {
      const st = input.stops[si];
      const ivs = st && (st.hardIntervals || (Number.isFinite(st.hardStart) && Number.isFinite(st.hardEnd) ? [{ start: st.hardStart, end: st.hardEnd }] : null));
      /* A customer with no promise on a second part is offered to the first part instead, so the afternoon is
         left for the promises only it can keep. */
      if ((!ivs || !ivs.length) && partOfStop.has(si)) { pins.push({ orderId: st.orderId, driverId: partOfStop.get(si).partOf }); continue; }
      if (!ivs || !ivs.length) continue;
      const part = input.drivers.find((d) => d.partOf && ivs.some((iv) => overlaps(iv, d)) &&
        !ivs.some((iv) => overlaps(iv, input.drivers.find((x) => x.driverId === d.partOf) || { availableStart: 0, availableEnd: 0 })));
      if (part) pins.push({ orderId: st.orderId, driverId: part.driverId });
    }
    if (pins.length) {
      const altInput = { ...input, driverPins: [...(input.driverPins || []), ...pins] };
      const alt = solveOnce(altInput, { seed: opts.seed !== undefined ? opts.seed : input.assumptions.optimizerSeed,
        restarts: opts.restarts, maxPasses: opts.maxPasses, meter: opts.meter });
      const altEval = alt.evaluation || evaluate(alt.solution, altInput, true);
      const left = (sol) => (sol.unassigned || []).length;
      if (altEval && altEval.feasible !== false && (left(alt.solution) < left(solution) ||
          (left(alt.solution) === left(solution) && Number(altEval.score) < Number(evaluation.score)))) {
        solution = alt.solution; evaluation = altEval; input = altInput;
      }
    }
  }

  /* split-order-1: a part the Operator gave a driver stays with that driver, or is left out (after every re-solve). */
  {
    const held = keepPartsOnTheirDrivers(solution, input);
    if (held.changed) { solution = held.solution; evaluation = evaluate(solution, input, true); }
  }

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
          order_id: s.parentOrderId || s.orderId,
          /* A PORTION OF A SPLIT ORDER (order-split-trips-1): which wood, and later which trip. The
             planner id is kept so this stop's own times are found below. */
          ...(s.parentOrderId ? {
            visit_id: s.orderId,
            visit: { key: s.visitKey, count: s.visitCount, je: round3(s.juniorEquivalent),
                     ...(s.splitPart ? { split: true } : {}),
                     pieces: s.pieces === undefined ? null : s.pieces,
                     items: (s.visitItems || []).map((it) => ({ package: it.package,
                       quantity: it.quantity, custom_pieces: it.custom_pieces ?? null })),
                     order_label: s.parentPackageLabel || null }
          } : {}),
          customer_name: s.customerName,
          package_label: s.packageLabel,
          /* 5.0H.80: what physically goes on the truck for this stop. */
          pieces: s.pieces === undefined ? null : s.pieces,
          physical_label: s.physicalLabel || s.packageLabel,
          junior_equivalent: round3(s.juniorEquivalent),
          service_minutes: s.serviceMinutes,
          committed: !!s.isCommitted,
          /* WHAT THE CUSTOMER ACTUALLY SAID (5.0H.48).
           *
           * `committed` is a boolean, and the Operator screen rendered it as
           * the words "time commitment" — which tells Harlan that a promise
           * exists and not what it is. He then has to open the order to find
           * out whether the driver has to be there by ten or by four. The
           * promise itself travels now, and the money with it, so a route card
           * can say "8:00-10:00" and "$295" without a second lookup. */
          time_commitment: s.timeCommitmentText || '',
          /* The promise as the scheduler understood it, so a screen can show
             that the plan KEEPS it — arrival inside, finish inside — without
             re-parsing the customer's words and possibly reading them
             differently from the planner. */
          commitment_intervals: Array.isArray(s.promiseIntervals || s.hardIntervals)
            ? (s.promiseIntervals || s.hardIntervals).map((iv) => ({ start: iv.start, end: iv.end })) : null,
          /* planner-fit-1: whether that promise is kept by the arrival or by the finish (commitments.mjs). */
          commitment_measures: s.promiseMeasures || (s.hardIntervals ? MEASURES.FINISH : null),
          /* no-idle-1: the window is the customer's flexible all-day one (an ask if missed), not a hard promise. */
          commitment_flexible: !!s.promiseFlexible,
          amount_due_cents: s.amountDueCents === undefined ? null : s.amountDueCents,
          load_index: loadIndex + 1
        });
      });
    });
    if (!stops.length) return;
    stops.forEach((st, i) => { st.stop_sequence = i + 1; });
    /* Trip 1 of 2 is the one the driver reaches first; the LAST trip carries the payment. */
    numberVisits(stops.filter((st) => !(st.visit && st.visit.split)));
    for (const st of stops) {
      /* A part of an Operator split is numbered across its drivers below, once every arrival is known. */
      if (!st.visit || st.visit.split) continue;
      const words = visitWords(st.visit);
      st.visit.label = words;
      st.package_label = words + ' · ' + st.package_label;
      st.physical_label = words + ' · ' + (st.physical_label || '');
      if (!st.visit.final) st.amount_due_cents = 0;
    }

    /* WHEN EACH CUSTOMER IS DUE (5.0H.44).

       The scheduler has always computed a per-stop arrival and departure — it
       is how it decides whether a promise can be kept at all — and this
       function threw every one of them away, surfacing only the LOAD-level
       first_arrival and last_finish. So the finest timing the system could
       state about an individual customer was "somewhere in load 2".

       That is not enough to freeze a baseline, and without a baseline there is
       nothing for a live projection to be late against: a driver running an
       hour behind still showed the customer the Thursday time. Carried through
       now, per stop, in minutes from midnight — the scheduler's own unit, kept
       as an integer so nothing has to re-parse a formatted clock later. */
    const stopTimes = new Map();
    const schedForStop = (evaluation.schedules || []).find((x) => x.driverIndex === driverIndex);
    if (schedForStop) {
      for (const ld of (schedForStop.loads || [])) {
        for (const sst of (ld.stops || [])) {
          const src = input.stops[sst.stopIndex];
          if (!src) continue;
          stopTimes.set(src.orderId, {
            arrival: Math.round(sst.arrival),
            departure: Math.round(sst.departure !== undefined && sst.departure !== null
              ? sst.departure : sst.arrival + (sst.serviceMinutes || 0)),
            /* no-idle-1: how long he sits parked before this stop's window opens, and when he could be there. */
            wait: Math.max(0, Math.round(Number(sst.waitMinutes) || 0)),
            ready: Number.isFinite(sst.readyAt) ? Math.round(sst.readyAt) : null,
            told: Number.isFinite(src.toldStart) && Number.isFinite(src.toldEnd) ? { start: src.toldStart, end: src.toldEnd } : null,
            flex: Number.isFinite(src.flexStart) || Number.isFinite(src.flexEnd)
              ? { start: Number.isFinite(src.flexStart) ? src.flexStart : null, end: Number.isFinite(src.flexEnd) ? src.flexEnd : null, text: src.flexText || null } : null
          });
        }
      }
    }
    stops.forEach((st) => {
      const t = stopTimes.get(st.visit_id || st.order_id);
      st.planned_arrival_min = t ? t.arrival : null;
      st.planned_departure_min = t ? t.departure : null;
      st.planned_arrival = t ? clockFromMinutes(t.arrival) : null;
      /* IDLE BEFORE THIS STOP (no-idle-1): minutes parked for this customer's window to open, and when he could be
         there. A first fact of the plan, never a footnote. */
      st.planned_wait_min = t ? t.wait : null;
      st.ready_at_min = t && t.wait > 0 ? t.ready : null;
      /* WHAT THEY WERE TOLD, AND WHETHER THE PLAN IS OUTSIDE IT: early = an ask ("is it okay if I come a little
         earlier?"), never a promise; late = an update text. Null when no text named a window. */
      st.told_window = t && t.told ? { start_min: t.told.start, end_min: t.told.end,
        words: clockFromMinutes(t.told.start) + '\u2013' + clockFromMinutes(t.told.end) } : null;
      /* Outside a FLEXIBLE window (the website's 8-6): an ask too, never silent. */
      st.flexible_window = t && t.flex ? { start_min: t.flex.start, end_min: t.flex.end, text: t.flex.text } : null;
      st.outside_flexible = t && t.flex ? (Number.isFinite(t.flex.start) && t.arrival < t.flex.start ? { kind: 'EARLY', minutes: t.flex.start - t.arrival }
        : (Number.isFinite(t.flex.end) && t.arrival > t.flex.end ? { kind: 'LATE', minutes: t.arrival - t.flex.end } : null)) : null;
      st.early_vs_told_min = t && t.told && t.arrival < t.told.start ? t.told.start - t.arrival : null;
      st.late_vs_told_min = t && t.told && t.arrival > t.told.end ? t.arrival - t.told.end : null;
      /* DUSK OR DARK IS A QUESTION FOR THIS CUSTOMER (logistics-next-1): null when the day's light is unknown. */
      st.light = t ? lightOf(t.arrival, t.departure, input.assumptions && input.assumptions.daylight) : null;
    });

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
      /* WHICH PLACE THIS LOAD ACTUALLY HAPPENS AT (5.0H.49).

         This said BARN RELOAD for every load after the first, because there was
         only ever one place to reload. Now that the Operator can send wood
         somewhere else, the segment has to carry the point the SCHEDULER used —
         not a guess made here — or the screen and the driver's phone could name
         different street corners for the same trip. */
      const point = input.loadPoints.find((pt) => pt.id === load.loadPointId) || null;
      const atBarn = !point || point.isHomeBase;
      return {
        segment: i + 1,
        label: i === 0 ? 'LOAD 1' : 'LOAD ' + (i + 1),
        starts_at: i === 0 ? 'THE BARN' : (atBarn ? 'BARN RELOAD' : 'RELOAD'),
        load_point_id: point ? point.id : null,
        load_point_name: point ? point.name : 'The barn',
        at_home_base: atBarn,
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
        /* WHAT IS PHYSICALLY ON THIS TRUCK (5.0H.80), so the Operator card can
           lead with wood rather than with engine units. Null when no stop on
           the load has a derivable piece count: an unknown is not a zero. */
        pieces_total: segStops.some((st) => st.pieces !== null && st.pieces !== undefined)
          ? segStops.reduce((n2, st) => n2 + (Number(st.pieces) || 0), 0)
          : null,
        deliveries: segStops.length,
        orders: segStops.map((st) => ({
          order_id: st.order_id, customer_name: st.customer_name,
          package_label: st.package_label, junior_equivalent: st.junior_equivalent,
          pieces: st.pieces === undefined ? null : st.pieces,
          physical_label: st.physical_label || st.package_label
        }))
      };
    });

    /* COUNT / NO COUNT, FROM THE ONE DERIVATION (5.0H.81E). The same function
       the approval pagett calls, over the loads the solver actually built, so
       the plan the Operator reviews and the route that is approved name the
       same counted departure and the same target. */
    const barnEvents = deriveBarnEvents(
      (loads || []).filter((l) => l.stops && l.stops.length).map((l) => l.stops.map((si) => {
        const s = input.stops[si];
        return { id: s.orderId, je: s.juniorEquivalent,
          pieces: s.pieces === undefined ? null : s.pieces };
      })), cap);
    segments.forEach((sg, i) => {
      const e = barnEvents[i];
      if (!e) return;
      sg.count = e.count;
      sg.count_why = e.why;
      sg.count_target_pieces = e.count_target_pieces;
      sg.outbound_je = e.outbound_je;
    });

    assignments.push({
      ...(driver.partOf ? { part_of: driver.partOf, part: driver.part } : {}),
      barn_events: barnEvents,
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
      /* no-idle-1: the part of it parked for a customer's window (not the reload queue). */
      idle_minutes: sched && Number.isFinite(sched.idleMinutes) ? Math.round(sched.idleMinutes) : null,
      load_segments: segments,
      total_junior_equivalents: round3(
        stops.reduce((n, st) => n + Number(st.junior_equivalent || 0), 0)),
      stops
    });
  });

  /* A two-window driver's second shift becomes the second part of his one day (schedule-calendar-1). */
  {
    const folded = foldParts(assignments);
    if (folded !== assignments) { assignments.length = 0; assignments.push(...folded); }
  }

  /* AN OPERATOR SPLIT, NUMBERED ACROSS ITS DRIVERS (split-order-1): "Part 1 of 2" is the part that gets there first,
     whoever drives it. The part the Operator chose collects the whole order, or with no choice the one that arrives
     last; every other part is $0 and names who collects. */
  {
    const byParent = new Map();
    for (const a of assignments) for (const st of (a.stops || [])) {
      if (!st.visit || !st.visit.split) continue;
      if (!byParent.has(st.order_id)) byParent.set(st.order_id, []);
      byParent.get(st.order_id).push({ st, a });
    }
    for (const [parent, list] of byParent) {
      const g = (input.splitGroups || {})[parent] || {};
      numberParts(list.map((x) => x.st), g.collects);
      const payer = list.find((x) => x.st.visit.final) || null;
      const names = [...new Set(list.map((x) => x.a.driver_name).filter(Boolean))];
      for (const { st } of list) {
        const words = partWords(st.visit);
        st.visit.label = words;
        st.visit.collector_driver_id = payer ? payer.a.driver_id : null;
        st.visit.collector_name = payer ? payer.a.driver_name || null : null;
        st.visit.driver_names = names;
        st.package_label = words + ' · ' + st.package_label;
        st.physical_label = words + ' · ' + (st.physical_label || '');
        if (!st.visit.final) st.amount_due_cents = 0;
      }
    }
  }

  const unassignedSeen = new Set();
  /* WHY THEY DID NOT FIT, AND WHAT WOULD FIT THEM (logistics-next-1): asked of the final day, never changing it. */
  const whyOut = (solution.unassigned || []).length && !opts.noWhy ? whyUnplacedAll(input, solution) : new Map();
  const unassigned = (solution.unassigned || []).map((idx) => {
    const raw = input.stops[idx];
    if (!raw) return null;
    /* A split order is ONE customer left out, said once, in its whole size. */
    const parent = raw.parentOrderId || null;
    if (parent && unassignedSeen.has(parent)) return null;
    if (parent) unassignedSeen.add(parent);
    const s = parent ? { ...raw, orderId: parent, packageLabel: raw.parentPackageLabel || raw.packageLabel } : raw;
    /* Carried through so the Operator screen can say WHY this customer and not
       another, in the customer's own terms, without re-deriving the policy. */
    const j = (opts.judgements || []).find((x) => x && x.order_id === s.orderId) || null;
    /* A part of an Operator split whose driver is not on the day is out for that reason and no other (split-order-1). */
    const partDriverOut = raw.splitPart && !input.drivers.some((d) => d.driverId === raw.splitDriverId || d.partOf === raw.splitDriverId);
    const why = partDriverOut ? { code: 'SPLIT_DRIVER_NOT_DRIVING', says: 'Part of this order is split to a driver who is not ' +
      'driving this day, so that part cannot be planned.', fix: { says: 'Change the split on the order, or merge it back into one.' } }
      : (whyOut.get(raw.orderId) || whyOut.get(s.orderId) || null);
    return {
      order_id: s.orderId,
      customer_name: s.customerName,
      package_label: s.packageLabel,
      revenue_cents: j ? j.revenue_cents : null,
      tier: j ? j.tier : null,
      tier_label: j ? j.tier_label : null,
      /* The first reason is now WHY THEY DID NOT FIT and the fix (the Operator's "has no driver" card reads
         reasons[0]); the priority reasons (why HSF protects them) follow, unchanged, and stay in `priority`. */
      why_not_placed: why,
      reasons: (why ? [why.says + (why.fix ? ' ' + why.fix.says : '')] : []).concat(j ? j.reasons : []),
      priority_reasons: j ? j.reasons : []
    };
  }).filter(Boolean);

  const totalReloads = assignments.reduce((n, a) => n + a.reloads, 0);
  const paidMinutes = pickNumber(evaluation, ['paidMinutes', 'totalPaidMinutes', 'paid']);

  const basis = input.matrix.basis || 'ESTIMATED';

  /* THE SETTLED WAGE (5.0H.12, Gate 2). Drivers are paid $16/hour — that is a
     business fact the owner has stated, not a missing input. So the cost is
     computed here whenever paid minutes are known, and COST INPUT NEEDED is
     reserved for a cost input that genuinely is not available. */
  /* AND IT IS COMPUTED FROM MINUTES, NOT SCAVENGED FROM THE EVALUATION.
   *
   * This used to read pickNumber(evaluation, ['laborCents', 'laborDollars',
   * 'cost']) and store whatever came back in a field called `labor_cents`. The
   * evaluation has no `laborCents`; it has `laborDollars`, which is exactly
   * what its name says. So the DOLLAR figure was stored as CENTS and every
   * screen divided it by a hundred again: a thirteen-hour Saturday costing
   * $211.20 of driver time was shown to the Operator as $2.11.
   *
   * A hundredfold error in the one number that says what a day costs, on the
   * screen where the day is approved. The lesson is not "be careful" — it is
   * that a name-based lookup across three differently-denominated fields will
   * eventually pick the wrong one. Paid minutes and the settled rate are both
   * known here, so the figure is derived rather than looked up, and there is no
   * longer a field for it to be wrong about. */
  const LABOR_RATE_CENTS_PER_HOUR = 1600;
  const derivedLaborCents = paidMinutes === null ? null
    : Math.round((paidMinutes / 60) * LABOR_RATE_CENTS_PER_HOUR);

  const out = {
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
      labor_cents: derivedLaborCents,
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
    /* THE OWNER'S CREW AND THE OWNER'S BARN (SAT-CREW). Always present, so any plan can be compared:
       when the last load or reload finishes loading (the owner's barn work ends), which loads end after
       his deadline, who he selected, and any selected driver left home with the reason. */
    owner: {
      out_min: Number.isFinite(evaluation && evaluation.ownerOutMin) ? Math.round(evaluation.ownerOutMin) : null,
      out_at: Number.isFinite(evaluation && evaluation.ownerOutMin) ? clockFromMinutes(evaluation.ownerOutMin) : null,
      out_by_min: Number.isFinite(input.ownerOutByMin) ? input.ownerOutByMin : null,
      out_by_priced: !!input.ownerOutPenalize,
      late_loads: ((evaluation && evaluation.ownerLateLoads) || []).map((l) => {
        const dr = input.drivers[l.driverIndex] || {};
        return { driver_id: dr.partOf || dr.driverId || null, driver_name: dr.driverName || null, load_index: l.loadIndex,
          is_reload: l.loadIndex > 1, loading_starts: clockFromMinutes(l.loadStart), loading_ends: clockFromMinutes(l.loadEnd),
          loading_ends_min: Math.round(l.loadEnd), minutes_late: Math.round(l.minutesLate) };
      }),
      required: input.drivers.filter((d) => d.ownerRequired && !d.partOf).map((d) => d.driverId),
      /* planner-fit-1: every committed driver was tried because somebody was left out (see above). */
      crew_retry: crewRetry,
      idle: crew.idle,
      moved_for_crew: crew.moved
    },
    violations: (evaluation && Array.isArray(evaluation.violations))
      ? evaluation.violations.slice(0, 10).map((v) => ({
          kind: v.kind || v.type || 'VIOLATION',
          message: v.message || v.detail || '',
          order_id: v.orderId || null,
          /* Whose route it is on (planner-fit-1), so a caller never has to find a driver's name in the words. */
          driver_id: Number.isInteger(v.driverIndex) && input.drivers[v.driverIndex]
            ? (input.drivers[v.driverIndex].partOf || input.drivers[v.driverIndex].driverId) : null
        }))
      : [],
    assignments,
    unassigned,
    /* IDLE TIME IS A FIRST-CLASS PLAN FACT (no-idle-1, owner 2026-11-07): every driver's minutes parked for a
       customer's window, every wait over the warning line in words ("Conrad waits 2 h 47 min before Dan"), and the
       fixes the planner can see (ask the customer for earlier; give the stop to another driver). Asked of the final
       day, never changing it. plan.js adds the later-day orders that could fill a gap. */
    idle: opts.noIdle ? null : idleReport(input, solution, evaluation, assignments),
    /* EVERY ARRIVAL THAT NEEDS AN ASK (no-idle-1, owner default 11/7): before the window a customer was told, or
       outside their flexible all-day window. The plan may go there; the Operator (or the driver, "Ask to come
       early") asks first. Never a blocker, never silent. */
    asks: arrivalAsks(assignments),
    /* WHO TO ASK ABOUT THE DARK (logistics-next-1, owner 2026-10-31): every delivery the plan puts after sunset or
       before sunrise, with the question in the owner's words. The plan is allowed to go there (daylight is soft);
       the Operator asks these customers before the day is sent. */
    daylight: daylightAsks(assignments, input.assumptions && input.assumptions.daylight),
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
  /* The solved day itself, NOT serialized (no-idle-1): route-pins asks it why a pin was not kept. */
  Object.defineProperty(out, '_solution', { value: solution, enumerable: false });
  Object.defineProperty(out, '_input', { value: input, enumerable: false });
  return out;
}

/* One ask per arrival outside what a customer was told or their flexible window, in the Operator's words. */
export function arrivalAsks(assignments) {
  const out = [];
  const hm = (m) => clockFromMinutes(m);
  for (const a of assignments || []) {
    for (const st of a.stops || []) {
      const who = st.customer_name || 'A customer';
      const at = Number.isFinite(st.planned_arrival_min) ? hm(st.planned_arrival_min) : null;
      if (!at) continue;
      const f = st.outside_flexible, tw = st.told_window;
      if (st.late_vs_told_min > 0 && tw) {
        out.push({ order_id: st.order_id, driver_id: a.driver_id, kind: 'LATE_VS_TOLD', minutes: st.late_vs_told_min,
          says: who + ': about ' + at + ', after the ' + tw.words + ' they were told. Text them the new time first.' });
      } else if (st.early_vs_told_min > 0 && tw) {
        out.push({ order_id: st.order_id, driver_id: a.driver_id, kind: 'EARLY_VS_TOLD', minutes: st.early_vs_told_min,
          says: who + ': about ' + at + ', before the ' + tw.words + ' they were told. An ask, not a promise: the driver can tap Ask to come early.' });
      } else if (f) {
        const w = st.flexible_window;
        const words = (Number.isFinite(w.start_min) ? hm(w.start_min) : '') + '\u2013' + (Number.isFinite(w.end_min) ? hm(w.end_min) : '');
        out.push({ order_id: st.order_id, driver_id: a.driver_id, kind: f.kind === 'EARLY' ? 'EARLY_VS_FLEXIBLE' : 'LATE_VS_FLEXIBLE',
          minutes: f.minutes, says: who + ': about ' + at + ', ' + (f.kind === 'EARLY' ? 'before' : 'after') + ' their ' + words +
            ' window. Ask them before the day is sent.' });
      }
    }
  }
  return out;
}

/* The plan's daylight block: the day's sunrise and sunset, and one ask per delivery in dusk or dark. */
export function daylightAsks(assignments, day) {
  if (!day || (!Number.isFinite(day.sunset_min) && !Number.isFinite(day.sunrise_min))) return null;
  const ask = [];
  for (const a of assignments || []) {
    for (const st of a.stops || []) {
      if (st.light !== LIGHT.DUSK && st.light !== LIGHT.DARK) continue;
      if (st.visit && !st.visit.split && st.visit.index && st.visit.index > 1) continue;
      const who = st.customer_name || 'this customer';
      const at = clockFromMinutes(st.planned_arrival_min);
      const early = Number.isFinite(day.sunrise_min) && st.planned_arrival_min < day.sunrise_min;
      ask.push({ order_id: st.order_id, customer_name: st.customer_name || null, driver_id: a.driver_id,
        driver_name: a.driver_name || null, planned_arrival: at, planned_arrival_min: st.planned_arrival_min,
        planned_finish: clockFromMinutes(st.planned_departure_min), light: st.light,
        says: 'Ask ' + who + ': is it okay if we deliver ' + (early ? 'early, around ' + at + ', while it is still dark'
          : 'around ' + at + (st.light === LIGHT.DARK ? ', after dark' : ', as it gets dark')) + '?' });
    }
  }
  ask.sort((x, y) => (x.planned_arrival_min || 0) - (y.planned_arrival_min || 0));
  return { sunrise: Number.isFinite(day.sunrise_min) ? clockFromMinutes(day.sunrise_min) : null,
    sunset: Number.isFinite(day.sunset_min) ? clockFromMinutes(day.sunset_min) : null,
    dark_after: Number.isFinite(day.dark_min) ? clockFromMinutes(day.dark_min) : null,
    sunrise_min: day.sunrise_min ?? null, sunset_min: day.sunset_min ?? null, dark_min: day.dark_min ?? null,
    hard: false, ask };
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
