/* /api/operator/fallback-packet — SATURDAY ON A PIECE OF PAPER.
 *
 * MANUAL MODE IS AN OPERATING MODE, NOT AN EMERGENCY (5.0H.54), and HSF can
 * already RECORD a day it did not watch. What it has never been able to do is
 * hand somebody the day BEFORE it goes wrong.
 *
 * The failure this exists for is specific and not hypothetical. Cloudflare is
 * unreachable on a Saturday morning. Both apps are dark. The barn has no
 * signal, which is the ordinary state of the barn, so nothing can be fetched
 * there even if the outage ends. Every fact needed to run the day — who is
 * driving, whose house, what wood, how much money, what was promised — exists
 * only in a database nobody can reach.
 *
 * So this is the Friday-night printout: the whole approved day, in the order
 * the drivers would drive it, in words a person can act on with a phone and a
 * pen. It is deliberately not clever. It is the thing that works when the
 * clever things do not.
 *
 * IT IS FULL OF CUSTOMER DETAIL, AND THAT IS THE POINT. Names, addresses,
 * phone numbers and money are exactly what a person needs to run a delivery
 * day by hand. That makes this the one HSF response that must never be pasted
 * into a bug report, committed to the repository, or attached to anything. It
 * is an operating document for the Operator's own screen and printer.
 *
 * IT READS THE APPROVED ROUTES AND NOTHING ELSE. Not the plan — the plan is
 * what HSF would do, and it changes every time it is asked. The packet has to
 * be the day the drivers were actually sent, because on Saturday morning that
 * is the day that is happening. A day with no approved route has no packet,
 * and says so rather than printing a proposal a driver never agreed to.
 */

