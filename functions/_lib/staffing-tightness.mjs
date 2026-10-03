/* HOW MUCH MORE COULD THIS SATURDAY TAKE? (P3, 2026-09-20)
 *
 * The staffing engine answers whether the drivers who said yes can serve the orders that exist.
 * That is the question Lyle has to answer on Friday. It is not the question that costs money on
 * Wednesday, which is: if one more order arrives — and one usually does — does this day still
 * work, or does it become a Saturday-morning scramble for a driver?
 *
 * TWO THINGS THIS DELIBERATELY IS NOT.
 *
 *   IT IS NOT A FORECAST. HSF has no credible model of how likely another Junior is on a given
 *   Wednesday, and inventing one would put a made-up probability underneath a real staffing
 *   decision. This asks a what-if and reports the answer: could the confirmed crew absorb one
 *   more of each size HSF actually sells. Nothing here says how likely that is.
 *
 *   IT IS NOT A REASON TO STAFF UP. "Getting tight" is a fourth state precisely so it cannot be
 *   confused with REQUIRED. Tight means today's booked orders are fine and the next one might not
 *   be; the answer to it is a bench and a phone number, not another paid driver.
 *
 * THE SIZES ARE HSF'S OWN. The packages come from the active standards rather than a hard-coded
 * list, because a business that adds a package should not have to remember to update a test
 * fixture in order for its own staffing to notice.
 */

/* An order that does not exist, shaped like one that could. Given the widest ordinary window, so
   the answer is about CAPACITY rather than about an awkward time somebody invented. */
function hypotheticalOrder(pkg, standards, seq) {
  const priced = ((standards && standards.packages) || {})[pkg] || {};
  return {
    id: '__whatif_' + pkg + '_' + seq,
    customer_name: 'One more ' + String(pkg).toLowerCase(),
    package: pkg, service: 'STACKED',
    amount_due_cents: Number(priced.price ? priced.price * 100 : 0) || 0,
    items: [{ package: pkg, quantity: 1 }],
    time_window: '8:00am-6:00pm', time_commitment: '8:00am-6:00pm',
    __hypothetical: true
  };
}

const keeps = (s) => !!(s && s.feasible && s.deferred === 0 && s.violations === 0);

/* ---------------------------------------------------------------------------
   ABSORPTION: one more of each size, against the CONFIRMED crew only.

   `solveWith` is supplied by the caller (the staffing engine already owns a world and a solver);
   this file never builds a plan of its own, so there is exactly one planner in the system.
   --------------------------------------------------------------------------- */
export async function absorptionScenarios({ orders, standards, solveWith, sizes = null }) {
  const packages = sizes || Object.keys((standards && standards.packages) || {});
  /* Biggest first is only about reading order: a Junior failing while a Freshman fits is the
     sentence Lyle wants first. */
  const ORDER = ['JUNIOR', 'SOPHOMORE', 'FRESHMAN'];
  const ranked = packages.slice().sort((a, b) => {
    const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  const results = [];
  let seq = 0;
  for (const pkg of ranked) {
    const extra = hypotheticalOrder(pkg, standards, ++seq);
    let summary = null;
    try { summary = await solveWith(orders.concat([extra])); } catch { summary = null; }
    results.push({
      package: pkg,
      fits: keeps(summary),
      labor_cents: summary && Number.isFinite(Number(summary.labor_cents))
        ? Number(summary.labor_cents) : null
    });
  }
  const firstFail = results.find((r) => !r.fits);
  return {
    scenarios: results,
    /* TIGHT means the crew that is enough today would not be enough for one more of something HSF
       routinely sells. It is a warning about next week's Wednesday, not about this Saturday. */
    tight: !!firstFail,
    tightest: firstFail ? firstFail.package : null,
    says: firstFail
      ? 'Another ' + String(firstFail.package).toLowerCase() +
        ' would likely need one more driver.'
      : 'There is room for another order of any size HSF sells.'
  };
}

/* ---------------------------------------------------------------------------
   THE RESILIENCE PREMIUM

   The owner will pay a few per cent more on a chosen day when the extra money buys something he
   can name. That is a narrow permission and it is easy to turn into a machine that always spends
   it, so the rules are stated rather than implied:

     1. CHEAPEST FEASIBLE IS ALWAYS THE BASELINE. This never replaces it; it offers an
        alternative beside it, with the difference in dollars.
     2. THE PREMIUM IS A CEILING, NOT A TARGET. Up to ~7% may be considered; nothing is
        recommended merely for being under it.
     3. NO IDENTIFIABLE BENEFIT, NO RECOMMENDATION. Finishing earlier is not a benefit. Spending
        more on a bigger crew for its own sake is not a benefit. The benefit has to be a sentence
        about the business: it absorbs an order the cheap plan cannot, it removes a reload, it
        gets a trained driver real route reps.
     4. IT IS NEVER CALLED "MORE PROFITABLE". It costs more. What it buys is readiness, and the
        screen says so in those words.
   --------------------------------------------------------------------------- */
export const PREMIUM_CEILING = 0.07;

export function resilienceOption({ cheapest, alternatives = [], ceiling = PREMIUM_CEILING }) {
  const base = Number(cheapest && cheapest.labor_cents);
  if (!Number.isFinite(base) || base <= 0 || !keeps(cheapest)) return null;

  const considered = [];
  for (const alt of alternatives) {
    if (!alt || !keeps(alt.summary)) continue;
    const cost = Number(alt.summary.labor_cents);
    if (!Number.isFinite(cost) || cost < base) continue;      // cheaper is not a premium question
    const extra = cost - base;
    const pct = extra / base;
    const benefits = (alt.benefits || []).filter(Boolean);
    considered.push({ ...alt, extra_cents: extra, premium_pct: pct, benefits,
      within_ceiling: pct <= ceiling, has_benefit: benefits.length > 0 });
  }

  /* Recommend the cheapest option that is both inside the ceiling and buys something named. */
  const eligible = considered
    .filter((c) => c.within_ceiling && c.has_benefit)
    .sort((a, b) => a.extra_cents - b.extra_cents);
  const pick = eligible[0] || null;

  return {
    ceiling_pct: ceiling,
    considered: considered.map((c) => ({
      key: c.key || null, drivers_used: (c.summary.drivers_used || null),
      labor_cents: Number(c.summary.labor_cents), extra_cents: c.extra_cents,
      premium_pct: Math.round(c.premium_pct * 1000) / 10,
      within_ceiling: c.within_ceiling, benefits: c.benefits,
      /* Named for each rejection, so a reader can see it was considered and why it lost. */
      rejected_because: c.within_ceiling
        ? (c.has_benefit ? null : 'NO_IDENTIFIABLE_BENEFIT')
        : 'OVER_CEILING'
    })),
    recommended: pick ? {
      key: pick.key || null,
      drivers_used: pick.summary.drivers_used || null,
      labor_cents: Number(pick.summary.labor_cents),
      extra_cents: pick.extra_cents,
      premium_pct: Math.round(pick.premium_pct * 1000) / 10,
      benefits: pick.benefits,
      /* Deliberately not "more profitable". It is not. */
      says: '+$' + (pick.extra_cents / 100).toFixed(2) + ' (' +
        (Math.round(pick.premium_pct * 1000) / 10) + '%) buys: ' + pick.benefits.join('; ') + '.'
    } : null
  };
}
