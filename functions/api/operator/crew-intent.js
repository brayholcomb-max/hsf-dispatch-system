/* /api/operator/crew-intent — THE OWNER'S CREW FOR A DAY (SAT-CREW, 2026-09-29).
 *
 * The planner used to treat the fewest drivers it needed as the most it would use: three drivers said
 * YES, the cheapest plan needed two, and the third got no work. This records what the owner wants the
 * day planned with, and every planner reads it (see _lib/crew-intent.mjs).
 *
 *   GET  ?date=YYYY-MM-DD   -> { intent, committed: [{ driver_id, name }] }
 *   POST { date, mode: 'DEFAULT' | 'USE_ALL', include?: [driver_id], exclude?: [driver_id],
 *          owner_out_by?: 'HH:MM' | null, all_done_by?: 'HH:MM' | null }
 *        -> { intent }   (mode DEFAULT with nothing else set clears it: back to the cheapest plan)
 *
 * NOTHING HERE SENDS ANYTHING. It changes the plan the owner is looking at. On a day already sent, the
 * change is worked out as a repair that WAITS for REVIEW REPAIR (trigger CREW_CHANGED); no route moves
 * until he sends it. A driver with deliveries pinned to him cannot be left out.
 */
import { handler, ok, badRequest, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { audit } from '../../_lib/db.mjs';
import { readCrewIntent, validateIntent, writeCrewIntent, normalizeIntent } from '../../_lib/crew-intent.mjs';
import { repairInBackground } from '../../_lib/route-repair-auto.mjs';
import { refreshStaffingInBackground } from '../../_lib/staffing-refresh.mjs';
import { DRIVES_SQL } from '../../_lib/roles.mjs';
import { requestReplan } from '../../_lib/send-outcome.mjs';
import { testNowMs } from '../../_lib/send-check.mjs';
import { businessMinutes } from '../../_lib/business-date.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/* THE SAME RULE THE PLANNER USES (operator-p0-operability-1): they said YES, and they drive. This
   left the role out, so a splitter who said YES was "committed" here and absent from the plan's crew. */
async function committedFor(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT a.driver_id, d.display_name AS name FROM driver_availability a JOIN drivers d ON d.id = a.driver_id
      WHERE a.delivery_date = ? AND a.response = 'YES' AND d.active = 1 AND d.practice_session_id IS NULL
        AND ${DRIVES_SQL}
      ORDER BY d.display_name`).bind(date).all().catch(() => ({ results: [] }));
  return results;
}

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const date = new URL(context.request.url).searchParams.get('date');
  if (!DATE_RE.test(String(date || ''))) return badRequest('date=YYYY-MM-DD is required');
  return ok({ date, intent: await readCrewIntent(db, date), committed: await committedFor(db, date) });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  const date = String((body && body.date) || '');
  if (!DATE_RE.test(date)) return badRequest('date=YYYY-MM-DD is required');
  const mode = String((body && body.mode) || 'DEFAULT').toUpperCase();
  if (!['DEFAULT', 'USE_ALL'].includes(mode)) return badRequest('mode must be DEFAULT or USE_ALL');

  /* PLAN FROM NOW (Q3 S6): 'NOW' is the server's clock in Georgia, ten minutes on, to the next five
     minutes — time to load. Decided here so a phone's clock never sets a route's start. */
  if (body && String(body.starts_from || '').toUpperCase() === 'NOW') {
    const m = businessMinutes(testNowMs(context));
    const at = Math.min(23 * 60 + 55, Math.ceil(((m === null ? 0 : m) + 10) / 5) * 5);
    body.starts_from = String(Math.floor(at / 60)).padStart(2, '0') + ':' + String(at % 60).padStart(2, '0');
  }
  const before = await readCrewIntent(db, date);
  const check = await validateIntent(db, date, { ...body, mode });
  if (!check.ok) {
    return fail(409, 'CREW_REFUSED', check.problems.map((p) => p.what).join(' '), { problems: check.problems });
  }
  const after = await writeCrewIntent(db, date, check.intent, (actor && actor.identity) || 'operator');
  await audit(db, { actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator', action: 'CREW_INTENT_SET',
    entityType: 'delivery_date', entityId: date, before: normalizeIntent(before), after: normalizeIntent(after) }).catch(() => null);
  /* SAVE & RE-PLAN VISIBLY REPLANS (Q3 S5): the next plan read answers this request with
     "Replanned at 9:41 AM · plan N" or "No change to the plan", and keeps that answer. */
  const replan = await requestReplan(db, date, { by: (actor && actor.identity) || 'operator',
    what: body && body.starts_from ? 'PLAN_FROM_NOW' : 'SAVE_AND_REPLAN' });
  /* A sent day: the change waits for REVIEW REPAIR. An unsent day: the next plan read already has it. */
  await repairInBackground(context, date, 'CREW_CHANGED');
  refreshStaffingInBackground(context, db);
  return ok({ date, intent: after, replan_requested_at: replan ? replan.requested_at : null });
});
