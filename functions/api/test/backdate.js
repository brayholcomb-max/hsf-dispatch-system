/* POST /api/test/backdate — move a synthetic route to a past day. TEST ONLY.

   WHY THIS HAD TO EXIST. The late-closeout path is entirely about days that are
   OVER, and `emptyDays` — correctly — only ever hands out days in the future,
   because that is where a plannable Saturday lives. Without a way to make a
   fixture day past, the most important assertions in the late-closeout suite
   silently did not run: the suite reported green while never once proving that
   a confirmation records the delivery, dates it to the day of the work, and
   invents no service time.

   A test that skips its own subject and still says PASSED is worse than a
   failing one, so this exists rather than leaving that hole.

   In production HSF_TEST_CONTROLS is absent and this answers 404 — it is not a
   capability there, which `/api/health` reports as `test_controls: false`. It
   also refuses any route that is not obviously synthetic, so that even in a
   test environment it cannot be pointed at a real Saturday. */

import { handler, ok, badRequest, notFound, readJson, requireDb, testControlsEnabled }
  from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const onRequestPost = handler(async (context) => {
  if (!testControlsEnabled(context.env)) {
    return new Response('Not found', { status: 404 });
  }
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const routeId = String(body.route_id || '').trim();
  const date = String(body.date || '').trim();
  if (!routeId) return badRequest('route_id is required');
  if (!DATE.test(date)) return badRequest('date must look like 2026-08-15');

  const route = await db.prepare(
    `SELECT r.id, r.route_date, d.display_name
       FROM routes r JOIN drivers d ON d.id = r.driver_id
      WHERE r.id = ?`).bind(routeId).first();
  if (!route) return notFound('No such route');

  /* SYNTHETIC ONLY, BY NAME. Every fixture driver in this repository is
     prefixed ZZ; nothing real is. Refusing anything else means this cannot be
     turned on a genuine day even by accident in a test environment. */
  if (!/^ZZ /.test(String(route.display_name || ''))) {
    return badRequest('That route does not belong to a synthetic ZZ driver.');
  }

  const before = route.route_date;
  await db.prepare(`UPDATE routes SET route_date = ? WHERE id = ?`).bind(date, routeId).run();
  /* THE ORDERS TOO, WHEN ASKED (CUSTOMER PROMISE 2). Moving only the route leaves its orders dated
     on the old day, so anything that counts a day by its orders (the Saturday card) sees an empty
     day while the route and the texts say otherwise. Opt-in, so every older caller is unchanged. */
  let ordersMoved = 0;
  if (body.with_orders === true) {
    const r = await db.prepare(
      `UPDATE orders SET planned_date = ?
        WHERE id IN (SELECT order_id FROM route_stops WHERE route_id = ?)`).bind(date, routeId).run();
    ordersMoved = Number((r && r.meta && r.meta.changes) || 0);
  }
  /* THE COMPLETIONS TOO, WHEN ASKED (day-after-1). The day after counts from when each stop was COMPLETED, so a fixture
     that moves a delivery into the past has to move its completion events with it (to 1:30 PM Eastern on that day).
     Opt-in, so every older caller is unchanged. */
  let completionsMoved = 0;
  if (body.with_completions === true) {
    const at = date + 'T17:30:00.000Z';
    const r = await db.prepare(
      `UPDATE completion_events SET client_created_at = ?, server_received_at = ?
        WHERE route_stop_id IN (SELECT id FROM route_stops WHERE route_id = ?)`).bind(at, at, routeId).run();
    completionsMoved = Number((r && r.meta && r.meta.changes) || 0);
  }
  /* WHEN IT WAS APPROVED, WHEN ASKED (OS1 field lane). A departure queued at a barn with no
     signal keeps the phone's time only if it is after the route's approval, and a fixture route
     is approved seconds before the test taps. Opt-in and ISO-only, so every older caller is
     unchanged. */
  let approvedAt = null;
  if (body.approved_at !== undefined) {
    const t = Date.parse(String(body.approved_at || ''));
    if (!Number.isFinite(t)) return badRequest('approved_at must be an ISO time');
    approvedAt = new Date(t).toISOString();
    await db.prepare(`UPDATE routes SET approved_at = ? WHERE id = ?`).bind(approvedAt, routeId).run();
  }
  return ok({ moved: true, route_id: routeId, from: before, to: date, orders_moved: ordersMoved, completions_moved: completionsMoved,
    approved_at: approvedAt });
});
