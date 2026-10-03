/* /api/reviews/bridge — the living "Reviewed Customers" sheet, synced.

   Posted by the same one-minute Apps Script that feeds order intake, with the
   same bridge secret. Reviews are customer-relationship work, not delivery
   infrastructure: this stalling must never block a Saturday.

   THE HARD PART is that this sheet is edited, not just appended. A row often
   starts as a Google display name and gains the customer, the phone, the
   household context and the driver credit later. So a re-post of an existing
   row must STRENGTHEN what we know without creating a second review — and must
   never let an automatic guess overwrite a match a person already confirmed.

     POST { spreadsheet_id, sheet_name, rows: [{ row_number, values }] }
     GET  → what has been synced, and what still needs a human */

import { handler, ok, badRequest, unauthorized, requireDb, readJson } from '../../_lib/http.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { sha256Hex } from '../../_lib/auth.mjs';
import { reevaluateMatches } from '../../_lib/review-reevaluate.mjs';
import {
  decideMatch, shouldAutoMatch, isStronger, normalizeName, isCritical
} from '../../_lib/review-match.mjs';
import {
  resolveLineage, LINEAGE, nameKey, dateKey,
  manifestEntry, manifestSet, duplicateIdentities, verifyChunkAgainstManifest,
  duplicateSourceIds, resolveReviewHeaders, validateSourceIdentity
} from '../../_lib/review-lineage.mjs';
import { raise } from '../../_lib/obligations.mjs';

async function bridgeAuthorized(context) {
  const expected = context.env && context.env.HSF_BRIDGE_SECRET;
  if (!expected) return { ok: false, reason: 'NOT_CONFIGURED' };
  const header = (context.request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!header) return { ok: false, reason: 'MISSING' };
  const [a, b] = await Promise.all([sha256Hex(header), sha256Hex(expected)]);
  return { ok: a === b };
}

/* The sheet's columns today. Matched loosely, because a header will be renamed
   eventually and losing the sync over a word is not acceptable. */
const COLUMNS = [
  /* THE ONLY FIELDS THAT COULD EVER MAKE REVIEWER IDENTITY CERTAIN.

     The Reviewed Customers sheet does NOT have these today — see SETUP.md. They
     are mapped anyway so that the day somebody adds a "Review ID" or "Review
     link" column, identity stops being inference and starts being fact, without
     needing this argument had again. Until then every real row resolves without
     them, and ambiguity fails closed. */
  ['source_review_id', ['review id', 'google review id', 'review_id']],
  ['review_url', ['review link', 'review url', 'permalink']],
  ['reviewer_name', ['google reviewer', 'reviewer name', 'reviewer']],
  ['related_customer', ['related customer', 'order name', 'customer / order', 'customer']],
  ['last_name', ['last name', 'surname']],
  ['phone', ['phone', 'mobile', 'cell']],
  ['address_context', ['address', 'household']],
  /* TWO DIFFERENT DATES, AND CONFUSING THEM IS WHAT BROKE THIS (P5C, 2026-09-20).
   *
   * `review_date` is the day somebody WROTE the review. `confirmed_date` is the day somebody at
   * HSF confirmed it exists. They are not the same fact and only the first is evidence for
   * matching — date proximity to a delivery is the strongest corroboration after a phone number.
   *
   * The old map had a bare 'date' needle on `confirmed_date`, which matched any header
   * containing the word. The sheet's one date column holds a single bulk value repeated on all
   * 168 rows, and it landed in `review_date`, where every rule downstream read it as the day of
   * the review. A wrong date is worse than a missing one: absence is visible, a wrong value
   * silently participates.
   *
   * So the bare needle is gone. A column called simply "Date" now matches NEITHER field and the
   * diagnostics say a review date is missing — which tells the owner exactly what to add,
   * instead of HSF guessing which kind of date he meant. */
  ['review_date', ['review date', 'date of review', 'reviewed on', 'create time', 'createtime']],
  ['confirmed_date', ['confirmed date', 'review confirmed', 'date confirmed']],
  ['driver_credited', ['driver credited', 'driver']],
  ['bonus_paid', ['bonus', '5-star', 'five star']],
  ['notes', ['notes', 'comment']],
  ['rating', ['rating', 'stars', 'score', 'star rating']],
  /* The review's own words, when the owner's sheet carries them. This is the OWNER'S OWN
     spreadsheet, not content retrieved from a provider API, so nothing here is subject to a
     provider's content-storage policy — and HSF stores only what he already keeps himself.
     It was previously hard-coded to NULL on insert, so a comment column would have been
     silently discarded. */
  ['review_text', ['review text', 'review comment', 'comment text', 'what they said']]
];

/* A RATING HSF CAN STAND BEHIND, or none at all.
 *
 * The business rule is a five-star review, so the number matters. Anything that is not a whole
 * 1-5 is treated as NO rating rather than coerced: `Number('excellent')` is NaN, `Number('')` is
 * 0, and both would otherwise become a rating of sorts. A missing rating is an UNKNOWN, and
 * unknown is a thing HSF is allowed to say. */
function ratingOf(mapped) {
  const raw = mapped && mapped.rating;
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const n = Number(String(raw).trim().split(/[^0-9.]/)[0]);
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n);
  return (r >= 1 && r <= 5) ? r : null;
}

/* WHICH DATE HSF ACTUALLY HAS. Said out loud so no future reader has to infer it from which
   column happens to be null. */
