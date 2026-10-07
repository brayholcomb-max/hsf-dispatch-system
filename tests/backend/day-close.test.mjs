/* THE DAY IS OVER WHEN SOMEBODY SAYS SO (5.0H.66).

   Three things used to claim to be the end of a Saturday, and every one of them
   was an accident:

     A NAVIGATION      "End route" wrote RETURNED_TO_BARN. The driver was in a
                       driveway looking to see what was left.
     A COMMUNICATION   "Copy" on the route-complete message emitted
                       ROUTE_COMPLETE and ended location sharing.
     AN INFERENCE      The server said CLOSED the moment the last stop went
                       COMPLETE — with closed_at null and HSF's cash still in
                       somebody's truck.

   This suite is about the fourth thing, which is the only true one: a person
   confirming where they actually are, and then closing the day.

   Synthetic data only. No real customer, address, phone or payment.
*/

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  RETURN_KINDS, HANDOFF_STATES, closeRefusal, recordedLate,
  learnableReturnAt, saysAboutOpenCloseout
} from '../../functions/_lib/day-close.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const ROUTE = { id: 'rte_zz', driver_id: 'drv_zz', route_date: '2026-09-05' };
const ALL_SETTLED = { total: 3, settled: 3 };
const GOOD = { return_kind: 'BARN' };

/* ==========================================================================
   1. A CLOSE MAY NOT RECORD SOMETHING UNTRUE
   ========================================================================== */

console.log('\n== every customer is answered for before the day closes ==');
{
  const r = closeRefusal({ route: ROUTE, driverId: 'drv_zz',
    stops: { total: 3, settled: 2 }, body: GOOD });
  ok('an open stop refuses the close', !!r && r.reason === 'STOPS_UNRESOLVED', r);
  eq('  and it says how many', r.open, 1);
  ok('  in words a driver can act on', /still open/i.test(r.says), r.says);
  /* THE SERVER COUNTS ITS OWN ROWS. A phone that says "3 of 3" over a route
     with an open stop does not get to close the day on its own arithmetic. */
  const lie = closeRefusal({ route: ROUTE, driverId: 'drv_zz',
    stops: { total: 4, settled: 1 },
    body: { ...GOOD, stops_total: 4, stops_settled: 4 } });
  ok('  and the phone cannot talk its way past it',
     !!lie && lie.reason === 'STOPS_UNRESOLVED', lie);

  ok('all settled passes',
     closeRefusal({ route: ROUTE, driverId: 'drv_zz', stops: ALL_SETTLED, body: GOOD }) === null);
}

console.log('\n== the return is confirmed, never assumed ==');
{
  const r = closeRefusal({ route: ROUTE, driverId: 'drv_zz', stops: ALL_SETTLED, body: {} });
  ok('no return kind refuses the close', !!r && r.reason === 'RETURN_NOT_CONFIRMED', r);
  ok('  and asks for the fact rather than naming a field',
     /where the truck ended up/i.test(r.says), r.says);

  const bad = closeRefusal({ route: ROUTE, driverId: 'drv_zz', stops: ALL_SETTLED,
    body: { return_kind: 'PROBABLY' } });
  ok('an invented place is refused', !!bad && bad.reason === 'BAD_RETURN_KIND', bad);

  /* A HANDOFF HAS A NAME. "Not the barn" does not help anybody find HSF's cash
     or HSF's wood on Monday morning. */
  const nameless = closeRefusal({ route: ROUTE, driverId: 'drv_zz', stops: ALL_SETTLED,
    body: { return_kind: 'HANDOFF' } });
  ok('a hand-off with no place is refused',
     !!nameless && nameless.reason === 'HANDOFF_NEEDS_A_PLACE', nameless);
  ok('  and says why it matters',
     /wood and the money can be found/i.test(nameless.says), nameless.says);
  ok('a hand-off with a place is accepted',
     closeRefusal({ route: ROUTE, driverId: 'drv_zz', stops: ALL_SETTLED,
       body: { return_kind: 'HANDOFF', return_label: "ZZ teammate's driveway" } }) === null);
  ok('  and whitespace is not a place',
     !!closeRefusal({ route: ROUTE, driverId: 'drv_zz', stops: ALL_SETTLED,
       body: { return_kind: 'HANDOFF', return_label: '   ' } }));
}

