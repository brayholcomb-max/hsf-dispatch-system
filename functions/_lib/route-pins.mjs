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
import { whyPinNotKept } from './optimizer/why-unplaced.mjs';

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
  /* AN ORDER SPLIT ACROSS DRIVERS IS NOT PINNED (split-order-1). The split names the driver of every part, so a pin
     on that order (made before the split, or a driver's whole-route arrangement that listed it) is not an
     instruction about it while the split stands. Kept, not removed: MERGE brings it back as it was. */
  try {
    const { results = [] } = await db.prepare(
      `SELECT p.id, p.order_id, p.kind, p.reason, p.target_driver_id, p.seq_rank, p.created_by, p.created_at
         FROM route_order_pins p
        WHERE p.delivery_date = ? AND p.removed_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM order_split_parts sp WHERE sp.order_id = p.order_id
                           AND sp.delivery_date = p.delivery_date AND sp.merged_at IS NULL)
        ORDER BY p.created_at, p.id`
    ).bind(date).all();
    return results;
  } catch { /* no split table yet (0117 pending): the pins as before */ }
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
/* NO WORSE THAN THE DAY ALREADY IS (planner-fit-1, production Sat 2026-10-24 night).
 *
 * The set rule above refused any pin that took ANY served customer off, even on a day that already left
 * people out: Sunday's plan left 2 customers out, so every ASSIGN, MOVE, FIRST and RESTORE the owner tried
 * was refused with "That would leave 2 customers off the route" — including pins that left the SAME number
 * out (just different ones) or fewer. The owner's rule: a pin is accepted when it does not make the day
 * worse — no more customers unserved than HSF's own plan leaves, and no promise newly broken.
 *
 * The vanished-customer lesson still holds, because the count is taken over THE DAY, not over either plan's
 * own `unassigned` list: every customer either plan delivers or lists is on the day, and a customer is
 * unserved in a plan when that plan does not deliver them — listed or silently gone. A pin that leaves the
 * same number out but a different customer is accepted, and says who changed places. `unserved` always
 * says who is still off the route after the pin. */
