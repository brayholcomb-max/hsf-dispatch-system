/* /api/operator/contingency — WHO DO I CALL?
 *
 * Its own request, and only ever on demand. This solves the day once per
 * scenario, so it is the most expensive thing the Operator app can ask for —
 * several times the cost of the preflight, which is itself the reason TODAY no
 * longer plans the route inline. Nothing loads this screen for you.
 *
 * The travel matrix is fetched once and reused across every scenario (see
 * `dayWorld`), so the cost is CPU rather than a mapping bill that scales with
 * how many people are on the roster.
 */

import { handler, ok, badRequest, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { contingenciesFor } from '../../_lib/contingency.mjs';
import { storedStaffing } from '../../_lib/staffing-refresh.mjs';
import { businessToday } from '../../_lib/business-date.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date') || businessToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('date should look like 2026-09-12');

  /* A DAY THAT CANNOT BE SOLVED HAS NO CONTINGENCIES, and saying so plainly is
     better than a 500 the screen renders as an empty list. */
  let result = null;
  try {
    /* WHO could take it comes from the one stored staffing answer (ST1). */
    const staffing = await storedStaffing(db, date).catch(() => null);
    result = await contingenciesFor(db, context.env, date, { staffing });
  } catch (e) {
    return ok({ date, contingency: null,
                unavailable: 'The day could not be planned, so there is nothing to compare against.' });
  }
  return ok({ date, contingency: result });
});
