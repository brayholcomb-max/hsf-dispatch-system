/* /api/driver/availability — the driver says whether he can work, in his own words.

     GET                       → every day HSF is working that he can answer for
     GET  ?date=YYYY-MM-DD     → one day
     POST { date, answer: YES|MAYBE|NO  (or state: CAN_DRIVE|MAYBE|CANNOT_DRIVE), start, end, end_is_hard, note }
                               → his answer. YES is CAN_DRIVE and PLANS; MAYBE is shown, never planned.
                                 The response carries the contract state (availability-state.mjs).

   WHAT THIS IS NOT. It is not a second availability system. The write goes through the same
   recorded-answer path the Operator's own screen uses, into the same row, read by the same
   planner. What is new is only who is allowed to make it: before this, the one person who knew
   the answer was the one person who could not enter it.

   AND IT DOES NOT ASSIGN ANYBODY. A yes here is an answer, not a route. Work still comes from the
   plan, and being on a route still requires the Operator to approve a day. */

import { handler, ok, badRequest, unauthorized, forbidden, readJson, requireDb }
  from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { refreshStaffingInBackground } from '../../_lib/staffing-refresh.mjs';
import { repairInBackground } from '../../_lib/route-repair-auto.mjs';
import { eventsInBackground } from '../../_lib/operator-events.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { answerableDays, driverDayView, recordDriverAnswer, assumedHoursWords,
  DriverAvailabilityError, ANSWERS, HORIZON_DAYS } from '../../_lib/driver-availability.mjs';

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const today = businessToday();
  const url = new URL(context.request.url);
  const one = url.searchParams.get('date');

  if (one) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(one)) return badRequest('date=YYYY-MM-DD');
    return ok({ today, day: await driverDayView(db, who.driverId, one, { today }) });
  }

  const dates = await answerableDays(db, { today });
  const days = [];
  for (const d of dates) days.push(await driverDayView(db, who.driverId, d, { today }));

  return ok({
    today,
    horizon_days: HORIZON_DAYS,
    answers: ANSWERS,
    assumed_hours: assumedHoursWords(),
    days,
    /* Said in the response as well as on the screen: nothing here texts anybody, and answering
       is not the same as being given work. */
    sends_message: false
  });
});

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const body = await readJson(context.request);
  const today = businessToday();

  let result;
  try {
    result = await recordDriverAnswer(db, {
      driverId: who.driverId,
      date: String(body.date || ''),
      answer: body.answer,
      state: body.state,
      start: body.start,
      end: body.end,
      end_is_hard: body.end_is_hard === undefined ? null : body.end_is_hard,
      note: body.note || null,
      today
    });
  } catch (e) {
    if (e instanceof DriverAvailabilityError) return badRequest(e.message, { code: e.code });
    /* An OutreachError carries a code too, and its message is already written for a person. */
    if (e && e.code) return badRequest(e.message, { code: e.code });
    throw e;
  }

  /* THE DAY IS WORKED OUT AGAIN, AFTERWARDS AND IN THE BACKGROUND.
   *
   * The same two follow-ups the Operator's own availability write makes, in the same order and for
   * the same reasons: a repair when a driver who may already be on an approved route changed what
   * he can do, then staffing. The driver does not wait for a solve to see his own answer recorded;
   * his tap is finished the moment the row is written. */
  const repair = {};
  await repairInBackground(context, result.date,
    result.answer === 'YES' ? 'DRIVER_HOURS_CHANGED' : 'DRIVER_WITHDREW', who.driverId, repair);
  const staffingJob = refreshStaffingInBackground(context, db, { coalesce: 3, include: [result.date], only: result.date });
  /* A DRIVER WHO DROPS OUT IS WHAT LYLE MOST NEEDS TO HEAR (notify-lyle-1). The event sync that
     sends that buzz runs AFTER the repair and the staffing answer, never beside a solve (OCP1). */
  eventsInBackground(context, db, { after: Promise.all([repair.job || null, staffingJob]) });

  return ok({ ...result, day: await driverDayView(db, who.driverId, result.date, { today }) });
});
