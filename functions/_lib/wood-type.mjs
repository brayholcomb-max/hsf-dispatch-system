/* WHICH WOOD AN ORDER IS (wood-type-1, owner 2026-10-24 9 AM).
 *
 * HSF sells two kinds of firewood now. "Mexican wood" has bigger pieces: a Junior is 160 of them
 * (standards rev 7, owner 2026-11-01; 180 under rev 6) where a normal Junior is 210, the Sophomore 60 where normal is 70, the Freshman 20 either way, and
 * the prices are the same. The counts live in the standards (standards.mjs, pricing.js
 * packagesForWood); this file answers the other half: WHICH wood a given order is.
 *
 * Production, the morning it started: most of the day's orders were Mexican wood, and the only lever
 * was a standards revision, so rev 2 (190 / 63 / 20) priced every custom order as Mexican — the
 * normal ones too — and counted every custom order as pieces / 190 of a truck.
 *
 * THE ANSWER, most specific first:
 *
 *   1. the order's own wood        orders.wood_type, set on the order sheet ("this one is normal")
 *   2. the day's wood              operator_settings `wood_type:<date>` — "Mexican is going out Sat"
 *   3. the business default        operator_settings `wood_type_default`
 *   4. SECONDARY (MEXICAN)         price-calc-1, owner 2026-11-08; it was NORMAL
 *
 * An order with no wood of its own FOLLOWS ITS DAY: moving it to another day, or changing what is
 * going out that day, changes its wood, which is what the owner means by "today's wood". Approval
 * stamps the answer on the stop (route_stops.wood_type), and from then on the stop's wood is what
 * the driver sees; on a CUSTOM stop he may change it at the door before counting (Mexican wood /
 * Normal wood), and the count is priced with the wood he chose, on the phone and on the server.
 *
 * Stored like the crew intent (crew-intent.mjs): one operator_settings row per day, no migration for
 * the settings themselves. The per-day value is read into the planner's input hash, so changing it
 * makes an open plan stale; an order's own wood is a column with its own 0111 trigger.
 */
import { nowIso, audit } from './db.mjs';
import { normalizeWoodType, WOOD_TYPES, WOOD_LABELS, DEFAULT_WOOD_TYPE } from './standards.mjs';

export { normalizeWoodType, WOOD_TYPES, WOOD_LABELS };
/* price-calc-1 (owner Bray 2026-11-08: "It should always be secondary"; 11-13 again): with no wood on the order, the
   day or the business default, the answer is SECONDARY. It was NORMAL, and production has never saved a business
   default, so every order without its own wood (36 of 38 open on 11/13) priced and counted as normal wood. */
export const FALLBACK_WOOD = DEFAULT_WOOD_TYPE;
export const DEFAULT_KEY = 'wood_type_default';
export const dayKey = (date) => 'wood_type:' + date;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseValue(json) {
  try { return normalizeWoodType(JSON.parse(json)); } catch { return normalizeWoodType(json); }
}

/* Every wood setting, in one read: the default and every day that has one. The table holds one
   row per delivery day that was ever set, which is tens of rows, not thousands. */
export async function readWoodSettings(db) {
  const { results = [] } = await db.prepare(
    `SELECT key, value_json, updated_at, updated_by FROM operator_settings
      WHERE key = ? OR key LIKE 'wood_type:%'`
  ).bind(DEFAULT_KEY).all().catch(() => ({ results: [] }));
  let def = null, defMeta = null;
  const days = new Map();
  for (const r of results) {
    const v = parseValue(r.value_json);
    if (!v) continue;
    if (r.key === DEFAULT_KEY) { def = v; defMeta = { updated_at: r.updated_at || null, updated_by: r.updated_by || null }; }
    else days.set(String(r.key).slice('wood_type:'.length), v);
  }
  return { default: def, defaultMeta: defMeta, days };
}

/* The effective date of an order row, on the planner's own expression. */
function orderDate(o) {
  if (!o) return null;
  return o.planned_date || o.requested_date || o.delivery_date || o.route_date || null;
}

