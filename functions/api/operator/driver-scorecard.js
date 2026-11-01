/* GET /api/operator/driver-scorecard?window=season|90d|30d — who to use first (driver-scorecard-1, owner 2026-11-01).

   Every driver compared on speed, reviews, reliability / logistics fit and economics, with a composite 0-100, a tier
   (USE FIRST / USE / DEVELOP / WATCH) and a one-line why with the evidence. READ ONLY and computed on the request from what
   HSF already records (functions/_lib/driver-scorecard.mjs), so it re-evaluates itself every time it is opened. The weights
   are the owner's, saved through POST /api/operator/settings { key: 'scorecard', value: { speed, reviews, reliability,
   economics } }. Default window: this season. */
import { handler, ok, badRequest, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { driverScorecard, WINDOW_KEYS } from '../../_lib/driver-scorecard.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const window = String(url.searchParams.get('window') || 'season').trim().toLowerCase();
  if (!WINDOW_KEYS.includes(window)) return badRequest('window must be one of ' + WINDOW_KEYS.join(', '));
  return ok(await driverScorecard(db, { window }));
});
