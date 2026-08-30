/* Deterministic engineering-scale measurement (Priority 11).

   Regenerates RESUME_ENGINEERING_METRICS.json from the repository so a later
   pass can rerun it and show growth rather than rewriting numbers by hand.

   THE HARD RULE THIS SCRIPT EXISTS TO ENFORCE: count the UNIQUE ACTIVE
   IMPLEMENTATION once. This project contains, by design, several copies of the
   same code — `deploy/` is a byte-identical publish bundle, `ALL_SOURCE.md`
   concatenates every source file into one markdown document, and each
   checkpoint ZIP contains the whole tree again. Adding those together would
   produce a number four or five times the real one. Every exclusion below is
   listed in the output so the number can be audited rather than trusted.

   Reads only. Touches no database, needs no credentials, mutates nothing.

     node tools/engineering-metrics.mjs            # writes the JSON
     node tools/engineering-metrics.mjs --print    # prints without writing */

import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/* ---------------------------------------------------------------------------
   EXCLUSIONS — every one of these is a copy of something already counted, a
   dependency, or a generated artifact. Named individually so the report can
   publish the list.
   --------------------------------------------------------------------------- */
const EXCLUDED_DIRS = [
  { path: 'node_modules', why: 'third-party dependencies — not written here' },
  { path: '.git', why: 'version-control internals' },
  { path: '.wrangler', why: 'local runtime state and temporary databases' },
  { path: 'deploy', why: 'BYTE-IDENTICAL publish bundle of files already counted in the repo root' },
  { path: 'backups', why: 'row-level database dumps' },
  { path: 'tests/browser/artifacts', why: 'screenshots and measurement output' },
  { path: 'tools/overnight/runs', why: 'generated pass transcripts' },
  { path: 'tools/overnight/.state', why: 'runner state' },
  { path: 'release/codex', why: 'raw audit transcripts (generated)' },
  { path: 'owner-setup', why: 'local owner configuration' }
];
const EXCLUDED_FILE_PATTERNS = [
  { rx: /ALL_SOURCE\.md$/, why: 'concatenation of every source file — counting it doubles the codebase' },
  { rx: /\.zip$/, why: 'checkpoint archives containing the whole tree again' },
  { rx: /^release\/RELEASE_RESULTS_/, why: 'generated machine-readable test output' },
  { rx: /^release\/authority-race-inventory\.json$/, why: 'generated inventory' },
  { rx: /\.(png|jpg|jpeg|gif|webp|ico|pdf|woff2?|ttf)$/, why: 'binary assets' },
  { rx: /package-lock\.json$/, why: 'dependency lockfile' },
  { rx: /^RESUME_ENGINEERING_METRICS\.json$/, why: 'this script\'s own output' }
];

const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.html', '.css', '.sql', '.sh', '.webmanifest']);
const DOC_EXT = new Set(['.md']);
const DATA_EXT = new Set(['.json']);

function excluded(rel) {
  if (EXCLUDED_DIRS.some((d) => rel === d.path || rel.startsWith(d.path + '/'))) return true;
  return EXCLUDED_FILE_PATTERNS.some((p) => p.rx.test(rel));
}

const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    const rel = relative(ROOT, abs);
    if (excluded(rel)) continue;
    let st; try { st = statSync(abs); } catch { continue; }
    if (st.isDirectory()) { walk(abs); continue; }
    files.push(rel);
  }
})(ROOT);

/* ---------------------------------------------------------------------------
   LINE COUNTING — total / nonblank / comment, per file, classified.
   --------------------------------------------------------------------------- */
function classify(rel) {
  if (rel.startsWith('tests/')) return 'test';
  if (rel.startsWith('migrations/')) return 'migration';
  if (rel.startsWith('functions/')) return 'backend';
  if (rel.startsWith('operator/')) return 'operator_frontend';
  if (rel.startsWith('scripts/') || rel.startsWith('tools/')) return 'tooling';
  if (DOC_EXT.has(extname(rel))) return 'documentation';
  if (/^(app|driver-shared|driver-sync|event-queue|pricing|sop-data|service-worker|precache-manifest)\.(js|mjs)$/.test(rel)
      || /^(index\.html|styles\.css|manifest\.webmanifest)$/.test(rel)) return 'driver_frontend';
  return 'other';
}

