/* OPERATOR WALKTHROUGH FIXES 1 (Operator 5.0H.142.0): the server half of the 2026-10-22 screen-by-screen findings.
 * No server: pure functions and an in-memory D1 (every migration applied).
 *
 *   7   ONE TOLD BARN TIME. The rule (plan start rounded down to the quarter, then 15 earlier) is the Driver app's own
 *       barnByMin, run from app.js itself; it is frozen with the route; the group text, TODAY's plan lines, the route
 *       view and pay all read it; a sent group text still wins over it, a close-out edit over both.
 *   6   A driver with two measured trucks and no choice is "WHICH TRUCK IS X BRINGING?" with PICK THE TRUCK, never
 *       "HAS NO TRUCK SIZE"; a driver with no measured truck still is.
 *   14  The confirmation names the delivery day in every version, and the fee and address versions keep the day-before
 *       line; day-before windows are about two and a half hours and the plan review's window is the text's window;
 *       12-hour times ("6 PM", never "18:00").
 *
 *   node tests/backend/operator-walkthrough-fixes.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { freshDb, ins } from './_memory-db.mjs';
import { toldClockFromPlan, toldMinutesFromPlan, toldClockOfSchedule, withToldBarnTimes, TOLD_SOURCE } from '../../functions/_lib/told-barn-time.mjs';
import { dayCycle, dayPlanLines } from '../../functions/_lib/day-cycle.mjs';
import { driverFacts, driverGroupText } from '../../functions/_lib/day-packet.mjs';
import { customerWindowWords } from '../../functions/_lib/route-view.mjs';
import { acknowledgmentText, acknowledgmentCopyProblems, ackDayWords } from '../../functions/_lib/acknowledgment.mjs';
import { arrivalRange, promiseWindow } from '../../functions/_lib/day-before.mjs';
import { clockWords } from '../../functions/_lib/delivery-window.mjs';
import { twelveHour, queueDayWords } from '../../functions/_lib/message-queue.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 700)); }
};
const eq = (what, a, b) => ok(what + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

console.log('\n== 7. one told barn time: the rule is the Driver app\'s own ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const grab = (name) => { const m = new RegExp('function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}').exec(app); return m ? m[0] : null; };
  const src = [grab('barnByMin'), grab('clockOfMin')];
  ok('app.js still has barnByMin and clockOfMin', src.every(Boolean), src.map((x) => !!x));
  // eslint-disable-next-line no-new-func
  const phone = new Function(src.join('\n') + '\nreturn function (min) { var b = barnByMin(min); return b === null ? null : clockOfMin(b); };')();
  const cases = [];
  for (let m = 5 * 60; m <= 14 * 60; m += 7) cases.push(m);
  const clockOf = (m) => { const h = Math.floor(m / 60), mm = m % 60; return (h % 12 || 12) + ':' + String(mm).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM'); };
  const differ = cases.filter((m) => phone(m) !== toldClockFromPlan(clockOf(m)));
  eq('the server told time equals the phone\'s "Be at the barn by" for every start from 5 AM to 2 PM', differ, []);
  eq('the walkthrough\'s day: plan 12:30 PM, told 12:15 PM', toldClockFromPlan('12:30 PM'), '12:15 PM');
  eq('  6:52 AM -> 6:30 AM, 7:00 AM -> 6:45 AM', [toldClockFromPlan('6:52 AM'), toldClockFromPlan('7:00 AM')], ['6:30 AM', '6:45 AM']);
  eq('  nothing is invented for a missing or garbled start', [toldClockFromPlan(null), toldClockFromPlan('soon'), toldMinutesFromPlan('')], [null, null, null]);
  eq('a frozen schedule says its own told time', toldClockOfSchedule(JSON.stringify({ starts_at_barn: '8:00 AM', told_barn_at: '7:30 AM' })), '7:30 AM');
  eq('  a route frozen before the field existed gets the same rule from its frozen start', toldClockOfSchedule(JSON.stringify({ starts_at_barn: '8:00 AM' })), '7:45 AM');
  eq('  no schedule, no told time', [toldClockOfSchedule(null), toldClockOfSchedule('{}'), toldClockOfSchedule('not json')], [null, null, null]);
}

console.log('\n== 7. the frozen told time is what pay and the close-out read ==');
{
  const ts = '2031-05-01T12:00:00.000Z';
  const { raw, db } = freshDb();
  for (const [id, name] of [['drv_j', 'ZZ Jake Turner'], ['drv_m', 'ZZ Mason Reed']]) {
    ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  }
  const D = '2031-05-15';
  ins(raw, 'routes', { id: 'rte_j', route_date: D, driver_id: 'drv_j', status: 'APPROVED', version: 1, approved_at: ts, created_at: ts, updated_at: ts,
    data_mode: 'PRODUCTION', planned_schedule_json: JSON.stringify({ starts_at_barn: '12:30 PM', told_barn_at: '12:15 PM' }) });
  ins(raw, 'routes', { id: 'rte_m', route_date: D, driver_id: 'drv_m', status: 'APPROVED', version: 1, approved_at: ts, created_at: ts, updated_at: ts,
    data_mode: 'PRODUCTION', planned_schedule_json: JSON.stringify({ starts_at_barn: '8:00 AM' }) });
  const rows = [{ route_date: D, driver_id: 'drv_j', driver_name: 'ZZ Jake Turner' }, { route_date: D, driver_id: 'drv_m', driver_name: 'ZZ Mason Reed' }];
  await withToldBarnTimes(db, rows);
  eq('with no group text sent, pay starts at the time frozen with his route (the one on his phone)',
    rows.map((r) => [r.told_barn_clock, r.told_barn_source]), [['12:15 PM', TOLD_SOURCE.ROUTE_FROZEN], ['7:45 AM', TOLD_SOURCE.ROUTE_FROZEN]]);
  eq('  12:15 PM on a May day in Georgia is 16:15Z', rows[0].told_barn_at, D + 'T16:15:00.000Z');
  /* A sent group text is what a person said: it still wins. */
  ins(raw, 'day_packets', { id: 'pk1', delivery_date: D, kind: 'DRIVER_GROUP', plan_version: 1, fingerprint: 'fp1', text: 'x', generated_at: ts,
    status: 'SENT', sent_at: ts, sent_by: 'bray', sent_text: 'Thursday schedule\n\nJake: at the barn 12:00 PM, loads first.' });
  const again = [{ route_date: D, driver_id: 'drv_j', driver_name: 'ZZ Jake Turner' }, { route_date: D, driver_id: 'drv_m', driver_name: 'ZZ Mason Reed' }];
  await withToldBarnTimes(db, again);
  eq('a sent group text still wins for the driver it names; the other keeps his frozen time',
    again.map((r) => [r.told_barn_clock, r.told_barn_source]), [['12:00 PM', TOLD_SOURCE.DRIVER_GROUP_TEXT], ['7:45 AM', TOLD_SOURCE.ROUTE_FROZEN]]);
}

