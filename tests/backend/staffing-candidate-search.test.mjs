/* ST1 — THE BOUNDED CANDIDATE SEARCH FINDS THE ONE WHO CAN TAKE IT (OS1 B4, test matrix H5).
 *
 * The old engine solved the top four by preferred / answer / truck / phone / past routes and never
 * asked who could absorb the work nobody has. On 9/26 the answer (a 2.45 truck) ranked fifth and was
 * never solved. Now: a zero-solve screen drops only the provably impossible (with a reason), residual
 * solves rank by what each person can actually take, full solves go to the best few, and the whole
 * thing is counted against STAFFING_SOLVE_BUDGET and recorded in the stored answer.
 *
 * Memory tier: real schema, real planner, synthetic roads.
 *
 *   node tests/backend/staffing-candidate-search.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { staffingDecision, STAFFING_SOLVE_BUDGET, RESIDUAL_MAX, MAX_CANDIDATES } from '../../functions/_lib/staffing-decision.mjs';
import { storedDecision } from '../../functions/_lib/staffing-refresh.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const DATE = '2031-05-17';
const ENV = { HSF_TEST_CONTROLS: '1' };
const ts = '2031-05-01T12:00:00.000Z';
const WIN = process.env.CS_WIN || '10:00am-12:30pm';

function day({ irrelevant = 0, moreSmall = 0, withWren = false } = {}) {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_cs', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  let seq = 0;
  const driver = (name, je, { preferred = 1 } = {}) => {
    const id = 'drv_cs' + String(++seq).padStart(3, '0');
    ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, preferred_group: preferred,
      role: 'DRIVER', created_at: ts, updated_at: ts });
    ins(raw, 'trucks', { id: 'trk_cs' + seq, driver_id: id, name: name + ' truck', active: 1, capacity_evidence: 'MODEL_ESTIMATE',
      capacity_juniors: 0, model_planning_je: je, make: 'Ford', model: 'F-150', created_at: ts, updated_at: ts });
    return id;
  };
  const avail = (id, f) => ins(raw, 'driver_availability', { id: 'av_' + id, driver_id: id, delivery_date: DATE, end_is_hard: 0,
    created_at: ts, updated_at: ts, ...f });
  const lowell = driver('Lowell Pike', 1.9);
  avail(lowell, { response: 'YES', requested_start: '08:00', estimated_end: '12:40', end_is_hard: 1, end_basis: 'STATED' });
  for (let i = 0; i < 3; i++) {
    const id = 'ord_cs' + i;
    ins(raw, 'orders', { id, canonical_key: 'kcs' + i, customer_name: 'Customer ' + i, phone: '(555) 010-01' + (30 + i),
      address: (100 + i * 7) + ' Fixture Rd, Ball Ground, GA', package: 'JUNIOR', service: 'STACKED', order_status: 'ACKNOWLEDGED',
      requested_date: DATE, time_window: WIN, time_commitment: WIN, amount_due_cents: 29500,
      created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
    ins(raw, 'order_items', { id: 'oi_cs' + i, order_id: id, seq: 1, package: 'JUNIOR', quantity: 1, created_at: ts, updated_at: ts });
  }
  /* Ten first-wave people ranked ahead of Quill by every fact the old rank read. */
  const small = [];
  for (let i = 0; i < 8 + moreSmall; i++) small.push(driver('Small Truck ' + String(i).padStart(2, '0'), 1.1));
  const colby = driver('Colby Late', 3.0);
  avail(colby, { response: 'MAYBE', soft_level: 'AVAILABLE', requested_start: '19:00', estimated_end: '20:00', end_basis: 'STATED' });
  const tiny = driver('Tiny Bed', 0.8);
  for (let i = 0; i < irrelevant; i++) driver('Irrelevant ' + String(i).padStart(2, '0'), 0.8);
  let wren = null;
  if (withWren) {
    wren = driver('Wren Holden', 1.1, { preferred: 0 });
    avail(wren, { response: 'MAYBE', soft_level: 'AVAILABLE', requested_start: '08:00', estimated_end: '17:00', end_basis: 'STATED' });
  }
  /* The one who can take both left-over Juniors in one trip: not first wave, never asked, ranked last. */
  const quill = driver('Quill Arbor', 2.45, { preferred: 0 });
  return { raw, db, lowell, quill, colby, tiny, wren, small };
}

