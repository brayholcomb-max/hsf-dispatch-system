/* A TRUCK SAVE THAT DOES NOT MENTION CAPACITY KEEPS WHAT IS KNOWN (5.0H.81E)
 *
 * On 2026-09-11 a driver saved his truck profile from the phone (make, model,
 * bed) and the save wrote capacity_evidence UNKNOWN, wiping what was recorded.
 * The Operator's truck sheet no longer asks anyone to guess a capacity, so it
 * omits the field too. Only a caller that names capacity_evidence may change it.
 *
 * Pure: writeProfileStatements against a recording fake database.
 */
import { writeProfileStatements } from '../../functions/_lib/trucks.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* Records every statement; the truck write is the first one. */
function fakeDb() {
  const calls = [];
  return { calls, prepare(sql) { const st = { sql, args: [], bind(...a) { st.args = a; calls.push(st); return st; }, run() {} }; return st; } };
}
/* Column -> value for an UPDATE trucks SET a = ?, b = ?, … statement. */
function written(db) {
  const st = db.calls.find((c) => /UPDATE trucks SET|INSERT INTO trucks/.test(c.sql));
  if (!st) return null;
  if (/UPDATE/.test(st.sql)) {
    const cols = st.sql.slice(st.sql.indexOf('SET') + 3, st.sql.indexOf(', name = ?')).split(',').map((s) => s.replace('= ?', '').trim());
    return Object.fromEntries(cols.map((c, i) => [c, st.args[i]]));
  }
  /* `active` is the literal 1 in VALUES, not a bound value. */
  const cols = st.sql.slice(st.sql.indexOf('(') + 1, st.sql.indexOf(')')).split(',')
    .map((s) => s.trim()).filter((c) => c !== 'active');
  return Object.fromEntries(cols.map((c, i) => [c, st.args[i]]));
}
const who = { actorType: 'OPERATOR', actorId: 'test' };
const OBSERVED = { id: 'trk_1', name: 'Truck', capacity_evidence: 'OBSERVED', capacity_juniors: 2.4,
  evidence_note: 'Carried two Juniors and a Sophomore, stacked.' };

console.log('\n== a profile save with no capacity field ==');
{
  const db = fakeDb();
  writeProfileStatements(db, { driver_id: 'd1', make: 'Ford', model: 'F-150', bed_description: "6.5' bed" },
    { ...who, existing: OBSERVED });
  const w = written(db);
  eq('keeps the recorded evidence', w && w.capacity_evidence, 'OBSERVED');
  eq('  and the recorded number', w && w.capacity_juniors, 2.4);
  eq('  and the note that explains it', w && w.evidence_note, OBSERVED.evidence_note);
  eq('  while the profile fields it did name are written', w && w.make, 'Ford');
}

console.log('\n== a save that names capacity still changes it ==');
{
  const db = fakeDb();
  writeProfileStatements(db, { driver_id: 'd1', capacity_evidence: 'UNKNOWN' }, { ...who, existing: OBSERVED });
  const w = written(db);
  eq('an explicit UNKNOWN is honoured', w && w.capacity_evidence, 'UNKNOWN');
  eq('  and stores no number', w && w.capacity_juniors, 0);
}

console.log('\n== a new truck with no capacity field ==');
{
  const db = fakeDb();
  writeProfileStatements(db, { driver_id: 'd1', make: 'Nissan' }, { ...who, existing: null });
  const w = written(db);
  eq('starts UNKNOWN, as before', w && w.capacity_evidence, 'UNKNOWN');
}

console.log('\n== measuring the bed of an unknown truck ==');
{
  const db = fakeDb();
  writeProfileStatements(db, { driver_id: 'd1', bed_length_in: 78.9, bed_width_in: 62.5, side_height_in: 20.8 },
    { ...who, existing: { id: 'trk_2', name: 'Truck', capacity_evidence: 'UNKNOWN', capacity_juniors: 0 } });
  const w = written(db);
  eq('becomes a model estimate', w && w.capacity_evidence, 'MODEL_ESTIMATE');
  ok('  with a planning number', w && Number(w.model_planning_je) > 1, w && w.model_planning_je);
}
{
  const db = fakeDb();
  writeProfileStatements(db, { driver_id: 'd1', bed_length_in: 78.9, bed_width_in: 62.5, side_height_in: 20.8 },
    { ...who, existing: OBSERVED });
  const w = written(db);
  eq('but never overrules recorded evidence', w && w.capacity_evidence, 'OBSERVED');
}

console.log('\n== a model number cannot outlive the bed it came from ==');
{
  const db = fakeDb();
  const modelled = { id: 'trk_3', name: 'Truck', capacity_evidence: 'MODEL_ESTIMATE', capacity_juniors: 0,
    model_planning_je: 2.65, bed_length_in: 96, bed_width_in: 60, side_height_in: 20 };
  writeProfileStatements(db, { driver_id: 'd1', capacity_evidence: 'UNKNOWN' }, { ...who, existing: modelled });
  const w = written(db);
  eq('saved without its bed, it is UNKNOWN', w && w.capacity_evidence, 'UNKNOWN');
  eq('  and the stale planning number is cleared', w && w.model_planning_je, null);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
