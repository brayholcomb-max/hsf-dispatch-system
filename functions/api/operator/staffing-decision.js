/* /api/operator/staffing-decision?date=YYYY-MM-DD — HOW MANY DRIVERS, AND WHO TO ASK (S5).
 *
 * Solves the day for the confirmed drivers and for the best few people who could be asked, and answers ENOUGH /
 * SUGGESTED / REQUIRED by the owner's rule (every customer promise kept; then the lowest supported cost; ties to fewer
 * drivers). Keeps the ONE day-level staffing card and Bray's truck questions current as a side effect, so the card
 * follows every change the next time anyone looks. Texts nobody, records no answer, changes no plan.
 *
 * Lyle sees `words` and `ask`; `comparison` is for Bray's Details.
 */
import { handler, ok, badRequest, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { staffingDecision, syncStaffingObligations } from '../../_lib/staffing-decision.mjs';
import { storeAnswer } from '../../_lib/staffing-refresh.mjs';
import { syncOutreachObligations } from '../../_lib/outreach.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date') || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('date=YYYY-MM-DD is required');
  const syntheticRoad = testControlsEnabled(context.env) && context.request.headers.get('X-HSF-Test-Road') === '1';
  const decision = await staffingDecision(db, context.env, date, { syntheticRoad });
  try { await syncStaffingObligations(db, decision); } catch { /* the answer stands even if the card could not be saved */ }
  /* A solve on demand is an answer like any other: kept, so outreach reads it (DO1). (The synthetic
     road exists only under test controls, where it is the day's road.) */
  try { await storeAnswer(db, date, null, decision); await syncOutreachObligations(db, date); } catch { /* reading still answers */ }
  const isBray = actor && (actor.identity === 'BRAY' || actor.identity === 'ADMIN');
  return ok({ date, staffing: isBray ? decision : { ...decision, comparison: undefined } });
});
