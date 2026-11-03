/* DELIVERY IS INCLUDED THROUGH 45 MINUTES; PAST THAT THE FEE IS THE POLICY'S (delivery-fee-economics-1).
 *
 * Owner rules, 2026-10-08, held here against the real schema in memory (no server):
 *
 *   1. one-way road minutes <= 45 cost $0, for every package and any number of trips
 *   2. past 45: max($20, $2 x (minutes - 45)) to the nearest $5   (50 $20, 55 $20, 60 $30, 70 $50, 80 $70, 90 $90)
 *   3. trips = ceil(order junior-equivalents / trip capacity); fee = base x (1 + 0.75 x (trips - 1)), nearest $5
 *   4. every constant is in ONE policy object, behind requireOperator, and changing it never re-prices
 *      an order that was already measured or accepted
 *   5. the recommendation reads operational facts only: no customer field can influence it
 *
 *   node tests/backend/delivery-fee-policy.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { DEFAULT_POLICY, normalizePolicy, validatePolicyPatch, readPolicy, writePolicy, tripsFor, tripsForLines, orderJe,
  recommendDeliveryFee, estimatedIncrementalCostCents, roundToNearest } from '../../functions/_lib/delivery-fee-policy.mjs';
import { distanceQuote } from '../../functions/_lib/long-distance.mjs';
import { getActiveStandards } from '../../functions/_lib/standards.mjs';
import { quoteOrder, applyDistanceAnswer, offerFor, refreshLegacyProposals } from '../../functions/api/operator/distance.js';
import { onRequestGet as policyGet, onRequestPut as policyPut } from '../../functions/api/operator/delivery-fee-policy.js';
import { customerAmountFor } from '../../functions/_lib/price-truth.mjs';
import { readFileSync } from 'node:fs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const { raw, db } = freshDb();
const std = await getActiveStandards(db);
const fee = (minutes, trips = 1, policy = DEFAULT_POLICY) => recommendDeliveryFee({ minutes, miles: minutes * 0.7, trips, policy }).fee_cents;

console.log('\n== 1. delivery is included through 45 minutes, for every product, however many trips ==');
{
  eq('44 minutes is $0', fee(44), 0);
  eq('45 minutes is $0', fee(45), 0);
  eq('  and says "Delivery included"', recommendDeliveryFee({ minutes: 45, trips: 1 }).included_label, 'Delivery included');
  for (const [pkg, je] of [['FRESHMAN', 20 / 210], ['SOPHOMORE', 1 / 3], ['JUNIOR', 1], ['SENIOR', 3], ['CUSTOM (fill my space)', 275 / 210]]) {
    for (const m of [20, 44, 45]) {
      const trips = tripsFor(je, DEFAULT_POLICY.trip_capacity_je);
      const q = distanceQuote({ minutes: m, miles: 30, subtotalCents: 29500, trips });
      ok(pkg + ' at ' + m + ' min (' + trips + ' trip' + (trips === 1 ? '' : 's') + ') is LOCAL and $0',
        q.state === 'LOCAL' && q.surcharge_cents === 0, q);
    }
  }
  eq('three trips at 45 minutes is still $0', fee(45, 3), 0);
  eq('the customer-facing quote for a Senior at 45 minutes is LOCAL', distanceQuote({ minutes: 45, trips: 3, subtotalCents: 119900 }).state, 'LOCAL');
}

console.log('\n== 2. past 45: max($20, $2 x minutes over), nearest $5 ==');
{
  const table = [[46, 2000], [50, 2000], [51, 2000], [55, 2000], [60, 3000], [65, 4000], [70, 5000], [75, 6000], [80, 7000], [90, 9000]];
  for (const [m, want] of table) eq(m + ' minutes', fee(m), want);
  eq('past 90 there is no maximum', fee(120), 15000);
  eq('rounding: 62.4 minutes rounds to the whole minute first (62 -> $34 -> $35)', fee(62.4), 3500);
  eq('rounding is to the NEAREST $5, half up (63 -> $36 -> $35, 64 -> $38 -> $40)', [fee(63), fee(64)], [3500, 4000]);
  eq('45.4 minutes displays as 45 and is free', fee(45.4), 0);
  eq('45.6 minutes displays as 46 and is charged', fee(45.6), 2000);
  eq('roundToNearest is half-up on cents', [roundToNearest(2250, 500), roundToNearest(2249, 500)], [2500, 2000]);
}

console.log('\n== 3. the constants are configurable: one object ==');
{
  const p = normalizePolicy({ ...DEFAULT_POLICY, per_minute_cents: 300, min_cents: 3000, round_to_cents: 1000 });
  eq('$3 a minute, $30 minimum, nearest $10: 50 minutes', fee(50, 1, p), 3000);
  eq('  60 minutes ($45 rounds half up to $50)', fee(60, 1, p), 5000);
  const free60 = normalizePolicy({ ...DEFAULT_POLICY, free_minutes: 60 });
  eq('a 60-minute free zone makes 60 free and 61 charged', [fee(60, 1, free60), fee(61, 1, free60)], [0, 2000]);
  const lessTrip = normalizePolicy({ ...DEFAULT_POLICY, extra_trip_pct: 50 });
  eq('extra trips at 50%: $40 base, 3 trips = $80', fee(65, 3, lessTrip), 8000);
  eq('a corrupt field falls back to the default, never to zero', normalizePolicy({ per_minute_cents: 'abc', min_cents: -5 }).per_minute_cents, 200);
  eq('the defaults are the owner numbers', [DEFAULT_POLICY.free_minutes, DEFAULT_POLICY.per_minute_cents, DEFAULT_POLICY.min_cents,
    DEFAULT_POLICY.round_to_cents, DEFAULT_POLICY.extra_trip_pct, DEFAULT_POLICY.trip_capacity_je], [45, 200, 2000, 500, 75, 1]);
}

console.log('\n== 4. extra trips: base x (1 + 0.75 x (trips - 1)), nearest $5 ==');
{
  eq('$40 base, 1 trip', fee(65, 1), 4000);
  eq('$40 base, 2 trips', fee(65, 2), 7000);
  eq('$40 base, 3 trips', fee(65, 3), 10000);
  eq('$20 base, 2 trips ($35)', fee(50, 2), 3500);
  eq('$30 base, 2 trips ($52.50 rounds half up to $55)', fee(60, 2), 5500);
  ok('the working shows the trip arithmetic', recommendDeliveryFee({ minutes: 65, trips: 3 }).working.some((w) => /3 trips/.test(w)));
  eq('trips from junior-equivalents: 1.0 -> 1, 1.01 -> 2, 2.0 -> 2, 2.5 -> 3', [tripsFor(1), tripsFor(1.01), tripsFor(2), tripsFor(2.5)], [1, 2, 2, 3]);
  eq('three Sophomores are one load, not two (float dust)', tripsFor(1 / 3 + 1 / 3 + 1 / 3), 1);
  eq('nothing is ever fewer than one trip', [tripsFor(0), tripsFor(null), tripsFor(0.05)], [1, 1, 1]);
  eq('trip capacity is configurable: Senior on a 2-JE truck is 2 trips', tripsFor(3, 2), 2);
}

console.log('\n== 5. the repo\'s package to junior-equivalent rule gives the trips ==');
{
  const je = (lines) => orderJe(lines, std);
  eq('Junior x1 is 1 trip', tripsFor(je([{ package: 'JUNIOR', quantity: 1 }])), 1);
  eq('Junior x2 is 2 trips', tripsFor(je([{ package: 'JUNIOR', quantity: 2 }])), 2);
  eq('Senior is 3.1 Juniors in 3 deliveries: 3 trips (senior-3-1)', tripsForLines([{ package: 'SENIOR', quantity: 1 }], std), 3);
  eq('  a Senior and a Junior are 4 trips', tripsForLines([{ package: 'SENIOR', quantity: 1 }, { package: 'JUNIOR', quantity: 1 }], std), 4);
  eq('Sophomore is one trip', tripsFor(je([{ package: 'SOPHOMORE', quantity: 1 }])), 1);
  eq('Freshman is one trip', tripsFor(je([{ package: 'FRESHMAN', quantity: 1 }])), 1);
  eq('Fill My Space, 275 pieces counted, is 2 trips', tripsFor(je([{ package: 'CUSTOM', quantity: 1, custom_pieces: 275 }])), 2);
  eq('Fill My Space, 150 pieces, is 1 trip', tripsFor(je([{ package: 'CUSTOM', quantity: 1, custom_pieces: 150 }])), 1);
}

console.log('\n== 6. the recommendation reads operational facts ONLY ==');
{
  const reads = [];
  const spy = new Proxy({ minutes: 70, miles: 50, trips: 2, policy: DEFAULT_POLICY }, {
    get(t, k) { reads.push(String(k)); return t[k]; }
  });
  const withSpy = recommendDeliveryFee(spy);
  eq('it read exactly minutes, miles, trips and policy', [...new Set(reads)].sort(), ['miles', 'minutes', 'policy', 'trips']);
  const dirty = recommendDeliveryFee({ minutes: 70, miles: 50, trips: 2, policy: DEFAULT_POLICY,
    customer_name: 'Zz Wealthy', address: '1 Gated Estates Dr, Alpharetta, GA', zip: '30004', phone: '(555) 010-0100',
    income: 900000, race: 'x', age: 40, gender: 'x', neighborhood: 'Premium', order: { amount_due_cents: 999999 } });
  eq('a demographic or customer field changes nothing', dirty.fee_cents, withSpy.fee_cents);
  const strangeReads = [];
  const sneaky = new Proxy({ minutes: 70, miles: 50, trips: 2, policy: DEFAULT_POLICY, customer_name: 'A', zip: '30004' }, {
    get(t, k) { strangeReads.push(String(k)); return t[k]; }, ownKeys() { strangeReads.push('OWNKEYS'); return Reflect.ownKeys({}); }
  });
  recommendDeliveryFee(sneaky);
  ok('  it never enumerated the argument or touched a customer key', !strangeReads.includes('OWNKEYS') && !strangeReads.includes('customer_name') && !strangeReads.includes('zip'), strangeReads);
  const src = readFileSync('functions/_lib/delivery-fee-policy.mjs', 'utf8');
  const fn = src.slice(src.indexOf('export function recommendDeliveryFee'));
  ok('  and the function body does not so much as name a customer attribute',
    !/customer|address|zip|phone|income|race|age\b|gender|neighborhood|demograph|household|order\./i.test(fn.replace(/\/\*[\s\S]*?\*\//g, '').replace(/'[^'\n]*'/g, "''")), null);
  const dq = distanceQuote({ minutes: 70, miles: 50, subtotalCents: 29500, trips: 2, customer_name: 'Zz', zip: '30004' });
  eq('the quote helper ignores them too', dq.surcharge_cents, withSpy.fee_cents);
  eq('the wood\'s price is not an input to the fee (a $95 and a $1,199 order 70 min away pay the same)',
    [distanceQuote({ minutes: 70, subtotalCents: 9500 }).surcharge_cents, distanceQuote({ minutes: 70, subtotalCents: 119900 }).surcharge_cents], [5000, 5000]);
}

console.log('\n== 7. the estimated incremental cost is an Operator estimate: driver time, no mileage ==');
{
  eq('70 min, 1 trip: 2 x 25 min x $16/h = $13.33', estimatedIncrementalCostCents({ minutes: 70, trips: 1 }), 1333);
  eq('  three trips triple it', estimatedIncrementalCostCents({ minutes: 70, trips: 3 }), 4000);
  eq('  nothing at or under the free limit', estimatedIncrementalCostCents({ minutes: 45, trips: 3 }), 0);
  eq('  configurable hourly pay', estimatedIncrementalCostCents({ minutes: 70, trips: 1, policy: { driver_hourly_cents: 3000 } }), 2500);
  const q = distanceQuote({ minutes: 70, miles: 55, subtotalCents: 29500 });
  ok('  stored with the quote under cost_cents, mileage zero', q.cost_cents === 1333 && q.mileage_cents === 0, q);
}

console.log('\n== 8. one config object, behind requireOperator ==');
{
  const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 't' };
  const call = (fn, method, body) => fn({ request: new Request('https://x/api/operator/delivery-fee-policy', {
    method, headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
    env, params: {}, waitUntil: () => {} });
  const denied = await policyGet({ request: new Request('https://x/api/operator/delivery-fee-policy'), env, params: {}, waitUntil: () => {} });
  eq('without sign-in the policy is refused', denied.status, 401);
  const deniedPut = await policyPut({ request: new Request('https://x/', { method: 'PUT', body: '{"per_minute_cents":1}' }), env, params: {}, waitUntil: () => {} });
  eq('  and so is a change', deniedPut.status, 401);
  const g = await (await call(policyGet, 'GET')).json();
  eq('GET returns the defaults on a fresh database', g.policy.per_minute_cents, 200);
  eq('  at policy version 1', g.policy.policy_version, 1);
  const bad = await call(policyPut, 'PUT', { per_minute_cents: -1 });
  eq('a value out of range is refused', bad.status, 400);
  const unknown = await call(policyPut, 'PUT', { surge_multiplier: 3 });
  eq('a setting that does not exist is refused, not stored', unknown.status, 400);
  const put = await (await call(policyPut, 'PUT', { per_minute_cents: 250 })).json();
  eq('PUT changes it and bumps the version', [put.policy.per_minute_cents, put.policy.policy_version, put.changed], [250, 2, true]);
  const same = await (await call(policyPut, 'PUT', { per_minute_cents: 250 })).json();
  eq('  saving the same value again does not bump the version', [same.policy.policy_version, same.changed], [2, false]);
  eq('  and it is stored in operator_settings under one key', raw.prepare(`SELECT COUNT(*) AS n FROM operator_settings WHERE key = 'delivery_fee_policy'`).get().n, 1);
  ok('  with an audit row', raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'DELIVERY_FEE_POLICY_CHANGED'`).get().n === 1);
  await writePolicy(db, { per_minute_cents: 200 }, { actor: 'TEST' });
  eq('  put back for the rest of the suite', (await readPolicy(db)).per_minute_cents, 200);
  ok('validatePolicyPatch names what is wrong', validatePolicyPatch({ free_minutes: 2.5, per_minute_cents: 'x' }).length === 2);
}

console.log('\n== 9. Senior: free to 45; past 45 it is three trips and the package revenue is not duplicated ==');
{
  const ts = new Date().toISOString();
  const mk = (id, items, extra = {}) => {
    ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: 'ZZ Fee ' + id, phone: '(555) 010-0' + String(100 + raw.prepare('SELECT COUNT(*) AS n FROM orders').get().n),
      address: '1 Fixture Rd', package: items[0].package, service: 'STACKED', order_status: 'ACKNOWLEDGED',
      requested_date: '2031-04-05', planned_date: '2031-04-05', amount_due_cents: extra.due || 29500, data_mode: 'PRODUCTION',
      created_at: ts, updated_at: ts, ...extra.row });
    items.forEach((it, i) => ins(raw, 'order_items', { id: id + '_i' + i, order_id: id, package: it.package, quantity: it.quantity || 1,
      custom_pieces: it.custom_pieces || null, seq: i + 1, created_at: ts }));
    return raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  };
  const senior = mk('ord_sen', [{ package: 'SENIOR' }], { due: 119900 });
  const free = await quoteOrder({}, db, senior, { statedRoad: { minutes: 44, miles: 30 } });
  eq('a Senior 44 minutes away is LOCAL and $0', [free.quote.state, free.quote.surcharge_cents], ['LOCAL', 0]);
  const far = await quoteOrder({}, db, senior, { statedRoad: { minutes: 65, miles: 48 } });
  eq('a Senior 65 minutes away is 3 trips', far.quote.expected_trips, 3);
  eq('  the fee is $40 x 2.5 = $100', far.quote.surcharge_cents, 10000);
  const row = raw.prepare(`SELECT * FROM order_distance_quotes WHERE order_id = 'ord_sen' ORDER BY quote_version DESC LIMIT 1`).get();
  eq('  stored with its trips, junior-equivalents and the policy it was made under',
    [row.expected_trips, row.order_je, row.policy_version, row.proposed_fee_cents], [3, 3.1, (await readPolicy(db)).policy_version, 10000]);
  ok('  the policy snapshot is on the quote', JSON.parse(row.policy_json).per_minute_cents === 200);
  const o0 = raw.prepare('SELECT amount_due_cents FROM orders WHERE id = ?').get('ord_sen');
  const dq = row;
  const applied = await applyDistanceAnswer(db, { order: senior, current: dq, answer: 'ACCEPTED', fee: dq.proposed_fee_cents, note: null, actor: { identity: 'TEST' } });
  const after = raw.prepare('SELECT * FROM orders WHERE id = ?').get('ord_sen');
  eq('accepting stores the fee beside the wood, not in it', [after.amount_due_cents, after.distance_fee_cents], [119900, 10000]);
  eq('  the customer owes the Senior once plus the fee once', customerAmountFor(after).customer_amount_cents, 129900);
  eq('  the product revenue is the one package, $1,199', customerAmountFor(after).product_cents, 119900);
  ok('  nothing multiplied the package', o0.amount_due_cents === 119900 && applied.fee_cents === 10000, applied);
  const again = await applyDistanceAnswer(db, { order: senior, current: dq, answer: 'ACCEPTED', fee: dq.proposed_fee_cents, note: null, actor: { identity: 'TEST' } });
  ok('  a second accept applies nothing', again.already_answered === true, again);
  eq('  the order total is unchanged by it', customerAmountFor(raw.prepare('SELECT * FROM orders WHERE id = ?').get('ord_sen')).customer_amount_cents, 129900);

  /* Fill My Space by count, a Freshman and a Sophomore */
  const fms = mk('ord_fms', [{ package: 'CUSTOM', custom_pieces: 275 }], { row: { fill_mode: 'FILL_SPACE' } });
  eq('Fill My Space (275 pieces) 60 minutes away is 2 trips, $30 x 1.75 -> $55',
    [(await quoteOrder({}, db, fms, { statedRoad: { minutes: 60, miles: 40 } })).quote.expected_trips,
     raw.prepare(`SELECT proposed_fee_cents AS f FROM order_distance_quotes WHERE order_id = 'ord_fms'`).get().f], [2, 5500]);
  const soph = mk('ord_soph', [{ package: 'SOPHOMORE' }]);
  eq('a Sophomore 60 minutes away is 1 trip, $30', (await quoteOrder({}, db, soph, { statedRoad: { minutes: 60, miles: 40 } })).quote.surcharge_cents, 3000);
}

