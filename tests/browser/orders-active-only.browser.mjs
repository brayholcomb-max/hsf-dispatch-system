/* ORDERS: THE ACTIVE OPTION SHOWS ACTIVE ORDERS ONLY (owner 2026-10-06, customer-messaging-1).
 *
 *   "make sure that the option with the active order only shows active orders."
 *
 * Active = still to be delivered: not COMPLETED / CANCELED / VOID, not archived, not a pre-cutover
 * historical import, no recorded delivery (a COMPLETE stop or a hand-recorded past delivery) even when
 * the status word lagged, and never a reorder opportunity or legacy ledger history (not orders at all).
 *
 * One fixture of each: NEW, ACKNOWLEDGED, PLANNED (SCHEDULED, on a draft route), APPROVED/SENT (a real
 * approval: ASSIGNED), DELIVERED (past-delivery: COMPLETED), DELIVERED WITH A STALE STATUS (a COMPLETE
 * stop under ASSIGNED), CANCELLED, ARCHIVED, a PRE-CUTOVER import, and a REORDER opportunity with a
 * legacy ledger row. The ACTIVE tab (also the default view) lists exactly the four active ones, and its
 * count is the server's count of active orders.
 *
 *     node tests/browser/orders-active-only.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { approveDay, giveTruck } from '../backend/_approve-helper.mjs';
import { emptyDays } from '../fixture-day.mjs';

const DB_FILE = globSync((process.env.HSF_D1_DIR || '.wrangler/state') + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
  { exclude: (f) => /metadata/.test(f) })[0];
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } return c; };
const call = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  const j = await res.json().catch(() => null);
  return { status: res.status, data: j && (j.data || j) };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-6);
const rowNo = Number(stamp) + 1;   /* a number, so the ledger fingerprint and the row index spell it the same way */
const [DAY, PLAN_DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 7310, count: 2 });
const past = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
let n = 0;
const make = async (tag, date, extra = {}) => {
  const r = await call('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'oao-' + stamp + '-' + tag,
    customer_name: 'Oao' + tag + ' Zz' + stamp, phone: '(555) 016-' + String(1000 + (++n)), address: n + ' Oao Rd ' + stamp + ', Cumming',
    service: 'STACKED', requested_date: date, items: [{ package: 'JUNIOR', quantity: 1 }], ...extra } });
  if (!r.data || !r.data.order_id) throw new Error('fixture ' + tag + ': ' + JSON.stringify(r.data).slice(0, 300));
  return r.data.order_id;
};
const rev = (id) => Number(sql(`SELECT revision FROM orders WHERE id = ${lit(id)}`));

/* ---------------------------------------------------------------- one of each */
const ids = {};
ids.new = await make('New', DAY);
ids.ack = await make('Ack', DAY);
await call('/api/operator/orders/' + ids.ack + '/acknowledge', { body: { already_handled: true, channel: 'CALL', note: 'fixture' } });
if (sql(`SELECT order_status FROM orders WHERE id = ${lit(ids.ack)}`) !== 'ACKNOWLEDGED') {
  await call('/api/operator/orders/' + ids.ack, { method: 'PATCH', body: { expected_revision: rev(ids.ack), order_status: 'ACKNOWLEDGED' } });
}
ids.planned = await make('Planned', DAY);
await call('/api/operator/orders/' + ids.planned, { method: 'PATCH', body: { expected_revision: rev(ids.planned), order_status: 'SCHEDULED' } });
/* APPROVED / SENT: a real approval on its own empty day. */
const drv = await call('/api/operator/drivers', { body: { display_name: 'Oaodriver Zz' + stamp, phone: '(555) 016-1999',
  training_status: 'READY', driver_tier: 1 } });
