/* SATURDAY HOTFIX (2026-09-16) — the real Saturday's shape, through the real endpoints.
 *
 * Production on the Wednesday before: three real Saturday deliveries, one of them a CUSTOM order
 * with no piece count (flagged by intake, $0 due), two of them website orders whose customer
 * windows never became promises. The plan put all three on the route, reached two customers
 * before the hours they asked for, and the preflight said READY_TO_SEND.
 *
 * Synthetic customers only. Nothing leaves this machine.
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { statedWindowConflicts } from '../../functions/_lib/order-readiness.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
async function req(path, { method, body = null, token = OP } = {}) {
  const r = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, data: d };
}

/* ---- the window check itself, no server needed ---- */
console.log('\n== a stop outside the time a customer asked for is caught; inside is not ==');
{
  const at = (h, m = 0) => h * 60 + m;
  const orders = new Map([
    ['o_late', { id: 'o_late', customer_name: 'ZZ late', time_window: '1:00pm-6:00pm', time_commitment: null }],
    ['o_mid', { id: 'o_mid', customer_name: 'ZZ mid', time_window: '10:00am-2:00pm', time_commitment: null }],
    ['o_ok', { id: 'o_ok', customer_name: 'ZZ ok', time_window: '8:00am-4:00pm', time_commitment: null }],
    ['o_promised', { id: 'o_promised', customer_name: 'ZZ p', time_window: '1:00pm-6:00pm', time_commitment: '1:00pm-6:00pm' }],
    ['o_morning', { id: 'o_morning', customer_name: 'ZZ m', time_window: 'MORNING', time_commitment: null }]
  ]);
  const plan = [{ driver_id: 'd1', stops: [
    { order_id: 'o_mid', planned_arrival_min: at(8, 57) },
    { order_id: 'o_ok', planned_arrival_min: at(11, 28) },
    { order_id: 'o_late', planned_arrival_min: at(12, 13) },
    { order_id: 'o_promised', planned_arrival_min: at(12, 30) },
    { order_id: 'o_morning', planned_arrival_min: at(15, 0) }] }];
  const c = statedWindowConflicts(plan, orders);
  eq('the two customers reached early are the two named', c.map((x) => x.order_id).sort(), ['o_late', 'o_mid']);
  ok('  in words, with the time they asked for and the time planned',
    /asked for 1:00pm-6:00pm and this plan arrives at 12:13 PM/.test(c.find((x) => x.order_id === 'o_late').says), c);
  ok('a stop inside the window is not flagged', !c.some((x) => x.order_id === 'o_ok'));
  ok('a recorded promise is left to the planner, not double-counted', !c.some((x) => x.order_id === 'o_promised'));
  ok('MORNING never becomes a constraint', !c.some((x) => x.order_id === 'o_morning'));
  const inside = statedWindowConflicts([{ driver_id: 'd1', stops: [{ order_id: 'o_late', planned_arrival_min: at(13, 5) }] }], orders);
  eq('the same customer at 1:05 PM is fine', inside.length, 0);
}

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('\nNOT RUN (server part) — no dev server');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures); process.exit(failures ? 1 : 0);
}

const stamp = String(Date.now()).slice(-6);
const [SAT, CNT] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 9919, count: 2 });
const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ SH Driver ' + stamp,
  phone: '(555) 071-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const D = drv.data.driver_id;
await req('/api/operator/trucks', { body: { driver_id: D, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4,
  evidence_note: 'Hotfix fixture. Not a real measurement.' } });
for (const d of [SAT, CNT]) await req('/api/operator/availability', { body: { date: d, driver_id: D, response: 'YES' } });

let seq = 0;
async function order(date, tag, pkg, { window = null } = {}) {
  const o = await req('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'sh-' + tag + stamp,
    customer_name: 'ZZ SH ' + tag + ' ' + stamp, phone: '(555) 072-' + String(1000 + (seq++)),
    address: (100 + seq) + ' Zsh Way, Cumming', service: 'STACKED', requested_date: date,
    items: [{ package: pkg, quantity: 1 }] } });
  const id = o.data.order_id;
  /* The production rows' shape, exactly: a stated window that nobody turned into a promise. */
  if (window) sql(`UPDATE orders SET time_window = ${lit(window)}, time_commitment = NULL WHERE id = ${lit(id)}`);
  return id;
}

