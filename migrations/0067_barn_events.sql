/* 5.0H.81E Stage C1 - BARN EVENTS ARE PART OF THE APPROVED ROUTE.
 *
 * COUNT or NO COUNT is derived once, by the engine, from each driver's loads
 * (vendor/optimizer/count.ts). A departure with another reload after it is NO
 * COUNT and the driver fills the truck. The driver's last departure to make
 * deliveries is COUNT, one total target of ceil(remaining pieces x 1.05), and
 * that target has to fit the truck.
 *
 * routes.barn_events_json
 *   The approved day's barn events, frozen at approval beside the load bands
 *   they were derived from. The Driver download, the printed packet and the
 *   Operator read this one answer instead of each working it out.
 *
 * route_load_events.barn_event_json
 *   The barn event as it stood when the driver began that load (LOAD_STARTED).
 *   Executed departures are history. A later cancellation or a new order
 *   re-derives only the future, and this row is what says what already happened.
 *
 * ADDITIVE ONLY. Two nullable columns. Routes approved before this pass read
 * back with no barn events, which every reader treats as unknown, not as NO
 * COUNT. The append-only trigger on route_load_events is unaffected, because
 * the column is written by the same INSERT that writes the event.
 */
ALTER TABLE routes ADD COLUMN barn_events_json TEXT;
ALTER TABLE route_load_events ADD COLUMN barn_event_json TEXT;
