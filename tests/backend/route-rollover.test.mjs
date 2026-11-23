/* ROUTE-ROLLOVER-1 — AN EARLIER DAY NEVER HOLDS TODAY'S ROUTE BACK, AND A ROUTE CHECK NEVER HANGS (Mon 2026-11-23).
 *
 * Production, 7:47 AM ET: Sawyer's phone (native app) asked for his route and HSF served it — route_downloads has
 * rte_156c9addcd55421b9a14 v3 for his device at 12:47:33Z — but the phone kept showing his Sunday 11/15 route and
 * he saw only a loading indicator at the barn. Owner: "this cannot happen at all."
 *
 * WHAT THIS HOLDS (no server, no browser):
 *   the rule      a held route dated BEFORE today gives way to a later, different route from HSF with no tap, finished
 *                 or not; a CLOSED day dated today waits for the Prepare tap (its cash line stays until morning); the
 *                 ROUTE UPDATED tap is kept for a change to today mid-delivery; the phone never goes back to an earlier day
 *   the network   fetchAssignedRoute, driverGet and driverPost keep their deadline running through res.json(): a reply
 *                 whose headers arrive and whose body never does is OFFLINE inside the deadline, not a hang
 *   timedFetch    (driver-shared) the same for every caller that reads res.json() itself
 *   sync()        a throw inside the route check clears the busy flag: the next sync runs instead of answering BUSY
 *
 *   node tests/backend/route-rollover.test.mjs      (~21 s: the deadline checks wait out real 8-12 s timers) */
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* ---- the phone's globals, before either module loads (driver-sync binds fetch at load) ---- */
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); }, clear: () => store.clear(),
  key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; }
};
store.set('hsfDriverDeviceToken_v1', 'dev_token_for_test');
let net = async () => { throw new TypeError('fetch failed'); };
globalThis.fetch = (url, opts) => net(String(url), opts || {});

const S = await import(pathToFileURL(join(ROOT, 'driver-sync.mjs')).href);
const { planRouteSync, replaceFinishedDayPlan, applyRouteSync } = S;

/* ---- a stalled body: headers arrive, the body never does ---- */
const stalled = ({ honourAbort }) => async (url, opts) => ({
  ok: true, status: 200,
  json: () => new Promise((resolve, reject) => {
    if (honourAbort && opts && opts.signal) opts.signal.addEventListener('abort', () => {
      const e = new Error('The operation was aborted.'); e.name = 'AbortError'; reject(e);
    });
  })
});
const answered = (body, status = 200) => async () => ({ ok: status < 400, status, json: async () => body });

const TODAY = '2026-11-23';
const remote = { route: { route_id: 'rte_156c9addcd55421b9a14', route_date: TODAY, version: 3, closed_route_ids: [] },
  stops: [1, 2, 3].map((k) => ({ stop_id: 'stp_t' + k, order_id: 'ord_t' + k, status: 'PENDING', stop_sequence: k, load_index: k === 1 ? 1 : 2,
    snapshot: { name: 'T' + k, address: k + ' Today Rd', pkg: 'JUNIOR' } })) };
const done = (id) => ({ id, sharedStopId: 'stp_' + id, sharedOrderId: 'ord_' + id, status: 'COMPLETE', result: { completedAt: 1, payMethod: 'CASH' }, flow: { serviceStartedAt: 1, etaTextSent: true } });
const openStarted = (id) => ({ id, sharedStopId: 'stp_' + id, sharedOrderId: 'ord_' + id, status: 'PENDING', flow: { etaTextSent: true, startedDriving: true } });
const held = (date, stops, id = 'rte_eb9143bd02834a988833', version = 4) => ({ sharedRoute: { route_id: id, route_date: date, version }, stops });
const notClosed = () => false;
const roll = (phone, r = remote, opts = {}) => replaceFinishedDayPlan(phone, r, planRouteSync(phone, r), { today: TODAY, dayClosed: notClosed, ...opts });
const fresh = () => ({ status: 'PENDING', flow: {} });

