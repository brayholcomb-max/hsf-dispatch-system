/* A STOP TYPED ON THIS PHONE NEVER JOINS ANOTHER DAY'S ROUTE (livefix-3-store-4, Driver 4.20.14 / hsf-driver-v80).
 *
 * Tobin, Thursday 2026-10-15. Thursday's route stayed a draft, so his phone had none; at 6:48 PM Eastern the
 * phone reported one local stop (device_readiness stop_count_local 0 -> 1) with no route on it: Add a stop puts
 * a blank stop on the phone the moment it is tapped. Friday's route (ONE customer) arrived at 9:17 PM and
 * applyRouteSync installed it AROUND that stop, because every stop without a sharedOrderId was kept as "a stop
 * the driver added". Home said 0 of 2 stops; the readiness check said STOP_COUNT_MISMATCH (server 1, phone 2).
 *
 * This suite holds, on driver-sync.mjs (pure, no server):
 *   1. Tobin's exact case: the INSTALL leaves the route's one stop, not two (fails on 7e27767d);
 *   2. the day is Georgia's: a stop typed at 9 PM Eastern on the 15th is the 15th's, though UTC says the 16th;
 *   3. a stop typed for THIS route (while the phone held it, or on its own day) stays;
 *   4. a stop the driver started is never dropped, whatever day it came from;
 *   5. a phone that already holds the route with the stray stop in it (UP TO DATE, nothing applied) is tidied;
 *   6. app.js tags a hand-added stop with its route and day, and takes back a start from before the route's day.
 *
 *   node tests/backend/stray-stop-route-day.test.mjs */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planRouteSync, applyRouteSync, stopStarted } from '../../driver-sync.mjs';
import * as sync from '../../driver-sync.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let passes = 0, failures = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* The app's own stop id: 's' + Date.now() in base 36 + five random characters. */
const idAt = (iso) => 's' + Date.parse(iso).toString(36) + 'q7k2m';
const blank = (iso, extra = {}) => ({ id: idAt(iso), name: '', address: '', phone: '', status: 'PENDING',
  flow: { step: 'navigate' }, result: {}, ...extra });
const ROUTE = { route_id: 'rte_zz_friday', route_date: '2026-10-16', version: 1, load_count: 1 };
const remote = (stops = 1) => ({ route: ROUTE, stops: Array.from({ length: stops }, (_, i) => ({
  stop_id: 'stp_zz_' + i, order_id: 'ord_zz_' + i, stop_sequence: i + 1, load_index: 1, status: 'PENDING',
  snapshot: { customer_name: 'ZZ Customer ' + i, address: '1 Invented Ln', service: 'STACKED', items: [] } })) });
let n = 0;
const makeStop = () => ({ id: 'snew' + (n++), name: '', status: 'PENDING', flow: { step: 'navigate' }, result: {} });

console.log('\n== 1. Tobin: a blank stop typed Thursday with no route, then Friday\'s one-customer route arrives ==');
try {
  const local = { stops: [blank('2026-10-15T22:48:00Z')], sharedRoute: null, startedAt: Date.parse('2026-10-15T22:47:00Z') };
  const plan = planRouteSync(local, remote(1));
  eq('the first download is an INSTALL', plan.action, 'INSTALL');
  const applied = applyRouteSync(local, remote(1), plan, makeStop);
  eq('the phone holds exactly the route\'s stops (1, not 2)', applied.stops.length, 1);
  eq('  and it is the route\'s customer', applied.stops.map((s) => s.sharedOrderId), ['ord_zz_0']);
  eq('  the summary says one stray stop went', applied.summary.droppedLocal, 1);
} catch (e) { ok('section threw: ' + e.message, false); }

console.log('\n== 2. the business day is Georgia\'s, not a UTC slice ==');
try {
  eq('a stop typed at 9:30 PM Eastern on the 15th is the 15th\'s', sync.localStopAddedDay(blank('2026-10-16T01:30:00Z')), '2026-10-15');
  const local = { stops: [blank('2026-10-16T01:30:00Z')], sharedRoute: null };
  const applied = applyRouteSync(local, remote(1), planRouteSync(local, remote(1)), makeStop);
  eq('  so Friday\'s route does not take it in', applied.stops.length, 1);
  eq('businessDayOf 2026-10-16T03:59Z is still the 15th', sync.businessDayOf(Date.parse('2026-10-16T03:59:00Z')), '2026-10-15');
  eq('businessDayOf 2026-10-16T04:01Z is the 16th', sync.businessDayOf(Date.parse('2026-10-16T04:01:00Z')), '2026-10-16');
} catch (e) { ok('section threw: ' + e.message, false); }

console.log('\n== 3. a stop typed for THIS route stays ==');
try {
  const sameRoute = blank('2026-10-15T23:00:00Z', { name: 'Neighbour', localRouteId: 'rte_zz_friday', addedOnDay: '2026-10-15' });
  const onTheDay = blank('2026-10-16T13:05:00Z', { name: 'Walk-up' });
  const taggedDay = blank('2026-10-16T13:10:00Z', { name: 'Typed before the route came', localRouteId: '', addedOnDay: '2026-10-16' });
  const otherRoute = blank('2026-10-16T13:15:00Z', { name: 'Old route', localRouteId: 'rte_zz_thursday', addedOnDay: '2026-10-16' });
  const local = { stops: [sameRoute, onTheDay, taggedDay, otherRoute], sharedRoute: null };
  const applied = applyRouteSync(local, remote(1), planRouteSync(local, remote(1)), makeStop);
  eq('kept: added while the phone held this route, added on its day (untagged and tagged); gone: another route\'s',
    applied.stops.map((s) => s.name || s.sharedOrderId).sort(),
    ['Neighbour', 'Typed before the route came', 'Walk-up', 'ord_zz_0'].sort());
  ok('a stop whose id carries no time and no tag is kept (nothing to judge it by)',
    !sync.staleLocalStop({ id: 'legacy-1', status: 'PENDING', flow: {} }, ROUTE));
} catch (e) { ok('section threw: ' + e.message, false); }

