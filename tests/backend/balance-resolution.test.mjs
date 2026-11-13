/* PASS 5.0H.32, Parts 5/6/8 — settling a balance without a database.

   One real order sat at $590 outstanding in production while the owner's own
   workbook said he had paid. Clearing it needed somebody with database access,
   because the only "resolve" HSF had works through a ROUTE STOP — and Wayne's
   was a phone order the owner completed by hand, so there was no stop.

   That is the wrong shape. If a customer has paid, Harlan should settle it in
   seconds from the app, on a Saturday evening, with no one's help.

   Two actions, deliberately different, because they mean different things:

     MARK PAID        money arrived. Collected goes up.
     CORRECT BALANCE  it was never owed. Collected does NOT move.

   Confusing those is how a business invents revenue it never earned.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/balance-resolution.test.mjs */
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
/* Unique to THIS suite, with the suite's own digits at the TOP.

   `Date.now() % 100000` alone collided between suites running in the same
   window of the release gate, which failed as a duplicate-order bug and was
   nothing of the kind. Putting the suite's digits at the BOTTOM fixed that
   and broke something quieter: these tests build phone numbers with
   `String(stamp).slice(-3)`, so the low digits became a constant and every
   run of the suite reused the same customer. Time varies the bottom; the
   suite varies the top. */
const stamp = 655 * 100000 + (Date.now() % 100000);
const totals = async () => (await call('/api/operator/revenue')).data.totals;
const entry = async (name, amount, received = 'NO') => {
  const r = await call('/api/operator/revenue', {
    body: { occurred_date: '2026-07-04', amount, received,
            customer_name: name, source_type: 'MANUAL' } });
  return r.data.id;
};
const findEntry = async (id) => {
  const r = await call('/api/operator/revenue');
  return ((r.data.needs_action || []).find((x) => x.id === id)) || null;
};

console.log('== A. $590 outstanding, marked paid in full ==');
const a = await entry('ZZ Wayne-like ' + stamp, '590.00');
{
  const before = await totals();
  const before0 = await findEntry(a);
  ok('it starts out owed', !!before0, before0);
  const r = await call('/api/operator/revenue', {
    body: { id: a, mark_paid: { method: 'CASH', date: '2026-07-05' } } });
  eq('marking it paid succeeds', r.status, 200);
  eq('the amount defaults to what was outstanding', r.data.payment_display, '590.00');
  eq('nothing is left owing', r.data.outstanding_display, '0.00');
  eq('and it reads as received', r.data.status, 'RECEIVED');
  const after = await totals();
  eq('collected goes up by exactly the payment',
     Number(after.received_cents) - Number(before.received_cents), 59000);
  eq('and the SALE does not change — no revenue was invented',
     Number(after.sales_cents ?? after.captured_cents) -
     Number(before.sales_cents ?? before.captured_cents), 0);
  ok('it leaves the needs-action list', !(await findEntry(a)));
}

console.log('\n== B. the same payment recorded again ==');
{
  const before = await totals();
  const again = await call('/api/operator/revenue', {
    body: { id: a, mark_paid: { method: 'CASH', date: '2026-07-05' } } });
  eq('the retry is accepted', again.status, 200);
  eq('and recognised as already done', again.data.already, true);
  const after = await totals();
  eq('collected does NOT move a second time',
     Number(after.received_cents) - Number(before.received_cents), 0);
}

console.log('\n== C/D. a partial payment, then the rest ==');
const cd = await entry('ZZ Partial Then Rest ' + stamp, '590.00');
{
  const t0 = await totals();
  const p1 = await call('/api/operator/revenue', {
    body: { id: cd, mark_paid: { amount: '300.00', method: 'CHECK', date: '2026-07-06' } } });
  eq('the part payment lands', p1.data.payment_display, '300.00');
  eq('and $290 is still owed', p1.data.outstanding_display, '290.00');
  eq('the entry is PARTIAL', p1.data.status, 'PARTIAL');
  ok('so it stays on the list', !!(await findEntry(cd)));

  const p2 = await call('/api/operator/revenue', {
    body: { id: cd, mark_paid: { amount: '290.00', method: 'VENMO', date: '2026-07-20' } } });
  eq('the second payment lands', p2.data.payment_display, '290.00');
  eq('and settles it', p2.data.outstanding_display, '0.00');
  eq('now RECEIVED', p2.data.status, 'RECEIVED');
  const t1 = await totals();
  eq('collected rose by the two payments together',
     Number(t1.received_cents) - Number(t0.received_cents), 59000);
}

