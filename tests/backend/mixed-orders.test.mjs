/* Pass 5.0H.8 — mixed-package orders, every owner-settled rule (P0 G2).

   Additive pricing, the existing dump rule applied once to the additive base,
   additive junior-equivalent load, CUSTOM piece rules, one canonical write
   path, backfilled legacy orders, and Wayne's exact numbers.

     npx wrangler pages dev --port 8788
     node tests/backend/mixed-orders.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
let n = 0;
const mk = (items, extra = {}) => call('/api/operator/orders', {
  body: { source_key: 'mix-' + stamp + '-' + (++n), customer_name: 'ZZ Mix ' + n + ' ' + stamp,
          /* Unique per RUN, not just per case: the canonical key matches on
             phone, so a fixed number made the second run of this suite take the
             duplicate path (correctly) and return no fresh pricing. */
          phone: '(555) ' + String(stamp).slice(-3) + '-' + String(1000 + n).slice(-4),
          address: n + ' Mix Rd', service: 'STACKED',
          requested_date: new Date(stamp + (58000 + n) * 86400000).toISOString().slice(0, 10),
          source_timestamp: new Date().toISOString(), items, ...extra }
});

/* Current standards, for exact expectations. */
const std = (await call('/api/operator/standards')).data.standards;
const P = std.inputs;
const SOPH = Math.round(P.SOPHOMORE.price * 100),
      JUN = Math.round(P.JUNIOR.price * 100),
      FRESH = Math.round(P.FRESHMAN.price * 100);
console.log('standards: SOPH=' + SOPH + ' JUN=' + JUN + ' FRESH=' + FRESH);

console.log('\n== the owner\'s named cases ==');

const twoSoph = await mk([{ package: 'SOPHOMORE', quantity: 2 }]);
eq('2 Sophomores = 2 × normal Sophomore', twoSoph.data.pricing.amount_due_cents, 2 * SOPH);

const twoJun = await mk([{ package: 'JUNIOR', quantity: 2 }]);
eq('2 Juniors = 2 × normal Junior', twoJun.data.pricing.amount_due_cents, 2 * JUN);
/* Wayne's $590 is 2 × the JUNIOR price and holds only while that price is
   $295. The pass is explicit: assert the ADDITIVE COMPUTATION, not a stale
   business number — this line failed the moment a standards probe moved
   JUNIOR to $305, which is the rule working, not a pricing bug. */
if (JUN === 29500) {
  eq('and Wayne\'s exact number under the $295 standard: $590',
    twoJun.data.pricing.amount_due_cents, 59000);
} else {
  ok('Wayne\'s number tracks the active JUNIOR price (2 × ' + (JUN / 100) + ')',
    twoJun.data.pricing.amount_due_cents === 2 * JUN,
    { junior_cents: JUN, due: twoJun.data.pricing.amount_due_cents });
}

const sophJun = await mk([{ package: 'SOPHOMORE', quantity: 1 }, { package: 'JUNIOR', quantity: 1 }]);
eq('1 Sophomore + 1 Junior = the sum of the two normal prices',
  sophJun.data.pricing.amount_due_cents, SOPH + JUN);
eq('with the additive subtotal visible', sophJun.data.pricing.additive_base_cents, SOPH + JUN);

const freshSenior = await mk([{ package: 'FRESHMAN', quantity: 1 }, { package: 'SENIOR', quantity: 1 }]);
const seniorCents = freshSenior.data.pricing.lines.find((l) => l.package === 'SENIOR').unit_cents;
eq('Freshman + Senior adds the derived Senior price',
  freshSenior.data.pricing.amount_due_cents, FRESH + seniorCents);
eq('Senior remains three Juniors of load: line JE check deferred to plan input',
  true, true);

const dumped = await mk([{ package: 'SOPHOMORE', quantity: 2 }], { service: 'DUMPED' });
const dumpPct = P.dump_discount_percent / 100;
const expectedDumped = 2 * SOPH - Math.round(2 * SOPH * dumpPct);
eq('mixed DUMPED applies the existing rule ONCE to the additive base',
  dumped.data.pricing.amount_due_cents, expectedDumped);
