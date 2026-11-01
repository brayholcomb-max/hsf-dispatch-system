/* HOW MUCH WOOD IS ALREADY PROMISED, AND HOW HARD THE DAYS ARE GETTING.
 *
 * Logistics is now good enough that the next money is not in another minute of
 * route optimisation. It is in three decisions HSF has been making by feel:
 * when to buy more wood, whether demand is strong enough to justify a price
 * change, and whether the constraint is the wood or the trucks.
 *
 * This file exists to give those decisions evidence. It is deliberately small,
 * and most of the work in it went into REFUSING to answer questions HSF cannot
 * honestly answer.
 *
 * ── WHAT IT KNOWS ─────────────────────────────────────────────────────────
 *
 * Every order already on the books, what package it is, and therefore — through
 * the same junior-equivalent authority the trucks are measured with — how much
 * physical wood is going out the door on each future Saturday. That is a real
 * number derived from real orders and the measured volume of a Junior.
 *
 * ── WHAT IT DOES NOT KNOW, AND WILL NOT PRETEND TO ────────────────────────
 *
 * HOW MUCH WOOD IS IN THE BARN. Nobody counts it, deliberately: counting sticks
 * is exactly the kind of routine work this product exists to remove. Which
 * means the one question an inventory system would answer —
 *
 *     purchase needed = future demand - usable stock on hand
 *
 * — has a term in it that does not exist. So this file will never say BUY 3.2
 * CORDS, never show a reorder point, and never claim a shortage. It says how
 * much is going out, and the owner, who can see the barn, decides.
 *
 * WHETHER A HIGHER PRICE WOULD HAVE LOST THE SALE. HSF sees orders that were
 * placed. It has no visibility of anybody who looked at the website and decided
 * not to buy — no analytics, no abandoned carts, no quote requests that
 * evaporated. Without that there is no demand curve, and without a demand curve
 * "raise the Junior to $325" is a guess wearing a number. What the evidence can
 * support is "demand is pressing capacity; consider testing a higher price on
 * new orders", which is a prompt to run an experiment rather than a claim to
 * know its result.
 *
 * WHAT ANY OF THIS DOES TO PROFIT. HSF has recorded no wood purchases, no fuel,
 * no equipment. Revenue minus driver wages is called an operating contribution
 * proxy everywhere it appears, and the wood is explicitly not in it.
 */

import { juniorEquivalent } from './optimizer/adapter.mjs';
import { juniorStackedCuft } from './capacity-model.mjs';
import { businessToday, addDays } from './business-date.mjs';
import { forWood } from './standards.mjs';
import { woodContext } from './wood-type.mjs';

/* A cord is 128 stacked cubic feet, by definition — a legal measure in most of
   the United States, not an estimate. The Junior figure beside it is HSF's own
   measured one, so the conversion between them is arithmetic rather than
   guesswork. */
export const CUFT_PER_CORD = 128;

export function cordsFromJe(je) {
  return (je * juniorStackedCuft()) / CUFT_PER_CORD;
}

export function cuftFromJe(je) {
  return je * juniorStackedCuft();
}

/* ---------------------------------------------------------------------------
   SCHEDULED OUTGOING WOOD DEMAND

   Named for exactly what it is. It is NOT "wood to buy": that would require
   knowing what is already in the barn, which nobody tracks on purpose.
   --------------------------------------------------------------------------- */
export async function scheduledDemand(db, { fromDate, days = 28 } = {}) {
  const start = fromDate || businessToday();
  const end = new Date(Date.parse(start + 'T12:00:00Z') + days * 86400000)
    .toISOString().slice(0, 10);

  /* The same order set the planner works from, on the same effective-date
     expression — an order belongs to the day it is planned for, or the day it
     was requested for if nobody has moved it. A second opinion about which day
     an order is on is the class of bug the authority contract exists to catch. */
  const { results: rows = [] } = await db.prepare(
    `SELECT COALESCE(o.planned_date, o.requested_date) AS day,
            o.id, o.package, o.custom_pieces, o.wood_type,
            COALESCE(o.amount_override_cents, o.amount_due_cents, 0) AS cents,
            (SELECT GROUP_CONCAT(i.package || 'x' || i.quantity ||
                    COALESCE('@' || i.custom_pieces, ''), ',')
               FROM order_items i WHERE i.order_id = o.id) AS items
       FROM orders o
      WHERE o.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
        AND o.archived_at IS NULL AND o.pre_cutover = 0
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND COALESCE(o.planned_date, o.requested_date) >= ?
        AND COALESCE(o.planned_date, o.requested_date) <= ?
      ORDER BY day`
  ).bind(start, end).all();

  const standards = await activeStandards(db);
  /* Each order in its own wood (wood-type-1): a Mexican custom order is pieces / 160 of a Junior (rev 7). */
  const wood = await woodContext(db);
  const byDay = new Map();

  for (const r of rows) {
    if (!byDay.has(r.day)) {
      byDay.set(r.day, { date: r.day, orders: 0, junior_equivalents: 0, revenue_cents: 0 });
    }
    const d = byDay.get(r.day);
    d.orders += 1;
    d.revenue_cents += Number(r.cents) || 0;
    d.junior_equivalents += jeForOrder(r, forWood(standards, wood.of({ wood_type: r.wood_type, planned_date: r.day })));
  }

  const perDay = [...byDay.values()].map((d) => withVolumes(d)).sort(
    (a, b) => (a.date < b.date ? -1 : 1));

  const total = perDay.reduce((acc, d) => ({
    orders: acc.orders + d.orders,
    junior_equivalents: acc.junior_equivalents + d.junior_equivalents,
    revenue_cents: acc.revenue_cents + d.revenue_cents
  }), { orders: 0, junior_equivalents: 0, revenue_cents: 0 });

  return {
    from: start, to: end,
    days: perDay,
    total: withVolumes({ date: null, ...total }),
    /* Said in the payload, not only in a comment, because this number will be
       read by somebody deciding whether to spend money on wood. */
    means: 'Wood already committed to scheduled orders. NOT a purchase quantity — ' +
           'HSF does not track what is already in the barn, so nothing here can ' +
           'tell you how much to buy.',
    junior_stacked_cuft: juniorStackedCuft(),
    cuft_per_cord: CUFT_PER_CORD
  };
}

