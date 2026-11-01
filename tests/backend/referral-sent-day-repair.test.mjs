/* A REFERRED ORDER ON A SENT DAY GOES WITH THE REFERRER, OR THE REPAIR SAYS WHY (route-change-notice-1).
 *
 * Production, Sun 2026-11-01: the owner set preferred_driver_id = Ansel on a new CUSTOM order for a day already sent.
 * The rolling repair (GET /operator/plan?replan=1) put it on Warrick Cleland, pins_not_kept was empty, and APPROVE_ALL then
 * refused with REFERRER_NOT_WITH_ORDER. The repair and the approval preflight disagreed about one rule.
 *
 * The invariant now (referral-pins.mjs referralRepairPins, read by both repair engines and by plan.js's final check):
 *   - a referred order on a sent day is placed with the referrer when he can take it, and that repair can be sent;
 *   - when he cannot (he is not driving), the repair still places it AND names it in pins_not_kept, with the
 *     referral's own words, so the refusal at APPROVE_ALL is never the first anybody hears of it;
 *   - the owner's explicit "deliver without him this time" (the override) takes it out of pins_not_kept.
 *
 * Memory tier, end to end in-process: the real endpoints, the real schema. Invented ZZ fixtures only.
 *
 *   node tests/backend/referral-sent-day-repair.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { giveTruck, approveDay } from './_approve-helper.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 900)); }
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

try { await main(); }
catch (e) { failures += 1; console.log('FAIL the suite threw: ' + ((e && e.stack) || e)); }
finally { globalThis.Date = RealDate; }

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);

async function main() {
  const D = '2031-06-07';                                      // a Saturday
  setClock('2031-06-05T21:00:00.000Z');                        // the Thursday before, 5 PM in Georgia
  const { raw, db } = freshDb();
  const TS = new Date().toISOString();
  ins(raw, 'standards_revisions', { id: 'std_rsd', rev: 1, active: 1, created_at: TS, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1650 });
  const ENV = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'zz-rsd-admin-' + Math.random().toString(36).slice(2) };
  const MODS = {
    '/api/operator/plan': '../../functions/api/operator/plan.js',
    '/api/operator/trucks': '../../functions/api/operator/trucks.js',
    '/api/operator/drivers': '../../functions/api/operator/drivers.js',
    '/api/operator/orders': '../../functions/api/operator/orders.js',
    '/api/operator/order': '../../functions/api/operator/orders/[orderId].js',
    '/api/operator/availability': '../../functions/api/operator/availability.js'
  };
  const call = async (path, { body = null, method = null, params = {} } = {}) => {
    const mod = await import(MODS[path.split('?')[0]]);
    const m = method || (body ? 'POST' : 'GET');
    const fn = mod['onRequest' + m.charAt(0) + m.slice(1).toLowerCase()];
    const bg = [];
    const res = await fn({ request: new Request('https://hsf.test' + path, { method: m,
        headers: { Authorization: 'Bearer ' + ENV.HSF_OPERATOR_TOKEN, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined }),
      env: ENV, params, waitUntil: (pr) => bg.push(pr) });
    let j = null; try { j = await res.json(); } catch { j = null; }
    await Promise.allSettled(bg);
    return { status: res.status, data: j && j.data !== undefined ? j.data : j };
  };
  const helperCall = (path, o = {}) => call(path, { body: o.body || null, method: o.method || null });
  const refer = (orderId, driverId) => call('/api/operator/order', { method: 'PATCH', params: { orderId },
    body: { preferred_driver_id: driverId } });

  const replan = async () => {
    tick(2);
    const r = await call('/api/operator/plan?date=' + D + '&replan=1');
    const env = r.data || {};
    const by = new Map(((env.plan && env.plan.assignments) || []).map((a) => [a.driver_id, (a.stops || []).map((s) => s.order_id)]));
    return { env, by, missed: ((env.repair_summary && env.repair_summary.pins_not_kept) || []) };
  };
  const holder = (by, orderId) => { for (const [d, list] of by) if (list.includes(orderId)) return d; return null; };
  /* APPROVE exactly what the repair offered, the way the Operator's APPROVE & SEND does (approveDay's contract). */
  let seq = 0;
  const approveOffer = (env) => call('/api/operator/plan', { body: {
    date: D, action: 'APPROVE_ALL', plan_id: env.plan_id, server_plan_token: env.server_plan_token,
    input_hash: env.input_hash, plan_fingerprint: env.plan_fingerprint, idempotency_key: 'rsd_' + (++seq) + '_' + Date.now(),
    assignments: env.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })),
    objective: env.plan.objective, engine: env.plan.engine } });

  /* ---------------------------------------------------------------- setup */
  const DRV = {};
  for (const [k, name, ph, drives] of [['x', 'ZZ Quill Ashbury', '61', true], ['y', 'ZZ Rook Tamberlane', '62', true],
    ['z', 'ZZ Wren Hollowmere', '63', false]]) {
    const r = await call('/api/operator/drivers', { body: { display_name: name, phone: '(555) 010-01' + ph, training_status: 'READY',
      driver_tier: 1, issue_device: true } });
    DRV[k] = r.data && r.data.driver_id;
    const t = await giveTruck(helperCall, DRV[k], { capacity_juniors: 8 });
    ok('setup: ' + name + ' exists with a truck', !!DRV[k] && t && t.status === 200, [r.data, t && t.data]);
    if (!drives) continue;
    const a = await call('/api/operator/availability', { body: { date: D, driver_id: DRV[k], response: 'YES',
      requested_start: '08:00', estimated_end: '18:00' } });
    ok('setup: ' + name + ' says YES for the day', a.status === 200, a.data);
  }
  const newOrder = async (key, name, i) => {
    const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'rsd-' + key, customer_name: name,
      phone: '(555) 010-01' + (70 + i), address: (201 + i * 11) + ' Invented Pinfold Rd, Cumming', service: 'STACKED',
      requested_date: D, time_window: '8:00am-6:00pm', source_timestamp: new Date().toISOString(),
      items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
    ok('setup: the order for ' + name + ' is taken', o.status === 200 && !!(o.data && o.data.order_id), o.data);
    return o.data && o.data.order_id;
  };
  const FIRST = [];
  for (const [i, name] of ['ZZ Orla Brindlecombe', 'ZZ Piers Hatherwick', 'ZZ Tamsin Ollerby', 'ZZ Ivo Kestrelmoor'].entries()) {
    FIRST.push(await newOrder('a' + i, name, i));
  }
  /* One referral each before the day is planned, so both drivers go out with a sent route (as on 11/1). */
  ok('setup: an early order is referred by each driver', (await refer(FIRST[0], DRV.x)).status === 200 &&
    (await refer(FIRST[1], DRV.y)).status === 200, null);
  const ap = await approveDay(helperCall, D);
  ok('the day is sent (APPROVE_ALL)', ap.ok, { status: ap.status, data: ap.data && (ap.data.error || ap.data) });
  const routed = raw.prepare(`SELECT DISTINCT r.driver_id FROM routes r JOIN route_stops s ON s.route_id = r.id
    WHERE r.route_date = ? AND r.status = 'APPROVED'`).all(D).map((r) => r.driver_id);
  ok('setup: both driving drivers have a sent route (as on 11/1)', routed.includes(DRV.x) && routed.includes(DRV.y), routed);

  /* ============================================ 1. the referrer can take it: the repair puts it with him */
  console.log('\n== a late order, referred by the driver the repair would NOT have chosen ==');
  const late = await newOrder('late', 'ZZ Emmeline Dapplewood', 9);
  let rp = await replan();
  const naturally = holder(rp.by, late);
  ok('without a referral, the repair places the late order with somebody', !!naturally, [...rp.by.entries()]);
  const referrer = naturally === DRV.x ? DRV.y : DRV.x;
  const rf = await refer(late, referrer);
  ok('the owner sets "referred by" to the other driver', rf.status === 200, rf.data);

  rp = await replan();
  ok('the repair now puts the referred order with the referrer', holder(rp.by, late) === referrer,
    { referrer, by: [...rp.by.entries()], missed: rp.missed });
  ok('  and does not call it a pin it could not keep', !rp.missed.some((p) => p.order_id === late), rp.missed);
  const sentRepair = await approveOffer(rp.env);
  ok('  and that repair can be sent (no REFERRER_NOT_WITH_ORDER)', sentRepair.status === 200,
    { status: sentRepair.status, data: sentRepair.data });
  const onPhone = raw.prepare(`SELECT r.driver_id FROM route_stops s JOIN routes r ON r.id = s.route_id
    WHERE s.order_id = ? AND r.route_date = ? AND r.status = 'APPROVED'`).get(late, D);
  ok('  and the referrer’s route carries it', onPhone && onPhone.driver_id === referrer, onPhone);
  ok('  and nothing was stored as a pin by a GET', raw.prepare(`SELECT COUNT(*) AS n FROM route_order_pins WHERE order_id = ?`)
    .get(late).n === 0, null);

  /* ============================================ 2. the referrer is not driving: placed, and named */
  console.log('\n== a late order referred by a driver who is not driving the day ==');
  const late2 = await newOrder('late2', 'ZZ Corin Ashgrove', 10);
  const rf2 = await refer(late2, DRV.z);
  ok('the owner sets "referred by" to a driver who is not driving', rf2.status === 200, rf2.data);
  rp = await replan();
  ok('the repair still places the delivery (nothing is dropped for a referral)', !!holder(rp.by, late2), [...rp.by.entries()]);
  const named = rp.missed.find((p) => p.order_id === late2);
  ok('  and names it in pins_not_kept', !!named, rp.missed);
  ok('  as a referral, with the referrer and the reason', named && named.referral === true &&
    /referred by ZZ Wren Hollowmere/.test(named.what || '') && /not driving/.test(named.what || ''), named);
  ok('  never telling the owner to remove "his pin"', named && !/Your pin stays/.test(named.what || ''), named);
  const refused = await approveOffer(rp.env);
  ok('  and the approval refuses it for the same reason', refused.status !== 200 &&
    JSON.stringify(refused.data || {}).includes('REFERRER_NOT_WITH_ORDER'), { status: refused.status, data: refused.data });

  /* ============================================ 3. the owner says "deliver without him this time" */
  ins(raw, 'operator_settings', { key: 'referral_override:' + D, value_json: JSON.stringify({ orders: {
    [late2]: { reason: 'he is not driving', by: 'test', at: new Date().toISOString(), driver_id: DRV.z } } }),
    updated_at: new Date().toISOString(), updated_by: 'test' });
  rp = await replan();
  ok('with the owner’s override the repair no longer names it', !rp.missed.some((p) => p.order_id === late2), rp.missed);
  const sent3 = await approveOffer(rp.env);
  ok('  and the repair can be sent', sent3.status === 200, { status: sent3.status, data: sent3.data });
}
