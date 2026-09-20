/* S5 scratch: run the LIVE planner on a local copy of production with hypothetical YES drivers. Never committed. */
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync } from 'node:fs';
const [src, dst, ...adds] = process.argv.slice(2);
copyFileSync(src, dst);
const raw = new DatabaseSync(dst);
const run = (sql, args) => { const st = raw.prepare(sql); const b = args.map((v) => v === undefined ? null : (typeof v === 'boolean' ? (v ? 1 : 0) : v));
  if (/^\s*(SELECT|WITH|PRAGMA)/i.test(sql)) return { rows: st.all(...b), changes: 0 }; const r = st.run(...b); return { rows: [], changes: Number(r.changes || 0), lastRowId: r.lastInsertRowid }; };
const make = (sql, args = []) => ({ bind: (...a) => make(sql, a), all: async () => ({ results: run(sql, args).rows, success: true }),
  first: async (c) => { const r = run(sql, args).rows[0] || null; return c === undefined ? r : (r ? r[c] : null); },
  run: async () => { const r = run(sql, args); return { success: true, meta: { changes: r.changes } }; }, raw: async () => run(sql, args).rows.map((r) => Object.values(r)), __sql: sql, __args: args });
const DB = { prepare: (s) => make(s), batch: async (sts) => { raw.exec('BEGIN'); try { const o = sts.map((s) => ({ success: true, meta: { changes: run(s.__sql, s.__args).changes } })); raw.exec('COMMIT'); return o; } catch (e) { raw.exec('ROLLBACK'); throw e; } }, exec: async (s) => raw.exec(s) };
const DATE = '2026-09-19';
/* adds: driverShortId[:capacityJE] — a hypothetical YES; an optional capacity is a PROVISIONAL model estimate. */
for (const a of adds) {
  const [short, cap] = a.split(':');
  const d = raw.prepare(`SELECT id FROM drivers WHERE id LIKE ?`).get('drv_' + short + '%');
  if (!d) { console.error('no driver ' + short); process.exit(2); }
  raw.prepare(`DELETE FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`).run(d.id, DATE);
  raw.prepare(`INSERT INTO driver_availability (id, driver_id, delivery_date, response, created_at, updated_at) VALUES (?, ?, ?, 'YES', ?, ?)`)
    .run('av_s5_' + short, d.id, DATE, '2026-09-18T12:00:00Z', '2026-09-18T12:00:00Z');
  if (cap) raw.prepare(`UPDATE trucks SET capacity_evidence = 'MODEL_ESTIMATE', model_planning_je = ?, capacity_juniors = 0 WHERE driver_id = ? AND active = 1`).run(Number(cap), d.id);
}
globalThis.fetch = async () => { throw new Error('scenario: network disabled'); };
/* PINS=orderShort:driverShort,... — an ASSIGN decision, as route-pins would store it. */
for (const pr of (process.env.PINS || '').split(',').filter(Boolean)) {
  const [os, ds] = pr.split(':');
  const o = raw.prepare(`SELECT id FROM orders WHERE id LIKE ?`).get('ord_' + os + '%');
  const dd = raw.prepare(`SELECT id FROM drivers WHERE id LIKE ?`).get('drv_' + ds + '%');
  raw.prepare(`INSERT INTO route_order_pins (id, delivery_date, order_id, kind, reason, target_driver_id, seq_rank, created_by, created_at) VALUES (?, ?, ?, ?, 'SCENARIO', ?, NULL, 'scenario', '2026-09-18T22:00:00Z')`).run('pin_sc_' + os, DATE, o.id, process.env.PIN_KIND || 'ASSIGN', dd.id);
}
const env = { HSF_DB: DB, HSF_OPERATOR_TOKEN: 'T', HSF_MAPS_API_KEY: 'cache-only', HSF_MAPS_ENABLED: 'true' };
const mod = await import('../functions/api/operator/plan.js');
const res = await mod.onRequestGet({ request: new Request('http://x/api/operator/plan?date=' + DATE, { headers: { Authorization: 'Bearer T' } }), env, params: {} });
const d = await res.json();
const p = d.plan || {};
const o = p.objective || {};
const out = { status: res.status, basis: p.travel_basis, feasible: o.feasible, drivers_used: o.drivers_used, paid_hours: o.paid_hours, paid_minutes: Math.round(o.paid_minutes || 0),
  labor: '$' + ((o.labor_cents || 0) / 100).toFixed(2), loads: o.loads, reloads: o.reloads, violations: (p.violations || []).length,
  unassigned: (p.unassigned || []).map((u) => u.order_id.slice(4, 10)), mode: p.objective_mode,
  routes: (p.assignments || []).map((a) => ({ driver: a.driver_name, cap: a.capacity_juniors + ' ' + a.capacity_evidence, start: a.starts_at_barn, finish: a.finishes, paid_min: Math.round(a.paid_minutes), loads: a.loads, reloads: a.reloads,
    stops: (a.stops || []).map((s) => s.order_id.slice(4, 10) + '@' + s.planned_arrival + '+' + s.service_minutes + 'm[' + (s.time_commitment || '') + ']L' + s.load_index) })),
  missing: (p.missing_inputs || d.missing_inputs || []).map((m) => m.kind) };
console.log(JSON.stringify(out, null, 1));
