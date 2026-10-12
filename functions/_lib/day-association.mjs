/* WHICH OPERATING DAY A RECORD BELONGS TO, WHEN IT WAS FILED ON THE WRONG ONE (data-repair-1, C).
 *
 * A phone sometimes files a tap against the wrong route (Warrick's 10/3 barn tap landed on his 9/19
 * route). The tap is evidence and is never edited: route_load_events is append-only by trigger. The
 * repair is a row in day_association_overrides saying which route and Georgia day the record belongs
 * to; the LATEST row for a record is its association, and moving it back is another row.
 *
 * This file is the one place that says how a day-level read honors that. Each reader that groups
 * load events by route or by day uses these two fragments in place of `le.route_id` and
 * `le.delivery_date`; with no override they evaluate to exactly those columns, so every read is
 * unchanged until a repair is made.
 *
 * What honors it (pay, shift and day economics): the shift read model and every statement built on
 * it (hours, barn arrival, how the day ended, labor evidence), the day-money pay line, and the day
 * economics / plan-actuals load timings. What deliberately does not: the Driver app's own view of
 * its loads and the truck-switch / onboard-wood reads, which describe where physical wood is, not
 * which day was worked. */

export const LOAD_EVENT = 'ROUTE_LOAD_EVENT';

const latest = (column, alias) =>
  `(SELECT ov.${column} FROM day_association_overrides ov
     WHERE ov.entity_type = '${LOAD_EVENT}' AND ov.entity_id = ${alias}.id
     ORDER BY ov.created_at DESC, ov.rowid DESC LIMIT 1)`;

/* The route a load event is read as belonging to. */
export const loadEventRouteSql = (alias = 'le') => `COALESCE(${latest('corrected_route_id', alias)}, ${alias}.route_id)`;

/* The operating day a load event is read as belonging to. */
export const loadEventDaySql = (alias = 'le') => `COALESCE(${latest('corrected_day', alias)}, ${alias}.delivery_date)`;

/* The current association of one record, for the repair preview and its tests. */
export async function currentAssociation(db, entityId) {
  const ov = await db.prepare(
    `SELECT id, corrected_route_id, corrected_day, original_route_id, original_day, original_at, reason, actor, created_at
       FROM day_association_overrides WHERE entity_type = ? AND entity_id = ?
      ORDER BY created_at DESC, rowid DESC LIMIT 1`).bind(LOAD_EVENT, entityId).first();
  return ov || null;
}
