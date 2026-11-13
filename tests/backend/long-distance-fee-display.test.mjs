/* PL-3 (dp1-preflight-fixes) — THE PRE-PRICE LONG-DISTANCE AMOUNT READS AS THE FEE, NEVER AS A TOTAL.
 *
 * THE DEFECT. Before an order has a price, the only dollar figure on a long-distance card was the
 * suggested fee, printed bare ("Suggested fee $80.00, making the total $80.00" when the wood had no
 * price). It read as the whole order. Display only: the fee formula, the amount, the 45-minute
 * eligibility and who decides are untouched, and a total is shown only when it is known.
 *
 * THE MATRIX, held here at the presentation helper and through the API every surface reads:
 *
 *   price known   + fee known      LONG-DISTANCE FEE: $35.00 (suggested, not agreed yet)
 *                                  Order total with the fee: $330.00
 *   price unknown + fee known      the same fee line, and "the order price is not set yet, so
 *                                  there is no order total"; no total anywhere, not in the text
 *                                  for the customer either
 *   fee undecided (too far)        LONG-DISTANCE FEE: not decided, and no amount
 *   fee waived                     LONG-DISTANCE FEE: waived
 *   local order                    no fee line at all, no card
 *
 *   node tests/backend/long-distance-fee-display.test.mjs   (the API half needs a dev server)
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { feePresentation, feeSentence, feeAmountWords, orderPriceKnown, distanceQuote }
  from '../../functions/_lib/long-distance.mjs';
import { distanceSummary } from '../../functions/_lib/distance-on-arrival.mjs';
import { preflightFrom } from '../../functions/_lib/saturday-preflight.mjs';
import { emptyDays } from '../fixture-day.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const noDash = (s) => !/—/.test(String(s || ''));

console.log('\n== the presentation, case by case ==');
{
  const known = feePresentation({ state: 'AWAITING_DISTANCE_FEE_APPROVAL', feeCents: 3500, subtotalCents: 29500, priceKnown: true });
  eq('price known + fee known: the fee line', known.fee_line, 'LONG-DISTANCE FEE: $35.00 (suggested, not agreed yet)');
  eq('  and the known total', known.total_line, 'Order total with the fee: $330.00');

  const unknown = feePresentation({ state: 'AWAITING_DISTANCE_FEE_APPROVAL', feeCents: 8000, subtotalCents: 0, priceKnown: false });
  eq('price unknown + fee known: the fee line', unknown.fee_line, 'LONG-DISTANCE FEE: $80.00 (suggested, not agreed yet)');
  eq('  and NO total, said plainly', unknown.total_line, 'The order price is not set yet, so there is no order total');
  ok('  the only dollar figure is the fee', (feeSentence(unknown).match(/\$\d/g) || []).length === 1, feeSentence(unknown));
  eq('  null subtotal is the same', feePresentation({ state: 'AWAITING_DISTANCE_FEE_APPROVAL', feeCents: 8000,
    subtotalCents: null, priceKnown: false }).total_line, unknown.total_line);

  eq('fee undecided (too far for a formula)', feePresentation({ state: 'MANUAL_QUOTE_REQUIRED', feeCents: null,
    subtotalCents: 29500, priceKnown: true }), { fee_line: 'LONG-DISTANCE FEE: not decided', total_line: null });
  eq('fee undecided (address not routable)', feePresentation({ state: 'NEEDS_REVIEW' }),
    { fee_line: 'LONG-DISTANCE FEE: not decided', total_line: null });
  eq('fee waived', feePresentation({ state: 'FEE_WAIVED', feeCents: 0, subtotalCents: 29500, priceKnown: true }),
    { fee_line: 'LONG-DISTANCE FEE: waived', total_line: null });
  eq('fee agreed', feePresentation({ state: 'FEE_ACCEPTED', feeCents: 3500, subtotalCents: 29500, priceKnown: true }).fee_line,
    'LONG-DISTANCE FEE: $35.00 (agreed)');
  for (const s of ['LOCAL', 'UNCHECKED', null]) {
    eq('local / unmeasured (' + s + '): no fee line', feePresentation({ state: s, feeCents: 0 }), { fee_line: null, total_line: null });
  }
  eq('  and no sentence', feeSentence(feePresentation({ state: 'LOCAL' })), null);
  ok('no em dash in any of it', [known, unknown].every((p) => noDash(p.fee_line) && noDash(p.total_line)));

  eq('price known: an override is a price, even $0', orderPriceKnown({ subtotalCents: 0, overrideCents: 0 }), true);
  eq('price known: $0 due with no override is not', orderPriceKnown({ subtotalCents: 0, overrideCents: null }), false);
  eq('price known: no subtotal is not', orderPriceKnown({ subtotalCents: null }), false);
  eq('price known: a real subtotal is', orderPriceKnown({ subtotalCents: 29500 }), true);
  eq('the amount words keep cents like every other HSF figure', feeAmountWords(8000), '$80.00');
}

console.log('\n== display only: the fee itself is exactly what it was ==');
{
  const q = distanceQuote({ minutes: 60, miles: 45, subtotalCents: 29500 });
  eq('60 min / 45 mi is $30.00 under the delivery fee policy', q.surcharge_display, '$30.00');
  eq('  with the same total arithmetic', q.total_display, '$325.00');
  eq('45 minutes is still local', distanceQuote({ minutes: 45, miles: 30 }).state, 'LOCAL');
  eq('46 minutes still asks', distanceQuote({ minutes: 46, miles: 30 }).state, 'AWAITING_DISTANCE_FEE_APPROVAL');
  ok('the working names the recommended fee', /Recommended fee \$30\.00/.test(q.why), q.why);
  ok('  with no em dash', noDash(q.why));
}

console.log('\n== the new-order and preflight sentences ==');
{
  const s = distanceSummary({ state: 'AWAITING_DISTANCE_FEE_APPROVAL', minutes: 58, surcharge_cents: 8000 });
  ok('new order: the fee is labelled', /LONG-DISTANCE FEE: \$80\.00 \(suggested, not agreed yet\)/.test(s.says), s.says);
  ok('  and no total is claimed', !/total/i.test(s.says), s.says);
  eq('a local order says nothing', distanceSummary({ state: 'LOCAL', minutes: 12 }).says, null);
  const pf = preflightFrom({ date: '2031-05-17', orders: 1, sales: 1, availableDrivers: 1,
    plan: { assignments: [{ driver_id: 'd1', driver_name: 'ZZ Arlo', starts_at_barn: '8:00 AM', finishes: '11:00 AM',
      paid_minutes: 180, loads: 1, reloads: 0 }] }, routes: 0, approvedRoutes: 0,
    distance: { to_price: [{ order_id: 'o1', customer_name: 'ZZ Farley', state: 'AWAITING_DISTANCE_FEE_APPROVAL',
      road_minutes: 58, proposed_fee_cents: 8000 }], not_measured: [] } });
  ok('the Saturday card labels it the same way', /LONG-DISTANCE FEE: \$80\.00 \(suggested, not agreed yet\)/.test(pf.detail), pf.detail);
  ok('  and claims no total', !/total/i.test(pf.detail) && noDash(pf.detail), pf.detail);
}

/* ------------------------------------------------------------------ the API every screen reads */
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const req = async (path, { method, body, headers } = {}) => {
  const res = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OP, ...(headers || {}) },
    body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await req('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\n   (no dev server — the API half of this suite needs one)');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 7231, count: 1 });
