/* /api/operator/new-day — MOVE AN ORDER TO A DAY (operator-release-b-3, Operator 5.0H.120.7; owner 2026-10-12).

   An Operator action on an order: pick a date, the app drafts the text, the sender sends it from Google Voice and says I SENT IT, and the
   order goes in the WAITING box as "waiting on a new day". Not Sunday-specific: this weekend it will be Sunday 10/18, but any day works.

     GET  ?order_id=&date=YYYY-MM-DD       the draft: "Hi <greeting>, this is <sender> with High School Firewood. Thank you for your order!
                                           Would <Weekday, Month D> work for your delivery? If so, what's the earliest and latest time that
                                           works for you? Thanks so much!" Nothing is written.
     POST {action:'SENT', order_id, date, body_text?}
                                           I SENT IT. One communication_events row (NEW_DAY_PROPOSED, the exact words) and one
                                           new_day_proposals row (0100), in one batch. Pressing it twice for the same day is one proposal;
                                           proposing a different day closes the old one (SUPERSEDED) first.
     POST {action:'ANSWER', order_id, answer:'YES'|'OTHER_DAY'|'NO', date?, window?}
                                           What the customer said. YES moves the order to the proposed day (the existing move path:
                                           idempotent, revision-checked, plan authority advanced) and may record the window they gave;
                                           OTHER_DAY moves it to the day Bray typed; NO changes nothing about the order.

   A PROPOSAL MOVES NOTHING. Only an answer does. HSF sends nothing; a person does. No price changes anywhere here. */
import { handler, ok, badRequest, notFound, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, auditStatement } from '../../_lib/db.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { newDayText, NEW_DAY_PROPOSED } from '../../_lib/customer-waits.mjs';
import { validateDeliveryWindow } from '../../_lib/delivery-window.mjs';
import { askedStatement } from '../../_lib/time-windows.mjs';
import { customerSalutation } from '../../_lib/customer-name.mjs';
import { onRequestPost as movePost } from './orders/[orderId]/move.js';
import { onRequestPatch as orderPatch } from './orders/[orderId].js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const realDate = (d) => ISO_DATE.test(String(d || '')) && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
const FINISHED = ['COMPLETED', 'CANCELED', 'CANCELLED', 'VOID'];

async function liveOrder(db, orderId) {
  const o = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
  if (!o) return { error: notFound('No such order') };
  if (FINISHED.includes(String(o.order_status || '').toUpperCase()) || o.archived_at) {
    return { error: badRequest('That order is ' + String(o.order_status || 'closed').toLowerCase() + ', so it cannot be moved to a day.') };
  }
  return { order: o };
}

/* Run another endpoint's handler in-process, as the same signed-in person (the same headers, so the same guard answers). */
async function callHandler(fn, context, { orderId, method, body }) {
  const req = new Request(context.request.url, { method, headers: context.request.headers, body: JSON.stringify(body) });
  const res = await fn({ request: req, env: context.env, params: { orderId }, waitUntil: context.waitUntil || (() => {}) });
  let j = null; try { j = await res.json(); } catch { j = null; }
  return { status: res.status, body: j };
}

