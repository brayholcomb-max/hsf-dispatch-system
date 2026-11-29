/* ONE SOP, AND THE APP AGREES WITH IT (5.0H.52, Parts 21–23.)
 *
 * The failure this prevents is not a bug; it is a slow one. A business ends up
 * with two standards — a document somebody edits and a product somebody ships —
 * and then a Saturday where a driver was taught one thing and the app tells
 * them another. Nobody notices until it costs a customer.
 *
 * So the rule is stated once and enforced here:
 *
 *   `source-sops/` IS the standard. Everything else — the Driver app's
 *   reference sections, the runbook, any Google Doc — is DERIVED, and says so
 *   at the top of itself.
 *
 * This suite needs no server. It reads the files and refuses the drift:
 *
 *   1. The authority map exists, names one file per domain, and marks every
 *      copy that is not the authority as HISTORICAL or DERIVED — including the
 *      Google Doc, which lives outside this repository and is the copy most
 *      likely to be edited by hand.
 *   2. The revision history really is newest-first. It stopped being so in this
 *      pass by appending at the bottom, which reads as "nothing has changed
 *      since 3.3" to anybody who opens it.
 *   3. What the app teaches drivers about failure matches
 *      `HSF_DEGRADATION_MATRIX.md`. A resilience section that promises more
 *      than the software does is worse than no section.
 *   4. Nothing in any of it is a secret.
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

/* ==========================================================================
   1. ONE AUTHORITY, AND EVERY COPY SAYS IT IS A COPY
   ========================================================================== */

