/* FIRST ROUTES: RIDE-ALONG WITH LYLE (owner 2026-10-17).

   Training never decides who can pair a phone, open the app, be put on a route or have a day
   approved. The last time a new driver was trained, the ride-along stalled because his phone
   was not "cleared"; the owner's answer was that the clear should not exist. Ride-alongs are
   always with Lyle, so what Lyle needs is a plain marker, not a gate.

   The marker is about EXPERIENCE, not `drivers.training_status` (owner, same evening: every
   driver is marked READY). A driver who has never completed a delivery on a route before the
   day in question is on his first routes. The marker stays for the whole of that first day,
   because the completions that clear it are counted only from EARLIER days, and is gone from
   the next day on.

   `training_status` is still stored, shown on DRIVERS & TRUCKS and editable there. It is a
   preference when choosing between equals, never a filter. */

import { selectIn } from './db.mjs';

export const RIDE_ALONG_WORDS = 'First routes: ride-along with Lyle';

/* The ids in `driverIds` with no COMPLETE stop on any route dated before `date`.
   Without a date, any completed stop at all counts. */
export async function firstRouteDriverIds(db, driverIds, date) {
  const ids = [...new Set((driverIds || []).filter(Boolean).map(String))];
  if (!ids.length) return new Set();
  const dated = !!date;
  const rows = await selectIn(db, (q) =>
    `SELECT r.driver_id, COUNT(*) AS n
       FROM route_stops s JOIN routes r ON r.id = s.route_id
      WHERE s.status = 'COMPLETE' ${dated ? 'AND r.route_date < ?' : ''}
        AND r.driver_id IN (${q})
      GROUP BY r.driver_id`, ids, dated ? [date] : []).catch(() => null);
  /* A read that failed says nothing about anybody: no marker rather than a wrong one. */
  if (rows === null) return new Set();
  const done = new Set(rows.filter((r) => Number(r.n) > 0).map((r) => String(r.driver_id)));
  return new Set(ids.filter((id) => !done.has(id)));
}

/* True for READY, the one stored value that means "signed off". Used only to order equals. */
export function isTrained(row) {
  return String((row && row.training_status) || '').toUpperCase() === 'READY';
}
