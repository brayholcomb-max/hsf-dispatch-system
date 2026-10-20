/* GET /api/operator/driver-stats[?from=YYYY-MM-DD&to=YYYY-MM-DD] — driver statistics and profit, from records only
   (driver-stats-1, owner 2026-10-20: "record statistics automatically, so I can rank which drivers are better and make sound
   profit calls"; drivers never enter anything extra).

   No dates: two windows, this season (since August 1) and the last 30 days, and profit by day for the season. With a range:
   that one window. READ ONLY: every figure is derived on the request from what HSF already stores (functions/_lib/driver-stats.mjs),
   and a figure that cannot be derived is UNKNOWN with its reason, never a zero. */
import { handler, ok, badRequest, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { driverStats } from '../../_lib/driver-stats.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 400;

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const from = String(url.searchParams.get('from') || '').trim() || null;
  const to = String(url.searchParams.get('to') || '').trim() || null;
  for (const [k, v] of [['from', from], ['to', to]]) {
    if (v !== null && !DATE_RE.test(v)) return badRequest(k + ' must be YYYY-MM-DD');
  }
  if (from && to) {
    if (from > to) return badRequest('from must not be after to');
    if ((Date.parse(to) - Date.parse(from)) / 86400000 > MAX_DAYS) return badRequest('At most ' + MAX_DAYS + ' days at a time.');
  }
  return ok(await driverStats(db, { from, to }));
});
