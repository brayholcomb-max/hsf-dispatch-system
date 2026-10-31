/* /api/driver/day-truck — which of HIS trucks is the driver bringing on a day? (truck-pick-1, owner 2026-10-21)
 *
 * Lowell texted "I'll be taking my dad's truck for the deliveries, which is a 2018 Chevrolet Silverado 1500". The
 * owner: "He should be able to select which truck he's choosing when he goes into the app." So the driver answers
 * the same question the Operator's /api/operator/day-truck answers, into the same row (driver_day_truck), and the
 * planner, the sent-day checks and both apps read one answer.
 *
 * THE SAME PHILOSOPHY AS THE OPERATOR'S ENDPOINT, from the driver's side:
 *
 *   One truck: nothing to ask. GET says `ask: false` and the app shows nothing new.
 *   Two or more: he is asked, and only he (or Lyle) answers. Nothing here picks a truck for him.
 *   Only his own trucks. A truck id that is somebody else's is refused, never re-pointed.
 *   A truck that is not on his list yet ("A different truck") is added to his list through the one profile write
 *   path (writeProfileStatements), with capacity UNKNOWN unless the bed he typed lets the model estimate it, so
 *   next time it is a button. UNKNOWN still means no work is planned on it: the day fails closed, visibly.
 *
 * A CHANGE ON A SENT DAY IS NOT A REPLAN. The switch is recorded exactly as the Operator's is (truck-switch.mjs:
 * truck_switches + TRUCK_SWITCHED, and the wood question once the truck has left the barn), and the day goes to
 * the existing repair check as TRUCK_CHANGED, a review trigger: any change it proposes waits for Lyle (REVIEW
 * REPAIR). The sent route itself is not touched here.
 *
 * PRACTICE writes nothing real. A choice made with `practice: true` (or a practice_session_id) is kept in the
 * practice scope of driver_day_truck, which every real reader excludes (practice_session_id IS NULL), and a
 * practice "different truck" adds nothing to the fleet.
 *
 *   GET  ?date=YYYY-MM-DD                         his trucks, whether to ask, and the current choice
 *   POST { date, truck_id }                       he is bringing this one
 *   POST { date, new_truck: { year, make, model, ... } }   one that is not on his list yet
 *        optional: wood (TRANSFERRED | RELOADED | UNKNOWN) once he has left the barn, note, practice */

import { handler, ok, badRequest, unauthorized, forbidden, notFound, readJson, requireDb } from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { repairInBackground } from '../../_lib/route-repair-auto.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import {
  allTrucksByDriver, dayTruckChoices, readiness, describeTruck, planningCapacityOf,
  validateProfile, writeProfileStatements
} from '../../_lib/trucks.mjs';
import { recordTruckSwitch, WOOD_ANSWERS } from '../../_lib/truck-switch.mjs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PRACTICE_SCOPE = 'DRIVER_PRACTICE';

/* The words a driver uses for a truck, and the shape the app draws a button from. */
function option(t) {
  const r = readiness(t);
  return {
    truck_id: t.id,
    described_as: describeTruck(t),
    capacity_juniors: r.capacity,
    capacity_evidence: r.evidence,
    ready: r.ready
  };
}

/* "2018 chevrolet silverado 1500" and "2018 Chevrolet  Silverado 1500" are the same truck. */
const sameWords = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const identity = (t) => sameWords([t.year, t.make, t.model].filter(Boolean).join(' '));

async function sentRoute(db, driverId, date) {
  return db.prepare(
    `SELECT id, status, version, approved_truck_id FROM routes
      WHERE driver_id = ? AND route_date = ? AND status = 'APPROVED'
        AND practice_session_id IS NULL AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'
      ORDER BY version DESC LIMIT 1`
  ).bind(driverId, date).first().catch(() => null);
}

async function who(context) {
  const db = requireDb(context.env);
  const g = await driverGuard(context, db);
  if (g.error === 'UNAUTHORIZED') return { denied: unauthorized(g.message) };
  if (g.error) return { denied: forbidden(g.message) };
  const driver = await db.prepare(`SELECT id, display_name FROM drivers WHERE id = ?`).bind(g.driverId).first();
  if (!driver) return { denied: forbidden('That driver is no longer on the roster') };
  return { db, driver };
}

async function view(db, driverId, date, { practiceSessionId = null } = {}) {
  const list = (await allTrucksByDriver(db)).get(driverId) || [];
  const pick = (await dayTruckChoices(db, date, { practiceSessionId })).get(driverId) || null;
  const chosen = pick ? list.find((t) => t.id === pick.truck_id) || null : null;
  const route = await sentRoute(db, driverId, date);
  return {
    date,
    /* NEVER ASK A QUESTION THAT HAS ONE ANSWER (owner rule). */
    ask: list.length >= 2,
    state: list.length === 0 ? 'NO_TRUCK'
      : (list.length === 1 ? 'ONLY_TRUCK' : (chosen ? 'CHOSEN' : 'NEEDS_CHOICE')),
    trucks: list.map(option),
    chosen: chosen ? { ...option(chosen), chosen_by: pick.chosen_by, chosen_at: pick.chosen_at } : null,
    sent: !!route
  };
}

