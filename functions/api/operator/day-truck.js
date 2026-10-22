/* /api/operator/day-truck — which truck is this driver bringing on Saturday?
 *
 * ONE QUESTION, ONE TAP (5.0H.56, Parts 10-12).
 *
 * A driver with one truck is never asked. There is nothing to decide, and
 * putting a choice in front of somebody who has no choice is exactly the
 * routine work this product exists to remove.
 *
 * A driver with two is asked once, on the day, right where the availability
 * answer was given. Which truck it is changes how much fits, which changes the
 * reloads, the paid hours and sometimes whether a customer's window can be
 * kept — so it is a planning input, not a preference.
 *
 * WHAT THIS REFUSES TO DO, and why it matters more than it looks:
 *
 *   It will not pick a truck. Not the biggest, not the last one used, not the
 *   one the model likes. Driving somebody else's vehicle is a permission a
 *   person gives — the father whose Silverado it is may or may not have said
 *   yes this Saturday, and no amount of arithmetic knows that. So an unanswered
 *   driver resolves to NO TRUCK and the day fails closed with a question,
 *   rather than quietly planning against a vehicle nobody promised.
 *
 *   GET  ?date=YYYY-MM-DD          who needs asking, and what their options are
 *   POST { date, driver_id, truck_id }   one choice
 *   POST { date, driver_id, clear: true } undo it
 */

