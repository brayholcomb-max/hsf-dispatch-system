/* /api/operator/day-closeout — THE DAY CLOSE-OUT (operator-release-b-3, owner 2026-10-12).
 *
 *   GET  ?date=YYYY-MM-DD[&include=2026-10-11,...]
 *        The whole screen for one delivery day: customers, cash, drivers (hours, bonuses, tips, the finished text), reviews, the
 *        checks and the expense line. `include` names the other days that ride in each driver's text (omitted = every unpaid day
 *        within a week; empty = none). Nothing is written, apart from erasing review text older than 30 days.
 *   GET  (no date)   the days still owed a close-out, oldest first.
 *
 *   POST { action, date, ... }
 *     told_start   { driver_id, clock }                  the barn time Bray told him (clock null: read the sent text again)
 *     end          { driver_id, mode: CONFIRM | CHANGE | PICK, clock, pick: TAP | RETURNED | HOME }   the official end
 *                  (PICK: a finish tap long after his last door is never confirmed blind; late-end-tap.mjs)
 *     handover     { driver_id, amount? , write_key? }   "Silas handed me $300" (no amount: the expected amount; Lyle's CONFIRM)
 *     referral     { order_id, on }                      "pay this referral" for one delivered before the rule
 *     paste_reviews { text }                             Google's review list
 *     review_pick  { match_id, route_stop_id }           Bray picks the customer
 *     review_confirm { match_id }                        one tap on a POSSIBLE match
 *     review_reject { match_id } · review_later { match_id }
 *     use_times    { driver_id }                         the times beat hours typed earlier
 *     pay          { driver_id, method?, include?, write_key }   PAID
 *     close        {}                                    CLOSE OUT DAY
 *
 * Ownership is not permission: Lyle can open anything; the close-out is Bray's on TODAY, and Lyle's only card is the cash one. */
