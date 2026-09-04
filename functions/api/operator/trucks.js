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
  truckForDriver, trucksByDriver, allTrucksByDriver,
  TRUCK_TYPES, TRUCK_SIZES, STACKING, COVER, EVIDENCE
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
  /* A DRIVER MAY HAVE MORE THAN ONE TRUCK (5.0H.56). The fleet screen lists
     what somebody actually has, so it reads the whole list rather than the one
     truck the planner would resolve for a given day. `profile` stays the first
     truck so every existing reader keeps working; `trucks` is the real answer.
     Readiness is judged on the BEST of them: a driver with one described truck
     and one unknown one can still drive. */
  const all = await allTrucksByDriver(db);

  const rows = drivers.map((d) => {
    const list = all.get(d.id) || [];
    const readied = list.map((t) => ({ t, r: readiness(t) }));
    const best = readied.find((x) => x.r.ready) || readied[0] || null;
    const truck = best ? best.t : null;
    const r = best ? best.r : readiness(null);
    return {
      driver_id: d.id,
      driver_name: d.display_name,
      ready: r.ready,
      evidence: r.evidence,
      capacity_juniors: r.capacity,
      blocker: r.ready ? null : { what: r.what, why: r.why, who: r.who, action: r.action },
      profile: profileView(truck),
      /* Every truck this driver could bring, so a screen can offer the choice. */
      truck_count: list.length,
      trucks: readied.map((x) => ({
        truck_id: x.t.id,
        described_as: x.t.described_as ||
          [x.t.year, x.t.make, x.t.model].filter(Boolean).join(' ') || 'Truck',
        capacity_juniors: x.r.capacity,
        capacity_evidence: x.r.evidence,
        ready: x.r.ready
      }))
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

  /* EDIT A TRUCK, OR ADD ANOTHER ONE (5.0H.56, Part 8).
   *
   * This used to load "the driver's truck" and update it, which was the only
   * possible behaviour when a driver could have one. Now that a driver can have
   * two, the same call has to be able to mean either thing — and the caller has
   * to say which, because guessing would either silently overwrite somebody's
   * first truck or quietly create a duplicate of it.
   *
   *   truck_id given   edit that truck
   *   add: true        add another one to this driver
   *   neither          edit the driver's only truck, which is what every
   *                    existing caller means and how the phone form behaves
   */
  const driverId = String(body.driver_id).trim();
  let existing = null;
  if (body.truck_id) {
    existing = await db.prepare(
      `SELECT * FROM trucks WHERE id = ? AND active = 1`
    ).bind(String(body.truck_id).trim()).first();
    if (!existing) return badRequest('No such truck.');
    if (existing.driver_id !== driverId) {
      return badRequest('That truck is not on this driver’s list.');
    }
  } else if (!body.add) {
    const all = await allTrucksByDriver(db);
    const list = all.get(driverId) || [];
    /* With several trucks and no id, there is no "their truck" to edit. */
    if (list.length > 1) {
      return badRequest('This driver has ' + list.length + ' trucks. Say which one ' +
        '(truck_id), or pass add:true to add another.');
    }
    existing = list[0] || null;
  }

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

  const saved = await db.prepare(
    `SELECT * FROM trucks WHERE id = ?`).bind(built.truckId).first();
  return ok({ truck_id: built.truckId, profile: profileView(saved),
    readiness: readiness(saved) });
});
