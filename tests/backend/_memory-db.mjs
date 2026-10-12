/* A REAL SCHEMA IN MEMORY.
 *
 * Every migration applied to a fresh node:sqlite database, wrapped in the shape D1 gives a
 * Worker: `prepare().bind().all() / .first() / .run()` and `batch()`. So a suite can exercise the
 * real modules against the real tables — triggers, CHECK constraints, NOT NULLs and all — without
 * a server, a network or a wrangler process.
 *
 * It is not a D1 emulator. It is enough D1 for the functions in `_lib` to run unchanged.
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function freshDb() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  const files = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sql = readFileSync(join(ROOT, 'migrations', f), 'utf8');
    try { raw.exec(sql); }
    catch (e) { throw new Error('migration ' + f + ': ' + e.message); }
  }
  return { raw, db: d1(raw) };
}

/* D1's prepare/bind/all/first/run/batch over a synchronous sqlite handle. */
export function d1Over(raw) { return d1(raw); }
function d1(raw) {
  const make = (sql, args = []) => ({
    bind: (...a) => make(sql, a),
    all: async () => ({ results: run(raw, sql, args).rows, success: true }),
    first: async (col) => {
      const r = run(raw, sql, args).rows[0] || null;
      return col === undefined ? r : (r ? r[col] : null);
    },
    run: async () => { const r = run(raw, sql, args); return { success: true, meta: { changes: r.changes } }; },
    /* batch() needs the prepared statement itself back. */
    __sql: sql, __args: args
  });
  return {
    prepare: (sql) => make(sql),
    batch: async (stmts) => {
      raw.exec('BEGIN');
      try {
        /* Like D1: a SELECT in a batch returns its rows (OCP1 batches reads). */
        const out = stmts.map((s) => { const r = run(raw, s.__sql, s.__args);
          return { success: true, results: r.rows, meta: { changes: r.changes } }; });
        raw.exec('COMMIT');
        return out;
      } catch (e) { raw.exec('ROLLBACK'); throw e; }
    },
    exec: async (sql) => { raw.exec(sql); return { count: 1 }; }
  };
}

function run(raw, sql, args) {
  const st = raw.prepare(sql);
  const bound = args.map((v) => (v === undefined ? null : (typeof v === 'boolean' ? (v ? 1 : 0) : v)));
  if (/^\s*(SELECT|WITH|PRAGMA)/i.test(sql)) return { rows: st.all(...bound), changes: 0 };
  const r = st.run(...bound);
  return { rows: [], changes: Number(r.changes || 0) };
}

/* INSERT that fills in the NOT NULL columns a test does not care about, so a fixture says only
   what it means. Without it every fixture carries twenty irrelevant fields. */
export function ins(raw, table, row) {
  const cols = raw.prepare(`SELECT name, type, "notnull", dflt_value FROM pragma_table_info('${table}')`).all();
  const out = { ...row };
  for (const c of cols) {
    if (Object.prototype.hasOwnProperty.call(out, c.name)) continue;
    if (!c.notnull || c.dflt_value !== null) continue;
    out[c.name] = /INT|REAL|NUM/i.test(c.type) ? 0
      : (c.name.endsWith('_at') ? new Date().toISOString() : '');
  }
  const names = Object.keys(out);
  raw.prepare(`INSERT INTO ${table} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`)
    .run(...names.map((n) => (out[n] === undefined ? null : (typeof out[n] === 'boolean' ? (out[n] ? 1 : 0) : out[n]))));
  return out;
}
