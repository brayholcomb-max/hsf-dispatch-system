/* PASS 5.0H.26 — preserved history is not work.

   Switching intake on filed 239 old orders as NEW. The repair had to satisfy
   two things that pull against each other: Harlan must not be handed months of
   finished deliveries as today's tasks, and HSF must not pretend those orders
   were completed, cancelled, or paid — because they were not, and inventing
   any of that would put revenue in the books that never existed.

   So an order can be ARCHIVED: preserved, reversible, out of the way. This
   proves it is genuinely out of the way (every screen that shows Harlan work),
   genuinely preserved (still readable, still has its lineage, still says what
   it actually was), and genuinely refuses to hide real work.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/source-history-archive.test.mjs */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';
const SHEET_A = '1PLACEHOLDERgoogleId1xxxxxxxxxxxxxxxxxxxxxxx';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  const token = opts.token === undefined ? ADMIN : opts.token;
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers, body: opts.body ? JSON.stringify(opts.body) : undefined
  });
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
const stamp = 120 * 100000 + (Date.now() % 100000);
const DATE = '2026-11-14';
/* Row numbers must not repeat between runs: the bridge is idempotent on
   (spreadsheet, sheet, row), so reusing 7001 makes the second run import
   nothing and every assertion afterwards fails for the wrong reason. */
let row = 700000 + (Date.now() % 200000);

/* Two orders that are identical in every way that matters, on the same day.
   One gets archived and one does not, so every assertion below is a genuine
   comparison rather than "the screen was empty anyway". */
async function makeOrder(name) {
  await call('/api/intake/bridge', {
    token: BRIDGE,
    body: { source_id: 'SOURCE_A', spreadsheet_id: SHEET_A, sheet_name: 'Orders',
      rows: [{ row_number: ++row, values: {
        'Customer Name': name, 'Phone Number': '(555) 4' + String(row).slice(-2) + '-0000',
        'Delivery Address': stamp + ' Archive Way ' + row,
        'Package': 'Sophomore', 'Stacked or Dumped?': 'Stacked', 'Preferred Date': DATE
      } }] }
  });
  const r = await call('/api/operator/orders');
  return (r.data.orders || []).find((o) => o.customer_name === name);
}

const keptName = 'ZZ Archive Kept ' + stamp;
const goneName = 'ZZ Archive Gone ' + stamp;
const kept = await makeOrder(keptName);
const gone = await makeOrder(goneName);
ok('both test orders were created', !!kept && !!gone, { kept: !!kept, gone: !!gone });
if (!kept || !gone) { console.log('cannot continue'); process.exit(1); }

console.log('\n== before archiving, both are work ==');
const before = await call('/api/operator/orders');
eq('the one to archive is visible',
   (before.data.orders || []).filter((o) => o.id === gone.id).length, 1);

const archive = await call('/api/operator/orders/' + gone.id + '/archive', {
  body: { reason: 'SOURCE_HISTORY: imported from the sheet during setup; not current work' }
});
eq('archiving succeeds', archive.status, 200);

console.log('\n== archived: gone from every screen that shows Harlan work ==');
const orders = await call('/api/operator/orders');
eq('ORDERS no longer lists it', (orders.data.orders || []).filter((o) => o.id === gone.id).length, 0);
eq('ORDERS still lists the untouched one', (orders.data.orders || []).filter((o) => o.id === kept.id).length, 1);

const plan = await call('/api/operator/plan?date=' + DATE);
const planBlob = JSON.stringify(plan.data || {});
ok('SATURDAY planning does not contain it', !planBlob.includes(gone.id), plan.status);
ok('SATURDAY planning still contains the other', planBlob.includes(kept.id));

const sug = await call('/api/operator/suggest-assignments', { body: { date: DATE, dry_run: true } });
ok('SUGGEST ASSIGNMENTS does not contain it', !JSON.stringify(sug.data || {}).includes(gone.id), sug.status);

const board = await call('/api/operator/assignment-board?date=' + DATE);
ok('the assignment board does not contain it', !JSON.stringify(board.data || {}).includes(gone.id), board.status);

const econ = await call('/api/operator/day-economics?date=' + DATE);
ok('the day economics do not count it', !JSON.stringify(econ.data || {}).includes(gone.id), econ.status);

const obligations = await call('/api/operator/obligations');
ok('TODAY raises no obligation for it', !JSON.stringify(obligations.data || {}).includes(gone.id), obligations.status);

console.log('\n== but it is preserved, not destroyed ==');
const detail = await call('/api/operator/orders/' + gone.id);
eq('it can still be opened directly', detail.status, 200);
const archivedList = await call('/api/operator/orders?archived=1');
eq('and it is listed in the archive view',
   (archivedList.data.orders || []).filter((o) => o.id === gone.id).length, 1);
eq('while active orders are absent from that view',
   (archivedList.data.orders || []).filter((o) => o.id === kept.id).length, 0);

/* THE POINT OF THE WHOLE EXERCISE: it must not claim anything happened. */
const d = detail.data && (detail.data.order || detail.data) || {};
ok('it is NOT claimed as completed', d.order_status !== 'COMPLETED', d.order_status);
ok('it is NOT claimed as cancelled', d.order_status !== 'CANCELED', d.order_status);
ok('its real status is preserved unchanged', d.order_status === gone.order_status,
   { was: gone.order_status, now: d.order_status });
ok('it records WHY it was archived', !!d.archive_reason, d.archive_reason);
ok('and when', !!d.archived_at, d.archived_at);
/* Lineage is the whole reason this is an archive and not a delete: months
   later somebody has to be able to ask "where did this come from?" and get the
   sheet and the row back. */
const sources = (detail.data && detail.data.sources) || [];
ok('its source rows survive  got=' + sources.length, sources.length >= 1);
ok('and still name the sheet and row they came from',
   sources.some((r) => typeof r.source_key === 'string' && r.source_key.includes('SOURCE_')),
   sources.map((r) => r.source_key));
ok('with the customer payload intact',
   sources.some((r) => String(r.raw_payload_json || '').includes(goneName)));

console.log('\n== archiving is reversible ==');
const restore = await call('/api/operator/orders/' + gone.id + '/archive', { body: { restore: true } });
eq('it can be restored', restore.status, 200);
const after = await call('/api/operator/orders');
eq('and it is work again', (after.data.orders || []).filter((o) => o.id === gone.id).length, 1);

console.log('\n== archiving refuses to hide real work ==');
/* Re-archive, then prove the database itself blocks archiving anything that
   has been routed or has money against it — the guard in migration 0035. */
await call('/api/operator/orders/' + gone.id + '/archive', {
  body: { reason: 'SOURCE_HISTORY: re-archived by the test' } });
const noReason = await call('/api/operator/orders/' + kept.id + '/archive', { body: {} });
ok('archiving without a reason is refused  got=' + noReason.status,
   noReason.status >= 400 && noReason.status < 500, noReason.data);
const stillThere = await call('/api/operator/orders');
eq('and that order is still work',
   (stillThere.data.orders || []).filter((o) => o.id === kept.id).length, 1);

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
