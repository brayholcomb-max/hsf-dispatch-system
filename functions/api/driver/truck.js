/* /api/driver/truck — the driver describes their own truck.

   The person who loads the truck is the person who knows what fits in it, so
   the Driver app is where this belongs. It is also why the answer is allowed
   to be "I don't know yet": a driver who has not loaded a full Saturday yet
   should say UNKNOWN rather than invent a number to get past a form.

   Authenticated as the driver, and scoped to that driver — a device can read
   and write ITS OWN truck and nothing else. No roster, no other driver, no
   route, no customer.

     GET   → this driver's profile and what is still missing
     POST  → create or correct it */

import { handler, ok, badRequest, unauthorized, forbidden, readJson, requireDb } from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { repairInBackground } from '../../_lib/route-repair-auto.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import {
  validateProfile, writeProfileStatements, profileView, readiness, profileTruckForDriver,
  TRUCK_TYPES, TRUCK_SIZES, STACKING, COVER, EVIDENCE
} from '../../_lib/trucks.mjs';

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);
  const driver = await db.prepare(
    `SELECT id, display_name FROM drivers WHERE id = ?`).bind(who.driverId).first();
  if (!driver) return forbidden('That driver is no longer on the roster');

  const truck = await profileTruckForDriver(db, driver.id, { today: businessToday() });
  const r = readiness(truck);

  return ok({
    driver: { id: driver.id, name: driver.display_name },
    profile: profileView(truck),
    ready: r.ready,
    /* Said in the driver's words, on their phone, not as a validation error. */
    needs: r.ready ? null : {
      what: r.evidence === 'NO_TRUCK'
        ? 'Tell us about your truck.'
        : 'We still need to know how much fits in it.',
      why: 'The Operator plans Saturday from what each truck can carry. ' +
        'A guess would put you at a house with the wrong load.',
      ok_to_say_unknown: true,
      unknown_means: 'If you have not loaded a full day yet, leave it UNKNOWN. ' +
        'Nobody will plan around a number you had to make up.'
    },
    vocabulary: { truck_type: TRUCK_TYPES, truck_size: TRUCK_SIZES,
                  stacking_method: STACKING, cover_method: COVER, capacity_evidence: EVIDENCE }
  });
});

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  /* A driver writes THEIR truck. The id in the body is ignored rather than
     trusted, so a phone cannot describe someone else's truck. */
  const payload = { ...body, driver_id: who.driverId };
  const invalid = validateProfile(payload);
  if (invalid) return badRequest(invalid);

  const existing = await profileTruckForDriver(db, who.driverId, { today: businessToday() });
  /* A PHONE CANNOT UN-KNOW WHAT THE OWNER RECORDED (operator-p0-operability-1). The Driver app's truck
     form offers UNKNOWN and OBSERVED only and posts every field, so a driver opening his form after
     the owner recorded an ESTIMATED capacity (a VIN-derived estimate) or after a bed produced a MODEL
     estimate would write UNKNOWN over it without meaning to. An UNKNOWN from the phone over recorded
     evidence is read as "leave it"; a real load (OBSERVED) from the phone still wins, as it should. */
  const existingEvidence = String((existing && existing.capacity_evidence) || 'UNKNOWN').toUpperCase();
  if (existing && String(payload.capacity_evidence || '').toUpperCase() === 'UNKNOWN' &&
      (existingEvidence === 'ESTIMATED' || existingEvidence === 'MODEL_ESTIMATE')) {
    delete payload.capacity_evidence; delete payload.capacity_juniors; delete payload.evidence_note;
  }
  const built = writeProfileStatements(db, payload, {
    actorType: 'DRIVER', actorId: who.driverId, existing
  });

  try {
    await db.batch(built.statements);
  } catch (err) {
    return badRequest(String((err && err.message) || err), { changed: false });
  }

  const saved = await db.prepare(`SELECT * FROM trucks WHERE id = ?`).bind(built.truckId).first();
  const r = readiness(saved);
  /* THE SAME REPAIR CHECK AS THE OPERATOR'S SAVE (OS1 review S7). A truck's recorded size is what
     sent loads were built on, whoever records it. The driver's own save raised nothing, so his
     change entered his sent routes unnoticed. Every upcoming sent day he is on is checked in the
     background as TRUCK_CHANGED, and any change it proposes waits for Lyle (REVIEW_TRIGGERS). */
  try {
    const { results: sentDays = [] } = await db.prepare(
      `SELECT DISTINCT route_date AS d FROM routes WHERE driver_id = ? AND status = 'APPROVED' AND route_date >= ?
        ORDER BY route_date LIMIT 3`).bind(who.driverId, businessToday()).all();
    for (const row of sentDays) await repairInBackground(context, row.d, 'TRUCK_CHANGED', who.driverId);
  } catch { /* the truck save itself stands */ }
  return ok({
    truck_id: built.truckId,
    profile: profileView(saved),
    ready: r.ready,
    note: r.ready
      ? 'Saved. The Operator can plan your Saturday from this.'
      : 'Saved. Capacity is still unknown, so the Operator will not be able to ' +
        'plan a full day for you until someone records it.'
  });
});