function countLines(rel) {
  let text; try { text = readFileSync(join(ROOT, rel), 'utf8'); } catch { return null; }
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  let nonblank = 0, comment = 0, inBlock = false;
  const ext = extname(rel);
  for (const raw of lines) {
    const t = raw.trim();
    if (t) nonblank++;
    if (!t) continue;
    if (ext === '.sql') { if (t.startsWith('--')) comment++; continue; }
    if (ext === '.css') {
      if (inBlock) { comment++; if (t.includes('*/')) inBlock = false; continue; }
      if (t.startsWith('/*')) { comment++; if (!t.includes('*/')) inBlock = true; }
      continue;
    }
    if (ext === '.html' || ext === '.md') { if (t.startsWith('<!--')) comment++; continue; }
    if (inBlock) { comment++; if (t.includes('*/')) inBlock = false; continue; }
    if (t.startsWith('//')) { comment++; continue; }
    if (t.startsWith('/*')) { comment++; if (!t.includes('*/')) inBlock = true; continue; }
    if (t.startsWith('*') ) { comment++; continue; }
  }
  return { total: lines.length, nonblank, comment };
}

const byCategory = {};
const byLanguage = {};
let fileCount = 0;
const perFile = [];

for (const rel of files) {
  const ext = extname(rel);
  const isCode = CODE_EXT.has(ext), isDoc = DOC_EXT.has(ext), isData = DATA_EXT.has(ext);
  if (!isCode && !isDoc && !isData) continue;
  const c = countLines(rel);
  if (!c) continue;
  fileCount++;
  const cat = isDoc ? 'documentation' : classify(rel);
  byCategory[cat] = byCategory[cat] || { files: 0, total: 0, nonblank: 0, comment: 0 };
  byCategory[cat].files++; byCategory[cat].total += c.total;
  byCategory[cat].nonblank += c.nonblank; byCategory[cat].comment += c.comment;

  const lang = ext === '.mjs' || ext === '.cjs' ? '.js' : ext;
  byLanguage[lang] = byLanguage[lang] || { files: 0, total: 0, nonblank: 0, comment: 0 };
  byLanguage[lang].files++; byLanguage[lang].total += c.total;
  byLanguage[lang].nonblank += c.nonblank; byLanguage[lang].comment += c.comment;

  perFile.push({ file: rel, category: cat, ...c });
}

const sum = (pick, cats) => cats.reduce((n, k) => n + ((byCategory[k] || {})[pick] || 0), 0);
const PRODUCTION_CATS = ['backend', 'driver_frontend', 'operator_frontend', 'migration'];
const TEST_CATS = ['test'];

/* ---------------------------------------------------------------------------
   APPLICATION SURFACE — counted from the filesystem and schema, not guessed.
   --------------------------------------------------------------------------- */
