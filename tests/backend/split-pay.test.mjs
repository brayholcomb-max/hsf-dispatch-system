/* ONE DELIVERY PAID TWO WAYS (split-pay-1, 2026-11-24) — through the REAL endpoints, on a local dev server and database.
 *
 * Ansel Dalvane 11/24 (Michael Barbridge, Junior $345): "$200 Venmo + $200 cash, $55 tip". The phone sends PAYMENT SPLIT
 * with the ways and the tip once; the cash part (tip out of it) is in his envelope, the Venmo part on the office's check
 * list, one charge line per order, and the money screens, cash custody and the close-out count each part once.
 * Synthetic data only; nothing leaves this machine. */
import './_dev-write.mjs';
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { emptyDays } from '../fixture-day.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB_FILE = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

console.log('\n== the one rule (pricing.js splitPayment), no server ==');
{
  const P = (await import('../../pricing.js')).default;
  const b = P.splitPayment([{ method: 'CASH', cents: 20000 }, { method: 'VENMO', cents: 20000 }], 5500, 34500);
  eq('Barbridge: $200 cash + $200 Venmo, $55 tip, $345 owed -> adds up', [b.ok, b.difference_cents, b.amount_cents], [true, 0, 34500]);
  eq('  the tip comes out of the cash: he hands in $145, Venmo $200 is all HSF', b.parts.map((p) => [p.method, p.gross_cents, p.tip_cents, p.amount_cents]),
    [['CASH', 20000, 5500, 14500], ['VENMO', 20000, 0, 20000]]);
  eq('  tip kept by him $55, HSF holds none', [b.tip_kept_cents, b.tip_hsf_holds_cents], [5500, 0]);
  const v = P.splitPayment([{ method: 'cash', cents: 3000 }, { method: 'venmo', cents: 37000 }], 5500, 34500);
  eq('a tip bigger than the cash: the rest is inside the Venmo, HSF holds $25', [v.ok, v.parts[0].amount_cents, v.parts[1].tip_cents, v.tip_hsf_holds_cents], [true, 0, 2500, 2500]);
  eq('$20 short is said as -2000', [P.splitPayment([{ method: 'CASH', cents: 18000 }, { method: 'ZELLE', cents: 20000 }], 5500, 34500).problem,
    P.splitPayment([{ method: 'CASH', cents: 18000 }, { method: 'ZELLE', cents: 20000 }], 5500, 34500).difference_cents], ['DOES_NOT_ADD_UP', -2000]);
  eq('one way is not a split', P.splitPayment([{ method: 'CASH', cents: 34500 }], 0, 34500).problem, 'NEEDS_TWO');
  eq('the same way twice is one line', P.splitPayment([{ method: 'CASH', cents: 100 }, { method: 'CASH', cents: 200 }, { method: 'CHECK', cents: 300 }], 0, 600).parts.length, 2);
  eq('an unknown way is refused', P.splitPayment([{ method: 'PAYPAL', cents: 100 }, { method: 'CASH', cents: 200 }], 0, 300).problem, 'BAD_METHOD');
  eq('a tip bigger than everything handed over', P.splitPayment([{ method: 'CASH', cents: 100 }, { method: 'VENMO', cents: 200 }], 500, null).problem, 'TIP_TOO_BIG');
}

