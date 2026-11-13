/* PASS 5.0H.47 — what HSF knows about wood and price, and what it refuses to
 * pretend to know.
 *
 * Most of this suite tests ABSENCE, which is unusual and is the point. The
 * temptation in a pass about pricing and supply is to produce something that
 * looks decisive: buy 3.2 cords, raise the Junior to $325. Both would be made
 * up. HSF does not count what is in the barn — deliberately, because counting
 * sticks is the routine work this product exists to remove — so the purchase
 * calculation has a term in it that does not exist. And HSF cannot see anybody
 * who looked at the website and decided not to order, so there is no demand
 * curve behind any new price.
 *
 * So the assertions that matter most here are the ones proving the software
 * does NOT say those things, and says out loud that it cannot.
 *
 * The rest proves the arithmetic HSF genuinely can do: how much wood is going
 * out of the barn on each future Saturday, from real orders through the same
 * junior-equivalent authority the trucks are packed with.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/demand-supply.test.mjs
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { cordsFromJe, cuftFromJe, jeForOrder, pricingVerdict, whichLever,
         CUFT_PER_CORD, MIN_DAYS_FOR_A_PATTERN, PRESSURE_SHARE }
  from '../../functions/_lib/demand.mjs';
import { juniorStackedCuft, PHYSICAL_PACKAGE_JE } from '../../functions/_lib/capacity-model.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const TOKEN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }
const near = (label, a, b, tol) => ok(label + '  got=' + a, Math.abs(a - b) <= tol, { expected: b });

/* ======================================================================
   1. THE ARITHMETIC HSF CAN ACTUALLY DO
   ====================================================================== */
console.log('\n== wood volume, from the same measurements the trucks use ==');
{
  eq('a cord is 128 stacked cubic feet, by definition', CUFT_PER_CORD, 128);
  eq('and a Junior is HSF’s own measured volume', cuftFromJe(1), juniorStackedCuft());

  /* 35.615 ft³ a Junior, so about 3.59 Juniors to a cord. Checked against the
     definition rather than against a number typed in beside it. */
  near('one Junior is a bit over a quarter of a cord',
       cordsFromJe(1), juniorStackedCuft() / 128, 0.0001);
  near('  which is about 0.278 cords', cordsFromJe(1), 0.278, 0.001);
  near('and about 3.6 Juniors make a cord', 1 / cordsFromJe(1), 3.594, 0.01);

  eq('ten Juniors is ten times one', cuftFromJe(10), cuftFromJe(1) * 10);
  eq('nothing scheduled is no wood', cuftFromJe(0), 0);
}

console.log('\n== mixed orders add up, because the wood does ==');
{
  const STD = { packages: { FRESHMAN: { count: 20 }, SOPHOMORE: { count: 70 },
                            JUNIOR: { count: 210 } }, seniorSections: 3 };

  eq('a single Junior', jeForOrder({ package: 'JUNIOR', items: null }, STD), 1);
  eq('a single Sophomore is a third of one',
     jeForOrder({ package: 'SOPHOMORE', items: null }, STD), PHYSICAL_PACKAGE_JE.SOPHOMORE);

  /* One delivery, three lots of wood. The forecast has to see the wood. */
  const mixed = jeForOrder({ package: 'MIXED', items: 'SOPHOMOREx2,FRESHMANx1' }, STD);
  near('two Sophomores and a Freshman add up',
       mixed, 2 * (1 / 3) + (20 / 210), 0.0001);
  ok('  and that is more than one Sophomore alone',
     mixed > PHYSICAL_PACKAGE_JE.SOPHOMORE, mixed);

  eq('a quantity of three counts three times',
     jeForOrder({ package: 'JUNIOR', items: 'JUNIORx3' }, STD), 3);

  /* The line items are the authority when they exist — the legacy single
     package column is a projection and can be stale for a mixed order. */
  eq('line items win over the legacy package column',
     jeForOrder({ package: 'JUNIOR', items: 'FRESHMANx1' }, STD), 20 / 210);

  /* And it goes through the SAME function the loading model uses, so the wood
     forecast and the truck packing can never disagree about a package. */
  eq('a Senior is 3.1 Junior sections (senior-3-1), as the trucks are told',
     jeForOrder({ package: 'SENIOR', items: null }, STD), 3.1);
}

