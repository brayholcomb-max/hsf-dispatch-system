/* WHERE AND HOW MUCH TO LOAD (loading-clarity-1, owner Bray 2026-11-24 noon).
 *
 *   "It's many times unclear what pile they should be pulling from. Again, they should always be pulling from a
 *    trailer if it's in there. Unclear that they should have secondary or primary. They should always have
 *    secondary, by the way, unless we explicitly tell them."
 *   "For some of them, it's not clear when they should just be loading as much as possible and when they should be
 *    counting. There is a main problem around seniors, in the sense that they have to pull a specific amount from one
 *    pile."
 *
 *   A. THE RULE (pricing.js, pure): one Senior delivery is 165 pieces / 1.033 Juniors; loadingSteps says WHERE
 *      (Senior pile, primary only when said, trailer when it has wood, else secondary) and COUNT or FILL.
 *   B. WHICH ORDER IS A SENIOR DELIVERY (senior-delivery.mjs, pure), and the planner's size and pieces for it.
 *   C. THE SENIOR PILE IN PIECES on the office's Senior card.
 *   D. AGAINST A REAL SERVER (skipped without one): the trailer setting (default no, stamped, refused unless yes/no),
 *      a Senior planned at 1.033 / 165 and never 3.1, and the driver's download carrying senior_delivery + loading.
 *
 * FAKE DATA ONLY (555 numbers, invented streets, a far-future fixture day).
 *
 *   node tests/backend/loading-clarity.test.mjs        (part D needs: npx wrangler pages dev --port 8788) */
import './_dev-write.mjs';
import Pricing from '../../pricing.js';
import { seniorDeliveryOf } from '../../functions/_lib/senior-delivery.mjs';
import { piecesFor } from '../../functions/_lib/physical-load.mjs';
import { orderJuniorEquivalent, juniorEquivalent } from '../../functions/_lib/optimizer/adapter.mjs';
import { seniorPieces, balanceWords } from '../../functions/_lib/senior-loads.mjs';
import { loadingFrom } from '../../functions/_lib/loading-settings.mjs';
import { emptyDays } from '../fixture-day.mjs';

let failures = 0, passes = 0, notRun = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* Standards rev 9 as production holds it: normal 210 / 70 / 20, secondary 160 / 53 / 20, the 11/9 prices. */
const NORMAL = { FRESHMAN: { count: 20, price: 49 }, SOPHOMORE: { count: 70, price: 145 }, JUNIOR: { count: 210, price: 345 } };
const COUNTS = { MEXICAN: { FRESHMAN: { count: 20 }, SOPHOMORE: { count: 53 }, JUNIOR: { count: 160 } } };
const SECONDARY = Pricing.packagesForWood(NORMAL, COUNTS, 'MEXICAN');
const STD2 = { packages: SECONDARY };

console.log('\n== A. the rule ==');
eq('one Senior delivery in secondary wood is 165 pieces', Pricing.seniorDeliveryPieces(SECONDARY), 165);
ok('  and 1.033 of a Junior (3.1 / 3), never 1.0 and never 3.1', Math.abs(Pricing.seniorDeliveryJe(SECONDARY) - 3.1 / 3) < 1e-9);
eq('the Senior season is 496 pieces (3.1 x 160)', Pricing.seniorTotalCount(SECONDARY), 496);

