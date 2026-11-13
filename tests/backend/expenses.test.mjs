/* PASS 5.0H.33, Phase 3 — what HSF spent.

   HSF has always known what it earned and never what it cost. The 2025 expenses
   live in one free-text spreadsheet cell — "$23.02 (rebuilding broken fence),
   $80 (labor), $89.17 (gas)…" — a record nothing can add up.

   The whole design decision is TWO FIELDS. Amount and description. A category
   dropdown, a vendor and a receipt upload turn "chainsaw gas, $46.72" into a
   form, and a form on a Saturday evening does not get filled in. An expense
   that never gets entered is worth less than one with no category.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/expenses.test.mjs */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  if (opts.token !== null) headers.Authorization = 'Bearer ' + (opts.token || ADMIN);
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'), headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
};
const stamp = 331 * 100000 + (Date.now() % 100000);
const add = (amount, description, over = {}) =>
  call('/api/operator/expenses', { body: { amount, description, ...over } });
const listed = async (id) => ((await call('/api/operator/expenses')).data.expenses || [])
  .find((e) => e.id === id) || null;
const total = async () => (await call('/api/operator/expenses')).data.total_cents;

console.log('== the whole normal path: two fields ==');
{
  const r = await add('46.72', 'Chainsaw gas ' + stamp);
  eq('it saves', r.status, 200);
  eq('with the amount kept to the cent', r.data.amount_display, '46.72');
  const row = await listed(r.data.id);
  ok('it is listed', !!row, row);
  eq('and attributed to whoever entered it', !!row.entered_by, true);
  ok('with a timestamp', !!row.occurred_at, row && row.occurred_at);
}

console.log('\n== amounts that are not amounts ==');
for (const [bad, why] of [['0', 'zero'], ['0.00', 'zero with cents'],
                          ['-5.00', 'negative'], ['abc', 'not a number'], ['', 'blank']]) {
  const r = await add(bad, 'Rejected ' + why + ' ' + stamp);
  ok(why + ' is refused  got=' + r.status, r.status >= 400 && r.status < 500, r.data);
}
{
  const r = await call('/api/operator/expenses', { body: { amount: '10.00', description: '   ' } });
  ok('an expense with no description is refused  got=' + r.status,
     r.status >= 400 && r.status < 500, r.data);
  ok('and the message says why it matters',
     /March|mean nothing|what was it/i.test(JSON.stringify(r.data)), r.data);
}

console.log('\n== cents survive ==');
{
  const r = await add('0.99', 'Ninety-nine cents ' + stamp);
  eq('a sub-dollar expense is fine', r.data.amount_display, '0.99');
  const r2 = await add('1234.05', 'Big one ' + stamp);
  eq('and a big one keeps its cents', r2.data.amount_display, '1234.05');
}

console.log('\n== a double tap is not two purchases ==');
{
  const before = await total();
  const a = await add('46.72', 'Double tap ' + stamp);
  const b = await add('46.72', 'Double tap ' + stamp);
  const after = await total();
  eq('the second is recognised as the same one', b.data.already, true);
  eq('and they are the same record', b.data.id, a.data.id);
  eq('spending rose by ONE expense', after - before, 4672);
}

console.log('\n== correcting a mistake keeps the mistake ==');
{
  const r = await add('4672.00', 'Chainsaw gas typo ' + stamp);
  const bare = await call('/api/operator/expenses', { body: { id: r.data.id, correct: {} } });
  ok('correcting without a reason is refused  got=' + bare.status,
     bare.status >= 400 && bare.status < 500, bare.data);

  const fixed = await call('/api/operator/expenses', {
    body: { id: r.data.id, correct: { amount: '46.72', reason: 'Typed the decimal wrong' } } });
  eq('the correction takes', fixed.status, 200);
  eq('the amount is now right', fixed.data.amount_display, '46.72');
  eq('and what was there before is kept', fixed.data.was_display, '4672.00');
  const row = await listed(r.data.id);
  eq('the list shows it as corrected', row.status, 'CORRECTED');
  eq('and still shows the original', row.was_display, '4672.00');

  /* Correcting twice must not overwrite the original with the first fix. */
  await call('/api/operator/expenses', {
    body: { id: r.data.id, correct: { amount: '45.00', reason: 'Second look at the receipt' } } });
  const again = await listed(r.data.id);
  eq('a second correction still remembers the FIRST value', again.was_display, '4672.00');
  eq('and shows the newest amount', again.amount_display, '45.00');
}

console.log('\n== voiding keeps the row and stops the money ==');
{
  const r = await add('88.00', 'Not actually ours ' + stamp);
  const before = await total();
  const bare = await call('/api/operator/expenses', { body: { id: r.data.id, void: {} } });
  ok('voiding without a reason is refused  got=' + bare.status,
     bare.status >= 400 && bare.status < 500, bare.data);

  const v = await call('/api/operator/expenses', {
    body: { id: r.data.id, void: { reason: 'This was a personal purchase' } } });
  eq('it voids', v.data.voided, true);
  const after = await total();
  eq('and stops counting as money spent', before - after, 8800);
  const row = await listed(r.data.id);
  ok('but the row is still there', !!row, row);
  eq('marked void', row.status, 'VOID');
  ok('with the reason', /personal purchase/.test(row.void_reason || ''), row.void_reason);

  const again = await call('/api/operator/expenses', {
    body: { id: r.data.id, void: { reason: 'again' } } });
  eq('voiding twice is harmless', again.data.already, true);
  eq('and does not move the total again', await total(), after);
}

console.log('\n== expenses are not revenue, and never touch a customer ==');
{
  const money = await call('/api/operator/revenue');
  const beforeSales = Number(money.data.totals.sales_cents ?? money.data.totals.captured_cents);
  const beforeRecv = Number(money.data.totals.received_cents);
  const beforeOut = Number(money.data.totals.outstanding_cents);
  await add('250.00', 'A big load of chain oil ' + stamp);
  const after = await call('/api/operator/revenue');
  eq('revenue is untouched',
     Number(after.data.totals.sales_cents ?? after.data.totals.captured_cents), beforeSales);
  eq('collected is untouched', Number(after.data.totals.received_cents), beforeRecv);
  eq('and no customer suddenly owes anything',
     Number(after.data.totals.outstanding_cents), beforeOut);
}

console.log('\n== and it is never called profit ==');
{
  const r = await call('/api/operator/expenses');
  eq('the figure is named for what it is', r.data.label, 'Recorded expenses');
  ok('and says it is not the whole cost of the business',
     /not a complete cost/i.test(r.data.basis || ''), r.data.basis);
  ok('the word "profit" appears nowhere',
     !/profit/i.test(JSON.stringify(r.data)), 'found profit in the payload');
}

console.log('\n== it needs an operator ==');
{
  const r = await call('/api/operator/expenses', { token: null, body: { amount: '5.00', description: 'x' } });
  ok('an unauthenticated write is refused  got=' + r.status, r.status === 401 || r.status === 403, r.data);
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
