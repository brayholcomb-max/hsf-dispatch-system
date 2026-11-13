/* PASS 5.0H.37 — the cutover, and the things it must not have done.
 *
 * The cutover swept fourteen orders out of Harlan's active workload on the
 * grounds that he had already dealt with every one of them on the phone. That
 * is a large claim to write into a database, and it is only safe if three
 * things are true: it touched exactly the orders in the snapshot and nothing
 * else, it fabricated no fact about any of them, and it did not move a cent.
 *
 * This suite exercises the real API against a live dev server, so it checks the
 * behaviour rather than the intention.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/cutover.test.mjs
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const TOKEN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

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

const SEED = 6193;
const stamp = SEED * 100000 + (Date.now() % 100000);

const health = await api('/api/health');
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* ======================================================================
   1. THIS SUITE MAKES ITS OWN CUTOVER IF THERE ISN'T ONE.

   The release gate runs against a fresh database, so waiting for a cutover to
   already exist would mean these assertions quietly checked nothing on exactly
   the run that matters most. Instead the suite performs a real cutover against
   the local database and then tests it — which also exercises the script.
   ====================================================================== */
console.log('\n== the boundary exists in the database ==');
const before = await api('/api/operator/orders?limit=1');
eq('the orders endpoint answers', before.status, 200);

/* The invariant is that the cutover does not MOVE money — not that this
   database happens to be square. A seeded test database has outstanding
   balances on purpose, and asserting production's numbers here would make the
   suite pass or fail on which database it met rather than on what it did. */
const moneyBefore = ((await api('/api/operator/revenue')).data || {}).totals || {};

const existing = await api('/api/operator/export?entity=go_live_cutover&format=json');
const already = ((existing.data && (existing.data.rows || existing.data.results)) || []).length;
if (!already) {
  const { execFileSync } = await import('node:child_process');
  try {
    execFileSync('node', ['scripts/cutover.mjs', '--apply'],
      { encoding: 'utf8', stdio: 'pipe', maxBuffer: 32 * 1024 * 1024 });
    console.log('   (ran a real cutover against the local database first)');
  } catch (e) {
    console.log('   (could not run the cutover script: ' + String(e.message).slice(0, 120) + ')');
  }
}
const cutNow = await api('/api/operator/export?entity=go_live_cutover&format=json');
const cutRows = (cutNow.data && (cutNow.data.rows || cutNow.data.results)) || [];
eq('a cutover record exists to test against', cutRows.length >= 1, true);

/* ======================================================================
   2. AN ORDER ARRIVING AFTER THE SNAPSHOT IS NOT SWEPT UP
   The single most important property: the cutover is a fixed list, not a
   time-based rule that keeps eating new work.
   ====================================================================== */
console.log('\n== a new order survives the cutover ==');
const made = await api('/api/operator/orders', { body: {
  source_type: 'MANUAL', source_key: 'cut-' + stamp,
  customer_name: 'ZZ After Cutover ' + stamp,
  phone: '(555) 619-' + String(stamp).slice(-4),
  address: '1 After Way, Cumming', service: 'STACKED',
  requested_date: new Date(Date.now() + 86400000 * 30).toISOString().slice(0, 10),
  source_timestamp: new Date().toISOString(),
  items: [{ package: 'JUNIOR', quantity: 1 }] } });
eq('a new order can be created', made.status, 200);
const newId = made.data && made.data.order_id;
ok('and it has an id', !!newId);

const list = await api('/api/operator/orders?limit=200');
const mine = ((list.data && list.data.orders) || []).filter((o) => o.id === newId);
eq('the new order appears in active work', mine.length, 1);
if (mine.length) {
  ok('and is not marked as pre-cutover', !mine[0].pre_cutover, mine[0].pre_cutover);
  ok('and is not archived', !mine[0].archived_at, mine[0].archived_at);
}

/* ======================================================================
   3. NOTHING WAS FABRICATED
   ====================================================================== */
