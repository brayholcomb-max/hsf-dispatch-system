/* /api/operator/legacy-links — LEGACY LINKAGE 1: write the owner's approved link decisions.

   Design: docs/LEGACY_LINKAGE_1_DESIGN.md. The rows arrive already PLANNED, by
   functions/_lib/legacy-linkage.mjs planImport() run locally against the private review
   evidence (scripts/legacy-linkage-import.mjs). This endpoint never receives a raw export,
   a review queue or a ledger snapshot: only ledger evidence rows, identities and links.

   POST { batch_id, decisions_sha256, decisions_export, approved_sha256?,
          rows: { ledger_rows[], identities[], links[] }, dry_run: true | false, bookmark? }

     decisions_export is the owner's decision export itself (keys, refs and decisions; the strict
       parser refuses any other field, so no name or phone can ride in it). It must hash to
       decisions_sha256, and every link and identity must answer to a decision in it.
     approved_sha256 BINDS THE APPLY TO WHAT THE OWNER APPROVED: dry_run false is refused (403,
       nothing written) unless it is present and equal to decisions_sha256. The importer sets it
       only from an explicit --approved-sha flag, never from the file it is sending.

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

   CONCURRENCY. Two applies of the same batch at once: the database serialises the two batches,
   the second finds every row present and inserts nothing (ON CONFLICT DO NOTHING), and says
   no_op. The audit row has a deterministic id per batch, so an applied batch has exactly ONE
   audit row, written by whichever apply committed first; later and concurrent no-op applies add
   none. (After an audited rollback the batch is a new generation and its next apply is audited.) A concurrent DIFFERENT change (a rival ledger row at the same snapshot position landing
   between this request's checks and its batch) makes this batch fail inside the transaction
   (unique position, then the link's foreign key), so it rolls back whole and is refused (409).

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

import { handler, ok, badRequest, conflict, fail, readJson, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { nowIso } from '../../_lib/db.mjs';
import { validateLegacyLinkRows, parseDecisions, LEDGER_COLUMNS, IDENTITY_COLUMNS, LINK_COLUMNS } from '../../_lib/legacy-linkage.mjs';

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

  if (typeof body.decisions_export !== 'string') return badRequest('decisions_export (the owner\'s decision export) is required', { applied: false });
  let exportDoc;
  try { exportDoc = parseDecisions(body.decisions_export); }
  catch (e) { return badRequest(String(e.message).split('\n')[0], { applied: false }); }
  const approved = /^[0-9a-f]{64}$/.test(String(body.approved_sha256 || '')) && body.approved_sha256 === body.decisions_sha256;

  const before = await loadExisting(db);
  const v = validateLegacyLinkRows(body, before, exportDoc);
  if (v.fatal) return badRequest(v.fatal, { applied: false });
  const answer = { batch_id: body.batch_id, decisions_sha256: body.decisions_sha256, approved, counts: v.counts, problems: v.problems };
  if (dryRun) return ok({ dry_run: true, applied: false, outcome: 'PREVIEW', ...answer });
  if (!approved) {
    return fail(403, 'NOT_APPROVED', 'Nothing was written: an apply must carry approved_sha256 equal to decisions_sha256, the ' +
      'hash of the decision export the owner approved.', { dry_run: false, applied: false, outcome: 'REFUSED', ...answer });
  }
  /* THE CHECK RUNS INSIDE THE APPLY, against the database as it is now, never on the strength of
     an earlier preview. */
  if (v.problems.length) {
    return conflict('Nothing was written: ' + v.problems.length + ' record(s) are stale, conflicting or invalid. ' +
      'Re-plan against the current evidence and send again.', { dry_run: false, applied: false, outcome: 'REFUSED', ...answer });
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
  const tableOf = stmts.map((_, i) => i);   /* statement index -> table key, filled below */
  {
    let i = 0;
    for (const [key] of TABLES) for (const r of body.rows[key]) if (v.status[key][r.id] === 'NEW') tableOf[i++] = key;
  }
  /* ONE audit row per applied batch: a deterministic id, so a concurrent or later no-op apply of
     the same batch cannot add a second one. The id carries the batch's rollback generation, so
     an apply after an audited rollback (rollbackSql) records itself again. */
  const generation = Number((await db.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'LEGACY_LINKS_ROLLBACK' AND entity_id = ?`)
    .bind(body.batch_id).first('n')) || 0);
  stmts.push(db.prepare(`INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
                         VALUES (?, 'OPERATOR', ?, 'LEGACY_LINKS_IMPORT', 'legacy_link_batch', ?, NULL, ?, ?) ON CONFLICT DO NOTHING`)
    .bind('aud_' + body.batch_id + '_g' + generation, (actor && actor.identity) || 'OPERATOR', body.batch_id,
      JSON.stringify({ decisions_sha256: body.decisions_sha256, approved_sha256: body.approved_sha256, bookmark: body.bookmark || null,
        new: v.counts.new, present: v.counts.present }), nowIso()));
  /* TEST CONTROLS ONLY (absent in production): widen the gap between the checks and the batch, or
     fail the batch after every insert, so the suites can prove what a race or a crash leaves. */
  const controls = testControlsEnabled(context.env);
  const pauseMs = controls ? Number(context.request.headers.get('X-HSF-Test-Pause-Ms') || 0) : 0;
  if (pauseMs > 0) await new Promise((r) => setTimeout(r, Math.min(pauseMs, 5000)));
  if (controls && String(context.request.headers.get('X-HSF-Test-Fail-At') || '').toUpperCase() === 'END') {
    stmts.push(db.prepare('INSERT INTO customer_identities (id) VALUES (NULL)'));
  }
  let results;
  try { results = await db.batch(stmts); }
  catch (err) {
    /* The batch is one transaction: nothing of it was written. Say so, and prove it. */
    const after = await loadExisting(db);
    const inBatch = Object.fromEntries(TABLES.map(([key]) => [key, after[key].filter((x) => x.import_batch === body.batch_id).length]));
    /* Name what changed: the same checks, against the database as it is after the rollback. */
    const now = validateLegacyLinkRows(body, after, exportDoc);
    return conflict('Nothing was written: the database changed while this apply was running, and the whole batch was rolled back. ' +
      'Re-plan and send again.', { dry_run: false, applied: false, outcome: 'REFUSED_ROLLED_BACK', rolled_back: true,
      cause: String((err && err.message) || err).slice(0, 200), ...answer, problems: now.problems || [], read_back: { in_batch: inBatch } });
  }
  const inserted = { ledger_rows: 0, identities: 0, links: 0 };
  (results || []).forEach((res, i) => { const key = tableOf[i]; if (typeof key === 'string') inserted[key] += Number((res && res.meta && res.meta.changes) || 0); });

  /* READ BACK: every requested row is in the database, and what this batch added. */
  const after = await loadExisting(db);
  const readBack = {};
  for (const [key] of TABLES) {
    const ids = new Set(after[key].map((x) => x.id));
    readBack[key] = {
      requested: body.rows[key].length,
      in_database: body.rows[key].filter((r) => ids.has(r.id)).length,
      inserted_by_this_call: inserted[key],
      in_batch: after[key].filter((x) => x.import_batch === body.batch_id).length,
      total: after[key].length
    };
  }
  readBack.links_by_state = after.links.filter((x) => x.import_batch === body.batch_id)
    .reduce((m, x) => (m[x.state] = (m[x.state] || 0) + 1, m), {});
  const missing = TABLES.reduce((n, [key]) => n + readBack[key].requested - readBack[key].in_database, 0);
  const insertedTotal = inserted.ledger_rows + inserted.identities + inserted.links;
  /* The truth about this call: it wrote the batch, or it found the batch already complete. */
  return ok({ dry_run: false, applied: true, no_op: insertedTotal === 0, outcome: insertedTotal === 0 ? 'ALREADY_COMPLETE' : 'APPLIED',
    inserted, ...answer, read_back: readBack, missing,
    audit_rows_for_batch: Number((await db.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'LEGACY_LINKS_IMPORT' AND entity_id = ?`)
      .bind(body.batch_id).first('n')) || 0) });
});