console.log('\n== an exception has to say what happened ==');
{
  const r = closeRefusal({ route: ROUTE, driverId: 'drv_zz', stops: ALL_SETTLED,
    body: { ...GOOD, money_handoff: 'EXCEPTION' } });
  ok('EXCEPTION with no note is refused',
     !!r && r.reason === 'EXCEPTION_NEEDS_A_REASON', r);
  ok('  and asks for it in plain words', /what happened/i.test(r.says), r.says);
  ok('EXCEPTION with a note is accepted',
     closeRefusal({ route: ROUTE, driverId: 'drv_zz', stops: ALL_SETTLED,
       body: { ...GOOD, money_handoff: 'EXCEPTION',
               money_note: 'ZZ synthetic: cash is in the truck overnight' } }) === null);
  ok('DONE needs no note',
     closeRefusal({ route: ROUTE, driverId: 'drv_zz', stops: ALL_SETTLED,
       body: { ...GOOD, money_handoff: 'DONE', property_handoff: 'DONE' } }) === null);
  /* NO THIRD VALUE, AND NO DEFAULTING TO DONE. A checklist nobody ticked is
     missing, not finished. */
  ok('an invented handoff answer is refused',
     !!closeRefusal({ route: ROUTE, driverId: 'drv_zz', stops: ALL_SETTLED,
       body: { ...GOOD, money_handoff: 'PROBABLY' } }));
  eq('there are exactly two answers', HANDOFF_STATES.join(','), 'DONE,EXCEPTION');
  ok('missing is allowed and is not DONE',
     closeRefusal({ route: ROUTE, driverId: 'drv_zz', stops: ALL_SETTLED,
       body: GOOD }) === null);
}

console.log('\n== somebody else\'s route is not yours to close ==');
{
  const r = closeRefusal({ route: ROUTE, driverId: 'drv_other', stops: ALL_SETTLED, body: GOOD });
  ok('refused by owner', !!r && r.reason === 'NOT_YOUR_ROUTE', r);
  ok('no route at all is refused',
     !!closeRefusal({ route: null, driverId: 'drv_zz', stops: ALL_SETTLED, body: GOOD }));
}

/* ==========================================================================
   2. A LATE CLOSE IS KEPT, AND IS NOT A SATURDAY
   ========================================================================== */

console.log('\n== closing yesterday tonight is real, and is marked ==');
{
  ok('same-day close is not late',
     recordedLate({ routeDate: '2026-09-05', closedAt: '2026-09-05T22:40:00Z' }) === false);
  /* CONRAD'S EXACT SHAPE: 5 September closed on 6 September. */
  ok('next-day close is late',
     recordedLate({ routeDate: '2026-09-05', closedAt: '2026-09-06T21:19:24Z' }) === true);
  ok('missing data is not asserted to be late',
     recordedLate({ routeDate: '', closedAt: '2026-09-06T21:19:24Z' }) === false);
  /* THE GEORGIA DAY, NOT THE UTC DAY (2026-10-06). 9:30 PM Eastern on the route's own Saturday is
     01:30Z the next UTC day; comparing the UTC date marked every evening close late, which threw the
     return out of learning. Just after midnight Eastern is the next day and is late. */
  ok('an evening close on the same Georgia day is not late',
     recordedLate({ routeDate: '2026-09-05', closedAt: '2026-09-06T01:30:00Z' }) === false);
  ok('a close after midnight Georgia time is late',
     recordedLate({ routeDate: '2026-09-05', closedAt: '2026-09-06T04:30:00Z' }) === true);
}