import { handler, ok, badRequest, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { dayCloseout, setToldStart, setOfficialEnd, payDriver, closeOutDay, useTimes } from '../../_lib/day-closeout.mjs';
import { recordHandover } from '../../_lib/cash-handover.mjs';
import { pasteReviews, resolveReviewMatch, rejectReviewMatch, deferReviewMatch } from '../../_lib/review-paste.mjs';
import { grantReferral, revokeReferral } from '../../_lib/referral-bonus.mjs';
import { daysNeedingReview } from '../../_lib/day-review.mjs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const centsOf = (raw) => {
  if (raw === null || raw === undefined || raw === '') return null;
  const t = String(raw).replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return NaN;
  const [w, f = ''] = t.split('.');
  return Number(w) * 100 + Number((f + '00').slice(0, 2));
};

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date');
  if (!date) {
    const owed = await daysNeedingReview(db);
    return ok({ days_needing_closeout: owed, count: owed.length });
  }
  if (!DATE.test(date)) return badRequest('date=YYYY-MM-DD');
  const inc = url.searchParams.get('include');
  const include = inc === null ? undefined : inc.split(',').map((x) => x.trim()).filter((x) => DATE.test(x));
  return ok({ closeout: await dayCloseout(db, date, { sender: (actor && actor.identity) || 'BRAY', include }) });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const action = String(body.action || '').toLowerCase();
  const date = String(body.date || '');
  const identity = (actor && actor.identity) || 'operator';
  const needDate = () => (DATE.test(date) ? null : badRequest('date=YYYY-MM-DD is required'));
  const refuse = (r) => fail(r.code === 'NOT_A_DELIVERED_REFERRAL' || r.code === 'NO_SUCH_REVIEW' ? 404 : (/PAID|CHECKS|CHANGED/.test(String(r.code)) ? 409 : 400), r.code || 'REFUSED', r.message || 'Not done.', r.checks ? { checks: r.checks } : {});
  const view = async (extra = {}) => ok({ ...extra, closeout: await dayCloseout(db, date, { sender: identity, include: Array.isArray(body.include) ? body.include.filter((x) => DATE.test(x)) : undefined }) });

  if (action === 'handover') {
    const bad = needDate(); if (bad) return bad;
    const driverId = String(body.driver_id || '').trim();
    if (!driverId) return badRequest('driver_id is required');
    const given = body.amount_cents !== undefined && body.amount_cents !== null ? Number(body.amount_cents) : centsOf(body.amount);
    if (given !== null && !Number.isFinite(given)) return badRequest('How much did he hand over? Type it like 300 or 295.50.');
    const r = await recordHandover(db, { date, driverId, amountCents: given, by: identity, source: identity === 'OPERATOR' ? 'LYLE_TAP' : 'BRAY_ENTRY', writeKey: body.write_key || null });
    if (!r.ok) return refuse(r);
    return view({ handover: { amount_cents: r.amount_cents, expected_cents: r.expected_cents, matches: r.matches, short_cents: r.short_cents, over_cents: r.over_cents, already: !!r.already } });
  }
  if (action === 'referral') {
    const orderId = String(body.order_id || '').trim();
    if (!orderId) return badRequest('order_id is required');
    const r = body.on === false ? await revokeReferral(db, orderId) : await grantReferral(db, orderId, { by: identity });
    if (!r.ok) return refuse(r);
    const bad = needDate(); if (bad) return view().catch(() => ok({ referral: r }));
    return view({ referral: r });
  }
  if (action === 'paste_reviews') {
    const text = String(body.text || '');
    if (text.trim().length < 5) return badRequest('Paste Google’s review list first.');
    if (text.length > 120000) return badRequest('That is too much text to read at once. Paste fewer reviews.');
    const r = await pasteReviews(db, text, { by: identity });
    const bad = needDate(); if (bad) return ok({ pasted: r });
    return view({ pasted: r });
  }
  if (action === 'review_pick' || action === 'review_confirm' || action === 'review_reject' || action === 'review_later') {
    const matchId = String(body.match_id || '').trim();
    if (!matchId) return badRequest('match_id is required');
    let r;
    if (action === 'review_reject') r = await rejectReviewMatch(db, matchId, { by: identity });
    else if (action === 'review_later') r = await deferReviewMatch(db, matchId);
    else r = await resolveReviewMatch(db, matchId, { routeStopId: body.route_stop_id || null, orderId: body.order_id || null, by: identity });
    if (!r.ok) return refuse(r);
    const bad = needDate(); if (bad) return ok({ review: r });
    return view({ review: r });
  }

  const bad = needDate(); if (bad) return bad;
  const driverId = String(body.driver_id || '').trim();
  if (action === 'told_start') {
    if (!driverId) return badRequest('driver_id is required');
    const r = await setToldStart(db, { date, driverId, clock: body.clock === undefined || body.clock === '' ? null : String(body.clock), by: identity });
    if (!r.ok) return refuse(r);
    return view();
  }
  if (action === 'end') {
    if (!driverId) return badRequest('driver_id is required');
    const r = await setOfficialEnd(db, { date, driverId, mode: String(body.mode || 'CONFIRM'), clock: body.clock || null, pick: body.pick || null, by: identity });
    if (!r.ok) return refuse(r);
    return view();
  }
  if (action === 'use_times') {
    if (!driverId) return badRequest('driver_id is required');
    const r = await useTimes(db, { date, driverId, by: identity });
    if (!r.ok) return refuse(r);
    return view();
  }
  if (action === 'pay') {
    if (!driverId) return badRequest('driver_id is required');
    const r = await payDriver(db, date, driverId, { include: Array.isArray(body.include) ? body.include.filter((x) => DATE.test(x)) : undefined,
      method: String(body.method || 'VENMO').toUpperCase(), by: identity, writeKey: body.write_key || null });
    if (!r.ok) return refuse(r);
    return view({ paid: r });
  }
  if (action === 'close') {
    const r = await closeOutDay(db, date, { by: identity });
    if (!r.ok) return refuse(r);
    return view({ closed: r });
  }
  return badRequest('action must be one of: handover, told_start, end, referral, paste_reviews, review_pick, review_confirm, review_reject, review_later, use_times, pay, close');
});
