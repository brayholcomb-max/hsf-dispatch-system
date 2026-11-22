/* MOVE A STOP TO ANOTHER DRIVER mid-day (move-stop-1, owner Sunday 2026-11-22 5:10 PM).
 *
 * WHAT HAPPENED. Six stops were moved between drivers by text that Sunday (Bowditch, Cibelli, Venable, Hubbell, McArdle,
 * Bowen). The app could move ALL of a driver's stops (DRIVER IS OUT, which also takes him out of the crew) and could add an
 * order that was on NO phone (ADD TO DRIVER NOW), but nothing moved ONE stop off a sent route onto another driver's phone:
 * live-add refused ALREADY_ON_A_ROUTE, assign.js refuses approved routes. The drivers kept asking "will the app change?",
 * and Desmond could not tap FINISH DAY because the handed-off stops were still PENDING on his phone.
 * Owner: "You need to have better infrastructure so we can next time get the order to Mose. This is ridiculous."
 *
 * WHAT THIS DOES. POST /api/operator/day-recovery { action: 'MOVE_STOPS', date, from_driver_id, choices }:
 *   LIST     (no choices) his PENDING stops on his sent route, each movable or not, and why not in words. Cheap: no road
 *            times. A stop with work AT THE DOOR (parked, unloading, delivered, paid, a photo: anything but his ETA text,
 *            setting off, a take-back or a report) is never movable: it stays with him (call him; or close it at the door).
 *   PREVIEW  `choices` { order_id: driver_id | 'HOLD' | null (suggest) } for ANY SUBSET of those stops. Exactly DRIVER IS
 *            OUT's preview for those stops (stop-moves.mjs previewMoves): every possible receiver timed from where he is
 *            NOW (a barn trip when the wood is not on his truck), ranked by his ETA against what the customer was TOLD
 *            and his new last delivery against his stated end; the effect on each receiving day; the drafted texts. Plus
 *            what the first driver KEEPS (his other stops, as sent).
 *   SEND     the same preview again on the server (the client is never trusted): every chosen stop needs a driver or
 *            HOLD; the route versions the owner looked at (else ROUTE_CHANGED with the new picture); past a receiver's
 *            stated end is REFUSED (owner hard rule 10/30: live-add EXTEND_END is the one tap when he agrees); a broken
 *            promise needs a typed reason. Then ONE batch:
 *              the moved stops leave the first route: removed with a tombstone (his phone drops them), or, when he had
 *                texted his ETA or set off for one, kept CANCELED with door_outcome DRIVER_OUT ($0; his phone says "going
 *                to another driver"); his route moves on a version; HIS OTHER STOPS STAY EXACTLY AS SENT (times, loads,
 *                what his customers were told: nothing re-timed, like DRIVER IS OUT); HE STAYS IN THE CREW;
 *              each receiving driver's route through buildCommit onlyDriverIds (a spare who takes one is put in the crew);
 *              NOBODY ELSE'S ROUTE IS TOUCHED;
 *              held stops (held-stops.mjs), the moved orders' pins to him lifted, stop_moves rows (0129: what the
 *              receiving phone reads to say "NEW STOP added by the office"), the drafted texts (never sent), a plan_commits
 *              row with the whole day's commitment, an audit row.
 *            Then the changed phones are told (driver-notify), exactly as an approval tells them. */

import { newId, nowIso, auditStatement } from './db.mjs';
import { LIVE_ADD_REASON_MIN, promiseOf } from './live-add.mjs';
import { holdStatements } from './held-stops.mjs';
import { textStatements } from './recovery-texts.mjs';
import { OPERATOR_ACTOR } from './auth.mjs';
import { clockFromMinutes } from './optimizer/adapter.mjs';
import { toldFor } from './time-windows.mjs';
import { HOLD, dayDrivers, stopsToDo, whyNotMovable, previewMoves, closeStatements, receiverCommit, crewStatement,
  pinLiftStatement, dayCommitStatement, sendRefusal, first } from './stop-moves.mjs';

export { HOLD };
const clock = (m) => (Number.isFinite(m) ? clockFromMinutes(m) : null);