function dateBasis(mapped) {
  if (mapped && mapped.review_date) return 'REAL';
  if (mapped && mapped.confirmed_date) return 'CONFIRMED_ONLY';
  return 'NONE';
}

function mapRow(values) {
  const lower = {};
  for (const [k, v] of Object.entries(values || {})) lower[String(k).toLowerCase().trim()] = v;
  const out = {};
  for (const [field, needles] of COLUMNS) {
    for (const [key, value] of Object.entries(lower)) {
      if (out[field] !== undefined) break;
      if (value === null || value === undefined || String(value).trim() === '') continue;
      if (needles.some((n) => key.indexOf(n) !== -1)) out[field] = String(value).trim();
    }
  }
  return out;
}

/* What counts as "this row changed". Deliberately only the fields that affect a
   decision — a tweak to a note should not look like new evidence. */
async function fingerprint(mapped) {
  return sha256Hex([
    mapped.source_review_id, mapped.review_url,
    mapped.reviewer_name, mapped.related_customer, mapped.last_name,
    mapped.phone, mapped.address_context, mapped.confirmed_date,
    /* P5C: the real review date and the review's words join the fingerprint. Without them, the
       owner adding a Rating or Review Date column to an existing row would look UNCHANGED and
       the row would be skipped — the exact failure this pass exists to remove. */
    mapped.review_date, mapped.review_text,
    mapped.driver_credited, mapped.bonus_paid, mapped.rating
  ].map((v) => String(v || '').trim().toLowerCase()).join('|'));
}

/* WHO this row is, independent of where it sits.

   Row position cannot be identity: sort the sheet, insert a row at the top, or
   delete one, and every row below shifts. Using position would have handed one
   person's match, thank-you status and bonus to somebody else.

   Identity comes from the reviewer's own name plus the date the review was
   confirmed — the two things about a row that do not change when the sheet is
   tidied. */
