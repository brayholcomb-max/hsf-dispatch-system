/* WHO GETS DEFERRED WHEN SATURDAY WILL NOT FIT.
 *
 * Most Saturdays every customer fits and none of this runs. But some Saturday
 * there will be more wood ordered than the trucks, the promised windows and the
 * daylight can physically cover, and somebody has to be told "next week".
 *
 * That is a BUSINESS DECISION, not a solver detail, and it was deliberately
 * left unmade in 5.0H.44. Measured against an exact optimum, the planner picked
 * a different customer to cut than the best answer would about half the time —
 * which was fine to leave alone, because "best" had never been defined. Nobody
 * had written down who HSF protects.
 *
 * This file writes it down, in one place, so the answer is a policy rather than
 * an accident of whichever penalty happened to be larger.
 *
 * ── THE POLICY, IN ORDER ──────────────────────────────────────────────────
 *
 *   1  PROTECTED     A promise HSF has already made and money already taken.
 *                    A paid customer with a committed time. A delivery promised
 *                    after HSF got something wrong. Work already approved and
 *                    actually told to the customer. These are not displaced for
 *                    a more profitable order — that is what a promise means.
 *
 *   2  URGENT        A real, stated reason the timing matters: they are nearly
 *                    out of wood, or the only window they have is this one.
 *                    Read from what the customer actually said, never inferred
 *                    from how they said it.
 *
 *   3  ECONOMICS     Among everybody else, serve the SET that is worth the most
 *                    to HSF for the driver time it costs.
 *
 *   4  RELATIONSHIP  A customer who has bought before, when everything above is
 *                    effectively tied.
 *
 *   5  FIRST COME    The last tie-break, and only the last one.
 *
 * ── WHY LEXICOGRAPHIC, NOT A WEIGHTED SCORE ───────────────────────────────
 *
 * The obvious implementation is to score every order and keep the highest
 * total. It is also how promises get broken by arithmetic: give service
 * recovery 500 points and a big order 600, and the big order wins, and nobody
 * notices until a customer who was already let down once is let down again.
 *
 * So the tiers are compared IN ORDER. A set that serves more protected
 * customers wins, full stop, whatever the money says. Only once the protected
 * and urgent counts are equal does economics decide anything at all. No amount
 * of revenue can buy its way past a promise, because the comparison never gets
 * that far.
 *
 * ── AND WHY SETS, NOT CUSTOMERS ───────────────────────────────────────────
 *
 * Choosing one customer at a time to drop gives the wrong answer often enough
 * to matter. One $295 order that needs its own driver activated is worth less
 * to HSF than three $109 orders that sit on a route already being driven — more
 * money, less paid labour, three happy customers instead of one. So the
 * comparison is always between whole SERVED SETS.
 */

import { customerAmountFor } from './price-truth.mjs';

/* The tiers, most protected first. Numbers only order them; nothing multiplies
   them together, which is the entire point. */
export const TIER = {
  PROTECTED: 1,
  URGENT: 2,
  ROUTINE: 3
};

export const TIER_LABEL = {
  1: 'Promised',
  2: 'Time-critical',
  3: 'Standard'
};

/* WHAT THE SOLVER IS TOLD IT COSTS TO LEAVE SOMEBODY OUT.
 *
 * The optimizer minimises one number, so the policy has to survive being
 * flattened into one. It does, because the tier bands are spaced further apart
 * than any amount of money or labour a real HSF Saturday can produce: no
 * quantity of revenue can add up to a protected customer's band, so the
 * arithmetic cannot reach a conclusion the policy forbids.
 *
 * That spacing is a claim about scale, and a claim about scale is worth
 * checking rather than trusting — tests/backend/priority.test.mjs proves the
 * bands cannot be bridged at many times HSF's real volume, and says what the
 * safe ceiling is. */
export const BAND = {
  1: 1e12,  /* PROTECTED */
  2: 1e7,   /* URGENT    */
  3: 0      /* ROUTINE   */
};

