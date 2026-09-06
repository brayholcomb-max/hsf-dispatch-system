/* /api/operator/driver-reminder?driver_id=… — the text to send a driver whose
   day the app did not record.
 *
 * Harlan should not have to work out what happened and then compose a message.
 * HSF has the checkpoint evidence; it can write the message. One tap on the
 * unresolved card, one paste into Messages.
 *
 * The wording says the APP RECORD is incomplete, never that the driver failed
 * to deliver — because nobody knows whether he delivered, which is the whole
 * reason the message is being sent. */

import { handler, ok, badRequest, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { reminderFor } from '../../_lib/driver-reminder.mjs';
import { unfinishedStops } from '../../_lib/unfinished-stops.mjs';
import { businessToday } from '../../_lib/business-date.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;

  const url = new URL(context.request.url);
  const driverId = String(url.searchParams.get('driver_id') || '').trim();
  if (!driverId) return badRequest('Which driver?');

  const date = url.searchParams.get('date') || businessToday();
  const open = await unfinishedStops(db, { date });
  const mine = open.filter((u) => u.driver_id === driverId);
  if (!mine.length) {
    return ok({ reminder: null, says: 'Nothing of theirs is unresolved.' });
  }

  const r = await reminderFor(db, { driverId, stopIds: mine.map((u) => u.stop_id) });
  return ok({ reminder: r, stop_count: mine.length });
});
