/* /api/operator/crew-week — THE ROUGH PLAN FOR THE CREW (books-rhythm-1, Operator 5.0H.132.0).
 *
 *   GET [?today=YYYY-MM-DD]   the owner's group text for the next week or so, from approved and draft routes and the
 *                             recorded YES answers, with the recipients as full names. Reads only; HSF sends nothing. */
import { handler, ok, badRequest, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { crewWeek } from '../../_lib/crew-week.mjs';
import { businessToday } from '../../_lib/business-date.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const asked = new URL(context.request.url).searchParams.get('today');
  if (asked && !/^\d{4}-\d{2}-\d{2}$/.test(asked)) return badRequest('today looks like 2026-10-22');
  return ok({ crew: await crewWeek(db, { today: asked || businessToday() }) });
});