/* A resolver over one read of the settings, for code that walks many orders. */
export function woodResolver(settings) {
  const s = settings || { default: null, days: new Map() };
  const dayWood = (date) => (date && s.days.get(String(date))) || s.default || FALLBACK_WOOD;
  const sourceOf = (o) => {
    if (normalizeWoodType(o && o.wood_type)) return 'ORDER';
    const d = orderDate(o);
    if (d && s.days.get(String(d))) return 'DAY';
    if (s.default) return 'DEFAULT';
    return 'FALLBACK';
  };
  return {
    settings: s,
    defaultWood: s.default || FALLBACK_WOOD,
    dayWood,
    /* The day's wood, with where it came from: DAY | DEFAULT | FALLBACK. */
    dayInfo: (date) => {
      const set = date ? s.days.get(String(date)) : null;
      return { date: date || null, wood_type: dayWood(date), source: set ? 'DAY' : (s.default ? 'DEFAULT' : 'FALLBACK') };
    },
    of: (o) => normalizeWoodType(o && o.wood_type) || dayWood(orderDate(o)),
    sourceOf,
    /* What a screen says: { wood_type, label, source } — source ORDER means somebody set this order. */
    describe: (o) => {
      const w = normalizeWoodType(o && o.wood_type) || dayWood(orderDate(o));
      return { wood_type: w, label: WOOD_LABELS[w], source: sourceOf(o) };
    }
  };
}

export async function woodContext(db) {
  return woodResolver(await readWoodSettings(db));
}

/* The wood of a stop: what approval stamped (or the driver chose at the door); a stop approved
   before 0111 has none and was priced on a one-list revision, where the wood changes nothing. */
export function stopWoodOf(stopRow, snapshot) {
  return normalizeWoodType(stopRow && stopRow.wood_type) ||
    normalizeWoodType(snapshot && snapshot.wood_type) || null;
}

/* ---------- writers (Operator only) ---------- */

async function writeSetting(db, key, value, actor) {
  const at = nowIso();
  if (value === null) {
    await db.prepare(`DELETE FROM operator_settings WHERE key = ?`).bind(key).run();
  } else {
    await db.prepare(
      `INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at,
         updated_by = excluded.updated_by`).bind(key, JSON.stringify(value), at, actor || null).run();
  }
  return at;
}

/* The wood going out on one day. `null` clears it: the day follows the business default again. */
export async function setDayWood(db, date, woodType, actor) {
  if (!DATE_RE.test(String(date || ''))) return { ok: false, error: 'A day looks like 2026-10-24.' };
  const clear = woodType === null || woodType === '' || String(woodType).toUpperCase() === 'DEFAULT';
  const w = clear ? null : normalizeWoodType(woodType);
  if (!clear && !w) return { ok: false, error: 'Wood is NORMAL or MEXICAN.' };
  const before = (await readWoodSettings(db)).days.get(date) || null;
  await writeSetting(db, dayKey(date), w, actor);
  await audit(db, { actorType: 'OPERATOR', actorId: actor || 'operator', action: 'DAY_WOOD_SET',
    entityType: 'delivery_day', entityId: date, before: { wood_type: before }, after: { wood_type: w } });
  return { ok: true, ...(woodResolver(await readWoodSettings(db)).dayInfo(date)) };
}

export async function setDefaultWood(db, woodType, actor) {
  const w = normalizeWoodType(woodType);
  if (!w) return { ok: false, error: 'Wood is NORMAL or MEXICAN.' };
  const before = (await readWoodSettings(db)).default;
  await writeSetting(db, DEFAULT_KEY, w, actor);
  await audit(db, { actorType: 'OPERATOR', actorId: actor || 'operator', action: 'WOOD_DEFAULT_SET',
    entityType: 'operator_settings', entityId: DEFAULT_KEY, before: { wood_type: before }, after: { wood_type: w } });
  return { ok: true, default_wood_type: w };
}

/* The input-hash line for one day: present only when a wood setting exists, so a database that has
   never set one hashes exactly as it always did. */
export function hashPartForDay(resolver, date) {
  const s = resolver.settings;
  if (!s.default && !s.days.size) return null;
  return 'wood:' + resolver.dayWood(date);
}
