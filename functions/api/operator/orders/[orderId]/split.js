/* /api/operator/orders/:orderId/split — SPLIT ONE ORDER BETWEEN DRIVERS, OR MERGE IT BACK (split-order-1, migration 0117)

     GET     the order's live split (or null), its packages, and who is driving its day (with each truck's size)
     PUT     split it:  { parts: [{ driver_id, items: [{ package, quantity }] }, ...], collects?: <part number> | null }
               parts     two to four, each a different driver, whole packages, adding up to exactly the order
               collects  the part that takes the payment (1-based); null or absent = the part that arrives last
     DELETE  merge it back into one order on one driver (the parts are marked merged, never deleted)

   Owner 11/5: "make sure the app is ready to split one order across two drivers or multiple drivers." This is the
   Operator's explicit choice, the only way a split is ever made (order-splits.mjs rule 1): the planner places each part
   on its driver and never invents one. Nothing is sent and no route is touched here. The next plan of the day carries
   the parts; on a day already sent the change is worked out in the background and waits for REVIEW REPAIR, exactly as
   a route pin does. Refused once any part of the order is delivered: what happened at the door is history. */

import { handler, ok, badRequest, notFound, fail, readJson, requireDb } from '../../../../_lib/http.mjs';
import { requireOperator } from '../../../../_lib/guard.mjs';
import { newId, nowIso, auditStatement } from '../../../../_lib/db.mjs';
import { readItems } from '../../../../_lib/order-items.mjs';
import { validateSplit, liveSplits, firstNameOf, splitMatchesOrder, MAX_PARTS } from '../../../../_lib/order-splits.mjs';
import { isCanDrive } from '../../../../_lib/availability-state.mjs';
import { trucksByDriver, planningCapacityOf } from '../../../../_lib/trucks.mjs';
import { getActiveStandards, forWood } from '../../../../_lib/standards.mjs';
import { woodContext } from '../../../../_lib/wood-type.mjs';
import { juniorEquivalent } from '../../../../_lib/optimizer/adapter.mjs';
import { repairInBackground } from '../../../../_lib/route-repair-auto.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}$/;

async function orderOf(db, orderId) {
  return db.prepare(
    `SELECT id, customer_name, order_status, wood_type, planned_date, requested_date,
            COALESCE(planned_date, requested_date) AS on_date
       FROM orders WHERE id = ?`).bind(orderId).first();
}

/* Who is driving the order's day: a CAN DRIVE answer and a truck the planner can use, with its size in Juniors. */
async function driversOn(db, date) {
  if (!ISO.test(String(date || ''))) return [];
  const { results: rows = [] } = await db.prepare(
    `SELECT a.driver_id, a.response, d.display_name FROM driver_availability a
       JOIN drivers d ON d.id = a.driver_id
      WHERE a.delivery_date = ? AND d.active = 1 AND d.practice_session_id IS NULL
      ORDER BY d.display_name`).bind(date).all().catch(() => ({ results: [] }));
  const trucks = await trucksByDriver(db, { date }).catch(() => new Map());
  return rows.filter(isCanDrive).map((r) => {
    const cap = planningCapacityOf(trucks.get(r.driver_id) || null);
    return { driver_id: r.driver_id, display_name: r.display_name, first_name: firstNameOf(r.display_name),
      capacity_juniors: cap === null ? null : Math.round(cap * 100) / 100 };
  });
}

/* Has the door already happened for any part? A completed stop, or any delivery event, on this order. */
async function alreadyStarted(db, orderId) {
  const row = await db.prepare(
    `SELECT COUNT(*) AS n FROM route_stops s JOIN routes r ON r.id = s.route_id
      WHERE s.order_id = ? AND r.status <> 'CANCELED'
        AND (UPPER(s.status) = 'COMPLETE' OR EXISTS (SELECT 1 FROM completion_events e WHERE e.route_stop_id = s.id
             AND e.event_type IN ('ARRIVED', 'DELIVERED', 'COMPLETE', 'PAYMENT')))`).bind(orderId).first().catch(() => null);
  return Number((row && row.n) || 0) > 0;
}

function splitView(sp, items = null) {
  if (!sp) return null;
  return { parts: sp.parts.map((p) => ({ part: p.key, driver_id: p.driver_id, driver_name: p.driver_name,
    first_name: firstNameOf(p.driver_name), items: p.items })),
    ...(items ? { adds_up: splitMatchesOrder(sp, items) } : {}),
    collects: sp.collects, collects_words: sp.collects
      ? firstNameOf((sp.parts.find((p) => p.key === sp.collects) || {}).driver_name) + ' collects the payment.'
      : 'The driver who gets there last collects the payment.' };
}

async function answer(db, order, extra = {}) {
  const date = order.on_date;
  const items = (await readItems(db, order.id)).map((i) => ({ package: String(i.package).toUpperCase(), quantity: Number(i.quantity) || 1,
    custom_pieces: i.custom_pieces ?? null }));
  const sp = ISO.test(String(date || '')) ? (await liveSplits(db, date, [order.id])).get(order.id) || null : null;
  return ok({ order_id: order.id, delivery_date: date || null, items, split: splitView(sp, items),
    drivers: await driversOn(db, date), max_parts: MAX_PARTS, ...extra });
}

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const order = await orderOf(db, context.params.orderId);
  if (!order) return notFound('No such order');
  return answer(db, order);
});