console.log('\n== 7. every surface says the told time ==');
{
  const a = { driver_id: 'd1', driver_name: 'ZZ Jake Turner', starts_at_barn: '12:30 PM', told_barn_at: '12:15 PM', route_id: 'r1', route_version: 2,
    load_segments: [{ segment: 1, loading_starts: '12:30 PM', leaves_barn: '1:10 PM', back_at_barn: '5:21 PM' }], stops: [] };
  const lines = dayPlanLines({ assignments: [a] });
  eq('TODAY\'s plan line: "barn 12:15 PM", the plan\'s own start kept beside it', [lines[0].barn_at, lines[0].plan_barn_at], ['12:15 PM', '12:30 PM']);
  const f = { date: '2031-05-15', plan: { assignments: [a], plan_kind: 'ROUTE' }, trucks: { d1: { capacity: 3 } }, availability: [{ driver_id: 'd1', response: 'YES' }], phones: [] };
  const df = driverFacts(a, f);
  eq('the group text and Lyle\'s text read the told time', df.barn_at, '12:15 PM');
  ok('  "Jake: at the barn 12:15 PM" is the line pay reads', /^Jake: at the barn 12:15 PM\b/m.test(driverGroupText(f, [df]).text), driverGroupText(f, [df]).text);
  const unsent = { ...a, told_barn_at: undefined };
  eq('a plan not yet sent gets the same rule', driverFacts(unsent, f).barn_at, '12:15 PM');
  /* A day sent BEFORE this release: committedPlan hands its route's own plan time as the told time (no told_barn_at was
     frozen), so its crew text is not re-offered a quarter earlier the morning this ships. */
  const legacy = { ...a, told_barn_at: '12:30 PM' };
  eq('a day sent before the freeze keeps the time its crew text said', [driverFacts(legacy, f).barn_at, dayPlanLines({ assignments: [legacy] })[0].barn_at], ['12:30 PM', '12:30 PM']);
  const cp = readFileSync(join(ROOT, 'functions/_lib/committed-plan.mjs'), 'utf8');
  ok('  committedPlan chooses by whether the route froze a told time', /frozenToldOf\(r\.planned_schedule_json\)/.test(cp));
}