import { handler, ok, badRequest, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { homeBasePoint } from '../../_lib/home-base.mjs';
import { getStandardsByRev, priceStop } from '../../_lib/standards.mjs';
import { itemsSummary } from '../../_lib/order-items.mjs';
import { NO_PAYMENT_DUE, WORK_MAKE_GOOD } from '../../_lib/payment-obligation.mjs';

function money(cents) {
  if (cents === null || cents === undefined) return null;
  return '$' + (Number(cents) / 100).toFixed(2);
}

/* A planner minute as a clock a person reads: 591 -> "9:51 AM". */
function clock(min) {
  if (min === null || min === undefined || !Number.isFinite(Number(min))) return null;
  const m = Math.round(Number(min)), h = Math.floor(m / 60) % 24;
  return ((h % 12) || 12) + ':' + String(m % 60).padStart(2, '0') + ' ' + (h >= 12 ? 'PM' : 'AM');
}

/* WHAT GOES ON THE TRUCK, IN PIECES A PERSON COUNTS (5.0H.79G). The packet
   read `snap.package_label`, which the snapshot never carried, so a mixed order
   printed as "MIXED · STACK". The snapshot has the actual lines. */
function woodWords(snap, pkg, service) {
  const what = (snap && snap.items_summary) ||
    (snap && Array.isArray(snap.items) && snap.items.length ? itemsSummary(snap.items) : null) ||
    (pkg ? String(pkg).charAt(0) + String(pkg).slice(1).toLowerCase() : null);
  const svc = String((snap && snap.service) || service || '').toUpperCase();
  const how = /^STACK/.test(svc) ? 'STACK IT' : (/^DUMP/.test(svc) ? 'DUMP IT' : null);
  return [what, how].filter(Boolean).join(' · ') || null;
}

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date') || businessToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('date should look like 2026-09-12');

  const { results: routes = [] } = await db.prepare(
    /* THE TRUCK THE DAY WAS APPROVED WITH, which is `approved_truck_id` — the
       frozen answer from the moment the route was sent. Reading the driver's
       current truck instead would print whichever truck they have TODAY, and a
       driver with two of them would find the packet naming the wrong one. */
    `SELECT r.id, r.driver_id, r.version, r.approved_at, r.barn_events_json,
            d.display_name AS driver_name, d.phone AS driver_phone,
            COALESCE(r.approved_truck_described_as, t.name) AS truck_name
       FROM routes r
       JOIN drivers d ON d.id = r.driver_id
       LEFT JOIN trucks t ON t.id = r.approved_truck_id
      WHERE r.route_date = ? AND r.status = 'APPROVED'
        AND r.practice_session_id IS NULL
        AND (r.data_mode IS NULL OR r.data_mode = 'PRODUCTION')
      ORDER BY d.display_name`
  ).bind(date).all();

  const barn = await homeBasePoint(db);

  const drivers = [];
  let totalStops = 0, totalCents = 0;

  for (const r of routes) {
    const { results: stops = [] } = await db.prepare(
      `SELECT s.id, s.stop_sequence, s.status, s.operational_snapshot_json,
              s.standards_rev, s.finalized_amount_cents,
              s.load_index, s.planned_arrival_min,
              o.customer_name, o.phone, o.address, o.package, o.service,
              o.amount_due_cents, o.time_commitment, o.time_window,
              o.placement_access, o.expected_home, o.notes,
              o.payment_preference,
              (SELECT d.display_name FROM drivers d WHERE d.id = o.preferred_driver_id) AS referred_by
         FROM route_stops s
         JOIN orders o ON o.id = s.order_id
        WHERE s.route_id = ? AND s.status != 'CANCELED'
        ORDER BY s.stop_sequence`
    ).bind(r.id).all();

    const out = [];
    for (const s of stops) {
      let snap = {};
      try { snap = s.operational_snapshot_json ? JSON.parse(s.operational_snapshot_json) : {}; }
      catch { snap = {}; }

      /* THE AMOUNT THE STOP WAS APPROVED AT, by the same precedence the route
         board uses. A packet that prints a different number from the driver's
         phone is worse than a packet with no number: two authorities about
         money is exactly the argument nobody wants at a customer's door. */
      let cents = (s.finalized_amount_cents !== null && s.finalized_amount_cents !== undefined)
        ? Number(s.finalized_amount_cents)
        : ((snap && typeof snap.amount_due_cents === 'number') ? snap.amount_due_cents : null);
      if (cents === null) {
        try {
          const std = await getStandardsByRev(db, s.standards_rev);
          cents = priceStop(std, {
            pkg: s.package, service: s.service,
            customPieces: snap.custom_pieces || null,
            amountOverrideCents: s.amount_due_cents,
            atDoorDump: false
          }).amount_due_cents;
        } catch { cents = null; }
      }
      if (cents !== null) totalCents += cents;
      /* NO PAYMENT DUE, AS FROZEN (5.0H.79G). The decision the phone reads,
         read from the same snapshot — "$0.00" on paper next to "NO PAYMENT DUE"
         on the phone is two authorities about money. */
      const noPay = snap.payment_obligation === NO_PAYMENT_DUE;

      out.push({
        stop: s.stop_sequence,
        customer_name: s.customer_name,
        phone: s.phone || null,
        address: s.address || null,
        /* The words on the order, not a category name — the person loading the
           truck needs "2 Sophomores", not "MIXED". */
        wood: woodWords(snap, s.package, s.service),
        make_good: snap.work_kind === WORK_MAKE_GOOD,
        /* Which load it goes on, so a reload is not a surprise at the barn. The
           approval writes it to the stop's column; the snapshot never had it,
           so every packet printed "1 load" (5.0H.79G). */
        load: s.load_index !== null && s.load_index !== undefined
          ? Number(s.load_index) : (snap.load_index || null),
        amount: noPay ? 'NO PAYMENT DUE' : money(cents),
        collect: !noPay,
        /* THE PROMISE AS A SENTENCE, not the planner's minute offsets — a
           person keeping a promise by hand reads "8:00am-10:00am", not a pair
           of integers. This is the commitment as HSF recorded it, which is
           normalised from what was typed on the order. */
        promised: s.time_commitment || s.time_window || null,
        /* THE PREDICTED ARRIVAL, MARKED AS A PREDICTION. On a manual Saturday it
           is a starting order, not a commitment, and printing it as a time would
           turn every ordinary delay into a broken promise. */
        /* From the stop's column, which approval writes; `arrival_display` was
           never written, so this was always empty (5.0H.79G). */
        planned_arrival: clock(s.planned_arrival_min) || snap.arrival_display || null,
        access: s.placement_access || null,
        expected_home: s.expected_home || null,
        /* A payment method beside NO PAYMENT DUE invites collecting it. */
        pays_by: noPay ? null : (s.payment_preference || null),
        notes: s.notes || null,
        /* REFERRED BY (owner, 10/8): a customer one of the kids referred. */
        referred_by: s.referred_by ? String(s.referred_by).trim().split(/\s+/)[0] : null,
        /* A stop already finished before the outage is not work to do. It is
           printed struck through rather than dropped, so a person counting
           customers against the order Sheet finds them all. */
        already_done: s.status === 'COMPLETE' || s.status === 'COMPLETED'
      });
    }

    totalStops += out.length;
    drivers.push({
      driver_id: r.driver_id,
      driver_name: r.driver_name,
      driver_phone: r.driver_phone || null,
      truck_name: r.truck_name || null,
      route_version: r.version,
      approved_at: r.approved_at,
      stops: out,
      /* HOW MANY TIMES THIS TRUCK COMES BACK. Derived from the loads the stops
         are actually on rather than stored separately, so it cannot disagree
         with the list underneath it. */
      loads: out.reduce((n, s) => Math.max(n, Number(s.load) || 1), 1),
      /* COUNT OR NO COUNT AND THE TARGET, as approved (5.0H.81E). The same frozen
         events the phone downloads; paper does no arithmetic of its own. Null for
         a day approved before barn events existed. */
      barn_events: (() => {
        try { return r.barn_events_json ? JSON.parse(r.barn_events_json) : null; }
        catch { return null; }
      })()
    });
  }

  return ok({
    date,
    /* PRINTED WHEN. A packet with no date on it is a packet somebody carries to
       the wrong Saturday. */
    generated_at: new Date().toISOString(),
    barn: barn ? { address: barn.address || null } : null,
    drivers,
    stops: totalStops,
    money_expected: money(totalCents),
    /* WHY THERE IS NOTHING TO PRINT, said plainly. "No packet" and "no approved
       route" are the same fact and only one of them is actionable. */
    unavailable: routes.length ? null
      : 'No route has been approved for this day yet, so there is nothing to print. ' +
        'Approve and send Saturday first.'
  });
});
