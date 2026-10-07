/* TIMEKEEPING-1 ON OPS-INTEGRITY-1: THE SEAMS (merge of 35b37f5, Operator 5.0H.106.5).
 *
 *   1. The APP work row written by recordDerivedWork (FINISH DAY / derive_work) keeps the pay-basis note, so a day
 *      paid from barn arrival does not read as departure-based.
 *   2. One answer door: the LABOR_END answer on MONEY also stores the shift fact (BARN_RETURN at the stated time, or
 *      NO_BARN_RETURN), source OWNER, in the same batch.
 *   3. One "is the return known" rule: LABOR TIME NEEDS EVIDENCE uses the shift read model's endOfDay, so a phone
 *      barn return in shift_events, or the owner's answer on the RETURN TIME REQUIRED card, closes the row.
 *   4. The TODAY card RETURN TIME REQUIRED opens MONEY → Needs attention.
 *   5. A derivation held beside typed hours (RISK-2) is worked out under the owner's pay basis and says which.
 *
 * FAKE DATA ONLY.   node tests/backend/timekeeping-merge.test.mjs */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import { deriveWorkFromDayClose, recordDerivedWork, backOfficeNeeds } from '../../functions/_lib/back-office.mjs';
import { laborEndUnknown, recordLaborEnd } from '../../functions/_lib/money-evidence.mjs';
import { recordOwnerDayEnd } from '../../functions/_lib/shift-evidence.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });
const TS = '2031-05-01T12:00:00.000Z';

