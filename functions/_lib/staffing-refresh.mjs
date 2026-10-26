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
 * change, the solve runs in the background after the response (`waitUntil`), one run at a time,
 * coalesced, so TODAY never waits on the optimizer and a burst of edits is one solve.
 *
 * Nothing here texts a driver, records an answer, or assigns anybody. Bray still sends outreach. */
import { sha256Hex } from './auth.mjs';
import { computeInputHash } from './day-commit.mjs';
import { staffingDecision, syncStaffingObligations } from './staffing-decision.mjs';
import { syncOutreachObligations } from './outreach.mjs';
import { dischargeMany } from './obligations.mjs';
import { businessToday, addDays } from './business-date.mjs';
import { nowIso } from './db.mjs';
import { testControlsEnabled } from './http.mjs';

export const REFRESH_VERSION = 'staffing-refresh-4';   // availability-truth-1: a yes is CAN_DRIVE and plans (2026-10-08). staffing-refresh-3 was DP1: never READY on a truck HSF cannot plan
export const HORIZON_DAYS = 21;
/* MEASURED (CR1, local dev): one staffing decision for a 3-order day took 50–75 ms and for an
   8-order day ~550 ms; TODAY with nothing changed ~55 ms; an availability change ~10 ms. A single
   solve is cheap and fits easily inside a background task's lifetime, so this runs in
   `waitUntil` rather than a Queue. What hurt was FREQUENCY: unthrottled, every request in a busy
   test round started another solve, and day-review went from ~20 s to ~127 s.

   So: one run at a time, claimed atomically, at most one run per COALESCE_SECONDS, one day per
   run (nearest first). A burst of edits becomes one solve; the change shows within seconds of the
   next TODAY load or mutation after the window. */
export const MAX_DAYS_PER_REFRESH = 1;
export const COALESCE_SECONDS = 20;

async function claimRun(db, seconds = COALESCE_SECONDS) {
  const now = new Date();
  const cutoff = new Date(now.getTime() - seconds * 1000).toISOString();
  const res = await db.prepare(
    `INSERT INTO operator_settings (key, value_json, updated_at, updated_by)
     VALUES ('staffing_refresh_last', '{"runs":1}', ?, 'SYSTEM:staffing-refresh')
     ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at,
       value_json = json_set(COALESCE(operator_settings.value_json, '{}'), '$.runs',
                             COALESCE(json_extract(operator_settings.value_json, '$.runs'), 0) + 1)
       WHERE operator_settings.updated_at < ?`
  ).bind(now.toISOString(), cutoff).run().catch(() => null);
  return !!(res && res.meta && res.meta.changes);
}

const key = (date) => 'staffing_fp:' + date;

