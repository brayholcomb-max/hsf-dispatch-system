/* THE AGREED PRICE WINS AT THE DOOR (price-photo-1, owner Bray 2026-11-09).
 *
 * PRODUCTION, Sat 2026-11-07 (ids and numbers only): order ...333f47f8b59c, CUSTOM 140 pieces, DUMPED, secondary wood,
 * standards rev 8. The owner set the order total to $202 ("Hal Lallingham confirmed $202"); approval froze the stop at
 * $202 (snapshot amount_due_cents 20200, basis ORDER_TOTAL_OVERRIDE). At the door the driver counted 140 and tapped
 * "Customer said stop". The phone then asked for $253.72 (the count's price on the rev-8 secondary curve, dumped), the
 * customer paid it by Venmo (PAYMENT due_cents 25372), and the server repriced the stop to 25372
 * (CORRECTION:driver-custom-count). $51.72 over the agreement.
 *
 *   1  pure: pricing.js agreedCountedCents, the one rule (no agreement, $0, fill, equal, short, over)
 *   2  the production replay: DELIVERED / PAYMENT / COMPLETE exactly as the phone sent them, with the agreed $202
 *      collected: the stop, the order and the ledger say $202; no PAYMENT_MISMATCH; nothing for HSF to look at
 *   3  the old phone's $253.72 is now an overcharge HSF hears about (PAYMENT_MISMATCH vs due 202.00)
 *   4  more pieces than agreed: $202 + what the extra pieces add, both figures on an AGREED_PRICE_EXTRA item (WARN);
 *      a corrected count back to 140 closes it
 *   5  fewer pieces: the agreed price, AGREED_PRICE_SHORT (INFO) with both figures
 *   6  fill my space with an agreed price: the agreed price whatever the count; no agreement: the count, as before
 *   7  the driver's route sends agreed_price live; the phone seed and refreshStopLive carry it
 *   8  the cards, who owns them, the phone and the Operator words
 *
 *   node tests/backend/agreed-price-at-door.test.mjs     (real schema in memory, no server)
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import Pricing from '../../pricing.js';
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestGet as routeCurrent } from '../../functions/api/driver/route/current.js';
import { onRequestPost as eventsPost } from '../../functions/api/driver/events.js';
import { buildCommit } from '../../functions/_lib/day-commit.mjs';
import { agreedPiecesOf, agreedPriceMessage } from '../../functions/_lib/agreed-price.mjs';
import { describeException } from '../../functions/_lib/exception-cards.mjs';
import { stopSeedFromSnapshot, refreshStopLive, agreedPriceSeed } from '../../driver-sync.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* Production's standards rev 8 (active 11/7), read from the export: normal and secondary (MEXICAN) counts. */
const PACKAGES = { FRESHMAN: { label: 'Freshman', count: 20, price: 39, exact: true },
  SOPHOMORE: { label: 'Sophomore', count: 70, price: 109, exact: false },
  JUNIOR: { label: 'Junior', count: 210, price: 295, exact: false } };
const WOOD_COUNTS = { MEXICAN: { FRESHMAN: { count: 20 }, SOPHOMORE: { count: 53 }, JUNIOR: { count: 160 } } };
const MX = Pricing.packagesForWood(PACKAGES, WOOD_COUNTS, 'MEXICAN');
const dumped = (n) => Pricing.serviceTotalCents(Pricing.customTotalCents(n, MX), 'DUMPED', false);