import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { repairInBackground } from '../../_lib/route-repair-auto.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { allTrucksByDriver, dayTruckChoices, readiness, chosenByWords } from '../../_lib/trucks.mjs';
import { recordTruckSwitch, WOOD_ANSWERS } from '../../_lib/truck-switch.mjs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);

  const url = new URL(context.request.url);
  const date = String(url.searchParams.get('date') || '').trim();
  if (!DATE.test(date)) return badRequest('Which day?');

  const all = await allTrucksByDriver(db);
  const chosen = await dayTruckChoices(db, date);

  /* Only drivers who said they can drive matter here. Asking which truck
     somebody is bringing on a day they are not driving is noise. */
  const { results: saidYes = [] } = await db.prepare(
    `SELECT a.driver_id, d.display_name
       FROM driver_availability a JOIN drivers d ON d.id = a.driver_id
      WHERE a.delivery_date = ? AND UPPER(a.response) = 'YES' AND d.active = 1
      ORDER BY d.display_name`
  ).bind(date).all().catch(() => ({ results: [] }));

  const drivers = saidYes.map((d) => {
    const list = all.get(d.driver_id) || [];
    const pick = chosen.get(d.driver_id);
    const resolved = pick
      ? list.find((t) => t.id === pick.truck_id) || null
      : (list.length === 1 ? list[0] : null);
    return {
      driver_id: d.driver_id,
      driver_name: d.display_name,
      truck_count: list.length,
      /* The three states a screen has to draw differently. */
      state: list.length === 0 ? 'NO_TRUCK'
        : (resolved ? (list.length === 1 ? 'ONLY_TRUCK' : 'CHOSEN') : 'NEEDS_CHOICE'),
      chosen_truck_id: resolved ? resolved.id : null,
      chosen_by: pick ? pick.chosen_by : (list.length === 1 ? 'AUTO_ONLY_TRUCK' : null),
      /* "Lowell chose" when the driver answered on his phone (truck-pick-1); the choice plans the same either way. */
      chosen_by_words: pick && resolved ? chosenByWords(pick.chosen_by, d.display_name) : null,
      options: list.map((t) => {
        const r = readiness(t);
        return {
          truck_id: t.id,
          described_as: t.described_as ||
            [t.year, t.make, t.model].filter(Boolean).join(' ') || 'Truck',
          capacity_juniors: r.capacity,
          capacity_evidence: r.evidence,
          ready: r.ready,
          blocker: r.ready ? null : r.what
        };
      })
    };
  });

  const needing = drivers.filter((d) => d.state === 'NEEDS_CHOICE');
  return ok({
    date,
    drivers,
    needs_choice: needing.length,
    /* One sentence a screen can print without composing it itself. */
    says: needing.length === 0
      ? 'Every driver who can drive has a truck.'
      : needing.length + ' driver' + (needing.length === 1 ? '' : 's') +
        ' ha' + (needing.length === 1 ? 's' : 've') + ' more than one truck. ' +
        'Choose which one is coming before the day is planned.'
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const actorId = (actor && actor.identity) || 'operator';

  const body = await readJson(context.request);
  const date = String(body.date || '').trim();
  const driverId = String(body.driver_id || '').trim();
  if (!DATE.test(date)) return badRequest('Which day?');
  if (!driverId) return badRequest('Which driver?');

  const ts = nowIso();

  /* UNDOING A CHOICE IS A REAL ACTION. A driver who turns out not to have his
     father's truck after all needs the day to go back to asking, not to keep
     planning against a vehicle that is not coming. */
  if (body.clear) {
    await db.prepare(
      `DELETE FROM driver_day_truck
        WHERE delivery_date = ? AND driver_id = ? AND practice_session_id IS NULL`
    ).bind(date, driverId).run();
    await audit(db, { actorType: 'OPERATOR', actorId, action: 'DAY_TRUCK_CLEARED',
      entityType: 'driver', entityId: driverId, after: { date } });
    return ok({ date, driver_id: driverId, cleared: true });
  }

  const truckId = String(body.truck_id || '').trim();
  if (!truckId) return badRequest('Which truck?');

  /* THE TRUCK HAS TO BE THIS DRIVER'S. Otherwise a mistyped id would plan a
     Saturday around somebody else's vehicle. */
  const truck = await db.prepare(
    `SELECT * FROM trucks WHERE id = ? AND active = 1 AND practice_session_id IS NULL`
  ).bind(truckId).first();
  if (!truck) return notFound('No such truck.');
  if (truck.driver_id !== driverId) {
    return badRequest('That truck is not on this driver’s list.');
  }

  /* IS THIS A CHOICE, OR A SWITCH? (5.0H.59, Phase 2A)

     Before the day is approved, picking a truck is just picking a truck. Once
     the day is sent and the driver has left the barn, changing it is a
     different event entirely: there is wood in the old truck, a route sized
     against the old truck's capacity, and customers expecting it.

     The software cannot work out what happened to the wood. Only the person
     who moved it — or did not — can say. So a switch during a live day must
     say, and until it does the new truck is treated as carrying nothing that
     can be promised to anybody. */
  const prior = await db.prepare(
    `SELECT truck_id FROM driver_day_truck
      WHERE delivery_date = ? AND driver_id = ? AND practice_session_id IS NULL`
  ).bind(date, driverId).first();
  const changingTruck = !!(prior && prior.truck_id && prior.truck_id !== truckId);

  const switchInfo = changingTruck
    ? await recordTruckSwitch(db, {
        date, driverId,
        fromTruckId: prior.truck_id, toTruckId: truckId,
        wood: body.wood, transferredJe: body.transferred_je,
        actorType: 'OPERATOR', actorId, note: body.note
      })
    : null;

  if (switchInfo && switchInfo.error) {
    return badRequest(switchInfo.error, {
      needs_wood_answer: true,
      from_truck_id: prior.truck_id, to_truck_id: truckId,
      answers: WOOD_ANSWERS
    });
  }

  /* One choice per driver per day: a new answer replaces the old one rather
     than accumulating, so "which truck is he bringing" always has one answer. */
  await db.prepare(
    `DELETE FROM driver_day_truck
      WHERE delivery_date = ? AND driver_id = ? AND practice_session_id IS NULL`
  ).bind(date, driverId).run();

  await db.prepare(
    `INSERT INTO driver_day_truck
       (id, delivery_date, driver_id, truck_id, chosen_by, chosen_at, actor_id, note)
     VALUES (?,?,?,?,?,?,?,?)`
  ).bind(newId('dtr'), date, driverId, truckId,
    String(body.chosen_by || 'OPERATOR_CHOSE'), ts, actorId,
    String(body.note || '').trim() || null).run();

  await audit(db, { actorType: 'OPERATOR', actorId, action: 'DAY_TRUCK_CHOSEN',
    entityType: 'driver', entityId: driverId,
    after: { date, truck_id: truckId, described_as: truck.described_as || null } });

  /* A DIFFERENT TRUCK ON A SENT DAY IS A FEASIBILITY CHANGE (ST1): the day is checked for a repair
     in the background and any change waits for Lyle's review. The sent route is not touched here. */
  await repairInBackground(context, date, 'TRUCK_CHANGED', driverId);

  const r = readiness(truck);
  return ok({
    date, driver_id: driverId, truck_id: truckId,
    described_as: truck.described_as ||
      [truck.year, truck.make, truck.model].filter(Boolean).join(' ') || 'Truck',
    capacity_juniors: r.capacity,
    capacity_evidence: r.evidence,
    /* Choosing a truck changes what fits, so anything already planned for this
       day is now planned against the wrong vehicle. Said plainly rather than
       left for somebody to discover at the barn. */
    /* A SWITCH SAYS MORE THAN A CHOICE DOES. */
    switched: switchInfo ? {
      from_truck_id: switchInfo.from_truck_id,
      wood: switchInfo.wood,
      transferred_je: switchInfo.transferred_je,
      says: switchInfo.says
    } : null,
    note: switchInfo
      ? switchInfo.says
      : 'Plan the day again if it was already planned — how much fits has changed.'
  });
});
