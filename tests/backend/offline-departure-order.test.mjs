/* OS1 REVIEW B1 — NO SIGNAL AT THE BARN, THE ORDINARY WAY (2026-09-27).
 *
 * The routine case: a driver ticks his whole checklist with no signal, taps LEAVE THE BARN with no
 * signal, and drives. When a bar comes back the phone replays both. The integration build fired the
 * three barn outboxes at once, so the departure reached the server BEFORE the ticks; the server read
 * an empty checklist and refused it; the phone marked it refused (or, since the refusal's details
 * never reached it, dropped it) and never asked again. No departure was recorded unless he noticed
 * and tapped LEAVE ANYWAY, and then the record said he left with fuel and straps outstanding.
 *
 * THIS RUNS THE REAL PHONE MODULE (driver-shared.mjs + driver-sync.mjs) in node, against the dev
 * server, with a switchable network. It holds:
 *
 *   the ordered flush (the one sync() awaits): checklist, then departure, then load events;
 *     the departure is recorded ONCE, at the time of the tap, and NOT as WITH_OUTSTANDING
 *   the race the old sync produced (departure replayed before the ticks): the refusal is not
 *     final; the entry stays queued, the checklist goes up, and the retry records it at the tap
 *   a genuine refusal (nothing ticked) is still final for the phone: refused, and kept with the
 *     tap time for a LEAVE ANYWAY, never replayed on its own
 *   sync() awaits the ordered flush rather than firing the outboxes side by side, and two concurrent
 *     sync() calls on reconnect still record exactly one departure
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/offline-departure-order.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from './_approve-helper.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

console.log('\n== sync() awaits one ordered flush ==');
{
  const shared = readFileSync(join(ROOT, 'driver-shared.mjs'), 'utf8');
  const body = (shared.match(/let barnFlush = null;[\s\S]*?\n}\n/) || [''])[0];
  ok('the ordered flush sends readiness, then departures, then load events, each awaited',
     /await flushReadiness\(\);[\s\S]*await flushDepartures\(\);[\s\S]*await flushLoadEvents\(\);/.test(body), body.slice(0, 300));
  const sync = (shared.match(/async function sync\(\{ manual = false[^}]*\} = \{\}\) \{[\s\S]*?\n}\n/) || [''])[0];
  ok('sync() awaits it', /await flushBarnOutboxes\(\)/.test(sync));
  ok('  and no longer fires the three outboxes side by side',
     !/\n\s*flushDepartures\(\);\s*\n\s*flushLoadEvents\(\);\s*\n\s*flushReadiness\(\);/.test(sync));
}

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const realFetch = globalThis.fetch.bind(globalThis);
const call = async (path, { method, body, token } = {}) => {
  const res = await realFetch(API + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (token || ADMIN), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\n   (no dev server — the phone half of this suite needs one)');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 6473, count: 1 });
const stamp = String(Date.now()).slice(-6);
const mk = async (label) => {
  const d = await call('/api/operator/drivers', { body: { display_name: 'ZZ Nosignal ' + label + ' ' + stamp,
    phone: '(555) 017-' + String(Math.floor(Math.random() * 9000) + 1000),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  await giveTruck(call, d.data.driver_id, { capacity_juniors: 8 });
  await call('/api/operator/availability', { body: { date: DAY, driver_id: d.data.driver_id,
    response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
  const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL',
    submission_id: 'nosig-' + stamp + label, customer_name: 'ZZ Nosignal Cust ' + label + ' ' + stamp,
    phone: '(555) 018-' + String(Math.floor(Math.random() * 9000) + 1000),
    address: '4' + label.charCodeAt(0) + ' Quietbarn Rd ' + stamp + ', Cumming', service: 'STACKED',
    requested_date: DAY, time_window: '8:00am-6:00pm', items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  await call('/api/operator/route-pins', { body: { date: DAY, order_id: o.data.order_id, action: 'ASSIGN',
    driver_id: d.data.driver_id } });
  return { driverId: d.data.driver_id, token: d.data.device_token };
};
const A = await mk('A'), B = await mk('B'), C = await mk('C'), D = await mk('D');
const approved = await approveDay(call, DAY);
ok('the fixture day is approved and sent', approved.ok, approved.data);
const routeOf = async (t) => ((await call('/api/driver/route/current?date=' + DAY, { token: t })).data || {}).route?.route_id || null;
A.route = await routeOf(A.token); B.route = await routeOf(B.token); C.route = await routeOf(C.token);
D.route = await routeOf(D.token);
ok('each driver has a route', !!A.route && !!B.route && !!C.route && !!D.route, [A.route, B.route, C.route, D.route]);

/* ---- the phone: localStorage, and a network that can be switched off ---- */
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => store.clear(),
  key: (i) => [...store.keys()][i] ?? null,
  get length() { return store.size; }
};
let offline = true;
globalThis.fetch = async (url, opts) => {
  if (offline) throw new TypeError('fetch failed');
  const u = String(url);
  return realFetch(/^https?:/.test(u) ? u : API + u, opts);
};
const TOKEN_KEY = 'hsfDriverDeviceToken_v1';
const DEPQ_KEY = 'hsfDepartureQueue_v1';
let generation = 0;
/* One phone per driver: a fresh module instance, booted with that driver's credential. The config
   in driver-sync.mjs is shared, and each boot re-points it at the booting phone's token. */