const L = {
  junior: { who: 'Mr. Hall', what: 'Junior', pieces: 160, wood: 'MEXICAN' },
  senior: { who: 'Mr. Ginsworth', what: 'Senior', pieces: 165, senior: { load: 2, of: 3 }, wood: 'MEXICAN' },
  fill: { who: 'Ms. Diaz', what: 'FILL MY SPACE', pieces: null, fill: true, wood: 'MEXICAN' },
  primary: { who: 'Mr. Prim', what: 'Junior', pieces: 210, wood: 'NORMAL' },
  noWood: { who: 'Ms. Nowood', what: 'Sophomore', pieces: 53, wood: '' }
};
const heads = (lines, o) => Pricing.loadingSteps(lines, o).map((s) => s.headline);
eq('a Junior on a counted load: COUNT 160 from SECONDARY', heads([L.junior], { loadCount: 'COUNT' }), ['COUNT 160 from SECONDARY']);
eq('no wood said is SECONDARY too (the default)', heads([L.noWood], { loadCount: 'COUNT' }), ['COUNT 53 from SECONDARY']);
eq('a Senior: COUNT 165 from the SENIOR pile', heads([L.senior], { loadCount: 'COUNT' }), ['COUNT 165 from the SENIOR pile']);
ok('  and it says which delivery and "even if the last one was more"', /Senior delivery 2 of 3 for Mr\. Ginsworth/.test(Pricing.loadingSteps([L.senior], {})[0].detail) &&
  /even if the last one was more/.test(Pricing.loadingSteps([L.senior], {})[0].detail), Pricing.loadingSteps([L.senior], {})[0]);
eq('a Senior before a reload is still COUNTED from its pile', heads([L.senior], { loadCount: 'NO_COUNT' }), ['COUNT 165 from the SENIOR pile']);
eq('a Senior on a trailer day still comes from the SENIOR pile', heads([L.senior], { loadCount: 'COUNT', trailerHasWood: true }), ['COUNT 165 from the SENIOR pile']);
eq('fill my space: FILL from SECONDARY, count what you stack', heads([L.fill], { loadCount: 'COUNT' }), ['FILL the truck from SECONDARY, count what you stack']);
eq('explicit primary wood: COUNT 210 from PRIMARY', heads([L.primary], { loadCount: 'COUNT' }), ['COUNT 210 from PRIMARY']);
eq('trailer has wood: COUNT 160 from the TRAILER', heads([L.junior], { loadCount: 'COUNT', trailerHasWood: true }), ['COUNT 160 from the TRAILER']);
ok('  and says to finish from secondary when it runs out', /When the trailer is empty, finish from SECONDARY/.test(
  Pricing.loadingSteps([L.junior], { trailerHasWood: true })[0].detail));
eq('explicit primary beats the trailer', heads([L.primary], { loadCount: 'COUNT', trailerHasWood: true }), ['COUNT 210 from PRIMARY']);
eq('a load before a reload: ONE "FILL the truck" for its packages, the Senior counted first',
  heads([L.junior, L.senior, L.noWood], { loadCount: 'NO_COUNT' }), ['COUNT 165 from the SENIOR pile', 'FILL the truck from SECONDARY']);
ok('  the fill names who it is for and what they need', /Mr\. Hall \(Junior, about 160\) and Ms\. Nowood \(Sophomore, about 53\)/.test(
  Pricing.loadingSteps([L.junior, L.noWood], { loadCount: 'NO_COUNT' })[0].detail), Pricing.loadingSteps([L.junior, L.noWood], { loadCount: 'NO_COUNT' })[0]);
eq('the order on a mixed counted load: Senior, counts, then fills',
  Pricing.loadingSteps([L.fill, L.junior, L.senior], { loadCount: 'COUNT' }).map((s) => s.n + ':' + s.mode + ':' + s.source),
  ['1:COUNT:SENIOR', '2:COUNT:SECONDARY', '3:FILL:SECONDARY']);
eq('a route with no barn plan counts', heads([L.junior], { loadCount: null }), ['COUNT 160 from SECONDARY']);
eq('the office\'s rules line', Pricing.loadingRulesWords({ trailerHasWood: true, seniorPieces: 165 }), [
  'Trailer has wood: drivers pull from the TRAILER first', 'Seniors: 165 pieces from the SENIOR pile, every delivery',
  'Secondary wood unless the order says primary', 'COUNT the pieces; FILL only for fill-my-space or a load before a reload']);