console.log('\n== the production Saturday, reproduced ==');
const SOPH = await order(SAT, 'soph', 'SOPHOMORE');
sql(`UPDATE orders SET time_window = '8:00am-4:00pm', time_commitment = '8:00am-4:00pm' WHERE id = ${lit(SOPH)}`);
const JUN = await order(SAT, 'jun', 'JUNIOR', { window: '1:00pm-6:00pm' });
const CUS = await order(SAT, 'cus', 'JUNIOR', { window: '10:00am-2:00pm' });
/* The website order that arrived as CUSTOM with no piece count: unpriced, $0, flagged. */
sql(`DELETE FROM order_items WHERE order_id = ${lit(CUS)}`);
sql(`UPDATE orders SET package = 'CUSTOM', custom_pieces = NULL, amount_due_cents = 0 WHERE id = ${lit(CUS)}`);

const pf = (await req('/api/operator/saturday-preflight?date=' + SAT)).data.preflight;
eq('three real deliveries, counted once each', pf.deliveries, 3);
eq('two carry a price', pf.sales, 2);
eq('the third is said to be NOT PRICED, not free', pf.not_priced, 1);
ok('the day is NOT ready to send', pf.state !== 'READY_TO_SEND', pf.state);
const codes = (pf.blockers || []).map((b) => b.code);
ok('an unpriced delivery is a blocker', codes.includes('ORDER_NOT_PRICED'), codes);
ok('  said in words a person can act on', /piece count/.test(JSON.stringify(pf.blockers)), pf.blockers);
ok('  and the next step opens the order', pf.primary_action && pf.primary_action.act === 'order-edit', pf.primary_action);
ok('the day line never calls the unpriced delivery paid', !/3 paid/.test(pf.detail || ''), pf.detail);

/* Whatever the planner chose for the stated windows, READY_TO_SEND may not sit beside a stop
   that is outside one. */
const plan = (await req('/api/operator/plan?date=' + SAT)).data.plan;
const ords = new Map([JUN, CUS, SOPH].map((id) => [id, {
  id, customer_name: 'x', time_window: sql(`SELECT COALESCE(time_window,'') FROM orders WHERE id=${lit(id)}`) || null,
  time_commitment: sql(`SELECT COALESCE(time_commitment,'') FROM orders WHERE id=${lit(id)}`) || null }]));
const conflicts = statedWindowConflicts(plan.assignments, ords);
if (conflicts.length) {
  ok('a stop outside a stated window is a blocker', codes.includes('CUSTOMER_TIME_NOT_KEPT'), { codes, conflicts });
} else {
  ok('the planner happened to keep every stated window, so no window blocker is invented', !codes.includes('CUSTOMER_TIME_NOT_KEPT'), codes);
}

