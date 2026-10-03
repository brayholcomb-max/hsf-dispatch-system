/* S5, ported onto live in CR1 (2026-09-21) — A CUSTOMER WINDOW IS "ARRIVE NO EARLIER THAN IT OPENS, AND BE FINISHED BY THE TIME IT CLOSES".
 *
 * Every reader that judges a window is held to the same rule here, because the audit found two that only compared
 * the arrival: the stated-window readiness guard (a 55-minute visit starting at 5:55 read as kept for "1–6 PM") and
 * the mid-day repair. The planner's own fit has held the rule since 5.0H.48B; it is pinned too.
 *
 *   node tests/backend/window-completion.test.mjs
 */
import { fitIntoIntervals } from '../../functions/_lib/optimizer/vendor/optimizer/schedule.ts';
import { statedWindowConflicts } from '../../functions/_lib/order-readiness.mjs';
import { commitmentInterval } from '../../functions/_lib/commitments.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

console.log('\n== the planner (schedule.ts) ==');
{
  const tenToTwo = [{ start: 600, end: 840 }];
  eq('arriving at 9:30 waits until 10:00', fitIntoIntervals(tenToTwo, 570, 45), 600);
  eq('arriving at 1:15 with a 45-minute visit finishes at 2:00: kept', fitIntoIntervals(tenToTwo, 795, 45), 795);
  eq('arriving at 1:16 finishes after 2:00: not kept', fitIntoIntervals(tenToTwo, 796, 45), null);
  eq('arriving at 1:59 (inside the window) is NOT kept for a 45-minute visit', fitIntoIntervals(tenToTwo, 839, 45), null);
  eq('two windows: too late for the first, served in the second', fitIntoIntervals([{ start: 540, end: 600 }, { start: 900, end: 1080 }], 580, 55), 900);
}

console.log('\n== the stated-window readiness guard (order-readiness) ==');
{
  const o = { id: 'o1', customer_name: 'C', time_window: '1:00pm-6:00pm', time_commitment: '' };
  const byId = new Map([['o1', o]]);
  const at = (min, svc) => statedWindowConflicts([{ driver_id: 'd', stops: [{ order_id: 'o1', planned_arrival_min: min, service_minutes: svc }] }], byId).length;
  eq('arrive 1:00, 55 minutes: kept', at(780, 55), 0);
  eq('arrive 5:05, 55 minutes, finish 6:00: kept', at(1025, 55), 0);
  eq('arrive 5:55 (inside) but finish 6:50: a conflict', at(1075, 55), 1);
  eq('arrive 12:30, before it opens: a conflict', at(750, 30), 1);
}

console.log('\n== the words the rule is written from ==');
{
  const iv = commitmentInterval('10:00am-2:00pm');
  eq('10–2 opens at 600 and closes at 840', [iv.start, iv.end], [600, 840]);
  eq('latest arrival for a 45-minute visit is 1:15 PM', iv.end - 45, 795);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
