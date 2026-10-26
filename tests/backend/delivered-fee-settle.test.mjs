/* A DELIVERED ORDER IS NOT WAITING ON A FEE (operator-release-b-3, Operator 5.0H.120.6; owner 2026-10-12).
 *
 * "We never asked David for that extra fee, so take out that we're waiting on him, since we already did the
 * delivery. That needs to be made sure that automatically happens."
 *
 * Production case: delivered 9/19, distance_state still AWAITING_DISTANCE_FEE_APPROVAL, a fee text recorded and never
 * answered, shown as "waiting on David"; fixed by hand with POST /api/operator/distance {answer:'WAIVED', note}.
 *
 * THE RULE UNDER TEST: when an order is delivered, a long-distance decision nobody settled is waived in the SAME batch
 * ("Delivered before a fee was agreed; no fee charged", actor SYSTEM, audit row written), and every fee surface lets go.
 * Money never changes. An accepted fee, a local order and a cancelled order are untouched.
 *
 * EVERY PATH THAT DELIVERS AN ORDER is driven here through its own endpoint or function:
 *   1 the driver's COMPLETE event            (functions/api/driver/events.js)
 *   2 the reconcile that closes an order whose stop is complete   (reconcile.mjs convergeCompletedDeliveries)
 *   3 a past-delivery record                 (functions/api/operator/past-delivery.js)
 *   4 a manual-day confirmation              (functions/api/operator/manual-day.js)
 *   5 a driver's late "yes, they got the wood"   (functions/api/driver/late-closeout.js)
 *   6 the sweep: an order that is already COMPLETED and stuck (production's case), settled by the next TODAY load / fee sheet
 *
 *   node tests/backend/delivered-fee-settle.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { quoteNewOrder } from '../../functions/_lib/distance-on-arrival.mjs';
import { raiseDistanceObligations, onRequestGet as distanceGet, onRequestPost as distancePost } from '../../functions/api/operator/distance.js';
import { recordFeeQuoteSent } from '../../functions/_lib/fee-quote-record.mjs';
import { syncOperatorEvents, dispatchPending } from '../../functions/_lib/operator-events.mjs';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { onRequestGet as feeEconGet, onRequestPost as feePost } from '../../functions/api/operator/delivery-fee.js';
import * as driverEvents from '../../functions/api/driver/events.js';
import * as lateCloseout from '../../functions/api/driver/late-closeout.js';
import * as pastDelivery from '../../functions/api/operator/past-delivery.js';
import * as manualDay from '../../functions/api/operator/manual-day.js';
import { convergeCompletedDeliveries } from '../../functions/_lib/reconcile.mjs';
import { ackContext } from '../../functions/_lib/ack-context.mjs';
import { economics } from '../../functions/_lib/delivery-fee-economics.mjs';
import { DELIVERED_FEE_REASON, settleDeliveredFees } from '../../functions/_lib/delivered-fee-settle.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ENVBASE = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))),
  HSF_TEST_CONTROLS: '1', HSF_OPERATOR_TOKEN: 't' };
const today = businessToday();
const yesterday = addDays(today, -1);
const NOW = new Date().toISOString();
const REASON = 'Delivered before a fee was agreed; no fee charged';
let seq = 0;

const wire = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => { wire.push(String(url)); return { status: 201 }; };
process.on('exit', () => { globalThis.fetch = realFetch; });

const req = (path, method, body, token = 't') => new Request('https://x' + path, { method,
  headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const DRIVER_TOKEN = 'settle_fixture_phone_token';
async function world() {
  const { raw, db } = freshDb();
  ins(raw, 'push_subscriptions', { id: 'sub_lyle', identity: 'OPERATOR', endpoint: 'https://push.test/lyle', p256dh: 'x', auth: 'y', active: 1, created_at: NOW, categories_json: null });
  ins(raw, 'drivers', { id: 'drv_s', display_name: 'ZZ Settle Driver', active: 1, created_at: NOW, updated_at: NOW });
  ins(raw, 'driver_devices', { id: 'dev_s', driver_id: 'drv_s', device_token_hash: await sha256Hex(DRIVER_TOKEN), active: 1, created_at: NOW });
  ins(raw, 'standards_revisions', { id: 'std_s', rev: 1, active: 1, created_at: NOW, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1650 });
  const env = { ...ENVBASE, HSF_DB: db };
  const jobs = [];
  const context = { env, waitUntil: (p) => { jobs.push(p); } };
  const order = (name, extra = {}) => {
    const id = 'ord_s' + (++seq);
    ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: name, phone: '(555) 010-' + (2000 + seq), address: seq + ' Far Rd, Ball Ground, GA 30107',
      package: 'JUNIOR', service: 'STACKED', order_status: 'ACKNOWLEDGED', requested_date: yesterday, planned_date: yesterday,
      amount_due_cents: 29500, data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW, ...extra });
    ins(raw, 'order_items', { id: id + '_i', order_id: id, package: 'JUNIOR', quantity: 1, seq: 1, created_at: NOW });
    return id;
  };
  const arrive = async (id, minutes) => {
    const headers = { 'X-HSF-Test-Road-Minutes': String(minutes), 'X-HSF-Test-Road': '', 'X-HSF-Test-Road-Miles': '28' };
    delete headers['X-HSF-Test-Road'];
    const s = await quoteNewOrder(env, db, id, new Request('https://x/api/intake', { headers }), context);
    await Promise.all(jobs.splice(0));
    return s;
  };
  /* THE PRODUCTION CASE: a far order, measured, the fee text recorded as sent, no answer. */
  const farWaiting = async (name, { sent = true, minutes = 60 } = {}) => {
    const id = order(name);
    const s = await arrive(id, minutes);
    if (s.state !== 'AWAITING_DISTANCE_FEE_APPROVAL') throw new Error('fixture: ' + JSON.stringify(s));
    if (sent) {
      const o = raw.prepare(`SELECT * FROM orders WHERE id = ?`).get(id);
      const dq = raw.prepare(`SELECT * FROM order_distance_quotes WHERE order_id = ? ORDER BY quote_version DESC LIMIT 1`).get(id);
      const r = await recordFeeQuoteSent(context, db, { order: o, dq, actor: { identity: 'OPERATOR' }, via: 'FEE_SHEET' });
      if (!r.recorded) throw new Error('fixture: fee text not recorded ' + JSON.stringify(r));
      await Promise.all(jobs.splice(0));
      /* the text went out two days ago: the 24 h wait has long run out */
      raw.prepare(`UPDATE delivery_fee_quotes SET quoted_at = ? WHERE order_id = ?`).run(new Date(Date.now() - 50 * 3600000).toISOString(), id);
    }
    return id;
  };
  /* A stop on a route the driver owns, for the order. */
  const stopFor = (orderId, { status = 'PENDING', day = yesterday } = {}) => {
    const sid = 'stp_' + orderId;
    const had = raw.prepare(`SELECT id FROM routes WHERE route_date = ? AND driver_id = 'drv_s'`).get(day);
    const rid = had ? had.id : 'rt_' + orderId;
    if (!had) ins(raw, 'routes', { id: rid, route_date: day, driver_id: 'drv_s', status: 'APPROVED', version: 1, data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
    const seqNo = raw.prepare(`SELECT COALESCE(MAX(stop_sequence), 0) + 1 AS n FROM route_stops WHERE route_id = ?`).get(rid).n;
    ins(raw, 'route_stops', { id: sid, route_id: rid, order_id: orderId, stop_sequence: seqNo, status, standards_rev: 1,
      finalized_amount_cents: 29500, data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
    return sid;
  };
  const call = async (mod, method, path, body, token = 't') => {
    const fn = mod['onRequest' + method.charAt(0) + method.slice(1).toLowerCase()];
    const res = await fn({ request: req(path, method, body, token), env, params: {}, waitUntil: (p) => { jobs.push(p); } });
    let j = null; try { j = await res.json(); } catch { j = null; }
    await Promise.allSettled(jobs.splice(0));
    return { status: res.status, data: j && j.data !== undefined ? j.data : j };
  };
  return { raw, db, env, context, order, arrive, farWaiting, stopFor, call };
}

/* Everything a person could be told about this order's fee, read from the database and the product's own reads. */
async function look(w, id) {
  const { raw, db } = w;
  const o = raw.prepare(`SELECT distance_state, distance_fee_cents, amount_due_cents, amount_override_cents, order_status FROM orders WHERE id = ?`).get(id);
  const q = raw.prepare(`SELECT state, answered_as, answered_fee_cents, answered_by, answered_note, answered_at FROM order_distance_quotes WHERE order_id = ? ORDER BY quote_version DESC LIMIT 1`).get(id);
  const f = raw.prepare(`SELECT outcome FROM delivery_fee_quotes WHERE order_id = ?`).all(id);
  const obl = raw.prepare(`SELECT summary FROM operator_obligations WHERE type = 'LONG_DISTANCE_PRICE_REQUIRED' AND entity_id = ? AND completed_at IS NULL`).all(id);
  const aud = raw.prepare(`SELECT actor_type, actor_id, action, before_json, after_json FROM audit_log WHERE entity_id = ? AND action = 'DISTANCE_FEE_WAIVED'`).all(id);
  return { o, q, f, obl, aud, ack: await ackContext(db, raw.prepare(`SELECT * FROM orders WHERE id = ?`).get(id)) };
}
/* What the screens and the alerts say after another heartbeat well past the 24 h wait. */
async function afterwards(w, id) {
  const pushBefore = w.raw.prepare(`SELECT COUNT(*) AS n FROM notification_sends WHERE category LIKE 'LONG_DISTANCE_%' AND subject_id = ?`).get(id).n;
  const wireBefore = wire.length;
  await syncOperatorEvents(w.db, w.env, { throttle: false, now: new Date(Date.now() + 30 * 3600000).toISOString() });
  await dispatchPending(w.db, w.env, {});
  await todayGet({ request: req('/api/operator/today', 'GET'), env: w.env, params: {}, waitUntil: (p) => { w.context.waitUntil(p); } });
  const d = await distanceGet({ request: req('/api/operator/distance', 'GET'), env: w.env, params: {}, waitUntil: () => {} });
  const dj = await d.json();
  const row = (dj.orders || []).find((r) => r.order_id === id) || null;
  const events = w.raw.prepare(`SELECT event_type, push_category, summary FROM operator_events WHERE subject_id = ? AND resolved_at IS NULL`).all(id);
  const pushAfter = w.raw.prepare(`SELECT COUNT(*) AS n FROM notification_sends WHERE category LIKE 'LONG_DISTANCE_%' AND subject_id = ?`).get(id).n;
  const obl = w.raw.prepare(`SELECT summary FROM operator_obligations WHERE type = 'LONG_DISTANCE_PRICE_REQUIRED' AND entity_id = ? AND completed_at IS NULL`).all(id);
  return { row, waiting: dj.waiting, waiting_on_answer: dj.waiting_on_answer, to_text: dj.to_text, events, newPushes: pushAfter - pushBefore, obl, wireMoved: wire.length - wireBefore };
}

/* ------------------------------------------------------------------------------------------------------------ 0 */
console.log('\n== 0. the control: an UNDELIVERED far order that was texted and not answered really does say "waiting", and nags at 24 h ==');
{
  const w = await world();
  const id = await w.farWaiting('David Fixture');
  const before = await look(w, id);
  eq('the state is the unanswered one', before.o.distance_state, 'AWAITING_DISTANCE_FEE_APPROVAL');
  ok('the card says we are waiting on David', before.obl.length === 1 && /Waiting on David/.test(before.obl[0].summary), before.obl);
  const a = await afterwards(w, id);
  ok('the fee sheet lists it as WAITING FOR AN ANSWER', a.row && a.row.phase === 'WAITING' && a.waiting_on_answer === 1, a.row && a.row.phase);
  ok('the 24 h "has not answered the fee text" follow-up is alive', a.events.some((e) => e.event_type === 'LONG_DISTANCE_NO_ANSWER'), a.events);
}

/* ------------------------------------------------------------------------------------------------------------ 1..5 */
async function settledCheck(label, w, id, before, { money = true } = {}) {
  const after = await look(w, id);
  eq(label + ': the order is FEE_WAIVED', after.o.distance_state, 'FEE_WAIVED');
  eq(label + ': the quote is answered WAIVED, fee 0, by SYSTEM, with the reason', [after.q.state, after.q.answered_as, after.q.answered_fee_cents, after.q.answered_by, after.q.answered_note],
    ['FEE_WAIVED', 'WAIVED', 0, 'SYSTEM', REASON]);
  ok(label + ': the reason is the owner’s sentence, exported once', DELIVERED_FEE_REASON === REASON);
  eq(label + ': one audit row, DISTANCE_FEE_WAIVED by the SYSTEM actor', after.aud.map((a) => [a.actor_type, a.actor_id, a.action]), [['SYSTEM', 'SYSTEM', 'DISTANCE_FEE_WAIVED']]);
  const aj = after.aud[0] ? JSON.parse(after.aud[0].after_json) : {}, bj = after.aud[0] ? JSON.parse(after.aud[0].before_json) : {};
  eq(label + ': the audit row says what it was and what it became', [bj.state, aj.state, aj.note, aj.at_delivery, aj.order_status],
    ['AWAITING_DISTANCE_FEE_APPROVAL', 'FEE_WAIVED', REASON, true, aj.order_status]);
  if (money) eq(label + ': MONEY did not move (amount due, override, the fee column)', [after.o.amount_due_cents, after.o.amount_override_cents, after.o.distance_fee_cents],
    [before.o.amount_due_cents, before.o.amount_override_cents, before.o.distance_fee_cents]);
  eq(label + ': the fee text is CLOSED as delivered-before-answer (never a decline, never left "unanswered")', after.f.map((x) => x.outcome), ['DELIVERED_BEFORE_ANSWER']);
  eq(label + ': no fee obligation is open any more', after.obl, []);
  eq(label + ': the confirmation does not fold a fee in any more', after.ack, null);
  const a = await afterwards(w, id);
  ok(label + ': the fee sheet no longer has it waiting (it is DONE)', !a.row || (a.row.phase === 'DONE' && a.row.settled === true), a.row && a.row.phase);
  eq(label + ': nothing is waiting on an answer, nothing to text', [a.waiting_on_answer, a.waiting, a.to_text], [0, 0, 0]);
  eq(label + ': no "waiting on" line, no 24 h follow-up, no fee alert is active for it', a.events.filter((e) => /LONG_DISTANCE|FEE/.test(e.event_type + (e.push_category || ''))), []);
  eq(label + ': no fee push went out after it was delivered', a.newPushes, 0);
  return after;
}

console.log('\n== 1. the driver’s COMPLETE event ==');
{
  const w = await world();
  const id = await w.farWaiting('Dave Complete');
  const sid = w.stopFor(id, { status: 'ARRIVED' });
  const before = await look(w, id);
  const r = await w.call(driverEvents, 'POST', '/api/driver/events', { events: [{ event_id: 'ev_s1', route_stop_id: sid, event_type: 'COMPLETE', client_created_at: NOW, payload: {} }] }, DRIVER_TOKEN);
  eq('the event was recorded', r.data && r.data.results && r.data.results[0].status, 'RECORDED');
  eq('the order is COMPLETED and the stop is COMPLETE', [w.raw.prepare(`SELECT order_status FROM orders WHERE id = ?`).get(id).order_status, w.raw.prepare(`SELECT status FROM route_stops WHERE id = ?`).get(sid).status], ['COMPLETED', 'COMPLETE']);
  await settledCheck('COMPLETE event', w, id, before);
  /* a replay of the same event, and a second delivery event, change nothing more */
  await w.call(driverEvents, 'POST', '/api/driver/events', { events: [{ event_id: 'ev_s1', route_stop_id: sid, event_type: 'COMPLETE', client_created_at: NOW, payload: {} }] }, DRIVER_TOKEN);
  eq('  replayed: still exactly one audit row', w.raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE entity_id = ? AND action = 'DISTANCE_FEE_WAIVED'`).get(id).n, 1);
}

console.log('\n== 1b. a far order whose fee text was NEVER sent (the card said "Text <name> the fee") is settled the same way ==');
{
  const w = await world();
  const id = await w.farWaiting('Nora Unsent', { sent: false });
  const sid = w.stopFor(id, { status: 'ARRIVED' });
  const before = await look(w, id);
  ok('before: the card is the "Text Nora the long-distance fee" one', before.obl.length === 1 && /^Text Nora/.test(before.obl[0].summary), before.obl);
  await w.call(driverEvents, 'POST', '/api/driver/events', { events: [{ event_id: 'ev_s1b', route_stop_id: sid, event_type: 'COMPLETE', client_created_at: NOW, payload: {} }] }, DRIVER_TOKEN);
  const after = await look(w, id);
  eq('after: FEE_WAIVED with the reason, no obligation, no fee-text row invented', [after.o.distance_state, after.q.answered_note, after.obl.length, after.f.length], ['FEE_WAIVED', REASON, 0, 0]);
  const a = await afterwards(w, id);
  eq('  nothing to text, no alert', [a.to_text, a.events.filter((e) => /LONG_DISTANCE|FEE/.test(e.event_type)).length], [0, 0]);
}

console.log('\n== 2. the reconcile that closes an order whose stop is already complete ==');
{
  const w = await world();
  const id = await w.farWaiting('Rae Reconcile');
  const sid = w.stopFor(id, { status: 'COMPLETE' });
  ins(w.raw, 'completion_events', { event_id: 'ev_rc', route_stop_id: sid, event_type: 'COMPLETE', event_payload_json: '{}', client_created_at: NOW, server_received_at: NOW });
  const before = await look(w, id);
  const r = await convergeCompletedDeliveries(w.db);
  ok('the order was closed by the reconcile', r.changed.some((c) => c.order_id === id), r.changed);
  await settledCheck('reconcile', w, id, before);
}

console.log('\n== 3. a past-delivery record ==');
{
  const w = await world();
  const id = await w.farWaiting('Pat Past');
  const before = await look(w, id);
  const r = await w.call(pastDelivery, 'POST', '/api/operator/past-delivery', { order_id: id, delivered_on: yesterday, reason: 'delivered off the app', payment_state: 'UNKNOWN' });
  eq('the delivery was recorded', r.data && r.data.recorded, true);
  await settledCheck('past delivery', w, id, before);
}

console.log('\n== 4. a manual-day confirmation ==');
{
  const w = await world();
  const id = await w.farWaiting('Mo Manual');
  const local = w.order('Lena Local', { distance_state: 'LOCAL' });
  const before = await look(w, id);
  const r = await w.call(manualDay, 'POST', '/api/operator/manual-day', { date: yesterday, reason: 'a day run by hand', deliveries: [{ order_id: id }, { order_id: local }] });
  eq('both deliveries were recorded', r.data && r.data.recorded_count, 2);
  await settledCheck('manual day', w, id, before);
  eq('  and the local order in the same day is untouched', [w.raw.prepare(`SELECT distance_state FROM orders WHERE id = ?`).get(local).distance_state,
    w.raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE entity_id = ? AND action = 'DISTANCE_FEE_WAIVED'`).get(local).n], ['LOCAL', 0]);
}

console.log('\n== 5. the driver’s late "yes, they got the wood" ==');
{
  const w = await world();
  const id = await w.farWaiting('Lou Late');
  const sid = w.stopFor(id, { status: 'ARRIVED', day: addDays(today, -2) });
  const before = await look(w, id);
  const r = await w.call(lateCloseout, 'POST', '/api/driver/late-closeout', { route_stop_id: sid, delivered: 'YES', payment_method: 'CASH' }, DRIVER_TOKEN);
  eq('recorded', r.data && r.data.recorded, true);
  await settledCheck('late closeout', w, id, before);
  /* "no" and "I don't remember" are NOT a delivery: the decision is still open */
  const w2 = await world();
  const id2 = await w2.farWaiting('Nell NotThere');
  const sid2 = w2.stopFor(id2, { status: 'ARRIVED', day: addDays(today, -2) });
  await w2.call(lateCloseout, 'POST', '/api/driver/late-closeout', { route_stop_id: sid2, delivered: 'NO' }, DRIVER_TOKEN);
  eq('  "NO" settles nothing', w2.raw.prepare(`SELECT distance_state FROM orders WHERE id = ?`).get(id2).distance_state, 'AWAITING_DISTANCE_FEE_APPROVAL');
}

console.log('\n== 6. the sweep: an order COMPLETED some other way (production’s 9/19 case), settled by the next TODAY load / fee sheet ==');
{
  const w = await world();
  const id = await w.farWaiting('David Stuck');
  const before = await look(w, id);
  w.raw.prepare(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ?`).run(id);   // however it got there
  /* the state is exactly the reported one */
  eq('stuck: COMPLETED with the fee still AWAITING', (await look(w, id)).o.distance_state, 'AWAITING_DISTANCE_FEE_APPROVAL');
  await todayGet({ request: req('/api/operator/today', 'GET'), env: w.env, params: {}, waitUntil: (p) => { w.context.waitUntil(p); } });
  await settledCheck('TODAY load', w, id, { ...before, o: { ...before.o, order_status: 'COMPLETED' } });
  const again = await settleDeliveredFees(w.db);
  eq('  a second sweep settles nothing', again.settled, []);

  const w2 = await world();
  const id2 = await w2.farWaiting('Dee ByFeeSheet');
  w2.raw.prepare(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ?`).run(id2);
  /* ops-fixes-1: the GET only reads; the fee sheet sends POST {action: 'SETTLE'} first, and that is what settles it. */
  const r0 = await distanceGet({ request: req('/api/operator/distance', 'GET'), env: w2.env, params: {}, waitUntil: () => {} });
  eq('  the GET alone changes nothing (reading never writes)', w2.raw.prepare(`SELECT distance_state FROM orders WHERE id = ?`).get(id2).distance_state, 'AWAITING_DISTANCE_FEE_APPROVAL');
  ok('  and keeps its shape', !!(await r0.json()).orders);
  const st = await w2.call({ onRequestPost: distancePost }, 'POST', '/api/operator/distance', { action: 'SETTLE' });
  ok('  POST SETTLE answers with what it settled', st.data && (st.data.settled || []).length === 1, st.data);
  const r = await distanceGet({ request: req('/api/operator/distance', 'GET'), env: w2.env, params: {}, waitUntil: () => {} });
  const j = await r.json();
  ok('opening the fee sheet (SETTLE, then the read) settles it too, and it is not listed as waiting', (j.orders || []).every((o) => o.order_id !== id2 || o.settled) && j.waiting === 0, j);
  eq('  FEE_WAIVED', w2.raw.prepare(`SELECT distance_state FROM orders WHERE id = ?`).get(id2).distance_state, 'FEE_WAIVED');
}

/* ------------------------------------------------------------------------------------------------------------ untouched */
console.log('\n== 7. what is NOT touched ==');
{
  const w = await world();
  /* an ACCEPTED fee on a delivered order */
  const acc = await w.farWaiting('Abe Accepted');
  const accAns = await w.call({ onRequestPost: distancePost }, 'POST', '/api/operator/distance', { order_id: acc, answer: 'ACCEPTED' });
  eq('setup: the fee was accepted', accAns.data && accAns.data.state, 'FEE_ACCEPTED');
  const accBefore = await look(w, acc);
  const accSid = w.stopFor(acc, { status: 'ARRIVED' });
  await w.call(driverEvents, 'POST', '/api/driver/events', { events: [{ event_id: 'ev_acc', route_stop_id: accSid, event_type: 'COMPLETE', client_created_at: NOW, payload: {} }] }, DRIVER_TOKEN);
  const accAfter = await look(w, acc);
  eq('an ACCEPTED fee on a delivered order: state, fee, answer, author and note are exactly as they were',
    [accAfter.o.distance_state, accAfter.o.distance_fee_cents, accAfter.q], [accBefore.o.distance_state, accBefore.o.distance_fee_cents, accBefore.q]);
  eq('  and it wrote no waive audit row', accAfter.aud, []);
  ok('  the accepted fee is still in what the customer owes', accAfter.o.distance_state === 'FEE_ACCEPTED' && Number(accAfter.o.distance_fee_cents) > 0, accAfter.o);

  /* a fee Bray waived by hand keeps its author and reason */
  const man = await w.farWaiting('Hand Waived');
  await w.call({ onRequestPost: distancePost }, 'POST', '/api/operator/distance', { order_id: man, answer: 'WAIVED', note: 'Family friend' });
  w.raw.prepare(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ?`).run(man);
  await raiseDistanceObligations(w.db);
  const m = await look(w, man);
  eq('a fee waived by hand keeps its own note and author (the system does not overwrite it)', [m.q.answered_note, m.q.answered_by !== 'SYSTEM', m.aud.filter((a) => a.actor_type === 'SYSTEM').length], ['Family friend', true, 0]);

  /* a LOCAL order, an order with no distance state at all */
  const local = w.order('Lena Local', { distance_state: 'LOCAL', order_status: 'COMPLETED' });
  const none = w.order('Nobody Measured', { order_status: 'COMPLETED' });
  const unchecked = w.order('Una Unchecked', { distance_state: 'UNCHECKED', order_status: 'COMPLETED' });
  await raiseDistanceObligations(w.db);
  eq('a local order, an unmeasured one and an UNCHECKED one are untouched, with no audit row',
    [local, none, unchecked].map((i) => [w.raw.prepare(`SELECT distance_state FROM orders WHERE id = ?`).get(i).distance_state,
      w.raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE entity_id = ? AND action = 'DISTANCE_FEE_WAIVED'`).get(i).n]),
    [['LOCAL', 0], [null, 0], ['UNCHECKED', 0]]);

  /* a far order that is NOT delivered keeps waiting, and a cancelled one is never "delivered" */
  const open = await w.farWaiting('Opal Open');
  const cancelled = await w.farWaiting('Cass Cancelled');
  w.raw.prepare(`UPDATE orders SET order_status = 'CANCELED' WHERE id = ?`).run(cancelled);
  const csid = w.stopFor(cancelled, { status: 'COMPLETE' });
  await raiseDistanceObligations(w.db);
  eq('an undelivered far order is still waiting', (await look(w, open)).o.distance_state, 'AWAITING_DISTANCE_FEE_APPROVAL');
  eq('a cancelled order is not settled as delivered, even with a stop marked complete', (await look(w, cancelled)).o.distance_state, 'AWAITING_DISTANCE_FEE_APPROVAL');
  ok('(the cancelled one had a stop)', !!csid);

  /* every unsettled phase is settled when delivered */
  for (const st of ['MANUAL_QUOTE_REQUIRED', 'NEEDS_REVIEW']) {
    const id = w.order('Phase ' + st, { distance_state: st, order_status: 'COMPLETED' });
    await raiseDistanceObligations(w.db);
    eq('a delivered order in ' + st + ' is settled too', w.raw.prepare(`SELECT distance_state FROM orders WHERE id = ?`).get(id).distance_state, 'FEE_WAIVED');
  }
}

