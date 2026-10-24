/* A YES WITH NO START TIME IS ASKED ABOUT, NOT ASSUMED (promise-arrival-1, production Sun 2026-10-25).
 *
 * Bray relayed "Warrick Chalmers can work Sunday as long as needed". It was recorded YES with no start, the planner read that
 * as the 8:00 barn start, and Warrick got five morning stops; the morning before, Warrick said he can't reach the barn until
 * 11. The card: "Ask Warrick Chalmers what time he can be at the barn Sunday — HSF assumed 7:45 AM." for Bray, one per
 * driver-day, raised only for a driver on today's or tomorrow's approved or draft route whose YES has no start and was
 * not given on his own phone; cleared by a start time, his own phone's answer, leaving the barn, or leaving the route.
 *
 * Run through deriveObligations on the real schema (every migration, in memory): obligations.mjs swallows its own query
 * errors, so a bad column would make this card silently never appear (memory: hsf-obligation-queries-fail-silently).
 * Answers are written by the one writer, availability-state.recordAnswer, the way the Operator and the phone write them.
 *
 *   node tests/backend/driver-start-assumed.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { deriveObligations, TYPES } from '../../functions/_lib/obligations.mjs';
import { recordAnswer } from '../../functions/_lib/availability-state.mjs';
import { areaOf, AREAS, ownerOf, OWNERS } from '../../functions/_lib/task-ownership.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { onRequestGet } from '../../functions/api/operator/today.js';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const { raw, db } = freshDb();
const today = businessToday();
const tomorrow = addDays(today, 1);
const weekday = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
const ts = new Date().toISOString();
const T = 'DRIVER_START_ASSUMED';

const driver = (id, name) => ins(raw, 'drivers', { id, display_name: name, active: 1, created_at: ts, updated_at: ts });
let seq = 0;
const route = (id, driverId, date, status, { stops = 1, schedule = null } = {}) => {
  ins(raw, 'routes', { id, route_date: date, driver_id: driverId, status, version: 1, data_mode: 'PRODUCTION',
    approved_at: status === 'APPROVED' ? ts : null, created_at: ts, updated_at: ts,
    planned_schedule_json: schedule ? JSON.stringify(schedule) : null });
  for (let i = 0; i < stops; i++) {
    const oid = 'ord_' + id + '_' + i; seq++;
    ins(raw, 'orders', { id: oid, canonical_key: oid, customer_name: 'Pat Customer' + seq, phone: '(555) 010-01' + String(10 + (seq % 80)),
      address: seq + ' Invented Way, Cumming, GA 30040', order_status: 'SCHEDULED', pre_cutover: 0, created_at: ts, updated_at: ts });
    ins(raw, 'route_stops', { id: 'stp_' + id + '_' + i, route_id: id, order_id: oid, stop_sequence: i + 1, status: 'PENDING',
      created_at: ts, updated_at: ts });
  }
};
const yes = (driverId, date, source, window = null, text = null) =>
  recordAnswer(db, { date, driverId, state: 'CAN_DRIVE', window, text, source, actor: source === 'DRIVER_APP' ? driverId : 'BRAY' });
const open = () => raw.prepare(`SELECT entity_type, entity_id, urgency, summary, detail FROM operator_obligations
                                 WHERE type = ? AND completed_at IS NULL ORDER BY entity_id`).all(T);
const openFor = (driverId, date = tomorrow) => open().filter((o) => o.entity_id === date + '|' + driverId);

console.log('\n== 0. the type is known, and it is Bray’s ==');
ok('DRIVER_START_ASSUMED is an obligation type', TYPES.includes(T));
eq('  filed under asks and texts', areaOf('OBLIGATION_' + T), AREAS.ASKS_AND_TEXTS);
eq('  so it is on Bray’s TODAY, not Lyle’s', ownerOf({ type: 'OBLIGATION_' + T }).owner, OWNERS.BRAY);

console.log('\n== 1. Warrick Chalmers, 10/25: Bray relayed "as long as needed", the route went out at the 8:00 start ==');
driver('drv_warrick', 'Warrick Chalmers');
route('rte_warrick', 'drv_warrick', tomorrow, 'APPROVED', { stops: 5, schedule: { starts_at_barn: '8:00 AM', told_barn_at: '7:45 AM' } });
await yes('drv_warrick', tomorrow, 'IMPORTED_MESSAGE', null, 'Warrick Chalmers can work Sunday as long as needed');
const stored = raw.prepare(`SELECT response, requested_start, response_source FROM driver_availability WHERE driver_id = 'drv_warrick'`).get();
eq('  (the answer as production stored it: YES, no start, relayed)', [stored.response, stored.requested_start, stored.response_source],
   ['YES', null, 'IMPORTED_MESSAGE']);
await deriveObligations(db);
const will = openFor('drv_warrick');
eq('one card for that driver-day', will.length, 1);
eq('  in the owner’s words', will[0] && will[0].summary,
   'Ask Warrick Chalmers what time he can be at the barn ' + weekday(tomorrow) + ' — HSF assumed 7:45 AM.');
ok('  the detail says why and what clears it', will[0] && /no start time/.test(will[0].detail) && /5 deliveries/.test(will[0].detail) &&
   /OPEN DRIVERS FOR THAT DAY/.test(will[0].detail), will[0] && will[0].detail);
eq('  a driver-day card, HIGH', will[0] && [will[0].entity_type, will[0].urgency], ['driver_day', 'HIGH']);
await deriveObligations(db);
await deriveObligations(db);
eq('  re-derived twice, still one card (one route per driver-day, one card per driver-day)', openFor('drv_warrick').length, 1);
{
  /* The real TODAY handler (admin view: every owner's cards), so the card is proven where Bray reads it. */
  const background = [];
  const res = await onRequestGet({
    request: new Request('https://x/api/operator/today', { headers: { Authorization: 'Bearer test-admin' } }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin' }, params: {}, waitUntil: (p) => background.push(p) });
  const body = await res.json();
  await Promise.allSettled(background);
  const cards = (body.needs_you || []).filter((n) => n.type === 'OBLIGATION_' + T);
  eq('TODAY carries it as one card', cards.map((c) => c.title),
     ['Ask Warrick Chalmers what time he can be at the barn ' + weekday(tomorrow) + ' — HSF assumed 7:45 AM.']);
  eq('  owned by Bray', cards.map((c) => c.owner), [OWNERS.BRAY]);
  eq('  for that driver-day (the OPEN DRIVERS FOR THAT DAY button reads the date from it)', cards.map((c) => c.entity_id),
     [tomorrow + '|drv_warrick']);
}

console.log('\n== 2. who is NOT asked ==');
driver('drv_conrad', 'Conrad Halvard');
route('rte_conrad', 'drv_conrad', tomorrow, 'APPROVED', { stops: 3, schedule: { starts_at_barn: '8:00 AM', told_barn_at: '7:45 AM' } });
await yes('drv_conrad', tomorrow, 'DRIVER_APP');
driver('drv_silas', 'Silas Miller');
route('rte_silas', 'drv_silas', tomorrow, 'APPROVED', { stops: 3, schedule: { starts_at_barn: '7:15 AM', told_barn_at: '7:00 AM' } });
await yes('drv_silas', tomorrow, 'OWNER', { start: '07:00' });
driver('drv_tobin', 'Tobin Parker');
await yes('drv_tobin', tomorrow, 'OWNER');
driver('drv_empty', 'Alton Hixon');
route('rte_empty', 'drv_empty', tomorrow, 'DRAFT', { stops: 0 });
await yes('drv_empty', tomorrow, 'OWNER');
driver('drv_offer', 'Bode Warricks');
route('rte_offer', 'drv_offer', tomorrow, 'APPROVED', { stops: 2 });
ins(raw, 'driver_outreach', { id: 'dox_offer', driver_id: 'drv_offer', delivery_date: tomorrow, kind: 'WORK_OFFER', state: 'ANSWERED',
  window_start: '09:30', window_end: '13:30', created_at: ts });
ins(raw, 'driver_availability', { id: 'avl_offer', driver_id: 'drv_offer', delivery_date: tomorrow, response: 'YES', requested_start: null,
  commit_offer_id: 'dox_offer', response_source: 'OWNER', created_at: ts, updated_at: ts });
driver('drv_far', 'Warrick Cleland');
route('rte_far', 'drv_far', addDays(today, 3), 'APPROVED', { stops: 2 });
await yes('drv_far', addDays(today, 3), 'OWNER');
await deriveObligations(db);
eq('the driver who said "all day" on his own phone', openFor('drv_conrad').length, 0);
eq('a YES with a start time', openFor('drv_silas').length, 0);
eq('a YES with no route that day', openFor('drv_tobin').length, 0);
eq('a route with no stops', openFor('drv_empty').length, 0);
eq('an accepted work offer that carries a start', openFor('drv_offer').length, 0);
eq('a day past tomorrow (nobody is asked a week out)', open().filter((o) => o.entity_id.endsWith('|drv_far')).length, 0);

console.log('\n== 3. a draft route says the plan’s barn time, through the same told rule ==');
driver('drv_gunnar', 'Gunnar Minton');
route('rte_gunnar', 'drv_gunnar', today, 'DRAFT', { stops: 4 });
ins(raw, 'plan_versions', { id: 'pv_old', delivery_date: today, version: 1, status: 'SUPERSEDED', created_at: ts,
  plan_json: JSON.stringify([{ driver_id: 'drv_gunnar', starts_at_barn: '7:00 AM' }]) });
ins(raw, 'plan_versions', { id: 'pv_new', delivery_date: today, version: 2, status: 'RECOMMENDED', created_at: ts,
  plan_json: JSON.stringify([{ driver_id: 'drv_gunnar', starts_at_barn: '10:30 AM' }]) });
await yes('drv_gunnar', today, 'OWNER');
driver('drv_noplan', 'Brandon Ray');
route('rte_noplan', 'drv_noplan', today, 'DRAFT', { stops: 1 });
await yes('drv_noplan', today, 'OWNER');
await deriveObligations(db);
eq('today’s draft: the newest plan’s 10:30 start, told 10:15', openFor('drv_gunnar', today).map((o) => o.summary),
   ['Ask Gunnar Minton what time he can be at the barn ' + weekday(today) + ' — HSF assumed 10:15 AM.']);
ok('  and it says it is the draft plan', /draft plan/.test(openFor('drv_gunnar', today)[0].detail), openFor('drv_gunnar', today)[0]);
eq('no plan at all: the nominal 8:00 start, told 7:45', openFor('drv_noplan', today).map((o) => o.summary.split(' — ')[1]),
   ['HSF assumed 7:45 AM.']);

console.log('\n== 4. what clears it ==');
await yes('drv_warrick', tomorrow, 'IMPORTED_MESSAGE', { start: '11:00' }, 'Warrick: can’t get to the barn until 11');
await deriveObligations(db);
eq('a start time recorded (Warrick: "not until 11") clears the card', openFor('drv_warrick').length, 0);
const done = raw.prepare(`SELECT completed_at FROM operator_obligations WHERE type = ? AND entity_id = ?`).get(T, tomorrow + '|drv_warrick');
ok('  closed, not deleted', !!(done && done.completed_at), done);

await yes('drv_gunnar', today, 'DRIVER_APP');
await deriveObligations(db);
eq('the driver answering for himself on his phone clears it', openFor('drv_gunnar', today).length, 0);

ins(raw, 'route_departures', { id: 'dep_noplan', route_id: 'rte_noplan', driver_id: 'drv_noplan', delivery_date: today,
  departed_at: ts, created_at: ts, updated_at: ts });
await deriveObligations(db);
eq('leaving the barn clears it', openFor('drv_noplan', today).length, 0);

driver('drv_moved', 'Milo McBurney');
route('rte_moved', 'drv_moved', tomorrow, 'APPROVED', { stops: 2 });
await yes('drv_moved', tomorrow, 'OWNER');
await deriveObligations(db);
eq('(Milo is asked)', openFor('drv_moved').length, 1);
raw.prepare(`UPDATE routes SET status = 'SUPERSEDED' WHERE id = 'rte_moved'`).run();
await deriveObligations(db);
eq('no longer on a route that day clears it', openFor('drv_moved').length, 0);

const past = addDays(today, -2);
ins(raw, 'operator_obligations', { id: 'obl_past', type: T, entity_type: 'driver_day', entity_id: past + '|drv_warrick', urgency: 'HIGH',
  summary: 'old', created_at: ts });
await deriveObligations(db);
eq('a card for a day already behind us closes', open().filter((o) => o.entity_id.startsWith(past)).length, 0);

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
