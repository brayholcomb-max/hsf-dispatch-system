/* THE WOOD DOES NOT MOVE BY ITSELF (5.0H.59, Phase 2A).

   A driver changes trucks in the middle of a Saturday. His own truck will not
   start, or his father wants the Silverado back, or he came in with the wrong
   one. It happens, and until now HSF's answer to it was a sentence on a screen
   saying "Plan the day again".

   THE PARTS WERE ALREADY RIGHT AND WERE NOT JOINED UP. `route_load_events`
   knows which physical truck the WOOD went into. `routes.approved_truck_id`
   knows which truck the DAY was sized against. `driver_day_truck` knows which
   truck he says he is bringing. Migration 0051 wrote the distinction down: the
   three are the same until somebody swaps trucks at lunchtime.

   At lunchtime they stop being the same. The engine could already tell that the
   truck under the driver was not the truck the wood was loaded into —
   `canServeFromOnboard` returns `wrong_truck` — but nothing could tell it the
   wood had been MOVED. So a driver who transferred eight Juniors across in the
   barn yard was planned as though he had none, and a driver who did NOT move
   them was at risk of being planned as though he had.

   THREE ANSWERS, AND THE SOFTWARE CANNOT PICK BETWEEN THEM:

     TRANSFERRED  the remaining wood was physically moved across. The onboard
                  inventory follows him into the new truck.
     RELOADED     the new truck was loaded at the barn instead. Nothing from
                  the old load is on it.
     UNKNOWN      nobody said. FAIL CLOSED: the new truck can be planned for
                  what it will hold on a fresh load, and nothing already aboard
                  may be promised to anybody.

   WHAT A SWITCH IS NOT: retrospective. Completed deliveries keep the truck they
   were completed in. Capacity evidence stays attached to the physical truck
   that earned it — a load that fitted the Frontier proves nothing about the
   Silverado, and this must never train the new truck on the old one's fit.
   A switch is a statement about the REST of the day. */

import { newId, nowIso, audit } from './db.mjs';

export const WOOD_ANSWERS = [
  { value: 'TRANSFERRED',
    label: 'The wood was moved across',
    means: 'Whatever was still on the old truck is now on this one, and can still ' +
      'be delivered to the customers it was loaded for.' },
  { value: 'RELOADED',
    label: 'The new truck was loaded at the barn',
    means: 'Nothing from the old load is on this truck. The day is planned from ' +
      'what this truck is carrying now.' },
  { value: 'UNKNOWN',
    label: 'I do not know what happened to the wood',
    means: 'Nothing already loaded will be promised to anybody until somebody ' +
      'says. The route that is already out stays exactly as it is.' }
];

const VALID = WOOD_ANSWERS.map((a) => a.value);

export function saysAboutSwitch(wood, fromDescribed, toDescribed) {
  const from = fromDescribed || 'the old truck';
  const to = toDescribed || 'the new truck';
  if (wood === 'TRANSFERRED') {
    return 'The wood came across from ' + from + ' into ' + to +
      ', so the customers it was loaded for can still be delivered. ' +
      'Plan the day again — how much more fits has changed.';
  }
  if (wood === 'RELOADED') {
    return to + ' was loaded at the barn, so nothing from ' + from +
      ' is on it. Plan the day again.';
  }
  return 'Nobody has said what happened to the wood that was on ' + from +
    '. Until somebody does, nothing already loaded will be promised to a ' +
    'customer, and the route that is already out is left exactly as it is.';
}

/* RECORD A SWITCH, or refuse it for want of the one fact nobody else has.

   Returns `{ error }` when the day is live and no wood answer was given —
   which is a refusal to guess, not a refusal to change trucks. Returns the
   recorded switch otherwise. */