export const onRequestGet = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;
  const url = new URL(context.request.url);
  const orderId = String(url.searchParams.get('order_id') || '').trim();
  const date = String(url.searchParams.get('date') || '').trim();
  if (!orderId) return badRequest('order_id is required');
  const got = await liveOrder(db, orderId);
  if (got.error) return got.error;
  const o = got.order;
  const open = await db.prepare(`SELECT proposed_date, proposed_at, proposed_by FROM new_day_proposals WHERE order_id = ? AND answer IS NULL`).bind(orderId).first();
  const g = customerSalutation(o.customer_name, { title: o.title });
  const phoneOk = String(o.phone || '').replace(/\D/g, '').length >= 10;
  let text = null, problem = null;
  if (date) {
    if (!realDate(date)) problem = 'Pick a real date.';
    else if (date < businessToday()) problem = 'That day has already passed.';
    else text = newDayText({ order: o, date, actor });
  }
  return ok({
    order_id: orderId, customer_name: o.customer_name, phone: o.phone || null, phone_ok: phoneOk,
    current_day: o.planned_date || o.requested_date || null, date: date || null, text,
    blocked_reason: !g.ok ? 'CUSTOMER NAME REQUIRED' : (!phoneOk ? 'PHONE NEEDED' : problem),
    open_proposal: open ? { date: open.proposed_date, at: open.proposed_at, by: open.proposed_by } : null,
    sending: 'HSF sends nothing. Copy the text, send it from Google Voice, then tap I SENT IT.'
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const action = String(body.action || '').toUpperCase();
  const orderId = String(body.order_id || '').trim();
  if (!orderId) return badRequest('order_id is required');
  const by = actor.identity;

  /* ------------------------------------------------------------------ I SENT IT */
  if (action === 'SENT') {
    const date = String(body.date || '').trim();
    if (!realDate(date)) return badRequest('Pick the day you asked about.');
    if (date < businessToday()) return badRequest('That day has already passed.');
    const got = await liveOrder(db, orderId);
    if (got.error) return got.error;
    const o = got.order;
    if (String(o.phone || '').replace(/\D/g, '').length < 10) {
      return badRequest('There is no usable phone number for ' + (o.customer_name || 'this customer') + ', so a text cannot have been sent. Add a number first.');
    }
    const text = String(body.body_text || '').trim() || newDayText({ order: o, date, actor });
    if (!text) return badRequest('CUSTOMER NAME REQUIRED. Add their name to the order before a text can be drafted.');

    const open = await db.prepare(`SELECT id, proposed_date FROM new_day_proposals WHERE order_id = ? AND answer IS NULL`).bind(orderId).first();
    if (open && open.proposed_date === date) {
      return ok({ order_id: orderId, already: true, proposal_id: open.id, proposed_date: date });
    }
    const ts = nowIso();
    const comId = newId('com'), pid = newId('ndp');
    const stmts = [];
    if (open) {
      stmts.push(db.prepare(`UPDATE new_day_proposals SET answer = 'SUPERSEDED', answered_at = ?, answered_by = ?, answer_note = ? WHERE id = ? AND answer IS NULL`)
        .bind(ts, by, 'Replaced by a proposal for ' + date, open.id));
    }
    stmts.push(
      db.prepare(
        `INSERT INTO communication_events (id, order_id, route_stop_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at, idempotency_key)
         VALUES (?, ?, NULL, ?, 'SMS', ?, 'OPERATOR', ?, 'SENT', ?, ?, ?)`
      ).bind(comId, orderId, NEW_DAY_PROPOSED, text, by, ts, ts, body.idempotency_key ? String(body.idempotency_key) : null),
      db.prepare(
        `INSERT INTO new_day_proposals (id, order_id, proposed_date, proposed_by, proposed_at, communication_id, body_text)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(pid, orderId, date, by, ts, comId, text),
      auditStatement(db, { actorType: 'OPERATOR', actorId: by, action: 'NEW_DAY_PROPOSED', entityType: 'order', entityId: orderId,
        before: { day: o.planned_date || o.requested_date || null }, after: { proposed_date: date, proposal_id: pid, superseded: open ? open.id : null } })
    );
    try { await db.batch(stmts); }
    catch (err) {
      if (/UNIQUE/i.test(String((err && err.message) || err)) && body.idempotency_key) {
        const again = await db.prepare(`SELECT id, proposed_date FROM new_day_proposals WHERE order_id = ? AND answer IS NULL`).bind(orderId).first();
        if (again) return ok({ order_id: orderId, already: true, proposal_id: again.id, proposed_date: again.proposed_date });
      }
      throw err;
    }
    return ok({ order_id: orderId, recorded: true, proposal_id: pid, proposed_date: date, superseded: open ? open.id : null,
      says: 'Recorded. ' + (o.customer_name || 'The customer') + ' is in the waiting box until they answer.' });
  }

  /* ------------------------------------------------------------------ WHAT THEY SAID */
  if (action === 'ANSWER') {
    const answer = String(body.answer || '').toUpperCase();
    if (!['YES', 'OTHER_DAY', 'NO'].includes(answer)) return badRequest('answer must be YES, OTHER_DAY or NO');
    const open = await db.prepare(`SELECT * FROM new_day_proposals WHERE order_id = ? AND answer IS NULL`).bind(orderId).first();
    if (!open) return badRequest('Nobody is waiting on a new day for that order. Somebody may already have recorded the answer.', { gone: true });
    const got = await liveOrder(db, orderId);
    if (got.error) return got.error;
    const o = got.order;

    let target = null, windowText = null;
    if (answer === 'YES') target = open.proposed_date;
    if (answer === 'OTHER_DAY') {
      target = String(body.date || '').trim();
      if (!realDate(target)) return badRequest('Type the day they gave.');
      if (target < businessToday()) return badRequest('That day has already passed.');
    }
    if (answer !== 'NO' && body.window !== undefined && body.window !== null && String(body.window).trim()) {
      const v = validateDeliveryWindow(String(body.window).trim(), { package: o.package, service: o.service });
      if (!v.ok) return badRequest(v.says, { field: v.field, reason: v.code, entered: v.text });
      windowText = v.canonical || String(body.window).trim();
    }

    let moved = null;
    if (target) {
      const r = await callHandler(movePost, context, { orderId, method: 'POST', body: { date: target } });
      if (r.status >= 400) {
        const msg = (r.body && r.body.error && (r.body.error.message || r.body.error)) || 'The order could not be moved.';
        return fail(r.status, 'NEW_DAY_NOT_MOVED', 'Nothing was recorded: ' + msg, { changed: false });
      }
      moved = r.body && (r.body.moved !== undefined ? r.body : (r.body.data || r.body));
    }
    let windowSaved = null;
    if (windowText) {
      const r = await callHandler(orderPatch, context, { orderId, method: 'PATCH', body: { time_window: windowText, time_commitment: windowText } });
      windowSaved = r.status < 400;
      /* WHAT THEY ASKED FOR (no-idle-1): the time they gave in their answer is the customer's own, so it is recorded as
         such and the order card says so (not "typed on the order"). */
      if (windowSaved) {
        await askedStatement(db, { id: newId('otw'), orderId, text: windowText, firmness: 'HARD', source: 'CUSTOMER_TEXT',
          quote: body.note ? String(body.note).slice(0, 300) : null, replaced: o.time_commitment || null, by, at: nowIso() })
          .run().catch(() => null);
      }
    }
    const ts = nowIso();
    const claim = await db.batch([
      db.prepare(`UPDATE new_day_proposals SET answer = ?, answered_at = ?, answered_by = ?, answer_date = ?, answer_note = ? WHERE id = ? AND answer IS NULL`)
        .bind(answer, ts, by, answer === 'OTHER_DAY' ? target : null, body.note ? String(body.note).slice(0, 300) : null, open.id),
      auditStatement(db, { actorType: 'OPERATOR', actorId: by, action: 'NEW_DAY_ANSWERED', entityType: 'order', entityId: orderId,
        before: { proposed_date: open.proposed_date }, after: { answer, moved_to: target, window: windowText, window_saved: windowSaved } })
    ]);
    return ok({
      order_id: orderId, answered: true, answer, moved_to: target, moved: !!(moved && moved.moved), window: windowText, window_saved: windowSaved,
      changed: !!(claim && claim[0] && claim[0].meta && claim[0].meta.changes),
      says: answer === 'NO' ? 'Recorded. Nothing about the order changed.'
        : 'Recorded. The order is on ' + target + '.' + (windowText ? ' Their window is ' + windowText + '.' : ' No window yet: it stays in the waiting box until you enter one.')
    });
  }

  return badRequest('action must be SENT or ANSWER');
});
