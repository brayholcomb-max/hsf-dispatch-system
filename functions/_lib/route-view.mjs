/* THE ONE ROUTE VIEW MODEL (5.0H.48B, Part 4).
 *
 * Every number about a Saturday's routes that a person can read — on the day
 * summary, on a driver card, in a send payload, and on the map when it is
 * built — comes from here, and here reads exactly one thing: the canonical
 * plan.
 *
 * WHY. A screenshot showed "2 DRIVERS USED" printed above three driver cards,
 * and under it "5 deliveries · about 3h 45m of work" for a driver whose day the
 * planner had scheduled at six and a half hours. Neither was a wrong
 * calculation. They were DIFFERENT calculations: the summary came from the
 * optimizer, the cards came from a second placer, and the work figure was the
 * browser adding up service minutes on its own. Three components, three
 * opinions, one screen, and nothing on it saying which to believe.
 *
 * The rule this file exists to enforce: A COMPONENT MAY LAY OUT THE PLAN. IT
 * MAY NOT COMPUTE THE PLAN. No summing junior-equivalents to guess where a
 * reload falls, no adding service minutes and calling the total a day, no
 * inferring a driver's name from a roster row when the plan already carries it.
 *
 * Nothing here reads the database, and nothing here decides anything. Give it a
 * plan and it hands back the same day in the words a person uses.
 */
import { finishLimit } from './commitments.mjs';
import { customerTotalView } from './price-truth.mjs';

/* TWO CLOCKS, NAMED APART AND NEVER MIXED (Part 16).
 *
 * SERVICE TIME is the time physically spent with customers. It is the smaller
 * number, it is genuinely useful for judging whether a stop is worth the trip,
 * and it is NOT what a Saturday costs HSF.
 *
 * PAID ROUTE TIME is what the driver is paid for: loading at the barn, driving,
 * waiting for a window to open, the customers, the reload, and the trip home.
 * It comes from the scheduler's own paid-minutes figure — the same number the
 * wage bill is computed from — so the hours on a route card and the dollars on
 * the money screen can never disagree.
 *
 * Calling service time "work" was the defect. It is a third of the day. */
import { promiseWindow } from './day-before.mjs';
import { toldClockFromPlan } from './told-barn-time.mjs';
import { clockWords } from './delivery-window.mjs';

export function customerWindowWords(s) {
  if (!s || s.planned_arrival_min === null || s.planned_arrival_min === undefined) return null;
  const w = promiseWindow({ plannedArrivalMin: s.planned_arrival_min, plannedDepartureMin: s.planned_departure_min,
    commitmentText: s.time_commitment || null });
  return w && !w.needs_review && w.start !== null ? clockWords(w.start) + ' to ' + clockWords(w.end) : null;
}

export const SERVICE_TIME_LABEL = 'with customers';
export const PAID_TIME_LABEL = 'expected paid time';

/** 392 → "6h 32m". 55 → "55m". Never "6.53 hours". */
export function duration(minutes) {
  if (minutes === null || minutes === undefined || !isFinite(Number(minutes))) return null;
  const m = Math.round(Number(minutes));
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? h + 'h ' + rest + 'm' : h + 'h';
}

/** 595 → "9:55". Route cards read better without a dozen AM/PMs on them; the
 *  plan's own AM/PM strings are kept for the boundaries of the day. */
export function shortClock(mins) {
  if (mins === null || mins === undefined || !isFinite(Number(mins))) return null;
  const m = ((Math.round(Number(mins)) % 1440) + 1440) % 1440;
  const h24 = Math.floor(m / 60);
  const h = h24 % 12 === 0 ? 12 : h24 % 12;
  return h + ':' + String(m % 60).padStart(2, '0');
}

/** 29500 → "$295". 205763 → "$2,057.63". Whole dollars stay whole. */
export function money(cents) {
  if (cents === null || cents === undefined || !isFinite(Number(cents))) return null;
  const n = Number(cents);
  const whole = Math.trunc(n / 100);
  const rest = Math.abs(n % 100);
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return '$' + grouped + (rest ? '.' + String(rest).padStart(2, '0') : '');
}

