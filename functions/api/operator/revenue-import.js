/* /api/operator/revenue-import — bring the 2026 revenue sheet in without
   guessing at it.

   The sheet's columns are Name | Date | Details | Review? | Order | Due | Paid.
   Paid is NOT simply revenue: some rows were paid more than they were due, and
   the excess could be a driver's tip, an extra service, or an old mistake. This
   importer keeps every original number, recognises only what HSF charged, and
   leaves any excess explicitly unclassified so it shows up in NEEDS REVIEW
   instead of quietly inflating the year.

   Paste-based on purpose: wiring Google OAuth would have held this pass up, and
   a paste is something the owner can do today.

     POST { workbook_id, sheet_name, rows: [...] | text: "tsv" }  → import
     GET  → what has been imported, and what still needs classifying */

import { handler, ok, badRequest, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, dollarStringFromCents } from '../../_lib/db.mjs';
import { interpretLegacyRow, auditRevenue, REAL_MONEY_SQL } from '../../_lib/revenue.mjs';
import { businessToday } from '../../_lib/business-date.mjs';

const centsFrom = (v) => {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/[$,\s]/g, '').trim();
  if (!s || !/^-?\d*\.?\d*$/.test(s) || s === '-' || s === '.') return null;
  const n = parseFloat(s);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};

/* Dates in a hand-kept sheet arrive in whatever shape the person typed. */
function toIsoDate(raw, fallbackYear) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  let m = s.match(/^(\d{1,2})[/\-](\d{1,2})(?:[/\-](\d{2,4}))?$/);
  if (m) {
    const mo = String(m[1]).padStart(2, '0');
    const da = String(m[2]).padStart(2, '0');
    let yr = m[3] || String(fallbackYear);
    if (yr.length === 2) yr = '20' + yr;
    return yr + '-' + mo + '-' + da;
  }
  const parsed = Date.parse(s + ' ' + fallbackYear);
  if (!Number.isNaN(parsed)) return new Date(parsed).toISOString().slice(0, 10);
  return null;
}

