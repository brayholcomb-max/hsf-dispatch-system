/* /api/operator/trucks — inspect and correct a truck profile.

   The Operator's question is never "what is in the trucks table". It is "why
   is Saturday blocked, and what do I do about it" — so this returns the
   evidence, the note, who claimed it and when, alongside the readiness verdict
   the planner and approval actually use. Same service, same answer.

     GET                        → every active driver with their truck readiness
     POST { driver_id, ... }    → create or correct one profile */

import { handler, ok, badRequest, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { DRIVES_SQL_BARE } from '../../_lib/roles.mjs';
import {
  validateProfile, writeProfileStatements, profileView, readiness,
  truckForDriver, trucksByDriver, TRUCK_TYPES, TRUCK_SIZES, STACKING, COVER, EVIDENCE
} from '../../_lib/trucks.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);

  const { results: drivers = [] } = await db.prepare(
    `SELECT id, display_name FROM drivers
      WHERE active = 1 AND ${DRIVES_SQL_BARE} AND practice_session_id IS NULL
      ORDER BY display_name`
  ).all();
  const trucks = await trucksByDriver(db);

  const rows = drivers.map((d) => {
    const truck = trucks.get(d.id) || null;
    const r = readiness(truck);
    return {
      driver_id: d.id,
      driver_name: d.display_name,
      ready: r.ready,
      evidence: r.evidence,
      capacity_juniors: r.capacity,
      blocker: r.ready ? null : { what: r.what, why: r.why, who: r.who, action: r.action },
      profile: profileView(truck)
    };
  });

  return ok({
    drivers: rows,
    ready_count: rows.filter((r) => r.ready).length,
    blocked_count: rows.filter((r) => !r.ready).length,
    vocabulary: { truck_type: TRUCK_TYPES, truck_size: TRUCK_SIZES,
                  stacking_method: STACKING, cover_method: COVER, capacity_evidence: EVIDENCE },
    note: 'Capacity comes only from recorded evidence. Truck size and bed dimensions ' +
      'describe the truck and are never used to work out what fits.'
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const invalid = validateProfile(body);
  if (invalid) return badRequest(invalid);

  const existing = await truckForDriver(db, String(body.driver_id).trim());
  const built = writeProfileStatements(db, body, {
    actorType: 'OPERATOR', actorId: actor.identity, existing
  });

  try {
    await db.batch(built.statements);
  } catch (err) {
    /* The 0020 triggers speak in the Operator's language already, so the
       message is passed through rather than replaced with a stack trace. */
    return badRequest(String((err && err.message) || err), { changed: false });
  }

  const saved = await truckForDriver(db, String(body.driver_id).trim());
  return ok({ truck_id: built.truckId, profile: profileView(saved),
    readiness: readiness(saved) });
});
