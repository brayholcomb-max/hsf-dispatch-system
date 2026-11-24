/* WHICH WOOD IS ON THE TRUCK, SAID AT THE BARN (wood-at-barn-1, owner 2026-10-24 9:40 PM).
 *
 * "When these guys get wood, they're going to need a feature (if they're delivering a Junior) to say if
 * it's Mexican wood or normal wood that they have. This needs to be perfect. I'm not going to be able to
 * tell you that."
 *
 * So the wood a load goes out as is the DRIVER's answer, once per load, at the barn:
 *
 *   - the phone sends WOOD_LOADED { wood_type } the moment he taps MEXICAN WOOD or NORMAL WOOD (queued
 *     offline like every load event), and LOAD_CONFIRMED carries the same answer;
 *   - the LATEST wood statement for a load (by the phone's own time) is the load's wood, and it is
 *     written onto every still-pending stop on that load: route_stops.wood_type, wood_source = BARN.
 *     A custom stop whose wood he said at the door (DOOR) keeps that;
 *   - package PRICES never change with the wood (same $295); piece TARGETS do (a Mexican Junior is 160 on
 *     rev 7, 180 on rev 6; a normal one 210), so a COUNT load's target is worked out again in the wood he loaded and kept on
 *     the WOOD_LOADED row (barn_event_json), for the barn-count learning;
 *   - an older phone (4.26.5) never sends a wood: every stop keeps the wood approval stamped.
 *
 * The stacking count every package stop already sends at COMPLETE carries the stop's wood (the load's answer, or
 * the door's), so woodPiecesSummary() can say what a Mexican Junior really is and the standards can follow. */

import { normalizeWoodType, getStandardsByRev, getActiveStandards, forWood, packagesFor, WOOD_LABELS }
  from './standards.mjs';
import { piecesFor } from './physical-load.mjs';
import { seniorDeliveryOf } from './senior-delivery.mjs';
import { countTargetPieces } from './optimizer/vendor/optimizer/count.ts';

export const WOOD_EVENTS = ['WOOD_LOADED', 'LOAD_CONFIRMED'];

const safeJson = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

/* The load's wood as the driver last said it, or null when he never did (an older phone, or not yet). */
export async function latestLoadWood(db, routeId, loadIndex) {
  const row = await db.prepare(
    `SELECT wood_type, COALESCE(client_created_at, created_at) AS at FROM route_load_events
      WHERE route_id = ? AND load_index = ? AND wood_type IS NOT NULL
        AND event IN ('WOOD_LOADED', 'LOAD_CONFIRMED')
      ORDER BY COALESCE(client_created_at, created_at) DESC, rowid DESC LIMIT 1`
  ).bind(routeId, loadIndex).first().catch(() => null);
  const w = row ? normalizeWoodType(row.wood_type) : null;
  return w ? { wood_type: w, at: row.at } : null;
}

/* Every load's wood on these routes, latest statement per load: Map(routeId -> [{ load_index, wood_type, label, at }]). */
export async function loadWoodsByRoute(db, routeIds) {
  const out = new Map();
  const ids = (routeIds || []).filter(Boolean);
  if (!ids.length) return out;
  const { results = [] } = await db.prepare(
    `SELECT route_id, load_index, wood_type, COALESCE(client_created_at, created_at) AS at FROM route_load_events
      WHERE route_id IN (${ids.map(() => '?').join(',')}) AND wood_type IS NOT NULL
        AND event IN ('WOOD_LOADED', 'LOAD_CONFIRMED')
      ORDER BY COALESCE(client_created_at, created_at), rowid`
  ).bind(...ids).all().catch(() => ({ results: [] }));
  const last = new Map();
  for (const r of results) {
    const w = normalizeWoodType(r.wood_type);
    if (w) last.set(r.route_id + '|' + r.load_index, { route_id: r.route_id, load_index: Number(r.load_index), wood_type: w, at: r.at });
  }
  for (const v of last.values()) {
    if (!out.has(v.route_id)) out.set(v.route_id, []);
    out.get(v.route_id).push({ load_index: v.load_index, wood_type: v.wood_type, label: WOOD_LABELS[v.wood_type], at: v.at });
  }
  for (const list of out.values()) list.sort((a, b) => a.load_index - b.load_index);
  return out;
}

/* The pending stops of one load, with what the count target is worked out from. */
async function loadStops(db, routeId, loadIndex) {
  const { results = [] } = await db.prepare(
    `SELECT s.id, s.order_id, s.status, s.standards_rev, s.wood_type, s.wood_source, s.operational_snapshot_json,
            o.package, o.custom_pieces, o.fill_mode,
            o.pricing_treatment, o.canonical_key, o.amount_override_cents, o.amount_override_reason
       FROM route_stops s JOIN orders o ON o.id = s.order_id
      WHERE s.route_id = ? AND s.load_index = ? AND s.status != 'CANCELED'`
  ).bind(routeId, loadIndex).all().catch(() => ({ results: [] }));
  return results;
}