/* Shared refusals for a split and a merge. */
async function refusal(db, order) {
  const status = String(order.order_status || '').toUpperCase();
  if (status === 'COMPLETED' || status === 'CANCELED') {
    return fail(409, 'ORDER_CLOSED', 'That order is ' + status.toLowerCase() + ', so how it was delivered cannot change.');
  }
  if (!ISO.test(String(order.on_date || ''))) return fail(409, 'DATE_NEEDED', 'Give the order a delivery day first.');
  if (await alreadyStarted(db, order.id)) {
    return fail(409, 'ALREADY_STARTED', 'A driver has already started or delivered part of this order, so the split cannot change now.');
  }
  return null;
}

export const onRequestPut = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const order = await orderOf(db, context.params.orderId);
  if (!order) return notFound('No such order');
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const stop = await refusal(db, order); if (stop) return stop;
  const date = order.on_date;

  const items = (await readItems(db, order.id)).map((i) => ({ package: String(i.package).toUpperCase(), quantity: Number(i.quantity) || 1,
    custom_pieces: i.custom_pieces ?? null }));
  const v = validateSplit(items, body.parts, body.collects);
  if (!v.ok) return fail(400, v.code, v.says);

  /* Every driver is driving that day, and every part fits his truck in one load. */
  const driving = new Map((await driversOn(db, date)).map((d) => [d.driver_id, d]));
  const std = await getActiveStandards(db);
  const wood = await woodContext(db);
  const ostd = forWood(std, wood.of(order));
  for (const p of v.parts) {
    const d = driving.get(p.driver_id);
    if (!d) {
      return fail(409, 'DRIVER_NOT_DRIVING', 'That driver has not said he can drive ' + date + '. Pick someone who is driving that day.',
        { driver_id: p.driver_id });
    }
    const je = p.items.reduce((n, it) => n + it.quantity * juniorEquivalent(it.package, ostd, null), 0);
    if (d.capacity_juniors === null) {
      return fail(409, 'TRUCK_SIZE_UNKNOWN', d.first_name + '’s truck has no size on file, so HSF cannot plan his part.', { driver_id: p.driver_id });
    }
    if (je > d.capacity_juniors + 1e-6) {
      return fail(409, 'PART_BIGGER_THAN_TRUCK', d.first_name + '’s truck carries ' + d.capacity_juniors + ' Juniors, and his part is ' +
        Math.round(je * 100) / 100 + '. Give him less, or another driver.', { driver_id: p.driver_id });
    }
  }

  const ts = nowIso();
  const who = (actor && actor.identity) || 'operator';
  const before = (await liveSplits(db, date, [order.id])).get(order.id) || null;
  const statements = [
    db.prepare(`UPDATE order_split_parts SET merged_at = ?, merged_by = ? WHERE order_id = ? AND merged_at IS NULL`)
      .bind(ts, who + ':REPLACED', order.id)
  ];
  for (const p of v.parts) {
    statements.push(db.prepare(
      `INSERT INTO order_split_parts (id, order_id, delivery_date, part_key, part_count, driver_id, items_json, collects, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(newId('osp'), order.id, date, p.key, v.parts.length, p.driver_id,
      JSON.stringify(p.items.map((it) => ({ package: it.package, quantity: it.quantity }))), v.collects === p.key ? 1 : 0, who, ts));
  }
  statements.push(auditStatement(db, { actorType: 'OPERATOR', actorId: who, action: 'ORDER_SPLIT_SET', entityType: 'order',
    entityId: order.id, before: before ? splitView(before) : null,
    after: { date, collects: v.collects, parts: v.parts.map((p) => ({ part: p.key, driver_id: p.driver_id, items: p.items })) } }));
  await db.batch(statements);
  try { await repairInBackground(context, date, 'PIN_CHANGED'); } catch { /* the split itself stands */ }
  const names = v.parts.map((p) => driving.get(p.driver_id).first_name);
  return answer(db, order, { says: 'Split between ' + names.join(' and ') + '. Open ROUTES to see the times, then send the day.' });
});

export const onRequestDelete = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const order = await orderOf(db, context.params.orderId);
  if (!order) return notFound('No such order');
  const date = order.on_date;
  const before = ISO.test(String(date || '')) ? (await liveSplits(db, date, [order.id])).get(order.id) || null : null;
  if (!before) {
    const anyLive = await db.prepare(`SELECT COUNT(*) AS n FROM order_split_parts WHERE order_id = ? AND merged_at IS NULL`)
      .bind(order.id).first().catch(() => null);
    if (!Number((anyLive && anyLive.n) || 0)) return answer(db, order, { already: true, says: 'This order is already one delivery.' });
  }
  const stop = await refusal(db, order); if (stop) return stop;
  const ts = nowIso();
  const who = (actor && actor.identity) || 'operator';
  await db.batch([
    db.prepare(`UPDATE order_split_parts SET merged_at = ?, merged_by = ? WHERE order_id = ? AND merged_at IS NULL`).bind(ts, who, order.id),
    auditStatement(db, { actorType: 'OPERATOR', actorId: who, action: 'ORDER_SPLIT_MERGED', entityType: 'order', entityId: order.id,
      before: splitView(before), after: { date } })
  ]);
  try { await repairInBackground(context, date, 'PIN_CHANGED'); } catch { /* the merge itself stands */ }
  return answer(db, order, { says: 'Merged back into one delivery. Open ROUTES to see the new plan.' });
});