/* The first driver and his stops: { me, route, stops } or a refusal in words. */
async function fromDriver(db, date, fromDriverId) {
  const roster = await dayDrivers(db, date);
  const me = roster.find((d) => String(d.driver_id) === String(fromDriverId));
  if (!me) return { refuse: { code: 'NOT_ON_DAY', says: 'That driver is not on today’s day.' } };
  if (me.out) return { refuse: { code: 'DRIVER_IS_OUT', says: first(me.name) + ' is out for the day; his stops were already moved.' } };
  const { route, stops } = await stopsToDo(db, date, fromDriverId);
  if (!route) return { refuse: { code: 'NO_ROUTE', says: first(me.name) + ' has no route sent today.' } };
  if (!stops.length) return { refuse: { code: 'NOTHING_LEFT', says: first(me.name) + ' has nothing left to deliver today.' } };
  /* Which loads already left the barn on his truck (the wood for a stop on one of them is on HIS truck). */
  const { results: evs = [] } = await db.prepare(`SELECT load_index, event FROM route_load_events WHERE route_id = ? ORDER BY created_at`)
    .bind(route.id).all().catch(() => ({ results: [] }));
  const left = new Set(evs.filter((e) => e.event === 'LEFT_BARN').map((e) => Number(e.load_index)));
  for (const s of stops) s.wood_on_his_truck = left.has(Number(s.load_index) || 1);
  return { roster, me, route, stops };
}

/* One stop as the list shows it. */
function stopRow(s, me, told) {
  const why = whyNotMovable(s, me.name);
  const pr = promiseOf(s, told);
  return { order_id: s.order_id, stop_id: s.id, customer_name: s.customer_name || null, address: s.address || null,
    package: s.package || null, was_arrive: s.planned_arrival_min === null || s.planned_arrival_min === undefined ? null : clock(Number(s.planned_arrival_min)), load_index: Number(s.load_index) || 1,
    promise: pr ? { text: pr.text, measures: pr.measures, source: pr.source } : null,
    set_off: !!s.set_off, wood_on_his_truck: !!s.wood_on_his_truck,
    movable: !why, why_not: why || null,
    says: [s.set_off ? first(me.name) + ' had set off for it (his ETA text may have gone)' : null,
      s.wood_on_his_truck ? 'the wood is on ' + first(me.name) + '’s truck' : null].filter(Boolean).join(' · ') || null };
}

/* ---------------------------------------------------------------------------------------------------------------
   LIST and PREVIEW
   --------------------------------------------------------------------------------------------------------------- */
