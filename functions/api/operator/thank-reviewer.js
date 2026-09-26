/* /api/operator/thank-reviewer — the private thank-you a reviewer gets.

   Separate from replying publicly on Google, and separate from the delivery
   conversation. The app writes the text; the Operator reads it, sends it from
   Messages, and confirms. Nothing is sent automatically.

   Two guards worth stating plainly:
     * a thank-you is only OFFERED when the reviewer is matched to a customer
       AND there is a real phone number. Never a guessed number.
     * one thank-you per review, ever. Thanking someone twice for the same
       review is exactly the kind of small wrongness that makes a business feel
       automated.

     GET             → who is owed a thank-you, with draft text
     POST { review_event_id, action }  → record SENT or ALREADY_HANDLED */

import { handler, ok, badRequest, notFound, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { normalizePhone } from '../../_lib/canonical.mjs';
import { thankYouText, serviceFollowUpText, isCritical } from '../../_lib/review-match.mjs';
import { discharge } from '../../_lib/obligations.mjs';
import { salutationOrNull, LAST_NAME_NEEDED_WORDS } from '../../_lib/customer-name.mjs';

async function pending(db) {
  const { results = [] } = await db.prepare(
    `SELECT re.id, re.reviewer_name, re.rating, re.review_date,
            re.phone AS sheet_phone, re.related_customer,
            m.status AS match_status, m.confidence, m.order_id, m.driver_id,
            o.customer_name, o.title AS customer_title, o.phone AS order_phone,
            d.display_name AS driver_name,
            (SELECT COUNT(*) FROM review_thankyous t WHERE t.review_event_id = re.id) AS thanked
       FROM review_events re
       LEFT JOIN review_matches m ON m.review_event_id = re.id
       LEFT JOIN orders o ON o.id = m.order_id
       LEFT JOIN drivers d ON d.id = m.driver_id
      ORDER BY re.imported_at DESC`
  ).all();
  return results;
}

export const onRequestGet = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;

  const rows = await pending(db);
  const due = [], needMatch = [], done = [];

  for (const r of rows) {
    const phone = String(r.sheet_phone || r.order_phone || '').trim();
    const matched = r.match_status === 'MATCHED';
    const critical = isCritical(r);
    const who = r.customer_name || r.related_customer || r.reviewer_name;

    if (Number(r.thanked) > 0) {
      done.push({ review_event_id: r.id, reviewer_name: r.reviewer_name, customer_name: r.customer_name });
      continue;
    }
    if (!matched || !normalizePhone(phone)) {
      needMatch.push({
        review_event_id: r.id, reviewer_name: r.reviewer_name,
        related_customer: r.related_customer,
        confidence: r.confidence,
        why: !matched
          ? 'Not linked to a delivery yet.'
          : 'No phone number on file, so there is nobody to text.'
      });
      continue;
    }
    due.push({
      review_event_id: r.id,
      reviewer_name: r.reviewer_name,
      customer_name: r.customer_name,
      /* For the Operator's card only. The text itself is addressed Mr. + last name. */
      customer_first_name: String(who || '').trim().split(/\s+/)[0] || 'there',
      phone,
      rating: r.rating,
      review_date: r.review_date,
      driver_name: r.driver_name,
      critical,
      /* A poor review never gets the cheerful template. */
      suggested_text: critical ? serviceFollowUpText(who, actor, r.customer_title)
                               : thankYouText(who, actor, r.customer_title),
      /* MR. + LAST NAME OR NO DRAFT (owner rule 2026-09-25). */
      last_name_needed: !salutationOrNull(who, { title: r.customer_title }),
      blocked_reason: salutationOrNull(who, { title: r.customer_title }) ? null : LAST_NAME_NEEDED_WORDS,
      kind: critical ? 'SERVICE_FOLLOW_UP' : 'THANK_YOU'
    });
  }

  return ok({
    due, due_count: due.length,
    needs_match: needMatch, needs_match_count: needMatch.length,
    already_thanked: done.length,
    note: 'A private text, separate from replying to the review on Google. ' +
      'Nothing is offered for a reviewer we cannot confidently reach.'
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const reviewId = String(body.review_event_id || '').trim();
  if (!reviewId) return badRequest('review_event_id is required');
  const action = String(body.action || 'SENT').toUpperCase();
  if (['SENT', 'ALREADY_HANDLED'].indexOf(action) === -1) {
    return badRequest('action must be SENT or ALREADY_HANDLED');
  }

  const review = await db.prepare(`SELECT * FROM review_events WHERE id = ?`).bind(reviewId).first();
  if (!review) return notFound('No such review');

  /* Idempotent by design — the unique index would refuse a second row anyway,
     but answering cleanly is nicer than an error. */
  const already = await db.prepare(
    `SELECT * FROM review_thankyous WHERE review_event_id = ?`
  ).bind(reviewId).first();
  if (already) {
    return ok({
      recorded: false, already: true, thankyou_id: already.id,
      sent_at: already.sent_at, sent_by: already.sent_by
    });
  }

  const match = await db.prepare(
    `SELECT m.*, o.customer_name, o.phone FROM review_matches m
       LEFT JOIN orders o ON o.id = m.order_id WHERE m.review_event_id = ?`
  ).bind(reviewId).first();

  /* THE SERVER DECIDES, NOT THE BUTTON.

     The list endpoint and the UI both hide the send action for a reviewer who
     is unmatched or has no phone — but a hidden button is not authorization.
     Anyone holding an Operator token could POST a review id directly, and
     recording "SENT" for a person nobody identified would put a false fact in
     the record and close an obligation that was never met.

     ALREADY_HANDLED is deliberately narrower than SENT: it says a human dealt
     with this some other way. It closes the obligation and it fabricates
     nothing — no phone, no match, no bonus, no delivery outcome — so it is
     allowed even when the reviewer could not be identified. */
  if (action === 'SENT') {
    const usablePhone = normalizePhone(
      (match && match.phone) || review.phone || ''
    );
    if (!match || match.status !== 'MATCHED') {
      return badRequest('This reviewer is not matched to a customer yet, so a thank-you ' +
        'cannot be recorded as sent. Match them first, or use ALREADY HANDLED.');
    }
    if (!usablePhone || usablePhone.length < 10) {
      return badRequest('There is no usable phone number for this reviewer, so there is ' +
        'nothing a thank-you could have been sent to. Use ALREADY HANDLED instead.');
    }
  }

  const ts = nowIso();
  const id = newId('rtk');
  await db.prepare(
    `INSERT INTO review_thankyous
       (id, review_event_id, order_id, customer_name, phone, body_text, channel, status, sent_at, sent_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, reviewId, match ? match.order_id : null,
    match ? match.customer_name : null,
    match ? match.phone : (review.phone || null),
    body.body_text || null,
    action === 'ALREADY_HANDLED' ? (body.channel || 'CALL') : (body.channel || 'SMS'),
    action, ts, actor.identity).run();

  await discharge(db, {
    type: 'THANK_REVIEWER', entityType: 'review_event', entityId: reviewId,
    by: actor.identity, evidence: id
  });
  await discharge(db, {
    type: 'REVIEW_SERVICE_FOLLOW_UP', entityType: 'review_event', entityId: reviewId,
    by: actor.identity, evidence: id
  });

  await audit(db, {
    actorType: 'OPERATOR', actorId: actor.identity, action: 'REVIEW_THANKYOU_' + action,
    entityType: 'review_event', entityId: reviewId, after: { thankyou_id: id }
  });

  return ok({ recorded: true, thankyou_id: id, action, sent_at: ts, sent_by: actor.identity });
});
