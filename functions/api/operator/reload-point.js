/* CHANGE WHERE ONE RELOAD HAPPENS (5.0H.49, Parts 15-19, 26-27).
 *
 * Harlan sometimes drives the wood out to a driver rather than making the driver
 * drive back for it. This is how he says so.
 *
 * WHAT THIS IS NOT. It is not a second planner, and it is not a preference the
 * optimizer weighs up. The choice is pinned, the SAME planner and the SAME
 * schedule evaluator re-plan the day around it, and what comes back is a real
 * route with real times — or a refusal naming the customer it would make late.
 *
 * WHAT IT REFUSES TO SAY. That it saves money. Meeting a driver across town
 * moves paid driver minutes and this reports that, but Harlan's own trip out
 * there is not modelled anywhere in HSF, so the business arithmetic is
 * genuinely unknown. A screen that quietly presented the driver's half as the
 * whole would be telling the owner his own time is free.
 *
 *   POST { date, driver_id, load_index, location: 'BARN' }
 *   POST { date, driver_id, load_index, location: 'ELSEWHERE',
 *          address, label?, ready_by?, confirm? }
 */

import { handler, ok, badRequest, readJson, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { loadInputs } from '../../_lib/day-inputs.mjs';
import { homeBasePoint } from '../../_lib/home-base.mjs';
import { computeTravelMatrix, orderMatrixPoint } from '../../_lib/geo-adapter.mjs';
import { buildOptInput, recommendPlan, defaultAssumptions } from '../../_lib/optimizer/adapter.mjs';
import { judgeOrders } from '../../_lib/priority.mjs';
import { commitmentInterval } from '../../_lib/commitments.mjs';
import { routeView } from '../../_lib/route-view.mjs';
import { resolveReloadPoint, reloadChoicesFor, planningShape, readyByMinutes,
         effectOfChoice, DEFAULT_RELOAD } from '../../_lib/reload-points.mjs';

const nowIso = () => new Date().toISOString();

/** Plan the day exactly as the plan screen does, with a given set of choices. */
async function planWith(env, db, date, choices) {
  const { std, orders, planDrivers, trucks, availability } = await loadInputs(db, date);
  if (!orders.length) return null;
  const judgements = await judgeOrders(db, orders, date, commitmentInterval);
  const shape = planningShape(choices, orders.length + 1);
  const barn = await homeBasePoint(db);
  let matrix = null;
  if (barn) {
    const road = await computeTravelMatrix(env, db,
      [barn, ...orders.map(orderMatrixPoint),
       ...shape.points.map((p) => (
         typeof p.latitude === 'number' && typeof p.longitude === 'number'
           ? { latitude: p.latitude, longitude: p.longitude }
           : { address: p.address || '' }))],
      { mode: 'ROAD_NETWORK', screen: 'reload-point', date });
    if (road && road.ok && road.matrix) matrix = road.matrix;
    else if (road && road.fallback_matrix) matrix = road.fallback_matrix;
  }
  const plan = recommendPlan(buildOptInput({
    orders, drivers: planDrivers, trucks, availability, standards: std,
    loadPoint: { id: 'barn', name: 'The barn' }, assumptions: defaultAssumptions(),
    matrix, judgements,
    reloadPoints: shape.points, reloadPins: shape.pins
  }), { judgements });
  return plan;
}

/** Which customers a plan cannot keep its promise to. */
function brokenPromises(plan) {
  const view = routeView(plan, {});
  if (!view) return [];
  return view.drivers.flatMap((d) => d.stops)
    .filter((s) => s.committed && s.keeps_promise === false)
    .map((s) => ({ customer_name: s.customer_name, promised: s.time_commitment,
                   plan_expects: s.expected_window }));
}

export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;

  const body = (await readJson(context.request)) || {};

  const date = String(body.date || '').trim();
  const driverId = String(body.driver_id || '').trim();
  const loadIndex = Number(body.load_index);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('Which day?');
  if (!driverId) return badRequest('Which driver?');
  /* Load 1 is where the day starts. There is nothing to move. */
  if (!Number.isInteger(loadIndex) || loadIndex < 2) {
    return badRequest('A reload is load 2 onwards — load 1 is where the day starts.');
  }

  const before = await reloadChoicesFor(db, date);

  /* ---- back to the barn ------------------------------------------------- */
  if (String(body.location || '').toUpperCase() === 'BARN') {
    await db.prepare(
      `UPDATE reload_point_choices SET cleared_at = ?
        WHERE delivery_date = ? AND driver_id = ? AND load_index = ? AND cleared_at IS NULL`
    ).bind(nowIso(), date, driverId, loadIndex).run();
    const after = await reloadChoicesFor(db, date);
    const plan = await planWith(context.env, db, date, after);
    return ok({ changed: true, location: DEFAULT_RELOAD,
                headline: 'Load ' + loadIndex + ' goes back to the barn.',
                route_view: plan ? routeView(plan, { date }) : null });
  }

  /* ---- somewhere else ---------------------------------------------------- */
  /* Same gate and same ternary shape as every other test-header read in this
     codebase — tests/backend/test-controls.test.mjs recognises that shape and
     proves none of them can be reached in production. */
  const geoHeader = testControlsEnabled(context.env)
    ? context.request.headers.get('X-HSF-Test-Geocode') : null;
  const resolved = await resolveReloadPoint(context.env, db, {
    address: body.address, label: body.label,
    actor: (actor && actor.identity) || null,
    syntheticGeocode: geoHeader === '1'
  });
  if (!resolved.ok) {
    /* A reload nobody can drive to is refused here rather than discovered on
       Saturday morning. The owner's words are handed back so the retry starts
       from what he typed rather than from an empty box. */
    return ok({ changed: false, problem: resolved.problem, fix: resolved.fix,
                you_typed: String(body.address || '') });
  }

  const ready = readyByMinutes(body.ready_by);
  const candidate = before
    .filter((c) => !(c.driver_id === driverId && Number(c.load_index) === loadIndex))
    .concat([{ driver_id: driverId, load_index: loadIndex,
               load_point_id: resolved.point.id, label: resolved.point.name,
               address: resolved.point.address, latitude: resolved.point.latitude,
               longitude: resolved.point.longitude, place_id: resolved.point.place_id,
               ready_by_minutes: ready }]);

  /* PLAN IT BOTH WAYS BEFORE WRITING ANYTHING (Parts 26 and 27).

     A reload across town can push a hard window out of reach, and it can just
     as easily rescue one by removing a long trip home. Either way the owner
     finds out before it is his Saturday, not after. */
  const [withIt, atBarn] = await Promise.all([
    planWith(context.env, db, date, candidate),
    planWith(context.env, db, date, before)
  ]);
  if (!withIt) return badRequest('There is nothing planned on ' + date + ' to reload for.');

  const broken = brokenPromises(withIt);
  const effect = effectOfChoice(withIt, atBarn);

  if ((broken.length || withIt.objective.feasible === false) && !body.confirm) {
    return ok({
      changed: false,
      blocked: true,
      /* Plain language, and the customer's name in it. */
      headline: broken.length
        ? 'This reload location makes ' + broken.map((b) => b.customer_name).join(' and ') + ' late.'
        : 'This reload location does not leave enough of the day to finish.',
      detail: broken.map((b) => b.customer_name + ' was promised ' + b.promised +
        ' and the route would reach them ' + b.plan_expects + '.'),
      choices: [
        { action: 'CHOOSE_ANOTHER', says: 'Pick a different reload location' },
        { action: 'KEEP_BARN', says: 'Keep the barn for this reload' },
        { action: 'REVIEW_PLAN', says: 'Look at the whole day first' }
      ],
      effect
    });
  }

  await db.prepare(
    `UPDATE reload_point_choices SET cleared_at = ?
      WHERE delivery_date = ? AND driver_id = ? AND load_index = ? AND cleared_at IS NULL`
  ).bind(nowIso(), date, driverId, loadIndex).run();
  await db.prepare(
    `INSERT INTO reload_point_choices
       (id, delivery_date, driver_id, load_index, load_point_id, raw_input,
        ready_by_minutes, chosen_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind('rpc_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20),
         date, driverId, loadIndex, resolved.point.id, resolved.point.raw_input,
         ready, (actor && actor.identity) || null, nowIso()).run();

  const view = routeView(withIt, { date });
  const seg = view && view.drivers
    .flatMap((d) => d.segments.map((sg) => ({ d, sg })))
    .find((x) => x.d.driver_id === driverId && x.sg.load_number === loadIndex);

  return ok({
    changed: true,
    location: resolved.point.name,
    address: resolved.point.address,
    /* THE OWNER'S OBLIGATION, in one sentence, at the moment he takes it on. */
    headline: seg && seg.sg.leaves
      ? 'Load ' + loadIndex + ': ' + seg.d.driver_name + ' is expected at ' +
        resolved.point.name + ' around ' + seg.sg.loading_starts + '. Have the wood there by then.'
      : 'Load ' + loadIndex + ' now happens at ' + resolved.point.name + '.',
    driver_expected_at: seg ? seg.sg.loading_starts : null,
    leaves_at: seg ? seg.sg.leaves : null,
    effect,
    route_view: view
  });
});
