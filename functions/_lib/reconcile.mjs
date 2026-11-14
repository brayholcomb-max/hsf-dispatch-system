/* BUSINESS TRUTH CONVERGES BY ITSELF (5.0H.81E, P0).
 *
 * HSF cannot learn from deliveries whose lifecycle is wrong, and nobody should
 * have to remember to tidy it. This module does two different things, kept
 * apart on purpose:
 *
 *   CONVERGE — where HSF's own authoritative evidence proves a delivery was
 *   completed and only derived state failed to follow (an event written before
 *   the 5.0H.20 one-batch fix, a manual record that closed the order and not the
 *   stop), the derived state is brought into line. Every write is guarded by the
 *   state it expects, so running this twice, or at the same moment from two
 *   screens, changes nothing the second time. It never creates an order, a stop,
 *   a payment, a revenue line or a follow-up. One delivery stays one delivery.
 *
 *   ASK — where no authoritative completion exists (a past day run off the app,
 *   a DELIVERED event that never became COMPLETE), nothing is inferred. The rows
 *   are returned for a person to confirm, grouped by business date, and the
 *   confirmation path (manual-day) records MANUAL_CONFIRMED facts only: that it
 *   happened, who confirmed it, when. Never times, positions, counts or money
 *   verification.
 *
 * PRODUCTION only. Practice, test and pre-cutover rows are neither repaired nor
 * asked about.
 */

import { nowIso, newId } from './db.mjs';
import { deliveredFeeSettleStatements, releaseSettledFeeObligations } from './delivered-fee-settle.mjs';
import { convergeLateCloseouts, readLateCloseoutsToSettle } from './stop-settle.mjs';

export const RECON = {
  COMPLETE_EVENT_STOP_OPEN: 'COMPLETE_EVENT_STOP_OPEN',
  COMPLETED_STOP_ORDER_OPEN: 'COMPLETED_STOP_ORDER_OPEN',
  PAST_DAY_NO_APP_CLOSEOUT: 'PAST_DAY_NO_APP_CLOSEOUT',
  DELIVERED_NEVER_COMPLETED: 'DELIVERED_NEVER_COMPLETED',
  DUPLICATE_COMPLETE_EVENTS: 'DUPLICATE_COMPLETE_EVENTS'
};

export const CLASS = {
  AUTO_REPAIRABLE: 'AUTO_REPAIRABLE',
  MANUAL_HISTORICAL_CONFIRMATION_NEEDED: 'MANUAL_HISTORICAL_CONFIRMATION_NEEDED',
  STILL_ACTIVE: 'STILL_ACTIVE',
  UNKNOWN: 'UNKNOWN'
};

const OPEN_ORDER = `('NEW','ACKNOWLEDGED','ASSIGNED')`;
const PROD_STOP = `(s.data_mode IS NULL OR s.data_mode = 'PRODUCTION') AND s.practice_session_id IS NULL`;
const PROD_ORDER = `(o.data_mode IS NULL OR o.data_mode = 'PRODUCTION') AND o.practice_session_id IS NULL
  AND COALESCE(o.pre_cutover, 0) = 0 AND o.archived_at IS NULL`;

