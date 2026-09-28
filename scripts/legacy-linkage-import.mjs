#!/usr/bin/env node
/* LEGACY LINKAGE 1 — DRY RUN of the owner's link decisions. NON-PRODUCTION.
 *
 *   node scripts/legacy-linkage-import.mjs --decisions <legacy_link_decisions.json> --evidence <dir> --dry-run
 *
 * Reads the decision export, <dir>/legacy_review_queue.csv and the saved Revenue Track snapshot,
 * plans the import with functions/_lib/legacy-linkage.mjs, and:
 *   - prints ONLY aggregate counts to stdout (never a key, a phone, a name or a row)
 *   - writes the exact proposed SQL to a PRIVATE file inside <dir> (mode 600), never stdout
 * It opens no database, calls no network and runs no wrangler. There is no production table to
 * read existing links from yet, so existing links are none unless --existing <json> is given
 * (an array of purchase_evidence_links rows, e.g. exported from a local test database).
 *
 * THE SNAPSHOT is read by the SAME private parser that built the review queue and the review page's
 * ledger_ref (--ledger-parser, default <dir>/scripts/ledger.mjs, which must export parseLedger()).
 * Its heuristics name real customers, so it stays in the private folder and is never copied here.
 * Every YES decision's ledger_ref must resolve to exactly one of its rows, content unchanged, or the
 * decision is rejected LEDGER_REF_STALE.
 *
 * --apply is refused. Production import needs a release (0082 moved out of migrations-draft/)
 * and owner approval, and then goes through the API with a D1 Time Travel bookmark first. */

import { readFileSync, writeFileSync, existsSync, statSync, realpathSync } from 'node:fs';
import { join, resolve, dirname, relative, isAbsolute, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseDecisions, planImport, planToSql, rollbackSql, parseCsv, REASONS } from '../functions/_lib/legacy-linkage.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const APPLY_REFUSAL = 'apply is not enabled; production import needs a release and owner approval';

function die(msg, code = 2) { process.stderr.write(msg + '\n'); process.exit(code); }

const argv = process.argv.slice(2);
/* Refuse before reading anything. */
if (argv.includes('--apply')) die(APPLY_REFUSAL, 3);

const opt = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--dry-run') opt.dryRun = true;
  else if (['--decisions', '--evidence', '--existing', '--now', '--ledger-parser'].includes(a)) opt[a.slice(2)] = argv[++i];
  else die('unknown argument: ' + a + '\nusage: --decisions <file> --evidence <dir> --dry-run [--existing <json>] [--ledger-parser <module>]');
}
if (!opt.dryRun) die('only --dry-run is enabled; pass --dry-run');
if (!opt.decisions || !opt.evidence) die('usage: --decisions <file> --evidence <dir> --dry-run');

const evidenceDir = realpathSync(resolve(opt.evidence));
if (!statSync(evidenceDir).isDirectory()) die('--evidence must be a directory');
/* The proposed SQL names real phones. It must never land in the repository. */
const rel = relative(realpathSync(ROOT), evidenceDir);
if (!rel.startsWith('..') && !isAbsolute(rel)) die('refusing: the evidence directory is inside the repository; private output must stay outside it');
const queueFile = join(evidenceDir, 'legacy_review_queue.csv');
if (!existsSync(queueFile)) die('no legacy_review_queue.csv in the evidence directory');

let decisions;
try { decisions = parseDecisions(readFileSync(resolve(opt.decisions), 'utf8')); }
catch (e) { die(e.message, 4); }
const evidence = parseCsv(readFileSync(queueFile, 'utf8'));
const existing = opt.existing ? JSON.parse(readFileSync(resolve(opt.existing), 'utf8')) : [];
if (!Array.isArray(existing)) die('--existing must be a JSON array of link rows');

const parserFile = resolve(opt['ledger-parser'] || join(evidenceDir, 'scripts', 'ledger.mjs'));
if (!existsSync(parserFile)) die('no ledger snapshot parser at ' + parserFile + ' (pass --ledger-parser)');
const parser = await import(pathToFileURL(parserFile).href);
if (typeof parser.parseLedger !== 'function') die('the ledger parser must export parseLedger()');
/* Only what resolving and fingerprinting need. name_raw feeds the hash and nothing else. */
const ledgerSnapshot = parser.parseLedger().map((L) => ({
  tab: L.tab, idx: L.idx, name_raw: L.name_raw, date: L.date, date_text: L.date_text, due: L.due, paid: L.paid,
  canceled: !!L.canceled, freeish: !!L.freeish, no_contact: /no contact/i.test(String(L.line || ''))
}));

const now = opt.now || new Date().toISOString();
const plan = planImport(decisions, evidence, existing, { now, ledgerSnapshot });
const c = plan.meta.counts;

const sql = [
  '-- LEGACY LINKAGE 1 — PROPOSED MUTATIONS. DRY RUN. NOT APPLIED ANYWHERE.',
  '-- PRIVATE: contains phone keys. Never copy into the repository, a log or a message.',
  '-- import_batch ' + plan.meta.import_batch + '   decision export sha256 ' + plan.meta.export_sha256,
  '-- planned ' + now + ': ' + c.create + ' create, ' + c.noop + ' no-op, ' + c.rejected + ' rejected',
  '-- Requires migrations-draft/0082_legacy_linkage.sql, which production does not have.',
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

const reasons = Object.entries(c.rejected_by_reason).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
const lines = [
  'LEGACY LINKAGE DRY RUN (no database opened, nothing written but the private SQL file)',
  'decisions: ' + decisions.decisions.length + '   evidence rows: ' + evidence.length + '   snapshot ledger rows: ' + ledgerSnapshot.length +
    '   existing links given: ' + existing.length,
  c.create + ' approved links would be created, ' + c.noop + ' already linked / no-op, ' + c.rejected + ' rejected' +
    (reasons.length ? ' (by reason: ' + reasons.map(([k, n]) => k + ' ' + n).join(', ') + ')' : ''),
  'created by bucket: ' + (Object.entries(c.create_by_bucket).map(([k, n]) => k + ' ' + n).join(', ') || 'none') +
    '   of which already app-paid: ' + c.create_already_app_paid + '   ledger row flagged canceled/free/no-contact: ' + c.create_ledger_flagged,
  ...reasons.map(([k, n]) => '  ' + k + ' ' + n + ': ' + (REASONS[k] || k)),
  'import batch: ' + plan.meta.import_batch + '   export sha256: ' + plan.meta.export_sha256.slice(0, 16) + '…',
  'proposed SQL (private): ' + outFile
];
process.stdout.write(lines.join('\n') + '\n');