const phoneFor = async (drv) => {
  store.clear();
  store.set(TOKEN_KEY, drv.token);
  const url = pathToFileURL(join(ROOT, 'driver-shared.mjs')).href + '?phone=' + (++generation);
  return (await import(url)).default;
};
const requiredItems = async (drv) => ((await call('/api/driver/readiness?date=' + DAY, { token: drv.token })).data.items || [])
  .filter((i) => !i.optional).map((i) => i.key);
const departure = async (drv) => (await call('/api/driver/readiness?date=' + DAY, { token: drv.token })).data || {};
const auditsFor = async (route) => ((await call('/api/operator/export?entity=audit_log')).data.rows || [])
  .filter((r) => r.entity_id === route).map((r) => r.action);
const tapTime = () => { try { return (JSON.parse(store.get(DEPQ_KEY) || '[]')[0] || {}).clientDepartedAt || null; } catch { return null; } };
const queue = () => { try { return JSON.parse(store.get(DEPQ_KEY) || '[]'); } catch { return []; } };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('\n== A: everything ticked with no signal, LEAVE THE BARN with no signal, then a bar ==');
{
  const phone = await phoneFor(A);
  const items = await requiredItems(A);
  offline = true;
  for (const k of items) await phone.confirmReadiness(k, { date: DAY, routeId: A.route });
  const left = await phone.leaveBarn({ routeId: A.route, date: DAY });
  ok('the tap with no signal is queued, not lost', left.offline === true && queue().length === 1, queue());
  const tapped = tapTime();
  ok('  with the phone time of the tap', !!tapped, tapped);
  await pause(1500);
  offline = false;
  await phone.flushBarnOutboxes();
  const dep = await departure(A);
  ok('the departure is recorded', dep.departed === true, dep);
  eq('  at the time of the tap, not the time the bar came back', dep.departed_at, tapped);
  const actions = await auditsFor(A.route);
  ok('  and NOT as a departure with things outstanding', !actions.includes('ROUTE_DEPARTED_WITH_OUTSTANDING'), actions);
  eq('  recorded once', actions.filter((a) => a === 'ROUTE_DEPARTED').length, 1);
  eq('the queue is empty', queue().length, 0);
  await phone.flushBarnOutboxes();
  eq('a second sync changes nothing', (await departure(A)).departed_at, tapped);
}

