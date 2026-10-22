/* /api/operator/books — CLOSE THE BOOKS (books-rhythm-1, Operator 5.0H.132.0; owner 2026-10-22).
 *
 *   GET  [?from=YYYY-MM-DD&to=YYYY-MM-DD]   the whole flow for a range of delivery days (default: every day still open):
 *                                           money in, hours, reviews, the pay table and texts, the revenue rows, the
 *                                           expense lines. Writes nothing but the 30-day review-text purge.
 *   GET  ?summary=1                         TODAY's one card: open days, owed, drivers.
 *
 *   POST { action, from, to, ... }
 *     money_in     { route_stop_id, seen_cents, tip_cents? }        Venmo/Zelle seen in the account. Goes through
 *                                                                   /operator/money ELECTRONIC_VERIFIED (the one path),
 *                                                                   and a tip that came with it through the revenue
 *                                                                   DRIVER_TIP classification, so HSF passes it on.
 *     settle       { revenue_entry_id | route_stop_id, agreed_cents, kind, reason, refund_cents?, refund_method? }
 *     order_note   { order_id, note }                               the revenue row's note ("$20 fee not charged (app error)")
 *     hours        { rows: [{ date, driver_id, start?, end?, gas_cents? }] }
 *                                                                   told start and official end per driver per day, all
 *                                                                   at once; an end the app proposed and nobody changed is
 *                                                                   confirmed as it is. Uses the close-out's own writers.
 *     add_review   { route_stop_id, reviewer_name }                 a 5-star review the owner knows about
 *     pay_note     { driver_id, note }                              the last line of his pay text
 *     sent         { driver_id, method: VENMO|ZELLE, amount_cents, write_key? }   I SENT THE MONEY
 *     paid_by_hand { driver_id, paid_on, method, scope: ALL|REVIEWS }  one-time backfill: Bray already paid these days (or
 *                                                                   only these review bonuses) by hand on that date
 *     close        {}                                               close every day of the range that is clean
 *
 * Every answer carries the fresh books for the range. */
import { handler, ok, badRequest, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { booksRange, booksSummary, storeBooksSummary, booksCardTitle, settleAsAgreed, setOrderNote, setPayNote, setGas, addReviewFor, sentTheMoney, paidByHand, closeCleanDays } from '../../_lib/books.mjs';
import { setToldStart, setOfficialEnd } from '../../_lib/day-closeout.mjs';
import { onRequestPost as moneyPost } from './money.js';
import { onRequestPost as revenuePost } from './revenue.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const centsOf = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : NaN;
  const t = String(v).replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return NaN;
  const [w, f = ''] = t.split('.');
  return Number(w) * 100 + Number((f + '00').slice(0, 2));
};

