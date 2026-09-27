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

import { keepsPromise } from './route-view.mjs';

export const PIN_FIRST = 'FIRST';
/* 5.0H.81D: the Operator's other two route decisions. See migration 0066. */
export const PIN_DRIVER = 'DRIVER';
export const PIN_SEQUENCE = 'SEQUENCE';
export const PIN_KINDS = Object.freeze([PIN_FIRST, PIN_DRIVER, PIN_SEQUENCE]);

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
      `SELECT id, order_id, kind, reason, target_driver_id, seq_rank, created_by, created_at
         FROM route_order_pins
        WHERE delivery_date = ? AND removed_at IS NULL
        ORDER BY created_at, id`
    ).bind(date).all();
    return results;
  } catch {
    /* A database that has 0063 but not 0066: the FIRST pins still read. */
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
  const driverPins = [];
  const sequencePins = [];
  const conflicts = [];
  const unplaced = [];
  const firstForDriver = new Map();
  const groups = new Map();
  for (const p of (pins || [])) {
    if (!p) continue;
    const kind = p.kind || PIN_FIRST;

    /* WHO DELIVERS IT (5.0H.81D). HSF still decides where on that driver's day. */
    if (kind === PIN_DRIVER) {
      if (p.target_driver_id) driverPins.push({ orderId: p.order_id, driverId: p.target_driver_id });
      continue;
    }
    /* THE ORDER OF A DRIVER'S DAY (5.0H.81D), gathered per driver and read in
       Lyle's order. */
    if (kind === PIN_SEQUENCE) {
      if (!p.target_driver_id) continue;
      if (!groups.has(p.target_driver_id)) groups.set(p.target_driver_id, []);
      groups.get(p.target_driver_id).push(p);
      continue;
    }
    if (kind !== PIN_FIRST) continue;

    const asn = ((suggested && suggested.assignments) || []).find((a) =>
      (a.stops || []).some((s) => s.order_id === p.order_id));
    /* A FIRST pin that also names a driver is first ON THAT DRIVER; otherwise
       it stays with the driver HSF would have given it anyway. */
    const driverId = p.target_driver_id || (asn && asn.driver_id);
    if (!driverId) { unplaced.push(p); continue; }
    if (firstForDriver.has(driverId)) {
      conflicts.push({ order_id: p.order_id, with_order_id: firstForDriver.get(driverId),
        why: 'Two deliveries cannot both be first for the same driver.' });
      continue;
    }
    firstForDriver.set(driverId, p.order_id);
    firstPins.push({ orderId: p.order_id });
    seed.push({ key: 'pin-first-' + driverId, driverId,
                loadPointId: 'barn', locked: false,
                stops: [{ orderId: p.order_id, locked: true }] });
    if (p.target_driver_id) driverPins.push({ orderId: p.order_id, driverId });
  }
  for (const [driverId, rows] of groups) {
    rows.sort((x, y) => (Number(x.seq_rank) || 0) - (Number(y.seq_rank) || 0));
    sequencePins.push({ driverId, orderIds: rows.map((r) => r.order_id) });
  }
  /* ONE SET OF DECISIONS, ONE ORDER (ST1, OS1 B5.1). Pins arrive in the order Lyle happened to make
     them (created_at), and the solver used to place them in that order — so the same five decisions
     made in a different order could give a different plan, or a refusal. "Who delivers it" and "the
     order of his day" are sets: they are handed over in one canonical order (driver, then delivery),
     whatever order they were made in. FIRST pins keep their own order, because which of two
     conflicting FIRST pins stands is decided by which came first. */
  const byStr = (a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
  driverPins.sort((x, y) => byStr(x.driverId, y.driverId) || byStr(x.orderId, y.orderId));
  sequencePins.sort((x, y) => byStr(x.driverId, y.driverId));
  firstPins.sort((x, y) => byStr(x.orderId, y.orderId));
  seed.sort((x, y) => byStr(x.driverId, y.driverId));
  return { seed, firstPins, driverPins, sequencePins, conflicts, unplaced };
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
        ? 'That would leave another customer off the route.'
        : 'That would leave ' + lost.length + ' customers off the route.' };
  }
  const va = Number(((suggested && suggested.objective) || {}).violations || 0);
  const vb = Number(((pinned && pinned.objective) || {}).violations || 0);
  if (vb > va) {
    /* WHICH LIMIT, IN WORDS (5.0H.81D). The count says something broke; the
       plan's own violations and stops say what, so Lyle reads "it would miss
       the 1 PM promise" rather than a generic refusal. */
    const named = limitWords(suggested, pinned);
    if (named) return { safe: false, reason: named.reason, lost_order_ids: [], says: named.says };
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

/* The customer whose promise a changed plan stops keeping, if there is one. */
function brokenPromise(before, after) {
  const keptBefore = new Map();
  for (const a of ((before && before.assignments) || [])) {
    for (const st of (a.stops || [])) keptBefore.set(st.order_id, keepsPromise(st));
  }
  for (const a of ((after && after.assignments) || [])) {
    for (const st of (a.stops || [])) {
      if (keepsPromise(st) === false && keptBefore.get(st.order_id) !== false) return st;
    }
  }
  return null;
}

function violationKinds(plan) {
  const m = new Map();
  for (const v of ((plan && plan.violations) || [])) m.set(v.kind, (m.get(v.kind) || 0) + 1);
  return m;
}

function limitWords(before, after) {
  const stop = brokenPromise(before, after);
  if (stop) {
    return { reason: 'BREAKS_PROMISE',
      says: 'It would miss ' + (stop.customer_name || 'a customer') + '’s promised time' +
        (stop.time_commitment ? ' (' + stop.time_commitment + ')' : '') + '.' };
  }
  const b = violationKinds(before), a = violationKinds(after);
  const grew = (k) => (a.get(k) || 0) > (b.get(k) || 0);
  /* AN ARRANGEMENT NO RESTART COULD SCHEDULE HAS NO STOP TIMES, so the promise
     check above cannot see it. The scheduler's own violation still names the
     customer it cannot reach in time; the stop list says what they were promised. */
  if (grew('HARD_WINDOW')) {
    const msgs = ((after && after.violations) || []).filter((v) => v.kind === 'HARD_WINDOW')
      .map((v) => String(v.message || ''));
    for (const asn of ((after && after.assignments) || [])) {
      for (const st of (asn.stops || [])) {
        if (st.customer_name && st.time_commitment && msgs.some((m) => m.includes(' at ' + st.customer_name + ' '))) {
          return { reason: 'BREAKS_PROMISE',
            says: 'It would miss ' + st.customer_name + '’s promised time (' + st.time_commitment + ').' };
        }
      }
    }
  }
  if (grew('CAPACITY')) return { reason: 'OVERLOADS', says: 'That puts more wood on a truck than it can carry.' };
  /* 5.0H.81E: the final load is counted with 5% extra, and that has to fit too. */
  if (grew('COUNT_TARGET')) return { reason: 'OVERLOADS', says: 'That leaves a last load too full to count with 5% extra.' };
  if (grew('DRIVER_END')) return { reason: 'PAST_DRIVER_END', says: 'The driver would still be out after he has to stop.' };
  if (grew('MAX_HOURS')) return { reason: 'PAST_MAX_HOURS', says: 'That goes over the driver’s paid-hours limit.' };
  if (grew('HARD_WINDOW')) return { reason: 'BREAKS_PROMISE', says: 'That would miss a customer’s promised time.' };
  return null;
}

/* WAS LYLE'S DECISION ACTUALLY KEPT? (5.0H.81D)
 *
 * The solver skips a decision it cannot apply — most often a driver who is not
 * driving this day any more. Serving everybody and breaking nothing is not the
 * same as doing what Lyle said, so it is checked against the plan itself: every
 * DRIVER decision's delivery is on that driver, and every SEQUENCE is in Lyle's
 * relative order on that driver. */
export function decisionsKept(plan, extras, drivingIds) {
  const where = new Map();
  for (const a of ((plan && plan.assignments) || [])) {
    (a.stops || []).forEach((st, i) => where.set(st.order_id, { driver_id: a.driver_id, i }));
  }
  const onDriver = new Set(((plan && plan.assignments) || []).map((a) => a.driver_id));
  /* WHO IS ACTUALLY DRIVING THIS DAY comes from the solver's own input when the
     caller has it; a driver with no stops is absent from the plan but very much
     on the day, and must not be reported as gone. */
  const notOnDay = (id) => (drivingIds ? !drivingIds.has(id) : !onDriver.has(id));
  for (const p of ((extras && extras.driverPins) || [])) {
    const w = where.get(p.orderId);
    if (!w || w.driver_id !== p.driverId) {
      return { kept: false, order_id: p.orderId, driver_id: p.driverId,
               why: notOnDay(p.driverId) ? 'DRIVER_NOT_ON_DAY' : 'NOT_PLACED' };
    }
  }
  for (const g of ((extras && extras.sequencePins) || [])) {
    let last = -1;
    for (const o of g.orderIds) {
      const w = where.get(o);
      if (!w || w.driver_id !== g.driverId) {
        return { kept: false, order_id: o, driver_id: g.driverId,
                 why: notOnDay(g.driverId) ? 'DRIVER_NOT_ON_DAY' : 'NOT_PLACED' };
      }
      if (w.i < last) return { kept: false, order_id: o, driver_id: g.driverId, why: 'ORDER' };
      last = w.i;
    }
  }
  return { kept: true };
}

function notKeptWords(keep) {
  if (keep.why === 'DRIVER_NOT_ON_DAY') {
    return 'That driver is not driving this day, so the change cannot be kept.';
  }
  if (keep.why === 'ORDER') return 'HSF could not keep the stops in that order.';
  return 'HSF could not put that delivery with that driver.';
}

/* THE CONSEQUENCE OF ONE EDIT (5.0H.81D), in the numbers Lyle compares: time,
 * trips back to the barn, promises, and when each affected driver is done.
 * Never a solver score, and only numbers both plans actually carry. */
function brokenCount(plan) {
  let n = 0;
  for (const a of ((plan && plan.assignments) || [])) {
    for (const st of (a.stops || [])) if (keepsPromise(st) === false) n++;
  }
  return n;
}

export function changeBetween(before, after) {
  const bo = (before && before.objective) || {};
  const ao = (after && after.objective) || {};
  const num = (x) => (x === null || x === undefined ? NaN : Number(x));
  const paid = (Number.isFinite(num(ao.paid_minutes)) && Number.isFinite(num(bo.paid_minutes)))
    ? Math.round(num(ao.paid_minutes) - num(bo.paid_minutes)) : null;
  const labor = (Number.isFinite(num(ao.labor_cents)) && Number.isFinite(num(bo.labor_cents)))
    ? num(ao.labor_cents) - num(bo.labor_cents) : null;
  const reloads = (Number.isFinite(num(ao.reloads)) && Number.isFinite(num(bo.reloads)))
    ? num(ao.reloads) - num(bo.reloads) : null;
  const atRisk = brokenCount(after);

  const finishBefore = new Map(((before && before.assignments) || [])
    .map((a) => [a.driver_id, a.finishes || null]));
  const driverOf = (plan) => {
    const m = new Map();
    for (const a of ((plan && plan.assignments) || [])) {
      for (const st of (a.stops || [])) m.set(st.order_id, { id: a.driver_id, name: a.driver_name, customer: st.customer_name });
    }
    return m;
  };
  const was = driverOf(before), now = driverOf(after);
  const moved = [];
  for (const [orderId, n] of now) {
    const w = was.get(orderId);
    if (w && w.id !== n.id) {
      moved.push({ order_id: orderId, customer_name: n.customer, from: w.name || w.id, to: n.name || n.id });
    }
  }
  const afterIds = new Set(((after && after.assignments) || []).map((a) => a.driver_id));
  const dropped = ((before && before.assignments) || [])
    .filter((a) => !afterIds.has(a.driver_id))
    .map((a) => ({ driver_id: a.driver_id, driver_name: a.driver_name || null }));
  const finishes = ((after && after.assignments) || [])
    .filter((a) => a.finishes && finishBefore.get(a.driver_id) !== a.finishes)
    .map((a) => ({ driver_id: a.driver_id, driver_name: a.driver_name || null,
                   before: finishBefore.get(a.driver_id) || null, after: a.finishes }));

  const headline = paid === null ? 'Plan updated'
    : (Math.abs(paid) < 5 ? 'No real change in time'
       : (paid > 0 ? '+' + paid + ' min' : '\u2212' + Math.abs(paid) + ' min'));
  const lines = [];
  if (reloads !== null) {
    lines.push(reloads === 0 ? 'Same number of loads'
      : reloads > 0 ? (reloads === 1 ? 'One more reload' : reloads + ' more reloads')
      : (reloads === -1 ? 'One fewer reload' : Math.abs(reloads) + ' fewer reloads'));
  }
  lines.push(atRisk === 0 ? 'All customer promises still good'
    : atRisk + (atRisk === 1 ? ' customer promise' : ' customer promises') + ' at risk');
  for (const f of finishes) {
    lines.push(String(f.driver_name || 'The driver').split(' ')[0] + ' done about ' + f.after);
  }
  for (const d of dropped) {
    lines.push(String(d.driver_name || 'A driver').split(' ')[0] + ' is not needed now');
  }
  return { paid_minutes_delta: paid, labor_cents_delta: labor, reloads_delta: reloads,
           promises_at_risk: atRisk, finishes, moved, dropped_drivers: dropped, headline, lines,
           says: [headline].concat(lines).join(' \u00b7 ') };
}

/**
 * PLAN THE DAY, HONOURING THE OWNER'S PINS. The one two-pass, used by every
 * planner so they cannot disagree about the same Saturday.
 *
 *   build(extra)    -> an optimizer input, with `extra` merged in
 *   recommend(inp)  -> a plan
 *   suggested       -> optional: HSF's own plan, when the caller already has it
 *
 * Returns the plan to use, the unpinned suggestion beside it, and whether the
 * owner's decisions were applied or refused — never a decided plan that breaks a
 * hard limit, never one that quietly did not do what Lyle said, and never a
 * decision silently ignored.
 */
export function planWithPins({ build, recommend, pins, suggested: given }) {
  const suggested = given || recommend(build({}));
  const live = (pins || []).filter((p) => p && PIN_KINDS.includes(p.kind || PIN_FIRST));
  if (!live.length) {
    return { plan: suggested, suggested, pinned: false, applied: [], refused: null,
             conflicts: [], cost: null };
  }
  const extras = pinExtrasFrom(suggested, live);
  if (!extras.firstPins.length && !extras.driverPins.length && !extras.sequencePins.length) {
    return { plan: suggested, suggested, pinned: false, applied: [], refused: null,
             conflicts: extras.conflicts, unplaced: extras.unplaced, cost: null };
  }
  const decidedInput = build({ seed: extras.seed, firstPins: extras.firstPins,
    driverPins: extras.driverPins, sequencePins: extras.sequencePins });
  let pinnedPlan = recommend(decidedInput);
  /* ONE RETRY BEFORE A REFUSAL (ST1, OS1 B5.4). A decided day the search could not make work is
     solved once more from a different starting point before Lyle is told his decision cannot be
     kept. At most one extra solve, and only on the way to a refusal. */
  {
    const firstTry = pinIsSafe(suggested, pinnedPlan);
    const kept = decisionsKept(pinnedPlan, extras, decidedInput && Array.isArray(decidedInput.drivers)
      ? new Set(decidedInput.drivers.map((d) => d.driverId)) : null);
    if ((!firstTry.safe || !kept.kept) && decidedInput && decidedInput.assumptions) {
      const again = recommend({ ...decidedInput, assumptions: { ...decidedInput.assumptions,
        optimizerSeed: (Number(decidedInput.assumptions.optimizerSeed) || 0) + 104729 } });
      const againSafe = pinIsSafe(suggested, again);
      const againKept = decisionsKept(again, extras, new Set(decidedInput.drivers.map((d) => d.driverId)));
      if (againSafe.safe && againKept.kept) pinnedPlan = again;
    }
  }
  const drivingIds = decidedInput && Array.isArray(decidedInput.drivers)
    ? new Set(decidedInput.drivers.map((d) => d.driverId)) : null;
  const decided = [...new Set([
    ...extras.firstPins.map((f) => f.orderId),
    ...extras.driverPins.map((p) => p.orderId),
    ...extras.sequencePins.flatMap((g) => g.orderIds)
  ])];

  /* SAFETY FIRST, THEN "DID IT DO WHAT LYLE SAID": a broken promise is the
     more useful sentence when both are true. */
  const early = pinIsSafe(suggested, pinnedPlan);
  if (!early.safe && early.reason !== 'UNSERVED') {
    return { plan: suggested, suggested, pinned: false, applied: [],
             refused: { ...early, order_ids: decided },
             conflicts: extras.conflicts, unplaced: extras.unplaced, cost: null };
  }
  const keep = decisionsKept(pinnedPlan, extras, drivingIds);
  if (!keep.kept) {
    return { plan: suggested, suggested, pinned: false, applied: [],
             refused: { safe: false, reason: 'NOT_KEPT', lost_order_ids: [],
                        says: notKeptWords(keep), order_ids: decided },
             conflicts: extras.conflicts, unplaced: extras.unplaced, cost: null };
  }
  const check = pinIsSafe(suggested, pinnedPlan);
  if (!check.safe) {
    /* REFUSED OUT LOUD. The suggestion is used, and the reason travels with it
       so the screen says why Lyle's choice was not applied instead of looking
       as though it never registered. */
    return { plan: suggested, suggested, pinned: false,
             applied: [], refused: { ...check, order_ids: decided },
             conflicts: extras.conflicts, unplaced: extras.unplaced, cost: null };
  }
  return { plan: pinnedPlan, suggested, pinned: true, applied: decided,
           refused: null, conflicts: extras.conflicts, unplaced: extras.unplaced,
           cost: pinCost(suggested, pinnedPlan) };
}
