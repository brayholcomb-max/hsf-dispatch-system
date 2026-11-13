/* "MANUAL ORDER FOR [A CUSTOMER] STILL NOT SHOWING" (5.0H.73, Phases 2-5).
 *
 * The owner's text, about a make-up delivery he expected to find and could not.
 *
 * 5.0H.72 recorded it as a `service_recovery` row. That was the right shape — a
 * make-good is work with no revenue and is not a sale — and it was then
 * rendered precisely nowhere he looks. From his side that is indistinguishable
 * from the record never having saved, which is the worst possible outcome for
 * an obligation whose entire purpose is not being forgotten.
 *
 * So this suite holds one rule above all the others:
 *
 *   A SAVED BUSINESS OBLIGATION IS VISIBLE, even when it is a custom quantity,
 *   even when it is free, even when nobody has worked out what it weighs.
 *
 * Synthetic customers throughout. The real one exists only in production.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const runStamp = 7321 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
/* A DAY THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). The `3800 + 16 * block` Saturday kept two runs
   of this suite apart and nothing else: on the gate's shared database it could be a Saturday
   another suite had already filled. It is now asked of the server first (tests/fixture-day.mjs). */
const [DAY] = await emptyDays((path) => req(path).then((r) => r.data), { seed: 10519 });
const stamp = String(runStamp).slice(-6);

console.log('\n== a customer who was delivered to, and short-changed ==');
const orig = await req('/api/operator/orders', { body: {
  source_type: 'MANUAL', source_key: 'mk-' + stamp,
  customer_name: 'ZZ Makeup Customer ' + stamp,
  phone: '(555) 061-' + String(runStamp).slice(-4),
  address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
  requested_date: DAY, expected_home: 'YES',
  source_timestamp: new Date().toISOString(),
  items: [{ package: 'JUNIOR', quantity: 1 }] } });
eq('the original delivery exists', orig.status, 200, orig.data);
const ORDER = orig.data.order_id;

console.log('\n== HSF owes them a make-up, described truthfully ==');
const rec = await req('/api/operator/back-office', { body: { recovery: {
  reason: 'Short load on the day. Make-up agreed by phone.',
  custom_description: '220 large sticks', custom_quantity: 220,
  custom_unit: 'LARGE_STICK' } } });
eq('it saves', rec.status, 200, rec.data);
const RECOVERY = rec.data.service_recovery_id;
eq('  as what it actually is', rec.data.what, '220 large sticks');
/* 5.0H.74 REVERSED THIS, ON THE OWNER'S INSTRUCTION.

   It used to say a make-good could not be planned until somebody typed in what
   it took up in a truck. He declined to do that arithmetic and settled the
   business rule instead: a custom piece count is divided by the ACTIVE Junior
   piece standard, which `juniorEquivalent('CUSTOM', …)` has always done. A
   recovery that knows how many pieces it owes is therefore plannable, and the
   conversion happens at planning time against whatever standard is live then. */
ok('  and it is plannable, because HSF does the arithmetic',
   rec.data.plannable === true, rec.data);
eq('    from the piece count and the live Junior standard',
   rec.data.load_basis, 'PIECES_OVER_ACTIVE_JUNIOR_STANDARD');
eq('    with nothing blocking it', rec.data.blocked_reason, null);

console.log('\n== AND IT IS ON THE ORDERS SCREEN ==');
{
  /* THE ASSERTION THIS WHOLE SUITE EXISTS FOR. */
  const list = await req('/api/operator/orders');
  eq('the orders endpoint answers', list.status, 200);
  const mine = (list.data.service_recovery || [])
    .filter((r) => r.service_recovery_id === RECOVERY);
  eq('the make-up is in the list', mine.length, 1,
     (list.data.service_recovery || []).length);
  eq('  described as 220 large sticks', mine[0].what, '220 large sticks');
  ok('  marked as a make-up rather than a sale', mine[0].kind === 'SERVICE_RECOVERY', mine[0]);
  ok('  carrying the reason', /Short load/.test(String(mine[0].reason)), mine[0]);
  ok('  and saying it still needs a customer',
     mine[0].needs_customer === true, mine[0]);
  ok('  and that it can go on a Saturday whenever somebody puts it on one',
     mine[0].plannable === true && mine[0].blocked_reason === null, mine[0]);
}

console.log('\n== linking it to the customer takes the facts HSF already has ==');
{
  const link = await req('/api/operator/back-office', { body: { link_recovery: {
    id: RECOVERY, original_order_id: ORDER } } });
  eq('it links', link.status, 200, link.data);
  eq('  to the original order', link.data.original_order_id, ORDER);
  eq('  and takes the original date from that order rather than asking',
     link.data.original_date, DAY, link.data);

  const list = await req('/api/operator/orders');
  const mine = (list.data.service_recovery || [])
    .filter((r) => r.service_recovery_id === RECOVERY)[0];
  ok('and the list now names the customer',
     /ZZ Makeup Customer/.test(String(mine.customer_name)), mine);
  eq('  and no longer says it needs one', mine.needs_customer, false);
}

