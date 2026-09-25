/* CUSTOM ORDER TRUTH — a stick count survives from the website to the driver's wallet.
 *
 * 2026-09-16: a website customer ordered a custom load of a stated number of sticks. The website
 * wrote "Custom — ~N sticks (est. $…)" into Line Items; intake kept only the word Custom, the
 * count was lost, the order landed with no lines and $0 due, and it was routed at a made-up size.
 * Synthetic customers only.
 */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { parseLineItems } from '../../functions/api/intake/bridge.js';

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

console.log('\n== the website\'s own custom wording is read, count and all ==');
eq('"Custom — ~120 sticks (est. $…)" is 120 pieces',
  parseLineItems('Custom — ~120 sticks (est. $172.14, subject to change)'),
  [{ package: 'CUSTOM', quantity: 1, custom_pieces: 120 }]);
eq('a smaller count', parseLineItems('Custom — ~45 sticks (est. $80.00, subject to change)'),
  [{ package: 'CUSTOM', quantity: 1, custom_pieces: 45 }]);
eq('a larger count', parseLineItems('Custom — ~350 sticks (est. $470.00, subject to change)'),
  [{ package: 'CUSTOM', quantity: 1, custom_pieces: 350 }]);
eq('a custom line beside packages keeps both', parseLineItems('1x Junior — $295 | Custom — ~120 sticks (est. $172.14, subject to change)'),
  [{ package: 'JUNIOR', quantity: 1 }, { package: 'CUSTOM', quantity: 1, custom_pieces: 120 }]);
eq('"fill the space" has no count and does not invent one',
  parseLineItems('Custom — Fill the space shown on arrival — measured and priced on delivery'),
  [{ package: 'CUSTOM', quantity: 1 }]);
eq('the price in the text is never read as a count',
  parseLineItems('Custom — ~120 sticks (est. $172.14, subject to change)')[0].custom_pieces, 120);
eq('the word "customer" is still not a custom order', parseLineItems('customer asked for a call'), []);
eq('standard packages are unchanged', parseLineItems('2x Freshman, 1x Junior'),
  [{ package: 'FRESHMAN', quantity: 2 }, { package: 'JUNIOR', quantity: 1 }]);

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('\nNOT RUN (server part) — no dev server');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures); process.exit(failures ? 1 : 0);
}

const stamp = String(Date.now()).slice(-6);
const [SAT] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 7373, count: 1 });
const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ CT Driver ' + stamp,
  phone: '(555) 081-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRV = drv.data.driver_id, DTOK = drv.data.device_token;
await req('/api/operator/trucks', { body: { driver_id: DRV, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'Custom fixture. Not a real measurement.' } });
await req('/api/operator/availability', { body: { date: SAT, driver_id: DRV, response: 'YES' } });

console.log('\n== the production shape: Lyle opens the order and enters the sticks ==');
/* Exactly how the live order sits: CUSTOM, no lines, $0, flagged, window stated. */
const made = await req('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'ct-legacy-' + stamp,
  customer_name: 'ZZ CT Legacy ' + stamp, phone: '(555) 082-1001', address: '11 Zct Way, Cumming',
  service: 'STACKED', requested_date: SAT, items: [{ package: 'JUNIOR', quantity: 1 }] } });
const LEG = made.data.order_id;
sql(`DELETE FROM order_items WHERE order_id = ${lit(LEG)}`);
sql(`UPDATE orders SET package = 'CUSTOM', custom_pieces = NULL, amount_due_cents = 0,
       time_window = '10:00am-2:00pm', time_commitment = NULL, payment_preference = 'CASH' WHERE id = ${lit(LEG)}`);
const opened = await req('/api/operator/orders/' + LEG);
eq('the sheet opens', opened.status, 200);
const o = opened.data.order;
const lines = opened.data.items || [];
/* THE BUG LYLE HIT: the sheet opened with no package line, so typing the sticks could not save. */
eq('the sheet opens with the order\'s CUSTOM line already chosen, count still to fill',
  lines.map((l) => [l.package, Number(l.quantity), l.custom_pieces ?? null]), [['CUSTOM', 1, null]]);
/* What the order sheet sends on SAVE after the sticks are typed into that line. */
const sheetItems = lines.map((l) => ({ package: l.package, quantity: Number(l.quantity) || 1,
  ...(l.package === 'CUSTOM' ? { custom_pieces: 120 } : {}) }));
const saved = await req('/api/operator/orders/' + LEG, { method: 'PATCH', body: {
  expected_revision: o.revision, items: sheetItems,
  customer_name: o.customer_name, phone: o.phone, email: o.email || null, address: o.address,
  requested_date: o.requested_date, planned_date: o.planned_date || null, service: o.service || null,
  time_window: o.time_commitment || o.time_window, time_commitment: o.time_commitment || o.time_window,
  expected_home: o.expected_home || null, placement_access: o.placement_access || null,
  review_status: o.review_status || null, payment_preference: o.payment_preference || null,
  preferred_driver_id: null, amount_override_cents: null, amount_override_reason: null,
  notes: o.notes || null, order_status: o.order_status || null } });
eq('SAVE with 120 sticks goes through', [saved.status, saved.data && saved.data.error], [200, undefined]);
eq('the order now holds one CUSTOM line of 120',
  sql(`SELECT package || ':' || quantity || ':' || COALESCE(custom_pieces,'') FROM order_items WHERE order_id = ${lit(LEG)}`), 'CUSTOM:1:120');