console.log('\n== what the learning layer is allowed to call a shift end ==');
{
  const sameDay = { delivery_date: '2026-09-05', recorded_late: 0,
    return_kind: 'BARN', return_at: '2026-09-05T18:12:00Z' };
  eq('an ordinary same-day barn return is eligible',
     learnableReturnAt(sameDay), '2026-09-05T18:12:00Z');

  /* A HANDOFF STILL ENDS A DAY. It is a different place, not a lesser fact. */
  eq('a same-day hand-off is eligible too',
     learnableReturnAt({ ...sameDay, return_kind: 'HANDOFF' }), '2026-09-05T18:12:00Z');

  /* THE ONE THAT WOULD HAVE PAID CONRAD FOR TWENTY-EIGHT HOURS. */
  eq('a close recorded the next day is NOT eligible',
     learnableReturnAt({ delivery_date: '2026-09-05', recorded_late: 1,
       return_kind: 'BARN', return_at: '2026-09-06T21:19:24Z' }), null);
  eq('  nor is a return stamped on another day, however the row is flagged',
     learnableReturnAt({ delivery_date: '2026-09-05', recorded_late: 0,
       return_kind: 'BARN', return_at: '2026-09-06T09:00:00Z' }), null);
  eq('a day nobody closed has no end', learnableReturnAt(null), null);
  eq('  nor does a close with no return recorded',
     learnableReturnAt({ delivery_date: '2026-09-05', recorded_late: 0,
       return_kind: 'NOT_RECORDED', return_at: null }), null);
}

/* ==========================================================================
   3. THE THREE FALSE AUTHORITIES ARE GONE FROM THE SOURCE
   ========================================================================== */

const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
/* THE CODE, NOT THE COMMENTARY. These handlers are heavily commented with the
   names of the very events they must no longer emit — the comment explaining
   why RETURNED_TO_BARN was removed contains the string RETURNED_TO_BARN. A scan
   that reads comments would fail on a correct fix, which is the same
   self-match the privacy scanner hit in 5.0H.61. */
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
const handler = (name) => {
  const i = app.indexOf("'" + name + "': function");
  if (i === -1) return '';
  return stripComments(app.slice(i, i + 2600));
};

console.log('\n== navigating to the closeout screen records nothing ==');
{
  const body = handler('goto-endroute');
  ok('the handler exists', body.length > 0);
  ok('it does not write a return time', !/returnedAt\s*=/.test(body), body.slice(0, 400));
  ok('it does not emit a barn arrival', !/RETURNED_TO_BARN/.test(body), body.slice(0, 400));
  ok('it does not save the shift', !/saveShift\(\)/.test(body), body.slice(0, 400));
  ok('  it navigates and nothing else', /go\('endroute'\)/.test(body));
}

