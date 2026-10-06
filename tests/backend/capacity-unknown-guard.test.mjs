/* OS1 FIELD LANE — UNKNOWN CAPACITY IS NEVER ZERO AND NEVER UNLIMITED (port of Stage K0/K1).
 *
 * 2026-09-12: a driver said YES, the day blockers were silent, the optimizer planned his truck
 * at 2.65 Juniors from a model number, Lyle reviewed it, and APPROVE & SEND refused it because
 * the truck's evidence was UNKNOWN. Four deliveries went out by hand. The refusal was right; the
 * planner and approval disagreeing was the failure.
 *
 * WHAT THIS HOLDS:
 *   the planner, the day blockers and approval ask ONE question (planningCapacityOf = approval's
 *     answer), for every evidence shape, so nothing is planned that SEND would refuse
 *   an UNKNOWN truck never plans from a model number, and never as zero
 *   when the planner cannot use a truck, the day blockers name the driver with one action
 *   the four evidence levels are unchanged (UNKNOWN, MODEL_ESTIMATE, ESTIMATED, OBSERVED)
 *   the truck write path: UNKNOWN keeps no model; a model from a typed bed needs that bed
 *     complete; a model from published geometry survives an ordinary profile save from the phone
 *
 *   node tests/backend/capacity-unknown-guard.test.mjs     (pure + real schema in memory)
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { freshDb, ins } from './_memory-db.mjs';
import { capacityOf, capacityDetail, readiness, planningCapacityOf, EVIDENCE, writeProfileStatements }
  from '../../functions/_lib/trucks.mjs';
import { dayBlockers } from '../../functions/_lib/eligibility.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 300) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

console.log('\n== one question, every shape ==');
const SHAPES = {
  'no truck': null,
  'UNKNOWN, nothing': { id: 't0', capacity_evidence: 'UNKNOWN', capacity_juniors: 0 },
  'UNKNOWN with a surviving model (the 9/12 row)': { id: 't1', capacity_evidence: 'UNKNOWN', capacity_juniors: 0,
    model_capacity_je: 2.7, model_planning_je: 2.65 },
  'UNKNOWN with one proven load': { id: 't2', capacity_evidence: 'UNKNOWN', capacity_juniors: 0, observed_lower_je: 1.3 },
  'MODEL_ESTIMATE': { id: 't3', capacity_evidence: 'MODEL_ESTIMATE', capacity_juniors: 0, model_planning_je: 1.45 },
  'ESTIMATED (owner)': { id: 't4', capacity_evidence: 'ESTIMATED', capacity_juniors: 2, evidence_note: 'x' },
  'OBSERVED': { id: 't5', capacity_evidence: 'OBSERVED', capacity_juniors: 2.4, evidence_note: 'x' }
};
for (const [label, t] of Object.entries(SHAPES)) {
  const r = readiness(t);
  const p = planningCapacityOf(t);
  ok(label + ': the planner plans it exactly when approval would take it',
     (p !== null) === r.ready, { planning: p, ready: r.ready });
  ok(label + ': never zero', p === null || p > 0, p);
  if (!r.ready) ok(label + ': and when it cannot, there is one action', !!r.action, r);
}
eq('an UNKNOWN truck never plans from a model number', capacityOf(SHAPES['UNKNOWN with a surviving model (the 9/12 row)']), null);
eq('  and says so', capacityDetail(SHAPES['UNKNOWN with a surviving model (the 9/12 row)']).basis, 'UNKNOWN');
eq('the proven-load rule is kept for the number itself (capacity-model)',
   capacityOf(SHAPES['UNKNOWN with one proven load']), 1.3);
eq('  but a plan does not use it until approval would', planningCapacityOf(SHAPES['UNKNOWN with one proven load']), null);
eq('a model estimate plans at its model', planningCapacityOf(SHAPES.MODEL_ESTIMATE), 1.45);
eq('the evidence levels are unchanged', EVIDENCE, ['UNKNOWN', 'MODEL_ESTIMATE', 'ESTIMATED', 'OBSERVED']);

console.log('\n== the planner input and the blockers ask the same function ==');
{
  const adapter = readFileSync(join(ROOT, 'functions/_lib/optimizer/adapter.mjs'), 'utf8');
  const elig = readFileSync(join(ROOT, 'functions/_lib/eligibility.mjs'), 'utf8');
  const plan = readFileSync(join(ROOT, 'functions/api/operator/plan.js'), 'utf8');
  ok('the optimizer input takes approval\'s answer', /const capacity = planningCapacityOf\(truck\);/.test(adapter));
  ok('  and the adapter no longer reads capacityOf at all', !/capacityOf\(/.test(adapter.replace(/planningCapacityOf/g, '')));
  ok('the day blockers ask the same', /planningCapacityOf\(t\)/.test(elig));
  /* The list is built from the day's trucks since operator-p0-operability-1 (86297584, live main):
     the variable was renamed trucks -> dayTrucks and this pattern went stale on main. Same check,
     same function: either name, nothing looser. */
  ok('the missing-inputs list asks the same', /noEvidence = (trucks|dayTrucks)\.filter\(\(t\) => planningCapacityOf\(t\) === null\)/.test(plan));

  const { raw, db } = freshDb();
  const DAY = '2031-05-17', TS = '2031-05-10T12:00:00.000Z';
  ins(raw, 'drivers', { id: 'drv_k', display_name: 'ZZ Quill', phone: '(555) 010-0120', active: 1,
    role: 'DRIVER', training_status: 'READY', created_at: TS, updated_at: TS });
  ins(raw, 'driver_availability', { id: 'av_k', driver_id: 'drv_k', delivery_date: DAY, response: 'YES',
    created_at: TS, updated_at: TS });
  /* The 9/12 row cannot be written through the trigger-guarded path any more; an older row like
     it is inserted directly, which is exactly what production could still hold. */
  raw.exec('PRAGMA recursive_triggers = OFF;');
  ins(raw, 'trucks', { id: 'trk_k', driver_id: 'drv_k', name: 'ZZ pickup', capacity_evidence: 'UNKNOWN',
    capacity_juniors: 0, capacity_source: 'UNKNOWN', model_capacity_je: 2.7, model_planning_je: 2.65,
    active: 1, created_at: TS, updated_at: TS });
  const blockers = await dayBlockers(db, DAY);
  const b = blockers.find((x) => x.driver_id === 'drv_k');
  ok('a YES driver whose truck the planner may not use is named, not silently dropped',
     b && b.kind === 'TRUCK_CAPACITY_UNKNOWN', blockers);
  ok('  with one action', b && typeof b.action === 'string' && b.action.length > 10, b);
}

