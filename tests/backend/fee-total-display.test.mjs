/* THE TRIP CHARGE IS IN THE TOTAL (fee-total-display-1, Lyle 2026-10-22).
 *
 * THE DEFECT. Brandi S. W.: Sophomore $109 + an accepted $25 long-distance fee. The money path already owed $134
 * (price-truth.mjs), but the Operator's order sheet header, the ORDERS row and the plan's route view printed $109.
 * Lyle: "the app is still not showing the trip charge in the total and I think this could be a problem when
 * collecting the money."
 *
 * HELD HERE:
 *   customerTotalView     accepted -> $134.00 + "$109 Sophomore + $25 long-distance fee"; pending -> $109.00 +
 *                         "+ $25 fee if they say yes"; waived / local / make-good -> no line; a frozen stop splits
 *   routeView             a draft adds the accepted fee once; a sent (frozen) stop is never added to twice
 *   the API               order GET, ORDERS list, price preview with order_id and plan route_view all say 13400
 *                         (accepted) and 10900 with the pending note (not yet accepted)
 *
 *   node tests/backend/fee-total-display.test.mjs   (the API half needs a dev server)
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { customerTotalView, shortMoney } from '../../functions/_lib/price-truth.mjs';
import { woodLabel } from '../../functions/_lib/customer-total.mjs';
import { routeView } from '../../functions/_lib/route-view.mjs';
import { emptyDays } from '../fixture-day.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

console.log('\n== the view of one order, case by case ==');
{
  const accepted = { amount_due_cents: 10900, distance_state: 'FEE_ACCEPTED', distance_fee_cents: 2500 };
  const v = customerTotalView(accepted, { label: 'Sophomore' });
  eq('accepted: the customer total is wood + fee', [v.customer_amount_cents, v.customer_amount_display, v.product_cents, v.surcharge_cents],
    [13400, '134.00', 10900, 2500]);
  eq('  with the line that says what it is made of', v.fee_line, '$109 Sophomore + $25 long-distance fee');
  eq('  and the state', v.fee_state, 'ACCEPTED');

  const pending = { amount_due_cents: 10900, distance_state: 'AWAITING_DISTANCE_FEE_APPROVAL', distance_fee_cents: 2500 };
  const p = customerTotalView(pending, { label: 'Sophomore', pendingFeeCents: 2500 });
  eq('pending: the wood only, never the proposal (even with an old figure in the column)', [p.customer_amount_cents, p.surcharge_cents], [10900, 0]);
  eq('  and the line says what happens if they say yes', [p.fee_line, p.fee_state, p.pending_fee_cents],
    ['+ $25 fee if they say yes', 'PENDING', 2500]);
  eq('pending with no figure known says so, with no number', customerTotalView({ ...pending, distance_state: 'MANUAL_QUOTE_REQUIRED' }).fee_line,
    'Long-distance fee not decided yet');

  eq('waived: no line, the wood', [customerTotalView({ amount_due_cents: 10900, distance_state: 'FEE_WAIVED', distance_fee_cents: 0 }).fee_line,
    customerTotalView({ amount_due_cents: 10900, distance_state: 'FEE_WAIVED' }).customer_amount_cents], [null, 10900]);
  eq('local: no line', customerTotalView({ amount_due_cents: 29500, distance_state: 'LOCAL' }).fee_line, null);
  eq('a make-good: $0 and no line, fee or not', [customerTotalView({ amount_override_cents: 0, service_recovery_id: 'sr', pricing_treatment: 'COMPLIMENTARY',
    distance_state: 'FEE_ACCEPTED', distance_fee_cents: 2500 }).customer_amount_cents, customerTotalView({ amount_override_cents: 0,
    service_recovery_id: 'sr', pricing_treatment: 'COMPLIMENTARY', distance_state: 'FEE_ACCEPTED', distance_fee_cents: 2500 }).fee_line], [0, null]);
  eq('an override is the wood the fee goes on', customerTotalView({ amount_due_cents: 29500, amount_override_cents: 25000,
    distance_state: 'FEE_ACCEPTED', distance_fee_cents: 3500 }, { label: '1× Junior' }).fee_line, '$250 1× Junior + $35 long-distance fee');
  eq('the product a caller just priced is the one used', customerTotalView(accepted, { product: 21800 }).customer_amount_cents, 24300);

  const f = customerTotalView(accepted, { frozenCents: 13400, label: 'Sophomore' });
  eq('a frozen $134 stop is $134, split by the fee, never $159', [f.customer_amount_cents, f.product_cents, f.surcharge_cents, f.fee_line],
    [13400, 10900, 2500, '$109 Sophomore + $25 long-distance fee']);

  eq('short money keeps whole dollars whole', [shortMoney(10900), shortMoney(10627), shortMoney(205763)], ['$109', '$106.27', '$2,057.63']);
  eq('wood labels', [woodLabel([{ package: 'SOPHOMORE', quantity: 1 }]), woodLabel([{ package: 'JUNIOR', quantity: 2 }]),
    woodLabel([{ package: 'JUNIOR', quantity: 1 }, { package: 'FRESHMAN', quantity: 2 }]), woodLabel([], 'SOPHOMORE'), woodLabel([], null)],
    ['Sophomore', '2× Junior', '1× Junior + 2× Freshman', 'Sophomore', 'wood']);
}

console.log('\n== the route view adds the fee once ==');
{
  const prices = new Map([
    ['o_acc', { order: { id: 'o_acc', amount_due_cents: 10900, distance_state: 'FEE_ACCEPTED', distance_fee_cents: 2500 }, label: 'Sophomore', pending_fee_cents: null }],
    ['o_pen', { order: { id: 'o_pen', amount_due_cents: 10900, distance_state: 'AWAITING_DISTANCE_FEE_APPROVAL' }, label: 'Sophomore', pending_fee_cents: 2500 }],
    ['o_loc', { order: { id: 'o_loc', amount_due_cents: 29500, distance_state: 'LOCAL' }, label: 'Junior', pending_fee_cents: null }]
  ]);
  const stop = (id, seq, cents, extra = {}) => ({ order_id: id, stop_sequence: seq, customer_name: id, amount_due_cents: cents, load_index: 1, ...extra });
  const plan = (stops) => ({ objective: { drivers_used: 1 }, assignments: [{ driver_id: 'd1', driver_name: 'ZZ D', stops,
    load_segments: [{ segment: 1 }] }] });

  const draft = routeView(plan([stop('o_acc', 1, 10900), stop('o_pen', 2, 10900), stop('o_loc', 3, 29500)]), { prices });
  const by = Object.fromEntries(draft.drivers[0].stops.map((s) => [s.order_id, s]));
  eq('draft: the accepted order is $134 on the plan', [by.o_acc.customer_amount_cents, by.o_acc.amount_due_cents, by.o_acc.amount_display, by.o_acc.fee_line],
    [13400, 13400, '$134', '$109 Sophomore + $25 long-distance fee']);
  eq('draft: the pending order stays $109 with the note', [by.o_pen.customer_amount_cents, by.o_pen.fee_line, by.o_pen.fee_state],
    [10900, '+ $25 fee if they say yes', 'PENDING']);
  eq('draft: a local order is unchanged', [by.o_loc.amount_due_cents, by.o_loc.fee_line], [29500, null]);
  eq('the route and the day add up the customer totals', [draft.drivers[0].revenue_cents, draft.totals.revenue_cents], [53800, 53800]);
  eq('  and the leg shows the same stop', draft.drivers[0].segments[0].stops[0].amount_due_cents, 13400);

  const sent = routeView(plan([stop('o_acc', 1, 13400), stop('o_loc', 2, 29500)]), { prices, frozen: true });
  eq('sent: the frozen $134 is not added to again', [sent.drivers[0].stops[0].amount_due_cents, sent.drivers[0].stops[0].fee_line],
    [13400, '$109 Sophomore + $25 long-distance fee']);

  const trips = routeView(plan([stop('o_acc', 1, 0, { visit: { index: 1, count: 2, final: false } }),
    stop('o_acc', 2, 10900, { visit: { index: 2, count: 2, final: true } })]), { prices });
  eq('a split order: the earlier trip collects $0, the last trip the whole customer total',
    trips.drivers[0].stops.map((s) => [s.amount_due_cents, s.fee_line]), [[0, null], [13400, '$109 Sophomore + $25 long-distance fee']]);

  const bare = routeView(plan([stop('o_acc', 1, 10900)]));
  eq('without prices the view is exactly what it was', [bare.drivers[0].stops[0].amount_due_cents, bare.drivers[0].stops[0].fee_line], [10900, null]);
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

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 8817, count: 1 });
const stamp = String(Date.now()).slice(-6);
const road = (m, mi) => ({ 'X-HSF-Test-Road-Minutes': String(m), 'X-HSF-Test-Road-Miles': String(mi) });
const mk = async (label, minutes) => {
  const r = await req('/api/operator/orders', { headers: road(minutes, Math.round(minutes * 0.8)), body: {
    source_type: 'MANUAL', submission_id: 'feetotal-' + label + stamp, customer_name: 'ZZ ' + label + 'ina Feetotal' + stamp,
    phone: '(555) 017-' + String(Math.floor(Math.random() * 9000) + 1000),
    address: '9 Invented Feetotal Ridge ' + label + stamp + ', Dawsonville', service: 'STACKED',
    requested_date: DAY, items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  return (r.data && r.data.order_id) || null;
};

const ACC = await mk('Acc', 57);
const PEN = await mk('Pen', 57);
ok('two far Sophomore orders exist', !!ACC && !!PEN, { ACC, PEN });
const distRow = async (id) => (((await req('/api/operator/distance')).data || {}).orders || []).find((r) => r.order_id === id) || null;
{
  const r = await distRow(ACC);
  eq('57 minutes one way proposes $25 for a Sophomore', [r && r.state, r && r.proposed_fee_cents], ['AWAITING_DISTANCE_FEE_APPROVAL', 2500]);
}
const answer = await req('/api/operator/distance', { body: { order_id: ACC, answer: 'ACCEPTED' } });
eq('the customer said yes: the fee is accepted and the money path owes $134', [answer.data && answer.data.state, answer.data && answer.data.fee_cents,
  answer.data && answer.data.customer_amount_cents], ['FEE_ACCEPTED', 2500, 13400]);

console.log('\n== the order sheet (GET /operator/orders/:id) ==');
{
  const a = (await req('/api/operator/orders/' + ACC)).data || {};
  eq('accepted: the wood is still the wood', a.pricing && a.pricing.amount_due_cents, 10900);
  eq('  and the customer total is $134', [a.customer_amount_cents, a.customer_total && a.customer_total.customer_amount_display], [13400, '134.00']);
  eq('  with the breakdown line', a.customer_total && a.customer_total.fee_line, '$109 Sophomore + $25 long-distance fee');
  const p = (await req('/api/operator/orders/' + PEN)).data || {};
  eq('pending: $109, nothing added', [p.customer_amount_cents, p.customer_total && p.customer_total.customer_amount_display], [10900, '109.00']);
  eq('  with the pending note', [p.customer_total && p.customer_total.fee_line, p.customer_total && p.customer_total.fee_state],
    ['+ $25 fee if they say yes', 'PENDING']);
}

console.log('\n== the live price preview the sheet asks while editing ==');
{
  const a = (await req('/api/operator/price', { body: { order_id: ACC, items: [{ package: 'SOPHOMORE', quantity: 1 }], service: 'STACKED' } })).data || {};
  eq('with the order id: the customer total with the fee', [a.amount_due_cents, a.customer_total && a.customer_total.customer_amount_cents,
    a.customer_total && a.customer_total.fee_line], [10900, 13400, '$109 Sophomore + $25 long-distance fee']);
  const b = (await req('/api/operator/price', { body: { order_id: ACC, items: [{ package: 'JUNIOR', quantity: 1 }], service: 'STACKED' } })).data || {};
  ok('an edited package re-prices the wood and keeps the fee on top', b.customer_total &&
    b.customer_total.customer_amount_cents === b.amount_due_cents + 2500 && /^\$\d+ Junior \+ \$25 long-distance fee$/.test(b.customer_total.fee_line), b.customer_total);
  const c = (await req('/api/operator/price', { body: { items: [{ package: 'SOPHOMORE', quantity: 1 }], service: 'STACKED' } })).data || {};
  eq('a new order (no id) has no customer total yet', c.customer_total, null);
}

console.log('\n== the ORDERS list row ==');
{
  const list = (await req('/api/operator/orders')).data || {};
  const rows = list.orders || list.results || [];
  const a = rows.find((o) => o.id === ACC), p = rows.find((o) => o.id === PEN);
  ok('both orders are listed', !!a && !!p, rows.length);
  eq('accepted row: $134.00 with the line', [a && a.customer_amount_cents, a && a.customer_amount_display, a && a.fee_line, a && a.amount_due_display],
    [13400, '134.00', '$109 Sophomore + $25 long-distance fee', '109.00']);
  eq('pending row: $109.00 with the note', [p && p.customer_amount_cents, p && p.customer_amount_display, p && p.fee_line],
    [10900, '109.00', '+ $25 fee if they say yes']);
}

console.log('\n== the plan route view (GET /operator/plan) ==');
{
  const d = await req('/api/operator/drivers', { body: { display_name: 'ZZ Feetotal Driver ' + stamp,
    phone: '(555) 017-' + String(Math.floor(Math.random() * 9000) + 1000), training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data && d.data.driver_id;
  ok('a driver with a truck is free that day', !!id, d.data);
  if (id) {
    await req('/api/operator/trucks', { body: { driver_id: id, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: 2.6, evidence_note: 'Fee-total fixture. Not a real measurement.' } });
    await req('/api/operator/availability', { body: { date: DAY, driver_id: id, response: 'YES' } });
  }
  const got = (await req('/api/operator/plan?date=' + DAY)).data || {};
  const view = got.plan && got.plan.route_view;
  const stops = view ? view.drivers.flatMap((x) => x.stops) : [];
  const a = stops.find((s) => s.order_id === ACC), p = stops.find((s) => s.order_id === PEN);
  ok('both orders are on the plan', !!a && !!p, { reason: got.reason, unassigned: got.plan && got.plan.unassigned });
  eq('accepted stop: customer_amount_cents 13400, $134 on the card', [a && a.customer_amount_cents, a && a.amount_due_cents, a && a.amount_display],
    [13400, 13400, '$134']);
  eq('  with the breakdown', [a && a.product_amount_cents, a && a.surcharge_cents, a && a.fee_line], [10900, 2500, '$109 Sophomore + $25 long-distance fee']);
  eq('pending stop: 10900 with the pending note', [p && p.customer_amount_cents, p && p.fee_line, p && p.pending_fee_cents],
    [10900, '+ $25 fee if they say yes', 2500]);
  const drv = view && view.drivers.find((x) => x.stops.some((s) => s.order_id === ACC));
  ok('the route total counts the fee once', drv && drv.revenue_cents === drv.stops.reduce((n, s) => n + (s.amount_due_cents || 0), 0), drv && drv.revenue_cents);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
