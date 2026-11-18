/* REVENUE, PAST 365 DAYS (rev365-1, owner 2026-11-17).
 *
 * The owner's question: "what's the max revenue that we've done in the past 365 ... it should all be
 * codified into some type of algorithm that figures out and corrects". Two figures and one check:
 *
 *   PAST 365 DAYS   revenue for the business dates end-364 .. end (inclusive), end = Georgia's today
 *   BEST 365 DAYS   the largest such window ending on any date up to today, and its dates
 *   THE CHECK       HSF Money against the owner's sheet, month by month, with the rows behind every
 *                   difference. Neither side is trusted silently.
 *
 * ONE DAILY SERIES, TWO SOURCES, ONE CUTOVER (LEDGER_CUTOVER):
 *   business date >= cutover  HSF Money (revenue_entries): PRODUCTION, never VOID, and per row the
 *                             money that actually ARRIVED for HSF = the smaller of received and charged.
 *                             That is revenue.mjs revenueTotals' "collected", so the MONEY tab's year
 *                             figure and this one can never disagree about a row. A driver's tip is never
 *                             in it (tip_cents is not read; a DRIVER_TIP excess is above the charge) and an
 *                             overpayment nobody has classified is not counted until somebody does.
 *   business date <  cutover  the owner's Revenue Track rows (revenue_history_rows, migration 0127), the
 *                             newest version of each sheet row, its Paid column (blank Paid = 0, listed).
 *   Rows on the wrong side of the cutover are never counted twice: a history row on or after it is
 *   comparison-only (the 2026 tab), and a ledger row before it is left out AND listed as a finding.
 *
 * WHY 2026-03-01. The 2025 season's last sheet row is 2026-02-07 and HSF Money's first row is
 * 2026-05-12; any cutover in that gap gives identical totals. The first of a month keeps the
 * month-by-month check whole. Moving it is a code change with a test, never a setting.
 *
 * AN EMPTY ANSWER IS NOT ZERO. A window reaching before the cutover with no history imported is
 * UNKNOWN (null + reason), never "$0 before the app". A check with no sheet rows to compare is UNKNOWN,
 * never "all match".
 *
 * Pure functions first (every rule is tested without a database), then the one loader. */

import { addDays, daysBetween, businessDate } from './business-date.mjs';
import { dollarStringFromCents, newId, nowIso, audit } from './db.mjs';
import { nameScore } from './money-truth.mjs';

export const LEDGER_CUTOVER = '2026-03-01';
export const WINDOW_DAYS = 365;
export const HISTORY_KEY = /^RT2:(\d{4}):r(\d{1,5})$/;
export const DATE_METHODS = ['PARSED', 'ORDER_DATE', 'NEAREST_ABOVE', 'WEEKDAY', 'SECTION'];

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isIso = (d) => typeof d === 'string' && ISO.test(d) && addDays(d, 0) === d;
const int = (v) => (typeof v === 'number' && Number.isInteger(v) ? v : null);
/* $94,405.26 from integer cents, by string, never through a float. */
export function usd(c) {
  if (c === null || c === undefined) return null;
  const s = dollarStringFromCents(c);
  const neg = s.startsWith('-'), [whole, frac] = (neg ? s.slice(1) : s).split('.');
  return (neg ? '-' : '') + '$' + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + frac;
}

/* ------------------------------------------------------------------ the two sources, per row */

/* HSF revenue from one ledger row: money that arrived, never more than was charged. null = not revenue
   at all (practice / test data, or VOID). */
export function appRevenueCents(r) {
  if (!r || r.data_mode !== 'PRODUCTION' || r.status === 'VOID') return null;
  const amount = Math.max(0, Number(r.amount_cents) || 0);
  const received = Math.max(0, Number(r.received_cents) || 0);
  return Math.min(amount, received);
}

