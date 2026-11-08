/* "TRUCK HOLDS ABOUT N JUNIORS (DRIVER SAID)" — a quick truck-size correction from TODAY (day-recovery-1, owner 2026-11-08).
 *
 * Sunday 11/8 the loads were wrong because two trucks were planned at the wrong size: Conrad's Colorado really holds about
 * 2 Juniors (planned 2.45), a Frontier crew cab was planned at 1.55. Conrad had to make an extra barn trip. The only way to
 * fix a truck was POST /operator/trucks, which REPLACES the whole profile: a body with an id and one number wiped
 * Ansel's year, make and model on 10/28 (memory hsf-truck-post-replaces-profile).
 *
 * This writes ONE thing: the truck's WORKING capacity (trucks.working_capacity_je, the number capacityOf() plans with
 * ahead of the stated or model estimate), with the evidence: who said it and when, kept in truck_capacity_statements and
 * appended to the evidence note. Nothing else on the truck is touched (year, make, model, bed, VIN stay as they are).
 *   A truck with no capacity at all (UNKNOWN) gets the number as an owner ESTIMATE too, so it can be planned.
 *   Learning from real loads (capacity-learning.mjs) does not erase a driver's word with "not enough loads yet".
 *   The day's own lower number (a load that did not fit this morning, day_capacity_je) still wins for today.
 * The change reaches the planner at once (the evidence note is part of the input hash, so a stale plan is refused), and
 * every sent day this driver is on is checked for a repair that waits for review, as a truck edit always does. */

import { newId, nowIso, auditStatement } from './db.mjs';
import { trucksByDriver, capacityOf, describeTruck } from './trucks.mjs';

export const QUICK_SIZE_MIN = 0.25;
export const QUICK_SIZE_MAX = 8;
export const SAID_BY = Object.freeze({ DRIVER: 'DRIVER', OWNER: 'OWNER', LOADED: 'LOADED' });
const SAID_WORDS = { DRIVER: 'driver said', OWNER: 'owner said', LOADED: 'seen at the barn' };

export async function quickTruckSize(db, { date, driverId, truckId = null, juniors, saidBy = 'DRIVER', note = null, actor = 'operator' }) {
  const n = Math.round(Number(juniors) * 100) / 100;
  if (!Number.isFinite(n) || n < QUICK_SIZE_MIN || n > QUICK_SIZE_MAX) {
    return { ok: false, status: 400, code: 'BAD_SIZE', says: 'Say how many Juniors it holds, like 2 or 1.5.' };
  }
  const who = SAID_BY[String(saidBy || '').toUpperCase()] || SAID_BY.DRIVER;
  let truck = null;
  if (truckId) {
    truck = await db.prepare(`SELECT * FROM trucks WHERE id = ? AND active = 1`).bind(truckId).first().catch(() => null);
    if (truck && String(truck.driver_id) !== String(driverId)) truck = null;
  } else {
    truck = (await trucksByDriver(db, { date })).get(driverId) || null;
  }
  if (!truck) return { ok: false, status: 404, code: 'NO_TRUCK', says: 'HSF does not know which truck he is driving today. Pick it on his driver card first.' };
  const before = capacityOf(truck);
  const ts = nowIso();
  const words = 'About ' + n + ' Juniors (' + SAID_WORDS[who] + ', ' + date + ')' + (note ? ': ' + String(note).trim().slice(0, 200) : '');
  const evidence = String(truck.capacity_evidence || 'UNKNOWN').toUpperCase();
  const hasNumber = evidence === 'ESTIMATED' || evidence === 'OBSERVED' ||
    (evidence === 'MODEL_ESTIMATE' && Number(truck.model_planning_je) > 0);
  const statements = [
    /* Only the capacity columns. An UNKNOWN truck becomes an owner ESTIMATE with this number (0020: a number needs
       evidence and a note); any other truck keeps its evidence and its stated number, and plans at the working one. */
    db.prepare(
      `UPDATE trucks
          SET working_capacity_je = ?, working_capacity_basis = 'DRIVER_SAID', working_capacity_at = ?,
              capacity_concern = NULL,
              capacity_evidence = CASE WHEN ? THEN capacity_evidence ELSE 'ESTIMATED' END,
              capacity_source = CASE WHEN ? THEN capacity_source ELSE 'ESTIMATED' END,
              capacity_juniors = CASE WHEN ? THEN capacity_juniors ELSE ? END,
              evidence_note = TRIM(COALESCE(evidence_note, '') || CASE WHEN COALESCE(evidence_note, '') = '' THEN '' ELSE ' | ' END || ?),
              updated_at = ?
        WHERE id = ?`
    ).bind(n, ts, hasNumber ? 1 : 0, hasNumber ? 1 : 0, hasNumber ? 1 : 0, n, words, ts, truck.id),
    db.prepare(`INSERT INTO truck_capacity_statements (id, truck_id, driver_id, juniors, said_by, note, previous_planning_je, delivery_date,
        created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(newId('tcs'), truck.id, driverId, n, who, note ? String(note).trim().slice(0, 400) : null, before, date, actor, ts),
    auditStatement(db, { actorType: 'OPERATOR', actorId: actor, action: 'TRUCK_SIZE_SAID', entityType: 'truck', entityId: truck.id,
      before: { planning_je: before, capacity_evidence: evidence }, after: { working_capacity_je: n, said_by: who, note: note || null } })
  ];
  try { await db.batch(statements); }
  catch (err) { return { ok: false, status: 400, code: 'NOT_SAVED', says: String((err && err.message) || err) }; }
  const today = truckId ? null : (await trucksByDriver(db, { date })).get(driverId) || null;
  const after = capacityOf(today && today.id === truck.id ? today : await db.prepare(`SELECT * FROM trucks WHERE id = ?`).bind(truck.id).first());
  const t = { ...truck };
  return { ok: true, truck_id: truck.id, truck: describeTruck(t) || 'Truck', was_je: before, planning_je: after,
    says: (describeTruck(t) || 'His truck') + ' is planned at ' + after + ' Juniors now' + (before ? ' (was ' + before + ')' : '') + '.' };
}
