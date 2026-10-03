/* CR1 — EVERY SERVICE WORKER AN APP REGISTERS IS SHIPPED (2026-09-21).
 *
 * operator.js registers /operator/sw.js. The deploy script never copied it, so
 * Pages answered that URL with the Driver's index.html (text/html), the browser
 * refused it, and not one Operator phone could ever subscribe to alerts. The P4
 * screen reported the symptom honestly; nothing could reach the cause.
 *
 * This reads the real deploy script and the real registration calls, so the
 * two cannot drift apart again.
 *
 *   node tests/backend/deploy-ships-service-workers.test.mjs
 */
import { readFileSync, existsSync } from 'node:fs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x) : '')); } else { passes++; console.log('PASS ' + l); } };

const deploy = readFileSync('deploy-to-cloudflare.sh', 'utf8');
const registered = [];
for (const src of ['operator/operator.js', 'app.js']) {
  for (const m of readFileSync(src, 'utf8').matchAll(/serviceWorker\.register\('([^']+)'/g)) {
    const p = m[1].startsWith('/') ? m[1].slice(1) : (src.includes('/') ? src.replace(/[^/]+$/, '') : '') + m[1].replace(/^\.\//, '');
    registered.push({ src, url: m[1], path: p });
  }
}
ok('both apps register a service worker', registered.length >= 2, registered);
for (const r of registered) {
  ok(r.url + ' exists in source (' + r.path + ')', existsSync(r.path));
  const body = existsSync(r.path) ? readFileSync(r.path, 'utf8') : '';
  ok('  and is a service worker, not HTML', !/^\s*</.test(body) && /addEventListener/.test(body));
  /* The deploy script copies files by name, one cp line per directory. */
  const dir = r.path.includes('/') ? r.path.replace(/\/[^/]+$/, '') : '';
  const file = r.path.replace(/^.*\//, '');
  const copied = deploy.split('\n').some((line) => /^\s*cp\s/.test(line) &&
    line.includes(dir ? dir + '/' + file : ' ' + file) &&
    line.includes(dir ? 'deploy/' + dir : 'deploy/'));
  ok('  and the deploy script copies it into deploy/' + (dir ? dir + '/' : ''), copied);
}
ok('the deploy script refuses an upload missing a registered worker', /REFUSING TO DEPLOY: \$SRC registers/.test(deploy));
ok('and verifies the live Operator worker is JavaScript', /operator\/sw\.js is/.test(deploy) && /grep -qi "javascript"/.test(deploy));

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
