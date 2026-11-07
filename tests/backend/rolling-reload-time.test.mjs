/* A ROLLING REPAIR TIMES EVERY BARN TRIP (rolling-reload-time-1, production 10/17, Sunday 10/18).
 *
 * THE DEFECT, from the real day. Warrick's approved Sunday was two loads (LOAD 1 out 11:47 back 2:57,
 * LOAD 2 out 3:36 back 6:28) on a truck of about 1.55 Junior-equivalents with 1.33 on each load.
 * One new 70-piece order made GET /api/operator/plan?replan=1 return a ROLLING repair that:
 *   - put it on Warrick as a new LOAD 1 (a third barn trip) and timed the next customer, on a different
 *     load behind a barn 31 minutes away and ~39 minutes of loading, twelve minutes later;
 *   - had every gap between stops at twelve minutes, and Warrick finishing at 6:31, EARLIER than the
 *     6:33 he finished at before he was given a whole extra barn trip;
 *   - once the new order was given 7:00-8:00 PM, kept it first and waited, so everybody after it
 *     ran 8 to 10 PM.
 * rolling-dispatch.mjs walked a route as one long load: the only barn trip it knew was the one it
 * charged a new stop with while costing it, and the times it SENT walked the final order with none.
 *
 * THE RULE NOW: the walk drives the loads the commit will freeze (packLoads), every load after the
 * first is a drive to the barn, the loading, a wait for the barn, and the drive out; adding a stop
 * never makes anybody earlier; and a customer whose own promise no longer fits where they were sent
 * is placed again, at the end of the day as a final extra load when that is where it fits.
 *
 * Memory tier: the real schema and the real rollingRepair. The road is a stubbed Google answer with
 * the real numbers (barn to the new customer 31 minutes), so nothing is called and nothing is paid.
 *
 *   node tests/backend/rolling-reload-time.test.mjs     (pure: no server)
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import { rollingRepair, automaticRollingRepair, AUTOMATIC_REPAIR_EVERY_MS } from '../../functions/_lib/rolling-dispatch.mjs';
import { candidateDay } from '../fixture-day.mjs';
import { defaultAssumptions } from '../../functions/_lib/optimizer/adapter.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };

/* A far-future Saturday from the shared fixture helper; the memory database is fresh, so it is empty. */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DAY = candidateDay(4217);
const FRIDAY_EVENING = Date.parse(DAY + 'T00:00:00.000Z') - 6 * 3600000;   /* the day before, ~6-8 PM Georgia */
const ts = '2030-01-05T12:00:00.000Z';
const H = (h, m = 0) => h * 60 + m;
const A = defaultAssumptions();
const loadWork = (je) => A.loadWorkBaseMinutes + A.loadWorkPerJEMinutes * je;
const clock = (m) => { const h = Math.floor(m / 60), r = Math.round(m % 60); return (h % 12 || 12) + ':' + String(r).padStart(2, '0') + (h >= 12 ? 'pm' : 'am'); };

/* THE ROAD, in minutes, as the real day had it where it matters: the barn to the new customer is 31. */
const ADDR = { BARN: '1 Barn Rd, Townville, GA, 30500', ABBOT: '10 Abbot Ln', BIRCH: '20 Birch Ln',
  CRANE: '30 Crane Ln', NEWT: '40 Newt Ln' };
const ROAD = { 'BARN-ABBOT': 25, 'BARN-BIRCH': 30, 'BARN-CRANE': 40, 'BARN-NEWT': 31, 'ABBOT-BIRCH': 15,
  'ABBOT-CRANE': 45, 'ABBOT-NEWT': 35, 'BIRCH-CRANE': 40, 'BIRCH-NEWT': 33, 'CRANE-NEWT': 38 };
