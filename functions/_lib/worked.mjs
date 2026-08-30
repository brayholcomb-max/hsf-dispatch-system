/* WHAT "ALREADY WORKED ON" MEANS — in one place (5.0H.21, Part 1).

   Three different places decided this independently, and all three said the
   same wrong thing: `status != 'PENDING'` OR any recorded event. That was
   correct about a delivery and wrong about a cancellation, which is also not
   PENDING and also records an event. So a customer who called off made their
   stop permanently "worked": it could not be removed, and re-planning the rest
   of the Saturday around them was refused.

   Worked means somebody actually did something to it:

     the stop is COMPLETE, or
     an event was recorded that is not itself a record of it being called off.

   Migration 0029's delete trigger enforces exactly this predicate at the
   database. This is the same rule for the endpoints, so the message a person
   reads and the guarantee the database keeps cannot drift apart. */

/* Events that are the record of an order being called off or changed, rather
   than of work happening at the customer's house. */
export const NON_WORK_EVENTS = ['CANCELLATION', 'ORDER_CHANGE'];

/* The SQL fragment that counts real work for a stop, given its alias. */
export const workEventCountSql = (alias) =>
  `(SELECT COUNT(*) FROM completion_events e
     WHERE e.route_stop_id = ${alias}.id
       AND e.event_type NOT IN ('CANCELLATION', 'ORDER_CHANGE'))`;

/* `row` needs `status` and a count of NON-cancellation events. */
export function isWorked(status, workEventCount) {
  const st = String(status || '').toUpperCase();
  if (st === 'CANCELED') return false;   // called off is not worked
  return st === 'COMPLETE' || Number(workEventCount || 0) > 0;
}

/* A stop that is neither work nor a live obligation — safe to drop from a
   re-plan. */
export function isCanceled(status) {
  return String(status || '').toUpperCase() === 'CANCELED';
}