console.log('\n== the rule: an earlier day never holds today’s route back ==');
{
  /* Sawyer exactly: Sunday 11/15, three stops delivered, the day closed (on HSF; this phone did not record it). */
  const sawyer = held('2026-11-15', [done('s1'), done('s2'), done('s3')]);
  const p = planRouteSync(sawyer, remote);
  ok('Sawyer: the usual rules see a different route waiting', p.action === 'UPDATE_AVAILABLE' && p.differentRoute === true, p);
  const rep = roll(sawyer, { ...remote, route: { ...remote.route, closed_route_ids: ['rte_eb9143bd02834a988833'] } });
  ok('Sawyer: 11/15 gives way to 11/23 with no tap', !!rep && rep.newDay === true && rep.remove.length === 3, rep);
  const after = applyRouteSync(sawyer, remote, rep, fresh);
  eq('  the phone ends with today’s 3 stops and nothing of 11/15', after.stops.map((x) => x.sharedOrderId), ['ord_t1', 'ord_t2', 'ord_t3']);
  eq('  and today’s route as its route', [after.sharedRoute.route_id, after.sharedRoute.route_date], ['rte_156c9addcd55421b9a14', TODAY]);

  const unfinished = held('2026-11-22', [done('u1'), openStarted('u2')], 'rte_warrick_sun', 1);
  const uRep = roll(unfinished);
  ok('an UNFINISHED earlier day (a started stop open, closed nowhere) gives way too: EARLIER_DAY', !!uRep && uRep.newDayWhy === 'EARLIER_DAY' && uRep.keptBecauseStarted.length === 0, uRep);
  eq('  nothing of it is kept on the route', applyRouteSync(unfinished, remote, uRep, fresh).stops.map((x) => x.sharedOrderId), ['ord_t1', 'ord_t2', 'ord_t3']);
  eq('  a week-old day with untouched stops: NOTHING_STARTED', (roll(held('2026-11-15', [{ id: 'n1', sharedStopId: 'stp_n1', sharedOrderId: 'ord_n1', status: 'PENDING', flow: {} }])) || {}).newDayWhy, 'NOTHING_STARTED');

  const todayClosed = held(TODAY, [done('c1')], 'rte_today', 2);
  const tomorrow = { ...remote, route: { ...remote.route, route_id: 'rte_tomorrow', route_date: '2026-11-24' } };
  /* Owner decision 11/23: a CLOSED day dated today stays until morning (Home's cash line lives on it); only the
     "Prepare for <next day>" tap takes the next route the same evening. */
  eq('a CLOSED day dated today is NOT replaced on its own (the cash line stays until morning)', roll(todayClosed, tomorrow, { dayClosed: () => true }), null);
  eq('  nor when HSF says it closed', roll(todayClosed, { ...tomorrow, route: { ...tomorrow.route, closed_route_ids: ['rte_today'] } }), null);
  eq('  the Prepare tap still takes it', (roll(todayClosed, tomorrow, { dayClosed: () => true, allowToday: true }) || {}).newDayWhy, 'CLOSED_HERE');
  eq('  and the next morning it is an earlier day and goes on its own', (replaceFinishedDayPlan(todayClosed, tomorrow, planRouteSync(todayClosed, tomorrow), { today: '2026-11-24', dayClosed: () => true }) || {}).newDayWhy, 'CLOSED_HERE');

  /* What still waits for USE UPDATED ROUTE: the same day, mid-delivery. */
  const midDay = held(TODAY, [done('m1'), openStarted('m2')], 'rte_156c9addcd55421b9a14', 2);
  const v3 = { ...remote, stops: [...remote.stops, { stop_id: 'stp_m2', order_id: 'ord_m2', status: 'PENDING', stop_sequence: 4, snapshot: { name: 'M', address: '4 Way', pkg: 'JUNIOR' } }] };
  const mPlan = planRouteSync(midDay, v3);
  ok('a new version of TODAY’s route mid-delivery is still a decision (UPDATE_AVAILABLE, same route)', mPlan.action === 'UPDATE_AVAILABLE' && mPlan.differentRoute === false, mPlan);
  eq('  and is never replaced on its own', roll(midDay, v3), null);
  eq('a different route for a later day, while today is open mid-delivery, waits too', roll(held(TODAY, [done('o1'), openStarted('o2')], 'rte_today', 2), tomorrow), null);
  eq('  even with every stop of today done but the day not closed', roll(held(TODAY, [done('o3')], 'rte_today', 2), tomorrow), null);
  eq('the phone never goes BACK to an earlier day', roll(held(TODAY, [done('b1')], 'rte_today', 2), { ...remote, route: { ...remote.route, route_id: 'rte_old', route_date: '2026-11-22' } }, { dayClosed: () => true }), null);
  eq('a phone with no business day of its own does nothing new', replaceFinishedDayPlan(unfinished, remote, planRouteSync(unfinished, remote), { today: '', dayClosed: notClosed }), null);
}