export async function moveStopsPreview(db, env, { date, fromDriverId, choices = {}, nowMs = Date.now(), syntheticRoad = false }) {
  const f = await fromDriver(db, date, fromDriverId);
  if (f.refuse) return { ok: false, ...f.refuse };
  const { roster, me, route, stops } = f;
  const told = await toldFor(db, stops.map((s) => s.order_id), date).catch(() => new Map());
  const list = stops.map((s) => stopRow(s, me, told.get(s.order_id)));
  const driver = { id: me.driver_id, name: me.name, route_id: route.id, route_version: Number(route.version || 0) };
  const wanted = Object.keys(choices && typeof choices === 'object' ? choices : {});
  if (!wanted.length) {
    return { ok: true, mode: 'LIST', delivery_date: date, driver, stops_to_do: list,
      movable: list.filter((x) => x.movable).length,
      says: list.some((x) => x.movable) ? 'Pick the stop to move.' : 'Every stop left has work on it already, so they stay with ' + first(me.name) + '.' };
  }
  /* THE STOPS BEING MOVED: each must be one of his stops still to do, with no work at the door. */
  const byOrder = new Map(stops.map((s) => [String(s.order_id), s]));
  const moving = [];
  for (const oid of wanted) {
    const s = byOrder.get(String(oid));
    if (!s) return { ok: false, code: 'NOT_HIS_STOP', says: 'That stop is not one of ' + first(me.name) + '’s stops still to do. Refresh and look again.' };
    const why = whyNotMovable(s, me.name);
    if (why) return { ok: false, code: s.visit_key !== null && s.visit_key !== undefined ? 'SPLIT_ORDER' : 'STOP_WORKED', says: why };
    moving.push(s);
  }
  const m = await previewMoves(db, env, { date, fromDriverId, roster, stops: moving, choices, heldWhy: 'OTHER', nowMs, syntheticRoad });
  if (!m.ok) return m;
  const goneIds = new Set(moving.map((s) => String(s.order_id)));
  const keeps = list.filter((x) => !goneIds.has(String(x.order_id)));
  /* HE ALREADY TEXTED THIS CUSTOMER (owner 11/22: no typed reason, a clear line, and the drafted text kept in front). */
  const notices = [];
  for (const sv of m.stopViews) {
    const s = byOrder.get(String(sv.order_id));
    sv.wood_on_his_truck = !!(s && s.wood_on_his_truck);
    if (sv.set_off) {
      notices.push({ kind: 'ETA_ALREADY_TEXTED', order_id: sv.order_id,
        what: first(me.name) + ' already texted ' + (sv.customer_name || 'this customer') + ' an arrival time; the customer text below replaces it.' });
    }
  }
  return {
    ok: true, mode: 'PREVIEW', delivery_date: date, driver,
    stops: m.stopViews, effects: m.effects, held: m.held, texts: m.texts, unavailable: m.unavailable,
    /* WHAT HE KEEPS: his other stops, exactly as sent. */
    keeps: { count: keeps.length, stops: keeps.map((x) => ({ order_id: x.order_id, customer_name: x.customer_name, was_arrive: x.was_arrive })),
      says: keeps.length ? first(me.name) + ' keeps ' + (keeps.length === 1 ? '1 stop' : keeps.length + ' stops') + ', as sent. He stays on the crew.'
        : first(me.name) + ' has nothing left after this; FINISH DAY works on his phone. He stays on the crew.' },
    warnings: m.warnings, needs_reason: m.warnings.length > 0, blocked: m.blocked, notices,
    versions: Object.fromEntries([[String(me.driver_id), Number(route.version || 0)], ...m.effects.map((e) => [String(e.driver_id), e.route_version])]),
    says: m.moves.map((x) => (m.byOrder.get(x.order_id) || {}).customer_name + ' to ' + first(x.to)).join(', ') +
      (m.held.length ? (m.moves.length ? '; ' : '') + m.held.length + ' held for a driver' : '') + '. Nobody else moves.',
    _stops: moving, _arrangements: m.arrangements, _route: route
  };
}

export function publicMovePreview(p) {
  if (!p || !p.ok) return p;
  const { _stops, _arrangements, _route, ...rest } = p;
  return rest;
}

/* ---------------------------------------------------------------------------------------------------------------
   SEND
   --------------------------------------------------------------------------------------------------------------- */