/* The same endpoint a person would call, with the same credentials, so nothing about money is decided twice. */
async function callAs(context, fn, path, body) {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  for (const h of ['Authorization', 'Cookie', 'CF-Connecting-IP', 'User-Agent']) {
    const v = context.request.headers.get(h); if (v) headers.set(h, v);
  }
  const request = new Request(new URL(path, context.request.url).toString(), { method: 'POST', headers, body: JSON.stringify(body) });
  const res = await fn({ ...context, request });
  let json = null; try { json = await res.json(); } catch { json = null; }
  return { status: res.status, body: json };
}

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  if (url.searchParams.get('summary') === '1') {
    const s = await booksSummary(db);
    return ok({ summary: { ...s, title: s.days ? booksCardTitle(s) : null } });
  }
  const from = url.searchParams.get('from'), to = url.searchParams.get('to');
  if ((from && !DATE.test(from)) || (to && !DATE.test(to))) return badRequest('from and to look like 2026-10-22');
  return ok({ books: await booksRange(db, { from, to, sender: (actor && actor.identity) || 'BRAY' }) });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const by = (actor && actor.identity) || 'operator';
  const action = String(body.action || '').toLowerCase();
  const from = DATE.test(String(body.from || '')) ? body.from : null;
  const to = DATE.test(String(body.to || '')) ? body.to : null;
  /* Every write refreshes TODAY's books card at once (books.mjs storeBooksSummary). */
  const view = async (extra = {}) => { await storeBooksSummary(db).catch(() => null); return ok({ ...extra, books: await booksRange(db, { from, to, sender: by }) }); };
  const refuse = (r) => fail(/NOT_FOUND|NO_SUCH/.test(String(r.code)) ? 404 : (/PAID|DIFFERS|AGREE|HOURS_NEEDED|SETTLED/.test(String(r.code)) ? 409 : 400),
    r.code || 'REFUSED', r.message || 'Not done.', r.blocked ? { blocked: r.blocked } : (r.expected_cents !== undefined ? { expected_cents: r.expected_cents } : {}));

  if (action === 'money_in') {
    const stopId = String(body.route_stop_id || '').trim();
    const seen = centsOf(body.seen_cents);
    const tip = centsOf(body.tip_cents) || 0;
    if (!stopId) return badRequest('route_stop_id is required');
    if (seen === null || !Number.isFinite(seen) || seen < 0) return badRequest('How much did you see in the account? Type it like 316.');
    if (!Number.isFinite(tip) || tip < 0 || tip > seen) return badRequest('The tip is part of what you saw, so it cannot be more than that.');
    const entry = await db.prepare(`SELECT id, amount_cents FROM revenue_entries WHERE route_stop_id = ? AND status <> 'VOID' AND data_mode = 'PRODUCTION' ORDER BY created_at LIMIT 1`).bind(stopId).first();
    if (tip > 0 && entry && seen - tip !== Number(entry.amount_cents)) {
      return fail(409, 'TIP_DOES_NOT_ADD_UP', 'The delivery was $' + (Number(entry.amount_cents) / 100).toFixed(2) + '. $' + (seen / 100).toFixed(2) + ' seen less a $' + (tip / 100).toFixed(2) +
        ' tip is $' + ((seen - tip) / 100).toFixed(2) + '. Check the numbers.', { due_cents: Number(entry.amount_cents) });
    }
    const m = await callAs(context, moneyPost, '/api/operator/money', { route_stop_id: stopId, action: 'ELECTRONIC_VERIFIED', amount_cents: seen, tip_cents: tip });
    if (m.status !== 200) return fail(m.status, (m.body && m.body.error && m.body.error.code) || 'NOT_RECORDED', (m.body && m.body.error && m.body.error.message) || 'The payment was not recorded.');
    if (tip > 0 && entry) {
      const c = await callAs(context, revenuePost, '/api/operator/revenue', { id: entry.id, classify: 'DRIVER_TIP', note: 'Tip that came with the payment (close the books)' });
      if (c.status !== 200) return fail(c.status, 'TIP_NOT_RECORDED', 'The payment was recorded, but the tip was not. Open MONEY and classify the extra as a tip.');
    }
    return view({ money_in: { route_stop_id: stopId, seen_cents: seen, tip_cents: tip } });
  }
  if (action === 'settle') {
    const r = await settleAsAgreed(db, { revenueEntryId: body.revenue_entry_id || null, routeStopId: body.route_stop_id || null,
      agreedCents: centsOf(body.agreed_cents), kind: body.kind, reason: body.reason, refundCents: centsOf(body.refund_cents) || 0, refundMethod: body.refund_method || null, by });
    if (!r.ok) return refuse(r);
    return view({ settled: r });
  }
  if (action === 'order_note') {
    if (!body.order_id) return badRequest('order_id is required');
    const r = await setOrderNote(db, { orderId: String(body.order_id), note: body.note, by });
    return view({ order_note: r });
  }
  if (action === 'hours') {
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length) return badRequest('rows is required');
    const problems = [];
    for (const r of rows) {
      const date = String(r.date || ''), driverId = String(r.driver_id || '');
      if (!DATE.test(date) || !driverId) { problems.push({ date, driver_id: driverId, message: 'date and driver_id are required' }); continue; }
      if (r.start !== undefined) {
        const s = await setToldStart(db, { date, driverId, clock: r.start === null || r.start === '' ? null : String(r.start), by });
        if (!s.ok) { problems.push({ date, driver_id: driverId, field: 'start', message: s.message }); continue; }
      }
      if (r.end !== undefined && r.end !== null && r.end !== '') {
        const e = await setOfficialEnd(db, { date, driverId, mode: 'CHANGE', clock: String(r.end), by });
        if (!e.ok && e.code !== 'ALREADY_PAID') problems.push({ date, driver_id: driverId, field: 'end', message: e.message });
      } else if (r.confirm_end) {
        const e = await setOfficialEnd(db, { date, driverId, mode: 'CONFIRM', by });
        if (!e.ok && e.code !== 'ALREADY_PAID') problems.push({ date, driver_id: driverId, field: 'end', message: e.message });
      }
      if (r.gas_cents !== undefined) {
        const g = centsOf(r.gas_cents);
        if (g !== null && Number.isFinite(g)) { const x = await setGas(db, { date, driverId, gasCents: g, by }); if (!x.ok) problems.push({ date, driver_id: driverId, field: 'gas', message: x.message }); }
      }
    }
    if (problems.length) return fail(400, 'HOURS_NOT_SAVED', problems[0].message, { problems, books: await booksRange(db, { from, to, sender: by }) });
    return view({ hours_saved: rows.length });
  }
  if (action === 'add_review') {
    const r = await addReviewFor(db, { routeStopId: String(body.route_stop_id || ''), reviewerName: body.reviewer_name, by });
    if (!r.ok) return refuse(r);
    return view({ review: r });
  }
  if (action === 'pay_note') {
    if (!body.driver_id || !from || !to) return badRequest('driver_id, from and to are required');
    const r = await setPayNote(db, { driverId: String(body.driver_id), from, to, note: body.note, by });
    return view({ pay_note: r });
  }
  if (action === 'sent') {
    if (!body.driver_id || !from || !to) return badRequest('driver_id, from and to are required');
    const amt = centsOf(body.amount_cents);
    if (amt === null || !Number.isFinite(amt)) return badRequest('How much did you send? Type it like 78.');
    const r = await sentTheMoney(db, { driverId: String(body.driver_id), from, to, method: body.method, amountCents: amt, by, writeKey: body.write_key || null });
    if (!r.ok) return refuse(r);
    return view({ sent: r });
  }
  if (action === 'paid_by_hand') {
    if (!body.driver_id || !from || !to) return badRequest('driver_id, from and to are required');
    const r = await paidByHand(db, { driverId: String(body.driver_id), from, to, method: body.method, paidOn: body.paid_on, scope: body.scope, by });
    if (!r.ok) return refuse(r);
    return view({ by_hand: r });
  }
  if (action === 'close') {
    if (!from || !to) return badRequest('from and to are required');
    const r = await closeCleanDays(db, { from, to, by });
    return view({ close: r });
  }
  return badRequest('action must be one of: money_in, settle, order_note, hours, add_review, pay_note, sent, paid_by_hand, close');
});
