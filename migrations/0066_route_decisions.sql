/* 5.0H.81D — LYLE'S ROUTE EDITS ARE DECISIONS THE PLANNER HONOURS.
 *
 * 0063 let the Operator say one thing about a day's route: "this customer
 * first". Every other edit the planning screen offered — EARLIER, LATER, move a
 * stop to another driver — rewrote rows on a DRAFT route, and approval rewrites
 * every route_stop from a fresh solve. So those edits had no consequence math
 * (the arrangement they produced had no times, no loads, no promise check), and
 * the approval that sent the day silently undid them.
 *
 * They are now the same kind of record as a FIRST pin: a decision against the
 * DAY and the ORDER, read by every planner, enforced by the solver, costed
 * against HSF's own plan, and refused before it is stored if it would break a
 * promise, overload a truck, or leave somebody undelivered.
 *
 *   FIRST     this delivery first (0063). target_driver_id optional.
 *   DRIVER    this delivery goes with target_driver_id. HSF picks where.
 *   SEQUENCE  this delivery is at seq_rank in target_driver_id's order, as Lyle
 *             arranged it. HSF recomputes the loads, the reload, the times.
 *
 * ADDITIVE ONLY. Two nullable columns. Every existing FIRST row reads exactly
 * as before. One live decision per order per day stays the rule (0063's unique
 * index), so a delivery cannot be both "with Alton" and "third for Cole".
 */
ALTER TABLE route_order_pins ADD COLUMN target_driver_id TEXT;
ALTER TABLE route_order_pins ADD COLUMN seq_rank INTEGER;