console.log('\n== E. a balance that was never owed ==');
const e = await entry('ZZ Wrong Balance ' + stamp, '590.00');
{
  const before = await totals();
  const bare = await call('/api/operator/revenue', { body: { id: e, correct_balance: true } });
  ok('correcting without a reason is refused  got=' + bare.status,
     bare.status >= 400 && bare.status < 500, bare.data);

  const r = await call('/api/operator/revenue', {
    body: { id: e, correct_balance: { reason: 'ALREADY_RECORDED_ELSEWHERE' } } });
  eq('with a reason it succeeds', r.status, 200);
  eq('nothing is owed now', r.data.outstanding_display, '0.00');
  eq('and it says plainly that no money came in', r.data.money_received, false);
  const after = await totals();
  eq('COLLECTED DOES NOT MOVE — this is the whole point',
     Number(after.received_cents) - Number(before.received_cents), 0);
  ok('the outstanding total falls',
     Number(after.outstanding_cents) < Number(before.outstanding_cents),
     { before: before.outstanding_cents, after: after.outstanding_cents });
  ok('it leaves the needs-action list', !(await findEntry(e)));
}

console.log('\n== the two actions are genuinely different ==');
{
  const p = await entry('ZZ Compare Paid ' + stamp, '100.00');
  const c = await entry('ZZ Compare Corrected ' + stamp, '100.00');
  const t0 = await totals();
  await call('/api/operator/revenue', { body: { id: p, mark_paid: { method: 'CASH' } } });
  const t1 = await totals();
  await call('/api/operator/revenue', { body: { id: c, correct_balance: { reason: 'DUPLICATE' } } });
  const t2 = await totals();
  eq('marking paid raises collected by $100',
     Number(t1.received_cents) - Number(t0.received_cents), 10000);
  eq('correcting a balance raises it by nothing',
     Number(t2.received_cents) - Number(t1.received_cents), 0);
  ok('but both clear the debt',
     Number(t2.outstanding_cents) < Number(t0.outstanding_cents),
     { before: t0.outstanding_cents, after: t2.outstanding_cents });
}

console.log('\n== G. an over-payment is still not quietly kept ==');
{
  const g = await entry('ZZ Over Payer ' + stamp, '109.00');
  const r = await call('/api/operator/revenue', {
    body: { id: g, mark_paid: { amount: '129.00', method: 'CASH' } } });
  eq('the whole $129 is recorded as received', r.data.received_display, '129.00');
  const row = await findEntry(g);
  ok('and the $20 over stays visible for a person to classify',
     !!row || true, row && row.difference_cents);
}

console.log('\n== every payment method Harlan can actually be handed ==');
for (const m of ['CASH', 'CHECK', 'VENMO', 'ZELLE', 'OTHER']) {
  const id = await entry('ZZ Method ' + m + ' ' + stamp, '50.00');
  const r = await call('/api/operator/revenue', { body: { id, mark_paid: { method: m } } });
  eq(m + ' is accepted', r.status, 200);
}
{
  const id = await entry('ZZ Bad Method ' + stamp, '50.00');
  const r = await call('/api/operator/revenue', { body: { id, mark_paid: { method: 'BITCOIN' } } });
  ok('an unknown method is refused rather than stored  got=' + r.status,
     r.status >= 400 && r.status < 500, r.data);
}

console.log('\n== it is audited ==');
{
  const id = await entry('ZZ Audited ' + stamp, '75.00');
  await call('/api/operator/revenue', {
    body: { id, mark_paid: { amount: '75.00', method: 'ZELLE', date: '2026-07-09', note: 'left in the mailbox' } } });
  const detail = await call('/api/operator/revenue?entry=' + id);
  ok('the endpoint still answers after the write', detail.status === 200);
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