const nameOf = (addr) => Object.keys(ADDR).find((k) => ADDR[k] === addr);
const road = (a, b) => (a === b ? 0 : ROAD[a + '-' + b] ?? ROAD[b + '-' + a]);
/* A stubbed Routes API: the real computeTravelMatrix asks it, parses the answer, and caches it. */
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  const names = body.origins.map((o) => nameOf(o.waypoint.address));
  /* maps-cost-1: a request is the rectangle of missing legs, origins to destinations. */
  const dests = body.destinations.map((o) => nameOf(o.waypoint.address));
  if (names.some((n) => !n) || dests.some((n) => !n)) throw new Error('a stop was sent to the road provider without its address: ' + JSON.stringify(body.origins));
  const out = [];
  names.forEach((a, i) => dests.forEach((b, j) => {
    if (a !== b) out.push({ originIndex: i, destinationIndex: j, duration: (road(a, b) * 60) + 's',
      distanceMeters: road(a, b) * 900, condition: 'ROUTE_EXISTS' });
  }));
  return { ok: true, json: async () => out };
};
const ROAD_ENV = { HSF_MAPS_API_KEY: 'stubbed-in-this-suite', HSF_MAPS_ENABLED: 'true' };

/* Warrick, a 1.55 JE truck, a hard 8:30 PM end. Sent: LOAD 1 Abbot + Birch (140 pieces each, 1.33 JE),
   LOAD 2 Crane (280 pieces, 1.33 JE). `newt` adds the 70-piece order (0.33 JE): `{ window }` on
   nobody's route, or `{ window, sentFirst: true }` already sent as his first stop, its own LOAD 1. */
function world({ newt = null } = {}) {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_rrt', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 }, SOPHOMORE: { count: 150, price: 225 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  raw.exec('UPDATE load_points SET is_home_base = 0, active = 0');      /* the migrations seed one; this barn is ours */
  ins(raw, 'load_points', { id: 'lp_barn', label: 'The barn', street: '1 Barn Rd', city: 'Townville', state: 'GA',
    zip: '30500', is_home_base: 1, active: 1, created_at: ts, updated_at: ts });
  ins(raw, 'drivers', { id: 'd_warrick', display_name: 'ZZ Warrick Rollins', active: 1, training_status: 'READY', driver_tier: 1,
    role: 'DRIVER', created_at: ts, updated_at: ts });
  ins(raw, 'trucks', { id: 't_warrick', driver_id: 'd_warrick', name: 't_warrick', active: 1, capacity_evidence: 'OBSERVED',
    capacity_juniors: 1.55, evidence_note: 'fixture', created_at: ts, updated_at: ts });
  ins(raw, 'driver_availability', { id: 'av_warrick', driver_id: 'd_warrick', delivery_date: DAY, response: 'YES',
    requested_start: '11:00', estimated_end: '20:30', end_is_hard: 1, created_at: ts, updated_at: ts });
  const order = (id, key, name, pieces, window, status) => {
    ins(raw, 'orders', { id, canonical_key: key, customer_name: name, phone: '(555) 019-00' + key.slice(-2),
      address: ADDR[key], package: 'CUSTOM', custom_pieces: pieces, service: 'STACKED', order_status: status,
      requested_date: DAY, time_window: window, time_commitment: window, amount_due_cents: 30000,
      created_at: ts, updated_at: ts });
    ins(raw, 'order_items', { id: 'it_' + id, order_id: id, package: 'CUSTOM', quantity: 1, custom_pieces: pieces,
      seq: 1, created_at: ts, updated_at: ts });
  };
  order('o_abbot', 'ABBOT', 'ZZ Abbot Ferris', 140, null, 'ASSIGNED');
  order('o_birch', 'BIRCH', 'ZZ Birch Calloway', 140, null, 'ASSIGNED');
  order('o_crane', 'CRANE', 'ZZ Crane Holloway', 280, null, 'ASSIGNED');
  if (newt) order('o_newt', 'NEWT', 'ZZ Newt Barlow', 70, newt.window || null, newt.sentFirst ? 'ASSIGNED' : 'ACKNOWLEDGED');

  const sent = newt && newt.sentFirst
    ? [['o_newt', 1, 70 / 210, H(12, 2), H(12, 27)], ['o_abbot', 2, 140 / 210, H(13, 40), H(14, 25)],
       ['o_birch', 2, 140 / 210, H(14, 40), H(15, 25)], ['o_crane', 3, 280 / 210, H(17, 5), H(18, 20)]]
    : [['o_abbot', 1, 140 / 210, H(12, 12), H(12, 57)], ['o_birch', 1, 140 / 210, H(13, 12), H(13, 57)],
       ['o_crane', 2, 280 / 210, H(16, 16), H(17, 31)]];
  const segments = newt && newt.sentFirst
    ? [{ segment: 1, label: 'LOAD 1', leaves_barn: '11:24 AM' }, { segment: 2, label: 'LOAD 2', leaves_barn: '1:15 PM' },
       { segment: 3, label: 'LOAD 3', leaves_barn: '4:25 PM' }]
    : [{ segment: 1, label: 'LOAD 1', leaves_barn: '11:47 AM', back_at_barn: '2:27 PM' },
       { segment: 2, label: 'LOAD 2', leaves_barn: '3:36 PM', back_at_barn: '6:11 PM' }];
  ins(raw, 'plan_versions', { id: 'pv_rrt', delivery_date: DAY, version: 1, status: 'APPROVED', engine: 'fixture',
    created_at: ts, approved_at: ts, plan_json: JSON.stringify([{ driver_id: 'd_warrick', starts_at_barn: '11:00 AM',
      load_segments: segments }]) });
  ins(raw, 'routes', { id: 'r_warrick', route_date: DAY, driver_id: 'd_warrick', status: 'APPROVED', version: 1,
    approved_truck_id: 't_warrick', approved_capacity_je: 1.55, approved_at: ts, created_at: ts, updated_at: ts });
  sent.forEach(([oid, load, je, arrive, depart], i) => ins(raw, 'route_stops', { id: 's_' + oid, route_id: 'r_warrick',
    order_id: oid, stop_sequence: i + 1, load_index: load, load_je: je, planned_arrival_min: arrive,
    planned_departure_min: depart, status: 'PENDING',
    operational_snapshot_json: JSON.stringify({ name: oid, time_commitment: oid === 'o_newt' && newt.window || null }),
    created_at: ts, updated_at: ts }));
  db.__raw = raw;
  return db;
}
const raw0 = (db) => db.__raw;

