/* THE LOAD LIST IS ABOUT ONE ROUTE VERSION (FIELD RELIABILITY SPRINT 1, review fix).
 *
 * THE DEFECT. The Driver app fetched the load list once and kept it until the page reloaded. A
 * driver who opened HSF before the day was approved got an empty list; the route then arrived in
 * the still-open app, and "Load checked against the route" read "The load list covers 0 of 5
 * stops" until a reload. That item has no I HAVE IT (the phone checks it), so LEAVE THE BARN stayed
 * disabled and the only way out was "Leave anyway", which needs signal and records the day as
 * incomplete. It also counted the stops the driver added by hand, which the server never lists,
 * and a /api/driver/load that kept erroring was asked again on every five-second redraw.
 *
 * This drives loadListCheck (driver-shared.mjs, as shipped) with no phone and no server:
 *   1. a list for another route, or an empty one, is refetched once the phone holds a route;
 *   2. only HSF's own, not-CANCELED stops are compared, by stop id;
 *   3. a failing or unhelpful fetch is not repeated for a minute for the same route;
 *   4. when the phone cannot verify (no signal, no usable answer) the driver ticks it himself,
 *      and never while the phone CAN verify.
 * Plus static checks that the fetch path and the screen use it.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), a === b, { expected: b });

/* driver-shared.mjs reads localStorage and navigator as it loads. */
const ls = new Map();
const define = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
define('localStorage', {
  getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)),
  removeItem: (k) => ls.delete(k), key: (i) => [...ls.keys()][i] || null, get length() { return ls.size; }
});
define('navigator', { onLine: false });
const { loadListCheck, LOADS_RETRY_MS } = await import('../../driver-shared.mjs');

const NOW = Date.parse('2026-09-26T11:00:00.000Z');
const hsfStop = (n, over = {}) => ({ sharedStopId: 'stp_' + n, sharedOrderId: 'ord_' + n, status: 'PENDING', ...over });
const handStop = (over = {}) => ({ sharedStopId: '', sharedOrderId: '', status: 'PENDING', name: 'Added by hand', ...over });
const phone = (stops, version = 2) => ({ routeId: 'rte_1', version, stops });
const list = (ids, version = 2, routeId = 'rte_1') => ({
  ok: true, delivery_date: '2026-09-26',
  route: { route_id: routeId, version, load_count: 1 },
  loads: [{ load_index: 1, stops: ids.map((n) => ({ stop_id: 'stp_' + n, order_id: 'ord_' + n })) }]
});
const EMPTY = { ok: true, delivery_date: '2026-09-26', route: null, loads: [] };
const FIVE = [1, 2, 3, 4, 5].map((n) => hsfStop(n));

console.log('\n== 1. the list opened before approval is not the answer about the route that arrived ==');
{
  /* The review's scenario: empty list fetched before approval, route now on the phone. */
  const r = loadListCheck({ loads: EMPTY, attempt: { key: '', at: NOW - 1000 }, phone: phone(FIVE),
    online: true, now: NOW });
  eq('an empty list while the phone holds a route is fetched again', r.fetch, true);
  eq('  immediately, although the empty one was fetched a second ago', r.check.pending, true);
  ok('  and it never says "covers 0 of 5"', !/covers 0 of/.test(r.check.says), r.check.says);
  eq('  and offers no tick while it can still check', !!r.check.human, false);

  const after = loadListCheck({ loads: list([1, 2, 3, 4, 5]), attempt: { key: 'rte_1@2', at: NOW },
    phone: phone(FIVE), online: true, now: NOW });
  eq('once fetched for this route, the phone confirms it itself', after.check.ok, true);
  eq('  and asks nothing more', after.fetch, false);

  const oldVersion = loadListCheck({ loads: list([1, 2, 3], 1), attempt: { key: 'rte_1@1', at: NOW - 1000 },
    phone: phone(FIVE, 2), online: true, now: NOW });
  ok('a list for an older version of the route (GET TODAY\'S ROUTE brought v2) is refetched',
     oldVersion.fetch === true && oldVersion.check.pending === true, oldVersion);
  const otherRoute = loadListCheck({ loads: list([1, 2, 3, 4, 5], 2, 'rte_other'),
    attempt: { key: 'rte_other@2', at: NOW - 1000 }, phone: phone(FIVE), online: true, now: NOW });
  eq('  so is a list for another route', otherRoute.fetch, true);

  const newer = loadListCheck({ loads: list([1, 2, 3, 4, 5], 3), attempt: { key: 'rte_1@2', at: NOW },
    phone: phone(FIVE, 2), online: true, now: NOW });
  eq('a list NEWER than the phone\'s route says the phone is behind', newer.check.ok, false);
  eq('  with the button that fixes it', newer.check.action, 'route-get');
  eq('  and no tick: that is known, not unverifiable', !!newer.check.human, false);

  const unversioned = loadListCheck({ loads: list([1, 2, 3, 4, 5]), attempt: { key: 'rte_1@', at: NOW },
    phone: phone(FIVE, null), online: true, now: NOW });
  eq('a phone route saved without a version is matched by its route id', unversioned.check.ok, true);

  const none = loadListCheck({ loads: null, phone: { routeId: null, stops: [] }, online: true, now: NOW });
  eq('no route on the phone: the route is what is missing', none.check.action, 'route-get');
  eq('  and the load list is not asked for', none.fetch, false);
}