console.log('\n== the write path ==');
function fakeDb() {
  const calls = [];
  return { calls, prepare(sql) { const st = { sql, args: [], bind(...a) { st.args = a; calls.push(st); return st; }, run() {} }; return st; } };
}
function written(db) {
  const st = db.calls.find((c) => /UPDATE trucks SET/.test(c.sql));
  const cols = st.sql.slice(st.sql.indexOf('SET') + 3, st.sql.indexOf(', name = ?')).split(',').map((s) => s.replace('= ?', '').trim());
  return Object.fromEntries(cols.map((c, i) => [c, st.args[i]]));
}
const who = { actorType: 'DRIVER', actorId: 'drv_k' };
{
  const published = { id: 'trk_p', name: 'Truck', capacity_evidence: 'MODEL_ESTIMATE', capacity_juniors: 0,
    model_planning_je: 1.45, model_capacity_je: 1.5,
    model_box_source: 'Manufacturer published cargo volume and box depth (spec sheet).' };
  const db = fakeDb();
  writeProfileStatements(db, { driver_id: 'drv_k', make: 'Nissan', model: 'Frontier' }, { ...who, existing: published });
  const w = written(db);
  eq('a phone profile save keeps a published model estimate', w.capacity_evidence, 'MODEL_ESTIMATE');
  ok('  and does not touch its model number (not in the UPDATE at all)', !('model_planning_je' in w), Object.keys(w));
}
{
  const typed = { id: 'trk_t', name: 'Truck', capacity_evidence: 'MODEL_ESTIMATE', capacity_juniors: 0,
    model_planning_je: 1.45, model_box_source: 'Measured bed 78.9 x 62.5 x 20.8 in' };
  const db = fakeDb();
  writeProfileStatements(db, { driver_id: 'drv_k', bed_length_in: 78.9 }, { ...who, existing: typed });
  const w = written(db);
  eq('a model from a typed bed does not survive that bed going partial', [w.capacity_evidence, w.model_planning_je], ['UNKNOWN', null]);
  eq('  and the one measurement recorded is kept', w.bed_length_in, 78.9);
}
{
  const stale = { id: 'trk_u', name: 'Truck', capacity_evidence: 'UNKNOWN', capacity_juniors: 0,
    model_planning_je: 2.65, model_box_source: 'Manufacturer published cargo volume.' };
  const db = fakeDb();
  writeProfileStatements(db, { driver_id: 'drv_k', make: 'Ford' }, { ...who, existing: stale });
  const w = written(db);
  eq('an UNKNOWN truck keeps no model, whatever its source', [w.capacity_evidence, w.model_planning_je, w.model_box_source],
     ['UNKNOWN', null, null]);
}
{
  const observed = { id: 'trk_o', name: 'Truck', capacity_evidence: 'OBSERVED', capacity_juniors: 2.4,
    evidence_note: 'Carried two Juniors.', model_planning_je: 1.45, model_box_source: 'Measured bed 1 x 2 x 3' };
  const db = fakeDb();
  writeProfileStatements(db, { driver_id: 'drv_k', bed_length_in: 70 }, { ...who, existing: observed });
  const w = written(db);
  eq('an observed capacity is never touched by a bed edit', [w.capacity_evidence, w.capacity_juniors], ['OBSERVED', 2.4]);
}

