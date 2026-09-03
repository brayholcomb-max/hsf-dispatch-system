/* POST /api/operator/defer — move a customer HSF cannot fit to another day.
 *
 * The one action a short Saturday asks for. Everything before this point is
 * analysis; this is where a person decides, and it is deliberately the only
 * place that decision can be made.
 *
 * WHAT IT IS NOT.
 *
 * It is not a cancellation, and it must never become one by accident. The order
 * keeps its status, its price, its customer and its items. What changes is one
 * fact about the CONVERSATION: HSF could not fit them on that Saturday, and
 * either has a new date for them or owes them a call. A deferred customer is
 * still owed a delivery, and the whole shape of this endpoint — no status
 * change, no archive, a database trigger that refuses to let a deferral coexist
 * with a cancellation — exists so that nobody can quietly forget them.
 *
 * It also does not TELL the customer anything. Sending a message on HSF's
 * behalf is a separate, deliberate act with its own approval, and a
 * rescheduling text that goes out because somebody tapped a capacity button
 * would be exactly the sort of thing this codebase refuses to do.
 *
 * THE OVERRIDE.
 *
 * Harlan can move somebody other than the recommendation, and should be able to:
 * he knows things about these customers that no field in this database holds.
 * What he does not get is to do it without being told the consequence. If his
 * choice breaks a promise the recommendation was protecting, the response says
 * so plainly and requires him to confirm — once, in the same words a person
 * would use — rather than refusing outright or letting it through silently.
 */

import { handler, ok, badRequest, requireDb, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, auditStatement } from '../../_lib/db.mjs';
import { judgeOrders, TIER } from '../../_lib/priority.mjs';
import { commitmentInterval } from '../../_lib/commitments.mjs';

export const POLICY_REVISION = 1;

/* The next Saturday after the one that would not fit. Suggested, never
   promised: HSF has not spoken to the customer, so this is where the delivery
   is PENCILLED, and the obligation to actually agree it with them stands until
   somebody does. */
