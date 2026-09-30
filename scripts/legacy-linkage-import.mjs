#!/usr/bin/env node
/* LEGACY LINKAGE 1 — DRY RUN of the owner's link decisions. NON-PRODUCTION.
 *
 *   node scripts/legacy-linkage-import.mjs --decisions <legacy_link_decisions.json> --evidence <dir> --dry-run
 *
 * Reads the decision export, <dir>/legacy_review_queue.csv, the saved Revenue Track snapshot and
 * (to choose names and report app history, never to write it) the app's orders and revenue
 * entries exported into <dir>/exports (orders.json, revenue_entries.json; --app-export <dir>).
 * Plans the import with functions/_lib/legacy-linkage.mjs, and:
 *   - prints ONLY the nine aggregate lines to stdout (never a key, a phone, a name or a row)
 *   - writes the exact proposed SQL to a PRIVATE file inside <dir> (mode 600), never stdout; the
 *     batch id and that file's path go to stderr
 * It opens no database, calls no network and runs no wrangler. There are no production identity
 * or link tables yet, so existing ones are none unless --existing <json> is given (an array of
 * purchase_evidence_links rows, or { links, identities }, e.g. from a local test database).
 *
 * THE SNAPSHOT is read by the SAME private parser that built the review queue and the review page's
 * ledger_ref (--ledger-parser, default <dir>/scripts/ledger.mjs, which must export parseLedger()).
 * Its heuristics name real customers, so it stays in the private folder and is never copied here.
 * Every decided ledger_ref must resolve to exactly one of its rows, content unchanged, or the
 * decision is counted as stale evidence (LEDGER_REF_STALE).
 *
 * APPLY (never the default):
 *   ... --apply --api <base> --token-file <path> --approved-sha <the owner-approved export sha256>
 *       --expect "create=186,review=16,no=1,rejected=1,conflicts=0"
 *       [--bookmark <D1 Time Travel bookmark>]   (required for any API that is not this machine)
 *   0. the decision file must hash to --approved-sha, or nothing is sent; the request carries it as
 *      approved_sha256, taken from the flag and never from the file
 *   1. plan locally, exactly as the dry run does
 *   2. POST /api/operator/legacy-links with dry_run true: the server checks every lock
 *   3. print the aggregate counts; refuse unless the plan equals --expect, nothing is stale and the
 *      server reports no problem
 *   4. only then POST the same rows with dry_run false (one atomic batch), and print the read-back
 *   5. the read-back (a SELECT after the batch) must equal --expect, row for row, or it fails loudly
 * The token is read from the file and never printed; nothing prints a name, a phone or a key. */

import { readFileSync, writeFileSync, existsSync, statSync, realpathSync } from 'node:fs';
import { join, resolve, dirname, relative, isAbsolute, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseDecisions, planImport, planToSql, rollbackSql, parseCsv, appHistoryFrom, importBody, readBackMismatches } from '../functions/_lib/legacy-linkage.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXPECT_KEYS = ['create', 'review', 'no', 'rejected', 'conflicts', 'stale', 'noop'];

function die(msg, code = 2) { process.stderr.write(msg + '\n'); process.exit(code); }

const argv = process.argv.slice(2);
const USAGE = 'usage: --decisions <file> --evidence <dir> [--dry-run] [--existing <json>] [--ledger-parser <module>] [--app-export <dir>]\n' +
  '       [--apply --api <base> --token-file <path> --approved-sha <hex> --expect "create=N,review=N,no=N,rejected=N,conflicts=N" [--bookmark <id>]]';
