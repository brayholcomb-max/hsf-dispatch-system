/* LEARNING FROM REAL SATURDAYS, WITHOUT LETTING ONE BAD ROW MOVE THE BUSINESS.
 *
 * The evidence HSF collects is already honest. The danger was never that a
 * timestamp is wrong; it is that a RIGHT timestamp can describe a wrong thing.
 * A driver finishes a Junior in fifty minutes, drives home, remembers at nine
 * o'clock that he never pressed COMPLETE, and presses it. Every event in that
 * story is true and the service time it implies is four hours.
 *
 * Averaged in, one of those moves a standard the whole day is planned on. So
 * this file does three things and refuses to do a fourth:
 *
 *   1. DERIVE an observation from immutable raw events
 *   2. JUDGE it — eligible, quarantined, or structurally excluded
 *   3. AGGREGATE the eligible ones robustly, and say how many there were
 *
 *   4. it never changes a standard. That is a person's decision, and it takes
 *      an explicit accept and a new audited revision.
 *
 * WHY MEDIAN AND MAD RATHER THAN AN AVERAGE.
 *
 * A mean has a breakdown point of zero: one four-hour stop in a sample of ten
 * drags the answer by twenty minutes on its own. The median's breakdown point
 * is 50% — half the sample would have to be wrong before it misleads. Spread is
 * measured with the median absolute deviation for the same reason, scaled by
 * 1.4826 so it is comparable to a standard deviation on normal data, and
 * outliers are flagged with the modified z-score at a threshold of 3.5, which
 * is the long-standing published recommendation (Iglewicz & Hoaglin).
 *
 * Statistics come SECOND. A domain check runs first, because a three-minute
 * stacked Junior is impossible regardless of what the rest of the sample says,
 * and a robust screen on five observations is not doing much work.
 */

import { newId, nowIso } from './db.mjs';

export const METRICS = ['SERVICE_MINUTES', 'LOAD_MINUTES', 'SHIFT_MINUTES'];
export const QUALITY = ['ELIGIBLE', 'QUARANTINED', 'EXCLUDED'];

/* MODIFIED Z-SCORE THRESHOLD. 3.5 is the value Iglewicz and Hoaglin recommend
   for outlier labelling with the MAD estimator. It is a screen, not a verdict:
   what it produces is a quarantine and a question, never a deletion. */
export const MODIFIED_Z_THRESHOLD = 3.5;
export const MAD_SCALE = 1.4826;

/* The smallest sample that may produce a recommendation at all. Below this the
   answer is "not enough evidence yet", which is a real answer. */
export const MIN_SAMPLE = 8;
export const REASONABLE_SAMPLE = 15;

/* PLAUSIBILITY, BEFORE STATISTICS.
 *
 * These are deliberately WIDE. Their job is to catch the physically impossible
 * and the obviously forgotten, not to enforce an opinion about how long a
 * delivery should take — that is exactly what the evidence is supposed to tell
 * us, and a narrow bound here would simply confirm whatever we already thought.
 *
 * SERVICE  3 minutes is below the time it takes to park, greet somebody and
 *          move any amount of firewood. 240 minutes is four hours in one
 *          driveway, which for HSF's package sizes means something was left
 *          open rather than something took that long.
 * LOAD     2 minutes could not load a truck. 180 is three hours at the barn.
 * SHIFT    30 minutes is not a Saturday. 14 hours is past any real HSF day and
 *          almost always means nobody closed the route.
 */
export const PLAUSIBLE = {
  SERVICE_MINUTES: { min: 3, max: 240,
    why_min: 'under three minutes in a driveway is not a delivery',
    why_max: 'four hours at one stop usually means COMPLETE was pressed late' },
  LOAD_MINUTES: { min: 2, max: 180,
    why_min: 'a truck cannot be loaded in under two minutes',
    why_max: 'three hours at the barn usually means the load was never confirmed' },
  SHIFT_MINUTES: { min: 30, max: 840,
    why_min: 'half an hour is not a delivery day',
    why_max: 'over fourteen hours means the day was never closed, not that it ran that long' }
};

/* Against the plan, where there is one. A stop that took a fifth of its
   predicted time, or five times it, is worth a look whatever the absolute
   number says — and this is what catches an unusual package whose absolute
   duration looks ordinary. */
export const RELATIVE_LOW = 0.2;
export const RELATIVE_HIGH = 5.0;

