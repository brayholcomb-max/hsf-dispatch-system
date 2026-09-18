/* S10 — A DRIVER WHO SAID "7:00" STARTS AT 7:00 (2026-09-18).
 *
 * The engine floored every barn arrival at 8:00, so Bowman's recorded 7:00 start was silently ignored and a customer
 * promised 8:00–9:13 could not be reached by anyone: the Saturday plan left them undelivered. The floor now follows
 * the earliest start a driver actually gave. A driver who gave none still starts no earlier than 8:00.
 *
 *   node tests/backend/driver-early-start.test.mjs
 */
import { buildOptInput, defaultAssumptions, recommendPlan } from '../../functions/_lib/optimizer/adapter.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), a === b, { expected: b });

const STANDARDS = { rev: 1,
  packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } },
  inputs: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 }, dump_discount_percent: 2.5 } };
const truck = (d) => ({ id: 'trk_' + d, driver_id: 'drv_' + d, name: 'Truck ' + d, capacity_juniors: 2, capacity_evidence: 'ESTIMATED' });
const early = { id: 'ord_early', customer_name: 'Early', package: 'FRESHMAN', service: 'STACKED', amount_due_cents: 3900,
  items: [{ package: 'FRESHMAN', quantity: 1 }], time_window: '8:00am-8:30am', time_commitment: '8:00am-8:30am' };
const late = { id: 'ord_late', customer_name: 'Late', package: 'SOPHOMORE', service: 'STACKED', amount_due_cents: 10900,
  items: [{ package: 'SOPHOMORE', quantity: 1 }], time_window: '1:00pm-6:00pm', time_commitment: '1:00pm-6:00pm' };
const plan = (drivers, availability, orders) => recommendPlan(buildOptInput({ orders, drivers, availability,
  trucks: drivers.map((d) => truck(d.id.slice(4))), standards: STANDARDS, loadPoint: { id: 'barn', name: 'The barn' },
  assumptions: defaultAssumptions() }));
const toMin = (t) => { const m = /^(\d+):(\d+) (AM|PM)$/.exec(t || ''); return m ? (Number(m[1]) % 12 + (m[3] === 'PM' ? 12 : 0)) * 60 + Number(m[2]) : null; };

console.log('\n== an 8:00–8:30 customer, and a driver with no start time ==');
{
  const p = plan([{ id: 'drv_b', display_name: 'Bowman' }], [{ driver_id: 'drv_b', response: 'YES' }], [early]);
  eq('nobody can be loaded and there by 8:30 from an 8:00 barn', (p.unassigned || []).length, 1);
}

console.log('\n== the same customer, and a driver who said 7:00 ==');
{
  const p = plan([{ id: 'drv_b', display_name: 'Bowman' }], [{ driver_id: 'drv_b', response: 'YES', requested_start: '07:00' }], [early]);
  eq('the customer is served', (p.unassigned || []).length, 0);
  const a = (p.assignments || [])[0] || {};
  ok('  Bowman is at the barn before 8:00', toMin(a.starts_at_barn) < 480 && toMin(a.starts_at_barn) >= 420, a.starts_at_barn);
  const s = (a.stops || [])[0] || {};
  ok('  arriving no earlier than 8:00 and finished by 8:30',
    s.planned_arrival_min >= 480 && s.planned_arrival_min + s.service_minutes <= 510, [s.planned_arrival_min, s.service_minutes]);
}

console.log('\n== one driver said 7:00; the other said nothing ==');
{
  const p = plan([{ id: 'drv_b', display_name: 'Bowman' }, { id: 'drv_w', display_name: 'Warrick' }],
    [{ driver_id: 'drv_b', response: 'YES', requested_start: '07:00' }, { driver_id: 'drv_w', response: 'YES' }], [early, late]);
  eq('both customers are served', (p.unassigned || []).length, 0);
  for (const a of p.assignments || []) {
    if (a.driver_id === 'drv_w') ok('  the driver who gave no start is not brought in before 8:00', toMin(a.starts_at_barn) >= 480, a.starts_at_barn);
  }
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
