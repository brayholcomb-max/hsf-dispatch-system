/* DRIVER IS OUT — move a driver's remaining stops to other drivers in one action (day-recovery-1, owner Sunday 2026-11-08).
 *
 * WHAT HAPPENED. Warrick F's truck broke down at 8:15 AM with three stops. Reassigning them took about ten API calls:
 *   route-insert refused ALREADY_ON_A_ROUTE (the stops were still on Warrick's route), so each had to be taken off first;
 *   APPROVE_ALL refused the day because one of them (Hinkle) had nobody yet ("not a whole-day approval"), so Hinkle was
 *   parked on the broken driver's route;
 *   route-insert refused DRIVER_NOT_ON_DAY / EXCLUDED for Kellan, who had said YES but was left out of the crew, so the
 *   crew had to be edited first;
 *   PAST_DRIVER_END counted the drive back to the barn for a driver whose "till 4" means his last delivery is done by 4;
 *   every moved customer's text was written by hand.
 * Owner: "the app needs to be better for the stuff we typically do, I cant emphasis this anymore!!!"
 *
 * WHAT THIS DOES. One flow, one tap on the driver:
 *   PREVIEW  his stops still to do (PENDING on his sent route), and for each the best other drivers: everyone on a sent
 *            route today, AND every driver who said YES and has no route (a spare left out of the crew: chosen, he is put
 *            back in the crew in the same batch). Each candidate is timed from where he is NOW with the live-add walk
 *            (live-add.mjs: his phone, his last tap, the barn; a barn trip when the wood is not on his truck), with the
 *            effect on HIS day (added minutes, last delivery done, his stated end) and on his customers' TOLD windows.
 *            The owner taps a driver per stop, or "Hold (no driver yet)". The preview of the whole choice shows every
 *            changed route, every customer's new time against what they were told, and the update texts.
 *   SEND     the same preview again on the server (the client is never trusted), refused past any driver's stated end
 *            (owner hard rule 10/30: "He agreed: save his new end" is the one tap, live-add EXTEND_END), a typed reason
 *            when a promise breaks, and the route versions the owner looked at. Then ONE batch:
 *              the out driver's stops are CLOSED: a stop nobody worked on is removed (tombstone, so his phone is told), a
 *                stop with work on it is kept CANCELED with door_outcome DRIVER_OUT ($0); his route moves on a version
 *                (canceled when nothing is left on it);
 *              each receiving driver's route is written by day-commit buildCommit scoped to him (onlyDriverIds), his
 *                stops in the shown order with the shown loads and ETAs; NOBODY ELSE'S ROUTE IS TOUCHED;
 *              held stops are recorded (held-stops.mjs) so the day can be approved and closed honestly;
 *              the crew: the out driver left out, a chosen spare put in;
 *              pins of the moved orders to the out driver are lifted;
 *              a driver_outs row, the drafted texts (recovery_texts, never sent), an audit row, and a plan_commits row
 *              with the whole day's commitment (the day re-approved: only the changed routes replaced, as live-add does).
 *            Then the changed phones are told (driver-notify), exactly as an approval tells them. */

import { newId, nowIso, auditStatement } from './db.mjs';
import { LIVE_ADD_REASON_MIN } from './live-add.mjs';
import { holdStatements, activeHolds } from './held-stops.mjs';
import { textStatements } from './recovery-texts.mjs';
import { OPERATOR_ACTOR } from './auth.mjs';
import { HOLD, CANDIDATES_SHOWN, dayDrivers, stopsToDo, previewMoves, closeStatements, receiverCommit, crewStatement,
  pinLiftStatement, dayCommitStatement, sendRefusal, first } from './stop-moves.mjs';

/* The shared core lives in stop-moves.mjs (move-stop-1 factored it out so MOVE A STOP moves one stop the same way). */
export { HOLD, CANDIDATES_SHOWN, dayDrivers };
export const OUT_REASONS = Object.freeze({ BREAKDOWN: 'Truck broke down', SICK: 'Sick or hurt', OTHER: 'Can’t finish the day' });

/* ---------------------------------------------------------------------------------------------------------------
   THE PREVIEW
   --------------------------------------------------------------------------------------------------------------- */