const apiFiles = files.filter((f) => f.startsWith('functions/api/') && /\.(js|mjs)$/.test(f));
const endpoints = apiFiles.map((f) => '/' + f.replace(/^functions\//, '').replace(/\.(js|mjs)$/, '')
  .replace(/\/index$/, ''));
const libModules = files.filter((f) => f.startsWith('functions/_lib/') && /\.mjs$/.test(f));
const migrations = files.filter((f) => f.startsWith('migrations/') && f.endsWith('.sql')).sort();

/* Schema objects read from the migration SQL — the definition, not a live DB,
   so this runs with no credentials and no database. */
const allSql = migrations.map((m) => readFileSync(join(ROOT, m), 'utf8')).join('\n');
const uniq = (rx) => {
  const out = new Set();
  let m; const r = new RegExp(rx.source, rx.flags.includes('g') ? rx.flags : rx.flags + 'g');
  while ((m = r.exec(allSql)) !== null) out.add(m[1]);
  return out;
};
const tables = uniq(/CREATE TABLE(?: IF NOT EXISTS)? ([a-z_]+)/i);
const indexes = uniq(/CREATE(?: UNIQUE)? INDEX(?: IF NOT EXISTS)? ([a-z_]+)/i);
const triggersCreated = uniq(/CREATE TRIGGER(?: IF NOT EXISTS)? ([a-z_]+)/i);
const droppedTables = uniq(/DROP TABLE(?: IF EXISTS)? ([a-z_]+)/i);
const liveTables = [...tables].filter((t) => !droppedTables.has(t));

/* Driver screens: the app's own route table. */
const appJs = readFileSync(join(ROOT, 'app.js'), 'utf8');
const driverScreens = new Set([...appJs.matchAll(/Screens\.([a-zA-Z]+)\s*=/g)].map((m) => m[1]));
const driverSteps = new Set([...appJs.matchAll(/case '([a-z]+)':\s*body = render/g)].map((m) => m[1]));
const operatorJs = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
const operatorScreens = new Set([...operatorJs.matchAll(/state\.screen === '([a-z]+)'/g)].map((m) => m[1]));
const operatorActions = new Set([...operatorJs.matchAll(/act === '([a-z0-9-]+)'/g)].map((m) => m[1]));
const driverActions = new Set([...appJs.matchAll(/^\s*'([a-z0-9-]+)': function/gm)].map((m) => m[1]));

/* ---------------------------------------------------------------------------
   INTEGRITY MECHANISMS — grep-countable, each verified by name below.
   --------------------------------------------------------------------------- */
const backendText = files.filter((f) => f.startsWith('functions/'))
  .map((f) => readFileSync(join(ROOT, f), 'utf8')).join('\n');
const batchCalls = (backendText.match(/db\.batch\(/g) || []).length;
const raiseAborts = (allSql.match(/RAISE\(ABORT/g) || []).length;
const writeKeyPaths = new Set(files.filter((f) => f.startsWith('functions/'))
  .filter((f) => /write_key|idempotency_key|INSERT OR IGNORE/.test(readFileSync(join(ROOT, f), 'utf8'))));
const casPaths = new Set(files.filter((f) => f.startsWith('functions/'))
  .filter((f) => /expected_revision|expected_rev|plan_cas|order_cas/.test(readFileSync(join(ROOT, f), 'utf8'))));

/* ---------------------------------------------------------------------------
   TEST SCALE — preferring the runner's own machine-readable output.
   --------------------------------------------------------------------------- */
const testFiles = files.filter((f) => f.startsWith('tests/') && /\.(test|browser)\.mjs$/.test(f));
const backendTests = testFiles.filter((f) => f.startsWith('tests/backend/'));
const browserTests = testFiles.filter((f) => f.startsWith('tests/browser/'));
const migrationTests = testFiles.filter((f) => f.startsWith('tests/migration/'));

let releaseRound = null;
const roundFiles = existsSync(join(ROOT, 'release'))
  ? readdirSync(join(ROOT, 'release')).filter((f) => /^RELEASE_RESULTS_.*round[12]\.json$/.test(f)).sort()
  : [];
if (roundFiles.length) {
  try {
    const latest = roundFiles[roundFiles.length - 1];
    const d = JSON.parse(readFileSync(join(ROOT, 'release', latest), 'utf8'));
    releaseRound = { source_file: 'release/' + latest, suites: d.suites,
      totals_by_category: d.totals_by_category, builds: d.builds,
      tested_tree_fingerprint: d.fingerprints && d.fingerprints.tested_tree };
  } catch { releaseRound = null; }
}

/* ---------------------------------------------------------------------------
   VERSION AND FINGERPRINT TRUTH — read from source, never typed.
   --------------------------------------------------------------------------- */
const operatorBuild = (operatorJs.match(/OPERATOR_BUILD = '([^']+)'/) || [])[1] || null;
const driverBuild = (appJs.match(/APP_BUILD = '([^']+)'/) || [])[1] || null;
const cacheVersion = (readFileSync(join(ROOT, 'precache-manifest.js'), 'utf8')
  .match(/HSF_CACHE = '([^']+)'/) || [])[1] || null;

const sha = (b) => createHash('sha256').update(b).digest('hex');
const treeFingerprint = sha(perFile.map((f) => f.file).sort()
  .map((f) => f + ':' + sha(readFileSync(join(ROOT, f)))).join('\n'));

let git = null;
try {
  const commits = execFileSync('git', ['rev-list', '--count', 'HEAD'],
    { cwd: ROOT, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
  git = { available: true, commits: Number(commits) };
} catch {
  git = { available: false,
    note: 'Not a git repository — release evidence and migrations are the history of record.' };
}

const out = {
  measured_at: new Date().toISOString(),
  measurement_method: 'node tools/engineering-metrics.mjs (reads the repository only)',
  versions: { operator_build: operatorBuild, driver_build: driverBuild,
    cache_version: cacheVersion,
    schema_migrations: migrations.length,
    newest_migration: migrations[migrations.length - 1] || null },
  active_tree_fingerprint: treeFingerprint,
  exclusions: { directories: EXCLUDED_DIRS,
    file_patterns: EXCLUDED_FILE_PATTERNS.map((p) => ({ pattern: String(p.rx), why: p.why })) },
  codebase: {
    counted_files: fileCount,
    by_category: byCategory,
    by_language: byLanguage,
    production_loc_total: sum('total', PRODUCTION_CATS),
    production_loc_nonblank: sum('nonblank', PRODUCTION_CATS),
    production_comment_lines: sum('comment', PRODUCTION_CATS),
    test_loc_total: sum('total', TEST_CATS),
    test_loc_nonblank: sum('nonblank', TEST_CATS),
    production_plus_test_loc_total: sum('total', PRODUCTION_CATS.concat(TEST_CATS)),
    documentation_loc_total: sum('total', ['documentation']),
    tooling_loc_total: sum('total', ['tooling'])
  },
  surface_area: {
    api_endpoint_files: apiFiles.length,
    api_endpoints: endpoints.sort(),
    backend_service_modules: libModules.length,
    backend_service_module_list: libModules.sort(),
    driver_screens: [...driverScreens].sort(),
    driver_screen_count: driverScreens.size,
    driver_flow_steps: [...driverSteps].sort(),
    driver_action_handlers: driverActions.size,
    operator_screens: [...operatorScreens].sort(),
    operator_action_handlers: operatorActions.size,
    database_tables_live: liveTables.sort(),
    database_table_count: liveTables.length,
    /* Stated as removals rather than as bare table names. These two tables were
       the shared-secret pairing mechanism; an inventory line that reads as a
       plain name is indistinguishable from a live table, both to a reader and
       to the whole-tree scan that keeps the mechanism deleted. */
    database_tables_dropped_by_migration: [...droppedTables].sort()
      .map((t) => t + ' — dropped, no longer exists'),
    database_indexes: indexes.size,
    database_triggers_defined: triggersCreated.size,
    migrations: migrations
  },
  data_integrity: {
    atomic_batch_call_sites: batchCalls,
    database_level_raise_abort_guards: raiseAborts,
    backend_files_with_idempotency_keys: writeKeyPaths.size,
    backend_files_with_compare_and_swap: casPaths.size,
    cas_file_list: [...casPaths].sort(),
    idempotent_file_list: [...writeKeyPaths].sort()
  },
  testing: {
    test_files: testFiles.length,
    backend_test_files: backendTests.length,
    browser_test_files: browserTests.length,
    migration_test_files: migrationTests.length,
    latest_release_round: releaseRound,
    counting_note: 'Suite and assertion totals come from the release gate\'s own ' +
      'machine-readable output, not from counting source. Category totals are ' +
      'components of the suite total and must not be added to it.'
  },
  git
};

const json = JSON.stringify(out, null, 2);
if (process.argv.includes('--print')) {
  console.log(json);
} else {
  writeFileSync(join(ROOT, 'RESUME_ENGINEERING_METRICS.json'), json + '\n');
  console.log('Wrote RESUME_ENGINEERING_METRICS.json');
}

/* A short human summary, so a rerun is readable without opening the JSON. */
console.log('\nfiles counted            ' + fileCount);
console.log('production LOC (total)   ' + out.codebase.production_loc_total);
console.log('production LOC (nonblank)' + out.codebase.production_loc_nonblank);
console.log('test LOC (total)         ' + out.codebase.test_loc_total);
console.log('documentation LOC        ' + out.codebase.documentation_loc_total);
console.log('API endpoints            ' + apiFiles.length);
console.log('backend service modules  ' + libModules.length);
console.log('live database tables     ' + liveTables.length);
console.log('indexes / triggers       ' + indexes.size + ' / ' + triggersCreated.size);
console.log('migrations               ' + migrations.length);
console.log('db.batch call sites      ' + batchCalls);
console.log('RAISE(ABORT) guards      ' + raiseAborts);
console.log('test files               ' + testFiles.length);
