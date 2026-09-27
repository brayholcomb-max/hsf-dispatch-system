/* R2 — MONEY IS COUNTED ONCE, EVEN WHEN A REPLY IS LOST. On a LOCAL dev server.
 *
 * PORTED BY OS1 (field lane) from 0608caf onto the RT2 revenue.js: RT2 already fixed the first-tap
 * double count for MANUAL / PAST_SALE rows; this adds the write key on ADD REVENUE and the no-op on
 * a repeated HSF_REVENUE classify, which RT2 did not have.
 *
 * The lost-reply audit found two ways the money screen could add revenue twice:
 *   1. ADD REVENUE sent no key, so a SAVE whose reply was lost, tapped again, wrote a second line;
 *   2. classifying an overpayment as HSF revenue added the excess to received money on every row that was not an
 *      app delivery — on a MANUAL line (where received already includes it) even the first tap counted it twice,
 *      and a repeated tap added it again on any row.
 *
 *   node tests/backend/revenue-once.test.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', [DB, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 300) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const post = async (body) => { const r = await fetch(API + '/api/operator/revenue', { method: 'POST',
  headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => null) }; };
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const stamp = String(Date.now()).slice(-7);
const rowsNamed = (n) => Number(sql(`SELECT COUNT(*) FROM revenue_entries WHERE customer_name = ${lit(n)}`));
const fig = (id) => sql(`SELECT amount_cents || '/' || received_cents || '/' || COALESCE(difference_class,'') FROM revenue_entries WHERE id = ${lit(id)}`);

console.log('\n== ADD REVENUE: one sheet, one line ==');
{
  const who = 'ZZ Rev Once ' + stamp;
  const body = { occurred_date: '2031-05-03', amount: '120', received: 'YES', payment_method: 'CASH',
    customer_name: who, description: 'rack', source_type: 'MANUAL', write_key: 'rev-test-' + stamp };
  const a = await post(body);
  eq('the first SAVE records it', [a.status, a.data && a.data.added], [200, true]);
  const b = await post(body);
  eq('the same SAVE again (lost reply) is "already"', [b.status, b.data && b.data.already, b.data && b.data.id], [200, true, a.data && a.data.id]);
  eq('  and says the amount', b.data && b.data.amount_display, a.data && a.data.amount_display);
  eq('one line of revenue, not two', rowsNamed(who), 1);

  const other = await post({ ...body, write_key: 'rev-test-other-' + stamp });
  eq('a new sheet (new key) is a new sale', [other.status, rowsNamed(who)], [200, 2]);

  const who2 = 'ZZ Rev Nokey ' + stamp;
  await post({ ...body, customer_name: who2, write_key: undefined });
  await post({ ...body, customer_name: who2, write_key: undefined });
  eq('without a key (older callers) the behaviour is unchanged', rowsNamed(who2), 2);
}

console.log('\n== an overpayment on a manual line is counted once ==');
{
  const who = 'ZZ Rev Over ' + stamp;
  const a = await post({ occurred_date: '2031-05-03', amount: '100', received_amount: '110', payment_method: 'CASH',
    customer_name: who, source_type: 'MANUAL', write_key: 'rev-over-' + stamp });
  const id = a.data && a.data.id;
  eq('the cash handed over is recorded, the extra flagged', fig(id), '10000/11000/UNCLASSIFIED');
  const c1 = await post({ id, classify: 'HSF_REVENUE', note: 'bought a rack' });
  eq('HSF revenue: worth what came in, and NOT $120', [c1.status, fig(id)], [200, '11000/11000/HSF_REVENUE']);
  const c2 = await post({ id, classify: 'HSF_REVENUE', note: 'bought a rack' });
  eq('the same decision again changes nothing', [c2.status, c2.data && c2.data.already, fig(id)], [200, true, '11000/11000/HSF_REVENUE']);
}

console.log('\n== a legacy line, where the extra arrived on top, still gets it — once ==');
{
  const id = 'rev_zzleg' + stamp;
  sql(`INSERT INTO revenue_entries (id, occurred_date, amount_cents, received_cents, status, source_type, customer_name,
         data_mode, created_by, created_at, updated_at, difference_cents, difference_class)
       VALUES (${lit(id)}, '2031-05-03', 10000, 10000, 'RECEIVED', 'LEGACY_REVENUE_TRACK', 'ZZ Rev Legacy ${stamp}',
         'PRODUCTION', 'test', '2031-05-03T12:00:00Z', '2031-05-03T12:00:00Z', 1000, 'UNCLASSIFIED')`);
  await post({ id, classify: 'HSF_REVENUE', note: 'extra on top' });
  eq('the excess is added to the legacy figures', fig(id), '11000/11000/HSF_REVENUE');
  await post({ id, classify: 'HSF_REVENUE', note: 'extra on top' });
  eq('  and a second tap does not add it again', fig(id), '11000/11000/HSF_REVENUE');
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