if (!existsSync(join(ROOT, 'source-sops'))) {
  /* The operating SOPs are internal documents and are not in the public repository. */
  console.log('NOT RUN: source-sops/ is not in the public repository');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

console.log('\n== there is exactly one place the standard lives ==');
const map = read('source-sops/README.md');
{
  ok('the authority map exists', map.length > 200);
  ok('  and says what wins when two files disagree',
     /higher up\s*\n?wins|the one higher up/i.test(map), null);

  for (const f of ['CURRENT_RULES_v2.2.md', 'HSF_OPERATING_STANDARD_v2.4.md',
                   'HSF_SOP_GOVERNANCE.md', 'SOP_REVISIONS.md']) {
    ok('  it governs ' + f, map.includes(f) && existsSync(join(ROOT, 'source-sops', f)), f);
  }

  /* THE DOCX EXPORTS. Kept as history, and never mistakable for current. */
  for (const f of ['HSF_Driver_SOP_Version_2_1.docx', 'HSF_Operator_SOP_Version_2_1.docx']) {
    const line = map.split('\n').find((l) => l.includes(f)) || '';
    ok('  ' + f + ' is marked historical', /HISTORICAL|STALE/i.test(line), line.slice(0, 120));
  }

  /* THE GOOGLE DOC. It is outside this repository, which is exactly why it has
     to be named here: an unlisted copy is an unmarked authority. */
  ok('the Google Doc copy is named and demoted',
     /Google Doc/i.test(map) && /HISTORICAL|DERIVED/i.test(map), null);
}

console.log('\n== and the shipped copy declares itself derived ==');
{
  ok('the authority map says sop-data.js is DERIVED',
     /sop-data\.js[\s\S]{0,200}DERIVED/i.test(map), null);
  const sop = read('sop-data.js');
  ok('  and sop-data.js says so in itself',
     /derived from the Driver SOP|not an independent authority/i.test(sop), null);
}

/* ==========================================================================
   2. THE HISTORY IS ACTUALLY NEWEST-FIRST
   ========================================================================== */

console.log('\n== the revision history is in the order it claims ==');
{
  const rev = read('source-sops/SOP_REVISIONS.md');
  ok('it claims newest first', /Newest first/i.test(rev), null);

  const nums = [...rev.matchAll(/^## (\d+\.\d+)/gm)].map((m) => Number(m[1]));
  ok('  and there are revisions to check', nums.length >= 5, nums.length);

  const descending = nums.every((n, i) => i === 0 || nums[i - 1] > n);
  ok('  and every revision is above the one before it', descending, nums);

  /* The regression that made this assertion necessary: two revisions written in
     later passes were appended at the BOTTOM, so the file opened on 3.3 and
     read as though nothing had happened since. */
  ok('  so the newest revision is the first thing you read',
     nums[0] === Math.max(...nums), { first: nums[0], newest: Math.max(...nums) });

  /* THIS PASS IS IN IT. A standard that stops being written is a standard that
     stops being true. */
  /* THE NEWEST REVISION IS ABOUT THE CURRENT PASS. Pinning this to one pass
     number meant the assertion aged the moment the next revision landed — it
     was asserting history rather than currency. What matters is that the top of
     the file is a real revision with an authority line, and that the standard
     is still being written when behaviour changes. */
  const head = rev.split('\n').slice(0, 20).join('\n');
  ok('the newest revision names the pass that wrote it',
     /Pass 5\.0H\.\d+/.test(head), head.slice(0, 200));
  ok('  and says whose authority it is',
     /Authority:\*{0,2}\s*owner/i.test(head), head.slice(0, 300));
}

/* ==========================================================================
   3. WHAT THE APP TEACHES MATCHES WHAT THE SOFTWARE DOES
   ========================================================================== */

console.log('\n== the driver reference and the degradation matrix agree ==');
{
  const sop = read('sop-data.js');
  const matrix = read('HSF_DEGRADATION_MATRIX.md');

  ok('drivers have a section for when the app is not working',
     /id: 'notworking'/.test(sop), null);

  /* Each of these is a row of the matrix, said to the driver. Both sides are
     asserted, so neither can quietly walk away from the other. */
  const claims = [
    { what: 'offline still delivers',
      inSop: /no signal at all|with no bars/i, inMatrix: /Driver phone offline/i },
    { what: 'location is never required',
      inSop: /convenience|never the route/i, inMatrix: /never a dependency|Live location is evidence/i },
    { what: 'a repeated event is counted once',
      inSop: /counted once|ignores a repeat/i, inMatrix: /idempotent/i }
  ];
  for (const c of claims) {
    ok('  ' + c.what + ' — told to the driver', c.inSop.test(sop), null);
    ok('  ' + c.what + ' — held by the matrix', c.inMatrix.test(matrix), null);
  }

  /* THE ONE THING THE SECTION MUST NOT DO: invent a remedy. A driver who is
     told to reinstall, clear data, or re-enter deliveries will lose work. */
  const section = (sop.match(/id: 'notworking'[\s\S]*?\n  \},/) || [''])[0];
  ok('  and it never tells a driver to re-enter work',
     !/re-?enter|do it again|retype/i.test(section.replace(/Do not re-enter anything\./g, '')),
     null);
  ok('  nor to reinstall or clear anything',
     !/reinstall|clear (the )?data|uninstall/i.test(section), null);
  ok('  and it never tells a driver to change a price',
     /do not (guess|adjust)|never adjust/i.test(section) && !/change the price/i.test(section),
     null);
}

console.log('\n== the owner-facing documents point at each other, not at a developer ==');
{
  const runbook = read('HSF_LAUNCH_RUNBOOK.md');
  ok('the runbook is declared not-for-a-developer', /Not for a developer/i.test(runbook), null);
  ok('  and sends the owner to one screen', /System health/i.test(runbook), null);
  ok('  and that screen exists in the app',
     /id: 'health'/.test(read('operator/operator.js')), null);
  ok('  and the data document it references exists',
     existsSync(join(ROOT, 'HSF_DATA_AND_RECOVERY.md')), null);
}

/* ==========================================================================
   4. NOTHING IN ANY OF IT IS A SECRET
   ========================================================================== */

console.log('\n== no document carries a credential ==');
{
  const DOCS = ['source-sops/README.md', 'source-sops/SOP_REVISIONS.md',
                'HSF_LAUNCH_RUNBOOK.md', 'HSF_DATA_AND_RECOVERY.md',
                'HSF_DEGRADATION_MATRIX.md', 'sop-data.js'];
  for (const f of DOCS) {
    const t = read(f);
    ok('  ' + f + ' has no Google key', !/AIza[0-9A-Za-z_\-]{20,}/.test(t), null);
    ok('  ' + f + ' has no bearer token', !/Bearer\s+[A-Za-z0-9_\-]{20,}/.test(t), null);
    ok('  ' + f + ' pastes no secret value',
       !/(SECRET|TOKEN|API_KEY)\s*[:=]\s*["']?[A-Za-z0-9_\-]{16,}/.test(t), null);
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
