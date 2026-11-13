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
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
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
/* ---- OS1 review S4: every reclassification, pure. Revenue counted once, tips never revenue. ---- */
{
  const { reclassifyFigures } = await import('../../functions/_lib/revenue.mjs');
  const CLASSES = ['UNCLASSIFIED', 'DRIVER_TIP', 'HSF_REVENUE', 'OTHER'];
  /* The two totals revenueTotals computes, per row: collected = min(received, amount); tips = a
     DRIVER_TIP excess. */
  const collected = (r) => Math.min(r.received_cents, r.amount_cents);
  const tips = (r) => (r.difference_class === 'DRIVER_TIP' ? r.difference_cents : 0);
  const step = (r, cls) => { const f = reclassifyFigures(r, cls);
    return { ...r, amount_cents: f.amount, received_cents: f.received, difference_class: cls }; };
  const starts = {
    'legacy (the extra arrived on top)': { source_type: 'LEGACY_REVENUE_TRACK', amount_cents: 10000, received_cents: 10000, difference_cents: 1000, difference_class: 'UNCLASSIFIED' },
    'manual (the extra is inside received)': { source_type: 'MANUAL', amount_cents: 10000, received_cents: 11000, difference_cents: 1000, difference_class: 'UNCLASSIFIED' },
    'app delivery': { source_type: 'APP_DELIVERY', amount_cents: 29500, received_cents: 30000, difference_cents: 500, difference_class: 'UNCLASSIFIED' }
  };
  let bad = [];
  for (const [label, start] of Object.entries(starts)) {
    const worth = start.amount_cents, extra = start.difference_cents;
    /* every walk of four decisions: 4^4 = 256 per start */
    const walk = (r, path, depth) => {
      const wantCollected = worth + (r.difference_class === 'HSF_REVENUE' ? extra : 0);
      const wantTips = r.difference_class === 'DRIVER_TIP' ? extra : 0;
      if (collected(r) !== wantCollected || tips(r) !== wantTips) bad.push({ label, path, collected: collected(r), tips: tips(r), wantCollected, wantTips });
      if (depth === 4) return;
      for (const c of CLASSES) walk(step(r, c), path.concat(c), depth + 1);
    };
    walk(start, [], 0);
  }
  if (!bad.length) { passes++; console.log('PASS S4: every walk of four reclassifications, three kinds of row: HSF revenue counts the excess exactly when HSF_REVENUE, a tip never'); }
  else { failures++; console.log('FAIL S4: a reclassification walk broke the invariant  ' + JSON.stringify(bad.slice(0, 3))); }
  const leg = starts['legacy (the extra arrived on top)'];
  const h = step(leg, 'HSF_REVENUE'), t = step(h, 'DRIVER_TIP'), h2 = step(t, 'HSF_REVENUE');
  eq('S4: legacy HSF -> TIP -> HSF lands where one HSF did (not $120)', [h2.amount_cents, h2.received_cents], [h.amount_cents, h.received_cents]);
  eq('S4: HSF -> TIP takes the excess out of HSF revenue', [collected(t), tips(t)], [10000, 1000]);
  ok('S4: a repeated HSF_REVENUE is "already"', reclassifyFigures(h, 'HSF_REVENUE').already === true);
}

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('\nNOT RUN — no dev server'); console.log(`\nPASSED ${passes}   FAILED ${failures}   NOT RUN 1`); process.exit(failures ? 1 : 0);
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

console.log('\n== OS1 review S4: changing one\'s mind moves the money, once, both ways ==');
{
  const yearOf = '2033';
  const totals = async () => { const r = await fetch(API + '/api/operator/revenue?year=' + yearOf,
    { headers: { Authorization: 'Bearer ' + OP } }).then((x) => x.json()); return { c: r.totals.collected_cents, t: r.totals.tips_cents }; };
  const classify = (id, cls) => post({ id, classify: cls, note: 'S4 walk' });
  for (const kind of ['LEGACY_REVENUE_TRACK', 'MANUAL']) {
    const id = 'rev_zzs4' + kind.slice(0, 3).toLowerCase() + stamp;
    const received = kind === 'MANUAL' ? 11000 : 10000;
    const t0 = await totals();
    sql(`INSERT INTO revenue_entries (id, occurred_date, amount_cents, received_cents, status, source_type, customer_name,
           data_mode, created_by, created_at, updated_at, difference_cents, difference_class)
         VALUES (${lit(id)}, '${yearOf}-05-03', 10000, ${received}, 'RECEIVED', ${lit(kind)}, 'ZZ Rev S4 ${stamp}',
           'PRODUCTION', 'test', '${yearOf}-05-03T12:00:00Z', '${yearOf}-05-03T12:00:00Z', 1000, 'UNCLASSIFIED')`);
    const delta = async () => { const t = await totals(); return [t.c - t0.c, t.t - t0.t]; };
    eq(kind + ': unclassified, the $10 is in neither total', await delta(), [10000, 0]);
    await classify(id, 'HSF_REVENUE');
    eq(kind + ': HSF_REVENUE counts it once', await delta(), [11000, 0]);
    await classify(id, 'DRIVER_TIP');
    eq(kind + ': moved to DRIVER_TIP, it leaves HSF revenue and is a tip', await delta(), [10000, 1000]);
    await classify(id, 'HSF_REVENUE');
    eq(kind + ': back to HSF_REVENUE, counted once, not twice', [await delta(), fig(id)], [[11000, 0], '11000/11000/HSF_REVENUE']);
    await classify(id, 'OTHER');
    eq(kind + ': OTHER is neither revenue nor a tip', await delta(), [10000, 0]);
    await classify(id, 'DRIVER_TIP');
    await classify(id, 'DRIVER_TIP');
    eq(kind + ': the same TIP twice is still one tip', await delta(), [10000, 1000]);
  }
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
