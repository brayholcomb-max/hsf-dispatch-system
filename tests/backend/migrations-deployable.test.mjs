/* A MIGRATION THAT APPLIES ON A LAPTOP AND NOT TO PRODUCTION (5.0H.50).
 *
 * Migration 0049 applied cleanly against the local database, passed a hundred
 * and two suites twice, deployed, and then failed against the real one with
 * `incomplete input: SQLITE_ERROR`. Removing three semicolons from inside its
 * block comments fixed it. Older migrations contain the same pattern and are
 * applied and working, so whatever the remote splitter is doing is narrower
 * than "any semicolon in any comment" — and this file does not pretend to know
 * what it is. It holds the pattern that is known to have cost a deploy, from
 * 0049 onward.
 *
 * Worse than the failure was what it uncovered: migrations 0047 and 0048 had
 * NEVER been applied to production either. The map had been running for two
 * passes against a database with no geometry cache — so no road route was ever
 * cached, every look paid Google again, and the usage meter had nothing to
 * write to. The symptom was in every production smoke as
 * `geometry: attempts 0, requests 0`, and nobody, including this author, read
 * it as the alarm it was.
 *
 * So this suite holds two things a deploy cannot check for itself:
 *
 *   1. Every migration is SHAPED so the remote API can execute it.
 *   2. Every migration is NUMBERED and NAMED so the runner's ordering is the
 *      one a person reading the directory would expect.
 *
 * Whether production has actually RUN them is a different question, and the
 * deploy script now asks it out loud before uploading anything. */

import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR = join(ROOT, 'migrations');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
console.log('\n== every migration can be executed by the remote D1 API ==');
ok('there are migrations to check', files.length > 0, { count: files.length });

for (const f of files) {
  const sql = readFileSync(join(DIR, f), 'utf8');

  /* THE ONE THAT BROKE PRODUCTION — and an honest note about what is known.
   *
   * 0049 failed against the remote API with `incomplete input`. Removing three
   * semicolons from inside its block comments fixed it. Older migrations
   * contain the same pattern and are applied and working, so the mechanism is
   * evidently narrower than "any semicolon in any comment" and is not fully
   * understood here.
   *
   * The rule is therefore applied from 0049 onward only. Not because the older
   * files are safe by some argument, but because they have already run, and an
   * applied migration must never be edited — the file is a historical record of
   * what was done to the database, not a document. New migrations avoid the
   * pattern that is known to have cost a deploy. */
  const numbered = Number((f.match(/^(\d+)/) || [])[1]);
  const RULE_FROM = 49;
  const offenders = [];
  let inBlock = false;
  sql.split('\n').forEach((line, i) => {
    let rest = line;
    while (rest.length) {
      if (!inBlock) {
        const open = rest.indexOf('/*');
        if (open === -1) break;
        rest = rest.slice(open + 2);
        inBlock = true;
      } else {
        const close = rest.indexOf('*/');
        const chunk = close === -1 ? rest : rest.slice(0, close);
        if (chunk.includes(';')) offenders.push(i + 1);
        if (close === -1) { rest = ''; } else { rest = rest.slice(close + 2); inBlock = false; }
      }
    }
  });
  if (numbered >= RULE_FROM) {
    ok(f + ': no semicolons inside a block comment', offenders.length === 0,
       { lines: offenders });
  }

  /* An unterminated block comment swallows every statement after it. */
  ok(f + ': every block comment is closed', !inBlock);

  /* A migration with no statement is a file somebody meant to finish. */
  const statements = sql
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
    .split(';').map((s) => s.trim()).filter(Boolean);
  ok(f + ': contains at least one statement', statements.length > 0);

  /* DESTRUCTIVE STATEMENTS ARE NOT FORBIDDEN, BUT THEY ARE NAMED. A migration
     that drops or rewrites data must say so in its own first lines, so that
     "is this safe to run against the live database" is answerable by reading
     the top of the file rather than the whole of it. */
  /* THE RULE IS ABOUT LOSING DATA, NOT ABOUT A KEYWORD (5.0H.66).
     `DROP TRIGGER IF EXISTS x;` immediately followed by `CREATE TRIGGER x` is
     the repository's own idiom for making an append-only guard re-runnable —
     0025 does exactly this — and it destroys nothing. Catching it forced a
     migration that only ADDS a table to announce itself as destructive, which
     would have made the warning meaningless in the files that really need it. */
  const droppedTriggers = new Set(
    (sql.match(/DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?([A-Za-z0-9_]+)/gi) || [])
      .map((m) => m.replace(/.*\s/, '').toLowerCase()));
  const recreated = (name) =>
    new RegExp('CREATE\\s+TRIGGER\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?' + name, 'i').test(sql);
  const destructive = statements.filter((x) => {
    if (!/^\s*(DROP|DELETE|UPDATE)\b/i.test(x)) return false;
    const trig = (x.match(/^\s*DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?([A-Za-z0-9_]+)/i) || [])[1];
    if (trig && droppedTriggers.has(trig.toLowerCase()) && recreated(trig)) return false;
    return true;
  });
  if (destructive.length && numbered >= RULE_FROM) {
    const head = sql.slice(0, 1200).toUpperCase();
    ok(f + ': a destructive migration says so at the top',
       /DESTRUCTIVE|DROPS|DELETES|REWRITES|DATA CHANGE/.test(head),
       { statements: destructive.length });
  }
}

console.log('\n== the runner\'s order is the order a person would read ==');
{
  const numbers = files.map((f) => Number((f.match(/^(\d+)/) || [])[1]));
  ok('every migration starts with a number', numbers.every((n) => Number.isFinite(n)), files);
  const sorted = [...numbers].sort((a, b) => a - b);
  ok('the directory order is the numeric order',
     JSON.stringify(numbers) === JSON.stringify(sorted), { numbers });
  const dupes = numbers.filter((n, i) => numbers.indexOf(n) !== i);
  ok('no two migrations share a number', dupes.length === 0, { dupes });
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
