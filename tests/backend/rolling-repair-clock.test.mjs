/* THE ROLLING REPAIR RUNS ON THE ROUTE'S OWN CLOCK (OS1, owner cycle follow-up, 2026-09-27).
 *
 * rolling-dispatch.mjs judged every insertion from `nowMins`, and `nowMins` was UTC hours:
 *   - a live 10:00 AM Georgia Saturday was judged as 2:00 PM, so a customer promised 11:00-12:00
 *     was "late" and refused;
 *   - a future sent day was walked from today's wall clock, so a Friday 2 PM repair for Saturday
 *     timed the whole day from 6 PM and refused a 9:00-10:00 customer.
 * Production 937ea6d has the same code.
 *
 * THE RULE NOW: on the route's own day a driver still at the barn starts at the later of Georgia now
 * and the barn departure his sent route froze (a driver out on the road starts now); on a future day
 * "now" never applies: he starts at his sent barn departure, and with none known he is not timed at
 * all and the refusal says why.
 *
 * Memory tier: the real schema and the real rollingRepair, on a fixed clock.
 *
 *   node tests/backend/rolling-repair-clock.test.mjs     (pure: no server)
 */
import { freshDb, ins } from './_memory-db.mjs';
import { rollingRepair } from '../../functions/_lib/rolling-dispatch.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const DAY = '2031-05-17';                      // a Saturday in May: Georgia is on EDT (UTC-4)
const ts = '2031-05-10T12:00:00.000Z';
const H = (h, m = 0) => h * 60 + m;

/* One driver, one sent customer in the morning, the barn departure frozen at 8:20 AM; and one late
   order on nobody's route, promised `promise`. `schedule: false` sends the route with no frozen
   schedule and no sent arrival (a hand-built day). */
function world(promise, { schedule = true } = {}) {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_clk', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 }, SOPHOMORE: { count: 150, price: 225 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  ins(raw, 'drivers', { id: 'd_wren', display_name: 'ZZ Wren Halloway', active: 1, training_status: 'READY', driver_tier: 1,
    role: 'DRIVER', created_at: ts, updated_at: ts });
  ins(raw, 'trucks', { id: 't_wren', driver_id: 'd_wren', name: 't_wren', active: 1, capacity_evidence: 'OBSERVED',
    capacity_juniors: 8, evidence_note: 'fixture', created_at: ts, updated_at: ts });
  ins(raw, 'driver_availability', { id: 'av_wren', driver_id: 'd_wren', delivery_date: DAY, response: 'YES',
    requested_start: '08:00', estimated_end: '18:00', end_is_hard: 0, created_at: ts, updated_at: ts });
  const order = (id, key, name, window) => ins(raw, 'orders', { id, canonical_key: key, customer_name: name,
    phone: '(555) 010-01' + key.slice(-2), address: key + ' Clockwork Ln', package: 'SOPHOMORE', service: 'STACKED',
    order_status: id === 'o_sent' ? 'ASSIGNED' : 'ACKNOWLEDGED', requested_date: DAY,
    time_window: window, time_commitment: window, amount_due_cents: 22500, created_at: ts, updated_at: ts });
  order('o_sent', 'k41', 'ZZ Sent Marlowe', '8:00am-6:00pm');
  order('o_late', 'k42', 'ZZ Late Quennell', promise);
  ins(raw, 'routes', { id: 'r_wren', route_date: DAY, driver_id: 'd_wren', status: 'APPROVED', version: 1,
    approved_truck_id: 't_wren', approved_capacity_je: 8, approved_at: ts, created_at: ts, updated_at: ts,
    planned_schedule_json: schedule ? JSON.stringify({ starts_at_barn: '8:00 AM', finishes: '10:00 AM',
      load_segments: [{ segment: 1, label: 'LOAD 1', leaves_barn: '8:20 AM' }] }) : null });
  ins(raw, 'route_stops', { id: 's_sent', route_id: 'r_wren', order_id: 'o_sent', stop_sequence: 1, load_index: 1,
    load_je: 0.7, planned_arrival_min: schedule ? H(8, 35) : null, planned_departure_min: schedule ? H(9, 15) : null,
    status: 'PENDING', operational_snapshot_json: JSON.stringify({ name: 'ZZ Sent Marlowe', time_commitment: '8:00am-6:00pm' }),
    created_at: ts, updated_at: ts });
  return db;
}
const placedLate = (rep) => ((rep && rep.assignments) || []).flatMap((a) => a.stops).find((s) => s.order_id === 'o_late') || null;
const refusedWhy = (rep) => (((rep && rep.summary && rep.summary.refused) || []).find((r) => r.order_id === 'o_late') || {}).why || null;

console.log('\n== the route\'s own day: 10:00 AM in Georgia is 10:00 AM ==');
{
  const rep = await rollingRepair(world('11:00am-12:00pm'), {}, DAY, { now: Date.parse(DAY + 'T14:00:00.000Z') });
  ok('a rolling repair is worked out', !!rep && Array.isArray(rep.assignments), rep);
  eq('its clock is Georgia\'s (10:00 AM = 600), not UTC (840)', rep && rep.now_minutes, H(10));
  const st = placedLate(rep);
  ok('a customer promised 11:00-12:00 is placed at 10:00 AM, not refused', !!st, { refused: refusedWhy(rep) });
  ok('  and timed inside the promise, not late', !!st && st.planned_arrival_min >= H(11) && st.planned_arrival_min <= H(12),
    st && st.planned_arrival_min);
  ok('  and never before now', !!st && st.planned_arrival_min >= H(10), st && st.planned_arrival_min);
}

console.log('\n== a future day: a Friday 2 PM repair for Saturday is timed from Saturday morning ==');
{
  const rep = await rollingRepair(world('9:00am-10:00am'), {}, DAY, { now: Date.parse('2031-05-16T18:00:00.000Z') });
  const st = placedLate(rep);
  ok('a customer promised 9:00-10:00 is placed, not refused as late', !!st, { refused: refusedWhy(rep) });
  ok('  at the sent morning time (inside 9:00-10:00, from the 8:20 AM barn departure)',
    !!st && st.planned_arrival_min >= H(9) && st.planned_arrival_min <= H(10), st && st.planned_arrival_min);
  const sent = ((rep && rep.assignments) || []).flatMap((a) => a.stops).find((s) => s.order_id === 'o_sent');
  ok('  the sent customer is still timed in the morning, not from Friday\'s 2 PM (or UTC 6 PM)',
    !!sent && sent.planned_arrival_min !== null && sent.planned_arrival_min < H(12), sent && sent.planned_arrival_min);
}

console.log('\n== a future day with nothing sent saying when he leaves: refused honestly ==');
{
  const rep = await rollingRepair(world('9:00am-10:00am', { schedule: false }), {}, DAY, { now: Date.parse('2031-05-16T18:00:00.000Z') });
  eq('the late customer is not placed on a guessed clock', placedLate(rep), null);
  ok('  and the refusal says why', /leaves the barn/.test(refusedWhy(rep) || ''), refusedWhy(rep));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
