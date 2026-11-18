/* /api/operator/revenue-365 — revenue for the past 365 days, the best 365 days ever, and the check
   against the owner's sheet (rev365-1). The rules live in functions/_lib/revenue-365.mjs; this file
   only reads, and for the history import, writes what a reviewed dry run said it would.

     GET                       the two figures, the freshness line, the check's one-line summary.
                               READS ONLY.
     GET ?detail=1             the same, plus the check month by month and every finding with its rows.
     POST { action: 'IMPORT_HISTORY', rows: [...], dry_run: true }
                               what importing these sheet rows WOULD do: add / unchanged / new version /
                               refused / missing, per tab, and plan_sha256. Writes nothing.
     POST { action: 'IMPORT_HISTORY', rows: [...], dry_run: false, plan_sha256 }
                               writes exactly that plan (adds and new versions only; never an update or a
                               delete), or refuses with PLAN_CHANGED if the rows or the table moved since. */

import { handler, ok, badRequest, conflict, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { loadRevenue365, planHistoryImport, applyHistoryImport, readHistory } from '../../_lib/revenue-365.mjs';

const MAX_ROWS = 2000;

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  const url = new URL(context.request.url);
  const today = businessToday();
  return ok(await loadRevenue365(db, { today, detail: url.searchParams.get('detail') === '1' }));
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  if (body.action !== 'IMPORT_HISTORY') return badRequest('Unknown action. Use IMPORT_HISTORY.');
  const rows = Array.isArray(body.rows) ? body.rows : null;
  if (!rows || !rows.length) return badRequest('Send the sheet rows to import (rows: [...]).');
  if (rows.length > MAX_ROWS) return badRequest('At most ' + MAX_ROWS + ' rows in one import.');

  const plan = await planHistoryImport(await readHistory(db), rows);
  const report = {
    dry_run: body.dry_run !== false,
    counts: plan.counts,
    plan_sha256: plan.plan_sha256,
    add: plan.add.map(brief), new_versions: plan.change.map((r) => ({ ...brief(r), before: r.before })),
    refused: plan.refused, missing_from_sheet: plan.missing
  };
  if (body.dry_run !== false) return ok({ ...report, note: 'A dry run. Nothing was written.' });

  if (plan.refused.length) return badRequest('Some rows were refused; fix them and dry-run again.', { refused: plan.refused });
  if (!body.plan_sha256 || body.plan_sha256 !== plan.plan_sha256) {
    return conflict('The import is not the one that was reviewed (the rows or the stored history changed). ' +
      'Dry-run again and send its plan_sha256.', { code_detail: 'PLAN_CHANGED', plan_sha256: plan.plan_sha256 });
  }
  if (!plan.add.length && !plan.change.length) return ok({ ...report, dry_run: false, written: 0, note: 'Nothing new to import.' });
  const res = await applyHistoryImport(db, plan, { actor: (actor && actor.identity) || 'OPERATOR' });
  return ok({ ...report, dry_run: false, written: res.written, batch: res.batch });
});

const brief = (r) => ({ source_key: r.source_key, version: r.version, business_date: r.business_date,
  date_method: r.date_method, customer_name: r.customer_name, paid_cents: r.paid_cents, revenue_cents: r.revenue_cents });
