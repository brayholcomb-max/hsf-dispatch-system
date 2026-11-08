/* CAPACITY THAT LEARNS FROM WORK THAT ACTUALLY HAPPENED.
 *
 * The model in capacity-model.mjs is arithmetic from a manufacturer's brochure
 * and one described load. It is a starting point and it is almost certainly
 * wrong in detail — most obviously because it measures a LEVEL bed, and drivers
 * heap wood above the rails. The fix is not a better brochure. It is Saturday.
 *
 * So: every load a driver actually takes out and delivers is evidence, and it
 * costs Harlan nothing to collect because it is already being recorded.
 *
 * THE TWO BOUNDS, AND WHY THEY ARE NOT THE SAME KIND OF FACT
 *
 *   A load that FIT proves the truck holds AT LEAST that much. It is a LOWER
 *   bound, and it can only ever raise what we believe. A driver who takes one
 *   Sophomore on a quiet Saturday has not shrunk his truck, and a system that
 *   concluded otherwise would punish light days by making them lighter.
 *
 *   A load that DID NOT FIT proves the truck holds LESS than that. It is an
 *   UPPER bound, and it can only ever lower what we plan. It has to be reported
 *   by a person, because nothing else can tell the difference between "it did
 *   not fit" and "he decided to make two trips".
 *
 * WHAT IS NOT ALLOWED TO TEACH
 *
 * Practice sessions, tests, pre-cutover setup work and cancelled days are all
 * things that look like deliveries in the database and were not deliveries. If
 * any of them trained the model, the fleet's capacities would be fiction built
 * out of rehearsals. Every one is refused here, by name, with the reason
 * recorded on the row so a rejected observation can still be read later.
 */

import { newId, nowIso } from './db.mjs';
import { baseCapacity } from './trucks.mjs';

export const OBSERVATION_KINDS = ['LOAD_FIT', 'LOAD_DID_NOT_FIT'];

/* Why a piece of evidence may not train the model. Recorded, not discarded:
   "we saw this and deliberately ignored it" is a more useful record than
   silence, and it is how a wrong exclusion gets noticed. */
export function ineligibleReason({ dataMode, preCutover, cutoverAt, observedAt, routeStatus }) {
  const mode = String(dataMode || 'PRODUCTION').toUpperCase();
  if (mode === 'PRACTICE') return 'PRACTICE — a rehearsal is not a delivery';
  if (mode === 'TEST') return 'TEST — fixture data never trains the model';
  if (preCutover) return 'PRE_CUTOVER — the app did not measure this work';
  if (String(routeStatus || '').toUpperCase() === 'CANCELED') {
    return 'CANCELED — a day that did not happen proves nothing';
  }
  if (cutoverAt && observedAt && String(observedAt) < String(cutoverAt)) {
    return 'BEFORE_CUTOVER — outside the learning era';
  }
  return null;
}

/* Record one observation. Always writes the row; `eligible` says whether it was
   allowed to move a bound. Raw evidence is kept either way. */