console.log('\n== 6. two measured trucks: the question is which one ==');
{
  const SAT = '2031-05-17', NOW = '2031-05-16';
  const base = (unknown) => ({
    date: SAT,
    orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [], fee_rows: [] },
    staffing: { known: true, fresh: true, state: 'ENOUGH', required_more: 0, confirmed: 2, to_ask: [] },
    routes: { n: 2, approved: 2, stops: 5, terminal: 0, closed: 0, departed: 0, reapprove_open: false, open_driver: null },
    texts: { known: true, owed: 0 }, trucks: { unknown },
    packet: { state: 'SENT', all_sent: true, kinds: { DRIVER_GROUP: 'SENT', LYLE: 'SENT' } },
    phones: [], closeout: { unfinished: 0 }, money: null, settlement: null
  });
  const two = [{ driver_id: 'drv_jake', name: 'ZZ Jake Turner', needs_choice: true,
    trucks: [{ truck_id: 't1', described_as: '2014 Ford F-150', capacity_juniors: 2 }, { truck_id: 't2', described_as: '2018 Chevrolet Silverado', capacity_juniors: 3 }] }];
  const c = dayCycle(base(two), { viewer: 'BRAY', today: NOW });
  eq('the card asks which truck, with PICK THE TRUCK for that driver', [c.concern.code, c.concern.head, c.action && c.action.act, c.action && c.action.id, c.action && c.action.label],
    ['TRUCK_CHOICE', 'WHICH TRUCK IS JAKE BRINGING?', 'day-truck-open', 'drv_jake', 'PICK THE TRUCK']);
  ok('  never "HAS NO TRUCK SIZE", and it names both trucks with what they carry', !/NO TRUCK SIZE/.test(c.concern.head + c.concern.says) &&
    /2014 Ford F-150 \(2 Juniors\)/.test(c.concern.says) && /Silverado \(3 Juniors\)/.test(c.concern.says), c.concern);
  eq('  the button knows its day', c.action && c.action.date, SAT);
  const cj = dayCycle(base(two), { viewer: 'OPERATOR', today: NOW });
  eq('  Lyle gets the same question and the same button', [cj.concern.code, cj.action && cj.action.act], ['TRUCK_CHOICE', 'day-truck-open']);
  const none = dayCycle(base([{ driver_id: 'drv_q', name: 'ZZ Quill Ashby', needs_choice: false, trucks: [] }]), { viewer: 'OPERATOR', today: NOW });
  eq('a driver with no measured truck still needs his truck added', [none.concern.code, none.action && none.action.act], ['TRUCK_UNKNOWN', 'fix-truck']);
}

