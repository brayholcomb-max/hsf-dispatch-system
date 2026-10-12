/* /api/operator/waiting — THE WAITING BOX (operator-release-b-3, Operator 5.0H.120.7; owner 2026-10-12).

     GET                                  every customer HSF is waiting on (a fee answer, a new day, a time window, an address), one row
                                          per order, for Bray and Lyle alike, with a follow-up suggested only when it is due
                                          (_lib/customer-waits.mjs holds the rules).
     POST {action:'NUDGED', order_id, kind, body_text}
                                          I SENT IT on a follow-up. Refused unless the follow-up is due now, so two owners cannot both
                                          nag the same customer inside 48 hours and nobody can send a third.
     POST {action:'RESOLVE', order_id, kind, note?}
                                          They answered some other way (said they are flexible, confirmed the address by phone): this
                                          one thing leaves the box for both owners.

   Answering the question itself goes where it always did: the fee flow's outcome buttons (delivery-fee), /new-day ANSWER, entering the
   window on the order. HSF sends nothing. */
import { handler, ok, badRequest, readJson, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, auditStatement } from '../../_lib/db.mjs';
import { waitingBox, WAIT_KINDS, NUDGE_TYPE, WAIT_RESOLVED, NO_PACKAGE_ASKED } from '../../_lib/customer-waits.mjs';
import { hasNoPackage, NO_PACKAGE_OPEN_STATUSES } from '../../_lib/no-package.mjs';

/* TEST CONTROL (HSF_TEST_CONTROLS only, off in production): the clock the box is read at, so a suite can stand two days on without waiting. */
const clockFor = (context, v) => {
  const n = Number(v);
  return testControlsEnabled(context.env) && Number.isFinite(n) && n > 1e12 ? n : Date.now();
};

