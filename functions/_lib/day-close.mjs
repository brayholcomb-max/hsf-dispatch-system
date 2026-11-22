/* WHEN A DRIVER'S DAY IS ACTUALLY OVER (5.0H.66).

   THREE ACCIDENTS USED TO CLAIM TO BE THIS FACT, and none of them was it:

     NAVIGATION      Tapping "End route" to see what was left wrote
                     RETURNED_TO_BARN. The driver was in a driveway.
     COMMUNICATION   Tapping "Copy" on the route-complete message emitted
                     ROUTE_COMPLETE and ended location sharing.
     INFERENCE       The server said CLOSED the moment the last stop went
                     COMPLETE, with no close time at all.

   The three disagreed with each other and with the truck. This module is the
   one place that answers the question, and it answers it only from things a
   person confirmed.

   THE SHAPE OF A DAY, after the last customer:

     DELIVERIES_DONE        every stop resolved; the driver is not delivering
       ↓ (the driver confirms where the truck actually ended up)
     RETURN_CONFIRMED       BARN or a named HANDOFF — never both, never guessed
       ↓ (FINISH DAY)
     CLOSED                 a durable fact with a real time on it

   DELIVERIES BEING DONE IS NOT THE DAY BEING DONE. Between those two the
   driver is not working and not finished, and pretending otherwise is what
   made a route look closed while HSF's cash was still in somebody's truck. */
import { businessDate } from './business-date.mjs';

/* The only two truthful answers to "where did the truck end up". A handoff is
   not a barn return: it is a real end to a driver's day and a real place, and
   calling it BARN would put a false barn arrival into the learning layer. */
export const RETURN_KINDS = ['BARN', 'HANDOFF', 'NOT_RECORDED'];

/* What FINISH DAY is allowed to record about HSF's property and HSF's money.
   There is no third value and there is no default: a checklist nobody ticked
   is not DONE, it is missing, and the close says so. */
export const HANDOFF_STATES = ['DONE', 'EXCEPTION'];

export const DAY_CLOSE_EVENT = 'DAY_CLOSED';

/* "THE OFFICE MOVED THESE / I'M NOT DOING THEM" (move-stop-1, Desmond Sunday 2026-11-22). Six stops were handed to other
   drivers by text; they stayed PENDING on his route, so FINISH DAY was refused and he could not end his day. A close may
   name stops it leaves open, with why. Such a stop is NOT settled: nothing is recorded on it, no money, it stays owed and
   on HSF's books as open, and the office is told by name (an exception per stop). Only a stop with nothing delivered,
   paid or finished on it can be left this way; a stop he delivered goes through "Did you deliver <name>?" as before. */
export const LEAVE_OPEN_WHY = Object.freeze({ OFFICE_MOVED: 'the office moved it to another driver', NOT_DOING: 'he is not doing it' });
export const LEAVE_OPEN_EXCEPTION = 'DRIVER_LEFT_STOP';
/* Recorded on a stop, these say it WAS delivered (or paid): it is never left open by FINISH DAY. */
export const DELIVERED_EVENTS = ['DELIVERED', 'PAYMENT', 'COMPLETE'];

/* { ids: [route_stop_id], why: OFFICE_MOVED | NOT_DOING, note } or null. */
export function readLeaveOpen(body) {
  const l = body && body.leave_open;
  if (!l || typeof l !== 'object') return null;
  const ids = (Array.isArray(l.stop_ids) ? l.stop_ids : []).map((x) => String(x || '').trim()).filter(Boolean);
  if (!ids.length) return null;
  const why = String(l.why || '').toUpperCase();
  return { ids: [...new Set(ids)], why: LEAVE_OPEN_WHY[why] ? why : 'NOT_DOING', note: String(l.note || '').trim().slice(0, 300) };
}

/* --------------------------------------------------------------------------
   WHAT A CLOSE MUST CONTAIN
   -------------------------------------------------------------------------- */

/* Refuses a close that would record something untrue, and names the missing
   fact rather than a code. Returns null when the close may be written.

   NOT CHECKED HERE: whether the driver "should" be closing. That is the
   phone's business and the phone owns the button. This checks that what
   arrived is a fact rather than a shape. */