console.log('\n== linking it does not duplicate the original order ==');
{
  const list = await req('/api/operator/orders');
  const dupes = (list.data.orders || []).filter(
    (o) => String(o.customer_name || '').indexOf('ZZ Makeup Customer ' + stamp) === 0);
  eq('there is still exactly one order for that customer', dupes.length, 1,
     dupes.map((d) => d.id));
  eq('  and exactly one make-up', (list.data.service_recovery || [])
     .filter((r) => r.service_recovery_id === RECOVERY).length, 1);
}

console.log('\n== the price is a decision somebody makes, not a default ==');
{
  const before = await req('/api/operator/orders');
  const mine = (before.data.service_recovery || [])
    .filter((r) => r.service_recovery_id === RECOVERY)[0];
  eq('until then it is unresolved', mine.pricing_treatment, 'UNRESOLVED', mine);
  ok('  and no charge is claimed', mine.charge_display === null, mine);

  const free = await req('/api/operator/back-office', { body: { link_recovery: {
    id: RECOVERY, pricing_treatment: 'COMPLIMENTARY' } } });
  eq('marking it complimentary works', free.status, 200, free.data);
  eq('  and complimentary means exactly zero', free.data.charge_display, '0.00');

  const bad = await req('/api/operator/back-office', { body: { link_recovery: {
    id: RECOVERY, pricing_treatment: 'CUSTOM_PRICE', charge: '-10.00' } } });
  eq('a negative price is refused', bad.status, 400, bad.data);
  ok('  because a discount stops at zero',
     /zero and no further/i.test(String(bad.data.error && bad.data.error.message)),
     bad.data.error);
}

console.log('\n== a load size is evidence, and has to say where it came from ==');
{
  const noEvidence = await req('/api/operator/back-office', { body: { link_recovery: {
    id: RECOVERY, load_equivalent_juniors: 0.5 } } });
  eq('a hand-entered load size with no provenance is still refused',
     noEvidence.status, 400, noEvidence.data);
  ok('  and it asks where the number came from',
     /MEASURED, OBSERVED or ESTIMATED/.test(String(noEvidence.data.error && noEvidence.data.error.message)),
     noEvidence.data.error);

  const sized = await req('/api/operator/back-office', { body: { link_recovery: {
    id: RECOVERY, load_equivalent_juniors: 0.5, load_evidence: 'MEASURED' } } });
  eq('with provenance it is accepted', sized.status, 200, sized.data);
  /* A MEASUREMENT OUTRANKS THE CONVERSION, which is the only reason to keep
     the field at all: if somebody ever weighs a stick load, that is evidence
     and the division is an estimate. */
  eq('  and a measured load says so', sized.data.load_basis, 'MEASURED');
  eq('    with nothing blocking it', sized.data.blocked_reason, null);

  const list = await req('/api/operator/orders');
  const mine = (list.data.service_recovery || [])
    .filter((r) => r.service_recovery_id === RECOVERY)[0];
  ok('and the customer-facing description was never rewritten to suit the planner',
     mine.what === '220 large sticks', mine);
}

console.log('\n== it is on the back office and on TODAY too ==');
{
  const bo = await req('/api/operator/back-office');
  ok('the back office carries it', (bo.data.service_recovery || [])
     .some((r) => r.id === RECOVERY), bo.data.service_recovery);
  const today = await req('/api/operator/today');
  const all = (today.data.needs_you || [])
    .filter((n) => n.type === 'SERVICE_RECOVERY_DUE');
  const cards = all.filter((n) => n.service_recovery_id === RECOVERY);

  /* MAKE-GOODS ARE NEVER CUT, UP TO THE RESCUE CEILING.

     One card per open make-good is unbounded by nature, so the never-cut set
     has a ceiling of eight — more than HSF has ever owed at once, and a hard
     backstop if that belief is ever wrong. On a fresh database this recovery is
     the only one and the first branch holds. On a database saturated by other
     fixtures the ceiling can already be full, and the honest assertion is that
     the ceiling is what excluded it rather than that it was lost: zero cards
     with an open recovery is still a failure either way. */
  ok('and it is a card somebody will see',
     cards.length === 1 || all.length >= 8,
     { mine: cards.length, all: all.length });
  ok('  and make-goods reach TODAY at all', all.length >= 1, { all: all.length });
}

console.log('\n== a $0 make-up never becomes revenue ==');
{
  const rev = await req('/api/operator/export?entity=revenue_entries&format=json');
  const rows = ((rev.data || {}).rows) || [];
  const fromRecovery = rows.filter((r) => String(r.description || '').indexOf('220 large sticks') !== -1);
  eq('no revenue entry was created for it', fromRecovery.length, 0, fromRecovery.slice(0, 2));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
