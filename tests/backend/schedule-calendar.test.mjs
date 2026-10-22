/* THE SCHEDULE AS A CALENDAR: THE DATA (schedule-calendar-1, owner 2026-10-22).
 *
 * The owner wants to SEE the week like Google Calendar: which drivers can work when, and what is booked on top. GET
 * /api/operator/schedule carries a `calendar` per day for that, held here against the real schema in memory:
 *
 *   a lane per driver who answered: CAN DRIVE with his start and end (a stated end is HARD, an estimate is not),
 *     MAYBE with his words; a NO is only named under "Can't work";
 *   a SENT route from the approved barn time to the expected return, each load and each stop at its frozen times;
 *   a DRAFT: the planner's newest plan nobody approved, or a DRAFT route arranged by hand, never over a sent one;
 *   the day's head: orders, Juniors, revenue, drivers who said YES, and the staffing engine's own "Needs 1 more
 *     driver" (its stored answer, never a second calculation);
 *   a sunset at the barn on every day;
 *   and nothing is written while it answers.
 */
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestGet as scheduleGet } from '../../functions/api/operator/schedule.js';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { clockMin, shortWords, CAL_FROM_MIN, CAL_TO_MIN } from '../../functions/_lib/schedule-calendar.mjs';
import { sunsetMinute } from '../../functions/_lib/sunset.mjs';
import { staffingFingerprint } from '../../functions/_lib/staffing-refresh.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const TS = '2026-10-01T16:00:00.000Z';
const ADMIN = 'test-admin';
const TODAY = businessToday(), D1 = addDays(TODAY, 1), D2 = addDays(TODAY, 2), D3 = addDays(TODAY, 3), D4 = addDays(TODAY, 4),
  D5 = addDays(TODAY, 5), D6 = addDays(TODAY, 6);

const { raw, db } = freshDb();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: ADMIN };
const get = async (path) => {
  const res = await scheduleGet({ request: new Request('https://hsf.test' + path, { headers: { Authorization: 'Bearer ' + ADMIN } }),
    env, params: {}, waitUntil: () => {} });
  const j = await res.json().catch(() => null);
  return { status: res.status, data: (j && (j.data || j)) || null };
};

ins(raw, 'standards_revisions', { id: 'std_cal', rev: 1, active: 1, created_at: TS, created_by: 't', note: 'f', dump_discount_bp: 250, driver_hourly_cents: 1600,
  packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }) });
