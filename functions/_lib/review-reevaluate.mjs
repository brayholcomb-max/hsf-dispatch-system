/* REVIEWS GET LOOKED AT AGAIN WHEN HSF LEARNS SOMETHING (P5C, 2026-09-20)
 *
 * THE BROKEN LIFECYCLE, precisely. All 168 review matches were decided on 2026-08-29, when HSF
 * had ZERO completed deliveries recorded, and not one has been reconsidered since — every single
 * one still carries `considered: 0`. The review source polls healthily every minute, so this was
 * not a sync failure.
 *
 * The cause is in the importer, and it is a good decision with a bad consequence. A row whose
 * SHEET FINGERPRINT is unchanged is skipped entirely, writing nothing — that is what keeps a
 * 500-row sheet polled once a minute from spending 720,000 D1 writes a day against a 100,000
 * limit. But the match decision does not depend on the sheet at all. It depends on HSF's
 * COMPLETED DELIVERIES, which is the side that actually moves. So a review could sit as
 * NO_CANDIDATE for ever while the very delivery it belongs to was recorded the next Saturday.
 *
 * THE FIX, without giving the write budget back. `review_matches.decided_candidates` records how
 * many completed deliveries existed when a row was last judged. If that number has not changed,
 * nothing can have changed about the answer and the row is skipped — no read of it, no write.
 * When it has changed, the row is re-judged, and even then a write happens only if the DECISION
 * is different. Steady state is one COUNT(*) per pass and zero row writes.
 *
 * WHAT IT WILL NOT TOUCH.
 *
 *   A HUMAN DECISION. `resolved_by` means a person settled this. Automatic evidence may
 *   disagree and say so, but it never overwrites them.
 *
 *   A REJECTED MATCH. Somebody said this review is not that delivery. Re-deciding it would
 *   re-ask a question that has been answered.
 *
 * It creates no matches, no bonuses and no obligations. It updates the decision on rows that
 * already exist, which is the whole job.
 */
import { decideMatch, shouldAutoMatch } from './review-match.mjs';

/* The completed deliveries a review could belong to. Same shape and same rules the importer
   uses, kept here so a re-evaluation and an import can never disagree about what a candidate
   is. */
export async function completedDeliveries(db) {
  const { results = [] } = await db.prepare(
    `SELECT s.id AS route_stop_id, s.order_id, r.driver_id, r.route_date,
            o.customer_name, o.phone, o.address, d.display_name AS driver_name
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE s.status = 'COMPLETE'
        AND COALESCE(s.data_mode, 'PRODUCTION') = 'PRODUCTION'
        /* A part of an Operator split that collected nothing is not where the review is credited (split-order-1). */
        /* COALESCE, or an ordinary stop (no snapshot, or no visit.split) makes this NULL and NOT NULL drops it: every
           normal delivery vanished from review matching (maps-cost-1 gate on the combined head, 11/7). */
        AND NOT COALESCE(json_valid(s.operational_snapshot_json)
                 AND COALESCE(json_extract(s.operational_snapshot_json, '$.visit.split'), 0) IN (1, 'true')
                 AND COALESCE(json_extract(s.operational_snapshot_json, '$.visit.final'), 0) IN (0, 'false'), 0)`
  ).all().catch(() => ({ results: [] }));
  return results;
}

/* WHAT THE SHEET SAID ABOUT THIS ROW. `decideMatch` reads the evidence, not the stored event, so
   the original mapped values are replayed from the source row rather than reconstructed. */
function evidenceFor(event, sourceRow) {
  return {
    reviewer_name: event.reviewer_name,
    related_customer: (sourceRow && sourceRow.related_customer) || event.related_customer || null,
    last_name: (sourceRow && sourceRow.last_name) || null,
    phone: (sourceRow && sourceRow.phone) || event.phone || null,
    address_context: (sourceRow && sourceRow.address_context) || event.address_context || null,
    confirmed_date: event.confirmed_date || null,
    review_date: event.review_date || null,
    rating: event.rating === null || event.rating === undefined ? null : event.rating
  };
}