/* A SEARCH MECHANIC. NOT A BUSINESS VALUE. (5.0H.46)
 *
 * This number used to be called SERVE_EVERYONE_WHO_FITS and it was doing two
 * jobs at once, which is how it went wrong. One job was legitimate: make the
 * optimizer prefer serving a customer over leaving them out, so a feasible day
 * gets fully served. The other was not: because it was also inside the
 * comparison that ranks served sets, it declared that a customer's mere
 * EXISTENCE was worth $400 — and three customers could therefore beat one for
 * up to about $800 less operating contribution.
 *
 * Nobody decided that. It was inherited from a flat unassigned penalty and then
 * applied consistently, which made it look deliberate. HSF's goal is to make
 * money without breaking promises, not to maximise the number of stops.
 *
 * So the two jobs are now separated:
 *
 *   THE STRUCTURAL RULE does the first job. If any plan can serve everybody,
 *   only serve-all plans are considered at all — see serveAllFeasible() in
 *   _lib/oversubscription.mjs. Nobody is deferred from a day that fits, and no
 *   dollar value has to be assigned to a customer's existence to achieve it.
 *
 *   THIS NUMBER does nothing but steer the SEARCH toward finding such a plan.
 *   It is added while probing for a serve-all schedule, and it provably cannot
 *   change which plan wins: every candidate in that phase serves every
 *   customer, so the term contributes exactly the same zero to all of them.
 *   Once the probe shows no serve-all plan exists, it is dropped entirely and
 *   the shortfall objective is revenue and labour alone.
 *
 * It must exceed the worst that serving one customer can cost — a delivery so
 * remote it activates another driver for a whole shift, well under a hundred
 * dollars — or the probe would give up on a day that actually fits. That bound
 * is checked in tests/backend/priority.test.mjs. */
export const SEARCH_SERVE_ALL_FLOOR = 400;

/* THE TWO OBJECTIVES.
 *
 *   SERVE_ALL   probing for a plan that serves everybody. The floor applies.
 *   SHORTFALL   no such plan exists; choose who to serve. Promises and stated
 *               urgency first, then revenue against driver labour. No flat
 *               per-customer term, because there is no evidence for one.
 */
export const OBJECTIVE = { SERVE_ALL: 'SERVE_ALL', SHORTFALL: 'SHORTFALL' };

/* ---------------------------------------------------------------------------
   CLASSIFICATION

   Inputs are plain booleans and numbers gathered by loadPriorityContext()
   below, so the judgement itself is pure and testable without a database, and
   so every signal it uses has to be named rather than discovered.
   --------------------------------------------------------------------------- */

/* Phrases in what a customer actually told HSF that mean the date genuinely
   matters. Deliberately a small, literal list read from `burn_by_context` and
   the notes — a field a person filled in — rather than sentiment read out of
   tone. "Please hurry!!" is not urgency; "we are down to our last row and it is
   supposed to snow Thursday" is. */
const URGENCY_RE =
  /\b(out of wood|almost out|nearly out|running out|last (row|rack|load|bit)|burn(ing)? through|need(ed)? (it |them )?(by|before)|before (we |i )?(leave|travel|go)|cold snap|snow|freeze|storm|no heat|only heat|heat source|surgery|baby|newborn|hospice|medical)\b/i;

/* Note the shape of this test: a phrase must be PRESENT for urgency to count.
   There is deliberately no list of words that cancel it, because that is not
   how the mistake happens — "ASAP", "urgent" and "please hurry" are not urgency
   simply by being absent from the list above. Requiring a concrete reason is
   what stops the customer who writes the most dramatic note from being served
   first. */
export function looksUrgent(text) {
  const s = String(text || '');
  if (!s.trim()) return false;
  return URGENCY_RE.test(s);
}

/* Was a customer's promise actually a HARD one? A committed window is a promise
   HSF made; a soft preference is not. Read through the shared commitments
   authority so this file cannot invent a second opinion about what a
   customer's time means. */
export function hasHardCommitment(order, commitmentInterval) {
  if (!order || !order.time_commitment) return false;
  try { return !!commitmentInterval(order.time_commitment); }
  catch { return false; }
}

/* THE JUDGEMENT.
 *
 * ctx carries only facts somebody can point at:
 *   paidCents            money actually received against this order
 *   serviceRecovery      HSF got something wrong for this customer and promised
 *                        to put it right
 *   communicated         the customer has been told a time for THIS day
 *   previouslyApproved   this order was already on an approved, downloaded route
 *   repeatCustomer       they have bought before
 *   hardCommitment       they were given a window that is a promise
 */
