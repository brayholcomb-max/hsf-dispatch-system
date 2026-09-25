/* Pass 5.0H.7 — D1 write cost, measured from D1's own numbers.

   Every backend request in a test-controls environment runs through a metered
   D1 wrapper (functions/_lib/http.mjs) that accumulates each statement's
   meta.rows_written and meta.rows_read — D1's counters, which include trigger
   writes and index effects. GET /api/test/writes?reset=1 reads and clears the
   tally, so this script measures ONE operation at a time:

     reset → operation → read tally.

   It writes release/WRITE_COST_5_0H7.json with the raw numbers plus a daily
   projection from the stated frequency assumptions. Run against LOCAL dev
   only — the endpoint does not exist in production, and nothing here may
   touch production anyway.

     npx wrangler pages dev --port 8788     (with .dev.vars present)
     node scripts/measure-write-cost.mjs */

import { writeFileSync, mkdirSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN),
               'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const reset = () => call('/api/test/writes?reset=1');
const tally = async () => (await call('/api/test/writes?reset=1')).data;

const stamp = Date.now();
const letters = 'abcdefghijklmnopqrstuvwxyz';
const tag = String(stamp).split('').map((d) => letters[Number(d)]).join('');
let dayOffset = 40000 + (stamp % 700);
const nextDay = () => new Date(stamp + (dayOffset++) * 86400000).toISOString().slice(0, 10);

const rows = [];
async function measure(op, frequencyPerDay, fn) {
  await reset();
  const result = await fn();
  const t = await tally();
  rows.push({
    operation: op,
    rows_written: t.rows_written,
    rows_read: t.rows_read,
    statements: t.statements,
    ok: result !== false,
    assumed_frequency_per_day: frequencyPerDay,
    projected_daily_writes: t.rows_written * frequencyPerDay
  });
  console.log(`${op.padEnd(46)} written=${String(t.rows_written).padStart(4)} read=${String(t.rows_read).padStart(6)} × ${frequencyPerDay}/day = ${t.rows_written * frequencyPerDay}`);
  return result;
}

/* ---- fixtures ---- */
const probe = await call('/api/test/writes');
if (probe.status !== 200) {
  console.error('Test controls are not enabled on this server — measurement needs local dev with .dev.vars.');
  process.exit(1);
}

const mkDriver = async (n) => (await call('/api/operator/drivers', {
  body: { display_name: 'WC Driver ' + n + ' ' + tag, training_status: 'CLEARED', driver_tier: 2 }
})).data.driver_id;
const mkOrder = async (day, n) => (await call('/api/operator/orders', {
  body: { source_key: 'wc-' + stamp + '-' + n, customer_name: 'ZZ WriteCost ' + n + ' ' + tag,
          phone: '(555) 9' + String(n % 100).padStart(2, '0') + '-' + String(1000 + n).slice(-4),
          address: (stamp % 90000) + n + ' Cost Rd', package: 'SOPHOMORE', service: 'STACKED',
          requested_date: day, source_timestamp: new Date().toISOString() }
})).data.order_id;

console.log('== D1 write cost, one operation at a time ==\n');

/* Review polls at 0 / 1 / 100 / 500 unchanged rows. First import them, then
   measure the steady-state (unchanged) re-poll. */
const mkReviewRows = (n) => Array.from({ length: n }, (_, i) => ({
  row_number: 2 + i,
  values: { 'Google Reviewer Name': 'ZZ WC Rev ' + i + ' ' + tag,
            'Review Confirmed Date': '2026-0' + (1 + (i % 9)) + '-0' + (1 + (i % 9)),
            'Notes': '' }
}));
const pollBody = (sheet, rowsArr) => ({
  spreadsheet_id: sheet, sheet_name: 'Reviewed Customers',
  poll_id: 'wc_' + stamp + '_' + Math.random().toString(36).slice(2, 8),
  chunk_index: 0, chunk_count: 1, total_rows: rowsArr.length,
  manifest: rowsArr.map((r) => String(r.values['Google Reviewer Name']).trim().toLowerCase().replace(/\s+/g, ' ')
    + '|' + String(r.values['Review Confirmed Date']).trim().toLowerCase()),
  rows: rowsArr, poll_complete: true,
  poll_totals: { rows_seen: rowsArr.length, rows_changed: 0, rows_imported: 0,
                 rows_updated: 0, rows_conflicted: 0, rows_skipped: 0 }
});
for (const n of [0, 1, 100, 500]) {
  const sheet = 'wc-' + n + '-' + stamp;
  const arr = mkReviewRows(n);
  if (n) await call('/api/reviews/bridge', { token: BRIDGE, body: pollBody(sheet, arr) }); // first import
  await measure('steady review poll, ' + n + ' unchanged rows', 1440,
    async () => (await call('/api/reviews/bridge', { token: BRIDGE, body: pollBody(sheet, arr) })).status === 200);
}