function unassignedIds(plan) {
  return new Set(((plan && plan.unassigned) || []).map((u) => u && u.order_id).filter(Boolean));
}
export function pinIsSafe(suggested, pinned) {
  const before = servedIds(suggested);
  const after = servedIds(pinned);
  const day = new Set([...before, ...after, ...unassignedIds(suggested), ...unassignedIds(pinned)]);
  const offBefore = [...day].filter((id) => !before.has(id));
  const offAfter = [...day].filter((id) => !after.has(id));
  const lost = [...before].filter((id) => !after.has(id));
  const backOn = [...after].filter((id) => !before.has(id));
  if (offAfter.length > offBefore.length) {
    const more = offAfter.length - offBefore.length;
    return { safe: false, reason: 'UNSERVED', lost_order_ids: lost, unserved_order_ids: offAfter,
      says: (more === 1 ? 'That would leave another customer off the route' : 'That would leave ' + more + ' more customers off the route') +
        (offBefore.length ? ' (' + offBefore.length + ' already ' + (offBefore.length === 1 ? 'is' : 'are') + ' off it).' : '.') };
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
  return { safe: true, reason: null, says: null, lost_order_ids: lost, back_on_order_ids: backOn,
    unserved_order_ids: offAfter };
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

/* ===========================================================================
 * PINS ON A SENT DAY (IN-9, 2026-09-28).
 *
 * The two repair engines (rolling-dispatch.mjs, repair-plan.mjs) plan a day that is already sent,
 * and neither used to read these pins: a PIN_CHANGED check settled "no change", REVIEW REPAIR never
 * contained Lyle's pin, and a repair for another reason could silently drop it. What follows is the
 * same pin model, read by the repair side: nothing here is a second idea of what a pin means.
 *
 * ONLY WORK A REPAIR MAY MOVE IS JUDGED. A stop that is done, started or being driven to is history
 * or a promise already in motion; a pin on it is kept by definition (it is where it is). A pin is
 * judged on the stops a repair is allowed to arrange ("moveable"), and among them:
 *   DRIVER    the delivery is on that driver
 *   SEQUENCE  Lyle's deliveries on that driver are in his relative order
 *   FIRST     the delivery is the first moveable stop on its driver
 * =========================================================================== */

/* The rules a repair arranges by, from the same extras the planner is given. `current` is the plan
   the day already has (for a FIRST pin with no driver named, the driver it is with now). */
export function pinRules(pins, current) {
  const extras = pinExtrasFrom(current || { assignments: [] }, pins || []);
  const first = new Set(extras.firstPins.map((f) => String(f.orderId)));
  for (const u of extras.unplaced || []) first.add(String(u.order_id));
  const driver = new Map();
  for (const p of extras.driverPins) driver.set(String(p.orderId), String(p.driverId));
  const rank = new Map();
  for (const g of extras.sequencePins) {
    g.orderIds.forEach((o, i) => { rank.set(String(o), { driverId: String(g.driverId), rank: i }); driver.set(String(o), String(g.driverId)); });
  }
  return { extras, first, driver, rank, any: first.size + driver.size + rank.size > 0 };
}

/* A DRIVER'S REMAINING STOPS IN LYLE'S ORDER, moving as little as possible: Lyle's SEQUENCE deliveries
   take the places his deliveries already hold, in his order; a FIRST delivery goes to the front.
   Everything else keeps its place. `seq` is [{ order_id, ... }]. Pure. */
export function arrangeByPins(seq, driverId, rules) {
  if (!rules || !rules.any || !Array.isArray(seq) || seq.length < 2) return seq;
  const d = String(driverId);
  const out = seq.slice();
  const slots = [];
  out.forEach((st, i) => { const r = rules.rank.get(String(st.order_id)); if (r && r.driverId === d) slots.push(i); });
  if (slots.length > 1) {
    const members = slots.map((i) => out[i]).sort((a, b) =>
      rules.rank.get(String(a.order_id)).rank - rules.rank.get(String(b.order_id)).rank);
    slots.forEach((i, k) => { out[i] = members[k]; });
  }
  const f = out.findIndex((st) => rules.first.has(String(st.order_id)) &&
    (!rules.driver.has(String(st.order_id)) || rules.driver.get(String(st.order_id)) === d));
  if (f > 0) out.unshift(out.splice(f, 1)[0]);
  return out;
}

/* MAY A DELIVERY GO AT THIS PLACE IN THIS DRIVER'S REMAINING STOPS? The insertion engine's question,
   answered by the pins: not onto a driver other than the one Lyle chose, not in front of Lyle's FIRST
   delivery, a FIRST delivery only at the front, and a SEQUENCE delivery only where it keeps his order.
   Pure. */
export function insertionKeepsPins(seq, pos, orderId, driverId, rules) {
  if (!rules || !rules.any) return true;
  const id = String(orderId), d = String(driverId);
  const target = rules.driver.get(id);
  if (target && target !== d) return false;
  const headIsFirst = seq.length > 0 && rules.first.has(String(seq[0].order_id)) &&
    (!rules.driver.has(String(seq[0].order_id)) || rules.driver.get(String(seq[0].order_id)) === d);
  if (rules.first.has(id)) { if (pos !== 0) return false; }
  else if (pos === 0 && headIsFirst) return false;
  const mine = rules.rank.get(id);
  if (mine) {
    for (let i = 0; i < seq.length; i++) {
      const r = rules.rank.get(String(seq[i].order_id));
      if (!r || r.driverId !== d) continue;
      if (i < pos && r.rank > mine.rank) return false;
      if (i >= pos && r.rank < mine.rank) return false;
    }
  }
  return true;
}

/* WHICH OF LYLE'S PINS A REPAIR DOES NOT KEEP, judged on the moveable stops only (see above).
 * `plan` is { assignments: [{ driver_id, stops: [{ order_id, fixed? }] }] }; `moveable(stop)` says
 * which stops the repair was allowed to arrange (default: not `fixed`); `drivingIds` is who is on the
 * day, when the caller knows. Returns [{ order_id, pin, driver_id, why }], one per delivery. */
export function pinsNotKept(plan, pins, { moveable = (st) => !(st && st.fixed), drivingIds = null } = {}) {
  const live = (pins || []).filter((p) => p && PIN_KINDS.includes(p.kind || PIN_FIRST));
  if (!live.length) return [];
  const where = new Map();
  const heads = new Map();
  const onDriver = new Set();
  for (const a of ((plan && plan.assignments) || [])) {
    onDriver.add(String(a.driver_id));
    let i = 0;
    for (const st of (a.stops || [])) {
      const m = moveable(st);
      where.set(String(st.order_id), { driver_id: String(a.driver_id), i: m ? i : -1, moveable: m });
      if (m) { if (i === 0) heads.set(String(a.driver_id), String(st.order_id)); i++; }
    }
  }
  const notOnDay = (id) => (drivingIds ? !drivingIds.has(String(id)) : !onDriver.has(String(id)));
  const out = [];
  const seen = new Set();
  const add = (orderId, pin, driverId, why) => {
    const k = String(orderId);
    if (seen.has(k)) return;
    seen.add(k);
    /* A referral (referral-pins.mjs, created_by REFERRAL) is not the owner's pin, and its sentence says so. */
    const referral = live.some((x) => String(x.order_id) === k && x.created_by === 'REFERRAL');
    out.push({ order_id: k, pin, driver_id: driverId || null, why, ...(referral ? { referral: true } : {}) });
  };
  /* A pin on a delivery that is not moveable here is kept by definition. One that is on no route at
     all is not kept: it is NOT_PLACED (and the repair's own "cannot place" names it too). */
  const judged = (id) => { const w = where.get(String(id)); return !w || w.moveable; };
  const extras = pinExtrasFrom(plan, live);
  for (const c of extras.conflicts || []) if (judged(c.order_id)) add(c.order_id, PIN_FIRST, null, 'CONFLICT');
  for (const p of extras.driverPins) {
    if (!judged(p.orderId)) continue;
    const w = where.get(String(p.orderId));
    if (!w || w.driver_id !== String(p.driverId)) {
      const kind = (live.find((x) => String(x.order_id) === String(p.orderId)) || {}).kind || PIN_DRIVER;
      add(p.orderId, kind, p.driverId, notOnDay(p.driverId) ? 'DRIVER_NOT_ON_DAY' : (w ? 'OTHER_DRIVER' : 'NOT_PLACED'));
    }
  }
  for (const g of extras.sequencePins) {
    let last = -1;
    for (const o of g.orderIds) {
      if (!judged(o)) continue;
      const w = where.get(String(o));
      if (!w || w.driver_id !== String(g.driverId)) {
        add(o, PIN_SEQUENCE, g.driverId, notOnDay(g.driverId) ? 'DRIVER_NOT_ON_DAY' : (w ? 'OTHER_DRIVER' : 'NOT_PLACED'));
        continue;
      }
      if (w.i < last) { add(o, PIN_SEQUENCE, g.driverId, 'ORDER'); continue; }
      last = w.i;
    }
  }
  for (const f of extras.firstPins) {
    if (!judged(f.orderId)) continue;
    const w = where.get(String(f.orderId));
    if (!w) { add(f.orderId, PIN_FIRST, null, 'NOT_PLACED'); continue; }
    if (heads.get(w.driver_id) !== String(f.orderId)) add(f.orderId, PIN_FIRST, w.driver_id, 'NOT_FIRST');
  }
  for (const u of extras.unplaced || []) if (judged(u.order_id) && !where.has(String(u.order_id))) add(u.order_id, PIN_FIRST, null, 'NOT_PLACED');
  return out;
}

/* THE SENTENCE LYLE READS on REVIEW REPAIR for a pin a repair could not keep. `because` is the
   physical reason when the engine knows it (a promise, a hard end, wood aboard). */
export function pinNotKeptWords(p, { customer = null, driverName = null, because = null } = {}) {
  const who = customer || 'A delivery';
  if (p && p.referral) {
    /* THE REFERRER (route-change-notice-1): the same instruction the approval's REFERRER_NOT_WITH_ORDER gives. */
    const him = driverName || 'the driver who referred them';
    const whyRef = because
      || (p.why === 'DRIVER_NOT_ON_DAY' ? him + ' is not driving this day'
        : p.why === 'NO_ROUTE' ? him + ' has no route out today to add them to'
        : p.why === 'NOT_PLACED' ? 'HSF could not place them on any route'
        : 'it does not fit on ' + him + '\u2019s route');
    return who + ' was referred by ' + him + ' and cannot go with him: ' + String(whyRef).replace(/\.$/, '') +
      '. Get ' + him + ' able to take it, or choose to deliver without ' + him + ' this time.';
  }
  const what = p.pin === PIN_FIRST ? who + ' cannot go first'
    : p.pin === PIN_SEQUENCE ? who + ' cannot go in the order you set'
    : who + ' cannot go with ' + (driverName || 'the driver you chose');
  const why = because
    || (p.why === 'DRIVER_NOT_ON_DAY' ? (driverName || 'that driver') + ' is not driving this day'
      : p.why === 'CONFLICT' ? 'two deliveries cannot both be first for one driver'
      : p.why === 'NOT_PLACED' ? 'HSF could not place them on any route'
      : p.why === 'NO_ROUTE' ? (driverName || 'that driver') + ' has no route out today to add them to'
      : 'the repair could not keep it');
  return what + ': ' + why + '. Your pin stays until you change or remove it.';
}

/* The customer's and the driver's names for a pin's sentence, from the pinned day's own input. */
function pinNames(pinnedPlan, orderId, driverId) {
  const inp = pinnedPlan && pinnedPlan._input;
  if (!inp) return {};
  return {
    customer: ((inp.stops || []).find((s) => s && (s.orderId === orderId || s.parentOrderId === orderId)) || {}).customerName || null,
    driver: String(((inp.drivers || []).find((d) => d && d.driverId === driverId) || {}).driverName || '').split(' ')[0] || null
  };
}
/* The first "who delivers it" pin the pinned driver's day cannot hold, with the physical reason (no-idle-1). */
function driverPinWhy(pinnedPlan, extras) {
  const inp = pinnedPlan && pinnedPlan._input, sol = pinnedPlan && pinnedPlan._solution;
  if (!inp || !sol) return null;
  for (const p of ((extras && extras.driverPins) || [])) {
    let because = null;
    try { because = whyPinNotKept(inp, sol, p.orderId, p.driverId); } catch { because = null; }
    if (!because || because.code === 'FITS' || because.code === 'UNKNOWN') continue;
    return { because, names: pinNames(pinnedPlan, p.orderId, p.driverId),
      not_kept: { order_id: p.orderId, driver_id: p.driverId, why: 'NOT_PLACED', because: because.code, because_says: because.says } };
  }
  return null;
}
export function notKeptWords(keep, because = null, names = {}) {
  if (keep.why === 'DRIVER_NOT_ON_DAY') {
    return 'That driver is not driving this day, so the change cannot be kept.';
  }
  if (keep.why === 'ORDER') return 'HSF could not keep the stops in that order.';
  /* THE REASON, NOT JUST THE REFUSAL (no-idle-1): what the pinned driver's day breaks when the delivery is put on it. */
  if (because && because.says) {
    return (names.customer || 'That delivery') + ' cannot go with ' + (names.driver || 'that driver') + ': ' +
      String(because.says).replace(/\.$/, '') + '.';
  }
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
    /* THE PHYSICAL REASON FOR A "WHO DELIVERS IT" PIN (no-idle-1). A pin the driver's day cannot hold comes back as a
       day with no times, so the safety check named whichever promise came first ("It would miss Patrick's promised
       time") when the truth was that Dan cannot go with Warrick. Said as that, when the pinned driver's day says why. */
    const why = driverPinWhy(pinnedPlan, extras);
    return { plan: suggested, suggested, pinned: false, applied: [],
             refused: { ...early, order_ids: decided,
               ...(why ? { says: notKeptWords({ why: 'NOT_PLACED' }, why.because, why.names), not_kept: why.not_kept } : {}) },
             conflicts: extras.conflicts, unplaced: extras.unplaced, cost: null };
  }
  const keep = decisionsKept(pinnedPlan, extras, drivingIds);
  if (!keep.kept) {
    let because = null;
    try {
      because = keep.why === 'NOT_PLACED' && pinnedPlan && pinnedPlan._input
        ? whyPinNotKept(pinnedPlan._input, pinnedPlan._solution, keep.order_id, keep.driver_id) : null;
    } catch { because = null; }
    const names = pinNames(pinnedPlan, keep.order_id, keep.driver_id);
    return { plan: suggested, suggested, pinned: false, applied: [],
             refused: { safe: false, reason: 'NOT_KEPT', lost_order_ids: [],
                        says: notKeptWords(keep, because, names), order_ids: decided,
                        not_kept: { order_id: keep.order_id || null, driver_id: keep.driver_id || null, why: keep.why || null,
                          because: because ? because.code : null, because_says: because ? because.says : null } },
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
           cost: pinCost(suggested, pinnedPlan),
           /* Who is still off the route with the pin, and who changed places with whom (planner-fit-1). */
           unserved: check.unserved_order_ids || [],
           swapped: (check.lost_order_ids || []).length ? { off: check.lost_order_ids, on: check.back_on_order_ids || [] } : null };
}
