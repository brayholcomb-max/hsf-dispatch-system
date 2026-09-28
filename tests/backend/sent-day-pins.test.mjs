/* IN-9 — A PIN LYLE SET STAYS AUTHORITATIVE IN EVERY LATER SENT-DAY REPAIR (2026-09-28).
 *
 * The defect: neither repair engine (rolling-dispatch.mjs, repair-plan.mjs) read the owner's route
 * pins. On a sent day:
 *   - a PIN_CHANGED check settled NO_CHANGE, so Lyle's pin never reached REVIEW REPAIR;
 *   - a repair set off by something else (a new order, a driver's hours) re-solved without the pin
 *     and silently dropped Lyle's order of the day or his "this delivery goes with that driver";
 *   - on a day that had started, ROLLING never reordered remaining stops for a pin, and an inserted
 *     late order could land in front of a delivery Lyle had put first.
 *
 * The invariant (route-pins.mjs is the one pin authority, read by both engines):
 *   a pin Lyle explicitly set is kept by every later sent-day repair unless he removes or changes it,
 *   or it has become physically impossible; an impossible pin is never silently ignored: the repair
 *   comes back NEEDS_APPROVAL with PIN_NOT_KEPT naming the order and the pin.
 *
 * Memory tier, end to end in-process: the real endpoints (drivers, trucks, availability, orders,
 * route-pins, plan GET / APPROVE_ALL), the real background repair (considerRepair via plan.js), the
 * real schema. Invented ZZ fixtures only.
 *
 *   node tests/backend/sent-day-pins.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { giveTruck, approveDay } from './_approve-helper.mjs';
import { rollingRepair } from '../../functions/_lib/rolling-dispatch.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 900)); }
};
const eq = (what, a, b) => ok(what + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

/* THE FAKE CLOCK: the repair's 30-second coalescing window is per trigger, so each step moves time on. */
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
  ins(raw, 'standards_revisions', { id: 'std_sdp', rev: 1, active: 1, created_at: TS, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1650 });
  /* The server's admin secret, in-process only (route-repair-auto.mjs planCall). Invented here. */
  const ENV = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'zz-sdp-admin-' + Math.random().toString(36).slice(2) };
  const MODS = {
    '/api/operator/plan': '../../functions/api/operator/plan.js',
    '/api/operator/trucks': '../../functions/api/operator/trucks.js',
    '/api/operator/drivers': '../../functions/api/operator/drivers.js',
    '/api/operator/orders': '../../functions/api/operator/orders.js',
    '/api/operator/availability': '../../functions/api/operator/availability.js',
    '/api/operator/route-pins': '../../functions/api/operator/route-pins.js'
  };
  const call = async (path, { body = null, method = null } = {}) => {
    const mod = await import(MODS[path.split('?')[0]]);
    const m = method || (body ? 'POST' : 'GET');
    const fn = mod['onRequest' + m.charAt(0) + m.slice(1).toLowerCase()];
    const bg = [];
    const res = await fn({ request: new Request('https://hsf.test' + path, { method: m,
        headers: { Authorization: 'Bearer ' + ENV.HSF_OPERATOR_TOKEN, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined }),
      env: ENV, params: {}, waitUntil: (pr) => bg.push(pr) });
    let j = null; try { j = await res.json(); } catch { j = null; }
    await Promise.allSettled(bg);                              // the background repair finishes first
    return { status: res.status, data: j && j.data !== undefined ? j.data : j };
  };
  const helperCall = (path, o = {}) => call(path, { body: o.body || null, method: o.method || null });

  const sent = (date) => {
    const rows = raw.prepare(`SELECT r.driver_id, s.order_id, s.status FROM route_stops s JOIN routes r ON r.id = s.route_id
      WHERE r.route_date = ? AND r.status = 'APPROVED' ORDER BY r.driver_id, s.stop_sequence`).all(date);
    const m = new Map();
    for (const r of rows) { if (!m.has(r.driver_id)) m.set(r.driver_id, []); m.get(r.driver_id).push(r.order_id); }
    return m;
  };
  const lastRun = (date, trigger) => {
    const r = raw.prepare(`SELECT * FROM repair_attempts WHERE delivery_date = ? AND trigger_kind = ? AND verdict != 'COALESCED'
      ORDER BY started_at DESC LIMIT 1`).get(date, trigger);
    if (r) { try { r.reasons = JSON.parse(r.reasons_json || '[]'); } catch { r.reasons = []; } }
    return r || null;
  };
  const kinds = (run) => ((run && run.reasons) || []).map((x) => x.kind).filter((k) => k !== 'IMPACT');
  const replan = async (date) => {
    const r = await call('/api/operator/plan?date=' + date + '&replan=1');
    const env = r.data || {};
    const by = new Map(((env.plan && env.plan.assignments) || []).map((a) => [a.driver_id, (a.stops || []).map((s) => s.order_id)]));
    return { env, by, kind: env.repair_kind, source: env.source };
  };
  const holder = (by, orderId) => { for (const [d, list] of by) if (list.includes(orderId)) return d; return null; };
  const inOrder = (list, ids) => { const idx = ids.map((id) => list.indexOf(id)); return idx.every((i, k) => i >= 0 && (k === 0 || i > idx[k - 1])); };

  /* ---------------------------------------------------------------- setup */
  const DRV = {};
  for (const [k, name, ph] of [['x', 'ZZ Quill Ashbury', '61'], ['y', 'ZZ Rook Tamberlane', '62']]) {
    const r = await call('/api/operator/drivers', { body: { display_name: name, phone: '(555) 010-01' + ph, training_status: 'READY',
      driver_tier: 1, issue_device: true } });
    DRV[k] = r.data && r.data.driver_id;
    const t = await giveTruck(helperCall, DRV[k], { capacity_juniors: 8 });
    ok('setup: ' + name + ' exists with a truck', !!DRV[k] && t && t.status === 200, [r.data, t && t.data]);
    const a = await call('/api/operator/availability', { body: { date: D, driver_id: DRV[k], response: 'YES',
      requested_start: '08:00', estimated_end: '18:00' } });
    ok('setup: ' + name + ' says YES for the day', a.status === 200, a.data);
  }
  const newOrder = async (date, key, name, i, extra = {}) => {
    const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'sdp-' + key, customer_name: name,
      phone: '(555) 010-01' + (70 + i), address: (201 + i * 11) + ' Invented Pinfold Rd, Cumming', service: 'STACKED',
      requested_date: date, time_window: '8:00am-6:00pm', source_timestamp: new Date().toISOString(),
      items: [{ package: 'SOPHOMORE', quantity: 1 }], ...extra } });
    ok('setup: the order for ' + name + ' is taken', o.status === 200 && !!(o.data && o.data.order_id), o.data);
    return o.data && o.data.order_id;
  };
  const ORD = [];
  for (const [i, name] of ['ZZ Orla Brindlecombe', 'ZZ Piers Hatherwick', 'ZZ Tamsin Ollerby', 'ZZ Ivo Kestrelmoor'].entries()) {
    ORD.push(await newOrder(D, 'a' + i, name, i));
  }
  const ap = await approveDay(helperCall, D);
  ok('the day is sent (APPROVE_ALL)', ap.ok, { status: ap.status, data: ap.data && (ap.data.error || ap.data) });
  let S = sent(D);
  const X = [...S.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  const xId = X[0], xStops = X[1];
  ok('setup: one driver carries at least three stops on the sent day', xStops.length >= 3, [...S.entries()]);
  const yId = xId === DRV.x ? DRV.y : DRV.x;
  console.log('   sent: ' + JSON.stringify([...S.entries()]));

  /* ============================================================ 1. PIN_CHANGED reaches REVIEW REPAIR */
  console.log('\n==== 1. Lyle moves a stop first on the sent day (MOVE) ====');
  tick();
  const moved = xStops[xStops.length - 1];
  let r = await call('/api/operator/route-pins', { body: { date: D, order_id: moved, action: 'MOVE', after_order_id: null, driver_id: xId } });
  ok('the MOVE is accepted', r.status === 200, r.data);
  const pinned = (r.data && r.data.decisions || []).filter((d) => d.kind === 'SEQUENCE').sort((a, b) => a.seq_rank - b.seq_rank).map((d) => d.order_id);
  eq('  Lyle\'s order of the day starts with the moved stop', pinned[0], moved);
  let run = lastRun(D, 'PIN_CHANGED');
  eq('the PIN_CHANGED repair is NOT "no change": it waits for Lyle (NEEDS_APPROVAL)', run && run.verdict, 'NEEDS_APPROVAL');
  let rp = await replan(D);
  eq('REVIEW REPAIR (GET ?replan=1) is a repair', rp.source, 'REPAIR');
  eq('  and it contains Lyle\'s pin: the moved stop is first on that driver', (rp.by.get(xId) || [])[0], moved);
  ok('  and the whole pinned order is kept', inOrder(rp.by.get(xId) || [], pinned), { got: rp.by.get(xId), pinned });

  /* ============================================================ 2. a repair for another reason keeps it */
  console.log('\n==== 2. a new order arrives while the pin waits (ORDER_ADDED) ====');
  tick();
  const late = await newOrder(D, 'late', 'ZZ Wendell Gorsebrook', 7);
  run = lastRun(D, 'ORDER_ADDED');
  ok('the ORDER_ADDED repair ran and waits for Lyle', run && run.verdict === 'NEEDS_APPROVAL', run);
  rp = await replan(D);
  ok('REVIEW REPAIR still keeps Lyle\'s order of the day on that driver', inOrder(rp.by.get(xId) || [], pinned),
    { got: rp.by.get(xId), pinned, kind: rp.kind });
  ok('  and the new order is on a route', !!holder(rp.by, late), [...rp.by.entries()]);

  /* ============================================================ 3. Lyle sends the reviewed repair */
  console.log('\n==== 3. Lyle sends REVIEW REPAIR ====');
  tick();
  r = await call('/api/operator/plan', { body: { date: D, action: 'APPROVE_ALL', plan_id: rp.env.plan_id,
    server_plan_token: rp.env.server_plan_token, input_hash: rp.env.input_hash, plan_fingerprint: rp.env.plan_fingerprint,
    source: 'REPAIR', idempotency_key: 'sdp-review-1', assignments: (rp.env.plan && rp.env.plan.assignments) || [] } });
  ok('the repair is sent', r.status === 200, r.data && (r.data.error || r.data));
  S = sent(D);
  /* A MOVE records Lyle's order of that route (SEQUENCE: relative order). A delivery he never arranged,
     like the late order, may go anywhere around it, exactly as on a fresh plan. */
  ok('the sent route has the moved stop ahead of every stop it was moved in front of',
    xStops.slice(0, -1).every((id) => (S.get(xId) || []).indexOf(moved) < (S.get(xId) || []).indexOf(id)), S.get(xId));
  ok('  and Lyle\'s whole order of the day', inOrder(S.get(xId) || [], pinned), { got: S.get(xId), pinned });

  /* ============================================================ 4. hours change: barn-start re-solve */
  console.log('\n==== 4. that driver\'s hours change after the pinned day was sent (DRIVER_HOURS_CHANGED) ====');
  tick();
  r = await call('/api/operator/availability', { body: { date: D, driver_id: xId, response: 'YES', requested_start: '09:00', estimated_end: '18:00' } });
  ok('his start moves to 9:00', r.status === 200, r.data);
  run = lastRun(D, 'DRIVER_HOURS_CHANGED');
  ok('the DRIVER_HOURS_CHANGED repair ran', !!run && run.verdict !== 'RUNNING' && run.verdict !== 'FAILED', run);
  rp = await replan(D);
  const keptAfterHours = inOrder(rp.by.get(xId) || [], pinned);
  ok('the re-solve keeps Lyle\'s order of the day, or names the pin it could not keep (PIN_NOT_KEPT)',
    keptAfterHours || (run.verdict === 'NEEDS_APPROVAL' && kinds(run).includes('PIN_NOT_KEPT')),
    { kind: rp.kind, got: rp.by.get(xId), pinned, run: run && { verdict: run.verdict, reasons: kinds(run) } });
  ok('  it keeps it (a later start on a wide-window day is no reason to drop it)', keptAfterHours, { kind: rp.kind, got: rp.by.get(xId) });
  tick();
  r = await call('/api/operator/availability', { body: { date: D, driver_id: xId, response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
  ok('his start back to 8:00', r.status === 200, r.data);

  /* ============================================================ 5. ASSIGN on a sent day */
  console.log('\n==== 5. Lyle gives one delivery to the other driver (ASSIGN) ====');
  const giving = (S.get(xId) || []).find((id) => !pinned.includes(id)) || (S.get(xId) || [])[1];
  tick();
  r = await call('/api/operator/route-pins', { body: { date: D, order_id: giving, action: 'ASSIGN', driver_id: yId } });
  ok('the ASSIGN is accepted', r.status === 200, r.data);
  run = lastRun(D, 'PIN_CHANGED');
  eq('the PIN_CHANGED repair waits for Lyle', run && run.verdict, 'NEEDS_APPROVAL');
  ok('  and says the customer changes driver (CHANGES_DRIVER), naming that delivery',
    kinds(run).includes('CHANGES_DRIVER') && run.reasons.some((x) => x.kind === 'CHANGES_DRIVER' && x.order_id === giving), run && run.reasons);
  rp = await replan(D);
  eq('REVIEW REPAIR has that delivery with the driver Lyle chose', holder(rp.by, giving), yId);
  const stillPinned = pinned.filter((id) => id !== giving);
  ok('  and still keeps the rest of Lyle\'s order of the day', inOrder(rp.by.get(xId) || [], stillPinned), { got: rp.by.get(xId), stillPinned });

  /* ============================================================ 6. an impossible pin is named */
  console.log('\n==== 6. the chosen driver drops out: the pin cannot be kept, and Lyle is told ====');
  tick();
  r = await call('/api/operator/availability', { body: { date: D, driver_id: yId, response: 'NO' } });
  ok('the other driver can no longer come', r.status === 200, r.data);
  run = lastRun(D, 'DRIVER_WITHDREW');
  eq('the repair waits for Lyle', run && run.verdict, 'NEEDS_APPROVAL');
  const pnk = ((run && run.reasons) || []).find((x) => x.kind === 'PIN_NOT_KEPT' && x.order_id === giving);
  ok('  with PIN_NOT_KEPT naming the delivery and the pin', !!pnk && pnk.pin === 'DRIVER' && /ZZ /.test(pnk.what || ''), run && run.reasons);
  console.log('   Lyle reads: ' + (pnk && pnk.what));
  rp = await replan(D);
  ok('  and the delivery is still on the day, not dropped', !!holder(rp.by, giving), [...rp.by.entries()]);

  /* ============================================================ 7. ROLLING: a day under way */
  console.log('\n==== 7. a day under way (ROLLING): pins among the remaining stops ====');
  const D2 = '2031-06-14';
  for (const id of [DRV.x, DRV.y]) {
    await call('/api/operator/availability', { body: { date: D2, driver_id: id, response: id === xId ? 'YES' : 'NO',
      requested_start: id === xId ? '08:00' : undefined, estimated_end: id === xId ? '18:00' : undefined } });
  }
  const O2 = [];
  for (const [i, name] of ['ZZ Bryony Calderwick', 'ZZ Cedric Fallowmere', 'ZZ Delphine Grisby', 'ZZ Emrys Hollowell'].entries()) {
    O2.push(await newOrder(D2, 'b' + i, name, 20 + i));
  }
  const ap2 = await approveDay(helperCall, D2);
  ok('the second day is sent', ap2.ok, ap2.data && (ap2.data.error || ap2.data));
  const seq2 = sent(D2).get(xId) || [];
  eq('  one driver, four stops', seq2.length, 4);
  /* DIRECT UPDATE: the first delivery is made. The completion path itself is not under test; the repair's
     reading of a DONE stop is (classifyWork reads route_stops.status). */
  raw.prepare(`UPDATE route_stops SET status = 'COMPLETE' WHERE order_id = ? AND route_id IN (SELECT id FROM routes WHERE route_date = ?)`).run(seq2[0], D2);
  /* DIRECT INSERT: Lyle's order for the rest of the day, the remaining three reversed. (The endpoint plans
     from the whole day; the repair's reading of a stored pin is what is under test.) */
  const want = seq2.slice(1).reverse();
  want.forEach((id, i) => ins(raw, 'route_order_pins', { id: 'pin_sdp_' + i, delivery_date: D2, order_id: id, kind: 'SEQUENCE',
    reason: 'OWNER_DECISION', target_driver_id: xId, seq_rank: i, created_by: 'test', created_at: TS }));
  rp = await replan(D2);
  eq('REVIEW REPAIR is the ROLLING repair (a delivery is done)', rp.kind, 'ROLLING');
  eq('  the done stop stays first, and the remaining stops follow Lyle\'s order', rp.by.get(xId), [seq2[0], ...want]);
  const rolled = await rollingRepair(db, ENV, D2, { now: Date.now() });
  eq('rollingRepair itself reorders the remaining stops to the pin', rolled.assignments.find((a) => a.driver_id === xId).stops.map((s) => s.order_id), [seq2[0], ...want]);

  /* A FIRST pin, then a late order: the insertion may not go in front of it. */
  raw.prepare(`UPDATE route_order_pins SET removed_at = ? WHERE delivery_date = ?`).run(TS, D2);
  ins(raw, 'route_order_pins', { id: 'pin_sdp_first', delivery_date: D2, order_id: seq2[2], kind: 'FIRST',
    reason: 'CUSTOMER_PRIORITY', created_by: 'test', created_at: TS });
  tick();
  const late2 = await newOrder(D2, 'late2', 'ZZ Fenella Quarrington', 30);
  rp = await replan(D2);
  const xs = rp.by.get(xId) || [];
  eq('with a late order inserted, Lyle\'s FIRST delivery is still the first remaining stop', xs[1], seq2[2]);
  ok('  and the late order is on the route, after it', xs.includes(late2) && xs.indexOf(late2) > xs.indexOf(seq2[2]), xs);

  /* A pin to a driver who is not driving: impossible, and named. */
  raw.prepare(`UPDATE route_order_pins SET removed_at = ? WHERE delivery_date = ?`).run(TS, D2);
  ins(raw, 'route_order_pins', { id: 'pin_sdp_gone', delivery_date: D2, order_id: seq2[3], kind: 'DRIVER',
    reason: 'OWNER_DECISION', target_driver_id: yId, created_by: 'test', created_at: TS });
  const rolled2 = await rollingRepair(db, ENV, D2, { now: Date.now() });
  const nk = ((rolled2.summary && rolled2.summary.pins_not_kept) || []).find((x) => x.order_id === seq2[3]);
  ok('a pin to a driver who is not driving that day is reported, not ignored (pins_not_kept)', !!nk && nk.pin === 'DRIVER', rolled2.summary && rolled2.summary.pins_not_kept);
  ok('  and the delivery stays where it was', rolled2.assignments.some((a) => a.stops.some((s) => s.order_id === seq2[3])), rolled2.assignments);

  /* A pin that would break a customer's promise: impossible, named, and the sent order kept. */
  raw.prepare(`UPDATE route_order_pins SET removed_at = ? WHERE delivery_date = ?`).run(TS, D2);
  /* DIRECT UPDATE: the customer's promise tightens (the order-edit path is not under test). */
  raw.prepare(`UPDATE orders SET time_commitment = '8:00am-10:00am', time_window = '8:00am-10:00am' WHERE id = ?`).run(seq2[1]);
  [seq2[2], seq2[3], seq2[1]].forEach((id, i) => ins(raw, 'route_order_pins', { id: 'pin_sdp_late_' + i, delivery_date: D2, order_id: id,
    kind: 'SEQUENCE', reason: 'OWNER_DECISION', target_driver_id: xId, seq_rank: i, created_by: 'test', created_at: TS }));
  const rolled3 = await rollingRepair(db, ENV, D2, { now: Date.now() });
  const rest3 = rolled3.assignments.find((a) => a.driver_id === xId).stops.map((s) => s.order_id).filter((id) => id !== late2);
  const nk3 = ((rolled3.summary && rolled3.summary.pins_not_kept) || []).find((x) => x.order_id === seq2[1]);
  ok('a pinned order that would make a promised customer late is not applied: the sent order stays',
    JSON.stringify(rest3) === JSON.stringify(seq2), { rest3, seq2 });
  ok('  and it is named, with the promise it would break (PIN_NOT_KEPT)', !!nk3 && /late/.test(nk3.what || ''), rolled3.summary.pins_not_kept);
  console.log('   Lyle reads: ' + (nk3 && nk3.what));
  raw.prepare(`UPDATE orders SET time_commitment = '8:00am-6:00pm', time_window = '8:00am-6:00pm' WHERE id = ?`).run(seq2[1]);

  /* Wood aboard: a truck that left with its first load cannot be sent to a second-load stop first. */
  raw.prepare(`UPDATE route_order_pins SET removed_at = ? WHERE delivery_date = ?`).run(TS, D2);
  const routeId2 = raw.prepare(`SELECT id FROM routes WHERE route_date = ? AND status = 'APPROVED' AND driver_id = ?`).get(D2, xId).id;
  /* DIRECT UPDATE / INSERT: the last stop is on a second load, and the first load has left the barn. */
  raw.prepare(`UPDATE route_stops SET load_index = 2 WHERE route_id = ? AND order_id = ?`).run(routeId2, seq2[3]);
  ins(raw, 'route_load_events', { id: 'rle_sdp_1', route_id: routeId2, driver_id: xId, delivery_date: D2, load_index: 1,
    event: 'LEFT_BARN', planned_je: 1.0, created_at: new Date().toISOString() });
  ins(raw, 'route_order_pins', { id: 'pin_sdp_wood', delivery_date: D2, order_id: seq2[3], kind: 'FIRST',
    reason: 'CUSTOMER_PRIORITY', created_by: 'test', created_at: TS });
  const rolled4 = await rollingRepair(db, ENV, D2, { now: Date.now() });
  const rest4 = rolled4.assignments.find((a) => a.driver_id === xId).stops.map((s) => s.order_id).filter((id) => id !== late2);
  const nk4 = ((rolled4.summary && rolled4.summary.pins_not_kept) || []).find((x) => x.order_id === seq2[3]);
  ok('wood aboard: a second-load stop is not put in front of the load on the truck', JSON.stringify(rest4) === JSON.stringify(seq2), { rest4, seq2 });
  console.log('   Lyle reads: ' + (nk4 && nk4.what));
  ok('  and the FIRST pin is named with the reason (the wood on the truck)', !!nk4 && nk4.pin === 'FIRST' && /wood/.test(nk4.what || ''), rolled4.summary.pins_not_kept);

  /* ============================================================ 8. MOVE is placed on the SENT route */
  console.log('\n==== 8. a MOVE on a sent day is placed on the route that was sent, not on a fresh plan ====');
  /* The sent route differs from what HSF would plan today: Lyle arranged it before sending (the last
     delivery first), sent it, and later reset his decisions. The drivers' phones still carry his
     order. He then moves one stop to go straight after another, looking at that sent route. */
  const D3 = '2031-06-21';
  for (const id of [DRV.x, DRV.y]) {
    await call('/api/operator/availability', { body: { date: D3, driver_id: id, response: id === xId ? 'YES' : 'NO',
      requested_start: id === xId ? '08:00' : undefined, estimated_end: id === xId ? '18:00' : undefined } });
  }
  const O3 = [];
  for (const [i, name] of ['ZZ Gideon Marlowby', 'ZZ Hester Pennywhistle', 'ZZ Ignatius Rookwell', 'ZZ Juniper Saltmarsh'].entries()) {
    O3.push(await newOrder(D3, 'c' + i, name, 40 + i));
  }
  const hsf3 = ((((await call('/api/operator/plan?date=' + D3)).data || {}).plan || {}).assignments || [])
    .find((a) => a.driver_id === xId).stops.map((st) => st.order_id);
  tick();
  r = await call('/api/operator/route-pins', { body: { date: D3, order_id: hsf3[3], action: 'MOVE', after_order_id: null, driver_id: xId } });
  ok('before sending, Lyle puts the last delivery first', r.status === 200, r.data);
  const ap3 = await approveDay(helperCall, D3);
  ok('the day is sent with his arrangement', ap3.ok, ap3.data && (ap3.data.error || ap3.data));
  tick();
  r = await call('/api/operator/route-pins', { body: { date: D3, action: 'RESET' } });
  ok('later he resets his decisions (nothing re-sent)', r.status === 200, r.data);
  const sent3 = sent(D3).get(xId) || [];
  const fresh3 = hsf3;
  ok('precondition: the sent route is not HSF\'s fresh order', JSON.stringify(sent3) !== JSON.stringify(fresh3), { sent3, fresh3 });
  /* Move the sent route's third stop to go straight after its last. */
  const mover = sent3[2], afterX = sent3[3];
  const expect3 = sent3.filter((id) => id !== mover);
  expect3.splice(expect3.indexOf(afterX) + 1, 0, mover);
  tick();
  r = await call('/api/operator/route-pins', { body: { date: D3, order_id: mover, action: 'MOVE', after_order_id: afterX, driver_id: xId } });
  ok('Lyle moves a stop to go straight after another on the sent route', r.status === 200, r.data);
  const rec3 = ((r.data && r.data.decisions) || []).filter((d) => d.kind === 'SEQUENCE').sort((a, b) => a.seq_rank - b.seq_rank).map((d) => d.order_id);
  eq('  the order recorded is the SENT route with only that stop moved', rec3, expect3);
  const run3 = lastRun(D3, 'PIN_CHANGED');
  eq('  the repair waits for Lyle', run3 && run3.verdict, 'NEEDS_APPROVAL');
  rp = await replan(D3);
  eq('REVIEW REPAIR: the sent route with that one stop moved, straight after the stop Lyle chose', rp.by.get(xId), expect3);
}
