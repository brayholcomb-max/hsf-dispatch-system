/* /api/operator/trucks — inspect and correct a truck profile.

   The Operator's question is never "what is in the trucks table". It is "why
   is Saturday blocked, and what do I do about it" — so this returns the
   evidence, the note, who claimed it and when, alongside the readiness verdict
   the planner and approval actually use. Same service, same answer.

     GET                        → every active driver with their truck readiness
     POST { driver_id, ... }    → create or correct one profile */

import { handler, ok, badRequest, readJson, requireDb } from '../../_lib/http.mjs';
import { refreshStaffingInBackground } from '../../_lib/staffing-refresh.mjs';
import { eventsInBackground } from '../../_lib/operator-events.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { repairInBackground } from '../../_lib/route-repair-auto.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { DRIVES_SQL_BARE } from '../../_lib/roles.mjs';
import {
  validateProfile, writeProfileStatements, profileView, readiness,
  truckForDriver, trucksByDriver, allTrucksByDriver, chosenByWords,
  TRUCK_TYPES, TRUCK_SIZES, STACKING, COVER, EVIDENCE, baseCapacity
} from '../../_lib/trucks.mjs';
import { learnFromEvidence, qualityOf, CAPACITY_POLICY } from '../../_lib/capacity-learning.mjs';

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

  /* WHAT REAL LOADS HAVE SAID ABOUT EACH TRUCK (P2R). Derived here from the
     observations every time, with the same rule the planner's truck row was
     written by, so the Operator reads the reason and not just the number. */
  const { results: obs = [] } = await db.prepare(
    `SELECT truck_id, kind, je, fit_je, quality, cause, eligible, observed_at
       FROM capacity_observations`).all().catch(() => ({ results: [] }));
  const obsByTruck = new Map();
  for (const o of obs) {
    if (!obsByTruck.has(o.truck_id)) obsByTruck.set(o.truck_id, []);
    obsByTruck.get(o.truck_id).push(o);
  }
  const learningFor = (truck) => {
    const list = truck ? (obsByTruck.get(truck.id) || []) : [];
    if (!list.length) return null;
    const v = learnFromEvidence({ base: baseCapacity(truck), observations: list });
    const strong = list.filter((o) => Number(o.eligible) === 1 &&
      qualityOf(o) === CAPACITY_POLICY.QUALITY_HIGH).length;
    return {
      headline: v.concern === 'TRUCK_CAPACITY_MAY_BE_OFF' ? 'TRUCK CAPACITY MAY BE OFF'
        : v.concern === 'CONTRADICTORY_EVIDENCE' ? 'REAL LOADS DISAGREE'
        : v.working_je !== null ? 'PLANNED FROM REAL LOADS' : null,
      why: v.why || null,
      working_je: v.working_je,
      direction: v.direction,
      loads_recorded: list.length,
      strong_loads: strong,
      weak_loads: list.length - strong
    };
  };

  /* WHICH TRUCK EACH DRIVER IS BRINGING ON HIS NEXT DAYS (operator-walkthrough-fixes-1, finding 4): the roster card says
     "Sat, Oct 24: Dad's Silverado (Jake chose)" for a driver with more than one truck. The nearest two days from today. */
  const today = businessToday();
  const { results: picks = [] } = await db.prepare(
    `SELECT driver_id, delivery_date, truck_id, chosen_by FROM driver_day_truck
      WHERE delivery_date >= ? AND practice_session_id IS NULL ORDER BY delivery_date ASC`
  ).bind(today).all().catch(() => ({ results: [] }));
  const picksBy = new Map();
  for (const p of picks) {
    if (!picksBy.has(p.driver_id)) picksBy.set(p.driver_id, []);
    if (picksBy.get(p.driver_id).length < 2) picksBy.get(p.driver_id).push(p);
  }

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
      learning: learningFor(truck),
      /* Every truck this driver could bring, so a screen can offer the choice. */
      truck_count: list.length,
      trucks: readied.map((x) => ({
        truck_id: x.t.id,
        described_as: x.t.described_as ||
          [x.t.year, x.t.make, x.t.model].filter(Boolean).join(' ') || 'Truck',
        capacity_juniors: x.r.capacity,
        capacity_evidence: x.r.evidence,
        ready: x.r.ready,
        /* What it is, for the roster card: year make model, and the size words. */
        identity: profileView(x.t) ? profileView(x.t).identity || null : null
      })),
      day_trucks: (picksBy.get(d.id) || []).map((p) => {
        const t = list.find((x) => x.id === p.truck_id) || null;
        return { date: p.delivery_date, truck_id: p.truck_id,
          described_as: t ? (t.described_as || [t.year, t.make, t.model].filter(Boolean).join(' ') || 'Truck') : 'A truck no longer on his list',
          chosen_by_words: chosenByWords(p.chosen_by, d.display_name) };
      })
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
  /* A TRUCK'S RECORDED SIZE IS WHAT SENT LOADS WERE BUILT ON (ST1). Every upcoming sent day this
     driver is on is checked for a repair in the background; any change waits for Lyle's review.
     AFTER THE ANSWER, NOT BEFORE IT (operator-p0-operability-1): this read the sent days and started
     each check before replying, so saving a truck waited on planning bookkeeping. The checks still
     run, with the same triggers and the same review gate; the owner just gets his answer first. */
  const followUp = (async () => {
    try {
      const { results: sentDays = [] } = await db.prepare(
        `SELECT DISTINCT route_date AS d FROM routes WHERE driver_id = ? AND status = 'APPROVED' AND route_date >= ?
          ORDER BY route_date LIMIT 3`).bind(driverId, businessToday()).all();
      for (const r of sentDays) await repairInBackground(context, r.d, 'TRUCK_CHANGED', driverId);
    } catch { /* the truck edit itself stands */ }
  })();
  /* STAFFING FOLLOWS THE DAY (CR1): recomputed in the background only if what it
     depends on changed. See staffing-refresh.mjs. */
  eventsInBackground(context, db, { after: Promise.all([refreshStaffingInBackground(context, db), followUp]) });
  /* Where nothing can run after the response (no waitUntil), the work is finished before it. */
  if (typeof context.waitUntil !== 'function') await followUp;
  return ok({ truck_id: built.truckId, profile: profileView(saved),
    readiness: readiness(saved) });
});
