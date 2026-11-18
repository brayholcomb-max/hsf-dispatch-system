/* rev365-1 — REVENUE, PAST 365 DAYS, AND THE BEST 365 DAYS EVER (owner 2026-11-17).
 *
 * "What's the max revenue we've done in the past 365 ... it should all be codified into some type of
 * algorithm that figures out and corrects." These hold the algorithm in place:
 *   the window is inclusive (end-364 .. end), on business dates
 *   HSF Money counts money that arrived, never a tip, never VOID, never practice
 *   the sheet counts only BEFORE the cutover; nothing is counted twice across it
 *   a window that needs history nobody imported is UNKNOWN, never $0
 *   the check names every row behind a difference, and the rows add up to the whole difference
 *   the history import is reviewed (dry run + plan hash), only ever adds, and is append-only in D1
 *
 * No server: the real migrations in memory (_memory-db.mjs) and the endpoint's own handlers.
 * FAKE DATA ONLY: invented names, no real customer.
 *   node tests/backend/revenue-365.test.mjs */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import {
  LEDGER_CUTOVER, appRevenueCents, dailySeries, windowCents, bestWindow, revenue365, reconcile,
  planHistoryImport, applyHistoryImport, readHistory, validateHistoryRow, crossCheckLinkage, usd, latestHistory
} from '../../functions/_lib/revenue-365.mjs';
import { parseRevenueTrack, moneyCents, parseMonthDay } from '../../scripts/revenue-history-parse.mjs';
import * as api from '../../functions/api/operator/revenue-365.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got).slice(0, 600)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

const led = (date, amount, received, extra = {}) => ({ id: 'rev_' + date + '_' + amount + '_' + (extra.n || ''),
  occurred_date: date, amount_cents: amount, received_cents: received, status: 'RECEIVED', data_mode: 'PRODUCTION',
  customer_name: extra.name || 'Zed Fixture', ...extra });
const hist = (tab, row, date, paid, extra = {}) => ({ source_key: 'RT2:' + tab + ':r' + row, version: 1, tab, sheet_row: row,
  workbook_id: 'wb-test', business_date: date, date_method: 'PARSED', due_cents: paid, paid_cents: paid, canceled: 0,
  revenue_cents: Math.max(0, paid || 0), customer_name: extra.name || 'Zed Sheet', content_hash: 'h' + row, ...extra });

console.log('== 1. what one ledger row adds ==');
{
  eq('money that arrived, up to the charge', appRevenueCents(led('2026-10-01', 29500, 29500)), 29500);
  eq('paid over the price: the charge only (the extra waits to be classified)', appRevenueCents(led('2026-10-01', 29500, 34500)), 29500);
  eq('a part payment: what arrived', appRevenueCents(led('2026-10-01', 29500, 10000)), 10000);
  eq('unpaid: nothing', appRevenueCents(led('2026-10-01', 29500, 0, { status: 'UNPAID' })), 0);
  eq('a driver tip is never read (tip_cents is ignored)', appRevenueCents(led('2026-10-01', 10900, 10900, { tip_cents: 4100 })), 10900);
  eq('VOID is not revenue at all', appRevenueCents(led('2026-10-01', 297000, 297000, { status: 'VOID' })), null);
  eq('practice money is not revenue at all', appRevenueCents(led('2026-10-01', 29500, 29500, { data_mode: 'PRACTICE' })), null);
}

console.log('\n== 2. the window is inclusive: end-364 .. end ==');
{
  const days = new Map([['2025-11-18', 100], ['2025-11-17', 7], ['2026-11-17', 1000], ['2026-11-18', 5]]);
  const w = windowCents(days, '2026-11-17');
  eq('365 days ending 11/17/2026 start 11/18/2025', [w.start, w.end], ['2025-11-18', '2026-11-17']);
  eq('  the first day and the last day count; the day before and after do not', w.cents, 1100);
  /* Leap year: 365 days ending 2028-03-01 start 2027-03-03 (Feb 29 is inside). */
  eq('a leap day is one of the 365, not an extra', windowCents(new Map(), '2028-03-01').start, '2027-03-03');
}

