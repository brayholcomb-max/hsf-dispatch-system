/* REPLAN AFTER A DRIVER DROPS OUT OF A HAND-ARRANGED, SENT DAY (replan-after-drop-1, 2026-10-17).
 *
 * Production, Saturday evening 10/17 for Sunday 10/18: the day was approved with source MANUAL after
 * a hand reorder (POST /routes/:id/stops, GET plan?source=MANUAL, APPROVE_ALL). Then Alton said NO
 * and Milo said YES from 3 PM. Every repair failed:
 *   - MANUAL approval had written NULL planned times on EVERY route, so ROLLING refused both of
 *     Alton's customers: "Nothing sent says when Bowman Jolliffe leaves the barn ... without guessing";
 *   - nothing escalated to the whole-day repair, and ROLLING never adds a driver, so Milo got nothing;
 *   - an emptied route for the driver who dropped out stayed APPROVED on his phone;
 *   - a second approval with a key built from the plan fingerprint's first 24 characters (which are
 *     the first driver id and part of an order id) was REPLAYED as the first, silently.
 *
 * WHAT THIS HOLDS, through the real plan / stops / availability / crew-intent endpoints:
 *   1. a MANUAL approval freezes a real, in-order planned time on every stop, marked as an estimate
 *      for the hand order, so the night-before barn time, the PDF and the day-before text have one;
 *   2. one driver NO + a new driver YES from 15:00 -> GET replan=1 is the whole-day repair, sendable,
 *      every customer served or named with a reason; approving it CANCELS the dropped route;
 *   3. the same with the owner's crew EXCLUDE instead of NO;
 *   4. an idempotency key reused for a DIFFERENT plan is refused, never replayed as the old one;
 *      the automatic repair's key is unique per plan content.
 *
 * Memory tier: the real schema, the real planner and endpoints, in-process. Invented ZZ fixtures.
 *
 *   node tests/backend/replan-after-drop.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { approveDay } from './_approve-helper.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 1200)); }
};
const eq = (what, a, b) => ok(what + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

const RealDate = Date;
let offset = 0;
class FakeDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); }
  static now() { return RealDate.now() + offset; }
}
const setClock = (iso) => { offset = RealDate.parse(iso) - RealDate.now(); };
const tick = (min = 1) => setClock(new RealDate(Date.now() + min * 60000).toISOString());
globalThis.Date = FakeDate;

let seq = 0;
function world(date) {
  const { raw, db } = freshDb();
  const TS = new Date().toISOString();
  ins(raw, 'standards_revisions', { id: 'std_rd', rev: 1, active: 1, created_at: TS, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  const ENV = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'zz-rd-admin-' + Math.random().toString(36).slice(2) };
  const MODS = {
    '/api/operator/plan': '../../functions/api/operator/plan.js',
    '/api/operator/crew-intent': '../../functions/api/operator/crew-intent.js',
    '/api/operator/availability': '../../functions/api/operator/availability.js',
    '/api/operator/routes/:id/stops': '../../functions/api/operator/routes/[routeId]/stops.js'
  };
  const call = async (path, { body = null, method = null, params = {} } = {}) => {
    const key = path.startsWith('/api/operator/routes/') ? '/api/operator/routes/:id/stops' : path.split('?')[0];
    const mod = await import(MODS[key]);
    const m = method || (body ? 'POST' : 'GET');
    const fn = mod['onRequest' + m.charAt(0) + m.slice(1).toLowerCase()];
    const bg = [];
    const res = await fn({ request: new Request('https://hsf.test' + path, { method: m,
        headers: { Authorization: 'Bearer ' + ENV.HSF_OPERATOR_TOKEN, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined }),
      env: ENV, params, waitUntil: (pr) => bg.push(pr) });
    let j = null; try { j = await res.json(); } catch { j = null; }
    await Promise.allSettled(bg);
    return { status: res.status, data: j && j.data !== undefined ? j.data : j, error: j && j.error };
  };
  const driver = (name, je, av = {}) => {
    const id = 'drv_rd' + (++seq);
    ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, preferred_group: 1,
      role: 'DRIVER', created_at: TS, updated_at: TS });
    ins(raw, 'trucks', { id: 'trk_rd' + seq, driver_id: id, name: name + ' truck', active: 1, capacity_evidence: 'MODEL_ESTIMATE',
      capacity_juniors: 0, model_planning_je: je, make: 'Ford', model: 'F-150', created_at: TS, updated_at: TS });
    ins(raw, 'driver_availability', { id: 'av_rd' + (++seq), driver_id: id, delivery_date: date, response: 'YES',
      requested_start: '08:00', estimated_end: '18:00', end_is_hard: 0, created_at: TS, updated_at: TS, ...av });
    return id;
  };
  const order = (pkg = 'SOPHOMORE', window = '8:00am-6:00pm') => {
    const id = 'ord_rd' + (++seq);
    ins(raw, 'orders', { id, canonical_key: 'krd' + seq, customer_name: 'ZZ Patron ' + seq, phone: '(555) 010-01' + String(10 + (seq % 80)),
      address: (100 + seq * 7) + ' Invented Fixture Rd, Ball Ground, GA', package: pkg, service: 'STACKED',
      order_status: 'ACKNOWLEDGED', requested_date: date, time_window: window, amount_due_cents: 10900,
      created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
    ins(raw, 'order_items', { id: 'oi_rd' + seq, order_id: id, seq: 1, package: pkg, quantity: 1, created_at: TS, updated_at: TS });
    return id;
  };
  const routes = () => raw.prepare(`SELECT id, driver_id, status, version, planned_schedule_json FROM routes WHERE route_date = ? ORDER BY driver_id`).all(date);
  const stops = () => raw.prepare(
    `SELECT r.driver_id, r.status AS route_status, s.order_id, s.stop_sequence, s.planned_arrival_min, s.planned_departure_min
       FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE r.route_date = ? ORDER BY r.driver_id, s.stop_sequence`).all(date);
  const approve = async (env, source, key) => call('/api/operator/plan', { body: { date, action: 'APPROVE_ALL',
    plan_id: env.plan_id, server_plan_token: env.server_plan_token, input_hash: env.input_hash,
    plan_fingerprint: env.plan_fingerprint, source, idempotency_key: key,
    assignments: (env.plan.assignments || []).map((a) => ({ driver_id: a.driver_id,
      stops: (a.stops || []).map((s) => ({ order_id: s.order_id })) })) } });
  /* The hand reorder production made: reverse one driver's route through the stops endpoint. */
  const reverse = async (driverId) => {
    const r = routes().find((x) => x.driver_id === driverId && x.status !== 'CANCELED');
    const mine = stops().filter((s) => s.driver_id === driverId).reverse();
    return call('/api/operator/routes/' + r.id + '/stops', { params: { routeId: r.id },
      body: { stops: mine.map((s, i) => ({ order_id: s.order_id, stop_sequence: i + 1 })) } });
  };
  const manualApprove = async (key) => {
    const env = (await call('/api/operator/plan?date=' + date + '&source=MANUAL')).data;
    return { env, res: await approve(env, 'MANUAL', key) };
  };
  return { raw, db, ENV, call, driver, order, routes, stops, approve, reverse, manualApprove, TS };
}

