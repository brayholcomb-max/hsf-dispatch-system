/* BUSINESS-DAY BOUNDARIES (ops-integrity-1, 2026-10-07).
 *
 * Every place this pass moved off a UTC date is held here at the edges where UTC and Georgia
 * disagree: 7:59 vs 8:01 PM EDT (UTC is already tomorrow), 11:59 PM vs 12:01 AM Georgia, the EST
 * equivalents (the UTC date turns at 7 PM in winter), and evening times on both DST days
 * (2026-11-01 fall back, 2027-03-14 spring forward).
 *
 * Instants are written as UTC ('...Z') and the expected Georgia day beside them, worked out by hand.
 * No hard-coded -04:00 / -05:00 anywhere: the code under test must find the offset itself.
 * The process runs in UTC, as a Worker does, so a local-time call cannot pass by accident.
 *
 * FAKE DATA ONLY.   node tests/backend/business-day-boundaries.test.mjs */
process.env.TZ = 'UTC';

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import { businessDate, businessDayOf, businessStamp, businessInstant, businessWindow,
         businessYearWindow, storedDaySql } from '../../functions/_lib/business-date.mjs';
import { dayMoney } from '../../functions/_lib/day-money.mjs';
import { backOfficeTotals } from '../../functions/_lib/back-office.mjs';
import { cashNotBanked } from '../../functions/_lib/money-evidence.mjs';
import { followUpsAwaitingReply, FOLLOW_UP_SENT } from '../../functions/_lib/customer-follow-up.mjs';
import { deriveObligations } from '../../functions/_lib/obligations.mjs';
import { judge, orderTouch, daysBetween as rrDaysBetween } from '../../functions/_lib/repeat-revenue.mjs';
import * as revenueApi from '../../functions/api/operator/revenue.js';
import * as revenueImportApi from '../../functions/api/operator/revenue-import.js';
import * as expensesApi from '../../functions/api/operator/expenses.js';
import * as pastDeliveryApi from '../../functions/api/operator/past-delivery.js';
import * as mirrorApi from '../../functions/api/operator/mirror-export.js';
import * as truthApi from '../../functions/api/operator/money-truth.js';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

/* THE BOUNDARY TABLE. [label, UTC instant, Georgia day, Georgia wall date, Georgia wall HH:MM] */
const B = [
  ['EDT 7:59 PM',                         '2026-10-03T23:59:00.000Z', '2026-10-03', '2026-10-03', '19:59'],
  ['EDT 8:01 PM (UTC already 10-04)',     '2026-10-04T00:01:00.000Z', '2026-10-03', '2026-10-03', '20:01'],
  ['EDT 11:59 PM',                        '2026-10-04T03:59:00.000Z', '2026-10-03', '2026-10-03', '23:59'],
  ['EDT 12:01 AM next day',               '2026-10-04T04:01:00.000Z', '2026-10-04', '2026-10-04', '00:01'],
  ['EST 6:59 PM',                         '2027-01-09T23:59:00.000Z', '2027-01-09', '2027-01-09', '18:59'],
  ['EST 7:01 PM (UTC already 01-10)',     '2027-01-10T00:01:00.000Z', '2027-01-09', '2027-01-09', '19:01'],
  ['EST 11:59 PM',                        '2027-01-10T04:59:00.000Z', '2027-01-09', '2027-01-09', '23:59'],
  ['EST 12:01 AM next day',               '2027-01-10T05:01:00.000Z', '2027-01-10', '2027-01-10', '00:01'],
  ['eve of fall back, Sat 11:59 PM EDT',  '2026-11-01T03:59:00.000Z', '2026-10-31', '2026-10-31', '23:59'],
  ['fall-back day 7:59 PM EST',           '2026-11-02T00:59:00.000Z', '2026-11-01', '2026-11-01', '19:59'],
  ['fall-back day 8:01 PM EST',           '2026-11-02T01:01:00.000Z', '2026-11-01', '2026-11-01', '20:01'],
  ['fall-back day 11:59 PM EST',          '2026-11-02T04:59:00.000Z', '2026-11-01', '2026-11-01', '23:59'],
  ['after fall back, 12:01 AM',           '2026-11-02T05:01:00.000Z', '2026-11-02', '2026-11-02', '00:01'],
  ['eve of spring forward, Sat 11:59 PM EST', '2027-03-14T04:59:00.000Z', '2027-03-13', '2027-03-13', '23:59'],
  ['spring-forward day 7:59 PM EDT',      '2027-03-14T23:59:00.000Z', '2027-03-14', '2027-03-14', '19:59'],
  ['spring-forward day 8:01 PM EDT',      '2027-03-15T00:01:00.000Z', '2027-03-14', '2027-03-14', '20:01'],
  ['spring-forward day 11:59 PM EDT',     '2027-03-15T03:59:00.000Z', '2027-03-14', '2027-03-14', '23:59'],
  ['after spring forward, 12:01 AM',      '2027-03-15T04:01:00.000Z', '2027-03-15', '2027-03-15', '00:01']
];
const DAYS = [...new Set(B.map((b) => b[2]))];
const words = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return ((h % 12) || 12) + ':' + String(m).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM'); };

