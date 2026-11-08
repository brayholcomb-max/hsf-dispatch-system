/* ST1 — ACCEPTED HOURS BIND THE PLANNER (OS1 B1, test matrix H1 + H2 planner half).
 *
 * The 9/26 field case: Conrad agreed to about 7:30–12:15, the end was stored as an estimate, an estimate
 * costs $3 an hour to overrun, and the plan kept him until 4:21 PM while Lowell was dropped. The owner's
 * rule (2026-09-27):
 *
 *   - an exact bound a person gave — the "must be done by" tick, or an end the driver or Bray ENTERED
 *     (end_basis STATED) — is hard with NO grace;
 *   - an ACCEPTED route-derived offer ("about 7:30 to 12:15") is hard with the one operational
 *     tolerance, ACCEPTED_OFFER_TOLERANCE_MIN, and nothing else gets it;
 *   - with no stated end the soft default stays (a planner's estimate is never a deadline);
 *   - accepting an offer never rewrites the driver's own hours;
 *   - an odd hour is kept as entered and flagged, never cleared.
 *
 * When the work does not fit the hours the plan leaves it UNASSIGNED and staffing says REQUIRED with a
 * named ask — never a silent overrun, never ENOUGH.
 *
 * Memory tier: real schema, the real planner, synthetic roads.
 *
 *   node tests/backend/accepted-hours-bind.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { dayWorld } from '../../functions/_lib/day-inputs.mjs';
import { buildOptInput } from '../../functions/_lib/optimizer/adapter.mjs';
import { effectiveWindow, ACCEPTED_OFFER_TOLERANCE_MIN } from '../../functions/_lib/effective-window.mjs';
import { staffingDecision } from '../../functions/_lib/staffing-decision.mjs';
import { recordOutreach } from '../../functions/_lib/outreach.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const DATE = '2031-05-17';
const TODAY = '2031-05-12';
const ENV = { HSF_TEST_CONTROLS: '1' };
const ts = '2031-05-01T12:00:00.000Z';
const HM = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t); return Number(m[1]) * 60 + Number(m[2]); };
const clock = (t) => { const m = /^(\d+):(\d+) (AM|PM)$/.exec(t || ''); return m ? (Number(m[1]) % 12 + (m[3] === 'PM' ? 12 : 0)) * 60 + Number(m[2]) : null; };

let seq = 0;
function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_ah', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  return { raw, db };
}
function driver(raw, name, je) {
  const id = 'drv_ah' + (++seq);
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, preferred_group: 1,
    role: 'DRIVER', created_at: ts, updated_at: ts });
  ins(raw, 'trucks', { id: 'trk_ah' + seq, driver_id: id, name: name + ' truck', active: 1, capacity_evidence: 'MODEL_ESTIMATE',
    capacity_juniors: 0, model_planning_je: je, make: 'Ford', model: 'F-150', created_at: ts, updated_at: ts });
  return id;
}
function avail(raw, driverId, f) {
  raw.prepare(`DELETE FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`).run(driverId, DATE);
  ins(raw, 'driver_availability', { id: 'av_ah' + (++seq), driver_id: driverId, delivery_date: DATE, response: 'YES',
    end_is_hard: 0, created_at: ts, updated_at: ts, ...f });
}
function offer(raw, driverId, start, end, state = 'ANSWERED') {
  const id = 'dox_ah' + (++seq);
  ins(raw, 'driver_outreach', { id, driver_id: driverId, delivery_date: DATE, kind: 'WORK_OFFER', state,
    window_start: start, window_end: end, paid_minutes: 300, pay_cents: 8000, deliveries: 3, reloads: 0,
    reason: 'REQUIRED', answer: state === 'ANSWERED' ? 'YES' : null, created_by: 'test', created_at: ts,
    answered_at: state === 'ANSWERED' ? ts : null });
  return id;
}
function juniors(raw, n) {
  for (let i = 0; i < n; i++) {
    const id = 'ord_ah' + (++seq);
    ins(raw, 'orders', { id, canonical_key: 'kah' + seq, customer_name: 'ZZ Customer ' + seq, phone: '(555) 010-01' + String(10 + (seq % 80)),
      address: (100 + seq * 7) + ' Fixture Rd, Ball Ground, GA', package: 'JUNIOR', service: 'STACKED', order_status: 'ACKNOWLEDGED',
      requested_date: DATE, time_window: '8:00am-6:00pm', time_commitment: '8:00am-6:00pm', amount_due_cents: 29500,
      created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
    ins(raw, 'order_items', { id: 'oi_ah' + seq, order_id: id, seq: 1, package: 'JUNIOR', quantity: 1, created_at: ts, updated_at: ts });
    /* no-idle-1: the website's all-day 8-6 is FLEXIBLE by default (an hour either side, as an ask). This suite is about
       driver hours, so its customers have said 8-6 is HARD (recorded asks), and the day is as tight as it was. */
    ins(raw, 'order_time_windows', { id: 'otw_ah' + seq, order_id: id, kind: 'ASKED', window_text: '8:00am-6:00pm', firmness: 'HARD',
      source: 'CALL', recorded_at: ts, created_at: ts });
  }
}
const planOf = async (db) => { const w = await dayWorld(db, ENV, DATE, { syntheticRoad: true }); return w.planWith(w.inputs.planDrivers, w.inputs.availability); };
const lastMin = (a) => Math.max(clock(a.finishes) || 0, ...(a.stops || []).map((s) => s.planned_departure_min || 0));