/* A tab- or comma-separated paste straight out of the sheet. */
function parseText(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return [];
  const split = (l) => (l.indexOf('\t') !== -1 ? l.split('\t') : l.split(','))
    .map((c) => c.replace(/^"|"$/g, '').trim());
  const header = split(lines[0]).map((h) => h.toLowerCase());
  const looksLikeHeader = header.some((h) => /name|date|due|paid/.test(h));
  const cols = looksLikeHeader ? header : ['name', 'date', 'details', 'review', 'order', 'due', 'paid'];
  const body = looksLikeHeader ? lines.slice(1) : lines;

  const idx = (names) => cols.findIndex((c) => names.some((n) => c.indexOf(n) !== -1));
  const iName = idx(['name']), iDate = idx(['date']), iDetails = idx(['detail']),
        iReview = idx(['review']), iOrder = idx(['order']),
        iDue = idx(['due']), iPaid = idx(['paid']);

  return body.map((line, n) => {
    const c = split(line);
    const at = (i) => (i >= 0 && i < c.length ? c[i] : '');
    return {
      row_number: n + 1,
      name: at(iName), date: at(iDate), details: at(iDetails),
      review: at(iReview), order: at(iOrder), due: at(iDue), paid: at(iPaid)
    };
  });
}

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;

  const { results: imported = [] } = await db.prepare(
    `SELECT workbook_id, sheet_name, COUNT(*) AS rows, MAX(imported_at) AS last_import
       FROM legacy_revenue_rows GROUP BY workbook_id, sheet_name`
  ).all();

  const { results: unclassified = [] } = await db.prepare(
    `SELECT * FROM revenue_entries
      WHERE ${REAL_MONEY_SQL} AND difference_class = 'UNCLASSIFIED'
      ORDER BY occurred_date DESC LIMIT 100`
  ).all();

  return ok({
    imports: imported.map((i) => ({ ...i, rows: Number(i.rows) })),
    needs_classification: unclassified.map((r) => ({
      id: r.id, occurred_date: r.occurred_date, customer_name: r.customer_name,
      due_display: dollarStringFromCents(r.due_raw_cents || 0),
      paid_display: dollarStringFromCents(r.paid_raw_cents || 0),
      difference_display: dollarStringFromCents(r.difference_cents || 0),
      note: r.difference_note, description: r.description
    })),
    note: 'An overpayment is not counted as revenue until someone says what it was.'
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const workbookId = String(body.workbook_id || 'manual-paste').trim();
  const sheetName = String(body.sheet_name || '2026').trim();
  const fallbackYear = /^\d{4}$/.test(sheetName) ? sheetName : businessToday().slice(0, 4);

  const rows = Array.isArray(body.rows) && body.rows.length ? body.rows : parseText(body.text);
  if (!rows.length) return badRequest('Nothing to import — paste the rows from the sheet');

  const ts = nowIso();
  let created = 0, skipped = 0, flagged = 0;
  const results = [];

  for (const raw of rows) {
    const name = String(raw.name || '').trim();
    const dueCents = centsFrom(raw.due);
    const paidCents = centsFrom(raw.paid);
    /* A row with no name and no money is a spacer in the sheet, not a sale. */
    if (!name && dueCents === null && paidCents === null) { skipped++; continue; }

    /* Row identity: what the owner would use to point at the same line again. */
    const rowKey = [raw.row_number || '', name, String(raw.date || '')].join('|');

    const already = await db.prepare(
      `SELECT id, revenue_entry_id FROM legacy_revenue_rows
        WHERE workbook_id = ? AND sheet_name = ? AND row_key = ?`
    ).bind(workbookId, sheetName, rowKey).first();
    if (already) {
      skipped++;
      results.push({ name, status: 'ALREADY_IMPORTED' });
      continue;
    }

    const interp = interpretLegacyRow({ dueCents, paidCents });
    const occurred = toIsoDate(raw.date, fallbackYear) || (fallbackYear + '-01-01');

    const revId = newId('rev');
    await db.prepare(
      `INSERT INTO revenue_entries
         (id, occurred_date, amount_cents, received_cents, status, payment_method,
          source_type, source_ref, customer_name, description, data_mode,
          due_raw_cents, paid_raw_cents, difference_cents, difference_class, difference_note,
          provenance_json, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, 'LEGACY_REVENUE_TRACK', ?, ?, ?, 'PRODUCTION',
               ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(revId, occurred, interp.amount_cents || 0, interp.received_cents || 0,
      interp.status, workbookId + '|' + sheetName + '|' + rowKey,
      name || null, [raw.details, raw.order].filter(Boolean).join(' · ') || null,
      dueCents, paidCents, interp.difference_cents,
      interp.difference_class || null, interp.difference_note || null,
      JSON.stringify({ workbook_id: workbookId, sheet_name: sheetName, row: raw }),
      actor.identity, ts, ts).run();

    await db.prepare(
      `INSERT INTO legacy_revenue_rows
         (id, workbook_id, sheet_name, row_key, raw_json, imported_at, imported_by, revenue_entry_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(newId('lrr'), workbookId, sheetName, rowKey, JSON.stringify(raw), ts, actor.identity, revId).run();

    created++;
    if (interp.difference_class === 'UNCLASSIFIED') flagged++;
    results.push({
      name, status: 'IMPORTED',
      recognised_display: dollarStringFromCents(interp.amount_cents || 0),
      difference_display: interp.difference_cents ? dollarStringFromCents(interp.difference_cents) : null,
      needs_review: interp.difference_class === 'UNCLASSIFIED'
    });
  }

  await auditRevenue(db, actor.identity, 'LEGACY_REVENUE_IMPORTED', workbookId + '|' + sheetName,
    { created, skipped, flagged });

  return ok({
    workbook_id: workbookId, sheet_name: sheetName,
    imported: created, skipped_or_duplicate: skipped, needs_classification: flagged,
    results,
    note: flagged
      ? flagged + ' row(s) were paid more than they were due. That difference is NOT counted as revenue until it is classified in MONEY → NEEDS REVIEW.'
      : 'No unexplained overpayments in this import.'
  });
});
