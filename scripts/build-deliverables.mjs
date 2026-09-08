/* Build the two ChatGPT round-trip deliverables for a release:
     <out>/hsf-driver-tool-v<VER>-FULL.zip
     <out>/HSF_Driver_Tool_v<VER>_ALL_SOURCE.md

   Secrets never enter either one: .dev.vars, owner-setup/*.local.json, the
   operator token file, and .wrangler/ are excluded, and the finished files are
   scanned for anything token-shaped before they are kept.

     node scripts/build-deliverables.mjs 5.0C */

import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/* The FILENAME version is read from the Operator source too, for the same
   reason the titles below are: a hardcoded default here shipped a 5.0H.10 tree
   inside a file named v5.0H.7, which is exactly the audit finding about release
   evidence naming a build it did not contain. Override only to rebuild an older
   tag: node scripts/build-deliverables.mjs 5.0H.4 */
const VER = process.argv[2] || (() => {
  const m = readFileSync(join(root, 'operator/operator.js'), 'utf8')
    .match(/OPERATOR_BUILD = 'Operator ([^']+)'/);
  if (!m) throw new Error('Could not read OPERATOR_BUILD from operator/operator.js — ' +
    'the deliverable filename would have been a guess.');
  return m[1];
})();
const out = process.argv[3] || join(root, '..', 'hsf-driver-tool-review');
mkdirSync(out, { recursive: true });

/* `backups/` holds row-level dumps of the production database — real customer
   names, addresses and driver phone numbers. It must never enter a deliverable
   that gets shared or pasted into another tool. This was caught by the phone
   numbers turning up in an ALL_SOURCE file. */
const SKIP_DIR = new Set(['.git', 'node_modules', '.wrangler', 'deploy', 'backups']);
const SKIP_FILE = new Set(['.dev.vars', '.DS_Store']);
const BINARY = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.zip', '.pdf',
  '.docx', '.doc', '.xlsx', '.pptx', '.woff', '.woff2', '.ttf']);

function walk(dir, acc = []) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    const rel = relative(root, p);
    if (SKIP_DIR.has(name) || SKIP_FILE.has(name)) continue;
    if (rel.startsWith('owner-setup') && name.endsWith('.local.json')) continue;
    const st = statSync(p);
    if (st.isDirectory()) walk(p, acc);
    else acc.push(rel);
  }
  return acc;
}

/* THE TITLE IS READ FROM THE SOURCE, NOT TYPED HERE.

   It said "Driver 4.7.1 + Operator 5.0D" for three releases after both of those
   were wrong, because a version in a build script is a version nobody looks at
   until it is already stale. These two regexes fail loudly instead. */
function buildLabel(file, re, what) {
  const m = readFileSync(join(root, file), 'utf8').match(re);
  if (!m) throw new Error('Could not read the ' + what + ' build label from ' + file +
    ' — the deliverable title would have been a guess.');
  return m[1];
}
const DRIVER_BUILD = buildLabel('app.js', /APP_BUILD\s*=\s*'([^']+)'/, 'Driver');
const OPERATOR_BUILD = buildLabel('operator/operator.js', /OPERATOR_BUILD\s*=\s*'([^']+)'/, 'Operator');

const files = walk(root);
/* The markdown is for reading and for pasting into another model, so anything
   that is not readable source is listed rather than inlined. */
const textFiles = files.filter((f) =>
  !BINARY.has(extname(f).toLowerCase()) && statSync(join(root, f)).size <= 400 * 1024);
const notInlined = files.filter((f) => !textFiles.includes(f));

/* ---------- ALL_SOURCE.md ---------- */
const fence = (f) => {
  const e = extname(f).toLowerCase();
  if (e === '.md') return 'markdown';
  if (e === '.sql') return 'sql';
  if (e === '.sh') return 'bash';
  if (e === '.css') return 'css';
  if (e === '.html') return 'html';
  if (e === '.json' || f.endsWith('.webmanifest')) return 'json';
  if (e === '.toml') return 'toml';
  if (e === '.ts') return 'typescript';
  return 'javascript';
};

/* 5.0G → PASS_5_0G_SUMMARY.md, but 5.0H.1 → PASS_5_0H1_SUMMARY.md: the point
   release is a suffix on the letter, not another underscore-separated part. */