export const onRequestGet = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;
  const box = await waitingBox(db, actor, { now: clockFor(context, new URL(context.request.url).searchParams.get('now_ms')) });
  return ok({ ...box, generated_at: new Date().toISOString(),
    sending: 'HSF sends nothing. Send the follow-up from Google Voice, then tap I SENT IT.' });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const action = String(body.action || '').toUpperCase();
  const orderId = String(body.order_id || '').trim();
  const kind = String(body.kind || '').toUpperCase();
  if (!orderId) return badRequest('order_id is required');
  if (!WAIT_KINDS.includes(kind)) return badRequest('kind must be one of ' + WAIT_KINDS.join(', '));
  const by = actor.identity;

  const nowMs = clockFor(context, body.now_ms);

  /* ASKED: the question about an order with NO PACKAGE went out (TEXT / COPY on the NO_PACKAGE card), or was asked outside the app
     (by phone, or a text from Bray's own phone). It records ONE fact, once, and the order is in the box from then on. A second press
     of TEXT AGAIN records nothing new: the ask stays dated from the first. Nothing is sent and no package is chosen. */
  if (action === 'ASKED') {
    if (kind !== 'PACKAGE') return badRequest('Only the package question is recorded this way.');
    const o = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
    if (!o) return badRequest('No such order.');
    if (!hasNoPackage(o) || !NO_PACKAGE_OPEN_STATUSES.includes(String(o.order_status || '').toUpperCase())) {
      return badRequest('That order has a package now, so nobody needs to be asked.', { gone: true });
    }
    const prior = await db.prepare(`SELECT id, occurred_at FROM communication_events WHERE order_id = ? AND type = ? AND status = 'SENT' ORDER BY occurred_at LIMIT 1`)
      .bind(orderId, NO_PACKAGE_ASKED).first();
    if (prior) return ok({ order_id: orderId, kind, already: true, asked_at: prior.occurred_at });
    const via = String(body.via || 'TEXT').toUpperCase();
    if (!['TEXT', 'COPY', 'OUTSIDE'].includes(via)) return badRequest('via must be TEXT, COPY or OUTSIDE');
    const note = String(body.note || '').trim().slice(0, 300);
    const text = via === 'OUTSIDE' ? 'Asked outside the app' + (note ? ': ' + note : '') : String(body.body_text || '').trim();
    const ts = new Date(nowMs).toISOString();
    await db.batch([
      db.prepare(
        `INSERT INTO communication_events (id, order_id, route_stop_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at, idempotency_key)
         VALUES (?, ?, NULL, ?, ?, ?, 'OPERATOR', ?, 'SENT', ?, ?, ?)`
      ).bind(newId('com'), orderId, NO_PACKAGE_ASKED, via === 'OUTSIDE' ? 'OUTSIDE' : 'SMS', text || null, by, ts, ts, body.idempotency_key ? String(body.idempotency_key) : null),
      auditStatement(db, { actorType: 'OPERATOR', actorId: by, action: 'NO_PACKAGE_ASKED', entityType: 'order', entityId: orderId,
        before: null, after: { via, note: note || null } })
    ]);
    return ok({ order_id: orderId, kind, recorded: true, via, asked_at: ts });
  }

  const box = await waitingBox(db, actor, { now: nowMs });
  const row = box.rows.find((r) => r.order_id === orderId);
  if (!row || !row.kinds.includes(kind)) {
    return badRequest('Nobody is waiting on that any more. Somebody may already have recorded the answer.', { gone: true });
  }

  if (action === 'NUDGED') {
    if (row.kind !== kind) return badRequest('The follow-up is for ' + row.kind + ', not ' + kind + '.');
    const fu = row.follow_up;
    if (fu.state === 'CALL_THEM') return badRequest('They have been followed up with twice. Call them instead.', { call_them: true });
    if (fu.state !== 'DUE') return badRequest('It is too soon for a follow-up. Next one ' + (fu.words || 'later') + '.', { not_yet: true, due_at: fu.due_at });
    const text = String(body.body_text || '').trim() || fu.draft;
    if (!text) return badRequest(fu.blocked_reason || 'There are no words for that follow-up.');
    const ts = new Date(nowMs).toISOString();
    await db.batch([
      db.prepare(
        `INSERT INTO communication_events (id, order_id, route_stop_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at, idempotency_key)
         VALUES (?, ?, NULL, ?, 'SMS', ?, 'OPERATOR', ?, 'SENT', ?, ?, ?)`
      ).bind(newId('com'), orderId, NUDGE_TYPE[kind], text, by, ts, ts, body.idempotency_key ? String(body.idempotency_key) : null),
      auditStatement(db, { actorType: 'OPERATOR', actorId: by, action: 'WAIT_NUDGE_SENT', entityType: 'order', entityId: orderId,
        before: { nudges_sent: fu.nudges_sent }, after: { kind, nudges_sent: fu.nudges_sent + 1 } })
    ]);
    const after = (await waitingBox(db, actor, { now: nowMs })).rows.find((r) => r.order_id === orderId);
    return ok({ order_id: orderId, kind, recorded: true, nudges_sent: fu.nudges_sent + 1, follow_up: after ? after.follow_up : null });
  }

  if (action === 'RESOLVE') {
    const note = String(body.note || '').trim().slice(0, 300);
    const ts = nowIso();
    await db.batch([
      db.prepare(
        `INSERT INTO communication_events (id, order_id, route_stop_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
         VALUES (?, ?, NULL, ?, 'NOTE', ?, 'OPERATOR', ?, 'SENT', ?, ?)`
      ).bind(newId('com'), orderId, WAIT_RESOLVED, kind + ': ' + (note || 'recorded as answered'), by, ts, ts),
      auditStatement(db, { actorType: 'OPERATOR', actorId: by, action: 'WAIT_RESOLVED', entityType: 'order', entityId: orderId,
        before: { kind }, after: { note: note || null } })
    ]);
    return ok({ order_id: orderId, kind, resolved: true });
  }

  return badRequest('action must be NUDGED or RESOLVE');
});
