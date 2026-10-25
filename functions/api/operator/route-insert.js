/* POST /api/operator/route-insert — ADD A STOP TO ONE SENT ROUTE, AND MOVE NOBODY ELSE (planner-fit-1, owner 2026-10-24).
 *
 * WHY THIS EXISTS. Sunday 10/25: the owner arranged two extra Juniors for Lowell Hargrove (10:00 to 14:00, a hard end)
 * after the day had been sent. The only doors into a sent day were REVIEW REPAIR (a whole-day re-solve that is free to
 * move every other customer, after they had been texted a window) and the route-pins endpoint (which re-plans the
 * whole day to check one decision). Neither could say "put these two on Lowell, leave everybody else exactly as sent",
 * so the two deliveries lived off the app: no times, no barn slot, no money trail, recorded by hand at close-out.
 *
 * WHAT IT DOES. A PREVIEW. Given a driver, the orders to add (in that order) and the stop to put them after (or
 * first), it:
 *   1. takes the routes exactly as sent (committedPlan) and inserts the orders on that driver's route — or starts a
 *      route for him when he has none, provided the planner can plan him today (he said YES, the owner has not left
 *      him out, his truck has a capacity);
 *   2. times THAT route with the optimizer's own timing model (the same pins-only solve hand-order times use,
 *      manual-times.mjs), solved over every sent route plus the insertion, so the shared morning barn and the owner's
 *      barn load positions (barn-settings.mjs, two trucks at once since 10/24) are part of the answer;
 *   3. refuses, in words and writing nothing, when that route breaks a customer's promised time, runs past the
 *      driver's hard end or the barn return limit, overloads the truck, or cannot be timed in the order asked;
 *   4. otherwise issues a REPAIR plan artifact in which every OTHER route keeps its stops, its order and the planned
 *      times it was sent with, and the target route carries its new times.
 * Nothing is sent and no route changes here. The owner approves through POST /api/operator/plan APPROVE_ALL with
 * source REPAIR, which runs every approval check (stale inputs, whole day, protected work, prices, times) and writes
 * the new route version.
 *
 *   POST { date, driver_id, order_ids: [..], after_order_id: <order on his sent route> | null }
 */