console.log('\n== 1. the rule (pricing.js agreedCountedCents) ==');
{
  eq('production\'s own number: 140 secondary pieces, dumped, is $253.72 by the count', dumped(140), 25372);
  const r = (a, p, n) => Pricing.agreedCountedCents(a, p, n, dumped);
  eq('no agreed price: the count prices itself', [r(null, 140, 140).cents, r(null, 140, 140).basis], [25372, 'COUNT']);
  eq('  a blank agreement is no agreement', r('', 140, 140).basis, 'COUNT');
  eq('LAMBETH: $202 agreed for 140, 140 delivered -> $202', [r(20200, 140, 140).cents, r(20200, 140, 140).basis], [20200, 'AGREED']);
  const short = r(20200, 140, 120);
  eq('fewer than agreed: the agreed price, the shortfall said', [short.cents, short.basis, short.short_pieces, short.count_cents], [20200, 'AGREED', 20, dumped(120)]);
  const over = r(20200, 140, 160);
  eq('more than agreed: $202 + what 20 more pieces add on the same curve',
    [over.cents, over.basis, over.extra_pieces, over.extra_cents], [20200 + dumped(160) - dumped(140), 'AGREED_PLUS_EXTRA', 20, dumped(160) - dumped(140)]);
  eq('  and the count alone stays beside it', over.count_cents, dumped(160));
  eq('agreed $0 (a make-good, a $0 split trip): $0, nothing ever added', [r(0, 140, 400).cents, r(0, 140, 400).basis], [0, 'AGREED']);
  eq('agreed, pieces unknown (fill my space): the agreed price whatever the count', [r(20200, null, 400).cents, r(20200, 0, 400).cents], [20200, 20200]);
  ok('integer cents only', [r(20200, 140, 161), r(20199, 140, 141)].every((x) => Number.isInteger(x.cents) && Number.isInteger(x.extra_cents)));
  eq('agreedPiecesOf: the order\'s custom pieces, null for fill my space or no agreement',
    [agreedPiecesOf({ amount_override_cents: 20200, custom_pieces: 140 }), agreedPiecesOf({ amount_override_cents: 20200, custom_pieces: 140, fill_mode: 'FILL_SPACE' }),
      agreedPiecesOf({ amount_override_cents: null, custom_pieces: 140 }), agreedPiecesOf({ amount_override_cents: 0, custom_pieces: null })],
    [140, null, null, null]);
}

/* ---------- a world: the rev-8 standards, one driver with a paired phone ---------- */
const { raw, db } = freshDb();
const DAY = addDays(businessToday(), 2);
const ts = new Date(Date.now() - 86400000).toISOString();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin' };
raw.prepare(`UPDATE standards_revisions SET active = 0`).run();
ins(raw, 'standards_revisions', { id: 'std_ap8', rev: 8, active: 1, created_at: ts, created_by: 'test', note: 'production rev 8 (11/7)',
  packages_json: JSON.stringify(PACKAGES), wood_counts_json: JSON.stringify(WOOD_COUNTS), dump_discount_bp: 250, driver_hourly_cents: 1600 });
ins(raw, 'drivers', { id: 'drv_ap', display_name: 'ZZ Bowman Ashby', active: 1, training_status: 'READY', driver_tier: 1,
  role: 'DRIVER', created_at: ts, updated_at: ts });
ins(raw, 'trucks', { id: 'trk_ap', driver_id: 'drv_ap', capacity_evidence: 'ESTIMATED', capacity_juniors: 6,
  evidence_note: 'Test fixture capacity. Not a real measurement.', active: 1, created_at: ts, updated_at: ts });
const TOKEN = 'tok_ap_' + Math.random().toString(36).slice(2);
ins(raw, 'driver_devices', { id: 'dev_ap', driver_id: 'drv_ap', device_token_hash: createHash('sha256').update(TOKEN).digest('hex'),
  active: 1, created_at: ts });

let seq = 0;
const order = (extra = {}) => {
  const n = ++seq;
  const id = 'ord_ap_' + n;
  const pieces = extra.custom_pieces === undefined ? 140 : extra.custom_pieces;
  ins(raw, 'orders', { id, customer_name: 'ZZ Sarah Lallingham ' + n, phone: '(555) 010-01' + String(n).padStart(2, '0'),
    address: n + ' Zzcampground Way, Cumming, GA 30040', canonical_key: 'ck_ap_' + n, package: 'CUSTOM', service: 'DUMPED',
    custom_pieces: pieces, wood_type: 'MEXICAN', order_status: 'NEW', amount_due_cents: 0, planned_date: DAY, requested_date: DAY,
    amount_override_cents: 20200, amount_override_reason: 'ZZ confirmed $202 by text', created_at: ts, updated_at: ts, ...extra });
  ins(raw, 'order_items', { id: 'oi_ap_' + n, order_id: id, package: 'CUSTOM', quantity: 1, custom_pieces: pieces, seq: 1,
    created_at: ts, updated_at: ts });
  return id;
};
const orders = { lambeth: order(), oldPhone: order(), over: order(), short: order(),
  fill: order({ fill_mode: 'FILL_SPACE' }), none: order({ amount_override_cents: null, amount_override_reason: null }) };
{
  const res = await buildCommit(db, { date: DAY, actorId: 'test',
    assignments: [{ driver_id: 'drv_ap', stops: Object.values(orders).map((order_id) => ({ order_id })) }] });
  await db.batch(res.statements);
  raw.prepare(`UPDATE routes SET status = 'APPROVED', approved_at = ?, version = 1 WHERE route_date = ?`).run(ts, DAY);
}
const stopOf = (o) => raw.prepare(`SELECT * FROM route_stops WHERE order_id = ?`).get(o);
const orderOf = (o) => raw.prepare(`SELECT * FROM orders WHERE id = ?`).get(o);
const open = (o, type) => raw.prepare(`SELECT severity, message FROM exceptions WHERE route_stop_id = ? AND type = ? AND resolved = 0`).all(stopOf(o).id, type);
const ledger = (o) => raw.prepare(`SELECT amount_cents FROM revenue_entries WHERE route_stop_id = ? AND status <> 'VOID'`).all(stopOf(o).id).map((r) => r.amount_cents);
let evn = 0;
const post = async (o, event_type, payload) => {
  const request = new Request('https://hsf.test/api/driver/events', { method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ event_id: 'ev_ap_' + (++evn), route_stop_id: stopOf(o).id, event_type, payload,
      client_created_at: new Date().toISOString() }) });
  const res = await eventsPost({ request, env, params: {}, waitUntil: () => {} });
  return res.json();
};
/* The phone's three payloads at the door, as production received them on 11/7. */
const DOOR = (pieces) => ({ pkg: 'Custom order', service: 'DUMPED', at_door_dump: false, custom_pieces: pieces, wood_type: 'MEXICAN',
  wood_said: 'DOOR', count_basis: 'CUSTOMER_SAID_STOP' });
