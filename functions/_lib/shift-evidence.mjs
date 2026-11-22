/* A DRIVER'S SHIFT, AS EVIDENCE (timekeeping-1, 2026-10-07).
 *
 * WHAT WAS WRONG. Pay ran from `route_departures.departed_at` to `route_day_close.closed_at` and read nothing else. The
 * barn arrival had no home at all, and the barn return lived only inside load events and the FINISH DAY payload, which
 * pay never read. So on 3 October Conrad finished his day at the last customer (his phone still held a return from
 * 2 October), the server stored the close, released pay to the customer's driveway, and the first person to ask whether
 * he drove back was the owner reconciling the books four days later. (Trace: HSF_RT2_private/timekeeping.)
 *
 * WHAT THIS MODULE IS. One place that answers, from facts already recorded, seven questions about a shift:
 *
 *   BARN_ARRIVAL             shift_events (0090): the first barn tap of the day, kept per tap; the earliest wins
 *   ROUTE_DEPARTURE          route_departures.departed_at
 *   RELOAD_ARRIVAL           route_load_events RETURNED_TO_BARN on a load that was followed by another LEFT_BARN
 *   RELOAD_DEPARTURE         route_load_events LEFT_BARN on load 2 and later
 *   FINAL_DELIVERY_COMPLETE  the last COMPLETE in completion_events for the route
 *   BARN_RETURN              shift_events (0090) written at the tap and from FINISH DAY, plus the load events and the
 *                            day close that held it before 0090 — only a return AFTER the truck last left counts
 *   FINISH_DAY_COMPLETE      route_day_close.closed_at
 *
 * and how the day ended: BARN, HANDOFF (a real end that is not the barn), NO_RETURN (the owner said he went home), or
 * UNKNOWN. A closed day that ended UNKNOWN is RETURN TIME REQUIRED, the moment the close arrives.
 *
 * WHAT IT NEVER DOES. Invent a time. A return that cannot be placed after the last departure is not a return; an arrival
 * after the truck left is not an arrival; unknown stays unknown and says so. Recording a fact never waits on the pay
 * policy, and the pay policy (pay.start_basis) is the owner's to choose: until he does, pay keeps the rule it has had
 * since 5.0H.72 (from leaving the barn) and every place pay is reviewed says what the other rule would pay. */

import { newId, nowIso, dollarStringFromCents } from './db.mjs';
import { businessDate, businessClock, businessToday, addDays } from './business-date.mjs';
import { GO_INFERRED_LOAD_NOTE } from './onboard-inventory.mjs';
import { loadEventRouteSql } from './day-association.mjs';
import { TOLD_SOURCE_WORDS, withToldBarnTimes } from './told-barn-time.mjs';

export const SHIFT_EVENTS = ['BARN_ARRIVAL', 'ROUTE_DEPARTURE', 'RELOAD_ARRIVAL', 'RELOAD_DEPARTURE',
  'FINAL_DELIVERY_COMPLETE', 'BARN_RETURN', 'FINISH_DAY_COMPLETE'];
export const STORED_EVENTS = ['BARN_ARRIVAL', 'BARN_RETURN', 'NO_BARN_RETURN'];
export const SOURCES = ['PHONE', 'SERVER', 'OWNER'];

/* The taps that put a driver at the barn. Loading load 1 happens nowhere else, and the shirt and the moisture meter are
   HSF property kept at the barn (app.js DEPARTURE_AT_BARN). LOCATION is a phone setting and can be ticked anywhere. */
export const ARRIVAL_LOAD_EVENTS = ['LOAD_STARTED', 'LOAD_COUNTED', 'LOAD_CONFIRMED'];
export const ARRIVAL_CHECKLIST_ITEMS = ['HSF_SHIRT', 'MOISTURE_METER'];

/* THE PAY POLICY. The owner chose on 2026-10-11: pay is $16 an hour FROM THE BARN TIME BRAY TOLD THE DRIVER (the sent
   driver group text, else the approved plan; told-barn-time.mjs), not the app's barn tap and not the route departure.
   TOLD_BARN_TIME is therefore the rule whenever nothing else is stored, and nothing is "not chosen" any more. With no
   told time for that driver and day, pay starts at the barn arrival tap and says so; with neither, at the departure
   (a floor, said as such). BARN_ARRIVAL and ROUTE_DEPARTURE remain only as an explicit stored override
   (operator_settings pay.start_basis), which the owner may still set. */
export const PAY_START_BASES = ['TOLD_BARN_TIME', 'BARN_ARRIVAL', 'ROUTE_DEPARTURE'];
export const PAY_START_DEFAULT = 'TOLD_BARN_TIME';
export const PAY_START_ACTIVE_WHEN_UNCHOSEN = PAY_START_DEFAULT;     // the old name; the answer is the owner's rule now
export const PAY_START_NOTE = 'PAY START: ';
const MIN_CREDIBLE_MINUTES = 15;

/* A day's cards look back this far on TODAY. Older open days stay on MONEY → Needs attention. */
export const RETURN_LOOKBACK_DAYS = 14;

/* How far ahead of the receipt a phone clock may be and still be believed (driver-day-guard's DAY_SKEW_MS). */
const SKEW_MS = 10 * 60 * 1000;

const ms = (x) => { const t = Date.parse(String(x || '')); return Number.isFinite(t) ? t : null; };
const iso = (t) => (t === null || t === undefined ? null : new Date(t).toISOString());
const money = (c) => '$' + dollarStringFromCents(Number(c) || 0);
const first = (n) => String(n || '').trim().replace(/^ZZ\s+/i, '').split(/\s+/)[0] || 'The driver';
const clock = (at) => (at ? businessClock(Date.parse(at)) : null);
const shortDate = (d) => { const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(d || '')); return m ? Number(m[1]) + '/' + Number(m[2]) : String(d || ''); };
const guarded = (route) => !!route && !route.practice_session_id;