const inDay = (m) => Number.isFinite(m) && m >= 6 * 60 && m <= 21 * 60;
const inOrder = (list) => list.every((s, i) => i === 0 || s.planned_arrival_min >= list[i - 1].planned_departure_min);

/* A sent, hand-arranged day: three drivers, two deliveries each, the optimizer's day approved and then
   one route reversed by hand and approved as MANUAL — what production had on 10/17. */
async function handArrangedDay(D) {
  const w = world(D);
  const A = w.driver('ZZ Bowman', 2.2), B = w.driver('ZZ Warrick', 2.2), C = w.driver('ZZ Alton', 2.2);
  const orders = [w.order(), w.order(), w.order(), w.order(), w.order(), w.order()];
  await w.call('/api/operator/crew-intent', { body: { date: D, mode: 'USE_ALL' } });
  const sent = await approveDay(w.call, D);
  return { w, A, B, C, orders, sent };
}

try { await main(); }
catch (e) { failures += 1; console.log('FAIL the suite threw: ' + ((e && e.stack) || e)); }
finally { globalThis.Date = RealDate; }
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);

async function main() {
  setClock('2031-05-17T01:20:00.000Z');                  // Friday 9:20 PM in Georgia, the evening before

  console.log('\n==== 1. a MANUAL approval keeps honest planned times ====');
  const D1 = '2031-05-17';
  const { w, A, B, C, orders, sent } = await handArrangedDay(D1);
  ok('the optimizer day is sent with three drivers working', sent.ok &&
    new Set(w.stops().map((s) => s.driver_id)).size === 3, { sent: sent.status, stops: w.stops() });
  const beforeB = w.stops().filter((s) => s.driver_id === B).map((s) => s.order_id);
  const rev = await w.reverse(B);
  ok('the hand reorder is accepted', rev.status === 200, rev);
  tick(1);
  const m1 = await w.manualApprove('manual-1-' + D1);
  ok('the MANUAL day is approved', m1.res.status === 200, m1.res);
  const after1 = w.stops();
  eq('  in the hand order', after1.filter((s) => s.driver_id === B).map((s) => s.order_id), beforeB.slice().reverse());
  ok('  every stop on every route has a real planned arrival and departure (none NULL)',
    after1.length === 6 && after1.every((s) => inDay(s.planned_arrival_min) && inDay(s.planned_departure_min)), after1);
  for (const d of [A, B, C]) {
    const mine = after1.filter((s) => s.driver_id === d);
    ok('  ' + d + ': times follow the route order', inOrder(mine), mine);
  }
  const sched = w.routes().filter((r) => r.status === 'APPROVED').map((r) => JSON.parse(r.planned_schedule_json || '{}'));
  ok('  every route freezes a barn start and says its times are an estimate for the hand order',
    sched.length === 3 && sched.every((s) => s.starts_at_barn && s.times_basis === 'ESTIMATED_FOR_HAND_ORDER'), sched);
  ok('  the MANUAL plan the operator looked at showed the same times',
    (m1.env.plan.assignments || []).every((a) => a.stops.every((s) => inDay(s.planned_arrival_min))), m1.env.plan.assignments);

  console.log('\n==== 2. Alton says NO, Milo says YES from 3 PM: the replan is usable and cancels his route ====');
  /* The day production actually had: approved MANUAL by the code before this change, so NULL planned
     times on every stop and no barn start, and the owner's crew back to the default (cheapest) plan. */
  w.raw.prepare(`UPDATE route_stops SET planned_arrival_min = NULL, planned_departure_min = NULL`).run();
  w.raw.prepare(`UPDATE routes SET planned_schedule_json = json_object('route_version', version, 'starts_at_barn', NULL)`).run();
  await w.call('/api/operator/crew-intent', { body: { date: D1, mode: 'DEFAULT' } });
  const M = w.driver('ZZ Milo', 2.2, { requested_start: '15:00', estimated_end: '20:00' });
  const no = await w.call('/api/operator/availability', { body: { date: D1, driver_id: C, response: 'NO' } });
  ok('Alton\'s NO is recorded', no.status === 200, no);
  tick(1);
  const rp = await w.call('/api/operator/plan?date=' + D1 + '&replan=1');
  const env = rp.data || {};
  eq('GET replan=1 is the whole-day repair', [env.source, env.repair_kind], ['REPAIR', 'BARN_START']);
  const asn = (env.plan && env.plan.assignments) || [];
  const served = new Set(asn.flatMap((a) => (a.stops || []).map((s) => s.order_id)));
  const unassigned = (env.plan && env.plan.unassigned) || [];
  ok('  Alton carries nothing', !asn.some((a) => a.driver_id === C && (a.stops || []).length), asn.map((a) => [a.driver_id, a.stops.length]));
  ok('  every customer is served, or named with why not',
    orders.every((o) => served.has(o) || unassigned.some((u) => u.order_id === o && (u.why || u.reason))),
    { served: [...served], unassigned });
  ok('  every stop in it is timed', asn.every((a) => (a.stops || []).every((s) => inDay(s.planned_arrival_min))),
    asn.map((a) => a.stops.map((s) => s.planned_arrival_min)));
  ok('  anything Milo (3 PM onward) is given starts after 3 PM',
    asn.filter((a) => a.driver_id === M).every((a) => a.stops.every((s) => s.planned_arrival_min >= 15 * 60)),
    asn.map((a) => [a.driver_id, a.stops.map((s) => s.planned_arrival_min)]));
  /* What the owner did next on 10/17: include Milo in the crew. */
  const inc = await w.call('/api/operator/crew-intent', { body: { date: D1, mode: 'DEFAULT', include: [M] } });
  ok('the owner includes Milo', inc.status === 200, inc);
  tick(1);
  const env2 = (await w.call('/api/operator/plan?date=' + D1 + '&replan=1')).data || {};
  eq('GET replan=1 is still the whole-day repair', [env2.source, env2.repair_kind], ['REPAIR', 'BARN_START']);
  const asn2 = (env2.plan && env2.plan.assignments) || [];
  const served2 = new Set(asn2.flatMap((a) => (a.stops || []).map((s) => s.order_id)));
  ok('  Milo is given work, none before 3 PM, and Alton none',
    asn2.some((a) => a.driver_id === M && a.stops.length) && !asn2.some((a) => a.driver_id === C && a.stops.length) &&
    asn2.filter((a) => a.driver_id === M).every((a) => a.stops.every((s) => s.planned_arrival_min >= 15 * 60)),
    asn2.map((a) => [a.driver_id, a.stops.map((s) => s.planned_arrival_min)]));
  ok('  every customer is served, or named with why not',
    orders.every((o) => served2.has(o) || ((env2.plan && env2.plan.unassigned) || []).some((u) => u.order_id === o)),
    { served: [...served2], unassigned: env2.plan && env2.plan.unassigned });
  ok('  the send check has nothing blocking it', !env2.send_check || !(env2.send_check.blockers || []).length,
    env2.send_check);
  tick(1);
  const sendRepair = await w.approve(env2, 'REPAIR', 'repair-2-' + D1);
  ok('the repair is approved', sendRepair.status === 200, sendRepair);
  const rC = w.routes().filter((r) => r.driver_id === C);
  ok('  Alton\'s route is CANCELED, so his phone shows nothing', rC.length === 1 && rC[0].status === 'CANCELED', rC);
  ok('  and it has no stops left', !w.stops().some((s) => s.driver_id === C), w.stops().filter((s) => s.driver_id === C));
  const after2 = w.stops().filter((s) => s.route_status === 'APPROVED');
  ok('  every customer still on the day has a real time', after2.every((s) => inDay(s.planned_arrival_min)), after2);
  const cancelled = await w.call('/api/operator/plan?date=' + D1);
  ok('  the day reads as sent afterwards', cancelled.data && cancelled.data.day_approved === true,
    cancelled.data && { day_approved: cancelled.data.day_approved, source: cancelled.data.source });

  console.log('\n==== 3. the owner leaves a driver out (crew EXCLUDE) of a sent MANUAL day ====');
  {
    const D = '2031-05-18';
    const x = await handArrangedDay(D);
    await x.w.reverse(x.A);
    tick(1);
    const m = await x.w.manualApprove('manual-3-' + D);
    ok('the MANUAL day is approved', m.res.status === 200, m.res);
    const ex = await x.w.call('/api/operator/crew-intent', { body: { date: D, mode: 'USE_ALL', exclude: [x.C] } });
    ok('Alton is left out by the owner', ex.status === 200, ex);
    tick(1);
    const r = (await x.w.call('/api/operator/plan?date=' + D + '&replan=1')).data || {};
    eq('GET replan=1 is the whole-day repair', [r.source, r.repair_kind], ['REPAIR', 'BARN_START']);
    const a3 = (r.plan && r.plan.assignments) || [];
    const s3 = new Set(a3.flatMap((a) => a.stops.map((s) => s.order_id)));
    ok('  Alton carries nothing, everybody else is served or named',
      !a3.some((a) => a.driver_id === x.C && a.stops.length) &&
      x.orders.every((o) => s3.has(o) || ((r.plan && r.plan.unassigned) || []).some((u) => u.order_id === o)), a3);
    tick(1);
    const s = await x.w.approve(r, 'REPAIR', 'repair-3-' + D);
    ok('the repair is approved', s.status === 200, s);
    ok('  Alton\'s route is CANCELED', x.w.routes().filter((q) => q.driver_id === x.C).every((q) => q.status === 'CANCELED'), x.w.routes());
    /* He comes back: his canceled row is his route again (one row per driver per day). */
    await x.w.call('/api/operator/crew-intent', { body: { date: D, mode: 'USE_ALL' } });
    tick(1);
    const back = (await x.w.call('/api/operator/plan?date=' + D + '&replan=1')).data || {};
    ok('the owner puts Alton back: the repair gives him work', ((back.plan && back.plan.assignments) || [])
      .some((a) => a.driver_id === x.C && a.stops.length), back.plan && back.plan.assignments);
    tick(1);
    const sb = await x.w.approve(back, 'REPAIR', 'repair-3b-' + D);
    ok('  and it is approved (no second route row for him)', sb.status === 200, sb);
    const rows = x.w.routes().filter((q) => q.driver_id === x.C);
    ok('  on the same route row, APPROVED again, with his stops',
      rows.length === 1 && rows[0].status === 'APPROVED' && x.w.stops().some((q) => q.driver_id === x.C), rows);
  }

  console.log('\n==== 5. a route HSF cannot time keeps NULL, alone; an order on no route changes nobody\'s times ====');
  {
    const D = '2031-05-25';
    const x = await handArrangedDay(D);
    const loose = x.w.order();                                   // booked for the day, on nobody's route
    x.w.raw.prepare(`UPDATE driver_availability SET response = 'NO' WHERE driver_id = ?`).run(x.C);
    await x.w.reverse(x.A);
    tick(1);
    const env = (await x.w.call('/api/operator/plan?date=' + D + '&source=MANUAL')).data || {};
    const by = new Map(((env.plan && env.plan.assignments) || []).map((a) => [a.driver_id, a]));
    ok('the two drivers still driving are timed in their hand order',
      [x.A, x.B].every((d) => by.get(d) && by.get(d).stops.every((st) => inDay(st.planned_arrival_min)) && inOrder(by.get(d).stops)),
      [x.A, x.B].map((d) => by.get(d) && by.get(d).stops));
    ok('  the driver who said NO keeps NULL times, and the plan says which route is untimed',
      by.get(x.C) && by.get(x.C).stops.every((st) => st.planned_arrival_min === null) &&
      (env.plan.untimed_routes || []).some((u) => u.driver_id === x.C), { c: by.get(x.C), untimed: env.plan.untimed_routes });
    ok('  the order on no route is not put on anybody\'s route', ![...by.values()].some((a) => a.stops.some((st) => st.order_id === loose)));
  }

  console.log('\n==== 4. one idempotency key, two different plans: the second is refused, never replayed ====');
  {
    const D = '2031-05-24';
    const x = await handArrangedDay(D);
    await x.w.reverse(x.A);
    tick(1);
    const first = await x.w.manualApprove('same-key-' + D);
    ok('the first MANUAL plan is approved', first.res.status === 200 && !first.res.data.replayed, first.res);
    await x.w.reverse(x.B);
    tick(1);
    const second = await x.w.manualApprove('same-key-' + D);
    ok('a different plan under the same key is refused (409), not replayed as the first',
      second.res.status === 409 && !(second.res.data && second.res.data.replayed), second.res);
    const retry = await x.w.approve(first.env, 'MANUAL', 'same-key-' + D);
    ok('  the same plan under the same key is still the replay of the first',
      retry.status === 200 && retry.data && retry.data.replayed === true, retry);
    const { autoRepairKey } = await import('../../functions/_lib/route-repair-auto.mjs');
    const k1 = await autoRepairKey(D, { plan_fingerprint: 'drv_aaaaaaaaaaaaaaaa:ord_1,ord_2|drv_b:ord_3', input_hash: 'h1' });
    const k2 = await autoRepairKey(D, { plan_fingerprint: 'drv_aaaaaaaaaaaaaaaa:ord_1,ord_3|drv_b:ord_2', input_hash: 'h1' });
    ok('the automatic repair\'s key differs for two plans that share a fingerprint prefix', k1 && k2 && k1 !== k2, [k1, k2]);
  }
}