console.log('\n== 2. only HSF\'s own, live stops are compared ==');
{
  const withHand = FIVE.concat([handStop(), handStop({ name: 'Neighbour' })]);
  const r = loadListCheck({ loads: list([1, 2, 3, 4, 5]), attempt: { key: 'rte_1@2', at: NOW },
    phone: phone(withHand), online: true, now: NOW });
  eq('stops the driver added by hand do not fail the check', r.check.ok, true);

  const canceled = FIVE.slice(0, 4).concat([hsfStop(5, { status: 'CANCELED' })]);
  const c = loadListCheck({ loads: list([1, 2, 3, 4]), attempt: { key: 'rte_1@2', at: NOW },
    phone: phone(canceled), online: true, now: NOW });
  eq('a CANCELED stop is not expected on the load list', c.check.ok, true);

  const short = loadListCheck({ loads: list([1, 2, 3]), attempt: { key: 'rte_1@2', at: NOW },
    phone: phone(FIVE), online: true, now: NOW });
  eq('a same-version list that really is missing stops is still caught', short.check.ok, false);
  eq('  in the driver\'s words', short.check.says, 'The load list covers 3 of 5 stops.');
  eq('  with the fix', short.check.action, 'route-get');

  const byOrder = loadListCheck({ loads: list([1, 2, 3, 4, 5]), attempt: { key: 'rte_1@2', at: NOW },
    phone: phone(FIVE.map((s) => ({ ...s, sharedStopId: '' }))), online: true, now: NOW });
  eq('a stop known only by its order still matches', byOrder.check.ok, true);
}

console.log('\n== 3. a failing server is asked once a minute, never on every redraw ==');
{
  const justFailed = { key: 'rte_1@2', at: NOW - 5000 };
  const r = loadListCheck({ loads: null, attempt: justFailed, phone: phone(FIVE), online: true, now: NOW });
  eq('five seconds after a failed fetch for this route: no new fetch', r.fetch, false);
  const later = loadListCheck({ loads: null, attempt: justFailed, phone: phone(FIVE), online: true,
    now: NOW - 5000 + LOADS_RETRY_MS + 1 });
  eq('  a minute later: one more', later.fetch, true);
  ok('  the backoff is a minute, not seconds', LOADS_RETRY_MS >= 60000, LOADS_RETRY_MS);
  const inFlight = loadListCheck({ loads: null, phone: phone(FIVE), online: true, loading: true, now: NOW });
  eq('  and never while one is already in flight', inFlight.fetch, false);
  eq('    which reads as checking', inFlight.check.pending, true);

  /* Simulate the redraw loop: every five seconds for ten minutes, a server that always fails. */
  let attempt = null, fetches = 0;
  for (let t = 0; t <= 600000; t += 5000) {
    const x = loadListCheck({ loads: null, attempt, phone: phone(FIVE), online: true, now: NOW + t });
    if (x.fetch) { fetches++; attempt = { key: 'rte_1@2', at: NOW + t }; }
  }
  ok('ten minutes of five-second redraws against a failing server: about ten fetches, not 120',
     fetches >= 9 && fetches <= 11, fetches);
}

console.log('\n== 4. system truth when it can be verified, the driver when it cannot ==');
{
  const offline = loadListCheck({ loads: null, phone: phone(FIVE), online: false, now: NOW });
  eq('no signal and no list: the driver checks it himself', offline.check.human, true);
  eq('  it is not a pass', offline.check.ok, false);
  ok('  and says why, and what to do', /No signal/.test(offline.check.says) &&
     /LOAD screen/.test(offline.check.fix) && /I HAVE IT/.test(offline.check.fix), offline.check);
  eq('  with nothing to fetch', offline.fetch, false);

  const failed = loadListCheck({ loads: null, attempt: { key: 'rte_1@2', at: NOW - 1000 },
    phone: phone(FIVE), online: true, now: NOW });
  eq('a fetch that failed a moment ago: the driver checks it himself', failed.check.human, true);

  const offlineButKnown = loadListCheck({ loads: list([1, 2, 3, 4, 5]), phone: phone(FIVE),
    online: false, now: NOW });
  eq('no signal but the list for this route was fetched: the phone still answers', offlineButKnown.check.ok, true);
  eq('  and no tick is offered', !!offlineButKnown.check.human, false);

  const canCheck = loadListCheck({ loads: null, phone: phone(FIVE), online: true, now: NOW });
  eq('online and never asked: HSF checks, no tick', !!canCheck.check.human, false);
  eq('  it asks', canCheck.fetch, true);
}

console.log('\n== 5. the shipped fetch path and screen use it ==');
{
  const shared = readFileSync(join(ROOT, 'driver-shared.mjs'), 'utf8');
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('the system check reads loadListCheck', /out\.LOAD_CHECKED = loadListCheck\(/.test(shared));
  ok('the fetch decision reads loadListCheck, not "no list yet"',
     /const due = loadListCheck\(/.test(shared) && /if \(due\.fetch && date\)/.test(shared) &&
     !/if \(!state\.loads && !state\.loadsLoading && date/.test(shared));
  ok('every finished fetch is stamped with the route it asked about',
     /state\.loadsAttempt = \{ key: loadsKey\(asked\.routeId, asked\.version\), at: Date\.now\(\) \}/.test(shared));
  ok('the phone\'s own bands are no longer counted as the load list',
     !/manifestStops/.test(shared));
  ok('the screen draws "checking" while HSF is still asking', /if \(check && check\.pending\) check = null;/.test(app));
  ok('  and I HAVE IT only when the check says it cannot verify',
     /if \(check && check\.human && item\.key === 'LOAD_CHECKED'\)/.test(app));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