export function classify(order, ctx = {}) {
  const reasons = [];
  let tier = TIER.ROUTINE;

  const paid = Number(ctx.paidCents || 0) > 0;
  const hard = !!ctx.hardCommitment;

  /* TIER 1 — a promise already made. */
  if (ctx.serviceRecovery) {
    tier = TIER.PROTECTED;
    reasons.push('HSF already got something wrong for this customer');
  }
  if (paid && hard) {
    tier = TIER.PROTECTED;
    reasons.push('Already paid, and given a time');
  }
  if (ctx.previouslyApproved && ctx.communicated) {
    tier = TIER.PROTECTED;
    reasons.push('Already told this delivery is happening today');
  }
  if (hard && ctx.communicated) {
    tier = TIER.PROTECTED;
    reasons.push('Promised a time and told about it');
  }

  /* TIER 2 — a real, stated reason the date matters. Only reached when the
     order is not already protected; a protected order does not become less
     protected by also being urgent. */
  if (tier === TIER.ROUTINE) {
    const said = [order && order.burn_by_context, order && order.notes]
      .filter(Boolean).join(' ');
    if (looksUrgent(said)) {
      tier = TIER.URGENT;
      reasons.push('Told us they need it by a date');
    } else if (hard && ctx.narrowWindow) {
      tier = TIER.URGENT;
      reasons.push('Only a narrow window works for them');
    }
  }

  /* Context that never changes the tier, but breaks ties inside one. */
  const relationship = !!ctx.repeatCustomer;
  if (relationship) reasons.push('Has ordered before');
  if (paid && tier !== TIER.PROTECTED) reasons.push('Already paid');

  return {
    order_id: order && order.id,
    tier,
    tier_label: TIER_LABEL[tier],
    reasons,
    paid,
    repeat_customer: relationship,
    hard_commitment: hard,
    revenue_cents: revenueOf(order),
    created_at: (order && order.created_at) || null
  };
}

/* WHAT THE CUSTOMER PAYS HSF, THE ONE WAY EVERY SCREEN COUNTS IT (logistics-next-1).
 *
 * This read the wood alone (the override, else the due amount), so a customer who had said yes to a $35
 * long-distance fee was worth $295 to the planner, not the $330 they pay, and the planner could leave them
 * out in place of a cheaper delivery on that difference (production Sun 2026-11-01). It is now the customer
 * amount from price-truth.mjs: the wood plus an ACCEPTED distance fee, $0 for a make-good. A proposed fee the
 * customer has not answered is not money yet and is not counted. */
