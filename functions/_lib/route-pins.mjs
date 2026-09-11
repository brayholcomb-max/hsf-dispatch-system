/* THE OWNER'S ROUTE-ORDER DECISIONS, READ IN ONE PLACE (5.0H.79F).
 *
 * The optimizer SUGGESTS an order. The Operator DECIDES it, within the hard
 * limits HSF can prove — truck capacity, the reload, a customer's promised time,
 * a driver's hard finish. This file is the read side of the Operator's half.
 *
 * WHY ONE LOADER. Four things plan a day: the plan screen, the Saturday
 * preflight, the contingency engine and the planner diagnostic. If only the plan
 * screen honoured a pin, the preflight would describe a day with the make-good last while
 * the route Lyle is about to send has it first — two answers about one
 * Saturday, which is the exact failure `dayWorld` was built to prevent. Every
 * one of them reads pins through here.
 */

export const PIN_FIRST = 'FIRST';

/* Why the owner overrode the suggestion. Kept as a small closed vocabulary so a
   later evaluation can tell a customer-service choice from anything else. */
export const PIN_REASONS = Object.freeze(['CUSTOMER_PRIORITY', 'OWNER_DECISION']);

/* The live pins for one day. A table that does not exist yet — a database that
   has not run migration 0063 — reads as "no pins" rather than failing the plan:
   a Saturday must still be plannable while a migration is pending, and no pins
   is exactly the behaviour HSF had before this existed. */
export async function loadRoutePins(db, date) {
  try {
    const { results = [] } = await db.prepare(
      `SELECT id, order_id, kind, reason, created_by, created_at
         FROM route_order_pins
        WHERE delivery_date = ? AND removed_at IS NULL
        ORDER BY created_at, id`
    ).bind(date).all();
    return results;
  } catch {
    return [];
  }
}

/* Pins that name an order actually on this day. A pin for a delivery that was
   cancelled or moved to another Saturday is not an instruction about this one,
   and it must not reach the solver as a phantom stop. */
export function pinsForOrders(pins, orderIds) {
  const on = new Set((orderIds || []).map(String));
  return (pins || []).filter((p) => p && on.has(String(p.order_id)));
}

/* WHERE A PIN'S STOP SHOULD LIVE: the driver HSF would have given it anyway.
 *
 * "This customer first" is a statement about ORDER, not about who drives. So the pinned
 * stop stays with the driver the optimizer chose for it in the unpinned
 * suggestion, and only its position changes. Choosing a different driver would
 * be HSF making a second decision the owner never made.
 *
 * TWO FIRST PINS ON ONE DRIVER CANNOT BOTH BE TRUE. Only the earliest is kept
 * and the rest are reported as conflicts rather than silently dropped — the
 * endpoint that creates pins refuses this up front, so reaching it here means
 * the day changed underneath an existing pin. */
export function pinExtrasFrom(suggested, pins) {
  const seed = [];
  const firstPins = [];
  const conflicts = [];
  const unplaced = [];
  const firstForDriver = new Map();
  for (const p of (pins || [])) {
    if (!p || p.kind && p.kind !== PIN_FIRST) continue;
    const asn = ((suggested && suggested.assignments) || []).find((a) =>
      (a.stops || []).some((s) => s.order_id === p.order_id));
    if (!asn) { unplaced.push(p); continue; }
    if (firstForDriver.has(asn.driver_id)) {
      conflicts.push({ order_id: p.order_id, with_order_id: firstForDriver.get(asn.driver_id),
        why: 'Two deliveries cannot both be first for the same driver.' });
      continue;
    }
    firstForDriver.set(asn.driver_id, p.order_id);
    firstPins.push({ orderId: p.order_id });
    seed.push({ key: 'pin-first-' + asn.driver_id, driverId: asn.driver_id,
                loadPointId: 'barn', locked: false,
                stops: [{ orderId: p.order_id, locked: true }] });
  }
  return { seed, firstPins, conflicts, unplaced };
}

/* A PIN MAY COST MINUTES. IT MAY NOT BREAK A PROMISE.
 *
 * Lyle can reasonably spend twenty extra driver minutes getting a let-down
 * customer their wood first; that trade is his to make, and HSF's job is to show
 * him the price. What a pin can never do is make the plan miss a customer's
 * promised time, overload a truck, or leave somebody undelivered who the
 * suggestion served. Those are the hard limits, and a pinned plan that crosses
 * one is refused rather than quietly sent. */
/* WHO THE PLAN ACTUALLY DELIVERS TO, by order id. */
function servedIds(plan) {
  const s = new Set();
  for (const a of ((plan && plan.assignments) || [])) {
    for (const st of (a.stops || [])) if (st && st.order_id) s.add(st.order_id);
  }
  return s;
}