/* --------------------------------------------------------------------------
   WRITING A FACT
   -------------------------------------------------------------------------- */

/* One INSERT OR IGNORE on (route, event, client key): a double tap and an offline replay carry the same key and land
   once. Returns a statement so a caller can put it inside its own batch. */
/* `location` (barn-checkin-1, migration 0128): where the phone was, as barn-checkin.mjs judged it, or null (not judged). */
export function shiftEventStatement(db, { route, driverId = null, event, occurredAt = null, source, timeBasis,
  evidence, clientKey, sourceRef = null, clientAt = null, recordedAt = null, deviceId = null, enteredBy = null,
  note = null, location = null }) {
  if (!STORED_EVENTS.includes(event)) throw new Error('not a stored shift event: ' + event);
  const heard = recordedAt || nowIso();
  const at = occurredAt ? iso(ms(occurredAt)) : null;
  const offline = timeBasis === 'PHONE' && at ? Math.max(0, Math.round((ms(heard) - ms(at)) / 60000)) : null;
  const fix = (location && location.fix) || null;
  const n = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
  return db.prepare(
    `INSERT OR IGNORE INTO shift_events
       (id, route_id, driver_id, route_date, business_date, event, occurred_at, source, time_basis, evidence,
        client_key, source_ref, client_at, recorded_at, offline_minutes, device_id, entered_by, note, data_mode,
        created_at, lat, lng, accuracy_m, fix_at, fix_source, barn_distance_m, location_verdict)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(newId('sev'), route.id, driverId || route.driver_id, route.route_date,
    businessDate(ms(at || heard)) || route.route_date, event, at, source, timeBasis, String(evidence),
    String(clientKey), sourceRef, clientAt ? String(clientAt).slice(0, 40) : null, heard, offline,
    deviceId, enteredBy, note, String(route.data_mode || 'PRODUCTION').toUpperCase(), heard,
    fix ? n(fix.lat) : null, fix ? n(fix.lng) : null, fix ? n(fix.accuracy_m) : null, fix ? (fix.at || null) : null,
    fix ? (fix.source || null) : null, location ? n(location.distance_m) : null, location ? (location.verdict || null) : null);
}

async function writeOne(db, fields) {
  const r = await shiftEventStatement(db, fields).run();
  return { recorded: !!(r && r.meta && r.meta.changes), event: fields.event, at: fields.occurredAt || null };
}

/* A LOAD EVENT THE SERVER HAS JUST STORED, after driver-day-guard has placed it on the right route. Load 1 being
   loaded is a barn arrival; RETURNED_TO_BARN on the route's last load is the barn return, at the tap. A reload return
   is a load event and nothing more: it stays where it is. `occurredAt` is the phone time load.js already judged
   plausible, or null (then the receipt stands in, labelled RECEIPT). Best-effort for the caller: it throws only on a
   database error, and the load event is already recorded. */
export async function recordLoadEventFact(db, { route, driverId, deviceId = null, event, loadIndex, writeKey = null,
  rowId = null, clientAt = null, occurredAt = null, receivedAt, note = null, location = null }) {
  if (!guarded(route)) return null;
  const at = occurredAt || receivedAt;
  const basis = occurredAt ? 'PHONE' : 'RECEIPT';
  const day = businessDate(ms(at));
  if (day !== route.route_date) return null;     // a tap on another day is not this day's barn
  const idx = Math.max(1, Number(loadIndex) || 1);
  const declared = route.load_count == null ? 1 : Number(route.load_count);
  let shift = null;
  if (ARRIVAL_LOAD_EVENTS.includes(event) && idx === 1 && note !== GO_INFERRED_LOAD_NOTE) shift = 'BARN_ARRIVAL';
  if (event === 'RETURNED_TO_BARN' && idx >= declared) shift = 'BARN_RETURN';
  if (!shift) return null;
  return writeOne(db, { route, driverId, event: shift, occurredAt: at, source: 'PHONE', timeBasis: basis,
    evidence: 'LOAD_EVENT:' + event + ':' + idx, clientKey: writeKey || rowId || (event + ':' + idx + ':' + at),
    sourceRef: rowId, clientAt, recordedAt: receivedAt, deviceId, location: shift === 'BARN_ARRIVAL' ? location : null });
}

/* A DEPARTURE TICK FOR HSF PROPERTY KEPT AT THE BARN. The phone sends no tap time with a tick, so the receipt is the
   time and is labelled so: he was at the barn no later than this. Only a tick for the day it is made on, on the driver's
   one approved route that day. */
export async function recordChecklistFact(db, { driverId, deviceId = null, date, itemKey, state, phase, writeKey = null,
  receivedAt }) {
  if (String(phase || 'DEPARTURE').toUpperCase() !== 'DEPARTURE') return null;
  if (String(state || '').toUpperCase() !== 'CONFIRMED') return null;
  if (!ARRIVAL_CHECKLIST_ITEMS.includes(String(itemKey || '').toUpperCase())) return null;
  if (!date || businessDate(ms(receivedAt)) !== date) return null;
  const { results = [] } = await db.prepare(
    `SELECT id, driver_id, route_date, data_mode, practice_session_id, load_count FROM routes
      WHERE driver_id = ? AND route_date = ? AND status = 'APPROVED' AND practice_session_id IS NULL`
  ).bind(driverId, date).all();
  if (results.length !== 1) return null;
  return writeOne(db, { route: results[0], driverId, event: 'BARN_ARRIVAL', occurredAt: receivedAt,
    source: 'PHONE', timeBasis: 'RECEIPT', evidence: 'CHECKLIST:' + String(itemKey).toUpperCase(),
    clientKey: writeKey || ('rdy:' + itemKey + ':' + date), recordedAt: receivedAt, deviceId });
}

/* FINISH DAY SAID "BACK AT THE BARN". The return time is the phone's own tap of I AM BACK AT THE BARN, carried in the
   close; driver-day-guard has already refused one from before the day. Kept only when it is on the route's own day and
   not in the future, so a carried or impossible time never becomes a return. */
export async function recordDayCloseFact(db, { route, close, writeKey = null, receivedAt, deviceId = null }) {
  if (!guarded(route) || !close) return null;
  if (String(close.return_kind || '').toUpperCase() !== 'BARN' || !close.return_at) return null;
  const t = ms(close.return_at), heard = ms(receivedAt);
  if (t === null || (heard !== null && t > heard + SKEW_MS)) return null;
  if (businessDate(t) !== route.route_date) return null;
  return writeOne(db, { route, driverId: close.driver_id, event: 'BARN_RETURN', occurredAt: iso(t), source: 'PHONE',
    timeBasis: 'PHONE', evidence: 'DAY_CLOSE:BARN', clientKey: 'dayclose:' + (writeKey || route.id),
    sourceRef: route.id, clientAt: close.return_at, recordedAt: receivedAt, deviceId });
}

/* THE OWNER SAYS HOW THE DAY ENDED. RETURNED at a time on that day, or NO_RETURN (he went home). A statement, so it
   is source OWNER and outranks the phone in the read model; a second statement is a new row and the newest wins.
   Returns statements, so the door that records it (money-evidence recordLaborEnd on ops-integrity-1) can write the
   fact in the same batch as its audit and its pay adjustment. */
export function ownerDayEndStatements(db, { route, answer, returnAt = null, who, note = null, now = null }) {
  const a = String(answer || '').toUpperCase();
  const ts = now || nowIso();
  if (a === 'RETURNED') {
    return [shiftEventStatement(db, { route, event: 'BARN_RETURN', occurredAt: returnAt, source: 'OWNER',
      timeBasis: 'OWNER', evidence: 'OWNER_STATED', clientKey: 'owner:' + ts, recordedAt: ts,
      enteredBy: who || 'operator', note })];
  }
  return [shiftEventStatement(db, { route, event: 'NO_BARN_RETURN', occurredAt: null, source: 'OWNER',
    timeBasis: 'OWNER', evidence: 'OWNER_STATED', clientKey: 'owner:' + ts, recordedAt: ts,
    enteredBy: who || 'operator', note })];
}

export async function recordOwnerDayEnd(db, { routeId, answer, returnAt = null, who, note = null, now = null }) {
  const a = String(answer || '').toUpperCase();
  if (!['RETURNED', 'NO_RETURN'].includes(a)) return { ok: false, code: 'ANSWER_REQUIRED' };
  const route = await db.prepare(
    `SELECT id, driver_id, route_date, data_mode, practice_session_id, load_count FROM routes WHERE id = ?`
  ).bind(routeId).first();
  if (!route || !guarded(route)) return { ok: false, code: 'NOT_OPEN' };
  if (a === 'RETURNED') {
    const t = ms(returnAt);
    if (t === null) return { ok: false, code: 'RETURN_TIME_REQUIRED' };
    if (businessDate(t) !== route.route_date) return { ok: false, code: 'RETURN_TIME_OUT_OF_RANGE' };
  }
  const ts = now || nowIso();
  await db.batch([
    ...ownerDayEndStatements(db, { route, answer: a, returnAt, who, note, now: ts }),
    db.prepare(
      `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
       VALUES (?, 'OPERATOR', ?, 'SHIFT_DAY_END_STATED', 'route', ?, NULL, ?, ?)`
    ).bind(newId('aud'), who || 'operator', route.id, JSON.stringify({ answer: a, return_at: returnAt || null,
      note: note || null }), ts)
  ]);
  return { ok: true, answer: a, return_at: a === 'RETURNED' ? iso(ms(returnAt)) : null };
}

/* --------------------------------------------------------------------------
   THE POLICY
   -------------------------------------------------------------------------- */

export async function payStartBasis(db) {
  let row = null;
  try {
    row = await db.prepare(`SELECT value_json, updated_at, updated_by FROM operator_settings WHERE key = 'pay'`).first();
  } catch { row = null; }
  let chosen = null;
  try { chosen = row && row.value_json ? JSON.parse(row.value_json).start_basis : null; } catch { chosen = null; }
  if (PAY_START_BASES.includes(chosen) && chosen !== PAY_START_DEFAULT) {
    return { basis: chosen, chosen: true, explicit: true, chosen_at: row.updated_at || null, chosen_by: row.updated_by || null,
      says: chosen === 'BARN_ARRIVAL' ? 'Pay starts when the driver gets to the barn.'
        : 'Pay starts when the truck leaves the barn.' };
  }
  return { basis: PAY_START_DEFAULT, chosen: true, explicit: false, chosen_at: '2026-10-11', chosen_by: 'OWNER',
    says: 'Pay starts at the barn time you told the driver. With no told time on record it starts when he got to the barn.' };
}

/* --------------------------------------------------------------------------
   THE FACTS OF A DAY, IN ONE STATEMENT
   -------------------------------------------------------------------------- */

/* data-repair-1 (C): a load event is read on the route its latest day-association override names, or on its
   own route when it has none (day-association.mjs), so a tap filed on the wrong day can be moved without
   being edited. */
const LE_ON_ROUTE = `${loadEventRouteSql('le')} = r.id`;
const RETURN_FACTS = `
    (SELECT MAX(COALESCE(le.client_created_at, le.created_at)) FROM route_load_events le
      WHERE ${LE_ON_ROUTE} AND le.event = 'LEFT_BARN') AS last_left_at,
    (SELECT MAX(COALESCE(le.client_created_at, le.created_at)) FROM route_load_events le
      WHERE ${LE_ON_ROUTE} AND le.event = 'RETURNED_TO_BARN'
        AND le.load_index >= COALESCE(r.load_count, 1)) AS final_load_return_at,
    (SELECT MAX(COALESCE(le.client_created_at, le.created_at)) FROM route_load_events le
      WHERE ${LE_ON_ROUTE} AND le.event = 'RETURNED_TO_HANDOFF') AS handoff_event_at,
    (SELECT MAX(se.occurred_at) FROM shift_events se
      WHERE se.route_id = r.id AND se.event = 'BARN_RETURN' AND se.source <> 'OWNER') AS phone_return_at,
    (SELECT se.event || '|' || COALESCE(se.occurred_at, '') FROM shift_events se
      WHERE se.route_id = r.id AND se.source = 'OWNER' AND se.event IN ('BARN_RETURN', 'NO_BARN_RETURN')
      ORDER BY se.created_at DESC, se.rowid DESC LIMIT 1) AS owner_end,
    (SELECT a.after_json FROM audit_log a
      WHERE a.entity_type = 'route' AND a.entity_id = r.id AND a.action = 'LABOR_END_STATED'
      ORDER BY a.created_at DESC LIMIT 1) AS labor_end_json,
    (SELECT MAX(COALESCE(ce.client_created_at, ce.server_received_at)) FROM completion_events ce
       JOIN route_stops s2 ON s2.id = ce.route_stop_id
      WHERE s2.route_id = r.id AND ce.event_type = 'COMPLETE') AS last_complete_at`;

/* AN OFF-SITE TAP IS NOT A BARN ARRIVAL (barn-checkin-1, owner 2026-11-22). Milo's 9:13 LOAD STARTED was tapped on the
   road and he reached the barn after 10:00; HSF filed 9:13 as his arrival. A row barn-checkin.mjs judged OFF_SITE (the
   phone's fix was nowhere near the barn) is left out here and in day-money.mjs's pay rows. NO_LOCATION and unjudged rows
   still count, exactly as every row did before: HSF cannot prove them wrong, and the office sees them flagged. */
export const HONEST_SE = `COALESCE(se.location_verdict, '') <> 'OFF_SITE'`;
export const HONEST_LE = `COALESCE(le.location_verdict, '') <> 'OFF_SITE'`;
const ARRIVAL_FACTS = `
    (SELECT MIN(se.occurred_at) FROM shift_events se
      WHERE se.route_id = r.id AND se.event = 'BARN_ARRIVAL' AND se.business_date = r.route_date
        AND ${HONEST_SE}) AS shift_arrival_at,
    (SELECT MIN(COALESCE(le.client_created_at, le.created_at)) FROM route_load_events le
      WHERE ${LE_ON_ROUTE} AND le.load_index = 1 AND le.event IN ('LOAD_STARTED', 'LOAD_COUNTED', 'LOAD_CONFIRMED')
        AND COALESCE(le.note, '') <> ? AND ${HONEST_LE}) AS load_arrival_at`;

/* Every fact the decisions below need, for the routes `where` selects. One statement, so TODAY pays one trip for it
   however many drivers there were. `binds` are the where clause's own. */
export function factsStatement(db, where, binds = [], { select = '', join = '' } = {}) {
  return db.prepare(
    `SELECT r.id AS route_id, r.route_date, r.driver_id, d.display_name AS driver_name, r.load_count, r.status,
            r.data_mode,
            dep.departed_at, dep.created_at AS departure_recorded_at,
            c.route_id AS closed_route_id, c.closed_at, c.received_at AS close_received_at, c.return_kind,
            c.return_at, c.return_label, c.return_basis, c.recorded_late,
            ${RETURN_FACTS},
            ${ARRIVAL_FACTS}
            ${select ? ', ' + select : ''}
       FROM routes r
       JOIN drivers d ON d.id = r.driver_id
       LEFT JOIN route_departures dep ON dep.route_id = r.id
       LEFT JOIN route_day_close c ON c.route_id = r.id
       ${join}
      WHERE r.practice_session_id IS NULL AND ${where}`
  ).bind(GO_INFERRED_LOAD_NOTE, ...binds);
}

/* The last moment the truck left the barn: the departure, or a later reload leaving. */
export function lastLeftAt(f) {
  const t = [ms(f.departed_at), ms(f.last_left_at)].filter((x) => x !== null);
  return t.length ? Math.max(...t) : null;
}

/* THE BARN ARRIVAL HSF CAN STAND BEHIND: the earliest barn tap on the route's own day that is not after the truck
   left. A load-1 start recorded after the departure (a stale phone catching up) is not an arrival. */
export function barnArrivalOf(f) {
  const dep = ms(f.departed_at);
  const c = [ms(f.shift_arrival_at), ms(f.load_arrival_at)]
    .filter((t) => t !== null && businessDate(t) === f.route_date && (dep === null || t <= dep));
  return c.length ? iso(Math.min(...c)) : null;
}

/* HOW THE DAY ENDED. The owner's statement first (his own, or the LABOR_END answer from MONEY), then a handoff the
   driver confirmed at FINISH DAY, then the latest barn return on the route's day that came after the truck last left.
   Anything else is UNKNOWN: a return carried from another day, or tapped before load 2 left, is not the end of THIS
   day. */
export function endOfDay(f) {
  if (f.owner_end) {
    const [ev, at] = String(f.owner_end).split('|');
    return ev === 'NO_BARN_RETURN'
      ? { kind: 'NO_RETURN', at: null, source: 'OWNER', evidence: 'OWNER_STATED' }
      : { kind: 'BARN', at: at || null, source: 'OWNER', evidence: 'OWNER_STATED' };
  }
  if (f.labor_end_json) {
    let s = null;
    try { s = JSON.parse(f.labor_end_json); } catch { s = null; }
    if (s && s.answer === 'NO_RETURN') return { kind: 'NO_RETURN', at: null, source: 'OWNER', evidence: 'LABOR_END_STATED' };
    if (s && s.answer === 'RETURNED') return { kind: 'BARN', at: s.return_at || null, source: 'OWNER', evidence: 'LABOR_END_STATED' };
  }
  if (String(f.return_kind || '').toUpperCase() === 'HANDOFF') {
    return { kind: 'HANDOFF', at: f.return_at || null, label: f.return_label || null, source: 'PHONE',
      evidence: 'DAY_CLOSE:HANDOFF' };
  }
  const left = lastLeftAt(f);
  const counts = (t) => t !== null && (left === null || t >= left) && businessDate(t) === f.route_date;
  const candidates = [
    { t: ms(f.phone_return_at), evidence: 'SHIFT_EVENT' },
    { t: ms(f.final_load_return_at), evidence: 'LOAD_EVENT:RETURNED_TO_BARN' },
    { t: String(f.return_kind || '').toUpperCase() === 'BARN' ? ms(f.return_at) : null, evidence: 'DAY_CLOSE:BARN' }
  ].filter((c) => counts(c.t)).sort((a, b) => b.t - a.t);
  if (candidates.length) return { kind: 'BARN', at: iso(candidates[0].t), source: 'PHONE', evidence: candidates[0].evidence };
  const h = ms(f.handoff_event_at);
  if (counts(h) && !f.closed_route_id) return { kind: 'HANDOFF', at: iso(h), source: 'PHONE', evidence: 'LOAD_EVENT:RETURNED_TO_HANDOFF' };
  return { kind: 'UNKNOWN', at: null, source: null, evidence: null };
}

/* Where pay starts for this day under a basis. The owner's rule (TOLD_BARN_TIME) starts at the barn time he told the
   driver (`f.told_barn_at`, attached by withToldBarnTimes), never after the truck left; with no told time it starts at
   the barn arrival tap (`no_told`), and with neither at the departure, a floor that is a real time and not a guess.
   Under an explicit BARN_ARRIVAL with no arrival on record, the departure is used and said to be a floor. */
export function payStartFrom(f, basis) {
  const arrival = barnArrivalOf(f);
  const dep = f.departed_at || null;
  if (basis === 'TOLD_BARN_TIME') {
    const told = f.told_barn_at ? { at: f.told_barn_at, clock: f.told_barn_clock || clock(f.told_barn_at), source: f.told_barn_source || null } : null;
    if (told && !(dep && ms(told.at) > ms(dep))) return { at: told.at, used: 'TOLD_BARN_TIME', fallback: false, no_told: false, told };
    if (told && dep) return { at: dep, used: 'ROUTE_DEPARTURE', fallback: true, no_told: false, told_after_departure: true, told };
    if (arrival) return { at: arrival, used: 'BARN_ARRIVAL', fallback: false, no_told: true, told: null };
    if (dep) return { at: dep, used: 'ROUTE_DEPARTURE', fallback: true, no_told: true, told: null };
    return { at: null, used: null, fallback: false, no_told: true, told: null };
  }
  if (basis === 'BARN_ARRIVAL') {
    if (arrival) return { at: arrival, used: 'BARN_ARRIVAL', fallback: false };
    if (dep) return { at: dep, used: 'ROUTE_DEPARTURE', fallback: true };
    return { at: null, used: null, fallback: false };
  }
  return dep ? { at: dep, used: 'ROUTE_DEPARTURE', fallback: false } : { at: null, used: null, fallback: false };
}

/* WHICH SOURCE STARTED THE PAY, IN THE WORDS ON THE PAY RECORD (notes). The provenance the owner reads beside the hours:
     PAY START: TOLD BARN TIME 7:00 AM (the driver group text you sent)
     PAY START: BARN ARRIVAL (no told time)
     PAY START: ROUTE DEPARTURE (no told time, no barn arrival)
   An explicit override keeps the older words (PAY START: BARN_ARRIVAL). basisOfRecord reads either back. */
export function payStartNote(start, basis) {
  if (basis === 'TOLD_BARN_TIME') {
    if (start.used === 'TOLD_BARN_TIME') {
      return PAY_START_NOTE + 'TOLD BARN TIME ' + (start.told.clock || '') +
        (start.told.source ? ' (' + TOLD_SOURCE_WORDS[start.told.source] + ')' : '');
    }
    if (start.told_after_departure) {
      return PAY_START_NOTE + 'ROUTE DEPARTURE (the told time, ' + (start.told.clock || '') + ', was after the truck left)';
    }
    if (start.used === 'BARN_ARRIVAL') return PAY_START_NOTE + 'BARN ARRIVAL (no told time)';
    return PAY_START_NOTE + 'ROUTE DEPARTURE (no told time, no barn arrival)';
  }
  return PAY_START_NOTE + (start.used || basis) +
    (start.fallback ? '; no barn arrival recorded, so it starts when the truck left' : '');
}

/* Where paid time ends: FINISH DAY, unless it was closed on a later day (then unknown, as before). */
export function payEndFrom(f) {
  if (!f.closed_route_id || Number(f.recorded_late) === 1) return null;
  return f.closed_at || null;
}

const minutesBetween = (a, b) => {
  const x = ms(a), y = ms(b);
  if (x === null || y === null || y <= x) return null;
  const m = Math.round((y - x) / 60000);
  return m >= MIN_CREDIBLE_MINUTES ? m : null;
};
const centsFor = (minutes, hourly) => (minutes === null ? null : Math.round((minutes * Number(hourly)) / 60));
const hoursWords = (m) => (m / 60).toFixed(2) + ' h';

/* WHAT EACH RULE WOULD PAY. Both answers, side by side, in the owner's words:
   "Arrival-based: 7.05 h / $112.80 · Departure-based: 5.53 h / $88.53". A side with no start is said to be unknown. */
export function payBasisConsequence({ arrivalAt, departedAt, endAt, hourlyCents, policy = null, toldAt = null }) {
  const side = (start) => {
    const minutes = minutesBetween(start, endAt);
    return minutes === null ? { start_at: start || null, minutes: null, cents: null, words: 'unknown' }
      : { start_at: start, minutes, cents: centsFor(minutes, hourlyCents), words: hoursWords(minutes) + ' / ' + money(centsFor(minutes, hourlyCents)) };
  };
  const arrival = side(arrivalAt), departure = side(departedAt);
  const diff = arrival.cents !== null && departure.cents !== null ? arrival.cents - departure.cents : null;
  const told = toldAt ? side(toldAt) : null;
  return {
    arrival_based: arrival, departure_based: departure, difference_cents: diff, told_based: told,
    active: policy ? policy.basis : PAY_START_DEFAULT, chosen: policy ? !!policy.chosen : false,
    says: (told && told.minutes !== null ? 'Told-time: ' + told.words + ' · ' : '') +
      'Arrival-based: ' + arrival.words + ' · Departure-based: ' + departure.words
  };
}

/* --------------------------------------------------------------------------
   RETURN TIME REQUIRED
   -------------------------------------------------------------------------- */

/* A day closed on its own day, with a pay start, that did not end at the barn or at a handoff and that nobody has
   answered for. Returns null, or what is known and what is missing. */
export function returnTimeRequiredFrom(f, policy) {
  if (!f || !f.closed_route_id || Number(f.recorded_late) === 1) return null;
  if (String(f.status || '').toUpperCase() === 'CANCELED') return null;
  const end = endOfDay(f);
  if (end.kind !== 'UNKNOWN') return null;
  const start = payStartFrom(f, (policy && policy.basis) || PAY_START_DEFAULT);
  /* No start means no pay window at all: PAY_HOURS_NEEDED asks for both ends, and asking for one of them twice is
     two cards for one question. */
  if (!start.at) return null;
  const gap = ms(f.last_complete_at) !== null && ms(f.closed_at) !== null
    ? Math.round((ms(f.closed_at) - ms(f.last_complete_at)) / 60000) : null;
  const refused = String(f.return_basis || '') === 'PHONE_TIME_REFUSED';
  const carried = refused || (String(f.return_kind || '').toUpperCase() === 'BARN' && !!f.return_at);
  return {
    route_id: f.route_id, driver_id: f.driver_id, driver_name: f.driver_name, work_date: f.route_date,
    finished_at: f.closed_at, last_delivery_at: f.last_complete_at || null, minutes_after_last_delivery: gap,
    pay_start_at: start.at, pay_start_basis: start.used,
    claimed_return_at: carried ? (f.return_at || null) : null,
    phone_time_refused: refused,
    why: carried
      ? 'FINISH DAY carried a return that is not from after the last time the truck left the barn that day.'
      : 'FINISH DAY arrived with no return to the barn and no handoff.'
  };
}

export async function returnTimeRequired(db, { now = Date.now(), dataMode = 'PRODUCTION', policy = null,
  lookbackDays = RETURN_LOOKBACK_DAYS } = {}) {
  const from = addDays(businessToday(now), -lookbackDays);
  const [rows, pol] = await Promise.all([
    factsStatement(db, `c.route_id IS NOT NULL AND r.status <> 'CANCELED'
        AND COALESCE(r.data_mode, 'PRODUCTION') = ? AND r.route_date >= ?`, [dataMode, from]).all(),
    policy ? Promise.resolve(policy) : payStartBasis(db)
  ]);
  await withToldBarnTimes(db, (rows && rows.results) || []);
  return ((rows && rows.results) || []).map((f) => returnTimeRequiredFrom(f, pol)).filter(Boolean)
    .sort((a, b) => String(a.work_date).localeCompare(String(b.work_date)) ||
      String(a.driver_name).localeCompare(String(b.driver_name)));
}

/* The TODAY card, one per day that needs it (bounded by the drivers who closed in the look-back). */
export function returnTimeCard(r) {
  const name = first(r.driver_name);
  const gap = r.minutes_after_last_delivery;
  return {
    severity: 'WARN', type: 'RETURN_TIME_REQUIRED',
    title: name.toUpperCase() + ' ' + shortDate(r.work_date) + ': RETURN TIME REQUIRED',
    detail: name + ' finished the day at ' + (clock(r.finished_at) || '?') +
      (r.last_delivery_at && gap !== null && gap >= 0
        ? ', ' + gap + ' min after his last delivery (' + clock(r.last_delivery_at) + ')' : '') +
      ', and HSF has no return to the barn after he last left it' +
      (r.claimed_return_at ? ' (the phone sent ' + (clock(r.claimed_return_at) || r.claimed_return_at) + ' on ' +
        shortDate(businessDate(ms(r.claimed_return_at))) + ', which is not that)'
        : r.phone_time_refused ? ' (the phone sent a return time from an earlier day; HSF did not keep it)' : '') +
      '. His pay runs to ' + (clock(r.finished_at) || 'the finish') + ', so it is a floor: the drive back is owed if he ' +
      'went back, and nothing more if he went home. Nothing has been guessed.',
    recommended_action: 'Text ' + name + ' now, while he remembers: "Did you drive back to the barn after your last ' +
      'delivery? What time did you get there?" Then record the answer on MONEY → Needs attention.',
    work_date: r.work_date, route_id: r.route_id, record_ids: [r.route_id]
  };
}

/* --------------------------------------------------------------------------
   PAY START NOT CHOSEN (OR CHANGED) — WHERE PAY IS REVIEWED
   -------------------------------------------------------------------------- */

/* The basis a pay record was worked out under. Records written before timekeeping-1 carry no note and were all worked
   out from the departure. */
export function basisOfRecord(notes) {
  const m = new RegExp('^' + PAY_START_NOTE + '(TOLD BARN TIME|BARN[_ ]ARRIVAL|ROUTE[_ ]DEPARTURE)').exec(String(notes || ''));
  return m ? m[1].replace(/ /g, '_') : 'ROUTE_DEPARTURE';
}

/* Unpaid app-derived pay whose amount depends on the policy: while it is not chosen, every unpaid day where the two
   rules differ; once it is chosen, every unpaid day worked out under the other rule. */
export async function payStartReview(db, { policy = null, dataMode = 'PRODUCTION' } = {}) {
  const pol0 = policy || await payStartBasis(db);
  /* THE OWNER HAS CHOSEN (2026-10-11): pay starts at the barn time he told the driver. There is no "not chosen" question
     to ask, and unpaid days recorded under an older rule are left exactly as they are. Only an explicit stored
     override (BARN_ARRIVAL or ROUTE_DEPARTURE) still compares unpaid days against the other rule. */
  if (!pol0.explicit) return { policy: pol0, rows: [] };
  const [rows, pol] = await Promise.all([
    factsStatement(db, `cmp.id IS NOT NULL AND COALESCE(r.data_mode, 'PRODUCTION') = ?`, [dataMode], {
      select: `w.id AS work_id, w.start_at AS work_start_at, w.end_at AS work_end_at, w.notes AS work_notes,
               cmp.id AS comp_id, cmp.owed_cents, cmp.hourly_cents, cmp.minutes AS comp_minutes`,
      join: `JOIN employee_work w ON w.route_id = r.id AND w.source = 'APP_DERIVED' AND w.status = 'RECORDED'
                                 AND w.data_mode = COALESCE(r.data_mode, 'PRODUCTION')
             JOIN employee_compensation cmp ON cmp.work_id = w.id AND cmp.status = 'RECORDED'
                                 AND cmp.payment_status = 'OWED' AND cmp.paid_cents IS NULL`
    }).all(),
    Promise.resolve(pol0)
  ]);
  const out = [];
  for (const f of ((rows && rows.results) || [])) {
    const end = f.work_end_at || payEndFrom(f);
    const c = payBasisConsequence({ arrivalAt: barnArrivalOf(f), departedAt: f.departed_at || null, endAt: end,
      hourlyCents: Number(f.hourly_cents) || 1600, policy: pol });
    const used = basisOfRecord(f.work_notes);
    if (used === pol.basis || used === 'TOLD_BARN_TIME') continue;
    const want = pol.basis === 'BARN_ARRIVAL' ? c.arrival_based : c.departure_based;
    if (want.cents === null || want.cents === (used === 'BARN_ARRIVAL' ? c.arrival_based : c.departure_based).cents) continue;
    out.push({ route_id: f.route_id, driver_id: f.driver_id, driver_name: f.driver_name, work_date: f.route_date,
      work_id: f.work_id, compensation_id: f.comp_id, owed_cents: Number(f.owed_cents), record_basis: used,
      consequence: c });
  }
  return { policy: pol, rows: out.sort((a, b) => String(a.work_date).localeCompare(String(b.work_date))) };
}

export function payStartCard({ policy, rows }) {
  if (!rows.length) return null;
  const lines = rows.slice(0, 5).map((r) => first(r.driver_name) + ' ' + shortDate(r.work_date) + ': ' + r.consequence.says);
  const more = rows.length > 5 ? ' And ' + (rows.length - 5) + ' more.' : '';
  return {
    severity: 'WARN', type: 'PAY_START_NOT_CHOSEN',
    title: rows.length + (rows.length === 1 ? ' UNPAID DAY WAS' : ' UNPAID DAYS WERE') + ' WORKED OUT UNDER THE OTHER PAY RULE',
    detail: lines.join('. ') + '.' + more + ' ' + policy.says + ' These were recorded before that, and HSF does not ' +
      'change an amount owed by itself.',
    recommended_action: 'Pay the difference as ADDITIONAL hours, or pay what is recorded.',
    items: rows.length, record_ids: rows.map((r) => r.compensation_id)
  };
}

/* --------------------------------------------------------------------------
   THE READ MODEL
   -------------------------------------------------------------------------- */

/* Everything HSF knows about one route's shift: the seven events, how the day ended, whether the return is required,
   and where pay starts and ends under the active rule, with what the other rule would pay. */
export async function shiftEvidence(db, routeId, { policy = null } = {}) {
  const [fRow, events, loads, stored, pol, rate] = await Promise.all([
    factsStatement(db, 'r.id = ?', [routeId]).first(),
    db.prepare(`SELECT id, route_id, driver_id, delivery_date, departed_at, created_at FROM route_departures WHERE route_id = ?`)
      .bind(routeId).first(),
    db.prepare(`SELECT le.id, le.load_index, le.event, le.note, le.write_key, le.client_created_at, le.created_at,
                       COALESCE(le.client_created_at, le.created_at) AS at
                  FROM route_load_events le WHERE ${loadEventRouteSql('le')} = ? ORDER BY at, le.rowid`).bind(routeId).all(),
    db.prepare(`SELECT * FROM shift_events WHERE route_id = ? ORDER BY COALESCE(occurred_at, recorded_at), rowid`)
      .bind(routeId).all(),
    policy ? Promise.resolve(policy) : payStartBasis(db),
    db.prepare(`SELECT driver_hourly_cents FROM standards_revisions WHERE active = 1 ORDER BY rev DESC LIMIT 1`)
      .first().catch(() => null)
  ]);
  if (!fRow) return null;
  await withToldBarnTimes(db, [fRow]);
  const f = fRow;
  const dep = events;
  const L = (loads && loads.results) || [];
  const S = (stored && stored.results) || [];
  const timeline = [];
  const push = (event, at, extra = {}) => { if (at) timeline.push({ event, at, clock: clock(at), ...extra }); };

  const arrival = barnArrivalOf(f);
  const arrivalRow = arrival ? S.find((s) => s.event === 'BARN_ARRIVAL' && ms(s.occurred_at) === ms(arrival)) : null;
  push('BARN_ARRIVAL', arrival, arrivalRow
    ? { source: arrivalRow.source, time_basis: arrivalRow.time_basis, evidence: arrivalRow.evidence,
        recorded_at: arrivalRow.recorded_at, offline_minutes: arrivalRow.offline_minutes }
    : { source: 'PHONE', time_basis: 'PHONE', evidence: 'LOAD_EVENT:LOAD_STARTED:1' });
  push('ROUTE_DEPARTURE', dep && dep.departed_at, { source: 'PHONE', recorded_at: dep && dep.created_at,
    evidence: 'route_departures' });
  const leftByLoad = new Map();
  for (const e of L) if (e.event === 'LEFT_BARN') leftByLoad.set(Number(e.load_index), e);
  for (const e of L) {
    const idx = Number(e.load_index) || 1;
    if (e.event === 'RETURNED_TO_BARN' && [...leftByLoad.keys()].some((k) => k > idx && ms(leftByLoad.get(k).at) >= ms(e.at))) {
      push('RELOAD_ARRIVAL', e.at, { load_index: idx, source: 'PHONE', recorded_at: e.created_at, evidence: 'route_load_events' });
    }
    if (e.event === 'LEFT_BARN' && idx > 1) {
      push('RELOAD_DEPARTURE', e.at, { load_index: idx, source: 'PHONE', recorded_at: e.created_at, evidence: 'route_load_events' });
    }
  }
  push('FINAL_DELIVERY_COMPLETE', f.last_complete_at, { source: 'PHONE', evidence: 'completion_events' });
  const end = endOfDay(f);
  if (end.kind === 'BARN') push('BARN_RETURN', end.at, { source: end.source, evidence: end.evidence });
  push('FINISH_DAY_COMPLETE', f.closed_route_id ? f.closed_at : null, { source: 'PHONE', recorded_at: f.close_received_at,
    recorded_late: Number(f.recorded_late) === 1, evidence: 'route_day_close' });
  timeline.sort((a, b) => ms(a.at) - ms(b.at));

  const start = payStartFrom(f, pol.basis);
  const endAt = payEndFrom(f);
  const hourly = Number(rate && rate.driver_hourly_cents) || 1600;
  return {
    route_id: f.route_id, driver_id: f.driver_id, route_date: f.route_date,
    events: Object.fromEntries(SHIFT_EVENTS.map((name) => {
      const hits = timeline.filter((t) => t.event === name);
      return [name, name.startsWith('RELOAD_') ? hits : (hits[hits.length - 1] || null)];
    })),
    timeline,
    end,
    return_time_required: returnTimeRequiredFrom(f, pol),
    stored: S.map((s) => ({ event: s.event, occurred_at: s.occurred_at, source: s.source, time_basis: s.time_basis,
      evidence: s.evidence, client_key: s.client_key, recorded_at: s.recorded_at, offline_minutes: s.offline_minutes,
      business_date: s.business_date })),
    pay: {
      policy: pol,
      start_at: start.at, start_basis_used: start.used, start_is_departure_floor: start.fallback,
      end_at: endAt, minutes: minutesBetween(start.at, endAt),
      consequence: payBasisConsequence({ arrivalAt: arrival, departedAt: f.departed_at || null, endAt,
        hourlyCents: hourly, policy: pol, toldAt: f.told_barn_at || null }),
      told: f.told_barn_at ? { at: f.told_barn_at, clock: f.told_barn_clock, source: f.told_barn_source } : null,
      start_note: payStartNote(start, pol.basis)
    }
  };
}