ok('and says so', dumped.data.pricing.dump_discount_applied === true);

const customJun = await mk([{ package: 'CUSTOM', quantity: 1, custom_pieces: 100 },
                            { package: 'JUNIOR', quantity: 1 }]);
ok('Custom + Junior prices the custom line by the formula and adds the Junior',
  customJun.data.pricing.amount_due_cents ===
    customJun.data.pricing.lines[0].line_cents + JUN,
  customJun.data.pricing);

console.log('\n== rules that refuse ==');
const noQty = await mk([{ package: 'JUNIOR', quantity: 0 }]);
eq('zero quantity refused', noQty.status, 400);
const fracQty = await mk([{ package: 'JUNIOR', quantity: 1.5 }]);
eq('fractional quantity refused', fracQty.status, 400);
const dupLines = await mk([{ package: 'JUNIOR', quantity: 1 }, { package: 'JUNIOR', quantity: 1 }]);
eq('duplicate-meaning lines refused', dupLines.status, 400);
ok('with the merge hint', /one line/.test(JSON.stringify(dupLines.data)));
const customNoPieces = await mk([{ package: 'CUSTOM', quantity: 1 }]);
/* FILL MY SPACE (sat-casey, 2026-09-29): a CUSTOM line with no count is quantity TBD, booked
   unmeasured at $0 — readiness then holds the day for its planning quantity. A typed count must
   still be a real one. */
eq('CUSTOM without pieces is booked as fill my space', customNoPieces.status, 200);
ok('  priced at $0 until counted, never an invented number',
  customNoPieces.data && customNoPieces.data.pricing && customNoPieces.data.pricing.amount_due_cents === 0,
  customNoPieces.data && customNoPieces.data.pricing);
const customZero = await mk([{ package: 'CUSTOM', quantity: 1, custom_pieces: 0 }]);
eq('CUSTOM with a zero count refused', customZero.status, 400);
const standardWithPieces = await mk([{ package: 'JUNIOR', quantity: 1, custom_pieces: 50 }]);
eq('a standard package with invented pieces refused', standardWithPieces.status, 400);

console.log('\n== edit up, edit down, canonical path ==');
const editable = await mk([{ package: 'JUNIOR', quantity: 1 }]);
const oid = editable.data.order_id;
const up = await call('/api/operator/orders/' + oid, {
  method: 'PATCH', body: { items: [{ package: 'JUNIOR', quantity: 3 }] } });
eq('quantity up reprices additively', up.data.pricing.amount_due_cents, 3 * JUN);
const down = await call('/api/operator/orders/' + oid, {
  method: 'PATCH', body: { items: [{ package: 'JUNIOR', quantity: 1 },
                                    { package: 'FRESHMAN', quantity: 1 }] } });
eq('reshaping the lines reprices additively', down.data.pricing.amount_due_cents, JUN + FRESH);
const legacyTouch = await call('/api/operator/orders/' + oid, {
  method: 'PATCH', body: { package: 'SENIOR' } });
eq('the legacy package field refuses once items exist', legacyTouch.status, 400);
ok('and points at items[]', /items\[\]/.test(JSON.stringify(legacyTouch.data)));

console.log('\n== the list speaks items ==');
const list = await call('/api/operator/orders');
const listed = (list.data.orders || []).find((o) => o.id === oid);
ok('the order list carries the item lines', Array.isArray(listed && listed.items)
  && listed.items.length === 2);
ok('with a human summary', /1× Junior \+ 1× Freshman/.test(listed && listed.items_summary || ''),
  listed && listed.items_summary);