console.log('\n== 14. the confirmation names the day and keeps the day-before line; the fee text is fee only ==');
{
  const o = { id: 'o1', customer_name: 'Harold Jennings', package: 'JUNIOR', requested_date: '2026-10-31', planned_date: null, time_window: '' };
  const day = 'Your delivery is on ' + ackDayWords('2026-10-31') + '.';
  eq('the day in words', ackDayWords('2026-10-31'), 'Saturday, October 31');
  const plain = acknowledgmentText(o), fee = acknowledgmentText({ ...o, ack_ctx: { kind: 'FEE', fee_cents: 2000, total_cents: 31500, package_words: 'a Junior' } }),
    addr = acknowledgmentText({ ...o, ack_ctx: { kind: 'ADDRESS' } });
  for (const [k, t] of [['plain', plain], ['address', addr]]) {
    ok(k + ': names the day', t.includes(day), t);
    ok(k + ': keeps "We\'ll text you the day before", once', (t.match(/We'll text you the day before/g) || []).length === 1, t);
    ok(k + ': no time window, no em dash, nothing the checker refuses', !/between \d|—/.test(t) && acknowledgmentCopyProblems(t).length === 0, acknowledgmentCopyProblems(t));
  }
  /* OWNER 11/10 (location-status-1): the fee text is FEE ONLY. It says the fee and asks "Does that work for you?";
     no day-before line, no total, no cash line until the customer says yes (then the normal confirmation goes). */
  ok('fee: says the fee and ends "Does that work for you?"', /\$20 long-distance delivery fee\. Does that work for you\?$/.test(fee), fee);
  ok('fee: no day-before line, no total, no em dash, nothing the checker refuses', !/day before|\$315|—/.test(fee) && acknowledgmentCopyProblems(fee).length === 0, fee);
  ok('the checker still refuses a weekday anywhere else', acknowledgmentCopyProblems('See you Saturday!').length > 0);
  const noDay = acknowledgmentText({ ...o, requested_date: null });
  ok('an order with no day asks for one and names none', /What day works best/.test(noDay) && !/Your delivery is on/.test(noDay), noDay);
}

console.log('\n== 14. day-before windows are about two and a half hours, and the plan review says the same window ==');
{
  const widths = [];
  for (let m = 7 * 60; m <= 15 * 60; m += 7) { const r = arrivalRange({ plannedArrivalMin: m }); widths.push(r.end - r.start); }
  ok('every canonical window is 145 or 150 minutes', widths.every((w) => w === 145 || w === 150), [...new Set(widths)]);
  const st = { planned_arrival_min: 576, planned_departure_min: 591, time_commitment: null };
  const w = promiseWindow({ plannedArrivalMin: 576, plannedDepartureMin: 591 });
  eq('the plan review\'s window is the text\'s window, in 12-hour words', customerWindowWords(st), clockWords(w.start) + ' to ' + clockWords(w.end));
  eq('  for a 9:36 arrival: 9:05 AM to 11:35 AM', customerWindowWords(st), '9:05 AM to 11:35 AM');
  const promised = { planned_arrival_min: 600, planned_departure_min: 620, time_commitment: '9:00 AM-11:00 AM' };
  eq('a customer\'s own window is kept exactly', customerWindowWords(promised), '9:00 AM to 11:00 AM');
}

console.log('\n== 14. 12-hour times and days in words ==');
{
  eq('"18:00" is "6 PM"', twelveHour('18:00'), '6 PM');
  eq('"08:30" is "8:30 AM", "12:00" is "12 PM"', [twelveHour('08:30'), twelveHour('12:00')], ['8:30 AM', '12 PM']);
  eq('a raw ISO date reads as a day', queueDayWords('2026-10-24'), 'Sat, Oct 24');
  const ms = readFileSync(join(ROOT, 'functions/_lib/messages.mjs'), 'utf8');
  ok('the day-before card never prints the setting raw ("Send before " + cfg.day_before_send_by)', !/'Send before ' \+ cfg\.day_before_send_by/.test(ms));
}

console.log('\n== 11, 4, 6, 13. the client pieces are in place ==');
{
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  const showApp = /function showApp\(\) \{([\s\S]*?)\n  \}/.exec(op);
  ok('11 showApp() hides the "Who\'s using this phone?" card', !!showApp && /el\('nameCard'\)[^\n]*hidden = true/.test(showApp[1]));
  ok('4 Drivers & trucks is one card per driver: no six-column roster table', !/roster-grid/.test(op) && /function rosterCardsHtml/.test(op));
  ok('6 the "Also:" line is a button with the server\'s action', /function cycleAlsoHtml/.test(op) && /cycle_also_action/.test(op));
  ok('13 the fee sheet never re-offers a fee that was already sent', /data-fee-already-sent/.test(op));
  ok('label Operator 5.0H.185.0 (order-photos-1 and rc-1103 follow), driver-scorecard-1, lyle-texts-1, new-order-push-1, senior-3-1', /OPERATOR_BUILD = 'Operator 5\.0H\.185\.0'/.test(op));
  const oneOn = op.match(/—/g) || [];
  ok('no em dash in the strings this pass added', !/(Customer window|Told to be at the barn|isn\\u2019t needed|Nothing for you right now)[^\n]*—/.test(op), oneOn.length);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