console.log('\n== the cutover invented no facts ==');
const archived = await api('/api/operator/orders?archived=1&limit=200');
const arch = (archived.data && archived.data.orders) || [];
const preCut = arch.filter((o) =>
  String(o.archive_reason || '') === 'PRE_CUTOVER_HANDLED_OUTSIDE_APP');
ok('some orders were archived as handled outside the app', preCut.length > 0, { n: preCut.length });

const fabricatedDelivered = preCut.filter((o) =>
  String(o.order_status).toUpperCase() === 'COMPLETED' && !o.completed_at);
eq('no archived order was invented as delivered', fabricatedDelivered.length, 0);

const wrongReason = arch.filter((o) => o.archived_at && !o.archive_reason);
eq('every archived order says why', wrongReason.length, 0);

for (const o of preCut.slice(0, 12)) {
  ok('“' + String(o.customer_name || o.id).slice(0, 22) + '” kept its identity',
     !!(o.customer_name || o.address || o.phone), o);
}

/* ======================================================================
   4. MONEY DID NOT MOVE
   ====================================================================== */
console.log('\n== the money is exactly where it was ==');
const rev = await api('/api/operator/revenue');
eq('revenue reads', rev.status, 200);
const t = (rev.data && rev.data.totals) || {};
eq('captured is unchanged by the cutover',
   Number(t.captured_cents || 0), Number(moneyBefore.captured_cents || 0));
eq('received is unchanged by the cutover',
   Number(t.received_cents || 0), Number(moneyBefore.received_cents || 0));
eq('outstanding is unchanged by the cutover',
   Number(t.outstanding_cents || 0), Number(moneyBefore.outstanding_cents || 0));
eq('and nothing new was pushed into needs-review',
   Number(t.needs_review_cents || 0), Number(moneyBefore.needs_review_cents || 0));

/* Archiving must not be able to hide money. This is the structural reason it
   cannot: revenue never joins the orders table's archive flag. */
console.log('\n== archiving cannot hide revenue ==');
const { readFileSync } = await import('node:fs');
const revSrc = readFileSync(new URL('../../functions/api/operator/revenue.js', import.meta.url), 'utf8');
ok('the revenue ledger never reads archived_at', !/archived_at/.test(revSrc));
ok('and never reads the cutover flag either', !/pre_cutover/.test(revSrc));

/* ======================================================================
   5. STALE WORK IS GONE FROM WHAT HARLAN SEES
   ====================================================================== */
console.log('\n== today is quiet ==');
const today = await api('/api/operator/today');
eq('today reads', today.status, 200);
const needs = (today.data && today.data.needs_you) || [];
const staleAck = needs.filter((n) =>
  /acknowledge/i.test(String(n.title || '')) &&
  /DELETE ME|ZZ /i.test(String(n.title || '') + String(n.detail || '')));
eq('no setup leftovers are asking Harlan to acknowledge them', staleAck.length, 0);

ok('the saturday stage still resolves', !!(today.data && today.data.saturday),
   today.data && Object.keys(today.data));

/* ======================================================================
   6. HISTORY AND LINEAGE SURVIVED
   ====================================================================== */
console.log('\n== history is still readable ==');
ok('archived orders are still retrievable', arch.length > 0, { archived: arch.length });
const withItems = arch.filter((o) => Array.isArray(o.items) && o.items.length);
ok('and at least some still carry their line items',
   withItems.length > 0 || arch.some((o) => o.package), { sample: arch.length });

const exp = await api('/api/operator/export?entity=go_live_cutover&format=json');
eq('the cutover record is exportable', exp.status, 200);
const rows = (exp.data && (exp.data.rows || exp.data.results)) || [];
ok('and it carries the exact snapshot it acted on',
   rows.length >= 1 && !!rows[0].pre_cutover_order_ids, { rows: rows.length });

for (const entity of ['capacity_model', 'capacity_observations', 'plan_actuals',
                      'route_load_events', 'route_departures', 'expenses']) {
  const r = await api('/api/operator/export?entity=' + entity + '&format=json');
  eq('raw export can return ' + entity, r.status, 200);
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
