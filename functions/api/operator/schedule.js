/* THE SCHEDULE — GET /api/operator/schedule?from=YYYY-MM-DD&days=N (schedule-tab-1, owner 2026-10-18).
 *
 * What the Operator's SCHEDULE tab reads: day by day from `from` (default: the business today), `days`
 * long (default 7, at most 21), whether each day was sent to the drivers, not sent yet, or has nothing
 * booked, and for each who is driving, from what time, which customers in what order and what is due.
 *
 * READ-ONLY. No planner solve, no repair, no event job; every fact comes from rows already stored
 * (functions/_lib/schedule-view.mjs). Operator only. */

import { handler, ok, badRequest, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { scheduleView, SCHEDULE_DEFAULT_DAYS, SCHEDULE_MAX_DAYS } from '../../_lib/schedule-view.mjs';
import { coalescingDb } from '../../_lib/d1-coalesce.mjs';
import { basemapFor } from './route-map.js';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const from = url.searchParams.get('from');
  if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) return badRequest('from should look like 2026-10-18');
  const rawDays = url.searchParams.get('days');
  let days = SCHEDULE_DEFAULT_DAYS;
  if (rawDays !== null && rawDays !== '') {
    days = Number(rawDays);
    if (!Number.isInteger(days) || days < 1) return badRequest('days should be a whole number from 1 to ' + SCHEDULE_MAX_DAYS);
    days = Math.min(days, SCHEDULE_MAX_DAYS);
  }
  /* READS STARTED TOGETHER GO TOGETHER (operator-parity-1, the live SCHEDULE took ~1.8 s): the seven days' room reads
     (day-room.mjs) run at once, and a coalescing binding sends reads started together as one batch (d1-coalesce.mjs). */
  const startedMs = Date.now();
  const cdb = coalescingDb(db);
  const view = await scheduleView(cdb, { from: from || null, days });
  /* THE STREET MAP (operator-parity-1): the same browser key the day review and NOW are handed, for the day's map. */
  return ok({ ...view, basemap: basemapFor(context.env),
    perf: { d1_round_trips: cdb.stats.trips, d1_statements: cdb.stats.statements, server_ms: Date.now() - startedMs } });
});
