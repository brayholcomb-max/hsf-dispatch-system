/* WHEN A HAND-ARRANGED DAY REACHES EACH CUSTOMER (replan-after-drop-1, production 10/17).
 *
 * A day approved as the Operator arranged it (GET plan?source=MANUAL) used to freeze NULL planned times
 * on every route (5.0H.44: "nobody computed when a truck reaches anyone"). That was honest and it was
 * not enough. Sunday 10/18 was hand-arranged for one late extra trip, and then:
 *   - a driver dropped out and ROLLING refused both of his customers, because no sent route said when
 *     anybody left the barn ("without guessing");
 *   - the night-before barn time, Lyle's daily plan PDF, the day-before windows and every promise alert
 *     had nothing to read, and the PDF had to be filled in by hand.
 *
 * So the times ARE computed now — for this arrangement, not borrowed from the plan it replaced (the
 * 5.0H.44 worry). The planner is handed every delivery pinned to its driver and every driver's
 * deliveries pinned in the hand order (the same driverPins / sequencePins Lyle's own pins use), so the
 * loads, where the reload falls, the barn queue (the owner's load positions, 2 since 10/24), the road matrix and the loading
 * minutes are the optimizer's own timing model on the Operator's order. Nothing is reordered: a route
 * whose planned order is not exactly the hand order (the solver could not keep a delivery there, a
 * driver it cannot plan, a split order) keeps NULL times, for that route only. Every timed route says
 * its times are an ESTIMATE for a hand order (`times_basis`), and they never decide who carries whom.
 */
import { loadInputs, dayTravelMatrix } from './day-inputs.mjs';
import { buildOptInput, recommendPlan, defaultAssumptions } from './optimizer/adapter.mjs';
import { judgeOrders } from './priority.mjs';
import { commitmentInterval } from './commitments.mjs';

export const HAND_ORDER_BASIS = 'ESTIMATED_FOR_HAND_ORDER';

/* `arranged`: [{ driver_id, stops: [{ order_id, visit? }] }] in the Operator's order. Returns a Map
   driver_id -> { stops: [{ order_id, planned_arrival_min, planned_departure_min }], starts_at_barn,
   finishes, paid_minutes, load_segments, times_basis } for the routes it could time, and a list of
   routes it could not, each with why. Never throws: an unknown answer is no times, not an error. */
export async function timeHandArrangement(db, env, date, arranged, { syntheticRoad = false } = {}) {
  const timed = new Map();
  const untimed = [];
  const routes = (arranged || []).filter((a) => (a.stops || []).length);
  if (!routes.length) return { timed, untimed };
  try {
    const plannable = routes.filter((a) => !(a.stops || []).some((s) => s.visit));
    for (const a of routes) {
      if (!plannable.includes(a)) untimed.push({ driver_id: a.driver_id, why: 'SPLIT_ORDER' });
    }
    if (!plannable.length) return { timed, untimed };
    /* ONLY THE ARRANGED DAY IS PLANNED. The solve sees the drivers and the deliveries on these routes
       and nothing else, exactly as dayWorld builds a day (same loader, same judgements, same road
       matrix call, same adapter): an order left off every route, or a driver with no route, would
       otherwise be placed into somebody's hand order and nothing would match it. */
    const inputs = await loadInputs(db, date);
    /* A route whose driver the planner cannot plan today (he said NO, the owner left him out, no
       plannable truck) is not timed, and its deliveries stay out of the solve too, so they cannot be
       handed to somebody else's hand order. */
    const driving = new Set((inputs.planDrivers || []).map((d) => String(d.id)));
    for (let i = plannable.length - 1; i >= 0; i--) {
      if (driving.has(String(plannable[i].driver_id))) continue;
      untimed.push({ driver_id: plannable[i].driver_id, why: 'NOT_PLANNABLE' });
      plannable.splice(i, 1);
    }
    const onRoutes = new Set(plannable.flatMap((a) => a.stops.map((s) => String(s.order_id))));
    const routeDrivers = new Set(plannable.map((a) => String(a.driver_id)));
    const orders = (inputs.orders || []).filter((o) => onRoutes.has(String(o.id)));
    const drivers = (inputs.planDrivers || []).filter((d) => routeDrivers.has(String(d.id)));
    if (!orders.length || !drivers.length) {
      for (const a of plannable) untimed.push({ driver_id: a.driver_id, why: 'NOT_PLANNABLE' });
      return { timed, untimed };
    }
    const judgements = await judgeOrders(db, orders, date, commitmentInterval);
    const matrix = await dayTravelMatrix(env, db, orders, { syntheticRoad });
    const driverPins = [], sequencePins = [];
    for (const a of plannable) {
      const ids = a.stops.map((s) => String(s.order_id));
      for (const id of ids) driverPins.push({ orderId: id, driverId: String(a.driver_id) });
      sequencePins.push({ driverId: String(a.driver_id), orderIds: ids });
    }
    const input = buildOptInput({ orders, drivers, trucks: inputs.trucks, availability: inputs.availability,
      standards: inputs.std, loadPoint: { id: 'barn', name: 'The barn' }, assumptions: defaultAssumptions(inputs.assumptionOverrides),
      matrix, judgements, ownerOutBy: (inputs.crew && inputs.crew.intent.owner_out_by) || null,
      driverPins, sequencePins });
    const plan = recommendPlan(input, { judgements });
    const byDriver = new Map(((plan && plan.assignments) || []).map((x) => [String(x.driver_id), x]));
    const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
    for (const a of plannable) {
      const p = byDriver.get(String(a.driver_id));
      const want = a.stops.map((s) => String(s.order_id)).join(',');
      const got = p ? (p.stops || []).map((s) => String(s.order_id)).join(',') : '';
      if (!p || got !== want) {
        untimed.push({ driver_id: a.driver_id, why: p ? 'ORDER_NOT_KEPT' : 'NOT_PLANNABLE' });
        continue;
      }
      const stops = p.stops.map((s) => ({ order_id: String(s.order_id),
        planned_arrival_min: num(s.planned_arrival_min), planned_departure_min: num(s.planned_departure_min) }));
      if (stops.some((s) => s.planned_arrival_min === null)) {
        untimed.push({ driver_id: a.driver_id, why: 'NO_TIMES' });
        continue;
      }
      timed.set(String(a.driver_id), { stops, starts_at_barn: p.starts_at_barn || null, finishes: p.finishes || null,
        paid_minutes: p.paid_minutes === undefined ? null : p.paid_minutes,
        load_segments: Array.isArray(p.load_segments) ? p.load_segments : null,
        times_basis: HAND_ORDER_BASIS });
    }
  } catch (e) {
    for (const a of routes) {
      if (!timed.has(String(a.driver_id)) && !untimed.some((u) => u.driver_id === a.driver_id)) {
        untimed.push({ driver_id: a.driver_id, why: 'ERROR', detail: String((e && e.message) || e).slice(0, 200) });
      }
    }
  }
  return { timed, untimed };
}
