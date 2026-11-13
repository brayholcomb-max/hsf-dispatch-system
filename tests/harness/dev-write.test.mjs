/* tests/backend/_dev-write.mjs — a write the dev proxy dropped is sent once more only when it provably did not land.
 *
 *   node tests/harness/dev-write.test.mjs
 *
 * Starts no wrangler. A tiny local HTTP server plays the API and answers with the dev proxy's own drop
 * (the body is verbatim from wrangler 4.138.0, as in tests/harness/dev-proxy.test.mjs) or with an app
 * reply; a scratch SQLite file plays the local D1 database, so "landed" is decided exactly the way it is
 * against the real dev server. */
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let passes = 0, failures = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

const DROP_BODY = 'Error: Network connection lost.\n    at async Object.fetch (file:///Users/x/.npm/_npx/221ece93afb3b6ee/node_modules/miniflare/dist/src/workers/core/entry.worker.js:5315:22)';

/* A scratch "local D1": the helper reads the database under the working directory, as the suites do. */
const dir = mkdtempSync(join(tmpdir(), 'hsf-dev-write-'));
const d1 = join(dir, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
mkdirSync(d1, { recursive: true });
const DBF = join(d1, 'abc123.sqlite');
{
  const db = new DatabaseSync(DBF);
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE raw_order_sources (id TEXT PRIMARY KEY, source_type TEXT, source_key TEXT, canonical_order_id TEXT);
    CREATE TABLE orders (id TEXT PRIMARY KEY, revision INTEGER, updated_at TEXT);
    CREATE TABLE noise (id INTEGER PRIMARY KEY, at TEXT);
    CREATE TABLE trucks (id TEXT PRIMARY KEY, driver_id TEXT, updated_at TEXT);
    INSERT INTO trucks VALUES ('trk_1', 'drv_1', 'a');
    INSERT INTO orders VALUES ('ord_abc', 1, 'x');`);
  db.close();
}
const write = (sql) => { const db = new DatabaseSync(DBF); try { db.exec(sql); } finally { db.close(); } };
process.chdir(dir);
/* Importing the helper installs it on the global fetch (that is how suites use it); this test wraps the plain one. */
const plainFetch = globalThis.fetch.bind(globalThis);
const { withDroppedWriteResend, isDevProxyDropReply, writeFingerprint } = await import(join(import.meta.dirname, '../backend/_dev-write.mjs'));

/* The API. Each request takes the next scripted behaviour: drop | app | drop+noise | drop+landed */
const script = [];
const seen = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    seen.push(req.method + ' ' + req.url);
    const step = script.shift() || 'app';
    if (step.includes('noise')) write(`INSERT INTO noise (at) VALUES ('${Date.now()}')`);
    if (step.includes('landed-source')) write(`INSERT OR IGNORE INTO raw_order_sources VALUES ('raw1', 'MANUAL', 'k-landed', 'ord_new')`);
    if (step.includes('landed-truck')) write(`UPDATE trucks SET updated_at = '${Date.now()}' WHERE id = 'trk_1'`);
    if (step.includes('landed-order')) write(`UPDATE orders SET revision = revision + 1 WHERE id = 'ord_abc'`);
    if (step.startsWith('drop')) { res.writeHead(500, { 'content-type': 'text/plain;charset=UTF-8' }); res.end(DROP_BODY); return; }
    if (step === 'app500') { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"ok":false,"error":{"code":"SERVER_ERROR"}}'); return; }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true,"data":{"order_id":"ord_x"}}');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const API = 'http://127.0.0.1:' + server.address().port;
process.env.API = API;
const logs = [];
const f = withDroppedWriteResend(plainFetch, { log: (s) => logs.push(s), settle: async () => {} });
const post = (p, body, method = 'POST') => f(API + p, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const run = async (steps, fn) => { script.length = 0; script.push(...steps); seen.length = 0; logs.length = 0; const r = await fn(); return { status: r.status, text: await r.text(), seen: seen.slice(), logs: logs.slice() }; };

console.log('\n== what counts as the dev proxy\'s drop ==');
ok('the proxy\'s own text/plain 500 is a drop', isDevProxyDropReply(500, 'text/plain;charset=UTF-8', DROP_BODY));
ok('an app 500 (JSON) is not', !isDevProxyDropReply(500, 'application/json', '{"ok":false}'));
ok('a text/plain 500 without miniflare\'s stack is not', !isDevProxyDropReply(500, 'text/plain', 'Error: Network connection lost.'));
ok('the database fingerprint exists for the scratch D1', typeof writeFingerprint() === 'string');
ok('importing the helper installed it on the global fetch, once', globalThis.fetch.__hsfDroppedWriteResend === true);

console.log('\n== a dropped write while NOTHING was committed is sent once more ==');
{
  const r = await run(['drop', 'app'], () => post('/api/operator/crew-intent', { driver_id: 'drv_1' }));
  ok('sent twice, and the suite sees the app\'s reply', r.seen.length === 2 && r.status === 200 && /ord_x/.test(r.text), r);
  ok('  and says so', r.logs.length === 1 && /sent once more/.test(r.logs[0]), r.logs);
}

console.log('\n== never more than once ==');
{
  const r = await run(['drop', 'drop'], () => post('/api/operator/crew-intent', { driver_id: 'drv_1' }));
  ok('a second drop is returned as it is', r.seen.length === 2 && r.status === 500 && /Network connection lost/.test(r.text), r);
}

console.log('\n== something WAS committed and nothing can read the write back: never resent ==');
{
  const r = await run(['drop+noise', 'app'], () => post('/api/operator/crew-intent', { driver_id: 'drv_1' }));
  ok('sent once; the drop goes back to the suite', r.seen.length === 1 && r.status === 500, r);
  ok('  and says it may have landed', /NOT sent again/.test(r.logs[0] || ''), r.logs);
}

console.log('\n== an order POST: the source row decides ==');
{
  const a = await run(['drop+noise', 'app'], () => post('/api/operator/orders', { source_type: 'MANUAL', source_key: 'k-absent' }));
  ok('a background commit, and the source row is absent: sent once more', a.seen.length === 2 && a.status === 200, a);
  const b = await run(['drop+noise+landed-source', 'app'], () => post('/api/operator/orders', { source_type: 'manual', source_key: 'k-landed' }));
  ok('the source row appeared: it landed, never resent', b.seen.length === 1 && b.status === 500, b);
  const c = await run(['drop+noise', 'app'], () => post('/api/operator/orders', { source_key: 'k-no-type' }));
  ok('an unnamed source type is MANUAL, as the server reads it: absent, so sent once more', c.seen.length === 2 && c.status === 200, c);
  const d = await run(['drop+noise+landed-source', 'app'], () => post('/api/operator/orders', { source_key: 'k-landed' }));
  ok('  and a MANUAL row already on file reads unchanged: resent, which the server treats as a no-op', d.seen.length === 2, d);
  const e = await run(['drop+noise', 'app'], () => post('/api/operator/orders', { customer_name: 'No key' }));
  ok('an order with no source key has no exact read-back: never resent', e.seen.length === 1 && e.status === 500, e);
}

console.log('\n== an order edit or assignment: the order row decides ==');
{
  const a = await run(['drop+noise', 'app'], () => post('/api/operator/orders/ord_abc', { order_status: 'CANCELED' }, 'PATCH'));
  ok('the order row did not move: sent once more', a.seen.length === 2 && a.status === 200, a);
  const b = await run(['drop+noise+landed-order', 'app'], () => post('/api/operator/assign', { order_id: 'ord_abc', driver_id: 'drv_1', date: '2099-01-01' }));
  ok('the order row moved: it landed, never resent', b.seen.length === 1 && b.status === 500, b);
}

console.log('\n== a truck save: that driver\'s truck rows decide ==');
{
  const a = await run(['drop+noise', 'app'], () => post('/api/operator/trucks', { driver_id: 'drv_1', capacity_juniors: 2 }));
  ok('the truck rows did not move: sent once more', a.seen.length === 2 && a.status === 200, a);
  const b = await run(['drop+noise+landed-truck', 'app'], () => post('/api/operator/trucks', { driver_id: 'drv_1', capacity_juniors: 2 }));
  ok('the truck row moved: it landed, never resent', b.seen.length === 1 && b.status === 500, b);
}

console.log('\n== everything else is untouched ==');
{
  const a = await run(['app500'], () => post('/api/operator/crew-intent', { driver_id: 'drv_1' }));
  ok('an app 500 is the app\'s answer: sent once', a.seen.length === 1 && a.status === 500 && /SERVER_ERROR/.test(a.text), a);
  const g = await run(['drop', 'app'], () => f(API + '/api/operator/today'));
  ok('a GET is never resent here (wrangler retries GETs itself)', g.seen.length === 1 && g.status === 500, g);
  process.env.API = 'http://127.0.0.1:1';
  const o = await run(['drop', 'app'], () => post('/api/operator/crew-intent', { driver_id: 'drv_1' }));
  ok('a request to any server but the suite\'s API is never resent', o.seen.length === 1 && o.status === 500, o);
  process.env.API = API;
}

server.close();
rmSync(dir, { recursive: true, force: true });
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
