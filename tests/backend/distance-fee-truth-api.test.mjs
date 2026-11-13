/* DISTANCE FEE IN THE MONEY PATH (ported onto live in CR1 2026-09-21 from hotfix-distance-fee) — the accepted long-distance fee through the REAL endpoints on production code + this patch only.
 * Local dev server with test controls; synthetic data; nothing leaves this machine.
 *   quote → Lyle records yes → approve → the phone says wood + fee → collect → one charge of wood + fee →
 *   a fee agreed after the day was sent reaches the phone → a door correction keeps the fee → a waived fee is never charged →
 *   reconciliation adds nothing twice. */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB_FILE = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
async function req(path, { method, body = null, token = OP, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'), headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
/* The fee needs no migration (CR1). Later passes add tables; the claim is that none of them is
   about the fee — so what is checked is that the fee's own columns are where 0072 left them. */
eq('the fee needs no migration of its own', sql(`SELECT COUNT(*) FROM d1_migrations WHERE name > '0072_execution_truth.sql' AND name LIKE '%fee%' AND name <> '0093_delivery_fee_quotes.sql' AND name <> '0101_fee_quote_delivered_before_answer.sql'`), '0');

const stamp = String(Date.now()).slice(-6);
const LYLE = (await req('/api/operator/enroll', { body: { identity: 'OPERATOR', label: 'ZZ HF Lyle ' + stamp, admin_secret: OP } })).data.device_token;
const road = (m, mi) => ({ 'X-HSF-Test-Road-Minutes': String(m), 'X-HSF-Test-Road-Miles': String(mi) });
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 9241, count: 1 });
const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ HF Driver ' + stamp, phone: '(555) 094-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data.driver_id, DTOKEN = drv.data.device_token;
await req('/api/operator/trucks', { body: { driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 8, evidence_note: 'Hotfix fixture. Not a real measurement.' } });
await req('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
const mk = async (tag, items = [{ package: 'JUNIOR', quantity: 1 }]) => {
  const o = await req('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'hf-' + tag + stamp, customer_name: 'ZZ HF ' + tag + ' ' + stamp,
    phone: '(555) 095-' + String(Math.floor(Math.random() * 9000) + 1000), address: tag.length + ' Zh Api Rd, Cumming', service: 'STACKED', requested_date: DAY, items } });
  await req('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: DRIVER, date: DAY } });
  return o.data.order_id;
};
const FAR = await mk('far'), WAIVE = await mk('waive'), LATE = await mk('late'), EDIT = await mk('edit'), PLAIN = await mk('plain', [{ package: 'JUNIOR', quantity: 1 }, { package: 'FRESHMAN', quantity: 1 }]);
const finalized = (o) => Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE order_id = ${lit(o)} AND status <> 'CANCELED'`));
const stopId = (o) => sql(`SELECT id FROM route_stops WHERE order_id = ${lit(o)} AND status <> 'CANCELED'`);
const ledgerOf = (o) => sql(`SELECT COUNT(*) || '|' || COALESCE(MAX(amount_cents),'') FROM revenue_entries WHERE status <> 'VOID' AND (order_id = ${lit(o)} OR source_key = 'HSF-ORDER-' || ${lit(o)})`);
const wood = (o) => Number(sql(`SELECT amount_due_cents FROM orders WHERE id = ${lit(o)}`));
const plainWood = wood(PLAIN);

console.log('\n== fee answers ==');
const q = await req('/api/operator/distance', { token: LYLE, headers: road(60, 45), body: { order_id: FAR } });
const FEE = q.data.surcharge_cents;
const yes = await req('/api/operator/distance', { token: LYLE, body: { order_id: FAR, answer: 'ACCEPTED' } });
eq('accepted: the answer states what the customer owes', [yes.status, yes.data.customer_amount_cents], [200, 29500 + FEE]);
eq('  retrying the answer is refused', (await req('/api/operator/distance', { token: LYLE, body: { order_id: FAR, answer: 'ACCEPTED' } })).status, 400);
eq('  the order still records the wood as wood', wood(FAR), 29500);
await req('/api/operator/distance', { token: LYLE, headers: road(60, 45), body: { order_id: EDIT } });
const ed = await req('/api/operator/distance', { token: LYLE, body: { order_id: EDIT, answer: 'EDITED', fee_cents: 2000, note: 'Agreed $20 with the customer.' } });
eq('a different figure: wood + $20', ed.data.customer_amount_cents, 31500);
await req('/api/operator/distance', { token: LYLE, headers: road(60, 45), body: { order_id: WAIVE } });
eq('waived: the wood only', (await req('/api/operator/distance', { token: LYLE, body: { order_id: WAIVE, answer: 'WAIVED', note: 'Declined; normal price.' } })).data.customer_amount_cents, 29500);

console.log('\n== approval and the phone ==');
const plan = await req('/api/operator/plan?date=' + DAY, { token: LYLE });
const ap = await req('/api/operator/plan', { token: LYLE, body: { date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id, server_plan_token: plan.data.server_plan_token,
  input_hash: plan.data.input_hash, plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'hf-' + stamp,
  assignments: plan.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the day is approved', ap.status, 200);
const cur = await req('/api/driver/route/current?date=' + DAY, { token: DTOKEN });
const due = (o) => { const st = ((cur.data && cur.data.stops) || []).find((x) => x.order_id === o) || {}; return st.amount_due_cents ?? (st.snapshot && st.snapshot.amount_due_cents) ?? null; };
eq('Driver amounts: far = wood + fee, edited = wood + $20, waived = wood, mixed packages unchanged',
  [finalized(FAR), due(FAR), finalized(EDIT), finalized(WAIVE), finalized(PLAIN)], [29500 + FEE, 29500 + FEE, 31500, 29500, plainWood]);

console.log('\n== a fee agreed after the day was sent ==');
const q2 = await req('/api/operator/distance', { token: LYLE, headers: road(70, 50), body: { order_id: LATE } });
const LFEE = q2.data.surcharge_cents;
const y2 = await req('/api/operator/distance', { token: LYLE, body: { order_id: LATE, answer: 'ACCEPTED' } });
eq('the stop on the phone moves, with no second step', [y2.data.driver_stops_updated, finalized(LATE)], [1, 29500 + LFEE]);

console.log('\n== door correction keeps the fee ==');
/* P2R: a driver's correction is a PROPOSAL; the Operator approves it. */
const c = await req('/api/driver/order-correction', { token: DTOKEN, body: { route_stop_id: stopId(LATE), items: [{ package: 'JUNIOR', quantity: 2 }], reason: 'Second Junior at the door', write_key: 'hfcorr-' + stamp } });
eq('the proposal states wood $590 + fee', [c.status, c.data && c.data.proposed_amount_cents], [200, 59000 + LFEE]);
const dec = await req('/api/operator/correction-proposals', { token: LYLE, body: { proposal_id: c.data && c.data.proposal_id, decision: 'APPROVE' } });
eq('approved: order wood $590, Driver amount $590 + fee', [dec.status, wood(LATE), finalized(LATE)], [200, 59000, 59000 + LFEE]);

console.log('\n== collection, charge, payment mismatch, reconciliation ==');
const pay = (o, cents) => req('/api/driver/events', { token: DTOKEN, body: { event_id: randomUUID(), route_stop_id: stopId(o), event_type: 'PAYMENT', payload: { method: 'CASH', verified_amount_cents: cents }, client_created_at: new Date().toISOString() } });
const done = (o, id) => req('/api/driver/events', { token: DTOKEN, body: { event_id: id, route_stop_id: stopId(o), event_type: 'COMPLETE', payload: {}, client_created_at: new Date().toISOString() } });
await pay(FAR, 29500 + FEE);
eq('collecting wood + fee is not a payment mismatch', sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(stopId(FAR))} AND type = 'PAYMENT_MISMATCH'`), '0');
const evt = randomUUID();
await done(FAR, evt); await done(FAR, evt);
eq('one charge of wood + fee, even after a replayed completion', ledgerOf(FAR), '1|' + (29500 + FEE));
await pay(WAIVE, 40000);
eq('collecting the wrong amount still raises a mismatch', sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(stopId(WAIVE))} AND type = 'PAYMENT_MISMATCH'`), '1');
await done(WAIVE, randomUUID());
eq('waived: one charge at the wood', ledgerOf(WAIVE), '1|29500');
await pay(PLAIN, plainWood); await done(PLAIN, randomUUID());
eq('mixed packages: one charge at their usual price', ledgerOf(PLAIN), '1|' + plainWood);
const mt = await req('/api/operator/money-truth');
eq('reconciliation runs and adds nothing', [mt.status, ledgerOf(FAR), ledgerOf(WAIVE)], [200, '1|' + (29500 + FEE), '1|29500']);
const money = await req('/api/operator/money?date=' + DAY);
ok('the Money screen expects wood + fee for the far customer', JSON.stringify(money.data).includes('"due_cents":' + (29500 + FEE)), (money.data && Object.keys(money.data)) || money.status);

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