console.log('\n== H5: the only person who can take the extra work is found, wherever the old rank put him ==');
const A = day();
const d = await staffingDecision(A.db, ENV, DATE, { syntheticRoad: true });
eq('the crew leaves deliveries over: REQUIRED 1', [d.state, d.required_more], ['REQUIRED', 1]);
ok('the old rank would never have solved Quill (he is past the top ' + MAX_CANDIDATES + ')',
  (d.bench || []).findIndex((b) => b.driver_id === A.quill) === -1 || (d.bench || []).findIndex((b) => b.driver_id === A.quill) >= MAX_CANDIDATES,
  d.bench.map((b) => b.name));
eq('Quill is the one to ask', d.ask[0] && d.ask[0].name, 'Quill Arbor');
ok('  he was solved in full', d.evidence.full_solved.includes(A.quill), d.evidence);
ok('Colby (19:00–20:00) is dropped before any solve, with the reason', d.evidence.pruned.some((p) => p.driver_id === A.colby &&
  p.reason === 'CANNOT_REACH_ANY' && /No trip inside his hours/.test(p.says)), d.evidence.pruned);
ok('the 0.8 truck is dropped as too small, with the reason', d.evidence.pruned.some((p) => p.driver_id === A.tiny && p.reason === 'TRUCK_TOO_SMALL'),
  d.evidence.pruned);
ok('the search stayed inside the budget (' + STAFFING_SOLVE_BUDGET + ' units)', d.budget.units_used <= STAFFING_SOLVE_BUDGET, d.budget);
ok('  and says how many solves it ran', Number.isInteger(d.budget.solves_run) && d.budget.solves_run === d.solves && d.solves >= 3, d.budget);
ok('everyone not solved in full is named, with why', d.evidence.not_solved.length === d.not_considered &&
  d.evidence.not_solved.every((x) => x.name && x.why), d.evidence.not_solved);
const stored = storedDecision({ ...d, date: DATE });
ok('the evidence and the budget are kept with the stored answer', stored.budget && stored.budget.units_used === d.budget.units_used &&
  stored.evidence && stored.evidence.full_solved.includes(A.quill), stored.budget);

console.log('\n== twenty irrelevant drivers change nothing ==');
const B = day({ irrelevant: 20 });
const d2 = await staffingDecision(B.db, ENV, DATE, { syntheticRoad: true });
eq('same answer, same person', [d2.state, d2.required_more, d2.ask[0] && d2.ask[0].name], [d.state, d.required_more, 'Quill Arbor']);
ok('  every one of them dropped with TRUCK_TOO_SMALL, no solve spent', d2.evidence.pruned.filter((p) => p.reason === 'TRUCK_TOO_SMALL').length >= 21 &&
  d2.budget.units_used <= STAFFING_SOLVE_BUDGET, { pruned: d2.evidence.pruned.length, budget: d2.budget });

console.log('\n== everyone who gave hours is tried, even past ' + RESIDUAL_MAX + ' ==');
const C = day({ moreSmall: 14, withWren: true });
const d3 = await staffingDecision(C.db, ENV, DATE, { syntheticRoad: true });
ok('Wren (a MAYBE with hours, ranked after 22 others) got a residual solve', d3.evidence.residual_solved.includes(C.wren),
  { residual: d3.evidence.residual_solved.length });
ok('  while people who gave no hours stop at ' + RESIDUAL_MAX, d3.evidence.residual_solved.filter((id) => id !== C.wren).length <= RESIDUAL_MAX,
  d3.evidence.residual_solved.length);
eq('  and the answer is still Quill', d3.ask[0] && d3.ask[0].name, 'Quill Arbor');
ok('  inside the budget', d3.budget.units_used <= STAFFING_SOLVE_BUDGET, d3.budget);

console.log('\n== deterministic ==');
const runs = [];
for (let i = 0; i < 3; i++) {
  const r = await staffingDecision(A.db, ENV, DATE, { syntheticRoad: true });
  runs.push(JSON.stringify([r.state, r.required_more, r.ask.map((a) => a.driver_id), r.evidence, r.budget]));
}
ok('three runs, one answer and one search record', runs.every((x) => x === runs[0]));

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
