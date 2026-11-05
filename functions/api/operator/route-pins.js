/* /api/operator/route-pins — THE OPERATOR DECIDES THE ORDER (5.0H.79F).
 *
 * The optimizer suggests a route order. Lyle may know something it cannot —
 * this Saturday, that the make-good owed to a customer HSF let down should go
 * first, so that customer is looked after as early as possible. This endpoint is
 * how that decision is recorded.
 *
 * WHY NOT EARLIER/LATER. Those swap two rows on a DRAFT route, and approving the
 * day rewrites every route_stop from a fresh solve, so a Friday reorder would be
 * silently undone by the very approval that sends it. A pin lives against the
 * DAY and the ORDER, every planner reads it, and it survives until Lyle removes
 * it.
 *
 * CHECKED BEFORE IT IS STORED. A pin that would break a customer's promised time
 * or leave somebody undelivered is refused here, with the reason, and nothing is
 * written. So a stored pin is always one that fitted the day when Lyle set it —
 * and if the day later changes underneath it, the planner refuses it out loud
 * rather than quietly sending a broken route.
 *
 * NOTHING HERE SENDS ANYTHING. No route is approved, no driver is told, no
 * customer is texted. It changes the plan Lyle is looking at, and nothing else.
 *
 *   GET  ?date=YYYY-MM-DD                                   -> the live decisions for that day
 *   POST { date, order_id, action: 'FIRST', reason? }        -> put this delivery first
 *   POST { date, order_id, action: 'ASSIGN', driver_id }     -> this delivery goes with that driver
 *   POST { date, order_id, action: 'MOVE', after_order_id, driver_id? }
 *                                                           -> put it straight after that stop
 *                                                              (null = first), on that driver
 *   POST { date, action: 'RESTORE', order_ids, rows }        -> put those decisions back (undo)
 *   POST { date, order_id, action: 'UNPIN' }                 -> remove one decision
 *   POST { date, action: 'RESET' }                           -> back to HSF's own plan
 *
 * 5.0H.81D — EVERY ROUTE EDIT IS A DECISION HERE. EARLIER, LATER, drag, "move to
 * another driver" used to rewrite DRAFT rows the approval then overwrote, with
 * no times, no loads and no promise check. Now each one is recorded against the
 * day and the order, checked by planning the day with it BEFORE anything is
 * written, and answered with its consequence — "+10 min · same number of loads
 * · all customer promises still good" — and the exact undo.
 *
 * ABSOLUTE, SO A RETRY IS HARMLESS. Every body names the state it wants ("after
 * that stop, on that driver"), never a relative step, so the safe Operator
 * transport can resend a request whose reply was lost and nothing moves twice.
 */

import { handler, ok, badRequest, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { repairInBackground } from '../../_lib/route-repair-auto.mjs';
import { splitOrderIdsOn } from '../../_lib/order-splits.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { dayWorld } from '../../_lib/day-inputs.mjs';
import { committedPlan } from '../../_lib/committed-plan.mjs';
import { recommendPlan, searchMeter } from '../../_lib/optimizer/adapter.mjs';
import { loadRoutePins, planWithPins, changeBetween,
         PIN_FIRST, PIN_DRIVER, PIN_SEQUENCE, PIN_KINDS, PIN_REASONS } from '../../_lib/route-pins.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/* What a decision row is, as the client and the undo see it. */
const rowOut = (r) => ({
  order_id: r.order_id, kind: r.kind || PIN_FIRST, reason: r.reason || null,
  target_driver_id: r.target_driver_id || null,
  seq_rank: r.seq_rank === undefined || r.seq_rank === null ? null : Number(r.seq_rank)
});

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const date = new URL(context.request.url).searchParams.get('date') || '';
  if (!DATE_RE.test(date)) return badRequest('date should look like 2026-09-12');
  return ok({ date, pins: await loadRoutePins(db, date) });
});

