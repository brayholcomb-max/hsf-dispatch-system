/* /api/operator/plan-input — THE DAY AS THE OPTIMIZER SEES IT, WITH NOBODY'S
   NAME ON IT.
 *
 * 5.0H.76 reported the real Saturday route as "provably optimal". It was not.
 * The oracle that produced that number ran on a synthetic coordinate grid —
 * `sqrt(dx² + dy²) × 3 + 4` — and proved something real but different: that the
 * solver is exact on a representative four-stop SHAPE. Real geography is the
 * thing route optimization optimizes, so a synthetic grid cannot answer whether
 * the actual day is the best actual day.
 *
 * The exact oracle is test code and is never shipped. So the production side of
 * the check is this: the same input the planner used, reduced to indices and
 * minutes, with every name, address, phone number and coordinate removed. A
 * local diagnostic feeds it to the oracle and reports aggregates only.
 *
 * READ-ONLY, AND PII-FREE BY CONSTRUCTION rather than by filtering: nothing
 * below copies a customer field at all. Stops are positions in a matrix.
 */

import { handler, ok, badRequest, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { planDay } from '../../_lib/day-inputs.mjs';
import { businessToday } from '../../_lib/business-date.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date') || businessToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('date should look like 2026-09-12');

  const { buildFor, plan } = await planDay(db, context.env, date, {});
  const input = buildFor(undefined);
  /* THE MATRIX THE PLANNER ACTUALLY SOLVED WITH. `dayTravelMatrix` returns
     null when no road provider answered, and `buildOptInput` then builds its
     own estimator — so reading the outer one would describe a day nobody
     planned. */
  const matrix = input.matrix;

  /* THE MATRIX AS NUMBERS, AND IT IS TIME-DEPENDENT. `minutes(i, j, departAt)`
     answers differently at eight in the morning and at four in the afternoon,
     which is most of the point of using real road data. Sampling one hour and
     calling it the matrix would hand the oracle an easier day than the one the
     planner solved, so every departure bucket is returned. */
  const n = matrix && matrix.size ? matrix.size : 0;
  /* A MATRIX WITH NO BUCKETS IS NOT A MATRIX WITH NO TIMES. The real-road
     provider is not traffic-aware today, so it samples once and reports an
     EMPTY bucket list — and mapping over that produced a cube with no planes
     at all, which is how a diagnostic ends up describing a day with no roads
     in it. One bucket is the honest reading of "the same at any hour". */
  const buckets = (matrix && matrix.buckets && matrix.buckets.length)
    ? [...matrix.buckets] : [8 * 60];
  const minutes = buckets.map((depart) => {
    const plane = [];
    for (let i = 0; i < n; i++) {
      const row = [];
      for (let j = 0; j < n; j++) row.push(Math.round(matrix.minutes(i, j, depart) * 100) / 100);
      plane.push(row);
    }
    return plane;
  });
  const miles = [];
  for (let i = 0; i < n; i++) {
    const row = [];
    for (let j = 0; j < n; j++) row.push(Math.round(matrix.miles(i, j) * 100) / 100);
    miles.push(row);
  }

  return ok({
    date,
    travel: {
      size: n,
      provider: matrix && matrix.providerName,
      basis: matrix && matrix.basis,
      degraded: !!(matrix && matrix.degraded),
      traffic_aware: !!(matrix && matrix.trafficAware),
      buckets,
      minutes,
      miles
    },
    /* Positions, sizes and durations. No customer field is read. */
    stops: (input.stops || []).map((s, i) => ({
      index: i,
      point_index: s.pointIndex,
      junior_equivalent: s.juniorEquivalent,
      service_minutes: s.serviceMinutes,
      /* A promise is a pair of minute offsets, never a sentence about a
         person. */
      hard_start: s.hardStart, hard_end: s.hardEnd,
      hard_intervals: (s.hardIntervals || []).map((w) => ({ start: w.start, end: w.end })),
      committed: !!s.isCommitted,
      /* WHAT IT COSTS TO NOT SERVE THIS STOP. A number, with no story attached
         — and without it a diagnostic scores "deliver nothing" as the best
         possible day, which it is not. */
      defer_penalty: s.deferPenalty,
      extra_service_minutes: s.extraServiceMinutes || 0
    })),
    drivers: (input.drivers || []).map((d, i) => ({
      index: i,
      capacity_juniors: d.capacityJuniors,
      available_start: d.availableStart,
      available_end: d.availableEnd,
      available_end_is_hard: !!d.availableEndIsHard,
      return_to_barn_required: !!d.returnToBarnRequired
    })),
    assumptions: input.assumptions,
    weights: input.weights,
    /* THE LOAD POINTS WHOLE. Every field is structural or a number of
       minutes — an id, a matrix index, and the barn's own loading model. A
       reconstruction missing `loadMinutesPerJE` makes loading free, and a day
       where loading is free is not the day anybody planned. */
    load_points: input.loadPoints || [],
    /* What production actually chose, so a diagnostic can compare without
       asking twice. */
    production: {
      paid_minutes: plan && plan.objective && plan.objective.paid_minutes,
      drivers_used: (plan && plan.assignments || []).length,
      stops: (plan && plan.assignments || []).reduce((t, a) => t + (a.stops || []).length, 0),
      reloads: (plan && plan.assignments || []).reduce((t, a) => t + Number(a.reloads || 0), 0),
      violations: (plan && plan.violations || []).length
    }
  });
});