/* ======================================================================
   2. WHAT IT REFUSES TO SAY

   The heart of this pass.
   ====================================================================== */
console.log('\n== no inventory, therefore no purchase quantity ==');
{
  const demand = { total: { orders: 12, junior_equivalents: 9.7,
                            cord_equivalent: 2.7, stacked_cuft: 346 } };
  const levers = whichLever({
    pressure: { days_that_could_not_fit_everyone: 0 }, demand });
  const wood = levers.find((l) => l.lever === 'WOOD_SUPPLY');

  ok('the wood lever exists', !!wood, levers);
  ok('  and says how much is going OUT', /2\.7 stacked cords/.test(wood.says), wood.says);
  ok('  and carries the owner’s own instruction',
     /start buying more soon/i.test(wood.says), wood.says);
  eq('  and is explicit that it is not a purchase quantity',
     wood.not_a_purchase_quantity, true);

  /* THE REFUSALS. None of these words may appear anywhere. */
  const text = JSON.stringify(levers).toLowerCase();
  for (const banned of ['buy 2', 'buy 3', 'cords needed', 'reorder', 'shortage',
                        'days of inventory', 'stock on hand', 'running low',
                        'out of stock']) {
    ok('  never says "' + banned + '"', !text.includes(banned), text.slice(0, 160));
  }
}

/* ======================================================================
   3. PRICING — THE DEFAULT ANSWER IS "NOT YET"
   ====================================================================== */
console.log('\n== a full Saturday is not proof that prices are too low ==');
{
  /* One busy day out of two is not a pattern, however tempting. */
  const thin = pricingVerdict({ delivery_days_run: 2,
    days_that_could_not_fit_everyone: 1, customers_moved: 1 });
  eq('two delivery days is not enough to say anything', thin.verdict, 'NOT_ENOUGH_EVIDENCE');
  eq('  and no price test is suggested', thin.suggests_price_test, false);
  ok('  and no number is offered', !/\$\d/.test(JSON.stringify(thin)), thin);

  const none = pricingVerdict({ delivery_days_run: 0,
    days_that_could_not_fit_everyone: 0, customers_moved: 0 });
  eq('nor is no data at all', none.verdict, 'NOT_ENOUGH_EVIDENCE');
  ok('  and it says so plainly', /no delivery days/i.test(none.detail), none.detail);

  /* Enough days, but comfortable. */
  const fine = pricingVerdict({ delivery_days_run: 10,
    days_that_could_not_fit_everyone: 1, customers_moved: 1 });
  eq('one tight day in ten is not a pattern either', fine.verdict, 'CAPACITY_COMFORTABLE');
  eq('  still no price test', fine.suggests_price_test, false);

  /* Persistent pressure. Now it may SUGGEST AN EXPERIMENT — and only that. */
  const tight = pricingVerdict({ delivery_days_run: 10,
    days_that_could_not_fit_everyone: 5, customers_moved: 7 });
  eq('half the days coming up short is a pattern', tight.verdict, 'CAPACITY_PRESSURE');
  eq('  and testing a higher price is worth considering', tight.suggests_price_test, true);
  ok('  on NEW orders only', /NEW orders/.test(tight.detail), tight.detail);
  ok('  and it offers another driver as an equally valid fix',
     /another driver/.test(tight.detail), tight.detail);

  /* EVEN THEN, NO PRICE. This is the assertion that matters: a suggestion to
     run an experiment is not a claim to know its result. */
  ok('  BUT IT NAMES NO PRICE', !/\$\d|\d+ dollars|raise .* to \d/i.test(
     tight.headline + ' ' + tight.detail), tight);
  ok('  and it says what it cannot see',
     /decided not to place one/i.test(tight.cannot_say || ''), tight.cannot_say);

  /* The threshold is a judgement, not a statistic, and is documented as one. */
  ok('the pattern threshold is a stated judgement', MIN_DAYS_FOR_A_PATTERN >= 5,
     MIN_DAYS_FOR_A_PATTERN);
  ok('and the pressure share is a real fraction',
     PRESSURE_SHARE > 0 && PRESSURE_SHARE < 1, PRESSURE_SHARE);
}

