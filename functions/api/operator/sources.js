/* /api/operator/sources — the health of order intake, and the recovery button.

   The two Google Sheets are business-continuity infrastructure: if every layer
   above them fails, the orders are still sitting in a spreadsheet the owner can
   read. This screen exists so that when the automatic bridge stops, that fact
   is visible in seconds rather than discovered by a customer asking where their
   firewood is.

     GET            → both sources, when each was last heard from, last error
     POST { rows }  → SYNC SOURCES NOW: re-run intake by hand */

import { handler, ok, badRequest, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { nowIso, newId, audit } from '../../_lib/db.mjs';
import { importRawOrder } from '../../_lib/orders.mjs';
import { quoteNewOrder } from '../../_lib/distance-on-arrival.mjs';
import { orderSourceHealth, reviewSourceQuiet } from '../../_lib/order-sync-health.mjs';

const minutesSince = (iso) => iso ? Math.round((Date.now() - new Date(iso).getTime()) / 60000) : null;

/* "for 40 minutes" / "for 3 hour(s)": an outage is now raised at half an hour, so hours alone would read "0". */
const howLong = (mins) => mins < 90 ? mins + ' minutes' : Math.round(mins / 60) + ' hour(s)';

function health(source) {
  /* The review sheet is customer-relationship infrastructure. Its stalling is a
     nuisance; an order source stalling is a business problem. The wording says
     which is which, so nobody spends Saturday morning on the wrong one. */
  const isReviews = source.id === 'REVIEW_SOURCE';

  if (!source.last_poll_at) {
    return {
      state: 'NEVER_CONNECTED',
      blocking: !isReviews,
      message: isReviews
        ? 'The review sheet has not synced yet. Nothing about deliveries depends on it.'
        : 'The automatic bridge has not run yet. Orders are still safe in the sheet.'
    };
  }
  const mins = minutesSince(source.last_poll_at);
  /* WHEN AN ORDER FEED IS STALLED is order-sync-health.mjs, the same rule TODAY's ORDER SYNC IS OFF card and
     Bray's alert use (half an hour while HSF is open, three hours at night, a few minutes of failing to save).
     This screen used to say STALLED only after six hours, its own copy of the old card threshold. */
  const verdict = isReviews ? null : orderSourceHealth(source);
  const stalled = isReviews ? reviewSourceQuiet(source) : verdict.state === 'QUIET' || verdict.state === 'ERRORING';
  if (!stalled) {
    return { state: mins <= 10 ? 'HEALTHY' : 'SLOW', blocking: false, message: 'Last heard from ' + mins + ' min ago.' };
  }
  if (!isReviews && verdict.state === 'ERRORING') {
    return {
      state: 'STALLED',
      blocking: true,
      message: 'The bridge is running, but the orders it sends are failing to save. The orders are not lost — ' +
        'they are still in the sheet. Use SYNC SOURCES NOW to bring them across.'
    };
  }
  return {
    state: 'STALLED',
    blocking: !isReviews,
    message: isReviews
      ? 'Nothing for ' + howLong(mins) + '. Reviews and thank-yous are behind; ' +
        'deliveries are unaffected.'
      : 'Nothing for ' + howLong(mins) + '. The orders are not lost — ' +
        'they are still in the sheet. Use SYNC SOURCES NOW once the bridge is working.'
  };
}

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;

  const { results: sources = [] } = await db.prepare(
    `SELECT * FROM order_sources ORDER BY id`
  ).all();

  const { results: recent = [] } = await db.prepare(
    `SELECT r.id, r.source_label, r.spreadsheet_id, r.sheet_name, r.row_number,
            r.imported_at, r.review_flag, r.review_reason, r.canonical_order_id,
            o.customer_name
       FROM raw_order_sources r
       LEFT JOIN orders o ON o.id = r.canonical_order_id
      ORDER BY r.imported_at DESC LIMIT 25`
  ).all();

  const needsReview = recent.filter((r) => r.review_flag);

  /* How much review work is waiting, so the source page can say it. */
  let reviewStats = { rows: 0, needs_match: 0, thanked: 0 };
  try {
    const r1 = await db.prepare(`SELECT COUNT(*) AS n FROM review_source_rows`).first();
    const r2 = await db.prepare(
      `SELECT COUNT(*) AS n FROM review_matches WHERE status != 'MATCHED'`
    ).first();
    const r3 = await db.prepare(`SELECT COUNT(*) AS n FROM review_thankyous`).first();
    reviewStats = {
      rows: Number((r1 && r1.n) || 0),
      needs_match: Number((r2 && r2.n) || 0),
      thanked: Number((r3 && r3.n) || 0)
    };
  } catch (e) { /* older database without the review tables */ }

  return ok({
    review_stats: reviewStats,
    sources: sources.map((s) => ({
      id: s.id, label: s.label,
      spreadsheet_id: s.spreadsheet_id, sheet_name: s.sheet_name,
      active: !!s.active,
      last_poll_at: s.last_poll_at, last_success_at: s.last_success_at,
      last_row_seen: s.last_row_seen, rows_imported: s.rows_imported,
      last_error: s.last_error, last_error_at: s.last_error_at,
      ...health(s)
    })),
    recent_rows: recent,
    needs_review: needsReview,
    fallback_note: 'Google Sheets remain the raw submission record. Nothing here ever ' +
      'edits or deletes a row in them, and an Operator edit never rewrites what the ' +
      'customer originally submitted.'
  });
});

