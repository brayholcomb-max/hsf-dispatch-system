/* OCP1 — TODAY STAYS FAST BY CONSTRUCTION (2026-09-22).
 *
 * Production TODAY took 7.6–8.0 s: 161 D1 round trips at ~45 ms, every one awaited before the next.
 * Timing a CI box would be brittle, so this pins the ARCHITECTURE instead, against the real schema
 * in memory and the real handler:
 *
 *   · reads started together travel as one batch, and a failing one fails alone;
 *   · TODAY's round trips do not grow with the number of customers owed a follow-up (the N+1 that
 *     cost production ~3.4 s);
 *   · a warm TODAY stays under a fixed round-trip ceiling;
 *   · no staffing solve and no event sync runs while Lyle waits — both happen after the response.
 *
 *   node tests/backend/today-round-trips.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { coalescingDb } from '../../functions/_lib/d1-coalesce.mjs';
import { onRequestGet } from '../../functions/api/operator/today.js';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* A D1 that counts what crosses the "network" and remembers which file asked. */
function counted(db) {
  const trips = [];
  const where = () => {
    const f = String(new Error().stack).split('\n').find((l) => /functions\/(_lib|api)\//.test(l) && !/d1-coalesce/.test(l));
    return f ? f.replace(/^.*functions\//, '').replace(/:\d+:\d+\)?$/, '') : '?';
  };
  /* A trip made through the request's coalescer is one Lyle waits for; a trip made on the plain
     binding by a background job (staffing refresh, event sync) runs beside the response. */
  const via = () => /d1-coalesce/.test(String(new Error().stack));
  const wrap = (st) => ({
    __inner: st,
    bind: (...a) => wrap(st.bind(...a)),
    all: () => { trips.push({ kind: 'all', where: where(), fg: via() }); return st.all(); },
    first: (c) => { trips.push({ kind: 'first', where: where(), fg: via() }); return st.first(c); },
    run: () => { trips.push({ kind: 'run', where: where(), fg: via() }); return st.run(); }
  });
  return {
    trips,
    prepare: (sql) => wrap(db.prepare(sql)),
    batch: (list) => { trips.push({ kind: 'batch', n: list.length, where: where(), fg: via() }); return db.batch(list.map((s) => s.__inner || s)); },
    exec: (s) => db.exec(s)
  };
}

console.log('\n== the coalescer ==');
{
  const { db } = freshDb();
  const c = counted(db);
  const d = coalescingDb(c);
  const [a, b, n] = await Promise.all([
    d.prepare('SELECT 1 AS x').first(),
    d.prepare('SELECT 2 AS x').all(),
    d.prepare('SELECT 3 AS x').first('x')
  ]);
  eq('three reads started together are ONE round trip', c.trips.length, 1);
  eq('  a batch of three', c.trips[0].n, 3);
  eq('  and each caller gets its own answer', [a.x, b.results[0].x, n], [1, 2, 3]);
  c.trips.length = 0;
  const [good, bad] = await Promise.all([
    d.prepare('SELECT 7 AS x').first(),
    d.prepare('SELECT * FROM no_such_table').all().then(() => 'ok', () => 'failed')
  ]);
  eq('a failing read fails alone; its neighbour still answers', [good.x, bad], [7, 'failed']);
  eq('  (the batch fell back to one statement each)', d.stats.fallbacks, 1);
  c.trips.length = 0;
  await d.prepare('SELECT 1').first(); await d.prepare('SELECT 2').first();
  eq('reads awaited one at a time are sent one at a time, exactly as before', c.trips.map((t) => t.kind), ['first', 'first']);
}

/* ---- a business with N customers owed a day-after follow-up ---- */
function business(N) {
  const { raw, db } = freshDb();
  const t = businessToday();
  const y = addDays(t, -1);
  const now = new Date().toISOString();
  ins(raw, 'drivers', { id: 'drv_a', display_name: 'Conrad Test', active: 1, training_status: 'READY', created_at: now });
  ins(raw, 'routes', { id: 'rte_y', route_date: y, driver_id: 'drv_a', status: 'APPROVED', version: 1, created_at: now, updated_at: now });
  for (let i = 0; i < N; i++) {
    const o = 'ord_' + i, s = 'stp_' + i;
    ins(raw, 'orders', { id: o, customer_name: 'Customer ' + i, phone: '555-000-' + String(1000 + i), address: i + ' Test Rd',
      package: 'JUNIOR', service: 'STACKED', order_status: 'COMPLETED', requested_date: y, planned_date: y,
      canonical_key: 'k' + i, data_mode: 'PRODUCTION', pre_cutover: 0, amount_due_cents: 29500,
      created_at: now, updated_at: now });
    ins(raw, 'route_stops', { id: s, route_id: 'rte_y', order_id: o, stop_sequence: i + 1, status: 'COMPLETE',
      created_at: now, updated_at: now });
    ins(raw, 'completion_events', { event_id: 'ce_' + i, route_stop_id: s, event_type: 'COMPLETE',
      client_created_at: y + 'T15:00:00.000Z', server_received_at: y + 'T15:00:01.000Z' });
  }
  return { raw, db };
}

async function loadToday(db) {
  const c = counted(db);
  const background = [];
  const res = await onRequestGet({
    request: new Request('https://x/api/operator/today', { headers: { Authorization: 'Bearer test-admin' } }),
    env: { HSF_DB: c, HSF_OPERATOR_TOKEN: 'test-admin' }, params: {},
    waitUntil: (p) => background.push(p)
  });
  const body = await res.json();
  /* Everything that crossed the network before the answer was ready, whoever asked. */
  const beforeAnswer = c.trips.length;
  const foreground = c.trips.filter((t) => t.fg);
  await Promise.allSettled(background);
  return { body, foreground, beforeAnswer, all: c.trips.slice(), backgroundTrips: c.trips.filter((t) => !t.fg), background: background.length };
}

console.log('\n== TODAY does not grow with the follow-up queue ==');
const few = business(3), many = business(15);
await loadToday(few.db); await loadToday(many.db);            // first loads converge and derive
const wFew = await loadToday(few.db), wMany = await loadToday(many.db);
ok('TODAY answers', wFew.body.ok !== false && Array.isArray((wFew.body.data || wFew.body).needs_you), wFew.body);
const bodyOf = (r) => r.body.data || r.body;
ok('  and the follow-up queue really is 3 vs 15',
   (bodyOf(wFew).obligations || []).some((o) => o.type === 'CUSTOMER_FOLLOW_UP' && /DAY-AFTER TEXTS: 3$/.test(o.summary)) &&
   (bodyOf(wMany).obligations || []).some((o) => o.type === 'CUSTOMER_FOLLOW_UP' && /DAY-AFTER TEXTS: 15$/.test(o.summary)),
   [(bodyOf(wFew).obligations || []).map((o) => o.summary), (bodyOf(wMany).obligations || []).map((o) => o.summary)]);
eq('five times the customers, the same number of round trips', wMany.foreground.length, wFew.foreground.length);
const CEILING = 25;
ok('a warm TODAY stays under ' + CEILING + ' round trips (production was 161)', wMany.foreground.length <= CEILING,
   wMany.foreground.map((t) => t.kind + ' ' + t.where));
/* The same ceiling measured without trusting the coalescer: every round trip on the wire while
   the answer was being built, the background jobs' first steps included. */
ok('  and everything on the wire before the answer, background included, stays under 40 (was ' + wMany.beforeAnswer + ')',
   wMany.beforeAnswer <= 40, wMany.beforeAnswer);
eq('  and reports its own cost', typeof bodyOf(wMany).perf.d1_round_trips, 'number');
eq('  truthfully', bodyOf(wMany).perf.d1_round_trips, wMany.foreground.length);

console.log('\n== nothing heavy runs while Lyle waits ==');
{
  const solver = wMany.foreground.filter((t) => /staffing-decision|optimizer|rolling-dispatch|route-repair/.test(t.where));
  eq('no staffing solve, optimizer or repair in the foreground', solver, []);
  /* Off the delivery day nothing in operator-events.mjs is TODAY's own work at all. */
  eq('no event-feed sync in the foreground', wMany.foreground.filter((t) => /operator-events\.mjs/.test(t.where)).length, 0);
  ok('  the staffing refresh and the event sync are handed to the platform to finish after the response',
     wMany.background >= 2, wMany.background);
  ok('  and they do run there', wMany.backgroundTrips.some((t) => /operator-events\.mjs/.test(t.where)),
     wMany.backgroundTrips.map((t) => t.where));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