console.log('\n== 10. changing the policy never re-prices an order already measured ==');
{
  const ts = new Date().toISOString();
  ins(raw, 'orders', { id: 'ord_snap', canonical_key: 'k_snap', customer_name: 'ZZ Snap', phone: '(555) 010-0190', address: '2 Fixture Rd',
    package: 'JUNIOR', service: 'STACKED', order_status: 'ACKNOWLEDGED', requested_date: '2031-04-05', planned_date: '2031-04-05',
    amount_due_cents: 29500, data_mode: 'PRODUCTION', created_at: ts, updated_at: ts });
  ins(raw, 'order_items', { id: 'ord_snap_i', order_id: 'ord_snap', package: 'JUNIOR', quantity: 1, seq: 1, created_at: ts });
  const order = raw.prepare('SELECT * FROM orders WHERE id = ?').get('ord_snap');
  await quoteOrder({}, db, order, { statedRoad: { minutes: 70, miles: 50 } });
  eq('measured under the defaults: $50', raw.prepare(`SELECT proposed_fee_cents AS f FROM order_distance_quotes WHERE order_id = 'ord_snap'`).get().f, 5000);
  await writePolicy(db, { per_minute_cents: 400, min_cents: 5000 }, { actor: 'TEST' });
  const dq = raw.prepare(`SELECT * FROM order_distance_quotes WHERE order_id = 'ord_snap'`).get();
  const offer = await offerFor(db, order, dq);
  eq('the policy now says $100 for 70 minutes', fee(70, 1, await readPolicy(db)), 10000);
  eq('  the measured order still offers $50 (its own snapshot)', offer.rec.fee_cents, 5000);
  await refreshLegacyProposals(db);
  eq('  and the legacy refresh does not touch a quote that has a snapshot', raw.prepare(`SELECT proposed_fee_cents AS f FROM order_distance_quotes WHERE order_id = 'ord_snap'`).get().f, 5000);
  /* A pre-policy proposal (no snapshot) that nobody was told is brought under the policy in force, once. */
  raw.prepare(`UPDATE order_distance_quotes SET policy_json = NULL, policy_version = NULL, expected_trips = NULL, proposed_fee_cents = 3500 WHERE order_id = 'ord_snap'`).run();
  const n = await refreshLegacyProposals(db);
  eq('a pre-policy, never-sent proposal is rewritten under the policy in force', [n, raw.prepare(`SELECT proposed_fee_cents AS f FROM order_distance_quotes WHERE order_id = 'ord_snap'`).get().f], [1, 10000]);
  await writePolicy(db, { per_minute_cents: 200, min_cents: 2000 }, { actor: 'TEST' });
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