export async function reevaluateMatches(db, { now, limit = 500 } = {}) {
  const candidates = await completedDeliveries(db);
  const n = candidates.length;

  /* THE WATERMARK IS PER ROW AND NEEDS NO GLOBAL STATE. A row judged against the same number of
     completed deliveries cannot have a different answer today. */
  const { results: stale = [] } = await db.prepare(
    `SELECT m.*, e.reviewer_name, e.related_customer, e.phone, e.address_context,
            e.confirmed_date, e.review_date, e.rating, e.source_row_id
       FROM review_matches m
       JOIN review_events e ON e.id = m.review_event_id
      WHERE m.resolved_by IS NULL
        AND m.status != 'REJECTED'
        /* A review pasted into the day close-out has its own lifecycle (review-paste.mjs: matched against the deliveries of
           the days before the review, and kept open until Bray resolves it). Judging it again by name alone would undo that. */
        AND COALESCE(e.source, '') <> 'GOOGLE_PASTE'
        /* Nor a review read from Google's API (google-reviews-feed.mjs): it is decided only against deliveries on or before
           its own date. decideMatch has no date rule, and an old review matched by name to a LATER delivery is the 8/29 trap. */
        AND COALESCE(e.source, '') <> 'GOOGLE_API'
        AND (m.decided_candidates IS NULL OR m.decided_candidates != ?)
      LIMIT ?`
  ).bind(n, limit).all().catch(() => ({ results: [] }));

  const out = { candidates: n, looked_at: stale.length, changed: 0, now_matched: 0,
                now_possible: 0, still_unmatched: 0 };
  if (!stale.length) return out;

  const rowIds = stale.map((r) => r.source_row_id).filter(Boolean);
  const sourceRows = new Map();
  if (rowIds.length) {
    const marks = rowIds.map(() => '?').join(',');
    const { results = [] } = await db.prepare(
      `SELECT id, related_customer, last_name, phone, address_context
         FROM review_source_rows WHERE id IN (${marks})`).bind(...rowIds).all().catch(() => ({ results: [] }));
    for (const r of results) sourceRows.set(r.id, r);
  }

  for (const m of stale) {
    const decision = decideMatch({
      review: m,
      evidence: evidenceFor(m, sourceRows.get(m.source_row_id)),
      candidates,
      existingMatch: m
    });
    const nextOrder = decision.candidate ? decision.candidate.order_id : null;
    const nextStatus = shouldAutoMatch(decision.confidence) ? 'MATCHED' : 'NEEDS_REVIEW';

    if (nextOrder) { if (nextStatus === 'MATCHED') out.now_matched++; else out.now_possible++; }
    else out.still_unmatched++;

    /* ONLY WRITE A DIFFERENT ANSWER. `decided_candidates` still has to move even when the
       decision is identical, or the row would be re-judged on every pass for ever — so an
       unchanged answer writes exactly that one number and nothing else. */
    const same = nextOrder === m.order_id && decision.confidence === m.confidence &&
                 nextStatus === m.status;
    if (same) {
      await db.prepare(
        `UPDATE review_matches SET decided_candidates = ?, decided_at = ? WHERE id = ?`
      ).bind(n, now, m.id).run().catch(() => null);
      continue;
    }

    out.changed++;
    await db.prepare(
      `UPDATE review_matches
          SET order_id = ?, route_stop_id = ?, driver_id = ?, status = ?, confidence = ?,
              evidence_json = ?, resolved_at = ?, decided_candidates = ?, decided_at = ?
        WHERE id = ?`
    ).bind(
      nextOrder,
      decision.candidate ? decision.candidate.route_stop_id : null,
      decision.candidate ? decision.candidate.driver_id : null,
      nextStatus, decision.confidence,
      JSON.stringify({ reasons: decision.reasons, considered: decision.considered,
                       reevaluated_at: now, evidence_seen: evidenceFor(m, sourceRows.get(m.source_row_id)) }),
      nextStatus === 'MATCHED' ? now : null,
      n, now, m.id
    ).run().catch(() => null);
  }
  return out;
}