console.log('\n== 3. the cutover: history before it, HSF Money from it, nothing twice ==');
{
  eq('the cutover is 2026-03-01 (between the 2025 season’s last row and HSF Money’s first)', LEDGER_CUTOVER, '2026-03-01');
  const appRows = [led('2026-03-01', 29500, 29500, { name: 'Ann Cutover' }), led('2026-02-07', 10900, 10900, { name: 'Bo Early' })];
  const historyRows = [hist('2025', 10, '2026-02-07', 10900, { name: 'Bo Early' }), hist('2026', 2, '2026-03-01', 29500, { name: 'Ann Cutover' }),
    hist('2025', 11, '2026-02-28', 5000)];
  const s = dailySeries({ appRows, historyRows });
  eq('the cutover day counts from HSF Money only', s.days.get('2026-03-01'), 29500);
  eq('the day before the cutover counts from the sheet only (Bo once, not twice)', s.days.get('2026-02-07'), 10900);
  eq('the sheet’s last day before the cutover counts', s.days.get('2026-02-28'), 5000);
  eq('a ledger row before the cutover is left out and listed', s.app.before_cutover.map((r) => r.date), ['2026-02-07']);
  eq('a sheet row on or after the cutover is comparison only', s.history.comparison_only, 1);
  const f = revenue365({ appRows, historyRows, today: '2026-11-17' });
  eq('past 365 = 109 + 50 + 295, each sale once', f.past_365.cents, 45400);
  eq('  and said in dollars', f.past_365.display, '$454.00');
  eq('a timestamp-shaped ledger date is never sliced into a day: listed, not counted',
    dailySeries({ appRows: [led('2026-10-25T01:30:00Z', 100, 100)] }).app.bad_date.length, 1);
}

console.log('\n== 4. an empty answer is not zero ==');
{
  const appRows = [led('2026-10-01', 29500, 29500)];
  const f = revenue365({ appRows, historyRows: [], today: '2026-11-17' });
  eq('no history imported: past 365 is UNKNOWN, not $295', [f.past_365.cents, f.past_365.unknown], [null, 'HISTORY_NOT_IMPORTED']);
  eq('  and so is the best 365', [f.best_365.cents, f.best_365.unknown], [null, 'HISTORY_NOT_IMPORTED']);
  ok('  the freshness line says why', /not imported/.test(f.freshness), f.freshness);
  const later = revenue365({ appRows, historyRows: [], today: '2027-03-01' });
  eq('once the window starts on the cutover, HSF Money alone answers past 365', later.past_365.cents, 29500);
  const none = revenue365({ appRows: [], historyRows: [hist('2025', 3, '2025-10-01', 0)], today: '2026-11-17' });
  eq('history with only $0 rows: past 365 is a real $0 (the rows were read)', none.past_365.cents, 0);
}

console.log('\n== 5. the best 365 days ==');
{
  const days = new Map([['2024-01-10', 500], ['2024-12-01', 1000], ['2025-11-30', 2000], ['2026-06-01', 100]]);
  const b = bestWindow(days, '2026-11-17');
  /* 12/01/2024 + 11/30/2025 = 3000 for windows ending 11/30/2025 .. 11/30/2025 (12/01/2024 leaves next day). */
  eq('the largest window is found, with its first and last day', [b.start, b.end, b.cents], ['2024-12-01', '2025-11-30', 3000]);
  eq('  and the earliest end date wins a tie; same_through says how long it held', b.same_through, '2025-11-30');
  const flat = bestWindow(new Map([['2026-01-01', 700]]), '2026-01-10');
  eq('a total that holds for days names the first end and how long it held', [flat.end, flat.same_through], ['2026-01-01', '2026-01-10']);
  eq('a window may not end after today', bestWindow(new Map([['2027-01-01', 9]]), '2026-11-17'), null);
  const f = revenue365({ appRows: [led('2026-11-15', 1000, 1000)], historyRows: [hist('2025', 2, '2025-11-16', 500)], today: '2026-11-17' });
  eq('figures: past 365 (11/18/25 .. 11/17/26) and best (11/16/25 .. 11/15/26)',
    [f.past_365.cents, f.best_365.start, f.best_365.end, f.best_365.cents], [1000, '2025-11-16', '2026-11-15', 1500]);
  eq('  is_best_now is false when the best window has passed', f.is_best_now, false);
}

