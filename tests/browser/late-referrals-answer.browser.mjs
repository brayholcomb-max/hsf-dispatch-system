/* A LATE REFERRALS ANSWER NEVER REPAINTS UNDER SOMEBODY (late-repaint-1, gate 2026-11-03 round 2).
 *
 * Every paint asks /operator/referrals (for the REFERRED BY sticker) and, when the answer differed, repainted the
 * whole screen. On a loaded machine (round 2 of the e61ca967 gate: load 17, 11 GB swap) the answer landed after the
 * screen had moved on: the repaint emptied Still owed while it loaded (browser/money-texts), detached the TODAY card
 * being snoozed (browser/notify-deeplink) and dropped the card an alert had marked (browser/notify-lyle). A slow phone
 * does the same to Lyle. Now a late answer only updates the stickers for the next paint.
 *
 * Every referrals request is held by the browser (CDP Fetch) and released at a chosen moment:
 *   1. MOVED ON     the answer for TODAY lands after Orders was painted: Orders is not repainted, and the next paint
 *                   carries the sticker
 *   2. SHEET OPEN   an answer that changed lands while an order sheet is open: the sheet stays, nothing is repainted
 *
 *     node tests/browser/late-referrals-answer.browser.mjs
 */
import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';

const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try { return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (v) => (v === null || v === undefined) ? 'NULL' : "'" + String(v).replace(/'/g, "''") + "'";
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : '')); return false; }
  passes++; console.log('PASS ' + label); return true;
}
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const j = await res.json().catch(() => null);
  return { status: res.status, data: j && (j.data || j) };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server on ' + API + ' or no local database');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const dv = await api('/api/operator/drivers', { body: { display_name: 'Lena Latecomer', phone: '(555) 017-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1 } });
const DRV = dv.data && dv.data.driver_id;
const mk = async (label) => {
  const r = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'late-ref-' + stamp + '-' + label,
    customer_name: 'Grace Lateref' + label, phone: '(555) 018-' + String(1000 + label.length).slice(-4), address: label + ' Late Answer Way, Cumming',
    service: 'STACKED', source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  return r.data && r.data.order_id;
};
const A = await mk('One'), B = await mk('Second');
sql(`UPDATE orders SET preferred_driver_id = ${lit(DRV)} WHERE id = ${lit(A)}`);
ok('the world: a driver and a referred order', !!DRV && !!A && !!B, { DRV, A, B });

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (e) => chrome.eval(e);
const waitFor = async (expr, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(expr)) return true; await wait(200); } return false; };
const held = [];
let holding = true;
await chrome.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/operator/referrals*' }] });
chrome.on('Fetch.requestPaused', (p) => {
  if (holding) held.push(p.requestId);
  else chrome.send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
});
const release = async () => { for (const id of held.splice(0)) await chrome.send('Fetch.continueRequest', { requestId: id }).catch(() => {}); };
const mark = () => js(`(function(){ var m = document.getElementById('main'); var c = m && m.firstElementChild; if (!c) return 0; c.setAttribute('data-late-mark', '1'); return 1; })()`);
const marked = () => js(`!!document.querySelector('#main [data-late-mark]')`);

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1500);
  await js(`(function(){ var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    var s = document.getElementById('identitySel'); if (s) s.value = 'OPERATOR';
    document.getElementById('deviceLabel').value = 'Late answer ' + ${JSON.stringify(stamp)};
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)}; document.getElementById('enrollBtn').click(); return 1; })()`);
  ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 30000));
  ok('  TODAY asked for the referrals (held)', await (async () => { const t = Date.now(); while (Date.now() - t < 10000 && !held.length) await wait(100); return held.length > 0; })(), held.length);

  console.log('\n== 1. the screen moved on before the answer ==');
  await js(`document.querySelector('.tab[data-screen="orders"]').click()`);
  ok('Orders is painted', await waitFor(`/Lateref/.test((document.getElementById('main') || {}).innerText || '')`, 20000));
  await mark();
  await release();
  await wait(1500);
  ok('the late answer for TODAY does not repaint Orders', await marked());
  holding = false;
  await js(`document.querySelector('.tab[data-screen="today"]').click()`);
  await wait(500);
  await js(`document.querySelector('.tab[data-screen="orders"]').click()`);
  ok('  the next paint carries the sticker', await waitFor(`/Referred by Lena/.test((document.getElementById('main') || {}).innerText || '')`, 20000),
    await js(`(document.getElementById('main') || {}).innerText.slice(0, 400)`));

  console.log('\n== 2. an answer that changed lands while a sheet is open ==');
  holding = true;
  await wait(21000); /* the referrals read is asked at most every 20 seconds */
  await js(`document.querySelector('.tab[data-screen="today"]').click()`);
  ok('  a new referrals read is asked (held)', await (async () => { const t = Date.now(); while (Date.now() - t < 10000 && !held.length) await wait(100); return held.length > 0; })());
  await js(`(function(){ var b = document.createElement('button'); b.type = 'button'; b.setAttribute('data-act', 'order-edit'); b.setAttribute('data-id', ${JSON.stringify(B)}); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  ok('the order sheet is open', await waitFor(`!!document.querySelector('body > .sheet-backdrop, body > .float-panel')`, 20000));
  sql(`UPDATE orders SET preferred_driver_id = ${lit(DRV)} WHERE id = ${lit(B)}`);
  await mark();
  await release();
  await wait(1500);
  ok('  it stays open', await js(`!!document.querySelector('body > .sheet-backdrop, body > .float-panel')`));
  ok('  and the screen under it was not repainted', await marked());
  await chrome.screenshot('late-referrals-sheet-390');
} finally {
  await chrome.send('Fetch.disable').catch(() => {});
  chrome.close();
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