console.log('\n== the last gate agrees with the screen ==');
{
  const p = (await req('/api/operator/plan?date=' + SAT)).data;
  const r = await req('/api/operator/plan', { body: { date: SAT, action: 'APPROVE_ALL', plan_id: p.plan_id,
    server_plan_token: p.server_plan_token, input_hash: p.input_hash, plan_fingerprint: p.plan_fingerprint,
    idempotency_key: 'sh-' + stamp, assignments: p.plan.assignments.map((a) => ({ driver_id: a.driver_id,
      stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  eq('approval refuses the unpriced delivery', r.status, 400);
  ok('  naming it', JSON.stringify(r.data).includes('ORDER_NOT_PRICED'), r.data);
  eq('  and nothing was sent', sql(`SELECT COUNT(*) FROM routes WHERE route_date = ${lit(SAT)} AND status = 'APPROVED'`), '0');
}

console.log('\n== fixing the two things the normal way makes the day sendable ==');
{
  /* What the Operator's order sheet actually sends: the package lines, with the piece count. */
  const e1 = await req('/api/operator/orders/' + CUS, { method: 'PATCH',
    body: { items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: 120 }] } });
  ok('the custom order is priced by entering its pieces on the order sheet', e1.status === 200, e1.data);
  ok('  and now carries a price', Number(sql(`SELECT amount_due_cents FROM orders WHERE id = ${lit(CUS)}`)) > 0);
  /* What the Operator form does on save: the window becomes the promise. */
  for (const [id, w] of [[JUN, '1:00pm-6:00pm'], [CUS, '10:00am-2:00pm']]) {
    await req('/api/operator/orders/' + id, { method: 'PATCH', body: { time_window: w, time_commitment: w } });
  }
  const pf2 = (await req('/api/operator/saturday-preflight?date=' + SAT)).data.preflight;
  eq('nothing is unpriced', pf2.not_priced, 0);
  ok('no hotfix blocker remains', !(pf2.blockers || []).some((b) => ['ORDER_NOT_PRICED', 'CUSTOMER_TIME_NOT_KEPT'].includes(b.code)), pf2.blockers);
  const plan2 = (await req('/api/operator/plan?date=' + SAT)).data.plan;
  const hm = (id) => { for (const a of plan2.assignments) for (const s of a.stops) if (s.order_id === id) return s.planned_arrival_min; return null; };
  ok('the 1–6 customer is now planned at or after 1:00 PM', hm(JUN) === null || hm(JUN) >= 780, { at: hm(JUN), violations: plan2.violations, unassigned: plan2.unassigned });
  ok('the 10–2 customer is now planned inside 10:00–2:00', hm(CUS) === null || (hm(CUS) >= 600 && hm(CUS) <= 840), { at: hm(CUS) });
  eq('three deliveries still', pf2.deliveries, 3);
  ok('the day is sendable, or honestly says why not',
    pf2.state === 'READY_TO_SEND' || (pf2.blockers || []).length > 0, pf2);
}

console.log('\n== count truth: deliveries and payment are separate things ==');
{
  const a = await order(CNT, 'c1', 'JUNIOR'), b = await order(CNT, 'c2', 'SOPHOMORE');
  const mg1 = await order(CNT, 'c3', 'JUNIOR'), mg2 = await order(CNT, 'c4', 'FRESHMAN');
  for (const id of [mg1, mg2]) sql(`UPDATE orders SET amount_override_cents = 0, amount_override_reason = 'make-good fixture' WHERE id = ${lit(id)}`);
  const gone = await order(CNT, 'c5', 'JUNIOR'); sql(`UPDATE orders SET order_status = 'CANCELED' WHERE id = ${lit(gone)}`);
  const old = await order(CNT, 'c6', 'JUNIOR'); sql(`UPDATE orders SET archived_at = '2026-01-01T00:00:00Z', archive_reason = 'fixture history', archived_by = 'test' WHERE id = ${lit(old)}`);
  const moved = await order(CNT, 'c7', 'JUNIOR'); sql(`UPDATE orders SET planned_date = '2099-01-02' WHERE id = ${lit(moved)}`);
  const p = (await req('/api/operator/saturday-preflight?date=' + CNT)).data.preflight;
  eq('2 payment-bearing + 2 no-payment-due = 4 deliveries', p.deliveries, 4);
  eq('  of which 2 carry a price', p.sales, 2);
  eq('  and none is "not priced" — a deliberate $0 is a decision', p.not_priced, 0);
  const today = (await req('/api/operator/plan?date=' + CNT)).data.plan;
  const planned = today.assignments.reduce((n, x) => n + x.stops.length, 0) + (today.unassigned || []).length;
  eq('the plan accounts for exactly the same 4', planned, 4);
  const card = (await req('/api/operator/today?date=' + CNT)).data.saturday;
  if (card && card.date === CNT) eq('the TODAY card says the same 4', card.deliveries, 4);
}

console.log('\n== intake: a website clock window arrives as a promise; MORNING does not ==');
{
  const post = (row, values) => req('/api/intake/bridge', { token: BRIDGE, body: { source_id: 'SOURCE_A',
    spreadsheet_id: 'zz-sheet-' + stamp, sheet_name: 'Orders', rows: [{ row_number: row, values }] } });
  const base = (n) => ({ 'Submitted At': '2026-09-16 11:22:00', 'Customer Name': 'ZZ SH Web' + n + ' ' + stamp,
    'Phone': '(555) 073-' + String(2000 + n), 'Delivery Address': (300 + n) + ' Zsh Web Rd, Cumming',
    'Preferred Date': SAT, 'Stacking': 'Stacked', 'Line Items': 'Junior x1' });
  await post(9001, { ...base(1), 'Time Window': '1:00pm-6:00pm' });
  await post(9002, { ...base(2), 'Time Window': 'Morning' });
  const w1 = sql(`SELECT COALESCE(time_commitment,'') FROM orders WHERE customer_name = ${lit('ZZ SH Web1 ' + stamp)}`);
  const w2 = sql(`SELECT COALESCE(time_commitment,'') FROM orders WHERE customer_name = ${lit('ZZ SH Web2 ' + stamp)}`);
  ok('a 1:00–6:00 website order is kept as a promise', /1:00pm-6:00pm/.test(w1), w1);
  eq('a "Morning" website order stays a preference', w2, '');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
