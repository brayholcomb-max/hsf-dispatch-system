/* A WRITE THAT WRANGLER'S DEV PROXY DROPPED IS SENT ONCE MORE, AND ONLY WHEN IT PROVABLY DID NOT LAND
 * (operator-offline-1 gate, 2026-11-12/13).
 *
 *   import './_dev-write.mjs';      // first import of a backend suite that writes over HTTP
 *
 * `wrangler pages dev` puts a ProxyWorker between every request and the app (tests/browser/_dev-proxy.mjs,
 * cloudflare/workers-sdk#14641). A request that reaches it while the single-threaded local workerd is busy
 * — on the gate's accumulated database a background staffing solve plus event sync after an order holds it
 * for 3–10 s — can find its pooled connection gone. wrangler retries a dropped GET/HEAD itself; any other
 * method FAILS with its own text/plain 500 ("Error: Network connection lost." + a miniflare stack). The app
 * never answers text/plain, so that is not something the product said. Production has no such hop.
 * Measured: 16 dropped order POSTs in the f13b192 gate on 11/12 (0 on 11/10–11/11), and a scratch server on
 * the gate's backend state dropped 3 of 6 POSTs sent 300 ms after an order whose background solve was running.
 *
 * Importing this file wraps the global fetch for requests to the suite's own API (process.env.API, else
 * http://127.0.0.1:8788 — the same default every suite uses). For POST/PATCH/PUT/DELETE it sends the request
 * exactly as before and, ONLY when the reply is the dev proxy's own drop, decides whether the write landed:
 *
 *   1. The database files did not change between just before the send and after the server answered a health
 *      check: nothing at all was committed, so the write cannot have landed.            -> sent once more
 *   2. Something was committed (a background job, or this write). For endpoints whose effect can be read back
 *      exactly, the read-back decides:
 *        POST /api/operator/orders with a source key  the (source_type, source_key) row in raw_order_sources
 *        POST /api/operator/assign {order_id}         that order's row (assign always moves its revision)
 *        PATCH /api/operator/orders/:id                that order's row (an edit always moves its revision)
 *        POST /api/operator/availability              that driver's row for that date
 *        POST /api/operator/trucks {driver_id}        that driver's truck rows (a save always stamps them)
 *        POST /api/operator/drivers (a new driver)     the number of drivers with that display_name
 *      unchanged / absent                                                                  -> sent once more
 *   3. Anything else (no read-back, a read-back that moved, a read-back that failed)    -> the drop is returned
 *      as it is, and the suite's own assertions decide, exactly as before this file existed.
 *
 * It never resends twice, never touches a reply the app made, never touches GET/HEAD (wrangler retries those),
 * and never touches requests to any other server (suites that start their own servers on other ports).
 * Every resend prints one line, and the gate still records the drop from the server log (release-gate.mjs
 * withDevProxyDrops), so a resend is visible evidence, never a silent pass. Product code is unchanged. */
import { statSync, readdirSync, existsSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

const WRITES = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
const D1_DIR = join(process.cwd(), '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');

/** The dev proxy's own failure as fetch sees it. Never an app reply: the app answers JSON. */
export function isDevProxyDropReply(status, contentType, body) {
  return status === 500 && /text\/plain/i.test(contentType || '') &&
    /^Error: Network connection lost\./.test(body || '') && /miniflare/.test(body || '');
}

function apiOrigin() {
  try {
    const u = new URL((process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, ''));
    return { host: u.hostname === 'localhost' ? '127.0.0.1' : u.hostname, port: u.port || (u.protocol === 'https:' ? '443' : '80') };
  } catch { return null; }
}
function isOwnApi(url) {
  const a = apiOrigin();
  if (!a) return false;
  try {
    const u = new URL(url);
    const host = u.hostname === 'localhost' ? '127.0.0.1' : u.hostname;
    return host === a.host && (u.port || '80') === a.port;
  } catch { return false; }
}

function dbFile() {
  try {
    if (!existsSync(D1_DIR)) return null;
    const f = readdirSync(D1_DIR).find((n) => n.endsWith('.sqlite') && !/metadata/.test(n));
    return f ? join(D1_DIR, f) : null;
  } catch { return null; }
}
/** Every committed write changes the database file or its WAL. Reads change neither. */
export function writeFingerprint(file = dbFile()) {
  if (!file) return null;
  const one = (p) => { try { const s = statSync(p, { bigint: true }); return s.size + ':' + s.mtimeNs; } catch { return 'none'; } };
  return one(file) + '|' + one(file + '-wal');
}

let sqliteMod = null;
async function readOne(sql, params) {
  const file = dbFile();
  if (!file) throw new Error('no local database');
  if (!sqliteMod) sqliteMod = await import('node:sqlite');
  const db = new sqliteMod.DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 10000');
    const row = db.prepare(sql).get(...params);
    return row === undefined ? null : JSON.stringify(row);
  } finally { db.close(); }
}

