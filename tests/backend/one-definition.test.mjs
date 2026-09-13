/* ONE DEFINITION OF ANYTHING (5.0H.81C)
 *
 * EARLIER and LATER on the planning screen threw a TypeError on every tap for
 * an unknown number of releases, and nothing noticed. Not because the logic was
 * wrong — the logic was fine, at operator.js:6240 — but because a second
 * `function moveStop` was declared 500 lines further down, left behind by a
 * flow whose painters had been deleted. Function declarations hoist, and the
 * last one in a scope wins, so the live control called the dead one with a stop
 * id where a route object was expected and died reading `detail.route.id`.
 *
 * The browser suite that covers those buttons asserted they EXIST. They did.
 *
 * These are single-file applications of six to nine thousand lines, written in
 * ES5 with every function declared in one IIFE scope. That is a deliberate
 * choice — no build step, no modules, a file a person can read straight down —
 * and the price of it is exactly this: nothing tells you when a name is
 * defined twice. A linter would. There is no linter, so this is the linter.
 *
 * It reads the source as text on purpose. Importing these files means running
 * them, and they expect a browser.
 */

import { readFileSync } from 'node:fs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

/* Top-level declarations inside the one IIFE each of these files is. The
   indent IS the scope here: two spaces is the IIFE body, deeper is a nested
   function where shadowing is ordinary and often deliberate. */
const FILES = [
  { path: 'operator/operator.js', indent: '  ', atLeast: 150 },
  { path: 'app.js', indent: '  ', atLeast: 150 },
  { path: 'driver-shared.mjs', indent: '', atLeast: 30 },
  { path: 'driver-sync.mjs', indent: '', atLeast: 10 },
  { path: 'functions/_lib/route-view.mjs', indent: '', atLeast: 3 }
];

/* The modules declare top-level names three ways, and a duplicate in any of
   them shadows the same way. Counting only `function` in a file that uses
   `const x = () =>` would report "no duplicates" about nothing at all, so the
   count is printed with every result and asserted to be non-trivial. */
const DECL = (indent) => new RegExp('^' + indent +
  '(?:export\\s+)?(?:async\\s+)?(?:function\\s+([A-Za-z_$][\\w$]*)\\s*\\(' +
  '|(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*(?:async\\s*)?(?:function\\b|\\())');

console.log('\n== no name is declared twice in the same scope ==');
for (const f of FILES) {
  const src = readFileSync(f.path, 'utf8');
  const lines = src.split('\n');
  const seen = new Map();
  const dupes = [];
  const re = DECL(f.indent);
  lines.forEach((line, i) => {
    const m = line.match(re);
    if (!m) return;
    const name = m[1] || m[2];
    if (seen.has(name)) dupes.push({ name, first: seen.get(name) + 1, again: i + 1 });
    else seen.set(name, i);
  });
  ok(f.path + ' declares each name once  (' + seen.size + ' top-level names)',
     dupes.length === 0, dupes);
  /* A scan that matched nothing reports "no duplicates" about nothing. Each
     file says roughly how many top-level names it has, so a regex that stops
     matching fails here instead of going quiet. */
  ok('  and the scan actually read that file', seen.size >= f.atLeast,
     { found: seen.size, expected_at_least: f.atLeast, path: f.path });
}

console.log('\n== and the control that cost us this suite still calls the live one ==');
{
  const src = readFileSync('operator/operator.js', 'utf8');
  const decls = (src.match(/^  function moveStop\s*\(/gm) || []).length;
  ok('there is exactly one moveStop', decls === 1, { declarations: decls });
  ok('  and it takes a stop and a direction',
     /^  function moveStop\s*\(\s*stopId\s*,\s*direction\s*\)/m.test(src));
  /* The dead one wrote through /operator/routes/{id}/stops. Nothing on this
     screen should reach for that endpoint again. */
  ok('  and nothing rewrites a whole route from the browser',
     !/\/operator\/routes\/'\s*\+\s*\w+\.route\.id\s*\+\s*'\/stops/.test(src));
}

console.log('\n== a move goes through the one safe transport ==');
{
  const src = readFileSync('operator/operator.js', 'utf8');
  const body = src.slice(src.indexOf('function moveStop'), src.indexOf('function moveStop') + 2200);
  ok('moveStop mutates through mutate(), not a bare api() write',
     /mutate\('\/operator\/reorder'/.test(body), body.slice(0, 200));
  ok('  and it verifies where the stop actually landed',
     /verify:/.test(body) && /assignment-board/.test(body));
  /* CONSEQUENCE, NOT CONFIRMATION. The server says "moved earlier — now stop 3
     of 5"; the app must not talk over it with a sentence of its own. */
  ok('  and it says what the server says happened',
     /res\.note/.test(body), body.slice(0, 200));
}

console.log('\n== dead code that the deletion was supposed to take with it ==');
{
  const src = readFileSync('operator/operator.js', 'utf8');
  for (const name of ['assignSelected', 'finishAssign'])
    ok('no ' + name + ' remains', !new RegExp('function ' + name + '\\s*\\(').test(src));
  ok('and nothing reads state.selectedOrderId',
     !/state\.selectedOrderId/.test(src));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
