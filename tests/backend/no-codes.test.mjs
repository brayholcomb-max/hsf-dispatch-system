/* THE CODE-FREE GATE (5.0H.14, Gate 3).

   Deleting a thing once is easy. Keeping it deleted is what needs a test — the
   next person to touch the connect flow will reach for a code, because a code
   is the obvious thing to reach for, and this is what stops it.

   Scope, deliberately: CURRENT runtime and CURRENT instructions. Historical
   migrations and archived pass summaries are allowed to say what used to
   exist; they are history, and rewriting them to make a count look good would
   be the dishonest version of this test. What is forbidden is any CURRENT
   instruction telling a person to use one.

     node tests/backend/no-codes.test.mjs */

import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });

/* HISTORY IS ALLOWED TO REMEMBER. */
const ALLOWED = [
  /* HISTORY MAY REMEMBER; NOTHING ACTIVE MAY.

     The 5.0H.14 version of this list exempted `functions/api/operator/enroll.js`
     — an ACTIVE runtime handler that was still telling users to go and get a
     setup code — plus three endpoint files and two whole test files. The scan
     reported zero because the evidence was excluded from it. That is a false
     proof, and it was mine.

     What may be exempt now: immutable historical migrations, archived pass
     summaries and continuation files, recorded release evidence, and this
     file's own list of banned words. Nothing else. No active runtime source,
     no current documentation, no broad test file. */
  'migrations/',                     // immutable; 0022 must name what it drops
  'release/',                        // recorded evidence from earlier passes
  'PASS_5_0',                        // archived pass summaries
  'HSF_CONTINUATION_',               // archived continuation files
  'tests/backend/no-codes.test.mjs', // this file names them in order to ban them
  'node_modules/', '.wrangler/', '.git/', 'tools/overnight/runs/', 'backups/'
];

const BANNED = [
  'pairing code', 'setup code', '6-character code', 'pairCode',
  'generatePairingCode', 'driver_pairing_codes', 'operator_setup_codes',
  'operator_enroll_codes', 'Use a code instead'
];

const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const rel = relative(ROOT, p);
    if (ALLOWED.some((a) => rel.startsWith(a))) continue;
    let st; try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) { walk(p); continue; }
    if (!/\.(js|mjs|html|css|md|json|sh|webmanifest)$/.test(name)) continue;
    files.push(rel);
  }
})(ROOT);

console.log('scanning ' + files.length + ' current runtime and documentation files');

/* A NEGATIVE TEST MAY NAME WHAT IT BANS.

   `tests/backend/operator-enroll.test.mjs` has to send the string "setup code"
   in order to prove the server refuses it. Exempting the whole file is how the
   5.0H.14 version of this scan went blind; the rule instead is per LINE, and
   the line has to be visibly about absence. A test that names a code
   approvingly still fails. */
const NEGATION = /!|\bnot\b|never|refus|remov|replac|gone|deleted|dropped|404|no longer|cannot|BANNED|banned/i;

/* A MIGRATION FILENAME IS NOT A MENTION.

   `migrations/0004_operator_setup_codes.sql` is the immutable name of a file
   that already exists and is already exempt; a document listing the migration
   history therefore repeats it. Matching the PATH rather than the bare token
   keeps that narrow: `operator_setup_codes` on its own still fails, in every
   file, including this one's own documentation. */
const HISTORIC_PATH = /migrations\/\d{4}_[a-z0-9_]+\.sql/i;

/* WHO GETS THE PER-LINE EXEMPTION, AND WHO GETS NONE AT ALL (5.0H.18).

   RUNTIME SOURCE gets none. Zero mentions, in any framing. That is the property
   finding C was about: `enroll.js` was an active handler telling a real person
   to go and get a code, and a file-level exemption hid it. No amount of
   surrounding "not" changes what a running endpoint tells a user, and `!` alone
   would be enough to smuggle a live code path past this scan.

   EVERYTHING ELSE — tests and documentation — gets the per-LINE rule: a mention
   is allowed only on a line that is visibly about absence. A test has to send
   "setup code" to prove the server refuses it, and the generated engineering
   metrics have to be able to say that two tables were DROPPED by migration
   0022. A document that instead tells someone to ask for a code has no negation
   on that line and still fails.

   The distinction is per file PATH, and runtime is enumerated positively, so a
   new runtime file is covered by default rather than by remembering to add it. */
const isRuntime = (rel) =>
  rel.startsWith('functions/') || rel.startsWith('operator/') ||
  rel.startsWith('tools/') ||
  /^[^/]+\.(js|mjs|html|css|webmanifest)$/.test(rel);

