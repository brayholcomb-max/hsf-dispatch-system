/* /api/operator/orders/:orderId/time-windows — WHAT THE CUSTOMER ASKED FOR, AND WHAT HSF TOLD THEM (no-idle-1, 0119)

     GET   { asked, told, planned_against, question, hard_or_flexible } (time-windows.mjs timeWindowsView)
     PUT   { kind: 'ASKED', text, firmness: 'HARD' | 'FLEXIBLE', source: 'CUSTOMER_TEXT' | 'CALL' | 'FORM' | 'OPERATOR',
             quote?, expected_revision? }
             What the customer asked for, in their words. HARD: the planner holds `text` (the order's time_commitment
             becomes it, through the ordinary order edit, so the window check, the revision and the
             changed-after-approval flag are the edit's own). FLEXIBLE: a preference, scored and never blocking (the
             order's hard time is cleared). Empty text = any time. Kept: a new row each time, never rewritten.
     PUT   { kind: 'TOLD', text, date, source } — a window HSF told them that no day-before text carries (a call, a
             hand-sent text). A soft promise; it changes no hard time.

   Owner 11/7: "When I look at some orders, I don't know if they truly want 5 to 6 if that's what they put in their
   order, or if that's what we've recently told them." Nothing here texts anyone. */
import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../../../_lib/http.mjs';
import { requireOperator } from '../../../../_lib/guard.mjs';
import { newId, nowIso, auditStatement } from '../../../../_lib/db.mjs';
import { validateDeliveryWindow } from '../../../../_lib/delivery-window.mjs';
import { parseCommitment } from '../../../../_lib/commitments.mjs';
import { timeWindowsView, askedStatement, hardFloorOf, FIRMNESS, ASK_SOURCES } from '../../../../_lib/time-windows.mjs';
import { onRequestPatch as patchOrder } from '../[orderId].js';

const ISO = /^\d{4}-\d{2}-\d{2}$/;

async function view(db, orderId) {
  const order = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
  if (!order) return null;
  const { results: sources = [] } = await db.prepare(
    `SELECT source_type, source_timestamp, imported_at, raw_payload_json FROM raw_order_sources
      WHERE canonical_order_id = ? ORDER BY imported_at`).bind(orderId).all().catch(() => ({ results: [] }));
  return { order, windows: await timeWindowsView(db, order, { sources }) };
}

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const v = await view(db, context.params.orderId);
  if (!v) return notFound('No such order');
  return ok({ order_id: v.order.id, revision: v.order.revision, time_windows: v.windows });
});

export const onRequestPut = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const orderId = context.params.orderId;
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const order = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
  if (!order) return notFound('No such order');
  const kind = String(body.kind || '').toUpperCase();
  const text = String(body.text === null || body.text === undefined ? '' : body.text).trim();
  const quote = String(body.quote || '').trim().slice(0, 600) || null;
  const source = String(body.source || '').toUpperCase();
  const ts = nowIso();
  const who = (actor && actor.identity) || 'operator';

  if (kind === 'ASKED') {
    const firmness = String(body.firmness || '').toUpperCase();
    if (!Object.values(FIRMNESS).includes(firmness)) return badRequest('firmness is HARD (they cannot do another time) or FLEXIBLE (a preference)', { field: 'firmness' });
    if (!ASK_SOURCES.includes(source)) return badRequest('source is one of ' + ASK_SOURCES.join(', '), { field: 'source' });
    let canonical = text || null;
    if (text) {
      if (firmness === FIRMNESS.HARD) {
        const v = validateDeliveryWindow(text, { package: order.package, service: order.service });
        if (!v.ok) return badRequest(v.says, { field: 'text', reason: v.code, entered: text });
        canonical = v.canonical || text;
      } else {
        const c = parseCommitment(text);
        if (!c || c.kind === 'UNKNOWN') {
          return badRequest('HSF cannot read “' + text + '” as a time. Write it like "evening", "after 4 PM" or ' +
            '"5 to 6:30 PM", and keep their exact words in What they said.', { field: 'text', entered: text });
        }
      }
    }
    /* The planner's hard time follows the ask, through the ordinary order edit (its own checks, revision and flags). */
    /* owner default 11/7: a flexible evening-type ask ("evening", "after work") keeps a HARD 4:00 PM floor. */
    const nextCommitment = firmness === FIRMNESS.HARD ? canonical : hardFloorOf(text);
    const before = String(order.time_commitment || '').trim() || null;
    if ((before || null) !== (nextCommitment || null) || (String(order.time_window || '').trim() || null) !== (nextCommitment || null)) {
      const url = new URL(context.request.url);
      url.pathname = url.pathname.replace(/\/time-windows\/?$/, '');
      const patchBody = { time_commitment: nextCommitment, time_window: nextCommitment };
      if (body.expected_revision !== undefined && body.expected_revision !== null && body.expected_revision !== '') {
        patchBody.expected_revision = body.expected_revision;
      }
      const res = await patchOrder({ ...context, request: new Request(url.toString(), { method: 'PATCH',
        headers: context.request.headers, body: JSON.stringify(patchBody) }), params: { orderId } });
      if (!res || res.status >= 400) return res;
    }
    await db.batch([
      askedStatement(db, { id: newId('otw'), orderId, text: canonical, firmness, source, quote, replaced: before, by: who, at: ts }),
      auditStatement(db, { actorType: 'OPERATOR', actorId: who, action: 'ORDER_TIME_ASKED_RECORDED', entityType: 'order',
        entityId: orderId, after: { text: canonical, firmness, source, replaced_commitment: before } })
    ]);
    const v = await view(db, orderId);
    return ok({ order_id: orderId, revision: v.order.revision, time_windows: v.windows,
      says: firmness === FIRMNESS.HARD
        ? 'Saved. HSF plans ' + v.windows.planned_against.words + ' as what they asked for.'
        : 'Saved. ' + (hardFloorOf(text) ? 'Nobody is planned there before 4:00 PM; after that the evening is a preference.'
          : (text ? 'Their preference is scored, never a hard time.' : 'Any time works for them.')) });
  }

  if (kind === 'TOLD') {
    const date = String(body.date || order.planned_date || order.requested_date || '');
    if (!ISO.test(date)) return badRequest('date must be YYYY-MM-DD', { field: 'date' });
    if (!['CUSTOMER_TEXT', 'CALL', 'OPERATOR'].includes(source)) return badRequest('source is CUSTOMER_TEXT, CALL or OPERATOR', { field: 'source' });
    const c = parseCommitment(text);
    if (!c || c.earliestMinutes === null || c.deadlineMinutes === null || c.kind === 'PREFERENCE') {
      return badRequest('A told window is two times, like 5:00 PM to 6:30 PM.', { field: 'text', entered: text });
    }
    await db.batch([
      db.prepare(`INSERT INTO order_time_windows (id, order_id, kind, window_text, firmness, source, quote, delivery_date,
          replaced_commitment, recorded_by, recorded_at, created_at) VALUES (?, ?, 'TOLD', ?, NULL, ?, ?, ?, NULL, ?, ?, ?)`)
        .bind(newId('otw'), orderId, text, source, quote, date, who, ts, ts),
      auditStatement(db, { actorType: 'OPERATOR', actorId: who, action: 'ORDER_TIME_TOLD_RECORDED', entityType: 'order',
        entityId: orderId, after: { text, date, source } })
    ]);
    const v = await view(db, orderId);
    return ok({ order_id: orderId, revision: v.order.revision, time_windows: v.windows, says: 'Saved what HSF told them.' });
  }

  return badRequest('kind is ASKED or TOLD');
});
