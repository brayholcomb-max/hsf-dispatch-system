/* POST /api/operator/confirm-reviewer — a person decides who a reviewer is.

   The lineage ladder fails closed whenever the evidence is ambiguous: two
   Google accounts can share a display name, and merging them moves a match, a
   thank-you and a $5 driver bonus onto the wrong person. When it fails closed
   somebody has to decide, and this is where that decision is recorded.

   5.0H.4 added `lineage_confirmed_by` and `lineage_confirmed_at` columns and
   nothing ever wrote to them, so `MATCHED_OPERATOR_CONFIRMED` was a rung of the
   ladder no real row could reach. This is the missing half.

   A confirmation is DURABLE: the poller reads it and stops re-deciding. That is
   the whole point — a person's answer must survive the next automatic pass, or
   the Operator is asked the same question every minute.

     GET  ?state=NEEDS_DECISION       → the rows waiting on a person
     POST { row_id, lineage_id, reason } → merge this row into that lineage
     POST { row_id, separate: true, reason } → confirm it is a different person */

import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { validateSourceIdentity } from '../../_lib/review-lineage.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);

  /* Rows a person has been asked about, and rows they have already settled. */
  const { results: waiting = [] } = await db.prepare(
    `SELECT id, spreadsheet_id, sheet_name, reviewer_name, confirmed_date, phone,
            related_customer, address_context, lineage_id, lineage_state, lineage_note,
            source_review_id, review_url
       FROM review_source_rows
      WHERE lineage_state IN ('AMBIGUOUS', 'NEEDS_REVIEW')
        AND lineage_confirmed_by IS NULL
      ORDER BY last_seen_at DESC LIMIT 100`
  ).all();

  const { results: settled = [] } = await db.prepare(
    `SELECT id, reviewer_name, confirmed_date, lineage_id,
            lineage_confirmed_by, lineage_confirmed_at
       FROM review_source_rows
      WHERE lineage_confirmed_by IS NOT NULL
      ORDER BY lineage_confirmed_at DESC LIMIT 50`
  ).all();

  /* What the sheet actually offers, said plainly rather than implied. */
  const withSourceId = await db.prepare(
    `SELECT COUNT(*) AS n FROM review_source_rows WHERE COALESCE(source_review_id, '') != ''`
  ).first();

  return ok({
    needs_decision: waiting,
    needs_decision_count: waiting.length,
    recently_settled: settled,
    source_identity: {
      rows_with_an_immutable_id: Number((withSourceId && withSourceId.n) || 0),
      available: Number((withSourceId && withSourceId.n) || 0) > 0,
      note: Number((withSourceId && withSourceId.n) || 0) > 0
        ? 'Some rows carry an immutable review id — those resolve without anybody deciding.'
        : 'The Reviewed Customers sheet has no Review ID or Review link column, so nothing ' +
          'on it is immutable. Every reviewer is identified from evidence that a person can ' +
          'retype, which is why ambiguity is sent here instead of guessed at. Adding such a ' +
          'column would remove most of these decisions.'
    }
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const rowId = String(body.row_id || '').trim();
  const reason = String(body.reason || '').trim();
  if (!rowId) return badRequest('row_id is required');
  if (reason.length < 4) {
    return badRequest('Say how you know. "Same person, she texted from that number" is ' +
      'evidence; a bare confirmation is not.');
  }

  const row = await db.prepare(`SELECT * FROM review_source_rows WHERE id = ?`).bind(rowId).first();
  if (!row) return notFound('No such review row');

  const ts = nowIso();
  const operatorId = (actor && actor.identity) || 'operator';
  const oldLineage = row.lineage_id;

  /* SEPARATE: this is genuinely a different person. The row keeps its own
     lineage and stops being asked about. */
  if (body.separate) {
    await db.batch([
      db.prepare(
        `UPDATE review_source_rows
            SET lineage_state = 'OK', lineage_note = ?,
                lineage_confirmed_by = ?, lineage_confirmed_at = ?
          WHERE id = ?`
      ).bind('Confirmed a different person: ' + reason, operatorId, ts, rowId),
      db.prepare(
        `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id,
           before_json, after_json, created_at)
         VALUES (?, 'OPERATOR', ?, 'REVIEWER_CONFIRMED_SEPARATE', 'review_source_row', ?, ?, ?, ?)`
      ).bind(newId('aud'), operatorId, rowId,
        JSON.stringify({ lineage_id: oldLineage, state: row.lineage_state }),
        JSON.stringify({ lineage_id: oldLineage, reason, confirmed_by: operatorId }), ts)
    ]);

    return ok({ confirmed: 'SEPARATE', row_id: rowId, lineage_id: oldLineage,
      confirmed_by: operatorId, confirmed_at: ts,
      note: 'Recorded as a different reviewer. The poller will not ask again.' });
  }

  /* MERGE: this row belongs to an existing lineage. */
  const targetLineage = String(body.lineage_id || '').trim();
  if (!targetLineage) {
    return badRequest('Either give the lineage_id this row belongs to, or say separate: true.');
  }

  const target = await db.prepare(
    `SELECT id, reviewer_name, review_event_id, source_review_id, review_url
       FROM review_source_rows
      WHERE lineage_id = ? AND spreadsheet_id = ? AND sheet_name = ? LIMIT 1`
  ).bind(targetLineage, row.spreadsheet_id, row.sheet_name).first();
  if (!target) return notFound('No reviewer on file with that lineage');

  /* A HUMAN CANNOT OVERRIDE THE SHEET'S OWN IMMUTABLE EVIDENCE. If both rows
     carry a VALIDATED review id or permalink and the two keys differ, they are
     two distinct Google reviews by definition — merging them would move a
     match, a thank-you and a bonus onto the wrong person no matter how sure
     the person clicking feels. Refused, with nothing written. */
  const rowKey = validateSourceIdentity(row).key;
  const targetKey = validateSourceIdentity(target).key;
  if (rowKey && targetKey && rowKey !== targetKey) {
    return badRequest('These two rows carry DIFFERENT review ids, so they are two ' +
      'different Google reviews and cannot be one person\u2019s single review. Nothing was ' +
      'merged. If one id is wrong, fix it in the sheet first.',
      { refusal: 'SOURCE_ID_CONFLICT', row_key: rowKey, target_key: targetKey });
  }

  await db.batch([
    db.prepare(
      `UPDATE review_source_rows
          SET lineage_id = ?, review_event_id = COALESCE(?, review_event_id),
              lineage_state = 'OK', lineage_note = ?,
              lineage_confirmed_by = ?, lineage_confirmed_at = ?
        WHERE id = ?`
    ).bind(targetLineage, target.review_event_id,
      'Confirmed as the same person as "' + target.reviewer_name + '": ' + reason,
      operatorId, ts, rowId),
    db.prepare(
      `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id,
         before_json, after_json, created_at)
       VALUES (?, 'OPERATOR', ?, 'REVIEWER_LINEAGE_CONFIRMED', 'review_source_row', ?, ?, ?, ?)`
    ).bind(newId('aud'), operatorId, rowId,
      JSON.stringify({ lineage_id: oldLineage, state: row.lineage_state }),
      JSON.stringify({ lineage_id: targetLineage, merged_with: target.reviewer_name,
                       reason, confirmed_by: operatorId }), ts)
  ]);

  return ok({
    confirmed: 'MERGED', row_id: rowId,
    old_lineage_id: oldLineage, lineage_id: targetLineage,
    merged_with: target.reviewer_name,
    confirmed_by: operatorId, confirmed_at: ts,
    note: 'Recorded as the same reviewer. The poller will not undo this.'
  });
});