/* The newest version of every sheet row. */
export function latestHistory(rows) {
  const best = new Map();
  for (const r of rows || []) {
    const k = r.source_key, cur = best.get(k);
    if (!cur || Number(r.version) > Number(cur.version)) best.set(k, r);
  }
  return [...best.values()];
}

/* ------------------------------------------------------------------ the daily series */

export function dailySeries({ appRows = [], historyRows = [], cutover = LEDGER_CUTOVER } = {}) {
  const days = new Map();
  const add = (d, c) => { if (c) days.set(d, (days.get(d) || 0) + c); };
  const app = { rows: 0, cents: 0, first: null, last: null, before_cutover: [], bad_date: [], over_price_cents: 0 };
  for (const r of appRows) {
    const c = appRevenueCents(r);
    if (c === null) continue;
    const d = r.occurred_date;
    if (!isIso(d)) { app.bad_date.push({ id: r.id, date: d, cents: c, name: r.customer_name || null }); continue; }
    if (d < cutover) { app.before_cutover.push({ id: r.id, date: d, cents: c, name: r.customer_name || null }); continue; }
    app.rows++; app.cents += c; add(d, c);
    app.over_price_cents += Math.max(0, (Number(r.received_cents) || 0) - c);
    if (!app.first || d < app.first) app.first = d;
    if (!app.last || d > app.last) app.last = d;
  }
  const hist = { rows: 0, cents: 0, first: null, last: null, comparison_only: 0, blank_paid: [], imported_at: null };
  for (const h of latestHistory(historyRows)) {
    if (h.imported_at && (!hist.imported_at || h.imported_at > hist.imported_at)) hist.imported_at = h.imported_at;
    const d = h.business_date;
    if (!isIso(d)) continue;                  /* the table's CHECK makes this unreachable; never counted */
    if (d >= cutover) { hist.comparison_only++; continue; }
    const c = Math.max(0, Number(h.revenue_cents) || 0);
    hist.rows++; hist.cents += c; add(d, c);
    if (h.paid_cents === null && !h.canceled && h.due_cents) {
      hist.blank_paid.push({ source_key: h.source_key, date: d, name: h.customer_name || null, due_cents: h.due_cents });
    }
    if (!hist.first || d < hist.first) hist.first = d;
    if (!hist.last || d > hist.last) hist.last = d;
  }
  return { days, app, history: hist, cutover };
}

/* Revenue for the inclusive window end-(n-1) .. end. */
export function windowCents(days, end, n = WINDOW_DAYS) {
  const start = addDays(end, -(n - 1));
  let total = 0;
  for (const [d, c] of days) if (d >= start && d <= end) total += c;
  return { start, end, cents: total };
}

/* The largest window ending on any date from the first revenue day to `through`. Ties: the earliest
   end date is the window; `same_through` says how long the same total held. */
export function bestWindow(days, through, n = WINDOW_DAYS) {
  const dates = [...days.keys()].filter((d) => d <= through).sort();
  if (!dates.length) return null;
  const first = dates[0];
  const span = daysBetween(first, through);
  const arr = new Array(span + 1).fill(0);
  for (const d of dates) arr[daysBetween(first, d)] += days.get(d);
  let run = 0, best = -1, bestAt = 0, sameTo = 0;
  for (let i = 0; i <= span; i++) {
    run += arr[i];
    if (i - n >= 0) run -= arr[i - n];
    if (run > best) { best = run; bestAt = i; sameTo = i; }
    else if (run === best && sameTo === i - 1) sameTo = i;
  }
  const end = addDays(first, bestAt);
  return { start: addDays(end, -(n - 1)), end, cents: best, same_through: addDays(first, sameTo) };
}

/* ------------------------------------------------------------------ the figures */

