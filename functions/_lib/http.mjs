/* Tiny HTTP helpers shared by every Pages Function.
   Files under functions/_lib are never routed (leading underscore), so this
   module is import-only. */

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  /* This API is same-origin only. No CORS headers on purpose: a browser on
     another origin must not be able to read a driver's route. */
  'Cache-Control': 'no-store'
};

export function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders }
  });
}

export function ok(body = {}) { return json({ ok: true, ...body }); }

/* TEST CONTROLS ARE A DEPLOYMENT PROPERTY, NOT A CODE PATH.

   The race-boundary pause, the mid-batch failure injection, and the
   write-cost meter exist only when the environment carries
   HSF_TEST_CONTROLS=1 — which local dev gets from .dev.vars, a file wrangler
   never deploys. Production has no binding, no secret, and no route that can
   set it, so an authenticated Operator sending the headers there changes
   nothing. /api/health reports this flag so a deployed-config check can see
   the truth from outside. */
export function testControlsEnabled(env) {
  return String((env && env.HSF_TEST_CONTROLS) || '') === '1';
}

/* DO THE ABUSE LIMITS APPLY TO THIS REQUEST (security-1)? Always in production. In a local test world (test
   controls on) every suite reaches the server from one address with one user agent, so a limit keyed on those
   would count the whole run as one caller and lock it out; there a limit applies only to a request that asks
   for it with X-HSF-Test-Limits: ON, which is how the limits' own tests prove them. */
export function limitsApply(env, request) {
  if (!testControlsEnabled(env)) return true;
  return String((request && request.headers && request.headers.get('X-HSF-Test-Limits')) || '').trim().toUpperCase() === 'ON';
}

/* Write-cost metering (P1 G1, 5.0H.7): wraps a D1 binding so every statement's
   own meta.rows_read / meta.rows_written — D1's numbers, triggers and index
   effects included — accumulate into a module-level tally the test endpoint
   exposes. Only ever constructed when test controls are enabled. */
export const writeMeter = { rows_read: 0, rows_written: 0, statements: 0 };
export function meterReset() {
  writeMeter.rows_read = 0; writeMeter.rows_written = 0; writeMeter.statements = 0;
}
function meterAdd(meta) {
  if (!meta) return;
  writeMeter.rows_read += Number(meta.rows_read || 0);
  writeMeter.rows_written += Number(meta.rows_written || 0);
  writeMeter.statements += 1;
}
export function meteredD1(db) {
  const wrapStmt = (stmt) => new Proxy(stmt, {
    get(target, prop) {
      if (prop === 'bind') return (...args) => wrapStmt(target.bind(...args));
      if (prop === 'run' || prop === 'all') return async (...args) => {
        const res = await target[prop](...args);
        meterAdd(res && res.meta);
        return res;
      };
      if (prop === 'first') return async (...args) => {
        /* first() returns the row, not an envelope; count the statement only. */
        writeMeter.statements += 1;
        return target.first(...args);
      };
      const v = target[prop];
      return typeof v === 'function' ? v.bind(target) : v;
    }
  });
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') return (q) => wrapStmt(target.prepare(q));
      if (prop === 'batch') return async (stmts) => {
        const res = await target.batch(stmts);
        for (const r of res || []) meterAdd(r && r.meta);
        return res;
      };
      if (prop === '__d1') return target;
      const v = target[prop];
      return typeof v === 'function' ? v.bind(target) : v;
    }
  });
}

export function fail(status, code, message, extra = {}) {
  return json({ ok: false, error: { code, message, ...extra } }, status);
}

export const badRequest = (msg, extra) => fail(400, 'BAD_REQUEST', msg, extra);
export const unauthorized = (msg = 'Missing or invalid credentials') =>
  fail(401, 'UNAUTHORIZED', msg, {});
export const forbidden = (msg = 'Not allowed for this token') => fail(403, 'FORBIDDEN', msg, {});
export const notFound = (msg = 'Not found') => fail(404, 'NOT_FOUND', msg, {});
export const conflict = (msg, extra) => fail(409, 'CONFLICT', msg, extra);

/* Parse a JSON body without throwing on garbage input. */
export async function readJson(request) {
  try {
    const text = await request.text();
    if (!text) return {};
    return JSON.parse(text);
  } catch {
    return null;   // caller turns this into a 400
  }
}

/* Wrap a handler so an unexpected throw becomes a clean 500 instead of a
   Cloudflare error page, and so every handler gets the same shape. */
export function handler(fn) {
  return async (context) => {
    try {
      return await fn(context);
    } catch (err) {
      const msg = (err && err.message) ? err.message : String(err);
      return fail(500, 'SERVER_ERROR', msg);
    }
  };
}

/* D1 is bound as env.HSF_DB. A missing binding is a deployment mistake, not a
   user error — say so explicitly instead of failing with a null reference. */
export function requireDb(env) {
  if (!env || !env.HSF_DB) {
    throw new Error('D1 binding HSF_DB is not configured for this deployment');
  }
  /* Metered only where test controls exist — production hands back the raw
     binding with zero wrapping on the hot path. */
  return testControlsEnabled(env) ? meteredD1(env.HSF_DB) : env.HSF_DB;
}