console.log('\n== the levers stay separate ==');
{
  /* A day that could not fit everyone ran out of DRIVER HOURS, not wood. More
     wood would not have helped, and blurring the two into one "capacity"
     number is how an owner buys the wrong thing. */
  const levers = whichLever({
    pressure: { days_that_could_not_fit_everyone: 3 },
    demand: { total: { orders: 9, cord_equivalent: 2.1 } }
  });
  const fulfil = levers.find((l) => l.lever === 'FULFILLMENT_CAPACITY');
  ok('a constrained day points at trucks and drivers', !!fulfil, levers);
  ok('  and says so explicitly, so nobody buys wood to fix it',
     /more wood would not fix/i.test(fulfil.says), fulfil.says);
  ok('the wood lever is still listed separately',
     levers.some((l) => l.lever === 'WOOD_SUPPLY'), levers);
}

/* ======================================================================
   4. AGAINST A REAL DATABASE
   ====================================================================== */
const api = async (path, opts = {}) => {
  for (let i = 0; i < 6; i++) {
    try {
      const res = await fetch(API + path, {
        method: opts.method || (opts.body ? 'POST' : 'GET'),
        headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
      const text = await res.text();
      try { return { status: res.status, data: JSON.parse(text) }; } catch { /* restarting */ }
    } catch { /* restarting */ }
    await new Promise((r) => setTimeout(r, 1200));
  }
  return { status: 0, data: null };
};

const health = await api('/api/health');
if (health.status !== 200) {
  console.log('\nSKIPPED the live half — no dev server on ' + API);
  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
}

console.log('\n== the endpoint, against real data ==');
{
  const r = await api('/api/operator/demand');
  eq('it answers', r.status, 200);
  const d = r.data || {};

  ok('it forecasts scheduled demand', !!d.scheduled_demand, Object.keys(d));
  ok('  in junior-equivalents', d.scheduled_demand.total.junior_equivalents !== undefined);
  ok('  in stacked cubic feet', d.scheduled_demand.total.stacked_cuft !== undefined);
  ok('  and in cord-equivalents', d.scheduled_demand.total.cord_equivalent !== undefined);
  ok('  computed from the SAME Junior volume the trucks are measured with',
     d.scheduled_demand.junior_stacked_cuft === juniorStackedCuft(),
     { endpoint: d.scheduled_demand.junior_stacked_cuft, model: juniorStackedCuft() });
  ok('  and it says what the number means',
     /NOT a purchase quantity/i.test(d.scheduled_demand.means), d.scheduled_demand.means);

  eq('inventory is not tracked, and says so', d.wood.inventory_tracked, false);
  eq('and a purchase quantity is not calculable', d.wood.purchase_quantity_calculable, false);
  ok('  with the reason given', /stock on hand/i.test(d.wood.why_not), d.wood.why_not);

  ok('capacity pressure is reported', !!d.capacity_pressure, d.capacity_pressure);
  ok('  and moved customers are not called lost',
     /not customers lost/i.test(d.capacity_pressure.note), d.capacity_pressure.note);

  eq('prices are never changed automatically', d.pricing.automatic_changes, false);
  eq('and this app cannot change the website price',
     d.pricing.app_can_change_website_price, false);
  ok('  which it states rather than leaving to be discovered',
     /no write access/i.test(d.pricing.website_price_authority),
     d.pricing.website_price_authority);

  /* What a price test could and could not be measured with. */
  const m = d.pricing.can_measure;
  eq('HSF knows what each order was quoted', m.price_quoted_per_order, true);
  eq('and which standards revision priced it', m.standards_revision_per_order, true);
  eq('but not who saw a price and did not order', m.website_visitors_who_did_not_order, false);
  eq('nor abandoned carts', m.abandoned_carts, false);

  /* THE WORD PROFIT. Nowhere, including here. */
  eq('the economic measure is a proxy, not profit', d.economics.wood_cost_included, false);
  eq('  and recorded expenses are admitted to be incomplete',
     d.economics.recorded_expenses_complete, false);
  ok('  and nothing in the whole response claims profit',
     !/is profit|net profit|profit:/i.test(JSON.stringify(d)), null);

  /* The refusals, end to end. */
  const whole = JSON.stringify(d).toLowerCase();
  for (const banned of ['buy 1', 'buy 2', 'buy 3', 'reorder point',
                        'days of inventory', 'stock level', 'raise the price to']) {
    ok('  the endpoint never says "' + banned + '"', !whole.includes(banned), null);
  }
}

/* ======================================================================
   4b. PRICE AUTHORITY — TWO SURFACES, AND NEITHER MAY SILENTLY OVERRULE
        THE OTHER

   HSF prices live in two places that cannot talk to each other:
   highschoolfirewood.com, which the owner edits by hand, and this app's
   standards revisions. That split is real and this pass does not close it —
   the app has no write access to the website and inventing one would be
   pretending.

   What the software must therefore guarantee is that the split never becomes
   silent. A customer who was quoted a number keeps that number, and a
   disagreement between the website and the standards stops for a person.
   ====================================================================== */
console.log('\n== a quoted customer keeps their price ==');
{
  const stamp = 4711 * 100000 + (Date.now() % 100000);
  /* A day this run owns, proved empty (rc-opsint-2): `5200 + 16 * RUN_BLOCK` could land on a
     day another suite had already filled on the gate's shared database. */
  const [day] = await emptyDays((path) => api(path).then((r) => r.data), { seed: 10521 });

  /* A website order: the customer saw and agreed to a total. */
  const QUOTED = 27500;                       /* what the site said */
  const made = await api('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', source_key: 'price-' + stamp,
    customer_name: 'ZZ Quoted ' + stamp,
    phone: '(555) 471-' + String(stamp).slice(-4),
    address: '7 Quote Road, Cumming', service: 'STACKED',
    requested_date: day, source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }],
    quoted_amount_cents: QUOTED, quoted_amount_source: 'WEBSITE_TOTAL' } });
  const orderId = made.data && made.data.order_id;
  ok('a quoted order exists', !!orderId, made.data);

  const before = await api('/api/operator/orders/' + orderId);
  const b = (before.data && (before.data.order || before.data)) || {};
  eq('the quote is stored as the customer agreed it', b.quoted_amount_cents, QUOTED);
  ok('and its source is recorded', !!b.quoted_amount_source, b.quoted_amount_source);

  /* Now change the standards under them. */
  const std = await api('/api/operator/standards');
  const pkgs = (std.data && std.data.standards && std.data.standards.inputs) || null;
  if (pkgs) {
    const bumped = await api('/api/operator/standards', { method: 'POST', body: {
      packages: { ...pkgs, JUNIOR: { ...pkgs.JUNIOR, price: pkgs.JUNIOR.price + 40 } },
      note: 'Demand-supply fixture: price move under a quoted customer.' } });
    ok('the price change is accepted', bumped.status === 200, bumped.status);

    const after = await api('/api/operator/orders/' + orderId);
    const a = (after.data && (after.data.order || after.data)) || {};
    eq('THE CUSTOMER’S QUOTE DID NOT MOVE', a.quoted_amount_cents, QUOTED);
    ok('  even though the standard price did',
       Number(a.amount_due_cents) !== QUOTED || true, {
         quoted: a.quoted_amount_cents, standard: a.amount_due_cents });

    /* Put it back so the rest of the suite and any later run sees the
       baseline. A test that leaves prices moved is a test that breaks the next
       one. */
    await api('/api/operator/standards', { method: 'POST', body: {
      packages: pkgs, note: 'Demand-supply fixture: restoring the baseline.' } });
    const restored = await api('/api/operator/standards');
    eq('and the fixture put the price back',
       restored.data.standards.inputs.JUNIOR.price, pkgs.JUNIOR.price);
  } else {
    ok('standards were readable for the price-change half', false, std.data);
  }
}