console.log('\n== 4. a started stop is never dropped ==');
try {
  const done = blank('2026-10-14T15:00:00Z', { name: 'Delivered Tuesday', status: 'COMPLETE' });
  const driving = blank('2026-10-14T15:00:00Z', { name: 'On the way', flow: { step: 'parked', startedDriving: true } });
  ok('  (the app counts them started)', stopStarted(done) && stopStarted(driving));
  const local = { stops: [done, driving, blank('2026-10-14T15:00:00Z')], sharedRoute: null };
  const applied = applyRouteSync(local, remote(1), planRouteSync(local, remote(1)), makeStop);
  eq('the two started stops stay, the blank unstarted one goes', applied.stops.map((s) => s.name || s.sharedOrderId).sort(),
    ['Delivered Tuesday', 'On the way', 'ord_zz_0'].sort());
} catch (e) { ok('section threw: ' + e.message, false); }

console.log('\n== 5. a phone that already holds the route with the stray stop in it ==');
try {
  const first = applyRouteSync({ stops: [], sharedRoute: null }, remote(1), planRouteSync({ stops: [], sharedRoute: null }, remote(1)), makeStop);
  const held = { stops: first.stops.concat([blank('2026-10-15T22:48:00Z')]), sharedRoute: first.sharedRoute };
  eq('the server route is unchanged, so a sync plans UP TO DATE (nothing would ever be applied)',
    planRouteSync(held, remote(1)).action, 'UP_TO_DATE');
  const pruned = sync.pruneStaleLocalStops(held);
  eq('pruneStaleLocalStops takes the stray stop off', [pruned.dropped, pruned.stops.length], [1, 1]);
  eq('a shift with no route is never pruned', sync.pruneStaleLocalStops({ stops: [blank('2026-10-15T22:48:00Z')], sharedRoute: null }).dropped, 0);
  const shared = readFileSync(join(ROOT, 'driver-shared.mjs'), 'utf8');
  const syncFn = shared.slice(shared.indexOf('async function sync('), shared.indexOf('const result = await checkForAssignedRoute(shift);'));
  ok('driver-shared sync() prunes before it asks the server (so it happens with no signal too)',
    /pruneStaleLocalStops\(held\)/.test(syncFn) && /a\.replaceStops\(pruned\.stops\)/.test(syncFn));
} catch (e) { ok('section threw: ' + e.message, false); }

console.log('\n== 6. app.js: the tag, and a start from before the route\'s day ==');
try {
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const addStop = app.slice(app.indexOf("'add-stop': function"), app.indexOf("'delete-stop': function"));
  ok('Add a stop tags the stop with the route the phone holds and Georgia\'s day',
    /s\.localRouteId = sharedRouteId\(\)/.test(addStop) && /s\.addedOnDay = bizToday\(\)/.test(addStop));
  const stale = app.slice(app.indexOf('function staleStart()'), app.indexOf('function markShiftStarted()'));
  ok('a start is stale only when its day is BEFORE the held route\'s day and HSF has no departure for it',
    /sd < rd/.test(stale) && /departureFor\(sharedRouteId\(\), rd\)\.recorded/.test(stale));
  ok('  it clears the start, the start notice, the chosen no-route day and the start-list ticks',
    /shift\.startedAt = null/.test(stale) && /shift\.startRouteSent = false/.test(stale) &&
    /shift\.manualMode = false/.test(stale) && /shift\.startChecklist = \{\}/.test(stale));
  const replace = app.slice(app.indexOf('replaceStops: function'), app.indexOf('render: function () { render(); }'));
  ok('installing a route retires a stale start', /retireStaleStart\(\)/.test(replace));
  const home = app.slice(app.indexOf('Screens.home = function'), app.indexOf("var primary;", app.indexOf('Screens.home = function')));
  ok('Home retires a stale start before it reads anything', /retireStaleStart\(\)/.test(home));
  ok('no business-day decision here reads a UTC slice', !/toISOString\(\)\.slice\(0, ?10\)/.test(stale) &&
    /HSFBusinessDate\.today\(\)/.test(app.slice(app.indexOf('function bizToday()'), app.indexOf('function heldRouteDate()'))));
  for (const act of ["'start-route-now'", "'mark-startroute-sent'", "'load-left-barn'"]) {
    const body = app.slice(app.indexOf(act + ': function'), app.indexOf(act + ': function') + 1400);
    ok(act + ' refuses a route for a later day and marks the start through markShiftStarted()',
      /routeDayAhead\(\)/.test(body) && /markShiftStarted\(\)/.test(body) && !/if \(!shift\.startedAt\) shift\.startedAt = Date\.now\(\)/.test(body));
  }
  const notice = app.slice(app.indexOf("'mark-startroute-sent': function"), app.indexOf("'mark-startroute-sent': function") + 900);
  ok('a start notice with no route on the phone (and no chosen no-route day) is refused', /!t0\.hasRoute && !shift\.manualMode/.test(notice));
} catch (e) { ok('section threw: ' + e.message, false); }

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