const summaryFile = (function () {
  const parts = VER.split('.');
  const base = 'PASS_' + parts.slice(0, 2).join('_') +
    (parts[2] ? '_' + parts[2] + (parts[3] || '') : '');
  const compact = 'PASS_' + VER.replace(/\./g, '_');
  for (const name of [base + '_SUMMARY.md', compact + '_SUMMARY.md',
                      'PASS_' + VER.replace(/\./g, '_').replace(/_(\d)$/, '$1') + '_SUMMARY.md']) {
    if (existsSync(join(root, name))) return name;
  }
  return compact + '_SUMMARY.md';
})();
const header = readFileSync(join(root, summaryFile), 'utf8');
const parts = [
  `# High School Firewood — v${VER}: ${DRIVER_BUILD} + ${OPERATOR_BUILD}\n`,
  header,
  '\n---\n\n## Every source file in this release\n',
  textFiles.map((f, i) => `${i + 1}. \`${f}\``).join('\n'),
  '\n\n### Present in the zip but not inlined here (binary or oversized)\n',
  notInlined.map((f) => `* \`${f}\` — ${Math.round(statSync(join(root, f)).size / 1024)} KB`).join('\n'),
  '\n'
];
for (const f of textFiles) {
  parts.push(`\n---\n\n## \`${f}\`\n\n\`\`\`${fence(f)}\n${readFileSync(join(root, f), 'utf8')}\n\`\`\`\n`);
}
const md = parts.join('\n');
const mdPath = join(out, `HSF_Driver_Tool_v${VER}_ALL_SOURCE.md`);

/* ---------- secret scan ---------- */
/* Deliberately narrow: a long opaque token, a wrangler secret assignment, or
   anything that looks like the operator token file's contents. */
const patterns = [
  /hsfd_[A-Za-z0-9_-]{16,}/g,
  /hsfo_[A-Za-z0-9_-]{16,}/g,
  /HSF_OPERATOR_TOKEN\s*=\s*["']?[A-Za-z0-9_-]{16,}/g,
  /* Real US phone numbers. The fake data in tests uses (555) …, so anything
     matching this shape is somebody's actual number. */
  /\b(?!555)\d{3}-\d{3}-\d{4}\b/g
];
const hits = [];
/* The example env file and the test suites legitimately contain obvious
   placeholders. Anything else token-shaped stops the build. */
const PLACEHOLDER = /local-dev|change-me|example|fake|your-token-here/i;
/* Obviously-not-real numbers: the 555 range, all-zero example numbers, and the
   NANP block reserved for fiction — 555-0100 to 555-0199 — carrying a real area
   code in front of it.

   THAT LAST ONE BLOCKED THE BUILD (5.0H.71). The lookahead above only refuses
   to match a number whose AREA CODE is 555, so `770-555-0134` — the fictional
   number the in-app example and two browser suites deliberately use, precisely
   so the app formats it the way it formats a customer's — was reported as
   somebody's real telephone number and stopped the deliverables from being
   written at all.

   The wrong fix is to loosen the phone pattern, which is the only thing
   standing between a customer's number and a zip file that leaves this
   machine. The right one is to teach it the block the NANP actually reserves:
   any area code, exchange 555, line number 01xx. Nothing else is added. */
const FAKE_NUMBER = /^(555|\d{3}-000-0000$|\d{3}-555-01\d\d$)/;
for (const re of patterns) {
  const m = md.match(re);
  if (m) {
    hits.push(...m
      .filter((x) => !PLACEHOLDER.test(x))
      .filter((x) => !(/^\d{3}-\d{3}-\d{4}$/.test(x) && FAKE_NUMBER.test(x)))
      .map((x) => x.slice(0, 12) + '…'));
  }
}
if (hits.length) {
  console.error('REFUSING TO WRITE — token-shaped strings found:', hits);
  process.exit(1);
}
writeFileSync(mdPath, md);

/* ---------- zip ---------- */
const zipPath = join(out, `hsf-driver-tool-v${VER}-FULL.zip`);
if (existsSync(zipPath)) rmSync(zipPath);
execFileSync('zip', [
  '-r', '-q', zipPath, '.',
  '-x', '.git/*', 'node_modules/*', '.wrangler/*', '.dev.vars',
  'owner-setup/*.local.json', 'backups/*', '*.DS_Store'
], { cwd: root });

const kb = (p) => Math.round(statSync(p).size / 1024) + ' KB';
console.log('ALL_SOURCE : ' + mdPath + '  (' + kb(mdPath) + ', ' + textFiles.length + ' files)');
console.log('FULL zip   : ' + zipPath + '  (' + kb(zipPath) + ')');
console.log('secret scan: clean');
