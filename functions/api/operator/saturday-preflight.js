/* /api/operator/saturday-preflight — IS ANYTHING STOPPING SATURDAY?
 *
 * Its own request, deliberately. Knowing whether the day is too long for the
 * person driving it means knowing how long the day is, which means solving the
 * route — and doing that inside TODAY made every load of the owner's home
 * screen wait on the optimizer. Seven browser suites caught it as a stage card
 * that had not appeared yet; on a phone it would simply have felt broken.
 *
 * So TODAY paints what it knows immediately, and this fills in the one card
 * that needs a solved route. If it never answers, the screen is still correct —
 * it is just missing the sentence about what to do next.
 */

import { handler, ok, badRequest, requireDb, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { planDay } from '../../_lib/day-inputs.mjs';
import { preflightFrom, staffingCheck } from '../../_lib/saturday-preflight.mjs';
import { storedStaffing, refreshStaffingInBackground } from '../../_lib/staffing-refresh.mjs';
import { phonesNotReady } from '../../_lib/phone-readiness.mjs';
import { businessToday, tomorrowOf } from '../../_lib/business-date.mjs';
import { customerMessagesDue } from '../../_lib/messages.mjs';
import { unpricedOrders, statedWindowConflicts } from '../../_lib/order-readiness.mjs';
import { loadDayFacts, dayCycle } from '../../_lib/day-cycle.mjs';
import { measureUnmeasured, distanceForDay } from '../../_lib/distance-on-arrival.mjs';
import { sendCheck as approvalCheck, testNowMs } from '../../_lib/send-check.mjs';
import { eligibleOrderIds } from '../../_lib/day-commit.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  /* ?as_of= stands a test on a chosen business day; ignored unless HSF_TEST_CONTROLS is set. */
  const asOfParam = url.searchParams.get('as_of');
  const asOf = testControlsEnabled(context.env) && /^\d{4}-\d{2}-\d{2}$/.test(String(asOfParam || ''))
    ? asOfParam : null;
  const today = asOf || businessToday();
  const date = url.searchParams.get('date') || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('date should look like 2026-09-12');

  const counts = await db.prepare(
    `SELECT COUNT(*) AS n,
            SUM(CASE WHEN COALESCE(amount_override_cents, amount_due_cents, 0) > 0
                     THEN 1 ELSE 0 END) AS sales,
            SUM(CASE WHEN service_recovery_id IS NOT NULL THEN 1 ELSE 0 END) AS make_goods
       FROM orders
      WHERE COALESCE(planned_date, requested_date) = ?
        AND archived_at IS NULL AND pre_cutover = 0
        AND order_status NOT IN ('CANCELED', 'VOID')`).bind(date).first();

  /* With what the planner binds on (ST1): the start, who gave the end, and the accepted offer's window. */
  const avail = await db.prepare(
    `SELECT a.driver_id, a.response, a.requested_start, a.estimated_end, a.end_is_hard, a.end_basis, a.commit_offer_id,
            o.window_start AS accepted_start, o.window_end AS accepted_end
       FROM driver_availability a LEFT JOIN driver_outreach o ON o.id = a.commit_offer_id AND o.kind = 'WORK_OFFER'
      WHERE a.delivery_date = ?`).bind(date).all();
  const rows = (avail && avail.results) || [];

  const routes = await db.prepare(
    `SELECT COUNT(*) AS routes,
            SUM(CASE WHEN status = 'APPROVED' THEN 1 ELSE 0 END) AS approved
       FROM routes WHERE route_date = ? AND status != 'CANCELED'`).bind(date).first();

  let plan = null;
  try {
    const pd = await planDay(db, context.env, date, {});
    plan = pd && pd.plan;
  } catch { plan = null; }

  /* SATURDAY HOTFIX: what the plan cannot see for itself. A read that fails is reported as
     nothing found rather than taking the card down — but the approval gate asks again. */
  let unpriced = [], windowConflicts = [];
  try { unpriced = await unpricedOrders(db, date); } catch { unpriced = []; }
  try {
    const ids = ((plan && plan.assignments) || []).flatMap((x) => (x.stops || []).map((st) => st.order_id));
    if (ids.length) {
      const { results: ords = [] } = await db.prepare(
        `SELECT id, customer_name, time_window, time_commitment FROM orders
          WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
      windowConflicts = statedWindowConflicts(plan.assignments, new Map(ords.map((o) => [o.id, o])));
    }
  } catch { windowConflicts = []; }

  /* THE DRIVE, DAYS EARLY (OS1, plan E R8). Anything nobody measured is measured now, and an
     unsettled long-distance fee is a blocker here, days before Review & Send refuses it. The map
     being off is a concern on the card, never a block (memory: long-distance fee). A read that
     fails is `null`: the approval gate asks again. */
  let distance = null;
  try {
    await measureUnmeasured(context.env, db, date, { request: context.request });
    distance = await distanceForDay(db, date);
  } catch { distance = null; }

  /* THE APPROVAL'S OWN CHECK ON THIS PLAN (Q3 S4), so TODAY never says "approve and send it" about
     a plan the approval would refuse. Only for a day not yet sent; a read that fails is null and the
     card is what it was, and the approval still asks. */
  let check = null;
  try {
    const sentAlready = Number((routes && routes.routes) || 0) > 0 &&
      Number((routes && routes.approved) || 0) >= Number((routes && routes.routes) || 0);
    if (!sentAlready && plan && (plan.assignments || []).length) {
      check = await approvalCheck(db, { date, assignments: plan.assignments,
        eligible: await eligibleOrderIds(db, date), source: 'OPTIMIZER', nowMs: testNowMs(context) });
    }
  } catch { check = null; }

  /* Phone trouble is Bray's, and it is a warning here rather than a task —
     Lyle is told the driver's app needs attention, never how to fix it. */
  let phones = [];
  try { phones = await phonesNotReady(db, { date }); } catch { phones = []; }

  /* THE TEXTS STILL OWED FOR THIS DAY (5.0H.79G). A sent route is not a
     finished Friday: four customers are owed a general time tonight. Read from
     the same list TODAY and the send queue read, so the count cannot disagree
     with the cards. Unreadable is `null` — "unknown", never "none owed". */
  let textsOwed = null, textsNeedDecision = null, due = null;
  try {
    due = await customerMessagesDue(db, null, { today: asOf });
    const forDay = due.filter((m) => /^DAY_BEFORE/.test(String(m.kind || '')) &&
      m.delivery_date === date);
    textsOwed = forDay.length;
    /* A draft HSF could not state honestly (no frozen time, or a plan that breaks the customer's
       window) is a decision for Lyle, not a text to send. Counted apart so "4 ready" is true. */
    textsNeedDecision = forDay.filter((m) => m.needs_review).length;
  } catch { textsOwed = null; textsNeedDecision = null; }

  /* ONE STAFFING ANSWER (ST1): read, never re-derived. Out of date → it is worked out again in the
     background and the card says UPDATING; disagreeing with this plan → flagged and worked out again
     (at most every ten minutes, so a lasting disagreement cannot turn every load into a solve). */
  let staffing = null;
  try { staffing = await storedStaffing(db, date); } catch { staffing = null; }
  try {
    const chk = staffingCheck(staffing, plan, date);
    const age = staffing && staffing.computed_at ? Date.now() - Date.parse(staffing.computed_at) : Infinity;
    if (!staffing || !staffing.fresh) refreshStaffingInBackground(context, db, { include: [date] });
    else if (chk.diverged && !(age < 10 * 60 * 1000)) refreshStaffingInBackground(context, db, { include: [date], force: [date] });
  } catch { /* the card is still correct without it */ }

  const preflight = preflightFrom({
    staffing,
    date,
    orders: Number((counts && counts.n) || 0),
    sales: Number((counts && counts.sales) || 0),
    makeGoods: Number((counts && counts.make_goods) || 0),
    availableDrivers: rows.filter((r) => r.response === 'YES').length,
    plan,
    routes: Number((routes && routes.routes) || 0),
    approvedRoutes: Number((routes && routes.approved) || 0),
    unpriced,
    windowConflicts,
    distance,
    sendCheck: check,
    availabilityRows: rows,
    phoneExceptions: phones.map((p) => ({ headline: p.headline })),
    textsOwed,
    textsNeedDecision,
    /* The calendar day before this delivery date is when its customers are owed a text. */
    isDayBefore: date === tomorrowOf(today)
  });

  /* THE SAME DAY CARD TODAY SHOWS (OS1-C), with the solved plan's blockers folded into the
     routes step. One function, two call sites, one answer shape; the screen swaps it in only when
     it is about the same day. A card that cannot be worked out is null, never a guess. */
  let cycle = null;
  try {
    const facts = await loadDayFacts(db, date, { today, have: { messagesDue: Array.isArray(due) ? due : undefined } });
    const blockers = (preflight && preflight.blockers) || [];
    cycle = dayCycle({ ...facts, basis: 'PREFLIGHT',
      preflight: { blockers: blockers.length, says: blockers[0] ? blockers[0].says : null } },
      { viewer: (actor && actor.identity) || null, today });
  } catch { cycle = null; }

  return ok({ preflight, cycle });
});