console.log('\n== 6. the check: HSF Money against the sheet, with the rows behind it ==');
{
  const appRows = [
    led('2026-10-18', 42900, 42900, { name: 'Shaw Baumgarten', n: 1 }),        // owner corrected 439 -> 429
    led('2026-10-24', 9500, 9500, { name: 'Dee Horvat', n: 2 }),
    led('2026-08-12', 29500, 29500, { name: 'Jeb Foltzman', n: 3 }),           // sheet says 8/10
    led('2026-08-14', 29500, 29500, { name: 'Edith Quillen', n: 4 }),              // sheet date blank -> 6/27
    led('2026-09-05', 10900, 10900, { name: 'Only Inapp', n: 5 }),
    led('2026-10-18', 29500, 29500, { name: 'Same Person', n: 6 }),
    led('2026-11-14', 0, 0, { name: 'Gone Void', n: 7, status: 'VOID', amount_cents: 10900 })
  ];
  const sheetRows = [
    hist('2026', 64, '2026-10-18', 43900, { name: 'Shaw Baumgarten' }),
    hist('2026', 82, '2026-10-24', 10000, { name: 'Dee Horvat' }),
    hist('2026', 15, '2026-08-10', 29500, { name: 'Jeb Foltzman' }),
    hist('2026', 11, '2026-06-27', 29500, { name: 'Edith Quillen', date_method: 'NEAREST_ABOVE' }),
    hist('2026', 99, '2026-09-20', 5000, { name: 'Only Onsheet' }),
    hist('2026', 63, '2026-10-18', 29500, { name: 'Same Person' }),
    hist('2025', 40, '2025-12-01', 99900, { name: 'Before Cutover' })
  ];
  const c = reconcile({ appRows, historyRows: sheetRows });
  eq('status DIFFERENT', c.status, 'DIFFERENT');
  eq('totals compared only from the cutover', [c.app_cents, c.sheet_cents], [151800, 147400]);
  eq('every cent of the difference is in a finding', c.explained_cents, c.difference_cents);
  const k = (kind) => c.findings.filter((f) => f.kind === kind).map((f) => [f.name, f.effect_cents]);
  eq('AMOUNT_DIFFERS names both rows and the money', k('AMOUNT_DIFFERS'), [['Shaw Baumgarten', -1000], ['Dee Horvat', -500]]);
  eq('DATE_DIFFERS moves no money', k('DATE_DIFFERS'), [['Jeb Foltzman', 0], ['Edith Quillen', 0]]);
  eq('  and says when the sheet’s date was a guess',
    /blank or unreadable/.test(c.findings.find((f) => f.name === 'Edith Quillen').words), true);
  eq('APP_ONLY / SHEET_ONLY', [k('APP_ONLY'), k('SHEET_ONLY')], [[['Only Inapp', 10900]], [['Only Onsheet', -5000]]]);
  eq('a matching row on a differing day is not a finding', c.findings.some((f) => f.name === 'Same Person'), false);
  eq('the sheet row carries its source_key (tab + row)', c.findings.find((f) => f.name === 'Dee Horvat').sheet.source_key, 'RT2:2026:r82');
  eq('months: Jun, Aug, Sep, Oct differ', c.months.filter((m) => !m.agrees).map((m) => m.month), ['2026-06', '2026-08', '2026-09', '2026-10']);
  const none = reconcile({ appRows, historyRows: [hist('2025', 40, '2025-12-01', 99900)] });
  eq('no sheet rows to compare: UNKNOWN, never "all match"', [none.status, none.sheet_cents], ['UNKNOWN', null]);
  const same = reconcile({ appRows: [led('2026-10-18', 29500, 29500, { name: 'Same Person' })], historyRows: [hist('2026', 63, '2026-10-18', 29500, { name: 'Same Person' })] });
  eq('everything agrees: MATCH', [same.status, same.findings.length], ['MATCH', 0]);
}

console.log('\n== 7. the history import plan: reviewed, add-only ==');
const row = (tab, r, date, paid, extra = {}) => ({ source_key: 'RT2:' + tab + ':r' + r, workbook_id: 'wb-test', tab, sheet_row: r,
  customer_name: 'Zed Row ' + r, business_date: date, date_text: date.slice(5).replace('-', '/'), date_method: 'PARSED',
  due_cents: paid, paid_cents: paid, canceled: 0, revenue_cents: Math.max(0, paid || 0), ...extra });
{
  eq('a good row passes', validateHistoryRow(row('2025', 5, '2025-12-01', 29500)), []);
  ok('revenue must be the Paid column', validateHistoryRow(row('2025', 5, '2025-12-01', 29500, { revenue_cents: 1 })).length === 1);
  ok('a blank Paid adds 0, never the Due', validateHistoryRow(row('2025', 5, '2025-12-01', null, { due_cents: 29500, revenue_cents: 29500 })).length === 1);
  ok('the key must match tab and row', validateHistoryRow(row('2025', 5, '2025-12-01', 100, { sheet_row: 6 })).length === 1);
  ok('a date that is not a real day is refused', validateHistoryRow(row('2025', 5, '2025-02-30', 100)).length === 1);
  ok('floats are refused (integer cents everywhere)', validateHistoryRow(row('2025', 5, '2025-12-01', 100.5, { revenue_cents: 100 })).length >= 1);
}