console.log('\n== the network: the deadline covers the body ==');
{
  S.configureSharedData({ enabled: true, baseUrl: '', deviceToken: 'dev_token_for_test', fetchImpl: answered({ ok: true, route: remote.route, stops: remote.stops }) });
  const good = await S.fetchAssignedRoute();
  ok('a normal answer is still the route', good.ok === true && good.remote.route.route_id === 'rte_156c9addcd55421b9a14', good);

  const timed = async (label, fn, maxMs) => {
    const t0 = Date.now();
    const r = await Promise.race([fn(), new Promise((res) => setTimeout(() => res({ HUNG: true }), maxMs + 3000))]);
    const took = Date.now() - t0;
    ok(label + ' (' + took + ' ms)', !r.HUNG && r.ok === false && r.offline === true && took <= maxMs + 1000, r);
  };
  const S2 = await import(pathToFileURL(join(ROOT, 'driver-sync.mjs')).href + '?b=2');
  const S3 = await import(pathToFileURL(join(ROOT, 'driver-sync.mjs')).href + '?b=3');
  const S4 = await import(pathToFileURL(join(ROOT, 'driver-sync.mjs')).href + '?b=4');
  S.configureSharedData({ fetchImpl: stalled({ honourAbort: false }) });
  S2.configureSharedData({ enabled: true, deviceToken: 'dev_token_for_test', fetchImpl: stalled({ honourAbort: true }) });
  S3.configureSharedData({ enabled: true, deviceToken: 'dev_token_for_test', fetchImpl: stalled({ honourAbort: false }) });
  S4.configureSharedData({ enabled: true, deviceToken: 'dev_token_for_test', fetchImpl: stalled({ honourAbort: false }) });
  await Promise.all([
    timed('route check: headers then a body that never comes is OFFLINE inside 8 s, not a hang', () => S.fetchAssignedRoute(), 8250),
    timed('  the same when the abort reaches the body (a real browser)', () => S2.fetchAssignedRoute(), 8250),
    timed('driverGet: a stalled body is OFFLINE inside its deadline', () => S3.fetchMyReferrals(), 8250),
    timed('driverPost: a stalled body is OFFLINE inside its deadline (the write key makes the replay one action)',
      () => S4.correctOrderItems({ routeStopId: 'stp_x', items: [], reason: 't', writeKey: 'wk', expectedRevision: 1 }), 12250)
  ]);
}

console.log('\n== driver-shared: timedFetch and sync() ==');
{
  const shared = (await import(pathToFileURL(join(ROOT, 'driver-shared.mjs')).href)).default;
  /* driver-shared uses the same driver-sync instance as above: hand its route check back to this file's network. */
  S.configureSharedData({ enabled: true, deviceToken: 'dev_token_for_test', fetchImpl: (u, o) => net(String(u), o || {}) });
  /* timedFetch through a caller that reads the body itself: the roster. */
  net = async (url, opts) => ({ ok: true, status: 200, json: () => new Promise((resolve, reject) => {
    if (opts && opts.signal) opts.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); });
  }) });
  const t0 = Date.now();
  const roster = await Promise.race([shared.loadRoster().then((r) => ({ r })), new Promise((res) => setTimeout(() => res({ HUNG: true }), 11000))]);
  ok('timedFetch: a caller reading a stalled body is released inside the deadline (' + (Date.now() - t0) + ' ms)', !roster.HUNG && Date.now() - t0 <= 9500, roster);

  /* sync(): a throw inside the route check must not leave the phone BUSY for ever. */
  const shift = { sharedRoute: null, stops: [] };
  globalThis.window = { HSFApp: { getShift: () => shift, replaceStops: (st, sr) => { shift.stops = st; if (sr) shift.sharedRoute = sr; },
    render() {}, renderIfIdle() {}, toast() {}, saveShift() {}, newStop: () => ({ status: 'PENDING', flow: {} }) } };
  /* A response whose status cannot even be read: the route check rejects. */
  net = async () => ({ ok: true, json: async () => ({ ok: true }), get status() { throw new Error('broken response'); } });
  let first;
  try { first = await shared.sync({ manual: true }); } catch (e) { first = { threw: String(e) }; }
  ok('a route check that throws is a failed sync, not an exception', first && first.ok === false && !first.threw && first.error === 'SYNC_FAILED', first);
  net = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, route: remote.route, stops: remote.stops }) });
  let second;
  try { second = await shared.sync({ manual: true }); } catch (e) { second = { threw: String(e) }; }
  ok('the next sync RUNS (not BUSY) and installs the route', second && second.error !== 'BUSY' && second.ok === true, second);
  eq('  the phone holds today’s route', shift.sharedRoute && (shift.sharedRoute.route_id || shift.sharedRoute.routeId), 'rte_156c9addcd55421b9a14');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