console.log('\n== the release markers ==');
{
  const mig = readFileSync(join(ROOT, 'migrations/0130_payment_parts.sql'), 'utf8').replace(/--.*$/gm, '');
  ok('0130 is additive only (no DROP, no UPDATE, no ALTER)', !/\bDROP\s|\bUPDATE\s|\bALTER\s/i.test(mig));
  ok('the export carries payment_parts', /payment_parts: 'SELECT \* FROM payment_parts/.test(readFileSync(join(ROOT, 'functions/api/operator/export.js'), 'utf8')));
  ok('Driver 4.52.0 / hsf-driver-v129', /APP_BUILD = 'Driver build 4\.52\.0'/.test(readFileSync(join(ROOT, 'app.js'), 'utf8')) &&
    /Driver build 4\.52\.0 \/ hsf-driver-v129/.test(readFileSync(join(ROOT, 'service-worker.js'), 'utf8')) &&
    /HSF_CACHE = 'hsf-driver-v129'/.test(readFileSync(join(ROOT, 'precache-manifest.js'), 'utf8')));
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('one way stays the default: the five choices are unchanged and "Paid two ways?" sits under them',
    /\['ZELLE', 'Zelle', 'Paid by Zelle'\], \['UNPAID', 'Didn’t pay', 'Didn’t pay'\]\n  \];/.test(app) && /data-split-offer="1"/.test(app));
}

async function req(path, { method, body = null, token = OP, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'), headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server (the rule and markers above ran)');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0);
}

