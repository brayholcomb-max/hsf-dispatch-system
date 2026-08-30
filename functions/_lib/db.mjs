/* Ids, timestamps, and the audit trail. */

/* Type-prefixed ids: a stray id in a log says what it is. */
export function newId(prefix) {
  const uuid = (globalThis.crypto && crypto.randomUUID)
    ? crypto.randomUUID()
    : String(Date.now()) + Math.random().toString(16).slice(2);
  return prefix + '_' + uuid.replace(/-/g, '').slice(0, 20);
}

export function nowIso() { return new Date().toISOString(); }

/* Today in the business's local sense is deliberately NOT computed here:
   route_date always arrives from the operator UI, so a server in UTC can
   never shift a Saturday route to Friday. */

/* The same audit row as `audit()`, returned as a STATEMENT so it can ride
   inside a caller's transactional batch instead of landing (or not landing)
   in a separate call after it. An audit row that can be orphaned from the
   change it describes is testimony, not evidence. */
export function auditStatement(db, {
  actorType, actorId = null, action, entityType, entityId = null,
  before = null, after = null
}) {
  return db.prepare(
    `INSERT INTO audit_log
       (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    newId('aud'), actorType, actorId, action, entityType, entityId,
    before === null ? null : JSON.stringify(before),
    after === null ? null : JSON.stringify(after),
    nowIso()
  );
}

export async function audit(db, {
  actorType, actorId = null, action, entityType, entityId = null,
  before = null, after = null
}) {
  await db.prepare(
    `INSERT INTO audit_log
       (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    newId('aud'), actorType, actorId, action, entityType, entityId,
    before === null ? null : JSON.stringify(before),
    after === null ? null : JSON.stringify(after),
    nowIso()
  ).run();
}

/* Money helpers. Cents in the database, dollar strings at the edges, matching
   pricing.js — no floats are ever stored. */
export function centsFromDollarString(s) {
  if (s === null || s === undefined || s === '') return null;
  const cleaned = String(s).replace(/[^0-9.\-]/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  if (!isFinite(n)) return null;
  return Math.round(n * 100);
}

export function dollarStringFromCents(cents) {
  if (cents === null || cents === undefined) return '';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  return sign + Math.floor(abs / 100) + '.' + String(abs % 100).padStart(2, '0');
}

/* ---------------------------------------------------------------------------
   READING BY A LIST OF IDS, WITHOUT A CLIFF

   D1 caps bound parameters well below SQLite's own limit. `WHERE id IN (?,?,…)`
   with one placeholder per id therefore works fine for a normal Saturday and
   fails outright on a big one — the failure mode being that the day cannot be
   approved at all, discovered on the day it matters.

   Several call sites already sliced by hand at 80; several did not, and there
   was nothing to make the difference visible. This is that one place. The chunk
   is 80 rather than something nearer the cap so a query carrying a few other
   bound values still has room.

     const rows = await selectIn(db, (q) =>
       `SELECT * FROM orders WHERE id IN (${q}) ORDER BY id`, ids);

   Rows come back in chunk order, so any ordering that matters across the whole
   set must be applied by the caller after the call, not by the SQL.
--------------------------------------------------------------------------- */
export const ID_CHUNK = 80;

export async function selectIn(db, makeSql, ids, extraBindings = []) {
  const list = [...new Set((ids || []).filter((x) => x !== null && x !== undefined))];
  if (!list.length) return [];
  const out = [];
  for (let i = 0; i < list.length; i += ID_CHUNK) {
    const slice = list.slice(i, i + ID_CHUNK);
    const q = slice.map(() => '?').join(',');
    const { results = [] } = await db.prepare(makeSql(q))
      .bind(...extraBindings, ...slice).all();
    for (const r of results) out.push(r);
  }
  return out;
}
