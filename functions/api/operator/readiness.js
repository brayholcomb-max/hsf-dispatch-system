/* /api/operator/readiness — one word per driver, and the checklist underneath.

   The Operator should not read fourteen items down a phone at 7am. They should
   see READY or NOT READY, and open the list only for the driver who is not.
   That is the whole design: the detail exists, and it is not in the way.

   The end-of-day half is exception-first for the same reason. A Saturday where
   everything came back should be an EMPTY list, not eight cards of green ticks
   — the only thing worth the Operator's attention is the moisture meter that
   is still in someone's truck.

     GET ?date=YYYY-MM-DD          → every driver's readiness + what is still out
     POST { driver_id, item_key, state, note, phase }  → Operator records one */

import { handler, ok, badRequest, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { readinessState, confirmStatements, outstandingCustody,
         DEPARTURE_ITEMS, RETURN_ITEMS } from '../../_lib/readiness.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { phoneReadinessForDay, currentDriverGeneration } from '../../_lib/phone-readiness.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date') || businessToday();

  /* Drivers who actually have work today — a readiness board listing eighteen
     roster names on a four-driver Saturday is noise. */
  const { results: working = [] } = await db.prepare(
    `SELECT DISTINCT d.id, d.display_name,
            (SELECT id FROM routes r WHERE r.driver_id = d.id AND r.route_date = ?
               AND r.status != 'CANCELED' LIMIT 1) AS route_id,
            (SELECT status FROM routes r WHERE r.driver_id = d.id AND r.route_date = ?
               AND r.status != 'CANCELED' LIMIT 1) AS route_status,
            (SELECT departed_at FROM route_departures dep
              WHERE dep.driver_id = d.id AND dep.delivery_date = ?) AS departed_at
       FROM drivers d
      WHERE d.active = 1 AND d.practice_session_id IS NULL
        AND (EXISTS (SELECT 1 FROM routes r WHERE r.driver_id = d.id
                       AND r.route_date = ? AND r.status != 'CANCELED')
          OR EXISTS (SELECT 1 FROM driver_availability a WHERE a.driver_id = d.id
                       AND a.delivery_date = ? AND a.response = 'YES'))
      ORDER BY d.display_name`
  ).bind(date, date, date, date, date).all();

  /* CAN THE PHONE LEAVE THE BARN WITH NO SIGNAL (FR1). Beside the checklist,
     not inside it: a phone is judged only against an APPROVED route, and an
     unreadable answer is null rather than a guess. */
  let phones = new Map();
  try {
    const gen = await currentDriverGeneration(context.env, context.request.url).catch(() => null);
    const rows = await phoneReadinessForDay(db, { date, currentGeneration: gen });
    phones = new Map(rows.map((p) => [p.driver_id, p]));
  } catch { phones = null; }

  const drivers = [];
  for (const d of working) {
    const state = await readinessState(db, d.id, date);
    drivers.push({
      driver_id: d.id, driver_name: d.display_name,
      route_id: d.route_id, route_status: d.route_status,
      departed: !!d.departed_at, departed_at: d.departed_at,
      ready: state.ready,
      /* The one word, and the one sentence behind it. */
      status: state.ready ? 'READY' : 'NOT READY',
      summary: state.summary,
      missing: state.missing,
      problems: state.problems,
      /* Present, but deliberately not the headline. */
      checklist: state.items,
      phone: phones ? (phones.get(d.id) || null) : null,
      phone_state: phones && phones.get(d.id) ? phones.get(d.id).state : null
    });
  }

  const stillOut = await outstandingCustody(db, date);

  return ok({
    delivery_date: date,
    drivers,
    ready_count: drivers.filter((d) => d.ready).length,
    not_ready: drivers.filter((d) => !d.ready).map((d) => ({
      driver_name: d.driver_name, summary: d.summary })),
    /* END OF DAY, EXCEPTION FIRST. */
    still_out: stillOut,
    all_returned: stillOut.length === 0,
    end_of_day: stillOut.length === 0
      ? 'Everything is back.'
      : stillOut.length + ' item(s) still out.',
    departure_items: DEPARTURE_ITEMS,
    return_items: RETURN_ITEMS,
    note: 'Departure readiness is same-day and per route. It is deliberately NOT ' +
      'the driver’s training status, which says whether they are qualified at all.'
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const driverId = String(body.driver_id || '').trim();
  const date = String(body.date || businessToday());
  const itemKey = String(body.item_key || '').trim().toUpperCase();
  const phase = String(body.phase || 'RETURN').toUpperCase();
  const state = String(body.state || 'CONFIRMED').toUpperCase();

  if (!driverId) return badRequest('driver_id is required');
  const known = (phase === 'RETURN' ? RETURN_ITEMS : DEPARTURE_ITEMS)
    .some((i) => i.key === itemKey);
  if (!known) return badRequest('Unknown checklist item');
  if (['CONFIRMED', 'PENDING', 'NOT_APPLICABLE', 'PROBLEM'].indexOf(state) === -1) {
    return badRequest('state must be CONFIRMED, PENDING, NOT_APPLICABLE or PROBLEM');
  }

  await db.batch(confirmStatements(db, {
    driverId, date, routeId: body.route_id || null, itemKey, state,
    note: body.note, phase, actorType: 'OPERATOR', actorId: actor.identity,
    writeKey: body.write_key
  }));

  const fresh = await readinessState(db, driverId, date);
  const stillOut = await outstandingCustody(db, date);
  return ok({ delivery_date: date, driver_id: driverId, ...fresh,
    still_out: stillOut, all_returned: stillOut.length === 0 });
});