export const onRequestGet = handler(async (context) => {
  const w = await who(context);
  if (w.denied) return w.denied;
  const url = new URL(context.request.url);
  const date = String(url.searchParams.get('date') || '').trim();
  if (!DATE.test(date)) return badRequest('Which day?');
  const practice = url.searchParams.get('practice') === '1' ? PRACTICE_SCOPE : null;
  return ok(await view(w.db, w.driver.id, date, { practiceSessionId: practice }));
});

export const onRequestPost = handler(async (context) => {
  const w = await who(context);
  if (w.denied) return w.denied;
  const { db, driver } = w;
  const driverId = driver.id;

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const date = String(body.date || '').trim();
  if (!DATE.test(date)) return badRequest('Which day?');
  /* A day that is over keeps the truck it was worked in: evidence is attributed by it. */
  if (date < businessToday()) return badRequest('That day is over. The truck it was worked in stays as it was.');

  const practice = !!(body.practice || body.practice_session_id);
  const note = String(body.note || '').trim() || null;
  const list = (await allTrucksByDriver(db)).get(driverId) || [];

  /* ---- Which truck: one on his list, or one he is adding ---- */
  let truck = null;
  let added = false;
  if (body.new_truck && typeof body.new_truck === 'object') {
    const n = body.new_truck;
    const typed = { year: n.year, make: n.make, model: n.model };
    if (!String(typed.year || '').trim() || !String(typed.make || '').trim() || !String(typed.model || '').trim()) {
      return badRequest('Type the year, make and model of the truck.');
    }
    /* Already on his list: it is a choice, not a new truck. */
    truck = list.find((t) => identity(t) && identity(t) === identity(typed)) || null;
    if (!truck) {
      if (practice) {
        return ok({ date, practice: true, recorded: false,
          says: 'Practice: nothing was added or recorded. On a real day this truck goes on your list.' });
      }
      const name = [n.year, n.make, n.model].map((x) => String(x || '').trim()).filter(Boolean).join(' ');
      /* The profile write path every truck goes through. No capacity_evidence is sent, so it is UNKNOWN, or a
         MODEL_ESTIMATE when a full bed was measured: never a number the driver had to make up. */
      const payload = {
        driver_id: driverId, name,
        year: n.year, make: n.make, model: n.model, trim: n.trim, cab_style: n.cab_style,
        bed_description: n.bed_description, driver_notes: n.driver_notes, max_payload_note: n.max_payload_note,
        bed_length_in: n.bed_length_in, bed_width_in: n.bed_width_in, side_height_in: n.side_height_in
      };
      const invalid = validateProfile(payload);
      if (invalid) return badRequest(invalid);
      const built = writeProfileStatements(db, payload, { actorType: 'DRIVER', actorId: driverId, existing: null });

      /* HIS OTHER SENT DAYS KEEP THEIR TRUCK. With one truck nobody was asked, and every sent route was built on
         it. A second truck makes "which one" a real question, and an unanswered question fails a day closed, so
         a route already sent on his only truck would stop being plannable the moment he added his father's.
         Those days are recorded as what they were: his only truck at the time (AUTO_ONLY_TRUCK). Days not sent
         yet are asked, as they should be. */
      if (list.length === 1) {
        const { results: sentDays = [] } = await db.prepare(
          `SELECT DISTINCT route_date AS d FROM routes
            WHERE driver_id = ? AND status = 'APPROVED' AND route_date >= ? AND route_date != ?
              AND practice_session_id IS NULL AND approved_truck_id = ?`
        ).bind(driverId, businessToday(), date, list[0].id).all().catch(() => ({ results: [] }));
        for (const row of sentDays) {
          built.statements.push(db.prepare(
            `INSERT OR IGNORE INTO driver_day_truck
               (id, delivery_date, driver_id, truck_id, chosen_by, chosen_at, actor_id, note)
             VALUES (?,?,?,?,?,?,?,?)`
          ).bind(newId('dtr'), row.d, driverId, list[0].id, 'AUTO_ONLY_TRUCK', nowIso(), 'system',
            'His only truck when this day was sent; kept when he added another.'));
        }
      }
      try {
        await db.batch(built.statements);
      } catch (err) {
        return badRequest(String((err && err.message) || err), { changed: false });
      }
      truck = await db.prepare(`SELECT * FROM trucks WHERE id = ?`).bind(built.truckId).first();
      added = true;
    }
  } else {
    const truckId = String(body.truck_id || '').trim();
    if (!truckId) return badRequest('Which truck?');
    const row = await db.prepare(
      `SELECT * FROM trucks WHERE id = ? AND active = 1 AND practice_session_id IS NULL`
    ).bind(truckId).first();
    if (!row) return notFound('No such truck.');
    /* ONLY HIS OWN. A phone cannot plan somebody's Saturday around another driver's vehicle. */
    if (row.driver_id !== driverId) return forbidden('That truck is not on your list.');
    truck = row;
  }

  const truckId = truck.id;
  const said = describeTruck(truck);

  /* ---- PRACTICE: its own scope, never a real row ---- */
  if (practice) {
    const scope = String(body.practice_session_id || PRACTICE_SCOPE);
    await db.batch([
      db.prepare(`DELETE FROM driver_day_truck WHERE delivery_date = ? AND driver_id = ? AND practice_session_id = ?`)
        .bind(date, driverId, scope),
      db.prepare(
        `INSERT INTO driver_day_truck
           (id, delivery_date, driver_id, truck_id, chosen_by, chosen_at, actor_id, note, practice_session_id)
         VALUES (?,?,?,?,?,?,?,?,?)`
      ).bind(newId('dtr'), date, driverId, truckId, 'DRIVER_CHOSE', nowIso(), driverId, note, scope)
    ]);
    return ok({ date, practice: true, recorded: false, truck_id: truckId, described_as: said,
      says: 'Practice: nothing real was recorded.' });
  }

  const prior = await db.prepare(
    `SELECT truck_id, chosen_by FROM driver_day_truck
      WHERE delivery_date = ? AND driver_id = ? AND practice_session_id IS NULL`
  ).bind(date, driverId).first();
  const route = await sentRoute(db, driverId, date);

  /* The same answer again (a retry from a dead spot, or a second tap) is not a change. */
  if (prior && prior.truck_id === truckId && !added) {
    return ok({ ...(await view(db, driverId, date)), recorded: true, unchanged: true, added_to_list: false, review: false,
      says: 'Got it. Truck: ' + said + '.' });
  }

  /* WHAT THE DAY WAS BUILT ON. With no earlier choice, a sent route was built on the truck it was approved
     against (his only truck at the time), so moving off it is a switch all the same. */
  const fromTruckId = (prior && prior.truck_id) || (route && route.approved_truck_id) || null;
  const changingTruck = !!(fromTruckId && fromTruckId !== truckId);

  const switchInfo = changingTruck
    ? await recordTruckSwitch(db, {
        date, driverId, fromTruckId, toTruckId: truckId,
        wood: body.wood, transferredJe: body.transferred_je,
        actorType: 'DRIVER', actorId: driverId, note
      })
    : null;
  if (switchInfo && switchInfo.error) {
    return badRequest(switchInfo.error, {
      needs_wood_answer: true, from_truck_id: fromTruckId, to_truck_id: truckId, answers: WOOD_ANSWERS
    });
  }

  /* One choice per driver per day, as the Operator's endpoint writes it. */
  await db.batch([
    db.prepare(`DELETE FROM driver_day_truck WHERE delivery_date = ? AND driver_id = ? AND practice_session_id IS NULL`)
      .bind(date, driverId),
    db.prepare(
      `INSERT INTO driver_day_truck
         (id, delivery_date, driver_id, truck_id, chosen_by, chosen_at, actor_id, note)
       VALUES (?,?,?,?,?,?,?,?)`
    ).bind(newId('dtr'), date, driverId, truckId, 'DRIVER_CHOSE', nowIso(), driverId, note)
  ]);

  const fromTruck = fromTruckId ? list.find((t) => t.id === fromTruckId) || null : null;
  const capBefore = fromTruck ? planningCapacityOf(fromTruck) : null;
  const capAfter = planningCapacityOf(truck);
  const capacityChanged = changingTruck && capBefore !== capAfter;

  await audit(db, { actorType: 'DRIVER', actorId: driverId, action: 'DAY_TRUCK_CHOSEN',
    entityType: 'driver', entityId: driverId,
    before: prior ? { truck_id: prior.truck_id, chosen_by: prior.chosen_by } : null,
    after: { date, truck_id: truckId, described_as: said, chosen_by: 'DRIVER_CHOSE', added_to_list: added,
             day_was_sent: !!route, capacity_changed: capacityChanged } });

  /* A DIFFERENT TRUCK ON A SENT DAY GOES TO LYLE, NEVER STRAIGHT ONTO THE ROUTE. TRUCK_CHANGED is a review trigger
     (route-repair-auto.mjs): the repair is worked out in the background and any change waits for him. */
  const review = !!(route && changingTruck);
  if (changingTruck) await repairInBackground(context, date, 'TRUCK_CHANGED', driverId);

  const unknown = !readiness(truck).ready;
  const says = 'Got it. Truck: ' + said + '.' +
    (review ? ' Your route was made for your other truck, so Mr. Ashcroft will check it. Nothing on it changes until he does.' : '') +
    (unknown ? ' HSF does not know yet how much fits in it, so Mr. Ashcroft will check before he plans your day.' : '');

  return ok({
    ...(await view(db, driverId, date)),
    recorded: true,
    added_to_list: added,
    review,
    capacity_changed: capacityChanged,
    switched: switchInfo ? { from_truck_id: switchInfo.from_truck_id, wood: switchInfo.wood, says: switchInfo.says } : null,
    says
  });
});