const repair = (db, env = ROAD_ENV) => rollingRepair(db, env, DAY, { now: FRIDAY_EVENING });
const willStops = (rep) => ((rep && rep.assignments) || []).find((a) => a.driver_id === 'd_warrick')?.stops || [];
const at = (rep, id) => willStops(rep).find((s) => s.order_id === id) || null;
const order = (rep) => willStops(rep).map((s) => s.order_id.replace('o_', ''));
const KEY = { o_abbot: 'ABBOT', o_birch: 'BIRCH', o_crane: 'CRANE', o_newt: 'NEWT' };
/* Every pair of consecutive stops on different loads: the second may not be reached before the first's
   departure + the drive to the barn + loading its load + the drive out. A leg between two houses on the
   same load is at least that road leg. Returns the first gap that is short, or null. */
function shortGap(stops, loadOf, jeOfLoad, legs = road) {
  for (let i = 1; i < stops.length; i++) {
    const p = stops[i - 1], s = stops[i];
    const same = loadOf(p.order_id) === loadOf(s.order_id);
    const need = same ? legs(KEY[p.order_id], KEY[s.order_id])
      : legs(KEY[p.order_id], 'BARN') + loadWork(jeOfLoad(loadOf(s.order_id))) + legs('BARN', KEY[s.order_id]);
    if (s.planned_arrival_min < p.planned_departure_min + need - 1) {
      return { from: p.order_id, to: s.order_id, departs: clock(p.planned_departure_min),
        arrives: clock(s.planned_arrival_min), at_least_minutes: Math.round(need) };
    }
  }
  return null;
}

console.log('\n== the sent day, nothing added: LOAD 2 starts with a barn trip ==');
const before = await repair(world());
{
  ok('a rolling repair is worked out on real road data', !!before && before.road_basis !== 'ESTIMATED', before && before.road_basis);
  const birch = at(before, 'o_birch'), crane = at(before, 'o_crane');
  const need = road('BIRCH', 'BARN') + loadWork(280 / 210) + road('BARN', 'CRANE');
  ok('Crane (LOAD 2) is reached after Birch, the barn, ~39 minutes of loading and the drive out (' + Math.round(need) + ' min), not 40',
    !!birch && !!crane && crane.planned_arrival_min >= birch.planned_departure_min + need - 1,
    { birch_leaves: birch && clock(birch.planned_departure_min), crane: crane && clock(crane.planned_arrival_min) });
  ok('  LOAD 1 leaves at the sent 11:47 AM: Abbot at 12:12', !!at(before, 'o_abbot') && at(before, 'o_abbot').planned_arrival_min === H(12, 12),
    at(before, 'o_abbot') && clock(at(before, 'o_abbot').planned_arrival_min));
  ok('  and the proposal is honest about it', before.summary.times_honest === true, before.summary.times_not_honest);
}
const baseFinish = (() => { const c = at(before, 'o_crane'); return c.planned_departure_min + road('CRANE', 'BARN'); })();