console.log('\n== 8. the import against the real schema: dry run, apply, re-run, append-only ==');
{
  const { raw, db } = freshDb();
  const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'rev365-admin' };
  const call = async (method, body, qs = '') => {
    const fn = method === 'GET' ? api.onRequestGet : api.onRequestPost;
    const res = await fn({ request: new Request('https://x/api/operator/revenue-365' + qs, { method,
      headers: { Authorization: 'Bearer rev365-admin', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined }), env, params: {}, waitUntil: () => {} });
    const j = await res.json();
    return { status: res.status, data: j.data || j, error: j.error || null };
  };
  const count = () => raw.prepare('SELECT COUNT(*) AS n FROM revenue_history_rows').get().n;
  const rows = [row('2025', 2, '2025-11-20', 29500), row('2025', 3, '2025-12-02', 10900), row('2026', 2, '2026-05-12', 21800),
    row('2025', 4, '2025-12-03', null, { due_cents: 29500 })];

  const g0 = await call('GET');
  eq('GET before any import: past 365 UNKNOWN, check UNKNOWN', [g0.status, g0.data.past_365.cents, g0.data.check.summary.status], [200, null, 'UNKNOWN']);

  const dry = await call('POST', { action: 'IMPORT_HISTORY', rows });
  eq('a dry run says what it would add, per tab', [dry.status, dry.data.dry_run, dry.data.counts.add, dry.data.counts.by_tab['2025']],
    [200, true, 4, { rows: 3, revenue_cents: 40400 }]);
  eq('  and writes nothing', count(), 0);
  const noHash = await call('POST', { action: 'IMPORT_HISTORY', rows, dry_run: false });
  eq('an apply that does not name the reviewed plan is refused', [noHash.status, noHash.error && noHash.error.code_detail], [409, 'PLAN_CHANGED']);
  const other = await call('POST', { action: 'IMPORT_HISTORY', rows: rows.slice(0, 3), dry_run: false, plan_sha256: dry.data.plan_sha256 });
  eq('an apply of DIFFERENT rows under the reviewed hash is refused', other.status, 409);
  eq('  and still nothing is written', count(), 0);
  const applied = await call('POST', { action: 'IMPORT_HISTORY', rows, dry_run: false, plan_sha256: dry.data.plan_sha256 });
  eq('the reviewed plan is written', [applied.status, applied.data.written], [200, 4]);
  eq('  four rows, version 1', raw.prepare('SELECT COUNT(*) AS n FROM revenue_history_rows WHERE version = 1').get().n, 4);
  eq('  and audited', raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'REVENUE_HISTORY_IMPORTED'`).get().n, 1);

  const again = await call('POST', { action: 'IMPORT_HISTORY', rows });
  eq('importing the same rows again: all unchanged, nothing to add', [again.data.counts.add, again.data.counts.same], [0, 4]);
  const changedRows = [row('2025', 2, '2025-11-20', 30000), rows[1], rows[2]];
  const dry2 = await call('POST', { action: 'IMPORT_HISTORY', rows: changedRows });
  eq('a changed row is a NEW VERSION (the old one kept); a vanished row is reported, not deleted',
    [dry2.data.counts.change, dry2.data.new_versions[0].before.revenue_cents, dry2.data.counts.missing], [1, 29500, 1]);
  await call('POST', { action: 'IMPORT_HISTORY', rows: changedRows, dry_run: false, plan_sha256: dry2.data.plan_sha256 });
  eq('  both versions are stored', raw.prepare(`SELECT GROUP_CONCAT(version) AS v FROM revenue_history_rows WHERE source_key = 'RT2:2025:r2'`).get().v, '1,2');
  eq('  and the figure reads the newest', latestHistory(await readHistory(db)).find((r) => r.source_key === 'RT2:2025:r2').revenue_cents, 30000);
  eq('  the vanished row is still there', count(), 5);

  let blocked = 0;
  try { raw.exec(`UPDATE revenue_history_rows SET revenue_cents = 1`); } catch { blocked++; }
  try { raw.exec(`DELETE FROM revenue_history_rows`); } catch { blocked++; }
  eq('D1 itself refuses an UPDATE or a DELETE (append-only triggers)', [blocked, count()], [2, 5]);

  const bad = await call('POST', { action: 'IMPORT_HISTORY', rows: [row('2025', 9, '2025-12-01', 100, { revenue_cents: 5 })], dry_run: false, plan_sha256: 'x' });
  eq('a refused row stops an apply', bad.status, 400);

  ins(raw, 'revenue_entries', { id: 'rev_fx1', occurred_date: '2026-05-12', amount_cents: 21800, received_cents: 21800,
    status: 'RECEIVED', source_type: 'PAST_SALE', data_mode: 'PRODUCTION', customer_name: 'Zed Row 2' });
  ins(raw, 'revenue_entries', { id: 'rev_fx2', occurred_date: '2026-05-13', amount_cents: 5000, received_cents: 5000,
    status: 'RECEIVED', source_type: 'MANUAL', data_mode: 'TRAINING', customer_name: 'Practice Person' });
  const tables = () => JSON.stringify(raw.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all()
    .map((t) => [t.name, raw.prepare(`SELECT COUNT(*) AS n FROM "${t.name}"`).get().n]));
  const before = tables();
  const g = await call('GET', null, '?detail=1');
  eq('GET reads only: every table count unchanged', tables(), before);
  /* Whatever today is, both history days and the ledger day are inside its window until late 2026; the
     figure is asserted by the pure functions above, here only that the endpoint answers with them. */
  ok('GET answers with both figures and a freshness line', g.status === 200 && 'past_365' in g.data && 'best_365' in g.data && !!g.data.freshness, g.data);
  eq('the best 365 = 300 + 109 + 218 (training money never counts)', g.data.best_365.cents, 62700);
  eq('the check: the 2026 tab row matches HSF Money', [g.data.check.status, g.data.check.findings.length], ['MATCH', 0]);
  eq('  and the blank-Paid row is listed, never counted', g.data.sources.sheet_history.blank_paid.map((r) => r.source_key), ['RT2:2025:r4']);
}

console.log('\n== 9. reading the owner’s sheet (synthetic cells) ==');
{
  eq('money cells: "$1,299", "201.07", "free", "Will be paid later", ""',
    ['$1,299', '201.07', 'free', 'Will be paid later', '', '38.025'].map(moneyCents), [129900, 20107, 0, null, null, 3803]);
  eq('dates: "11/15", "Dec 6th", "2026-08-29", "6/28 and 6/29", "after school"',
    ['11/15', 'Dec 6th', '2026-08-29', '6/28 and 6/29', 'after school'].map(parseMonthDay),
    [{ mo: 11, dy: 15, yr: null }, { mo: 12, dy: 6, yr: null }, { mo: 8, dy: 29, yr: 2026 }, { mo: 6, dy: 28, yr: null }, null]);
  const t2025 = [['Name', 'Date', 'Details', 'Review?', 'Order', 'Due', 'Paid'],
    ['Ann Able', '11/30', '', '', 'Junior', '295', '295'],
    ['Ed Eve', '11/31', '', '', 'Soph', '109', ''],
    ['Bob Bell', '12/31', '', '', 'Junior', '295', '300'],
    ['Cy Cole', '1/2', '', '', 'Soph', '109', '109'],
    ['Di Dunn', '', '', '', 'Soph', '109', '109'],
    ['Fay Fox cancled', '1/9', '', '', 'Junior', '295', ''],
    ['Offical numbers', '', '', '', '', '999', '999']];
  const t2024 = [[], [], ['Order date', 'Name', '', '', '', '', 'Delivery', '', 'Owe?', 'Paid?'],
    ['8/10', 'Gil Gray', '', '', '', '', '6/23', '', '295', '295'],
    ['8/12', 'Hal Hunt', '', '', '', '', '', '', '295', 'free']];
  const t2023 = [[], [], ['h'], ['Ike Ivy', 'x', '', '', '', 'Saturday AM', '265', 'x'], ['Jo Jay', 'x', '', '', '', '', '230', '']];
  const { rows: parsed, problems } = parseRevenueTrack({ '2023': t2023, '2024': t2024, '2025': t2025 });
  const by = Object.fromEntries(parsed.map((r) => [r.source_key, [r.business_date, r.date_method, r.revenue_cents, r.canceled]]));
  eq('2025: the year turns when December becomes January', [by['RT2:2025:r4'][0], by['RT2:2025:r5'][0]], ['2025-12-31', '2026-01-02']);
  eq('Paid is revenue (Bob paid $300 on a $295 Due: the sheet’s Paid)', by['RT2:2025:r4'][2], 30000);
  eq('a blank date takes the nearest date above, and says so', by['RT2:2025:r6'], ['2026-01-02', 'NEAREST_ABOVE', 10900, 0]);
  eq('11/31 is read as 11/28; blank Paid adds 0', by['RT2:2025:r3'], ['2025-11-28', 'PARSED', 0, 0]);
  eq('"cancled" is a canceled row', by['RT2:2025:r7'][3], 1);
  eq('the 2025 tab stops at "Offical numbers"', 'RT2:2025:r8' in by, false);
  eq('2024: a delivery date before the order date uses the order date', by['RT2:2024:r4'], ['2024-08-10', 'ORDER_DATE', 29500, 0]);
  eq('2024: blank delivery date uses the order date; "free" is $0', by['RT2:2024:r5'], ['2024-08-12', 'ORDER_DATE', 0, 0]);
  eq('2023: an x in Paid means the Owe arrived, dated by its weekday', by['RT2:2023:r4'], ['2023-10-21', 'WEEKDAY', 26500, 0]);
  eq('2023: no x is not paid; no date falls under its section header', by['RT2:2023:r5'], ['2023-10-28', 'SECTION', 0, 0]);
  eq('every parsed row passes the server’s validation', parsed.flatMap(validateHistoryRow), []);
  eq('nothing unreadable', problems, []);
  const plan = await planHistoryImport([], parsed);
  eq('  and plans as adds', [plan.counts.add, plan.counts.refused], [parsed.length, 0]);
}

console.log('\n== 10. the second source: the linkage snapshot ==');
{
  const h = [hist('2025', 78, '2025-11-15', 15000), hist('2024', 55, '2024-11-23', 30000, { date_method: 'NEAREST_ABOVE' })];
  const x = crossCheckLinkage(h, [{ ledger_tab: '2025', ledger_row_index: 77, ledger_date: '2025-11-15', paid_cents: 15000 },
    { ledger_tab: '2024', ledger_row_index: 54, ledger_date: null, paid_cents: 36000 },
    { ledger_tab: '2025', ledger_row_index: 500, ledger_date: null, paid_cents: 1 }]);
  eq('row index + 1 is the sheet row; agreeing, differing and unmatched are counted',
    [x.checked, x.agree, x.differ.map((d) => [d.source_key, d.linkage_paid_cents, d.sheet_paid_cents]), x.missing],
    [2, 1, [['RT2:2024:r55', 36000, 30000]], 1]);
}

console.log('\n== 11. the MONEY screen ==');
{
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  const css = readFileSync(join(ROOT, 'operator/operator.css'), 'utf8');
  ok('MONEY reads the one endpoint', /api\('\/operator\/revenue-365'\)/.test(op));
  ok('"Past 365 days" and "Best 365 days" are on MONEY', /Past 365 days/.test(op) && /Best 365 days/.test(op));
  const paint = op.slice(op.indexOf('function paintRev365'), op.indexOf('/* end rev365-1 */'));
  ok('the card is drawn by paintRev365', paint.length > 200, paint.length);
  ok('the card has no primary button (MONEY keeps one primary action)', !/btn--primary/.test(paint));
  ok('an unknown figure says "not known", never $0', /not known/.test(paint));
  const block = css.slice(css.indexOf('/* rev365-1'), css.indexOf('/* end rev365-1'));
  ok('its styles are rem (large text)', block.length > 50 && !/font-size:\s*\d+px/.test(block), block.slice(0, 200));
  eq('dollars from cents by string', [usd(9440526), usd(-1500), usd(0)], ['$94,405.26', '-$15.00', '$0.00']);
  ok('Operator 5.0H.183.0', /OPERATOR_BUILD = 'Operator 5\.0H\.183\.0'/.test(op));
  const pr = readFileSync(join(ROOT, 'scripts/prod-read.mjs'), 'utf8');
  ok('prod-read may GET it (and only GET it)', pr.includes("/^\\/api\\/operator\\/revenue-365(\\?detail=1)?$/") && /cmd === 'revenue-365'/.test(pr));
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