export function nextDeliveryDate(fromISO) {
  const d = new Date(Date.parse(fromISO + 'T12:00:00Z'));
  if (isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + 7);
  return d.toISOString().slice(0, 10);
}

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);

  const date = String((body && body.date) || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return badRequest('A delivery date is required.');
  }

  const orderIds = Array.isArray(body && body.order_ids)
    ? body.order_ids.map((x) => String(x || '').trim()).filter(Boolean) : [];
  if (!orderIds.length) {
    return badRequest('Say which customer is moving.');
  }

  /* WHERE THEY GO.
   *
   * Defaults to the next normal delivery day, which is what HSF would tell them
   * anyway. That is a SUGGESTION and the response says so — `deferred_at` is
   * set, the customer has not been spoken to, and the next step is a phone
   * call. A pencilled date is not a promise, and nothing here pretends
   * otherwise.
   *
   * Left blank the date would not actually move: the day an order belongs to is
   * COALESCE(planned_date, requested_date), so clearing planned_date drops the
   * customer straight back onto the Saturday that could not fit them. That was
   * the first version of this, and the symptom was a deferral that reported
   * success and changed nothing. */
  const explicit = body && body.to_date ? String(body.to_date).trim() : null;
  if (explicit && !/^\d{4}-\d{2}-\d{2}$/.test(explicit)) {
    return badRequest('That is not a date.');
  }
  if (explicit && explicit <= date) {
    return badRequest('A customer cannot be moved to a day that has already gone.');
  }
  const toDate = explicit || nextDeliveryDate(date);
  if (!toDate) return badRequest('That is not a date.');
  /* True whenever HSF has not actually agreed this with the customer, which is
     every case except one where the operator typed a date they had just been
     given on the phone. */
  const needsNewDate = !explicit;

  const placeholders = orderIds.map(() => '?').join(',');
  const { results: orders = [] } = await db.prepare(
    `SELECT * FROM orders WHERE id IN (${placeholders})
       AND archived_at IS NULL AND pre_cutover = 0`
  ).bind(...orderIds).all();

  if (orders.length !== orderIds.length) {
    return badRequest('One of those orders is not on this day any more. Open the plan again.');
  }
  const worked = orders.filter((o) =>
    ['DELIVERED', 'COMPLETE', 'CANCELED', 'VOID'].includes(String(o.order_status).toUpperCase()));
  if (worked.length) {
    return badRequest('That delivery has already happened. Nothing was changed.');
  }

  /* WHAT MOVING THEM ACTUALLY COSTS, said before it is done.

     Re-judged here rather than trusted from the request, because the browser
     has been sitting on that screen for who knows how long and a customer may
     have paid in the meantime. */
  const judgements = await judgeOrders(db, orders, date, commitmentInterval);
  const promisesBroken = judgements.filter((j) => j.tier === TIER.PROTECTED);

  /* The consequence is surfaced, not enforced. Harlan may well know that the
     Hendersons are away next week and are perfectly happy to wait — that is a
     fact this database does not have and he does. What he does not get is to
     find out afterwards. */
  const confirmed = !!(body && body.confirm_breaks_promise);
  if (promisesBroken.length && !confirmed) {
    return ok({
      ok: false,
      needs_confirmation: true,
      breaks_promise: promisesBroken.map((j) => ({
        order_id: j.order_id,
        name: (orders.find((o) => o.id === j.order_id) || {}).customer_name || '',
        why: j.reasons
      })),
      message: promisesBroken.length === 1
        ? 'HSF has already promised this delivery. Moving it is a call, not a text — confirm if that is what you mean to do.'
        : 'HSF has already promised these deliveries. Moving them is a call, not a text — confirm if that is what you mean to do.'
    });
  }

  const ts = nowIso();
  const decisionId = newId('dfr');

  /* Was this what the software recommended, or did the owner choose somebody
     else? The disagreement is the interesting record — a policy that is
     overridden every week is a policy that is wrong. */
  const recommended = Array.isArray(body && body.recommended_order_ids)
    ? body.recommended_order_ids.map(String).sort() : null;
  const chosen = orderIds.slice().sort();
  const overrode = recommended !== null && recommended.join(',') !== chosen.join(',');

  const statements = [];

  statements.push(db.prepare(
    `INSERT INTO defer_decisions
       (id, delivery_date, policy_revision, orders_considered, judgements_json,
        recommended_served_json, recommended_deferred_json, economics_json,
        alternatives_json, headline, why,
        chosen_deferred_json, decided_by, decided_at, owner_overrode,
        override_reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    decisionId, date, POLICY_REVISION,
    Number((body && body.orders_considered) || orders.length),
    JSON.stringify(judgements),
    JSON.stringify((body && body.recommended_served_order_ids) || []),
    JSON.stringify(recommended || []),
    JSON.stringify((body && body.economics) || null),
    JSON.stringify((body && body.alternatives) || []),
    (body && body.headline) || null,
    (body && body.why) || null,
    JSON.stringify(chosen),
    (actor && actor.identity) || 'operator', ts,
    overrode ? 1 : 0,
    (body && body.override_reason) ? String(body.override_reason).slice(0, 500) : null,
    ts
  ));

  for (const o of orders) {
    /* THE ORDER ITSELF BARELY CHANGES, on purpose.

       planned_date moves (or is cleared, which is what puts the customer back
       on the DATE NEEDED list where somebody will see them). order_status is
       untouched — a customer waiting for a new date is not a different KIND of
       customer, and inventing a status for them would mean every screen, report
       and money query has to learn about it, with the first one that forgets
       silently dropping somebody who is still owed a delivery. */
    statements.push(db.prepare(
      `UPDATE orders
          SET planned_date = ?, deferred_from_date = ?, deferred_at = ?,
              defer_decision_id = ?, revision = revision + 1, updated_at = ?
        WHERE id = ? AND archived_at IS NULL`
    ).bind(toDate, date, ts, decisionId, ts, o.id));

    /* The stop comes off the day it could not fit on. Only ever a PENDING stop:
       a delivery somebody has already made is history and is not the operator's
       to revise. */
    statements.push(db.prepare(
      `DELETE FROM route_stops
        WHERE order_id = ? AND status = 'PENDING'
          AND route_id IN (SELECT id FROM routes WHERE route_date = ?)`
    ).bind(o.id, date));

    statements.push(auditStatement(db, {
      actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator',
      action: 'ORDER_DEFERRED', entityType: 'orders', entityId: o.id,
      before: { planned_date: o.planned_date, deferred_from_date: null },
      after: {
        planned_date: toDate, deferred_from_date: date,
        needs_new_date: needsNewDate, decision: decisionId,
        owner_overrode: overrode
      }
    }));
  }

  await db.batch(statements);

  return ok({
    ok: true,
    decision_id: decisionId,
    moved: orders.map((o) => ({
      order_id: o.id, customer_name: o.customer_name,
      to_date: toDate, needs_new_date: needsNewDate
    })),
    /* Said explicitly in the response so no caller can conclude otherwise. */
    cancelled: false,
    owner_overrode: overrode,
    /* The remaining obligation, stated plainly. Nothing has been sent. */
    next_step: needsNewDate
      ? 'They still need a date. Give them a call when you get a chance.'
      : 'Pencilled in for ' + toDate + '. They have not been told yet.'
  });
});

/* GET /api/operator/defer?date=… — what was decided, and how often HSF is
   running out of capacity. Not on TODAY: this is evidence for a pricing or
   buy-more-wood conversation later, not a thing to look at on a Saturday. */
export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date');

  const rows = date
    ? (await db.prepare(
        `SELECT * FROM defer_decisions WHERE delivery_date = ? ORDER BY created_at DESC`
      ).bind(date).all()).results || []
    : (await db.prepare(
        `SELECT * FROM defer_decisions ORDER BY created_at DESC LIMIT 100`
      ).all()).results || [];

  /* DEMAND PRESSURE. Deliberately plain counting, and deliberately NOT called
     lost revenue: a customer moved to next Saturday is usually still a
     customer, and calling their order "lost" would overstate the case for
     raising prices. What is true is that HSF sold more than it could deliver
     that day, and how often that happens is worth knowing. */
  const pressure = (await db.prepare(
    `SELECT COUNT(DISTINCT deferred_from_date) AS full_days,
            COUNT(*) AS orders_deferred,
            COALESCE(SUM(COALESCE(amount_override_cents, amount_due_cents, 0)), 0) AS deferred_cents
       FROM orders
      WHERE deferred_from_date IS NOT NULL AND archived_at IS NULL AND pre_cutover = 0`
  ).first()) || {};

  /* WHO STILL NEEDS A PHONE CALL.
   *
   * Not "has no date" — every deferred customer now gets pencilled onto the
   * next delivery day, because leaving planned_date empty would drop them
   * straight back onto the Saturday that could not fit them. Pencilled is not
   * agreed, so the question that actually matters is whether anybody has TOLD
   * them: a deferred order with no message sent since it moved is a customer
   * who thinks they are getting wood on a day HSF has quietly changed.
   *
   * That is the one genuinely dangerous state this whole feature can produce,
   * so it is counted from the communication record rather than inferred from
   * an empty column. */
  const waiting = (await db.prepare(
    `SELECT COUNT(*) AS n FROM orders o
      WHERE o.deferred_from_date IS NOT NULL
        AND o.archived_at IS NULL AND o.pre_cutover = 0
        AND o.order_status NOT IN ('CANCELED','VOID')
        AND NOT EXISTS (
          SELECT 1 FROM communication_events c
           WHERE c.order_id = o.id AND c.status = 'SENT'
             AND c.occurred_at > o.deferred_at)`
  ).first()) || {};

  return ok({
    decisions: rows.map((r) => ({
      id: r.id, delivery_date: r.delivery_date,
      policy_revision: r.policy_revision,
      orders_considered: r.orders_considered,
      headline: r.headline, why: r.why,
      recommended_deferred: safeJson(r.recommended_deferred_json, []),
      chosen_deferred: safeJson(r.chosen_deferred_json, []),
      owner_overrode: !!r.owner_overrode,
      override_reason: r.override_reason,
      decided_by: r.decided_by, decided_at: r.decided_at,
      economics: safeJson(r.economics_json, null)
    })),
    demand_pressure: {
      days_that_could_not_fit_everyone: Number(pressure.full_days || 0),
      customers_moved: Number(pressure.orders_deferred || 0),
      value_moved_cents: Number(pressure.deferred_cents || 0),
      still_waiting_for_a_date: Number(waiting.n || 0),
      note: 'Customers moved to another day, not customers lost. Useful evidence ' +
            'about pricing and about buying more wood; not a revenue loss figure.'
    }
  });
});

function safeJson(text, fallback) {
  try { return JSON.parse(text); } catch { return fallback; }
}