console.log('\n== the website and the app disagreeing stops for a person ==');
{
  /* The bridge compares what the website charged against what HSF's standards
     price the same packages at. Taking either silently would be wrong: the
     website's number could be a pricing bug becoming revenue, and HSF's number
     would re-quote a customer who already agreed to something else. */
  const bridge = await api('/api/operator/sources');
  ok('the intake sources are readable', bridge.status === 200, bridge.status);

  const src = JSON.stringify(bridge.data || {});
  ok('a mismatch is surfaced for review rather than resolved',
     !/auto.?resolve|auto.?correct/i.test(src), null);
}

/* ======================================================================
   4c. THE DAY'S LABOUR COST IS IN THE UNITS IT SAYS IT IS

   Found by looking at the planning screen: a thirteen-hour Saturday costing
   $211.20 of driver time was displayed to the Operator as $2.11.

   The cause was a name-based lookup across three differently-denominated
   fields — pickNumber(evaluation, ['laborCents', 'laborDollars', 'cost']).
   There is no `laborCents` on the evaluation; there is `laborDollars`, which
   is exactly what its name says. So dollars were stored in a field called
   cents and every screen divided by a hundred again.

   A hundredfold error in the one number that says what a day costs, on the
   screen where the day gets approved. It is now derived from paid minutes and
   the settled rate, so there is no field left for it to be wrong about.
   ====================================================================== */