const price = await req('/api/operator/price', { body: { items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: 120 }], service: 'STACKED' } });
const expected = price.data && (price.data.amount_due_cents ?? (price.data.pricing && price.data.pricing.amount_due_cents));
ok('HSF\'s own pricer has a price for 120 sticks', Number(expected) > 0, price.data);
eq('the order is priced by that same rule', Number(sql(`SELECT amount_due_cents FROM orders WHERE id = ${lit(LEG)}`)), Number(expected));
eq('the promise is kept alongside', sql(`SELECT COALESCE(time_commitment,'') FROM orders WHERE id = ${lit(LEG)}`), '10:00am-2:00pm');

const pf = (await req('/api/operator/saturday-preflight?date=' + SAT)).data.preflight;
eq('nothing is unpriced any more', pf.not_priced, 0);
ok('no price or time blocker remains', !(pf.blockers || []).some((b) => ['ORDER_NOT_PRICED', 'CUSTOMER_TIME_NOT_KEPT'].includes(b.code)), pf.blockers);

console.log('\n== 120 sticks all the way to the load and the driver ==');
const pl = (await req('/api/operator/plan?date=' + SAT)).data;
const stop = pl.plan.assignments.flatMap((a) => a.stops).find((s) => s.order_id === LEG);
ok('the delivery is planned once', !!stop, pl.plan);
const pieceStd = Number(sql(`SELECT COALESCE(json_extract(packages_json,'$.JUNIOR.count'), 210) FROM standards_revisions WHERE active = 1 ORDER BY rev DESC LIMIT 1`) || 210);
ok('its planning size comes from 120 sticks, not a guessed package',
  Math.abs(Number(stop.junior_equivalent) - 120 / pieceStd) < 0.02, { je: stop.junior_equivalent, expected: 120 / pieceStd });
ok('the plan says 120 sticks in words', /120/.test(String(stop.package_label || '')), stop.package_label);
const ap = await req('/api/operator/plan', { body: { date: SAT, action: 'APPROVE_ALL', plan_id: pl.plan_id,
  server_plan_token: pl.server_plan_token, input_hash: pl.input_hash, plan_fingerprint: pl.plan_fingerprint,
  idempotency_key: 'ct-' + stamp, assignments: pl.plan.assignments.map((a) => ({ driver_id: a.driver_id,
    stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the day approves', ap.status, 200);
eq('the driver\'s stop is to collect the same amount',
  Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE order_id = ${lit(LEG)} AND status != 'CANCELED'`)), Number(expected));
const snap = JSON.parse(sql(`SELECT operational_snapshot_json FROM route_stops WHERE order_id = ${lit(LEG)} AND status != 'CANCELED'`));
ok('the driver\'s stop carries 120 pieces', JSON.stringify(snap).includes('120'), snap);
const cur = await req('/api/driver/route/current?date=' + SAT, { token: DTOK });
const dstop = ((cur.data && cur.data.stops) || []).find((s) => s.order_id === LEG) || {};
ok('the phone shows 120 sticks, not a package', /120/.test(JSON.stringify(dstop)), dstop);

console.log('\n== a new website custom order arrives whole ==');
for (const [n, sticks] of [[1, 120], [2, 45], [3, 350]]) {
  await req('/api/intake/bridge', { token: BRIDGE, body: { source_id: 'SOURCE_A', spreadsheet_id: 'zz-ct-' + stamp,
    sheet_name: 'Orders', rows: [{ row_number: 7000 + n, values: {
      'Submitted At': '2026-09-16 11:42:00', 'Customer Name': 'ZZ CT Web' + n + ' ' + stamp,
      'Phone': '(555) 083-' + String(3000 + n), 'Delivery Address': (500 + n) + ' Zct Web Rd, Cumming',
      'Preferred Date': SAT, 'Time Window': '10:00 to 14:00', 'Stacking': 'Stack neatly',
      'Line Items': 'Custom — ~' + sticks + ' sticks (est. $99.00, subject to change)', 'Has Custom': 'yes' } }] } });
  const id = sql(`SELECT id FROM orders WHERE customer_name = ${lit('ZZ CT Web' + n + ' ' + stamp)}`);
  eq(sticks + ' sticks: stored as one CUSTOM line of ' + sticks,
    sql(`SELECT package || ':' || quantity || ':' || COALESCE(custom_pieces,'') FROM order_items WHERE order_id = ${lit(id)}`), 'CUSTOM:1:' + sticks);
  ok('  priced by HSF, never $0', Number(sql(`SELECT amount_due_cents FROM orders WHERE id = ${lit(id)}`)) > 0);
  eq('  not held for review', sql(`SELECT COUNT(*) FROM raw_order_sources WHERE canonical_order_id = ${lit(id)} AND review_flag = 1`), '0');
  ok('  never turned into a standard package', sql(`SELECT package FROM orders WHERE id = ${lit(id)}`) === 'CUSTOM');
}
{
  await req('/api/intake/bridge', { token: BRIDGE, body: { source_id: 'SOURCE_A', spreadsheet_id: 'zz-ct-' + stamp,
    sheet_name: 'Orders', rows: [{ row_number: 7010, values: {
      'Submitted At': '2026-09-16 11:43:00', 'Customer Name': 'ZZ CT Fill ' + stamp, 'Phone': '(555) 083-3999',
      'Delivery Address': '599 Zct Web Rd, Cumming', 'Preferred Date': SAT, 'Stacking': 'Stack neatly',
      'Line Items': 'Custom — Fill the space shown on arrival — measured and priced on delivery' } }] } });
  const id = sql(`SELECT id FROM orders WHERE customer_name = ${lit('ZZ CT Fill ' + stamp)}`);
  ok('"fill the space" still arrives honestly unpriced, and is caught before sending',
    Number(sql(`SELECT COALESCE(amount_due_cents,0) FROM orders WHERE id = ${lit(id)}`)) === 0);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