const deliver = async (o, pieces, collectedCents) => {
  const a = await post(o, 'DELIVERED', { pieces, ...DOOR(pieces), at: new Date().toISOString() });
  const b = await post(o, 'PAYMENT', { method: 'VENMO', verified_amount_cents: collectedCents, tip_cents: 0, due_cents: collectedCents,
    custom_pieces: pieces, service: 'DUMPED', at_door_dump: false, wood_type: 'MEXICAN' });
  const c = await post(o, 'COMPLETE', { pieces, ...DOOR(pieces), issue: 'NONE', photo_sent: true });
  return [a, b, c];
};

console.log('\n== 2. the production replay: $202 agreed for 140, 140 counted ==');
{
  const s = stopOf(orders.lambeth);
  const snap = JSON.parse(s.operational_snapshot_json);
  eq('(setup) approval froze the agreed $202, as production did', [s.finalized_amount_cents, snap.amount_due_cents, snap.amount_due_basis],
    [20200, 20200, 'ORDER_TOTAL_OVERRIDE']);
  const r = await deliver(orders.lambeth, 140, 20200);
  ok('DELIVERED, PAYMENT and COMPLETE are accepted', r.every((x) => x.ok !== false && !(x.results || []).some((y) => y.ok === false)), r);
  const after = stopOf(orders.lambeth);
  eq('THE STOP STAYS AT THE AGREED $202 (production repriced it to 25372)', after.finalized_amount_cents, 20200);
  eq('  the ledger books $202', ledger(orders.lambeth), [20200]);
  eq('  the order keeps the agreement', orderOf(orders.lambeth).amount_override_cents, 20200);
  eq('  the order\'s wood figure is still what the count is worth (information, not the charge)', orderOf(orders.lambeth).amount_due_cents, 25372);
  eq('  no PAYMENT_MISMATCH for collecting $202', open(orders.lambeth, 'PAYMENT_MISMATCH').length, 0);
  eq('  and nothing for HSF to look at: the count matches the agreement',
    [open(orders.lambeth, 'AGREED_PRICE_EXTRA').length, open(orders.lambeth, 'AGREED_PRICE_SHORT').length], [0, 0]);
}

console.log('\n== 3. the old phone\'s $253.72 is an overcharge HSF now hears about ==');
{
  await deliver(orders.oldPhone, 140, 25372);
  const m = open(orders.oldPhone, 'PAYMENT_MISMATCH');
  eq('collecting the count\'s price against a $202 agreement opens PAYMENT_MISMATCH', m.length, 1);
  ok('  "Collected 253.72 vs due 202.00"', m[0] && /Collected 253\.72 vs due 202\.00/.test(m[0].message), m);
  eq('  the stop says what was owed: $202', stopOf(orders.oldPhone).finalized_amount_cents, 20200);
}