/* What authoritative evidence says, without writing anything. */
export async function findContradictions(db, { today }) {
  const out = [];
  /* The five questions are independent and start together (OCP1): one round trip, not five. Findings
     keep their order. */
  const quiet = (p) => { p.catch(() => {}); return p; };
  const pre = {
    eventButOpen: quiet(db.prepare(
        `SELECT s.id AS stop_id, s.order_id, s.status AS stop_status, r.route_date
           FROM route_stops s JOIN routes r ON r.id = s.route_id
          WHERE ${PROD_STOP} AND UPPER(s.status) NOT IN ('COMPLETE','CANCELED')
            AND EXISTS (SELECT 1 FROM completion_events e
                         WHERE e.route_stop_id = s.id AND e.event_type = 'COMPLETE')`
      ).all()),
    stopButOrder: quiet(db.prepare(
        `SELECT s.id AS stop_id, s.order_id, o.order_status, r.route_date
           FROM route_stops s JOIN routes r ON r.id = s.route_id JOIN orders o ON o.id = s.order_id
          WHERE ${PROD_STOP} AND ${PROD_ORDER}
            AND (UPPER(s.status) = 'COMPLETE'
                 OR EXISTS (SELECT 1 FROM completion_events e WHERE e.route_stop_id = s.id AND e.event_type = 'COMPLETE'))
            AND o.order_status IN ${OPEN_ORDER}`
      ).all()),
    deliveredOnly: quiet(db.prepare(
        `SELECT s.id AS stop_id, s.order_id, r.route_date
           FROM route_stops s JOIN routes r ON r.id = s.route_id
          WHERE ${PROD_STOP} AND UPPER(s.status) NOT IN ('COMPLETE','CANCELED')
            AND EXISTS (SELECT 1 FROM completion_events e WHERE e.route_stop_id = s.id AND e.event_type = 'DELIVERED')
            AND NOT EXISTS (SELECT 1 FROM completion_events e WHERE e.route_stop_id = s.id AND e.event_type = 'COMPLETE')
            /* ALREADY CONFIRMED BY HAND (ops-integrity-1, books B6). The same exclusion as pastOpen below:
               a delivery recorded in past_deliveries has its answer. Without it production's 9/26 order
               (late closeout, then recorded by hand with its own ledger line) was asked about for ever on
               TODAY and MONEY, and that stale item fed the $109 link question that produced a wrong link. */
            AND NOT EXISTS (SELECT 1 FROM past_deliveries p WHERE p.order_id = s.order_id)`
      ).all()),
    dupes: quiet(db.prepare(
        `SELECT e.route_stop_id AS stop_id, COUNT(*) AS n FROM completion_events e
          WHERE e.event_type = 'COMPLETE' GROUP BY e.route_stop_id HAVING COUNT(*) > 1`
      ).all()),
    pastOpen: quiet(db.prepare(
        `SELECT o.id AS order_id, COALESCE(o.planned_date, o.requested_date) AS business_date,
                o.order_status, COALESCE(o.pre_cutover, 0) AS pre_cutover
           FROM orders o
          WHERE (o.data_mode IS NULL OR o.data_mode = 'PRODUCTION') AND o.practice_session_id IS NULL
            AND o.archived_at IS NULL AND o.order_status IN ${OPEN_ORDER}
            AND COALESCE(o.planned_date, o.requested_date) IS NOT NULL
            AND COALESCE(o.planned_date, o.requested_date) < ?
            AND NOT EXISTS (SELECT 1 FROM past_deliveries p WHERE p.order_id = o.id)
            /* A DELIVERY HSF PLANNED. An old order that never reached a route is a
               stale record, not a day that happened off the app, and asking about it
               would put a backlog on TODAY (the badge counts current work). All six
               production rows the 2026-09-13 audit found were on routes. */
            AND EXISTS (SELECT 1 FROM route_stops s WHERE s.order_id = o.id
                         AND UPPER(s.status) <> 'CANCELED')
            AND NOT EXISTS (SELECT 1 FROM route_stops s JOIN completion_events e ON e.route_stop_id = s.id
                             WHERE s.order_id = o.id AND e.event_type IN ('COMPLETE','DELIVERED'))`
      ).bind(today).all())
  };

  const { results: eventButOpen = [] } = await pre.eventButOpen;
  for (const r of eventButOpen) out.push({ kind: RECON.COMPLETE_EVENT_STOP_OPEN, class: CLASS.AUTO_REPAIRABLE, ...r });

  const { results: stopButOrder = [] } = await pre.stopButOrder;
  for (const r of stopButOrder) out.push({ kind: RECON.COMPLETED_STOP_ORDER_OPEN, class: CLASS.AUTO_REPAIRABLE, ...r });

  const { results: deliveredOnly = [] } = await pre.deliveredOnly;
  for (const r of deliveredOnly) {
    out.push({ kind: RECON.DELIVERED_NEVER_COMPLETED,
      class: r.route_date < today ? CLASS.MANUAL_HISTORICAL_CONFIRMATION_NEEDED : CLASS.STILL_ACTIVE, ...r });
  }

  const { results: dupes = [] } = await pre.dupes;
  for (const r of dupes) out.push({ kind: RECON.DUPLICATE_COMPLETE_EVENTS, class: CLASS.UNKNOWN, ...r });

  /* A PAST DAY WITH OPEN ORDERS AND NO APP CLOSEOUT. The date is the order's
     own (planned, else requested). Not already confirmed by hand, and no
     completion or delivery evidence of any kind on any of its stops. */
  /* PRE-CUTOVER ORDERS ARE ASKED ABOUT TOO (2026-09-13 production audit). Two
     live open orders predate the cutover (one from 2026-08-29); leaving them out
     would hide exactly the historical deliveries this question exists for. They
     are only ever asked about, never converged. */
  const { results: pastOpen = [] } = await pre.pastOpen;
  for (const r of pastOpen) out.push({ kind: RECON.PAST_DAY_NO_APP_CLOSEOUT, class: CLASS.MANUAL_HISTORICAL_CONFIRMATION_NEEDED, ...r });

  return out;
}