console.log('\n== B. which order is a Senior delivery, and its size ==');
const later = { pricing_treatment: 'SENIOR_LOAD', canonical_key: 'senior-load:ord_gib:3', package: 'JUNIOR',
  amount_override_cents: 0, amount_override_reason: 'Senior delivery 3 of 3, paid on delivery 1 (order ord_gib). No charge.' };
const first = { package: 'JUNIOR', amount_override_cents: 129900,
  amount_override_reason: 'SENIOR $1,299 (fee waived by Bray 11/21), stored for him. This is delivery 1 of 3: ONE Junior-size load.' };
const old1199 = { package: 'JUNIOR', amount_override_cents: 119900, amount_override_reason: 'SENIOR $1,199 (a bit more than 3 Juniors). This is delivery 1 of 3' };
const unconverted = { package: 'SENIOR', amount_due_cents: 129900 };
const plainJunior = { package: 'JUNIOR', amount_due_cents: 34500 };
const oldPriceJunior = { package: 'JUNIOR', amount_override_cents: 29500, amount_override_reason: 'Price honored: ordered before the 11/9/2026 price change' };
const fourJuniors1299 = { package: 'JUNIOR', amount_override_cents: 129900, amount_override_reason: 'SENIOR $1,299' };
eq('delivery 3 of 3 (SENIOR_LOAD, its key)', seniorDeliveryOf(later), { load: 3, of: 3 });
eq('delivery 1 (a Senior price on one Junior, reason says SENIOR)', seniorDeliveryOf(first), { load: 1, of: 3 });
eq('  a $1,199 Senior too', seniorDeliveryOf(old1199), { load: 1, of: 3 });
eq('a Senior never set up (still a SENIOR line) is ONE delivery, the first', seniorDeliveryOf(unconverted), { load: 1, of: 3 });
eq('a $345 Junior is not a Senior', seniorDeliveryOf(plainJunior), null);
eq('an old-price Junior is not a Senior', seniorDeliveryOf(oldPriceJunior), null);
eq('a Senior price on FOUR Junior lines is not one Senior delivery', seniorDeliveryOf(fourJuniors1299, [{ package: 'JUNIOR', quantity: 4 }]), null);
eq('pieces: delivery 3 is 165, never 160', piecesFor({ ...later, items: [{ package: 'JUNIOR', quantity: 1 }] }, STD2), 165);
eq('pieces: a never-set-up Senior is 165 (one delivery), never the season', piecesFor({ ...unconverted, items: [{ package: 'SENIOR', quantity: 1 }] }, STD2), 165);
eq('pieces: a plain Junior stays 160', piecesFor({ ...plainJunior, items: [{ package: 'JUNIOR', quantity: 1 }] }, STD2), 160);
eq('pieces: senior_delivery decided by the caller wins (null = not a Senior)', piecesFor({ ...later, senior_delivery: null, items: [{ package: 'JUNIOR', quantity: 1 }] }, STD2), 160);
ok('truck: a Senior delivery is 1.033 Juniors', Math.abs(orderJuniorEquivalent(later, STD2, [{ package: 'JUNIOR', quantity: 1 }]) - 3.1 / 3) < 1e-9);
ok('truck: a never-set-up Senior is 1.033, never 3.1', Math.abs(orderJuniorEquivalent(unconverted, STD2, [{ package: 'SENIOR', quantity: 1 }]) - 3.1 / 3) < 1e-9,
  orderJuniorEquivalent(unconverted, STD2, [{ package: 'SENIOR', quantity: 1 }]));
eq('truck: a Junior + a Sophomore are still 1.333', Math.round(orderJuniorEquivalent(plainJunior, STD2,
  [{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }]) * 1000) / 1000, 1.333);
eq('  (the SENIOR package size itself is unchanged: 3.1, the season)', juniorEquivalent('SENIOR', STD2), 3.1);