function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { rev: 1, active: 1, driver_hourly_cents: 1600, packages_json: '{}', created_at: TS });
  ins(raw, 'drivers', { id: 'drv_t', display_name: 'Tom Driver', phone: '(555) 010-0333', active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
  return { raw, db };
}
const basis = (raw, b) => ins(raw, 'operator_settings', { key: 'pay', value_json: JSON.stringify({ start_basis: b }), updated_at: TS, updated_by: 'BRAY' });

/* A closed day: barn arrival (load 1 started) 7:46, departure 9:17, last delivery and FINISH DAY at the customer
   (no barn return) unless `returnAt` says otherwise. Times are UTC, EDT day. */
function day(raw, { rid, D, returnKind = 'CUSTOMER', returnAt = null }) {
  const at = (hhmmUtc) => D + 'T' + hhmmUtc + ':00.000Z';
  ins(raw, 'routes', { id: rid, route_date: D, driver_id: 'drv_t', status: 'APPROVED', data_mode: 'PRODUCTION', load_count: 1, created_at: TS, updated_at: TS });
  const oid = 'ord_' + rid, sid = 'stp_' + rid;
  ins(raw, 'orders', { id: oid, customer_name: 'ZZ ' + rid, canonical_key: oid, amount_due_cents: 29500, order_status: 'COMPLETED',
    pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: sid, route_id: rid, order_id: oid, stop_sequence: 0, status: 'COMPLETE', finalized_amount_cents: 29500,
    data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_load_events', { id: 'ls_' + rid, route_id: rid, driver_id: 'drv_t', delivery_date: D, load_index: 1, event: 'LOAD_STARTED',
    client_created_at: at('11:46'), created_at: at('11:46') });
  ins(raw, 'route_departures', { id: 'dep_' + rid, route_id: rid, driver_id: 'drv_t', delivery_date: D, departed_at: at('13:17'), created_at: TS, updated_at: TS });
  ins(raw, 'route_load_events', { id: 'lb_' + rid, route_id: rid, driver_id: 'drv_t', delivery_date: D, load_index: 1, event: 'LEFT_BARN',
    client_created_at: at('13:17'), created_at: at('13:17') });
  ins(raw, 'completion_events', { event_id: 'ce_' + rid, route_stop_id: sid, event_type: 'COMPLETE', client_created_at: at('18:48'), server_received_at: at('18:48') });
  ins(raw, 'route_day_close', { route_id: rid, driver_id: 'drv_t', delivery_date: D, return_kind: returnKind, return_at: returnAt,
    closed_at: at('18:49'), received_at: at('18:49'), closed_by: 'DRIVER', recorded_late: 0, created_at: TS });
  return { at };
}

console.log('\n== 1. the APP work row keeps its pay-basis note ==');
{
  const { raw, db } = world();
  basis(raw, 'BARN_ARRIVAL');
  day(raw, { rid: 'rte_1', D: '2031-05-03' });
  const d = await deriveWorkFromDayClose(db, { routeId: 'rte_1', now: TS, entered_by: 'FINISH_DAY' });
  const w = await recordDerivedWork(db, d.record, { enteredBy: 'FINISH_DAY', ts: TS });
  const row = raw.prepare(`SELECT minutes, start_at, notes FROM employee_work WHERE id = ?`).get(w.work_id);
  eq('paid from the barn arrival: 7:46 to 2:49 PM EDT is 423 min', row && row.minutes, 423);
  ok('  and the record says so', row && /^PAY START: BARN_ARRIVAL/.test(String(row.notes || '')), row);
}

console.log('\n== 2 + 3. one answer door, one "is the return known" rule ==');
{
  const { raw, db } = world();
  const D = '2031-05-10';
  const mk = (rid) => {
    day(raw, { rid, D: rid === 'rte_b' ? '2031-05-17' : rid === 'rte_c' ? '2031-05-24' : rid === 'rte_d' ? '2031-05-31' : D });
    const d = raw.prepare(`SELECT route_date FROM routes WHERE id = ?`).get(rid).route_date;
    ins(raw, 'employee_work', { id: 'wrk_' + rid, driver_id: 'drv_t', work_date: d, start_at: d + 'T13:17:00.000Z', end_at: d + 'T18:49:00.000Z',
      minutes: 332, source: 'APP_DERIVED', evidence: 'OBSERVED', route_id: rid, status: 'RECORDED', data_mode: 'PRODUCTION',
      entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
    ins(raw, 'employee_compensation', { id: 'cmp_' + rid, driver_id: 'drv_t', work_id: 'wrk_' + rid, work_date: d, minutes: 332, hourly_cents: 1600,
      base_cents: 8853, owed_cents: 8853, paid_cents: null, payment_status: 'OWED', source: 'SYSTEM_DERIVED', status: 'RECORDED',
      data_mode: 'PRODUCTION', entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
    return { rid, d };
  };
  const a = mk('rte_a'), b = mk('rte_b'), c = mk('rte_c'), e = mk('rte_d');
  let open = (await laborEndUnknown(db)).map((r) => r.route_id).sort();
  eq('four days ended at the customer: four LABOR TIME NEEDS EVIDENCE rows', open, ['rte_a', 'rte_b', 'rte_c', 'rte_d']);

  /* 3a. a phone barn return in shift_events after the departure answers it. */
  ins(raw, 'shift_events', { id: 'sev_b', route_id: 'rte_b', driver_id: 'drv_t', route_date: b.d, business_date: b.d, event: 'BARN_RETURN',
    occurred_at: b.d + 'T19:30:00.000Z', source: 'PHONE', time_basis: 'PHONE', evidence: 'SHIFT_EVENT', client_key: 'k_b',
    recorded_at: b.d + 'T19:30:00.000Z', data_mode: 'PRODUCTION', created_at: b.d + 'T19:30:00.000Z' });
  /* 3b. the owner's answer on the RETURN TIME REQUIRED card (shift-evidence's own door) answers it too. */
  const owner = await recordOwnerDayEnd(db, { routeId: 'rte_c', answer: 'NO_RETURN', who: 'BRAY', now: TS });
  ok('(the owner\'s NO_RETURN was recorded through shift-evidence)', owner.ok, owner);
  open = (await laborEndUnknown(db)).map((r) => r.route_id).sort();
  eq('a phone barn return and the owner\'s card answer both close their rows', open, ['rte_a', 'rte_d']);

  /* 2. LABOR_END on MONEY also writes the shift fact. */
  const r1 = await recordLaborEnd(db, { routeId: 'rte_a', answer: 'RETURNED', returnTime: '15:20', who: 'BRAY', now: TS });
  ok('LABOR_END RETURNED 15:20 is recorded', r1.ok && r1.changed, r1);
  const fa = raw.prepare(`SELECT event, occurred_at, source, evidence FROM shift_events WHERE route_id = 'rte_a'`).all();
  eq('  and the same answer is the shift fact: BARN_RETURN at 3:20 PM EDT, source OWNER',
    fa.map((x) => [x.event, x.occurred_at, x.source]), [['BARN_RETURN', a.d + 'T19:20:00.000Z', 'OWNER']]);
  const r2 = await recordLaborEnd(db, { routeId: 'rte_d', answer: 'NO_RETURN', who: 'BRAY', now: TS });
  ok('LABOR_END NO_RETURN is recorded', r2.ok && r2.changed, r2);
  eq('  and is NO_BARN_RETURN, source OWNER', raw.prepare(`SELECT event, source FROM shift_events WHERE route_id = 'rte_d'`).all().map((x) => [x.event, x.source]),
    [['NO_BARN_RETURN', 'OWNER']]);
  eq('nothing is left to ask', (await laborEndUnknown(db)).length, 0);
  const again = await recordLaborEnd(db, { routeId: 'rte_a', answer: 'RETURNED', returnTime: '15:20', who: 'BRAY', now: TS });
  eq('  a second answer changes nothing and writes no second fact', [again.changed, raw.prepare(`SELECT COUNT(*) AS n FROM shift_events WHERE route_id = 'rte_a'`).get().n], [false, 1]);
}

console.log('\n== 5. a held derivation is worked out under the pay basis and says which ==');
{
  const { raw, db } = world();
  basis(raw, 'BARN_ARRIVAL');
  const D = '2031-06-07';
  ins(raw, 'employee_work', { id: 'wrk_typed', driver_id: 'drv_t', work_date: D, minutes: 332, source: 'MANUAL_CONFIRMED', evidence: 'STATED',
    status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: TS, updated_at: TS });
  day(raw, { rid: 'rte_h', D });
  const d = await deriveWorkFromDayClose(db, { routeId: 'rte_h', now: TS, entered_by: 'FINISH_DAY' });
  eq('held beside the typed hours', [d.created, d.reason], [false, 'WORK_ALREADY_RECORDED']);
  eq('  the app figure is from the barn arrival (423 min), not the departure (332)', [d.app_record.minutes, d.app_record.start_basis], [423, 'BARN_ARRIVAL']);
  const n = (await backOfficeNeeds(db, { now: Date.parse(TS) })).filter((x) => x.type === 'POSSIBLE_DUPLICATE_WORK' && x.work_date === D);
  ok('  and the review says the basis', n.length === 1 && /from barn arrival/.test(n[0].detail), n);
}

console.log('\n== 4. the TODAY card has a way in ==');
{
  const src = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  ok('RETURN_TIME_REQUIRED renders a button', /nx\.type === 'RETURN_TIME_REQUIRED'[\s\S]{0,400}data-act="go-labor-end"/.test(src));
  ok('  and the button opens MONEY → Needs attention', /act === 'go-labor-end'[\s\S]{0,500}openMoneyTruthSheet\(\)/.test(src));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
if (failures) process.exit(1);