/* A frozen clock for code that asks "what day is it now" (businessToday reads Date.now). */
const realNow = Date.now;
async function atClock(iso, fn) {
  Date.now = () => Date.parse(iso);
  try { return await fn(); } finally { Date.now = realNow; }
}

const TS = '2026-09-01T16:00:00.000Z';
const ADMIN = 'test-admin';
function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { rev: 1, active: 1, driver_hourly_cents: 1600, packages_json: '{}', created_at: TS });
  ins(raw, 'drivers', { id: 'drv_a', display_name: 'Ana Driver', phone: '(555) 010-0110', active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
  const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: ADMIN };
  const call = async (fn, path, body) => {
    const res = await fn({ request: new Request('https://hsf.test' + path, body
      ? { method: 'POST', headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { headers: { Authorization: 'Bearer ' + ADMIN } }), env, params: {}, waitUntil: () => {} });
    const j = await res.json();
    return { status: res.status, data: j.data || j, raw: j };
  };
  return { raw, db, call, env };
}
let seq = 0;
const id = (p) => p + '_' + (++seq).toString().padStart(4, '0');

/* ============================================================ 0. the policy itself */
console.log('\n== businessDate and the helpers, at every edge ==');
{
  for (const [label, utc, day, wd, wt] of B) {
    eq('businessDate  ' + label, businessDate(Date.parse(utc)), day);
    eq('businessDayOf ' + label, businessDayOf(utc), day);
    eq('businessStamp ' + label, businessStamp(utc), day + ' ' + words(wt));
    eq('businessInstant ' + wd + ' ' + wt + ' is ' + utc, businessInstant(wd, wt), utc);
  }
  eq('a bare date is kept as it is', businessDayOf('2026-10-03'), '2026-10-03');
  eq('a zoneless stamp is taken at its written date', businessDayOf('2026-10-03 21:30:00'), '2026-10-03');
  eq('nothing is nothing', businessDayOf(null), null);
  const w = (d) => businessWindow(d);
  eq('fall-back day is 25 hours', (Date.parse(w('2026-11-01').endIso) - Date.parse(w('2026-11-01').startIso)) / 3600000, 25);
  eq('spring-forward day is 23 hours', (Date.parse(w('2027-03-14').endIso) - Date.parse(w('2027-03-14').startIso)) / 3600000, 23);
  eq('the 2026 business year starts at Georgia midnight (EST)', businessYearWindow('2026').startIso, '2026-01-01T05:00:00.000Z');
  eq('  and ends at Georgia midnight on New Year', businessYearWindow('2026').endIso, '2027-01-01T05:00:00.000Z');
  eq('an invalid range matches nothing', storedDaySql({ stampCol: 'x' }, 'nope').sql, '0');

  /* storedDaySql against a real SQLite: each instant lands on its Georgia day only. */
  const { raw } = freshDb();
  raw.exec(`CREATE TABLE t (k TEXT, d TEXT, s TEXT)`);
  B.forEach(([label, utc], i) => raw.prepare(`INSERT INTO t VALUES (?, NULL, ?)`).run('b' + i, utc));
  raw.prepare(`INSERT INTO t VALUES ('stated', '2026-10-02', '2026-10-04T00:30:00.000Z')`).run();
  raw.prepare(`INSERT INTO t VALUES ('bare', NULL, '2026-10-03')`).run();
  for (const day of DAYS) {
    const q = storedDaySql({ dateCol: 'd', stampCol: 's' }, day);
    const got = raw.prepare(`SELECT k FROM t WHERE ${q.sql} ORDER BY k`).all(...q.binds).map((r) => r.k);
    const want = B.map((b, i) => (b[2] === day ? 'b' + i : null)).filter(Boolean)
      .concat(day === '2026-10-03' ? ['bare'] : []).sort();
    eq('storedDaySql ' + day + ': exactly the instants of that Georgia day', got, want);
  }
  const q2 = storedDaySql({ dateCol: 'd', stampCol: 's' }, '2026-10-02');
  ok('  a stated business date wins over the instant beside it',
    raw.prepare(`SELECT k FROM t WHERE ${q2.sql}`).all(...q2.binds).some((r) => r.k === 'stated'));
  const all = storedDaySql({ dateCol: 'd', stampCol: 's' }, '0000-01-01', '9999-12-31');
  eq('  the open-ended range still finds every row', raw.prepare(`SELECT COUNT(*) AS n FROM t WHERE ${all.sql}`).get(...all.binds).n, B.length + 2);
  ok('  and this suite spells no zone offset itself',
    !/[-+]0[45]:00['"]/.test(readFileSync(fileURLToPath(import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')));
}