export function closeRefusal({ route, driverId, stops, body, leftOpen = 0 }) {
  if (!route) return { reason: 'NO_ROUTE', says: 'There is no route to close.' };
  if (route.driver_id !== driverId) {
    return { reason: 'NOT_YOUR_ROUTE', says: 'That is not your route.' };
  }

  const total = Number((stops && stops.total) || 0);
  /* A stop the driver left open by name (readLeaveOpen) is answered for: the office has it, it is still owed. */
  const settled = Number((stops && stops.settled) || 0) + Number(leftOpen || 0);
  /* EVERY CUSTOMER IS ANSWERED FOR. Not "most", and not "the driver said so":
     the server counts its own rows. A stop still open at close is work nobody
     has finished, and closing the day over the top of it is how a delivery
     gets forgotten between Saturday and Monday. */
  if (total > 0 && settled < total) {
    const open = total - settled;
    return {
      reason: 'STOPS_UNRESOLVED',
      says: open === 1
        ? 'One stop is still open. Finish it or record what happened, then close the day.'
        : open + ' stops are still open. Finish them or record what happened, then close the day.',
      open
    };
  }

  const kind = String((body && body.return_kind) || '').toUpperCase();
  if (!kind) {
    return { reason: 'RETURN_NOT_CONFIRMED',
      says: 'Confirm where the truck ended up before closing the day.' };
  }
  if (!RETURN_KINDS.includes(kind)) {
    return { reason: 'BAD_RETURN_KIND', says: 'That is not a place a day can end.' };
  }
  /* A HANDOFF HAS A NAME. "Somewhere that is not the barn" is not a fact
     anybody can act on when the wood or the cash has to be found on Monday. */
  if (kind === 'HANDOFF' && !String((body && body.return_label) || '').trim()) {
    return { reason: 'HANDOFF_NEEDS_A_PLACE',
      says: 'Say where you handed off, so the wood and the money can be found.' };
  }

  for (const f of ['money_handoff', 'property_handoff']) {
    const v = body && body[f];
    if (v !== undefined && v !== null && v !== '' && !HANDOFF_STATES.includes(String(v).toUpperCase())) {
      return { reason: 'BAD_HANDOFF_STATE', says: 'That is not a handoff answer.' };
    }
    /* AN EXCEPTION HAS TO SAY WHAT HAPPENED, or it is just a way of skipping
       the question that leaves no trail. */
    if (String(v || '').toUpperCase() === 'EXCEPTION') {
      const note = String((body && body[f.split('_')[0] + '_note']) || '').trim();
      if (!note) {
        return { reason: 'EXCEPTION_NEEDS_A_REASON',
          says: 'Say what happened, so somebody can put it right.' };
      }
    }
  }
  return null;
}

/* WAS THIS CLOSE RECORDED ON THE DAY IT DESCRIBES?

   Conrad closed 5 September on 6 September. That is a real confirmation and it
   is kept exactly as it arrived — but it is not a Saturday return time, and the
   learning layer may never treat it as one. */
export function recordedLate({ routeDate, closedAt }) {
  const day = String(routeDate || '');
  /* The close's GEORGIA date (2026-10-06): a close at 8:30 PM Eastern on the route's own day is already
     the next day in UTC, and comparing the UTC date marked every evening close late. */
  const on = (closedAt && businessDate(Date.parse(closedAt))) || String(closedAt || '').slice(0, 10);
  return !!(day && on && on > day);
}

/* --------------------------------------------------------------------------
   THE READ
   -------------------------------------------------------------------------- */

export async function dayCloseFor(db, routeId) {
  if (!db || !routeId) return null;
  return db.prepare(`SELECT * FROM route_day_close WHERE route_id = ?`)
    .bind(String(routeId)).first();
}

/* THE RETURN TIMESTAMP THE LEARNING LAYER IS ALLOWED TO USE.

   Null unless the return was physically confirmed on the day it happened. A
   late historical closeout keeps its own recorded time in the row above and
   contributes nothing here, because an evening spent tidying up last Saturday
   is not last Saturday's shift. */
export function learnableReturnAt(close) {
  if (!close) return null;
  if (Number(close.recorded_late) === 1) return null;
  if (!close.return_at) return null;
  if (close.return_kind !== 'BARN' && close.return_kind !== 'HANDOFF') return null;
  /* The return itself must also be same-day. A driver who got back on Saturday
     and closed on Saturday is the ordinary case and is eligible; anything else
     is a reconstruction. */
  if ((businessDate(Date.parse(close.return_at)) || String(close.return_at).slice(0, 10)) !== String(close.delivery_date)) return null;
  return close.return_at;
}

/* What the Operator is told, in words, about a day that is not closed yet.
   Only ever produced for a real exception — a normally-proceeding closeout is
   not Harlan's business and does not appear on TODAY at all. */
export function saysAboutOpenCloseout({ driverFirstName, stopsSettled, minutesOpen }) {
  const who = driverFirstName || 'A driver';
  return {
    headline: who.toUpperCase() + ': DELIVERIES DONE — FINISH DAY STILL OPEN',
    detail: 'Every stop is settled' +
      (stopsSettled ? ' (' + stopsSettled + ')' : '') +
      ', and the day has not been closed on the phone' +
      (minutesOpen ? ' for ' + minutesOpen + ' minutes' : '') +
      '. HSF cash, the shirt and any extra wood are still out until it is.',
    action: 'Text ' + who + ': "Can you open HSF and tap FINISH DAY when you get a second?"'
  };
}