console.log('\n== one new 70-piece order, no window: a third load, and the times carry it ==');
{
  const rep = await repair(world({ newt: {} }));
  const placed = (rep.summary.placed || []).find((p) => p.order_id === 'o_newt');
  ok('the new order is placed on Warrick', !!placed && placed.driver_id === 'd_warrick', rep.summary.refused);
  ok('  as one added barn trip (reloads_added 1, not one per stop it disturbed)', rep.summary.reloads_added === 1,
    { reloads_added: rep.summary.reloads_added, placed });
  ok('  and it says it needs a trip back to the barn', placed && placed.needs_reload === true, placed);
  const stops = willStops(rep);
  ok('every stop has a time', stops.length === 4 && stops.every((s) => Number.isFinite(s.planned_arrival_min)), stops);
  /* The loads as the commit will band them: in this order, on 1.55, whatever the position chosen. */
  const seqJe = stops.map((s) => ({ id: s.order_id, je: { o_abbot: 140, o_birch: 140, o_crane: 280, o_newt: 70 }[s.order_id] / 210 }));
  const loads = new Map(); let n = 1, used = 0; const jeByLoad = new Map();
  for (const x of seqJe) { if (used > 0 && used + x.je > 1.55 + 1e-4) { n++; used = 0; } used += x.je; loads.set(x.id, n); jeByLoad.set(n, (jeByLoad.get(n) || 0) + x.je); }
  ok('  the route is three loads (' + order(rep).join(', ') + ')', n === 3, [...loads]);
  const gap = shortGap(stops, (id) => loads.get(id), (l) => jeByLoad.get(l));
  ok('no stop after a load change is reached without the drive back, the loading and the drive out', gap === null, gap);
  const last = stops[stops.length - 1];
  const finish = last.planned_departure_min + road(KEY[last.order_id], 'BARN');
  ok('Warrick finishes LATER than before the insertion, by at least the barn round trip to Newt (' +
    clock(baseFinish) + ' -> ' + clock(finish) + ')',
    finish >= baseFinish + road('BARN', 'NEWT') * 2 + loadWork(70 / 210) - 1, { before: clock(baseFinish), after: clock(finish) });
  for (const id of ['o_abbot', 'o_birch', 'o_crane']) {
    ok('  ' + id.slice(2) + ' is reached no earlier than before the order was added',
      at(rep, id).planned_arrival_min >= at(before, id).planned_arrival_min - 1,
      { before: clock(at(before, id).planned_arrival_min), after: clock(at(rep, id).planned_arrival_min) });
  }
  ok('  and the proposal is honest about it', rep.summary.times_honest === true, rep.summary.times_not_honest);
  console.log('   ' + stops.map((s) => s.order_id.slice(2) + ' ' + clock(s.planned_arrival_min) + '-' + clock(s.planned_departure_min)).join(' | '));
}

