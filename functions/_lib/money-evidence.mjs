/* MONEY → NEEDS ATTENTION: TWO KINDS OF OPEN ITEM THAT HAD NO ROW (money-books-fixes-1, 2026-10-07).
 *
 * The books closeout of 9/19, 9/26 and 10/3 found two things the owner could not see anywhere:
 *
 *   CASH COUNTED, NOT BANKED. Cash the owner counted in on MONEY → Needs attention whose figure never
 *   reached "cash in the house" or the deposit queue (bug B1, fixed for new counts in
 *   cash-custody.mjs). Production had nine deliveries, $2,313.77, in that state. HSF does not move
 *   that money by itself — it does not know whether the notes are still in the house or were banked,
 *   or when. Each one is a row the owner answers: IN THE HOUSE (it joins the deposit queue, held by
 *   the owner) or BANKED on a date (held by the owner, then deposited on that date). Same ledger, one
 *   trail, and answering twice changes nothing.
 *
 *   LABOR TIME NEEDS EVIDENCE. A day that ended at the last customer: the driver finished the day
 *   there and nothing says whether he drove back to the barn, or when. The pay HSF worked out runs
 *   from his departure to that finish, so it is a floor; the drive back may be owed and may not.
 *   HSF never invents the time. The row says what is known, what is missing and what it costs, and
 *   it stays until a person says DROVE BACK at a time, or WENT HOME. The answer is kept in the audit
 *   log against the route (the record of who said what, when), and a stated drive back is added to
 *   that day's pay when it has not been paid yet.
 *
 * Rows show only when something is wrong. Totals are not repeated here. */

import { newId, nowIso, dollarStringFromCents } from './db.mjs';
import { businessToday, businessClock, businessDayOf, businessInstant } from './business-date.mjs';

import { driverHourlyCents } from './back-office.mjs';
import { factsStatement, endOfDay, ownerDayEndStatements } from './shift-evidence.mjs';
import { loadEventRouteSql } from './day-association.mjs';

/* The first delivery day the cash ledger covered in production. Cash from earlier days was settled
   before the ledger existed (it was counted in by reconciliation statements, not by a door that
   carries money forward), so it is not asked about again here. */
export const CASH_TRAIL_FROM = '2026-09-19';

const money = (c) => '$' + dollarStringFromCents(Number(c) || 0);
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'The driver';

/* ------------------------------------------------------------- CASH COUNTED, NOT BANKED */

const CASH_ROWS_SQL = `
  SELECT s.id AS route_stop_id, s.order_id, o.customer_name, r.route_date, r.driver_id,
         d.display_name AS driver_name, UPPER(p.method) AS method, p.verified_amount_cents,
         p.verified_by, p.verified_at, e.paid_raw_cents, e.tip_cents AS line_tip_cents,
         e.payment_verification_source, e.payment_date
    FROM payment_status p
    JOIN route_stops s ON s.id = p.route_stop_id
    JOIN routes r ON r.id = s.route_id
    JOIN orders o ON o.id = s.order_id
    LEFT JOIN drivers d ON d.id = r.driver_id
    LEFT JOIN revenue_entries e ON e.source_key = 'HSF-ORDER-' || s.order_id AND e.status <> 'VOID'
   WHERE UPPER(COALESCE(p.method, '')) IN ('CASH', 'CHECK') AND p.custody_state = 'RECEIVED'
     AND COALESCE(p.verified_amount_cents, 0) > 0
     AND s.status = 'COMPLETE'
     AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION' AND r.practice_session_id IS NULL
     AND r.route_date >= ?
     AND NOT EXISTS (SELECT 1 FROM cash_custody c WHERE c.route_stop_id = s.id
                       AND c.held_by_kind IN ('OWNER', 'DEPOSITED') AND c.status <> 'VOID')`;

/* The figure counted in: what was handed over less the driver's tip when the ledger knows it, else
   the verified figure on the payment. Never the invoice. */
