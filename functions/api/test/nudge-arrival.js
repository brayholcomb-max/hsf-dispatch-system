/* POST /api/test/nudge-arrival — move ONE synthetic stop's frozen planned
   arrival. TEST ONLY.

   WHY THIS HAD TO EXIST, and it is the same reason `backdate.js` does.

   The whole point of the 5.0H.67 customer-update rule is what it does NOT do:
   a stop that slides eleven minutes inside the window the customer already has
   must raise nothing, and one that moves outside it must raise exactly one
   card. Those two cases are the feature.

   Reaching them through the product would mean persuading the optimizer to
   produce a specific arrival time, twice, on demand — which tests the optimizer
   rather than the rule, and fails for reasons that have nothing to do with
   either. Without this the two assertions that matter simply did not run, and
   the suite reported PASSED while never once proving the thing it exists for.

   IT IS NOT A REPLAN. It moves the frozen baseline and nothing else, which is
   exactly the observable a replan would leave behind for this rule to read.

   In production HSF_TEST_CONTROLS is absent and this answers 404, which
   `/api/health` reports as `test_controls: false`. It also refuses any stop
   that does not belong to a synthetic ZZ driver, so even in a test environment
   it cannot be pointed at a real customer's Saturday. */

import { handler, ok, badRequest, notFound, readJson, requireDb, testControlsEnabled }
  from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';

export const onRequestPost = handler(async (context) => {
  if (!testControlsEnabled(context.env)) {
    return new Response('Not found', { status: 404 });
  }
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const stopId = String(body.route_stop_id || '').trim();
  if (!stopId) return badRequest('route_stop_id is required');

  const mins = Number(body.planned_arrival_min);
  if (!Number.isFinite(mins) || mins < 0 || mins > 1439) {
    return badRequest('planned_arrival_min must be minutes from midnight, 0–1439');
  }

  const stop = await db.prepare(
    `SELECT s.id, s.planned_arrival_min, d.display_name
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN drivers d ON d.id = r.driver_id
      WHERE s.id = ?`).bind(stopId).first();
  if (!stop) return notFound('No such route stop');

  /* SYNTHETIC ONLY, BY NAME. Every fixture driver in this repository is
     prefixed ZZ; nothing real is. */
  if (!/^ZZ /.test(String(stop.display_name || ''))) {
    return badRequest('That stop does not belong to a synthetic ZZ driver.');
  }

  const before = stop.planned_arrival_min;
  await db.prepare(`UPDATE route_stops SET planned_arrival_min = ? WHERE id = ?`)
    .bind(mins, stopId).run();
  return ok({ moved: true, route_stop_id: stopId, from: before, to: mins });
});
