#!/usr/bin/env node
/* Import the owner's Revenue Track rows as revenue HISTORY (rev365-1). Reviewed, add-only.
 *
 *   1. Pull each tab's cell values (Sheets API values.get, or the Google Sheets connector's get_values) into
 *      <dir>/raw_2023.json ... raw_2026.json, each { "values": [[...], ...] }. Read-only; the workbook is
 *      never written.
 *   2. DRY RUN (the default): parse, write the exact row list (<dir>/revenue_history_rows.json and .csv, one row
 *      per source_key RT2:<tab>:r<row>), send it to the API with dry_run, print what it WOULD do and its
 *      plan_sha256. Nothing is written anywhere but <dir>.
 *        node scripts/revenue-history-import.mjs --raw-dir <dir>                      (local dev server)
 *        node scripts/revenue-history-import.mjs --raw-dir <dir> --prod               (production, dry run)
 *   3. APPLY exactly the reviewed plan (the API refuses any other):
 *        node scripts/revenue-history-import.mjs --raw-dir <dir> --apply --plan <plan_sha256> [--prod]
 *
 * The rows hold customer names: keep <dir> out of the repository. --prod reads the Operator credential from
 * ~/.hsf/operator-token itself and never prints it; the API is the only writer (no direct D1 write). */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseRevenueTrack, TABS } from './revenue-history-parse.mjs';

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const dir = opt('--raw-dir');
if (!dir) { console.error('usage: --raw-dir <dir> [--prod] [--apply --plan <sha>]'); process.exit(2); }
const PROD = flag('--prod');
const APPLY = flag('--apply');
const PLAN = opt('--plan');
if (APPLY && !PLAN) { console.error('--apply needs --plan <plan_sha256> from the reviewed dry run'); process.exit(2); }
const API = (PROD ? 'https://sop-20i.pages.dev' : (process.env.API || 'http://127.0.0.1:8788')).replace(/\/$/, '');
const token = () => {
  if (!PROD) return process.env.TOKEN || 'local-dev-operator-token-abc123';
  try { return readFileSync(homedir() + '/.hsf/operator-token', 'utf8').replace(/\s/g, ''); }
  catch { console.error('No ~/.hsf/operator-token on this machine.'); process.exit(2); }
};

const raw = {};
for (const t of TABS) {
  const f = join(dir, 'raw_' + t + '.json');
  if (existsSync(f)) raw[t] = JSON.parse(readFileSync(f, 'utf8')).values || [];
}
if (!Object.keys(raw).length) { console.error('No raw_<tab>.json in ' + dir); process.exit(2); }
const { rows, problems } = parseRevenueTrack(raw);
if (problems.length) { console.error('UNREADABLE ROWS (nothing sent):\n  ' + problems.join('\n  ')); process.exit(1); }

const csvCell = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
writeFileSync(join(dir, 'revenue_history_rows.json'), JSON.stringify(rows, null, 1));
writeFileSync(join(dir, 'revenue_history_rows.csv'),
  ['source_key,business_date,date_method,date_text,customer_name,due_cents,paid_cents,canceled,revenue_cents']
    .concat(rows.map((r) => [r.source_key, r.business_date, r.date_method, r.date_text, r.customer_name, r.due_cents,
      r.paid_cents, r.canceled, r.revenue_cents].map(csvCell).join(','))).join('\n') + '\n');
const byTab = {};
for (const r of rows) { const t = byTab[r.tab] || (byTab[r.tab] = { rows: 0, cents: 0 }); t.rows++; t.cents += r.revenue_cents; }
console.log('Parsed ' + rows.length + ' rows -> ' + join(dir, 'revenue_history_rows.{json,csv}'));
for (const [t, v] of Object.entries(byTab)) console.log('  tab ' + t + ': ' + v.rows + ' rows, Paid $' + (v.cents / 100).toFixed(2));
const methods = {};
for (const r of rows) methods[r.date_method] = (methods[r.date_method] || 0) + 1;
console.log('  dates: ' + JSON.stringify(methods));

const res = await fetch(API + '/api/operator/revenue-365', { method: 'POST',
  headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' },
  body: JSON.stringify({ action: 'IMPORT_HISTORY', rows, dry_run: !APPLY, plan_sha256: PLAN || undefined }) });
const j = await res.json().catch(() => null);
if (!res.ok || !j || !j.ok) { console.error('API ' + res.status + ': ' + JSON.stringify(j && j.error)); process.exit(1); }
const d = j.data || j;
console.log('\n' + (d.dry_run ? 'DRY RUN against ' : 'APPLIED to ') + API);
console.log('  add ' + d.counts.add + ' · unchanged ' + d.counts.same + ' · new version ' + d.counts.change +
  ' · refused ' + d.counts.refused + ' · missing from sheet ' + d.counts.missing);
for (const [t, v] of Object.entries(d.counts.by_tab || {})) console.log('  writes tab ' + t + ': ' + v.rows + ' rows, $' + (v.revenue_cents / 100).toFixed(2));
for (const c of d.new_versions || []) console.log('  NEW VERSION ' + c.source_key + ': $' + ((c.before.revenue_cents || 0) / 100).toFixed(2) + ' ' + c.before.business_date + ' -> $' + (c.revenue_cents / 100).toFixed(2) + ' ' + c.business_date);
for (const m of d.missing_from_sheet || []) console.log('  MISSING (kept) ' + m.source_key);
for (const r of d.refused || []) console.log('  REFUSED ' + r.source_key + ': ' + r.problems.join('; '));
console.log('  plan_sha256 ' + d.plan_sha256);
if (d.dry_run) console.log('\nNothing was written. To write exactly this: --apply --plan ' + d.plan_sha256 + (PROD ? ' --prod' : ''));
else console.log('  written ' + d.written + (d.batch ? ' (batch ' + d.batch + ')' : ''));