/* WHETHER THE PLAN ACTUALLY KEEPS THE PROMISE.
 *
 * HSF's window semantics, stated once: ARRIVE at or after the window opens AND
 * BE FINISHED at or before it closes. A visit that starts inside the window and
 * runs past the end has not kept it. This is the same rule the scheduler
 * enforces; it is restated here only so the screen can show a person WHY a stop
 * is fine, never to make a different judgement from the planner's. */
export function keepsPromise(stop) {
  if (!stop || !stop.committed) return null;
  const iv = stop.commitment_intervals;
  if (!Array.isArray(iv) || !iv.length) return null;
  const a = stop.planned_arrival_min, f = stop.planned_departure_min;
  if (a === null || a === undefined || f === null || f === undefined) return null;
  /* planner-fit-1: a wide website window is kept by the arrival (commitments.mjs finishLimit). */
  return iv.some((w) => a >= w.start && f <= finishLimit(w, stop.commitment_measures, f - a) + 1e-6);
}

/**
 * The whole day, as one structure a screen can render without arithmetic.
 *
 * `plan` is the canonical plan object — plan.objective and plan.assignments as
 * the optimizer adapter builds them. Nothing else is consulted.
 */
export function routeView(plan, opts = {}) {
  if (!plan || !Array.isArray(plan.assignments)) return null;
  const o = plan.objective || {};

  const drivers = plan.assignments.map((a) => {
    const stops = Array.isArray(a.stops) ? a.stops.slice() : [];
    stops.sort((x, y) => (x.stop_sequence || 0) - (y.stop_sequence || 0));

    const serviceMinutes = stops.reduce(
      (n, s) => n + (Number(s.service_minutes) || 0), 0);

    const viewStop = (s) => {
      const kept = keepsPromise(s);
      /* WHAT THE CUSTOMER PAYS, NOT WHAT THE WOOD COSTS (fee-total-display-1, Lyle 2026-10-22). The plan's
         stop carries the wood (a draft) or the frozen customer amount (a sent day); with the order's price
         row the caller hands in (`opts.prices`, customer-total.mjs) the figure becomes price-truth's customer
         amount and says what it is made of. An earlier trip of a split order collects nothing and stays $0. */
      const raw = s.amount_due_cents === null || s.amount_due_cents === undefined ? null : Number(s.amount_due_cents);
      const p = opts.prices && typeof opts.prices.get === 'function' ? opts.prices.get(s.order_id) : null;
      const t = p && p.order && raw !== null && !(s.visit && s.visit.final === false)
        ? customerTotalView(p.order, opts.frozen
            ? { frozenCents: raw, pendingFeeCents: p.pending_fee_cents, label: p.label }
            : { product: raw, pendingFeeCents: p.pending_fee_cents, label: p.label })
        : null;
      const amount = t ? t.customer_amount_cents : raw;
      return {
        order_id: s.order_id,
        stop_sequence: s.stop_sequence,
        customer_name: s.customer_name,
        /* WHAT THEY ORDERED, not a category name. "1 Junior", "2 Sophomores
           + 1 Freshman" — the words on the order, so the person loading the
           truck and the person reading the screen say the same thing. */
        package_label: s.package_label || null,
        junior_equivalent: s.junior_equivalent,
        amount_due_cents: amount,
        amount_display: money(amount),
        customer_amount_cents: amount,
        product_amount_cents: t ? t.product_cents : amount,
        surcharge_cents: t ? t.surcharge_cents : 0,
        fee_state: t ? t.fee_state : null,
        pending_fee_cents: t ? t.pending_fee_cents : null,
        fee_line: t ? t.fee_line : null,
        /* The customer's own words for the promise, verbatim. */
        committed: !!s.committed,
        time_commitment: s.time_commitment || null,
        /* WHAT THE PLAN EXPECTS TO HAPPEN. Previously computed nowhere and
           shown nowhere, which is why a person could see "8-10" and still not
           know whether the plan met it. */
        expected_arrival: shortClock(s.planned_arrival_min),
        expected_finish: shortClock(s.planned_departure_min),
        expected_window: s.planned_arrival_min === null || s.planned_arrival_min === undefined
          ? null
          : shortClock(s.planned_arrival_min) + '–' + shortClock(s.planned_departure_min),
        /* THE WINDOW THE CUSTOMER WILL BE GIVEN (operator-walkthrough-fixes-1, finding 14): the same promiseWindow the
           day-before text is built from, so the plan review and the text say one range ("9:00 AM to 11:30 AM"), not a
           15-55 minute planner span beside a two-hour text. Null when no honest window exists (the text is held too). */
        customer_window: customerWindowWords(s),
        planned_arrival_min: s.planned_arrival_min,
        planned_departure_min: s.planned_departure_min,
        keeps_promise: kept,
        /* DAYLIGHT, DUSK or DARK for the planned visit (logistics-next-1); null when the day's light is unknown. */
        light: s.light || null,
        load_index: s.load_index,
        /* One trip of a split order (order-split-trips-1): "Trip 1 of 2", and whether it collects. */
        visit: s.visit ? { index: s.visit.index || null, count: s.visit.count || null,
          final: !!s.visit.final, label: s.visit.label || null,
          /* split-order-1: a part of an Operator split across drivers, and who collects the order. */
          ...(s.visit.split ? { split: true, collector_name: s.visit.collector_name || null } : {}) } : null
      };
    };

    /* THE ROUTE IN THE ORDER IT HAPPENS. A reload is a step on the route, not
       a warning printed between two customers — see Part 12. */
    const segments = (a.load_segments || []).map((seg, i, all) => ({
      load_number: seg.segment,
      load_of: all.length,
      is_reload: !!seg.is_reload,
      /* WHERE THIS LOAD HAPPENS. The barn unless the Operator sent the wood
         somewhere else, and then the place he named — from the scheduler's own
         load point, so the route card, the map and the driver's phone cannot
         name three different street corners for one trip. */
      location: seg.load_point_name ||
        (seg.starts_at === 'BARN RELOAD' ? 'THE BARN' : (seg.starts_at || 'THE BARN')),
      load_point_id: seg.load_point_id || null,
      part: seg.part || null,
      break_until: seg.break_until || null,
      at_home_base: seg.at_home_base === undefined ? true : !!seg.at_home_base,
      loading_starts: seg.loading_starts || null,
      leaves: seg.leaves_barn || null,
      back_at: seg.back_at_barn || null,
      loading_minutes: seg.loading_minutes === null || seg.loading_minutes === undefined
        ? null : Number(seg.loading_minutes),
      waiting_minutes: seg.barn_wait_minutes === null || seg.barn_wait_minutes === undefined
        ? null : Number(seg.barn_wait_minutes),
      /* One line a person reads in a second: when the truck is back and when it
         leaves again. Only for an actual reload — the first load of the day is
         just the start of the day. */
      /* At the barn the driver comes BACK; anywhere else he ARRIVES, and the
         wood has to be there waiting. Same two times, different sentence,
         because they describe different obligations — one is the driver's and
         the other is the owner's. */
      /* After a two-window driver's break (schedule-calendar-1): the break, then the load. */
      reload_line: seg.break_until ? 'Break until ' + seg.break_until + (seg.leaves_barn ? ' · leaves ' + seg.leaves_barn : '')
        : !seg.is_reload || !seg.loading_starts || !seg.leaves_barn ? null
        : (seg.at_home_base === false
            ? 'Driver there ' + seg.loading_starts + ' · leaves ' + seg.leaves_barn
            : 'Back ' + seg.loading_starts + ' · leaves ' + seg.leaves_barn),
      /* The owner's own obligation, stated once, in the place the plan is read.
         Nothing anywhere claims to know when the wood will actually arrive. */
      owner_brings_wood: !!(seg.is_reload && seg.at_home_base === false),
      capacity_juniors: seg.capacity_juniors,
      capacity_used: seg.capacity_used,
      /* COUNT or NO COUNT, as the engine derived it (5.0H.81F). Null means the
         day has no barn events, which a screen shows as nothing, never NO COUNT. */
      count: seg.count === 'COUNT' || seg.count === 'NO_COUNT' ? seg.count : null,
      count_why: seg.count_why || null,
      count_target_pieces: seg.count_target_pieces == null ? null : Number(seg.count_target_pieces),
      stops: stops.filter((s) => s.load_index === seg.segment).map(viewStop)
    }));

    /* A day whose segments somehow named no stops still shows its customers
       rather than an empty card. */
    const placed = segments.reduce((n, s) => n + s.stops.length, 0);
    const flat = stops.map(viewStop);
    const revenue = flat.reduce((n, s) => n + (Number(s.amount_due_cents) || 0), 0);

    return {
      driver_id: a.driver_id,
      /* THE DRIVER'S NAME, FROM THE PLAN THAT ASSIGNED THEM.
         The card read `roster[order.driver_id].display_name` and printed the
         literal word "Driver" whenever that lookup missed — which it does for
         any driver not on the current availability list, including every driver
         on a day that has already been approved. The plan has always known who
         it assigned. */
      driver_name: a.driver_name || null,
      truck_name: a.truck_name || null,
      capacity_juniors: a.capacity_juniors,
      capacity_evidence: a.capacity_evidence || null,
      deliveries: stops.length,
      revenue_cents: revenue,
      revenue_display: money(revenue),
      loads: a.loads,
      reloads: a.reloads,
      route_start: a.starts_at_barn || null,
      /* THE TIME HE IS TOLD TO BE AT THE BARN (operator-walkthrough-fixes-1, finding 7): frozen with a sent route, the same
         rule before it is sent, so the plan, his phone, NOW and the close-out say one time. */
      told_barn_at: a.told_barn_at !== undefined ? a.told_barn_at : (a.starts_at_barn ? toldClockFromPlan(a.starts_at_barn) : null),
      route_end: a.finishes || null,
      /* THE NUMBER THAT SAYS WHAT THE DAY COSTS. */
      paid_minutes: a.paid_minutes === null || a.paid_minutes === undefined
        ? null : Number(a.paid_minutes),
      paid_display: duration(a.paid_minutes),
      waiting_minutes: a.waiting_minutes === null || a.waiting_minutes === undefined
        ? null : Number(a.waiting_minutes),
      /* Kept, labelled, and never called work. */
      service_minutes: serviceMinutes,
      service_display: duration(serviceMinutes),
      segments: placed === stops.length ? segments : [{
        load_number: 1, load_of: 1, is_reload: false, location: 'THE BARN',
        loading_starts: null, leaves: null, back_at: null, loading_minutes: null,
        waiting_minutes: null, reload_line: null,
        capacity_juniors: a.capacity_juniors, capacity_used: null, stops: flat
      }],
      stops: flat
    };
  });

  const deliveries = drivers.reduce((n, d) => n + d.deliveries, 0);
  const revenue = drivers.reduce((n, d) => n + d.revenue_cents, 0);

  return {
    date: opts.date || null,
    /* WHERE THE TIMINGS CAME FROM. One statement for the whole day; a screen
       that repeats it once per driver is the six-warnings defect again. */
    travel_basis: opts.travel_basis || plan.travel_basis || null,
    totals: {
      drivers: drivers.length,
      /* Read from the objective, not recounted — if these ever disagree it is a
         real defect and tests/backend/route-view.test.mjs fails on it. */
      drivers_used: o.drivers_used === undefined ? drivers.length : o.drivers_used,
      deliveries,
      loads: o.loads === undefined ? null : o.loads,
      reloads: o.reloads === undefined ? null : o.reloads,
      revenue_cents: revenue,
      revenue_display: money(revenue),
      paid_minutes: o.paid_minutes === undefined ? null : o.paid_minutes,
      paid_display: duration(o.paid_minutes),
      paid_hours: o.paid_hours === undefined ? null : o.paid_hours,
      labor_cents: o.labor_cents === undefined ? null : o.labor_cents,
      labor_display: money(o.labor_cents),
      labor_basis: o.labor_basis || null,
      service_minutes: drivers.reduce((n, d) => n + d.service_minutes, 0),
      service_display: duration(drivers.reduce((n, d) => n + d.service_minutes, 0))
    },
    drivers
  };
}
