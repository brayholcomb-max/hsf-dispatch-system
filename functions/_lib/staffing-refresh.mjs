/* THE STAFFING ANSWER KEEPS ITSELF CURRENT (CR1, 2026-09-21).
 *
 * THE DEFECT. P3's engine (`staffing-decision.mjs`) answers "how many drivers, and who to ask",
 * and keeps the one DAY_STAFFING card true as a side effect — but only when somebody called
 * `/api/operator/staffing-decision` by hand. Nothing in the app did. The one card on TODAY was a
 * snapshot from P3's own verification, and an order or a "no" from a driver changed nothing.
 *
 * THE RULE. For every upcoming delivery day with real orders — and every day that still carries a
 * staffing card, so a shortage that resolved is closed — the answer is recomputed WHEN WHAT IT
 * DEPENDS ON CHANGED, and only then:
 *
 *   fingerprint = the planner's own input hash (orders, availability, drivers, trucks)
 *               + everything else the staffing answer reads (hard ends, soft windows, the working
 *                 capacity P2R learns, today's truck truth)
 *               + REFRESH_VERSION (a change to these rules re-derives every day once)
 *
 * The last fingerprint and answer live in `operator_settings` under `staffing_fp:<date>` — no new
 * table. A TODAY load with nothing changed reads a few rows and solves nothing. When something did
 * change, the solve runs in the background after the response (`waitUntil`), bounded per request,
 * so TODAY never waits on the optimizer.
 *
 * Nothing here texts a driver, records an answer, or assigns anybody. Bray still sends outreach. */
import { sha256Hex } from './auth.mjs';
import { computeInputHash } from './day-commit.mjs';
import { staffingDecision, syncStaffingObligations } from './staffing-decision.mjs';
import { dischargeMany } from './obligations.mjs';
import { businessToday, addDays } from './business-date.mjs';
import { nowIso } from './db.mjs';

export const REFRESH_VERSION = 'staffing-refresh-1';
export const HORIZON_DAYS = 21;
/* Each day can mean up to six solves; two days per request keeps a background refresh well
   inside the Worker's CPU budget. The next load picks up whatever is left. */
export const MAX_DAYS_PER_REFRESH = 1;
/* AT MOST ONE REFRESH RUN A MINUTE, CLAIMED ATOMICALLY. A solve is several optimizer runs; two
   TODAY loads a second apart must not both start one, and a busy morning of edits must not keep
   the Worker solving. The answer can trail a change by about a minute — the next load after that
   brings it current. (Measured in CR1: unthrottled, a test round's background solves slowed every
   other request enough to time pages out.) */
export const MIN_SECONDS_BETWEEN_RUNS = 60;

async function claimRun(db, seconds = MIN_SECONDS_BETWEEN_RUNS) {
  const now = new Date();
  const cutoff = new Date(now.getTime() - seconds * 1000).toISOString();
  const res = await db.prepare(
    `INSERT INTO operator_settings (key, value_json, updated_at, updated_by)
     VALUES ('staffing_refresh_last', '{}', ?, 'SYSTEM:staffing-refresh')
     ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at
       WHERE operator_settings.updated_at < ?`
  ).bind(now.toISOString(), cutoff).run().catch(() => null);
  return !!(res && res.meta && res.meta.changes);
}

const key = (date) => 'staffing_fp:' + date;

export async function staffingFingerprint(db, date) {
  const parts = [REFRESH_VERSION, await computeInputHash(db, date)];
  const { results: avail = [] } = await db.prepare(
    `SELECT * FROM driver_availability WHERE delivery_date = ? ORDER BY driver_id`).bind(date).all()
    .catch(() => ({ results: [] }));
  for (const a of avail) {
    const { updated_at, created_at, ...rest } = a;   // when it was saved is not what it says
    parts.push('a:' + JSON.stringify(rest));
  }
  const { results: trucks = [] } = await db.prepare(
    `SELECT id, working_capacity_je, capacity_concern, model_planning_je FROM trucks
      WHERE practice_session_id IS NULL ORDER BY id`).all().catch(() => ({ results: [] }));
  for (const t of trucks) parts.push('t:' + JSON.stringify(t));
  const { results: today = [] } = await db.prepare(
    `SELECT truck_id, capacity_je FROM truck_day_capacity WHERE delivery_date = ? ORDER BY truck_id`)
    .bind(date).all().catch(() => ({ results: [] }));
  for (const d of today) parts.push('d:' + JSON.stringify(d));
  return sha256Hex(parts.join('\n'));
}