/* A COUNT load's target in the wood he loaded: ceil(pieces x 1.05) over the load's stops, each in that wood
   (a custom stop's pieces are its own). Null for a NO COUNT load, a fill-my-space load, or unknown pieces. */
export async function countTargetInWood(db, route, loadIndex, wood) {
  const events = safeJson(route && route.barn_events_json, null);
  const be = Array.isArray(events) ? events.find((e) => Number(e.load_index) === Number(loadIndex)) : null;
  if (!be || be.count !== 'COUNT') return null;
  const stops = await loadStops(db, route.id, loadIndex);
  if (!stops.length) return null;
  const stdByRev = new Map();
  let total = 0;
  for (const s of stops) {
    const snap = safeJson(s.operational_snapshot_json, {}) || {};
    if (String(s.fill_mode || snap.fill_mode || '').toUpperCase() === 'FILL_SPACE') return null;
    const rev = s.standards_rev == null ? 'active' : Number(s.standards_rev);
    if (!stdByRev.has(rev)) {
      stdByRev.set(rev, await (rev === 'active' ? getActiveStandards(db) : getStandardsByRev(db, rev)).catch(() => null));
    }
    const std = stdByRev.get(rev);
    if (!std) return null;
    const lines = Array.isArray(snap.items) && snap.items.length ? snap.items : null;
    const pieces = piecesFor({ items: lines, package: s.package, custom_pieces: s.custom_pieces,
      senior_delivery: seniorDeliveryOf(s, lines) }, forWood(std, wood));
    if (pieces === null || pieces === undefined) return null;
    total += Number(pieces) || 0;
  }
  return total > 0 ? countTargetPieces(total) : null;
}

/* Write the load's latest wood onto its still-pending stops (a wood said at the door stays). */
export async function applyLoadWood(db, routeId, loadIndex) {
  const latest = await latestLoadWood(db, routeId, loadIndex);
  if (!latest) return { applied: false, stops: 0 };
  const res = await db.prepare(
    `UPDATE route_stops SET wood_type = ?, wood_source = 'BARN', wood_said_at = ?
      WHERE route_id = ? AND load_index = ? AND status = 'PENDING'
        AND (wood_source IS NULL OR wood_source = 'BARN')`
  ).bind(latest.wood_type, latest.at, routeId, loadIndex).run().catch(() => null);
  return { applied: true, wood_type: latest.wood_type, stops: Number((res && res.meta && res.meta.changes) || 0) };
}

/* WHAT A PACKAGE REALLY TAKES, BY WOOD (owner 2026-10-24 10 PM: drivers stop stacking when it matches the photo).
   The phone already sends the stacking count on every package stop (COMPLETE "pieces", counted from 0) and, since
   wood-type-1, the wood that stop was in. This averages it per Junior / Sophomore / Freshman by wood, so the
   standards can be set from real stacks. Only a stop of ONE package line counts (a Senior or a mixed order
   cannot say which piece went where); custom and FILL MY SPACE stops are left out, and so are practice routes.
   A stop's latest COMPLETE wins. Wood: the one the phone sent, else the stop's, else NORMAL. */
export const READOUT_PACKAGES = ['JUNIOR', 'SOPHOMORE', 'FRESHMAN'];
export function stackedUnit(snapshot, orderPackage, pieces) {
  const n = Number(pieces);
  if (!Number.isFinite(n) || n <= 0 || n > 5000) return null;
  if (String((snapshot && snapshot.fill_mode) || '').toUpperCase() === 'FILL_SPACE') return null;
  const lines = Array.isArray(snapshot && snapshot.items) && snapshot.items.length ? snapshot.items
    : [{ package: orderPackage, quantity: 1 }];
  if (lines.length !== 1) return null;
  const pkg = String(lines[0].package || '').toUpperCase();
  if (!READOUT_PACKAGES.includes(pkg)) return null;
  const qty = Math.max(1, Number(lines[0].quantity) || 1);
  return { package: pkg, quantity: qty, pieces: n, per_unit: Math.round((n / qty) * 10) / 10 };
}

/* WHAT COUNTS IN THE READOUT (ops-fixes-1, owner 2026-10-26: it said "Normal Junior 220.6"). Two things were in it that
   are not a stack of that wood:
     - a stop nobody said the wood for. The phone falls back to the wood the plan was stamped with, so an untagged
       secondary-wood stop read as Normal. A stop's wood counts only when the driver SAID it: at the barn for his load
       (a wood on WOOD_LOADED / LOAD_CONFIRMED) or at the door (route_stops.wood_source). The rest are their own row,
       "Wood not recorded".
     - a typo (2100, 840, 74, 60 for a Junior). A count outside OUTLIER_LOW..OUTLIER_HIGH of the standard for that wood is
       left out of the average and counted as dropped. "Wood not recorded" is judged against the widest band of the
       woods, since it could be either. */