console.log('\n== the rule, as a pure function ==');
{
  eq('the one tolerance is 15 minutes, in one named constant', ACCEPTED_OFFER_TOLERANCE_MIN, 15);
  const acc = effectiveWindow({ requested_start: '06:00', estimated_end: null, commit_offer_id: 'x' }, { window_start: '07:30', window_end: '12:15' });
  eq('an accepted 7:30–12:15: from 7:30, hard until 12:30 (the offer tolerance)', [acc.start, acc.end, acc.end_is_hard, acc.basis, acc.tolerance_min], ['07:30', '12:30', true, 'ACCEPTED_OFFER', 15]);
  const tick = effectiveWindow({ requested_start: '06:00', estimated_end: '12:00', end_is_hard: 1, commit_offer_id: 'x' }, { window_start: '07:00', window_end: '13:00' });
  eq('own hard 12:00 inside an offer to 13:00: 12:00, no grace', [tick.end, tick.basis, tick.tolerance_min], ['12:00', 'DRIVER_HARD', 0]);
  const tick2 = effectiveWindow({ requested_start: '06:00', estimated_end: '12:40', end_is_hard: 1 });
  eq('a hard tick alone: exactly 12:40', [tick2.end, tick2.end_is_hard, tick2.tolerance_min], ['12:40', true, 0]);
  const st = effectiveWindow({ requested_start: '07:30', estimated_end: '12:15', end_basis: 'STATED' });
  eq('an end a person entered is an exact bound: 12:15, no grace', [st.end, st.end_is_hard, st.basis, st.tolerance_min], ['12:15', true, 'DRIVER_HARD', 0]);
  const both = effectiveWindow({ requested_start: '07:30', estimated_end: '12:15', end_basis: 'STATED', commit_offer_id: 'x' }, { window_start: '07:30', window_end: '12:15' });
  eq('he stated 12:15 and accepted an offer to 12:15: his exact 12:15 wins, no tolerance', [both.end, both.basis, both.tolerance_min], ['12:15', 'DRIVER_HARD', 0]);
  eq('the five things stay apart: his availability, and the work he accepted',
    [acc.availability.kind, acc.accepted_work, st.availability.kind, st.accepted_work], ['SOFT', { start: '07:30', end: '12:15' }, 'HARD', null]);
  const soft = effectiveWindow({ requested_start: '08:00', estimated_end: '15:00' });
  eq('the round template (no basis): an estimate, soft', [soft.end, soft.end_is_hard, soft.basis], ['15:00', false, 'DRIVER_SOFT']);
  const none = effectiveWindow({ response: 'YES' });
  eq('a YES with no hours: nothing stated, the assumed day applies', [none.start, none.end, none.end_is_hard, none.basis], [null, null, false, 'ASSUMED']);
  const later = effectiveWindow({ requested_start: '09:00', estimated_end: '11:00', end_basis: 'STATED', commit_offer_id: 'x' }, { window_start: '07:30', window_end: '13:00' });
  eq('he later narrowed his hours: his start and his exact end win', [later.start, later.end], ['09:00', '11:00']);
  const odd = effectiveWindow({ requested_start: '01:28', estimated_end: '12:40', end_is_hard: 1 });
  eq('01:28 is kept as entered and flagged', [odd.start, odd.availability.start, odd.flags], ['01:28', '01:28', ['ODD_START']]);
}

