/* POST /api/operator/test-seed — build a legacy-shaped row that only a
   migration could otherwise have produced.

   WHY THIS EXISTS. Requirement 5 of the review-integrity contract is that a
   pre-0012 row — one with no `identity_key` and no lineage — must be ADOPTED by
   the next poll rather than duplicated. There is no way to create such a row
   through the normal API, because the normal API has written lineage since
   0013. Testing it by hand against a database somebody happened to have the
   right rows in is exactly the kind of "passes because of a leftover" that this
   pass has already had to fix twice.

   WHY IT IS SAFE TO SHIP.

     * It needs a full Operator token. A bridge secret cannot reach it.
     * It refuses any spreadsheet id that is not obviously a test fixture. The
       real "Reviewed Customers" sheet can never be written by this endpoint,
       whatever is posted to it.
     * It writes exactly one row shape, into one table, with no matching, no
       thank-you, no bonus and no customer contact.
     * Every row it writes is tagged, so `GET` can list them and `DELETE` can
       remove all of them — which is how the suite proves it left nothing
       behind.

   It creates nothing a customer or a driver could ever see. */

import { handler, ok, badRequest, forbidden, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { nowIso, audit } from '../../_lib/db.mjs';

/* The real sheets, which this endpoint must never be able to write into. A
   deny-list would be the wrong shape here: a new production sheet added later
   would silently become writable. This is an allow-shape instead — the id has
   to look like something a test made up. */
function isTestFixtureSheet(id) {
  const s = String(id || '');
  if (!s) return false;
  if (/^1[A-Za-z0-9_-]{20,}$/.test(s)) return false;      // a real Google file id
  return /^(integrity|fixture|test|local)[-_]/i.test(s);
}

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const kind = String(body.kind || '').toUpperCase();
  if (kind !== 'LEGACY_REVIEW_ROW') {
    return badRequest('kind must be LEGACY_REVIEW_ROW — this endpoint seeds one fixture shape only');
  }

  const spreadsheetId = String(body.spreadsheet_id || '').trim();
  if (!isTestFixtureSheet(spreadsheetId)) {
    return forbidden('That does not look like a test fixture sheet. This endpoint cannot ' +
      'write into a real spreadsheet, and refusing is the whole point of it.');
  }

  const id = String(body.id || '').trim();
  if (!id) return badRequest('id is required');

  const ts = nowIso();
  /* Deliberately written the way 0011 wrote rows: NO identity_key, NO lineage
     columns. `lineage_id` is set to the row's own id because that is exactly
     what migration 0013's backfill does — the fixture has to look like a
     migrated row, not like an impossible one. */
  await db.prepare(
    `INSERT INTO review_source_rows
       (id, spreadsheet_id, sheet_name, row_number, row_fingerprint, raw_json,
        reviewer_name, confirmed_date, lineage_id, name_key, date_key, lineage_state,
        first_imported_at, last_seen_at, update_count)
     VALUES (?, ?, ?, ?, 'legacy-fixture', '{}', ?, ?, ?, ?, ?, 'OK', ?, ?, 0)
     ON CONFLICT(id) DO NOTHING`
  ).bind(id, spreadsheetId, String(body.sheet_name || 'Reviewed Customers'),
    Number(body.row_number) || null,
    String(body.reviewer_name || ''), String(body.confirmed_date || ''),
    id,
    String(body.reviewer_name || '').trim().toLowerCase().replace(/\s+/g, ' '),
    String(body.confirmed_date || '').trim().toLowerCase(),
    ts, ts).run();

  await audit(db, {
    actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator',
    action: 'TEST_FIXTURE_SEED', entityType: 'review_source_row', entityId: id,
    after: { spreadsheet_id: spreadsheetId, kind }
  });

  return ok({ seeded: true, id, spreadsheet_id: spreadsheetId, lineage_id: id });
});

/* What this endpoint has created, so a suite can prove it cleaned up. */
export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const { results = [] } = await db.prepare(
    `SELECT id, spreadsheet_id, reviewer_name FROM review_source_rows
      WHERE row_fingerprint = 'legacy-fixture'`
  ).all();
  return ok({ fixtures: results, count: results.length });
});

export const onRequestDelete = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const res = await db.prepare(
    `DELETE FROM review_source_rows WHERE row_fingerprint = 'legacy-fixture'`
  ).run();
  return ok({ removed: (res.meta && res.meta.changes) || 0 });
});
