/* POST /api/operator/plan/what-if — a read-only plan of a changed day (no-idle-1, owner 2026-11-07).

     { date: 'YYYY-MM-DD', changes: [
         { kind: 'DRIVER_HOURS', driver_id, start?: 'HH:MM', end?: 'HH:MM', end_is_hard?: true },
         { kind: 'ADD_DRIVER', driver_id, start?, end?, end_is_hard? },  { kind: 'REMOVE_DRIVER', driver_id },
         { kind: 'MOVE_STOP', order_id, to_driver_id },  { kind: 'ADD_ORDER', order_id, to_driver_id? },
         { kind: 'REMOVE_ORDER', order_id } ] }

   Returns the day planned with those changes (new times, every driver's limit check, idle minutes and waits, who is left
   out and why) and the difference against the approved day (or today's plan before it is sent). WRITES NOTHING: no
   route, no availability, no pin, no plan artifact, no cache row (what-if.mjs readOnlyDb swallows every write and
   counts it). "Can Conrad start at 7:00?" is one call. Nothing is sent to anyone. */
import { handler, ok, badRequest, readJson, requireDb } from '../../../_lib/http.mjs';
import { requireOperator } from '../../../_lib/guard.mjs';
import { whatIf, MAX_WHAT_IF_CHANGES } from '../../../_lib/what-if.mjs';

export const onRequestPost = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const date = String(body.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('date=YYYY-MM-DD is required');
  const changes = Array.isArray(body.changes) ? body.changes : [];
  if (changes.length > MAX_WHAT_IF_CHANGES) return badRequest('At most ' + MAX_WHAT_IF_CHANGES + ' changes in one what-if');
  const out = await whatIf(db, context.env, date, changes);
  return ok(out);
});