/** The exact read-back for a write, when there is one: { before(), landed(before) }. */
export function readBackFor(method, path, body) {
  const b = body && typeof body === 'object' ? body : {};
  /* A source row is imported once (idx_raw_source_key); re-sending a key that is already on file is the app's own
     no-op (SOURCE_ALREADY_IMPORTED), so "unchanged" is safe either way. The key and type are worked out exactly as
     importRawOrder (functions/_lib/orders.mjs) works them out, so the read-back looks at the row the server writes. */
  const sourceKey = b.source_key ? String(b.source_key).trim() : (b.submission_id ? 'sub:' + String(b.submission_id).trim() : null);
  if (method === 'POST' && path === '/api/operator/orders' && sourceKey) {
    const q = [`SELECT id, canonical_order_id FROM raw_order_sources WHERE source_type = ? AND source_key = ?`,
      [String(b.source_type || 'MANUAL').toUpperCase().trim(), sourceKey]];
    return { what: 'source row ' + sourceKey, before: async () => readOne(...q), landed: async (was) => (await readOne(...q)) !== was };
  }
  const orderRow = (id) => [`SELECT * FROM orders WHERE id = ?`, [id]];
  if (method === 'POST' && path === '/api/operator/assign' && b.order_id) {
    const q = orderRow(String(b.order_id));
    return { what: 'order ' + b.order_id, before: async () => readOne(...q), landed: async (was) => (await readOne(...q)) !== was };
  }
  const m = path.match(/^\/api\/operator\/orders\/(ord_[A-Za-z0-9]+)$/);
  if (method === 'PATCH' && m) {
    const q = orderRow(m[1]);
    return { what: 'order ' + m[1], before: async () => readOne(...q), landed: async (was) => (await readOne(...q)) !== was };
  }
  if (method === 'POST' && path === '/api/operator/availability' && b.driver_id && b.date) {
    const q = [`SELECT * FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`, [String(b.driver_id), String(b.date)]];
    return { what: 'availability ' + b.driver_id + ' ' + b.date, before: async () => readOne(...q), landed: async (was) => (await readOne(...q)) !== was };
  }
  /* A truck save inserts or updates that driver's truck and always stamps updated_at (functions/_lib/trucks.mjs). */
  if (method === 'POST' && path === '/api/operator/trucks' && b.driver_id) {
    const q = [`SELECT json_group_array(json_object('id', id, 'updated_at', updated_at)) AS t
                  FROM (SELECT id, updated_at FROM trucks WHERE driver_id = ? ORDER BY id)`, [String(b.driver_id)]];
    return { what: 'trucks of ' + b.driver_id, before: async () => readOne(...q), landed: async (was) => (await readOne(...q)) !== was };
  }
  if (method === 'POST' && path === '/api/operator/drivers' && b.display_name && !b.driver_id && !b.id) {
    const q = [`SELECT COUNT(*) AS n FROM drivers WHERE display_name = ?`, [String(b.display_name)]];
    return { what: 'driver ' + b.display_name, before: async () => readOne(...q), landed: async (was) => (await readOne(...q)) !== was };
  }
  return null;
}

/* The server is answering again (its isolate is free), so a request it had really started has finished. */
async function settled(fetchImpl, base) {
  for (let i = 0; i < 20; i++) {
    try { const r = await fetchImpl(base + '/api/health'); await r.arrayBuffer().catch(() => null); if (r.status === 200) break; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  await new Promise((r) => setTimeout(r, 500));
}

/** Wrap a fetch. Exported for tests/harness/dev-write.test.mjs; the import below installs it once. */
/* Every decision is printed into the suite's output; HSF_DEV_WRITE_LOG also collects them across a whole run. */
function say(s) {
  console.log(s);
  if (process.env.HSF_DEV_WRITE_LOG) {
    try { appendFileSync(process.env.HSF_DEV_WRITE_LOG, new Date().toISOString() + ' ' + (process.argv[1] || '').replace(/^.*\/tests\//, 'tests/') + s + '\n'); } catch { /* evidence only */ }
  }
}
export function withDroppedWriteResend(fetchImpl, { log = say, settle = settled } = {}) {
  const wrapped = async function fetch(input, init) {
    const method = String((init && init.method) || (input && typeof input === 'object' && input.method) || 'GET').toUpperCase();
    const url = typeof input === 'string' ? input : (input instanceof URL ? input.href : null);
    if (!WRITES.has(method) || !url || !isOwnApi(url) || (init && init.body !== undefined && typeof init.body !== 'string')) {
      return fetchImpl(input, init);
    }
    const u = new URL(url);
    const path = u.pathname;
    let body = null; try { body = init && init.body ? JSON.parse(init.body) : null; } catch { body = null; }
    const rb = readBackFor(method, path, body);
    let was; let rbOk = !!rb;
    if (rb) { try { was = await rb.before(); } catch { rbOk = false; } }
    const fp0 = writeFingerprint();            // after our own read, so only the server's commits can move it

    const res = await fetchImpl(input, init);
    if (res.status !== 500 || !/text\/plain/i.test(res.headers.get('content-type') || '')) return res;
    const text = await res.clone().text().catch(() => '');
    if (!isDevProxyDropReply(res.status, res.headers.get('content-type'), text)) return res;

    await settle(fetchImpl, u.origin);
    const fp1 = writeFingerprint();
    let reason = null;
    if (fp0 !== null && fp0 === fp1) reason = 'nothing was committed while it was in flight';
    else if (rbOk) {
      try { if (!(await rb.landed(was))) reason = rb.what + ' is unchanged'; } catch { reason = null; }
    }
    if (!reason) {
      log('   (dev proxy dropped ' + method + ' ' + path + '; it may have landed, so it is NOT sent again)');
      return res;
    }
    log('   (dev proxy dropped ' + method + ' ' + path + ' and it did not land — ' + reason + ': sent once more)');
    return fetchImpl(input, init);
  };
  wrapped.__hsfDroppedWriteResend = true;
  return wrapped;
}

if (typeof globalThis.fetch === 'function' && !globalThis.fetch.__hsfDroppedWriteResend) {
  globalThis.fetch = withDroppedWriteResend(globalThis.fetch.bind(globalThis));
}