console.log('\n== C. the Senior pile in pieces, on the office card ==');
const f = { loads: [{ load: 1, order_id: 'a', state: 'DELIVERED' }, { load: 2, order_id: 'b', state: 'DELIVERED' }, { load: 3, order_id: 'c', state: 'NO_DAY' }],
  delivered_loads: 2, promised_loads: 3, remaining_loads: 1, missing_loads: 0, no_day_loads: 1, hold_through: '2027-03-31', past_hold: false };
const p = seniorPieces(f, new Map([['a', 172]]), SECONDARY);
eq('delivered: 172 counted + 165 taken for the uncounted one', [p.delivered_pieces, p.left_pieces, p.uncounted, p.per_delivery, p.season_pieces], [337, 159, 1, 165, 496]);
const w = balanceWords({ ...f, pieces: p }, 'Mr. Ginsworth');
ok('the card says 165 each from the SENIOR pile, what was delivered and what is left',
  /165 pieces each delivery from the SENIOR pile; 337 delivered \(172 \+ not counted\), about 159 of 496 left/.test(w.detail), w.detail);
eq('the trailer setting reads only a real yes', [loadingFrom(null).trailer_has_wood, loadingFrom({ trailer_has_wood: 'yes' }).trailer_has_wood,
  loadingFrom({ trailer_has_wood: true }).trailer_has_wood], [false, false, true]);