console.log('\n== 4. more pieces than agreed: $202 + the extra pieces, HSF told with both figures ==');
{
  const extra = dumped(160) - dumped(140);
  const due = 20200 + extra;
  await deliver(orders.over, 160, due);
  eq('the stop is $202 + what 20 more pieces add', stopOf(orders.over).finalized_amount_cents, due);
  eq('  the ledger agrees', ledger(orders.over), [due]);
  eq('  collecting exactly that is no mismatch', open(orders.over, 'PAYMENT_MISMATCH').length, 0);
  const x = open(orders.over, 'AGREED_PRICE_EXTRA');
  eq('  one AGREED_PRICE_EXTRA item, WARN', x.map((e) => e.severity), ['WARN']);
  ok('  its sentence carries the agreement, the count, the extra and the count-alone figure',
    x[0] && x[0].message.includes('Agreed $202.00 for 140 pieces; 160 delivered') &&
      x[0].message.includes('The 20 extra pieces added $' + (extra / 100).toFixed(2)) &&
      x[0].message.includes('collected $' + (due / 100).toFixed(2)) &&
      x[0].message.includes('the count alone would be $' + (dumped(160) / 100).toFixed(2)), x);
  /* A corrected count (the driver recounts at 140) closes it in the same batch as the repricing. */
  const c = await post(orders.over, 'CORRECTION', { custom_pieces: 140, service: 'DUMPED', at_door_dump: false, wood_type: 'MEXICAN',
    message: 'recount' });
  ok('a CORRECTION back to 140 is accepted', c && c.ok !== false, c);
  eq('  the item is closed and the stop is back at $202', [open(orders.over, 'AGREED_PRICE_EXTRA').length, stopOf(orders.over).finalized_amount_cents], [0, 20200]);
}

console.log('\n== 5. fewer pieces: the agreed price, HSF told ==');
{
  await deliver(orders.short, 120, 20200);
  eq('the stop is the agreed $202', stopOf(orders.short).finalized_amount_cents, 20200);
  eq('  no mismatch', open(orders.short, 'PAYMENT_MISMATCH').length, 0);
  const x = open(orders.short, 'AGREED_PRICE_SHORT');
  eq('  one AGREED_PRICE_SHORT item, INFO', x.map((e) => e.severity), ['INFO']);
  ok('  "only 120 delivered", and both figures', x[0] && /Agreed \$202\.00 for 140 pieces; only 120 delivered/.test(x[0].message) &&
    x[0].message.includes('the count alone would be $' + (dumped(120) / 100).toFixed(2)), x);
}

console.log('\n== 6. fill my space with an agreed price; and no agreement at all ==');
{
  await deliver(orders.fill, 230, 20200);
  eq('fill my space, 230 counted against a 140 planning estimate: the agreed $202', stopOf(orders.fill).finalized_amount_cents, 20200);
  eq('  nothing to flag: an agreed fill covers the space', [open(orders.fill, 'AGREED_PRICE_EXTRA').length, open(orders.fill, 'AGREED_PRICE_SHORT').length], [0, 0]);
  await deliver(orders.none, 140, 25372);
  eq('no agreed price: the count prices it, exactly as before (25372)', stopOf(orders.none).finalized_amount_cents, 25372);
  eq('  and no mismatch for collecting it', open(orders.none, 'PAYMENT_MISMATCH').length, 0);
}

