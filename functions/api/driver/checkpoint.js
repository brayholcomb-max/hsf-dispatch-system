/* /api/driver/checkpoint — durable backup of a driver's in-progress work.

   The phone saves locally first and always; this is the recovery layer for when
   the phone itself is gone. Checkpoints are append-only and idempotent on
   (driver, route, sequence), so a retry after a flaky connection can never
   duplicate or reorder anything.

   PRIVACY: the server refuses to store details of a stop the driver is not
   currently authorized to see. The route-privacy contract applies here exactly
   as it applies to GET /api/driver/route/current.

     POST { route_id, route_stop_id?, route_version?, checkpoint_type,
            sequence, client_updated_at, completed?, state }  → { stored }
     GET  ?route_id=…   → the latest checkpoint for that route; with no route_id, the latest on a route the
                          phone could still be working (not closed, dated yesterday or later) */

import { handler, ok, badRequest, unauthorized, forbidden, readJson, requireDb } from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { newId, nowIso } from '../../_lib/db.mjs';
import { eventsInBackground } from '../../_lib/operator-events.mjs';
import { businessToday, yesterdayOf } from '../../_lib/business-date.mjs';

const TYPES = new Set(['STEP', 'COUNT', 'PAYMENT', 'REVIEW', 'COMPLETE', 'CLOSEOUT', 'ROUTE']);

/* Exactly what a checkpoint is allowed to carry. Anything else the phone sends
   is dropped rather than trusted — an allow-list is the only version of this
   that stays correct as the Driver app grows. */
const ALLOWED_STATE_KEYS = [
  'route_version', 'current_stop_id', 'step', 'branch',
  'pieces_total', 'loads', 'load_draft', 'adjustments',
  'package', 'service', 'custom_pieces', 'amount_due_cents',
  'payment_method', 'payment_status', 'review_result',
  'photo_status', 'issue', 'completed', 'eta', 'eta_sent',
  'parked', 'present', 'closeout'
];

function sanitizeState(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const k of ALLOWED_STATE_KEYS) {
    if (raw[k] !== undefined) out[k] = raw[k];
  }
  return out;
}

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const routeId = String(body.route_id || '').trim();
  if (!routeId) return badRequest('route_id is required');
  const type = String(body.checkpoint_type || '').toUpperCase().trim();
  if (!TYPES.has(type)) return badRequest('checkpoint_type is not one of ' + [...TYPES].join(', '));
  const sequence = Number(body.sequence);
  if (!Number.isFinite(sequence) || sequence < 0) return badRequest('sequence must be a number');

  /* The route must actually belong to this driver. */
  const route = await db.prepare(
    `SELECT id, driver_id, version, status FROM routes WHERE id = ?`
  ).bind(routeId).first();
  if (!route || route.driver_id !== who.driverId) {
    return badRequest('That route is not assigned to this device');
  }

  /* The stop, if named, must be on that route. */
  let stopId = String(body.route_stop_id || '').trim() || null;
  if (stopId) {
    const stop = await db.prepare(
      `SELECT id FROM route_stops WHERE id = ? AND route_id = ?`
    ).bind(stopId, routeId).first();
    if (!stop) stopId = null;
  }

  const state = sanitizeState(body.state);
  const ts = nowIso();

  /* Idempotent: a replayed sequence is acknowledged, not stored twice. */
  const existing = await db.prepare(
    `SELECT id FROM driver_progress_checkpoints
      WHERE driver_id = ? AND route_id = ? AND sequence = ?`
  ).bind(who.driverId, routeId, sequence).first();
  if (existing) {
    return ok({ stored: false, duplicate: true, checkpoint_id: existing.id, sequence });
  }

  const id = newId('ckpt');
  await db.prepare(
    `INSERT INTO driver_progress_checkpoints
       (id, route_id, route_stop_id, driver_id, route_version, checkpoint_type,
        checkpoint_json, client_updated_at, server_received_at, sequence, completed)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id, routeId, stopId, who.driverId,
    body.route_version === undefined || body.route_version === null ? route.version : Number(body.route_version),
    type, JSON.stringify(state),
    String(body.client_updated_at || ts), ts, sequence,
    body.completed ? 1 : 0
  ).run();

  /* A driver's progress is the delivery day's heartbeat: it is what moves a promise toward its window's end, so each stored checkpoint gives the alerts (coalesced, after the response) a chance to notice (OCP1). */
  eventsInBackground(context, db);
  return ok({ stored: true, checkpoint_id: id, sequence, server_received_at: ts });
});

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const url = new URL(context.request.url);
  const routeId = url.searchParams.get('route_id');

  let sql =
    `SELECT c.*, r.route_date, r.version AS current_route_version, r.status AS route_status
       FROM driver_progress_checkpoints c
       JOIN routes r ON r.id = c.route_id
      WHERE c.driver_id = ?`;
  const binds = [who.driverId];
  if (routeId) {
    sql += ` AND c.route_id = ?`; binds.push(routeId);
  } else {
    /* ONLY A ROUTE THE PHONE COULD STILL BE WORKING (checkpoint-fix-1). Unasked, this is the phone's recovery
       question, "is there saved work I lost?". A route whose day is closed, or dated before yesterday (the floor
       route/current uses), is never handed out as the current route again, so saved work on it is never the answer:
       it only made the phone say "Your saved work is from a different route" on every open. */
    sql += ` AND r.route_date >= ?
             AND NOT EXISTS (SELECT 1 FROM route_day_close d WHERE d.route_id = c.route_id)`;
    binds.push(yesterdayOf(businessToday()));
  }
  /* THE NEWEST IS WHAT HSF RECEIVED LAST (checkpoint-fix-1, Mon 2026-11-23). `sequence` is a per-phone counter that
     starts again at 1 when a phone is reset or replaced: Warrick Chalmers's 11/08 route held sequence 2397 and everything
     his phone sent after was <= 641, so the 11/08 checkpoint won for ever. The sequence only breaks a tie. */
  sql += ` ORDER BY c.server_received_at DESC, c.sequence DESC LIMIT 1`;

  const row = await db.prepare(sql).bind(...binds).first();
  if (!row) return ok({ checkpoint: null });

  let state = {};
  try { state = JSON.parse(row.checkpoint_json); } catch { state = {}; }

  return ok({
    checkpoint: {
      checkpoint_id: row.id,
      route_id: row.route_id,
      route_stop_id: row.route_stop_id,
      route_date: row.route_date,
      route_version: row.route_version,
      current_route_version: row.current_route_version,
      checkpoint_type: row.checkpoint_type,
      sequence: row.sequence,
      completed: !!row.completed,
      client_updated_at: row.client_updated_at,
      server_received_at: row.server_received_at,
      state
    }
  });
});