/* ============================================================ 1. money added with no date */
console.log('\n== revenue.js: money added with no date is booked on the Georgia day ==');
{
  const { raw, call } = world();
  for (const [label, utc, day] of B) {
    const r = await atClock(utc, () => call(revenueApi.onRequestPost, '/api/operator/revenue',
      { amount: '100', received: 'YES', description: 'ZZ boundary ' + label }));
    const row = raw.prepare(`SELECT occurred_date FROM revenue_entries WHERE description = ?`).get('ZZ boundary ' + label);
    eq('added at ' + label + ' is booked on ' + day, row && row.occurred_date, day);
    if (r.status !== 200 && !row) console.log('   (response ' + r.status + ' ' + JSON.stringify(r.raw).slice(0, 200) + ')');
  }
}

console.log('\n== revenue.js / revenue-import.js: the default year is Georgia\'s ==');
{
  const { raw, call } = world();
  for (const [utc, year, label] of [['2027-01-01T00:01:00.000Z', '2026', 'New Year\'s Eve 7:01 PM EST'],
                                     ['2027-01-01T04:59:00.000Z', '2026', 'New Year\'s Eve 11:59 PM EST'],
                                     ['2027-01-01T05:01:00.000Z', '2027', 'New Year\'s Day 12:01 AM']]) {
    const r = await atClock(utc, () => call(revenueApi.onRequestGet, '/api/operator/revenue?list=1'));
    eq('the ledger opens on ' + year + ' at ' + label, r.data.year, year);
    const sheet = 'ZZ pasted ' + year + ' ' + utc;
    await atClock(utc, () => call(revenueImportApi.onRequestPost, '/api/operator/revenue-import',
      { workbook_id: 'zz', sheet_name: sheet, rows: [{ row_number: 1, name: 'ZZ Import', due: '100', paid: '100', date: '12/31' }] }));
    const row = raw.prepare(`SELECT occurred_date FROM revenue_entries WHERE source_ref LIKE ?`).get('zz|' + sheet + '|%');
    eq('  a pasted "12/31" with no year at ' + label + ' is ' + year + '-12-31', row && row.occurred_date, year + '-12-31');
  }
}

