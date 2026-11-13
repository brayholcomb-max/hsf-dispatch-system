/* HOW LONG TODAY TAKES FOR BRAY, WITH THE BOOKS CARD (books-rhythm-1, Operator 5.0H.132.0).
 *
 * The books card reads every open delivery day's close-out, so TODAY must still answer fast. One warm-up, then five reads
 * as the admin token (it sees everything, books included); the median is printed and must be under 1.5 s on local. The
 * same probe run on the commit before this branch gives the "before" number.
 *
 *   node tests/backend/today-books-speed.test.mjs
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let passes = 0, failures = 0;
const ok = (what, cond, got) => { if (cond) { passes++; console.log('PASS ' + what); } else { failures++; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); } };
const get = async (p) => {
  const t = Date.now();
  const r = await fetch(API + p, { headers: { Authorization: 'Bearer ' + ADMIN } });
  const j = await r.json().catch(() => null);
  return { ms: Date.now() - t, status: r.status, body: j && (j.data || j) };
};
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('NOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
await get('/api/operator/today');
const runs = [];
let last = null;
for (let i = 0; i < 5; i++) { last = await get('/api/operator/today'); runs.push(last.ms); }
runs.sort((a, b) => a - b);
const median = runs[2];
const n = (last.body && last.body.needs_you) || [];
console.log('TODAY ms (sorted): ' + runs.join(', ') + '   median ' + median + ' ms   server ' + (last.body && last.body.perf && last.body.perf.server_ms) +
  ' ms   cards ' + n.length + '   books card: ' + ((n.find((x) => x.type === 'BOOKS_TO_CLOSE') || {}).title || 'none') +
  '   folded ' + JSON.stringify(last.body && last.body.today_folded));
ok('TODAY answers', last.status === 200, last.status);
ok('TODAY median under 1.5 s on local (' + median + ' ms)', median < 1500, runs);
console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