console.log('\n== the planner input: one reader, soft stays soft ==');
{
  const drv = [{ id: 'd1', display_name: 'ZZ One' }, { id: 'd2', display_name: 'ZZ Two' }, { id: 'd3', display_name: 'ZZ Three' }];
  const trucks = drv.map((d, i) => ({ id: 't' + i, driver_id: d.id, name: 'T', capacity_evidence: 'MODEL_ESTIMATE', capacity_juniors: 0, model_planning_je: 2, active: 1 }));
  const input = buildOptInput({ orders: [], drivers: drv, trucks, standards: null, availability: [
    { driver_id: 'd1', response: 'YES' },
    { driver_id: 'd2', response: 'YES', requested_start: '07:30', estimated_end: '12:15' },
    { driver_id: 'd3', response: 'YES', requested_start: '07:30', estimated_end: '12:15', commit_offer_id: 'o', accepted_start: '07:30', accepted_end: '12:15' }] });
  const by = Object.fromEntries(input.drivers.map((d) => [d.driverId, [d.availableStart, d.availableEnd, d.availableEndIsHard]]));
  eq('no hours: 08:00–17:00 soft, as before', by.d1, [480, 1020, false]);
  eq('an estimate nobody entered as a limit: soft, as before', by.d2, [450, 735, false]);
  eq('an accepted offer: hard at 12:15 + 15', by.d3, [450, 750, true]);
}

console.log('\n== H1: Conrad accepted 7:30–12:15; Lowell must be done by 12:40; five Juniors ==');
let H = null;
{
  const { raw, db } = world();
  const lowell = driver(raw, 'ZZ Lowell Pike', 1.9);
  const conrad = driver(raw, 'ZZ Conrad Vale', 2.45);
  const quill = driver(raw, 'ZZ Quill Arbor', 3.0);          // never asked: the person staffing should name
  juniors(raw, 5);
  avail(raw, lowell, { requested_start: '06:00', estimated_end: '12:40', end_is_hard: 1, end_basis: 'STATED' });
  /* Control first: the same day with Conrad's 12:15 only an estimate — today's behaviour, unchanged. */
  avail(raw, conrad, { requested_start: '07:30', estimated_end: '12:15' });
  const soft = await planOf(db);
  const softC = soft.assignments.find((a) => a.driver_id === conrad);
  ok('control: an unagreed estimate is still costed, not refused (he runs past 12:30)', softC && lastMin(softC) > 750,
    softC && softC.finishes);

  const offerId = offer(raw, conrad, '07:30', '12:15');
  raw.prepare(`UPDATE driver_availability SET commit_offer_id = ? WHERE driver_id = ?`).run(offerId, conrad);
  const plan = await planOf(db);
  const c = plan.assignments.find((a) => a.driver_id === conrad);
  const l = plan.assignments.find((a) => a.driver_id === lowell);
  ok('Conrad (accepted): every stop and the day end by 12:15 + ' + ACCEPTED_OFFER_TOLERANCE_MIN, !c || lastMin(c) <= HM('12:15') + ACCEPTED_OFFER_TOLERANCE_MIN,
    c && { finishes: c.finishes, deps: c.stops.map((s) => s.planned_departure_min) });
  ok('  and he never starts before 7:30', !c || (c.stops || []).every((s) => s.planned_arrival_min >= HM('07:30')), c && c.starts_at_barn);
  ok('Lowell (hard tick): done by 12:40 exactly, no grace', !l || lastMin(l) <= HM('12:40'), l && l.finishes);
  ok('the work that does not fit is left UNASSIGNED, not squeezed into their afternoons', plan.unassigned.length > 0, plan.unassigned.length);
  eq('  the plan still keeps its own promises', plan.violations.length, 0);

  const d = await staffingDecision(db, ENV, DATE, { syntheticRoad: true });
  ok('staffing is REQUIRED, never ENOUGH', d.state === 'REQUIRED', { state: d.state, words: d.words });
  ok('  with at least one driver to find, never FIND 0', d.required_more === null || d.required_more >= 1, d.required_more);
  ok('  and a named ask', d.ask.length >= 1 && d.ask.every((a) => a.name), d.ask.map((a) => a.name));
  ok('  and the confirmed crew planned inside their hours', Object.entries(d.crew_work || {}).every(([id, w]) =>
    !w || clock(w.ends_at) <= (id === lowell ? HM('12:40') : HM('12:30'))), d.crew_work);
  H = { raw, db, lowell, conrad, quill, offerId };
}