console.log('\n== the new order wants 7:00-8:00 PM: a final extra load, inside Warrick\'s 8:30 PM end ==');
{
  const rep = await repair(world({ newt: { window: '7:00pm-8:00pm' } }));
  const newt = at(rep, 'o_newt');
  ok('the evening order is placed, not refused', !!newt, rep.summary.refused);
  ok('  last, as a load of its own after LOAD 2 (' + order(rep).join(', ') + ')', !!newt && order(rep).at(-1) === 'newt', order(rep));
  ok('  inside its promise', !!newt && newt.planned_arrival_min >= H(19) && newt.planned_departure_min <= H(20),
    newt && [clock(newt.planned_arrival_min), clock(newt.planned_departure_min)]);
  ok('  after Crane, the barn, its loading and the 31-minute drive out', !!newt &&
    newt.planned_arrival_min >= at(rep, 'o_crane').planned_departure_min + road('CRANE', 'BARN') + loadWork(70 / 210) + 31 - 1,
    newt && clock(newt.planned_arrival_min));
  ok('  and Warrick is home by his hard 8:30 PM end', !!newt && newt.planned_departure_min + 31 <= H(20, 30),
    newt && clock(newt.planned_departure_min + 31));
  for (const id of ['o_abbot', 'o_birch', 'o_crane']) {
    ok('  ' + id.slice(2) + ' keeps the time it had', Math.abs(at(rep, id).planned_arrival_min - at(before, id).planned_arrival_min) <= 1,
      { before: clock(at(before, id).planned_arrival_min), after: clock(at(rep, id).planned_arrival_min) });
  }
}

console.log('\n== sent first, then given 7:00-8:00 PM: placed again at the end, not waited for ==');
{
  const rep = await repair(world({ newt: { window: '7:00pm-8:00pm', sentFirst: true } }));
  const newt = at(rep, 'o_newt');
  ok('the evening order moves from first to last (' + order(rep).join(', ') + ')', !!newt && order(rep).at(-1) === 'newt', order(rep));
  ok('  inside its promise', !!newt && newt.planned_arrival_min >= H(19) && newt.planned_departure_min <= H(20),
    newt && [clock(newt.planned_arrival_min), clock(newt.planned_departure_min)]);
  ok('  nobody else waits for it: Abbot is back to the early afternoon, not 8 PM', !!at(rep, 'o_abbot') && at(rep, 'o_abbot').planned_arrival_min < H(13),
    at(rep, 'o_abbot') && clock(at(rep, 'o_abbot').planned_arrival_min));
  ok('  and Warrick is home by his hard 8:30 PM end', !!newt && newt.planned_departure_min + 31 <= H(20, 30),
    newt && clock(newt.planned_departure_min + 31));
  ok('  it is said as a re-placement of an order already on his route',
    (rep.summary.placed || []).some((p) => p.order_id === 'o_newt' && p.reseated === true), rep.summary.placed);
  ok('  and the same driver, so nobody changes hands', (rep.summary.moves || []).length === 0, rep.summary.moves);
}

console.log('\n== no road data at all: the barn trips are still in the times, labelled estimates ==');
{
  const rep = await repair(world({ newt: {} }), {});
  ok('the times say they are estimates', rep.summary.times_are_estimates === true, rep.road_basis);
  const stops = willStops(rep);
  const seqJe = stops.map((s) => ({ id: s.order_id, je: { o_abbot: 140, o_birch: 140, o_crane: 280, o_newt: 70 }[s.order_id] / 210 }));
  const loads = new Map(); let n = 1, used = 0; const jeByLoad = new Map();
  for (const x of seqJe) { if (used > 0 && used + x.je > 1.55 + 1e-4) { n++; used = 0; } used += x.je; loads.set(x.id, n); jeByLoad.set(n, (jeByLoad.get(n) || 0) + x.je); }
  const estimated = (a, b) => (a === b ? 0 : (a === 'BARN' || b === 'BARN') ? 15 : 12);
  const gap = shortGap(stops, (id) => loads.get(id), (l) => jeByLoad.get(l), estimated);
  ok('every load change is still a drive to the barn, the loading and a drive out (never twelve minutes)', gap === null, gap);
  console.log('   ' + stops.map((s) => s.order_id.slice(2) + ' ' + clock(s.planned_arrival_min)).join(' | '));
}

