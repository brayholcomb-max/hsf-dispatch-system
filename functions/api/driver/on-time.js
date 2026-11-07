/* /api/driver/on-time — the driver's two taps about time (on-time-1, owner 2026-11-06).
 *
 * "I'M RUNNING LATE". Home shows the told barn time with a countdown; one tap asks how many minutes he needs and records
 * it here. TODAY reads the newest one (barn-on-time.mjs barnWatch): who, how late, which customers it puts past their
 * window, and the update text for Lyle to send. The barn ARRIVAL is not written here: it is the first barn tap the app
 * already records (shift_events BARN_ARRIVAL / the load-1 start), so saying "late" never stands in for arriving.
 *
 * "WHY?" When parking at a stop came 20+ minutes later than finishing the last one plus the planned drive, the stop asks
 * once: traffic, gas, food, wrong turn, customer issue, other. One answer per stop (the stop is the key).
 *
 *   POST { kind: 'RUNNING_LATE', date, eta_minutes, client_at?, write_key }
 *   POST { kind: 'GAP_REASON', route_stop_id, reason, gap_minutes?, planned_drive_minutes?, client_at?, write_key? }
 *   POST { kind: 'EARLY_ASK', route_stop_id, proposed_min, client_at?, write_key? }      (no-idle-1: "Ask to come early")
 *   POST { kind: 'EARLY_ANSWER', route_stop_id, answer: 'YES' | 'NO', client_at?, write_key? }
 *
 * Only his own approved, real route (never Practice). A replay with the same key is the same row. Nothing here changes a
 * route, a stop, money or pay. */
import { handler, ok, badRequest, notFound, unauthorized, forbidden, readJson, requireDb } from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { nowIso, newId } from '../../_lib/db.mjs';
import { GAP_REASONS, LATE_ETA_MAX_MIN, believedTime, timeReportStatement } from '../../_lib/barn-on-time.mjs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const wholeMinutes = (v, max) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= max ? n : undefined;
};

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const kind = String(body.kind || '').toUpperCase();
  const received = nowIso();

  if (kind === 'RUNNING_LATE') {
    const date = String(body.date || '');
    if (!DATE.test(date)) return badRequest('date must be YYYY-MM-DD');
    const eta = wholeMinutes(body.eta_minutes, LATE_ETA_MAX_MIN);
    if (eta === null || eta === undefined || eta < 1) return badRequest('eta_minutes must be a whole number from 1 to ' + LATE_ETA_MAX_MIN);
    const route = await db.prepare(
      `SELECT id, route_date, driver_id, data_mode FROM routes
        WHERE driver_id = ? AND route_date = ? AND status = 'APPROVED' AND practice_session_id IS NULL
          AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'
        ORDER BY version DESC LIMIT 1`).bind(who.driverId, date).first();
    if (!route) return notFound('You have no route on ' + date + '.');
    const t = believedTime(body.client_at, received);
    const expected = new Date(Date.parse(t.at) + eta * 60000).toISOString();
    const key = String(body.write_key || '').trim() || ('late:' + date + ':' + t.at);
    const r = await timeReportStatement(db, { route, driverId: who.driverId, kind, etaMinutes: eta, expectedAt: expected,
      clientKey: key, clientAt: body.client_at || null, timeBasis: t.basis, recordedAt: received, deviceId: who.deviceId || null }).run();
    return ok({ data: { recorded: !!(r && r.meta && r.meta.changes), route_id: route.id, expected_at: expected, eta_minutes: eta,
      says: 'HSF knows you’re running late.' } });
  }

  if (kind === 'GAP_REASON') {
    const stopId = String(body.route_stop_id || '').trim();
    if (!stopId) return badRequest('route_stop_id is required');
    const reason = String(body.reason || '').toUpperCase();
    if (!GAP_REASONS.includes(reason)) return badRequest('reason must be one of ' + GAP_REASONS.join(', '));
    const gap = wholeMinutes(body.gap_minutes, 900), planned = wholeMinutes(body.planned_drive_minutes, 900);
    if (gap === undefined || planned === undefined) return badRequest('gap_minutes and planned_drive_minutes are whole minutes');
    const route = await db.prepare(
      `SELECT r.id, r.route_date, r.driver_id, r.data_mode, r.practice_session_id FROM route_stops s JOIN routes r ON r.id = s.route_id
        WHERE s.id = ?`).bind(stopId).first();
    if (!route || route.driver_id !== who.driverId) return notFound('That stop is not on your route.');
    if (route.practice_session_id) return ok({ data: { recorded: false, practice: true } });
    const t = believedTime(body.client_at, received);
    const r = await timeReportStatement(db, { route, driverId: who.driverId, kind, routeStopId: stopId, reason,
      gapMinutes: gap, plannedDriveMinutes: planned, clientKey: 'gap:' + stopId, clientAt: body.client_at || null,
      timeBasis: t.basis, recordedAt: received, deviceId: who.deviceId || null }).run();
    return ok({ data: { recorded: !!(r && r.meta && r.meta.changes), says: 'Thanks.' } });
  }

  /* ASK TO COME EARLY (no-idle-1, owner 2026-11-07: "If a driver gets there earlier, they can send a text: 'Hey, is it
     okay if I come a little bit earlier?'"). EARLY_ASK: he opened the ready text proposing `proposed_min`; EARLY_ANSWER:
     what the customer said (YES / NO). Recorded in early_arrival_asks (0119); a YES lets the planner start that told
     window at the proposed time. Nothing here texts anyone, moves a stop or changes a promise. */
  if (kind === 'EARLY_ASK' || kind === 'EARLY_ANSWER') {
    const stopId = String(body.route_stop_id || '').trim();
    if (!stopId) return badRequest('route_stop_id is required');
    const route = await db.prepare(
      `SELECT r.id, r.route_date, r.driver_id, r.practice_session_id, s.order_id FROM route_stops s JOIN routes r ON r.id = s.route_id
        WHERE s.id = ?`).bind(stopId).first();
    if (!route || route.driver_id !== who.driverId) return notFound('That stop is not on your route.');
    if (route.practice_session_id) return ok({ data: { recorded: false, practice: true } });
    let proposed = null, answer = null;
    if (kind === 'EARLY_ASK') {
      proposed = wholeMinutes(body.proposed_min, 1439);
      if (proposed === null || proposed === undefined) return badRequest('proposed_min is minutes from midnight (0 to 1439)');
    } else {
      answer = String(body.answer || '').toUpperCase();
      if (!['YES', 'NO'].includes(answer)) return badRequest('answer is YES or NO');
    }
    const t = believedTime(body.client_at, received);
    const key = String(body.write_key || '').trim() || (kind === 'EARLY_ASK' ? 'early:' + stopId + ':' + proposed : 'early-answer:' + stopId + ':' + answer);
    const r = await db.prepare(
      `INSERT OR IGNORE INTO early_arrival_asks (id, route_id, route_stop_id, order_id, driver_id, route_date, kind, proposed_min,
          answer, client_key, client_at, recorded_at, device_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(newId('eaa'), route.id, stopId, route.order_id || null, who.driverId, route.route_date,
        kind === 'EARLY_ASK' ? 'ASKED' : 'ANSWER', proposed, answer, key, t.at, received, who.deviceId || null, received).run();
    return ok({ data: { recorded: !!(r && r.meta && r.meta.changes), says: kind === 'EARLY_ASK' ? 'Asked.' : 'Thanks.' } });
  }

  return badRequest('kind must be RUNNING_LATE, GAP_REASON, EARLY_ASK or EARLY_ANSWER');
});