console.log('\n== B: the old race, departure replayed before the ticks: not final, retried after them ==');
{
  const phone = await phoneFor(B);
  const items = await requiredItems(B);
  offline = true;
  for (const k of items) await phone.confirmReadiness(k, { date: DAY, routeId: B.route });
  await phone.leaveBarn({ routeId: B.route, date: DAY });
  const tapped = tapTime();
  await pause(1500);
  offline = false;
  /* Exactly what the unordered sync did: the departure first. */
  await phone.flushDepartures();
  eq('the server had not seen the checklist, so it did not record a departure', (await departure(B)).departed, false);
  const q = queue();
  ok('  but the phone did NOT take that as a refusal: still queued, not refused, same tap time',
     q.length === 1 && q[0].refused === false && q[0].clientDepartedAt === tapped, q);
  eq('  and it still counts as waiting to go up', phone.departureQueueSize(), 1);
  await phone.flushBarnOutboxes();
  const dep = await departure(B);
  ok('once the checklist is up the departure is recorded', dep.departed === true, dep);
  eq('  at the time of the tap', dep.departed_at, tapped);
  const actions = await auditsFor(B.route);
  ok('  as a clean departure, not WITH_OUTSTANDING', !actions.includes('ROUTE_DEPARTED_WITH_OUTSTANDING'), actions);
  eq('  recorded once', actions.filter((a) => a === 'ROUTE_DEPARTED').length, 1);
}

console.log('\n== B, concurrent: two sync() calls on reconnect still record exactly one departure ==');
{
  /* sync() needs the app it reports to. A minimal one: an empty shift the route installs into. */
  const shift = { stops: [], sharedRoute: null };
  globalThis.window = { HSFApp: { getShift: () => shift, routeShape: () => ({}), render() {}, renderIfIdle() {}, toast() {},
    newStop: (seed) => ({ ...seed, flow: {}, result: {} }),
    replaceStops: (stops, sharedRoute) => { shift.stops = stops; shift.sharedRoute = sharedRoute; } },
    addEventListener() {}, matchMedia: () => ({ matches: false }) };
  globalThis.document = { addEventListener() {}, visibilityState: 'hidden', getElementById: () => null,
    querySelector: () => null, activeElement: null };
  const phone = await phoneFor(D);
  const items = await requiredItems(D);
  offline = true;
  for (const k of items) await phone.confirmReadiness(k, { date: DAY, routeId: D.route });
  await phone.leaveBarn({ routeId: D.route, date: DAY });
  const tapped = tapTime();
  ok('the tap is queued with no signal', !!tapped && queue().length === 1, queue());
  await pause(1500);
  offline = false;
  const both = await Promise.all([phone.sync({ manual: false }).catch((e) => ({ threw: String(e) })),
    phone.sync({ manual: false }).catch((e) => ({ threw: String(e) }))]);
  ok('both syncs return without throwing', both.every((r) => r && !r.threw), both);
  const dep = await departure(D);
  eq('the syncs themselves recorded the departure, at the tap', dep.departed_at, tapped);
  const actions = await auditsFor(D.route);
  eq('  exactly one ROUTE_DEPARTED', actions.filter((a) => a === 'ROUTE_DEPARTED').length, 1);
  ok('  and no WITH_OUTSTANDING', !actions.includes('ROUTE_DEPARTED_WITH_OUTSTANDING'), actions);
  eq('the queue is empty', queue().length, 0);
  await Promise.all([phone.sync({ manual: false }).catch(() => null), phone.flushBarnOutboxes(), phone.flushDepartures()]);
  eq('another burst of syncs and flushes adds nothing', (await auditsFor(D.route)).filter((a) => a === 'ROUTE_DEPARTED').length, 1);
  delete globalThis.window; delete globalThis.document;
}

console.log('\n== C: nothing ticked, LEAVE THE BARN with no signal: a real refusal stays a refusal ==');
{
  const phone = await phoneFor(C);
  offline = true;
  await phone.leaveBarn({ routeId: C.route, date: DAY });
  const tapped = tapTime();
  offline = false;
  await phone.flushBarnOutboxes();
  eq('no departure is recorded on the phone\'s own say-so', (await departure(C)).departed, false);
  const q = queue();
  ok('  the entry is kept, refused, with the tap time for a LEAVE ANYWAY',
     q.length === 1 && q[0].refused === true && q[0].clientDepartedAt === tapped, q);
  await phone.flushBarnOutboxes();
  eq('  and it is not replayed on its own', (await departure(C)).departed, false);
  const res = await phone.leaveBarn({ routeId: C.route, date: DAY, leavingAnyway: true });
  ok('LEAVE ANYWAY records it', res.ok === true, res);
  eq('  at the original tap time', (await departure(C)).departed_at, tapped);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
