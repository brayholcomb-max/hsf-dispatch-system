/* /api/operator/legacy-links — LEGACY LINKAGE 1: write the owner's approved link decisions.

   Design: docs/LEGACY_LINKAGE_1_DESIGN.md. The rows arrive already PLANNED, by
   functions/_lib/legacy-linkage.mjs planImport() run locally against the private review
   evidence (scripts/legacy-linkage-import.mjs). This endpoint never receives a raw export,
   a review queue or a ledger snapshot: only ledger evidence rows, identities and links.

   POST { batch_id, decisions_sha256, rows: { ledger_rows[], identities[], links[] },
          dry_run: true | false, bookmark? }

     dry_run (the default; only a literal false writes): every lock is checked and the answer
       says what would be inserted, what is already present, and every problem, by record.
     dry_run false: the same checks, then ONE db.batch (atomic): INSERT ... ON CONFLICT DO
       NOTHING for the new rows, plus one audit_log row for the batch. Then the rows are read
       back and counted.

   THE LOCKS (validateLegacyLinkRows, the same code the suite runs):
     DECISION  a link's state is exactly its owner-confirmed decision: YES -> CONFIRMED,
               REVIEW -> LATER, NO -> REJECTED. Nothing else is accepted.
     EVIDENCE  a link's ledger fingerprint must be a ledger row in the same request. A ledger row
               whose snapshot position already holds a different fingerprint is STALE, and so is
               every link on it; so is a link whose phone and submission already point at a
               different ledger row.

   ALL OR NOTHING. If any record is stale, conflicting or invalid when the write is asked for,
   NOTHING is written, and the answer names every record and why. The owner approved an exact
   set of decisions; importing the rest of it without the stale record would be a set nobody
   approved. The remedy is to re-plan against the current evidence, re-check the counts and
   send again. Behind the check, the schema holds the same line inside the transaction: a ledger
   row at a taken snapshot position is not inserted (UNIQUE), so a link on it fails its foreign
   key and the whole batch rolls back.

   WRITES ONLY legacy_ledger_rows, customer_identities, purchase_evidence_links and one
   audit_log row. Never an order, payment, revenue entry, message, consent event or reorder.
   The answer never contains a name or a phone. */

import { handler, ok, badRequest, conflict, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { auditStatement } from '../../_lib/db.mjs';
import { validateLegacyLinkRows, LEDGER_COLUMNS, IDENTITY_COLUMNS, LINK_COLUMNS } from '../../_lib/legacy-linkage.mjs';

const TABLES = [
  ['ledger_rows', 'legacy_ledger_rows', LEDGER_COLUMNS],
  ['identities', 'customer_identities', IDENTITY_COLUMNS],
  ['links', 'purchase_evidence_links', LINK_COLUMNS]
];

async function loadExisting(db) {
  const out = {};
  for (const [key, table] of TABLES) out[key] = (await db.prepare(`SELECT * FROM ${table}`).all()).results || [];
  return out;
}

export const onRequestPost = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  if (body.dry_run !== undefined && typeof body.dry_run !== 'boolean') return badRequest('dry_run must be true or false');
  const dryRun = body.dry_run !== false;
  if (body.bookmark !== undefined && !/^[A-Za-z0-9-]{1,120}$/.test(String(body.bookmark))) return badRequest('bookmark is not a Time Travel bookmark');

  const before = await loadExisting(db);
  const v = validateLegacyLinkRows(body, before);
  if (v.fatal) return badRequest(v.fatal, { applied: false });
  const answer = { batch_id: body.batch_id, decisions_sha256: body.decisions_sha256, counts: v.counts, problems: v.problems };
  if (dryRun) return ok({ dry_run: true, applied: false, ...answer });
  if (v.problems.length) {
    return conflict('Nothing was written: ' + v.problems.length + ' record(s) are stale, conflicting or invalid. ' +
      'Re-plan against the current evidence and send again.', { dry_run: false, applied: false, ...answer });
  }

  /* ONE atomic batch: evidence first (links reference it), then identities, then links. */
  const stmts = [];
  for (const [key, table, cols] of TABLES) {
    for (const r of body.rows[key]) {
      if (v.status[key][r.id] !== 'NEW') continue;
      stmts.push(db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) ON CONFLICT DO NOTHING`)
        .bind(...cols.map((c) => (r[c] === undefined ? null : r[c]))));
    }
  }
  stmts.push(auditStatement(db, {
    actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'OPERATOR', action: 'LEGACY_LINKS_IMPORT',
    entityType: 'legacy_link_batch', entityId: body.batch_id,
    after: { decisions_sha256: body.decisions_sha256, bookmark: body.bookmark || null, new: v.counts.new, present: v.counts.present }
  }));
  await db.batch(stmts);

  /* READ BACK: every requested row is in the database, and what this batch added. */
  const after = await loadExisting(db);
  const readBack = {};
  for (const [key] of TABLES) {
    const ids = new Set(after[key].map((x) => x.id));
    readBack[key] = {
      requested: body.rows[key].length,
      in_database: body.rows[key].filter((r) => ids.has(r.id)).length,
      new_rows: after[key].length - before[key].length,
      in_batch: after[key].filter((x) => x.import_batch === body.batch_id).length,
      total: after[key].length
    };
  }
  readBack.links_by_state = after.links.filter((x) => x.import_batch === body.batch_id)
    .reduce((m, x) => (m[x.state] = (m[x.state] || 0) + 1, m), {});
  const missing = TABLES.reduce((n, [key]) => n + readBack[key].requested - readBack[key].in_database, 0);
  return ok({ dry_run: false, applied: true, inserted_statements: stmts.length - 1, ...answer, read_back: readBack, missing });
});
