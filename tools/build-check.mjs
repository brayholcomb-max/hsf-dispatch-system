/* Does every Function actually COMPILE the way the deploy compiles it?

   `node --check` is not that question. It accepted a SQL template literal
   terminated early by a backtick inside a comment (5.0H.19) and an unclosed
   call argument list (5.0H.20) — both of which esbuild, which is what
   `wrangler pages` actually uses, rejects outright. Each one produced the same
   symptom: the dev server never started and forty suites reported ECONNREFUSED,
   which reads like the code being broken everywhere rather than one file being
   unparseable.

   This runs the real parser over every Function, and says which file and which
   line if one of them will not build.

     node tools/build-check.mjs */

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOTS = ['functions'];
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { walk(p); continue; }
    if (/\.(js|mjs)$/.test(name)) files.push(p);
  }
})(ROOTS[0]);

let failures = 0;
for (const f of files) {
  try {
    execFileSync('npx', ['--yes', 'esbuild', '--bundle', '--format=esm',
      '--platform=neutral', '--outfile=/dev/null', f],
      { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (err) {
    failures += 1;
    const out = String((err.stderr && err.stderr.toString()) || err.message);
    console.log('BUILD FAIL ' + f);
    console.log(out.split('\n').slice(0, 6).map((l) => '    ' + l).join('\n'));
  }
}

console.log('\n---------------------------------------------');
console.log('checked ' + files.length + ' Function files, ' + failures + ' would not build');
process.exit(failures ? 1 : 0);