/* ============================================================ 2. money by day */
console.log('\n== day-money / back office / expenses: an evening expense or cash row stays on its day ==');
{
  const { raw, db, call } = world();
  B.forEach(([label, utc], i) => {
    ins(raw, 'expenses', { id: 'exp_b' + i, amount_cents: 100 * (i + 1), description: 'ZZ ' + label, occurred_at: utc,
      source: 'OPERATOR', status: 'RECORDED', data_mode: 'PRODUCTION', created_by: 'BRAY', created_at: utc, updated_at: utc });
    ins(raw, 'cash_custody', { id: 'csh_b' + i, amount_cents: 1000 + i, instrument: 'CASH', held_by_kind: 'OWNER', status: 'OPEN',
      source: 'MANUAL_CONFIRMED', data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: utc, updated_at: utc });
  });
  /* A stated business date wins: recorded Saturday 8:30 PM EDT, said to be Friday's. */
  ins(raw, 'expenses', { id: 'exp_stated', amount_cents: 7, description: 'ZZ stated', occurred_at: '2026-10-04T00:30:00.000Z',
    business_date: '2026-10-02', source: 'OPERATOR', status: 'RECORDED', data_mode: 'PRODUCTION', created_by: 'BRAY',
    created_at: TS, updated_at: TS });
  for (const day of DAYS) {
    const mine = B.map((b, i) => [b, i]).filter(([b]) => b[2] === day);
    const wantExp = mine.reduce((n, [, i]) => n + 100 * (i + 1), 0);
    const m = await dayMoney(db, day);
    eq('dayMoney ' + day + ': expenses are exactly that Georgia day\'s', m.costs.recorded_expenses_cents, wantExp);
    const dep = JSON.stringify(m).match(/csh_b\d+/g) || [];
    eq('  and the loose cash in the house is exactly that day\'s', [...new Set(dep)].sort(), mine.map(([, i]) => 'csh_b' + i).sort());
    const t = await backOfficeTotals(db, { from: day, to: day });
    eq('backOfficeTotals ' + day + ': same expenses', t.expenses.total_cents, wantExp);
  }
  eq('the stated expense is Friday\'s', (await dayMoney(db, '2026-10-02')).costs.recorded_expenses_cents, 7);
  const allTime = await backOfficeTotals(db, {});
  eq('the open-ended totals still count every expense', allTime.expenses.entries, B.length + 1);

  /* The year filter: New Year's Eve 7:01 PM EST is last year. */
  ins(raw, 'expenses', { id: 'exp_nye', amount_cents: 1, description: 'ZZ NYE', occurred_at: '2027-01-01T00:01:00.000Z',
    source: 'OPERATOR', status: 'RECORDED', data_mode: 'PRODUCTION', created_by: 'BRAY', created_at: TS, updated_at: TS });
  ins(raw, 'expenses', { id: 'exp_nyd', amount_cents: 1, description: 'ZZ NYD', occurred_at: '2027-01-01T05:01:00.000Z',
    source: 'OPERATOR', status: 'RECORDED', data_mode: 'PRODUCTION', created_by: 'BRAY', created_at: TS, updated_at: TS });
  const y26 = (await call(expensesApi.onRequestGet, '/api/operator/expenses?year=2026')).data.expenses.map((e) => e.id);
  const y27 = (await call(expensesApi.onRequestGet, '/api/operator/expenses?year=2027')).data.expenses.map((e) => e.id);
  ok('expenses ?year=2026 has New Year\'s Eve 7:01 PM EST', y26.includes('exp_nye'), y26);
  ok('  and not 12:01 AM on New Year\'s Day', !y26.includes('exp_nyd'), y26);
  ok('expenses ?year=2027 has New Year\'s Day and not the eve', y27.includes('exp_nyd') && !y27.includes('exp_nye'), y27);
  ok('  and the evening of 2027-01-09 (UTC 01-10) is in 2027', y27.includes('exp_b5'), y27);
}

