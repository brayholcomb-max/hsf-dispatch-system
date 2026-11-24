/* TYPE-ONLY extract from hsf-dispatch src/lib/domain/assumptions.ts (Revision 3).
   The vendored optimizer imports Assumptions with `import type` only, so no
   runtime code (and no zod dependency) is needed here. Runtime logic was NOT
   copied — see docs/LOGISTICS_INTEGRATION_V1.md. */

export type Assumptions = z.infer<typeof assumptionsSchema>;

export const DEFAULT_ASSUMPTIONS: Assumptions = {
  driverHourlyCents: 1600,
  reviewBonusCents: 500,

  presentCustomerMinutes: 5,
  cashCollectionMinutes: 3,

  barnStartupMinutes: 8,
  barnShutdownMinutes: 5,
  noReturnWrapUpMinutes: 5,

  // A Junior loaded by one person: 10 + 22 = 32 person-minutes.
  loadWorkBaseMinutes: 10,
  loadWorkPerJEMinutes: 22,
  loadingHelperEfficiency: 0.6,
  loadingMaxHelpers: 4,
  loadingBaseHelpers: 0,
  reloadHelpers: 1,

  /* HOW MANY TRUCKS CAN ACTUALLY BE LOADED AT ONCE, MIDDAY.

     Not how many hands are on a tailgate — that is reloadHelpers — but how many
     tailgates the barn can serve simultaneously. One splitter, one stack, one
     person: one truck at a time, and the second driver waits in the yard.

     Until 5.0H.28 midday reloads had no shared resource at all: three drivers
     returning within the same minute all began loading in that minute, and the
     plan quietly assumed a barn that can serve every truck at once. Later stops
     inherited departure times that could not happen, which is the kind of error
     that only shows up as a driver ringing a customer at 4:40 to say he is
     running late.

     1 is the deliberately conservative default. The real number is an
     observation nobody has made yet, so it is editable and it is not invented
     here. (HSF passes the owner's barn.load_positions: 2 by default, up to 8;
     the owner saw six fit, 2026-11-23. Since barn-six-1 it also bounds the
     PARALLEL morning, where each driver loads his own truck.) */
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

  /* SPREADING THE WORK IS NOT A BUSINESS GOAL (5.0H.48B, Part 13).
   *
   * This charged $9 an hour against any day where one driver's hours differed
   * from another's by more than an hour and a half. That is a fairness
   * objective, and the owner has settled the question: HSF is a business. It
   * does not split a Saturday across more teenagers so that everybody gets a
   * shift; it serves the customers it promised, protects the commitments, and
   * costs the least paid time doing it.
   *
   * With the penalty at zero the planner is free to answer the real question
   * per day. Two drivers with a barn reload sometimes cost less than three with
   * none, and sometimes three genuinely cost less — a third truck can remove
   * enough driving to pay for its own shift. Neither answer is hardcoded.
   * "Fewer drivers" is not a rule here any more than "spread the work" is.
   *
   * The tolerance is kept so the term can be reinstated with one number if the
   * owner ever decides a balanced day is worth paying for. What survives is
   * minimumShiftMinutes below, which is not fairness: calling a teenager out to
   * the barn for seventy minutes wastes their morning, and that is an
   * operational fact whichever way the work is divided.
   */
  fairnessSpreadToleranceHours: 1.5,
  fairnessPenaltyPerHour: 0,
  preferenceValuePerHour: {
    STRONGLY_PREFERRED: -4,
    PREFERRED: -2,
    NORMAL: 0,
    USE_LESS: 5,
  },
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

  optimizerRestarts: 10,
  optimizerLocalSearchIterations: 4000,
  optimizerSeed: 20260809,
};

/** Presentation metadata for the settings screen. */
export interface AssumptionField {
  key: keyof Assumptions;
  label: string;
  help: string;
  group:
    | "labor"
    | "service"
    | "barn"
    | "loading"
    | "arrival"
    | "travel"
    | "day"
    | "weights"
    | "friction"
    | "promises"
    | "learning"
    | "engine";
  unit?: string;
  step?: number;
  kind?: "cents" | "number";
}