/* HOW MANY REVIEWS ARE OWED ANOTHER LOOK, without doing the work. Cheap enough for a screen. */
export async function pendingReevaluation(db) {
  const n = (await completedDeliveries(db)).length;
  const row = await db.prepare(
    `SELECT COUNT(*) AS n FROM review_matches m
      WHERE m.resolved_by IS NULL AND m.status != 'REJECTED'
        AND NOT EXISTS (SELECT 1 FROM review_events e WHERE e.id = m.review_event_id AND e.source = 'GOOGLE_API')
        AND (m.decided_candidates IS NULL OR m.decided_candidates != ?)`
  ).bind(n).first().catch(() => null);
  return { candidates: n, owed_a_look: Number((row && row.n) || 0) };
}

/* CAN THIS SOURCE EVER PAY ANYBODY? (P5C, 2026-09-20)
 *
 * The owner asked how many reviews can be credited to a driver. The answer was none, and the
 * reason was not a matching failure — it was a MISSING COLUMN. HSF looks for a rating under
 * 'rating', 'stars', 'score' and 'star rating', and the sheet has none of them; the only date
 * column is a confirmation date holding one bulk value on all 168 rows.
 *
 * A health line saying HEALTHY was true and useless: the sync was perfect and the data could
 * never produce a bonus. So health now answers the question that matters — is what arrives
 * ENOUGH — and names the exact column to add when it is not. */
export async function reviewSourceTruth(db) {
  const row = await db.prepare(
    `SELECT COUNT(*) AS n,
            SUM(CASE WHEN rating IS NOT NULL THEN 1 ELSE 0 END) AS with_rating,
            SUM(CASE WHEN review_date_basis = 'REAL' THEN 1 ELSE 0 END) AS with_real_date,
            SUM(CASE WHEN review_date_basis = 'CONFIRMED_ONLY' THEN 1 ELSE 0 END) AS confirmed_only,
            COUNT(DISTINCT confirmed_date) AS distinct_confirmed
       FROM review_events`).first().catch(() => null);

  const n = Number((row && row.n) || 0);
  const withRating = Number((row && row.with_rating) || 0);
  const withRealDate = Number((row && row.with_real_date) || 0);
  const distinctConfirmed = Number((row && row.distinct_confirmed) || 0);

  const missing = [];
  if (n && !withRating) missing.push({ field: 'rating', column: 'Rating',
    why: 'The business rule is a five-star review. Without a star, no bonus can be decided at all.' });
  if (n && !withRealDate) missing.push({ field: 'review_date', column: 'Review Date',
    why: 'The day the review was written. It is the strongest corroboration after a phone ' +
      'number, and HSF currently has none.' });

  return {
    reviews: n,
    with_rating: withRating,
    with_real_date: withRealDate,
    confirmed_only: Number((row && row.confirmed_only) || 0),
    /* ONE BULK VALUE ON EVERY ROW IS THE SIGNATURE OF A DATE NOBODY FILLED IN PER REVIEW. */
    one_bulk_confirmed_date: n > 1 && distinctConfirmed === 1,
    missing_fields: missing,
    can_ever_pay: n > 0 && withRating > 0,
    ...(await pendingReevaluation(db))
  };
}

export function sourceTruthWords(t) {
  if (!t || !t.reviews) return 'No reviews have been imported yet.';
  if (t.can_ever_pay) {
    return t.reviews + ' reviews · ' + t.with_rating + ' carry a star rating · ' +
      t.with_real_date + ' carry a real review date.';
  }
  const cols = t.missing_fields.map((m) => '"' + m.column + '"').join(' and ');
  return t.reviews + ' reviews arrive cleanly and NONE of them can ever credit a driver, ' +
    'because the sheet has no ' + cols + ' column. The sync is not broken — the data is ' +
    'incomplete.' + (t.one_bulk_confirmed_date
      ? ' Every row also shares one confirmation date, which is not a review date.' : '');
}
