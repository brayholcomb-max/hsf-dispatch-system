/* A DAY THAT HAS GONE BY IS NOT A ROUTE TO APPROVE (5.0H.83, Phase 3).
 *
 * FIELD EVIDENCE. On Friday 2026-09-11 a route for Saturday 2026-09-12 was
 * drafted and never approved: the day ran off-app. On Monday 2026-09-14 TODAY
 * still showed Lyle, as a CRITICAL item, "Approve the 2026-09-12 route".
 *
 * deriveObligations raised APPROVE_ROUTE for a draft dated today or tomorrow
 * and nothing ever discharged it once the date passed, so the ask sat on the
 * screen Lyle plans the NEXT Saturday from. An old delivery polluting TODAY is
 * exactly what this pass exists to remove. The past day is a closeout question
 * for Bray, and it stays one; the route row itself is kept as history.
 *
 * THE RULE THIS SUITE HOLDS:
 *   the day before, a draft asks to be approved (HIGH);
 *   on the day, it asks louder (CRITICAL);
 *   the day after, it asks nothing, and asking again does not bring it back;
 *   a draft that is still in its window is left alone;
 *   the route itself is not deleted or changed.
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const { emptyDays } = await import('../fixture-day.mjs');
const DAY = (await emptyDays((p) => req(p).then((r) => r.data), { seed: 8303, count: 1 }))[0];
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const BEFORE = addDays(DAY, -1), AFTER = addDays(DAY, 1), MONDAY = addDays(DAY, 2);
const runStamp = 8303 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
const stamp = String(runStamp).slice(-6);

async function driver(tag) {
  const d = await req('/api/operator/drivers', { body: {
    display_name: 'ZZ Stale ' + tag + ' ' + stamp,
    phone: '(555) 083-' + String(runStamp + tag.length * 17).slice(-4),
    training_status: 'READY', driver_tier: 2 } });
  if (d.status !== 200 || !d.data.driver_id) throw new Error('driver refused: ' + JSON.stringify(d.data));
  return d.data.driver_id;
}
async function draftFor(driverId, date, tag) {
  const o = await req('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'stale-' + stamp + '-' + tag,
    customer_name: 'ZZ Stale Customer ' + tag + ' ' + stamp,
    phone: '(555) 084-' + String(runStamp + tag.length * 29).slice(-4),
    address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
    requested_date: date, expected_home: 'YES',
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  if (o.status !== 200) throw new Error('order refused: ' + JSON.stringify(o.data));
  const a = await req('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: driverId, date } });
  if (a.status !== 200) throw new Error('assign refused: ' + JSON.stringify(a.data));
  const board = await req('/api/operator/routes?date=' + date);
  const route = ((board.data && board.data.routes) || []).find((r) => r.driver_id === driverId);
  if (!route) throw new Error('no draft route for ' + tag);
  return route;
}
async function approvalsOn(date) {
  const t = await req('/api/operator/today?date=' + date);
  if (t.status !== 200) throw new Error('TODAY ' + date + ' → ' + t.status);
  return (t.data.obligations || []).filter((o) => o.type === 'APPROVE_ROUTE');
}
const forRoute = (list, id) => list.filter((o) => o.entity_id === id);

console.log('\n== a draft for ' + DAY + ', never approved ==');
const saturdayDriver = await driver('Sat');
const route = await draftFor(saturdayDriver, DAY, 'sat');
eq('the route is a DRAFT', route.status, 'DRAFT');

const before = forRoute(await approvalsOn(BEFORE), route.id);
eq('the day before, it asks to be approved once', before.length, 1);
eq('  as HIGH', before[0] && before[0].urgency, 'HIGH');

const onTheDay = forRoute(await approvalsOn(DAY), route.id);
eq('on the day, still exactly one ask', onTheDay.length, 1);
eq('  now CRITICAL', onTheDay[0] && onTheDay[0].urgency, 'CRITICAL');

console.log('\n== the day after: it asks nothing ==');
const mondayDriver = await driver('Monday');
const mondayRoute = await draftFor(mondayDriver, MONDAY, 'mon');
const after = await approvalsOn(AFTER);
eq('the past draft no longer asks to be approved', forRoute(after, route.id).length, 0,
  forRoute(after, route.id));
eq('a draft still in its window (tomorrow) is left alone', forRoute(after, mondayRoute.id).length, 1);
const again = await approvalsOn(AFTER);
eq('loading TODAY again does not bring the old ask back', forRoute(again, route.id).length, 0);

console.log('\n== the route itself is history, not deleted ==');
const board = await req('/api/operator/routes?date=' + DAY);
const kept = ((board.data && board.data.routes) || []).find((r) => r.id === route.id);
ok('the route row still exists', !!kept);
eq('  and is still a DRAFT (nothing approved it behind anyone\'s back)', kept && kept.status, 'DRAFT');

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