console.log('\n== 7. the driver\'s route carries the agreement, live; the phone keeps it ==');
{
  /* A fresh day so every stop is still to do (section 2-6 finished the first day's). */
  const DAY2 = addDays(DAY, 1);
  const a = order({ planned_date: DAY2, requested_date: DAY2 });
  const f = order({ planned_date: DAY2, requested_date: DAY2, fill_mode: 'FILL_SPACE' });
  const z = order({ planned_date: DAY2, requested_date: DAY2, amount_override_cents: null, amount_override_reason: null });
  raw.prepare(`UPDATE routes SET status = 'COMPLETED' WHERE route_date = ?`).run(DAY);
  raw.prepare(`UPDATE route_stops SET status = 'COMPLETE' WHERE route_id IN (SELECT id FROM routes WHERE route_date = ?)`).run(DAY);
  const res = await buildCommit(db, { date: DAY2, actorId: 'test', assignments: [{ driver_id: 'drv_ap', stops: [a, f, z].map((order_id) => ({ order_id })) }] });
  await db.batch(res.statements);
  raw.prepare(`UPDATE routes SET status = 'APPROVED', approved_at = ?, version = 1 WHERE route_date = ?`).run(ts, DAY2);
  const get = async () => {
    const request = new Request('https://hsf.test/api/driver/route/current', { headers: { Authorization: 'Bearer ' + TOKEN } });
    const r = await routeCurrent({ request, env, params: {}, waitUntil: () => {} });
    return r.json();
  };
  let data = await get();
  const row = (id) => (data.stops || []).find((x) => x.order_id === id && !x.detail_withheld);
  const rowAny = (id) => (data.stops || []).find((x) => x.order_id === id);
  ok('the route downloads with the three stops', [a, f, z].every((id) => rowAny(id)), (data.stops || []).map((x) => x.order_id));
  const cur = (data.stops || []).find((x) => !x.detail_withheld);
  ok('the current stop carries agreed_price', cur && 'agreed_price' in cur, cur && Object.keys(cur));
  if (row(a)) eq('  $202 for 140 pieces', row(a).agreed_price, { cents: 20200, pieces: 140 });
  /* Read live: the owner changes the agreement after the route was sent. */
  raw.prepare(`UPDATE orders SET amount_override_cents = 21500 WHERE id IN (?, ?)`).run(a, f);
  raw.prepare(`UPDATE route_stops SET status = 'PENDING'`).run();
  data = await get();
  const all = (data.stops || []).filter((x) => !x.detail_withheld);
  for (const x of all) {
    if (x.order_id === a) eq('  an agreement changed after sending reaches the phone', x.agreed_price, { cents: 21500, pieces: 140 });
    if (x.order_id === f) eq('  fill my space: the price, no pieces', x.agreed_price, { cents: 21500, pieces: null });
    if (x.order_id === z) eq('  no agreement: null', x.agreed_price, null);
  }
  eq('the phone seed keeps it', stopSeedFromSnapshot({ stop_id: 's1', order_id: a, snapshot: {}, agreed_price: { cents: 20200, pieces: 140 } }).agreedPrice,
    { cents: 20200, pieces: 140 });
  eq('agreedPriceSeed refuses nonsense', [agreedPriceSeed({ agreed_price: { cents: -5, pieces: 3 } }), agreedPriceSeed({ agreed_price: null }),
    agreedPriceSeed({ agreed_price: { cents: 0, pieces: 'x' } })], [null, null, { cents: 0, pieces: null }]);
  const local = [{ sharedOrderId: a, sharedStopId: 's1', visit: null, agreedPrice: null, flow: { parked: true } }];
  const rr = refreshStopLive(local, { stops: [{ stop_id: 's1', order_id: a, snapshot: {}, agreed_price: { cents: 21500, pieces: 140 } }] });
  eq('refreshStopLive brings a changed agreement to a started stop', [local[0].agreedPrice, rr.changed > 0], [{ cents: 21500, pieces: 140 }, true]);
}

console.log('\n== 8. the cards, who owns them, the phone, the Operator ==');
{
  const card = describeException({ type: 'AGREED_PRICE_EXTRA', severity: 'WARN', customer_name: 'ZZ Sarah Lallingham',
    message: agreedPriceMessage(Pricing.agreedCountedCents(20200, 140, 160, dumped)) }, {});
  ok('the EXTRA card names the problem, says both figures, blocks nothing, opens the delivery',
    /MORE PIECES THAN THE AGREED PRICE/.test(card.title) && /Agreed \$202\.00 for 140 pieces/.test(card.what) && card.blocks === false &&
      card.action === 'order-open' && card.resolved_now === false, card);
  const shortCard = describeException({ type: 'AGREED_PRICE_SHORT', severity: 'INFO', customer_name: 'ZZ Sarah Lallingham', message: 'x' }, {});
  eq('the SHORT card is INFO', shortCard.severity, 'INFO');
  const own = readFileSync(join(ROOT, 'functions/_lib/task-ownership.mjs'), 'utf8');
  ok('both are Bray\'s money decisions', /PROBLEM_AGREED_PRICE_EXTRA: AREAS\.FINANCIAL_BACK_OFFICE/.test(own) && /PROBLEM_AGREED_PRICE_SHORT: AREAS\.FINANCIAL_BACK_OFFICE/.test(own));
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('the phone prices a final count through the same rule (stopAgreedAtCount -> Pricing.agreedCountedCents)',
    /function stopAgreedAtCount\(s\)[\s\S]{0,300}Pricing\.agreedCountedCents/.test(app) &&
      /customCountFinal\(s\)\) \{\s*if \(s\.complimentary\) return 0;\s*var agreed = stopAgreedAtCount\(s\);/.test(app));
  ok('  and says both figures under the total (data-pay-agreed)', /data-pay-agreed="' \+ a\.basis/.test(app));
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  ok('the Operator\'s NOW banner has words for both', /AGREED_PRICE_EXTRA: function/.test(op) && /AGREED_PRICE_SHORT: function/.test(op));
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