export async function moveStopsCommit(db, env, { date, fromDriverId, choices = {}, overrideReason = null, versions = null,
  nowMs = Date.now(), syntheticRoad = false, actorId = 'operator' }) {
  if (!choices || typeof choices !== 'object' || !Object.keys(choices).length) {
    return { ok: false, status: 400, code: 'CHOOSE_A_STOP', says: 'Pick the stop to move, then a driver for it.' };
  }
  const p = await moveStopsPreview(db, env, { date, fromDriverId, choices, nowMs, syntheticRoad });
  if (!p.ok) return { ok: false, status: 409, code: p.code, says: p.says };
  const why = String(overrideReason || '').replace(/\s+/g, ' ').trim();
  const refused = sendRefusal({ stopViews: p.stops, choices, versions, previewVersions: p.versions, blocked: p.blocked,
    needsReason: p.needs_reason, warningsCount: p.warnings.length, why, minReason: LIVE_ADD_REASON_MIN, publicPreview: publicMovePreview(p) });
  if (refused) return refused;

  const ts = nowIso();
  const batchId = newId('smv');
  const statements = [];
  const targetOf = (oid) => { const c = String(choices[oid]); return c === HOLD ? null : c; };
  const nameOf = new Map(p.effects.map((e) => [String(e.driver_id), e.name]));
  /* 0. "I'M NOT DOING THEM" IS ANSWERED (move-stop-1 FINISH DAY fallback): the office problem a driver raised for a stop he
     left open is resolved by this move (a removed stop's rows go with it; a kept one is marked here). */
  const stopIds = p._stops.map((s) => s.id);
  statements.push(db.prepare(`UPDATE exceptions SET resolved = 1, resolved_at = ?, resolved_by = ?, resolution_note = ?
    WHERE type = 'DRIVER_LEFT_STOP' AND resolved = 0 AND route_stop_id IN (${stopIds.map(() => '?').join(',')})`)
    .bind(ts, actorId, 'Moved off ' + first(p.driver.name) + '’s route by the office (MOVE A STOP)', ...stopIds));
  /* 1. THE STOPS LEAVE HIS ROUTE (one live stop per order, 0103): removed with a tombstone, or kept closed when anything
     is recorded on them (0028's trigger would refuse the delete: his ETA text, setting off). His other stops: as sent. */
  const closed = closeStatements(db, { stops: p._stops, routeId: p._route.id, ts,
    keep: (s) => Number(s.event_n || 0) > 0,
    words: (s) => { const to = targetOf(s.order_id); return to ? 'Moved to ' + first(nameOf.get(to)) + ' by the office' : 'Held for another driver by the office'; } });
  statements.push(...closed.statements);
  /* 2. EACH RECEIVING DRIVER'S ROUTE, AND NOBODY ELSE'S. */
  const rc = await receiverCommit(db, { date, effects: p.effects, arrangements: p._arrangements, basis: 'MOVE_STOPS', actorId });
  statements.push(...rc.statements);
  /* 3. HELD. */
  for (const id of p.held) {
    const s = p._stops.find((x) => x.order_id === id);
    statements.push(...holdStatements(db, { date, orderId: id, fromDriverId, fromStopId: s ? s.id : null,
      reason: 'Moved off ' + first(p.driver.name) + '’s route by the office', driverOutId: batchId, by: actorId, ts }).statements);
  }
  /* 4. THE CREW: he stays; a spare who takes a stop is put in. The moved orders' pins to him are lifted. */
  const joining = p.effects.filter((e) => e.spare).map((e) => String(e.driver_id));
  const movedIds = p._stops.map((s) => s.order_id);
  statements.push(pinLiftStatement(db, { date, fromDriverId, orderIds: movedIds, ts, actorId }));
  if (joining.length) {
    const crewSt = await crewStatement(db, { date, joining, leaving: null, ts, actorId });
    if (crewSt) statements.push(crewSt);
  }
  /* 5. THE RECORD: one stop_moves row per stop, the drafted texts, the day's commitment, the audit. */
  const moves = p.effects.flatMap((e) => e.gets.map((oid) => ({ order_id: oid, to_driver_id: e.driver_id })));
  for (const s of p._stops) {
    const to = targetOf(s.order_id);
    statements.push(db.prepare(`INSERT INTO stop_moves (id, batch_id, delivery_date, order_id, from_driver_id, from_route_id, from_stop_id,
        to_driver_id, outcome, left_as, override_reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(newId('smr'), batchId, date, s.order_id, fromDriverId, p._route.id, s.id, to, to ? 'MOVED' : 'HELD',
        closed.how.get(s.order_id) || null, p.needs_reason ? why : null, actorId, ts));
  }
  statements.push(...textStatements(db, { date, driverOutId: batchId, drafts: p.texts, ts }));
  const committedState = rc.committedState;
  const result = { move_id: batchId, delivery_date: date, from_driver_id: fromDriverId, moves, held: p.held, crew_added: joining,
    left_as: Object.fromEntries(closed.how), keeps: p.keeps.count,
    routes: committedState.routes.map((r) => ({ route_id: r.route_id, driver_id: r.driver_id, version: r.version, stops: (r.stops || []).length })),
    texts: p.texts.length, sent_at: ts, override_reason: p.needs_reason ? why : null };
  statements.push(await dayCommitStatement(db, { date, fromDriverId, movedIds, changedIds: rc.assignments.map((a) => a.driver_id),
    committedState, stateExtra: { stop_move: { from_driver_id: fromDriverId, id: batchId }, held: p.held },
    planId: 'stop_move_' + batchId, idempotencyKey: 'stop_move:' + batchId, result, statementCount: statements.length + 2, ts, actorId,
    commitId: newId('pcm') }));
  statements.push(auditStatement(db, { actorType: OPERATOR_ACTOR, actorId, action: 'MOVE_STOPS', entityType: 'driver', entityId: fromDriverId,
    before: { route_id: p._route.id, route_version: p.driver.route_version },
    after: { date, moves, held: p.held, crew_added: joining, left_as: result.left_as, override_reason: p.needs_reason ? why : null } }));
  try {
    await db.batch(statements);
  } catch (err) {
    return { ok: false, status: 500, code: 'NOT_SENT', says: 'Nothing was sent and nothing changed. ' + String((err && err.message) || err) };
  }
  /* HIS DAY WAS ALREADY CLOSED with these stops left open: with them gone his route may be finished, so his pay review can
     go ahead now (back-office releasePayForRoute checks its own gate). Best-effort; the back office sweep does it later. */
  try {
    const closedDay = await db.prepare(`SELECT route_id FROM route_day_close WHERE route_id = ?`).bind(p._route.id).first();
    if (closedDay) {
      const { releasePayForRoute } = await import('./back-office.mjs');
      await releasePayForRoute(db, p._route.id, { now: ts, entered_by: 'MOVE_STOPS' });
    }
  } catch { /* the move stands */ }
  const names = (ids) => ids.map((oid) => (p._stops.find((s) => s.order_id === oid) || {}).customer_name || 'A customer');
  return { ok: true, ...result, preview: publicMovePreview(p),
    says: [moves.length ? moves.map((mv) => names([mv.order_id])[0] + ' is on ' + first(nameOf.get(String(mv.to_driver_id))) + '’s phone').join('. ') : null,
      p.held.length ? names(p.held).join(' and ') + (p.held.length === 1 ? ' waits' : ' wait') + ' for a driver (top of TODAY)' : null,
      first(p.driver.name) + '’s phone drops ' + (movedIds.length === 1 ? 'it' : 'them') + '; his other stops stay as sent',
      p.texts.length ? p.texts.length + (p.texts.length === 1 ? ' customer text is' : ' customer texts are') + ' ready for you to send' : null]
      .filter(Boolean).join('. ') + '. Nobody else moved.' };
}

/* "NEW STOP added by the office" (move-stop-1): the orders on this driver's route today that the office put there after
   the day was sent (MOVE A STOP, DRIVER IS OUT, ADD TO DRIVER NOW), with when and from whom. Map order_id -> { at, how, from }. */
export async function officeAddedFor(db, { date, driverId }) {
  const out = new Map();
  const put = (oid, at, how, from) => {
    const prev = out.get(String(oid));
    if (!prev || String(at) > String(prev.at)) out.set(String(oid), { at, how, from: from || null });
  };
  const { results: mv = [] } = await db.prepare(
    `SELECT m.order_id, m.created_at, d.display_name AS from_name FROM stop_moves m LEFT JOIN drivers d ON d.id = m.from_driver_id
      WHERE m.delivery_date = ? AND m.to_driver_id = ?`).bind(date, driverId).all().catch(() => ({ results: [] }));
  for (const r of mv) put(r.order_id, r.created_at, 'MOVED', first(r.from_name));
  const { results: la = [] } = await db.prepare(`SELECT order_id, created_at FROM live_adds WHERE delivery_date = ? AND driver_id = ?`)
    .bind(date, driverId).all().catch(() => ({ results: [] }));
  for (const r of la) put(r.order_id, r.created_at, 'ADDED', null);
  const { results: outs = [] } = await db.prepare(
    `SELECT o.moves_json, o.created_at, d.display_name AS from_name FROM driver_outs o LEFT JOIN drivers d ON d.id = o.driver_id
      WHERE o.delivery_date = ?`).bind(date).all().catch(() => ({ results: [] }));
  for (const r of outs) {
    let moves = [];
    try { moves = JSON.parse(r.moves_json || '[]') || []; } catch { moves = []; }
    for (const mvx of moves) if (String(mvx.to_driver_id) === String(driverId)) put(mvx.order_id, r.created_at, 'MOVED', first(r.from_name));
  }
  return out;
}
