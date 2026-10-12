/* /api/operator/outreach — WHO TO ASK, WHAT TO SAY, WHAT THEY SAID (DO1, 2026-09-22).
 *
 *   GET  ?date=YYYY-MM-DD
 *        The day's staffing answer (stored by the background refresh — nothing is solved here),
 *        each relevant driver's status, the kind of ask (SOFT_ASK / WORK_OFFER / none), the words,
 *        their expected shift and pay, and Lyle's one-line summary. `updating: true` while the
 *        answer is being worked out again.
 *
 *   POST { date, driver_id, action: 'copied' | 'sent', kind, text }
 *        What honestly happened to the message: copied into Messages, or Bray says he sent it.
 *   POST { date, action: 'group_sent', scope: 'TEAM' | 'EVERYONE' }
 *        I SENT IT for the ONE group text (owner rule 2026-10-11: never a text per person). The server builds
 *        the list: active drivers who have not answered NO for that date; EVERYONE only when the team was
 *        asked and the day is still short. GET carries it as `group_round`.
 *   POST { date, driver_id, action: 'answer', answer: YES|NO|MAYBE, said, start?, end?, am_pm? }
 *        What the driver said. YES to a WORK OFFER accepts THAT offer's shift; YES to a soft ask
 *        is soft availability (never planned) with whatever hours he gave.
 *   POST { date, driver_id, action: 'withdraw', confirm_release? }
 *        HSF no longer needs him. Releasing accepted work needs confirm_release: true.
 *   POST { date, action: 'choose', option: 'SUGGESTED' | 'RESILIENCE' | null }
 *        Bray chooses the cheaper or the better-prepared plan; only then are work offers drafted.
 *
 * NOTHING HERE SENDS A MESSAGE. */
import { handler, ok, badRequest, readJson, requireDb, fail } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { outreachView, recordOutreach, syncOutreachObligations, OutreachError } from '../../_lib/outreach.mjs';
import { AvailabilityError } from '../../_lib/availability-state.mjs';
import { refreshStaffingInBackground } from '../../_lib/staffing-refresh.mjs';
import { repairInBackground } from '../../_lib/route-repair-auto.mjs';

const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  const date = new URL(context.request.url).searchParams.get('date');
  if (!isDate(date)) return badRequest('date=YYYY-MM-DD is required');
  const view = await outreachView(db, date);
  /* An answer that is out of date is brought current after the response, never while Bray waits. */
  if (view.updating || !view.state) refreshStaffingInBackground(context, requireDb(context.env), { include: [date] });
  return ok(view);
});

export const onRequestPost = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (!body) return badRequest('Body is not valid JSON');
  /* READ writes nothing and needs no day: it only says how some words would be saved. */
  if (body.action === 'read') return ok(await recordOutreach(db, { ...body, date: body.date || '0000-00-00' }));
  if (!isDate(body.date)) return badRequest('date=YYYY-MM-DD is required');
  let result;
  try {
    result = await recordOutreach(db, { ...body, actor: (actor && actor.identity) || 'operator' });
  } catch (e) {
    if (e instanceof OutreachError) {
      return fail(e.code === 'CONFIRM_RELEASE' ? 409 : 400, e.code, e.message, e.extra);
    }
    if (e instanceof AvailabilityError) return fail(400, e.code, e.message, e.extra);
    throw e;
  }
  /* A driver's answer changes the day: a sent day may need repairing, and staffing always
     recomputes. Bray's cards follow at once from the stored answer. */
  if (body.action === 'answer' || body.action === 'withdraw') {
    await repairInBackground(context, body.date,
      (String(body.answer || '').toUpperCase() === 'YES' || (result && result.state === 'CAN_DRIVE')) ? 'DRIVER_HOURS_CHANGED' : 'DRIVER_WITHDREW',
      body.driver_id);
  }
  /* EVERY ANSWER RECOMPUTES THE DAY, soon: a short coalesce window, so a yes that makes the day work
     clears the staffing card within seconds instead of the next 20-second slot. */
  refreshStaffingInBackground(context, requireDb(context.env), body.action === 'answer' || body.action === 'withdraw' ? { coalesce: 3, include: [body.date], only: body.date } : {});
  await syncOutreachObligations(db, body.date).catch(() => null);
  return ok({ ...result, message_sent_by_hsf: false });
});