export async function driverOutPreview(db, env, { date, driverId, choices = {}, reason = 'BREAKDOWN', nowMs = Date.now(),
  syntheticRoad = false }) {
  const roster = await dayDrivers(db, date);
  const me = roster.find((d) => String(d.driver_id) === String(driverId));
  if (!me) return { ok: false, code: 'NOT_ON_DAY', says: 'That driver is not on today’s day.' };
  const { route, stops } = await stopsToDo(db, date, driverId);
  if (!route) return { ok: false, code: 'NO_ROUTE', says: first(me.name) + ' has no route sent today.' };
  if (!stops.length) return { ok: false, code: 'NOTHING_LEFT', says: first(me.name) + ' has nothing left to deliver today.' };
  if (stops.some((s) => s.visit_key !== null && s.visit_key !== undefined)) {
    return { ok: false, code: 'SPLIT_ORDER', says: first(me.name) + '’s route carries an order in trips or parts. Move those with REVIEW REPAIR.' };
  }
  const m = await previewMoves(db, env, { date, fromDriverId: driverId, roster, stops, choices,
    heldWhy: String(reason || '').toUpperCase() === 'BREAKDOWN' ? 'BREAKDOWN' : 'OTHER', nowMs, syntheticRoad });
  if (!m.ok) return m;
  return {
    ok: true, delivery_date: date,
    driver: { id: me.driver_id, name: me.name, route_id: route.id, route_version: Number(route.version || 0) },
    reason: String(reason || 'BREAKDOWN').toUpperCase(),
    stops: m.stopViews, effects: m.effects, held: m.held, texts: m.texts, unavailable: m.unavailable,
    crew_left_out: m.crew.exclude,
    warnings: m.warnings, needs_reason: m.warnings.length > 0,
    blocked: m.blocked,
    versions: Object.fromEntries([[String(me.driver_id), Number(route.version || 0)], ...m.effects.map((e) => [String(e.driver_id), e.route_version])]),
    says: m.moves.map((x) => (m.byOrder.get(x.order_id) || {}).customer_name + ' to ' + first(x.to)).join(', ') +
      (m.held.length ? (m.moves.length ? '; ' : '') + m.held.length + ' held for a driver' : '') + '. Nobody else moves.',
    _stops: stops, _arrangements: m.arrangements, _route: route, _linesOf: m.linesOf
  };
}

export function publicOutPreview(p) {
  if (!p || !p.ok) return p;
  const { _stops, _arrangements, _route, _linesOf, ...rest } = p;
  return rest;
}

/* ---------------------------------------------------------------------------------------------------------------
   SEND
   --------------------------------------------------------------------------------------------------------------- */
