/* 5.0H.81F Stage C2 - THE BARN COUNT IS EVIDENCE.
 *
 * A COUNT load (the driver's last load of the day) is counted onto the truck to
 * one total target. What the driver counted, and when counting began and ended,
 * is recorded with a LOAD_COUNTED event on route_load_events.
 *
 * counted_pieces      what the driver counted onto the truck. Never what was
 *                     delivered, and never a measurement of the truck.
 * count_started_at    the phone's time of the first number put into the counter.
 * count_completed_at  the phone's time of LOAD READY.
 *
 * Count time is learned from these two stamps, not invented. A NO COUNT load
 * has no LOAD_COUNTED row: nobody counted it, so there is nothing to record.
 *
 * ADDITIVE ONLY. Three nullable columns written by the same INSERT as the
 * event, so the append-only trigger on route_load_events is unaffected.
 */
ALTER TABLE route_load_events ADD COLUMN counted_pieces INTEGER;
ALTER TABLE route_load_events ADD COLUMN count_started_at TEXT;
ALTER TABLE route_load_events ADD COLUMN count_completed_at TEXT;