export async function recordTruckSwitch(db, {
  date, driverId, fromTruckId, toTruckId,
  wood, transferredJe = null, actorType = 'OPERATOR', actorId = null, note = null,
  now = Date.now()
}) {
  const answer = String(wood || '').trim().toUpperCase();

  /* HAS THE DAY STARTED? A truck changed the night before is a choice; one
     changed after the truck has left the barn is a switch with wood in it. */
  const departed = await db.prepare(
    `SELECT COUNT(*) AS n FROM route_load_events
      WHERE delivery_date = ? AND driver_id = ? AND event = 'LEFT_BARN'`
  ).bind(date, driverId).first().catch(() => ({ n: 0 }));
  const dayIsLive = Number((departed && departed.n) || 0) > 0;

  if (dayIsLive && VALID.indexOf(answer) === -1) {
    return {
      error: 'This driver has already left the barn in the other truck, so somebody ' +
        'has to say what happened to the wood that was on it. The app cannot work ' +
        'that out, and guessing either way sends a driver to a customer with nothing ' +
        'in the back or leaves good wood sitting in the wrong truck.'
    };
  }

  /* Before the day is live there is no wood to account for, and a plain change
     of mind should not demand a ceremony. */
  const settled = dayIsLive ? answer : 'RELOADED';

  const [fromTruck, toTruck] = await Promise.all([
    fromTruckId ? db.prepare(`SELECT * FROM trucks WHERE id = ?`).bind(fromTruckId).first() : null,
    db.prepare(`SELECT * FROM trucks WHERE id = ?`).bind(toTruckId).first()
  ]);
  const describe = (t) => t
    ? (t.described_as || [t.year, t.make, t.model].filter(Boolean).join(' ') || 'that truck')
    : null;

  const ts = nowIso();
  const id = newId('tsw');

  const statements = [
    db.prepare(
      `INSERT INTO truck_switches
         (id, delivery_date, driver_id, from_truck_id, to_truck_id, wood,
          transferred_je, switched_at, actor_type, actor_id, note, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(id, date, driverId, fromTruckId || null, toTruckId, settled,
      settled === 'TRANSFERRED' && transferredJe !== null && transferredJe !== undefined
        ? Number(transferredJe) : null,
      ts, actorType, actorId, note ? String(note).trim() : null, ts)
  ];

  /* THE SWITCH ROW IS THE RECORD, AND NOTHING ELSE IS REWRITTEN.

     A first version of this moved the wood by UPDATEing `route_load_events`
     with a `moved_to_truck_id`. The database refused it — migration 0029's
     trigger makes that table append-only — and the refusal was right. A load
     event is the record of something that happened at a moment: the truck it
     names is the truck that physically carried that load, and it is what
     capacity learning is attributed by. A load that fitted the Frontier proves
     nothing about the Silverado, and it must go on saying Frontier for ever.

     So the transfer is its own fact, in its own table, and the inventory reads
     the two together. The append-only guarantee is worth more than the
     convenience of one UPDATE. */
  await db.batch(statements);

  await audit(db, {
    actorType, actorId: actorId || 'system', action: 'TRUCK_SWITCHED',
    entityType: 'driver', entityId: driverId,
    before: { truck_id: fromTruckId || null, described_as: describe(fromTruck) },
    after: { date, truck_id: toTruckId, described_as: describe(toTruck),
             wood: settled, transferred_je: transferredJe, day_was_live: dayIsLive }
  });

  return {
    id, date, driver_id: driverId,
    from_truck_id: fromTruckId || null, to_truck_id: toTruckId,
    from_described_as: describe(fromTruck), to_described_as: describe(toTruck),
    wood: settled,
    transferred_je: settled === 'TRANSFERRED' ? transferredJe : null,
    day_was_live: dayIsLive,
    switched_at: ts,
    says: saysAboutSwitch(settled, describe(fromTruck), describe(toTruck))
  };
}

/* Every switch on a day, so the planner and the screens can both see that the
   truck under a driver is not the one his route was sized against. */
export async function switchesFor(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT * FROM truck_switches
      WHERE delivery_date = ? AND practice_session_id IS NULL
      ORDER BY driver_id, switched_at`
  ).bind(date).all().catch(() => ({ results: [] }));
  const byDriver = new Map();
  for (const r of results) {
    if (!byDriver.has(r.driver_id)) byDriver.set(r.driver_id, []);
    byDriver.get(r.driver_id).push(r);
  }
  return byDriver;
}

/* THE ONE QUESTION THE PLANNER ASKS: may anything already aboard be promised
   to a customer? Only when somebody said the wood came across. */
export function onboardIsPromisable(switches) {
  if (!switches || !switches.length) return true;      // no switch: ordinary day
  const last = switches[switches.length - 1];
  return String(last.wood).toUpperCase() === 'TRANSFERRED';
}