await giveTruck(call, drv.data.driver_id, { capacity_juniors: 8 });
await call('/api/operator/availability', { body: { date: PLAN_DAY, driver_id: drv.data.driver_id, response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
ids.approved = await make('Approved', PLAN_DAY);
const ap = await approveDay(call, PLAN_DAY);
ok('fixture: the approved day was sent', ap.ok, ap);
ids.delivered = await make('Delivered', past);
await call('/api/operator/past-delivery', { body: { order_id: ids.delivered, delivered_on: past, payment_state: 'PAID', payment_method: 'CASH', reason: 'fixture' } });
/* Delivered, but the status word lagged: a COMPLETE stop under an ASSIGNED order. */
ids.stale = await make('Stalestatus', past);
sql(`INSERT INTO routes (id, route_date, driver_id, status, version, created_at, updated_at) VALUES ('rte_oao_${stamp}', ${lit(past)}, ${lit(drv.data.driver_id)}, 'APPROVED', 1, datetime('now'), datetime('now'))`);
sql(`INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status, created_at, updated_at) VALUES ('stp_oao_${stamp}', 'rte_oao_${stamp}', ${lit(ids.stale)}, 1, 'COMPLETE', datetime('now'), datetime('now'))`);
sql(`UPDATE orders SET order_status = 'ASSIGNED' WHERE id = ${lit(ids.stale)}`);
ids.cancelled = await make('Cancelled', DAY);
await call('/api/operator/orders/' + ids.cancelled, { method: 'PATCH', body: { expected_revision: rev(ids.cancelled), order_status: 'CANCELED', cancel_reason: 'fixture' } });
ids.archived = await make('Archived', DAY);
await call('/api/operator/orders/' + ids.archived + '/archive', { body: { reason: 'fixture: archived' } });
ids.precut = await make('Precutover', DAY);
sql(`UPDATE orders SET pre_cutover = 1 WHERE id = ${lit(ids.precut)}`);
/* A reorder opportunity and legacy ledger history: not orders, never on this list. */
sql(`INSERT INTO legacy_ledger_rows (id, fingerprint, ledger_tab, ledger_row_index, content_hash, name_text, source, decisions_sha256,
       decided_by, decided_at, import_batch, provenance, created_at)
     VALUES ('llr_oao_${stamp}', 'ledger:oao:r${rowNo}:aa${stamp}', 'oao', ${rowNo}, 'aa${stamp}', 'Oaolegacy Zz${stamp}', 'T', 'x', 'BRAY',
       datetime('now'), 'oao', '{}', datetime('now'))`);
sql(`INSERT INTO reorder_opportunities (id, phone_key, season, evidence, state, policy_json, created_at, updated_at)
     VALUES ('rro_oao_${stamp}', '55501619${String(stamp).slice(-2)}', '2026-27', 'APP_PAID', 'ELIGIBLE', '{}', datetime('now'), datetime('now'))`);

const EXPECT_ACTIVE = ['new', 'ack', 'planned', 'approved'];
const EXPECT_NOT = ['delivered', 'stale', 'cancelled', 'archived', 'precut'];
const st = (k) => sql(`SELECT order_status FROM orders WHERE id = ${lit(ids[k])}`);
console.log('fixture statuses: ' + Object.keys(ids).map((k) => k + '=' + st(k)).join(' '));
ok('fixture: the approved one is ASSIGNED, the planned one SCHEDULED, the delivered one COMPLETED',
  st('approved') === 'ASSIGNED' && st('planned') === 'SCHEDULED' && st('delivered') === 'COMPLETED', Object.fromEntries(Object.keys(ids).map((k) => [k, st(k)])));

/* ---------------------------------------------------------------- the server's answer */
const list = (await call('/api/operator/orders')).data;
const mine = (list.orders || []).filter((o) => Object.values(ids).includes(o.id));
const flag = (k) => { const o = mine.find((x) => x.id === ids[k]); return o ? o.is_active : 'NOT LISTED'; };
for (const k of EXPECT_ACTIVE) ok('server: ' + k + ' is active', flag(k) === true, flag(k));
for (const k of ['delivered', 'stale']) ok('server: ' + k + ' is listed but not active', flag(k) === false, flag(k));
for (const k of ['cancelled', 'archived', 'precut']) ok('server: ' + k + ' is not on the default list at all', flag(k) === 'NOT LISTED', flag(k));
const truth = Number(sql(`SELECT COUNT(*) FROM orders o WHERE UPPER(o.order_status) NOT IN ('COMPLETED','CANCELED','CANCELLED','VOID')
  AND o.archived_at IS NULL AND COALESCE(o.pre_cutover,0) = 0
  AND NOT EXISTS (SELECT 1 FROM route_stops s WHERE s.order_id = o.id AND s.status = 'COMPLETE')
  AND NOT EXISTS (SELECT 1 FROM past_deliveries p WHERE p.order_id = o.id)`));
ok('server: active_count is the database\'s count of active orders (' + truth + ')', list.active_count === truth, { active_count: list.active_count, truth });
ok('server: every active order is inside the page (never cut by the 200 cap)', (list.orders || []).filter((o) => o.is_active).length === truth);
ok('server: no reorder or legacy data on the list', !JSON.stringify(list).includes('rro_oao_') && !JSON.stringify(list).includes('Oaolegacy'));

/* ---------------------------------------------------------------- the screen */
const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (e) => chrome.eval(e);
const waitFor = async (expr, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(expr)) return true; await wait(250); } return false; };
try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1500);
  await js(`(function(){ var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    document.getElementById('deviceLabel').value = 'Oao'; document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)}; document.getElementById('enrollBtn').click(); return 1; })()`);
  ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 30000));
  const read = () => js(`JSON.stringify({
    tab: (document.querySelector('.segmented__opt--on') || {}).textContent || '',
    title: (document.getElementById('orderListTitle') || {}).textContent || '',
    count: (document.getElementById('orderListTitle') || {}).getAttribute('data-count'),
    text: (document.getElementById('orderList') || {}).innerText || '',
    cards: Array.prototype.filter.call(document.querySelectorAll('#orderList .rowcard'), function (c) { return !c.classList.contains('rowcard--recovery'); }).length,
    reorder: !!document.querySelector('#main #reorderCard, #main [data-rr], #main [data-msgq]') })`).then(JSON.parse);
  const has = (v, k) => new RegExp('Oao' + { new: 'New', ack: 'Ack', planned: 'Planned', approved: 'Approved', delivered: 'Delivered',
    stale: 'Stalestatus', cancelled: 'Cancelled', archived: 'Archived', precut: 'Precutover' }[k] + ' ').test(v.text);

  /* The DEFAULT view is the ACTIVE option. */
  await js(`(function(){ var t = document.querySelector('#tabs [data-screen="orders"]'); if (t) t.click(); return 1; })()`);
  await waitFor(`!!document.querySelector('#orderList .rowcard')`, 20000);
  await wait(500);
  let v = await read();
  ok('the default ORDERS view is the ACTIVE option', /ACTIVE/.test(v.tab) && /^Active orders/.test(v.title), v.tab + ' / ' + v.title);
  for (const k of EXPECT_ACTIVE) ok('ACTIVE lists ' + k, has(v, k));
  for (const k of EXPECT_NOT) ok('ACTIVE does not list ' + k, !has(v, k));
  ok('ACTIVE has no reorder or legacy element', !v.reorder && !/Oaolegacy|Reorder/i.test(v.text));
  ok('the count on screen is the server\'s active count (' + v.count + ')', Number(v.count) === truth && v.title === 'Active orders · ' + truth, v.title);
  ok('  and equals the number of order cards listed', v.cards === truth, { cards: v.cards, truth });
  await chrome.screenshot('orders-active-only-390');

  /* COMPLETED holds the delivered ones, including the one whose status word lagged. */
  await js(`(function(){ var b = document.querySelector('[data-act="order-tab"][data-id="COMPLETED"]'); if (b) b.click(); return 1; })()`);
  await wait(800);
  v = await read();
  ok('COMPLETED lists the delivered order and the one delivered under a stale status', has(v, 'delivered') && has(v, 'stale'), v.text.slice(0, 200));
  ok('  and none of the active ones', EXPECT_ACTIVE.every((k) => !has(v, k)));

  /* A search keeps to the option and the count says how many match. */
  await js(`(function(){ var b = document.querySelector('[data-act="order-tab"][data-id="ACTIVE"]'); if (b) b.click(); return 1; })()`);
  await wait(500);
  await js(`(function(){ var s = document.getElementById('orderSearch'); s.value = 'Zz${stamp}'; s.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await wait(500);
  v = await read();
  ok('searching inside ACTIVE finds exactly this suite\'s four active orders, and says 4', v.cards === 4 && v.count === '4' &&
    EXPECT_ACTIVE.every((k) => has(v, k)) && EXPECT_NOT.every((k) => !has(v, k)), { cards: v.cards, count: v.count });
} finally {
  await chrome.close();
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
