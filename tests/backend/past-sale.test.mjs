/* REVENUE TRUTH 2 — a past sale is what was ordered and the money that came in, and nothing else.
 *
 * 2026-09-27: HSF's revenue was $258 short of the owner's Revenue Track. $109 was a Saturday sale
 * to a driver's mother that never reached the app (no address, no phone), and $149 was two orders
 * set to COMPLETED on the order sheet's status field, which records no delivery and no money.
 * This suite pins the owner's historical-capture rule and the money categories. Synthetic
 * customers only; dates are in 2019 so the year's totals belong to this suite alone.
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
async function req(path, { method, body = null, token = OP } = {}) {
  const r = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, data: d };
}

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('NOT RUN — no dev server'); process.exit(1);
}

const stamp = String(Date.now()).slice(-6);
const YEAR = '2019';
const day = (n) => YEAR + '-0' + (1 + (Number(stamp) % 8)) + '-' + String(n).padStart(2, '0');
const totals = async () => (await req('/api/operator/revenue?year=' + YEAR)).data.totals;
const counts = () => ({
  orders: Number(sql(`SELECT COUNT(*) FROM orders`)),
  stops: Number(sql(`SELECT COUNT(*) FROM route_stops`)),
  comms: Number(sql(`SELECT COUNT(*) FROM communication_events`))
});
const sale = (body) => req('/api/operator/past-sale', { body });

console.log('\n== the owner\'s minimum: what was ordered and the money that came in ==');
const t0 = await totals();
const c0 = counts();
const s1 = await sale({ package: 'SOPHOMORE', received: '109', occurred_date: day(1), idempotency_key: 'ps1-' + stamp });
eq('1-2. a Sophomore and $109 saves with no address and no phone', [s1.status, s1.data && s1.data.recorded], [200, true]);
const e1 = s1.data.id;
ok('it is a past sale with no order behind it',
  sql(`SELECT source_type || '|' || COALESCE(order_id, '-') FROM revenue_entries WHERE id = ${lit(e1)}`) === 'PAST_SALE|-');
eq('it says what was ordered in words', sql(`SELECT description FROM revenue_entries WHERE id = ${lit(e1)}`), '1× Sophomore');
const c1 = counts();
eq('3-6. no order, no route stop, no customer message was created (so no route, staffing, text or geocode)',
  c1, c0);
const t1 = await totals();
eq('7. collected revenue moves by exactly $109', t1.collected_cents - t0.collected_cents, 10900);
const again = await sale({ package: 'SOPHOMORE', received: '109', occurred_date: day(1), idempotency_key: 'ps1-' + stamp });
eq('   the same submission again is recognised, not counted twice', [again.status, again.data.already], [200, true]);
eq('   and the total does not move', (await totals()).collected_cents, t1.collected_cents);

console.log('\n== what is refused, and what is not ==');
eq('no package is refused', (await sale({ received: '109', occurred_date: day(2) })).status, 400);
eq('no money figure is refused', (await sale({ package: 'JUNIOR', occurred_date: day(2) })).status, 400);
const future = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
eq('a future date is refused', (await sale({ package: 'JUNIOR', received: '295', occurred_date: future })).status, 400);

console.log('\n== 8. an imported ledger row can only land once ==');
const ref = 'test-ledger:' + stamp + ':row7';
const r1 = await sale({ package: 'JUNIOR', received: '295', occurred_date: day(6), source_ref: ref, customer_name: 'ZZ Ledger ' + stamp });
const tR = await totals();
const r2 = await sale({ package: 'JUNIOR', received: '295', occurred_date: day(6), source_ref: ref, customer_name: 'ZZ Ledger ' + stamp, confirm_not_duplicate: true });
eq('the same source row twice is one entry', [r1.data.recorded, r2.data.already], [true, true]);
eq('   and counts once', (await totals()).collected_cents, tR.collected_cents);

console.log('\n== 9. a free make-good stays $0 ==');
const tM = await totals();
const mg = await sale({ package: 'JUNIOR', received: '0', occurred_date: day(10), note: 'make-good', confirm_not_duplicate: true });
eq('recorded as a free delivery', sql(`SELECT status || '|' || charge_kind FROM revenue_entries WHERE id = ${lit(mg.data.id)}`), 'NO_PAYMENT_DUE|COMPLIMENTARY');
const tM2 = await totals();
eq('   collected does not move', tM2.collected_cents - tM.collected_cents, 0);
eq('   and it is counted as a make-good', tM2.make_goods - tM.make_goods, 1);

console.log('\n== 10-12. paid over the price is a question; tips are the driver\'s; due and paid both stay visible ==');
const tO = await totals();
const ov = await sale({ package: 'FRESHMAN', due: '39', received: '40', occurred_date: day(14), customer_name: 'ZZ Over ' + stamp });
const tO2 = await totals();
eq('10. $40 paid on a $39 price counts $39', tO2.collected_cents - tO.collected_cents, 3900);
eq('    and the $1 waits for a decision', [tO2.needs_review_cents - tO.needs_review_cents, tO2.needs_review_count - tO.needs_review_count], [100, 1]);
eq('12. due and paid are both on the record',
  sql(`SELECT due_raw_cents || '|' || paid_raw_cents || '|' || difference_cents || '|' || difference_class FROM revenue_entries WHERE id = ${lit(ov.data.id)}`),
  '3900|4000|100|UNCLASSIFIED');
const cls = await req('/api/operator/revenue', { body: { id: ov.data.id, classify: 'HSF_REVENUE', note: 'test: it was HSF money' } });
eq('    classifying the $1 as HSF revenue works', cls.data && cls.data.counted_as_revenue, true);
const tC = await totals();
eq('    and adds exactly $1, not $2', tC.collected_cents - tO2.collected_cents, 100);
eq('    and nothing is left to decide on it', tC.needs_review_cents - tO.needs_review_cents, 0);
eq('    the entry reads $40 charged, $40 received',
  sql(`SELECT amount_cents || '|' || received_cents FROM revenue_entries WHERE id = ${lit(ov.data.id)}`), '4000|4000');
const tO2b = tC;
const tip = await sale({ package: 'SOPHOMORE', received: '109', tip: '10', occurred_date: day(18), customer_name: 'ZZ Tip ' + stamp });
const tT = await totals();
eq('11. a $10 tip is in tips', tT.tips_cents - tO2b.tips_cents, 1000);
eq('    and not in collected revenue', tT.collected_cents - tO2b.collected_cents, 10900);
ok('    and the entry is plain RECEIVED', sql(`SELECT status FROM revenue_entries WHERE id = ${lit(tip.data.id)}`) === 'RECEIVED');

console.log('\n== 13. the Saturday case: a spelling difference is not a second customer ==');
const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ PS Driver ' + stamp,
  phone: '(555) 019-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1 } });
const DRV = drv.data && drv.data.driver_id;
const amy = await sale({ package: 'SOPHOMORE', received: '109', payment_method: 'VENMO', occurred_date: day(24),
  driver_id: DRV, customer_name: 'ZZ Ann Smyth' + stamp });
eq('recorded with name, date, Venmo and driver, and no address or phone', amy.data.recorded, true);
eq('   the fields are kept', sql(`SELECT payment_method || '|' || driver_id || '|' || occurred_date FROM revenue_entries WHERE id = ${lit(amy.data.id)}`),
  'VENMO|' + DRV + '|' + day(24));
const amy2 = await sale({ package: 'SOPHOMORE', received: '109', payment_method: 'VENMO', occurred_date: day(25),
  customer_name: 'ZZ Ann Smith' + stamp });
eq('the same sale spelled "Smith" a day later is flagged, not saved', [amy2.status, amy2.data.error && amy2.data.error.code], [409, 'POSSIBLE_DUPLICATE']);
ok('   and the flag names the entry already on file',
  ((amy2.data.error && amy2.data.error.possible_duplicates) || []).some((d) => d.id === amy.data.id), amy2.data);
const other = await sale({ package: 'SOPHOMORE', received: '109', occurred_date: day(24), customer_name: 'ZZ Somebody Else' + stamp });
eq('a clearly different name on the same money is not held up', other.data.recorded, true);

console.log('\n== an order marked COMPLETED with no money is found, and recording it fixes it ==');
const made = await req('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'ps-' + stamp,
  customer_name: 'ZZ PS Done ' + stamp, phone: '(555) 019-1' + stamp.slice(-3), address: '19 Zps Way, Cumming',
  service: 'STACKED', requested_date: day(26), items: [{ package: 'FRESHMAN', quantity: 1 }] } });
const OID = made.data.order_id;
sql(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ${lit(OID)}`);
const listed = (await req('/api/operator/revenue?year=' + YEAR)).data.completed_unrecorded || [];
ok('it is listed as completed with no money recorded', listed.some((c) => c.order_id === OID), listed);
const det = (await req('/api/operator/orders/' + OID)).data;
eq('the order says its delivery is not recorded', det.delivery_record && det.delivery_record.recorded, false);
const tP = await totals();
const pd = await req('/api/operator/past-delivery', { body: { order_id: OID, delivered_on: day(26),
  payment_state: 'PAID', payment_method: 'CASH', received: '40', reason: 'test: completed on the status field' } });
eq('recording the delivery with $40 received on a $39 Freshman works', pd.data.recorded, true);
const tP2 = await totals();
eq('   $39 is revenue', tP2.collected_cents - tP.collected_cents, 3900);
eq('   $1 waits for a decision', tP2.needs_review_cents - tP.needs_review_cents, 100);
const listed2 = (await req('/api/operator/revenue?year=' + YEAR)).data.completed_unrecorded || [];
ok('   and it is no longer listed', !listed2.some((c) => c.order_id === OID));
eq('   and the order now says it is recorded', (await req('/api/operator/orders/' + OID)).data.delivery_record.recorded, true);

console.log('\n== 14. the totals are deterministic ==');
const a = await totals(), b = await totals();
eq('two reads agree', JSON.stringify(a), JSON.stringify(b));
const direct = Number(sql(`SELECT COALESCE(SUM(CASE WHEN received_cents > amount_cents THEN amount_cents ELSE received_cents END),0)
  FROM revenue_entries WHERE data_mode = 'PRODUCTION' AND status != 'VOID' AND substr(occurred_date,1,4) = '${YEAR}'`));
eq('collected equals the ledger rows summed directly', a.collected_cents, direct);

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