const opt = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--dry-run') opt.dryRun = true;
  else if (a === '--apply') opt.apply = true;
  else if (['--decisions', '--evidence', '--existing', '--now', '--ledger-parser', '--app-export', '--api', '--token-file', '--expect', '--bookmark', '--approved-sha'].includes(a)) opt[a.slice(2)] = argv[++i];
  else die('unknown argument: ' + a + '\n' + USAGE);
}
if (!opt.decisions || !opt.evidence) die(USAGE);
/* Refuse a half-specified apply before reading anything. */
let expect = null, api = null, token = null;
if (opt.apply) {
  if (opt.dryRun) die('--apply and --dry-run are opposites; pass one');
  if (!opt.api || !opt['token-file'] || !opt.expect) die('apply needs --api, --token-file and --expect; nothing was sent', 3);
  if (!/^[0-9a-f]{64}$/.test(String(opt['approved-sha'] || ''))) die('apply needs --approved-sha <the 64-hex sha256 of the export the owner approved>; nothing was sent', 3);
  expect = {};
  for (const part of String(opt.expect).split(',')) {
    const m = /^\s*([a-z]+)=(\d+)\s*$/.exec(part);
    if (!m || !EXPECT_KEYS.includes(m[1])) die('--expect takes ' + EXPECT_KEYS.join('|') + '=N, comma separated', 3);
    expect[m[1]] = Number(m[2]);
  }
  for (const k of ['create', 'review', 'no', 'rejected', 'conflicts']) if (!(k in expect)) die('--expect must state ' + k, 3);
  let u; try { u = new URL(opt.api); } catch { die('--api is not a URL', 3); }
  api = u.origin;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (!local && !opt.bookmark) die('an apply to ' + u.hostname + ' needs --bookmark <the D1 Time Travel bookmark taken just before>', 3);
  if (!local && u.protocol !== 'https:') die('a remote --api must be https', 3);
  try { token = readFileSync(resolve(opt['token-file']), 'utf8').trim(); } catch { die('cannot read --token-file', 3); }
  if (!token) die('--token-file is empty', 3);
}

const evidenceDir = realpathSync(resolve(opt.evidence));
if (!statSync(evidenceDir).isDirectory()) die('--evidence must be a directory');
/* The proposed SQL names real phones. It must never land in the repository. */
const rel = relative(realpathSync(ROOT), evidenceDir);
if (!rel.startsWith('..') && !isAbsolute(rel)) die('refusing: the evidence directory is inside the repository; private output must stay outside it');
const queueFile = join(evidenceDir, 'legacy_review_queue.csv');
if (!existsSync(queueFile)) die('no legacy_review_queue.csv in the evidence directory');

let decisions, decisionsText;
try { decisionsText = readFileSync(resolve(opt.decisions), 'utf8'); decisions = parseDecisions(decisionsText); }
catch (e) { die(e.message, 4); }
if (opt.apply && decisions.sha256 !== opt['approved-sha']) {
  die('REFUSING TO APPLY: the decision file is not the one the owner approved (its sha256 differs from --approved-sha). Nothing was sent.', 3);
}
const evidence = parseCsv(readFileSync(queueFile, 'utf8'));
const existing = opt.existing ? JSON.parse(readFileSync(resolve(opt.existing), 'utf8')) : [];
if (!Array.isArray(existing) && !(existing && typeof existing === 'object' && Array.isArray(existing.links))) {
  die('--existing must be a JSON array of link rows, or { links, identities }');
}

const parserFile = resolve(opt['ledger-parser'] || join(evidenceDir, 'scripts', 'ledger.mjs'));
if (!existsSync(parserFile)) die('no ledger snapshot parser at ' + parserFile + ' (pass --ledger-parser)');
const parser = await import(pathToFileURL(parserFile).href);
if (typeof parser.parseLedger !== 'function') die('the ledger parser must export parseLedger()');
/* Only what resolving and fingerprinting need. name_raw feeds the hash and nothing else. */
const ledgerSnapshot = parser.parseLedger().map((L) => ({
  tab: L.tab, idx: L.idx, name_raw: L.name_raw, date: L.date, date_text: L.date_text, due: L.due, paid: L.paid,
  canceled: !!L.canceled, freeish: !!L.freeish, no_contact: /no contact/i.test(String(L.line || ''))
}));

