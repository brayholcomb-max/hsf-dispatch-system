/* /api/operator/events — WHAT IMPORTANTLY CHANGED (OCP1, 2026-09-22).
 *
 *   GET ?limit=60&days=14   newest meaningful events for the signed-in owner (ADMIN sees all);
 *                           still-active ones that need a person first. Read-only.
 *
 * TODAY is what to do; this is what changed. The rows are transitions of canonical records
 * (operator-events.mjs) and resolve themselves when the truth does. */
import { handler, ok } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { eventFeed, eventsInBackground } from '../../_lib/operator-events.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const url = new URL(context.request.url);
  const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 60));
  const days = Math.max(1, Math.min(60, Number(url.searchParams.get('days')) || 14));
  const events = await eventFeed(db, { identity: (actor && actor.identity) || null, limit, days });
  /* Looking is a reason to bring the record up to date — after the answer, never before it. */
  eventsInBackground(context, db);
  return ok({
    events,
    active_count: events.filter((e) => e.active && e.action_required).length,
    says: 'What changed, newest first. Items that still need you are at the top and clear ' +
      'themselves when they are done. Nothing here sends a message to anybody.'
  });
});
