/* GET /api/operator/drive-report?from=YYYY-MM-DD&to=YYYY-MM-DD[&format=csv]   (live-track-1, owner 2026-11-13 night)
 *
 * One row per completed stop: the real drive to it from the truck's own positions (minutes, moving, stopped, miles,
 * time at the stop), what the sent plan allowed, the driver's own taps, the road minutes and miles the long-distance
 * quote measured, and the fee charged. JSON with totals, or a CSV for a spreadsheet. `to` defaults to `from`; at most
 * 31 days per call. functions/_lib/drive-report.mjs says what every column means.
 *
 * Operator only (a driver token is refused). READ-ONLY: SELECT statements and pure arithmetic; no audit row, no planner,
 * no Google. No coordinate is returned: places are BARN / STOP n / OTHER, customers by last name and town. */
import { handler, ok, badRequest } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { driveReport, toCsv, reportTotals, MAX_REPORT_DAYS } from '../../_lib/drive-report.mjs';
import { daysBetween } from '../../_lib/business-date.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  const url = new URL(context.request.url);
  const from = String(url.searchParams.get('from') || '').trim();
  const to = String(url.searchParams.get('to') || from).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return badRequest('from and to are YYYY-MM-DD');
  if (to < from) return badRequest('to is before from');
  if (daysBetween(from, to) + 1 > MAX_REPORT_DAYS) return badRequest('At most ' + MAX_REPORT_DAYS + ' days per report');
  const rows = await driveReport(db, { from, to });
  if (url.searchParams.get('format') === 'csv') {
    return new Response(toCsv(rows), { headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="hsf-drives-' + from + (to !== from ? '-to-' + to : '') + '.csv"',
      'Cache-Control': 'no-store' } });
  }
  return ok({ from, to, totals: reportTotals(rows), rows });
});
