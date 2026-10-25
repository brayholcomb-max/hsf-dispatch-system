/* ADD A STOP TO ONE SENT ROUTE, AND MOVE NOBODY ELSE (planner-fit-1, owner 2026-10-24).
 *
 * Sunday 10/25 in production: the day was sent, and the owner arranged two extra Juniors for Lowell Hargrove
 * (10:00 to 14:00, a hard end, a 2.3 Junior Silverado). The app had no way to put them on his route without a
 * whole-day re-solve that could move every texted customer, so both deliveries lived off the app. This holds
 * POST /api/operator/route-insert:
 *   1. THE LOWELL CASE: a sent day (two drivers), Lowell says YES 10:00-14:00 hard, two Junior orders on the day and
 *      on no route -> both inserted on Lowell (a new route), timed, finished by 14:00; approved through the real
 *      APPROVE_ALL (source REPAIR); the version moves; every other route keeps its stops, order and planned times.
 *   2. REFUSALS write nothing: three Juniors on his 2.3 truck (a reload runs past his hard end), a customer promised
 *      8-9 AM (he starts at 10), an order not booked for the day, an order already on a route, a driver with no YES.
 *   3. THE BARN SETTING reaches it: barn.load_positions is what the insertion was timed with (default 2, owner
 *      2026-10-24 "two at a time"), and setting 1 is read on the next preview.
 *
 * Memory tier: the real schema, planner and endpoints in-process (no dev server, no network), invented ZZ fixtures,
 * 555-01xx phones, invented streets, a far-future Saturday on a fresh database.
 *
 *   node tests/backend/route-insert.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { approveDay } from './_approve-helper.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 1500)); }
};

const RealDate = Date;
let offset = 0;
class FakeDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); }
  static now() { return RealDate.now() + offset; }
}
const setClock = (iso) => { offset = RealDate.parse(iso) - RealDate.now(); };
const tick = (min = 1) => setClock(new RealDate(Date.now() + min * 60000).toISOString());
globalThis.Date = FakeDate;

const WORDS = ['Cedar', 'Hazel', 'Juniper', 'Linden', 'Maple', 'Rowan', 'Sorrel', 'Tamarack', 'Willow', 'Alder', 'Birch'];
let seq = 0;
function world(date) {
  const { raw, db } = freshDb();
  const TS = new Date().toISOString();
  ins(raw, 'standards_revisions', { id: 'std_ri', rev: 1, active: 1, created_at: TS, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  const ENV = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'zz-ri-admin-' + Math.random().toString(36).slice(2) };
  const MODS = {
    '/api/operator/plan': '../../functions/api/operator/plan.js',
    '/api/operator/route-insert': '../../functions/api/operator/route-insert.js',
    '/api/operator/settings': '../../functions/api/operator/settings.js',
    '/api/operator/crew-intent': '../../functions/api/operator/crew-intent.js'
  };
  const call = async (path, { body = null } = {}) => {
    const mod = await import(MODS[path.split('?')[0]]);
    const m = body ? 'POST' : 'GET';
    const fn = mod['onRequest' + m.charAt(0) + m.slice(1).toLowerCase()];
    const bg = [];
    const res = await fn({ request: new Request('https://hsf.test' + path, { method: m,
        headers: { Authorization: 'Bearer ' + ENV.HSF_OPERATOR_TOKEN, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined }), env: ENV, params: {}, waitUntil: (p) => bg.push(p) });
    let j = null; try { j = await res.json(); } catch { j = null; }
    await Promise.allSettled(bg);
    return { status: res.status, data: j && j.data !== undefined ? j.data : j, error: j && j.error, raw: j };
  };
  const driver = (name, je, av = {}) => {
    const id = 'drv_ri' + (++seq);
    ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, preferred_group: 1,
      role: 'DRIVER', created_at: TS, updated_at: TS });
    ins(raw, 'trucks', { id: 'trk_ri' + seq, driver_id: id, name: name + ' truck', active: 1, capacity_evidence: 'MODEL_ESTIMATE',
      capacity_juniors: 0, model_planning_je: je, make: 'Chevrolet', model: 'Silverado', created_at: TS, updated_at: TS });
    if (av !== null) {
      ins(raw, 'driver_availability', { id: 'av_ri' + (++seq), driver_id: id, delivery_date: date, response: 'YES',
        requested_start: '08:00', estimated_end: '18:00', end_is_hard: 0, created_at: TS, updated_at: TS, ...av });
    }
    return id;
  };
  const order = (pkg = 'JUNIOR', extra = {}) => {
    const id = 'ord_ri' + (++seq);
    ins(raw, 'orders', { id, canonical_key: 'kri' + seq, customer_name: 'ZZ ' + WORDS[seq % WORDS.length] + ' ' + seq,
      phone: '(555) 010-01' + String(10 + (seq % 80)), address: (200 + seq * 9) + ' Invented Fixture Ln, Ball Ground, GA',
      package: pkg, service: 'STACKED', order_status: 'ACKNOWLEDGED', requested_date: date, time_window: '8:00am-6:00pm',
      amount_due_cents: 29500, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', ...extra });
    ins(raw, 'order_items', { id: 'oi_ri' + seq, order_id: id, seq: 1, package: pkg, quantity: 1, created_at: TS, updated_at: TS });
    return id;
  };
  const stops = () => raw.prepare(
    `SELECT r.driver_id, r.status AS route_status, r.version, s.order_id, s.stop_sequence, s.planned_arrival_min, s.planned_departure_min
       FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE r.route_date = ? AND r.status != 'CANCELED'
      ORDER BY r.driver_id, s.stop_sequence`).all(date);
  const count = (t) => raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  const approveRepair = (env, key) => call('/api/operator/plan', { body: { date, action: 'APPROVE_ALL', source: 'REPAIR',
    plan_id: env.plan_id, server_plan_token: env.server_plan_token, input_hash: env.input_hash,
    plan_fingerprint: env.plan_fingerprint, idempotency_key: key,
    assignments: env.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  return { raw, call, driver, order, stops, count, approveRepair };
}

const H = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

try { await main(); }
catch (e) { failures += 1; console.log('FAIL the suite threw: ' + ((e && e.stack) || e)); }
finally { globalThis.Date = RealDate; }
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);

async function main() {
  setClock('2031-06-14T01:30:00.000Z');                  // Friday 9:30 PM in Georgia, the evening before
  const D = '2031-06-14';
  const w = world(D);

  console.log('\n==== a sent day with two drivers, then Lowell says YES 10:00-14:00 hard ====');
  const reed = w.driver('ZZ Reedling', 1.55, { requested_start: '07:15', estimated_end: '17:00' });
  const frohn = w.driver('ZZ Frohnwick', 2.2, { requested_start: '07:15', estimated_end: '17:00' });
  for (let i = 0; i < 4; i++) w.order('JUNIOR');
  await w.call('/api/operator/crew-intent', { body: { date: D, mode: 'USE_ALL' } });
  const sent = await approveDay(w.call, D);
  ok('the day is sent', sent.ok, sent);
  const before = w.stops();
  ok('  both drivers carry work, nobody else', new Set(before.map((s) => s.driver_id)).size === 2 && before.length === 4, before);
  const versionBefore = Math.max(...before.map((s) => Number(s.version)));

  tick(5);
  const lowell = w.driver('ZZ Loganberry', 2.3, { requested_start: '10:00', estimated_end: '14:00', end_is_hard: 1, end_basis: 'STATED' });
  const x1 = w.order('JUNIOR'), x2 = w.order('JUNIOR');
  const x3 = w.order('JUNIOR');                                           // a third, for the refusal
  const early = w.order('JUNIOR', { time_commitment: '8:00am-9:00am', time_window: '8:00am-9:00am' });
  const otherDay = w.order('JUNIOR', { requested_date: '2031-06-21' });
  const nobody = w.driver('ZZ Quillon', 2.2, null);                       // no YES on file
  const routeOf = (d) => before.filter((s) => s.driver_id === d).map((s) => s.order_id);
  const sentOrder = routeOf(reed);

  console.log('\n==== refusals write nothing ====');
  const artifacts0 = w.count('plan_artifacts'), stops0 = JSON.stringify(w.stops());
  const tooMuch = await w.call('/api/operator/route-insert', { body: { date: D, driver_id: lowell, order_ids: [x1, x2, x3], after_order_id: null } });
  ok('three Juniors on his 2.3 truck (a reload past 2:00 PM) are refused (409) in words', tooMuch.status === 409 &&
    /finish|2:00/i.test(String(tooMuch.error && tooMuch.error.message || JSON.stringify(tooMuch.raw))), tooMuch.raw);
  const promise = await w.call('/api/operator/route-insert', { body: { date: D, driver_id: lowell, order_ids: [early], after_order_id: null } });
  ok('a customer promised 8-9 AM on a driver who starts at 10 is refused (409)', promise.status === 409, promise.raw);
  const notDay = await w.call('/api/operator/route-insert', { body: { date: D, driver_id: lowell, order_ids: [otherDay] } });
  ok('an order booked for another day is refused, NOT_ON_THIS_DAY', notDay.status === 409 &&
    JSON.stringify(notDay.raw).includes('NOT_ON_THIS_DAY'), notDay.raw);
  const already = await w.call('/api/operator/route-insert', { body: { date: D, driver_id: lowell, order_ids: [sentOrder[0]] } });
  ok('an order already on a route is refused, ALREADY_ON_A_ROUTE', already.status === 409 &&
    JSON.stringify(already.raw).includes('ALREADY_ON_A_ROUTE'), already.raw);
  const noYes = await w.call('/api/operator/route-insert', { body: { date: D, driver_id: nobody, order_ids: [x1] } });
  ok('a driver with no YES is refused, DRIVER_NOT_ON_DAY', noYes.status === 409 &&
    JSON.stringify(noYes.raw).includes('DRIVER_NOT_ON_DAY'), noYes.raw);
  ok('  nothing was written: no plan artifact, no route change', w.count('plan_artifacts') === artifacts0 &&
    JSON.stringify(w.stops()) === stops0, { artifacts: [artifacts0, w.count('plan_artifacts')] });

  console.log('\n==== THE LOWELL CASE: two Juniors on Lowell, nobody else moves ====');
  const pv = await w.call('/api/operator/route-insert', { body: { date: D, driver_id: lowell, order_ids: [x1, x2], after_order_id: null } });
  ok('the preview is accepted', pv.status === 200 && pv.data && pv.data.server_plan_token, pv.raw);
  const env = pv.data || {};
  const lg = (env.plan && env.plan.assignments || []).find((a) => a.driver_id === lowell);
  ok('  Lowell gets a new route with exactly the two deliveries, in that order',
    lg && lg.stops.map((s) => s.order_id).join(',') === [x1, x2].join(',') && env.target && env.target.new_route, lg);
  const lastDep = lg ? Math.max(...lg.stops.map((s) => s.planned_departure_min)) : null;
  ok('  every stop is timed, starting no earlier than 10:00', lg && lg.stops.every((s) => Number.isFinite(s.planned_arrival_min) &&
    s.planned_arrival_min >= H('10:00')), lg && lg.stops);
  const finishMin = env.target && env.target.finishes ? (() => { const m = /(\d+):(\d+) (AM|PM)/.exec(env.target.finishes);
    return (Number(m[1]) % 12 + (m[3] === 'PM' ? 12 : 0)) * 60 + Number(m[2]); })() : null;
  ok('  he is back by his hard 2:00 PM end (finishes ' + (env.target && env.target.finishes) + ')',
    finishMin !== null && finishMin <= H('14:00') && lastDep <= H('14:00'), env.target);
  const others = (env.plan.assignments || []).filter((a) => a.driver_id !== lowell);
  ok('  the other two routes are offered exactly as sent (stops, order, planned times)',
    others.length === 2 && others.every((a) => JSON.stringify(a.stops.map((s) => [s.order_id, s.planned_arrival_min, s.planned_departure_min])) ===
      JSON.stringify(before.filter((s) => s.driver_id === a.driver_id).map((s) => [s.order_id, s.planned_arrival_min, s.planned_departure_min]))),
    { others: others.map((a) => a.stops), before });
  ok('  timed with the owner’s barn: two load positions by default', env.barn_load_positions === 2, env.barn_load_positions);
  ok('  says what happens in words', /Nobody else moves/.test(String(env.says || '')), env.says);

  tick(1);
  const ap = await w.approveRepair(env, 'route-insert-lowell-' + D);
  ok('APPROVE_ALL (source REPAIR) commits it', ap.status === 200, ap.raw);
  const after = w.stops();
  ok('  Lowell’s approved route carries the two deliveries', after.filter((s) => s.driver_id === lowell).map((s) => s.order_id).join(',') === [x1, x2].join(','), after);
  ok('  with the previewed times', JSON.stringify(after.filter((s) => s.driver_id === lowell).map((s) => [s.planned_arrival_min, s.planned_departure_min])) ===
    JSON.stringify(lg.stops.map((s) => [s.planned_arrival_min, s.planned_departure_min])), after);
  for (const d of [reed, frohn]) {
    ok('  ' + d + ': same stops, same order, same planned times as sent',
      JSON.stringify(after.filter((s) => s.driver_id === d).map((s) => [s.order_id, s.planned_arrival_min, s.planned_departure_min])) ===
      JSON.stringify(before.filter((s) => s.driver_id === d).map((s) => [s.order_id, s.planned_arrival_min, s.planned_departure_min])), after);
  }
  ok('  the day has a new version', Math.max(...after.filter((s) => s.driver_id !== lowell).map((s) => Number(s.version))) >= versionBefore &&
    w.raw.prepare(`SELECT MAX(version) AS v FROM plan_versions WHERE delivery_date = ?`).get(D).v >= 2, after.map((s) => s.version));
  const commits = w.raw.prepare(`SELECT COUNT(*) AS n FROM plan_commits WHERE delivery_date = ? AND status = 'COMMITTED'`).get(D).n;
  ok('  two commits for the day (the send, then the insertion)', commits === 2, commits);

  console.log('\n==== the barn setting reaches the insertion ====');
  const set1 = await w.call('/api/operator/settings', { body: { key: 'barn', value: { load_positions: 1 } } });
  ok('barn.load_positions = 1 is saved', set1.status === 200, set1.raw);
  const bad = await w.call('/api/operator/settings', { body: { key: 'barn', value: { load_positions: 9 } } });
  ok('  9 positions is refused', bad.status === 400, bad.raw);
  const pv1 = await w.call('/api/operator/route-insert', { body: { date: D, driver_id: lowell, order_ids: [x3], after_order_id: x2 } });
  /* A third Junior after his two needs a reload past 2:00 PM, so it is refused either way; what is held here is that the
     owner's number is what the insertion was timed with. */
  ok('  the next insertion is timed with one position (a third Junior after his two: refused, past his end)',
    pv1.status === 409 && JSON.stringify(pv1.raw).includes('"barn_load_positions":1'), pv1.raw);
  const set2 = await w.call('/api/operator/settings', { body: { key: 'barn', value: { load_positions: 2 } } });
  ok('  back to 2', set2.status === 200 && set2.data.settings.load_positions === 2, set2.raw);
}