/* SYNC SOURCES NOW.

   Without Google API credentials this deployment cannot read the sheets itself,
   so recovery is a paste: the same canonicalization path, run by hand, with the
   same duplicate protection. That is deliberately honest — the button does what
   it says rather than pretending to reach Google. */
export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const sourceId = String(body.source_id || 'SOURCE_A').toUpperCase();
  const source = await db.prepare(`SELECT * FROM order_sources WHERE id = ?`).bind(sourceId).first();
  if (!source) return badRequest('Unknown source');

  const rows = Array.isArray(body.rows) ? body.rows : parsePaste(body.text);
  if (!rows.length) return badRequest('Paste the rows from the sheet, including the header line');

  const ts = nowIso();
  let created = 0, duplicates = 0, ambiguous = 0, stored = 0;
  const results = [];

  for (const row of rows) {
    const rowNumber = Number(row.row_number);
    const key = Number.isFinite(rowNumber) ? rowNumber : null;

    if (key !== null) {
      const already = await db.prepare(
        `SELECT id, canonical_order_id FROM raw_order_sources
          WHERE spreadsheet_id = ? AND sheet_name = ? AND row_number = ?`
      ).bind(source.spreadsheet_id, source.sheet_name, key).first();
      if (already) {
        duplicates++;
        results.push({ row_number: key, decision: 'ALREADY_HAVE_IT' });
        continue;
      }
    }

    const payload = {
      customer_name: row.customer_name || row.name || '',
      phone: row.phone || '',
      address: row.address || '',
      package: row.package || null,
      service: row.service || null,
      requested_date: row.requested_date || row.date || null,
      time_window: row.time_window || null,
      placement_access: row.placement_access || null,
      notes: row.notes || null,
      source_type: 'WEBSITE',
      source_key: sourceId + ':' + (key === null ? 'manual-' + Date.now() : key),
      source_timestamp: row.source_timestamp || ts
    };

    if (!payload.customer_name && !payload.phone && !payload.address) { stored++; continue; }

    const verdict = await importRawOrder(db, payload, { type: 'OPERATOR', id: actor.identity });
    if (key !== null) {
      await db.prepare(
        `UPDATE raw_order_sources SET spreadsheet_id = ?, sheet_name = ?, row_number = ?, source_label = ?
          WHERE id = ?`
      ).bind(source.spreadsheet_id, source.sheet_name, key, source.label, verdict.raw_id).run();
    }

    if (verdict.decision === 'NEW') created++;
    else if (verdict.decision === 'AMBIGUOUS') ambiguous++;
    else duplicates++;
    /* A NEW order is measured for distance now, not whenever somebody next opens it (S11). */
    if (verdict.decision === 'NEW') await quoteNewOrder(context.env, db, verdict.order_id, context.request, context);
    results.push({ row_number: key, decision: verdict.decision, order_id: verdict.order_id });
  }

  await db.prepare(
    `UPDATE order_sources SET last_poll_at = ?, last_success_at = ?, rows_imported = rows_imported + ?,
            updated_at = ? WHERE id = ?`
  ).bind(ts, ts, created, ts, sourceId).run();

  await audit(db, {
    actorType: 'OPERATOR', actorId: actor.identity, action: 'SOURCES_MANUAL_SYNC',
    entityType: 'order_source', entityId: sourceId,
    after: { rows: rows.length, created, duplicates, ambiguous }
  });

  return ok({
    source_id: sourceId, label: source.label,
    rows_seen: rows.length, new_orders: created,
    duplicates_collapsed: duplicates, ambiguous, skipped_empty: stored,
    results
  });
});

function parsePaste(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return [];
  const split = (l) => (l.indexOf('\t') !== -1 ? l.split('\t') : l.split(','))
    .map((c) => c.replace(/^"|"$/g, '').trim());
  const header = split(lines[0]).map((h) => h.toLowerCase());
  const idx = (names) => header.findIndex((h) => names.some((n) => h.indexOf(n) !== -1));
  const map = {
    customer_name: idx(['name', 'customer']), phone: idx(['phone', 'cell', 'mobile']),
    address: idx(['address', 'street']), package: idx(['package', 'size']),
    service: idx(['stack', 'dump', 'service']), requested_date: idx(['date']),
    time_window: idx(['time', 'window']), placement_access: idx(['placement', 'access', 'where']),
    notes: idx(['note', 'comment'])
  };
  /* Deliberately NO row_number. A paste may be a handful of rows lifted out of
     the middle of a sheet, so any number we invented here would be wrong — and
     a wrong row number is worse than none, because it would make a genuinely
     new order look like one already imported. Duplicate protection for pasted
     rows comes from the same customer/content canonicalization the website feed
     uses. */
  return lines.slice(1).map((line) => {
    const c = split(line);
    const at = (n) => (n >= 0 && n < c.length ? c[n] : '');
    const out = {};
    for (const [field, col] of Object.entries(map)) out[field] = at(col);
    return out;
  });
}