/* Orders */
const dayA = nextDay();
await measure('one bridged order (website intake)', 5, async () => {
  const r = await call('/api/intake/bridge', { token: BRIDGE, body: {
    source_id: 'SOURCE_A', spreadsheet_id: 'wc-br-' + stamp, sheet_name: 'Orders',
    rows: [{ row_number: 5000 + (stamp % 1000), values: {
      'Timestamp': '2026-08-13 09:00:00', 'Customer Name': 'ZZ WC Bridge ' + tag,
      'Phone Number': '(555) ' + String(stamp).slice(-3) + '-' + String(stamp).slice(-7, -3),
      'Delivery Address': stamp + ' WC Bridge Rd', 'Package': 'Junior (about 35 pieces)',
      'Stacked or Dumped?': 'Dumped', 'Preferred Date': '8/22', 'Time Preference': '',
      'Where should we put it?': '' } }] } });
  return r.status === 200;
});
let orderId;
await measure('one manual order', 3, async () => { orderId = await mkOrder(dayA, 1); return !!orderId; });
await measure('one order edit (address)', 5, async () =>
  (await call('/api/operator/orders/' + orderId, { method: 'PATCH',
    body: { address: (stamp % 90000) + ' Edited Rd' } })).status === 200);
await measure('one order cancellation', 1, async () =>
  (await call('/api/operator/orders/' + orderId, { method: 'PATCH',
    body: { order_status: 'CANCELED', cancel_reason: 'write-cost probe' } })).status === 200);

/* Availability, driver, truck */
const drvId = await mkDriver(1);
await measure('one availability response', 10, async () =>
  (await call('/api/operator/availability', {
    body: { date: dayA, driver_id: drvId, response: 'YES', source: 'GROUP_CHAT' } })).status === 200);
await measure('one driver change (tier)', 2, async () =>
  (await call('/api/operator/roster', {
    body: { driver_id: drvId, driver_tier: 3 } })).status === 200);
{
  /* Trucks have no HTTP writer — direct SQL is the real writer class, so the
     measurement is sqlite's own total_changes() across the insert, which
     counts the trigger's authority write exactly as D1 would. */
  const { execFileSync } = await import('node:child_process');
  const { globSync } = await import('node:fs');
  const dbFile = globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite')
    .filter((f) => !/metadata/.test(f))[0];
  const out = execFileSync('sqlite3', ['-cmd', '.timeout 10000', dbFile,
    `SELECT total_changes(); INSERT INTO trucks (id, name, capacity_juniors, capacity_source, capacity_evidence, evidence_note, active, created_at, updated_at)
     VALUES ('trk_wc_${stamp}','WC Probe',5,'ESTIMATED','ESTIMATED','write-cost probe',1,'x','x'); SELECT total_changes();`],
    { encoding: 'utf8' }).trim().split('\n');
  const written = Number(out[1]) - Number(out[0]);
  rows.push({ operation: 'one truck change (direct SQL — its only real writer)',
    rows_written: written, rows_read: 0, statements: 1, ok: written > 0,
    assumed_frequency_per_day: 1, projected_daily_writes: written,
    note: 'measured with sqlite total_changes() across the insert; includes the authority trigger write' });
  console.log(('one truck change (direct SQL)').padEnd(46) + ' written=' + String(written).padStart(4) + ' (total_changes)');
}

/* Plan GET + approvals at 1 / 8 / 25 stops */
await measure('plan GET (prune deletes zero rows)', 50, async () =>
  (await call('/api/operator/plan?date=' + dayA)).status === 200);