/* App payment history: READ ONLY, from a local export. Never created, never duplicated. */
const appDir = resolve(opt['app-export'] || join(evidenceDir, 'exports'));
const rowsOf = (f) => { const d = JSON.parse(readFileSync(join(appDir, f), 'utf8')); return Array.isArray(d) ? d : (d.rows || []); };
const haveApp = existsSync(join(appDir, 'orders.json')) && existsSync(join(appDir, 'revenue_entries.json'));
const appHistory = haveApp ? appHistoryFrom(rowsOf('orders.json'), rowsOf('revenue_entries.json')) : {};

const now = opt.now || new Date().toISOString();
const plan = planImport(decisions, evidence, existing, { now, ledgerSnapshot, appHistory });
const c = plan.meta.counts;

const sql = [
  '-- LEGACY LINKAGE 1 — PROPOSED MUTATIONS. DRY RUN. NOT APPLIED ANYWHERE.',
  '-- PRIVATE: contains phone keys and customer names. Never copy into the repository, a log or a message.',
  '-- import_batch ' + plan.meta.import_batch + '   decision export sha256 ' + plan.meta.export_sha256,
  '-- planned ' + now + ': ' + c.create + ' confirmed, ' + c.parked + ' parked, ' + c.stored + ' NO stored, ' + c.noop + ' no-op, ' +
    c.rejected + ' rejected, ' + c.stale + ' stale, ' + c.conflicts + ' conflicts',
  '-- Reference only: the import itself goes through POST /api/operator/legacy-links (--apply), never this file.',
  '-- Requires migration 0083 (legacy linkage).',
  '-- Before any apply: take a D1 Time Travel bookmark (wrangler d1 time-travel info) and record it.',
  '-- Undo this batch:',
  ...rollbackSql(plan.meta.import_batch).map((s) => '--   ' + s),
  '',
  ...planToSql(plan),
  ''
].join('\n');
/* Named after the decision file, so a dry run of a SYNTHETIC export produces a SYNTHETIC-named file. */
const label = basename(resolve(opt.decisions)).replace(/\.json$/i, '').replace(/[^A-Za-z0-9_.-]/g, '_');
const outFile = join(evidenceDir, 'legacy_linkage_dry_run.' + label + '.' + plan.meta.import_batch + '.sql');
writeFileSync(outFile, sql, { mode: 0o600 });

const by = (o) => Object.entries(o).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).map(([k, n]) => k + ' ' + n).join(', ');
const lines = [
  'Approved owner-confirmed YES: ' + c.approved_yes,
  'Would create: ' + c.create + ' confirmed links (' + c.create_new + ' new, ' + c.create_resolved_parked + ' resolving a parked row; ' +
    c.identities + ' new identities, ' + c.create_on_existing_identity + ' on an existing identity; ' +
    c.create_app_history_present + ' linked, app history already present; ' +
    c.identities_surname_missing + ' identities with no surname, flagged; name source: ' + (by(c.identities_by_name_source) || 'none') + ')',
  'Already linked / no-op: ' + c.noop,
  'Rejected: ' + c.rejected + (c.rejected ? ' (' + by(c.rejected_by_reason) + ')' : ''),
  'REVIEW parked: ' + c.parked,
  'NO stored: ' + c.stored + (c.stored_resolved_parked ? ' (' + c.stored_resolved_parked + ' resolving a parked row)' : ''),
  'Stale evidence: ' + c.stale,
  'Conflicts requiring Bray: ' + c.conflicts + (c.conflicts ? ' (' + by(c.conflicts_by_reason) + ')' : ''),
  'Production writes: 0'
];
process.stdout.write(lines.join('\n') + '\n');
process.stderr.write((opt.apply ? 'apply requested' : 'dry run only') + '; batch ' + plan.meta.import_batch + '; app history ' +
  (haveApp ? 'read' : 'not found') + '; proposed SQL (private): ' + outFile + '\n');
if (!opt.apply) process.exit(0);