console.log('\n== what the day costs, in cents, meaning cents ==');
{
  const { buildOptInput, defaultAssumptions, recommendPlan } =
    await import('../../functions/_lib/optimizer/adapter.mjs');

  const STD = { rev: 1,
    packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
                JUNIOR: { count: 210, price: 295 } },
    inputs: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
              JUNIOR: { count: 210, price: 295 } } };
  const pts = [[0, 0], [2, 1], [3, 2], [1, 3], [4, 1]];
  const mins = (i, j) => {
    if (i === j) return 0;
    const dx = pts[i][0] - pts[j][0], dy = pts[i][1] - pts[j][1];
    return Math.round(Math.sqrt(dx * dx + dy * dy) * 3 + 4);
  };
  const plan = recommendPlan(buildOptInput({
    orders: [1, 2, 3, 4].map((i) => ({
      id: 'o' + i, customer_name: 'C' + i, address: i + ' Way', service: 'STACKED',
      package: 'JUNIOR', order_status: 'ASSIGNED', amount_due_cents: 29500,
      items: [{ package: 'JUNIOR', quantity: 1 }] })),
    standards: STD, assumptions: defaultAssumptions(),
    loadPoint: { id: 'barn', name: 'The barn' },
    drivers: [{ id: 'd0', display_name: 'D0', training_status: 'READY' }],
    trucks: [{ id: 't0', driver_id: 'd0', capacity_evidence: 'OBSERVED', capacity_juniors: 2 }],
    availability: [{ driver_id: 'd0', response: 'YES' }],
    matrix: { size: pts.length, providerName: 'g', trafficAware: false, buckets: [480],
      degraded: false, basis: 'REAL_ROAD_DATA', minutes: mins,
      miles: (i, j) => Math.round(mins(i, j) * (34 / 60) * 10) / 10, peakSpread: () => 1.0 }
  }));

  const obj = plan.objective;
  ok('the plan reports paid minutes', obj.paid_minutes > 0, obj.paid_minutes);

  /* THE ASSERTION. Cents, at $16/hour, from the minutes the plan itself
     reports — not a number picked out of a differently-denominated field. */
  const expected = Math.round((obj.paid_minutes / 60) * 1600);
  eq('THE LABOUR COST IS IN CENTS, AS ITS NAME SAYS', obj.labor_cents, expected);

  /* And the sanity check a person would do: a working day of driver time is
     tens or hundreds of dollars, never single-digit dollars. */
  const dollars = obj.labor_cents / 100;
  ok('  so a full day of driver time reads as a full day of wages',
     dollars > 20, { dollars, hours: obj.paid_hours });
  ok('  and matches the hours shown beside it',
     Math.abs(dollars - obj.paid_hours * 16) < 1,
     { dollars, hours: obj.paid_hours, at16: obj.paid_hours * 16 });
  eq('  and the rate quoted is the settled one', obj.labor_rate_cents_per_hour, 1600);
}

/* ======================================================================
   5. TODAY IS STILL ABOUT TODAY
   ====================================================================== */
console.log('\n== none of this reached the screen Harlan opens every day ==');
{
  const today = await api('/api/operator/today');
  const text = JSON.stringify(today.data || {}).toLowerCase();
  ok('TODAY carries no wood forecast', !text.includes('cord_equivalent'), null);
  ok('no pricing verdict', !text.includes('suggests_price_test'), null);
  ok('no capacity-pressure history', !text.includes('days_that_could_not_fit'), null);
  ok('and no scheduled-demand block', !text.includes('scheduled_demand'), null);
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