console.log('\n== OS1 review S5: one capacity function, and every planning decision asks it ==');
{
  const read = (f) => readFileSync(join(ROOT, f), 'utf8');
  const staffing = read('functions/_lib/staffing-decision.mjs');
  ok('staffing-decision.mjs has no copy of planningCapacityOf', !/const planningCapacityOf\s*=/.test(staffing) &&
    !/function planningCapacityOf/.test(staffing));
  ok('  it imports the one in trucks.mjs', /import \{[^}]*\bplanningCapacityOf\b[^}]*\} from '\.\/trucks\.mjs'/.test(staffing));
  for (const f of ['functions/_lib/rolling-dispatch.mjs', 'functions/_lib/committed-plan.mjs',
    'functions/api/operator/suggest-assignments.js', 'functions/api/operator/suggest-reassignment.js']) {
    const src = read(f);
    ok(f + ' decides with planningCapacityOf, never the raw capacityOf',
      /planningCapacityOf\(/.test(src) && !/(^|[^A-Za-z])capacityOf\(/m.test(src));
  }

  /* UNKNOWN with one recorded load: capacityOf answers 1.3, the planner and approval answer null. */
  const t = { id: 't_s5', driver_id: 'd_s5', capacity_evidence: 'UNKNOWN', capacity_juniors: 0, observed_lower_je: 1.3 };
  eq('the raw number and the planning answer differ for this truck', [capacityOf(t), planningCapacityOf(t)], [1.3, null]);

  const { committedPlan, repairSignals } = await import('../../functions/_lib/committed-plan.mjs');
  const { raw, db } = freshDb();
  const DATE = '2031-06-07', ts = '2031-06-01T12:00:00.000Z';
  ins(raw, 'standards_revisions', { id: 'std_s5', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 } }), dump_discount_bp: 250, driver_hourly_cents: 1600 });
  ins(raw, 'drivers', { id: 'd_s5', display_name: 'ZZ Sable Wren', active: 1, training_status: 'READY', driver_tier: 1,
    role: 'DRIVER', created_at: ts, updated_at: ts });
  ins(raw, 'trucks', { id: 't_s5', driver_id: 'd_s5', name: 't_s5', active: 1, capacity_evidence: 'UNKNOWN', capacity_juniors: 0,
    observed_lower_je: 1.3, created_at: ts, updated_at: ts });
  ins(raw, 'orders', { id: 'o_s5', canonical_key: 'ks5', customer_name: 'ZZ Customer S5', phone: '(555) 010-0155',
    address: '155 Fixture Rd', package: 'JUNIOR', service: 'STACKED', order_status: 'ASSIGNED', requested_date: DATE,
    time_window: '8:00am-6:00pm', amount_due_cents: 29500, created_at: ts, updated_at: ts });
  ins(raw, 'routes', { id: 'r_s5', route_date: DATE, driver_id: 'd_s5', status: 'APPROVED', version: 1,
    approved_truck_id: 't_s5', approved_capacity_je: 1.3, created_at: ts, updated_at: ts });
  ins(raw, 'route_stops', { id: 'r_s5_s0', route_id: 'r_s5', order_id: 'o_s5', stop_sequence: 1, load_index: 1, load_je: 1.0,
    planned_arrival_min: 480, planned_departure_min: 535, status: 'PENDING',
    operational_snapshot_json: JSON.stringify({ name: 'ZZ Customer S5' }), created_at: ts, updated_at: ts });
  ins(raw, 'driver_availability', { id: 'av_s5', driver_id: 'd_s5', delivery_date: DATE, response: 'YES',
    requested_start: '07:00', estimated_end: '17:00', end_is_hard: 0, created_at: ts, updated_at: ts });
  const sig = await repairSignals(db, DATE, await committedPlan(db, DATE));
  ok('a sent day on that truck reads TRUCK_NOT_PLANNABLE, the same answer approval gives, not a 1.3 truck',
    sig.reasons.some((r) => r.kind === 'TRUCK_NOT_PLANNABLE' && r.driver_id === 'd_s5'), sig.reasons);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
