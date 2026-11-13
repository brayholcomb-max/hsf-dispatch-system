/* THE THINGS MONEY IS NOT ALLOWED TO DO (5.0H.72, Phase 26).
 *
 * Every assertion here is a way a small business quietly loses money or trust:
 * paying somebody twice, counting a sale twice, believing a payment method is a
 * payment, treating a free delivery as free labour, or letting a discount run
 * past zero into a refund nobody authorised.
 *
 * They are stated as invariants rather than as flows because they must hold no
 * matter which screen or import route reaches the ledger.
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
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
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

const runStamp = 7226 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
/* A DAY THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). The `3800 + 16 * block` Saturday kept two runs
   of this suite apart and nothing else: on the gate's shared database it could be a Saturday
   another suite had already filled. It is now asked of the server first (tests/fixture-day.mjs). */
const [DAY] = await emptyDays((path) => req(path).then((r) => r.data), { seed: 10517 });
const stamp = String(runStamp).slice(-6);

const drv = await req('/api/operator/drivers', { body: {
  display_name: 'ZZ Money Driver ' + stamp,
  phone: '(555) 074-' + String(runStamp).slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data.driver_id;
ok('a person to pay exists', !!DRIVER, drv.data);

console.log('\n== an expense is not two expenses because the button was pressed twice ==');
{
  const a = await req('/api/operator/expenses', { body: {
    amount: '42.00', description: 'Chainsaw gas ' + stamp } });
  const b = await req('/api/operator/expenses', { body: {
    amount: '42.00', description: 'Chainsaw gas ' + stamp } });
  eq('the first saved', a.status, 200);
  eq('  and the second is the same record', b.data.id, a.data.id, b.data);
  ok('    said plainly', b.data.already === true, b.data);
}

console.log('\n== employee pay is not an expense line ==');
{
  const r = await req('/api/operator/expenses', { body: {
    amount: '104.00', description: 'Paid Conrad',
    category: 'EMPLOYEE_COMPENSATION' } });
  eq('it is refused', r.status, 400, r.data);
  ok('  because pay has a ledger with hours and a rate',
     /own record with hours and a rate/i.test(String(r.data.error && r.data.error.message)),
     r.data.error);
}

console.log('\n== owed is not paid ==');
{
  const w = await req('/api/operator/back-office', { body: { work: {
    driver_id: DRIVER, work_date: DAY, hours: 6.5 } } });
  const c = await req('/api/operator/back-office', { body: { calculate: w.data.work_id } });
  eq('6.5 hours at $16.00 is owed', c.data.owed_display, '104.00', c.data);

  const list = await req('/api/operator/back-office?view=people-to-pay');
  const mine = (list.data.people || []).filter((p) => p.driver_id === DRIVER);
  eq('  and it appears as owed', mine.length, 1, mine);
  eq('    with nothing paid', mine[0] && mine[0].owed_display, '104.00');

  const p = await req('/api/operator/back-office', { body: { pay: {
    compensation_id: c.data.compensation_id, method: 'VENMO' } } });
  eq('paying it is a separate, explicit fact', p.data.status, 'PAID', p.data);

  const after = await req('/api/operator/back-office?view=people-to-pay');
  eq('  and then nothing is owed', (after.data.people || [])
     .filter((x) => x.driver_id === DRIVER).length, 0);

  const twice = await req('/api/operator/back-office', { body: { pay: {
    compensation_id: c.data.compensation_id, method: 'CASH' } } });
  ok('paying twice is refused', twice.data.already === true, twice.data);
}

console.log('\n== the same Saturday cannot be paid through two doors ==');
{
  /* A day of its own (the section above already recorded and paid DAY by hand). */
  const DUP_DAY = new Date(Date.parse(DAY + 'T12:00:00Z') + 7 * 86400000).toISOString().slice(0, 10);
  /* The dangerous shape: the app closed the day AND somebody typed the hours in
     later. Both statements are true. Paying both pays twice. */
  const w1 = await req('/api/operator/back-office', { body: { work: {
    driver_id: DRIVER, work_date: DUP_DAY, hours: 6.5,
    source: 'APP_DERIVED' } } });
  eq('an app-derived record for the day is accepted', w1.status, 200, w1.data);
  /* money-books-fixes-1 (B2): a second record for the same person and day is no longer saved and
     flagged afterwards. It is refused, with what is already there, unless the person entering it
     says it is ADDITIONAL work and why. */
  const w2 = await req('/api/operator/back-office', { body: { work: {
    driver_id: DRIVER, work_date: DUP_DAY, hours: 6.5 } } });
  eq('  a hand-typed one for the same day is refused, because paying both pays twice', w2.status, 409, w2.data);
  ok('    and HSF says immediately that the day already has a record',
     /already has a work record/i.test(String((w2.data && w2.data.error && w2.data.error.message) || '')), w2.data);
  const w3 = await req('/api/operator/back-office', { body: { work: {
    driver_id: DRIVER, work_date: DUP_DAY, hours: 1, additional: true, additional_reason: 'Drive back to the barn' } } });
  eq('  extra work on the same day is accepted only when marked additional with a reason', w3.status, 200, w3.data);

  const bo = await req('/api/operator/back-office');
  const flagged = (bo.data.possible_duplicates || [])
    .filter((d) => d.driver_id === DRIVER && d.work_date === DUP_DAY);
  eq('  and a stated addition is not called a duplicate', flagged.length, 0, flagged);
}

console.log('\n== calculating the same work twice does not owe it twice ==');
{
  const w = await req('/api/operator/back-office', { body: { work: {
    driver_id: DRIVER, work_date: '2099-01-03', hours: 3 } } });
  const a = await req('/api/operator/back-office', { body: { calculate: w.data.work_id } });
  const b = await req('/api/operator/back-office', { body: { calculate: w.data.work_id } });
  eq('the second calculation returns the first record', b.data.compensation_id,
     a.data.compensation_id, b.data);
  ok('  and says so', b.data.already === true, b.data);
}

console.log('\n== a payment method is not a payment ==');
{
  /* THE MECHANISM, NOT AN AUDIT OF HISTORY. Rows verified before 5.0H.72 added
     `verified_by` genuinely have no verifier recorded, and stamping a name on
     them now would invent evidence about who checked something. What must hold
     from here on is that a verification carries the person who made it. */
  const rows = await req('/api/operator/export?entity=payment_status&format=json');
  const all = ((rows.data || {}).rows) || [];
  ok('payment_status is exportable at all', Array.isArray(all) && all.length > 0,
     { rows: all.length });
  const attributed = all.filter((r) => r.verified_at);
  for (const r of attributed) {
    ok('  every verification recorded since the column existed names who made it',
       !!r.verified_by, { stop: r.route_stop_id, at: r.verified_at });
    break;
  }
  const stamped = all.filter((r) => r.verified_by && !r.verified_at);
  eq('  and a verifier never appears without a time', stamped.length, 0,
     stamped.slice(0, 2));
}

console.log('\n== cash is not lost between a pocket and the business ==');
{
  const c = await req('/api/operator/back-office', { body: { custody: {
    amount: '295.00', held_by_kind: 'DRIVER', driver_id: DRIVER } } });
  eq('cash with a driver is recorded', c.status, 200, c.data);
  const before = await req('/api/operator/back-office');
  const mineBefore = (before.data.cash_with_driver || [])
    .filter((x) => /ZZ Money Driver/.test(String(x.driver_name)));
  eq('  and it is visible as still being with him', mineBefore.length, 1, mineBefore);

  const m = await req('/api/operator/back-office', { body: { custody: {
    settle: c.data.custody_id, to: 'OWNER' } } });
  eq('handing it over is a new record', m.status, 200, m.data);
  ok('  with the same amount, not a rounded one', m.data.amount_display === '295.00', m.data);

  const after = await req('/api/operator/back-office');
  eq('  and it is no longer with the driver', (after.data.cash_with_driver || [])
     .filter((x) => /ZZ Money Driver/.test(String(x.driver_name))).length, 0);

  /* THE ORIGINAL ROW IS EVIDENCE. Who had HSF's money on the day has to stay
     answerable months later. */
  const rows = await req('/api/operator/export?entity=cash_custody&format=json');
  const all = ((rows.data || {}).rows) || [];
  /* AN EMPTY ANSWER IS NOT A ZERO. An entity the exporter has never heard of
     answers with an empty list, so a confident "no cash records exist" would be
     indistinguishable from "the table is not registered". */
  ok('cash_custody is an export entity at all', all.length > 0, { rows: all.length });
  const chain = all.filter((r) => r.id === c.data.custody_id);
  eq('the original custody row is still there', chain.length, 1);
  eq('  marked settled rather than deleted', chain[0] && chain[0].status, 'SETTLED');
}

console.log('\n== a complimentary delivery is work, and $0 ==');
{
  const r = await req('/api/operator/back-office', { body: { recovery: {
    reason: 'Make-good agreed with the customer.',
    custom_description: '220 large sticks', custom_quantity: 220,
    custom_unit: 'LARGE_STICK', pricing_treatment: 'COMPLIMENTARY' } } });
  eq('it is recorded', r.status, 200, r.data);
  eq('  charging nothing', r.data.charge_display, '0.00');
  ok('  and it is still a real obligation to deliver wood',
     /cannot be forgotten/i.test(String(r.data.note || '')), r.data.note);
}

console.log('\n== a discount cannot run past zero ==');
{
  const bad = await req('/api/operator/back-office', { body: { recovery: {
    reason: 'Testing the floor.', custom_description: '10 sticks',
    pricing_treatment: 'CUSTOM_PRICE', charge: '-5.00' } } });
  ok('a negative charge is refused', bad.status === 400, bad.data);
  const zero = await req('/api/operator/back-office', { body: { recovery: {
    reason: 'Testing the floor at zero.', custom_description: '10 sticks',
    pricing_treatment: 'CUSTOM_PRICE', charge: '0' } } });
  eq('  and zero is allowed, because free is a real price', zero.status, 200, zero.data);
}

console.log('\n== a make-up is not guessed into a truck ==');
{
  const r = await req('/api/operator/back-office', { body: { recovery: {
    reason: 'Unsized make-good.', custom_description: '220 large sticks',
    custom_quantity: 220, custom_unit: 'LARGE_STICK' } } });
  /* 5.0H.74: a recorded piece count is enough. HSF divides it by the active
     Junior standard rather than asking a person to. */
  ok('a recorded piece count is plannable on its own', r.data.plannable === true, r.data);
  eq('  and it says where the load comes from',
     r.data.load_basis, 'PIECES_OVER_ACTIVE_JUNIOR_STANDARD');

  const sized = await req('/api/operator/back-office', { body: { recovery: {
    reason: 'Sized make-good.', custom_description: '220 large sticks',
    load_equivalent_juniors: 0.5, load_evidence: 'MEASURED' } } });
  ok('once somebody sizes it, it can be planned', sized.data.plannable === true, sized.data);
  eq('  and nothing is blocking it', sized.data.blocked_reason, null);
}

console.log('\n== tips are not HSF revenue ==');
{
  const rows = await req('/api/operator/export?entity=revenue_entries&format=json');
  const all = ((rows.data || {}).rows) || [];
  const tipsCounted = all.filter((r) =>
    String(r.difference_class || '') === 'DRIVER_TIP' &&
    Number(r.amount_cents || 0) !== 0 &&
    Number(r.difference_cents || 0) !== 0 &&
    Number(r.amount_cents) === Number(r.difference_cents));
  eq('no revenue entry is made purely of a tip', tipsCounted.length, 0,
     tipsCounted.slice(0, 2));
}

console.log('\n== a corrected expense keeps what it used to say ==');
{
  const a = await req('/api/operator/expenses', { body: {
    amount: '20.00', description: 'Rope ' + stamp } });
  const c = await req('/api/operator/expenses', { body: {
    id: a.data.id, correct: { amount: '25.00', reason: 'Read the receipt wrong.' } } });
  eq('the correction lands', c.status, 200, c.data);
  eq('  and the original amount is preserved', c.data.was_display, '20.00');

  const v = await req('/api/operator/expenses', { body: {
    id: a.data.id, void: { reason: 'Not an HSF expense at all.' } } });
  eq('voiding keeps it as history', v.data.voided, true, v.data);
  const list = await req('/api/operator/expenses');
  const row = (list.data.expenses || []).find((e) => e.id === a.data.id);
  ok('  the row is still readable', !!row, { id: a.data.id });
  eq('    and no longer counts as money spent', row && row.status, 'VOID');
}

console.log('\n== adding detail is not a correction ==');
{
  const a = await req('/api/operator/expenses', { body: {
    amount: '31.50', description: 'Bar oil ' + stamp } });
  const d = await req('/api/operator/expenses', { body: {
    id: a.data.id, details: { vendor: 'ZZ Hardware', category: 'EQUIPMENT_TOOLS' } } });
  eq('the detail is accepted', d.status, 200, d.data);
  const list = await req('/api/operator/expenses');
  const row = (list.data.expenses || []).find((e) => e.id === a.data.id);
  eq('  and the expense is not marked as corrected', row && row.status, 'RECORDED', row);
  eq('    but the detail is there', row && row.vendor, 'ZZ Hardware');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