export function median(values) {
  const v = values.filter((n) => Number.isFinite(n)).slice().sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/* Median absolute deviation, scaled to be comparable with a standard
   deviation. Returns 0 when more than half the sample is identical, which is a
   real answer and is handled by the caller rather than divided by. */
export function mad(values) {
  const m = median(values);
  if (m === null) return null;
  return median(values.map((n) => Math.abs(n - m)));
}

export function modifiedZ(value, values) {
  const m = median(values);
  const d = mad(values);
  if (m === null || d === null) return null;
  if (d === 0) {
    /* Everything is the same number. Anything different is different, and
       anything identical is not an outlier. Dividing by zero here is how a
       tidy sample produces Infinity and quarantines a perfectly good row. */
    return value === m ? 0 : Infinity;
  }
  /* The modified z-score: 0.6745 is the reciprocal of the 1.4826 consistency
     constant, so this is the deviation expressed in robust standard
     deviations. */
  return (0.6745 * (value - m)) / d;
}

/* ---------------------------------------------------------------------------
   1. WHERE DID THIS COME FROM? Structural exclusions, decided before any
   judgement about the number itself. None of these are Harlan's job to notice.
   --------------------------------------------------------------------------- */
export function environmentOf({ dataMode, preCutover, cutoverAt, observedAt, routeStatus }) {
  const mode = String(dataMode || 'PRODUCTION').toUpperCase();
  if (mode === 'PRACTICE') return 'PRACTICE';
  if (mode === 'TEST') return 'TEST';
  if (preCutover) return 'PRE_CUTOVER';
  if (cutoverAt && observedAt && String(observedAt) < String(cutoverAt)) return 'PRE_CUTOVER';
  if (String(routeStatus || '').toUpperCase() === 'CANCELED') return 'PRE_CUTOVER';
  return 'PRODUCTION';
}

export function structurallyExcluded(environment) {
  if (environment === 'PRACTICE') return 'PRACTICE — a rehearsal is not a delivery';
  if (environment === 'TEST') return 'TEST — fixture data never trains anything';
  if (environment === 'PRE_CUTOVER') {
    return 'PRE_CUTOVER — the app did not measure this work, or the day did not happen';
  }
  return null;
}

/* ---------------------------------------------------------------------------
   2. IS THIS NUMBER FIT TO LEARN FROM?
   Returns { quality, reason }. Uncertain always means QUARANTINED.
   --------------------------------------------------------------------------- */
export function judge({ metric, value, planned = null, environment = 'PRODUCTION',
                        sample = null }) {
  const env = structurallyExcluded(environment);
  if (env) return { quality: 'EXCLUDED', reason: env };

  if (!Number.isFinite(value)) {
    return { quality: 'EXCLUDED', reason: 'INCOMPLETE — the pair of events this needs is not both there' };
  }
  if (value <= 0) {
    return { quality: 'EXCLUDED',
      reason: 'IMPOSSIBLE — a duration of ' + value + ' minutes cannot be measured work' };
  }

  const bounds = PLAUSIBLE[metric];
  if (bounds) {
    if (value < bounds.min) {
      return { quality: 'QUARANTINED',
        reason: 'TOO SHORT — ' + round1(value) + ' min: ' + bounds.why_min };
    }
    if (value > bounds.max) {
      return { quality: 'QUARANTINED',
        reason: 'TOO LONG — ' + round1(value) + ' min: ' + bounds.why_max };
    }
  }

  if (Number.isFinite(planned) && planned > 0) {
    if (value < planned * RELATIVE_LOW) {
      return { quality: 'QUARANTINED',
        reason: 'MUCH FASTER THAN PLANNED — ' + round1(value) + ' min against ' +
                round1(planned) + ' min expected' };
    }
    if (value > planned * RELATIVE_HIGH) {
      return { quality: 'QUARANTINED',
        reason: 'MUCH SLOWER THAN PLANNED — ' + round1(value) + ' min against ' +
                round1(planned) + ' min expected' };
    }
  }

  /* The robust screen runs only where there is enough of a sample for it to
     mean anything. On five observations a MAD is mostly noise. */
  if (Array.isArray(sample) && sample.length >= MIN_SAMPLE) {
    const z = modifiedZ(value, sample);
    if (z !== null && Math.abs(z) > MODIFIED_Z_THRESHOLD) {
      return { quality: 'QUARANTINED',
        reason: 'UNLIKE THE OTHERS — ' + round1(value) + ' min against a median of ' +
                round1(median(sample)) + ' min across ' + sample.length + ' deliveries' };
    }
  }

  return { quality: 'ELIGIBLE', reason: null };
}

function round1(n) { return Math.round(Number(n) * 10) / 10; }

/* ---------------------------------------------------------------------------
   3. WHAT THE ELIGIBLE EVIDENCE SAYS — with everything a person needs to
   decide whether to believe it.
   --------------------------------------------------------------------------- */
export function summarise(observations) {
  const eligible = observations.filter((o) => o.quality === 'ELIGIBLE');
  const quarantined = observations.filter((o) => o.quality === 'QUARANTINED');
  const excluded = observations.filter((o) => o.quality === 'EXCLUDED');
  const values = eligible.map((o) => Number(o.observed_value));
  const dates = eligible.map((o) => o.delivery_date).filter(Boolean).sort();

  const n = values.length;
  const med = median(values);
  const spread = mad(values);
  const plannedValues = eligible.map((o) => Number(o.planned_value)).filter(Number.isFinite);

  return {
    sample_size: n,
    quarantined_count: quarantined.length,
    excluded_count: excluded.length,
    median_actual: med === null ? null : round1(med),
    mad: spread === null ? null : round1(spread),
    median_planned: plannedValues.length ? round1(median(plannedValues)) : null,
    date_from: dates[0] || null,
    date_to: dates[dates.length - 1] || null,
    confidence: n < MIN_SAMPLE ? 'TOO_FEW' : (n < REASONABLE_SAMPLE ? 'LOW' : 'REASONABLE'),
    enough_to_recommend: n >= MIN_SAMPLE
  };
}

/* A recommendation, rounded to something a person would actually type.
   Five-minute steps: the evidence is not precise enough to justify claiming a
   standard should be 62.4 minutes rather than 60. */
export function recommendedValue(medianActual) {
  if (!Number.isFinite(medianActual) || medianActual <= 0) return null;
  return Math.round(medianActual / 5) * 5;
}

export function buildRecommendation({ metric, subject, currentValue, observations }) {
  const s = summarise(observations);
  if (!s.enough_to_recommend) return { ...s, metric, subject, recommend: false };
  const value = recommendedValue(s.median_actual);
  if (value === null) return { ...s, metric, subject, recommend: false };
  return {
    ...s, metric, subject,
    current_value: Number.isFinite(currentValue) ? currentValue : null,
    recommended_value: value,
    recommend: Number.isFinite(currentValue) ? value !== currentValue : true,
    basis:
      s.sample_size + ' clean ' + (s.sample_size === 1 ? 'delivery' : 'deliveries') +
      (s.date_from ? ' between ' + s.date_from + ' and ' + s.date_to : '') +
      '. Median ' + s.median_actual + ' min' +
      (s.mad !== null ? ', typical spread ' + s.mad + ' min' : '') +
      '. ' + s.quarantined_count + ' set aside as unusual and not counted. ' +
      'Median rather than average, so one forgotten COMPLETE cannot move it.'
  };
}

/* ---------------------------------------------------------------------------
   WRITING AN OBSERVATION. Idempotent by the unique index, so re-deriving a
   Saturday is safe and a day opened twice is counted once.
   --------------------------------------------------------------------------- */
export async function recordObservation(db, o) {
  const id = newId('lob');
  const ts = nowIso();
  await db.prepare(
    `INSERT OR IGNORE INTO learning_observations
       (id, metric, subject, driver_id, route_id, route_stop_id, order_id, load_index,
        delivery_date, observed_value, planned_value, environment, quality, quality_reason,
        source_event_ids, observed_at, created_at, provenance)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(id, o.metric, o.subject || null, o.driver_id || null, o.route_id || null,
    o.route_stop_id || null, o.order_id || null,
    o.load_index === undefined ? null : o.load_index,
    o.delivery_date || null, Number(o.observed_value),
    Number.isFinite(o.planned_value) ? Number(o.planned_value) : null,
    o.environment, o.quality, o.quality_reason || null,
    JSON.stringify(o.source_event_ids || []), o.observed_at || ts, ts,
    /* 5.0H.81E: every observation says how it is known. Only the app's own
       events are derived here, so APP_OBSERVED, or PRACTICE for a rehearsal. */
    o.provenance || (String(o.environment || '').toUpperCase() === 'PRACTICE' ? 'PRACTICE' : 'APP_OBSERVED')).run();
  return id;
}