function countedOf(r) {
  if (r.paid_raw_cents !== null && r.paid_raw_cents !== undefined) {
    return Math.max(0, Number(r.paid_raw_cents) - Number(r.line_tip_cents || 0));
  }
  return Number(r.verified_amount_cents) || 0;
}

function cashRow(r) {
  const counted = countedOf(r);
  /* The Georgia day it was counted: a count after 8 PM EDT is not tomorrow's (ops-integrity-1). */
  const when = r.verified_at ? businessDayOf(r.verified_at) : null;
  return {
    type: 'CASH_NOT_BANKED',
    route_stop_id: r.route_stop_id, order_id: r.order_id, customer_name: r.customer_name,
    delivery_date: r.route_date, driver_id: r.driver_id, driver_name: r.driver_name,
    instrument: r.method, counted_cents: counted,
    counted_by: r.verified_by || null, counted_on: when,
    known: (r.method === 'CHECK' ? 'Check for ' : 'Counted ') + money(counted) +
      (r.verified_by ? ' by ' + r.verified_by : '') + (when ? ' on ' + when : '') + '.',
    missing: 'Where it is now: still in the house, or banked, and on what date.',
    why: money(counted) + ' is counted as received and is not in the deposit list, so nothing says ' +
      'whether it reached the bank.',
    action: 'SAY WHERE IT IS'
  };
}

/* ONE LIST, TWO READERS (owner-review-train-3, 5.0H.119.1): MONEY → Needs attention lists every row, and
   the MONEY summary for one day (`dayMoney`) asks for the same rows of that delivery day with `date`.
   Cash counted and not banked is therefore one query; the summary can never disagree with the row. */