export async function recordObservation(db, {
  truckId, driverId, kind, je, routeId = null, loadIndex = null, deliveryDate = null,
  dataMode = 'PRODUCTION', preCutover = false, routeStatus = null,
  cutoverAt = null, observedAt = null, recordedBy = 'SYSTEM', note = null,
  /* 5.0H.81E: how this fact is known. The driver's app writing a return with
     delivered wood is APP_OBSERVED; practice is PRACTICE and never eligible. */
  provenance = null,
  /* P2R: WHY the wood stayed behind, how strong that makes the evidence, and
     what DID go on — the one number that actually says what the truck holds. */
  cause = null, quality = null, fitJe = null
}) {
  if (!truckId || !driverId) return { recorded: false, why: 'no truck or driver' };
  if (!OBSERVATION_KINDS.includes(kind)) return { recorded: false, why: 'unknown kind' };
  const amount = Number(je);
  if (!Number.isFinite(amount) || amount <= 0) return { recorded: false, why: 'no load size' };

  const when = observedAt || nowIso();
  const why = ineligibleReason({ dataMode, preCutover, cutoverAt, observedAt: when, routeStatus });
  const eligible = why === null;

  const causeWord = cause ? String(cause).toUpperCase() : null;
  const q = qualityOf({ kind, cause: causeWord, quality });
  const fit = Number(fitJe);
  const obsId = newId('cap');
  await db.prepare(
    `INSERT INTO capacity_observations
       (id, truck_id, driver_id, kind, je, route_id, load_index, delivery_date,
        data_mode, eligible, ineligible_why, observed_at, recorded_at, recorded_by, note, provenance,
        quality, cause, fit_je)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(obsId, truckId, driverId, kind, amount, routeId, loadIndex, deliveryDate,
    String(dataMode || 'PRODUCTION').toUpperCase(), eligible ? 1 : 0, why,
    when, nowIso(), recordedBy, note,
    provenance || (String(dataMode || '').toUpperCase() === 'PRACTICE' ? 'PRACTICE' : 'APP_OBSERVED'),
    q, causeWord, Number.isFinite(fit) && fit > 0 ? fit : null).run();

  if (!eligible) return { recorded: true, eligible: false, why, observation_id: obsId, quality: q };
  const bounds = await refreshBounds(db, truckId);
  /* THE RULE THAT DECIDES WHETHER ANY OF THIS CHANGES THE PLAN. One strong
     observation stores; two flag; three may promote. */
  const truck = await db.prepare(`SELECT * FROM trucks WHERE id = ?`).bind(truckId).first()
    .catch(() => null);
  const learned = await learnCapacity(db, truckId, {
    base: baseCapacity(truck),
    quantum: truck && Number(truck.planning_quantum_je) > 0 ? Number(truck.planning_quantum_je) : 0.05
  });
  return { recorded: true, eligible: true, observation_id: obsId, quality: q, ...bounds, learned };
}

/* Derive both bounds from the raw evidence, every time.
 *
 * Derived rather than incremented on purpose: an incrementally-maintained
 * maximum is a number nobody can check, and if it is ever wrong it stays wrong.
 * This can always be recomputed from rows that are immutable by trigger, so the
 * bound is a conclusion rather than a belief. */
export async function refreshBounds(db, truckId) {
  const low = await db.prepare(
    `SELECT MAX(je) AS je, MAX(observed_at) AS at, id FROM capacity_observations
      WHERE truck_id = ? AND kind = 'LOAD_FIT' AND eligible = 1`
  ).bind(truckId).first();

  /* ONLY A STRONG MISS IS A CEILING (P2R). A driver who left wood behind by
     choice, or because the schedule moved, has told HSF about the day, not the
     truck — and a weak report used to be enough to cap a truck for good.
     Rows from before quality was recorded carry none and are treated as weak:
     nothing recorded why the wood stayed behind. */
  const high = await db.prepare(
    `SELECT MIN(je) AS je, MAX(observed_at) AS at, id FROM capacity_observations
      WHERE truck_id = ? AND kind = 'LOAD_DID_NOT_FIT' AND eligible = 1 AND quality = 'HIGH'`
  ).bind(truckId).first();

  const lowJe = low && Number.isFinite(Number(low.je)) && Number(low.je) > 0 ? Number(low.je) : null;
  const highJe = high && Number.isFinite(Number(high.je)) && Number(high.je) > 0 ? Number(high.je) : null;

  await db.prepare(
    `UPDATE trucks
        SET observed_lower_je = ?, observed_lower_at = ?, observed_lower_ref = ?,
            observed_upper_je = ?, observed_upper_at = ?, observed_upper_ref = ?,
            updated_at = ?
      WHERE id = ?`
  ).bind(lowJe, lowJe === null ? null : (low.at || null), lowJe === null ? null : (low.id || null),
    highJe, highJe === null ? null : (high.at || null), highJe === null ? null : (high.id || null),
    nowIso(), truckId).run();

  return { observed_lower_je: lowJe, observed_upper_je: highJe };
}

/* Has a real load ever made this truck's capacity better than arithmetic? Used
   only to explain a number on a screen, never to compute one. */
export function provenanceWords(truck) {
  if (!truck) return 'No truck on file.';
  const lower = Number(truck.observed_lower_je);
  const upper = Number(truck.observed_upper_je);
  const model = Number(truck.model_planning_je);
  const bits = [];
  if (Number.isFinite(model) && model > 0) {
    bits.push('Worked out from the truck’s published bed size: about ' + model + ' Juniors.');
  }
  if (Number.isFinite(lower) && lower > 0) {
    bits.push('A real load of ' + lower + ' Juniors has actually fitted, so it holds at least that.');
  }
  if (Number.isFinite(upper) && upper > 0) {
    bits.push('A load of ' + upper + ' Juniors did not fit, so it holds less than that.');
  }
  if (!bits.length) return 'Nobody has said what fits in this truck yet.';
  return bits.join(' ');
}

/* ===========================================================================
   THE OWNER'S 1 / 2 / 3 RULE (P2R, 2026-09-21)

   WHAT WAS WRONG. `refreshBounds` made the SMALLEST "did not fit" the truck's
   ceiling, and `capacityDetail` then planned at that ceiling minus a quantum —
   for every future day, permanently, from ONE report of any quality. A driver
   who left wood behind because he wanted two easy trips would have shrunk his
   truck for good. The owner's standing policy is the opposite:

     ONE strong observation    STORE IT. Do not rewrite canonical capacity.
     TWO consistent            FLAG IT. "Truck capacity may be off" — for Bray.
     THREE consistent          MAY PROMOTE a WORKING estimate, unless something
                               contradicts it. Never called MEASURED.

   TODAY IS A DIFFERENT QUESTION. A truck that would not take its planned load
   is planned as the truck it actually is for the rest of THAT day, at once —
   that lives in `truck_day_capacity`, not here. Learning confidence and
   today's operational truth are kept apart on purpose.

   IT LEARNS UPWARD TOO. A truck that repeatedly carries MORE than HSF planned
   is being under-used, and a plan that never believes it is paying for extra
   reloads. Fits above the planning number count the same way misses do.

   AN HONEST LIMIT on the upward side: the planner never asks a truck to carry
   more than its planning number, so an ordinary return cannot produce upward
   evidence. It arrives only when a driver says extra wood went on. The rule is
   symmetric; the evidence is not, and that is a fact about the day rather than
   a flaw in the rule.
   =========================================================================== */

/* All the knobs in one place — nothing else in HSF should restate them. */
export const CAPACITY_POLICY = {
  CONCERN_AT: 2,          // consistent strong observations before Bray is asked
  PROMOTE_AT: 3,          // consistent strong observations before the estimate moves
  CONSISTENT_SPREAD_JE: 0.25,   // how far apart "the same answer" may be
  QUALITY_HIGH: 'HIGH',
  QUALITY_WEAK: 'WEAK'
};

/* WHAT COUNTS AS STRONG. A missing truck is only evidence about the truck when
   the wood physically would not go on. Every other reason is the day talking,
   not the truck. */
export const CAUSES = ['SPACE_LIMITED', 'DRIVER_CHOICE', 'SCHEDULE_CHANGED',
                       'CUSTOMER_CHANGED', 'UNSURE', 'OTHER'];
export function qualityOf({ kind, cause, quality }) {
  if (quality === 'HIGH' || quality === 'WEAK') return quality;
  /* A load that actually fitted is a physical fact, whoever recorded it. */
  if (kind === 'LOAD_FIT') return 'HIGH';
  return String(cause || '').toUpperCase() === 'SPACE_LIMITED' ? 'HIGH' : 'WEAK';
}

const spread = (xs) => (xs.length ? Math.max(...xs) - Math.min(...xs) : 0);
const floorTo = (x, q) => Math.round((Math.floor((x + 1e-9) / q) * q) * 1000) / 1000;

/* THE DECISION, as a pure function over the evidence, so it can be tested
   without a database and so the rule exists in exactly one place.

   `base` is what the truck is planned at WITHOUT any learning — the owner's
   stated capacity, else the model. Evidence is judged against it: a "miss"
   only means something if it is below what HSF planned, and a "fit" only
   teaches anything if it is above. */
export function learnFromEvidence({ base, observations, quantum = 0.05 }) {
  const P = CAPACITY_POLICY;
  const strong = (observations || []).filter((o) =>
    Number(o.eligible) === 1 && qualityOf(o) === P.QUALITY_HIGH);

  /* A MISS teaches what DID fit. Without that number a miss says only "less
     than the plan", which is not something a working estimate can be. */
  const misses = strong
    .filter((o) => o.kind === 'LOAD_DID_NOT_FIT' && Number(o.fit_je) > 0 &&
                   (base === null || Number(o.fit_je) < base))
    .sort((a, b) => String(b.observed_at).localeCompare(String(a.observed_at)));
  const fitsAbove = strong
    .filter((o) => o.kind === 'LOAD_FIT' && base !== null && Number(o.je) > base)
    .sort((a, b) => String(b.observed_at).localeCompare(String(a.observed_at)));

  /* CONTRADICTION: a load proved to fit that is at least as big as a load that
     strongly did not. Both were watched happening; no arithmetic reconciles
     them, and learning from either would be believing one witness over the
     other. Nothing is promoted and nothing is flagged as a trend. */
  const allFits = strong.filter((o) => o.kind === 'LOAD_FIT').map((o) => Number(o.je));
  const allMissPlanned = strong.filter((o) => o.kind === 'LOAD_DID_NOT_FIT').map((o) => Number(o.je));
  const contradiction = allFits.length && allMissPlanned.length &&
    Math.max(...allFits) >= Math.min(...allMissPlanned);
  if (contradiction) {
    return { direction: null, count: 0, concern: 'CONTRADICTORY_EVIDENCE', working_je: null,
             why: 'A load this truck has carried is at least as big as a load that would not ' +
                  'fit. Both cannot be true, so nothing is learned until somebody who was ' +
                  'there checks.' };
  }

  /* The most recent run that agrees with itself. Older evidence that disagrees
     is not averaged in — a truck that was re-stacked or re-racked has changed. */
  const run = (list, value) => {
    const out = [];
    for (const o of list) {
      const next = out.concat(o);
      if (spread(next.map(value)) > P.CONSISTENT_SPREAD_JE) break;
      out.push(o);
    }
    return out;
  };
  const down = run(misses, (o) => Number(o.fit_je));
  const up = run(fitsAbove, (o) => Number(o.je));

  /* Downward evidence wins a tie: planning too high sends a driver out with
     wood that will not go on, planning too low costs a trip. */
  const pick = down.length >= up.length ? { dir: 'DOWN', list: down, v: (o) => Number(o.fit_je) }
                                        : { dir: 'UP', list: up, v: (o) => Number(o.je) };
  const n = pick.list.length;
  if (!n) return { direction: null, count: 0, concern: null, working_je: null, why: null };

  /* Every value in the run was proved to fit, so the smallest of them is the
     largest number HSF can stand behind. */
  const proven = floorTo(Math.min(...pick.list.map(pick.v)), quantum);

  if (n >= P.PROMOTE_AT) {
    return { direction: pick.dir, count: n, concern: null, working_je: proven,
             why: n + ' consistent real loads say this truck holds about ' + proven +
                  ' Juniors, so HSF now plans it at that. It is a working estimate from real ' +
                  'loads, not a measurement.' };
  }
  if (n >= P.CONCERN_AT) {
    return { direction: pick.dir, count: n, concern: 'TRUCK_CAPACITY_MAY_BE_OFF', working_je: null,
             why: n + ' consistent real loads suggest this truck holds about ' + proven +
                  ' Juniors, ' + (pick.dir === 'DOWN' ? 'less' : 'more') + ' than HSF plans. ' +
                  'One more would change the plan; until then, nothing moves.' };
  }
  return { direction: pick.dir, count: n, concern: null, working_je: null,
           why: 'One real load disagrees with the plan. Stored; nothing changes on one.' };
}

/* Read the evidence, apply the rule, write the conclusion onto the truck.
   Derived every time, like the bounds, so it can always be recomputed and is
   never a number somebody has to trust on its own. */
export async function learnCapacity(db, truckId, { base = null, quantum = 0.05 } = {}) {
  const { results: observations = [] } = await db.prepare(
    `SELECT kind, je, fit_je, quality, cause, eligible, observed_at FROM capacity_observations
      WHERE truck_id = ?`).bind(truckId).all().catch(() => ({ results: [] }));
  const verdict = learnFromEvidence({ base, observations, quantum });
  const ts = nowIso();
  await db.prepare(
    /* A DRIVER'S WORD STANDS until the loads themselves agree on a number (day-recovery-1): "not enough loads yet" (null)
       never erases a size the driver or owner gave from TODAY (working_capacity_basis DRIVER_SAID). */
    `UPDATE trucks
        SET working_capacity_je = CASE WHEN ? IS NULL AND working_capacity_basis = 'DRIVER_SAID' THEN working_capacity_je ELSE ? END,
            working_capacity_basis = CASE WHEN ? IS NULL AND working_capacity_basis = 'DRIVER_SAID' THEN working_capacity_basis ELSE ? END,
            working_capacity_at = CASE WHEN ? IS NULL THEN working_capacity_at ELSE ? END,
            capacity_concern = ?, capacity_concern_at = CASE WHEN ? IS NULL THEN NULL ELSE ? END,
            updated_at = ?
      WHERE id = ?`
  ).bind(verdict.working_je, verdict.working_je,
    verdict.working_je, verdict.working_je === null ? null : 'LEARNED_' + verdict.count + '_CONSISTENT_' + verdict.direction,
    verdict.working_je, ts,
    verdict.concern, verdict.concern, ts, ts, truckId).run().catch(() => null);
  return verdict;
}