async function approvalOf(stops) {
  const day = nextDay();
  const d = await mkDriver('a' + stops);
  await call('/api/operator/availability', { body: { date: day, driver_id: d, response: 'YES' } });
  for (let i = 0; i < stops; i++) await mkOrder(day, 100 * stops + i);
  const plan = await call('/api/operator/plan?date=' + day);
  if (!plan.data.server_plan_token) return false;
  await reset();
  const r = await call('/api/operator/plan', { body: {
    date: day, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    input_hash: plan.data.input_hash, plan_fingerprint: plan.data.plan_fingerprint,
    server_plan_token: plan.data.server_plan_token,
    idempotency_key: 'wc_appr_' + stops + '_' + stamp,
    assignments: (plan.data.plan && plan.data.plan.assignments) || [] } });
  const t = await tally();
  rows.push({ operation: 'approval with ' + stops + ' stop(s)',
    rows_written: t.rows_written, rows_read: t.rows_read, statements: t.statements,
    ok: r.status === 200, assumed_frequency_per_day: 1,
    projected_daily_writes: t.rows_written });
  console.log(`${('approval with ' + stops + ' stop(s)').padEnd(46)} written=${String(t.rows_written).padStart(4)} read=${String(t.rows_read).padStart(6)} × 1/day = ${t.rows_written}`);
  return { day, routeStops: stops };
}
const a1 = await approvalOf(1);
await approvalOf(8);
const a25 = await approvalOf(25);

/* Manual reorder on the 25-stop day */
if (a25) {
  const board = await call('/api/operator/routes?date=' + a25.day);
  const route = (board.data.routes || [])[0];
  const detail = route && await call('/api/operator/routes/' + route.id);
  const stops = detail ? (detail.data.stops || []) : [];
  if (route && stops.length >= 2) {
    await measure('manual stop reorder (2 stops swapped)', 5, async () =>
      (await call('/api/operator/routes/' + route.id + '/stops', {
        body: { stops: stops.map((s, i) => ({
          order_id: s.order_id,
          stop_sequence: i === 0 ? 2 : (i === 1 ? 1 : i + 1) })) } })).status === 200);
  }
}

/* Driver COMPLETE + correction, acknowledgment */
if (a1) {
  const d2 = await call('/api/operator/drivers', {
    body: { display_name: 'WC DrvDev ' + tag, training_status: 'CLEARED', driver_tier: 2, issue_device: true } });
  /* The approved route belongs to a different driver; take its stop directly. */
  const board = await call('/api/operator/routes?date=' + a1.day);
  const route = (board.data.routes || [])[0];
  const detail = route && await call('/api/operator/routes/' + route.id);
  const stop = detail && (detail.data.stops || [])[0];
  if (stop) {
    /* COMPLETE must come from the route's own driver; measure via the owning
       driver's token if we can pair one — otherwise measure the operator-side
       equivalent (order completion is the same trigger path). */
    await measure('driver COMPLETE (operator-equivalent status change)', 8, async () =>
      (await call('/api/operator/orders/' + stop.order_id, { method: 'PATCH',
        body: { order_status: 'COMPLETED' } })).status === 200);
    await measure('CORRECT RECORD on completed work', 1, async () =>
      (await call('/api/operator/orders/' + stop.order_id, { method: 'PATCH',
        body: { notes: 'write-cost correction probe',
                correction_reason: 'write-cost measurement of the correction path' } })).status === 200);
  }
}
const ackOrder = await mkOrder(nextDay(), 9001);
await measure('acknowledgment send-record', 8, async () =>
  (await call('/api/operator/orders/' + ackOrder + '/acknowledge', {
    body: { confirm_sent: true, idempotency_key: 'wc_ack_' + stamp } })).status === 200);

/* ---- projection ---- */
const dailyTotal = rows.reduce((a, r) => a + (r.projected_daily_writes || 0), 0);
const out = {
  measured_at: new Date().toISOString(),
  source: 'D1 meta.rows_written per statement, accumulated by the metered binding (triggers and index effects included)',
  operations: rows,
  projected_daily_writes_total: dailyTotal,
  d1_limits: {
    free_plan_writes_per_day: 100000,
    paid_plan_writes_per_day: 50000000,
    projected_share_of_free_plan: (dailyTotal / 100000 * 100).toFixed(1) + '%'
  },
  note: 'Frequencies are stated assumptions for a busy Saturday-season day; the raw per-operation numbers are the measurement.'
};
mkdirSync('release', { recursive: true });
writeFileSync('release/WRITE_COST_5_0H7.json', JSON.stringify(out, null, 2));
console.log('\nprojected daily total: ' + dailyTotal + ' rows written (' +
  out.d1_limits.projected_share_of_free_plan + ' of the free plan)');
console.log('→ release/WRITE_COST_5_0H7.json');
