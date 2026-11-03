/* /api/operator/messages — THE SHARED CUSTOMER-MESSAGE QUEUE (customer-messaging-1).
 *
 *   GET                       every customer message owed, one row each, for Bray and Lyle alike:
 *                             overdue first, then due today, then upcoming (see _lib/message-queue.mjs)
 *   GET ?view=history         what went out today and what was skipped (deferred: only on expand)
 *   GET ?type=REORDER         only the reorder rows (the evening reminder and TODAY's card land here)
 *   GET ?type=DAY_AFTER       only the day after (check-in, review request, thank-you), one item per delivery,
 *                             for the one-at-a-time sheet (day-after-1)
 *   GET ?view=followups       the same day-after items as TODAY's and NOW's top card: yesterday's (the newest
 *                             delivery day's) rows, then one "N older follow-ups" line (_lib/day-after-card.mjs,
 *                             followups-card-1). The same for Lyle and Bray.
 *   GET ?view=reorder-texts   Lyle's Reorder texts (reorder-easy-1): the reorder rows Lyle can send now, today's
 *                             batch then the rest, never a customer who ordered this season (_lib/message-queue.mjs
 *                             reorderRun). The same rows, words and edits as the queue; nothing is sent here.
 *   POST { key, action: 'EDIT', text, draft_version }   save the owner's own words for one message
 *   POST { key, action: 'KEEP', draft_version }         keep my edit after the facts changed
 *   POST { key, action: 'REBUILD' }                     drop my edit, use the rebuilt draft
 *
 * SENDING IS NOT HERE, on purpose. I SENT IT goes to the endpoint that has always recorded that kind
 * of message (messages-due for acknowledgments and day-before texts with their promised window,
 * comms for follow-ups, repeat-revenue for reorders), each with its own idempotency, so there is
 * one writer per fact. This endpoint only reads them back, together, and remembers edits.
 *
 * PERFORMANCE (spec 9). Every read is started at once and travels through `coalescingDb`, the way
 * TODAY does; `perf` reports the round trips so production can be measured from the response. */