/* ------------------------------------------------------------------------------------------------------------ economics */
console.log('\n== 8. the fee economics count, and no unanswered fee text on a delivered order ==');
{
  const w = await world();
  const stuck = await w.farWaiting('Econ Delivered');
  const open = await w.farWaiting('Econ Open');
  const declined = await w.farWaiting('Econ Declined');
  w.raw.prepare(`UPDATE delivery_fee_quotes SET outcome = 'DECLINED_FEE', outcome_at = ?, outcome_by = 'OPERATOR' WHERE order_id = ?`).run(NOW, declined);
  w.raw.prepare(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ?`).run(stuck);
  await raiseDistanceObligations(w.db);
  const r = await w.call({ onRequestGet: feeEconGet }, 'GET', '/api/operator/delivery-fee?days=30');
  const t = r.data.totals;
  eq('quotes sent 3: one still waiting (the open order), one delivered before an answer, one declined', [t.quotes, t.open, t.delivered_before_answer, t.declined_fee], [3, 1, 1, 1]);
  eq('  the delivered one is not a decline, a no-response or a decision', [t.no_response, t.decided, t.declined_total, t.declined_other, t.accepted], [0, 1, 0, 0, 0]);
  const pure = economics([{ outcome: 'DELIVERED_BEFORE_ANSWER', one_way_minutes: 60, quoted_fee_cents: 2000 }, { outcome: null, one_way_minutes: 60, quoted_fee_cents: 2000 }], {});
  eq('  economics() on its own: the closed quote is not "open" and is not a decision', [pure.totals.open, pure.totals.delivered_before_answer, pure.totals.decided], [1, 1, 0]);
  eq('  the delivered order fee text has an outcome now', w.raw.prepare(`SELECT outcome, outcome_by FROM delivery_fee_quotes WHERE order_id = ?`).get(stuck), { outcome: 'DELIVERED_BEFORE_ANSWER', outcome_by: 'SYSTEM' });
  ok('  the open order was left alone', (await look(w, open)).o.distance_state === 'AWAITING_DISTANCE_FEE_APPROVAL' && (await look(w, open)).f[0].outcome === null);
  eq('  no fee text anywhere has no outcome on a delivered order', w.raw.prepare(`SELECT COUNT(*) AS n FROM delivery_fee_quotes f JOIN orders o ON o.id = f.order_id WHERE f.outcome IS NULL AND o.order_status = 'COMPLETED'`).get().n, 0);
}

console.log('\n== 9. a fee waived BY HAND on a delivered order (David P., 10/12) closes its fee text too; an accepted fee keeps its outcome ==');
{
  const w = await world();
  const david = await w.farWaiting('David Fixture');
  w.raw.prepare(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ?`).run(david);
  const hand = await w.call({ onRequestPost: distancePost }, 'POST', '/api/operator/distance', { order_id: david, answer: 'WAIVED', note: 'Never asked for the fee; already delivered' });
  eq('the hand waive is recorded', hand.data && hand.data.state, 'FEE_WAIVED');
  eq('  and the fee text is closed with it: no unanswered quote for a delivered order', w.raw.prepare(`SELECT outcome FROM delivery_fee_quotes WHERE order_id = ?`).all(david).map((x) => x.outcome), ['DELIVERED_BEFORE_ANSWER']);
  eq('  the hand waive keeps its own author and note', (await look(w, david)).q.answered_note, 'Never asked for the fee; already delivered');
  const early = await w.farWaiting('Early Waived');
  await w.call({ onRequestPost: distancePost }, 'POST', '/api/operator/distance', { order_id: early, answer: 'WAIVED', note: 'Family friend' });
  eq('waived by hand but NOT delivered: the fee text stays as it was', w.raw.prepare(`SELECT outcome FROM delivery_fee_quotes WHERE order_id = ?`).all(early).map((x) => x.outcome), [null]);
  w.raw.prepare(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ?`).run(early);
  await raiseDistanceObligations(w.db);
  eq('  once it is delivered the sweep closes it', w.raw.prepare(`SELECT outcome FROM delivery_fee_quotes WHERE order_id = ?`).all(early).map((x) => x.outcome), ['DELIVERED_BEFORE_ANSWER']);
  const acc = await w.farWaiting('Abe AcceptedToo');
  await w.call({ onRequestPost: feePost }, 'POST', '/api/operator/delivery-fee', { action: 'OUTCOME', order_id: acc, outcome: 'ACCEPTED' });
  w.raw.prepare(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ?`).run(acc);
  await raiseDistanceObligations(w.db);
  eq('an accepted fee: outcome ACCEPTED, state FEE_ACCEPTED, untouched by delivery', [w.raw.prepare(`SELECT outcome FROM delivery_fee_quotes WHERE order_id = ?`).get(acc).outcome, (await look(w, acc)).o.distance_state], ['ACCEPTED', 'FEE_ACCEPTED']);
  let refused = false;
  try { w.raw.prepare(`UPDATE delivery_fee_quotes SET outcome = 'MADE_UP' WHERE order_id = ?`).run(acc); } catch { refused = true; }
  ok('the database still refuses an outcome that is not on the list', refused);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