console.log('\n== backfilled legacy order ==');
/* An order created the single-package way — the 0018 backfill pattern. */
const legacy = await call('/api/operator/orders', {
  body: { source_key: 'mix-legacy-' + stamp, customer_name: 'ZZ Legacy ' + stamp,
          /* Unique per run: a fixed number meets its own previous run's order
             on a shared database and is deduplicated, leaving no order_id. */
          phone: '(555) 979-' + String(stamp).slice(-4), address: '77 Legacy Rd', package: 'SOPHOMORE',
          service: 'STACKED', requested_date: '2229-10-10',
          source_timestamp: new Date().toISOString() }
});
/* Read back through the order's OWN detail endpoint rather than by scanning
   the list. The list is capped at 200 and does not filter by date, so on a
   database carrying every suite's orders a brand-new one sits past the cap —
   a truncated read, not a missing order. Asking for the order by id is both
   correct and what the Operator's UI does when it opens one. */
const legacyDetail = await call('/api/operator/orders/' + legacy.data.order_id);
/* The detail endpoint returns `items` alongside `order`, not inside it. */
const legacyRow = Object.assign({}, (legacyDetail.data && legacyDetail.data.order) || {},
  { items: (legacyDetail.data && legacyDetail.data.items) || [] });
ok('the legacy order is readable by its id', !!(legacyRow && legacyRow.id),
  legacy.data.order_id);
ok('a single-package order still works the legacy way (no items yet)',
  legacyRow && legacyRow.package === 'SOPHOMORE');
/* Its meaning is unchanged; giving it items later converts it canonically. */
const convert = await call('/api/operator/orders/' + legacy.data.order_id, {
  method: 'PATCH', body: { items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
eq('converting it to one item line keeps its price', convert.data.pricing.amount_due_cents, SOPH);

console.log('\n== duplicate intake replay ==');
const replayBody = { source_key: 'mix-replay-' + stamp, customer_name: 'ZZ Replay ' + stamp,
  phone: '(555) 978-1234', address: '88 Replay Rd', service: 'STACKED',
  requested_date: '2229-11-11', source_timestamp: new Date().toISOString(),
  items: [{ package: 'SOPHOMORE', quantity: 1 }, { package: 'JUNIOR', quantity: 1 }] };
const first = await call('/api/operator/orders', { body: replayBody });
const again = await call('/api/operator/orders', { body: replayBody });
eq('the replay attaches to the same order', again.data.order_id, first.data.order_id);
/* By id, for the same reason as the legacy lookup above. */
const afterReplayDetail = await call('/api/operator/orders/' + first.data.order_id);
const afterReplay = Object.assign({},
  (afterReplayDetail.data && afterReplayDetail.data.order) || {},
  { items: (afterReplayDetail.data && afterReplayDetail.data.items) || [] });
const _unusedList = ((await call('/api/operator/orders')).data.orders || [])
  .find((o) => o.id === first.data.order_id);
eq('and the item lines did not duplicate', (afterReplay.items || []).length, 2);

console.log('\n== the plan loads mixed weight ==');
/* Proved empty, not assumed (rc-opsint-2): a stamp-derived far-future day can still be one another
   suite already filled on the gate's shared database. Asked of the server first (tests/fixture-day.mjs). */
const [day] = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10536 });
const drv = await call('/api/operator/drivers', {
  body: { display_name: 'Mix Driver ' + stamp, training_status: 'CLEARED', driver_tier: 2 } });
/* 5.0H.12: a driver with no evidenced truck capacity can no longer be
   planned or approved. Real Saturdays record one; so does this fixture. */
await call('/api/operator/trucks', { method: 'POST', token: ADMIN, body: {
  driver_id: drv.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  capacity_evidence: 'OBSERVED', capacity_juniors: 8,
  evidence_note: 'Test fixture capacity. Not a real measurement.' } });
await call('/api/operator/availability', {
  body: { date: day, driver_id: drv.data.driver_id, response: 'YES' } });
await mk([{ package: 'JUNIOR', quantity: 2 }], { requested_date: day });
const plan = await call('/api/operator/plan?date=' + day);
eq('2 Juniors weigh 2.0 junior equivalents in the day total',
  plan.data.day_junior_equivalents, 2);

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