export const OUTLIER_LOW = 0.5;
export const OUTLIER_HIGH = 1.5;
export const UNRECORDED_WOOD = 'UNRECORDED';

export async function woodPiecesSummary(db) {
  const { results = [] } = await db.prepare(
    `SELECT e.route_stop_id, e.event_payload_json, s.wood_type, s.wood_source, s.operational_snapshot_json, o.package, o.fill_mode,
            o.pricing_treatment, o.canonical_key, o.amount_override_cents, o.amount_override_reason,
            (SELECT le.wood_type FROM route_load_events le
              WHERE le.route_id = s.route_id AND le.load_index = COALESCE(s.load_index, 1) AND le.wood_type IS NOT NULL
                AND le.event IN ('WOOD_LOADED', 'LOAD_CONFIRMED')
              ORDER BY COALESCE(le.client_created_at, le.created_at) DESC, le.rowid DESC LIMIT 1) AS load_wood
       FROM completion_events e
       JOIN route_stops s ON s.id = e.route_stop_id
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
      WHERE e.event_type = 'COMPLETE' AND s.status = 'COMPLETE'
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION' AND r.practice_session_id IS NULL
        AND UPPER(COALESCE(o.package, '')) != 'CUSTOM'
        AND UPPER(COALESCE(o.fill_mode, '')) != 'FILL_SPACE'
      ORDER BY COALESCE(e.client_created_at, e.server_received_at), e.rowid`
  ).all().catch(() => ({ results: [] }));
  const byStop = new Map();
  for (const r of results) {
    const p = safeJson(r.event_payload_json, {}) || {};
    /* A Senior delivery is 165 from the Senior pile (loading-clarity-1), not a Junior stack: never in the readout. */
    if (seniorDeliveryOf(r, (safeJson(r.operational_snapshot_json, {}) || {}).items || null)) continue;
    const u = stackedUnit(safeJson(r.operational_snapshot_json, {}) || {}, r.package, p.pieces);
    if (!u) continue;
    /* Said at the door wins (wood_source DOOR keeps the stop's wood); else his barn answer for the load; else not said. */
    const said = r.wood_source ? (normalizeWoodType(r.wood_type) || normalizeWoodType(p.wood_type))
      : normalizeWoodType(r.load_wood);
    byStop.set(r.route_stop_id, { ...u, wood_type: said || UNRECORDED_WOOD });
  }
  const std = await getActiveStandards(db).catch(() => null);
  const countOf = (wood, pkg) => { const pk = std ? packagesFor(std, wood) : null; return pk && pk[pkg] ? Number(pk[pkg].count) : null; };
  const band = (wood, pkg) => {
    const counts = (wood === UNRECORDED_WOOD ? ['MEXICAN', 'NORMAL'] : [wood]).map((w) => countOf(w, pkg)).filter((c) => c > 0);
    return counts.length ? { low: Math.min(...counts) * OUTLIER_LOW, high: Math.max(...counts) * OUTLIER_HIGH } : null;
  };
  const groups = new Map();
  for (const u of byStop.values()) {
    const k = u.wood_type + '|' + u.package;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(u.per_unit);
  }
  const rows = [];
  let dropped = 0, kept = 0, unrecorded = 0;
  for (const wood of ['MEXICAN', 'NORMAL', UNRECORDED_WOOD]) {
    for (const pkg of READOUT_PACKAGES) {
      const all = groups.get(wood + '|' + pkg) || [];
      const b = band(wood, pkg);
      const v = b ? all.filter((x) => x >= b.low && x <= b.high) : all;
      const out = all.length - v.length;
      dropped += out; kept += v.length;
      if (wood === UNRECORDED_WOOD) unrecorded += all.length;
      /* "Wood not recorded" rows appear only when there is something in them. */
      if (wood === UNRECORDED_WOOD && !all.length) continue;
      rows.push({ wood_type: wood, wood_label: wood === UNRECORDED_WOOD ? 'Wood not recorded' : WOOD_LABELS[wood], package: pkg, stops: v.length,
        average: v.length ? Math.round((v.reduce((a, c) => a + c, 0) / v.length) * 10) / 10 : null,
        min: v.length ? Math.min(...v) : null, max: v.length ? Math.max(...v) : null,
        dropped: out, band: b ? { low: Math.round(b.low), high: Math.round(b.high) } : null,
        standard: wood === UNRECORDED_WOOD ? null : countOf(wood, pkg) });
    }
  }
  return { rows, recorded: kept, dropped, wood_not_recorded: unrecorded,
    basis: 'The stacking count on every delivered Junior, Sophomore and Freshman (the driver stops when it matches the ' +
      'photo), per package, by the wood the driver said for that stop (at the barn or the door). A stop nobody said the ' +
      'wood for is on its own row. A count under half or over one and a half times the standard is left out as a typo' +
      (dropped ? ' (' + dropped + ' left out)' : '') + '. Custom, FILL MY SPACE, mixed and practice stops are left out. ' +
      'The standard is what HSF plans and counts with today.' };
}