/* ---------------------------------------------------------------------------------------------------------------- */
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
async function req(path, opts = {}) {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d && d.data !== undefined && d.ok !== undefined ? d.data : d, raw: d };
}
const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nD. NOT RUN — no dev server on ' + API);
  notRun++;
} else {
  console.log('\n== D1. the trailer setting ==');
  const s0 = await req('/api/operator/settings');
  eq('the default is NO', s0.data && s0.data.settings && s0.data.settings.loading && s0.data.settings.loading.trailer_has_wood, false);
  ok('  and TODAY gets the rules line with 165', s0.data && s0.data.loading_rules && (s0.data.loading_rules.words || []).some((x) => /Seniors: 165 pieces from the SENIOR pile/.test(x)), s0.data && s0.data.loading_rules);
  const bad = await req('/api/operator/settings', { body: { key: 'loading', value: { trailer_has_wood: 'yes' } } });
  eq('"yes" as words is refused', bad.status, 400);
  const yes = await req('/api/operator/settings', { body: { key: 'loading', value: { trailer_has_wood: true, trailer_set_at: '2001-01-01T00:00:00Z' } } });
  ok('YES is saved, and HSF stamps when and who (a typed time is ignored)', yes.status === 200 && yes.data.settings.trailer_has_wood === true &&
    /^20\d\d-/.test(yes.data.settings.trailer_set_at) && !/^2001/.test(yes.data.settings.trailer_set_at) && !!yes.data.settings.trailer_set_by, yes.data);

  console.log('\n== D2. a Senior is planned at 165 pieces / 1.033, never 3.1, and the phone is told ==');
  const [DAY] = await emptyDays((pth) => req(pth).then((r) => r.data), { seed: 8124, count: 1 });
  const stamp = String(Date.now()).slice(-6);
  const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ Loading Driver ' + stamp,
    phone: '(555) 012-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
  const DRIVER = drv.data && drv.data.driver_id, TOKEN = drv.data && drv.data.device_token;
  ok('a driver with a phone', !!DRIVER && !!TOKEN, drv.status);
  const truck = await req('/api/operator/trucks', { body: { driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3.6, name: 'ZZ Loading Truck ' + stamp,
    described_as: 'ZZ Loading Truck ' + stamp, evidence_note: 'loading-clarity fixture. Not a real measurement.' } });
  const TRUCK = truck.data && (truck.data.truck_id || (truck.data.truck && truck.data.truck.id));
  await req('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
  await req('/api/operator/day-truck', { body: { date: DAY, driver_id: DRIVER, truck_id: TRUCK } });
  const mk = async (i, items, extra = {}) => {
    const o = await req('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'ldc-' + stamp + '-' + i,
      customer_name: 'ZZ Loading Cust ' + i + ' ' + stamp, phone: '(555) 013-' + i + stamp.slice(-3),
      address: (i + 11) + ' Loading Way, Cumming', service: 'STACKED', requested_date: DAY, items, ...extra } });
    const id = o.data && o.data.order_id;
    await req('/api/operator/assign', { body: { order_id: id, driver_id: DRIVER, date: DAY } });
    return id;
  };
  const JR = await mk(1, [{ package: 'JUNIOR', quantity: 1 }]);
  const SEN = await mk(2, [{ package: 'SENIOR', quantity: 1 }]);
  const FILL = await mk(3, [{ package: 'CUSTOM', quantity: 1, custom_pieces: 120 }], { fill_mode: 'FILL_SPACE' });
  ok('three orders: a Junior, a Senior, a fill-my-space', !!(JR && SEN && FILL), [JR, SEN, FILL]);
  const setup = await req('/api/operator/senior-loads', { body: { order_id: SEN } });
  ok('the Senior is set up as three deliveries', setup.status === 200, setup.raw);

  const plan = await req('/api/operator/plan?date=' + DAY);
  const asg = ((plan.data && plan.data.plan && plan.data.plan.assignments) || []).find((a) => a.driver_id === DRIVER);
  const stopOf = (id) => ((asg && asg.stops) || []).find((s) => s.order_id === id) || {};
  ok('the plan has the driver and all three', !!asg && [JR, SEN, FILL].every((id) => stopOf(id).order_id), plan.status);
  eq('the Senior delivery is 1.033 Juniors of truck', stopOf(SEN).junior_equivalent, 1.033);
  eq('  and 165 pieces', stopOf(SEN).pieces, 165);
  eq('the Junior beside it is 1 Junior, 160 pieces (secondary by default)', [stopOf(JR).junior_equivalent, stopOf(JR).pieces], [1, 160]);

  const ap = await req('/api/operator/plan', { body: { date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash, plan_fingerprint: plan.data.plan_fingerprint,
    idempotency_key: 'ldc-' + stamp, assignments: plan.data.plan.assignments.map((a) => ({ driver_id: a.driver_id,
      stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  eq('the day is approved', ap.status, 200);
  const cur = await req('/api/driver/route/current?date=' + DAY + '&view=full', { token: TOKEN });
  const stops = (cur.data && cur.data.stops) || [];
  const rs = (id) => stops.find((s) => s.order_id === id) || {};
  eq('the phone is told: Senior delivery 1 of 3, 165 pieces', rs(SEN).senior_delivery, { load: 1, of: 3, pieces: 165 });
  eq('  and nothing for the Junior or the fill', [rs(JR).senior_delivery, rs(FILL).senior_delivery], [null, null]);
  eq('the route carries the trailer answer (YES, set above)', cur.data && cur.data.route && cur.data.route.loading && cur.data.route.loading.trailer_has_wood, true);
  const back = await req('/api/operator/settings', { body: { key: 'loading', value: { trailer_has_wood: false } } });
  const cur2 = await req('/api/driver/route/current?date=' + DAY, { token: TOKEN });
  ok('the office says EMPTY: the next route check says so', back.status === 200 && cur2.data.route.loading.trailer_has_wood === false, cur2.data && cur2.data.route.loading);
  const ev = (cur.data.route.barn_events || []).find((e) => e.count === 'COUNT');
  ok('the counted load\'s target includes the Senior\'s 165, not 160', !ev || ev.count_target_pieces === null ||
    ev.count_target_pieces >= Math.ceil((165 + 160) * 1.05), cur.data.route.barn_events);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + (notRun ? '   NOT RUN ' + notRun : ''));
process.exit(failures ? 1 : 0);