/* A SET, NOT A COUNT (5.0H.79F — found by this pass's own test).

   The first version compared how many customers each plan left unassigned.
   On a day with a customer promised 8 to 10, pinning another stop first
   produced a pinned plan with ONE stop on it: the promised customer was not on
   the route and was not in `unassigned` either. They had simply vanished from
   the plan — the solver could find nowhere feasible to put them and did not
   report them. Unassigned 0 = 0, violations 0 = 0, so the count check called it
   safe, and the dropped customer was reported to Lyle as a SAVING of 117
   minutes and one reload.

   So the check is now the thing that actually matters: every customer the
   suggestion delivers to must still be delivered to. It does not depend on the
   solver reporting its own failure, which is exactly what it did not do. */
export function pinIsSafe(suggested, pinned) {
  const before = servedIds(suggested);
  const after = servedIds(pinned);
  const lost = [...before].filter((id) => !after.has(id));
  if (lost.length) {
    return { safe: false, reason: 'UNSERVED', lost_order_ids: lost,
      says: lost.length === 1
        ? 'Putting this delivery first would leave another customer off the route.'
        : 'Putting this delivery first would leave ' + lost.length + ' customers off the route.' };
  }
  const va = Number(((suggested && suggested.objective) || {}).violations || 0);
  const vb = Number(((pinned && pinned.objective) || {}).violations || 0);
  if (vb > va) {
    return { safe: false, reason: 'BREAKS_PROMISE', lost_order_ids: [],
      says: 'Cannot make this delivery first without breaking a customer’s promised time.' };
  }
  return { safe: true, reason: null, says: null, lost_order_ids: [] };
}

/* THE PRICE OF THE OWNER'S CHOICE, in the numbers Lyle would compare: finish
   time, paid minutes and wages. Never a solver score. */
export function pinCost(suggested, pinned) {
  const so = (suggested && suggested.objective) || {};
  const po = (pinned && pinned.objective) || {};
  const paid = (Number.isFinite(po.paid_minutes) && Number.isFinite(so.paid_minutes))
    ? Math.round(po.paid_minutes - so.paid_minutes) : null;
  const cents = (Number.isFinite(po.labor_cents) && Number.isFinite(so.labor_cents))
    ? po.labor_cents - so.labor_cents : null;
  const reloads = (Number.isFinite(po.reloads) && Number.isFinite(so.reloads))
    ? po.reloads - so.reloads : null;
  const says = paid === null ? null
    : (Math.abs(paid) < 5
        ? 'No meaningful change to the day.'
        : (paid > 0 ? '+' + paid + ' min of driver time' : paid + ' min of driver time') +
          (cents !== null && cents !== 0
            ? ' (' + (cents > 0 ? '+' : '−') + '$' + (Math.abs(cents) / 100).toFixed(2) + ')' : '') +
          (reloads ? (reloads > 0 ? ', one more reload' : ', one fewer reload') : '') + '.');
  return { extra_paid_minutes: paid, extra_labor_cents: cents, extra_reloads: reloads, says };
}

/**
 * PLAN THE DAY, HONOURING THE OWNER'S PINS. The one two-pass, used by every
 * planner so they cannot disagree about the same Saturday.
 *
 *   build(extra)    -> an optimizer input, with `extra` merged in
 *   recommend(inp)  -> a plan
 *
 * Returns the plan to use, the unpinned suggestion beside it, and whether the
 * owner's pins were applied or refused — never a pinned plan that breaks a hard
 * limit, and never a pin silently ignored.
 */
export function planWithPins({ build, recommend, pins }) {
  const suggested = recommend(build({}));
  const live = (pins || []).filter((p) => p && (!p.kind || p.kind === PIN_FIRST));
  if (!live.length) {
    return { plan: suggested, suggested, pinned: false, applied: [], refused: null,
             conflicts: [], cost: null };
  }
  const extras = pinExtrasFrom(suggested, live);
  if (!extras.firstPins.length) {
    return { plan: suggested, suggested, pinned: false, applied: [], refused: null,
             conflicts: extras.conflicts, unplaced: extras.unplaced, cost: null };
  }
  const pinnedPlan = recommend(build({ seed: extras.seed, firstPins: extras.firstPins }));
  const check = pinIsSafe(suggested, pinnedPlan);
  if (!check.safe) {
    /* REFUSED OUT LOUD. The suggestion is used, and the reason travels with it
       so the screen says why Lyle's choice was not applied instead of looking
       as though it never registered. */
    return { plan: suggested, suggested, pinned: false,
             applied: [], refused: { ...check, order_ids: extras.firstPins.map((f) => f.orderId) },
             conflicts: extras.conflicts, unplaced: extras.unplaced, cost: null };
  }
  return { plan: pinnedPlan, suggested, pinned: true,
           applied: extras.firstPins.map((f) => f.orderId),
           refused: null, conflicts: extras.conflicts, unplaced: extras.unplaced,
           cost: pinCost(suggested, pinnedPlan) };
}