const stamp = String(Date.now()).slice(-6);
const LYLE = (await req('/api/operator/enroll', { body: { identity: 'OPERATOR', label: 'ZZ SP Lyle ' + stamp, admin_secret: OP } })).data.device_token;
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 1124, count: 1 });
const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ SP Ansel ' + stamp, phone: '(555) 112-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data.driver_id, DTOKEN = drv.data.device_token;
await req('/api/operator/trucks', { body: { driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 8, evidence_note: 'Split-pay fixture. Not a real measurement.' } });
await req('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
const mk = async (tag) => {
  const o = await req('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'sp-' + tag + stamp, customer_name: 'ZZ SP ' + tag + ' ' + stamp,
    phone: '(555) 113-' + String(Math.floor(Math.random() * 9000) + 1000), address: (tag.length * 7) + ' Zsp Split Rd, Cumming', service: 'STACKED', requested_date: DAY,
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await req('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: DRIVER, date: DAY } });
  return o.data.order_id;
};
const BARBRIDGE = await mk('barbridge'), VTIP = await mk('venmotip'), PLAIN = await mk('plaincash'), BAD = await mk('badsplit');
const plan = await req('/api/operator/plan?date=' + DAY, { token: LYLE });
const ap = await req('/api/operator/plan', { token: LYLE, body: { date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id, server_plan_token: plan.data.server_plan_token,
  input_hash: plan.data.input_hash, plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'sp-' + stamp,
  assignments: plan.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the day is approved', ap.status, 200);
const stopId = (o) => sql(`SELECT id FROM route_stops WHERE order_id = ${lit(o)} AND status <> 'CANCELED'`);
const due = (o) => Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE order_id = ${lit(o)} AND status <> 'CANCELED'`));
const DUE = due(BARBRIDGE);
ok('a Junior has a frozen price (production $345; the local fixtures may hold an older list)', DUE > 14500, DUE);
/* Barbridge's shape at whatever the local Junior costs: $200 cash with the $55 tip in it, the rest of the price by Venmo. */
const CASH_G = 20000, TIP = 5500, CASH_H = CASH_G - TIP, VEN = DUE - CASH_H;
const ev = (o, type, payload, id = randomUUID()) => req('/api/driver/events', { token: DTOKEN,
  body: { event_id: id, route_stop_id: stopId(o), event_type: type, payload, client_created_at: new Date().toISOString() } });
const splitPay = (o, cash, venmo, tip) => ({ method: 'SPLIT', parts: [{ method: 'CASH', gross_cents: cash }, { method: 'VENMO', gross_cents: venmo }],
  tip_cents: tip, verified_amount_cents: cash + venmo - tip, due_cents: due(o) });
const ledger = (o) => sql(`SELECT COUNT(*) || '|' || MAX(amount_cents) || '|' || MAX(received_cents) || '|' || MAX(status) || '|' || MAX(COALESCE(payment_method,'')) || '|' || MAX(COALESCE(tip_cents,0)) FROM revenue_entries WHERE status <> 'VOID' AND order_id = ${lit(o)}`);
const parts = (o) => sql(`SELECT method || ':' || gross_cents || ':' || tip_cents || ':' || amount_cents || ':' || reconciliation_status || ':' || COALESCE(custody_state,'') FROM payment_parts WHERE route_stop_id = ${lit(stopId(o))} AND status = 'LIVE' ORDER BY seq`).split('\n').filter(Boolean);
const custody = (o) => sql(`SELECT held_by_kind || ':' || amount_cents || ':' || status FROM cash_custody WHERE route_stop_id = ${lit(stopId(o))} AND status <> 'VOID' ORDER BY created_at, held_by_kind`).split('\n').filter(Boolean);
const card = async () => ((await req('/api/operator/money-by-driver?date=' + DAY)).data.drivers || []).find((d) => d.driver_id === DRIVER) || {};
const closeout = async () => (await req('/api/operator/day-closeout?date=' + DAY, { token: LYLE })).data.closeout || {};

console.log('\n== the phone says: $200 cash + $200 Venmo, $55 tip ==');
const payId = randomUUID();
const p1 = await ev(BARBRIDGE, 'PAYMENT', splitPay(BARBRIDGE, CASH_G, VEN, TIP), payId);
eq('recorded', [p1.status, p1.data.accepted], [200, 1]);
eq('the stop has ONE payment row: SPLIT, HSF $345, tip $55, pending',
  sql(`SELECT method || '|' || verified_amount_cents || '|' || tip_cents || '|' || reconciliation_status FROM payment_status WHERE route_stop_id = ${lit(stopId(BARBRIDGE))}`), 'SPLIT|' + DUE + '|5500|PENDING');
eq('two parts: cash $200 with the $55 tip in it (HSF $145), Venmo the rest', parts(BARBRIDGE), ['CASH:20000:5500:14500:PENDING:', 'VENMO:' + VEN + ':0:' + VEN + ':PENDING:N/A']);
eq('his cash custody is the $145 HSF part only', custody(BARBRIDGE), ['DRIVER:14500:OPEN']);
eq('no payment mismatch ($345 is what is owed)', sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(stopId(BARBRIDGE))} AND type = 'PAYMENT_MISMATCH' AND resolved = 0`), '0');
const again = await ev(BARBRIDGE, 'PAYMENT', splitPay(BARBRIDGE, CASH_G, VEN, TIP), payId);
eq('the same event again changes nothing', [again.data.results[0].status, parts(BARBRIDGE).length, custody(BARBRIDGE).length], ['DUPLICATE_IGNORED', 2, 1]);
await ev(BARBRIDGE, 'COMPLETE', {});
eq('ONE charge line: the price due, nothing received yet, awaiting the check, method SPLIT', ledger(BARBRIDGE), '1|' + DUE + '|0|AWAITING_CONFIRMATION|SPLIT|0');

console.log('\n== a split the rule cannot read is refused by name ==');
const bad = await ev(BAD, 'PAYMENT', { method: 'SPLIT', parts: [{ method: 'CASH', gross_cents: DUE }], tip_cents: 0 });
eq('one way only: SPLIT_NOT_VALID, retry false, nothing written', [bad.data.results[0].code, bad.data.results[0].retry,
  sql(`SELECT COUNT(*) FROM payment_status WHERE route_stop_id = ${lit(stopId(BAD))}`)], ['SPLIT_NOT_VALID', false, '0']);

console.log('\n== one way is unchanged ==');
await ev(PLAIN, 'PAYMENT', { method: 'CASH', verified_amount_cents: DUE, tip_cents: 0 });
await ev(PLAIN, 'COMPLETE', {});
eq('cash in full: CASH row, no parts, custody the price, ledger as always', [sql(`SELECT method FROM payment_status WHERE route_stop_id = ${lit(stopId(PLAIN))}`), parts(PLAIN).length,
  custody(PLAIN), ledger(PLAIN)], ['CASH', 0, ['DRIVER:' + DUE + ':OPEN'], '1|' + DUE + '|0|AWAITING_CONFIRMATION|CASH|0']);

console.log('\n== MONEY, per driver ==');
let c1 = await card();
eq('by method: cash (plain) + $145, Venmo the rest', [c1.by_method && c1.by_method.CASH, c1.by_method && c1.by_method.VENMO], [DUE + CASH_H, VEN]);
eq('in his pocket: the plain cash + $145 (Barbridge), never the $55 tip', c1.physical_with_driver_cents, DUE + CASH_H);
const nv = (c1.needs_verification || []).filter((x) => x.order_id === BARBRIDGE);
eq('only the Venmo part waits for a check, with its own id', [nv.length, nv[0] && nv[0].method, nv[0] && nv[0].expected_cents, !!(nv[0] && nv[0].part_id)], [1, 'VENMO', VEN, true]);
eq('collected = $345 for Barbridge (nothing short)', (c1.short_paid || []).filter((x) => x.order_id === BARBRIDGE).length, 0);
eq('the $55 tip is shown as his, kept in cash', [c1.tips_cents, c1.tips_cash_kept_cents], [5500, 5500]);

console.log('\n== the close-out ==');
let co = await closeout();
let row = ((co.customers && co.customers.rows) || []).find((r) => r.order_id === BARBRIDGE) || {};
eq('Barbridge: two ways said, Venmo not checked yet, cash with Ansel', [row.state, (row.how || []).map((h) => h.method + ':' + h.cents), row.cash_holder ? 'driver' : null],
  ['NOT_CHECKED', ['CASH:14500', 'VENMO:' + VEN], 'driver']);
let cash = ((co.cash && co.cash.drivers) || []).find((d) => d.driver_id === DRIVER) || {};
eq('his cash to hand over: the plain cash + $145', cash.expected_back_cents, DUE + CASH_H);
eq('waiting on the check: the Venmo part only, not the whole price', co.customers.not_checked_cents, VEN);

console.log('\n== the office sees the Venmo ==');
const v1 = await req('/api/operator/money', { body: { route_stop_id: stopId(BARBRIDGE), action: 'ELECTRONIC_VERIFIED', amount_cents: VEN } });
eq('I SEE THE PAYMENT checks the Venmo part', [v1.status, v1.data.split, v1.data.method, v1.data.all_in], [200, true, 'VENMO', false]);
eq('  the part is reconciled; the cash part still with him', parts(BARBRIDGE), ['CASH:20000:5500:14500:PENDING:', 'VENMO:' + VEN + ':0:' + VEN + ':RECONCILED:N/A']);
eq('  the charge line: the Venmo received, PARTIAL', ledger(BARBRIDGE), '1|' + DUE + '|' + VEN + '|PARTIAL|SPLIT|0');
const v1b = await req('/api/operator/money', { body: { route_stop_id: stopId(BARBRIDGE), action: 'ELECTRONIC_VERIFIED', amount_cents: VEN } });
eq('  saying it again changes nothing', [v1b.data.already, ledger(BARBRIDGE)], [true, '1|' + DUE + '|' + VEN + '|PARTIAL|SPLIT|0']);
c1 = await card();
eq('MONEY: nothing left to check for Barbridge', (c1.needs_verification || []).filter((x) => x.order_id === BARBRIDGE).length, 0);

console.log('\n== a later correction from the phone keeps the checked part ==');
await ev(BARBRIDGE, 'PAYMENT', splitPay(BARBRIDGE, 20500, VEN, 6000));
eq('cash moves to $205 ($60 tip, still $145 HSF), the checked Venmo stays', parts(BARBRIDGE), ['CASH:20500:6000:14500:PENDING:', 'VENMO:' + VEN + ':0:' + VEN + ':RECONCILED:N/A']);

console.log('\n== Ansel hands over the cash: I HAVE IT ==');
const open = sql(`SELECT id FROM cash_custody WHERE route_stop_id = ${lit(stopId(BARBRIDGE))} AND status = 'OPEN' AND held_by_kind = 'DRIVER'`);
const h = await req('/api/operator/back-office', { body: { custody: { settle: open, to: 'OWNER' } } });
eq('I HAVE IT moves $145 and counts the cash part in', [h.status, h.data.moved, h.data.amount_display, h.data.payment_verified], [200, true, '145.00', true]);
eq('  the house holds $145 for Barbridge, his row settled', custody(BARBRIDGE).sort(), ['DRIVER:14500:SETTLED', 'OWNER:14500:OPEN']);
eq('  every part in: the charge line RECEIVED in full', ledger(BARBRIDGE), '1|' + DUE + '|' + DUE + '|RECEIVED|SPLIT|0');
eq('  the stop\'s one payment row: RECONCILED, cash RECEIVED',
  sql(`SELECT reconciliation_status || '|' || custody_state FROM payment_status WHERE route_stop_id = ${lit(stopId(BARBRIDGE))}`), 'RECONCILED|RECEIVED');
c1 = await card();
const bStop = (c1.stops || []).find((x) => x.order_id === BARBRIDGE) || {};
eq('MONEY: Barbridge reconciled in full, no mismatch, out of his pocket', [bStop.all_in, (c1.mismatches || []).filter((x) => x.order_id === BARBRIDGE).length,
  c1.physical_with_driver_cents], [true, 0, DUE]);
co = await closeout();
row = ((co.customers && co.customers.rows) || []).find((r) => r.order_id === BARBRIDGE) || {};
eq('close-out: PAID in full, the cash with Lyle', [row.state, row.received_cents, row.cash_holder], ['PAID', DUE, 'Lyle']);

console.log('\n== the tip inside the Venmo is HSF\'s to pay him ==');
await ev(VTIP, 'PAYMENT', splitPay(VTIP, 3000, DUE + 2500, 5500));
await ev(VTIP, 'COMPLETE', {});
eq('cash $30 all tip (nothing to hand in), Venmo the price + $25 tip', parts(VTIP), ['CASH:3000:3000:0:PENDING:', 'VENMO:' + (DUE + 2500) + ':2500:' + DUE + ':PENDING:N/A']);
eq('  no custody for a cash part that is all tip', custody(VTIP), []);
const mt = await req('/api/operator/money-truth', { body: { action: 'VERIFY_PAYMENT', order_id: VTIP, paid_cents: DUE, method: 'VENMO', source: 'VENMO_ACCOUNT', reason: 'split test' } });
eq('Needs attention → VERIFY_PAYMENT checks the Venmo part', [mt.status, mt.data.split, mt.data.status, mt.data.received_cents], [200, true, 'RECEIVED', DUE]);
eq('  the line holds the $25 tip HSF owes him; the stop stays SPLIT', [ledger(VTIP), sql(`SELECT method FROM payment_status WHERE route_stop_id = ${lit(stopId(VTIP))}`)],
  ['1|' + DUE + '|' + DUE + '|RECEIVED|SPLIT|2500', 'SPLIT']);
c1 = await card();
eq('his tips: $55 + $60 recorded, HSF holds $25, he kept the rest in cash', [c1.tips_hsf_holds_cents, c1.tips_cash_kept_cents], [2500, 6000 + 5500 - 2500]);

console.log('\n== reconciliation adds nothing ==');
await req('/api/operator/money-truth', { body: { action: 'CONVERGE' } });
eq('still one charge line per order', [ledger(BARBRIDGE).split('|')[0], ledger(VTIP).split('|')[0]], ['1', '1']);
const needs = await req('/api/operator/money-truth');
eq('no DUPLICATE_CHARGE question', ((needs.data && needs.data.data_questions) || []).filter((q) => [BARBRIDGE, VTIP].includes(q.order_id)).length, 0);

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