async function postPins(context) {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const date = String(body.date || '').trim();
  if (!DATE_RE.test(date)) return badRequest('date should look like 2026-09-12');
  const action = String(body.action || '').trim().toUpperCase();
  const who = (actor && actor.identity) || 'operator';
  const ts = nowIso();

  /* ---- back to HSF's own plan ---- */
  if (action === 'RESET') {
    const r = await db.prepare(
      `UPDATE route_order_pins SET removed_at = ?, removed_by = ?
        WHERE delivery_date = ? AND removed_at IS NULL`).bind(ts, who, date).run();
    const removed = (r && r.meta && r.meta.changes) || 0;
    await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'ROUTE_PINS_RESET',
      entityType: 'delivery_date', entityId: date, after: { removed } });
    return ok({ date, removed, says: removed
      ? 'Back to HSF’s suggested order.' : 'Nothing was pinned, so the order is already HSF’s suggestion.' });
  }

  const orderId = String(body.order_id || '').trim();

  /* ---- remove one decision ---- */
  if (action === 'UNPIN') {
    if (!orderId) return badRequest('order_id is required');
    const r = await db.prepare(
      `UPDATE route_order_pins SET removed_at = ?, removed_by = ?
        WHERE delivery_date = ? AND order_id = ? AND removed_at IS NULL`)
      .bind(ts, who, date, orderId).run();
    const removed = (r && r.meta && r.meta.changes) || 0;
    await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'ROUTE_PIN_REMOVED',
      entityType: 'order', entityId: orderId, after: { date, removed } });
    return ok({ date, order_id: orderId, removed });
  }

  /* AN ORDER SPLIT BETWEEN DRIVERS (split-order-1) already says who carries each part; it is changed on the order. */
  const splitIds = await splitOrderIdsOn(db, date);
  if (action !== 'RESTORE' && orderId && splitIds.has(orderId)) {
    return fail(409, 'ORDER_IS_SPLIT', 'This order is split between drivers. Change the split on the order, or merge it ' +
      'back into one, instead.', { pinned: false });
  }

  if (![PIN_FIRST, 'ASSIGN', 'MOVE', 'RESTORE'].includes(action)) {
    return badRequest('action must be FIRST, ASSIGN, MOVE, RESTORE, UNPIN or RESET');
  }
  if (action !== 'RESTORE' && !orderId) return badRequest('order_id is required');

  /* ---- the day as it stands, and HSF's own plan for it ---- */
  const world = await dayWorld(db, context.env, date, {});
  const onDay = (id) => (world.inputs.orders || []).some((o) => o.id === id);
  if (action !== 'RESTORE' && !onDay(orderId)) {
    return badRequest('That delivery is not on this day, so it cannot be arranged on it.',
      { pinned: false });
  }
  const build = (extra) => world.buildFor(undefined, extra);
  /* ONE SEARCH BUDGET FOR THE WHOLE REQUEST (planner-fit-1, as plan-cpu-1 gave the plan GET): a pin is checked by
     planning the day three or four times (HSF's own plan, the plan as it stands, the plan with the change, a retry),
     and on Saturday the first pin on Sunday died with Cloudflare 1102 doing exactly that unmetered. */
  const meter = searchMeter();
  const recommend = (inp) => recommendPlan(inp, { judgements: world.judgements, meter });
  const rows = world.pins;
  const suggested = recommend(build({}));
  const current = planWithPins({ build, recommend, pins: rows, suggested });
  const currentPlan = current.plan;

  const holderIn = (plan, id) => {
    for (const a of ((plan && plan.assignments) || [])) {
      const i = (a.stops || []).findIndex((st) => st.order_id === id);
      if (i >= 0) return { driver_id: a.driver_id, driver_name: a.driver_name, order: a.stops.map((st) => st.order_id), index: i };
    }
    return null;
  };
  const without = (ids) => { const s = new Set(ids); return rows.filter((r) => !s.has(r.order_id)); };
  const drivingToday = (id) => (world.inputs.planDrivers || []).some((d) => d.id === id);

  /* ---- plan it with the change, and only then write it ---- */
  async function decide(candidate, affected, extra = {}) {
    const result = planWithPins({ build, recommend, pins: candidate, suggested });
    const conflict = (result.conflicts || []).find((c) => affected.includes(c.order_id));
    if (conflict) return fail(409, 'PIN_CONFLICT', conflict.why, { pinned: false });
    /* WHO IS STILL OFF THE ROUTE, BY NAME (planner-fit-1): a pin on a day that already leaves somebody out is
       accepted when it leaves nobody MORE out, and the answer says who remains unserved either way. */
    const nameOf = new Map((world.inputs.orders || []).map((o) => [o.id, o.customer_name || null]));
    const named = (ids) => (ids || []).map((id) => ({ order_id: id, customer_name: nameOf.get(id) || null }));
    if (result.refused) {
      return fail(409, 'PIN_REFUSED', result.refused.says,
        { pinned: false, reason: result.refused.reason,
          unserved: named(result.refused.unserved_order_ids || (currentPlan.unassigned || []).map((u) => u.order_id)) });
    }
    const kept = new Set(candidate.filter((r) => r.id).map((r) => r.id));
    const removed = rows.filter((r) => !kept.has(r.id));
    const inserts = candidate.filter((r) => !r.id);
    const statements = [];
    for (const r of removed) {
      statements.push(db.prepare(
        `UPDATE route_order_pins SET removed_at = ?, removed_by = ? WHERE id = ? AND removed_at IS NULL`)
        .bind(ts, who, r.id));
    }
    for (const r of inserts) {
      statements.push(db.prepare(
        `INSERT INTO route_order_pins
           (id, delivery_date, order_id, kind, reason, target_driver_id, seq_rank, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(newId('pin'), date, r.order_id, r.kind, r.reason || 'OWNER_DECISION',
              r.target_driver_id || null,
              r.seq_rank === undefined || r.seq_rank === null ? null : Number(r.seq_rank),
              who, ts));
    }
    if (statements.length) await db.batch(statements);

    const change = changeBetween(currentPlan, result.plan);
    /* THE EXACT UNDO: put back precisely the decisions this replaced, for
       precisely the deliveries it touched. Absolute, so it is safe to retry. */
    const touched = [...new Set(removed.map((r) => r.order_id).concat(inserts.map((r) => r.order_id)))];
    const undo = { action: 'RESTORE', order_ids: touched, rows: removed.map(rowOut) };
    await audit(db, { actorType: 'OPERATOR', actorId: who,
      action: action === PIN_FIRST ? 'ROUTE_PIN_FIRST' : 'ROUTE_DECISION_' + action,
      entityType: action === 'RESTORE' ? 'delivery_date' : 'order',
      entityId: action === 'RESTORE' ? date : orderId,
      after: { date, inserted: inserts.map(rowOut), removed: removed.map(rowOut),
               change: { paid_minutes_delta: change.paid_minutes_delta, reloads_delta: change.reloads_delta,
                         promises_at_risk: change.promises_at_risk } } });
    const unserved = named(result.unserved || (result.plan.unassigned || []).map((u) => u.order_id));
    const offWords = unserved.length
      ? ' · Still off the route: ' + unserved.map((u) => u.customer_name || 'a customer').join(', ') : '';
    const swapWords = result.swapped && result.swapped.off.length
      ? ' · ' + named(result.swapped.off).map((u) => u.customer_name || 'a customer').join(', ') + ' now off the route' +
        (result.swapped.on.length ? ', ' + named(result.swapped.on).map((u) => u.customer_name || 'a customer').join(', ') + ' back on' : '')
      : '';
    return ok({ date, order_id: orderId || null, applied: true, pinned: true, action,
                change, cost: result.cost, versus_hsf: result.cost,
                says: change.says + swapWords + offWords, unserved, swapped: result.swapped ? {
                  off: named(result.swapped.off), on: named(result.swapped.on) } : null,
                undo, decisions: candidate.map(rowOut), ...extra });
  }

  /* ---- undo ---- */
  if (action === 'RESTORE') {
    const ids = Array.isArray(body.order_ids) ? body.order_ids.map(String) : [];
    const back = (Array.isArray(body.rows) ? body.rows : [])
      .filter((r) => r && r.order_id && PIN_KINDS.includes(String(r.kind || '').toUpperCase()))
      .map((r) => ({ order_id: String(r.order_id), kind: String(r.kind).toUpperCase(),
                     reason: PIN_REASONS.includes(String(r.reason || '').toUpperCase()) ? String(r.reason).toUpperCase()
                       : (/^Referred by /.test(String(r.reason || '')) ? String(r.reason).slice(0, 120) : 'OWNER_DECISION'),
                     target_driver_id: r.target_driver_id || null,
                     seq_rank: r.seq_rank === undefined || r.seq_rank === null ? null : Number(r.seq_rank) }));
    const all = [...new Set(ids.concat(back.map((r) => r.order_id)))];
    if (!all.length) return badRequest('Nothing to put back.');
    const same = JSON.stringify(rows.filter((r) => all.includes(r.order_id)).map(rowOut)
      .sort((a, b) => a.order_id.localeCompare(b.order_id))) ===
      JSON.stringify(back.slice().sort((a, b) => a.order_id.localeCompare(b.order_id)));
    if (same) return ok({ date, applied: true, already: true, action, says: 'Already back how it was.' });
    return decide(without(all).concat(back), all);
  }

  /* THE ROUTE LYLE IS LOOKING AT (IN-9 follow-up). On a sent day that is the route that was sent — the
     one on the drivers' phones — not a fresh plan of the day, which can differ (his earlier arrangement,
     a repair he sent). A MOVE resolved against a fresh plan recorded the fresh plan's order for every
     other stop, and the repair then rewrote the sent route to it. So on a sent day "where it is now"
     and "straight after that stop" are read from the sent route; before sending, from the plan. */
  const sentPlan = await committedPlan(db, date).catch(() => null);
  const lookingAt = sentPlan
    ? { assignments: (sentPlan.assignments || []).map((a) => ({ driver_id: a.driver_id, driver_name: a.driver_name,
        stops: (a.stops || []).filter((st) => String(st.status || '').toUpperCase() !== 'CANCELED') })) }
    : currentPlan;
  const here = holderIn(lookingAt, orderId);

  /* ---- this delivery with that driver ---- */
  if (action === 'ASSIGN') {
    const driverId = String(body.driver_id || '').trim();
    if (!driverId) return badRequest('driver_id is required');
    if (!drivingToday(driverId)) {
      return fail(409, 'PIN_REFUSED', 'That driver is not driving this day.', { pinned: false, reason: 'DRIVER_NOT_ON_DAY' });
    }
    /* ALREADY TRUE IS NOT ALREADY DECIDED (probe finding). When HSF's plan happened
       to have the delivery with that driver, this answered "Already with …" and
       stored nothing — so the next edit re-planned the day and silently moved it
       away. Lyle said where it goes; that is recorded whether or not it is already
       so. Only an identical stored decision is "already". */
    const sameDecision = rows.some((r) => r.order_id === orderId && r.kind === PIN_DRIVER &&
      r.target_driver_id === driverId);
    if (sameDecision) {
      return ok({ date, order_id: orderId, applied: true, already: true, action,
                  says: 'Already with ' + String((here && here.driver_name) || 'that driver').split(' ')[0] + '.' });
    }
    return decide(without([orderId]).concat([{ order_id: orderId, kind: PIN_DRIVER,
      reason: 'OWNER_DECISION', target_driver_id: driverId }]), [orderId]);
  }

  /* ---- put it straight after that stop ---- */
  const moveTo = (driverId, afterId) => {
    const target = holderIn(lookingAt, afterId || '__none__');
    const list = ((lookingAt.assignments || []).find((a) => a.driver_id === driverId) || { stops: [] })
      .stops.map((st) => st.order_id).filter((id) => id !== orderId);
    if (afterId && !list.includes(afterId)) return { error: true, target };
    const at = afterId ? list.indexOf(afterId) + 1 : 0;
    const next = list.slice(); next.splice(at, 0, orderId);
    /* A part of a split order is not recorded in his arrangement: the split places it (split-order-1). */
    return { next: next.filter((id) => !splitIds.has(id)) };
  };

  if (action === 'MOVE' || action === PIN_FIRST) {
    const reason = PIN_REASONS.includes(String(body.reason || '').toUpperCase())
      ? String(body.reason).toUpperCase() : 'OWNER_DECISION';
    const requestedDriver = String(body.driver_id || '').trim();
    const driverId = requestedDriver || (here && here.driver_id) || '';
    const afterId = action === PIN_FIRST ? null
      : (body.after_order_id === null || body.after_order_id === undefined || body.after_order_id === ''
          ? null : String(body.after_order_id));
    if (afterId === orderId) return badRequest('A delivery cannot go after itself.');
    if (!driverId) {
      return fail(409, 'PIN_REFUSED',
        'That delivery is not on anybody’s route yet, so it cannot be put first.', { pinned: false });
    }
    if (requestedDriver && !drivingToday(requestedDriver)) {
      return fail(409, 'PIN_REFUSED', 'That driver is not driving this day.', { pinned: false, reason: 'DRIVER_NOT_ON_DAY' });
    }

    const sequenced = rows.some((r) => (r.kind === PIN_SEQUENCE) && r.target_driver_id === driverId);

    /* A PLAIN "FIRST" STAYS A FIRST PIN — the 5.0H.79F decision, unchanged —
       unless Lyle has already arranged that driver's order, in which case
       first is simply the top of his arrangement. */
    if (action === PIN_FIRST && !sequenced && !requestedDriver) {
      if (rows.some((p) => p.order_id === orderId && (p.kind || PIN_FIRST) === PIN_FIRST)) {
        return ok({ date, order_id: orderId, pinned: true, already: true, applied: true, action,
                    says: 'That delivery is already first.' });
      }
      return decide(without([orderId]).concat([{ order_id: orderId, kind: PIN_FIRST, reason }]), [orderId]);
    }

    const placed = moveTo(driverId, afterId);
    if (placed.error) {
      return fail(409, 'PIN_REFUSED',
        'The stop to put it after is not on that route any more. Refresh and try again.', { pinned: false });
    }
    /* Same rule as ASSIGN: "already in that place" only when Lyle's arrangement of
       that route is ALREADY RECORDED in exactly this order — not when HSF's plan
       merely happens to match it. */
    const recorded = placed.next.every((id, i) => rows.some((r) => r.order_id === id &&
      r.kind === PIN_SEQUENCE && r.target_driver_id === driverId && Number(r.seq_rank) === i));
    if (recorded && here && here.driver_id === driverId &&
        JSON.stringify(here.order) === JSON.stringify(placed.next)) {
      return ok({ date, order_id: orderId, applied: true, already: true, action,
                  says: action === PIN_FIRST ? 'That delivery is already first.' : 'Already in that place.' });
    }
    /* THE WHOLE ORDER OF THAT DRIVER'S DAY BECOMES LYLE'S. A reorder is a
       statement about every stop's position relative to the others, so every
       stop on that route is recorded in the new order; the loads, the reload
       and the times are recomputed from it. */
    const seqRows = placed.next.map((id, i) => ({ order_id: id, kind: PIN_SEQUENCE, reason,
      target_driver_id: driverId, seq_rank: i }));
    return decide(without(placed.next).concat(seqRows), placed.next);
  }

  return badRequest('Unrecognised action.');
}

/* A PIN ON A SENT DAY IS A FEASIBILITY CHANGE (ST1). The sent route is not touched: the day is checked
   for a repair in the background, and any change it proposes waits for Lyle (REVIEW REPAIR). A day
   that was never sent costs one indexed read. */
export const onRequestPost = handler(async (context) => {
  let date = null;
  try { const b = await context.request.clone().json(); date = b && b.date; } catch { date = null; }
  const res = await postPins(context);
  try {
    if (res && res.status === 200 && DATE_RE.test(String(date || ''))) await repairInBackground(context, date, 'PIN_CHANGED');
  } catch { /* the pin itself stands */ }
  return res;
});