/* Days whose staffing answer matters now. */
export async function staffingDays(db, { today = businessToday(), horizon = HORIZON_DAYS } = {}) {
  const until = addDays(today, horizon);
  const { results: withOrders = [] } = await db.prepare(
    `SELECT DISTINCT COALESCE(planned_date, requested_date) AS d FROM orders
      WHERE order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
        AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION' AND practice_session_id IS NULL
        AND archived_at IS NULL
        AND COALESCE(planned_date, requested_date) >= ? AND COALESCE(planned_date, requested_date) <= ?`)
    .bind(today, until).all().catch(() => ({ results: [] }));
  const { results: carded = [] } = await db.prepare(
    `SELECT entity_id AS d FROM operator_obligations
      WHERE type = 'DAY_STAFFING' AND completed_at IS NULL`).all().catch(() => ({ results: [] }));
  const days = new Set();
  for (const r of withOrders) if (/^\d{4}-\d{2}-\d{2}$/.test(String(r.d || ''))) days.add(r.d);
  const past = [];
  for (const r of carded) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.d || ''))) continue;
    if (r.d < today) past.push(r.d); else days.add(r.d);
  }
  return { days: [...days].sort(), past };
}

/* What changed since the last answer. Cheap: hashes only, no solve. */
export async function staleStaffingDays(db, opts = {}) {
  const { days, past } = await staffingDays(db, opts);
  const stale = [];
  for (const date of days) {
    const fp = await staffingFingerprint(db, date);
    const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`)
      .bind(key(date)).first().catch(() => null);
    let last = null;
    try { last = row ? JSON.parse(row.value_json) : null; } catch { last = null; }
    if (!last || last.fingerprint !== fp) stale.push({ date, fingerprint: fp });
  }
  return { stale, past };
}

/* Recompute the stale days (nearest first, bounded) and close cards for days that have passed. */
export async function refreshStaffing(db, env, { today = businessToday(), max = MAX_DAYS_PER_REFRESH,
  only = null, throttle = true } = {}) {
  const out = { refreshed: [], closed_past: 0, remaining: 0, throttled: false };
  if (throttle && !(await claimRun(db))) { out.throttled = true; return out; }
  const { stale, past } = await staleStaffingDays(db, { today });
  if (past.length) {
    out.closed_past = past.length;
    await dischargeMany(db, past.map((d) => ({ type: 'DAY_STAFFING', entityType: 'delivery_day',
      entityId: d, evidence: 'DAY_PASSED' }))).catch(() => null);
  }
  const todo = stale.filter((s) => !only || s.date === only);
  for (const s of todo.slice(0, max)) {
    const decision = await staffingDecision(db, env, s.date);
    await syncStaffingObligations(db, decision);
    await db.prepare(
      `INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, 'SYSTEM:staffing-refresh')
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at,
                                      updated_by = excluded.updated_by`
    ).bind(key(s.date), JSON.stringify({ fingerprint: s.fingerprint, state: decision.state,
      tight: !!(decision.tightness && decision.tightness.tight), computed_at: nowIso() }), nowIso()).run();
    out.refreshed.push({ date: s.date, state: decision.state });
  }
  out.remaining = Math.max(0, todo.length - out.refreshed.length);
  return out;
}

/* Fire-and-forget from a request: never blocks the response, never throws into it. */
export function refreshStaffingInBackground(context, db, opts = {}) {
  const job = refreshStaffing(db, context.env, opts).catch(() => null);
  if (context && typeof context.waitUntil === 'function') context.waitUntil(job);
  return job;
}