export async function cashNotBanked(db, { from = CASH_TRAIL_FROM, date = null } = {}) {
  const { results = [] } = await db.prepare(CASH_ROWS_SQL + (date ? ` AND r.route_date = ?` : '') +
    ` ORDER BY r.route_date ASC, o.customer_name ASC`)
    .bind(...(date ? [from, date] : [from])).all();
  return results.map(cashRow).filter((r) => r.counted_cents > 0);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/* The owner says where counted cash is. HOUSE: an OWNER row opens for the counted figure and joins
   the deposit queue. BANKED: the same row, then deposited on the stated date. One statement each,
   guarded, so a second answer finds the money already in the trail and moves nothing. */
export async function settleCashNotBanked(db, { stopId, where, depositedOn = null, who, now = null }) {
  const place = String(where || '').toUpperCase();
  if (!stopId) return { ok: false, code: 'STOP_REQUIRED' };
  if (!['HOUSE', 'BANKED'].includes(place)) return { ok: false, code: 'WHERE_REQUIRED' };
  const already = await db.prepare(
    `SELECT id, held_by_kind, status, amount_cents, deposited_at FROM cash_custody
      WHERE route_stop_id = ? AND held_by_kind IN ('OWNER', 'DEPOSITED') AND status <> 'VOID'
      ORDER BY created_at ASC LIMIT 1`).bind(stopId).first();
  if (already) {
    return { ok: true, changed: false, already: true, custody_id: already.id,
      held_by: already.held_by_kind, amount_cents: Number(already.amount_cents) };
  }
  const row = await db.prepare(CASH_ROWS_SQL + ` AND s.id = ?`).bind(CASH_TRAIL_FROM, stopId).first();
  if (!row) return { ok: false, code: 'NOT_OPEN' };
  const item = cashRow(row);
  const today = businessToday(now ? Date.parse(now) : Date.now());
  if (place === 'BANKED') {
    if (!DATE.test(String(depositedOn || ''))) return { ok: false, code: 'DEPOSIT_DATE_REQUIRED' };
    if (depositedOn < row.route_date || depositedOn > today) return { ok: false, code: 'DEPOSIT_DATE_OUT_OF_RANGE' };
  }
  const ts = now || nowIso();
  const name = who || 'the operator';
  const id = newId('csh');
  const note = 'Counted in' + (item.counted_by ? ' by ' + item.counted_by : '') +
    (item.counted_on ? ' on ' + item.counted_on : '') +
    ' on MONEY → Needs attention; it never reached the cash-in-the-house list (B1). ' +
    name + ' said on ' + today + ': ' +
    (place === 'BANKED' ? 'banked on ' + depositedOn + '.' : 'it is in the house.');
  const statements = [
    db.prepare(
      `INSERT INTO cash_custody (id, amount_cents, expected_cents, amount_source, instrument,
         route_stop_id, order_id, held_by_kind, held_by_identity, handed_over_at, received_by,
         source, status, notes, data_mode, entered_by, created_at, updated_at)
       SELECT ?, ?, NULL, 'VERIFIED', ?, ?, ?, 'OWNER', ?, ?, ?, 'MANUAL_CONFIRMED', 'OPEN', ?,
              'PRODUCTION', ?, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM cash_custody c WHERE c.route_stop_id = ?
                            AND c.held_by_kind IN ('OWNER', 'DEPOSITED') AND c.status <> 'VOID')`
    ).bind(id, item.counted_cents, item.instrument === 'CHECK' ? 'CHECK' : 'CASH', stopId, row.order_id,
      name, row.verified_at || ts, item.counted_by || name, note, name, ts, ts, stopId)
  ];
  if (place === 'BANKED') {
    /* The deposit is the same statement the deposit queue uses, on this one row. */
    statements.push(db.prepare(
      `UPDATE cash_custody
          SET status = 'SETTLED', held_by_kind = 'DEPOSITED', deposited_at = ?, deposit_reference = ?,
              updated_at = ?, notes = COALESCE(notes, '') || ' Deposited (stated by ' || ? || ').'
        WHERE id = ? AND status = 'OPEN' AND held_by_kind = 'OWNER'`
    ).bind(depositedOn, 'Stated by ' + name + ' on ' + today, ts, name, id));
  }
  statements.push(db.prepare(
    `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
     SELECT ?, 'OPERATOR', ?, 'CASH_NOT_BANKED_SETTLED', 'route_stop', ?, NULL, ?, ?
      WHERE EXISTS (SELECT 1 FROM cash_custody WHERE id = ?)`
  ).bind(newId('aud'), name, stopId, JSON.stringify({ custody_id: id, where: place,
    deposited_on: place === 'BANKED' ? depositedOn : null, amount_cents: item.counted_cents }), ts, id));
  const res = await db.batch(statements);
  const inserted = res && res[0] && res[0].meta && res[0].meta.changes;
  if (!inserted) return { ok: true, changed: false, already: true };
  return { ok: true, changed: true, custody_id: id, where: place, amount_cents: item.counted_cents,
    deposited_on: place === 'BANKED' ? depositedOn : null,
    says: place === 'BANKED'
      ? money(item.counted_cents) + ' recorded as banked on ' + depositedOn + '.'
      : money(item.counted_cents) + ' is in the house and now on the deposit list.' };
}

/* ------------------------------------------------------------- LABOR TIME NEEDS EVIDENCE */

/* "1:35 PM" → minutes after midnight, or null. */
function clockMinutes(t) {
  const m = /^(\d{1,2}):(\d{2})\s*([AP])M$/i.exec(String(t || '').trim());
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (/p/i.test(m[3])) h += 12;
  return h * 60 + Number(m[2]);
}

/* The planned drive back from the last customer of the last load, from the plan frozen at approval.
   A planning figure, said as one; null when the plan does not say. */
export function plannedDriveBackMinutes(scheduleJson) {
  let plan = null;
  try { plan = scheduleJson ? JSON.parse(scheduleJson) : null; } catch { plan = null; }
  const segs = plan && Array.isArray(plan.load_segments) ? plan.load_segments : [];
  const last = segs[segs.length - 1];
  if (!last) return null;
  const a = clockMinutes(last.last_finish), b = clockMinutes(last.back_at_barn);
  return a !== null && b !== null && b > a ? b - a : null;
}

const RETURN_EVENTS = `('RETURNED_TO_BARN', 'RETURNED_TO_HANDOFF')`;

async function laborCandidates(db, { routeId = null } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT r.id AS route_id, r.route_date, r.driver_id, d.display_name AS driver_name,
            r.planned_schedule_json, dep.departed_at, c.closed_at, c.return_kind, c.return_at,
            w.id AS work_id, w.minutes, w.end_at,
            cmp.id AS comp_id, cmp.owed_cents, cmp.paid_cents, cmp.payment_status, cmp.hourly_cents,
            (SELECT MAX(COALESCE(le.client_created_at, le.created_at)) FROM route_load_events le
              WHERE ${loadEventRouteSql('le')} = r.id AND le.event = 'LEFT_BARN') AS last_left_at,
            (SELECT MAX(COALESCE(le.client_created_at, le.created_at)) FROM route_load_events le
              WHERE ${loadEventRouteSql('le')} = r.id AND le.event IN ${RETURN_EVENTS}) AS last_return_event_at,
            (SELECT MAX(COALESCE(ce.client_created_at, ce.server_received_at))
               FROM completion_events ce JOIN route_stops s2 ON s2.id = ce.route_stop_id
              WHERE s2.route_id = r.id AND ce.event_type = 'COMPLETE') AS last_complete_at
       FROM routes r
       JOIN drivers d ON d.id = r.driver_id
       JOIN route_day_close c ON c.route_id = r.id AND COALESCE(c.recorded_late, 0) = 0
       JOIN route_departures dep ON dep.route_id = r.id AND dep.departed_at IS NOT NULL
       JOIN employee_work w ON w.route_id = r.id AND w.source = 'APP_DERIVED' AND w.status = 'RECORDED'
                           AND w.data_mode = 'PRODUCTION'
       LEFT JOIN employee_compensation cmp ON cmp.work_id = w.id AND cmp.status = 'RECORDED'
      WHERE r.status <> 'CANCELED' AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND r.practice_session_id IS NULL
        ${routeId ? 'AND r.id = ?' : ''}
        AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.entity_type = 'route' AND a.entity_id = r.id
                          AND a.action = 'LABOR_END_STATED')
      ORDER BY r.route_date ASC, d.display_name ASC`
  ).bind(...(routeId ? [routeId] : [])).all();
  return results;
}

/* Is there a return HSF can stand behind? A return event after the truck last left the barn, or a
   return the driver confirmed at FINISH DAY that is not older than that departure. A return time
   carried over from an earlier Saturday (production's 10/3 close carried 10/2's) is not one. */
function returnKnown(r) {
  const left = [r.last_left_at, r.departed_at].filter(Boolean).sort().pop() || r.departed_at;
  if (r.last_return_event_at && r.last_return_event_at >= left) return true;
  return ['BARN', 'HANDOFF'].includes(String(r.return_kind || '').toUpperCase()) &&
    !!r.return_at && r.return_at >= left;
}

async function laborRow(db, r, rate) {
  const hourly = Number(r.hourly_cents) || rate;
  const plannedBack = plannedDriveBackMinutes(r.planned_schedule_json);
  const atMost = plannedBack === null ? null : Math.round((plannedBack * hourly) / 60);
  const owed = r.owed_cents === null || r.owed_cents === undefined ? null : Number(r.owed_cents);
  const clock = (iso) => (iso ? businessClock(iso) : null);
  const gap = r.last_complete_at && r.closed_at
    ? Math.round((Date.parse(r.closed_at) - Date.parse(r.last_complete_at)) / 60000) : null;
  const name = firstName(r.driver_name);
  return {
    type: 'LABOR_TIME_NEEDS_EVIDENCE',
    route_id: r.route_id, work_date: r.route_date, driver_id: r.driver_id, driver_name: r.driver_name,
    work_id: r.work_id, compensation_id: r.comp_id || null, recorded_minutes: Number(r.minutes) || 0,
    owed_cents: owed, paid: r.payment_status === 'PAID' || r.payment_status === 'PARTIAL',
    planned_drive_back_minutes: plannedBack, at_most_cents: atMost,
    title: name.toUpperCase() + ' ' + r.route_date + ': LABOR TIME NEEDS EVIDENCE',
    known: 'Left the barn ' + (clock(r.departed_at) || '?') + '.' +
      (r.last_complete_at ? ' Last delivery ' + clock(r.last_complete_at) + '.' : '') +
      ' Finished the day ' + (clock(r.closed_at) || '?') +
      (gap !== null && gap >= 0 && gap <= 30 ? ' (' + gap + ' min after the last delivery, at or near the customer).' : '.') +
      ' No return to the barn was recorded that day.',
    missing: 'Whether ' + name + ' drove back to the barn after that, and when he got there.',
    consequence: 'The ' + (owed === null ? '' : money(owed) + ' ') + 'pay worked out (' + (Number(r.minutes) || 0) +
      ' min) ends at the customer, so it is a floor. ' +
      (plannedBack !== null
        ? 'The plan’s drive back was ' + plannedBack + ' min (about ' + money(atMost) + ') if he returned; '
        : 'If he returned, the drive back is owed on top; ') +
      'nothing more is owed if he went home.',
    action: 'SAY HOW THE DAY ENDED'
  };
}

/* ONE "IS THE RETURN KNOWN" RULE (timekeeping-1 merge): the shift read model's endOfDay over the same facts the
   RETURN TIME REQUIRED card and the work record use: a phone barn return, a handoff, an owner statement (shift_events
   or LABOR_END_STATED) all answer it. The local rule above stays only as the fallback if that read fails. */
async function withEndKnown(db, rows) {
  if (!rows.length) return [];
  let facts = null;
  try {
    const ids = rows.map((r) => r.route_id);
    const { results = [] } = await factsStatement(db, 'r.id IN (' + ids.map(() => '?').join(',') + ')', ids).all();
    facts = new Map(results.map((f) => [f.route_id, f]));
  } catch { facts = null; }
  return rows.map((r) => {
    const f = facts && facts.get(r.route_id);
    const known = f ? endOfDay(f).kind !== 'UNKNOWN' : returnKnown(r);
    return { ...r, end_known: known };
  });
}

export async function laborEndUnknown(db) {
  const rate = await driverHourlyCents(db);
  const rows = (await withEndKnown(db, await laborCandidates(db))).filter((r) => !r.end_known);
  const out = [];
  for (const r of rows) out.push(await laborRow(db, r, rate));
  return out;
}

const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/* The owner says how the day ended. WENT HOME: nothing more is owed, and the row goes. DROVE BACK at
   a time: the minutes after the finish are owed at the rate the day was paid at; added to that day's
   pay when it has not been paid yet, and said plainly when it has (pay the difference as ADDITIONAL
   hours). Either way the statement is kept against the route, and saying it again changes nothing. */
export async function recordLaborEnd(db, { routeId, answer, returnTime = null, note = null, who, now = null }) {
  const a = String(answer || '').toUpperCase();
  if (!routeId) return { ok: false, code: 'ROUTE_REQUIRED' };
  if (!['RETURNED', 'NO_RETURN'].includes(a)) return { ok: false, code: 'ANSWER_REQUIRED' };
  const stated = await db.prepare(
    `SELECT after_json FROM audit_log WHERE entity_type = 'route' AND entity_id = ? AND action = 'LABOR_END_STATED'
      ORDER BY created_at ASC LIMIT 1`).bind(routeId).first();
  if (stated) return { ok: true, changed: false, already: true };
  const [r] = (await withEndKnown(db, await laborCandidates(db, { routeId }))).filter((x) => !x.end_known);
  if (!r) return { ok: false, code: 'NOT_OPEN' };

  const ts = now || nowIso();
  const name = who || 'the operator';
  const rate = Number(r.hourly_cents) || await driverHourlyCents(db);
  let returnAt = null, extraMinutes = 0, extraCents = 0;
  if (a === 'RETURNED') {
    const m = HHMM.exec(String(returnTime || '').trim());
    if (!m) return { ok: false, code: 'RETURN_TIME_REQUIRED' };
    /* Georgia's wall clock on that date, DST-correct (ops-integrity-1): the day's start plus minutes
       is an hour off on the two DST days. */
    returnAt = businessInstant(r.route_date, m[1] + ':' + m[2]);
    if (!returnAt) return { ok: false, code: 'RETURN_TIME_REQUIRED' };
    const end = Date.parse(r.end_at || r.closed_at);
    extraMinutes = Math.round((Date.parse(returnAt) - end) / 60000);
    /* A return before the finish is not a return after it, and a drive back is not half a day. */
    if (!(extraMinutes > 0) || extraMinutes > 240) return { ok: false, code: 'RETURN_TIME_OUT_OF_RANGE' };
    extraCents = Math.round((extraMinutes * rate) / 60);
  }
  const canAdd = a === 'RETURNED' && r.comp_id && r.payment_status === 'OWED' &&
    (r.paid_cents === null || r.paid_cents === undefined);
  const reason = 'Drive back to the barn after the last delivery: ' + extraMinutes + ' min, returned ' +
    (returnTime || '') + ' (stated by ' + name + (note ? ': ' + String(note).trim() : '') + ').';
  const after = { answer: a, return_at: returnAt, return_time: returnTime || null, extra_minutes: extraMinutes,
    extra_cents: extraCents, added_to_compensation: canAdd ? r.comp_id : null, note: note ? String(note).trim() : null,
    finished_at: r.closed_at, recorded_minutes: Number(r.minutes) || 0 };
  const statements = [db.prepare(
    `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
     SELECT ?, 'OPERATOR', ?, 'LABOR_END_STATED', 'route', ?, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM audit_log WHERE entity_type = 'route' AND entity_id = ? AND action = 'LABOR_END_STATED')`
  ).bind(newId('aud'), name, routeId, JSON.stringify({ owed_cents: r.owed_cents, compensation_id: r.comp_id || null }),
    JSON.stringify(after), ts, routeId)];
  if (canAdd) {
    statements.push(db.prepare(
      `UPDATE employee_compensation
          SET adjustment_cents = COALESCE(adjustment_cents, 0) + ?, owed_cents = owed_cents + ?,
              adjustment_reason = TRIM(COALESCE(adjustment_reason || ' ', '') || ?), updated_at = ?
        WHERE id = ? AND status = 'RECORDED' AND payment_status = 'OWED' AND paid_cents IS NULL
          AND EXISTS (SELECT 1 FROM audit_log WHERE entity_type = 'route' AND entity_id = ?
                        AND action = 'LABOR_END_STATED' AND created_at = ?)`
    ).bind(extraCents, extraCents, reason, ts, r.comp_id, routeId, ts));
  }
  /* ONE ANSWER DOOR (timekeeping-1 merge): the same owner answer is also the shift fact (BARN_RETURN at the stated
     time, or NO_BARN_RETURN), so the RETURN TIME REQUIRED card and the work record read it too. */
  const route = await db.prepare(
    `SELECT id, driver_id, route_date, data_mode, practice_session_id, load_count FROM routes WHERE id = ?`).bind(routeId).first();
  if (route) statements.push(...ownerDayEndStatements(db, { route, answer: a, returnAt, who: name, note, now: ts }));
  const res = await db.batch(statements);
  if (!(res && res[0] && res[0].meta && res[0].meta.changes)) return { ok: true, changed: false, already: true };
  const nm = firstName(r.driver_name);
  return { ok: true, changed: true, answer: a, return_at: returnAt, extra_minutes: extraMinutes, extra_cents: extraCents,
    added_to_pay: !!canAdd,
    says: a === 'NO_RETURN'
      ? 'Recorded: ' + nm + ' went home from the last customer. Nothing more is owed for ' + r.route_date + '.'
      : canAdd
        ? 'Recorded: ' + nm + ' was back at ' + returnTime + '. ' + money(extraCents) + ' (' + extraMinutes +
          ' min) added to what he is owed for ' + r.route_date + '.'
        : 'Recorded: ' + nm + ' was back at ' + returnTime + '. That day is already paid, so ' + money(extraCents) +
          ' (' + extraMinutes + ' min) is still owed: enter it as ADDITIONAL hours for ' + r.route_date + ' when you pay it.' };
}
