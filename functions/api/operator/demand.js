/* GET /api/operator/demand — how much wood is promised, and how tight the days
   are getting.
 *
 * An owner question, not a Saturday question. Deliberately NOT on TODAY: that
 * screen answers "what needs a person right now", and a wood forecast never
 * needs a person right now. This lives behind MORE, where somebody goes when
 * they are thinking about the business rather than about today's deliveries.
 *
 * Everything here is read-only, and everything it will not say is as deliberate
 * as everything it will. See _lib/demand.mjs for the three questions HSF cannot
 * honestly answer — how much wood is in the barn, how many customers a higher
 * price would lose, and what any of it does to profit.
 */

import { handler, ok, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { scheduledDemand, capacityPressure, pricingVerdict, whichLever }
  from '../../_lib/demand.mjs';
import { ECONOMIC_MEASURE, ECONOMIC_MEASURE_COMPONENTS } from '../../_lib/priority.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);

  const days = Math.min(120, Math.max(7, Number(url.searchParams.get('days')) || 28));
  const lookback = Math.min(365, Math.max(14, Number(url.searchParams.get('lookback')) || 90));

  const demand = await scheduledDemand(db, { days });
  const pressure = await capacityPressure(db, { lookbackDays: lookback });
  const pricing = pricingVerdict(pressure);

  /* Whether HSF could even measure a price test, answered from what exists
     rather than from what would be convenient. Stated in the payload so a
     future reader does not have to rediscover that the website tells us nothing
     about the people who did not buy. */
  const canMeasure = {
    price_quoted_per_order: true,        /* quoted_amount_cents + source */
    standards_revision_per_order: true,  /* frozen on the order and the stop */
    order_timestamp: true,
    package_and_delivery_date: true,
    cancelled_after_quote: true,         /* order_status + order_changes */
    repeat_customer: true,
    capacity_pressure_that_day: true,    /* defer_decisions */
    /* The ones that decide whether a price test can be READ, and HSF has none
       of them. Without any of these a price test can show what was sold at the
       new price but not what was not. */
    website_visitors_who_did_not_order: false,
    abandoned_carts: false,
    quote_requests_that_went_away: false,
    note: 'HSF can see every order that was placed and what it was quoted. It ' +
          'has no visibility of anyone who saw a price and did not order, so a ' +
          'price test would show revenue per order but not lost demand.'
  };

  return ok({
    /* WOOD ------------------------------------------------------------- */
    scheduled_demand: demand,
    wood: {
      /* Owner policy, carried verbatim rather than derived. */
      reminder: 'Make sure enough split, seasoned wood is ready for delivery days.',
      buying: 'HSF should start buying more wood soon.',
      /* Said plainly, because the number above looks exactly like a purchase
         quantity and is not one. */
      inventory_tracked: false,
      purchase_quantity_calculable: false,
      why_not: 'Purchase needed = future demand minus usable stock on hand, and ' +
               'HSF does not track stock on hand — counting it is the kind of ' +
               'routine work this app exists to remove.'
    },

    /* CAPACITY --------------------------------------------------------- */
    capacity_pressure: pressure,

    /* PRICING ---------------------------------------------------------- */
    pricing: {
      ...pricing,
      automatic_changes: false,
      can_measure: canMeasure,
      /* The split-authority fact, which is the reason there is no APPLY
         button anywhere near this endpoint. */
      website_price_authority: 'highschoolfirewood.com, edited by the owner. ' +
        'This app has no write access to it.',
      app_price_authority: 'standards_revisions, the active revision.',
      app_can_change_website_price: false
    },

    /* WHICH PROBLEM IS IT ---------------------------------------------- */
    levers: whichLever({ pressure, demand }),

    /* WHAT THE MONEY FIGURES MEAN -------------------------------------- */
    economics: {
      measure: ECONOMIC_MEASURE,
      components: ECONOMIC_MEASURE_COMPONENTS,
      wood_cost_included: false,
      recorded_expenses_complete: false,
      caveat: 'Wood, fuel, saws and the truck are not in this figure. It is not ' +
              'profit and must not be presented as profit.'
    }
  });
});