console.log('\n== copying a message is not finishing a day ==');
{
  for (const name of ['routecomplete-copy', 'routecomplete-share']) {
    const body = handler(name);
    ok(name + ' exists', body.length > 0);
    ok('  it does not emit ROUTE_COMPLETE', !/sharedMirror\('ROUTE_COMPLETE'/.test(body));
    ok('  it does not end location sharing', !/endLocationSharing/.test(body));
  }
  /* AND SOMETHING STILL ENDS IT. Removing the false authority must not leave a
     driver's phone sharing their location all evening. */
  const fin = handler('finish-day');
  ok('the day close ends location sharing instead',
     /endLocationSharing\('DAY_CLOSED'\)/.test(fin), fin.slice(0, 200));
}

console.log('\n== the return is its own action, taken where it is true ==');
{
  ok('there is a barn confirmation', /'confirm-return-barn'/.test(app));
  ok('there is a hand-off confirmation', /'confirm-return-handoff'/.test(app));
  const rec = stripComments(app.slice(app.indexOf('function recordReturn'),
    app.indexOf('function recordReturn') + 900));
  ok('the barn writes RETURNED_TO_BARN', /RETURNED_TO_BARN/.test(rec), rec.slice(0, 300));
  ok('  and a hand-off writes RETURNED_TO_HANDOFF', /RETURNED_TO_HANDOFF/.test(rec));
  /* THE WHOLE POINT. A hand-off may never train a barn arrival. */
  ok('  a hand-off cannot produce a barn event',
     /kind === 'BARN' \? 'RETURNED_TO_BARN' : 'RETURNED_TO_HANDOFF'/.test(rec), rec.slice(0, 600));
  ok('the wording tells them to be there',
     /when you are actually there, not on the way/i.test(app));
}

console.log('\n== the purge fails closed, in the handler ==');
{
  const body = handler('clear-shift');
  ok('it checks for open stops before erasing', /unresolvedStops\(\)/.test(body), body.slice(0, 300));
  ok('  and refuses rather than warning', /return;/.test(body));
  ok('it requires a durable day close', /dayClose\(\)/.test(body) && /dc\.closed/.test(body));
  /* THE RENDER GUARD IS NOT THE GUARD. A deep link, a stale bundle or a future
     refactor all reach the handler directly. */
  const disabledOnly = /btn\('End shift and clear customer data'[^)]*!endDone/.test(app);
  ok('the old checklist-only render guard is gone', !disabledOnly);
}

console.log('\n== a driver is not told the day is closed unless it was written ==');
{
  const shared = readFileSync(join(ROOT, 'driver-shared.mjs'), 'utf8');
  ok('the close is written locally first', /function writeDayClose/.test(shared));
  ok('  and read back to prove it survived',
     /const back = readDayClose\(\);/.test(shared), 'no read-back');
  ok('  a failed write returns null rather than a record',
     /if \(!back \|\| back\.write_key !== rec\.write_key\) return null;/.test(shared));
  ok('  and the driver is told the day is NOT closed',
     /LOCAL_WRITE_FAILED/.test(shared) && /the day is NOT closed/.test(shared));
  ok('it lives outside the shift so clearing cannot destroy it',
     /const DAYCLOSE_KEY = 'hsfDayClose_v1'/.test(shared));
  ok('it carries a write key so a replay is one close',
     /write_key: 'dayclose:'/.test(shared));
  ok('it flushes on the ordinary reconnect', /flushDayClose\(\)\.catch/.test(shared));
  /* BACKGROUND SYNC IS NOT A CORRECTNESS DEPENDENCY. */
  ok('and does not depend on Background Sync',
     !/navigator\.serviceWorker[\s\S]{0,80}sync\.register/.test(shared));
  ok('an offline close stays unsynced rather than being lost',
     /offline: true/.test(shared));
  ok('the waiting state is said in the driver\'s words',
     /DAY CLOSED ON THIS PHONE — WAITING TO SYNC/.test(shared) ||
     /DAY CLOSED ON THIS PHONE — WAITING TO SYNC/.test(app));
}

console.log('\n== the words on the screen are a driver\'s words ==');
{
  /* If a driver has to understand the implementation to close their day, the
     screen failed however green the tests are. */
  const screen = stripComments(app.slice(app.indexOf('Screens.endroute'),
    app.indexOf('Screens.endroute') + 6000));
  for (const jargon of ['event queue', 'cache generation', 'D1', 'VAPID',
                        'service worker', 'idempotent', 'write key', 'localStorage']) {
    ok('no "' + jargon + '" on the closeout screen',
       !new RegExp(jargon.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(screen));
  }
}

console.log('\n== the Operator is told, in a sentence they can send ==');
{
  const w = saysAboutOpenCloseout({ driverFirstName: 'ZZ', stopsSettled: 3, minutesOpen: 140 });
  ok('the headline names the driver and the state',
     /ZZ: DELIVERIES DONE — FINISH DAY STILL OPEN/.test(w.headline), w.headline);
  ok('the detail says why it matters', /cash|shirt|wood/i.test(w.detail), w.detail);
  ok('the action is the text itself, ready to send',
     /FINISH DAY/.test(w.action) && /Text ZZ/.test(w.action), w.action);
  ok('  and it asks rather than accuses', !/why|failed|forgot/i.test(w.action), w.action);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
