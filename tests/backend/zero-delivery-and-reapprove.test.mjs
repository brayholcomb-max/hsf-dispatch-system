/* TWO PRODUCTION BUGS OF 2026-10-22 (operator-walkthrough-fixes-1). No server: an in-memory D1 with every migration.
 *
 *   A  A $0 COMPLIMENTARY delivery is NO PAYMENT DUE everywhere, never unpaid. TODAY raised CRITICAL "Unpaid delivery ·
 *      0.00" (MONEY_UNPAID) because no payment_status row existed, and AMOUNT_CORRECTED to 0 flipped its revenue entry from
 *      NO_PAYMENT_DUE to UNPAID (statusFor(0, 0) said UNPAID). Checked: statusFor, the money screen's correction, the
 *      MONEY_UNPAID card, FOLLOW_UP_UNPAID; a $295 delivery nobody paid is still unpaid everywhere.
 *   B  A re-approval (MANUAL here, as in production) that includes the changed stop closes the REAPPROVE obligation and
 *      resolves the order-edit ORDER_CHANGED_AFTER_APPROVAL exception; a driver's correction at the door is left alone.
 *
 *   node tests/backend/zero-delivery-and-reapprove.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { approveDay } from './_approve-helper.mjs';
import { statusFor } from '../../functions/_lib/revenue.mjs';
import { deriveObligations } from '../../functions/_lib/obligations.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 700)); }
};
const eq = (what, a, b) => ok(what + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

const RealDate = Date;
let offset = 0;
class FakeDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); }
  static now() { return RealDate.now() + offset; }
}
globalThis.Date = FakeDate;
const setClock = (iso) => { offset = RealDate.parse(iso) - RealDate.now(); };
const tick = (min = 1) => setClock(new RealDate(Date.now() + min * 60000).toISOString());

let seq = 0;
function world(date) {
  const { raw, db } = freshDb();
  const TS = new Date().toISOString();
  ins(raw, 'standards_revisions', { id: 'std_zr', rev: 1, active: 1, created_at: TS, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  const ENV = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'zz-zr-admin-' + Math.random().toString(36).slice(2) };
  const MODS = {
    '/api/operator/plan': '../../functions/api/operator/plan.js',
    '/api/operator/crew-intent': '../../functions/api/operator/crew-intent.js',
    '/api/operator/money': '../../functions/api/operator/money.js',
    '/api/operator/today': '../../functions/api/operator/today.js'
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
    return { status: res.status, data: j && j.data !== undefined ? j.data : j, error: j && j.error };
  };
  const driver = (name, je) => {
    const id = 'drv_zr' + (++seq);
    ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, preferred_group: 1,
      role: 'DRIVER', created_at: TS, updated_at: TS });
    ins(raw, 'trucks', { id: 'trk_zr' + seq, driver_id: id, name: name + ' truck', active: 1, capacity_evidence: 'MODEL_ESTIMATE',
      capacity_juniors: 0, model_planning_je: je, make: 'Ford', model: 'F-150', created_at: TS, updated_at: TS });
    ins(raw, 'driver_availability', { id: 'av_zr' + (++seq), driver_id: id, delivery_date: date, response: 'YES',
      requested_start: '08:00', estimated_end: '18:00', end_is_hard: 0, created_at: TS, updated_at: TS });
    return id;
  };
  const order = (pkg = 'SOPHOMORE') => {
    const id = 'ord_zr' + (++seq);
    ins(raw, 'orders', { id, canonical_key: 'kzr' + seq, customer_name: 'ZZ Patron ' + seq, phone: '(555) 010-02' + String(10 + (seq % 80)),
      address: (100 + seq * 7) + ' Invented Fixture Rd, Ball Ground, GA', package: pkg, service: 'STACKED',
      order_status: 'ACKNOWLEDGED', requested_date: date, time_window: '8:00am-6:00pm', amount_due_cents: 10900,
      created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
    ins(raw, 'order_items', { id: 'oi_zr' + seq, order_id: id, seq: 1, package: pkg, quantity: 1, created_at: TS, updated_at: TS });
    return id;
  };
  return { raw, db, call, driver, order, TS };
}

try { await main(); }
catch (e) { failures += 1; console.log('FAIL the suite threw: ' + ((e && e.stack) || e)); }
finally { globalThis.Date = RealDate; }
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);

async function main() {
  console.log('\n==== A. a $0 delivery owes nothing ====');
  eq('statusFor(0, 0) is NO_PAYMENT_DUE, never UNPAID', statusFor(0, 0), 'NO_PAYMENT_DUE');
  eq('  even with a reported method', statusFor(0, 0, { reportedMethod: 'CASH' }), 'NO_PAYMENT_DUE');
  eq('  a $295 delivery with nothing received is still UNPAID', statusFor(29500, 0), 'UNPAID');
  eq('  and with a method reported, AWAITING_CONFIRMATION', statusFor(29500, 0, { reportedMethod: 'VENMO' }), 'AWAITING_CONFIRMATION');
  eq('  money on a $0 delivery is RECEIVED (an extra to classify), not unpaid', statusFor(0, 500), 'RECEIVED');

  setClock('2031-06-11T16:00:00.000Z');                 // Wednesday noon in Georgia
  const D = '2031-06-10';                                // yesterday: the deliveries are done
  const w = world(D);
  const drv = w.driver('ZZ Jake Zeroday', 3);
  ins(w.raw, 'routes', { id: 'rte_zr', route_date: D, driver_id: drv, status: 'APPROVED', version: 1, approved_at: w.TS,
    created_at: w.TS, updated_at: w.TS, data_mode: 'PRODUCTION' });
  const free = w.order('JUNIOR'), paid = w.order('JUNIOR');
  w.raw.prepare(`UPDATE orders SET amount_due_cents = 0, pricing_treatment = 'COMPLIMENTARY', order_status = 'COMPLETED' WHERE id = ?`).run(free);
  w.raw.prepare(`UPDATE orders SET amount_due_cents = 29500, order_status = 'COMPLETED' WHERE id = ?`).run(paid);
  for (const [sid, oid, amt] of [['stp_free', free, 0], ['stp_paid', paid, 29500]]) {
    ins(w.raw, 'route_stops', { id: sid, route_id: 'rte_zr', order_id: oid, stop_sequence: sid === 'stp_free' ? 1 : 2, status: 'COMPLETE',
      finalized_amount_cents: amt, finalized_basis: 'APPROVAL:rev1', created_at: w.TS, updated_at: w.TS });
  }
  ins(w.raw, 'revenue_entries', { id: 'rev_free', occurred_date: D, amount_cents: 0, received_cents: 0, status: 'NO_PAYMENT_DUE',
    charge_kind: 'COMPLIMENTARY', source_type: 'APP_DELIVERY', source_ref: 'stop:stp_free', route_stop_id: 'stp_free', order_id: free,
    customer_name: 'ZZ Patron free', data_mode: 'PRODUCTION', created_at: w.TS, updated_at: w.TS, created_by: 'test' });
  ins(w.raw, 'revenue_entries', { id: 'rev_paid', occurred_date: '2031-06-05', amount_cents: 29500, received_cents: 0, status: 'UNPAID',
    source_type: 'APP_DELIVERY', source_ref: 'stop:stp_paid', route_stop_id: 'stp_paid', order_id: paid,
    customer_name: 'ZZ Patron paid', data_mode: 'PRODUCTION', created_at: w.TS, updated_at: w.TS, created_by: 'test' });
  /* An older $0 row that a previous correction had already flipped to UNPAID, as production had. */
  ins(w.raw, 'revenue_entries', { id: 'rev_flipped', occurred_date: '2031-06-05', amount_cents: 0, received_cents: 0, status: 'UNPAID',
    charge_kind: 'COMPLIMENTARY', source_type: 'MANUAL', source_ref: 'manual:flipped', route_stop_id: 'stp_free',
    customer_name: 'ZZ Patron flipped', data_mode: 'PRODUCTION', created_at: w.TS, updated_at: w.TS, created_by: 'test' });

  const t = await w.call('/api/operator/today?date=' + D);
  const cards = ((t.data && (t.data.needs_you || t.data.alerts || [])) || []);
  const all = JSON.stringify(t.data || {});
  ok('TODAY answers', t.status === 200, t.status);
  const unpaidCards = cards.filter((c) => c.type === 'MONEY_UNPAID' || /Unpaid delivery/.test(c.title || ''));
  const nameOf = (id) => w.raw.prepare(`SELECT customer_name FROM orders WHERE id = ?`).get(id).customer_name;
  ok('TODAY raises no "Unpaid delivery · 0.00" for the complimentary delivery', !unpaidCards.some((c) => JSON.stringify(c).includes(nameOf(free))), unpaidCards);
  ok('  and still raises it for the $295 nobody paid', unpaidCards.some((c) => JSON.stringify(c).includes(nameOf(paid)) && /295/.test(JSON.stringify(c))), unpaidCards);

  const r = await w.call('/api/operator/money', { body: { route_stop_id: 'stp_free', action: 'AMOUNT_CORRECTED', amount_cents: 0 } });
  ok('AMOUNT_CORRECTED to 0 on the complimentary delivery is accepted', r.status === 200, r);
  eq('  and its revenue entry stays NO_PAYMENT_DUE (it used to become UNPAID)',
    w.raw.prepare(`SELECT status FROM revenue_entries WHERE id = 'rev_free'`).get().status, 'NO_PAYMENT_DUE');

  await deriveObligations(w.db);
  const fu = w.raw.prepare(`SELECT entity_id FROM operator_obligations WHERE type = 'FOLLOW_UP_UNPAID' AND completed_at IS NULL`).all().map((x) => x.entity_id);
  ok('FOLLOW_UP_UNPAID never chases a $0 entry, even one already marked UNPAID', !fu.includes('rev_free') && !fu.includes('rev_flipped'), fu);
  ok('  and still chases the $295', fu.includes('rev_paid'), fu);

  console.log('\n==== B. a re-approval with the changed stop closes REAPPROVE and the exception ====');
  setClock('2031-06-13T01:20:00.000Z');                 // Thursday 9:20 PM in Georgia
  const F = '2031-06-13';                                // Friday, tomorrow
  const v = world(F);
  v.driver('ZZ Bowman Reapp', 2.2); v.driver('ZZ Warrick Reapp', 2.2);
  const o1 = v.order(), o2 = v.order(), o3 = v.order();
  await v.call('/api/operator/crew-intent', { body: { date: F, mode: 'USE_ALL' } });
  const sent = await approveDay(v.call, F);
  ok('the day is approved', sent.ok, sent);
  tick(30);
  const stop = v.raw.prepare(`SELECT s.id, s.route_id FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.order_id = ? AND r.status = 'APPROVED'`).get(o1);
  const changedAt = new Date().toISOString();
  ins(v.raw, 'order_changes', { id: 'oc_zr1', order_id: o1, route_stop_id: stop.id, field: 'package', before_value: 'SOPHOMORE',
    after_value: 'JUNIOR', affects_route: 1, needs_reapproval: 1, actor_type: 'OPERATOR', actor_id: 'OPERATOR', created_at: changedAt });
  ins(v.raw, 'exceptions', { id: 'exc_edit', route_stop_id: stop.id, order_id: o1, severity: 'WARN', type: 'ORDER_CHANGED_AFTER_APPROVAL',
    message: 'Changed after approval: package, re-approve the route', resolved: 0, created_at: changedAt });
  const other = v.raw.prepare(`SELECT s.id FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.order_id = ? AND r.status = 'APPROVED'`).get(o2);
  ins(v.raw, 'exceptions', { id: 'exc_door', route_stop_id: other.id, order_id: o2, severity: 'HIGH', type: 'ORDER_CHANGED_AFTER_APPROVAL',
    message: 'ZZ Patron, the driver corrected the order at the door: 1 Sophomore -> 1 Freshman. Smaller.', resolved: 0, created_at: changedAt });
  await deriveObligations(v.db);
  const openRe = () => v.raw.prepare(`SELECT entity_id FROM operator_obligations WHERE type = 'REAPPROVE' AND completed_at IS NULL`).all().map((x) => x.entity_id);
  ok('the change raises "Re-approve" for that route', openRe().includes(stop.route_id), openRe());

  tick(30);
  const envM = (await v.call('/api/operator/plan?date=' + F + '&source=MANUAL')).data || {};
  const man = await v.call('/api/operator/plan', { body: { date: F, action: 'APPROVE_ALL', plan_id: envM.plan_id,
    server_plan_token: envM.server_plan_token, input_hash: envM.input_hash, plan_fingerprint: envM.plan_fingerprint,
    source: 'MANUAL', idempotency_key: 'zr-manual-' + F,
    assignments: ((envM.plan && envM.plan.assignments) || []).map((a) => ({ driver_id: a.driver_id, stops: (a.stops || []).map((s) => ({ order_id: s.order_id })) })) } });
  ok('the day is re-approved MANUAL', man.status === 200, man.error || man.data);
  eq('  the order-edit exception is resolved by the approval', v.raw.prepare(`SELECT resolved, resolved_by FROM exceptions WHERE id = 'exc_edit'`).get(),
    { resolved: 1, resolved_by: 'SYSTEM' });
  eq('  the driver\'s correction at the door is left for a person', v.raw.prepare(`SELECT resolved FROM exceptions WHERE id = 'exc_door'`).get().resolved, 0);
  await deriveObligations(v.db);
  ok('  and "Re-approve the route" is closed on the next pass', !openRe().includes(stop.route_id), openRe());
  const closed = v.raw.prepare(`SELECT evidence_ref FROM operator_obligations WHERE type = 'REAPPROVE' AND entity_id = ?`).get(stop.route_id);
  eq('  saying why', closed && closed.evidence_ref, 'ROUTE_APPROVED_AGAIN');
  /* A change AFTER the re-approval asks again. */
  tick(30);
  ins(v.raw, 'order_changes', { id: 'oc_zr2', order_id: o3, route_stop_id: v.raw.prepare(`SELECT s.id FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.order_id = ? AND r.status = 'APPROVED'`).get(o3).id,
    field: 'package', before_value: 'SOPHOMORE', after_value: 'JUNIOR', affects_route: 1, needs_reapproval: 1, actor_type: 'OPERATOR',
    actor_id: 'OPERATOR', created_at: new Date().toISOString() });
  await deriveObligations(v.db);
  ok('a later change raises it again', openRe().length >= 1, openRe());
}
