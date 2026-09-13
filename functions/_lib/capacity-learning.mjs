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
  provenance = null
}) {
  if (!truckId || !driverId) return { recorded: false, why: 'no truck or driver' };
  if (!OBSERVATION_KINDS.includes(kind)) return { recorded: false, why: 'unknown kind' };
  const amount = Number(je);
  if (!Number.isFinite(amount) || amount <= 0) return { recorded: false, why: 'no load size' };

  const when = observedAt || nowIso();
  const why = ineligibleReason({ dataMode, preCutover, cutoverAt, observedAt: when, routeStatus });
  const eligible = why === null;

  await db.prepare(
    `INSERT INTO capacity_observations
       (id, truck_id, driver_id, kind, je, route_id, load_index, delivery_date,
        data_mode, eligible, ineligible_why, observed_at, recorded_at, recorded_by, note, provenance)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(newId('cap'), truckId, driverId, kind, amount, routeId, loadIndex, deliveryDate,
    String(dataMode || 'PRODUCTION').toUpperCase(), eligible ? 1 : 0, why,
    when, nowIso(), recordedBy, note,
    provenance || (String(dataMode || '').toUpperCase() === 'PRACTICE' ? 'PRACTICE' : 'APP_OBSERVED')).run();

  if (!eligible) return { recorded: true, eligible: false, why };
  return { recorded: true, eligible: true, ...(await refreshBounds(db, truckId)) };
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

  const high = await db.prepare(
    `SELECT MIN(je) AS je, MAX(observed_at) AS at, id FROM capacity_observations
      WHERE truck_id = ? AND kind = 'LOAD_DID_NOT_FIT' AND eligible = 1`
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