console.log('\n== accepting an offer does not rewrite his own hours ==');
{
  const { raw, db } = world();
  const lowell = driver(raw, 'ZZ Lowell Pike', 1.9);
  const conrad = driver(raw, 'ZZ Conrad Vale', 2.45);
  juniors(raw, 2);
  avail(raw, lowell, { requested_start: '06:00', estimated_end: '12:40', end_is_hard: 1, end_basis: 'STATED' });
  avail(raw, conrad, { response: 'MAYBE', soft_level: 'AVAILABLE', requested_start: '06:30', estimated_end: '13:00', end_basis: 'STATED' });
  const oid = offer(raw, conrad, '07:30', '12:15', 'SENT');
  await recordOutreach(db, { date: DATE, driver_id: conrad, action: 'answer', kind: 'WORK_OFFER', answer: 'YES', said: 'yes', today: TODAY });
  const row = raw.prepare(`SELECT * FROM driver_availability WHERE driver_id = ?`).get(conrad);
  eq('YES, tied to the offer he accepted', [row.response, row.commit_offer_id], ['YES', oid]);
  eq('  his own 06:30–13:00 is still his own', [row.requested_start, row.estimated_end, row.end_basis], ['06:30', '13:00', 'STATED']);
  const w = await dayWorld(db, ENV, DATE, { syntheticRoad: true });
  const cRow = w.inputs.availability.find((a) => a.driver_id === conrad);
  const eff = effectiveWindow(cRow);
  eq('  the planner reads the accepted window: 7:30 to 12:30', [eff.start, eff.end, eff.basis], ['07:30', '12:30', 'ACCEPTED_OFFER']);

  /* Lowell never gave hours; the offer's terms are written so every screen has a shift to show. */
  raw.prepare(`DELETE FROM driver_availability WHERE driver_id = ?`).run(lowell);
  offer(raw, lowell, '09:00', '14:08', 'SENT');
  await recordOutreach(db, { date: DATE, driver_id: lowell, action: 'answer', kind: 'WORK_OFFER', answer: 'YES', said: 'yes', today: TODAY });
  const lr = raw.prepare(`SELECT * FROM driver_availability WHERE driver_id = ?`).get(lowell);
  eq('no hours of his own: the offer terms are written, and they are not "his" (no basis)', [lr.requested_start, lr.estimated_end, lr.end_basis], ['09:00', '14:08', null]);
}

console.log('\n== H2 (planner half): an odd hour is kept, flagged, and never cleared ==');
{
  const { raw, db } = world();
  const lowell = driver(raw, 'ZZ Lowell Pike', 1.9);
  juniors(raw, 1);
  avail(raw, lowell, { requested_start: '01:28', estimated_end: '12:40', end_is_hard: 1, end_basis: 'STATED' });
  const d = await staffingDecision(db, ENV, DATE, { syntheticRoad: true });
  const row = raw.prepare(`SELECT requested_start, estimated_end, end_is_hard FROM driver_availability WHERE driver_id = ?`).get(lowell);
  eq('the row is exactly as entered', [row.requested_start, row.estimated_end, row.end_is_hard], ['01:28', '12:40', 1]);
  ok('the staffing answer flags it for a person to check', (d.hours_flags || []).some((f) => f.driver_id === lowell && f.flag === 'ODD_START' && /kept as entered/.test(f.says)),
    d.hours_flags);
  const { preflightFrom } = await import('../../functions/_lib/saturday-preflight.mjs');
  const pf = preflightFrom({ date: DATE, orders: 1, sales: 1, availableDrivers: 1, plan: await planOf(db), routes: 0,
    approvedRoutes: 0, availabilityRows: [], staffing: { fresh: true, decision: { ...d, words: d.words } } });
  ok('  and the Saturday card asks Bray to check it (a warning, never a fix)', (pf.warnings || []).some((w) =>
    w.code === 'DRIVER_HOURS_TO_CHECK' && w.owner === 'BRAY' && /01:28/.test(w.says)), pf.warnings);
  const plan = await planOf(db);
  ok('  and the planner does not start him before the time he gave', plan.assignments.every((a) => a.stops.every((s) => s.planned_arrival_min >= HM('01:28'))));
}

console.log('\n== a candidate who stated an end is asked only inside it (no grace) ==');
{
  const { raw, db } = world();
  const lowell = driver(raw, 'ZZ Lowell Pike', 1.9);
  const cand = driver(raw, 'ZZ Wren Holden', 2.45);
  juniors(raw, 5);
  avail(raw, lowell, { requested_start: '06:00', estimated_end: '12:40', end_is_hard: 1, end_basis: 'STATED' });
  avail(raw, cand, { response: 'MAYBE', soft_level: 'AVAILABLE', requested_start: '08:00', estimated_end: '11:00', end_basis: 'STATED' });
  const d = await staffingDecision(db, ENV, DATE, { syntheticRoad: true });
  const a = d.ask.find((x) => x.driver_id === cand) || (d.bench || []).find((x) => x.driver_id === cand);
  /* day-recovery-1 (owner 11/8): "till 11" is his LAST DELIVERY done by 11, then he goes home (the drive back is not counted). */
  ok('his what-if shift has his last delivery done by 11:00 exactly (or he is not asked)', !a || !a.work || clock(a.work.last_delivery_at || a.work.ends_at) <= HM('11:00'),
    a && a.work);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
