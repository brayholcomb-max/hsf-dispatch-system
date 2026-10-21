/* UNIVERSAL TASK ACTIONS: SNOOZE, RESOLVE, DON'T ASK AGAIN (notify-deeplink-1, owner addendum 2026-10-11).
 *
 * The canonical attention items are operator_obligations and problems (exceptions). A notification, a
 * feed row and a TODAY card are all doorways into those; this is the one place a person can say what
 * happens to one of them, the same three ways on every card and sheet. No new table: every fact below
 * is a column those tables already have, or one row of operator_settings.
 *
 *   SNOOZE          THIS occurrence comes back at a chosen time. Until then it is hidden from TODAY and from
 *                   NEXT (TODAY's obligations are read through snoozedTasks); nothing is closed, nothing is
 *                   lost, and when the time passes it is simply there again. Stored as the setting
 *                   `task_snooze:<task_id>`.
 *   RESOLVE         closes THIS occurrence and records who and when (completed_by / completed_at, or the
 *                   exception's resolved_by / resolved_at). It never fabricates evidence: the evidence
 *                   column says MANUAL_RESOLVE, which is exactly "a person said so". If HSF's own truth is
 *                   still unmet, a later derivation may raise a new occurrence; RESOLVE does not pretend
 *                   the world changed.
 *   DON'T ASK AGAIN closes THIS occurrence and stops it being raised again: the setting
 *                   `task_suppress:<type>|<entity_type>|<entity_id>` is consulted by raiseMany and
 *                   raiseStatement. The occurrence is one type on one entity (one order's fee, one day's
 *                   staffing, one driver-day): another entity of the same type, or the same entity under
 *                   another type, is untouched, and so is the category.
 *
 * A task is named by its card key: obl:<obligation id> or exc:<problem id>. Other TODAY cards (a promise
 * at risk, a late driver) have no record to close, so they can be snoozed and nothing else.
 *
 * NOTHING HERE SENDS ANYTHING. */
import { audit } from './db.mjs';
import { businessToday, addDays, businessInstant } from './business-date.mjs';

export const TASK_ACTIONS = ['SNOOZE', 'RESOLVE', 'DONT_ASK_AGAIN'];
export const SNOOZE_PRESETS = ['2H', 'TOMORROW', 'WEEK'];
export const SNOOZE_PREFIX = 'task_snooze:';
export const SUPPRESS_PREFIX = 'task_suppress:';
const MAX_SNOOZE_MS = 45 * 86400000;

export const suppressKey = (type, entityType, entityId) =>
  SUPPRESS_PREFIX + String(type) + '|' + String(entityType) + '|' + String(entityId);

export function parseTaskId(id) {
  const m = /^(obl|exc|stop|drop|late):([A-Za-z0-9_:\-.|]{1,160})$/.exec(String(id || ''));
  return m ? { kind: m[1], id: m[2], key: m[1] + ':' + m[2] } : null;
}

/* ------------------------------------------------------------------ snooze */

/* Every task whose snooze has not run out: Map(task key -> { until, by, at }). */
export async function snoozedTasks(db, now = Date.now()) {
  const { results = [] } = await db.prepare(`SELECT key, value_json FROM operator_settings WHERE key LIKE ?`)
    .bind(SNOOZE_PREFIX + '%').all().catch(() => ({ results: [] }));
  const out = new Map();
  for (const r of results) {
    let v = null; try { v = JSON.parse(r.value_json); } catch { v = null; }
    if (v && v.until && Date.parse(v.until) > now) out.set(String(r.key).slice(SNOOZE_PREFIX.length), v);
  }
  return out;
}
export const isSnoozed = (map, keys) => (keys || []).some((k) => map.has(k));

export function snoozeUntil({ preset = null, until = null }, now = Date.now()) {
  if (until) {
    const t = Date.parse(until);
    if (isFinite(t) && t > now && t - now <= MAX_SNOOZE_MS) return new Date(t).toISOString();
    return null;
  }
  const today = businessToday(now);
  if (preset === '2H') return new Date(now + 2 * 3600000).toISOString();
  if (preset === 'TOMORROW') return businessInstant(addDays(today, 1), '08:00');
  if (preset === 'WEEK') return businessInstant(addDays(today, 7), '08:00');
  return null;
}

/* ------------------------------------------------------------------ the three actions */