/* MIXED ORDERS ADD UP. An order with two Sophomores and a Freshman is one
   delivery and three lots of wood, and the volume forecast has to see the wood.
   Read through juniorEquivalent(), the same function the trucks are packed
   with, so the forecast and the loading model can never disagree about what a
   package is. */
export function jeForOrder(row, standards) {
  const lines = parseItems(row.items);
  if (lines.length) {
    return lines.reduce((n, l) =>
      n + l.quantity * juniorEquivalent(l.package, standards, l.custom_pieces), 0);
  }
  return juniorEquivalent(row.package, standards, row.custom_pieces);
}

function parseItems(text) {
  if (!text) return [];
  return String(text).split(',').map((chunk) => {
    const m = chunk.match(/^([A-Z_]+)x(\d+)(?:@(\d+))?$/i);
    if (!m) return null;
    return {
      package: m[1].toUpperCase(),
      quantity: Number(m[2]) || 1,
      custom_pieces: m[3] ? Number(m[3]) : null
    };
  }).filter(Boolean);
}

function withVolumes(d) {
  const je = round2(d.junior_equivalents);
  return {
    ...d,
    junior_equivalents: je,
    stacked_cuft: Math.round(cuftFromJe(je)),
    cord_equivalent: round2(cordsFromJe(je))
  };
}

const round2 = (n) => Math.round(n * 100) / 100;

async function activeStandards(db) {
  const row = await db.prepare(
    `SELECT packages_json, senior_sections, wood_counts_json FROM standards_revisions WHERE active = 1 LIMIT 1`
  ).first();
  let packages = { FRESHMAN: { count: 20 }, SOPHOMORE: { count: 70 }, JUNIOR: { count: 210 } };
  if (row && row.packages_json) {
    try { packages = JSON.parse(row.packages_json); } catch { /* keep the default */ }
  }
  let woodCounts = null;
  if (row && row.wood_counts_json) { try { woodCounts = JSON.parse(row.wood_counts_json); } catch { woodCounts = null; } }
  return { packages, seniorSections: row ? row.senior_sections : 3, woodCounts };
}

/* ---------------------------------------------------------------------------
   CAPACITY PRESSURE — evidence, not an alarm

   How often HSF has recently been unable to fit everybody. Counted from days
   that actually happened, so a single busy Saturday reads as a single busy
   Saturday rather than as a trend.
   --------------------------------------------------------------------------- */
export async function capacityPressure(db, { lookbackDays = 90 } = {}) {
  const today = businessToday();
  const since = addDays(today, -lookbackDays);

  /* Delivery days that actually ran: a day with an approved route on it. */
  const daysRun = (await db.prepare(
    `SELECT COUNT(DISTINCT route_date) AS n FROM routes
      WHERE status = 'APPROVED' AND route_date >= ? AND route_date <= ?`
  ).bind(since, today).first()) || {};

  const constrained = (await db.prepare(
    `SELECT COUNT(DISTINCT delivery_date) AS n FROM defer_decisions
      WHERE delivery_date >= ? AND delivery_date <= ?`
  ).bind(since, today).first()) || {};

  const moved = (await db.prepare(
    `SELECT COUNT(*) AS n,
            COALESCE(SUM(COALESCE(amount_override_cents, amount_due_cents, 0)), 0) AS cents
       FROM orders
      WHERE deferred_from_date >= ? AND deferred_from_date <= ?
        AND archived_at IS NULL AND pre_cutover = 0`
  ).bind(since, today).first()) || {};

  const awaiting = (await db.prepare(
    `SELECT COUNT(*) AS n FROM orders o
      WHERE o.deferred_from_date IS NOT NULL
        AND o.archived_at IS NULL AND o.pre_cutover = 0
        AND o.order_status NOT IN ('CANCELED','VOID')
        AND NOT EXISTS (
          SELECT 1 FROM communication_events c
           WHERE c.order_id = o.id AND c.status = 'SENT'
             AND c.occurred_at > o.deferred_at)`
  ).first()) || {};

  const ran = Number(daysRun.n || 0);
  const tight = Number(constrained.n || 0);

  return {
    lookback_days: lookbackDays,
    delivery_days_run: ran,
    days_that_could_not_fit_everyone: tight,
    customers_moved: Number(moved.n || 0),
    /* MOVED, not lost. A customer who is coming next Saturday is still a
       customer, and calling their order lost revenue would overstate the case
       for putting prices up — which is exactly the decision this evidence is
       going to be used for. */
    value_moved_cents: Number(moved.cents || 0),
    customers_still_owed_a_call: Number(awaiting.n || 0),
    note: 'Customers moved to another day, not customers lost.'
  };
}