export function revenueOf(order) {
  if (!order) return 0;
  const n = Number(customerAmountFor(order).customer_amount_cents);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/* What the optimizer is told it costs to leave this customer out.
 *
 * Revenue is in DOLLARS so it is in the same units as the labour the objective
 * already minimises: minimising (labour + revenue-forgone) is exactly
 * maximising (revenue served - labour), which is the operating contribution
 * measure the policy names. Nothing else is added in SHORTFALL mode — a
 * customer is worth what they are paying, not what they are paying plus a
 * number somebody once picked. */
export function deferPenalty(judgement, objective = OBJECTIVE.SERVE_ALL) {
  const band = BAND[judgement.tier] || 0;
  const floor = objective === OBJECTIVE.SERVE_ALL ? SEARCH_SERVE_ALL_FLOOR : 0;
  return band + floor + (judgement.revenue_cents / 100);
}

/* ---------------------------------------------------------------------------
   COMPARING TWO SERVED SETS

   The definitive answer. Lexicographic: an earlier test never gets overruled by
   a later one, which is what stops money buying its way past a promise.

   Returns < 0 when A is the better business outcome.
   --------------------------------------------------------------------------- */

/* How close two sets have to be on money before the difference stops being a
   real business argument and becomes a rounding error somebody should not be
   asked to defend. Below this, the relationship and first-come tie-breaks take
   over — and the Operator is offered the alternatives rather than a false
   certainty. */
export const ECONOMIC_TIE_DOLLARS = 25;

export function summariseSet(served, judgements, economics = {}) {
  const byId = new Map(judgements.map((j) => [j.order_id, j]));
  const rows = served.map((id) => byId.get(id)).filter(Boolean);
  return {
    order_ids: served.slice(),
    served_count: rows.length,
    protected_served: rows.filter((j) => j.tier === TIER.PROTECTED).length,
    urgent_served: rows.filter((j) => j.tier === TIER.URGENT).length,
    repeat_served: rows.filter((j) => j.repeat_customer).length,
    revenue_cents: rows.reduce((n, j) => n + j.revenue_cents, 0),
    /* Set by the caller from a real schedule; contribution cannot be computed
       from the orders alone because it depends on how they route together. */
    paid_minutes: economics.paid_minutes === undefined ? null : economics.paid_minutes,
    labor_cents: economics.labor_cents === undefined ? null : economics.labor_cents,
    drivers_used: economics.drivers_used === undefined ? null : economics.drivers_used,
    reloads: economics.reloads === undefined ? null : economics.reloads,
    /* Oldest-first order timestamps, for the final tie-break. */
    created_ats: rows.map((j) => j.created_at).filter(Boolean).sort()
  };
}

/* THE ECONOMIC MEASURE, NAMED HONESTLY.
 *
 *   INCREMENTAL OPERATING CONTRIBUTION PROXY
 *     = revenue of the orders served
 *     - driver labour for the whole day at $16/hour, covering loading,
 *       waiting, travel, service, reloads and the return to the barn
 *
 * PROXY, and never PROFIT. HSF's wood, fuel, saw, truck and equipment costs are
 * not captured anywhere near completely enough to subtract, so the difference
 * between this and profit is real money nobody has measured. Calling it profit
 * would state a number the books cannot support, and would invite decisions
 * this figure cannot carry.
 *
 * Nothing is added for the number of customers served. That was tried in
 * 5.0H.45 and it was a mistake — see SEARCH_SERVE_ALL_FLOOR. */
export const ECONOMIC_MEASURE = 'INCREMENTAL OPERATING CONTRIBUTION PROXY';
export const ECONOMIC_MEASURE_COMPONENTS =
  'order revenue served, minus driver labour at $16/hour across loading, ' +
  'waiting, travel, service, reloads and the return to the barn';

export function contributionCents(summary) {
  if (summary.labor_cents === null || summary.labor_cents === undefined) return null;
  return summary.revenue_cents - summary.labor_cents;
}

export function compareSets(a, b) {
  /* 1 — promises kept. */
  if (a.protected_served !== b.protected_served) return b.protected_served - a.protected_served;
  /* 2 — genuine urgency served. */
  if (a.urgent_served !== b.urgent_served) return b.urgent_served - a.urgent_served;

  /* 3 — economics. The operating contribution proxy: what the served set brings
     in, less what it costs in driver time.

     NOTHING IS ADDED FOR THE NUMBER OF CUSTOMERS. An earlier version credited
     every served customer with $400 here, which meant three customers could
     beat one for hundreds of dollars less contribution — a claim about the
     value of a customer's existence that nobody had made and no evidence
     supports. Serving everybody who fits is guaranteed structurally instead:
     when a serve-all plan exists, only serve-all plans are compared, so this
     line never has to bribe anyone into being served.

     This comparison is only ever reached on a day where somebody genuinely
     cannot be served. */
  const ca = contributionCents(a), cb = contributionCents(b);
  const useContribution = ca !== null && cb !== null;
  const ea = useContribution ? ca : a.revenue_cents;
  const eb = useContribution ? cb : b.revenue_cents;
  if (Math.abs(ea - eb) > ECONOMIC_TIE_DOLLARS * 100) return eb - ea;

  /* Everything below here only runs when the money is effectively level.

     Serving more people for the same contribution is better — more reviews,
     more chances at a repeat customer. That is a tie-break and nothing more: it
     is reached only once the economics are within ECONOMIC_TIE_DOLLARS, so it
     can never overturn a materially better set. The distinction is the whole
     point of this pass, and the count of times it reverses a set is reported by
     the oracle as CUSTOMER-COUNT-ONLY REVERSALS. */
  if (a.served_count !== b.served_count) return b.served_count - a.served_count;

  /* 4 — relationship. */
  if (a.repeat_served !== b.repeat_served) return b.repeat_served - a.repeat_served;

  /* Only now does the money difference get to speak, so a smaller-but-real
     edge still beats a coin toss. */
  if (ea !== eb) return eb - ea;

  /* 5 — first come, first served. Compare the oldest orders each set keeps. */
  const n = Math.min(a.created_ats.length, b.created_ats.length);
  for (let i = 0; i < n; i++) {
    if (a.created_ats[i] !== b.created_ats[i]) {
      return a.created_ats[i] < b.created_ats[i] ? -1 : 1;
    }
  }
  return 0;
}

/* Are two candidate sets close enough that a person's judgement about the
   customers should decide it rather than the arithmetic? Only ever asked once
   the protected and urgent counts already match — a promise is never a close
   call. */
export function effectivelyTied(a, b) {
  if (a.protected_served !== b.protected_served) return false;
  if (a.urgent_served !== b.urgent_served) return false;
  const ca = contributionCents(a), cb = contributionCents(b);
  const useContribution = ca !== null && cb !== null;
  const ea = useContribution ? ca : a.revenue_cents;
  const eb = useContribution ? cb : b.revenue_cents;
  return Math.abs(ea - eb) <= ECONOMIC_TIE_DOLLARS * 100;
}

/* ---------------------------------------------------------------------------
   GATHERING THE FACTS

   One query per signal, all scoped to the orders actually in play. Read-only.
   --------------------------------------------------------------------------- */
export async function loadPriorityContext(db, orderIds, date, opts = {}) {
  const ids = (orderIds || []).filter(Boolean);
  const ctx = new Map();
  if (!ids.length) return ctx;

  const list = ids.map(() => '?').join(',');
  const blank = () => ({
    paidCents: 0, serviceRecovery: false, communicated: false,
    previouslyApproved: false, repeatCustomer: false, narrowWindow: false
  });
  for (const id of ids) ctx.set(id, blank());

  /* Money actually received. `received_cents` is what came in; `amount_cents`
     is what was billed, and billing somebody is not the same as being paid. */
  const { results: paid = [] } = await db.prepare(
    `SELECT order_id, COALESCE(SUM(received_cents), 0) AS cents
       FROM revenue_entries
      WHERE order_id IN (${list}) AND COALESCE(data_mode,'PRODUCTION') = 'PRODUCTION'
      GROUP BY order_id`
  ).bind(...ids).all();
  for (const r of paid) if (ctx.has(r.order_id)) ctx.get(r.order_id).paidCents = Number(r.cents) || 0;

  /* Something went wrong for this customer and is still open, or a delivery was
     re-promised after a problem. Read from the exceptions HSF already raises
     rather than from a new flag nobody would remember to set. */
  const { results: recovery = [] } = await db.prepare(
    `SELECT DISTINCT s.order_id AS order_id
       FROM exceptions e
       JOIN route_stops s ON s.id = e.route_stop_id
      WHERE s.order_id IN (${list})
        AND e.type IN ('PAYMENT_MISMATCH','ORDER_CHANGE_AFFECTS_PLAN','UNPAID',
                       'PAYMENT_UNVERIFIED','REVIEW_SERVICE_FOLLOW_UP')`
  ).bind(...ids).all();
  for (const r of recovery) if (ctx.has(r.order_id)) ctx.get(r.order_id).serviceRecovery = true;

  /* The customer has actually been told something about this delivery. A plan
     nobody mentioned to anybody is not yet a promise to them. */
  const { results: told = [] } = await db.prepare(
    `SELECT DISTINCT order_id FROM communication_events
      WHERE order_id IN (${list}) AND status = 'SENT'`
  ).bind(...ids).all();
  for (const r of told) if (ctx.has(r.order_id)) ctx.get(r.order_id).communicated = true;

  /* Already on an approved route that a driver has actually downloaded. */
  const { results: approved = [] } = await db.prepare(
    `SELECT DISTINCT s.order_id AS order_id
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN route_downloads d ON d.route_id = r.id
      WHERE s.order_id IN (${list}) AND r.status = 'APPROVED'`
  ).bind(...ids).all();
  for (const r of approved) if (ctx.has(r.order_id)) ctx.get(r.order_id).previouslyApproved = true;

  /* Bought before. Matched on the canonical customer key the rest of the system
     already uses, so "same person, second order" means the same thing here as
     it does everywhere else. */
  const { results: repeat = [] } = await db.prepare(
    `SELECT o.id AS order_id
       FROM orders o
      WHERE o.id IN (${list})
        AND EXISTS (
          SELECT 1 FROM orders p
           WHERE p.id != o.id
             AND p.canonical_key IS NOT NULL
             AND p.canonical_key = o.canonical_key
             AND p.created_at < o.created_at
             AND p.order_status NOT IN ('CANCELED','VOID'))`
  ).bind(...ids).all();
  for (const r of repeat) if (ctx.has(r.order_id)) ctx.get(r.order_id).repeatCustomer = true;

  return ctx;
}

/* A promise so narrow that almost any disruption breaks it — used as a
   secondary urgency signal, since a customer who can only take a delivery in
   one 90-minute slot genuinely cannot be moved around the day. */
export const NARROW_WINDOW_MINUTES = 120;

export function isNarrowWindow(order, commitmentInterval) {
  if (!order || !order.time_commitment) return false;
  let iv;
  try { iv = commitmentInterval(order.time_commitment); } catch { return false; }
  if (!iv || !iv.intervals || !iv.intervals.length) return false;
  const total = iv.intervals.reduce((n, r) => n + (r.end - r.start), 0);
  return total <= NARROW_WINDOW_MINUTES;
}

/* ---------------------------------------------------------------------------
   THE WHOLE JUDGEMENT FOR A DAY, in one call.
   --------------------------------------------------------------------------- */
export async function judgeOrders(db, orders, date, commitmentInterval) {
  const ids = orders.map((o) => o.id);
  const ctx = await loadPriorityContext(db, ids, date);
  return orders.map((o) => {
    const c = ctx.get(o.id) || {};
    return classify(o, {
      ...c,
      hardCommitment: hasHardCommitment(o, commitmentInterval),
      narrowWindow: isNarrowWindow(o, commitmentInterval)
    });
  });
}