async function lastAnswer(db, date) {
  const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`)
    .bind(key(date)).first().catch(() => null);
  try { return row ? JSON.parse(row.value_json) : null; } catch { return null; }
}
async function putAnswer(db, date, value) {
  await db.prepare(
    `INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, 'SYSTEM:staffing-refresh')
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at,
                                    updated_by = excluded.updated_by`
  ).bind(key(date), JSON.stringify(value), nowIso()).run();
}

/* FOR TODAY: which days' staffing answers are out of date right now. Hashes only — no solve —
   so TODAY can label a card STAFFING UPDATING instead of presenting a known-stale answer. */
export async function staffingFreshness(db, opts = {}) {
  const { stale } = await staleStaffingDays(db, opts);
  return new Set(stale.map((s) => s.date));
}

export async function staffingFingerprint(db, date) {
  /* Asked together (OCP1): the planner's hash and the three staffing-only reads are independent,
     and TODAY waits on this whenever a staffing card is on screen. */
  const [inputHash, { results: avail = [] }, { results: trucks = [] }, { results: today = [] }] =
    await Promise.all([
      computeInputHash(db, date),
      db.prepare(`SELECT * FROM driver_availability WHERE delivery_date = ? ORDER BY driver_id`)
        .bind(date).all().catch(() => ({ results: [] })),
      db.prepare(
        `SELECT id, working_capacity_je, capacity_concern, model_planning_je FROM trucks
          WHERE practice_session_id IS NULL ORDER BY id`).all().catch(() => ({ results: [] })),
      db.prepare(
        `SELECT truck_id, capacity_je FROM truck_day_capacity WHERE delivery_date = ? ORDER BY truck_id`)
        .bind(date).all().catch(() => ({ results: [] }))
    ]);
  const parts = [REFRESH_VERSION, inputHash];
  for (const a of avail) {
    const { updated_at, created_at, ...rest } = a;   // when it was saved is not what it says
    parts.push('a:' + JSON.stringify(rest));
  }
  for (const t of trucks) parts.push('t:' + JSON.stringify(t));
  for (const d of today) parts.push('d:' + JSON.stringify(d));
  return sha256Hex(parts.join('\n'));
}

/* Days whose staffing answer matters now. */
export async function staffingDays(db, { today = businessToday(), horizon = HORIZON_DAYS, include = [] } = {}) {
  const until = addDays(today, horizon);
  const [{ results: withOrders = [] }, { results: carded = [] }] = await Promise.all([db.prepare(
    `SELECT DISTINCT COALESCE(planned_date, requested_date) AS d FROM orders
      WHERE order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
        AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION' AND practice_session_id IS NULL
        AND archived_at IS NULL
        AND COALESCE(planned_date, requested_date) >= ? AND COALESCE(planned_date, requested_date) <= ?`)
    .bind(today, until).all().catch(() => ({ results: [] })),
  db.prepare(
    `SELECT entity_id AS d FROM operator_obligations
      WHERE type = 'DAY_STAFFING' AND completed_at IS NULL`).all().catch(() => ({ results: [] }))]);
  const days = new Set();
  for (const r of withOrders) if (/^\d{4}-\d{2}-\d{2}$/.test(String(r.d || ''))) days.add(r.d);
  /* A day somebody opened, however far out (DO1): Bray staffing a day next month gets an answer. */
  for (const d of include || []) if (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && d >= today) days.add(d);
  const past = [];
  for (const r of carded) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.d || ''))) continue;
    if (r.d < today) past.push(r.d); else days.add(r.d);
  }
  return { days: [...days].sort(), past };
}

/* What changed since the last answer. Cheap: hashes only, no solve. */
export async function staleStaffingDays(db, opts = {}) {
  const { days, past } = await staffingDays(db, { ...opts, include: [...(opts.include || []), ...(opts.force || [])] });
  /* A day a reader found DISAGREEING with its stored answer (the preflight's plan left different
     deliveries over) is worked out again even though its inputs did not change (ST1). */
  const forced = new Set(opts.force || []);
  /* Every day at once (OCP1); the list keeps its date order. */
  const seen = await Promise.all(days.map((date) =>
    Promise.all([staffingFingerprint(db, date), lastAnswer(db, date)])));
  const stale = [];
  days.forEach((date, i) => {
    const [fp, last] = seen[i];
    /* An answer kept before DO1 has a fingerprint but no decision: outreach cannot read it, so it
       is worked out again once even though nothing changed. */
    if (!last || !last.decision || last.fingerprint !== fp || forced.has(date)) {
      stale.push({ date, fingerprint: fp, computed_at: (last && last.computed_at) || null,
        failed_at: (last && last.failed_at) || null, forced: forced.has(date) });
    }
  });
  return { stale, past };
}

/* Recompute the stale days (nearest first, bounded) and close cards for days that have passed. */
export async function refreshStaffing(db, env, { today = businessToday(), max = MAX_DAYS_PER_REFRESH,
  only = null, throttle = true, include = [], force = [], coalesce = COALESCE_SECONDS } = {}) {
  const out = { refreshed: [], closed_past: 0, remaining: 0, throttled: false };
  if (throttle && !(await claimRun(db, coalesce))) { out.throttled = true; return out; }
  const { stale, past } = await staleStaffingDays(db, { today, include, force });
  if (past.length) {
    out.closed_past = past.length;
    await dischargeMany(db, past.map((d) => ({ type: 'DAY_STAFFING', entityType: 'delivery_day',
      entityId: d, evidence: 'DAY_PASSED' }))).catch(() => null);
  }
  /* NO DAY IS STARVED (production 2026-10-22: "TRUCK NEEDED FOR REED, Sun 10/25" stayed after Reed's truck was ready).
     One day was worked out per run, nearest first, so a nearer day that was always stale (its solve failing, or its inputs
     moving) took every run and Sunday's answer was never recomputed. Now: nearest first still (Friday night needs the
     nearest day fast), except that a day whose last attempt FAILED goes after the others; a failure moves on to the next day
     in the same run; and every run also works out ONE more day, the stale day answered longest ago (never answered first),
     so no day waits forever behind nearer ones. A forced day (a reader found it disagreeing) still goes first. */
  const failedLast = (x) => !!(x.failed_at && (!x.computed_at || x.failed_at > x.computed_at));
  const pool = stale.filter((x) => !only || x.date === only);
  const nearest = pool.slice().sort((a, b) =>
    ((b.forced ? 1 : 0) - (a.forced ? 1 : 0)) ||
    ((failedLast(a) ? 1 : 0) - (failedLast(b) ? 1 : 0)) ||
    a.date.localeCompare(b.date));
  const oldest = pool.filter((x) => !failedLast(x)).sort((a, b) =>
    String(a.computed_at || '').localeCompare(String(b.computed_at || '')) || a.date.localeCompare(b.date))[0] || null;
  const todo = nearest;
  const solve = async (s) => {
    const prev = await lastAnswer(db, s.date);
    let decision = null;
    try {
      /* Test controls only (absent in production): prove a failed solve keeps the last answer. */
      if (testControlsEnabled(env)) {
        const f = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = 'staffing_refresh_fail_next'`)
          .first().catch(() => null);
        if (f) {
          await db.prepare(`DELETE FROM operator_settings WHERE key = 'staffing_refresh_fail_next'`).run();
          throw new Error('TEST: staffing solve failed on purpose');
        }
      }
      decision = await staffingDecision(db, env, s.date);
      await syncStaffingObligations(db, decision);
    } catch (e) {
      /* A FAILED SOLVE NEVER ERASES THE LAST GOOD ANSWER. The card stays as it was; the record
         keeps the old fingerprint, so the day still reads as out of date (STAFFING UPDATING)
         and the next run tries again. */
      await putAnswer(db, s.date, { ...(prev || {}), failed_at: nowIso(),
        failure: String((e && e.message) || e).slice(0, 200) });
      out.failed = (out.failed || []).concat([s.date]);
      return false;
    }
    /* The answer itself is kept (DO1): outreach reads who to ask and each person's shift from here
       and never runs the optimizer while Bray waits. */
    await storeAnswer(db, s.date, s.fingerprint, decision);
    /* Bray's outreach cards follow the new answer at once (DO1). A failure here never costs the
       staffing answer itself. */
    await syncOutreachObligations(db, s.date, { today }).catch(() => null);
    out.refreshed.push({ date: s.date, state: decision.state });
    return true;
  };
  const tried = new Set();
  let attempts = 0;
  for (const s of nearest) {
    if (out.refreshed.length >= max || attempts >= max + 2) break;
    attempts += 1; tried.add(s.date);
    await solve(s);
  }
  /* The fairness slot. */
  if (oldest && !tried.has(oldest.date)) await solve(oldest);
  out.remaining = Math.max(0, todo.length - out.refreshed.length);
  return out;
}