/* ---------------------------------------------------------------------------
   WHAT THE EVIDENCE SUPPORTS SAYING

   Three verdicts, and the first one is the default. A pass that exists to look
   at pricing is under quiet pressure to find something to say about pricing;
   the honest answer for a business with a handful of recorded delivery days is
   that there is not enough evidence yet, and this returns that answer without
   apology.
   --------------------------------------------------------------------------- */

/* Below this many delivery days there is no pattern, only anecdotes. Six is not
   a statistical threshold — it is the point at which "one of them was tight"
   stops obviously being noise. Nothing here pretends to significance. */
export const MIN_DAYS_FOR_A_PATTERN = 6;

/* And the share of days that have to be constrained before "occasionally busy"
   becomes "the constraint is real". */
export const PRESSURE_SHARE = 0.3;

export function pricingVerdict(pressure) {
  const ran = pressure.delivery_days_run;
  const tight = pressure.days_that_could_not_fit_everyone;

  if (ran < MIN_DAYS_FOR_A_PATTERN) {
    return {
      verdict: 'NOT_ENOUGH_EVIDENCE',
      headline: 'Not enough evidence for a price recommendation yet.',
      detail: ran === 0
        ? 'No delivery days have run since HSF started recording this.'
        : ran + ' delivery ' + (ran === 1 ? 'day' : 'days') + ' recorded so far. ' +
          'A few more will show whether a full Saturday is normal or unusual.',
      /* Deliberately absent: any number. */
      suggests_price_test: false
    };
  }

  if (tight / ran >= PRESSURE_SHARE) {
    return {
      verdict: 'CAPACITY_PRESSURE',
      headline: 'Demand is pressing against capacity.',
      detail: tight + ' of the last ' + ran + ' delivery days could not fit everyone' +
        (pressure.customers_moved
          ? ', and ' + pressure.customers_moved + ' customer' +
            (pressure.customers_moved === 1 ? '' : 's') + ' had to be moved'
          : '') +
        '. That is worth considering a higher price on NEW orders, or another ' +
        'driver — they are different fixes for different problems.',
      /* A prompt to run an experiment. NOT a price, and not a claim to know
         what the experiment would show: HSF cannot see anybody who looked at
         the website and decided not to buy, so it has no demand curve. */
      suggests_price_test: true,
      cannot_say: 'How many customers a higher price would lose. HSF sees orders ' +
                  'that were placed, not people who decided not to place one.'
    };
  }

  return {
    verdict: 'CAPACITY_COMFORTABLE',
    headline: 'Capacity is keeping up with demand.',
    detail: tight === 0
      ? 'All ' + ran + ' recent delivery days fitted everyone.'
      : tight + ' of the last ' + ran + ' delivery days was tight, which is not a pattern yet.',
    suggests_price_test: false
  };
}

/* ---------------------------------------------------------------------------
   WHICH LEVER

   Buying wood, raising prices and adding drivers fix different problems, and a
   single "capacity" number blurs them into one. This keeps them apart.
   --------------------------------------------------------------------------- */
export function whichLever({ pressure, demand }) {
  const levers = [];

  if (pressure.days_that_could_not_fit_everyone > 0) {
    levers.push({
      lever: 'FULFILLMENT_CAPACITY',
      says: 'Trucks and drivers, not wood. The days that came up short ran out of ' +
            'driver hours and promised time slots, which more wood would not fix.'
    });
  }

  /* The wood lever is owner policy, not a calculation — see the note at the top
     of this file about the missing inventory term. What the software can add is
     the size of what is coming. */
  levers.push({
    lever: 'WOOD_SUPPLY',
    says: demand.total.orders
      ? 'About ' + demand.total.cord_equivalent + ' stacked cords are already ' +
        'promised over the next few weeks. Make sure enough split, seasoned wood ' +
        'is ready, and start buying more soon.'
      : 'Nothing scheduled yet. Make sure enough split, seasoned wood is ready, ' +
        'and start buying more soon.',
    /* Restated at the point of use so nobody reads the number as a purchase
       order. */
    not_a_purchase_quantity: true
  });

  return levers;
}