/* ============================================================ 3. cash counted, not banked */
console.log('\n== money-evidence: cash counted in the evening is counted on that day ==');
{
  const { raw, db } = world();
  const DAY = '2026-10-03';
  ins(raw, 'routes', { id: 'rte_c', route_date: DAY, driver_id: 'drv_a', status: 'APPROVED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  B.forEach(([label, utc], i) => {
    const oid = 'ord_c' + i, sid = 'stp_c' + i;
    ins(raw, 'orders', { id: oid, customer_name: 'ZZ Cash ' + i, canonical_key: oid, amount_due_cents: 29500, order_status: 'COMPLETED',
      pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    ins(raw, 'route_stops', { id: sid, route_id: 'rte_c', order_id: oid, stop_sequence: i, status: 'COMPLETE',
      finalized_amount_cents: 29500, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    ins(raw, 'payment_status', { route_stop_id: sid, method: 'CASH', verified_amount_cents: 29500, custody_state: 'RECEIVED',
      reconciliation_status: 'RECONCILED', verified_by: 'BRAY', verified_at: utc, updated_at: utc });
  });
  const rows = await cashNotBanked(db);
  for (const [label, , day] of B) {
    const i = B.findIndex((b) => b[0] === label);
    const r = rows.find((x) => x.route_stop_id === 'stp_c' + i);
    eq('counted at ' + label + ' reads counted_on ' + day, r && r.counted_on, day);
  }
}

/* ============================================================ 4. labor end on the DST days */
console.log('\n== money-evidence: "back at HH:MM" is Georgia\'s wall clock, also on the DST days ==');
{
  /* [route date, close (UTC), return wall time, expected return instant, expected extra minutes] */
  const CASES = [
    ['2026-10-03', '2026-10-03T22:40:00.000Z', '20:01', '2026-10-04T00:01:00.000Z', 81],   // EDT, past the UTC turn
    ['2027-01-09', '2027-01-09T23:40:00.000Z', '19:01', '2027-01-10T00:01:00.000Z', 21],   // EST, past the UTC turn
    ['2026-11-01', '2026-11-01T23:40:00.000Z', '20:00', '2026-11-02T01:00:00.000Z', 80],   // fall back: 6:40 PM EST close
    ['2027-03-14', '2027-03-14T22:40:00.000Z', '20:00', '2027-03-15T00:00:00.000Z', 80]    // spring forward: 6:40 PM EDT close
  ];
  for (const [D, closeAt, back, wantAt, wantMin] of CASES) {
    const { raw, call } = world();
    const rid = 'rte_l_' + D;
    const oid = 'ord_l_' + D, sid = 'stp_l_' + D;
    const dep = new Date(Date.parse(closeAt) - 318 * 60000).toISOString();
    ins(raw, 'routes', { id: rid, route_date: D, driver_id: 'drv_a', status: 'APPROVED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    ins(raw, 'orders', { id: oid, customer_name: 'ZZ Labor', canonical_key: oid, amount_due_cents: 29500, order_status: 'COMPLETED',
      pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    ins(raw, 'route_stops', { id: sid, route_id: rid, order_id: oid, stop_sequence: 0, status: 'COMPLETE', finalized_amount_cents: 29500,
      data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    ins(raw, 'route_departures', { id: 'dep_' + rid, route_id: rid, driver_id: 'drv_a', delivery_date: D, departed_at: dep, created_at: TS, updated_at: TS });
    ins(raw, 'route_load_events', { id: 'le_' + rid, route_id: rid, driver_id: 'drv_a', delivery_date: D, load_index: 1, event: 'LEFT_BARN',
      client_created_at: dep, created_at: dep });
    ins(raw, 'completion_events', { event_id: 'ce_' + rid, route_stop_id: sid, event_type: 'COMPLETE', client_created_at: closeAt, server_received_at: closeAt });
    ins(raw, 'route_day_close', { route_id: rid, driver_id: 'drv_a', delivery_date: D, return_kind: 'CUSTOMER', return_at: null,
      closed_at: closeAt, received_at: closeAt, closed_by: 'DRIVER', recorded_late: 0, created_at: TS });
    ins(raw, 'employee_work', { id: 'wrk_' + rid, driver_id: 'drv_a', work_date: D, start_at: dep, end_at: closeAt, minutes: 318,
      source: 'APP_DERIVED', evidence: 'OBSERVED', route_id: rid, status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
    ins(raw, 'employee_compensation', { id: 'cmp_' + rid, driver_id: 'drv_a', work_id: 'wrk_' + rid, work_date: D, minutes: 318, hourly_cents: 1600,
      base_cents: 8480, owed_cents: 8480, paid_cents: null, payment_status: 'OWED', source: 'SYSTEM_DERIVED',
      status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
    const r = await call(truthApi.onRequestPost, '/api/operator/money-truth', { action: 'LABOR_END', route_id: rid, answer: 'RETURNED', return_time: back });
    const stated = raw.prepare(`SELECT after_json FROM audit_log WHERE entity_id = ? AND action = 'LABOR_END_STATED'`).get(rid);
    const after = stated ? JSON.parse(stated.after_json) : {};
    eq(D + ' back at ' + back + ' is ' + wantAt, after.return_at, wantAt);
    eq('  and owes ' + wantMin + ' more minutes', after.extra_minutes, wantMin);
    if (!stated) console.log('   (response ' + r.status + ' ' + JSON.stringify(r.raw).slice(0, 240) + ')');
  }
}

/* ============================================================ 5. words on screens */
console.log('\n== past-delivery / mirror export: an evening record shows its Georgia day ==');
{
  const { raw, call, env } = world();
  for (const [label, utc, day] of [B[1], B[5], B[10], B[15]]) {
    const oid = id('ord_pd');
    ins(raw, 'orders', { id: oid, customer_name: 'ZZ Past', canonical_key: oid, amount_due_cents: 29500, order_status: 'COMPLETED',
      pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    ins(raw, 'past_deliveries', { id: id('pd'), order_id: oid, delivered_on: day, reason: 'ZZ', recorded_by: 'BRAY', recorded_at: utc });
    const r = await call(pastDeliveryApi.onRequestPost, '/api/operator/past-delivery', { order_id: oid, delivered_on: day, reason: 'again' });
    ok('recorded at ' + label + ': "already recorded by hand on ' + day + '"',
      new RegExp('recorded by hand on ' + day + '\\.').test(String(r.data.note || '')), r.data);
    const rev = id('rev_ev');
    ins(raw, 'review_events', { id: rev, reviewer_name: 'ZZ Reviewer ' + label, normalized_name: 'zz', imported_at: utc });
    ins(raw, 'review_thankyous', { id: id('ty'), review_event_id: rev, sent_at: utc });
  }
  const res = await mirrorApi.onRequestGet({ request: new Request('https://hsf.test/api/operator/mirror-export',
    { headers: { Authorization: 'Bearer ' + ADMIN } }), env, params: {}, waitUntil: () => {} });
  const text = JSON.stringify(await res.json());
  for (const [label, , day] of [B[1], B[5], B[10], B[15]]) {
    ok('mirror export: thanked at ' + label + ' reads "sent ' + day + '"', text.includes('sent ' + day), text.slice(0, 200));
  }
  ok('  and never the UTC date of the 8:01 PM EDT one', !text.includes('sent 2026-10-04'));
}

console.log('\n== TODAY: "Checked today at" is Georgia\'s clock ==');
{
  for (const [label, utc, , , wt] of [B[1], B[5], B[10], B[15]]) {
    const { raw, env } = world();
    ins(raw, 'operator_settings', { key: 'texts_checked', value_json: JSON.stringify({ at: utc, by: 'BRAY' }), updated_at: utc });
    const later = new Date(Date.parse(utc) + 5 * 60000).toISOString();
    const res = await atClock(later, () => todayGet({ request: new Request('https://hsf.test/api/operator/today',
      { headers: { Authorization: 'Bearer ' + ADMIN } }), env, params: {}, waitUntil: () => {} }));
    const t = JSON.stringify(await res.json());
    ok('checked at ' + label + ' says "Checked today at ' + words(wt) + '"', t.includes('Checked today at ' + words(wt) + ' by BRAY'),
      (t.match(/Checked today[^"]*/) || [t.slice(0, 200)])[0]);
  }
}

console.log('\n== obligations: "Waiting since" is Georgia\'s date and clock ==');
{
  const { raw, db } = world();
  for (const [label, utc, day, , wt] of [B[1], B[5], B[10], B[15]]) {
    const oid = id('ord_ack');
    /* A package, because an order with none gets the NO_PACKAGE card instead of a thank-you (no-package.mjs). */
    ins(raw, 'orders', { id: oid, customer_name: 'ZZ Ack ' + label, canonical_key: oid, order_status: 'NEW', pre_cutover: 0, package: 'JUNIOR',
      data_mode: 'PRODUCTION', created_at: utc, updated_at: utc });
  }
  /* "late" is hours since the order on the real clock: freeze it after every fixture. */
  await atClock('2027-04-01T16:00:00.000Z', () => deriveObligations(db, { date: '2027-04-01' }));
  for (const [label, utc, day, , wt] of [B[1], B[5], B[10], B[15]]) {
    const o = raw.prepare(`SELECT detail FROM operator_obligations o JOIN orders r ON r.id = o.entity_id
                            WHERE o.type = 'ACKNOWLEDGE' AND r.customer_name = ?`).get('ZZ Ack ' + label);
    eq('order at ' + label + ': waiting since ' + day + ' ' + words(wt), o && o.detail, 'Waiting since ' + day + ' ' + words(wt));
  }
}

/* ============================================================ 6. follow-ups awaiting a reply */
console.log('\n== customer follow-up: the awaiting-reply window starts at Georgia midnight ==');
{
  const { raw, db } = world();
  /* today 2026-10-10, 7 days: the window opens at the start of 2026-10-03 in Georgia. */
  const sent = [['before: 10-02 11:59 PM EDT', '2026-10-03T03:59:00.000Z', false],
                ['after: 10-03 12:01 AM EDT', '2026-10-03T04:01:00.000Z', true]];
  for (const [label, utc] of sent) {
    const oid = id('ord_fu');
    ins(raw, 'orders', { id: oid, customer_name: 'ZZ FU ' + label, canonical_key: oid, order_status: 'COMPLETED', pre_cutover: 0,
      data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    ins(raw, 'communication_events', { id: id('com'), order_id: oid, type: FOLLOW_UP_SENT, status: 'SENT', actor_type: 'OPERATOR',
      occurred_at: utc, created_at: utc });
  }
  const got = (await followUpsAwaitingReply(db, { today: '2026-10-10' })).map((r) => r.customer_name);
  for (const [label, , inside] of sent) {
    eq('sent ' + label + (inside ? ' is awaiting a reply' : ' is outside the 7 days'), got.includes('ZZ FU ' + label), inside);
  }
  /* Winter: today 2027-01-16, window opens 2027-01-09 00:00 EST. */
  const { raw: raw2, db: db2 } = world();
  for (const [label, utc] of [['w-before', '2027-01-09T04:59:00.000Z'], ['w-after', '2027-01-09T05:01:00.000Z']]) {
    const oid = id('ord_fu');
    ins(raw2, 'orders', { id: oid, customer_name: 'ZZ FU ' + label, canonical_key: oid, order_status: 'COMPLETED', pre_cutover: 0,
      data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    ins(raw2, 'communication_events', { id: id('com'), order_id: oid, type: FOLLOW_UP_SENT, status: 'SENT', actor_type: 'OPERATOR',
      occurred_at: utc, created_at: utc });
  }
  const got2 = (await followUpsAwaitingReply(db2, { today: '2027-01-16' })).map((r) => r.customer_name);
  eq('EST: 01-08 11:59 PM is outside, 01-09 12:01 AM is inside', [got2.includes('ZZ FU w-before'), got2.includes('ZZ FU w-after')], [false, true]);
}

/* ============================================================ 7. reorder due day */
console.log('\n== repeat revenue: an evening order\'s anniversary is its Georgia day ==');
{
  /* judge() reads every past contact as `orders` (reorder-change-9, release C): the old `paid` list and the
     row's last_ordered_date field are gone. The order's Georgia day is orderTouch().ordered (what judge
     takes as the last order date), and it surfaces as the anniversary and the anniversary-closest priority. */
  const orderRow = (orderedAt, delivered) => ({ id: 'ord_rr', phone: '(555) 010-9999', customer_name: 'ZZ Reorder Smith',
    package: 'JUNIOR', order_status: 'COMPLETED', archived_at: null, ordered_at: orderedAt, created_at: orderedAt,
    stop_date: delivered, revenue_cents: 29500 });
  const rowsFor = (orderedAt, delivered) => ({
    orders: [orderRow(orderedAt, delivered)], open: [], recovery: [], owed: [], consent: [], linked: [], seasonRows: [] });
  /* label, ordered (UTC instant), its Georgia day, delivered, today, anniversary, days from today to it (a UTC slice reads one more) */
  const CASES = [
    ['EDT 8:01 PM', '2025-10-04T00:01:00.000Z', '2025-10-03', '2025-10-11', '2026-09-25', '2026-10-03', 8],
    ['EST 7:01 PM', '2026-01-10T00:01:00.000Z', '2026-01-09', '2026-01-17', '2026-12-30', '2027-01-09', 10],
    ['fall-back day 8:01 PM EST', '2025-11-02T01:01:00.000Z', '2025-11-01', '2025-11-08', '2026-10-25', '2026-11-01', 7],
    ['spring-forward day 8:01 PM EDT', '2026-03-15T00:01:00.000Z', '2026-03-14', '2026-03-21', '2027-03-05', '2027-03-14', 9]
  ];
  for (const [label, orderedAt, orderedDay, delivered, today, ann, gap] of CASES) {
    eq('ordered ' + label + ': ordered on ' + orderedDay, orderTouch(orderRow(orderedAt, delivered)).ordered, orderedDay);
    const [j] = judge(rowsFor(orderedAt, delivered), today);
    eq('  anniversary ' + ann, j && j.anniversary_date, ann);
    eq('  anniversary is ' + gap + ' days from ' + today, j && j.priority && j.priority.anniversary_gap, gap);
  }
  eq('days between an 8:01 PM EDT instant and the next Georgia day is 1', rrDaysBetween('2026-10-04T00:01:00.000Z', '2026-10-04'), 1);
  eq('  and 0 to its own Georgia day', rrDaysBetween('2026-10-04T00:01:00.000Z', '2026-10-03'), 0);
}

/* ============================================================ 8. the Operator's own reading */
console.log('\n== Operator bizDayOf (operator.js) on the same edges ==');
{
  await import('../../business-date-client.js');
  const src = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  const m = /function bizDayOf\(v\) \{[\s\S]*?\n {2}\}/.exec(src);
  ok('operator.js defines bizDayOf', !!m);
  const bizDayOf = m ? new Function('HSFBusinessDate', m[0] + '\nreturn bizDayOf;')(globalThis.HSFBusinessDate) : () => null;
  for (const [label, utc, day] of B) eq('bizDayOf ' + label, bizDayOf(utc), day);
  eq('bizDayOf keeps a bare date', bizDayOf('2026-10-03'), '2026-10-03');
  eq('bizDayOf of nothing is empty', bizDayOf(null), '');
  /* The reorder follow-up row that said "Asked <day>" is gone (one text, then done, owner 2026-11-03); no reorder
     sent_at is ever sliced to a UTC day in its place. */
  ok('the truck note uses it, and no reorder send day is a UTC slice',
    /' on ' \+ esc\(bizDayOf\(p\.entered_at\)\)/.test(src) && !/\bo\.sent_at\)?\.slice\(0, ?10\)/.test(src) && !/data-rr-follow=/.test(src));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
if (failures) process.exit(1);
