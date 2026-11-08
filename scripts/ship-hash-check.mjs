#!/usr/bin/env node
/* SHIP-TIME HASH CHECK ON A RESTORED COPY OF PRODUCTION (live-dispatch-1; tests/backend/ship-safety-sunday.test.mjs holds the
 * same three answers on a fixture; this asks them of the real rows).
 *
 *   node scripts/ship-hash-check.mjs <restored-production.db> <prod-sha> <date> [<date> ...]
 *
 * <restored-production.db> is a sqlite file restored from `wrangler d1 export --remote` (the ship script makes it; this never
 * touches production). Two private copies are made: on the first, PRODUCTION's code (git archive <prod-sha>) computes each
 * day's input hash; on the second, this tree's new migrations are applied and THIS code computes it. Prints one line per
 * day and exits 1 on any difference, on a migration that does not apply, or on a row count that changed. Read only. */
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const [dbFile, prodSha, ...dates] = process.argv.slice(2);
if (!dbFile || !prodSha || !dates.length) { console.log('usage: node scripts/ship-hash-check.mjs <restored.db> <prod-sha> <date> ...'); process.exit(2); }
const work = mkdtempSync(join(tmpdir(), 'hsf-ship-hash-'));
const OLD = join(work, 'prod-tree'); spawnSync('mkdir', ['-p', OLD]);
const arch = spawnSync('bash', ['-c', `git -C "${ROOT}" archive ${prodSha} | tar -x -C "${OLD}"`], { encoding: 'utf8' });
if (arch.status !== 0) { console.log('STOP: cannot read ' + prodSha + ': ' + arch.stderr); process.exit(1); }
const a = join(work, 'old.db'), b = join(work, 'new.db');
copyFileSync(dbFile, a); copyFileSync(dbFile, b);
const d1 = async (root, file) => (await import(pathToFileURL(join(root, 'tests/backend/_memory-db.mjs')).href)).d1Over(new DatabaseSync(file));

const oldMigs = new Set(readdirSync(join(OLD, 'migrations')).filter((f) => f.endsWith('.sql')));
const newOnes = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql') && !oldMigs.has(f)).sort();
const rawB = new DatabaseSync(b);
const tables = rawB.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`).all().map((r) => r.name);
const count = (raw) => Object.fromEntries(tables.map((t) => [t, raw.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n]));
const before = count(rawB);
let bad = 0;
for (const f of newOnes) {
  try { rawB.exec(readFileSync(join(ROOT, 'migrations', f), 'utf8')); console.log('migration ' + f + ': applied'); }
  catch (e) { console.log('migration ' + f + ': FAILED ' + e.message); bad += 1; }
}
const after = count(rawB);
const changed = tables.filter((t) => before[t] !== after[t]);
console.log(changed.length ? 'ROWS CHANGED in ' + changed.join(', ') : 'every row kept (' + tables.length + ' tables)');
if (changed.length) bad += 1;
rawB.close();

const { computeInputHash: oldHash } = await import(pathToFileURL(join(OLD, 'functions/_lib/day-commit.mjs')).href);
const { computeInputHash: newHash } = await import(pathToFileURL(join(ROOT, 'functions/_lib/day-commit.mjs')).href);
const dbA = await d1(OLD, a), dbB = await d1(ROOT, b);
for (const date of dates) {
  const h1 = await oldHash(dbA, date), h2 = await newHash(dbB, date);
  console.log(date + ': ' + (h1 === h2 ? 'SAME' : 'DIFFERENT') + '  prod ' + h1.slice(0, 16) + '  new ' + h2.slice(0, 16));
  if (h1 !== h2) bad += 1;
}
console.log(bad ? 'SHIP HASH CHECK: FAIL' : 'SHIP HASH CHECK: PASS');
process.exit(bad ? 1 : 0);