/* KEEP AN ANSWER THAT WAS JUST WORKED OUT, whoever worked it out (the background refresh, or the
   details screen solving on demand), against the inputs it was worked out from. */
export async function storeAnswer(db, date, fingerprint, decision) {
  await putAnswer(db, date, { fingerprint: fingerprint || await staffingFingerprint(db, date), state: decision.state,
    tight: !!(decision.tightness && decision.tightness.tight), computed_at: nowIso(),
    decision: storedDecision(decision) });
}

/* THE PARTS OF A STAFFING DECISION OUTREACH READS, and nothing about the comparison Bray's details
   screen re-derives on demand. */
export function storedDecision(d) {
  if (!d) return null;
  const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o ? o[k] : null]));
  return {
    date: d.date, state: d.state, confirmed: d.confirmed, required_more: d.required_more,
    optimal_more: d.optimal_more, saves_cents: d.saves_cents || null, words: d.words,
    mode: d.mode || null, adds: d.adds || [], replaces: d.replaces || [], swap: d.swap || null, kept: d.kept || [],
    decision_needed: d.decision_needed || null,
    keep_replace: d.keep_replace || [], base_search_miss: !!d.base_search_miss, hours_flags: d.hours_flags || [],
    uncovered: d.uncovered || [],
    /* How the answer was searched for, and what it cost (ST1): reportable per refresh. */
    evidence: d.evidence || null, budget: d.budget || null, solves: d.solves || null,
    ask: d.ask || [], bench: d.bench || [], best_added: d.best_added || [], fewest_added: d.fewest_added || [],
    crew_truck_needed: d.crew_truck_needed || [],
    best_work: d.best_work || {}, fewest_work: d.fewest_work || {}, crew_work: d.crew_work || {},
    tightness: d.tightness ? pick(d.tightness, ['tight', 'tightest', 'says']) : null,
    resilience: d.resilience && d.resilience.recommended ? { ceiling_pct: d.resilience.ceiling_pct,
      recommended: d.resilience.recommended } : null,
    base: d.base || null,
    /* The cheap floor under the solve (day-feasibility.mjs): what is short, or READY TO PLAN. */
    feasibility: d.feasibility || null,
    /* Hours, not heads (money-texts-1): the words read it, so it is stored with them. */
    coverage: d.coverage || null
  };
}

/* The last worked-out answer for a day, and whether it is still current. */
export async function storedStaffing(db, date) {
  const [last, fp] = await Promise.all([lastAnswer(db, date), staffingFingerprint(db, date).catch(() => null)]);
  if (!last || !last.decision) return { decision: null, fresh: false, computed_at: last ? last.computed_at || null : null };
  return { decision: last.decision, fresh: !!fp && last.fingerprint === fp, computed_at: last.computed_at || null,
    failed_at: last.failed_at || null };
}

/* Fire-and-forget from a request: never blocks the response, never throws into it. */
export function refreshStaffingInBackground(context, db, opts = {}) {
  const job = refreshStaffing(db, context.env, opts).catch(() => null);
  if (context && typeof context.waitUntil === 'function') context.waitUntil(job);
  return job;
}