for (const [id, name] of [['drv_a', 'Ana Hard'], ['drv_b', 'Ben Soft'], ['drv_c', 'Cal Maybe'], ['drv_d', 'Dee No'],
  ['drv_e', 'Eli Allday'], ['drv_f', 'Fay Hand'], ['drv_g', 'Gus Nope']]) {
  ins(raw, 'drivers', { id, display_name: name, phone: '(555) 010-00' + id.slice(-1).charCodeAt(0) % 100, active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
}
const order = (id, name, date, extra = {}) => ins(raw, 'orders', { id, canonical_key: id, customer_name: name, phone: '(555) 011-0' + id.slice(-3),
  address: id.slice(-3) + ' Invented Rd, Cumming, GA 30040', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500,
  requested_date: date, order_status: 'ACKNOWLEDGED', created_at: TS, updated_at: TS, ...extra });
const avail = (driver, date, response, extra = {}) => ins(raw, 'driver_availability', { id: 'av_' + driver + date, driver_id: driver,
  delivery_date: date, response, created_at: TS, updated_at: TS, ...extra });

/* D1, SENT. Ana must leave by 2 PM (stated); two loads, three stops with frozen times. Ben: from 8 with an estimated 4 PM.
   Cal: MAYBE, with his words. Dee: NO. */
avail('drv_a', D1, 'YES', { requested_start: '07:00', estimated_end: '14:00', end_is_hard: 1, end_basis: 'STATED',
  second_start: '15:00', second_end: '18:30' });
avail('drv_b', D1, 'YES', { requested_start: '08:00', estimated_end: '16:00', end_is_hard: 0 });
avail('drv_c', D1, 'MAYBE', { requested_start: '14:30', note: 'Tryouts 12 to 2:30, could come after' });
avail('drv_d', D1, 'NO');
ins(raw, 'routes', { id: 'rte_a', route_date: D1, driver_id: 'drv_a', status: 'APPROVED', data_mode: 'PRODUCTION', version: 1,
  approved_at: '2026-10-20T20:00:00.000Z', created_at: TS, updated_at: TS,
  planned_schedule_json: JSON.stringify({ starts_at_barn: '7:15 AM', finishes: '1:40 PM', load_segments: [
    { segment: 1, label: 'Load 1', is_reload: false, loading_starts: '7:15 AM', leaves_barn: '7:40 AM', back_at_barn: '10:30 AM', first_arrival: '8:05 AM', last_finish: '10:05 AM' },
    { segment: 2, label: 'Load 2', is_reload: true, loading_starts: '10:30 AM', leaves_barn: '10:50 AM', back_at_barn: '1:40 PM', first_arrival: '11:20 AM', last_finish: '1:15 PM' }] }) });
order('ord_101', 'ZZ Cal One', D1, { order_status: 'ASSIGNED' });
order('ord_102', 'ZZ Cal Two', D1, { order_status: 'ASSIGNED' });
order('ord_103', 'ZZ Cal Three', D1, { order_status: 'ASSIGNED', time_commitment: '9:00am-10:30am' });
let k = 0;
for (const [ord, a, d, load] of [['ord_101', 485, 540, 1], ['ord_102', 560, 605, 1], ['ord_103', 680, 795, 2]]) {
  ins(raw, 'route_stops', { id: 'stp_' + ord, route_id: 'rte_a', order_id: ord, stop_sequence: ++k, status: 'PENDING', standards_rev: 1,
    load_index: load, version: 1, planned_arrival_min: a, planned_departure_min: d, finalized_amount_cents: 29500,
    operational_snapshot_json: JSON.stringify({ items_summary: '1× Junior', amount_due_cents: 29500 }), created_at: TS, updated_at: TS });
}

/* D2, NOT SENT, with the planner's plan offered and not approved. Eli: whole day. The staffing engine said one more. */
avail('drv_e', D2, 'YES');
order('ord_201', 'ZZ Draft One', D2);
order('ord_202', 'ZZ Draft Two', D2);
ins(raw, 'plan_artifacts', { plan_token: 'plt_test', plan_id: 'pln_test', delivery_date: D2, source: 'OPTIMIZER', data_mode: 'PRODUCTION',
  assignments_json: JSON.stringify([{ driver_id: 'drv_e', starts_at_barn: '8:00 AM', finishes: '12:30 PM', paid_minutes: 270,
    load_segments: [{ segment: 1, label: 'Load 1', loading_starts: '8:00 AM', leaves_barn: '8:30 AM', back_at_barn: '12:30 PM' }],
    stops: [{ order_id: 'ord_201', planned_arrival_min: 540, planned_departure_min: 595 }, { order_id: 'ord_202', planned_arrival_min: 625, planned_departure_min: 680 }] }]),
  fingerprint: 'fp', eligible_json: '[]', input_hash: 'h', plan_revision: 1, created_at: TS, expires_at: '2099-01-01T00:00:00.000Z' });
/* A PLAN OFFERED LONG AGO: its artifact has been pruned; the calendar's snapshot (0107) is what is left. D5 has YES drivers,
   an order and a stored staffing answer that is out of date. */
avail('drv_b', D5, 'YES');
order('ord_501', 'ZZ Snapshot Only', D5);
ins(raw, 'calendar_plan_snapshots', { delivery_date: D5, data_mode: 'PRODUCTION', source: 'OPTIMIZER', plan_id: 'pln_old', created_at: TS,
  assignments_json: JSON.stringify([{ driver_id: 'drv_b', starts_at_barn: '9:00 AM', finishes: '11:30 AM',
    stops: [{ order_id: 'ord_501', planned_arrival_min: 600, planned_departure_min: 650 }, { order_id: 'ord_gone', planned_arrival_min: 660 }] }]) });
ins(raw, 'operator_settings', { key: 'staffing_fp:' + D5, updated_at: TS, updated_by: 'test',
  value_json: JSON.stringify({ fingerprint: 'old', state: 'REQUIRED', computed_at: TS, decision: { state: 'REQUIRED', required_more: 2, confirmed: 1 } }) });

/* D3: an order and nobody. D4: a DRAFT route arranged by hand (no plan offered). Gus said NO on D4. */
order('ord_301', 'ZZ Nobody', D3);
avail('drv_f', D4, 'YES', { requested_start: '09:00' });
avail('drv_g', D4, 'NO');
order('ord_401', 'ZZ Hand Draft', D4);
ins(raw, 'routes', { id: 'rte_f', route_date: D4, driver_id: 'drv_f', status: 'DRAFT', version: 0, created_at: TS, updated_at: TS });
ins(raw, 'route_stops', { id: 'stp_401', route_id: 'rte_f', order_id: 'ord_401', stop_sequence: 1, status: 'PENDING', standards_rev: 1,
  load_index: 1, version: 1, planned_arrival_min: 600, planned_departure_min: 650, created_at: TS, updated_at: TS });

/* D2's stored staffing answer is CURRENT: worked out against exactly these inputs (and names a driver with no truck). */
ins(raw, 'operator_settings', { key: 'staffing_fp:' + D2, updated_at: TS, updated_by: 'test',
  value_json: JSON.stringify({ fingerprint: await staffingFingerprint(db, D2), state: 'REQUIRED', computed_at: TS,
    decision: { state: 'REQUIRED', required_more: 1, confirmed: 1, crew_truck_needed: [{ driver_id: 'drv_e', name: 'Eli Allday' }] } }) });

const changesBefore = Number(raw.prepare('SELECT total_changes() AS n').get().n);
const r = await get('/api/operator/schedule?days=7');
eq('it answers', r.status, 200);
const S = (r.data && r.data.schedule) || [];
const C = S.map((d) => d.calendar || null);
ok('every day carries a calendar', C.length === 7 && C.every(Boolean), C.map((c) => !!c));
eq('the grid: 7 AM to 8 PM', [C[0] && C[0].from_min, C[0] && C[0].to_min, CAL_FROM_MIN, CAL_TO_MIN], [420, 1200, 420, 1200]);
ok('a sunset on every day, in the evening, the same as the sunset helper', C.every((c, i) => c.sunset_min === sunsetMinute(S[i].date) &&
  c.sunset_min > 17 * 60 && c.sunset_min < 21 * 60 && /PM$/.test(c.sunset_words)), C.map((c) => [c.sunset_min, c.sunset_words]));

console.log('\n== a sent day ==');
const L1 = (C[1] && C[1].lanes) || [];
eq('lanes: the sent route first, then CAN DRIVE, then MAYBE; a NO has no lane', L1.map((l) => l.driver_name), ['Ana Hard', 'Ben Soft', 'Cal Maybe']);
const ana = L1[0] || {}, ben = L1[1] || {}, cal = L1[2] || {};
eq('Ana: from 7, a HARD end at 2 PM', [ana.answer, ana.window && ana.window.start_min, ana.window && ana.window.end_min, ana.window && ana.window.end_is_hard],
  ['CAN_DRIVE', 420, 840, true]);
eq('  and a second window after the gap, 3 to 6:30 PM, said in her hours', [ana.second_window, ana.window.words],
  [{ start_min: 900, end_min: 1110, end_is_hard: true, words: '3:00 PM to 6:30 PM' }, '7:00 AM to 2:00 PM, must leave by then, then 3:00 PM to 6:30 PM']);
eq('Ben: from 8, an ESTIMATED end at 4 PM, not hard', [ben.window.start_min, ben.window.end_min, ben.window.end_is_hard, ben.window.end_estimate], [480, 960, false, true]);
eq('Cal: MAYBE from 2:30, with his words', [cal.answer, cal.window.start_min, cal.note], ['MAYBE', 870, 'Tryouts 12 to 2:30, could come after']);
eq('can\'t work: Dee', (C[1].cant_work || []).map((x) => x.driver_name), ['Dee No']);
const rt = ana.route || {};
eq('Ana\'s route is SENT, from the approved barn time to the expected return', [rt.kind, rt.start_min, rt.end_min, rt.start_words, rt.end_words],
  ['SENT', 435, 820, '7:15 AM', '1:40 PM']);
eq('  two loads at their frozen times', (rt.loads || []).map((l) => [l.label, l.start_min, l.end_min, l.reload]),
  [['Load 1', 435, 630, false], ['Load 2', 630, 820, true]]);
eq('  three stops at their planned times, with the customer and the wood', (rt.stops || []).map((s) => [s.order_id, s.customer_name, s.package_words, s.start_min, s.end_min, s.load]),
  [['ord_101', 'ZZ Cal One', '1× Junior', 485, 540, 1], ['ord_102', 'ZZ Cal Two', '1× Junior', 560, 605, 1], ['ord_103', 'ZZ Cal Three', '1× Junior', 680, 795, 2]]);
eq('Ben and Cal have no route', [ben.route, cal.route], [null, null]);
const s1 = C[1].summary || {};
eq('the day head: 3 orders, 3 Juniors, $885, 2 drivers YES, and a sent day never says short',
  [s1.orders, s1.juniors_words, s1.revenue_words, s1.drivers_yes, s1.short], [3, '3 Juniors', '$885', 2, null]);
eq('  each stop carries its town and promise for the day list', (rt.stops || []).map((s) => [s.town, s.promise]),
  [['Cumming', null], ['Cumming', null], ['Cumming', '9:00am-10:30am']]);
eq('what is wrong: a stop planned outside its promise, and (tomorrow) the day-before texts not sent',
  (C[1].problems || []).map((p) => [p.code, p.words]),
  [['PROMISE', 'ZZ Cal Three: promised 9:00am-10:30am, planned 11:20 AM'], ['TEXTS', '3 day-before texts not sent']]);
eq('  and the one next action', C[1].next, { kind: 'TEXTS', label: 'Send the day-before texts' });

console.log('\n== a day with a plan nobody approved ==');
const L2 = (C[2] && C[2].lanes) || [];
eq('one lane: Eli, all day', L2.map((l) => [l.driver_name, l.answer, l.window && l.window.whole_day]), [['Eli Allday', 'CAN_DRIVE', true]]);
const dr = (L2[0] || {}).route || {};
eq('his route is a DRAFT from the plan offered', [dr.kind, dr.start_min, dr.end_min], ['DRAFT', 480, 750]);
eq('  its stops, named from the orders', (dr.stops || []).map((s) => [s.customer_name, s.start_min, s.end_min]), [['ZZ Draft One', 540, 595], ['ZZ Draft Two', 625, 680]]);
eq('the staffing engine\'s own answer, current, in words', [(C[2].summary || {}).short, C[2].summary.staffing_fresh], [{ more: 1, words: 'Needs 1 more driver' }, true]);
eq('  what is wrong, and the next action', [(C[2].problems || []).map((p) => p.code + ': ' + p.words), C[2].next],
  [['SHORT: Needs 1 more driver', 'NO_TRUCK: Eli has no truck to plan with', 'NOT_SENT: Planned, not approved or sent yet'], { kind: 'ASK_DRIVERS', label: 'Ask drivers' }]);
eq('  2 orders, 2 Juniors, 1 driver YES', [C[2].summary.orders, C[2].summary.juniors_words, C[2].summary.drivers_yes], [2, '2 Juniors', 1]);

console.log('\n== an order and nobody ==');
eq('no lanes, and the list\'s own words', [(C[3].lanes || []).length, (C[3].summary || {}).short], [0, { more: null, words: 'No driver has said YES yet' }]);
eq('  ask drivers', [(C[3].problems || []).map((p) => p.code), C[3].next], [['NO_YES', 'NOT_PLANNED'], { kind: 'ASK_DRIVERS', label: 'Ask drivers' }]);

console.log('\n== a plan offered long ago, and a staffing answer out of date ==');
const L5 = (C[5] && C[5].lanes) || [];
const r5 = ((L5[0] || {}).route) || {};
eq('the plan is still drawn as a DRAFT from its snapshot after the artifact is gone; an order no longer booked is left out',
  [r5.kind, (r5.stops || []).map((s) => s.customer_name)], ['DRAFT', ['ZZ Snapshot Only']]);
eq('an out-of-date staffing answer says "Staffing updating", never its old number', [C[5].summary.short, C[5].summary.staffing_fresh],
  [{ more: null, words: 'Staffing updating', updating: true }, false]);
eq('  quietly, and the next action is the plan', [(C[5].problems || []).map((p) => [p.code, !!p.quiet]), C[5].next],
  [[['STAFFING_UPDATING', true], ['NOT_SENT', false]], { kind: 'REVIEW_SEND', label: 'Review and send' }]);
eq('a day with nothing asks nothing', [C[6].problems, C[6].next], [[], null]);

console.log('\n== a draft arranged by hand ==');
const L4 = (C[4] && C[4].lanes) || [];
eq('Fay: from 9, her hand-made DRAFT route with its stop', L4.map((l) => [l.driver_name, l.window.start_min, l.route && l.route.kind,
  ((l.route && l.route.stops) || []).map((s) => [s.customer_name, s.start_min, s.end_min])]), [['Fay Hand', 540, 'DRAFT', [['ZZ Hand Draft', 600, 650]]]]);
eq('  Gus can\'t work', C[4].cant_work.map((x) => x.first_name), ['Gus']);

console.log('\n== the words and times ==');
eq('clock times in every shape the plan stores', ['7:30 AM', '07:30', '12:05 PM', '12:10 AM', '19:05', 'soon', null].map(clockMin), [450, 450, 725, 10, 1145, null, null]);
eq('short words', [shortWords({ state: 'REQUIRED', required_more: 2 }), shortWords({ state: 'REQUIRED', required_more: 0 }),
  shortWords({ state: 'REQUIRED', mode: 'REPLACE', required_more: 1 }), shortWords({ state: 'ENOUGH' }), shortWords(null)],
  [{ more: 2, words: 'Needs 2 more drivers' }, { more: 0, words: 'Needs a different driver' }, { more: 0, words: 'Needs a different driver' }, null, null]);

console.log('\n== the list is unchanged ==');
eq('said YES still lists only the YES answers', [S[1].said_yes.map((d) => d.driver_name), S[2].said_yes.map((d) => d.driver_name)],
  [['Ana Hard', 'Ben Soft'], ['Eli Allday']]);
eq('read-only: not one row changed', Number(raw.prepare('SELECT total_changes() AS n').get().n) - changesBefore, 0);

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