const stamp = String(Date.now()).slice(-6);
const road = (m, mi) => ({ 'X-HSF-Test-Road-Minutes': String(m), 'X-HSF-Test-Road-Miles': String(mi) });
const mk = async (label, items, minutes, miles) => {
  const r = await req('/api/operator/orders', { headers: minutes ? road(minutes, miles) : {}, body: {
    source_type: 'MANUAL', submission_id: 'ldfee-' + label + stamp, customer_name: 'ZZ ' + stamp + ' Feeshow' + label,
    phone: '(555) 019-' + String(Math.floor(Math.random() * 9000) + 1000),
    address: '7 Invented Feeshow Ridge ' + label + stamp + ', Dawsonville', service: 'STACKED',
    requested_date: DAY, items } });
  return r.data || {};
};
const rows = async () => ((await req('/api/operator/distance')).data || {}).orders || [];
const rowFor = async (id) => (await rows()).find((r) => r.order_id === id) || null;
const cardFor = async (id) => (((await req('/api/operator/today')).data || {}).obligations || [])
  .find((o) => o.type === 'LONG_DISTANCE_PRICE_REQUIRED' && o.entity_id === id && !o.completed_at) || null;

console.log('\n== price known + fee known (a Junior, 60 minutes) ==');
const known = await mk('Known', [{ package: 'JUNIOR', quantity: 1 }], 60, 45);
{
  ok('new order: the toast says the fee as the fee', /LONG-DISTANCE FEE: \$30\.00 \(suggested/.test(known.distance && known.distance.says), known.distance);
  const r = await rowFor(known.order_id);
  eq('the sheet: fee line', r && r.fee_line, 'LONG-DISTANCE FEE: $30.00 (suggested, not agreed yet)');
  eq('the sheet: total line', r && r.total_line, 'Order total with the fee: $325.00');
  eq('  price_known', r && r.price_known, true);
  eq('  the select names the fee', r && r.proposed_fee_words, '$30.00');
  ok('  the customer text is fee only (owner 11/10): the $30 fee, no total', /there is a \$30 long-distance delivery fee\. Does that work for you\?$/.test(String(r && r.customer_message)) && !/total/.test(String(r && r.customer_message)), r && r.customer_message);
  const c = await cardFor(known.order_id);
  ok('the TODAY card: the fee labelled as the fee, with the known total', c && /^Text .* the long-distance fee: \$30 \(total \$325\)$/.test(c.summary) && /60 min one way/.test(c.detail), c);
}

console.log('\n== price unknown + fee known (a custom order with no count, 90 minutes) ==');
const unknown = await mk('Unpriced', [{ package: 'CUSTOM', quantity: 1 }], 90, 70);
{
  const r = await rowFor(unknown.order_id);
  ok('the drive needs a fee decision', r && r.state === 'AWAITING_DISTANCE_FEE_APPROVAL' && r.proposed_fee_cents > 0, r);
  eq('  price_known is false', r && r.price_known, false);
  ok('the sheet: the fee line names the fee', r && /^LONG-DISTANCE FEE: \$\d+\.\d{2} \(suggested, not agreed yet\)$/.test(r.fee_line), r && r.fee_line);
  eq('the sheet: and says there is no total', r && r.total_line, 'The order price is not set yet, so there is no order total');
  eq('  no proposed total is offered', [r && r.proposed_total_cents, r && r.proposed_total_display], [null, null]);
  eq('  and no customer text with an invented total', r && r.customer_message, null);
  eq('  nor a "$0.00 of wood" note about a price nobody has set', r && r.subtotal_note, null);
  const c = await cardFor(unknown.order_id);
  ok('the TODAY card labels the fee', c && /^Text .* the long-distance fee: \$\d+$/.test(c.summary), c);
  ok('  and never says "making the total"', c && !/making the total|\(total/i.test(c.summary + c.detail) && /no order total/.test(c.detail), c && c.detail);
  ok('  its only dollar figure is the fee', c && ((c.summary + c.detail).match(/\$\d/g) || []).length === 1, c && c.detail);
  const m = await req('/api/operator/distance', { headers: road(90, 70), body: { order_id: unknown.order_id } });
  eq('re-measuring answers with the same lines', [m.data && m.data.fee_line && /^LONG-DISTANCE FEE: /.test(m.data.fee_line),
    m.data && m.data.total_line, m.data && m.data.customer_message], [true, 'The order price is not set yet, so there is no order total', null]);
  ok('  and the fee is unchanged by any of this', m.data && m.data.surcharge_cents === r.proposed_fee_cents, [m.data && m.data.surcharge_cents, r && r.proposed_fee_cents]);
}

console.log('\n== over 90 minutes: the figure is shown, a custom quote is allowed ==');
const far = await mk('Toofar', [{ package: 'JUNIOR', quantity: 1 }], 95, 75);
{
  const r = await rowFor(far.order_id);
  eq('the sheet shows the policy fee ($2 x 50 min = $100) and is not auto-rejected',
     [r && r.state, r && r.fee_line, r && r.custom_quote_allowed],
     ['AWAITING_DISTANCE_FEE_APPROVAL', 'LONG-DISTANCE FEE: $100.00 (suggested, not agreed yet)', true]);
  const c = await cardFor(far.order_id);
  ok('the TODAY card says the fee and that a custom quote is allowed', c && /\$100 \(total \$395\)$/.test(c.summary) && /custom quote allowed/.test(c.detail), c);
  ok('  and no em dash in what Lyle reads', c && noDash(c.summary + c.detail), c && c.detail);
}

console.log('\n== fee waived ==');
const waived = await mk('Waived', [{ package: 'JUNIOR', quantity: 1 }], 60, 45);
{
  const w = await req('/api/operator/distance', { body: { order_id: waived.order_id, answer: 'WAIVED', note: 'ZZ on the way anyway' } });
  eq('the fee is waived', w.data && w.data.state, 'FEE_WAIVED');
  eq('the sheet says waived', (await rowFor(waived.order_id) || {}).fee_line, 'LONG-DISTANCE FEE: waived');
  eq('  and the card is gone', await cardFor(waived.order_id), null);
}

console.log('\n== local order: no fee line ==');
const local = await mk('Local', [{ package: 'JUNIOR', quantity: 1 }], 20, 12);
{
  eq('nothing to decide, nothing said', [local.distance && local.distance.needs_decision, local.distance && local.distance.says], [false, null]);
  eq('  not on the long-distance list', await rowFor(local.order_id), null);
  eq('  no card', await cardFor(local.order_id), null);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