import { handler, ok, badRequest, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { committedPlan } from '../../_lib/committed-plan.mjs';
import { loadInputs, dayTravelMatrix } from '../../_lib/day-inputs.mjs';
import { buildOptInput, recommendPlan, defaultAssumptions, clockFromMinutes } from '../../_lib/optimizer/adapter.mjs';
import { judgeOrders } from '../../_lib/priority.mjs';
import { commitmentInterval } from '../../_lib/commitments.mjs';
import { computeInputHash, eligibleOrderIds } from '../../_lib/day-commit.mjs';
import { issuePlanArtifact } from '../../_lib/plan-authority.mjs';
import { HAND_ORDER_BASIS } from '../../_lib/manual-times.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const refuse = (code, says, extra = {}) => fail(409, code, says, { inserted: false, ...extra });
const first = (name) => String(name || 'The driver').split(' ')[0];

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const date = String(body.date || '').trim();
  if (!DATE_RE.test(date)) return badRequest('date should look like 2026-10-25');
  const driverId = String(body.driver_id || '').trim();
  if (!driverId) return badRequest('driver_id is required');
  const orderIds = [...new Set((Array.isArray(body.order_ids) ? body.order_ids : [body.order_id])
    .map((x) => String(x || '').trim()).filter(Boolean))];
  if (!orderIds.length) return badRequest('Say which delivery to add (order_ids).');
  const afterId = body.after_order_id === null || body.after_order_id === undefined || body.after_order_id === ''
    ? null : String(body.after_order_id);

  /* ONLY A SENT DAY. Before it is sent the plan screen and the pins already arrange a day; this is for the day that
     is on the drivers' phones. */
  const sent = await committedPlan(db, date).catch(() => null);
  if (!sent || !(sent.assignments || []).length) {
    return refuse('NOT_SENT', 'This day has not been sent yet. Arrange it on ROUTES and approve it there.');
  }

  const inputs = await loadInputs(db, date);
  const driver = (inputs.planDrivers || []).find((d) => String(d.id) === driverId) || null;
  const named = (inputs.drivers || []).find((d) => String(d.id) === driverId) || null;
  if (!driver) {
    const excluded = inputs.crew && Array.isArray(inputs.crew.excluded) && inputs.crew.excluded.map(String).includes(driverId);
    return refuse('DRIVER_NOT_ON_DAY', (named ? first(named.display_name) : 'That driver') +
      (excluded ? ' is left out of this day’s crew. Put him back in the crew first.'
        : ' is not driving this day (no YES on file). Record his answer first.'), { reason: excluded ? 'EXCLUDED' : 'NO_YES' });
  }
  const plannable = (inputs.plannability || []).find((p) => String(p.driver_id) === driverId);
  if (plannable && !plannable.plannable) {
    return refuse('DRIVER_NOT_PLANNABLE', first(driver.display_name) + ' has no truck HSF can plan with today (' +
      String(plannable.kind || 'no capacity').toLowerCase().replace(/_/g, ' ') + '). Fix the truck first.', { reason: plannable.kind });
  }

  /* THE ORDERS: on this day, and on nobody's route yet. */
  const onDay = new Map((inputs.orders || []).map((o) => [String(o.id), o]));
  const onRoute = new Map();
  for (const a of sent.assignments) for (const st of a.stops || []) {
    if (String(st.status || '').toUpperCase() !== 'CANCELED') onRoute.set(String(st.order_id), a.driver_name || a.driver_id);
  }
  for (const id of orderIds) {
    if (onRoute.has(id)) {
      return refuse('ALREADY_ON_A_ROUTE', 'That delivery is already on ' + first(onRoute.get(id)) + '’s route. Move it with the route edit instead.', { order_id: id });
    }
    if (!onDay.has(id)) {
      return refuse('NOT_ON_THIS_DAY', 'That delivery is not booked for ' + date + '. Move it to this day first, then add it.', { order_id: id });
    }
  }

  /* THE ARRANGEMENT: every sent route as it is, the new deliveries on his. */
  const routes = sent.assignments.map((a) => ({ driver_id: String(a.driver_id), driver_name: a.driver_name || null,
    starts_at_barn: a.starts_at_barn || null, finishes: a.finishes || null, paid_minutes: a.paid_minutes ?? null,
    load_segments: a.load_segments || null,
    stops: (a.stops || []).filter((st) => String(st.status || '').toUpperCase() !== 'CANCELED').map((st) => ({
      order_id: String(st.order_id), customer_name: st.customer_name || null, status: st.status || 'PENDING',
      planned_arrival_min: st.planned_arrival_min ?? null, planned_departure_min: st.planned_departure_min ?? null,
      ...(st.visit ? { visit: st.visit } : {}) })) }));
  let target = routes.find((r) => r.driver_id === driverId);
  if (!target) {
    target = { driver_id: driverId, driver_name: driver.display_name, stops: [], created: true };
    routes.push(target);
  }
  if ((target.stops || []).some((s) => s.visit)) {
    return refuse('SPLIT_ORDER', 'That route carries a split order; add this stop with REVIEW REPAIR instead.');
  }
  let at = 0;
  if (afterId) {
    const i = target.stops.findIndex((s) => s.order_id === afterId);
    if (i < 0) return refuse('AFTER_NOT_ON_ROUTE', 'The stop to put it after is not on ' + first(driver.display_name) + '’s route any more. Refresh and try again.');
    at = i + 1;
  }
  /* Work already done or under way is history: nothing goes in front of it. */
  if (target.stops.slice(at).some((s) => String(s.status || '').toUpperCase() !== 'PENDING')) {
    return refuse('BEFORE_DONE_WORK', 'That would put a delivery before one ' + first(driver.display_name) + ' has already started or made. Put it later on his route.');
  }
  const insertedStops = orderIds.map((id) => ({ order_id: id, customer_name: onDay.get(id).customer_name || null, status: 'PENDING' }));
  target.stops.splice(at, 0, ...insertedStops);

  /* TIMED BY THE PLANNER'S OWN MODEL, ORDER FIXED. Every delivery pinned to its driver and every route pinned in its
     order (the same driverPins / sequencePins hand-order times use, manual-times.mjs), solved together so the morning
     barn and the reload positions are shared. Only the target route's times are taken from it. */
  const routeIds = new Set(routes.filter((r) => r.stops.length).map((r) => r.driver_id));
  const ids = new Set(routes.flatMap((r) => r.stops.map((s) => s.order_id)));
  const orders = (inputs.orders || []).filter((o) => ids.has(String(o.id)));
  const drivers = (inputs.planDrivers || []).filter((d) => routeIds.has(String(d.id)));
  const judgements = await judgeOrders(db, orders, date, commitmentInterval);
  const matrix = await dayTravelMatrix(context.env, db, orders, {});
  const driverPins = [], sequencePins = [];
  for (const r of routes) {
    if (!r.stops.length || !drivers.some((d) => String(d.id) === r.driver_id)) continue;
    const list = r.stops.map((s) => s.order_id);
    for (const id of list) driverPins.push({ orderId: id, driverId: r.driver_id });
    sequencePins.push({ driverId: r.driver_id, orderIds: list });
  }
  const input = buildOptInput({ orders, drivers, trucks: inputs.trucks, availability: inputs.availability,
    standards: inputs.std, loadPoint: { id: 'barn', name: 'The barn' },
    assumptions: defaultAssumptions(inputs.assumptionOverrides), matrix, judgements,
    ownerOutBy: (inputs.crew && inputs.crew.intent && inputs.crew.intent.owner_out_by) || null, driverPins, sequencePins });
  const plan = recommendPlan(input, { judgements });

  const mine = ((plan && plan.assignments) || []).find((a) => String(a.driver_id) === driverId) || null;
  const want = target.stops.map((s) => s.order_id).join(',');
  const got = mine ? (mine.stops || []).map((s) => String(s.order_id)).join(',') : '';
  /* WHAT BREAKS, SAID ABOUT HIS ROUTE. A violation of another driver's route is not this insertion's doing (his
     route is not changed), so only the target driver's own violations refuse it. */
  const theirs = ((plan && plan.violations) || []).filter((v) => {
    if (v.driver_id) return String(v.driver_id) === driverId;
    const msg = String(v.message || '');
    return msg.includes(String(driver.display_name || '')) || (v.order_id && ids.has(String(v.order_id)) && orderIds.includes(String(v.order_id)));
  });
  const words = theirs.map((v) => String(v.message || '').trim()).filter(Boolean);
  if (theirs.length) {
    const kind = theirs[0].kind;
    return refuse(kind === 'DRIVER_END' ? 'PAST_DRIVER_END' : kind === 'HARD_WINDOW' ? 'BREAKS_PROMISE'
      : (kind === 'CAPACITY' || kind === 'COUNT_TARGET') ? 'OVERLOADS' : 'NOT_FEASIBLE',
      'Not added: ' + words[0], { violations: theirs, barn_load_positions: input.assumptions.reloadPositions });
  }
  if (!mine || got !== want) {
    return refuse('CANNOT_TIME', 'HSF could not time ' + first(driver.display_name) + '’s route in that order, so nothing was added.');
  }
  const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
  const timed = mine.stops.map((s) => ({ order_id: String(s.order_id), planned_arrival_min: num(s.planned_arrival_min),
    planned_departure_min: num(s.planned_departure_min) }));
  if (timed.some((s) => s.planned_arrival_min === null)) {
    return refuse('CANNOT_TIME', 'HSF could not time ' + first(driver.display_name) + '’s route in that order, so nothing was added.');
  }
  /* THE PROMISES ON HIS ROUTE, ONE MORE TIME, FROM THE TIMES THEMSELVES: arrive inside a window and finish inside it,
     the rule the scheduler holds (schedule.ts fitIntoIntervals). Belt and braces: the solve already refused one. */
  for (const s of timed) {
    const o = onDay.get(s.order_id);
    const iv = o && o.time_commitment ? commitmentInterval(o.time_commitment) : null;
    if (!iv || !iv.intervals || !iv.intervals.length) continue;
    const fits = iv.intervals.some((w) => s.planned_arrival_min >= w.start - 0.5 && s.planned_departure_min <= w.end + 0.5);
    if (!fits) {
      return refuse('BREAKS_PROMISE', 'Not added: ' + (o.customer_name || 'a customer') + ' was promised ' + o.time_commitment +
        ' and ' + first(driver.display_name) + ' would be there ' + clockFromMinutes(s.planned_arrival_min) + ' to ' + clockFromMinutes(s.planned_departure_min) + '.');
    }
  }

  /* THE OFFER: everybody else exactly as sent (stops, order, times), his route with its new times. */
  const timesFor = new Map(timed.map((s) => [s.order_id, s]));
  const canonical = routes.filter((r) => r.stops.length).map((r) => {
    if (r.driver_id !== driverId) {
      return { driver_id: r.driver_id, starts_at_barn: r.starts_at_barn, finishes: r.finishes, paid_minutes: r.paid_minutes,
        load_segments: r.load_segments,
        stops: r.stops.map((s) => ({ order_id: s.order_id, planned_arrival_min: num(s.planned_arrival_min),
          planned_departure_min: num(s.planned_departure_min), ...(s.visit ? { visit: s.visit } : {}) })) };
    }
    return { driver_id: r.driver_id, starts_at_barn: mine.starts_at_barn || null, finishes: mine.finishes || null,
      paid_minutes: mine.paid_minutes ?? null, load_segments: Array.isArray(mine.load_segments) ? mine.load_segments : null,
      times_basis: HAND_ORDER_BASIS,
      stops: r.stops.map((s) => ({ order_id: s.order_id, ...timesFor.get(s.order_id) })) };
  });
  const inputHash = await computeInputHash(db, date);
  const planId = 'repair_' + date + '_' + inputHash.slice(0, 16);
  const eligible = await eligibleOrderIds(db, date);
  const artifact = await issuePlanArtifact(db, { planId, date, source: 'REPAIR', dataMode: 'PRODUCTION',
    operatorId: (actor && actor.identity) || null, assignments: canonical, eligibleOrderIds: eligible,
    inputHash, travelBasis: (sent.travel_basis || plan.travel_basis || null) });

  const nameOf = new Map();
  for (const r of routes) for (const s of r.stops) nameOf.set(s.order_id, s.customer_name);
  const assignments = canonical.map((a) => {
    const r = routes.find((x) => x.driver_id === a.driver_id);
    return { ...a, driver_name: (r && r.driver_name) || null, changed: a.driver_id === driverId,
      stops: a.stops.map((s) => ({ ...s, customer_name: nameOf.get(s.order_id) || null,
        planned_arrival: Number.isFinite(s.planned_arrival_min) ? clockFromMinutes(s.planned_arrival_min) : null })) };
  });
  const targetOut = assignments.find((a) => a.driver_id === driverId);
  const added = insertedStops.map((s) => {
    const t = timesFor.get(s.order_id) || {};
    return { order_id: s.order_id, customer_name: s.customer_name, planned_arrival_min: t.planned_arrival_min ?? null,
      planned_arrival: Number.isFinite(t.planned_arrival_min) ? clockFromMinutes(t.planned_arrival_min) : null };
  });
  return ok({
    delivery_date: date, source: 'REPAIR', insert: true,
    plan_id: planId, input_hash: inputHash,
    plan_fingerprint: artifact ? artifact.fingerprint : null,
    server_plan_token: artifact ? artifact.token : null,
    plan_expires_at: artifact ? artifact.expires_at : null,
    eligible_order_ids: eligible,
    plan: { source: 'REPAIR', travel_basis: sent.travel_basis || plan.travel_basis || null, assignments, unassigned: [] },
    inserted: added,
    target: { driver_id: driverId, driver_name: driver.display_name, new_route: !!target.created,
      starts_at_barn: targetOut.starts_at_barn, finishes: targetOut.finishes, stops: targetOut.stops },
    others_unchanged: true,
    barn_load_positions: input.assumptions.reloadPositions,
    says: added.map((s) => (s.customer_name || 'The delivery') + ' about ' + (s.planned_arrival || '?')).join(', ') +
      ' on ' + first(driver.display_name) + '’s route, done about ' + (targetOut.finishes || '?') +
      '. Nobody else moves. Approve to send it.'
  });
});
