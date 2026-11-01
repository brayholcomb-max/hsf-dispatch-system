/* /api/operator/day-economics — what this Saturday is worth, and what is at
   risk of not happening.

   Pass 5.0H.18, Part 3. Every screen the Operator had answered logistics
   questions: who is carrying what, does it fit, is anybody blocked. None of them
   answered the question the business actually runs on — how much money is on
   this day, and which of it is about to fall through. A day where two customers
   have no driver is not "two unassigned orders"; it is $590 that does not arrive
   and two people who were promised firewood.

   THE RULES THIS ENDPOINT KEEPS, because getting them wrong would be worse than
   showing nothing:

     IT IS NEVER CALLED PROFIT. Driver wages are the only cost this system can
     account for. There is no fuel, no maintenance, no insurance, no wood cost,
     no depreciation in here. The figure is labelled "Revenue after estimated
     Driver wages" everywhere it appears, and the label travels with the number
     rather than living in a caption somebody can crop.

     WAGES ARE ESTIMATED AND SAID TO BE. $16.00/hour is a settled fact; the HOURS
     are a planner estimate, and an estimate multiplied by a real rate is still an
     estimate.

     REVENUE AT RISK NAMES A CAUSE AND A REPAIR. "3 orders at risk" is an alarm
     with no action in it. Every entry here carries the dollars, why, and the one
     thing that fixes it.

     UNKNOWN CAPACITY IS RISK, NOT ZERO. A driver whose truck has never been
     measured cannot be planned, so their orders are at risk even though nothing
     looks broken.

     GET ?date=YYYY-MM-DD */

import { loadEventRouteSql, loadEventDaySql } from '../../_lib/day-association.mjs';
import { handler, ok, badRequest, requireDb } from '../../_lib/http.mjs';
import { selectIn } from '../../_lib/db.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { trucksByDriver, capacityOf } from '../../_lib/trucks.mjs';
import { getActiveStandards, forWood } from '../../_lib/standards.mjs';
import { woodContext } from '../../_lib/wood-type.mjs';
import { customerAmountFor } from '../../_lib/price-truth.mjs';
import { juniorEquivalent } from '../../_lib/optimizer/adapter.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/* The settled driver rate. Same constant, same meaning, as the planner's — a
   second number here would be a second truth about payroll. */
const LABOR_RATE_CENTS_PER_HOUR = 1600;