/* Bring derived state into line with authoritative completion evidence.
   Guarded, idempotent, audited per change. Returns what actually changed. */
export async function convergeCompletedDeliveries(db, { actor = 'SYSTEM:reconcile' } = {}) {
  const ts = nowIso();
  const changed = [];

  /* Both questions are asked at once (OCP1); the orders are asked again only if a stop was
     actually closed, because that is the only way the first loop can change the second answer. */
  const ordersRead = () => db.prepare(
    `SELECT DISTINCT o.id FROM orders o JOIN route_stops s ON s.order_id = o.id
      WHERE ${PROD_STOP} AND ${PROD_ORDER} AND UPPER(s.status) = 'COMPLETE'
        AND o.order_status IN ${OPEN_ORDER}`
  ).all();
  /* A STOP THE DRIVER ALREADY ANSWERED FOR LATE (driver-close-1, 1c): read with the two questions below (one round
     trip), settled from his answer first, so a YES is a COMPLETE stop whose order this same pass completes. */
  const lateRows = readLateCloseoutsToSettle(db);
  const ordersFirst = ordersRead();
  ordersFirst.catch(() => {});
  const stopsOpenP = db.prepare(
    `SELECT s.id FROM route_stops s
      WHERE ${PROD_STOP} AND UPPER(s.status) NOT IN ('COMPLETE','CANCELED')
        AND EXISTS (SELECT 1 FROM completion_events e WHERE e.route_stop_id = s.id AND e.event_type = 'COMPLETE')`
  ).all();
  stopsOpenP.catch(() => {});
  try {
    for (const s of await convergeLateCloseouts(db, { ts, rows: lateRows })) {
      changed.push({ kind: 'LATE_CLOSEOUT_SETTLED', stop_id: s.stop_id, delivered: s.delivered });
    }
  } catch (e) { /* asked again on the next load */ }
  const { results: stops = [] } = await stopsOpenP;
  for (const s of stops) {
    const res = await db.prepare(
      `UPDATE route_stops SET status = 'COMPLETE', updated_at = ?
        WHERE id = ? AND UPPER(status) NOT IN ('COMPLETE','CANCELED')`
    ).bind(ts, s.id).run();
    if (res && res.meta && res.meta.changes) {
      changed.push({ kind: RECON.COMPLETE_EVENT_STOP_OPEN, stop_id: s.id });
      await auditChange(db, actor, 'route_stop', s.id, 'RECONCILED_STOP_COMPLETE', ts);
    }
  }

  const { results: orders = [] } = changed.length ? await ordersRead() : await ordersFirst;
  for (const o of orders) {
    /* The completion and the fee settlement are ONE batch (5.0H.120.6): an order that closes here is not still
       "waiting on" a long-distance fee nobody asked for. The settlement statements are guarded by the order's own
       state (unsettled and not cancelled), so a replay, or an order another path completed first, changes nothing. */
    const [res] = await db.batch([
      db.prepare(
        `UPDATE orders SET order_status = 'COMPLETED', updated_at = ?
          WHERE id = ? AND order_status IN ${OPEN_ORDER}`
      ).bind(ts, o.id),
      ...deliveredFeeSettleStatements(db, o.id, { ts })
    ]);
    if (res && res.meta && res.meta.changes) {
      await releaseSettledFeeObligations(db, [o.id]);
      changed.push({ kind: RECON.COMPLETED_STOP_ORDER_OPEN, order_id: o.id });
      await auditChange(db, actor, 'order', o.id, 'RECONCILED_ORDER_COMPLETED', ts);
    }
  }
  return { changed };
}

async function auditChange(db, actor, entityType, entityId, action, ts) {
  await db.prepare(
    `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
     VALUES (?, 'SYSTEM', ?, ?, ?, ?, NULL, ?, ?)`
  ).bind(newId('aud'), actor, action, entityType, entityId,
    JSON.stringify({ basis: 'AUTHORITATIVE_COMPLETION_EVIDENCE' }), ts).run();
}

/* The Bray-owned question, one line per business date. */
export function historicalQuestions(findings) {
  const byDate = new Map();
  for (const f of findings) {
    if (f.class !== CLASS.MANUAL_HISTORICAL_CONFIRMATION_NEEDED) continue;
    const d = f.business_date || f.route_date || 'unknown date';
    if (!byDate.has(d)) byDate.set(d, []);
    byDate.get(d).push(f);
  }
  return [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, rows]) => ({
    date, count: rows.length, order_ids: rows.map((r) => r.order_id).filter(Boolean)
  }));
}