console.log('\n== maps-cost-1: the second look buys nothing, and the automatic one runs once in ten minutes ==');
{
  const realFetch = globalThis.fetch;
  let billed = 0, calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++;
    const b = JSON.parse(init.body); billed += b.origins.length * b.destinations.length;
    return realFetch(url, init);
  };
  const db = world({ newt: {} });
  const first = await repair(db);
  const firstBilled = billed;
  ok('the first repair of the day buys its road', firstBilled > 0 && first.road_basis !== 'ESTIMATED', { firstBilled, basis: first.road_basis });
  const again = await repair(db);
  ok('  asking again buys nothing: every leg is on file under the same keys', billed === firstBilled, { firstBilled, billed });
  ok('  and it is the same answer', JSON.stringify(order(again)) === JSON.stringify(order(first)), [order(first), order(again)]);
  const usage = await db.prepare(`SELECT screen, outcome FROM travel_matrix_usage ORDER BY created_at, rowid`).all();
  ok('  both calls are metered as the rolling screen', usage.results.length === 2 && usage.results.every((u) => u.screen === 'rolling') &&
    usage.results[1].outcome === 'CACHE_HIT', usage.results);

  const t0 = FRIDAY_EVENING;
  const a1 = await automaticRollingRepair(db, ROAD_ENV, DAY, { now: t0 });
  ok('the automatic look computes', a1.throttled === false && a1.has_assignments === true, a1);
  const metered = async () => (await db.prepare(`SELECT COUNT(*) AS n FROM travel_matrix_usage WHERE screen = 'rolling-auto'`).first()).n;
  const n1 = await metered();
  const a2 = await automaticRollingRepair(db, ROAD_ENV, DAY, { now: t0 + 5 * 60000 });
  ok('  five minutes later it is reused, not re-run', a2.throttled === true && (await metered()) === n1, { a2: a2.throttled, n1 });
  ok('  with the same recommendation', JSON.stringify(a2.summary.placed.map((x) => [x.order_id, x.driver_id])) === JSON.stringify(a1.summary.placed.map((x) => [x.order_id, x.driver_id])));
  ok('  and the trucks read fresh (anchors and inventory are not stored)', Array.isArray(a2.anchors) && Array.isArray(a2.inventory));
  const stored = await db.prepare(`SELECT answer_json FROM rolling_auto_answers WHERE delivery_date = ?`).bind(DAY).first();
  ok('  no driver position is kept in the stored answer', !!stored && !/"lat"|"lng"|anchors/.test(stored.answer_json));
  const a3 = await automaticRollingRepair(db, ROAD_ENV, DAY, { now: t0 + AUTOMATIC_REPAIR_EVERY_MS + 1000 });
  ok('  after ten minutes it runs again', a3.throttled === false && (await metered()) === n1 + 1, { a3: a3.throttled });
  /* A real change is a new question at once: a delivery recorded. */
  const r5 = raw0(db);
  const stopId = r5.prepare(`SELECT id FROM route_stops WHERE order_id = 'o_abbot'`).get().id;
  ins(r5, 'completion_events', { event_id: 'ce_mc', route_stop_id: stopId, event_type: 'ARRIVED', server_received_at: new Date(t0 + AUTOMATIC_REPAIR_EVERY_MS + 2000).toISOString() });
  const a35 = await automaticRollingRepair(db, ROAD_ENV, DAY, { now: t0 + AUTOMATIC_REPAIR_EVERY_MS + 3000 });
  ok('  a delivery event is a new question at once, inside the ten minutes', a35.throttled === false, a35.throttled);
  const a36 = await automaticRollingRepair(db, ROAD_ENV, DAY, { now: t0 + AUTOMATIC_REPAIR_EVERY_MS + 4000 });
  ok('  and then the trucks alone are absorbed again', a36.throttled === true, a36.throttled);
  /* A new send is a new question at once. */
  ins(raw0(db), 'plan_commits', { id: 'pc_new', delivery_date: DAY, status: 'COMMITTED', created_at: new Date(t0 + 11 * 60000).toISOString() });
  const a4 = await automaticRollingRepair(db, ROAD_ENV, DAY, { now: t0 + 12 * 60000 });
  ok('  and a new send is not served the answer from before it', a4.throttled === false, a4.throttled);
  ok('REVIEW REPAIR (?replan=1) is never throttled: plan.js still calls rollingRepair for it',
    /let repaired = await rollingRepair\(db, context\.env, date\)/.test(readFileSync(join(ROOT, 'functions/api/operator/plan.js'), 'utf8')));
  ok('  and the automatic look goes through the throttle',
    /await automaticRollingRepair\(db, env, date, \{ inputHash: changedHash \}\)/.test(readFileSync(join(ROOT, 'functions/api/operator/plan.js'), 'utf8')));
  globalThis.fetch = realFetch;
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