export function revenue365({ appRows = [], historyRows = [], today, cutover = LEDGER_CUTOVER, n = WINDOW_DAYS } = {}) {
  if (!isIso(today)) throw new Error('revenue365 needs today as YYYY-MM-DD');
  const s = dailySeries({ appRows, historyRows, cutover });
  const start = addDays(today, -(n - 1));
  const needsHistory = start < cutover;
  const historyKnown = s.history.rows > 0;
  const unknown = (why) => ({ cents: null, display: null, unknown: why });

  const past = needsHistory && !historyKnown
    ? { start, end: today, ...unknown('HISTORY_NOT_IMPORTED') }
    : (() => { const w = windowCents(s.days, today, n); return { ...w, display: usd(w.cents), unknown: null }; })();
  /* Best ever reaches back to the first season, so it needs the history whatever today is. */
  const bw = historyKnown ? bestWindow(s.days, today, n) : null;
  const best = !historyKnown ? unknown('HISTORY_NOT_IMPORTED')
    : bw ? { ...bw, display: usd(bw.cents), unknown: null } : unknown('NO_REVENUE_ROWS');

  return {
    today, cutover, window_days: n,
    past_365: past,
    best_365: best,
    is_best_now: !!(best.end && past.cents !== null && past.cents === best.cents),
    sources: {
      app: { rows: s.app.rows, cents: s.app.cents, first: s.app.first, last: s.app.last,
        over_price_not_counted_cents: s.app.over_price_cents,
        before_cutover: s.app.before_cutover, bad_date: s.app.bad_date },
      sheet_history: { rows: s.history.rows, cents: s.history.cents, first: s.history.first, last: s.history.last,
        comparison_only_rows: s.history.comparison_only, blank_paid: s.history.blank_paid,
        imported_at: s.history.imported_at }
    },
    freshness: freshnessLine({ today, cutover, app: s.app, history: s.history, historyKnown })
  };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function shortDate(d, withYear = true) {
  if (!isIso(d)) return '';
  const [y, m, day] = d.split('-').map(Number);
  return MONTHS[m - 1] + ' ' + day + (withYear ? ', ' + y : '');
}

function freshnessLine({ today, cutover, app, history, historyKnown }) {
  const imported = history.imported_at ? businessDate(history.imported_at) : null;
  const ledger = app.last ? 'HSF Money through ' + shortDate(app.last, false) : 'HSF Money (no entries yet)';
  if (!historyKnown) {
    return 'Counted today (' + shortDate(today, false) + ') from ' + ledger +
      '. The sheet before ' + shortDate(cutover) + ' is not imported, so a full 365 days is not known yet.';
  }
  return 'Counted today (' + shortDate(today, false) + ') from ' + ledger + ' and the sheet before ' +
    shortDate(cutover) + (imported ? ' (imported ' + shortDate(imported, false) + ')' : '') + '.';
}

/* ------------------------------------------------------------------ the check: HSF Money vs the sheet */

/* Every business date on or after the cutover, both sides, month by month; then, on every DAY where the
   two disagree, the rows behind it paired into findings:
     DATE_DIFFERS    same person, same money, different day (moves money between days, not the total)
     AMOUNT_DIFFERS  same person within 10 days, different money
     APP_ONLY        in HSF Money, not on the sheet
     SHEET_ONLY      on the sheet, not in HSF Money
   The findings' effects add up to the whole difference, by construction: rows on matching days and
   same-day matches contribute nothing, and every other row is in exactly one finding. */
export function reconcile({ appRows = [], historyRows = [], cutover = LEDGER_CUTOVER, through = null } = {}) {
  const inRange = (d) => isIso(d) && d >= cutover && (!through || d <= through);
  const app = [];
  for (const r of appRows) {
    const c = appRevenueCents(r);
    if (c === null || !inRange(r.occurred_date)) continue;
    app.push({ side: 'APP', id: r.id, date: r.occurred_date, name: r.customer_name || '', cents: c,
      over_price_cents: Math.max(0, (Number(r.received_cents) || 0) - c), status: r.status });
  }
  const sheet = latestHistory(historyRows).filter((h) => inRange(h.business_date)).map((h) => ({
    side: 'SHEET', source_key: h.source_key, date: h.business_date, name: h.customer_name || '',
    cents: Math.max(0, Number(h.revenue_cents) || 0), date_method: h.date_method }));

  if (!sheet.length) {
    return { status: 'UNKNOWN', reason: 'NO_SHEET_ROWS_TO_COMPARE', cutover, months: [], findings: [],
      app_cents: app.reduce((a, r) => a + r.cents, 0), sheet_cents: null, difference_cents: null,
      words: 'The sheet’s rows from ' + shortDate(cutover) + ' on are not imported, so nothing has been checked.' };
  }

  const byDay = (rows) => { const m = new Map(); for (const r of rows) m.set(r.date, (m.get(r.date) || 0) + r.cents); return m; };
  const aDay = byDay(app), sDay = byDay(sheet);
  const allDays = [...new Set([...aDay.keys(), ...sDay.keys()])].sort();
  const monthMap = new Map();
  for (const d of allDays) {
    const k = d.slice(0, 7);
    const m = monthMap.get(k) || { month: k, app_cents: 0, sheet_cents: 0 };
    m.app_cents += aDay.get(d) || 0; m.sheet_cents += sDay.get(d) || 0;
    monthMap.set(k, m);
  }
  const months = [...monthMap.values()].map((m) => ({ ...m, difference_cents: m.app_cents - m.sheet_cents,
    agrees: m.app_cents === m.sheet_cents }));

  const offDays = new Set(allDays.filter((d) => (aDay.get(d) || 0) !== (sDay.get(d) || 0)));
  let A = app.filter((r) => offDays.has(r.date));
  let S = sheet.filter((r) => offDays.has(r.date));
  const findings = [];
  const take = (pred, kind, rank) => {
    for (const a of [...A]) {
      const cands = S.filter((s) => pred(a, s)).sort((x, y) => rank(a, x) - rank(a, y) ||
        String(x.source_key).localeCompare(String(y.source_key)));
      if (!cands.length) continue;
      const s = cands[0];
      A = A.filter((x) => x !== a); S = S.filter((x) => x !== s);
      if (kind) findings.push(finding(kind, a, s));
    }
  };
  const same = (a, s) => nameScore(a.name, s.name) >= 0.5;
  const gap = (a, s) => Math.abs(daysBetween(a.date, s.date));
  take((a, s) => a.date === s.date && a.cents === s.cents && same(a, s), null, () => 0);
  take((a, s) => a.cents === s.cents && same(a, s) && gap(a, s) <= 60, 'DATE_DIFFERS', gap);
  take((a, s) => same(a, s) && gap(a, s) <= 10, 'AMOUNT_DIFFERS', gap);
  for (const a of A) findings.push(finding('APP_ONLY', a, null));
  for (const s of S) findings.push(finding('SHEET_ONLY', null, s));
  findings.sort((x, y) => String(x.date).localeCompare(String(y.date)) || x.kind.localeCompare(y.kind));

  const appCents = app.reduce((a, r) => a + r.cents, 0);
  const sheetCents = sheet.reduce((a, r) => a + r.cents, 0);
  const moneyFindings = findings.filter((f) => f.effect_cents !== 0);
  return {
    status: moneyFindings.length ? 'DIFFERENT' : 'MATCH', reason: null, cutover,
    app_cents: appCents, sheet_cents: sheetCents, difference_cents: appCents - sheetCents,
    explained_cents: findings.reduce((a, f) => a + f.effect_cents, 0),
    months, findings,
    counts: { months: months.length, months_differ: months.filter((m) => !m.agrees).length,
      money: moneyFindings.length, dates: findings.length - moneyFindings.length },
    words: moneyFindings.length
      ? moneyFindings.length + (moneyFindings.length === 1 ? ' row disagrees' : ' rows disagree') +
        ' with the sheet by money (' + usd(Math.abs(appCents - sheetCents)) + ' in all)' +
        (findings.length > moneyFindings.length ? '; ' + (findings.length - moneyFindings.length) + ' only by date' : '') + '.'
      : findings.length
        ? 'The money matches the sheet; ' + findings.length + (findings.length === 1 ? ' row has' : ' rows have') + ' a different date.'
        : 'HSF Money and the sheet agree on every day from ' + shortDate(cutover) + '.'
  };
}

function finding(kind, a, s) {
  const effect = (a ? a.cents : 0) - (s ? s.cents : 0);
  const words = {
    DATE_DIFFERS: 'Same money, different day: HSF Money ' + shortDate(a && a.date, false) + ', the sheet ' +
      shortDate(s && s.date, false) + (s && s.date_method !== 'PARSED' ? ' (the sheet’s date was blank or unreadable)' : '') + '.',
    AMOUNT_DIFFERS: 'HSF Money ' + usd(a && a.cents) + ', the sheet ' + usd(s && s.cents) + '.',
    APP_ONLY: 'In HSF Money (' + usd(a && a.cents) + '), not on the sheet.',
    SHEET_ONLY: 'On the sheet (' + usd(s && s.cents) + '), not in HSF Money.'
  }[kind];
  return {
    kind, date: (a && a.date) || (s && s.date), name: (a && a.name) || (s && s.name),
    effect_cents: kind === 'DATE_DIFFERS' ? 0 : effect,
    app: a ? { id: a.id, date: a.date, name: a.name, cents: a.cents, over_price_cents: a.over_price_cents, status: a.status } : null,
    sheet: s ? { source_key: s.source_key, date: s.date, name: s.name, cents: s.cents, date_method: s.date_method } : null,
    words
  };
}

/* What the 365 figures would be if the sheet decided every date (the sheet-only answer the owner already
   has), so the screen can say exactly how far apart the two are and which rows make the gap. */
export function sheetOnlyFigures({ historyRows = [], today, n = WINDOW_DAYS }) {
  const days = new Map();
  for (const h of latestHistory(historyRows)) {
    if (!isIso(h.business_date)) continue;
    days.set(h.business_date, (days.get(h.business_date) || 0) + Math.max(0, Number(h.revenue_cents) || 0));
  }
  if (!days.size) return null;
  return { past_365: windowCents(days, today, n), best_365: bestWindow(days, today, n) };
}

/* A second, independent source: the linkage import (legacy_ledger_rows, 0083) kept its own copy of 203
   sheet rows on 2026-09-28. ledger_row_index is the sheet row - 1. Where both hold a row, the money must
   agree; a difference means the sheet changed since (or one import misread it), and is shown. */
export function crossCheckLinkage(historyRows, linkageRows) {
  const byKey = new Map(latestHistory(historyRows).map((h) => [h.source_key, h]));
  if (!byKey.size || !(linkageRows || []).length) return { checked: 0, agree: 0, differ: [], missing: 0 };
  let checked = 0, agree = 0, missing = 0;
  const differ = [];
  for (const l of linkageRows) {
    const key = 'RT2:' + l.ledger_tab + ':r' + (Number(l.ledger_row_index) + 1);
    const h = byKey.get(key);
    if (!h) { missing++; continue; }
    checked++;
    const then = Number(l.paid_cents) || 0, now = Number(h.paid_cents) || 0;
    const dateClash = l.ledger_date && isIso(l.ledger_date) && h.date_method === 'PARSED' && l.ledger_date !== h.business_date;
    if (then === now && !dateClash) { agree++; continue; }
    differ.push({ source_key: key, name: h.customer_name || null, linkage_paid_cents: then, sheet_paid_cents: now,
      linkage_date: l.ledger_date || null, sheet_date: h.business_date });
  }
  return { checked, agree, differ, missing };
}

/* ------------------------------------------------------------------ the history import */

const rowHashInput = (r) => JSON.stringify([r.workbook_id, r.tab, r.sheet_row, r.customer_name || null, r.business_date,
  r.date_text || null, r.date_method, int(r.due_cents), int(r.paid_cents), r.canceled ? 1 : 0, r.revenue_cents]);
async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function validateHistoryRow(r) {
  const problems = [];
  const m = HISTORY_KEY.exec(String((r && r.source_key) || ''));
  if (!m) problems.push('source_key must look like RT2:<tab>:r<row>');
  else {
    if (String(r.tab) !== m[1]) problems.push('tab does not match source_key');
    if (Number(r.sheet_row) !== Number(m[2])) problems.push('sheet_row does not match source_key');
  }
  if (!r || !String(r.workbook_id || '').trim()) problems.push('workbook_id is required');
  if (!isIso(r && r.business_date)) problems.push('business_date must be a real YYYY-MM-DD');
  if (!DATE_METHODS.includes(r && r.date_method)) problems.push('date_method must be one of ' + DATE_METHODS.join(', '));
  for (const f of ['due_cents', 'paid_cents']) {
    if (r && r[f] !== null && r[f] !== undefined && int(r[f]) === null) problems.push(f + ' must be whole cents or null');
  }
  if (!r || int(r.revenue_cents) === null || r.revenue_cents < 0) problems.push('revenue_cents must be whole cents, not negative');
  else if (r.revenue_cents !== Math.max(0, int(r.paid_cents) || 0)) problems.push('revenue_cents must equal Paid (blank Paid = 0)');
  return problems;
}

/* Pure plan: what an import of `incoming` would do against what is stored. ADD a row never seen, SAME
   for an unchanged row, CHANGE (a new version, the old kept) for a row whose cells changed, MISSING for
   a stored row the sheet no longer has in a tab being imported (reported, kept, still counted). */
export async function planHistoryImport(existing, incoming) {
  const latest = new Map(latestHistory(existing).map((r) => [r.source_key, r]));
  const plan = { add: [], same: [], change: [], refused: [], missing: [] };
  const seen = new Set();
  for (const raw of incoming || []) {
    const r = { ...raw, canceled: raw && raw.canceled ? 1 : 0,
      due_cents: raw && raw.due_cents === undefined ? null : raw && raw.due_cents,
      paid_cents: raw && raw.paid_cents === undefined ? null : raw && raw.paid_cents };
    const problems = validateHistoryRow(r);
    if (!problems.length && seen.has(r.source_key)) problems.push('the same source_key twice in one import');
    if (problems.length) { plan.refused.push({ source_key: (raw && raw.source_key) || null, problems }); continue; }
    seen.add(r.source_key);
    const hash = await sha256(rowHashInput(r));
    const cur = latest.get(r.source_key);
    if (!cur) plan.add.push({ ...r, version: 1, content_hash: hash });
    else if (cur.content_hash === hash) plan.same.push({ source_key: r.source_key });
    else plan.change.push({ ...r, version: Number(cur.version) + 1, content_hash: hash,
      before: { business_date: cur.business_date, paid_cents: cur.paid_cents, revenue_cents: cur.revenue_cents,
        customer_name: cur.customer_name } });
  }
  const tabs = new Set([...seen].map((k) => k.split(':')[1]));
  for (const [k, r] of latest) if (tabs.has(String(r.tab)) && !seen.has(k)) plan.missing.push({ source_key: k, revenue_cents: r.revenue_cents });
  const byTab = {};
  for (const r of [...plan.add, ...plan.change]) {
    const t = byTab[r.tab] || (byTab[r.tab] = { rows: 0, revenue_cents: 0 });
    t.rows++; t.revenue_cents += r.revenue_cents;
  }
  plan.counts = { add: plan.add.length, same: plan.same.length, change: plan.change.length,
    refused: plan.refused.length, missing: plan.missing.length, by_tab: byTab };
  /* The reviewed plan's fingerprint: an apply must name it, so what is written is exactly what was read. */
  plan.plan_sha256 = await sha256(JSON.stringify([...plan.add, ...plan.change]
    .map((r) => [r.source_key, r.version, r.content_hash])));
  return plan;
}

export async function readHistory(db) {
  const { results = [] } = await db.prepare(
    `SELECT * FROM revenue_history_rows ORDER BY source_key, version`).all();
  return results;
}

export async function applyHistoryImport(db, plan, { actor = 'OPERATOR', batch = newId('rhb') } = {}) {
  const ts = nowIso();
  const rows = [...plan.add, ...plan.change];
  const stmt = (r) => db.prepare(
    `INSERT INTO revenue_history_rows
       (id, source_key, version, workbook_id, tab, sheet_row, customer_name, business_date, date_text, date_method,
        due_cents, paid_cents, canceled, revenue_cents, raw_json, content_hash, import_batch, imported_at, imported_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (source_key, version) DO NOTHING`
  ).bind(newId('rhr'), r.source_key, r.version, String(r.workbook_id), String(r.tab), Number(r.sheet_row),
    r.customer_name || null, r.business_date, r.date_text == null ? null : String(r.date_text), r.date_method,
    int(r.due_cents), int(r.paid_cents), r.canceled ? 1 : 0, r.revenue_cents,
    JSON.stringify(r.raw === undefined ? null : r.raw), r.content_hash, batch, ts, actor);
  for (let i = 0; i < rows.length; i += 50) await db.batch(rows.slice(i, i + 50).map(stmt));
  await audit(db, { actorType: 'OPERATOR', actorId: actor, action: 'REVENUE_HISTORY_IMPORTED',
    entityType: 'revenue_history', entityId: batch,
    after: { added: plan.add.length, new_versions: plan.change.length, unchanged: plan.same.length,
      missing_from_sheet: plan.missing.length, plan_sha256: plan.plan_sha256 } });
  return { batch, written: rows.length };
}

/* ------------------------------------------------------------------ the one loader */

export async function loadRevenue365(db, { today, detail = false } = {}) {
  const [{ results: appRows = [] }, historyRows] = await Promise.all([
    db.prepare(`SELECT id, occurred_date, amount_cents, received_cents, status, data_mode, customer_name
                  FROM revenue_entries WHERE data_mode = 'PRODUCTION'`).all(),
    readHistory(db)
  ]);
  const figures = revenue365({ appRows, historyRows, today });
  const check = reconcile({ appRows, historyRows, through: today });
  let linkage = { checked: 0, agree: 0, differ: [], missing: 0 };
  try {
    const { results = [] } = await db.prepare(
      `SELECT ledger_tab, ledger_row_index, ledger_date, paid_cents FROM legacy_ledger_rows
        WHERE COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'`).all();
    linkage = crossCheckLinkage(historyRows, results);
  } catch { linkage = { checked: null, agree: null, differ: [], missing: null, unknown: 'LINKAGE_UNREADABLE' }; }
  const sheetOnly = sheetOnlyFigures({ historyRows, today });

  const findingsOutsideCutover = figures.sources.app.before_cutover.length + figures.sources.app.bad_date.length;
  const summary = {
    status: check.status,
    words: check.words,
    months_differ: check.counts ? check.counts.months_differ : null,
    money_rows: check.counts ? check.counts.money : null,
    date_rows: check.counts ? check.counts.dates : null,
    app_rows_outside_cutover: findingsOutsideCutover,
    linkage_differ: linkage.differ.length,
    /* The sheet's own answer beside HSF's, so the gap is a stated number, not a surprise. */
    sheet_past_365_cents: sheetOnly ? sheetOnly.past_365.cents : null,
    sheet_best_365_cents: sheetOnly && sheetOnly.best_365 ? sheetOnly.best_365.cents : null,
    sheet_best_365_end: sheetOnly && sheetOnly.best_365 ? sheetOnly.best_365.end : null
  };
  return { ...figures, check: detail ? { ...check, linkage, summary } : { summary } };
}