/* ---------------------------------------------------------------- apply, through the API ---- */
async function post(body) {
  let r;
  try {
    r = await fetch(api + '/api/operator/legacy-links', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
  } catch (e) { die('the API could not be reached; nothing was applied', 5); }
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, data: d || {} };
}
const fmt = (o) => Object.entries(o || {}).map(([k, n]) => k + ' ' + n).join(', ') || 'none';
const serverLine = (label, sc) => label + ': new ledger rows ' + sc.new.ledger_rows + ', identities ' + sc.new.identities + ', links ' + sc.new.links +
  ' (' + fmt(sc.new.links_by_state) + '); already present ledger rows ' + sc.present.ledger_rows + ', identities ' + sc.present.identities +
  ', links ' + sc.present.links + '; problems ' + sc.problems + (sc.problems ? ' (' + fmt(sc.problems_by_reason) + ')' : '');

let body;
try { body = importBody(plan, { dryRun: true, bookmark: opt.bookmark || null, decisionsText, approvedSha: opt['approved-sha'] }); }
catch (e) { die(e.message + '; nothing was sent', 6); }
const dry = await post(body);
if (dry.status === 200 && dry.data.approved !== true) die('the server does not see this export as the approved one; nothing was applied', 6);
if (dry.status !== 200 || !dry.data.counts) die('server dry run refused (' + dry.status + '): ' + ((dry.data.error && dry.data.error.message) || 'no answer') + '; nothing was applied', 6);
process.stdout.write(serverLine('Server dry run', dry.data.counts) + '\n');

/* THE EXPECTATION: the plan the owner approved, exactly, and nothing wrong on the server. */
const got = { create: c.create, review: c.parked, no: c.stored, rejected: c.rejected, conflicts: c.conflicts, stale: c.stale, noop: c.noop };
const deltas = Object.entries(expect).filter(([k, n]) => got[k] !== n).map(([k, n]) => k + ' expected ' + n + ' got ' + got[k]);
if (!('stale' in expect) && got.stale !== 0) deltas.push('stale expected 0 got ' + got.stale);
if (dry.data.counts.problems !== 0) deltas.push('server problems expected 0 got ' + dry.data.counts.problems);
const sent = body.rows.links.length;
if (sent !== c.create + c.parked + c.stored) deltas.push('links sent ' + sent + ' is not create + review + no');
if (deltas.length) die('REFUSING TO APPLY, the counts are not the approved ones: ' + deltas.join('; ') + '. Nothing was applied.', 7);
process.stdout.write('Expect: matches (' + Object.entries(expect).map(([k, n]) => k + '=' + n).join(',') + ')\n');

const done = await post({ ...body, dry_run: false });
if (done.status !== 200 || !done.data.applied) die('apply refused (' + done.status + '): ' + ((done.data.error && done.data.error.message) || 'no answer') + '; nothing was applied', 8);
const rb = done.data.read_back;
process.stdout.write('Applied: new rows ledger ' + rb.ledger_rows.inserted_by_this_call + ', identities ' + rb.identities.inserted_by_this_call +
  ', links ' + rb.links.inserted_by_this_call + (done.data.no_op ? ' (no-op: everything was already present)' : '') + '\n');
process.stdout.write('Read back: in database ledger ' + rb.ledger_rows.in_database + '/' + rb.ledger_rows.requested + ', identities ' +
  rb.identities.in_database + '/' + rb.identities.requested + ', links ' + rb.links.in_database + '/' + rb.links.requested +
  '; this batch by state ' + fmt(rb.links_by_state) + '; missing ' + done.data.missing + '\n');
/* THE LAST CHECK: what the database now holds (a SELECT after the batch) is what was approved. */
const mismatch = readBackMismatches(rb, expect, done.data.missing);
if (mismatch.length) die('READ-BACK MISMATCH after apply: ' + mismatch.join('; ') + '. Stop, and compare against the Time Travel bookmark.', 9);
process.stdout.write('Read back: matches --expect\n');
process.exit(0);