async function upsertSetting(db, key, value, by, at) {
  await db.prepare(
    `INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).bind(key, JSON.stringify(value), at, by).run();
}

/* Apply one action to one task. Returns { ok, action, task_id, ... } or { ok: false, code, says }.
   `actor` is the signed-in identity ('OPERATOR' = Lyle, 'BRAY', 'ADMIN'). */
export async function applyTaskAction(db, actor, input, { now = Date.now() } = {}) {
  const action = String((input && input.action) || '').toUpperCase();
  const task = parseTaskId(input && input.task_id);
  if (TASK_ACTIONS.indexOf(action) === -1) return { ok: false, code: 'BAD_ACTION', says: 'Choose SNOOZE, RESOLVE or DON’T ASK AGAIN.' };
  if (!task) return { ok: false, code: 'BAD_TASK', says: 'That is not a task HSF can act on.' };
  const by = (actor && actor.identity) || 'OPERATOR';
  const at = new Date(now).toISOString();
  const note = input && input.note ? String(input.note).slice(0, 300) : null;

  /* WHAT THE TASK IS, and whether somebody already closed it. */
  let obl = null, exc = null;
  if (task.kind === 'obl') {
    obl = await db.prepare(`SELECT id, type, entity_type, entity_id, completed_at, completed_by FROM operator_obligations WHERE id = ?`)
      .bind(task.id).first().catch(() => null);
    if (!obl) return { ok: false, code: 'NOT_FOUND', says: 'That task is not here any more.' };
    if (obl.completed_at) return { ok: true, already: true, action, task_id: task.key, says: 'Already handled.' };
  } else if (task.kind === 'exc') {
    exc = await db.prepare(`SELECT id, type, resolved FROM exceptions WHERE id = ?`).bind(task.id).first().catch(() => null);
    if (!exc) return { ok: false, code: 'NOT_FOUND', says: 'That problem is not here any more.' };
    if (Number(exc.resolved)) return { ok: true, already: true, action, task_id: task.key, says: 'Already handled.' };
  } else if (action !== 'SNOOZE') {
    return { ok: false, code: 'SNOOZE_ONLY', says: 'This one has nothing to close. It can be snoozed.' };
  }

  if (action === 'SNOOZE') {
    const until = snoozeUntil({ preset: input.preset, until: input.until }, now);
    if (!until) return { ok: false, code: 'BAD_TIME', says: 'Choose a time in the future (up to 45 days).' };
    await upsertSetting(db, SNOOZE_PREFIX + task.key, { until, by, at, note }, by, at);
    await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'TASK_SNOOZED', entityType: obl ? 'obligation' : (exc ? 'exception' : 'card'),
      entityId: task.id, after: { until, task_id: task.key } }).catch(() => null);
    return { ok: true, action, task_id: task.key, until, says: 'Snoozed. It comes back then.' };
  }

  /* RESOLVE / DON'T ASK AGAIN close the occurrence. The evidence column says a person did it. */
  const evidence = action === 'RESOLVE' ? 'MANUAL_RESOLVE' : 'MANUAL_DONT_ASK_AGAIN';
  if (obl) {
    const res = await db.prepare(
      `UPDATE operator_obligations SET completed_at = ?, completed_by = ?, evidence_ref = ? WHERE id = ? AND completed_at IS NULL`
    ).bind(at, by, evidence, obl.id).run();
    if (!(res.meta && res.meta.changes)) return { ok: true, already: true, action, task_id: task.key, says: 'Already handled.' };
    if (action === 'DONT_ASK_AGAIN') {
      await upsertSetting(db, suppressKey(obl.type, obl.entity_type, obl.entity_id),
        { by, at, obligation_id: obl.id, note }, by, at);
    }
  } else if (exc) {
    const res = await db.prepare(
      `UPDATE exceptions SET resolved = 1, resolved_at = ?, resolved_by = ?, resolution_note = ? WHERE id = ? AND resolved = 0`
    ).bind(at, by, action === 'DONT_ASK_AGAIN' ? 'DONT_ASK_AGAIN' + (note ? ': ' + note : '') : (note || 'MANUAL_RESOLVE'), exc.id).run();
    if (!(res.meta && res.meta.changes)) return { ok: true, already: true, action, task_id: task.key, says: 'Already handled.' };
    if (action === 'DONT_ASK_AGAIN') await upsertSetting(db, SUPPRESS_PREFIX + 'exception|' + exc.id, { by, at, note }, by, at);
  }
  /* A snooze on something now closed has nothing to wait for. */
  await db.prepare(`DELETE FROM operator_settings WHERE key = ?`).bind(SNOOZE_PREFIX + task.key).run().catch(() => null);
  await audit(db, { actorType: 'OPERATOR', actorId: by, action: action === 'RESOLVE' ? 'TASK_RESOLVED' : 'TASK_DONT_ASK_AGAIN',
    entityType: obl ? 'obligation' : 'exception', entityId: task.id, after: { task_id: task.key, evidence } }).catch(() => null);
  return { ok: true, action, task_id: task.key, closed: true, completed_by: by, completed_at: at,
    says: action === 'RESOLVE' ? 'Closed. It is marked done by ' + by + '.' : 'Closed. HSF will not raise this one again.' };
}

/* The suppression keys among these obligation specs, for the raisers. */
export async function suppressedKeys(db, specs) {
  const keys = [...new Set((specs || []).map((s) => suppressKey(s.type, s.entityType, s.entityId)))];
  const out = new Set();
  /* Every chunk asked at once (today-speed-2): 164 reviewer cards were five round trips one after another. */
  const parts = [];
  for (let i = 0; i < keys.length; i += 40) parts.push(keys.slice(i, i + 40));
  const answers = await Promise.all(parts.map((part) =>
    db.prepare(`SELECT key FROM operator_settings WHERE key IN (${part.map(() => '?').join(',')})`)
      .bind(...part).all().catch(() => ({ results: [] }))));
  for (const { results = [] } of answers) for (const r of results) out.add(r.key);
  return out;
}