const dollars = (cents) => (cents == null ? null : '$' + (cents / 100).toFixed(2));

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = String(url.searchParams.get('date') || '').trim();
  if (!DATE_RE.test(date)) return badRequest('date must be YYYY-MM-DD');

  const std = await getActiveStandards(db);

  /* THE DAY'S ORDERS, by the one effective-date rule the whole system uses.
     A different date expression here would silently disagree with the board. */
  const { results: orders = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.package, o.custom_pieces, o.service,
            o.order_status, o.amount_due_cents, o.preferred_driver_id,
            o.amount_override_cents, o.distance_state, o.distance_fee_cents, o.extra_work_cents, o.pricing_treatment, o.service_recovery_id,
            o.time_commitment, o.wood_type,
            COALESCE(o.planned_date, o.requested_date) AS effective_date
       FROM orders o
      WHERE COALESCE(o.planned_date, o.requested_date) = ?
        AND o.archived_at IS NULL AND o.pre_cutover = 0
        AND o.order_status NOT IN ('CANCELED')
        AND o.practice_session_id IS NULL`
  ).bind(date).all();

  const orderIds = orders.map((o) => o.id);
  const itemsByOrder = new Map();
  if (orderIds.length) {
    const items = await selectIn(db, (q) =>
      `SELECT order_id, package, quantity, custom_pieces FROM order_items
        WHERE order_id IN (${q}) ORDER BY order_id, seq`, orderIds);
    for (const it of items) {
      if (!itemsByOrder.has(it.order_id)) itemsByOrder.set(it.order_id, []);
      itemsByOrder.get(it.order_id).push(it);
    }
  }

  /* Each order in its own wood (wood-type-1). */
  const wood = await woodContext(db);
  const jeOf = (o) => {
    const lines = itemsByOrder.get(o.id);
    const ostd = forWood(std, wood.of({ wood_type: o.wood_type, planned_date: date }));
    if (lines && lines.length) {
      return lines.reduce((n, it) => n + (Number(it.quantity) || 1) *
        juniorEquivalent(it.package, ostd, it.custom_pieces), 0);
    }
    return juniorEquivalent(o.package, ostd, o.custom_pieces);
  };

  /* Which orders are on a live route for this date, and with whom. */
  const { results: placed = [] } = await db.prepare(
    `SELECT s.order_id, s.status AS stop_status, s.load_index, s.load_je,
            s.finalized_amount_cents,
            r.id AS route_id, r.driver_id, r.status AS route_status,
            r.load_count, r.capacity_je, d.display_name AS driver_name
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date = ? AND r.status != 'CANCELED'`
  ).bind(date).all();
  const placedByOrder = new Map(placed.map((p) => [p.order_id, p]));

  /* Availability and truck evidence, for the risk reasons below. */
  const { results: avail = [] } = await db.prepare(
    `SELECT driver_id, response FROM driver_availability WHERE delivery_date = ?`
  ).bind(date).all();
  const availByDriver = new Map(avail.map((a) => [a.driver_id, a.response]));
  const truckByDriver = await trucksByDriver(db, { date });

  const { results: drivers = [] } = await db.prepare(
    `SELECT id, display_name, training_status, active FROM drivers WHERE active = 1`
  ).all();
  const driverById = new Map(drivers.map((d) => [d.id, d]));

  /* ---------------------------------------------------------------------
     REVENUE
     --------------------------------------------------------------------- */
  let scheduledCents = 0, assignedCents = 0, deliveredCents = 0;
  const atRisk = [];

  for (const o of orders) {
    const p = placedByOrder.get(o.id);
    /* THE ONE AUTHORITY, WHERE THERE IS ONE (5.0H.21, Part 2).

       Once a day is approved, what a customer owes is the finalized amount —
       which a door-side correction may have moved. Reading the order's booked
       figure here made the money screen and the day's economics disagree with
       the driver's phone and with the ledger. An unassigned order has no
       finalized amount yet, and its booked price is the honest answer. */
    const amount = (p && p.finalized_amount_cents !== null &&
                    p.finalized_amount_cents !== undefined)
      ? Number(p.finalized_amount_cents)
      : (customerAmountFor(o, { product: Number(o.amount_due_cents) || 0 }).customer_amount_cents || 0);
    scheduledCents += amount;

    if (p) {
      assignedCents += amount;
      if (p.stop_status === 'COMPLETE') deliveredCents += amount;
    }

    /* THE RISK LIST. One entry per order that will not happen as things stand,
       each with the money, the cause, and the single repair. */
    if (!p) {
      const preferred = o.preferred_driver_id ? driverById.get(o.preferred_driver_id) : null;
      let cause = 'No driver is assigned to this order.';
      let repair = 'Assign a driver on ASSIGN SATURDAY — two taps.';

      if (preferred) {
        const truck = truckByDriver.get(preferred.id) || null;
        const said = availByDriver.get(preferred.id);
        if (capacityOf(truck) === null) {
          cause = preferred.display_name + '’s truck has never been measured, ' +
            'so nothing can be planned onto it.';
          repair = 'Ask ' + preferred.display_name + ' to record what actually fits ' +
            'on their truck, then assign this order.';
        } else if (said === 'NO') {
          cause = preferred.display_name + ' said no to this Saturday.';
          repair = 'Assign this order to another driver, or move it to a day ' +
            preferred.display_name + ' can work.';
        } else if (!said) {
          cause = preferred.display_name + ' has not answered about this Saturday.';
          repair = 'Ask ' + preferred.display_name + ', or assign the order to ' +
            'somebody who has already said yes.';
        }
      }

      atRisk.push({
        order_id: o.id,
        customer_name: o.customer_name,
        amount_due_cents: amount,
        amount_due_display: dollars(amount),
        junior_equivalents: Math.round(jeOf(o) * 100) / 100,
        time_commitment: o.time_commitment || '',
        risk: 'NOT_ASSIGNED',
        cause, repair
      });
      continue;
    }

    /* Assigned, but to a driver who cannot actually go. */
    const drv = driverById.get(p.driver_id);
    const truck = truckByDriver.get(p.driver_id) || null;
    if (capacityOf(truck) === null && p.stop_status !== 'COMPLETE') {
      atRisk.push({
        order_id: o.id, customer_name: o.customer_name,
        amount_due_cents: amount, amount_due_display: dollars(amount),
        junior_equivalents: Math.round(jeOf(o) * 100) / 100,
        time_commitment: o.time_commitment || '',
        risk: 'CAPACITY_UNKNOWN',
        cause: (drv ? drv.display_name : 'That driver') + ' is carrying this order ' +
          'and their truck capacity has never been recorded, so the day cannot be approved.',
        repair: 'Ask ' + (drv ? drv.display_name : 'the driver') +
          ' to record what actually fits, or move this order to another driver.'
      });
    } else if (availByDriver.get(p.driver_id) === 'NO' && p.stop_status !== 'COMPLETE') {
      atRisk.push({
        order_id: o.id, customer_name: o.customer_name,
        amount_due_cents: amount, amount_due_display: dollars(amount),
        junior_equivalents: Math.round(jeOf(o) * 100) / 100,
        time_commitment: o.time_commitment || '',
        risk: 'DRIVER_SAID_NO',
        cause: (drv ? drv.display_name : 'That driver') + ' is carrying this order ' +
          'and has said no to this Saturday.',
        repair: 'Move this order to a driver who said yes.'
      });
    }
  }

  const atRiskCents = atRisk.reduce((n, r) => n + r.amount_due_cents, 0);

  /* ---------------------------------------------------------------------
     PER-DRIVER: the load shape, the money on the truck, and the wages
     --------------------------------------------------------------------- */
  const byDriver = new Map();
  for (const p of placed) {
    if (!byDriver.has(p.driver_id)) {
      byDriver.set(p.driver_id, {
        driver_id: p.driver_id,
        driver_name: p.driver_name || '(unknown driver)',
        route_id: p.route_id,
        route_status: p.route_status,
        load_count: p.load_count == null ? 1 : Number(p.load_count),
        capacity_je: p.capacity_je == null ? null : Number(p.capacity_je),
        stops: 0, delivered: 0, revenue_cents: 0, planned_je: 0
      });
    }
    const row = byDriver.get(p.driver_id);
    row.stops += 1;
    if (p.stop_status === 'COMPLETE') row.delivered += 1;
    row.planned_je += Number(p.load_je) || 0;
    /* THE SAME RESPONSE MUST NOT CARRY TWO PRICES.

       The day total above reads the finalized amount; this per-driver line read
       `orders.amount_due_cents`, which an edit before re-approval moves. So one
       payload could show a route worth one figure in the day summary and
       another on the driver's own card. (Codex audit, 5.0H.21.) */
    row.revenue_cents += p.finalized_amount_cents !== null &&
      p.finalized_amount_cents !== undefined
        ? Number(p.finalized_amount_cents)
        : (() => {
            const order = orders.find((o) => o.id === p.order_id);
            return order ? (customerAmountFor(order, { product: Number(order.amount_due_cents) || 0 }).customer_amount_cents || 0) : 0;
          })();
  }

  /* PAID TIME, from the load timings the drivers actually recorded where they
     exist, and from the planner's service-time model where they do not. Both
     are labelled, because a measured hour and an estimated hour are not the
     same evidence and a single blended number would hide which is which. */
  const { results: loadEvents = [] } = await db.prepare(
    `SELECT ${loadEventRouteSql('le')} AS route_id, le.driver_id, le.load_index, le.event,
            COALESCE(le.client_created_at, le.created_at) AS created_at
       FROM route_load_events le WHERE ${loadEventDaySql('le')} = ?
      ORDER BY COALESCE(le.client_created_at, le.created_at) ASC`
  ).bind(date).all();

  const measuredByDriver = new Map();
  for (const ev of loadEvents) {
    if (!measuredByDriver.has(ev.driver_id)) measuredByDriver.set(ev.driver_id, []);
    measuredByDriver.get(ev.driver_id).push(ev);
  }

  const driverRows = [];
  for (const row of byDriver.values()) {
    const evs = measuredByDriver.get(row.driver_id) || [];
    /* First thing recorded to last thing recorded. Deliberately crude: it is a
       measured elapsed span, not a timesheet, and it is labelled as such. */
    /* A SPAN TOO SHORT TO BE A DAY IS NOT A DAY (MB1). Two load events a second apart gave 0
       minutes, which became a $0 wage, which made "after wages" report the whole day's revenue
       as if the labour were free. The pay ledger has refused sub-15-minute days since 5.0H.75
       (back-office.mjs MIN_CREDIBLE_MINUTES); this screen now refuses them too, and says it
       does not know rather than saying zero. */
    const MIN_CREDIBLE_MINUTES = 15;
    const rawMinutes = evs.length >= 2
      ? Math.max(0, Math.round(
          (Date.parse(evs[evs.length - 1].created_at) - Date.parse(evs[0].created_at)) / 60000))
      : null;
    const measuredMinutes = rawMinutes === null || rawMinutes < MIN_CREDIBLE_MINUTES ? null : rawMinutes;

    const wageCents = measuredMinutes === null ? null
      : Math.round((measuredMinutes / 60) * LABOR_RATE_CENTS_PER_HOUR);

    driverRows.push({
      ...row,
      planned_je: Math.round(row.planned_je * 100) / 100,
      revenue_display: dollars(row.revenue_cents),
      /* Whether this driver's day needed a barn trip, and what removing it
         would take — the reload comparison, stated per driver because that is
         where the decision lives. */
      reloads: Math.max(0, row.load_count - 1),
      reload_note: row.load_count > 1
        ? (row.capacity_je == null
            ? 'This day is ' + row.load_count + ' loads. No recorded capacity, so ' +
              'nothing here can say what size truck would remove the reload.'
            : 'This day is ' + row.load_count + ' loads because the truck holds ' +
              row.capacity_je + ' Junior-equivalents and the day is ' +
              (Math.round(row.planned_je * 100) / 100) + '. A truck holding ' +
              Math.ceil(row.planned_je) + ' would do it in one.')
        : 'One load — no barn reload on this day.',
      measured_minutes: measuredMinutes,
      measured_wage_cents: wageCents,
      measured_wage_display: dollars(wageCents),
      wage_basis: measuredMinutes === null
        ? 'NOT MEASURED YET — the driver has not recorded their loads for this day.'
        : 'Measured elapsed time from the first to the last load event, × $16.00/hour.',
      after_wages_cents: wageCents === null ? null : row.revenue_cents - wageCents,
      after_wages_display: wageCents === null ? null : dollars(row.revenue_cents - wageCents),
      /* THE LABEL TRAVELS WITH THE NUMBER. */
      after_wages_label: 'Revenue after estimated Driver wages'
    });
  }
  driverRows.sort((a, b) => b.revenue_cents - a.revenue_cents);

  const measuredWageCents = driverRows.reduce(
    (n, r) => n + (r.measured_wage_cents || 0), 0);
  const wagesMeasuredForAll = driverRows.length > 0 &&
    driverRows.every((r) => r.measured_wage_cents !== null);

  /* ---------------------------------------------------------------------
     SATURDAY CAPACITY: what the day could carry versus what it is carrying
     --------------------------------------------------------------------- */
  /* WHO IS ACTUALLY IN PLAY FOR THIS DATE.

     The first version walked every active driver who had not said no. On a
     database with a season of drivers in it that reported 1,593 Junior-
     equivalents of capacity and 23 drivers with unknown trucks for a
     three-customer day — both true of the roster and both meaningless about
     this Saturday. A driver who has not been asked is neither capacity nor a
     problem; they are un-asked, and that is a different sentence.

     So the capacity figures count only drivers who said YES or who already
     have a stop on this date. Everyone else is reported as a count of people
     who have not answered, which is the actual state and the actual action. */
  const inPlay = new Set([...byDriver.keys()]);
  for (const [driverId, response] of availByDriver.entries()) {
    if (response === 'YES') inPlay.add(driverId);
  }

  const capacityRows = [];
  let evidencedCapacity = 0, unknownDrivers = 0;
  for (const d of drivers) {
    if (!inPlay.has(d.id)) continue;
    const said = availByDriver.get(d.id) || null;
    const cap = capacityOf(truckByDriver.get(d.id) || null);
    if (cap === null) unknownDrivers += 1;
    else evidencedCapacity += cap;
    capacityRows.push({
      driver_id: d.id, driver_name: d.display_name,
      said_yes: said === 'YES', answered: said !== null,
      has_stops: byDriver.has(d.id),
      capacity_je: cap,
      capacity_known: cap !== null,
      trained: d.training_status === 'READY',
      /* One line, and it says what to do about it. */
      note: cap === null
        ? 'CAPACITY UNKNOWN — cannot be planned until they record what fits.'
        : (said === 'YES' ? 'Available, ' + cap + ' Junior-equivalents.'
                          : 'Carrying orders but has not answered about this Saturday.')
    });
  }

  /* Un-asked drivers: a number and a prompt, kept out of every capacity sum. */
  const notAsked = drivers.filter((d) =>
    !inPlay.has(d.id) && availByDriver.get(d.id) !== 'NO').length;

  const dayJe = orders.reduce((n, o) => n + jeOf(o), 0);

  return ok({
    date,
    /* MONEY */
    revenue: {
      scheduled_cents: scheduledCents,
      scheduled_display: dollars(scheduledCents),
      assigned_cents: assignedCents,
      assigned_display: dollars(assignedCents),
      delivered_cents: deliveredCents,
      delivered_display: dollars(deliveredCents),
      at_risk_cents: atRiskCents,
      at_risk_display: dollars(atRiskCents),
      order_count: orders.length,
      basis: 'The frozen amount on each order for this date. Tips are not ' +
        'included in any figure here.'
    },
    /* WAGES — and the one thing this is not. */
    economics: {
      labor_rate_cents_per_hour: LABOR_RATE_CENTS_PER_HOUR,
      labor_rate_display: '$16.00/hour',
      measured_wages_cents: wagesMeasuredForAll ? measuredWageCents : null,
      measured_wages_display: wagesMeasuredForAll ? dollars(measuredWageCents) : null,
      after_wages_cents: wagesMeasuredForAll ? scheduledCents - measuredWageCents : null,
      after_wages_display: wagesMeasuredForAll
        ? dollars(scheduledCents - measuredWageCents) : null,
      after_wages_label: 'Revenue after estimated Driver wages',
      /* Stated in the payload, not only in the UI, so no screen and no export
         can present this as a margin. */
      not_profit: 'This is NOT profit. Driver wages are the only cost in it. ' +
        'Fuel, maintenance, insurance, the wood itself and equipment are not ' +
        'accounted for anywhere in this figure.',
      wages_basis: wagesMeasuredForAll
        ? 'Measured load timings × $16.00/hour.'
        : 'NOT MEASURED YET — at least one driver has not recorded their loads, ' +
          'so no day figure is shown rather than a partial one.'
    },
    revenue_at_risk: atRisk.sort((a, b) => b.amount_due_cents - a.amount_due_cents),
    drivers: driverRows,
    capacity: {
      day_junior_equivalents: Math.round(dayJe * 100) / 100,
      evidenced_capacity_je: evidencedCapacity,
      drivers_with_unknown_capacity: unknownDrivers,
      drivers_in_play: capacityRows.length,
      drivers_not_asked: notAsked,
      not_asked_note: notAsked
        ? notAsked + ' active driver(s) have not been asked about this Saturday. ' +
          'They are not counted as capacity here, because nobody has said they ' +
          'are coming.'
        : null,
      /* A single truthful sentence, because "capacity 12 / demand 18" invites a
         reader to conclude the day is short when six of those Junior-equivalents
         may sit in an unmeasured truck. */
      headline: unknownDrivers > 0
        ? unknownDrivers + ' driver(s) have no recorded truck capacity, so what ' +
          'this Saturday can actually carry is not known.'
        : (evidencedCapacity >= dayJe
            ? 'The available trucks can carry this Saturday in the loads planned.'
            : 'This Saturday is bigger than one trip per truck — ' +
              (Math.round(dayJe * 100) / 100) + ' Junior-equivalents against ' +
              evidencedCapacity + ' of truck, so reloads are required.'),
      drivers: capacityRows
    }
  });
});
