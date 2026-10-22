/* /api/operator/review-feed — THE AUTOMATIC GOOGLE REVIEW FEED (review-feed-1, owner 2026-10-21).
 *
 *   GET                         { status }  "Google reviews: connected, last checked 3 min ago" | "not connected"
 *   GET ?review_event_id=X      { status, choices }  the deliveries "Someone else" can pick from (never one after the review)
 *
 *   POST { action: 'check' }                                  "Check reviews now": one fetch, at most once a minute
 *   POST { action: 'yes',  review_event_id }                   the card's customer is right: mark, match, $5 for five stars
 *   POST { action: 'pick', review_event_id, route_stop_id }    "Someone else": this delivery instead
 *   POST { action: 'no',   review_event_id }                   not that customer: the card closes, nothing is marked or paid
 *
 * The fetching, matching and money rules are all in _lib/google-reviews-feed.mjs. This file only reads and routes. */
import { handler, ok, badRequest, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { feedStatus, syncGoogleReviews, choicesFor, confirmFeedMatch, rejectFeedMatch } from '../../_lib/google-reviews-feed.mjs';

const refuse = (r) => fail(r.code === 'NO_SUCH_REVIEW' ? 404 : (r.code === 'REVIEW_BEFORE_DELIVERY' ? 409 : 400), r.code || 'REFUSED', r.message || 'Not done.');

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const status = await feedStatus(db, context.env);
  const id = new URL(context.request.url).searchParams.get('review_event_id');
  if (!id) return ok({ status });
  const c = await choicesFor(db, id);
  if (!c.ok) return refuse(c);
  return ok({ status, ...c });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const action = String(body.action || '').toLowerCase();
  const by = (actor && actor.identity) || 'operator';

  if (action === 'check') {
    const r = await syncGoogleReviews(db, context.env, { trigger: 'MANUAL' });
    return ok({ result: r, status: await feedStatus(db, context.env) });
  }
  const id = String(body.review_event_id || '').trim();
  if (!id) return badRequest('review_event_id is required');
  let r;
  if (action === 'yes') r = await confirmFeedMatch(db, id, { by });
  else if (action === 'pick') {
    const stop = String(body.route_stop_id || '').trim();
    if (!stop) return badRequest('route_stop_id is required');
    r = await confirmFeedMatch(db, id, { routeStopId: stop, by });
  } else if (action === 'no') r = await rejectFeedMatch(db, id, { by });
  else return badRequest('action must be check, yes, pick or no');
  if (!r.ok) return refuse(r);
  return ok({ review: r });
});
