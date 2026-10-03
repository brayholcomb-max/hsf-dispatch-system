/* ST1 — ONE STAFFING ANSWER (OS1 B2, test matrix D1 + S1).
 *
 * "Who can take it?" used to have three answers: the staffing engine, the preflight's own plan (which
 * said NEEDS_A_DRIVER from a bare YES count and sent Lyle to a contingency engine with its own top-4),
 * and that contingency engine. Now only staffingDecision() answers it; the answer is stored; and the
 * TODAY card, Bray's outreach card, the Saturday preflight and the contingency screen READ it. The
 * preflight checks its own plan against it and flags a disagreement instead of answering differently.
 *
 * Memory tier: the real schema, the real refresh, the real preflight and contingency functions.
 *
 *   node tests/backend/staffing-one-truth.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { refreshStaffing, storedStaffing } from '../../functions/_lib/staffing-refresh.mjs';
import { planDay } from '../../functions/_lib/day-inputs.mjs';
import { preflightFrom, staffingCheck } from '../../functions/_lib/saturday-preflight.mjs';
import { contingenciesFor } from '../../functions/_lib/contingency.mjs';
import { outreachView } from '../../functions/_lib/outreach.mjs';
import { staffingWords } from '../../functions/_lib/staffing-decision.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const DATE = '2031-05-17';
const TODAY = '2031-05-12';
const ENV = { HSF_TEST_CONTROLS: '1' };
const ts = '2031-05-01T12:00:00.000Z';
const { raw, db } = freshDb();
ins(raw, 'standards_revisions', { id: 'std_ot', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
  packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
  dump_discount_bp: 250, driver_hourly_cents: 1600 });
let seq = 0;
function driver(name, { preferred = 1, je = 3.0 } = {}) {
  const id = 'drv_ot' + (++seq);
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, preferred_group: preferred,
    role: 'DRIVER', created_at: ts, updated_at: ts });
  ins(raw, 'trucks', { id: 'trk_ot' + seq, driver_id: id, name: name + ' truck', active: 1, capacity_evidence: 'MODEL_ESTIMATE',
    capacity_juniors: 0, model_planning_je: je, make: 'Ford', model: 'F-150', created_at: ts, updated_at: ts });
  return id;
}
function yes(id) {
  raw.prepare(`DELETE FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`).run(id, DATE);
  ins(raw, 'driver_availability', { id: 'av_ot' + (++seq), driver_id: id, delivery_date: DATE, response: 'YES',
    requested_start: '08:00', estimated_end: '17:00', end_is_hard: 0, created_at: ts, updated_at: ts });
}
function order(window) {
  const id = 'ord_ot' + (++seq);
  ins(raw, 'orders', { id, canonical_key: 'kot' + seq, customer_name: 'ZZ Customer ' + seq, phone: '(555) 010-01' + String(10 + seq),
    address: (100 + seq * 7) + ' Fixture Rd, Ball Ground, GA', package: 'JUNIOR', service: 'STACKED', order_status: 'ACKNOWLEDGED',
    requested_date: DATE, time_window: window, time_commitment: window, amount_due_cents: 29500,
    created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  ins(raw, 'order_items', { id: 'oi_ot' + seq, order_id: id, seq: 1, package: 'JUNIOR', quantity: 1, created_at: ts, updated_at: ts });
  return id;
}

const arlo = driver('ZZ Arlo Quill');
const bree = driver('ZZ Bree Stone');
driver('ZZ Cyrus Vale');
driver('ZZ Dell Arbor', { preferred: 0 });
yes(arlo);
const o1 = order('10:00am-11:00am'), o2 = order('10:00am-11:00am');
order('8:00am-6:00pm');

const refresh = () => refreshStaffing(db, ENV, { today: TODAY, throttle: false, include: [DATE] });
const preflightNow = async (staffing) => {
  const pd = await planDay(db, ENV, DATE, {});
  const rows = raw.prepare(`SELECT * FROM driver_availability WHERE delivery_date = ?`).all(DATE);
  return { pf: preflightFrom({ date: DATE, orders: 3, sales: 3, makeGoods: 0,
    availableDrivers: rows.filter((r) => r.response === 'YES').length, plan: pd.plan, routes: 0, approvedRoutes: 0,
    availabilityRows: rows, staffing }), plan: pd.plan };
};

console.log('\n== D1: one day, one answer, four readers ==');
await refresh();
let S = await storedStaffing(db, DATE);
ok('the answer is stored and fresh', S.decision && S.fresh, { fresh: S.fresh, state: S.decision && S.decision.state });
eq('the confirmed crew cannot keep two 10–11 promises: REQUIRED 1', [S.decision.state, S.decision.required_more], ['REQUIRED', 1]);
ok('  and the deliveries left over are stored with it', Array.isArray(S.decision.uncovered) && S.decision.uncovered.length === 1 &&
  [o1, o2].includes(S.decision.uncovered[0]), S.decision.uncovered);

const card = raw.prepare(`SELECT summary FROM operator_obligations WHERE type = 'DAY_STAFFING' AND entity_id = ? AND completed_at IS NULL`).get(DATE);
ok('(a) TODAY card: its headline is the stored words', card && card.summary.startsWith(S.decision.words.headline + ' — '), card);
eq('    and the stored words are a pure function of the stored answer', staffingWords(S.decision).headline, S.decision.words.headline);

let { pf, plan } = await preflightNow(S);
eq('(b) preflight: NEEDS_A_DRIVER because the stored answer is REQUIRED', pf.state, 'NEEDS_A_DRIVER');
eq('    its staffing line is the stored answer, not a YES count', [pf.staffing.state, pf.staffing.required_more, pf.staffing.headline],
  [S.decision.state, S.decision.required_more, S.decision.words.headline]);
eq('(c) its one action asks the first person the answer names', [pf.primary_action.act, pf.primary_action.id],
  ['outreach-open', S.decision.ask[0].driver_id]);
eq('    and the plan it checked left the same delivery over (no disagreement)', staffingCheck(S, plan, DATE).diverged, false);

const view = await outreachView(db, DATE, { today: TODAY });
ok('    Bray’s outreach card offers work to the same person', view.candidates.some((c) => c.driver_id === S.decision.ask[0].driver_id &&
  c.outreach_type === 'WORK_OFFER'), view.candidates.map((c) => [c.name, c.outreach_type]));

const cont = await contingenciesFor(db, ENV, DATE, { staffing: S });
const adds = cont.scenarios.filter((x) => x.kind === 'ADD_DRIVER').map((x) => x.driver_id);
eq('(d) contingency: who could take it comes from the stored answer', cont.candidates_from, 'STAFFING_ANSWER');
ok('    every person it solves for is one the answer named', adds.length >= 1 && adds.every((id) => S.decision.ask.some((a) => a.driver_id === id)),
  { adds, ask: S.decision.ask.map((a) => a.driver_id) });
const fallback = await contingenciesFor(db, ENV, DATE, {});
eq('    without an answer it says it is using the fallback ranking', fallback.candidates_from, 'FALLBACK_RANKING');

console.log('\n== S1: a new YES arrives, nothing has refreshed yet ==');
yes(bree);
S = await storedStaffing(db, DATE);
eq('the stored answer is known to be out of date', S.fresh, false);
({ pf } = await preflightNow(S));
ok('the preflight does not present the old REQUIRED as current', pf.state !== 'NEEDS_A_DRIVER' && pf.staffing.updating === true,
  { state: pf.state, staffing: pf.staffing });
await refresh();
S = await storedStaffing(db, DATE);
eq('after one refresh: ENOUGH, fresh', [S.decision.state, S.fresh], ['ENOUGH', true]);
({ pf } = await preflightNow(S));
ok('  and the preflight agrees: no driver needed, nothing left over', pf.state !== 'NEEDS_A_DRIVER' &&
  !(pf.blockers || []).some((b) => b.code === 'UNASSIGNED'), { state: pf.state, blockers: pf.blockers });
eq('  the TODAY staffing card closed itself', raw.prepare(`SELECT COUNT(*) n FROM operator_obligations WHERE type = 'DAY_STAFFING' AND entity_id = ? AND completed_at IS NULL`).get(DATE).n, 0);

console.log('\n== a disagreement is flagged, never answered a second way ==');
{
  const fake = { fresh: true, decision: { state: 'ENOUGH', words: { headline: 'STAFFING READY' }, ask: [],
    base: { estimated_trucks: 0 }, uncovered: [] } };
  const chk = staffingCheck(fake, { unassigned: [{ order_id: o1 }] }, DATE);
  eq('stored ENOUGH but this plan leaves one over: DIVERGED', [chk.diverged, chk.why], [true, 'PLAN_LEFT_DELIVERIES_STAFFING_DID_NOT']);
  const pf2 = preflightFrom({ date: DATE, orders: 3, sales: 3, availableDrivers: 1,
    plan: { assignments: [{ driver_id: arlo, driver_name: 'ZZ Arlo Quill', stops: [], finishes: '11:00 AM', starts_at_barn: '8:00 AM', paid_minutes: 200 }],
      unassigned: [{ order_id: o1 }], violations: [] }, routes: 0, approvedRoutes: 0, availabilityRows: [], staffing: fake });
  ok('  and the preflight says so in a warning', (pf2.warnings || []).some((w) => w.code === 'STAFFING_TRUTH_DIVERGED'), pf2.warnings);
  const est = staffingCheck({ ...fake, decision: { ...fake.decision, base: { estimated_trucks: 1 } } }, { unassigned: [{ order_id: o1 }] }, DATE);
  eq('  but not when the staffing answer planned an estimated truck (not comparable)', est.diverged, false);
}

console.log('\n== OS1 review S2: the preflight treats KEEP_OR_RELEASE as the decision it is ==');
{
  const kor = { fresh: true, decision: { state: 'REQUIRED', mode: 'KEEP_OR_RELEASE', confirmed: 1, required_more: 1,
    words: { headline: 'DECIDE: KEEP ARLO?', detail: '1 confirmed · Bree instead of Arlo would keep every promise.' },
    decision_needed: { kind: 'KEEP_OR_RELEASE', why: 'KEEP_NOT_FEASIBLE', keep: [arlo], keep_names: ['Arlo Quill'] },
    swap: { in_n: 1, out_n: 1 }, ask: [{ driver_id: bree, name: 'ZZ Bree Holt' }], base: { estimated_trucks: 0 }, uncovered: [o1] } };
  const chk = staffingCheck(kor, { unassigned: [{ order_id: o1 }] }, DATE);
  eq('staffingCheck knows it is a keep-or-release answer, and its action is DECIDE', [chk.keep_or_release, chk.ask_action && chk.ask_action.label,
    chk.ask_action && chk.ask_action.act], [true, 'DECIDE', 'outreach-open']);
  const pf3 = preflightFrom({ date: DATE, orders: 3, sales: 3, availableDrivers: 1,
    plan: { assignments: [{ driver_id: arlo, driver_name: 'ZZ Arlo Quill', stops: [], finishes: '11:00 AM', starts_at_barn: '8:00 AM', paid_minutes: 200 }],
      unassigned: [{ order_id: o1 }], violations: [] }, routes: 0, approvedRoutes: 0, availabilityRows: [], staffing: kor });
  ok('the preflight never calls it "one more driver"', !/one more driver/i.test(JSON.stringify(pf3.headline || pf3)), pf3.headline);
  ok('  it says a keep-or-release decision is needed', /keep a confirmed driver, or ask a different one instead/.test(pf3.headline || ''), pf3.headline);
  eq('  with DECIDE as the one action', pf3.primary_action && pf3.primary_action.label, 'DECIDE');
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