export async function driverOutCommit(db, env, { date, driverId, choices = {}, reason = 'BREAKDOWN', overrideReason = null,
  versions = null, nowMs = Date.now(), syntheticRoad = false, actorId = 'operator' }) {
  const p = await driverOutPreview(db, env, { date, driverId, choices, reason, nowMs, syntheticRoad });
  if (!p.ok) return { ok: false, status: 409, code: p.code, says: p.says };
  const why = String(overrideReason || '').replace(/\s+/g, ' ').trim();
  /* Every choice is made explicitly at SEND: what the owner saw is what goes. */
  const refused = sendRefusal({ stopViews: p.stops, choices, versions, previewVersions: p.versions, blocked: p.blocked,
    needsReason: p.needs_reason, warningsCount: p.warnings.length, why, minReason: LIVE_ADD_REASON_MIN, publicPreview: publicOutPreview(p) });
  if (refused) return refused;
  const ts = nowIso();
  const outId = newId('dro');
  const reasonWords = OUT_REASONS[p.reason] || OUT_REASONS.OTHER;
  const statements = [];
  /* 1. HIS STOPS ARE CLOSED FIRST (one live stop per order, 0103): removed if nobody worked on them, else kept closed. */
  const targetOf = (oid) => { const c = String(choices[oid]); return c === HOLD ? null : c; };
  const nameOf = new Map(p.effects.map((e) => [String(e.driver_id), e.name]));
  const closed = closeStatements(db, { stops: p._stops, routeId: p._route.id, ts,
    keep: (s) => Number(s.work_n || 0) > 0,
    words: (s) => { const to = targetOf(s.order_id); return 'Driver out (' + reasonWords.toLowerCase() + '): ' + (to ? 'moved to ' + first(nameOf.get(to)) : 'held for a driver'); } });
  statements.push(...closed.statements);

  /* 2. EACH RECEIVING DRIVER'S ROUTE, AND NOBODY ELSE'S. */
  const rc = await receiverCommit(db, { date, effects: p.effects, arrangements: p._arrangements, basis: 'DRIVER_OUT', actorId });
  statements.push(...rc.statements);
  const committedState = rc.committedState;

  /* 3. HELD STOPS. */
  for (const id of p.held) {
    const s = p._stops.find((x) => x.order_id === id);
    statements.push(...holdStatements(db, { date, orderId: id, fromDriverId: driverId, fromStopId: s ? s.id : null,
      reason: reasonWords, driverOutId: outId, by: actorId, ts }).statements);
  }

  /* 4. THE CREW: he is out; a spare who takes a stop is in. A driver pinned to work cannot be left out (crew-intent
     validateIntent): the moved orders' pins to him go first. */
  const joining = p.effects.filter((e) => e.spare).map((e) => String(e.driver_id));
  const movedIds = p._stops.map((s) => s.order_id);
  statements.push(pinLiftStatement(db, { date, fromDriverId: driverId, orderIds: movedIds, ts, actorId }));
  const crewSt = await crewStatement(db, { date, joining, leaving: driverId, ts, actorId });
  if (crewSt) statements.push(crewSt);

  /* 5. THE RECORD: driver_outs, the drafted texts, the day's commitment, the audit. */
  const moves = p.effects.flatMap((e) => e.gets.map((oid) => ({ order_id: oid, to_driver_id: e.driver_id })));
  statements.push(db.prepare(`INSERT INTO driver_outs (id, delivery_date, driver_id, reason, moves_json, held_json, crew_added_json,
      override_reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(outId, date, driverId, p.reason, JSON.stringify(moves), JSON.stringify(p.held), JSON.stringify(joining),
      p.needs_reason ? why : null, actorId, ts));
  statements.push(...textStatements(db, { date, driverOutId: outId, drafts: p.texts, ts }));
  const result = { driver_out_id: outId, delivery_date: date, driver_id: driverId, moves, held: p.held, crew_added: joining,
    routes: committedState.routes.map((r) => ({ route_id: r.route_id, driver_id: r.driver_id, version: r.version, stops: (r.stops || []).length })),
    texts: p.texts.length, sent_at: ts, override_reason: p.needs_reason ? why : null };
  statements.push(await dayCommitStatement(db, { date, fromDriverId: driverId, movedIds, changedIds: rc.assignments.map((a) => a.driver_id),
    committedState, stateExtra: { driver_out: { driver_id: driverId, id: outId }, held: p.held },
    planId: 'driver_out_' + outId, idempotencyKey: 'driver_out:' + outId, result, statementCount: statements.length + 2, ts, actorId,
    commitId: newId('pcm') }));
  statements.push(auditStatement(db, { actorType: OPERATOR_ACTOR, actorId, action: 'DRIVER_OUT', entityType: 'driver', entityId: driverId,
    before: { route_id: p._route.id, route_version: p.driver.route_version },
    after: { date, reason: p.reason, moves, held: p.held, crew_added: joining, override_reason: p.needs_reason ? why : null } }));
  try {
    await db.batch(statements);
  } catch (err) {
    return { ok: false, status: 500, code: 'NOT_SENT', says: 'Nothing was sent and nothing changed. ' + String((err && err.message) || err) };
  }
  return { ok: true, ...result, preview: publicOutPreview(p),
    says: [moves.length ? moves.length + (moves.length === 1 ? ' stop is' : ' stops are') + ' on the new drivers’ phones' : null,
      p.held.length ? p.held.length + ' waiting for a driver (top of TODAY)' : null,
      p.texts.length ? p.texts.length + (p.texts.length === 1 ? ' customer text is' : ' customer texts are') + ' ready for you to send' : null]
      .filter(Boolean).join('. ') + '. Nobody else moved.' };
}

/* What TODAY's day-recovery card needs in one read. */
export async function recoveryDay(db, date) {
  const drivers = await dayDrivers(db, date);
  const holds = await activeHolds(db, date);
  return { drivers, holds };
}