async function identityKey(mapped) {
  /* Deliberately excludes phone, related customer and address: those are the
     fields the owner FILLS IN over time, and if identity moved every time one
     was corrected, the same reviewer would fork into two records and be thanked
     twice. Name plus confirmed date is what stays still. */
  const name = String(mapped.reviewer_name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const when = String(mapped.confirmed_date || '').trim().toLowerCase();
  if (!name) return null;
  return sha256Hex('reviewer:' + name + '|' + when);
}

async function completedDeliveries(db) {
  const { results = [] } = await db.prepare(
    `SELECT s.id AS route_stop_id, s.order_id, r.driver_id, r.route_date,
            o.customer_name, o.phone, o.address, d.display_name AS driver_name
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE s.status = 'COMPLETE'
        AND COALESCE(s.data_mode, 'PRODUCTION') = 'PRODUCTION'`
  ).all();
  return results;
}

/* EVERY ROW THIS REQUEST WRITES, COUNTED BY D1 ITSELF.

   5.0H.3 reported `heartbeat_rows_written` — one statement's `meta.rows_written`
   — and called it the poll's write cost. It was not: a completed poll also
   inserts a `review_polls` row, so the true steady state was at least two
   writes, and the report said one. An audit caught it, and it should have been
   caught here: a number that measures one statement must never be labelled as
   the total.

   This wraps the database so that every `.run()` in the request adds its own
   `meta.rows_written` to a single total. Nothing has to remember to report
   itself, which is the only way this stays true as statements are added. */
function meteredDb(db) {
  const meter = { rows_written: 0, rows_read: 0, statements: 0 };
  /* The wrapper has to stay UNWRAPPABLE. `db.batch()` takes real D1 statements,
     and handing it these proxies made it fail to serialise them — a 500 that
     read like a database problem and was actually the meter. Each wrapper keeps
     the statement it wraps so batch() can hand the real ones over. */
  const wrap = (stmt) => ({
    __d1: stmt,
    bind: (...args) => wrap(stmt.bind(...args)),
    /* Metered too. It was not, so `d1_rows_read` was not a complete figure —
       and a partial number reported as a total is the thing this pass exists
       to stop. */
    first: async (...args) => {
      const r = await stmt.first(...args);
      meter.statements += 1;
      return r;
    },
    all: async (...args) => {
      const r = await stmt.all(...args);
      meter.statements += 1;
      if (r && r.meta) {
        meter.rows_written += Number(r.meta.rows_written || 0);
        meter.rows_read += Number(r.meta.rows_read || 0);
      }
      return r;
    },
    run: async (...args) => {
      const r = await stmt.run(...args);
      meter.statements += 1;
      if (r && r.meta) {
        meter.rows_written += Number(r.meta.rows_written || 0);
        meter.rows_read += Number(r.meta.rows_read || 0);
      }
      return r;
    }
  });
  return {
    meter,
    prepare: (sql) => wrap(db.prepare(sql)),
    batch: async (sts) => {
      const rs = await db.batch((sts || []).map((x) => (x && x.__d1) ? x.__d1 : x));
      meter.statements += sts.length;
      for (const r of rs || []) {
        if (r && r.meta) {
          meter.rows_written += Number(r.meta.rows_written || 0);
          meter.rows_read += Number(r.meta.rows_read || 0);
        }
      }
      return rs;
    }
  };
}

/* POLL HISTORY, COMPACTED RATHER THAN HOARDED.

   One `review_polls` row per completed poll is 1,440 a day and half a million a
   year, for a table nobody reads past the last few days. Each completed poll
   folds itself into a per-day summary and trims detail rows older than the
   window — two extra writes on the poll that does the trimming, and none on the
   rest, which is a cost worth naming rather than a table that grows forever. */
const POLL_DETAIL_DAYS = 3;

async function compactPollHistory(db, { spreadsheetId, sheetName, whole, status, ts }) {
  /* THE BUSINESS DAY IS THE OWNER'S DAY, NOT UTC.

     `ts.slice(0,10)` is UTC, so during daylight time every poll after 8pm local
     was filed under tomorrow — and a Saturday evening's activity appeared on
     Sunday's summary. */
  const businessDate = new Date(ts).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const dayId = spreadsheetId + ':' + sheetName + ':' + businessDate;

  await db.prepare(
    `INSERT INTO review_poll_days
       (id, spreadsheet_id, sheet_name, business_date, polls, rows_seen_max,
        rows_changed, rows_imported, rows_updated, rows_conflicted, rows_skipped,
        overflow_polls, failed_polls, first_poll_at, last_poll_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       polls = polls + 1,
       rows_seen_max = MAX(COALESCE(rows_seen_max, 0), excluded.rows_seen_max),
       rows_changed = rows_changed + excluded.rows_changed,
       rows_imported = rows_imported + excluded.rows_imported,
       rows_updated = rows_updated + excluded.rows_updated,
       rows_conflicted = rows_conflicted + excluded.rows_conflicted,
       rows_skipped = rows_skipped + excluded.rows_skipped,
       overflow_polls = overflow_polls + excluded.overflow_polls,
       last_poll_at = excluded.last_poll_at`
  ).bind(dayId, spreadsheetId, sheetName, businessDate,
    whole.rows_seen, whole.rows_changed, whole.rows_imported, whole.rows_updated,
    whole.rows_conflicted, whole.rows_skipped,
    status === 'OVERFLOW' ? 1 : 0, ts, ts).run();

  /* Trim on the hour, so the cost lands on roughly one poll in sixty rather
     than on every one. */
  const minute = Number(String(ts).slice(14, 16));
  if (minute === 0) {
    const cutoff = new Date(Date.parse(ts) - POLL_DETAIL_DAYS * 86400000).toISOString();
    await db.prepare(
      `DELETE FROM review_polls
        WHERE spreadsheet_id = ? AND sheet_name = ? AND completed_at < ?`
    ).bind(spreadsheetId, sheetName, cutoff).run();
  }
}

export const onRequestPost = handler(async (context) => {
  const rawDb = requireDb(context.env);
  const metered = meteredDb(rawDb);
  const db = metered;
  const auth = await bridgeAuthorized(context);
  if (!auth.ok) return unauthorized('The bridge secret is missing or wrong');

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const spreadsheetId = String(body.spreadsheet_id || '').trim();
  const sheetName = String(body.sheet_name || 'Reviewed Customers').trim();
  if (!spreadsheetId) return badRequest('spreadsheet_id is required');
  const rows = Array.isArray(body.rows) ? body.rows : [];

  /* ---- THE POLL ENVELOPE ----

     One sheet read is ONE logical poll even though it arrives as several HTTP
     chunks. `poll_id` ties them together, and the manifest — every `name|date`
     in the whole poll, sent with every chunk — is what lets any single chunk
     see a duplicate that lives in a different chunk.

     5.0H.2 built its duplicate set from the rows in the current request only,
     so two rows for one person in chunks 1 and 7 were never compared and the
     second silently overwrote the first. */
  const pollId = String(body.poll_id || '').trim();
  const chunkIndex = Number.isFinite(Number(body.chunk_index)) ? Number(body.chunk_index) : 0;
  const chunkCount = Number.isFinite(Number(body.chunk_count)) ? Number(body.chunk_count) : 1;
  const totalRows = Number.isFinite(Number(body.total_rows)) ? Number(body.total_rows) : rows.length;
  const manifest = Array.isArray(body.manifest) ? body.manifest : null;
  const isFinalChunk = body.poll_complete === true ||
    (body.poll_complete !== false && chunkIndex >= chunkCount - 1);

  /* A poll carrying rows but no manifest cannot have its duplicates checked.
     Refusing is the only honest answer: accepting it would restore exactly the
     bug this envelope exists to close. A manifest is not required for an empty
     poll, because there is nothing to collide. */
  if (rows.length && !manifest) {
    return badRequest('This poll has no manifest, so duplicate reviewers across chunks ' +
      'cannot be detected. Send `manifest` — every "name|date" in the whole sheet read — ' +
      'with each chunk. Nothing was written.');
  }

  const mset = manifestSet(manifest || []);
  const dupes = duplicateIdentities(manifest || []);
  const idDupes = duplicateSourceIds(manifest || []);

  /* A RENAMED COLUMN MUST FAIL LOUDLY, NOT EMPTILY.

     If the sheet's reviewer-name header drifts outside the shared variants,
     every row maps to "spacer" and the whole poll silently imports nothing
     while looking green — and the duplicate manifest the Apps Script builds
     from the same header is silently empty. So: rows that carry values but no
     recognizable reviewer-name column are a refused poll, with the header list
     in the message so a person can fix the sheet or extend the contract. */
  if (rows.length >= 1) {
    const sample = rows.find((r) => r && r.values && Object.keys(r.values).length);
    if (sample) {
      const headers = resolveReviewHeaders(Object.keys(sample.values));
      if (headers.missing.length) {
        return badRequest('This sheet is missing a recognizable ' +
          headers.missing.map((m) => m === 'name' ? 'reviewer-name' : 'confirmed-date').join(' and ') +
          ' column, so reviewer identity and duplicate detection cannot run. Nothing was ' +
          'written. Headers seen: ' + Object.keys(sample.values).join(', ') +
          '. Fix the header in the sheet, or extend REVIEWER_HEADER_VARIANTS in both ' +
          'functions/_lib/review-lineage.mjs and apps-script/Code.gs.');
      }
    }
  }

  /* The manifest and the rows must describe the same sheet read. If a chunk
     carries a row the manifest never mentioned, the manifest is stale or
     truncated and the duplicate check built on it is unsound. */
  if (manifest) {
    const missing = verifyChunkAgainstManifest(rows, mset);
    if (missing.length) {
      return badRequest('Chunk ' + chunkIndex + ' contains ' + missing.length +
        ' row(s) that are not in the poll manifest, so this read is inconsistent. ' +
        'Nothing was written. Re-run the poll.');
    }

    /* AND THE SAME COVERAGE RULE FOR IMMUTABLE IDENTITY (5.0H.7). A row that
       carries a VALIDATED review id or permalink must have its `id:` claim in
       the whole-poll manifest — otherwise the poll-wide duplicate check never
       saw that identity, and a second row claiming the same review in a
       distant chunk would sail past it. An absent or altered claim means the
       poller and the rows disagree about what was read: refuse the chunk. */
    const idSet = new Set((manifest || [])
      .map((e) => String(e || '').trim().toLowerCase())
      .filter((e) => e.startsWith('id:'))
      .map((e) => e.slice(3)));
    const uncovered = [];
    for (const row of rows) {
      const v = validateSourceIdentity(mapRow(row && row.values));
      if (v.key && !idSet.has(v.key)) uncovered.push(row.row_number ?? null);
    }
    if (uncovered.length) {
      return badRequest('Chunk ' + chunkIndex + ' carries ' + uncovered.length +
        ' row(s) whose validated review id is NOT claimed in the poll manifest ' +
        '(rows ' + uncovered.join(', ') + '). The manifest and the rows disagree ' +
        'about what was read, so the poll-wide duplicate check is unsound. Nothing ' +
        'was written. Re-run the poll with a current Apps Script — Code.gs has ' +
        'emitted id: claims since 5.0H.6.');
    }
  }

  const ts = nowIso();
  /* No heartbeat here. It is written once, at the end, and only when the poller
     says the poll is complete — see the note on poll_complete below. */
  const candidates = await completedDeliveries(db);
  let imported = 0, updated = 0, unchanged = 0, needsReview = 0, skipped = 0, conflicts = 0;
  let reevaluated = null;
  const results = [];

  /* Every row already on file for this sheet, read ONCE. The lineage ladder
     needs to see them all, and reading per row would turn a 500-row sheet into
     500 queries a minute. */
  const { results: onFile = [] } = await db.prepare(
    `SELECT id, lineage_id, reviewer_name, confirmed_date, phone, related_customer,
            source_review_id, review_url, lineage_confirmed_by, lineage_confirmed_at,
            row_fingerprint, review_event_id, row_number, last_row_number, lineage_state
       FROM review_source_rows
      WHERE spreadsheet_id = ? AND sheet_name = ?`
  ).bind(spreadsheetId, sheetName).all();

  /* Lineages minted earlier in THIS poll, so two chunks cannot each create a
     first record for the same person. */
  const mintedThisPoll = [];

  for (const row of rows) {
    const rowNumber = Number(row && row.row_number);
    const mapped = mapRow(row.values);
    if (!mapped.reviewer_name) { skipped++; continue; }   // a row with no reviewer is a spacer

    const nk = nameKey(mapped.reviewer_name);
    const dk = dateKey(mapped.confirmed_date);
    if (!nk) { skipped++; continue; }

    /* A CLAIMED IMMUTABLE IDENTITY IS VALIDATED OR IT IS NOTHING. The raw cell
       is preserved on the row either way; only a validated key participates in
       matching. */
    const sourceIdentity = validateSourceIdentity(mapped);

    /* TWO ROWS CLAIMING ONE REVIEW, ANYWHERE IN THIS SHEET READ. A review is
       one row; two rows carrying the same validated Review ID or permalink is
       a data error, and merging would resolve it by guessing which row wins.
       Both copies fail closed: the manifest's id: claims catch the pair
       wherever the chunks split, and the minted list catches them inside one
       chunk even if the poller predates id claims. */
    const idKey = sourceIdentity.key;
    const mintedSameId = idKey && mintedThisPoll.find(
      (m) => validateSourceIdentity(m).key === idKey);
    if (idKey && (idDupes.has(idKey) || mintedSameId)) {
      conflicts++;
      results.push({
        row_number: rowNumber, decision: 'IDENTITY_CONFLICT',
        why: 'Two rows in this sheet carry the same review id or link. A review is one ' +
          'row — neither was merged or credited. Remove one row, or tell them apart.'
      });
      continue;
    }

    /* CROSS-CHUNK DUPLICATE. Both copies are refused, wherever in the poll the
       other one lives. Nothing is created, updated, merged, matched, credited
       or opened for a thank-you. */
    if (dupes.has(manifestEntry(mapped.reviewer_name, mapped.confirmed_date))) {
      conflicts++;
      results.push({
        row_number: rowNumber, decision: 'IDENTITY_CONFLICT',
        why: 'Two rows in this sheet look like the same reviewer on the same date. ' +
          'Neither was merged — tell them apart in the sheet, or match them by hand.'
      });
      continue;
    }

    /* WHICH PERSON IS THIS? The ladder is in review-lineage.mjs; ambiguity
       fails closed with a task for the Operator rather than a guess. */
    const fpForAmbiguous = await fingerprint(mapped);
    const lineage = resolveLineage(mapped, onFile.concat(mintedThisPoll));
    if (lineage.decision === LINEAGE.AMBIGUOUS) {
      conflicts++;
      await raise(db, {
        type: 'MATCH_REVIEWER', entityType: 'review_row',
        entityId: spreadsheetId + ':' + sheetName + ':' + nk + '|' + dk,
        urgency: 'NORMAL',
        summary: 'Work out which reviewer "' + mapped.reviewer_name + '" is',
        detail: lineage.why
      });
      /* PRESERVE BOTH OPPORTUNITIES, CREDIT NEITHER.

         The first version simply dropped the row: nothing written, nothing to
         decide against, and the Operator's task pointed at a reviewer that did
         not exist in the database. If the two really are different people, the
         second one has left a review and deserves to be thanked once somebody
         works out who they are.

         So the row is kept — with its OWN lineage, marked AMBIGUOUS, and with
         no review event, no match, no bonus and no thank-you. It waits for a
         person, which is the whole point of failing closed. */
      const ambiguousRowId = newId('rsr');
      const ambiguousLineage = newId('lin');
      await db.prepare(
        `INSERT INTO review_source_rows
           (id, spreadsheet_id, sheet_name, row_number, last_row_number, identity_key,
            lineage_id, name_key, date_key, lineage_state, lineage_note, last_poll_id,
            source_review_id, review_url, row_fingerprint, raw_json,
            reviewer_name, related_customer, last_name, phone, address_context,
            confirmed_date, driver_credited, bonus_paid, notes,
            review_event_id, first_imported_at, last_seen_at, update_count)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, 'AMBIGUOUS', ?, ?, ?, ?, ?, ?,
                 ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0)
         ON CONFLICT DO NOTHING`
      ).bind(ambiguousRowId, spreadsheetId, sheetName,
        Number.isFinite(rowNumber) ? rowNumber : null,
        Number.isFinite(rowNumber) ? rowNumber : null,
        ambiguousLineage, nk, dk, lineage.why || null, pollId || null,
        mapped.source_review_id || null, mapped.review_url || null,
        fpForAmbiguous, JSON.stringify(row.values || {}),
        mapped.reviewer_name, mapped.related_customer || null, mapped.last_name || null,
        mapped.phone || null, mapped.address_context || null, mapped.confirmed_date || null,
        mapped.driver_credited || null, mapped.bonus_paid || null, mapped.notes || null,
        ts, ts).run();

      results.push({ row_number: rowNumber, decision: 'LINEAGE_AMBIGUOUS',
        why: lineage.why, kept_as: ambiguousRowId,
        note: 'Kept separate, uncredited and unthanked, waiting for a person.' });
      continue;
    }
    const existingRow = lineage.row || null;

    const fp = await fingerprint(mapped);
    /* The lineage ladder already found the row, from the copy read once at the
       top of this poll — no per-row query, and no lookup by a key that moves
       when the owner fixes a typo. */
    const existing = existingRow
      ? await db.prepare(`SELECT * FROM review_source_rows WHERE id = ?`).bind(existingRow.id).first()
      : null;
    const lineageId = existing ? (existing.lineage_id || existing.id) : newId('lin');

    /* ---- THE WRITE BUDGET LIVES HERE ----

       Nothing at all is written for an unchanged row. Not last_seen_at, not a
       counter, nothing. At 500 rows polled once a minute the old behaviour was
       720,000 D1 row writes a day against a 100,000/day limit; the steady state
       is now zero per row, and the only write per poll is one heartbeat on the
       source itself. */
    if (existing && existing.row_fingerprint === fp) {
      unchanged++;
      results.push({ row_number: rowNumber, decision: 'UNCHANGED' });
      continue;
    }

    let reviewId = existing && existing.review_event_id;
    if (!reviewId) {
      reviewId = newId('rev');
      await db.prepare(
        `INSERT INTO review_events
           (id, source, external_id, reviewer_name, normalized_name, rating, review_text,
            review_date, confirmed_date, review_date_basis,
            raw_json, imported_at, related_customer, phone, address_context, source_row_id)
         VALUES (?, 'GOOGLE', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(reviewId, spreadsheetId + ':' + sheetName + ':' + lineageId,
        mapped.reviewer_name, normalizeName(mapped.reviewer_name),
        ratingOf(mapped), mapped.review_text || null,
        /* EACH DATE UNDER ITS OWN NAME. `review_date` is only ever the day somebody wrote the
           review; a confirmation date is never promoted into it. */
        mapped.review_date || null, mapped.confirmed_date || null, dateBasis(mapped),
        JSON.stringify(row.values || {}), ts,
        mapped.related_customer || null, mapped.phone || null,
        mapped.address_context || null, null).run();
    } else {
      /* THE SOURCE IS THE TRUTH, including a deliberate blank.

         This used to COALESCE, which meant clearing a wrong phone number in the
         sheet left the wrong number in the database — and a thank-you could
         still be offered for it. Automatic evidence now mirrors the sheet
         exactly; the reviewer's own name is the only thing never blanked. */
      await db.prepare(
        `UPDATE review_events
            SET reviewer_name = ?, normalized_name = ?,
                related_customer = ?, phone = ?, address_context = ?,
                rating = ?, review_text = ?,
                review_date = ?, confirmed_date = ?, review_date_basis = ?,
                raw_json = ?
          WHERE id = ?`
      ).bind(mapped.reviewer_name, normalizeName(mapped.reviewer_name),
        mapped.related_customer || null, mapped.phone || null,
        mapped.address_context || null,
        ratingOf(mapped), mapped.review_text || null,
        mapped.review_date || null, mapped.confirmed_date || null, dateBasis(mapped),
        JSON.stringify(row.values || {}), reviewId).run();
    }

    if (existing) {
      await db.prepare(
        `UPDATE review_source_rows
            SET row_fingerprint = ?, raw_json = ?, reviewer_name = ?, related_customer = ?,
                last_name = ?, phone = ?, address_context = ?, confirmed_date = ?,
                driver_credited = ?, bonus_paid = ?, notes = ?,
                row_number = ?, last_row_number = ?, identity_conflict = NULL,
                lineage_id = ?, name_key = ?, date_key = ?, identity_key = ?,
                source_review_id = ?, review_url = ?,
                lineage_state = ?, lineage_note = ?, last_poll_id = ?,
                last_seen_at = ?, last_changed_at = ?, update_count = update_count + 1
          WHERE id = ?`
      ).bind(fp, JSON.stringify(row.values || {}), mapped.reviewer_name,
        mapped.related_customer || null, mapped.last_name || null, mapped.phone || null,
        mapped.address_context || null, mapped.confirmed_date || null,
        mapped.driver_credited || null, mapped.bonus_paid || null, mapped.notes || null,
        Number.isFinite(rowNumber) ? rowNumber : existing.row_number,
        Number.isFinite(rowNumber) ? rowNumber : existing.last_row_number,
        lineageId, nk, dk, await identityKey(mapped),
        mapped.source_review_id || null, mapped.review_url || null,
        lineage.needs_review ? 'NEEDS_REVIEW' : 'OK',
        lineage.why || null, pollId || null,
        ts, ts, existing.id).run();
      updated++;
    } else {
      const newRowId = newId('rsr');
      await db.prepare(
        `INSERT INTO review_source_rows
           (id, spreadsheet_id, sheet_name, row_number, last_row_number, identity_key,
            lineage_id, name_key, date_key, lineage_state, lineage_note, last_poll_id,
            source_review_id, review_url,
            row_fingerprint, raw_json,
            reviewer_name, related_customer, last_name, phone, address_context,
            confirmed_date, driver_credited, bonus_paid, notes,
            review_event_id, first_imported_at, last_seen_at, update_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
      ).bind(newRowId, spreadsheetId, sheetName,
        Number.isFinite(rowNumber) ? rowNumber : null,
        Number.isFinite(rowNumber) ? rowNumber : null,
        await identityKey(mapped),
        lineageId, nk, dk, 'OK', null, pollId || null,
        mapped.source_review_id || null, mapped.review_url || null,
        fp, JSON.stringify(row.values || {}), mapped.reviewer_name,
        mapped.related_customer || null, mapped.last_name || null, mapped.phone || null,
        mapped.address_context || null, mapped.confirmed_date || null,
        mapped.driver_credited || null, mapped.bonus_paid || null, mapped.notes || null,
        reviewId, ts, ts).run();
      /* So a later chunk in the SAME poll resolves to this lineage instead of
         minting a second one for the same person. */
      /* ALL the identity evidence rides along — 5.0H.5 omitted the source id
         and url here, so a same-id row in a later chunk could not see the one
         minted moments earlier. */
      mintedThisPoll.push({
        id: newRowId, lineage_id: lineageId, reviewer_name: mapped.reviewer_name,
        confirmed_date: mapped.confirmed_date, phone: mapped.phone,
        related_customer: mapped.related_customer,
        source_review_id: mapped.source_review_id || null,
        review_url: mapped.review_url || null
      });
      imported++;
    }

    /* Re-decide the match with everything now known. */
    const review = await db.prepare(`SELECT * FROM review_events WHERE id = ?`).bind(reviewId).first();
    const current = await db.prepare(
      `SELECT * FROM review_matches WHERE review_event_id = ?`
    ).bind(reviewId).first();

    const decision = decideMatch({
      review, evidence: mapped, candidates, existingMatch: current
    });

    const evidenceJson = JSON.stringify({
      reasons: decision.reasons,
      sheet_row: { spreadsheet_id: spreadsheetId, sheet_name: sheetName, row_number: rowNumber },
      lineage_id: lineageId,
      considered: decision.considered,
      evidence_seen: mapped
    });

    if (!current) {
      await db.prepare(
        `INSERT INTO review_matches
           (id, review_event_id, order_id, route_stop_id, driver_id, status, confidence, evidence_json, created_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(newId('rvm'), reviewId,
        decision.candidate ? decision.candidate.order_id : null,
        decision.candidate ? decision.candidate.route_stop_id : null,
        decision.candidate ? decision.candidate.driver_id : null,
        shouldAutoMatch(decision.confidence) ? 'MATCHED' : 'NEEDS_REVIEW',
        decision.confidence, evidenceJson, ts,
        shouldAutoMatch(decision.confidence) ? ts : null).run();
    } else if (current.resolved_by) {
      /* A human decided this. The automatic decision cannot move it — but if
         the evidence underneath has changed in a way that disagrees, that is
         worth surfacing rather than hiding. */
      const conflicts2 = decision.candidate && current.order_id &&
        decision.candidate.order_id !== current.order_id;
      await db.prepare(
        `UPDATE review_matches SET evidence_json = ?, status = ? WHERE id = ?`
      ).bind(evidenceJson, conflicts2 ? 'NEEDS_REVIEW' : current.status, current.id).run();
    } else {
      /* No human decision yet, so the automatic answer stands — including a
         DEMOTION. If the phone that made this a match was cleared, this must
         stop being a match, or a thank-you would be offered for evidence that
         no longer exists. */
      await db.prepare(
        `UPDATE review_matches
            SET order_id = ?, route_stop_id = ?, driver_id = ?,
                status = ?, confidence = ?, evidence_json = ?,
                resolved_at = ?
          WHERE id = ?`
      ).bind(
        decision.candidate ? decision.candidate.order_id : null,
        decision.candidate ? decision.candidate.route_stop_id : null,
        decision.candidate ? decision.candidate.driver_id : null,
        shouldAutoMatch(decision.confidence) ? 'MATCHED' : 'NEEDS_REVIEW',
        decision.confidence, evidenceJson,
        shouldAutoMatch(decision.confidence) ? ts : null,
        current.id).run();
    }

    if (!shouldAutoMatch(decision.confidence)) needsReview++;
    results.push({
      row_number: rowNumber,
      decision: existing ? 'UPDATED' : 'IMPORTED',
      lineage: lineage.decision,
      lineage_id: lineageId,
      lineage_why: lineage.why || null,
      confidence: decision.confidence,
      critical: isCritical(review)
    });
  }

  /* ---- ONE HEARTBEAT PER COMPLETED POLL, DESCRIBING THE WHOLE POLL ----

     Two things this has to get right, and 5.0H.2 got only the first.

     ONE WRITE. The Apps Script marks its final chunk. Writing a heartbeat per
     chunk would multiply the only remaining per-poll write by the number of
     chunks, which is the trap the write-budget work exists to close.

     THE WHOLE POLL. The old heartbeat recorded `rows.length` — the FINAL
     CHUNK's row count — and called it the poll's rows seen. On a 500-row sheet
     sent in fifty-row chunks that reported 50. The poller now accumulates each
     chunk's counters from its own response and sends the totals it observed;
     this chunk's counters are added to them, so the figure stored is the whole
     read. If a chunk failed, the poller never sends a final chunk, no heartbeat
     is written, and the source correctly goes stale rather than claiming a
     success that did not happen. */
  let pollRow = null;
  if (isFinalChunk) {
    const prior = (body.poll_totals && typeof body.poll_totals === 'object') ? body.poll_totals : {};
    const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const whole = {
      rows_seen: n(prior.rows_seen) + rows.length,
      rows_changed: n(prior.rows_changed) + imported + updated,
      rows_imported: n(prior.rows_imported) + imported,
      rows_updated: n(prior.rows_updated) + updated,
      rows_conflicted: n(prior.rows_conflicted) + conflicts,
      rows_skipped: n(prior.rows_skipped) + skipped
    };

    /* OVERFLOW IS NOT SUCCESS. If the poller could not carry the whole used
       range, the sheet has rows nobody looked at — and an older editable row is
       exactly the kind of thing that changes. Saying HEALTHY here would mean
       the Operator never finds out. */
    const overflow = Number(body.overflow_rows) || 0;
    const status = overflow > 0 ? 'OVERFLOW' : 'COMPLETE';

    /* THE DETAIL ROW IS ONLY WORTH WRITING WHEN THERE IS DETAIL.

       A poll where nothing changed says nothing that the per-day summary and
       the heartbeat do not already say, and there are 1,440 of them a day. So
       the detail row is written when something actually happened, when the poll
       overflowed, or when it failed — the three cases somebody would ever go
       back and read. The day summary still counts every poll, so the record of
       "the poller ran 1,440 times today" is not lost. */
    const worthRecording = (imported + updated + conflicts + skipped) > 0 || status !== 'COMPLETE';
    if (worthRecording) await db.prepare(
      `INSERT INTO review_polls
         (poll_id, spreadsheet_id, sheet_name, chunk_count, total_rows, manifest_hash,
          rows_seen, rows_changed, rows_imported, rows_updated, rows_conflicted, rows_skipped,
          status, error, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(poll_id) DO UPDATE SET
         rows_seen = excluded.rows_seen, rows_changed = excluded.rows_changed,
         rows_imported = excluded.rows_imported, rows_updated = excluded.rows_updated,
         rows_conflicted = excluded.rows_conflicted, rows_skipped = excluded.rows_skipped,
         status = excluded.status, error = excluded.error, completed_at = excluded.completed_at`
    ).bind(pollId || ('poll_' + ts), spreadsheetId, sheetName, chunkCount, totalRows,
      manifest ? String(mset.size) : null,
      whole.rows_seen, whole.rows_changed, whole.rows_imported, whole.rows_updated,
      whole.rows_conflicted, whole.rows_skipped,
      status,
      overflow > 0
        ? overflow + ' row(s) in this sheet were not read this poll. Older rows can still be edited, so this is missing data, not just a delay.'
        : null,
      ts).run();

    const hb = await db.prepare(
      `UPDATE order_sources
          SET last_poll_at = ?, last_success_at = ?,
              last_poll_status = ?, last_poll_id = ?, health = ?,
              rows_seen_last_poll = ?, rows_changed_last_poll = ?,
              rows_imported = rows_imported + ?, overflow_rows = ?,
              last_error = ?, updated_at = ?
        WHERE id = 'REVIEW_SOURCE'`
    ).bind(ts, status === 'COMPLETE' ? ts : null,
      status === 'COMPLETE' ? 'OK' : status,
      pollId || null,
      status === 'COMPLETE' ? 'HEALTHY' : 'OVERFLOW',
      whole.rows_seen, whole.rows_changed, whole.rows_imported, overflow || null,
      status === 'COMPLETE' ? null
        : (overflow + ' row(s) in this sheet were not read this poll. Older rows can ' +
           'still be edited, so this is missing data, not just a delay. Split the sheet, ' +
           'or archive rows you no longer need synced.'),
      ts).run();

    await compactPollHistory(db, { spreadsheetId, sheetName, whole, status, ts });

    /* AND LOOK AGAIN AT REVIEWS HSF MAY NOW KNOW SOMETHING ABOUT (P5C, 2026-09-20).
     *
     * The row loop above deliberately skips any row whose sheet fingerprint is unchanged — that
     * is what keeps a 500-row sheet polled every minute inside D1's write limit. But a match
     * does not depend on the sheet. It depends on HSF's COMPLETED DELIVERIES, which is the side
     * that actually moves, so every one of the 168 matches sat frozen at the moment they were
     * first judged: against zero deliveries, on 2026-08-29.
     *
     * This runs ONCE per poll, not once per row, and its own watermark means a pass with no new
     * deliveries reads one COUNT and writes nothing. See _lib/review-reevaluate.mjs. */
    try {
      reevaluated = await reevaluateMatches(db, { now: ts });
    } catch { reevaluated = null; }

    pollRow = { ...whole, status, overflow_rows: overflow,
      heartbeat_rows_written: (hb && hb.meta && hb.meta.rows_written) ?? null };
  }

  /* An audit row only when something actually happened.

     A poll that finds nothing changed is the normal case, 1,440 times a day.
     Auditing it would write 1,440 rows a day that say "nothing", which costs
     budget and — worse — buries the entries that matter under a year of noise.
     The heartbeat above already proves the poller is alive. */
  const somethingHappened = imported + updated + conflicts + skipped > 0;
  if (somethingHappened) {
    await audit(db, {
      actorType: 'SYSTEM', actorId: 'review-bridge', action: 'REVIEW_BRIDGE_POST',
      entityType: 'order_source', entityId: 'REVIEW_SOURCE',
      after: { rows: rows.length, imported, updated, unchanged, needsReview, conflicts, skipped }
    });
  }

  return ok({
    poll_id: pollId || null,
    chunk_index: chunkIndex,
    chunk_count: chunkCount,
    final_chunk: isFinalChunk,
    poll_totals: pollRow,
    manifest_entries: mset.size,
    duplicate_identities: dupes.size,
    received: rows.length, imported, updated, unchanged, reevaluated,
    needs_match: needsReview, skipped, identity_conflicts: conflicts,
    /* Every row-level write this request made, stated so a caller can PROVE the
       budget instead of trusting it. Counted here, not estimated: row writes to
       review_source_rows and review_events, plus the per-poll heartbeat and the
       optional audit row. */
    row_writes: imported + updated,
    /* THE MEASURED TOTAL. Every statement in this request, summed from D1's own
       `meta.rows_written` — not one statement labelled as the whole. */
    d1_rows_written: metered.meter.rows_written,
    /* Named for what it is: D1 reports rows_read on all()/run(), not on first().
       Calling this "total reads" would overstate it. */
    d1_rows_read_measured: metered.meter.rows_read,
    d1_rows_read_note: 'From all()/run() meta only — D1 does not report rows_read on first().',
    d1_statements: metered.meter.statements,
    projected_daily_writes_at_one_poll_per_minute: metered.meter.rows_written * 1440,
    d1_daily_write_limit: 100000,
    writes_this_request: {
      review_rows: imported + updated,
      review_events: imported + updated,
      matches: imported + updated,
      heartbeat: isFinalChunk ? 1 : 0,
      poll_history: isFinalChunk && ((imported + updated + conflicts + skipped) > 0) ? 1 : 0,
      day_summary: isFinalChunk ? 1 : 0,
      audit: somethingHappened ? 1 : 0,
      /* Kept so nobody reads the line above as a total again. */
      measured_total: metered.meter.rows_written
    },
    results,
    note: 'The sheet is untouched. An existing row that gained information updates the ' +
      'evidence rather than creating a second review.'
  });
});

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const auth = await bridgeAuthorized(context);
  if (!auth.ok) return unauthorized('The bridge secret is missing or wrong');

  const source = await db.prepare(
    `SELECT * FROM order_sources WHERE id = 'REVIEW_SOURCE'`
  ).first();
  const counts = await db.prepare(
    `SELECT COUNT(*) AS rows FROM review_source_rows`
  ).first();

  return ok({
    source: source || null,
    rows_synced: Number((counts && counts.rows) || 0),
    note: 'POST review sheet rows here. This never edits the sheet.'
  });
});