import { quietOptions } from '../../_lib/quiet-hours.mjs';
import { handler, ok, badRequest, readJson, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { coalescingDb } from '../../_lib/d1-coalesce.mjs';
import { messageQueue, messageHistory, recordEdit, latestEdits, DAY_AFTER_TYPES, reorderRun, displayName, REORDER_TIMING } from '../../_lib/message-queue.mjs';
import { reorderView } from './repeat-revenue.js';
import { withoutEmDash } from '../../_lib/customer-name.mjs';
import { followUpsCard } from '../../_lib/day-after-card.mjs';

const asOfFor = (context, url) => {
  const a = url.searchParams.get('as_of');
  return a && testControlsEnabled(context.env) && /^\d{4}-\d{2}-\d{2}$/.test(a) ? a : null;
};

export const onRequestGet = handler(async (context) => {
  const startedMs = Date.now();
  const { denied, db: rawDb, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = coalescingDb(rawDb);
  const url = new URL(context.request.url);
  const asOf = asOfFor(context, url);
  const perf = () => ({ d1_round_trips: db.stats.trips, d1_statements: db.stats.statements,
    d1_batches: db.stats.batches, d1_batch_fallbacks: db.stats.fallbacks, server_ms: Date.now() - startedMs });

  if (url.searchParams.get('view') === 'history') {
    const h = await messageHistory(db, { today: asOf });
    return ok({ ...h, perf: perf() });
  }
  if (url.searchParams.get('view') === 'followups') {
    const card = await followUpsCard(db, actor, { today: asOf, ...quietOptions(context.env, context.request) });
    return ok({ ...card, perf: perf() });
  }
  if (url.searchParams.get('view') === 'reorder-texts') {
    let rrv = null;
    const rq = await messageQueue(db, actor, { today: asOf, ...quietOptions(context.env, context.request),
      reorders: async (today) => (rrv = await reorderView(db, actor, today, { withMetrics: false })) });
    /* Texted, no answer recorded yet: Lyle records "no" (or "yes") here so nobody texts them again this season. */
    const answers = ((rrv && rrv.waiting_list) || []).map((w) => ({ ...w, display_name: displayName(w.customer_name) }));
    return ok({ ...reorderRun(rq), answers, timing: REORDER_TIMING,
      sending: 'HSF sends nothing. Text them from your phone, then tap I sent it.', perf: perf() });
  }
  const type = String(url.searchParams.get('type') || '').toUpperCase();
  const dayAfterOnly = type === 'DAY_AFTER';
  const q = await messageQueue(db, actor, {
    today: asOf, dayAfterOnly, ...quietOptions(context.env, context.request),
    reorders: (today) => reorderView(db, actor, today, { withMetrics: false })
  });
  const items = type === 'REORDER' ? q.items.filter((i) => i.type === 'REORDER' || i.type === 'REORDER_FOLLOW_UP')
    : (dayAfterOnly ? q.items.filter((i) => DAY_AFTER_TYPES.has(i.type))
      /* senior-remaining-1: TODAY's Senior card lands on its rows. */
      : (type === 'SENIOR_REMAINING' ? q.items.filter((i) => i.type === 'SENIOR_REMAINING') : q.items));
  return ok({ ...q, items, filtered_to: type || null, generated_at: new Date().toISOString(),
    sending: 'HSF sends nothing. Copy or TEXT, send it from your phone, then tap I SENT IT.',
    perf: perf() });
});

export const onRequestPost = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (!body) return badRequest('Body is not valid JSON');
  const key = String(body.key || '').trim();
  const action = String(body.action || '').toUpperCase();
  if (!/^[A-Z_]+:[A-Za-z0-9_:\-.]+$/.test(key)) return badRequest('key is required');
  if (!['EDIT', 'KEEP', 'REBUILD'].includes(action)) return badRequest('action must be EDIT, KEEP or REBUILD');
  const by = (actor && actor.identity) || 'OPERATOR';

  /* The current draft version is read from the queue itself, never trusted from the phone: an edit
     is always recorded against the facts as they are on the server. */
  const q = await messageQueue(coalescingDb(db), actor, {
    reorders: (today) => reorderView(coalescingDb(db), actor, today, { withMetrics: false })
  });
  const it = q.items.find((i) => i.key === key) || (q.reorders_rest || []).find((i) => i.key === key);
  if (!it) return badRequest('That message is no longer owed. Somebody may already have sent or skipped it.', { gone: true });
  if (!it.draft_version) return badRequest('There are no words to edit yet: ' + (it.why_due || 'nothing is drafted'));
  const ids = { key, type: it.type, orderId: it.order_id, routeStopId: it.route_stop_id, reorderId: it.reorder_id };

  if (action === 'EDIT') {
    const text = withoutEmDash(String(body.text || '').trim());
    if (!text) return badRequest('The message is empty.');
    if (text.length > 1600) return badRequest('That is longer than a text message should be.');
    const rec = await recordEdit(db, { ...ids, action: 'EDIT', text, basisVersion: it.draft_version,
      basisText: it.auto_draft, by });
    return ok({ key, saved: true, edited_at: rec.at, by, draft_version: it.draft_version });
  }
  const current = (await latestEdits(db, [key])).get(key);
  if (!current || current.action === 'REBUILD') return ok({ key, already: true, note: 'There is no edit to keep or drop.' });
  if (action === 'KEEP') {
    /* KEEP MY EDIT: the same words, now standing on today's facts. Nothing is sent. */
    await recordEdit(db, { ...ids, action: 'KEEP', text: current.edited_text, basisVersion: it.draft_version,
      basisText: it.auto_draft, by });
    return ok({ key, kept: true, by });
  }
  await recordEdit(db, { ...ids, action: 'REBUILD', text: null, basisVersion: it.draft_version, basisText: it.auto_draft, by });
  return ok({ key, rebuilt: true, by, draft: it.auto_draft });
});
