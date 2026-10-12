/* POST /api/operator/task-action { task_id, action, preset?|until?, note? }
 *
 * SNOOZE, RESOLVE and DON'T ASK AGAIN on the canonical attention items (operator_obligations and
 * problems), the same three on every card and sheet (notify-deeplink-1, owner addendum 2026-10-11).
 * The rules are in _lib/task-actions.mjs. After a close, the "What changed" feed is brought up to
 * date at once so TODAY, the feed and the tap target of the alert (its "already handled" line) agree. */
import { handler, ok, badRequest, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { applyTaskAction } from '../../_lib/task-actions.mjs';
import { syncOperatorEvents } from '../../_lib/operator-events.mjs';

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null || typeof body !== 'object') return badRequest('Body is not valid JSON');
  const r = await applyTaskAction(db, actor, body);
  if (!r.ok) return badRequest(r.says || 'That did not work.', { code: r.code });
  if (r.closed || r.already) {
    await syncOperatorEvents(db, context.env, { throttle: false, push: false }).catch(() => null);
  }
  return ok(r);
});