const hits = [];
for (const rel of files) {
  let text; try { text = readFileSync(join(ROOT, rel), 'utf8'); } catch { continue; }
  const lines = text.split('\n');
  for (const token of BANNED) {
    const low = token.toLowerCase();
    lines.forEach((line, i) => {
      if (line.toLowerCase().indexOf(low) === -1) return;
      /* Runtime: any mention at all is a hit, whatever the framing. Tests and
         documentation: only a mention that is not visibly proving absence. */
      if (!isRuntime(rel) && NEGATION.test(line)) return;
      if (!isRuntime(rel) && HISTORIC_PATH.test(line)) return;
      hits.push({ rel: rel + ':' + (i + 1), token });
    });
  }
}
eq('no current file mentions a pairing or setup code', hits.length, 0);
if (hits.length) hits.slice(0, 12).forEach((h) => console.log('    ' + h.rel + ' → ' + h.token));

console.log('\n== the retired paths carry no code-specific runtime ==');
{
  for (const rel of ['functions/api/driver/pair.js', 'functions/api/operator/pair.js',
                     'functions/api/operator/setup-code.js',
                     'functions/_lib/gone-code-endpoint.mjs']) {
    ok(rel + ' is deleted, not tombstoned', !existsSync(join(ROOT, rel)), rel);
  }
  const generic = join(ROOT, 'functions/api/[[catchall]].js');
  ok('one generic unknown-path handler exists instead', existsSync(generic));
  const body = readFileSync(generic, 'utf8');
  /* `error: { code: ... }` is this API's standard envelope field and appears in
     every handler; the check is for the retired FEATURE, not that word. */
  ok('  it names no retired feature',
    !/pairing|setup.?code|pairCode|redeem/i.test(body.replace(/^[\s\S]*?\*\//, '')),
    'the generic handler mentions a retired feature');
  ok('  it touches no database', !/requireDb|db\.prepare/.test(body));
  ok('  and reads no body', !/readJson|request\.json/.test(body));
}

console.log('\n== the generator is gone ==');
{
  const auth = readFileSync(join(ROOT, 'functions/_lib/auth.mjs'), 'utf8');
  ok('no code alphabet survives', !/ABCDEFGHJKLMNPQRSTUVWXYZ23456789/.test(auth));
  ok('and nothing exports a generator', !/export function generatePairingCode/.test(auth));
  ok('the generation script is deleted',
    !existsSync(join(ROOT, 'scripts/new-operator-setup-code.sh')));
}

console.log('\n== the instructions tell people to ask, not to type ==');
for (const doc of ['DRIVER_INSTALL.md', 'OPERATOR_INSTALL.md']) {
  if (!existsSync(join(ROOT, doc))) { console.log('NOT RUN ' + doc + ': an internal document, not in the public repository'); continue; }
  const text = readFileSync(join(ROOT, doc), 'utf8');
  ok(doc + ' says there is no code', /no code|no setup code/i.test(text));
  /* Driver phones pair on name-tap (2df152c): the driver guide describes choosing a name and never
     an approval step, which is banned copy for drivers. Operator phones still request and approve. */
  if (doc === 'DRIVER_INSTALL.md') {
    ok('  and describes choosing your name to pair', /WHO ARE YOU\?[\s\S]*Tap your name/.test(text), doc);
    ok('  and never describes an approval step', !/REQUEST ACCESS|approves? (this|the) phone|waiting for approval/i.test(text), doc);
  } else {
    ok('  and describes request-and-approve',
      /REQUEST ACCESS|REQUEST DEVICE ACCESS|CONNECT THIS PHONE/.test(text), doc);
  }
  ok('  and never asks anyone to type one',
    !/type (the|a) code|enter (the|a) code/i.test(text), doc);
}

console.log('\n== migration 0022 drops the real tables ==');
{
  const mig = readdirSync(join(ROOT, 'migrations')).find((f) => f.startsWith('0022'));
  ok('0022 exists', !!mig);
  const sql = readFileSync(join(ROOT, 'migrations', mig), 'utf8');
  ok('it drops driver_pairing_codes', /DROP TABLE IF EXISTS driver_pairing_codes/.test(sql));
  /* The name that actually exists in the database, not the one in the prompt. */
  ok('it drops operator_enroll_codes', /DROP TABLE IF EXISTS operator_enroll_codes/.test(sql));
  ok('and it preserves who connected what, without preserving any secret',
    /device_access_history/.test(sql) && !/INSERT INTO device_access_history[\s\S]{0,400}\bcode\b\s*,/.test(sql));
  ok('it touches no device or token table',
    !/DROP TABLE[^\n]*driver_devices|DROP TABLE[^\n]*operator_devices/.test(sql));
}

console.log('\n' + passes + ' passed / ' + failures + ' failed');
process.exit(failures ? 1 : 0);
